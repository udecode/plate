import {
  buildZipArchive,
  computeCrc32,
  type ZipArchiveEntry,
} from '../../internal/edge-zip';
import { throwIfDocxAborted } from './abort';

const UTF8_ENCODER = new TextEncoder();

const isValidZipExtraField = (
  headerId: number,
  bytes: Uint8Array,
  view: DataView,
  dataOffset: number,
  dataSize: number,
  rawNameBytes: Uint8Array,
  isCentral: boolean,
  hasZip64Sentinel: boolean
): boolean => {
  switch (headerId) {
    case 0x00_01: {
      return (
        hasZip64Sentinel &&
        dataSize <= 28 &&
        (dataSize % 8 === 0 || dataSize % 8 === 4)
      );
    }
    case 0x00_0a: {
      return (
        dataSize === 32 &&
        view.getUint32(dataOffset, true) === 0 &&
        view.getUint16(dataOffset + 4, true) === 0x00_01 &&
        view.getUint16(dataOffset + 6, true) === 24
      );
    }
    case 0x54_55: {
      if (dataSize < 1 || dataSize > 13) return false;
      const flags = bytes[dataOffset];
      if ((flags & ~0x07) !== 0) return false;
      if (isCentral) return dataSize === 1 || dataSize === 5;
      const flagBits = (flags & 1) + ((flags >> 1) & 1) + ((flags >> 2) & 1);
      return (dataSize - 1) % 4 === 0 && (dataSize - 1) / 4 <= flagBits;
    }
    case 0x70_75: {
      if (dataSize < 5 || bytes[dataOffset] !== 1) return false;
      if (view.getUint32(dataOffset + 1, true) !== computeCrc32(rawNameBytes)) {
        return false;
      }
      const unicodeBytes = bytes.subarray(
        dataOffset + 5,
        dataOffset + dataSize
      );
      return (
        unicodeBytes.length === rawNameBytes.length &&
        unicodeBytes.every((b, i) => b === rawNameBytes[i])
      );
    }
    case 0x78_75: {
      if (dataSize < 3 || bytes[dataOffset] !== 1) return false;
      const uidSize = bytes[dataOffset + 1];
      if (uidSize > 8 || 2 + uidSize >= dataSize) return false;
      const gidSize = bytes[dataOffset + 2 + uidSize];
      return gidSize <= 8 && 3 + uidSize + gidSize === dataSize;
    }
    case 0xa2_20: {
      if (isCentral || dataSize < 4) return false;
      const padVal = view.getUint16(dataOffset + 2, true);
      if (
        view.getUint16(dataOffset, true) !== 0xa0_28 ||
        (padVal !== 0x00_00 && padVal !== dataSize - 4)
      ) {
        return false;
      }
      for (let i = 4; i < dataSize; i += 1) {
        if (bytes[dataOffset + i] !== 0) return false;
      }
      return true;
    }
    default: {
      return false;
    }
  }
};

export const hasDisallowedExtraFields = (
  bytes: Uint8Array,
  view: DataView,
  start: number,
  length: number,
  rawNameBytes: Uint8Array,
  isCentral: boolean,
  hasZip64Sentinel: boolean
): boolean => {
  const end = start + length;
  if (end > bytes.byteLength) return true;
  let offset = start;
  while (offset < end) {
    if (offset + 4 > end) return true;
    const headerId = view.getUint16(offset, true);
    const dataSize = view.getUint16(offset + 2, true);
    offset += 4;
    if (
      offset + dataSize > end ||
      !isValidZipExtraField(
        headerId,
        bytes,
        view,
        offset,
        dataSize,
        rawNameBytes,
        isCentral,
        hasZip64Sentinel
      )
    ) {
      return true;
    }
    offset += dataSize;
  }
  return false;
};

export const parseZip64Extra = (
  view: DataView,
  extraStart: number,
  extraLen: number,
  needUncomp: boolean,
  needComp: boolean,
  needLocal: boolean
): {
  compressedSize?: number;
  localOffset?: number;
  uncompressedSize?: number;
} | null => {
  const end = extraStart + extraLen;
  let pos = extraStart;
  while (pos + 4 <= end) {
    const id = view.getUint16(pos, true);
    const sz = view.getUint16(pos + 2, true);
    pos += 4;
    if (pos + sz > end) return null;
    if (id === 0x00_01) {
      let cur = pos;
      const out: {
        compressedSize?: number;
        localOffset?: number;
        uncompressedSize?: number;
      } = {};
      const readU64 = () => {
        if (cur + 8 > pos + sz) return null;
        const val = Number(view.getBigUint64(cur, true));
        cur += 8;
        return val;
      };
      if (needUncomp) {
        const val = readU64();
        if (val === null) return null;
        out.uncompressedSize = val;
      }
      if (needComp) {
        const val = readU64();
        if (val === null) return null;
        out.compressedSize = val;
      }
      if (needLocal) {
        const val = readU64();
        if (val === null) return null;
        out.localOffset = val;
      }
      return out;
    }
    pos += sz;
  }
  return null;
};

const toDosDateTime = (date: Date) => {
  const year = Math.min(2107, Math.max(1980, date.getFullYear()));
  return {
    dosDate:
      ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
    dosTime:
      (date.getHours() << 11) |
      (date.getMinutes() << 5) |
      Math.floor(date.getSeconds() / 2),
  };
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
    const writePromise = writer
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
        if (value && value.byteLength > 0) {
          total += value.byteLength;
          chunks.push(value);
        }
      }
    } finally {
      reader.releaseLock();
    }
    await writePromise;

    if (total >= bytes.byteLength) return null;
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return out;
  } catch (error) {
    if (signal?.aborted) throw error;
    return null;
  }
};

/** Write a clean DEFLATE/STORE PKZIP Blob without extra fields or trailing comments. */
export const writeDeflateZipBlob = async (
  entries: ReadonlyMap<string, Uint8Array | string>,
  options: Readonly<{
    lastModDate: Date;
    mimeType: string;
    signal?: AbortSignal;
  }>
): Promise<Blob> => {
  throwIfDocxAborted(options.signal);
  const { dosDate, dosTime } = toDosDateTime(options.lastModDate);
  const canDeflate = typeof CompressionStream === 'function';
  const prepared: ZipArchiveEntry[] = [];

  for (const [name, value] of entries) {
    throwIfDocxAborted(options.signal);
    const rawBytes =
      typeof value === 'string' ? UTF8_ENCODER.encode(value) : value;
    const deflated = canDeflate
      ? await deflateRaw(rawBytes, options.signal)
      : null;
    prepared.push({
      compressedData: deflated ?? rawBytes,
      crc32: computeCrc32(rawBytes),
      method: deflated ? 8 : 0,
      name,
      uncompressedSize: rawBytes.byteLength,
    });
  }

  const bytes = buildZipArchive(prepared, { dosDate, dosTime });
  throwIfDocxAborted(options.signal);
  return new Blob([new Uint8Array(bytes)], { type: options.mimeType });
};
