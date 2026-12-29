import {
  buildZipArchive,
  computeCrc32,
  findEocdOffset,
  inflateDeflateRawBounded,
  type ZipArchiveEntry,
} from '../../internal/edge-zip';
import { throwIfDocxAborted } from './abort';

const UTF8_ENC = new TextEncoder();
const UTF8_DEC = new TextDecoder('utf-8', { fatal: false });
const DEFAULT_MAX_ENTRY_BYTES = 32 * 1024 * 1024;
const U32_MAX = 0xff_ff_ff_ff;

const isValidExtra = (
  id: number,
  bytes: Uint8Array,
  view: DataView,
  off: number,
  sz: number,
  rawName: Uint8Array,
  isCentral: boolean,
  hasZip64: boolean
): boolean => {
  if (id === 0x00_01) {
    return hasZip64 && sz <= 28 && (sz % 8 === 0 || sz % 8 === 4);
  }
  if (id === 0x00_0a) {
    return (
      sz === 32 &&
      view.getUint32(off, true) === 0 &&
      view.getUint16(off + 4, true) === 1 &&
      view.getUint16(off + 6, true) === 24
    );
  }
  if (id === 0x54_55) {
    if (sz < 1 || sz > 13) return false;
    const f = bytes[off];
    if ((f & ~0x07) !== 0) return false;
    if (isCentral) return sz === 1 || sz === 5;
    return (
      (sz - 1) % 4 === 0 &&
      (sz - 1) / 4 <= (f & 1) + ((f >> 1) & 1) + ((f >> 2) & 1)
    );
  }
  if (id === 0x70_75) {
    if (
      sz < 5 ||
      bytes[off] !== 1 ||
      view.getUint32(off + 1, true) !== computeCrc32(rawName)
    ) {
      return false;
    }
    const u = bytes.subarray(off + 5, off + sz);
    return u.length === rawName.length && u.every((b, i) => b === rawName[i]);
  }
  if (id === 0x78_75) {
    if (sz < 3 || bytes[off] !== 1) return false;
    const uSz = bytes[off + 1];
    return (
      uSz <= 8 &&
      2 + uSz < sz &&
      bytes[off + 2 + uSz] <= 8 &&
      3 + uSz + bytes[off + 2 + uSz] === sz
    );
  }
  if (id === 0xa2_20) {
    if (isCentral || sz < 4 || view.getUint16(off, true) !== 0xa0_28) {
      return false;
    }
    const pad = view.getUint16(off + 2, true);
    if (pad !== 0 && pad !== sz - 4) return false;
    for (let i = 4; i < sz; i += 1) if (bytes[off + i] !== 0) return false;
    return true;
  }
  return false;
};

const hasDisallowedExtra = (
  bytes: Uint8Array,
  view: DataView,
  start: number,
  length: number,
  rawName: Uint8Array,
  isCentral: boolean,
  hasZip64: boolean
): boolean => {
  const end = start + length;
  if (end > bytes.byteLength) return true;
  for (let off = start; off < end;) {
    if (off + 4 > end) return true;
    const id = view.getUint16(off, true);
    const sz = view.getUint16(off + 2, true);
    off += 4;
    if (
      off + sz > end ||
      !isValidExtra(id, bytes, view, off, sz, rawName, isCentral, hasZip64)
    ) {
      return true;
    }
    off += sz;
  }
  return false;
};

const parseZip64Extra = (
  view: DataView,
  start: number,
  len: number,
  needUncomp: boolean,
  needComp: boolean,
  needLocal: boolean
) => {
  const end = start + len;
  for (let pos = start; pos + 4 <= end;) {
    const id = view.getUint16(pos, true);
    const sz = view.getUint16(pos + 2, true);
    pos += 4;
    if (pos + sz > end) return null;
    if (id === 0x00_01) {
      let cur = pos;
      const readU64 = () => {
        if (cur + 8 > pos + sz) return null;
        const v = Number(view.getBigUint64(cur, true));
        cur += 8;
        return v;
      };
      const out: {
        compressedSize?: number;
        localOffset?: number;
        uncompressedSize?: number;
      } = {};
      if (needUncomp) {
        const v = readU64();
        if (v === null) return null;
        out.uncompressedSize = v;
      }
      if (needComp) {
        const v = readU64();
        if (v === null) return null;
        out.compressedSize = v;
      }
      if (needLocal) {
        const v = readU64();
        if (v === null) return null;
        out.localOffset = v;
      }
      return out;
    }
    pos += sz;
  }
  return null;
};

const deflateRaw = async (
  bytes: Uint8Array,
  signal?: AbortSignal
): Promise<Uint8Array | null> => {
  if (typeof CompressionStream !== 'function' || bytes.byteLength < 64) {
    return null;
  }
  throwIfDocxAborted(signal);
  try {
    const cs = new CompressionStream('deflate-raw');
    const writer = cs.writable.getWriter();
    const reader = cs.readable.getReader();
    const writing = writer
      .write(new Uint8Array(bytes))
      .then(() => writer.close())
      .catch(() => {});
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (;;) {
        throwIfDocxAborted(signal);
        const { done, value } = await reader.read();
        if (done) break;
        if (value?.byteLength) {
          total += value.byteLength;
          chunks.push(value);
        }
      }
    } finally {
      reader.releaseLock();
    }
    await writing;
    if (total >= bytes.byteLength) return null;
    const out = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      out.set(c, offset);
      offset += c.byteLength;
    }
    return out;
  } catch (error) {
    if (signal?.aborted) throw error;
    return null;
  }
};

export const writeDeflateZipBlob = async (
  entries: ReadonlyMap<string, Uint8Array | string>,
  options: Readonly<{
    lastModDate: Date;
    mimeType: string;
    signal?: AbortSignal;
  }>
): Promise<Blob> => {
  throwIfDocxAborted(options.signal);
  const d = options.lastModDate;
  const dosDate =
    ((Math.min(2107, Math.max(1980, d.getFullYear())) - 1980) << 9) |
    ((d.getMonth() + 1) << 5) |
    d.getDate();
  const dosTime =
    (d.getHours() << 11) |
    (d.getMinutes() << 5) |
    Math.floor(d.getSeconds() / 2);
  const canDeflate = typeof CompressionStream === 'function';
  const entryList = [...entries];
  const prepared: ZipArchiveEntry[] = await Promise.all(
    entryList.map(async ([name, value]) => {
      throwIfDocxAborted(options.signal);
      const raw = typeof value === 'string' ? UTF8_ENC.encode(value) : value;
      const deflated = canDeflate
        ? await deflateRaw(raw, options.signal)
        : null;
      return {
        compressedData: deflated ?? raw,
        crc32: computeCrc32(raw),
        method: deflated ? 8 : 0,
        name,
        uncompressedSize: raw.byteLength,
      };
    })
  );
  const bytes = buildZipArchive(prepared, { dosDate, dosTime });
  throwIfDocxAborted(options.signal);
  return new Blob([new Uint8Array(bytes)], { type: options.mimeType });
};

export type StrictZipEntry = Readonly<{
  comment: string;
  compressedSize: number;
  compressionMethod: number;
  directory: boolean;
  encrypted: boolean;
  filename: string;
  getData: (
    options?: Readonly<{
      maxEntryBytes?: number;
      onprogress?: (index: number) => void;
      signal?: AbortSignal;
    }>
  ) => Promise<Uint8Array>;
  symlink: boolean;
  uncompressedSize: number;
}>;

export type StrictZipArchive = Readonly<{
  commentLength: number;
  entries: readonly StrictZipEntry[];
  hasUninspectedZipMetadata: boolean;
}>;

export const parseStrictZipArchive = (
  rawBytes: Uint8Array,
  options?: Readonly<{ strict?: boolean }>
): StrictZipArchive => {
  const strict = options?.strict ?? true;
  const len = rawBytes.byteLength;
  if (len < 22) throw new Error('ZIP archive is truncated.');
  const eocdOffset = findEocdOffset(rawBytes);
  if (eocdOffset === -1) {
    throw new Error('ZIP End of Central Directory not found.');
  }

  const view = new DataView(rawBytes.buffer, rawBytes.byteOffset, len);
  const commentLength = view.getUint16(eocdOffset + 20, true);
  let totalEntries = view.getUint16(eocdOffset + 10, true);
  let cdSize = view.getUint32(eocdOffset + 12, true);
  let cdOffset = view.getUint32(eocdOffset + 16, true);
  let cdLimit = eocdOffset;
  let hasZip64 = false;
  let hasUninspectedZipMetadata = commentLength > 0;

  if (
    eocdOffset >= 20 &&
    view.getUint32(eocdOffset - 20, true) === 0x07_06_4b_50
  ) {
    const z64Off = Number(view.getBigUint64(eocdOffset - 12, true));
    if (
      !Number.isSafeInteger(z64Off) ||
      z64Off < 0 ||
      z64Off + 56 > eocdOffset - 20 ||
      view.getUint32(z64Off, true) !== 0x06_06_4b_50
    ) {
      throw new Error('Invalid ZIP64 EOCD.');
    }
    if (
      view.getUint32(z64Off + 16, true) !== 0 ||
      view.getUint32(z64Off + 20, true) !== 0
    ) {
      throw new Error('Multi-disk ZIP archives are not supported.');
    }
    if (
      z64Off + 12 + Number(view.getBigUint64(z64Off + 4, true)) !==
      eocdOffset - 20
    ) {
      hasUninspectedZipMetadata = true;
    }
    totalEntries = Number(view.getBigUint64(z64Off + 32, true));
    cdSize = Number(view.getBigUint64(z64Off + 40, true));
    cdOffset = Number(view.getBigUint64(z64Off + 48, true));
    cdLimit = z64Off;
    hasZip64 = true;
  }
  if (
    !hasZip64 &&
    (view.getUint16(eocdOffset + 4, true) !== 0 ||
      view.getUint16(eocdOffset + 6, true) !== 0)
  ) {
    throw new Error('Multi-disk ZIP archives are not supported.');
  }
  if (
    !Number.isSafeInteger(cdOffset) ||
    !Number.isSafeInteger(cdSize) ||
    cdOffset < 0 ||
    cdSize < 0 ||
    cdOffset + cdSize > cdLimit
  ) {
    throw new Error('ZIP central directory exceeds archive bounds.');
  }
  if (cdOffset + cdSize !== cdLimit) hasUninspectedZipMetadata = true;

  type Meta = {
    comment: string;
    compSize: number;
    dataEnd: number;
    dataStart: number;
    directory: boolean;
    encrypted: boolean;
    expectedCrc: number;
    filename: string;
    flags: number;
    localHeaderOffset: number;
    method: number;
    symlink: boolean;
    uncompSize: number;
  };
  const parsed: Meta[] = [];
  let cursor = cdOffset;
  const cdEnd = cdOffset + cdSize;

  for (let i = 0; i < totalEntries; i += 1) {
    if (cursor + 46 > cdEnd) {
      throw new Error('Truncated ZIP central directory entry.');
    }
    if (view.getUint32(cursor, true) !== 0x02_01_4b_50) {
      throw new Error('Invalid ZIP central directory signature.');
    }
    const vMade = view.getUint16(cursor + 4, true);
    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const expectedCrc = view.getUint32(cursor + 16, true);
    let compSize = view.getUint32(cursor + 20, true);
    let uncompSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const entryCommentLen = view.getUint16(cursor + 32, true);
    const diskStart = view.getUint16(cursor + 34, true);
    const extAttr = view.getUint32(cursor + 38, true);
    let localOff = view.getUint32(cursor + 42, true);

    const nameStart = cursor + 46;
    const extraStart = nameStart + nameLen;
    const commentStart = extraStart + extraLen;
    const nextCursor = commentStart + entryCommentLen;
    if (nextCursor > cdEnd) {
      throw new Error('ZIP central directory record overflows directory.');
    }
    const rawName = rawBytes.subarray(nameStart, extraStart);
    const hasCdZ64 =
      compSize === U32_MAX ||
      localOff === U32_MAX ||
      uncompSize === U32_MAX ||
      diskStart === 0xff_ff;
    if (
      entryCommentLen !== 0 ||
      hasDisallowedExtra(
        rawBytes,
        view,
        extraStart,
        extraLen,
        rawName,
        true,
        hasCdZ64
      )
    ) {
      hasUninspectedZipMetadata = true;
    }
    if (
      uncompSize === U32_MAX ||
      compSize === U32_MAX ||
      localOff === U32_MAX
    ) {
      const z64 = parseZip64Extra(
        view,
        extraStart,
        extraLen,
        uncompSize === U32_MAX,
        compSize === U32_MAX,
        localOff === U32_MAX
      );
      if (!z64) throw new Error('Missing ZIP64 extra field.');
      if (z64.uncompressedSize !== undefined) uncompSize = z64.uncompressedSize;
      if (z64.compressedSize !== undefined) compSize = z64.compressedSize;
      if (z64.localOffset !== undefined) localOff = z64.localOffset;
    }
    const filename = UTF8_DEC.decode(rawName);
    const comment =
      entryCommentLen > 0
        ? UTF8_DEC.decode(rawBytes.subarray(commentStart, nextCursor))
        : '';
    cursor = nextCursor;

    if (
      !Number.isSafeInteger(localOff) ||
      localOff < 0 ||
      localOff + 30 > cdOffset
    ) {
      throw new Error(`ZIP local header out of bounds for "${filename}".`);
    }
    if (view.getUint32(localOff, true) !== 0x04_03_4b_50) {
      throw new Error(`Invalid ZIP local header signature for "${filename}".`);
    }
    const lfhExtraStart = localOff + 30 + view.getUint16(localOff + 26, true);
    const lfhExtraLen = view.getUint16(localOff + 28, true);
    const dataStart = lfhExtraStart + lfhExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > cdOffset) {
      throw new Error(`ZIP entry data out of bounds for "${filename}".`);
    }
    const rawLocalName = rawBytes.subarray(localOff + 30, lfhExtraStart);
    const hasLocalZ64 =
      view.getUint32(localOff + 18, true) === U32_MAX ||
      view.getUint32(localOff + 22, true) === U32_MAX;
    if (
      hasDisallowedExtra(
        rawBytes,
        view,
        lfhExtraStart,
        lfhExtraLen,
        rawLocalName,
        false,
        hasLocalZ64
      )
    ) {
      hasUninspectedZipMetadata = true;
    }
    if (strict) {
      if (view.getUint16(localOff + 8, true) !== method) {
        throw new Error(`ZIP local header method mismatch for "${filename}".`);
      }
      if (UTF8_DEC.decode(rawLocalName) !== filename) {
        throw new Error(
          `ZIP local header filename mismatch for "${filename}".`
        );
      }
    }
    parsed.push({
      comment,
      compSize,
      dataEnd,
      dataStart,
      directory: filename.endsWith('/'),
      encrypted: (flags & 1) !== 0,
      expectedCrc,
      filename,
      flags,
      localHeaderOffset: localOff,
      method,
      symlink:
        vMade >>> 8 === 3 && ((extAttr >>> 16) & 0o17_0000) === 0o12_0000,
      uncompSize,
    });
  }
  if (cursor !== cdEnd) hasUninspectedZipMetadata = true;

  const ordered = [...parsed].sort(
    (a, b) => a.localHeaderOffset - b.localHeaderOffset
  );
  let expectedOffset = 0;
  for (let i = 0; i < ordered.length; i += 1) {
    const e = ordered[i];
    if (strict && i > 0 && e.localHeaderOffset < ordered[i - 1].dataEnd) {
      throw new Error(`Overlapping ZIP entry detected for "${e.filename}".`);
    }
    if (!hasUninspectedZipMetadata) {
      if (e.localHeaderOffset !== expectedOffset) {
        hasUninspectedZipMetadata = true;
      } else {
        let nextOff = e.dataEnd;
        if ((e.flags & 8) !== 0) {
          const isZ64 = e.compSize >= U32_MAX || e.uncompSize >= U32_MAX;
          const bodySz = isZ64 ? 20 : 12;
          const descStart =
            nextOff + 4 <= cdOffset &&
            view.getUint32(nextOff, true) === 0x08_07_4b_50
              ? nextOff + 4
              : nextOff;
          if (descStart + bodySz > cdOffset) {
            hasUninspectedZipMetadata = true;
          } else {
            const crc = view.getUint32(descStart, true);
            const comp = isZ64
              ? Number(view.getBigUint64(descStart + 4, true))
              : view.getUint32(descStart + 4, true);
            const uncomp = isZ64
              ? Number(view.getBigUint64(descStart + 12, true))
              : view.getUint32(descStart + 8, true);
            if (
              crc !== e.expectedCrc ||
              comp !== e.compSize ||
              uncomp !== e.uncompSize
            ) {
              hasUninspectedZipMetadata = true;
            } else nextOff = descStart + bodySz;
          }
        }
        expectedOffset = nextOff;
      }
    }
  }
  if (!hasUninspectedZipMetadata && expectedOffset !== cdOffset) {
    hasUninspectedZipMetadata = true;
  }

  const entries: StrictZipEntry[] = parsed.map((m) => ({
    comment: m.comment,
    compressedSize: m.compSize,
    compressionMethod: m.method,
    directory: m.directory,
    encrypted: m.encrypted,
    filename: m.filename,
    getData: async (opts) => {
      throwIfDocxAborted(opts?.signal);
      if (m.encrypted) {
        throw new Error(
          `Encrypted ZIP entry "${m.filename}" is not supported.`
        );
      }
      const maxEntryBytes = opts?.maxEntryBytes ?? DEFAULT_MAX_ENTRY_BYTES;
      const slice = rawBytes.subarray(m.dataStart, m.dataEnd);
      let data: Uint8Array;
      if (m.method === 0) {
        if (slice.byteLength > maxEntryBytes) {
          throw new Error(
            `ZIP entry "${m.filename}" exceeds maxEntryBytes (${String(maxEntryBytes)}).`
          );
        }
        data = new Uint8Array(slice);
        opts?.onprogress?.(data.byteLength);
      } else if (m.method === 8) {
        const inflated = await inflateDeflateRawBounded(slice, {
          maxCompressionRatio: Number.POSITIVE_INFINITY,
          maxEntryBytes,
          maxExpandedBytes: maxEntryBytes,
          minRatioCheckBytes: Number.POSITIVE_INFINITY,
          onprogress: opts?.onprogress,
          signal: opts?.signal,
        });
        if (!inflated.ok) throw new Error(inflated.message);
        ({ data } = inflated);
      } else {
        throw new Error(`Unsupported ZIP compression method ${m.method}.`);
      }
      if (strict && computeCrc32(data) !== m.expectedCrc) {
        throw new Error(`CRC-32 mismatch for ZIP entry "${m.filename}".`);
      }
      return data;
    },
    symlink: m.symlink,
    uncompressedSize: m.uncompSize,
  }));
  return { commentLength, entries, hasUninspectedZipMetadata };
};
