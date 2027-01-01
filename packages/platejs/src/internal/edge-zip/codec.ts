export const ZIP_EOCD_SIG = 0x06_05_4b_50;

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

/** Pure ES2023+DOM IEEE 802.3 CRC-32 checksum with zero Node dependencies. */
export function computeCrc32(bytes: Uint8Array): number {
  let crc = 0xff_ff_ff_ff;
  for (const byte of bytes) {
    crc = (CRC32_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)) >>> 0;
  }

  return (crc ^ 0xff_ff_ff_ff) >>> 0;
}

export const sizeOf = (parts: readonly Uint8Array[]) =>
  parts.reduce((sum, part) => sum + part.byteLength, 0);
export function joinBytes(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(sizeOf(parts));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.byteLength;
  }
  return out;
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

type BoundedDeflateOptions = Readonly<{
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

type BoundedDeflateFailure = Readonly<{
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
type BoundedDeflateResult =
  | BoundedDeflateFailure
  | Readonly<{ data: Uint8Array; ok: true }>;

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
  const { maxCompressionRatio, maxEntryBytes, maxExpandedBytes } = options;
  const isOver = (bytes: number, basis = Infinity) =>
    bytes >= options.minRatioCheckBytes &&
    bytes > Math.max(1, basis) * maxCompressionRatio;
  const entryBasis = Math.max(
    compressed.byteLength,
    options.entryCompressedBasis ?? 0
  );
  const refusalOf = (total: number): BoundedDeflateResult | null => {
    const refuse = (kind: BoundedDeflateFailure['kind'], message: string) => ({
      kind,
      message,
      ok: false as const,
    });
    if (entryBytes > maxEntryBytes) {
      return refuse(
        'entry-bytes',
        `ZIP entry expanded beyond maxEntryBytes (${maxEntryBytes}).`
      );
    }
    if (total > maxExpandedBytes) {
      return refuse(
        'expanded-bytes',
        `ZIP archive expanded beyond maxExpandedBytes (${maxExpandedBytes}).`
      );
    }
    if (isOver(entryBytes, entryBasis)) {
      return refuse(
        'entry-ratio',
        `ZIP entry compression ratio exceeded ${maxCompressionRatio}:1.`
      );
    }
    return isOver(total, options.aggregateCompressedBasis)
      ? refuse(
          'aggregate-ratio',
          `Aggregate ZIP compression ratio exceeded ${maxCompressionRatio}:1.`
        )
      : null;
  };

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
      options.onprogress?.(entryBytes);
      const refusal = refusalOf(
        (options.totalExpandedBefore ?? 0) + entryBytes
      );
      if (refusal) {
        await reader.cancel().catch(() => {});
        return refusal;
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

  return { data: joinBytes(chunks), ok: true };
}
