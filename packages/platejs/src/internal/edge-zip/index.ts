const UTF8_ENCODER = new TextEncoder();

const ZIP_LFH_SIG = 0x04_03_4b_50;
const ZIP_CDH_SIG = 0x02_01_4b_50;
const ZIP_EOCD_SIG = 0x06_05_4b_50;
const ZIP_UTF8_FLAG = 0x08_00;
const ZIP_DOS_TIME = 0x00_00;
const ZIP_DOS_DATE = 0x00_21;

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xed_b8_83_20 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }

  return table;
})();

/** Entry payload for pure-TS PKZIP STORE archive generation. */
export type StoredZipEntry = Readonly<{
  data: Uint8Array;
  name: string;
}>;

/** Prepared entry payload for pure-TS PKZIP STORE or DEFLATE archive generation. */
export type ZipArchiveEntry = Readonly<{
  compressedData: Uint8Array;
  crc32: number;
  method: 0 | 8;
  name: string;
  uncompressedSize: number;
}>;

const MAX_UINT16 = 0xff_ff;
const MAX_UINT32 = 0xff_ff_ff_ff;

/** Pure ES2023+DOM IEEE 802.3 CRC-32 checksum with zero Node dependencies. */
export function computeCrc32(bytes: Uint8Array): number {
  let crc = 0xff_ff_ff_ff;
  for (const byte of bytes) {
    crc = (CRC32_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)) >>> 0;
  }

  return (crc ^ 0xff_ff_ff_ff) >>> 0;
}

/**
 * Pure ES2023+DOM PKZIP archive builder supporting STORE (0) and DEFLATE (8)
 * entries with strict 16/32-bit header bounds validation.
 */
export function buildZipArchive(
  entries: readonly ZipArchiveEntry[],
  options?: Readonly<{ dosDate?: number; dosTime?: number }>
): Uint8Array {
  if (entries.length > MAX_UINT16) {
    throw new RangeError(
      `ZIP entry count ${String(entries.length)} exceeds 16-bit header limit.`
    );
  }
  const dosDate = options?.dosDate ?? ZIP_DOS_DATE;
  const dosTime = options?.dosTime ?? ZIP_DOS_TIME;

  const prepared = entries.map((entry) => {
    const nameBytes = UTF8_ENCODER.encode(entry.name);
    if (nameBytes.byteLength > MAX_UINT16) {
      throw new RangeError(
        `ZIP entry name length ${String(nameBytes.byteLength)} exceeds 16-bit header limit.`
      );
    }
    if (
      entry.compressedData.byteLength > MAX_UINT32 ||
      entry.uncompressedSize > MAX_UINT32
    ) {
      throw new RangeError(
        `ZIP entry "${entry.name}" size exceeds 32-bit header limit.`
      );
    }

    return {
      compBytes: entry.compressedData,
      crc: entry.crc32 >>> 0,
      method: entry.method,
      nameBytes,
      offset: 0,
      uncompLen: entry.uncompressedSize,
    };
  });

  let localTotal = 0;
  let cdTotal = 0;
  for (const item of prepared) {
    if (localTotal > MAX_UINT32) {
      throw new RangeError(
        'ZIP local header offset exceeds 32-bit header limit.'
      );
    }
    item.offset = localTotal;
    localTotal += 30 + item.nameBytes.byteLength + item.compBytes.byteLength;
    cdTotal += 46 + item.nameBytes.byteLength;
  }
  if (localTotal > MAX_UINT32 || cdTotal > MAX_UINT32) {
    throw new RangeError(
      'ZIP central directory bounds exceed 32-bit header limit.'
    );
  }

  const out = new Uint8Array(localTotal + cdTotal + 22);
  const view = new DataView(out.buffer);
  let cursor = 0;

  for (const item of prepared) {
    view.setUint32(cursor, ZIP_LFH_SIG, true);
    view.setUint16(cursor + 4, 20, true);
    view.setUint16(cursor + 6, ZIP_UTF8_FLAG, true);
    view.setUint16(cursor + 8, item.method, true);
    view.setUint16(cursor + 10, dosTime, true);
    view.setUint16(cursor + 12, dosDate, true);
    view.setUint32(cursor + 14, item.crc, true);
    view.setUint32(cursor + 18, item.compBytes.byteLength, true);
    view.setUint32(cursor + 22, item.uncompLen, true);
    view.setUint16(cursor + 26, item.nameBytes.byteLength, true);
    view.setUint16(cursor + 28, 0, true);
    out.set(item.nameBytes, cursor + 30);
    out.set(item.compBytes, cursor + 30 + item.nameBytes.byteLength);
    cursor += 30 + item.nameBytes.byteLength + item.compBytes.byteLength;
  }

  const cdStart = cursor;
  for (const item of prepared) {
    view.setUint32(cursor, ZIP_CDH_SIG, true);
    view.setUint16(cursor + 4, 20, true);
    view.setUint16(cursor + 6, 20, true);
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
    out.set(item.nameBytes, cursor + 46);
    cursor += 46 + item.nameBytes.byteLength;
  }

  view.setUint32(cursor, ZIP_EOCD_SIG, true);
  view.setUint16(cursor + 4, 0, true);
  view.setUint16(cursor + 6, 0, true);
  view.setUint16(cursor + 8, prepared.length, true);
  view.setUint16(cursor + 10, prepared.length, true);
  view.setUint32(cursor + 12, cdTotal, true);
  view.setUint32(cursor + 16, cdStart, true);
  view.setUint16(cursor + 20, 0, true);

  return out;
}

/**
 * Pure ES2023+DOM deterministic PKZIP STORE archive builder with UTF-8 filenames
 * and fixed DOS timestamp (1980-01-01 00:00:00).
 */
export function buildStoredZip(entries: readonly StoredZipEntry[]): Uint8Array {
  return buildZipArchive(
    entries.map((entry) => ({
      compressedData: entry.data,
      crc32: computeCrc32(entry.data),
      method: 0,
      name: entry.name,
      uncompressedSize: entry.data.byteLength,
    }))
  );
}

/** Locate the End of Central Directory (EOCD) signature scanning backwards with exact trailing length. */
export function findEocdOffset(bytes: Uint8Array): number {
  if (bytes.byteLength < 22) return -1;
  const minPos = Math.max(0, bytes.byteLength - 65_557);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let pos = bytes.byteLength - 22; pos >= minPos; pos -= 1) {
    if (view.getUint32(pos, true) === ZIP_EOCD_SIG) {
      const commentLen = view.getUint16(pos + 20, true);
      if (pos + 22 + commentLen === bytes.byteLength) {
        return pos;
      }
    }
  }
  return -1;
}

export type BoundedDeflateOptions = Readonly<{
  aggregateCompressedBasis?: number;
  entryCompressedBasis?: number;
  maxCompressionRatio: number;
  maxEntryBytes: number;
  maxExpandedBytes: number;
  minRatioCheckBytes: number;
  onprogress?: (entryBytes: number) => void;
  signal?: AbortSignal;
  totalExpandedBefore?: number;
}>;

export type BoundedDeflateResult =
  | Readonly<{ data: Uint8Array; ok: true }>
  | Readonly<{
      kind:
        | 'aggregate-ratio'
        | 'entry-bytes'
        | 'entry-ratio'
        | 'expanded-bytes'
        | 'invalid'
        | 'unavailable';
      message: string;
      ok: false;
    }>;

/**
 * Pure ES2023+DOM streaming raw-DEFLATE inflater enforcing per-entry byte,
 * cumulative expanded byte, and compression-ratio zip-bomb guards per chunk.
 */
export async function inflateDeflateRawBounded(
  compressed: Uint8Array,
  options: BoundedDeflateOptions
): Promise<BoundedDeflateResult> {
  if (typeof DecompressionStream !== 'function') {
    return {
      kind: 'unavailable',
      message: 'Web DecompressionStream is unavailable in this runtime.',
      ok: false,
    };
  }

  const SLICE_SIZE = 4096;
  let offset = 0;
  const sourceStream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= compressed.byteLength) {
        controller.close();
        return;
      }
      const end = Math.min(offset + SLICE_SIZE, compressed.byteLength);
      const chunk = new Uint8Array(end - offset);
      chunk.set(compressed.subarray(offset, end));
      offset = end;
      controller.enqueue(chunk);
    },
  });

  const ds = new DecompressionStream('deflate-raw');
  const piped = sourceStream.pipeThrough(
    ds as unknown as ReadableWritablePair<Uint8Array, Uint8Array>
  );
  const reader = piped.getReader();

  const chunks: Uint8Array[] = [];
  let entryBytes = 0;
  const totalExpandedBefore = options.totalExpandedBefore ?? 0;
  const entryDenom = Math.max(
    1,
    compressed.byteLength,
    options.entryCompressedBasis ?? 0
  );
  const aggregateDenom =
    options.aggregateCompressedBasis !== undefined
      ? Math.max(1, options.aggregateCompressedBasis)
      : undefined;

  try {
    while (true) {
      if (options.signal?.aborted) {
        await reader.cancel().catch(() => {});
        throw (
          options.signal.reason ?? new DOMException('Aborted', 'AbortError')
        );
      }
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      entryBytes += value.byteLength;
      const totalExpanded = totalExpandedBefore + entryBytes;
      options.onprogress?.(entryBytes);

      if (entryBytes > options.maxEntryBytes) {
        await reader.cancel().catch(() => {});
        return {
          kind: 'entry-bytes',
          message: `ZIP entry expanded beyond maxEntryBytes (${String(options.maxEntryBytes)}).`,
          ok: false,
        };
      }
      if (totalExpanded > options.maxExpandedBytes) {
        await reader.cancel().catch(() => {});
        return {
          kind: 'expanded-bytes',
          message: `ZIP archive expanded beyond maxExpandedBytes (${String(options.maxExpandedBytes)}).`,
          ok: false,
        };
      }
      if (
        entryBytes >= options.minRatioCheckBytes &&
        entryBytes > entryDenom * options.maxCompressionRatio
      ) {
        await reader.cancel().catch(() => {});
        return {
          kind: 'entry-ratio',
          message: `ZIP entry compression ratio exceeded ${String(options.maxCompressionRatio)}:1.`,
          ok: false,
        };
      }
      if (
        aggregateDenom !== undefined &&
        totalExpanded >= options.minRatioCheckBytes &&
        totalExpanded > aggregateDenom * options.maxCompressionRatio
      ) {
        await reader.cancel().catch(() => {});
        return {
          kind: 'aggregate-ratio',
          message: `Aggregate ZIP compression ratio exceeded ${String(options.maxCompressionRatio)}:1.`,
          ok: false,
        };
      }

      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    if (
      options.signal?.aborted ||
      (options.onprogress &&
        error instanceof Error &&
        error.name === 'DocxPackageError')
    ) {
      throw error;
    }
    return {
      kind: 'invalid',
      message: 'Failed to decompress DEFLATE ZIP entry.',
      ok: false,
    };
  } finally {
    reader.releaseLock();
  }

  const out = new Uint8Array(entryBytes);
  let pos = 0;
  for (const chunk of chunks) {
    out.set(chunk, pos);
    pos += chunk.byteLength;
  }
  return { data: out, ok: true };
}
