import { sha256Sync } from '../wire/sha256';

/** Negentropy protocol version 1 wire prefix byte (`0x61`). */
export const NEGENTROPY_PROTOCOL_V1 = 0x61;

/**
 * Minimum non-zero `frameSizeLimit` accepted by `createNegentropySession` (bytes).
 * Sized to fit the worst-case V1 split frame (1B version + 44B skip + 2x60B fingerprints + 19B infinity fingerprint = 184B) with headroom for BLE MTUs.
 */
export const NEGENTROPY_MIN_FRAME_SIZE_LIMIT = 200;

const ID_BYTES = 32;
const FINGERPRINT_BYTES = 16;
const INFINITY_TIMESTAMP = 0xff_ff_ff_ff_ff_ff_ff_ffn;
const MAX_FINITE_TIMESTAMP = INFINITY_TIMESTAMP - 1n;
const MAX_VARINT_BYTES = 10;
const MAX_BUCKETS = 16;

// Worst-case encoded size of a trailing `Fingerprint` range with bound `(infinity, empty)`:
// 1B ts(0) + 1B idLen(0) + 1B mode(1) + 16B fingerprint = 19 bytes.
const TRAILING_INFINITY_FP_BYTES = 19;

const Mode = {
  Fingerprint: 1,
  IdList: 2,
  Skip: 0,
} as const;

/** One item reconciled by Negentropy V1 RBSR (`(timestamp, 32-byte id)`). */
export type NegentropyItem = Readonly<{
  /** Exact 32-byte item identifier. */
  id: Uint8Array;
  /** Unsigned 64-bit timestamp (`0n <= timestamp < 2^64 - 1`). */
  timestamp: bigint;
}>;

type NegentropyBound = Readonly<{
  id: Uint8Array;
  timestamp: bigint;
}>;

/** Sorted, sealed item store with O(1) incremental additive `mod 2^256` range fingerprinting. */
export type NegentropyStore = Readonly<{
  insert: (item: NegentropyItem) => void;
  seal: () => void;
  readonly sealed: boolean;
  readonly size: number;
}>;

/** Internal store contract exposing O(1) prefix-sum range queries to `createNegentropySession`. */
type InternalNegentropyStore = NegentropyStore &
  Readonly<{
    fingerprint: (begin: number, end: number) => Uint8Array;
    findLowerBound: (
      begin: number,
      end: number,
      bound: NegentropyBound
    ) => number;
    get: (index: number) => NegentropyItem;
  }>;

/** Result of one `NegentropySession.reconcile` step. */
export type NegentropyReconcileResult = Readonly<{
  /** 32-byte IDs present locally that the remote peer lacks (populated on initiator). */
  haveIds: readonly Uint8Array[];
  /** 32-byte IDs present remotely that the local peer lacks (populated on initiator). */
  needIds: readonly Uint8Array[];
  /** Next Negentropy V1 message to send, or `null` when reconciliation is complete (initiator). */
  nextMessage: Uint8Array | null;
}>;

/** Stateful Negentropy V1 reconciliation session over a sealed `NegentropyStore`. */
export type NegentropySession = Readonly<{
  initiate: () => Uint8Array;
  readonly isInitiator: boolean;
  reconcile: (message: Uint8Array) => NegentropyReconcileResult;
}>;

const internalStores = new WeakMap<NegentropyStore, InternalNegentropyStore>();

class ByteWriter {
  private buf: Uint8Array;
  length = 0;

  constructor(initialCapacity = 256) {
    this.buf = new Uint8Array(initialCapacity);
  }

  private grow(needed: number): void {
    const target = this.length + needed;

    if (target <= this.buf.byteLength) return;
    let nextCap = this.buf.byteLength;

    while (nextCap < target) nextCap *= 2;
    const next = new Uint8Array(nextCap);

    next.set(this.buf.subarray(0, this.length), 0);
    this.buf = next;
  }

  writeByte(byte: number): void {
    this.grow(1);
    this.buf[this.length] = byte & 0xff;
    this.length += 1;
  }

  writeBytes(bytes: Uint8Array): void {
    if (bytes.byteLength === 0) return;
    this.grow(bytes.byteLength);
    this.buf.set(bytes, this.length);
    this.length += bytes.byteLength;
  }

  toUint8Array(): Uint8Array {
    return this.buf.slice(0, this.length);
  }
}

const varintByteLength = (value: bigint): number => {
  if (value === 0n) return 1;
  let n = value;
  let len = 0;

  while (n > 0n) {
    len += 1;
    n >>= 7n;
  }

  return len;
};

const encodeVarint = (value: bigint): Uint8Array => {
  if (value < 0n || value > INFINITY_TIMESTAMP) {
    throw new RangeError(
      'Negentropy varint must be an unsigned 64-bit bigint.'
    );
  }
  if (value === 0n) return new Uint8Array([0]);

  const digits: number[] = [];
  let n = value;

  while (n > 0n) {
    digits.push(Number(n & 0x7fn));
    n >>= 7n;
  }
  digits.reverse();
  for (let i = 0; i < digits.length - 1; i += 1) {
    digits[i] |= 0x80;
  }

  return new Uint8Array(digits);
};

const decodeVarint = (
  bytes: Uint8Array,
  offset: number
): Readonly<{ nextOffset: number; value: bigint }> => {
  if (offset >= bytes.byteLength) {
    throw new RangeError('Negentropy varint truncated.');
  }
  const first = bytes[offset];

  // Canonical minimal base-128 encoding forbids a leading zero 7-bit digit (`0x80`).
  if (first === 0x80) {
    throw new RangeError('Non-canonical Negentropy varint with leading zero.');
  }

  let value = 0n;
  let cursor = offset;
  let count = 0;

  while (true) {
    if (cursor >= bytes.byteLength) {
      throw new RangeError('Negentropy varint truncated.');
    }
    count += 1;
    if (count > MAX_VARINT_BYTES) {
      throw new RangeError('Negentropy varint exceeds 64-bit bound.');
    }
    const byte = bytes[cursor];

    cursor += 1;
    value = (value << 7n) | BigInt(byte & 0x7f);
    if (value > INFINITY_TIMESTAMP) {
      throw new RangeError('Negentropy varint overflows uint64.');
    }
    if ((byte & 0x80) === 0) {
      return { nextOffset: cursor, value };
    }
  }
};

const compareBytesLex = (a: Uint8Array, b: Uint8Array): number => {
  const minLen = Math.min(a.byteLength, b.byteLength);

  for (let i = 0; i < minLen; i += 1) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  if (a.byteLength === b.byteLength) return 0;

  return a.byteLength < b.byteLength ? -1 : 1;
};

const compareItemToBound = (
  item: NegentropyItem,
  bound: NegentropyBound
): number => {
  if (item.timestamp !== bound.timestamp) {
    return item.timestamp < bound.timestamp ? -1 : 1;
  }

  return compareBytesLex(item.id, bound.id);
};

const compareBounds = (a: NegentropyBound, b: NegentropyBound): number => {
  if (a.timestamp !== b.timestamp) {
    return a.timestamp < b.timestamp ? -1 : 1;
  }

  return compareBytesLex(a.id, b.id);
};

const compareItems = (a: NegentropyItem, b: NegentropyItem): number => {
  if (a.timestamp !== b.timestamp) {
    return a.timestamp < b.timestamp ? -1 : 1;
  }

  return compareBytesLex(a.id, b.id);
};

const bytesEqual = (a: Uint8Array, b: Uint8Array): boolean => {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i += 1) {
    if (a[i] !== b[i]) return false;
  }

  return true;
};

const hexOfBytes = (bytes: Uint8Array): string => {
  let out = '';

  for (let i = 0; i < bytes.byteLength; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0');
  }

  return out;
};

const minimalBoundBetween = (
  prev: NegentropyItem,
  curr: NegentropyItem
): NegentropyBound => {
  if (curr.timestamp !== prev.timestamp) {
    return { id: new Uint8Array(0), timestamp: curr.timestamp };
  }
  let shared = 0;

  while (shared < ID_BYTES && prev.id[shared] === curr.id[shared]) {
    shared += 1;
  }

  return {
    id: curr.id.slice(0, shared + 1),
    timestamp: curr.timestamp,
  };
};

const encodedBoundBytes = (
  bound: NegentropyBound,
  lastTimestampOut: bigint
): number => {
  const tsBytes =
    bound.timestamp === INFINITY_TIMESTAMP
      ? 1
      : varintByteLength(bound.timestamp - lastTimestampOut + 1n);

  return (
    tsBytes +
    varintByteLength(BigInt(bound.id.byteLength)) +
    bound.id.byteLength
  );
};

const writeBound = (
  writer: ByteWriter,
  bound: NegentropyBound,
  lastTimestampOut: bigint
): bigint => {
  if (bound.timestamp === INFINITY_TIMESTAMP) {
    writer.writeBytes(encodeVarint(0n));
    writer.writeBytes(encodeVarint(BigInt(bound.id.byteLength)));
    writer.writeBytes(bound.id);

    return INFINITY_TIMESTAMP;
  }
  if (bound.timestamp < lastTimestampOut) {
    throw new RangeError(
      'Negentropy outbound timestamps must be non-decreasing.'
    );
  }
  const delta = bound.timestamp - lastTimestampOut;

  writer.writeBytes(encodeVarint(delta + 1n));
  writer.writeBytes(encodeVarint(BigInt(bound.id.byteLength)));
  writer.writeBytes(bound.id);

  return bound.timestamp;
};

/**
 * Creates a Negentropy V1 item store backed by an O(1) incremental additive
 * `mod 2^256` prefix-sum index (8 x 32-bit little-endian limbs per item).
 */
export const createNegentropyStore = (
  initialItems?: Iterable<NegentropyItem>
): NegentropyStore => {
  const items: NegentropyItem[] = [];
  let sealed = false;
  // Flat 8-uint32-limb prefix sums mod 2^256: prefix[i * 8 + limb] = sum_{0 <= j < i} id[j]
  let prefixSums = new Uint32Array(8);

  const insert = (item: NegentropyItem): void => {
    if (sealed) {
      throw new Error('Cannot insert into a sealed NegentropyStore.');
    }
    if (
      typeof item.timestamp !== 'bigint' ||
      item.timestamp < 0n ||
      item.timestamp > MAX_FINITE_TIMESTAMP
    ) {
      throw new RangeError(
        'Negentropy item timestamp must be a bigint in [0n, 2^64 - 2].'
      );
    }
    if (!(item.id instanceof Uint8Array) || item.id.byteLength !== ID_BYTES) {
      throw new RangeError(
        `Negentropy item id must be a ${ID_BYTES}-byte Uint8Array.`
      );
    }
    items.push(
      Object.freeze({ id: item.id.slice(), timestamp: item.timestamp })
    );
  };

  const seal = (): void => {
    if (sealed) {
      throw new Error('NegentropyStore is already sealed.');
    }
    items.sort(compareItems);
    for (let i = 1; i < items.length; i += 1) {
      if (compareItems(items[i - 1], items[i]) === 0) {
        throw new Error('Duplicate (timestamp, id) item in NegentropyStore.');
      }
    }

    prefixSums = new Uint32Array((items.length + 1) * 8);
    for (let i = 0; i < items.length; i += 1) {
      const { id } = items[i];
      const prevOff = i * 8;
      const nextOff = (i + 1) * 8;
      let carry = 0;

      for (let limb = 0; limb < 8; limb += 1) {
        const b = limb * 4;
        const word =
          (id[b] | (id[b + 1] << 8) | (id[b + 2] << 16) | (id[b + 3] << 24)) >>>
          0;
        const sum = prefixSums[prevOff + limb] + word + carry;

        prefixSums[nextOff + limb] = sum >>> 0;
        carry = sum > 0xff_ff_ff_ff ? 1 : 0;
      }
    }

    sealed = true;
  };

  const assertSealed = (): void => {
    if (!sealed) {
      throw new Error('NegentropyStore must be sealed before reconciling.');
    }
  };

  const fingerprint = (begin: number, end: number): Uint8Array => {
    assertSealed();
    if (begin < 0 || begin > end || end > items.length) {
      throw new RangeError('Invalid NegentropyStore fingerprint range.');
    }

    const diff = new Uint8Array(ID_BYTES);
    const view = new DataView(diff.buffer, diff.byteOffset, ID_BYTES);
    const bOff = begin * 8;
    const eOff = end * 8;
    let borrow = 0;

    for (let limb = 0; limb < 8; limb += 1) {
      const a = prefixSums[eOff + limb];
      const b = prefixSums[bOff + limb] + borrow;

      if (a >= b) {
        view.setUint32(limb * 4, (a - b) >>> 0, true);
        borrow = 0;
      } else {
        view.setUint32(limb * 4, (0x1_00_00_00_00 + a - b) >>> 0, true);
        borrow = 1;
      }
    }

    const countBytes = encodeVarint(BigInt(end - begin));
    const preimage = new Uint8Array(ID_BYTES + countBytes.byteLength);

    preimage.set(diff, 0);
    preimage.set(countBytes, ID_BYTES);

    return sha256Sync(preimage).slice(0, FINGERPRINT_BYTES);
  };

  const findLowerBound = (
    begin: number,
    end: number,
    bound: NegentropyBound
  ): number => {
    assertSealed();
    let lo = begin;
    let hi = end;

    while (lo < hi) {
      const mid = (lo + hi) >>> 1;

      if (compareItemToBound(items[mid], bound) < 0) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }

    return lo;
  };

  const get = (index: number): NegentropyItem => {
    assertSealed();
    if (index < 0 || index >= items.length) {
      throw new RangeError('NegentropyStore index out of range.');
    }

    return items[index];
  };

  if (initialItems) {
    for (const item of initialItems) insert(item);
    seal();
  }

  const publicStore: NegentropyStore = Object.freeze({
    insert,
    seal,
    get sealed() {
      return sealed;
    },
    get size() {
      return items.length;
    },
  });

  const internalStore: InternalNegentropyStore = {
    ...publicStore,
    findLowerBound,
    fingerprint,
    get,
    get sealed() {
      return sealed;
    },
    get size() {
      return items.length;
    },
  };

  internalStores.set(publicStore, internalStore);

  return publicStore;
};

/**
 * Creates a Negentropy V1 (`0x61`) reconciliation session over a sealed `NegentropyStore`.
 * Every emitted frame strictly respects `frameSizeLimit` (`0` = unlimited, or `>= 200` bytes).
 */
export const createNegentropySession = (
  store: NegentropyStore,
  options?: Readonly<{ frameSizeLimit?: number }>
): NegentropySession => {
  const internal = internalStores.get(store);

  if (!internal) {
    throw new TypeError(
      'NegentropySession requires a store created by createNegentropyStore().'
    );
  }
  const frameSizeLimit = options?.frameSizeLimit ?? 0;

  if (
    !Number.isSafeInteger(frameSizeLimit) ||
    (frameSizeLimit !== 0 && frameSizeLimit < NEGENTROPY_MIN_FRAME_SIZE_LIMIT)
  ) {
    throw new RangeError(
      `Negentropy frameSizeLimit must be 0 (unlimited) or an integer >= ${NEGENTROPY_MIN_FRAME_SIZE_LIMIT}.`
    );
  }

  let isInitiator = false;
  let initiated = false;

  const infinityBound: NegentropyBound = Object.freeze({
    id: new Uint8Array(0),
    timestamp: INFINITY_TIMESTAMP,
  });

  const remainingBudget = (
    currentLength: number,
    reserveTrailing: boolean
  ): number => {
    if (frameSizeLimit === 0) return Number.POSITIVE_INFINITY;

    return (
      frameSizeLimit -
      currentLength -
      (reserveTrailing ? TRAILING_INFINITY_FP_BYTES : 0)
    );
  };

  /**
   * Appends either an `IdList` or an adaptive `k`-bucket `Fingerprint` split for `[lower, upper)`.
   * Returns `{ emittedEnd, lastTimestampOut }` where `emittedEnd` is the exclusive index covered
   * by the ranges actually written (so the caller can emit a trailing fingerprint if truncated).
   */
  const splitRange = (
    writer: ByteWriter,
    lower: number,
    upper: number,
    upperBound: NegentropyBound,
    initialLastTsOut: bigint,
    isFinalRange: boolean
  ): Readonly<{ emittedEnd: number; lastTimestampOut: bigint }> => {
    const numElems = upper - lower;
    const reserveTrailing = !isFinalRange;
    const budget = remainingBudget(writer.length, reserveTrailing);

    const idListSize =
      encodedBoundBytes(upperBound, initialLastTsOut) +
      1 +
      varintByteLength(BigInt(numElems)) +
      numElems * ID_BYTES;

    if (
      numElems === 0 ||
      (numElems < MAX_BUCKETS * 2 && idListSize <= budget)
    ) {
      const nextTs = writeBound(writer, upperBound, initialLastTsOut);

      writer.writeByte(Mode.IdList);
      writer.writeBytes(encodeVarint(BigInt(numElems)));
      for (let i = lower; i < upper; i += 1) {
        writer.writeBytes(internal.get(i).id);
      }

      return { emittedEnd: upper, lastTimestampOut: nextTs };
    }

    // Choose adaptive fan-out `k in [2, min(16, numElems)]` that fits inside the frame budget.
    // A single-item range always fits via `IdList` above; here `numElems >= 2`.
    let chosenK = Math.min(MAX_BUCKETS, numElems);

    if (frameSizeLimit > 0) {
      // Try from largest fan-out down to 2 so every round makes maximal progress.
      for (let k = chosenK; k >= 2; k -= 1) {
        const itemsPerBucket = Math.floor(numElems / k);
        const extra = numElems % k;
        let curr = lower;
        let simTs = initialLastTsOut;
        let simBytes = 0;

        for (let i = 0; i < k; i += 1) {
          const bSize = itemsPerBucket + (i < extra ? 1 : 0);

          curr += bSize;
          const nextBound =
            curr === upper
              ? upperBound
              : minimalBoundBetween(internal.get(curr - 1), internal.get(curr));

          simBytes +=
            encodedBoundBytes(nextBound, simTs) + 1 + FINGERPRINT_BYTES;
          simTs = nextBound.timestamp;
        }
        if (simBytes <= budget) {
          chosenK = k;
          break;
        }
        if (k === 2) {
          chosenK = 2;
        }
      }
    }

    const itemsPerBucket = Math.floor(numElems / chosenK);
    const extra = numElems % chosenK;
    let curr = lower;
    let lastTs = initialLastTsOut;

    for (let i = 0; i < chosenK; i += 1) {
      const bSize = itemsPerBucket + (i < extra ? 1 : 0);
      const nextCurr = curr + bSize;
      const nextBound =
        nextCurr === upper
          ? upperBound
          : minimalBoundBetween(
              internal.get(nextCurr - 1),
              internal.get(nextCurr)
            );
      const fpBytes =
        encodedBoundBytes(nextBound, lastTs) + 1 + FINGERPRINT_BYTES;

      if (
        frameSizeLimit > 0 &&
        writer.length +
          fpBytes +
          (nextCurr < upper || !isFinalRange ? TRAILING_INFINITY_FP_BYTES : 0) >
          frameSizeLimit
      ) {
        return { emittedEnd: curr, lastTimestampOut: lastTs };
      }

      const fp = internal.fingerprint(curr, nextCurr);

      lastTs = writeBound(writer, nextBound, lastTs);
      writer.writeByte(Mode.Fingerprint);
      writer.writeBytes(fp);
      curr = nextCurr;
    }

    return { emittedEnd: upper, lastTimestampOut: lastTs };
  };

  const initiate = (): Uint8Array => {
    if (!internal.sealed) {
      throw new Error('NegentropyStore must be sealed before initiate().');
    }
    if (initiated) {
      throw new Error('NegentropySession was already initiated.');
    }
    initiated = true;
    isInitiator = true;

    const writer = new ByteWriter(256);

    writer.writeByte(NEGENTROPY_PROTOCOL_V1);
    const { emittedEnd, lastTimestampOut } = splitRange(
      writer,
      0,
      internal.size,
      infinityBound,
      0n,
      true
    );

    if (emittedEnd < internal.size) {
      const remFp = internal.fingerprint(emittedEnd, internal.size);

      writeBound(writer, infinityBound, lastTimestampOut);
      writer.writeByte(Mode.Fingerprint);
      writer.writeBytes(remFp);
    }

    return writer.toUint8Array();
  };

  const reconcile = (message: Uint8Array): NegentropyReconcileResult => {
    if (!internal.sealed) {
      throw new Error('NegentropyStore must be sealed before reconcile().');
    }
    if (!(message instanceof Uint8Array) || message.byteLength === 0) {
      throw new RangeError('Empty Negentropy message.');
    }

    const version = message[0];

    if (version < 0x60 || version > 0x6f) {
      throw new RangeError(
        `Invalid Negentropy protocol version byte: 0x${version.toString(16)}.`
      );
    }
    if (version !== NEGENTROPY_PROTOCOL_V1) {
      if (isInitiator) {
        throw new RangeError(
          `Unsupported Negentropy protocol version from peer: 0x${version.toString(16)}.`
        );
      }

      return Object.freeze({
        haveIds: Object.freeze([]),
        needIds: Object.freeze([]),
        nextMessage: new Uint8Array([NEGENTROPY_PROTOCOL_V1]),
      });
    }

    const haveIds: Uint8Array[] = [];
    const needIds: Uint8Array[] = [];
    const writer = new ByteWriter(256);

    writer.writeByte(NEGENTROPY_PROTOCOL_V1);

    let cursor = 1;
    let lastTimestampIn = 0n;
    let lastTimestampOut = 0n;
    let prevBound: NegentropyBound = { id: new Uint8Array(0), timestamp: 0n };
    let prevIndex = 0;
    let emittedIndex = 0;
    let pendingSkip = false;
    let hasPrevBound = false;
    const storageSize = internal.size;

    const flushPendingSkip = (targetWriter: ByteWriter): void => {
      if (!pendingSkip) return;
      pendingSkip = false;
      lastTimestampOut = writeBound(targetWriter, prevBound, lastTimestampOut);
      targetWriter.writeByte(Mode.Skip);
      emittedIndex = prevIndex;
    };

    const emitTrailingRemainder = (): void => {
      const remFp = internal.fingerprint(emittedIndex, storageSize);

      lastTimestampOut = writeBound(writer, infinityBound, lastTimestampOut);
      writer.writeByte(Mode.Fingerprint);
      writer.writeBytes(remFp);
    };

    while (cursor < message.byteLength) {
      // Decode bound
      const tsDecoded = decodeVarint(message, cursor);

      cursor = tsDecoded.nextOffset;
      let currTs: bigint;

      if (tsDecoded.value === 0n) {
        currTs = INFINITY_TIMESTAMP;
        lastTimestampIn = INFINITY_TIMESTAMP;
      } else {
        if (lastTimestampIn === INFINITY_TIMESTAMP) {
          throw new RangeError(
            'Negentropy range cannot follow infinity bound.'
          );
        }
        const delta = tsDecoded.value - 1n;

        currTs = lastTimestampIn + delta;
        if (currTs >= INFINITY_TIMESTAMP) {
          throw new RangeError('Negentropy accumulated timestamp overflow.');
        }
        lastTimestampIn = currTs;
      }

      const idLenDecoded = decodeVarint(message, cursor);

      cursor = idLenDecoded.nextOffset;
      if (idLenDecoded.value > BigInt(ID_BYTES)) {
        throw new RangeError('Negentropy bound idPrefix exceeds 32 bytes.');
      }
      const idLen = Number(idLenDecoded.value);

      if (cursor + idLen > message.byteLength) {
        throw new RangeError('Negentropy bound idPrefix truncated.');
      }
      const idPrefix = message.subarray(cursor, cursor + idLen);

      cursor += idLen;
      const currBound: NegentropyBound = { id: idPrefix, timestamp: currTs };

      if (hasPrevBound && compareBounds(currBound, prevBound) <= 0) {
        throw new RangeError('Negentropy bounds must strictly increase.');
      }
      hasPrevBound = true;

      const modeDecoded = decodeVarint(message, cursor);

      cursor = modeDecoded.nextOffset;
      const mode = Number(modeDecoded.value);

      const lower = prevIndex;
      const upper = internal.findLowerBound(prevIndex, storageSize, currBound);
      const isFinalInputRange =
        cursor === message.byteLength && currTs === INFINITY_TIMESTAMP;

      if (mode === Mode.Skip) {
        pendingSkip = true;
      } else if (mode === Mode.Fingerprint) {
        if (cursor + FINGERPRINT_BYTES > message.byteLength) {
          throw new RangeError('Negentropy fingerprint truncated.');
        }
        const theirFp = message.subarray(cursor, cursor + FINGERPRINT_BYTES);

        cursor += FINGERPRINT_BYTES;
        const ourFp = internal.fingerprint(lower, upper);

        if (bytesEqual(theirFp, ourFp)) {
          pendingSkip = true;
        } else {
          // Ensure pending skip + minimum progress fits in frame budget.
          const skipBytes = pendingSkip
            ? encodedBoundBytes(prevBound, lastTimestampOut) + 1
            : 0;

          if (
            frameSizeLimit > 0 &&
            writer.length + skipBytes + TRAILING_INFINITY_FP_BYTES + 20 >
              frameSizeLimit
          ) {
            emitTrailingRemainder();
            break;
          }
          flushPendingSkip(writer);
          const res = splitRange(
            writer,
            lower,
            upper,
            currBound,
            lastTimestampOut,
            isFinalInputRange
          );

          ({ lastTimestampOut } = res);
          emittedIndex = res.emittedEnd;
          if (res.emittedEnd < upper) {
            emitTrailingRemainder();
            break;
          }
        }
      } else if (mode === Mode.IdList) {
        const countDecoded = decodeVarint(message, cursor);

        cursor = countDecoded.nextOffset;
        const remainingBytes = message.byteLength - cursor;

        if (
          countDecoded.value > BigInt(Math.floor(remainingBytes / ID_BYTES))
        ) {
          throw new RangeError(
            'Negentropy IdList exceeds remaining message bytes.'
          );
        }
        const count = Number(countDecoded.value);
        const theirMap = new Map<string, Uint8Array>();

        for (let i = 0; i < count; i += 1) {
          const elem = message.slice(cursor, cursor + ID_BYTES);

          cursor += ID_BYTES;
          const hex = hexOfBytes(elem);

          if (theirMap.has(hex)) {
            throw new RangeError('Duplicate ID inside Negentropy IdList.');
          }
          theirMap.set(hex, elem);
        }

        if (isInitiator) {
          pendingSkip = true;
          for (let i = lower; i < upper; i += 1) {
            const localId = internal.get(i).id;
            const hex = hexOfBytes(localId);

            if (theirMap.has(hex)) {
              theirMap.delete(hex);
            } else {
              haveIds.push(localId);
            }
          }
          for (const missing of theirMap.values()) {
            needIds.push(missing);
          }
        } else {
          const skipBytes = pendingSkip
            ? encodedBoundBytes(prevBound, lastTimestampOut) + 1
            : 0;

          if (
            frameSizeLimit > 0 &&
            writer.length + skipBytes + TRAILING_INFINITY_FP_BYTES + 48 >
              frameSizeLimit
          ) {
            emitTrailingRemainder();
            break;
          }
          flushPendingSkip(writer);

          const responseIds: Uint8Array[] = [];
          let endBound = currBound;
          let actualUpper = upper;
          let truncated = false;

          for (let i = lower; i < upper; i += 1) {
            const item = internal.get(i);
            const candidateCount = responseIds.length + 1;
            const boundForCheck =
              i + 1 === upper
                ? currBound
                : { id: item.id, timestamp: item.timestamp };
            const neededBytes =
              encodedBoundBytes(boundForCheck, lastTimestampOut) +
              1 +
              varintByteLength(BigInt(candidateCount)) +
              candidateCount * ID_BYTES;
            const reserve =
              i + 1 < upper || !isFinalInputRange
                ? TRAILING_INFINITY_FP_BYTES
                : 0;

            if (
              frameSizeLimit > 0 &&
              writer.length + neededBytes + reserve > frameSizeLimit
            ) {
              endBound = { id: item.id, timestamp: item.timestamp };
              actualUpper = i;
              truncated = true;
              break;
            }
            responseIds.push(item.id);
          }

          if (truncated && responseIds.length === 0) {
            emitTrailingRemainder();
            break;
          }

          lastTimestampOut = writeBound(writer, endBound, lastTimestampOut);
          writer.writeByte(Mode.IdList);
          writer.writeBytes(encodeVarint(BigInt(responseIds.length)));
          for (const id of responseIds) {
            writer.writeBytes(id);
          }
          emittedIndex = actualUpper;
          if (truncated) {
            emitTrailingRemainder();
            break;
          }
        }
      } else {
        throw new RangeError(`Unexpected Negentropy range mode: ${mode}.`);
      }

      prevIndex = upper;
      prevBound = currBound;
    }

    const done = isInitiator && writer.length === 1;

    return Object.freeze({
      haveIds: Object.freeze(haveIds),
      needIds: Object.freeze(needIds),
      nextMessage: done ? null : writer.toUint8Array(),
    });
  };

  return Object.freeze({
    initiate,
    get isInitiator() {
      return isInitiator;
    },
    reconcile,
  });
};
