import { buildStoredZip, SafeZipReader } from '../../internal/edge-zip';
import { compareStrings, EdgeError } from '../../internal/engine-kit';
import { canonicalJson, resolveMigrationLimits, UTF8_ENCODER } from './policy';
import {
  type MigrationArchiveEntry,
  type MigrationArchiveReadResult,
  type MigrationErrorCode,
  type MigrationLimits,
  type MigrationReport,
  WorkspaceMigrationError,
} from './types';

/** Files that an operating system adds to an archive. */
const JUNK = /^__MACOSX\/|(?:^|\/)(?:\.DS_Store|Thumbs\.db|\._[^/]*)$/;
const ZIP_CODES: Readonly<Record<string, string>> = {
  'invalid-zip': 'invalid',
  'zip-bomb': 'bomb',
  'zip-encrypted': 'encrypted',
};

/**
 * Reads every file of an export, and of the archives inside it up to `maxZipNestingDepth`. All layers share one budget
 * of bytes, entries and names.
 */
export async function readMigrationArchiveSafe(
  bytes: Uint8Array,
  limitsInput?: MigrationLimits,
  { unpackNestedZips = true }: Readonly<{ unpackNestedZips?: boolean }> = {}
): Promise<MigrationArchiveReadResult> {
  const limits = resolveMigrationLimits(limitsInput);
  if (bytes.byteLength > limits.maxInputBytes) {
    throw new WorkspaceMigrationError(
      'migration-input-too-large',
      `Archive input (${bytes.byteLength} bytes) exceeds limit (${limits.maxInputBytes} bytes).`
    );
  }
  const entries: MigrationArchiveEntry[] = [];
  const seen = new Set<string>();
  const skippedControlEntries: string[] = [];
  let [totalCompressedBytes, totalExpandedBytes] = [0, 0];

  const readLayer = async (layer: Uint8Array, depth: number): Promise<void> => {
    const canUnpack = unpackNestedZips && depth < limits.maxZipNestingDepth;
    const reader = new SafeZipReader(
      layer,
      {
        ...limits,
        // Only the files that stay count, and the directory has folders and junk as well.
        maxEntries: 0xff_ff,
        maxExpandedBytes: limits.maxExpandedBytes - totalExpandedBytes,
      },
      {
        maxNestedZipBytes: canUnpack
          ? limits.maxInputBytes
          : limits.maxEntryBytes,
      }
    );
    for (const entry of reader.entries) {
      const path = entry.name.normalize('NFC');
      if (JUNK.test(path)) {
        skippedControlEntries.push(path);
        continue;
      }
      const refuse = (code: MigrationErrorCode, message: string) =>
        new WorkspaceMigrationError(code, message, path);
      const data = await reader.read(entry);
      totalCompressedBytes += entry.compressedSize;
      totalExpandedBytes += data.byteLength;
      if (
        totalExpandedBytes > limits.maxExpandedBytes ||
        (totalExpandedBytes >= limits.minRatioCheckBytes &&
          totalExpandedBytes > bytes.byteLength * limits.maxCompressionRatio)
      ) {
        throw refuse('migration-zip-bomb', 'The archive expands too much.');
      }
      if (unpackNestedZips && /\.zip$/i.test(path)) {
        if (!canUnpack) {
          throw refuse(
            'migration-zip-nesting-exceeded',
            'Nested ZIP depth exceeded maximum allowed nesting depth.'
          );
        }
        await readLayer(data, depth + 1);
        continue;
      }
      if (entries.length >= limits.maxEntries) {
        throw refuse(
          'migration-zip-entries-exceeded',
          'ZIP archive exceeded maximum entry count.'
        );
      }
      const folded = path.toLowerCase();
      if (seen.has(folded)) {
        throw refuse('migration-zip-invalid', 'Two layers have this path.');
      }
      seen.add(folded);
      entries.push({
        bytes: data,
        compressedSize: entry.compressedSize,
        crc32: entry.crc32,
        depth,
        path,
        uncompressedSize: data.byteLength,
      });
    }
  };
  try {
    await readLayer(bytes, 0);
  } catch (error) {
    if (!(error instanceof EdgeError)) throw error;
    const problem = error.detail ?? ZIP_CODES[error.code] ?? error.code;
    throw new WorkspaceMigrationError(
      `migration-zip-${problem}` as MigrationErrorCode,
      error.message
    );
  }
  return {
    entries: entries.sort((a, b) => compareStrings(a.path, b.path)),
    skippedControlEntries,
    totalCompressedBytes,
    totalExpandedBytes,
  };
}

/** Builds an archive that has the same bytes for the same files. */
export function buildDeterministicZipArchive(
  entries: ReadonlyArray<Readonly<{ bytes: Uint8Array; path: string }>>
): Uint8Array {
  const sorted = [...entries].sort((a, b) => compareStrings(a.path, b.path));
  return buildStoredZip(
    sorted.map((entry) => ({ data: entry.bytes, name: entry.path }))
  );
}

/** Packs the migrated vault with a ledger, which has no secrets and no text that a DLP rule found. */
export function exportMigratedVaultZip(report: MigrationReport): Uint8Array {
  const { assets, documents, records } = report;
  const summary = canonicalJson({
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
  const files = [
    ...documents.map((doc) => [doc.vaultPath, doc.markdown] as const),
    ...records.map((record) => [record.basePath, record.baseYaml] as const),
    ['migration-ledger.json', `${summary}\n`] as const,
  ];
  return buildDeterministicZipArchive([
    ...files.map(([path, text]) => ({
      bytes: UTF8_ENCODER.encode(text),
      path,
    })),
    ...assets.flatMap(({ bytes, vaultPath }) =>
      bytes?.byteLength ? [{ bytes, path: vaultPath }] : []
    ),
  ]);
}
