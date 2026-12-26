import { crc32 as computeCrc32 } from '../../core/crc32';
import {
  buildZipArchive,
  findEocdOffset,
  inflateDeflateRawBounded,
  type ZipArchiveEntry,
} from '../../internal/edge-zip';
import { throwIfDocxAborted } from './abort';

const SIG_LFH = 0x04_03_4b_50;
const SIG_CDH = 0x02_01_4b_50;
const SIG_ZIP64_LOCATOR = 0x07_06_4b_50;
const SIG_ZIP64_EOCD = 0x06_06_4b_50;
const SIG_DATA_DESCRIPTOR = 0x08_07_4b_50;
const DEFAULT_MAX_ENTRY_BYTES = 32 * 1024 * 1024;

const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: false });

const toDosDateTime = (date: Date): { dosDate: number; dosTime: number } => {
  const year = Math.min(2107, Math.max(1980, date.getFullYear()));
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const seconds = Math.floor(date.getSeconds() / 2);

  return {
    dosDate: ((year - 1980) << 9) | (month << 5) | day,
    dosTime: (hours << 11) | (minutes << 5) | seconds,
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
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const writePromise = writer
      .write(copy)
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
    const crc32 = computeCrc32(rawBytes);
    const deflated = canDeflate
      ? await deflateRaw(rawBytes, options.signal)
      : null;

    prepared.push({
      compressedData: deflated ?? rawBytes,
      crc32,
      method: deflated ? 8 : 0,
      name,
      uncompressedSize: rawBytes.byteLength,
    });
  }

  const bytes = buildZipArchive(prepared, { dosDate, dosTime });
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  throwIfDocxAborted(options.signal);
  return new Blob([copy], { type: options.mimeType });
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
      if (!hasZip64Sentinel) return false;
      return dataSize <= 28 && (dataSize % 8 === 0 || dataSize % 8 === 4);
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
      if ((dataSize - 1) % 4 !== 0) return false;
      const flagBits = (flags & 1) + ((flags >> 1) & 1) + ((flags >> 2) & 1);
      return (dataSize - 1) / 4 <= flagBits;
    }
    case 0x70_75: {
      if (dataSize < 5 || bytes[dataOffset] !== 1) return false;
      const expectedCrc = view.getUint32(dataOffset + 1, true);
      if (expectedCrc !== computeCrc32(rawNameBytes)) return false;
      const unicodeBytes = bytes.subarray(
        dataOffset + 5,
        dataOffset + dataSize
      );
      if (unicodeBytes.length !== rawNameBytes.length) return false;
      for (let i = 0; i < unicodeBytes.length; i += 1) {
        if (unicodeBytes[i] !== rawNameBytes[i]) return false;
      }
      return true;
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
      const signature = view.getUint16(dataOffset, true);
      const padVal = view.getUint16(dataOffset + 2, true);
      const padBytes = dataSize - 4;
      if (
        signature !== 0xa0_28 ||
        (padVal !== 0x00_00 && padVal !== padBytes)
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

const hasDisallowedExtraFields = (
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
    if (offset + dataSize > end) return true;
    if (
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

const parseZip64Extra = (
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
      if (needUncomp) {
        if (cur + 8 > pos + sz) return null;
        out.uncompressedSize = Number(view.getBigUint64(cur, true));
        cur += 8;
      }
      if (needComp) {
        if (cur + 8 > pos + sz) return null;
        out.compressedSize = Number(view.getBigUint64(cur, true));
        cur += 8;
      }
      if (needLocal) {
        if (cur + 8 > pos + sz) return null;
        out.localOffset = Number(view.getBigUint64(cur, true));
      }
      return out;
    }
    pos += sz;
  }
  return null;
};

/**
 * Parse a PKZIP archive in a single pass, validating local headers, overlaps,
 * CRC-32, and uninspected ZIP metadata (comments, non-standard extra fields,
 * byte gaps, and bit-3 data descriptors).
 */
export const parseStrictZipArchive = (
  rawBytes: Uint8Array,
  options?: Readonly<{ strict?: boolean }>
): StrictZipArchive => {
  const strict = options?.strict ?? true;
  const len = rawBytes.byteLength;
  if (len < 22) {
    throw new Error('ZIP archive is truncated.');
  }

  const eocdOffset = findEocdOffset(rawBytes);
  if (eocdOffset === -1) {
    throw new Error('ZIP End of Central Directory not found.');
  }

  const view = new DataView(rawBytes.buffer, rawBytes.byteOffset, len);
  const diskNum = view.getUint16(eocdOffset + 4, true);
  const cdDisk = view.getUint16(eocdOffset + 6, true);
  const commentLength = view.getUint16(eocdOffset + 20, true);
  let totalEntries = view.getUint16(eocdOffset + 10, true);
  let cdSize = view.getUint32(eocdOffset + 12, true);
  let cdOffset = view.getUint32(eocdOffset + 16, true);
  let cdLimit = eocdOffset;
  let hasZip64 = false;
  let hasUninspectedZipMetadata = commentLength > 0;

  if (
    eocdOffset >= 20 &&
    view.getUint32(eocdOffset - 20, true) === SIG_ZIP64_LOCATOR
  ) {
    const zip64Offset = Number(view.getBigUint64(eocdOffset - 12, true));
    if (
      !Number.isSafeInteger(zip64Offset) ||
      zip64Offset < 0 ||
      zip64Offset + 56 > eocdOffset - 20 ||
      view.getUint32(zip64Offset, true) !== SIG_ZIP64_EOCD
    ) {
      throw new Error('Invalid ZIP64 EOCD.');
    }
    const z64Disk = view.getUint32(zip64Offset + 16, true);
    const z64CdDisk = view.getUint32(zip64Offset + 20, true);
    if (z64Disk !== 0 || z64CdDisk !== 0) {
      throw new Error('Multi-disk ZIP archives are not supported.');
    }
    const zip64RecordSize = Number(view.getBigUint64(zip64Offset + 4, true));
    if (zip64Offset + 12 + zip64RecordSize !== eocdOffset - 20) {
      hasUninspectedZipMetadata = true;
    }
    totalEntries = Number(view.getBigUint64(zip64Offset + 32, true));
    cdSize = Number(view.getBigUint64(zip64Offset + 40, true));
    cdOffset = Number(view.getBigUint64(zip64Offset + 48, true));
    cdLimit = zip64Offset;
    hasZip64 = true;
  }

  if (!hasZip64 && (diskNum !== 0 || cdDisk !== 0)) {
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
  if (cdOffset + cdSize !== cdLimit) {
    hasUninspectedZipMetadata = true;
  }

  type ParsedMeta = {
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

  const parsed: ParsedMeta[] = [];
  let cursor = cdOffset;
  const cdEnd = cdOffset + cdSize;

  for (let i = 0; i < totalEntries; i += 1) {
    if (cursor + 46 > cdEnd) {
      throw new Error('Truncated ZIP central directory entry.');
    }
    if (view.getUint32(cursor, true) !== SIG_CDH) {
      throw new Error('Invalid ZIP central directory signature.');
    }

    const versionMadeBy = view.getUint16(cursor + 4, true);
    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const expectedCrc = view.getUint32(cursor + 16, true);
    let compSize = view.getUint32(cursor + 20, true);
    let uncompSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const entryCommentLen = view.getUint16(cursor + 32, true);
    const diskStart = view.getUint16(cursor + 34, true);
    const externalAttr = view.getUint32(cursor + 38, true);
    let localHeaderOffset = view.getUint32(cursor + 42, true);

    const nameStart = cursor + 46;
    const extraStart = nameStart + nameLen;
    const commentStart = extraStart + extraLen;
    const nextCursor = commentStart + entryCommentLen;
    if (nextCursor > cdEnd) {
      throw new Error('ZIP central directory record overflows directory.');
    }

    const rawNameBytes = rawBytes.subarray(nameStart, extraStart);
    const hasCdZip64Sentinel =
      compSize === 0xff_ff_ff_ff ||
      localHeaderOffset === 0xff_ff_ff_ff ||
      uncompSize === 0xff_ff_ff_ff ||
      diskStart === 0xff_ff;

    if (
      entryCommentLen !== 0 ||
      hasDisallowedExtraFields(
        rawBytes,
        view,
        extraStart,
        extraLen,
        rawNameBytes,
        true,
        hasCdZip64Sentinel
      )
    ) {
      hasUninspectedZipMetadata = true;
    }

    if (
      uncompSize === 0xff_ff_ff_ff ||
      compSize === 0xff_ff_ff_ff ||
      localHeaderOffset === 0xff_ff_ff_ff
    ) {
      const z64 = parseZip64Extra(
        view,
        extraStart,
        extraLen,
        uncompSize === 0xff_ff_ff_ff,
        compSize === 0xff_ff_ff_ff,
        localHeaderOffset === 0xff_ff_ff_ff
      );
      if (!z64) throw new Error('Missing ZIP64 extra field.');
      if (z64.uncompressedSize !== undefined) uncompSize = z64.uncompressedSize;
      if (z64.compressedSize !== undefined) compSize = z64.compressedSize;
      if (z64.localOffset !== undefined) localHeaderOffset = z64.localOffset;
    }

    const filename = UTF8_DECODER.decode(rawNameBytes);
    const comment =
      entryCommentLen > 0
        ? UTF8_DECODER.decode(rawBytes.subarray(commentStart, nextCursor))
        : '';
    cursor = nextCursor;

    const directory = filename.endsWith('/');
    const encrypted = (flags & 0x00_01) !== 0;
    const hostOs = versionMadeBy >>> 8;
    const unixMode = (externalAttr >>> 16) & 0o17_0000;
    const symlink = hostOs === 3 && unixMode === 0o12_0000;

    if (
      !Number.isSafeInteger(localHeaderOffset) ||
      localHeaderOffset < 0 ||
      localHeaderOffset + 30 > cdOffset
    ) {
      throw new Error(`ZIP local header out of bounds for "${filename}".`);
    }
    if (view.getUint32(localHeaderOffset, true) !== SIG_LFH) {
      throw new Error(`Invalid ZIP local header signature for "${filename}".`);
    }

    const lfhMethod = view.getUint16(localHeaderOffset + 8, true);
    const lfhNameLen = view.getUint16(localHeaderOffset + 26, true);
    const lfhExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const lfhExtraStart = localHeaderOffset + 30 + lfhNameLen;
    const dataStart = lfhExtraStart + lfhExtraLen;
    const dataEnd = dataStart + compSize;

    if (dataEnd > cdOffset) {
      throw new Error(`ZIP entry data out of bounds for "${filename}".`);
    }

    const rawLocalNameBytes = rawBytes.subarray(
      localHeaderOffset + 30,
      lfhExtraStart
    );
    const hasLocalZip64Sentinel =
      view.getUint32(localHeaderOffset + 18, true) === 0xff_ff_ff_ff ||
      view.getUint32(localHeaderOffset + 22, true) === 0xff_ff_ff_ff;
    if (
      hasDisallowedExtraFields(
        rawBytes,
        view,
        lfhExtraStart,
        lfhExtraLen,
        rawLocalNameBytes,
        false,
        hasLocalZip64Sentinel
      )
    ) {
      hasUninspectedZipMetadata = true;
    }

    if (strict) {
      if (lfhMethod !== method) {
        throw new Error(`ZIP local header method mismatch for "${filename}".`);
      }
      const lfhName = UTF8_DECODER.decode(rawLocalNameBytes);
      if (lfhName !== filename) {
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
      directory,
      encrypted,
      expectedCrc,
      filename,
      flags,
      localHeaderOffset,
      method,
      symlink,
      uncompSize,
    });
  }

  if (cursor !== cdEnd) {
    hasUninspectedZipMetadata = true;
  }

  const ordered = [...parsed].sort(
    (a, b) => a.localHeaderOffset - b.localHeaderOffset
  );
  let expectedOffset = 0;
  for (let i = 0; i < ordered.length; i += 1) {
    const entry = ordered[i];
    if (strict && i > 0 && entry.localHeaderOffset < ordered[i - 1].dataEnd) {
      throw new Error(
        `Overlapping ZIP entry detected for "${entry.filename}".`
      );
    }
    if (!hasUninspectedZipMetadata) {
      if (entry.localHeaderOffset !== expectedOffset) {
        hasUninspectedZipMetadata = true;
      } else {
        let nextOffset = entry.dataEnd;
        if ((entry.flags & 0x00_08) !== 0) {
          const isZip64 =
            entry.compSize >= 0xff_ff_ff_ff ||
            entry.uncompSize >= 0xff_ff_ff_ff;
          const descriptorBodySize = isZip64 ? 20 : 12;
          const hasSig =
            nextOffset + 4 <= cdOffset &&
            view.getUint32(nextOffset, true) === SIG_DATA_DESCRIPTOR;
          const descStart = hasSig ? nextOffset + 4 : nextOffset;
          if (descStart + descriptorBodySize > cdOffset) {
            hasUninspectedZipMetadata = true;
          } else {
            const descCrc = view.getUint32(descStart, true);
            const descComp = isZip64
              ? Number(view.getBigUint64(descStart + 4, true))
              : view.getUint32(descStart + 4, true);
            const descUncomp = isZip64
              ? Number(view.getBigUint64(descStart + 12, true))
              : view.getUint32(descStart + 8, true);
            if (
              descCrc !== entry.expectedCrc ||
              descComp !== entry.compSize ||
              descUncomp !== entry.uncompSize
            ) {
              hasUninspectedZipMetadata = true;
            } else {
              nextOffset = descStart + descriptorBodySize;
            }
          }
        }
        expectedOffset = nextOffset;
      }
    }
  }
  if (!hasUninspectedZipMetadata && expectedOffset !== cdOffset) {
    hasUninspectedZipMetadata = true;
  }

  const entries: StrictZipEntry[] = parsed.map((meta) => ({
    comment: meta.comment,
    compressedSize: meta.compSize,
    compressionMethod: meta.method,
    directory: meta.directory,
    encrypted: meta.encrypted,
    filename: meta.filename,
    getData: async (opts) => {
      throwIfDocxAborted(opts?.signal);
      if (meta.encrypted) {
        throw new Error(
          `Encrypted ZIP entry "${meta.filename}" is not supported.`
        );
      }
      const maxEntryBytes = opts?.maxEntryBytes ?? DEFAULT_MAX_ENTRY_BYTES;
      const slice = rawBytes.subarray(meta.dataStart, meta.dataEnd);
      let data: Uint8Array;
      if (meta.method === 0) {
        if (slice.byteLength > maxEntryBytes) {
          throw new Error(
            `ZIP entry "${meta.filename}" exceeds maxEntryBytes (${String(maxEntryBytes)}).`
          );
        }
        data = new Uint8Array(slice);
        opts?.onprogress?.(data.byteLength);
      } else if (meta.method === 8) {
        const inflated = await inflateDeflateRawBounded(slice, {
          maxCompressionRatio: Number.POSITIVE_INFINITY,
          maxEntryBytes,
          maxExpandedBytes: maxEntryBytes,
          minRatioCheckBytes: Number.POSITIVE_INFINITY,
          onprogress: opts?.onprogress,
          signal: opts?.signal,
        });
        if (!inflated.ok) {
          throw new Error(inflated.message);
        }
        ({ data } = inflated);
      } else {
        throw new Error(`Unsupported ZIP compression method ${meta.method}.`);
      }
      if (strict && computeCrc32(data) !== meta.expectedCrc) {
        throw new Error(`CRC-32 mismatch for ZIP entry "${meta.filename}".`);
      }
      return data;
    },
    symlink: meta.symlink,
    uncompressedSize: meta.uncompSize,
  }));

  return { commentLength, entries, hasUninspectedZipMetadata };
};
