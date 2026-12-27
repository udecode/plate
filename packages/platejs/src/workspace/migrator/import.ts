import { sha256HexSync } from '../../internal/edge-crypto';
import { digestJson, compareStrings } from '../values';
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
  UTF8_DECODER_LENIENT,
  resolveMigrationLimits,
  UTF8_ENCODER,
} from './policy';
import { detectMigrationSource, getEntryBytes } from './sources';
import {
  type LossFidelityEntry,
  type MigrateWorkspaceOptions,
  type MigrationInput,
  type MigrationInputEntry,
  type MigrationReport,
  type NormalizedWorkspaceInput,
  type QuarantineFinding,
  WorkspaceMigrationError,
} from './types';

/** Detects the source format, imports its entries and builds a workspace migration report. */
export async function migrateWorkspace(
  input: MigrationInput,
  options?: MigrateWorkspaceOptions
): Promise<MigrationReport> {
  const limits = resolveMigrationLimits(options?.limits);
  const ledger: LossFidelityEntry[] = [];
  const quarantine: QuarantineFinding[] = [];
  let entries: MigrationInputEntry[];
  let inputSha256: string;

  if (input.kind === 'zip') {
    inputSha256 = sha256HexSync(input.bytes);
    const archived = await readMigrationArchiveSafe(input.bytes, limits, {
      unpackNestedZips: true,
    });
    if (archived.skippedControlEntries.length > 0) {
      ledger.push({
        category: 'path',
        code: 'migration-os-junk-skipped',
        detail: `Skipped ${archived.skippedControlEntries.length} OS metadata file(s) (__MACOSX/.DS_Store).`,
        severity: 'info',
        sourcePath: input.filename ?? '(archive.zip)',
      });
    }
    entries = archived.entries.map((e) => ({
      bytes: e.bytes,
      path: e.path,
      ...(e.path.toLowerCase().endsWith('.md') ||
      e.path.toLowerCase().endsWith('.markdown') ||
      e.path.toLowerCase().endsWith('.csv') ||
      e.path.toLowerCase().endsWith('.enex') ||
      e.path.toLowerCase().endsWith('.html') ||
      e.path.toLowerCase().endsWith('.htm') ||
      e.path.toLowerCase().endsWith('.xhtml')
        ? { text: UTF8_DECODER_LENIENT.decode(e.bytes) }
        : {}),
    }));
  } else {
    let totalBytes = 0;
    for (const e of input.entries) {
      totalBytes += e.bytes
        ? e.bytes.byteLength
        : UTF8_ENCODER.encode(e.text ?? '').byteLength;
      if (totalBytes > limits.maxExpandedBytes) {
        throw new WorkspaceMigrationError(
          'migration-input-too-large',
          'Folder entry payload exceeds maxExpandedBytes limit.'
        );
      }
    }
    entries = [...input.entries].sort((a, b) => compareStrings(a.path, b.path));
    inputSha256 = digestJson(
      entries.map((e) => ({
        path: e.path,
        sha256: sha256HexSync(getEntryBytes(e)),
      }))
    );
  }

  const detection = detectMigrationSource(
    entries,
    options?.source ?? input.sourceHint
  );

  let normalized: NormalizedWorkspaceInput;
  switch (detection.format) {
    case 'notion': {
      normalized = extractNotionEntries(entries, ledger);
      break;
    }
    case 'obsidian': {
      normalized = extractObsidianEntries(entries, ledger);
      break;
    }
    case 'logseq': {
      normalized = extractLogseqEntries(entries, ledger);
      break;
    }
    case 'enex': {
      normalized = extractEnexEntries(entries, limits, ledger, quarantine);
      break;
    }
    case 'confluence': {
      normalized = extractConfluenceEntries(
        entries,
        limits,
        ledger,
        quarantine
      );
      break;
    }
    case 'docx': {
      normalized = await extractDocxEntries(
        entries,
        limits,
        ledger,
        quarantine
      );
      break;
    }
  }

  return migrateNormalizedWorkspace(normalized, options, {
    inputSha256,
    ledger,
    quarantine,
  });
}
