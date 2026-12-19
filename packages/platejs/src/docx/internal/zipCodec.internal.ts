import { crc32 as computeCrc32 } from '../../core/crc32';
import { createZipArchive } from '../zip';
import { throwIfDocxAborted } from './abort';

const SIG_LFH = 0x04_03_4b_50;
const SIG_CDH = 0x02_01_4b_50;
const SIG_EOCD = 0x06_05_4b_50;
const SIG_ZIP64_LOCATOR = 0x07_06_4b_50;
const SIG_ZIP64_EOCD = 0x06_06_4b_50;
const ZIP_UTF8_FLAG = 0x08_00;
const ZIP_VERSION = 20;
const MAX_EOCD_COMMENT = 65_535;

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

const inflateRawBounded = async (
  compressed: Uint8Array,
  options: Readonly<{
    onprogress?: (bytes: number) => void;
    signal?: AbortSignal;
  }>
): Promise<Uint8Array> => {
  if (typeof DecompressionStream !== 'function') {
    throw new Error('DecompressionStream is unavailable for DEFLATE ZIP data.');
  }
  throwIfDocxAborted(options.signal);
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  const reader = ds.readable.getReader();
  const copy = new Uint8Array(compressed.byteLength);
  copy.set(compressed);
  const writePromise = writer
    .write(copy)
    .then(() => writer.close())
    .catch(() => {});

  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      throwIfDocxAborted(options.signal);
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        total += value.byteLength;
        options.onprogress?.(total);
        chunks.push(value);
      }
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    await writer.abort().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  await writePromise;

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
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
  if (typeof CompressionStream !== 'function') {
    const storeEntries = Array.from(entries.entries(), ([name, raw]) => ({
      data: typeof raw === 'string' ? UTF8_ENCODER.encode(raw) : raw,
      name,
    }));
    const bytes = createZipArchive(storeEntries);
    const out = new Uint8Array(bytes.byteLength);
    out.set(bytes);
    return new Blob([out], { type: options.mimeType });
  }
  const { dosDate, dosTime } = toDosDateTime(options.lastModDate);

  const prepared: Array<{
    compBytes: Uint8Array;
    crc: number;
    method: number;
    nameBytes: Uint8Array;
    offset: number;
    uncompLen: number;
  }> = [];

  for (const [name, value] of entries) {
    throwIfDocxAborted(options.signal);
    const rawBytes =
      typeof value === 'string' ? UTF8_ENCODER.encode(value) : value;
    const nameBytes = UTF8_ENCODER.encode(name);
    const crc = computeCrc32(rawBytes);
    const deflated = await deflateRaw(rawBytes, options.signal);
    const compBytes = deflated ?? rawBytes;
    const method = deflated ? 8 : 0;

    prepared.push({
      compBytes,
      crc,
      method,
      nameBytes,
      offset: 0,
      uncompLen: rawBytes.byteLength,
    });
  }

  let localTotal = 0;
  let cdTotal = 0;
  for (const item of prepared) {
    item.offset = localTotal;
    localTotal += 30 + item.nameBytes.byteLength + item.compBytes.byteLength;
    cdTotal += 46 + item.nameBytes.byteLength;
  }

  const out = new Uint8Array(localTotal + cdTotal + 22);
  const view = new DataView(out.buffer);
  let cursor = 0;

  for (const item of prepared) {
    view.setUint32(cursor, SIG_LFH, true);
    view.setUint16(cursor + 4, ZIP_VERSION, true);
    view.setUint16(cursor + 6, ZIP_UTF8_FLAG, true);
    view.setUint16(cursor + 8, item.method, true);
    view.setUint16(cursor + 10, dosTime, true);
    view.setUint16(cursor + 12, dosDate, true);
    view.setUint32(cursor + 14, item.crc, true);
    view.setUint32(cursor + 18, item.compBytes.byteLength, true);
    view.setUint32(cursor + 22, item.uncompLen, true);
    view.setUint16(cursor + 26, item.nameBytes.byteLength, true);
    view.setUint16(cursor + 28, 0, true);
    cursor += 30;
    out.set(item.nameBytes, cursor);
    cursor += item.nameBytes.byteLength;
    out.set(item.compBytes, cursor);
    cursor += item.compBytes.byteLength;
  }

  const cdStart = cursor;
  for (const item of prepared) {
    view.setUint32(cursor, SIG_CDH, true);
    view.setUint16(cursor + 4, ZIP_VERSION, true);
    view.setUint16(cursor + 6, ZIP_VERSION, true);
    view.setUint16(cursor + 8, ZIP_UTF8_FLAG, true);
    view.setUint16(cursor + 10, item.method, true);
    view.setUint16(cursor + 12, dosTime, true);
    view.setUint16(cursor + 14, dosDate, true);
    view.setUint32(cursor + 16, item.crc, true);
    view.setUint32(cursor + 20, item.compBytes.byteLength, true);
    view.setUint32(cursor + 24, item.uncompLen, true);
    view.setUint16(cursor + 28, item.nameBytes.byteLength, true);
    view.setUint16(cursor + 30, 0, true);
    view.setUint16(cursor + 32, 0, true);
    view.setUint16(cursor + 34, 0, true);
    view.setUint16(cursor + 36, 0, true);
    view.setUint32(cursor + 38, 0, true);
    view.setUint32(cursor + 42, item.offset, true);
    cursor += 46;
    out.set(item.nameBytes, cursor);
    cursor += item.nameBytes.byteLength;
  }

  view.setUint32(cursor, SIG_EOCD, true);
  view.setUint16(cursor + 4, 0, true);
  view.setUint16(cursor + 6, 0, true);
  view.setUint16(cursor + 8, prepared.length, true);
  view.setUint16(cursor + 10, prepared.length, true);
  view.setUint32(cursor + 12, cdTotal, true);
  view.setUint32(cursor + 16, cdStart, true);
  view.setUint16(cursor + 20, 0, true);

  throwIfDocxAborted(options.signal);
  return new Blob([out], { type: options.mimeType });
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
}>;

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

/** Parse a PKZIP archive strictly, checking local headers, overlaps, and CRC-32. */
export const parseStrictZipArchive = (
  rawBytes: Uint8Array,
  options?: Readonly<{ strict?: boolean }>
): StrictZipArchive => {
  const strict = options?.strict ?? true;
  const len = rawBytes.byteLength;
  if (len < 22) {
    throw new Error('ZIP archive is truncated.');
  }

  const view = new DataView(rawBytes.buffer, rawBytes.byteOffset, len);
  const minEocd = Math.max(0, len - 22 - MAX_EOCD_COMMENT);
  let eocdOffset = -1;
  for (let pos = len - 22; pos >= minEocd; pos -= 1) {
    if (view.getUint32(pos, true) === SIG_EOCD) {
      const commentLen = view.getUint16(pos + 20, true);
      if (pos + 22 + commentLen === len) {
        eocdOffset = pos;
        break;
      }
    }
  }
  if (eocdOffset === -1) {
    throw new Error('ZIP End of Central Directory not found.');
  }

  const diskNum = view.getUint16(eocdOffset + 4, true);
  const cdDisk = view.getUint16(eocdOffset + 6, true);
  const commentLength = view.getUint16(eocdOffset + 20, true);
  let totalEntries = view.getUint16(eocdOffset + 10, true);
  let cdSize = view.getUint32(eocdOffset + 12, true);
  let cdOffset = view.getUint32(eocdOffset + 16, true);
  let cdLimit = eocdOffset;
  let hasZip64 = false;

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

  type ParsedMeta = {
    comment: string;
    compSize: number;
    dataEnd: number;
    dataStart: number;
    directory: boolean;
    encrypted: boolean;
    expectedCrc: number;
    filename: string;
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
    const externalAttr = view.getUint32(cursor + 38, true);
    let localHeaderOffset = view.getUint32(cursor + 42, true);

    const nameStart = cursor + 46;
    const extraStart = nameStart + nameLen;
    const commentStart = extraStart + extraLen;
    const nextCursor = commentStart + entryCommentLen;
    if (nextCursor > cdEnd) {
      throw new Error('ZIP central directory record overflows directory.');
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

    const filename = UTF8_DECODER.decode(
      rawBytes.subarray(nameStart, extraStart)
    );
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
    const dataStart = localHeaderOffset + 30 + lfhNameLen + lfhExtraLen;
    const dataEnd = dataStart + compSize;

    if (dataEnd > cdOffset) {
      throw new Error(`ZIP entry data out of bounds for "${filename}".`);
    }

    if (strict) {
      if (lfhMethod !== method) {
        throw new Error(`ZIP local header method mismatch for "${filename}".`);
      }
      const lfhName = UTF8_DECODER.decode(
        rawBytes.subarray(
          localHeaderOffset + 30,
          localHeaderOffset + 30 + lfhNameLen
        )
      );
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
      localHeaderOffset,
      method,
      symlink,
      uncompSize,
    });
  }

  if (strict && parsed.length > 1) {
    const ordered = [...parsed].sort(
      (a, b) => a.localHeaderOffset - b.localHeaderOffset
    );
    for (let i = 1; i < ordered.length; i += 1) {
      if (ordered[i].localHeaderOffset < ordered[i - 1].dataEnd) {
        throw new Error(
          `Overlapping ZIP entry detected for "${ordered[i].filename}".`
        );
      }
    }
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
      const slice = rawBytes.subarray(meta.dataStart, meta.dataEnd);
      let data: Uint8Array;
      if (meta.method === 0) {
        data = new Uint8Array(slice);
        opts?.onprogress?.(data.byteLength);
      } else if (meta.method === 8) {
        data = await inflateRawBounded(slice, {
          onprogress: opts?.onprogress,
          signal: opts?.signal,
        });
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

  return { commentLength, entries };
};
