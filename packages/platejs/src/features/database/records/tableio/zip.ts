import {
  buildStoredZip,
  computeCrc32 as crc32,
  findEocdOffset,
  inflateDeflateRawBounded as inflateEdgeDeflateRawBounded,
} from '../../../../internal/edge-zip';
import { UTF8_ENCODER, decodeCp437 } from './encoding';
import {
  resolveTableIoLimits,
  tableIoFailure,
  type ResolvedTableIoLimits,
  type TableIoErrorCode,
  type TableIoLimits,
} from './tables';

/** Structured payload carrying `data`, `name` for the edge-safe engine. */
export type ZipArchiveEntryInput = Readonly<{
  data: Uint8Array | string;
  name: string;
}>;

/** Structured payload carrying `compressedSize`, `compressionMethod`, `crc32`, `data`, `name`, and more for the edge-safe engine. */
export type SafeZipEntry = Readonly<{
  compressedSize: number;
  compressionMethod: 0 | 8;
  crc32: number;
  data: Uint8Array;
  name: string;
  uncompressedSize: number;
}>;

/** Discriminated union of 2 safe zip read result shapes in the edge-safe engine. */
export type SafeZipReadResult =
  | Readonly<{
      code: TableIoErrorCode;
      message: string;
      ok: false;
    }>
  | Readonly<{
      entries: readonly SafeZipEntry[];
      ok: true;
      totalCompressedBytes: number;
      totalExpandedBytes: number;
    }>;

const NESTED_ARCHIVE_EXT_RE =
  /\.(?:docx|jar|od[fgpst]|pptx|xlam|xlsb|xlsm|xlsx|zip)$/i;

const WINDOWS_DRIVE_RE = /^[A-Za-z]:/;

function assertSafeZipEntryName(
  name: string,
  seenLower: Set<string>
): { code: TableIoErrorCode; message: string } | null {
  if (!name || name.length > 512) {
    return { code: 'tableio-invalid-zip', message: 'Invalid ZIP entry name.' };
  }
  if (
    name.includes('\0') ||
    name.includes('\\') ||
    name.startsWith('/') ||
    WINDOWS_DRIVE_RE.test(name)
  ) {
    return {
      code: 'tableio-path-traversal',
      message: `Unsafe ZIP entry path: ${name.slice(0, 64)}`,
    };
  }
  for (let i = 0; i < name.length; i++) {
    const cc = name.charCodeAt(i);
    if (cc < 0x20 || cc === 0x7f) {
      return {
        code: 'tableio-path-traversal',
        message: 'ZIP entry name contains control characters.',
      };
    }
  }
  const segments = name.split('/');
  for (const seg of segments) {
    if (seg === '.' || seg === '..') {
      return {
        code: 'tableio-path-traversal',
        message: `Path traversal segment rejected in ZIP entry: ${name.slice(0, 64)}`,
      };
    }
  }
  if (NESTED_ARCHIVE_EXT_RE.test(name)) {
    return {
      code: 'tableio-nested-archive',
      message: `Nested archive entry rejected: ${name.slice(0, 64)}`,
    };
  }
  const lower = name.toLowerCase();
  if (seenLower.has(lower)) {
    return {
      code: 'tableio-invalid-zip',
      message: `Duplicate ZIP entry rejected: ${name.slice(0, 64)}`,
    };
  }
  seenLower.add(lower);
  return null;
}

async function inflateDeflateRawBounded(
  compressed: Uint8Array,
  limits: ResolvedTableIoLimits,
  totalExpandedBefore: number,
  totalCompressedSoFar: number
): Promise<
  | Readonly<{ code: TableIoErrorCode; message: string; ok: false }>
  | Readonly<{ data: Uint8Array; ok: true }>
> {
  const result = await inflateEdgeDeflateRawBounded(compressed, {
    aggregateCompressedBasis: totalCompressedSoFar,
    maxCompressionRatio: limits.maxCompressionRatio,
    maxEntryBytes: limits.maxEntryBytes,
    maxExpandedBytes: limits.maxExpandedBytes,
    minRatioCheckBytes: limits.minRatioCheckBytes,
    totalExpandedBefore,
  });
  if (result.ok) return result;
  return {
    code:
      result.kind === 'unavailable' || result.kind === 'invalid'
        ? 'tableio-invalid-zip'
        : 'tableio-zip-bomb',
    message: result.message,
    ok: false,
  };
}

/** Runs read safe zip archive from `bytes`, `limitsInput` within the edge-safe engine. */
export async function readSafeZipArchive(
  bytes: Uint8Array,
  limitsInput?: TableIoLimits
): Promise<SafeZipReadResult> {
  const limits = resolveTableIoLimits(limitsInput);
  if (bytes.byteLength > limits.maxInputBytes) {
    return tableIoFailure(
      'tableio-zip-bomb',
      `Input archive exceeds maxInputBytes (${String(limits.maxInputBytes)}).`
    );
  }
  if (bytes.byteLength < 22) {
    return tableIoFailure(
      'tableio-invalid-zip',
      'Input is too small to be a valid ZIP archive.'
    );
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  const eocdOffset = findEocdOffset(bytes);
  if (eocdOffset < 0) {
    return tableIoFailure(
      'tableio-invalid-zip',
      'Missing or invalid ZIP End of Central Directory record.'
    );
  }

  const diskNum = view.getUint16(eocdOffset + 4, true);
  const cdDisk = view.getUint16(eocdOffset + 6, true);
  const diskEntries = view.getUint16(eocdOffset + 8, true);
  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);

  if (
    diskNum === 0xff_ff ||
    cdDisk === 0xff_ff ||
    diskEntries === 0xff_ff ||
    totalEntries === 0xff_ff ||
    cdSize === 0xff_ff_ff_ff ||
    cdOffset === 0xff_ff_ff_ff
  ) {
    return tableIoFailure(
      'tableio-invalid-zip',
      'ZIP64 archives are not supported.'
    );
  }
  if (diskNum !== 0 || cdDisk !== 0 || diskEntries !== totalEntries) {
    return tableIoFailure(
      'tableio-invalid-zip',
      'Multi-disk ZIP archives are not supported.'
    );
  }
  if (totalEntries > limits.maxEntries) {
    return tableIoFailure(
      'tableio-zip-bomb',
      `ZIP entry count (${String(totalEntries)}) exceeds maxEntries (${String(limits.maxEntries)}).`
    );
  }
  if (cdOffset + cdSize > eocdOffset) {
    return tableIoFailure(
      'tableio-invalid-zip',
      'ZIP Central Directory extends past EOCD.'
    );
  }

  type ParsedCdEntry = Readonly<{
    cdCompressedSize: number;
    cdCrc32: number;
    cdFlags: number;
    cdMethod: 0 | 8;
    cdUncompressedSize: number;
    dataEnd: number;
    dataStart: number;
    localOffset: number;
    name: string;
  }>;

  const parsedEntries: ParsedCdEntry[] = [];
  const seenLower = new Set<string>();
  let cdCursor = cdOffset;
  let declaredTotalExpanded = 0;

  for (let i = 0; i < totalEntries; i++) {
    if (cdCursor + 46 > cdOffset + cdSize) {
      return tableIoFailure(
        'tableio-invalid-zip',
        'Truncated ZIP Central Directory entry.'
      );
    }
    if (view.getUint32(cdCursor, true) !== 0x02_01_4b_50) {
      return tableIoFailure(
        'tableio-invalid-zip',
        'Invalid ZIP Central Directory signature.'
      );
    }
    const cdFlags = view.getUint16(cdCursor + 8, true);
    const cdMethod = view.getUint16(cdCursor + 10, true);
    const cdCrc32 = view.getUint32(cdCursor + 16, true);
    const cdCompressedSize = view.getUint32(cdCursor + 20, true);
    const cdUncompressedSize = view.getUint32(cdCursor + 24, true);
    const nameLen = view.getUint16(cdCursor + 28, true);
    const extraLen = view.getUint16(cdCursor + 30, true);
    const commentLen = view.getUint16(cdCursor + 32, true);
    const externalAttr = view.getUint32(cdCursor + 38, true);
    const localOffset = view.getUint32(cdCursor + 42, true);

    const recordEnd = cdCursor + 46 + nameLen + extraLen + commentLen;
    if (recordEnd > cdOffset + cdSize) {
      return tableIoFailure(
        'tableio-invalid-zip',
        'Truncated ZIP Central Directory metadata.'
      );
    }

    if ((cdFlags & 0x20_41) !== 0) {
      return tableIoFailure(
        'tableio-zip-encrypted',
        'Encrypted ZIP entries are not allowed.'
      );
    }
    if (((externalAttr >>> 16) & 0o17_0000) === 0o12_0000) {
      return tableIoFailure(
        'tableio-path-traversal',
        'Symbolic link ZIP entries are not allowed.'
      );
    }
    if (cdMethod !== 0 && cdMethod !== 8) {
      return tableIoFailure(
        'tableio-invalid-zip',
        `Unsupported ZIP compression method: ${String(cdMethod)}.`
      );
    }
    if (
      cdCompressedSize === 0xff_ff_ff_ff ||
      cdUncompressedSize === 0xff_ff_ff_ff ||
      localOffset === 0xff_ff_ff_ff
    ) {
      return tableIoFailure(
        'tableio-invalid-zip',
        'ZIP64 entry sizes are not supported.'
      );
    }

    // Check CD extra field for ZIP64 tag 0x0001.
    const extraStart = cdCursor + 46 + nameLen;
    let exPos = extraStart;
    const extraEnd = extraStart + extraLen;
    while (exPos + 4 <= extraEnd) {
      const headerId = view.getUint16(exPos, true);
      const dataSize = view.getUint16(exPos + 2, true);
      if (headerId === 0x00_01) {
        return tableIoFailure(
          'tableio-invalid-zip',
          'ZIP64 extra field is not supported.'
        );
      }
      exPos += 4 + dataSize;
    }

    const nameBytes = bytes.subarray(cdCursor + 46, cdCursor + 46 + nameLen);
    let name: string;
    if ((cdFlags & 0x08_00) !== 0) {
      try {
        name = new TextDecoder('utf-8', { fatal: true }).decode(nameBytes);
      } catch {
        return tableIoFailure(
          'tableio-invalid-zip',
          'Invalid UTF-8 ZIP entry filename.'
        );
      }
    } else {
      name = decodeCp437(nameBytes);
    }

    const nameErr = assertSafeZipEntryName(name, seenLower);
    if (nameErr) {
      return { ...nameErr, ok: false };
    }

    if (cdUncompressedSize > limits.maxEntryBytes) {
      return tableIoFailure(
        'tableio-zip-bomb',
        `ZIP entry "${name.slice(0, 64)}" exceeds maxEntryBytes.`
      );
    }
    declaredTotalExpanded += cdUncompressedSize;
    if (declaredTotalExpanded > limits.maxExpandedBytes) {
      return tableIoFailure(
        'tableio-zip-bomb',
        'ZIP declared total expanded bytes exceed maxExpandedBytes.'
      );
    }
    if (
      cdUncompressedSize >= limits.minRatioCheckBytes &&
      cdUncompressedSize >
        Math.max(1, cdCompressedSize) * limits.maxCompressionRatio
    ) {
      return tableIoFailure(
        'tableio-zip-bomb',
        `ZIP entry "${name.slice(0, 64)}" exceeds maxCompressionRatio.`
      );
    }

    // Validate Local File Header.
    if (localOffset + 30 > cdOffset) {
      return tableIoFailure(
        'tableio-invalid-zip',
        'ZIP Local File Header lies out of bounds.'
      );
    }
    if (view.getUint32(localOffset, true) !== 0x04_03_4b_50) {
      return tableIoFailure(
        'tableio-invalid-zip',
        'Invalid ZIP Local File Header signature.'
      );
    }
    const localFlags = view.getUint16(localOffset + 6, true);
    const localMethod = view.getUint16(localOffset + 8, true);
    const localCrc32 = view.getUint32(localOffset + 14, true);
    const localCompressedSize = view.getUint32(localOffset + 18, true);
    const localUncompressedSize = view.getUint32(localOffset + 22, true);
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);

    if (
      localMethod !== cdMethod ||
      (localFlags & 0x20_41) !== 0 ||
      localNameLen !== nameLen
    ) {
      return tableIoFailure(
        'tableio-invalid-zip',
        'ZIP Local File Header does not match Central Directory.'
      );
    }

    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + cdCompressedSize;
    if (dataEnd > cdOffset) {
      return tableIoFailure(
        'tableio-invalid-zip',
        'ZIP entry payload extends into Central Directory.'
      );
    }

    // Verify local filename matches CD filename byte-for-byte.
    for (let k = 0; k < nameLen; k++) {
      if (bytes[localOffset + 30 + k] !== nameBytes[k]) {
        return tableIoFailure(
          'tableio-invalid-zip',
          'ZIP Local File Header filename mismatch.'
        );
      }
    }

    const hasDataDescriptor = (localFlags & 0x00_08) !== 0;
    if (hasDataDescriptor) {
      if (
        (localCrc32 !== 0 && localCrc32 !== cdCrc32) ||
        (localCompressedSize !== 0 &&
          localCompressedSize !== cdCompressedSize) ||
        (localUncompressedSize !== 0 &&
          localUncompressedSize !== cdUncompressedSize)
      ) {
        return tableIoFailure(
          'tableio-invalid-zip',
          'ZIP bit-3 Local File Header metadata mismatch.'
        );
      }
    } else if (
      localCrc32 !== cdCrc32 ||
      localCompressedSize !== cdCompressedSize ||
      localUncompressedSize !== cdUncompressedSize
    ) {
      return tableIoFailure(
        'tableio-invalid-zip',
        'ZIP Local File Header size/CRC mismatch.'
      );
    }

    parsedEntries.push({
      cdCompressedSize,
      cdCrc32,
      cdFlags,
      cdMethod,
      cdUncompressedSize,
      dataEnd,
      dataStart,
      localOffset,
      name,
    });
    cdCursor = recordEnd;
  }

  // Reject overlapping local entry ranges (chameleon/overlapping ZIP bombs).
  const sortedRanges = [...parsedEntries].sort(
    (a, b) => a.localOffset - b.localOffset
  );
  for (let i = 1; i < sortedRanges.length; i++) {
    if (sortedRanges[i].localOffset < sortedRanges[i - 1].dataEnd) {
      return tableIoFailure(
        'tableio-zip-bomb',
        'Overlapping ZIP entry byte ranges rejected.'
      );
    }
  }

  const outEntries: SafeZipEntry[] = [];
  let totalExpandedBytes = 0;
  let totalCompressedBytes = 0;

  for (const entry of parsedEntries) {
    // Skip directory entries cleanly.
    if (entry.name.endsWith('/')) continue;

    const compressedSlice = bytes.subarray(entry.dataStart, entry.dataEnd);
    totalCompressedBytes += compressedSlice.byteLength;

    let data: Uint8Array;
    if (entry.cdMethod === 0) {
      if (entry.cdCompressedSize !== entry.cdUncompressedSize) {
        return tableIoFailure(
          'tableio-invalid-zip',
          'STORE ZIP entry compressed/uncompressed size mismatch.'
        );
      }
      if (
        totalExpandedBytes + compressedSlice.byteLength >
        limits.maxExpandedBytes
      ) {
        return tableIoFailure(
          'tableio-zip-bomb',
          'ZIP archive expanded bytes exceed maxExpandedBytes.'
        );
      }
      data = new Uint8Array(compressedSlice.byteLength);
      data.set(compressedSlice);
    } else {
      const inflated = await inflateDeflateRawBounded(
        compressedSlice,
        limits,
        totalExpandedBytes,
        totalCompressedBytes
      );
      if (!inflated.ok) return inflated;
      ({ data } = inflated);
    }

    if (data.byteLength !== entry.cdUncompressedSize) {
      return tableIoFailure(
        'tableio-invalid-zip',
        `ZIP entry "${entry.name.slice(0, 64)}" expanded size does not match Central Directory.`
      );
    }
    if (crc32(data) !== entry.cdCrc32) {
      return tableIoFailure(
        'tableio-invalid-zip',
        `ZIP entry "${entry.name.slice(0, 64)}" failed CRC-32 check.`
      );
    }

    totalExpandedBytes += data.byteLength;
    outEntries.push({
      compressedSize: entry.cdCompressedSize,
      compressionMethod: entry.cdMethod,
      crc32: entry.cdCrc32,
      data,
      name: entry.name,
      uncompressedSize: entry.cdUncompressedSize,
    });
  }

  return {
    entries: outEntries,
    ok: true,
    totalCompressedBytes,
    totalExpandedBytes,
  };
}

/** Constructs table io zip archive from `entries` for the edge-safe engine. */
export function buildTableIoZipArchive(
  entries: readonly ZipArchiveEntryInput[]
): Uint8Array {
  return buildStoredZip(
    entries.map((entry) => ({
      data:
        typeof entry.data === 'string'
          ? UTF8_ENCODER.encode(entry.data)
          : entry.data,
      name: entry.name,
    }))
  );
}
