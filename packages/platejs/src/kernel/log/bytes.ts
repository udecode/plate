const encoder = new TextEncoder();
// Without `ignoreBOM`, a leading U+FEFF is taken for a byte order mark and lost.
const decoder = new TextDecoder('utf-8', {
  fatal: true,
  ignoreBOM: true,
});

/** Thrown for bytes that are no whole, valid message. */
export class BadBytesError extends Error {
  override name = 'BadBytesError';
}
/** Thrown when they end too early, as after a write that was cut off. */
export class TruncatedError extends BadBytesError {
  override name = 'TruncatedError';
  constructor() {
    super('Truncated');
  }
}

const float = new DataView(new ArrayBuffer(8));
const floatBytes = new Uint8Array(float.buffer);

export class Out {
  #bytes: Uint8Array;
  #size = 0;
  constructor(bytes: Uint8Array = new Uint8Array(64)) {
    this.#bytes = bytes;
  }
  #room(more: number) {
    if (this.#size + more <= this.#bytes.length) return;
    const next = new Uint8Array(
      Math.max(this.#bytes.length * 2, this.#size + more)
    );
    next.set(this.#bytes.subarray(0, this.#size));
    this.#bytes = next;
  }
  /** A count. Small ones take one byte. */
  u(value: number) {
    this.#room(8);
    let rest = value;
    while (rest > 127) {
      this.#bytes[this.#size] = (rest % 128) | 128;
      this.#size += 1;
      rest = Math.floor(rest / 128);
    }
    this.#bytes[this.#size] = rest;
    this.#size += 1;
    return this;
  }
  /** A number that can be negative. */
  z(value: number) {
    return this.u(value < 0 ? -value * 2 - 1 : value * 2);
  }
  /** Any number, in eight bytes. */
  f(value: number) {
    float.setFloat64(0, value, true);
    return this.raw(floatBytes);
  }
  raw(part: Uint8Array) {
    this.#room(part.length);
    this.#bytes.set(part, this.#size);
    this.#size += part.length;
    return this;
  }
  s(text: string) {
    // The length goes first, and it is only known afterwards.
    this.#room(text.length * 3 + 16);
    const from = this.#size + 8;
    const { written } = encoder.encodeInto(text, this.#bytes.subarray(from));
    this.u(written).#bytes.copyWithin(this.#size, from, from + written);
    this.#size += written;
    return this;
  }
  json(value: unknown) {
    return this.s(JSON.stringify(value));
  }
  done() {
    return this.#bytes.slice(0, this.#size);
  }
  /** Writes into `spare`, and gives it back afterwards. A new array for each message takes longer than its content. */
  static write(write: (out: Out) => void): Uint8Array {
    const out = new Out(spare ?? new Uint8Array(SPARE));
    spare = null;
    write(out);
    if (out.#bytes.length === SPARE) spare = out.#bytes;
    return out.done();
  }
}
const SPARE = 65_536;
let spare: Uint8Array | null = null;
export const bytesOf = (write: (out: Out) => void): Uint8Array =>
  Out.write(write);
export class In {
  #at = 0;
  readonly #bytes: Uint8Array;
  constructor(bytes: Uint8Array) {
    this.#bytes = bytes;
  }
  get more() {
    return this.#at < this.#bytes.length;
  }
  get offset() {
    return this.#at;
  }
  u(): number {
    let value = 0;
    let scale = 1;
    for (;;) {
      const byte = this.#bytes[this.#at];
      this.#at += 1;
      if (byte === undefined) throw new TruncatedError();
      value += (byte & 127) * scale;
      if (!Number.isSafeInteger(value)) {
        throw new BadBytesError('Number out of range');
      }
      if (byte < 128) return value;
      scale *= 128;
    }
  }
  z(): number {
    const value = this.u();
    return value % 2 ? -(value + 1) / 2 : value / 2;
  }
  f(): number {
    const { buffer, byteOffset } = this.raw(8);
    return new DataView(buffer, byteOffset).getFloat64(0, true);
  }
  /** A copy of what has been read since `from`. */
  slice(from: number): Uint8Array {
    return this.#bytes.slice(from, this.#at);
  }
  /** The next `size` bytes, without a copy. */
  raw(size: number): Uint8Array {
    if (this.#at + size > this.#bytes.length) throw new TruncatedError();
    this.#at += size;
    return this.#bytes.subarray(this.#at - size, this.#at);
  }
  /** A copy of what is left. */
  rest(): Uint8Array {
    return this.raw(this.#bytes.length - this.#at).slice();
  }
  s(): string {
    try {
      return decoder.decode(this.raw(this.u()));
    } catch (error) {
      throw error instanceof BadBytesError
        ? error
        : new BadBytesError('Invalid text');
    }
  }
  json(): unknown {
    const text = this.s();
    try {
      return JSON.parse(text);
    } catch {
      throw new BadBytesError('Invalid value');
    }
  }
  /** A list. Each entry takes at least one byte, so a false length cannot make it allocate much. */
  list<T>(read: () => T): T[] {
    const count = this.u();
    if (count > this.#bytes.length - this.#at) throw new TruncatedError();
    return Array.from({ length: count }, read);
  }
}
