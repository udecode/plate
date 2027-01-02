import { sha256HexSync } from '../../internal/edge-crypto';
import { compareStrings } from '../../internal/engine-kit';
import { readMigrationArchiveSafe } from './archive';
import { extractConfluenceEntries } from './confluence';
import { extractDocxEntries } from './docx';
import { extractEnexEntries } from './evernote';
import { migrateNormalizedWorkspace } from './migrate';
import {
  extractLogseqEntries,
  extractNotionEntries,
  extractObsidianEntries,
} from './notes';
import {
  digestJson,
  resolveMigrationLimits,
  UTF8_DECODER_LENIENT,
} from './policy';
import { detectMigrationSource, getEntryBytes } from './sources';
import {
  type ExtractContext,
  type MigrateWorkspaceOptions,
  type MigrationInput,
  type MigrationInputEntry,
  type MigrationReport,
  type MigrationSourceFormat,
  type NormalizedWorkspaceInput,
  WorkspaceMigrationError,
} from './types';

const TEXT_FILE = /\.(?:md|markdown|csv|enex|html?|xhtml)$/i;

const EXTRACTORS: Readonly<
  Record<
    MigrationSourceFormat,
    (
      entries: readonly MigrationInputEntry[],
      context: ExtractContext
    ) => NormalizedWorkspaceInput | Promise<NormalizedWorkspaceInput>
  >
> = {
  confluence: extractConfluenceEntries,
  docx: extractDocxEntries,
  enex: extractEnexEntries,
  logseq: (entries, { ledger }) => extractLogseqEntries(entries, ledger),
  notion: (entries, { ledger }) => extractNotionEntries(entries, ledger),
  obsidian: (entries, { ledger }) => extractObsidianEntries(entries, ledger),
};

async function readInput(
  input: MigrationInput,
  { ledger, limits }: ExtractContext
): Promise<
  Readonly<{ entries: readonly MigrationInputEntry[]; inputSha256: string }>
> {
  if (input.kind === 'zip') {
    const { entries, skippedControlEntries } = await readMigrationArchiveSafe(
      input.bytes,
      limits,
      { unpackNestedZips: true }
    );
    if (skippedControlEntries.length > 0) {
      ledger.push({
        category: 'path',
        code: 'migration-os-junk-skipped',
        detail: `Skipped ${skippedControlEntries.length} OS metadata file(s) (__MACOSX/.DS_Store).`,
        severity: 'info',
        sourcePath: input.filename ?? '(archive.zip)',
      });
    }
    return {
      entries: entries.map(({ bytes, path }) =>
        TEXT_FILE.test(path)
          ? { bytes, path, text: UTF8_DECODER_LENIENT.decode(bytes) }
          : { bytes, path }
      ),
      inputSha256: sha256HexSync(input.bytes),
    };
  }

  const digests: Array<{ path: string; sha256: string }> = [];
  const entries = [...input.entries].sort((a, b) =>
    compareStrings(a.path, b.path)
  );
  let size = 0;
  for (const entry of entries) {
    const bytes = getEntryBytes(entry);
    size += bytes.byteLength;
    if (size > limits.maxExpandedBytes) {
      throw new WorkspaceMigrationError(
        'migration-input-too-large',
        'Folder entry payload exceeds maxExpandedBytes limit.'
      );
    }
    digests.push({ path: entry.path, sha256: sha256HexSync(bytes) });
  }
  return { entries, inputSha256: digestJson(digests) };
}

/** Detects the source format, imports its entries and builds a workspace migration report. */
export async function migrateWorkspace(
  input: MigrationInput,
  options?: MigrateWorkspaceOptions
): Promise<MigrationReport> {
  const context: ExtractContext = {
    ledger: [],
    limits: resolveMigrationLimits(options?.limits),
    quarantine: [],
  };
  const { entries, inputSha256 } = await readInput(input, context);
  const { format } = detectMigrationSource(
    entries,
    options?.source ?? input.sourceHint
  );
  const normalized = await EXTRACTORS[format](entries, context);
  return migrateNormalizedWorkspace(normalized, options, {
    inputSha256,
    ledger: context.ledger,
    quarantine: context.quarantine,
  });
}
