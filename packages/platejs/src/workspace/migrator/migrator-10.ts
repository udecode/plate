import { sha256HexSync } from '../../internal/edge-crypto';
import {
  type LossFidelityEntry,
  type MigrateWorkspaceOptions,
  type MigrationInput,
  type MigrationInputEntry,
  type MigrationReport,
  type NormalizedWorkspaceInput,
  type QuarantineFinding,
  UTF8_DECODER_LENIENT,
  UTF8_ENCODER,
  WorkspaceMigrationError,
  compareBytewise,
} from './migrator-01';
import { canonicalJson, resolveMigrationLimits } from './migrator-02';
import { readMigrationArchiveSafe } from './migrator-04';
import {
  detectMigrationSource,
  extractNotionEntries,
  getEntryBytes,
} from './migrator-06';
import {
  extractEnexEntries,
  extractLogseqEntries,
  extractObsidianEntries,
} from './migrator-07';
import { extractConfluenceEntries, extractDocxEntries } from './migrator-08';
import { migrateNormalizedWorkspace } from './migrator-09';

/** Evaluates compute migration report digest in the workspace migrator and CloudSafe import engine. */
export function computeMigrationReportDigest(report: MigrationReport): string {
  return sha256HexSync(
    canonicalJson({
      inputSha256: report.inputSha256,
      ledgerSha256: report.ledgerSha256,
      manifestSha256: report.manifestSha256,
      outputSha256: report.outputSha256,
      source: report.source,
    })
  );
}

/** Evaluates migrate workspace in the workspace migrator and CloudSafe import engine. */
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
    entries = [...input.entries].sort((a, b) =>
      compareBytewise(a.path, b.path)
    );
    inputSha256 = sha256HexSync(
      canonicalJson(
        entries.map((e) => ({
          path: e.path,
          sha256: sha256HexSync(getEntryBytes(e)),
        }))
      )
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
