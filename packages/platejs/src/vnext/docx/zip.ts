/**
 * Pure TypeScript PKZIP / OPC archive reader & writer with zero DOM, Node, or external deps.
 * Writer emits deterministic STORE-mode OPC ZIP archives (valid PK\x03\x04 headers + CRC32).
 * Reader supports STORE (0) and DEFLATE (8) with streaming zip-bomb / resource-limit enforcement.
 */

import { crc32 } from '../core/crc32';

export interface ZipEntryInput {
  readonly data: Uint8Array;
  readonly name: string;
}

export interface ZipReadLimits {
  readonly maxCompressionRatio: number;
  readonly maxEntries: number;
  readonly maxEntryBytes: number;
  readonly maxExpandedBytes: number;
  readonly maxInputBytes: number;
}

type ZipReadError =
  | Readonly<{
      actual: number;
      code: 'limit-exceeded';
      limit:
        | 'maxCompressionRatio'
        | 'maxEntries'
        | 'maxEntryBytes'
        | 'maxExpandedBytes'
        | 'maxInputBytes';
      maximum: number;
      message: string;
      part?: string;
    }>
  | Readonly<{
      code: 'decode-failed' | 'invalid-package';
      message: string;
      part?: string;
    }>;

export type ZipReadResult =
  | Readonly<{
      entries: ReadonlyMap<string, Uint8Array>;
      ok: true;
      totalExpandedBytes: number;
    }>
  | Readonly<{
      error: ZipReadError;
      ok: false;
    }>;

const SIG_LOCAL_FILE_HEADER = 0x04_03_4b_50;
const SIG_CENTRAL_DIR_HEADER = 0x02_01_4b_50;
const SIG_EOCD = 0x06_05_4b_50;
const ZIP_UTF8_FLAG = 0x08_00;
const ZIP_VERSION = 20;
const ZIP_DOS_DATE = 0x00_21;
const MAX_EOCD_COMMENT = 65_535;
const RATIO_MIN_BYTES = 4096;

const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: false });

/** Creates a valid uncompressed (STORE) PKZIP archive suitable for OOXML/OPC `.docx` packages. */
export function createZipArchive(
  entries: readonly ZipEntryInput[]
): Uint8Array {
  const encodedEntries = entries.map((entry) => {
    const nameBytes = UTF8_ENCODER.encode(entry.name);
    const checksum = crc32(entry.data);
    return {
      checksum,
      data: entry.data,
      nameBytes,
    };
  });

  let localTotal = 0;
  let centralTotal = 0;
  for (const e of encodedEntries) {
    localTotal += 30 + e.nameBytes.byteLength + e.data.byteLength;
    centralTotal += 46 + e.nameBytes.byteLength;
  }

  const totalSize = localTotal + centralTotal + 22;
  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);

  const offsets: number[] = [];
  let cursor = 0;

  for (const e of encodedEntries) {
    offsets.push(cursor);
    view.setUint32(cursor, SIG_LOCAL_FILE_HEADER, true);
    view.setUint16(cursor + 4, ZIP_VERSION, true);
    view.setUint16(cursor + 6, ZIP_UTF8_FLAG, true);
    view.setUint16(cursor + 8, 0, true);
    view.setUint16(cursor + 10, 0, true);
    view.setUint16(cursor + 12, ZIP_DOS_DATE, true);
    view.setUint32(cursor + 14, e.checksum, true);
    view.setUint32(cursor + 18, e.data.byteLength, true);
    view.setUint32(cursor + 22, e.data.byteLength, true);
    view.setUint16(cursor + 26, e.nameBytes.byteLength, true);
    view.setUint16(cursor + 28, 0, true);
    cursor += 30;
    out.set(e.nameBytes, cursor);
    cursor += e.nameBytes.byteLength;
    out.set(e.data, cursor);
    cursor += e.data.byteLength;
  }

  const cdOffset = cursor;
  for (let i = 0; i < encodedEntries.length; i += 1) {
    const e = encodedEntries[i];
    view.setUint32(cursor, SIG_CENTRAL_DIR_HEADER, true);
    view.setUint16(cursor + 4, ZIP_VERSION, true);
    view.setUint16(cursor + 6, ZIP_VERSION, true);
    view.setUint16(cursor + 8, ZIP_UTF8_FLAG, true);
    view.setUint16(cursor + 10, 0, true);
    view.setUint16(cursor + 12, 0, true);
    view.setUint16(cursor + 14, ZIP_DOS_DATE, true);
    view.setUint32(cursor + 16, e.checksum, true);
    view.setUint32(cursor + 20, e.data.byteLength, true);
    view.setUint32(cursor + 24, e.data.byteLength, true);
    view.setUint16(cursor + 28, e.nameBytes.byteLength, true);
    view.setUint16(cursor + 30, 0, true);
    view.setUint16(cursor + 32, 0, true);
    view.setUint16(cursor + 34, 0, true);
    view.setUint16(cursor + 36, 0, true);
    view.setUint32(cursor + 38, 0, true);
    view.setUint32(cursor + 42, offsets[i], true);
    cursor += 46;
    out.set(e.nameBytes, cursor);
    cursor += e.nameBytes.byteLength;
  }

  const cdSize = cursor - cdOffset;
  view.setUint32(cursor, SIG_EOCD, true);
  view.setUint16(cursor + 4, 0, true);
  view.setUint16(cursor + 6, 0, true);
  view.setUint16(cursor + 8, encodedEntries.length, true);
  view.setUint16(cursor + 10, encodedEntries.length, true);
  view.setUint32(cursor + 12, cdSize, true);
  view.setUint32(cursor + 16, cdOffset, true);
  view.setUint16(cursor + 20, 0, true);

  return out;
}

function isSafeZipEntryName(name: string): boolean {
  if (
    name.length === 0 ||
    name.length > 1024 ||
    name.startsWith('/') ||
    name.includes('\\') ||
    name.includes('\0')
  ) {
    return false;
  }
  const parts = name.split('/');
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    if (
      part === '..' ||
      part === '.' ||
      (part === '' && i < parts.length - 1)
    ) {
      return false;
    }
  }
  return true;
}

async function inflateRawBounded(
  compressed: Uint8Array,
  maxBytes: number
): Promise<
  | { readonly data: Uint8Array; readonly ok: true }
  | {
      readonly actual: number;
      readonly ok: false;
      readonly reason: 'decode-failed' | 'limit';
    }
> {
  if (typeof DecompressionStream !== 'function') {
    return { actual: 0, ok: false, reason: 'decode-failed' };
  }
  try {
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
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          total += value.byteLength;
          if (total > maxBytes) {
            await reader.cancel().catch(() => {});
            await writer.abort().catch(() => {});
            return { actual: total, ok: false, reason: 'limit' };
          }
          chunks.push(value);
        }
      }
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
    return { data: out, ok: true };
  } catch {
    return { actual: 0, ok: false, reason: 'decode-failed' };
  }
}

interface ParsedZipEntryMeta {
  readonly compSize: number;
  readonly dataEnd: number;
  readonly dataStart: number;
  readonly expectedCrc: number;
  readonly localHeaderOffset: number;
  readonly method: number;
  readonly name: string;
  readonly uncompSize: number;
}

/** Reads and validates a PKZIP archive while strictly enforcing size, entry, expansion, and ratio limits. */
export async function readZipArchive(
  bytes: Uint8Array,
  limits: ZipReadLimits
): Promise<ZipReadResult> {
  if (bytes.byteLength > limits.maxInputBytes) {
    return {
      error: {
        actual: bytes.byteLength,
        code: 'limit-exceeded',
        limit: 'maxInputBytes',
        maximum: limits.maxInputBytes,
        message: `DOCX input size (${bytes.byteLength} bytes) exceeds maxInputBytes (${limits.maxInputBytes}).`,
      },
      ok: false,
    };
  }

  if (bytes.byteLength < 22) {
    return {
      error: {
        code: 'invalid-package',
        message: 'Input is too small to be a valid ZIP/DOCX archive.',
      },
      ok: false,
    };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const firstSig = view.getUint32(0, true);
  if (firstSig !== SIG_LOCAL_FILE_HEADER && firstSig !== SIG_EOCD) {
    return {
      error: {
        code: 'invalid-package',
        message:
          'Input does not start with a valid ZIP/PK signature (0x50 0x4B 0x03 0x04).',
      },
      ok: false,
    };
  }

  const minEocd = Math.max(0, bytes.byteLength - 22 - MAX_EOCD_COMMENT);
  let eocdOffset = -1;
  for (let pos = bytes.byteLength - 22; pos >= minEocd; pos -= 1) {
    if (view.getUint32(pos, true) === SIG_EOCD) {
      const commentLen = view.getUint16(pos + 20, true);
      if (pos + 22 + commentLen === bytes.byteLength) {
        eocdOffset = pos;
        break;
      }
    }
  }

  if (eocdOffset === -1) {
    return {
      error: {
        code: 'invalid-package',
        message: 'Corrupt ZIP archive: End of Central Directory not found.',
      },
      ok: false,
    };
  }

  const diskNum = view.getUint16(eocdOffset + 4, true);
  const cdDisk = view.getUint16(eocdOffset + 6, true);
  const entriesOnDisk = view.getUint16(eocdOffset + 8, true);
  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);

  if (
    diskNum !== 0 ||
    cdDisk !== 0 ||
    entriesOnDisk !== totalEntries ||
    totalEntries === 0xff_ff ||
    cdSize === 0xff_ff_ff_ff ||
    cdOffset === 0xff_ff_ff_ff
  ) {
    return {
      error: {
        code: 'invalid-package',
        message:
          'Unsupported multi-disk or ZIP64 archive in DOCX package reader.',
      },
      ok: false,
    };
  }

  if (totalEntries > limits.maxEntries) {
    return {
      error: {
        actual: totalEntries,
        code: 'limit-exceeded',
        limit: 'maxEntries',
        maximum: limits.maxEntries,
        message: `DOCX archive entry count (${totalEntries}) exceeds maxEntries (${limits.maxEntries}).`,
      },
      ok: false,
    };
  }

  if (cdOffset + cdSize > eocdOffset) {
    return {
      error: {
        code: 'invalid-package',
        message: 'Corrupt ZIP archive: central directory exceeds bounds.',
      },
      ok: false,
    };
  }

  const entries = new Map<string, Uint8Array>();
  const seenNames = new Set<string>();
  const parsedEntries: ParsedZipEntryMeta[] = [];
  const archiveMaxExpandedByRatio =
    limits.maxCompressionRatio > 0
      ? Math.max(
          RATIO_MIN_BYTES,
          Math.floor(bytes.byteLength * limits.maxCompressionRatio)
        )
      : Number.MAX_SAFE_INTEGER;
  let declaredExpandedBytes = 0;
  let rangesSorted = true;
  let prevRangeStart = -1;
  let cdCursor = cdOffset;

  for (let i = 0; i < totalEntries; i += 1) {
    if (cdCursor + 46 > cdOffset + cdSize) {
      return {
        error: {
          code: 'invalid-package',
          message: 'Corrupt ZIP archive: truncated central directory entry.',
        },
        ok: false,
      };
    }
    if (view.getUint32(cdCursor, true) !== SIG_CENTRAL_DIR_HEADER) {
      return {
        error: {
          code: 'invalid-package',
          message: 'Corrupt ZIP archive: invalid central directory signature.',
        },
        ok: false,
      };
    }

    const flags = view.getUint16(cdCursor + 8, true);
    const method = view.getUint16(cdCursor + 10, true);
    const expectedCrc = view.getUint32(cdCursor + 16, true);
    const compSize = view.getUint32(cdCursor + 20, true);
    const uncompSize = view.getUint32(cdCursor + 24, true);
    const nameLen = view.getUint16(cdCursor + 28, true);
    const extraLen = view.getUint16(cdCursor + 30, true);
    const commentLen = view.getUint16(cdCursor + 32, true);
    const localHeaderOffset = view.getUint32(cdCursor + 42, true);

    const headerEnd = cdCursor + 46 + nameLen + extraLen + commentLen;
    if (headerEnd > cdOffset + cdSize) {
      return {
        error: {
          code: 'invalid-package',
          message:
            'Corrupt ZIP archive: central directory record overflows directory.',
        },
        ok: false,
      };
    }

    const name = UTF8_DECODER.decode(
      bytes.subarray(cdCursor + 46, cdCursor + 46 + nameLen)
    );
    cdCursor = headerEnd;

    if (!isSafeZipEntryName(name)) {
      return {
        error: {
          code: 'invalid-package',
          message: `Unsafe ZIP entry path "${name}".`,
          part: name,
        },
        ok: false,
      };
    }

    if (seenNames.has(name)) {
      return {
        error: {
          code: 'invalid-package',
          message: `Duplicate ZIP entry "${name}".`,
          part: name,
        },
        ok: false,
      };
    }
    seenNames.add(name);

    if ((flags & 0x00_01) !== 0) {
      return {
        error: {
          code: 'decode-failed',
          message: `Encrypted ZIP entry "${name}" is not supported.`,
          part: name,
        },
        ok: false,
      };
    }

    if (method !== 0 && method !== 8) {
      return {
        error: {
          code: 'decode-failed',
          message: `Unsupported ZIP compression method ${method} for "${name}".`,
          part: name,
        },
        ok: false,
      };
    }

    if (uncompSize > limits.maxEntryBytes) {
      return {
        error: {
          actual: uncompSize,
          code: 'limit-exceeded',
          limit: 'maxEntryBytes',
          maximum: limits.maxEntryBytes,
          message: `ZIP entry "${name}" (${uncompSize} bytes) exceeds maxEntryBytes (${limits.maxEntryBytes}).`,
          part: name,
        },
        ok: false,
      };
    }

    if (declaredExpandedBytes + uncompSize > limits.maxExpandedBytes) {
      return {
        error: {
          actual: declaredExpandedBytes + uncompSize,
          code: 'limit-exceeded',
          limit: 'maxExpandedBytes',
          maximum: limits.maxExpandedBytes,
          message: `DOCX expanded size exceeds maxExpandedBytes (${limits.maxExpandedBytes}).`,
          part: name,
        },
        ok: false,
      };
    }

    if (
      limits.maxCompressionRatio > 0 &&
      uncompSize > RATIO_MIN_BYTES &&
      (compSize === 0 || uncompSize / compSize > limits.maxCompressionRatio)
    ) {
      const ratio = compSize === 0 ? uncompSize : uncompSize / compSize;
      return {
        error: {
          actual: Math.ceil(ratio),
          code: 'limit-exceeded',
          limit: 'maxCompressionRatio',
          maximum: limits.maxCompressionRatio,
          message: `ZIP entry "${name}" compression ratio (${ratio.toFixed(1)}x) exceeds maxCompressionRatio (${limits.maxCompressionRatio}x).`,
          part: name,
        },
        ok: false,
      };
    }

    if (declaredExpandedBytes + uncompSize > archiveMaxExpandedByRatio) {
      const projectedTotal = declaredExpandedBytes + uncompSize;
      const ratio =
        bytes.byteLength === 0
          ? projectedTotal
          : projectedTotal / bytes.byteLength;
      return {
        error: {
          actual: Math.ceil(ratio),
          code: 'limit-exceeded',
          limit: 'maxCompressionRatio',
          maximum: limits.maxCompressionRatio,
          message: `ZIP archive cumulative expansion ratio (${ratio.toFixed(1)}x) exceeds maxCompressionRatio (${limits.maxCompressionRatio}x).`,
          part: name,
        },
        ok: false,
      };
    }

    if (localHeaderOffset + 30 > cdOffset) {
      return {
        error: {
          code: 'invalid-package',
          message: `Corrupt ZIP archive: local file header out of bounds for "${name}".`,
          part: name,
        },
        ok: false,
      };
    }

    if (view.getUint32(localHeaderOffset, true) !== SIG_LOCAL_FILE_HEADER) {
      return {
        error: {
          code: 'invalid-package',
          message: `Corrupt ZIP archive: invalid local header signature for "${name}".`,
          part: name,
        },
        ok: false,
      };
    }

    const lfhMethod = view.getUint16(localHeaderOffset + 8, true);
    const lfhNameLen = view.getUint16(localHeaderOffset + 26, true);
    const lfhExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + lfhNameLen + lfhExtraLen;
    const dataEnd = dataStart + compSize;

    if (dataEnd > cdOffset) {
      return {
        error: {
          code: 'invalid-package',
          message: `Corrupt ZIP archive: entry data out of bounds for "${name}".`,
          part: name,
        },
        ok: false,
      };
    }

    if (lfhMethod !== method) {
      return {
        error: {
          code: 'invalid-package',
          message: `Corrupt ZIP archive: local file header compression method (${lfhMethod}) does not match central directory (${method}) for "${name}".`,
          part: name,
        },
        ok: false,
      };
    }

    const lfhName = UTF8_DECODER.decode(
      bytes.subarray(
        localHeaderOffset + 30,
        localHeaderOffset + 30 + lfhNameLen
      )
    );
    if (lfhName !== name) {
      return {
        error: {
          code: 'invalid-package',
          message: `Corrupt ZIP archive: local file header name "${lfhName}" does not match central directory name "${name}".`,
          part: name,
        },
        ok: false,
      };
    }

    if (method === 0 && compSize !== uncompSize) {
      return {
        error: {
          code: 'invalid-package',
          message: `Corrupt STORE ZIP entry "${name}": size mismatch.`,
          part: name,
        },
        ok: false,
      };
    }

    if (localHeaderOffset < prevRangeStart) {
      rangesSorted = false;
    }
    prevRangeStart = localHeaderOffset;
    declaredExpandedBytes += uncompSize;
    parsedEntries.push({
      compSize,
      dataEnd,
      dataStart,
      expectedCrc,
      localHeaderOffset,
      method,
      name,
      uncompSize,
    });
  }

  // O(N log N) sort + O(N) sweep overlap check (eliminates O(N^2) splice on reverse-ordered CDs).
  const orderedRanges = rangesSorted
    ? parsedEntries
    : [...parsedEntries].sort(
        (a, b) => a.localHeaderOffset - b.localHeaderOffset
      );
  for (let i = 1; i < orderedRanges.length; i += 1) {
    if (orderedRanges[i].localHeaderOffset < orderedRanges[i - 1].dataEnd) {
      return {
        error: {
          code: 'invalid-package',
          message: `Corrupt ZIP archive: overlapping local file entry for "${orderedRanges[i].name}".`,
          part: orderedRanges[i].name,
        },
        ok: false,
      };
    }
  }

  let totalExpandedBytes = 0;
  for (const meta of parsedEntries) {
    const {
      compSize,
      dataEnd,
      dataStart,
      expectedCrc,
      method,
      name,
      uncompSize,
    } = meta;
    const compressedSlice = bytes.subarray(dataStart, dataEnd);
    let entryBytes: Uint8Array;

    if (method === 0) {
      entryBytes = new Uint8Array(compressedSlice);
    } else {
      const remainingExpanded = Math.max(
        0,
        limits.maxExpandedBytes - totalExpandedBytes
      );
      const remainingArchiveRatio = Math.max(
        0,
        archiveMaxExpandedByRatio - totalExpandedBytes
      );
      const ratioCap =
        limits.maxCompressionRatio > 0
          ? Math.max(
              RATIO_MIN_BYTES,
              Math.floor(compSize * limits.maxCompressionRatio)
            )
          : Number.MAX_SAFE_INTEGER;
      const entryCap = Math.min(
        limits.maxEntryBytes,
        remainingExpanded,
        remainingArchiveRatio,
        ratioCap,
        uncompSize
      );
      const inflated = await inflateRawBounded(compressedSlice, entryCap);
      if (!inflated.ok) {
        if (inflated.reason === 'limit') {
          const hitEntryRatio =
            limits.maxCompressionRatio > 0 &&
            inflated.actual > RATIO_MIN_BYTES &&
            (compSize === 0 ||
              inflated.actual / compSize > limits.maxCompressionRatio);
          const hitArchiveRatio =
            limits.maxCompressionRatio > 0 &&
            totalExpandedBytes + inflated.actual > archiveMaxExpandedByRatio;
          if (hitEntryRatio || hitArchiveRatio) {
            const actualRatio = hitEntryRatio
              ? compSize === 0
                ? inflated.actual
                : inflated.actual / compSize
              : bytes.byteLength === 0
                ? totalExpandedBytes + inflated.actual
                : (totalExpandedBytes + inflated.actual) / bytes.byteLength;
            return {
              error: {
                actual: Math.ceil(actualRatio),
                code: 'limit-exceeded',
                limit: 'maxCompressionRatio',
                maximum: limits.maxCompressionRatio,
                message: `ZIP entry "${name}" inflated compression ratio exceeds maxCompressionRatio (${limits.maxCompressionRatio}x).`,
                part: name,
              },
              ok: false,
            };
          }
          if (inflated.actual > limits.maxEntryBytes) {
            return {
              error: {
                actual: inflated.actual,
                code: 'limit-exceeded',
                limit: 'maxEntryBytes',
                maximum: limits.maxEntryBytes,
                message: `ZIP entry "${name}" inflated size exceeds maxEntryBytes (${limits.maxEntryBytes}).`,
                part: name,
              },
              ok: false,
            };
          }
          if (totalExpandedBytes + inflated.actual > limits.maxExpandedBytes) {
            return {
              error: {
                actual: totalExpandedBytes + inflated.actual,
                code: 'limit-exceeded',
                limit: 'maxExpandedBytes',
                maximum: limits.maxExpandedBytes,
                message: `DOCX inflated size exceeds maxExpandedBytes (${limits.maxExpandedBytes}).`,
                part: name,
              },
              ok: false,
            };
          }
          return {
            error: {
              code: 'invalid-package',
              message: `Corrupt DEFLATE ZIP entry "${name}": inflated size (${inflated.actual}) exceeds declared size (${uncompSize}).`,
              part: name,
            },
            ok: false,
          };
        }
        return {
          error: {
            code: 'decode-failed',
            message: `Failed to deflate-decompress ZIP entry "${name}".`,
            part: name,
          },
          ok: false,
        };
      }
      if (inflated.data.byteLength !== uncompSize) {
        return {
          error: {
            code: 'invalid-package',
            message: `Corrupt DEFLATE ZIP entry "${name}": inflated size (${inflated.data.byteLength}) does not match declared size (${uncompSize}).`,
            part: name,
          },
          ok: false,
        };
      }
      entryBytes = inflated.data;
    }

    if (crc32(entryBytes) !== expectedCrc) {
      return {
        error: {
          code: 'decode-failed',
          message: `CRC-32 mismatch for ZIP entry "${name}".`,
          part: name,
        },
        ok: false,
      };
    }

    totalExpandedBytes += entryBytes.byteLength;
    if (totalExpandedBytes > limits.maxExpandedBytes) {
      return {
        error: {
          actual: totalExpandedBytes,
          code: 'limit-exceeded',
          limit: 'maxExpandedBytes',
          maximum: limits.maxExpandedBytes,
          message: `DOCX expanded size (${totalExpandedBytes}) exceeds maxExpandedBytes (${limits.maxExpandedBytes}).`,
          part: name,
        },
        ok: false,
      };
    }

    entries.set(name, entryBytes);
  }

  return { entries, ok: true, totalExpandedBytes };
}
