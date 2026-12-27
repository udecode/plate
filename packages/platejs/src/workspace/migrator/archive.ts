import {
  buildStoredZip,
  computeCrc32,
  findEocdOffset,
  inflateDeflateRawBounded,
} from '../../internal/edge-zip';
import { canonicalJson, compareStrings } from '../values';
import {
  type ResolvedMigrationLimits,
  UTF8_DECODER_FATAL,
  hasControlChar,
  resolveMigrationLimits,
  UTF8_ENCODER,
} from './policy';
import {
  type MigrationArchiveEntry,
  type MigrationArchiveReadResult,
  type MigrationLimits,
  type MigrationReport,
  WorkspaceMigrationError,
} from './types';

const CP437_HIGH =
  'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»' +
  '░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌' +
  '█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00A0';

function decodeCp437(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) {
    out += b < 0x80 ? String.fromCharCode(b) : CP437_HIGH[b - 0x80];
  }
  return out;
}

const ZIP_CDH_SIG = 0x02_01_4b_50;

const ZIP_LFH_SIG = 0x04_03_4b_50;

// Bits 0 (encrypted), 6 (strong), 13 (central dir encrypted)
const ZIP_ENCRYPTION_MASK = 0x20_41;

const ZIP_DATA_DESCRIPTOR_FLAG = 0x00_08;

const ZIP_UTF8_FLAG = 0x08_00;

function isControlOrOsJunkPath(rawPath: string): boolean {
  const normalized = rawPath.replaceAll('\\', '/');
  const parts = normalized.split('/').filter((p) => p.length > 0);
  if (parts.length === 0) return true;
  if (parts[0] === '__MACOSX') return true;
  const last = parts.at(-1);
  if (
    !last ||
    last === '.DS_Store' ||
    last === 'Thumbs.db' ||
    last.startsWith('._')
  ) {
    return true;
  }
  return false;
}

function validateZipEntryPath(rawPath: string): string {
  if (
    hasControlChar(rawPath) ||
    rawPath.startsWith('/') ||
    rawPath.startsWith('\\') ||
    /^[A-Za-z]:/.test(rawPath) ||
    rawPath.startsWith('//')
  ) {
    throw new WorkspaceMigrationError(
      'migration-zip-path-traversal',
      'ZIP entry contains an absolute, drive-letter, or control-character path.'
    );
  }
  const normalized = rawPath.normalize('NFC').replaceAll('\\', '/');
  const segments = normalized.split('/');
  for (const seg of segments) {
    if (seg === '..') {
      throw new WorkspaceMigrationError(
        'migration-zip-path-traversal',
        'ZIP entry attempts directory traversal via "..".'
      );
    }
  }
  return normalized.replace(/\/+$/, '');
}

async function inflateRawBounded(
  compressed: Uint8Array,
  maxEntryBytes: number,
  remainingExpandedBytes: number,
  maxCompressionRatio: number,
  minRatioCheckBytes: number,
  outerCompressedBasis: number
): Promise<Uint8Array> {
  const result = await inflateDeflateRawBounded(compressed, {
    entryCompressedBasis: outerCompressedBasis,
    maxCompressionRatio,
    maxEntryBytes,
    maxExpandedBytes: remainingExpandedBytes,
    minRatioCheckBytes,
  });
  if (result.ok) return result.data;
  throw new WorkspaceMigrationError(
    result.kind === 'unavailable' || result.kind === 'invalid'
      ? 'migration-zip-invalid'
      : 'migration-zip-bomb',
    result.message
  );
}

type ZipReadBudget = {
  entries: MigrationArchiveEntry[];
  outerInputBytes: number;
  seenLowerPaths: Set<string>;
  skippedControlEntries: string[];
  totalCompressedBytes: number;
  totalExpandedBytes: number;
};

async function readZipLayer(
  bytes: Uint8Array,
  depth: number,
  limits: ResolvedMigrationLimits,
  budget: ZipReadBudget,
  options: Readonly<{
    unpackNestedZips: boolean;
  }>
): Promise<void> {
  if (bytes.byteLength < 22) {
    throw new WorkspaceMigrationError(
      'migration-zip-invalid',
      'Archive is too small to be a valid PKZIP file.'
    );
  }
  const eocdPos = findEocdOffset(bytes);
  if (eocdPos < 0) {
    throw new WorkspaceMigrationError(
      'migration-zip-invalid',
      'Missing ZIP End of Central Directory record.'
    );
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const diskNum = view.getUint16(eocdPos + 4, true);
  const cdDisk = view.getUint16(eocdPos + 6, true);
  const totalEntries = view.getUint16(eocdPos + 10, true);
  const cdSize = view.getUint32(eocdPos + 12, true);
  const cdOffset = view.getUint32(eocdPos + 16, true);

  if (
    diskNum !== 0 ||
    cdDisk !== 0 ||
    totalEntries === 0xff_ff ||
    cdOffset === 0xff_ff_ff_ff ||
    cdSize === 0xff_ff_ff_ff ||
    cdOffset + cdSize > eocdPos
  ) {
    throw new WorkspaceMigrationError(
      'migration-zip-invalid',
      'Unsupported multi-disk, ZIP64, or truncated Central Directory.'
    );
  }

  type ParsedCdh = Readonly<{
    compressedSize: number;
    crc32: number;
    dataEnd: number;
    dataStart: number;
    externalAttr: number;
    flags: number;
    localOffset: number;
    method: number;
    name: string;
    uncompressedSize: number;
  }>;

  const records: ParsedCdh[] = [];
  let cursor = cdOffset;
  const cdEnd = cdOffset + cdSize;

  for (let i = 0; i < totalEntries; i += 1) {
    if (cursor + 46 > cdEnd || view.getUint32(cursor, true) !== ZIP_CDH_SIG) {
      throw new WorkspaceMigrationError(
        'migration-zip-invalid',
        'Invalid Central Directory header signature or bounds.'
      );
    }
    const versionMadeBy = view.getUint16(cursor + 4, true);
    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const crc = view.getUint32(cursor + 16, true);
    const compSize = view.getUint32(cursor + 20, true);
    const uncompSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const externalAttr = view.getUint32(cursor + 38, true);
    const localOffset = view.getUint32(cursor + 42, true);

    if ((flags & ZIP_ENCRYPTION_MASK) !== 0) {
      throw new WorkspaceMigrationError(
        'migration-zip-encrypted',
        'Encrypted ZIP entries are rejected fail-closed.'
      );
    }

    const nameStart = cursor + 46;
    const nameEnd = nameStart + nameLen;
    if (nameEnd + extraLen + commentLen > cdEnd) {
      throw new WorkspaceMigrationError(
        'migration-zip-invalid',
        'Truncated Central Directory entry metadata.'
      );
    }
    const nameBytes = bytes.subarray(nameStart, nameEnd);
    let rawName: string;
    try {
      rawName = UTF8_DECODER_FATAL.decode(nameBytes);
    } catch {
      if ((flags & ZIP_UTF8_FLAG) !== 0) {
        throw new WorkspaceMigrationError(
          'migration-zip-invalid',
          'ZIP entry marked UTF-8 contains invalid UTF-8 bytes.'
        );
      }
      rawName = decodeCp437(nameBytes);
    }

    cursor = nameEnd + extraLen + commentLen;

    // Check UNIX symlink mode bits when created on UNIX-like host (or whenever mode indicates symlink).
    const unixMode = (externalAttr >>> 16) & 0o17_0000;
    const hostOs = versionMadeBy >>> 8;
    if (
      unixMode === 0o12_0000 &&
      (hostOs === 3 || hostOs === 19 || hostOs === 0)
    ) {
      throw new WorkspaceMigrationError(
        'migration-zip-symlink',
        'ZIP archive contains a symbolic link entry.',
        rawName
      );
    }

    if (
      localOffset + 30 > cdOffset ||
      view.getUint32(localOffset, true) !== ZIP_LFH_SIG
    ) {
      throw new WorkspaceMigrationError(
        'migration-zip-invalid',
        'Invalid Local File Header offset or signature.',
        rawName
      );
    }
    const localFlags = view.getUint16(localOffset + 6, true);
    const localMethod = view.getUint16(localOffset + 8, true);
    const localCrc = view.getUint32(localOffset + 14, true);
    const localCompSize = view.getUint32(localOffset + 18, true);
    const localUncompSize = view.getUint32(localOffset + 22, true);
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);

    if ((localFlags & ZIP_ENCRYPTION_MASK) !== 0) {
      throw new WorkspaceMigrationError(
        'migration-zip-encrypted',
        'Encrypted Local File Header is rejected fail-closed.',
        rawName
      );
    }
    if (localMethod !== method) {
      throw new WorkspaceMigrationError(
        'migration-zip-invalid',
        'ZIP Local File Header compression method mismatches Central Directory.',
        rawName
      );
    }
    const usesDataDescriptor = (localFlags & ZIP_DATA_DESCRIPTOR_FLAG) !== 0;
    if (!usesDataDescriptor) {
      if (
        localCrc !== crc ||
        localCompSize !== compSize ||
        localUncompSize !== uncompSize
      ) {
        throw new WorkspaceMigrationError(
          'migration-zip-invalid',
          'ZIP Local File Header size or CRC mismatches Central Directory.',
          rawName
        );
      }
    } else if (
      (localCrc !== 0 && localCrc !== crc) ||
      (localCompSize !== 0 && localCompSize !== compSize) ||
      (localUncompSize !== 0 && localUncompSize !== uncompSize)
    ) {
      throw new WorkspaceMigrationError(
        'migration-zip-invalid',
        'ZIP Data Descriptor Local File Header mismatches Central Directory.',
        rawName
      );
    }

    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > cdOffset) {
      throw new WorkspaceMigrationError(
        'migration-zip-invalid',
        'ZIP entry payload extends past Central Directory.',
        rawName
      );
    }

    records.push({
      compressedSize: compSize,
      crc32: crc,
      dataEnd,
      dataStart,
      externalAttr,
      flags,
      localOffset,
      method,
      name: rawName,
      uncompressedSize: uncompSize,
    });
  }

  // Reject overlapping local entry spans (overlapping-entry ZIP bombs / zbsm).
  const spans = records
    .map((r) => ({ end: r.dataEnd, name: r.name, start: r.localOffset }))
    .sort((a, b) => a.start - b.start);
  for (let i = 1; i < spans.length; i += 1) {
    if (spans[i].start < spans[i - 1].end) {
      throw new WorkspaceMigrationError(
        'migration-zip-overlapping-entries',
        'ZIP archive contains overlapping entry byte spans.',
        spans[i].name
      );
    }
  }

  for (const rec of records) {
    if (isControlOrOsJunkPath(rec.name)) {
      budget.skippedControlEntries.push(rec.name);
      continue;
    }
    if (rec.name.endsWith('/')) continue;

    const safePath = validateZipEntryPath(rec.name);
    if (safePath.length === 0) continue;

    const lowerPath = safePath.toLowerCase();
    const isNestedZip = lowerPath.endsWith('.zip');

    // Allow depth-0 nested .zip container entries up to maxInputBytes (Notion double-ZIP exports),
    // while enforcing maxEntryBytes on leaf entries.
    const entryByteCap =
      options.unpackNestedZips &&
      isNestedZip &&
      depth < limits.maxZipNestingDepth
        ? limits.maxInputBytes
        : limits.maxEntryBytes;

    if (rec.uncompressedSize > entryByteCap) {
      throw new WorkspaceMigrationError(
        'migration-zip-bomb',
        'ZIP entry declared size exceeds entry byte cap.',
        safePath
      );
    }

    const remainingExpanded =
      limits.maxExpandedBytes - budget.totalExpandedBytes;
    if (remainingExpanded <= 0) {
      throw new WorkspaceMigrationError(
        'migration-zip-bomb',
        'ZIP archive exceeded cumulative expanded byte budget.',
        safePath
      );
    }

    const payload = bytes.subarray(rec.dataStart, rec.dataEnd);
    let inflated: Uint8Array;
    if (rec.method === 0) {
      if (payload.byteLength > Math.min(entryByteCap, remainingExpanded)) {
        throw new WorkspaceMigrationError(
          'migration-zip-bomb',
          'Stored ZIP entry exceeds expanded byte limit.',
          safePath
        );
      }
      inflated = new Uint8Array(payload);
    } else if (rec.method === 8) {
      inflated = await inflateRawBounded(
        payload,
        entryByteCap,
        remainingExpanded,
        limits.maxCompressionRatio,
        limits.minRatioCheckBytes,
        rec.compressedSize
      );
    } else {
      throw new WorkspaceMigrationError(
        'migration-zip-invalid',
        `Unsupported ZIP compression method ${rec.method}.`,
        safePath
      );
    }

    if (computeCrc32(inflated) !== rec.crc32) {
      throw new WorkspaceMigrationError(
        'migration-zip-crc-mismatch',
        'ZIP entry CRC-32 checksum mismatch.',
        safePath
      );
    }

    budget.totalCompressedBytes += rec.compressedSize;
    budget.totalExpandedBytes += inflated.byteLength;

    if (
      budget.totalExpandedBytes >= limits.minRatioCheckBytes &&
      budget.totalExpandedBytes / Math.max(1, budget.outerInputBytes) >
        limits.maxCompressionRatio
    ) {
      throw new WorkspaceMigrationError(
        'migration-zip-bomb',
        'Cumulative archive expansion ratio exceeded limit.',
        safePath
      );
    }

    if (options.unpackNestedZips && isNestedZip) {
      if (depth >= limits.maxZipNestingDepth) {
        throw new WorkspaceMigrationError(
          'migration-zip-nesting-exceeded',
          'Nested ZIP depth exceeded maximum allowed nesting depth.',
          safePath
        );
      }
      await readZipLayer(inflated, depth + 1, limits, budget, options);
      continue;
    }

    if (budget.entries.length >= limits.maxEntries) {
      throw new WorkspaceMigrationError(
        'migration-zip-entries-exceeded',
        'ZIP archive exceeded maximum entry count.',
        safePath
      );
    }

    if (budget.seenLowerPaths.has(lowerPath)) {
      // Deterministic conflict rejection on duplicate archive paths.
      throw new WorkspaceMigrationError(
        'migration-zip-invalid',
        'ZIP archive contains duplicate normalized entry path.',
        safePath
      );
    }
    budget.seenLowerPaths.add(lowerPath);

    budget.entries.push({
      bytes: inflated,
      compressedSize: rec.compressedSize,
      crc32: rec.crc32,
      depth,
      path: safePath,
      uncompressedSize: inflated.byteLength,
    });
  }
}

/** Evaluates read migration archive safe in the workspace migrator and CloudSafe import engine. */
export async function readMigrationArchiveSafe(
  bytes: Uint8Array,
  limitsInput?: MigrationLimits,
  options?: Readonly<{ unpackNestedZips?: boolean }>
): Promise<MigrationArchiveReadResult> {
  const limits = resolveMigrationLimits(limitsInput);
  if (bytes.byteLength > limits.maxInputBytes) {
    throw new WorkspaceMigrationError(
      'migration-input-too-large',
      `Archive input (${bytes.byteLength} bytes) exceeds limit (${limits.maxInputBytes} bytes).`
    );
  }
  const budget: ZipReadBudget = {
    entries: [],
    outerInputBytes: bytes.byteLength,
    seenLowerPaths: new Set<string>(),
    skippedControlEntries: [],
    totalCompressedBytes: 0,
    totalExpandedBytes: 0,
  };
  await readZipLayer(bytes, 0, limits, budget, {
    unpackNestedZips: options?.unpackNestedZips ?? true,
  });
  budget.entries.sort((a, b) => compareStrings(a.path, b.path));
  return {
    entries: budget.entries,
    skippedControlEntries: budget.skippedControlEntries,
    totalCompressedBytes: budget.totalCompressedBytes,
    totalExpandedBytes: budget.totalExpandedBytes,
  };
}

/** Evaluates build deterministic zip archive in the workspace migrator and CloudSafe import engine. */
export function buildDeterministicZipArchive(
  entries: ReadonlyArray<Readonly<{ bytes: Uint8Array; path: string }>>
): Uint8Array {
  const sorted = [...entries].sort((a, b) => compareStrings(a.path, b.path));
  return buildStoredZip(
    sorted.map((entry) => ({ data: entry.bytes, name: entry.path }))
  );
}

/** Evaluates export migrated vault zip in the workspace migrator and CloudSafe import engine. */
export function exportMigratedVaultZip(report: MigrationReport): Uint8Array {
  const zipEntries: Array<{ bytes: Uint8Array; path: string }> = [];
  for (const doc of report.documents) {
    zipEntries.push({
      bytes: UTF8_ENCODER.encode(doc.markdown),
      path: doc.vaultPath,
    });
  }
  for (const rec of report.records) {
    zipEntries.push({
      bytes: UTF8_ENCODER.encode(rec.baseYaml),
      path: rec.basePath,
    });
  }
  for (const asset of report.assets) {
    if (asset.bytes && asset.bytes.byteLength > 0) {
      zipEntries.push({
        bytes: asset.bytes,
        path: asset.vaultPath,
      });
    }
  }
  // Safe ledger summary (zero raw secrets, zero raw DLP excerpts).
  const ledgerSummary = canonicalJson({
    cloudSafePrivateCount: report.cloudSafePrivateCount,
    createdAt: report.createdAt,
    dlpHitCount: report.dlpHitCount,
    fidelityScore: report.fidelityScore,
    ledger: report.ledger,
    linkGraph: report.linkGraph,
    manifest: report.manifest,
    quarantine: report.quarantine,
    source: report.source,
    stats: report.stats,
  });
  zipEntries.push({
    bytes: UTF8_ENCODER.encode(`${ledgerSummary}\n`),
    path: 'migration-ledger.json',
  });
  return buildDeterministicZipArchive(zipEntries);
}
