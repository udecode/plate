import {
  buildStoredZip,
  computeCrc32,
  inflateDeflateRawBounded,
} from '../../internal/edge-zip';
import { canonicalJson, compareStrings } from '../values';
import {
  type ResolvedMigrationLimits,
  UTF8_ENCODER,
  resolveMigrationLimits,
} from './policy';
import {
  type MigrationArchiveEntry,
  type MigrationArchiveReadResult,
  type MigrationLimits,
  type MigrationReport,
  WorkspaceMigrationError,
} from './types';
import {
  isControlOrOsJunkPath,
  parseZipDirectory,
  validateZipEntryPath,
} from './zip-parse';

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
  const records = parseZipDirectory(bytes);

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
