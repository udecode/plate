import type { StrictFrontmatterScalar } from '../frontmatter-fields.internal';

/** The app that an export comes from. */
export type MigrationSourceFormat =
  | 'confluence'
  | 'docx'
  | 'enex'
  | 'logseq'
  | 'notion'
  | 'obsidian';

/** A kind of secret or personal number that the scan can find. */
export type MigrationDlpDetector =
  | 'api-token'
  | 'aws-key'
  | 'credit-card'
  | 'email'
  | 'iban'
  | 'private-key'
  | 'ssn';

/** What happens to a cell that a spreadsheet would run. */
export type MigrationCsvFormulaPolicy = 'block' | 'flag' | 'neutralize';

/** What happens to a note that has a secret in it. */
export type MigrationDlpAction = 'auto-tag-private' | 'block' | 'redact';

/** Why an input is refused as a whole. */
export type MigrationErrorCode =
  | 'migration-confluence-xml-backup-unsupported'
  | 'migration-input-too-large'
  | 'migration-xml-depth-exceeded'
  | 'migration-xml-nodes-exceeded'
  | 'migration-xml-xxe-blocked'
  | 'migration-zip-bomb'
  | 'migration-zip-crc-mismatch'
  | 'migration-zip-encrypted'
  | 'migration-zip-entries-exceeded'
  | 'migration-zip-invalid'
  | 'migration-zip-nesting-exceeded'
  | 'migration-zip-overlapping-entries'
  | 'migration-zip-path-traversal'
  | 'migration-zip-symlink';

/** Thrown when an input is refused as a whole. Smaller problems go to the ledger. */
export class WorkspaceMigrationError extends Error {
  readonly code: MigrationErrorCode;
  readonly entryPath?: string;

  constructor(code: MigrationErrorCode, message: string, entryPath?: string) {
    super(message);
    this.name = 'WorkspaceMigrationError';
    this.code = code;
    this.entryPath = entryPath;
  }
}

/** How much an input may have. Each limit has a safe default. */
export type MigrationLimits = Readonly<{
  maxAssetBytes?: number;
  maxAssets?: number;
  maxCompressionRatio?: number;
  maxDocs?: number;
  maxEntries?: number;
  maxEntryBytes?: number;
  maxExpandedBytes?: number;
  maxInputBytes?: number;
  maxRecordTables?: number;
  maxWorkCount?: number;
  maxXmlDepth?: number;
  maxXmlNodes?: number;
  maxZipNestingDepth?: number;
  minRatioCheckBytes?: number;
}>;

/** The detectors that run when nobody picks any. Mail addresses are too common to count. */
export const DEFAULT_MIGRATION_DLP_DETECTORS: readonly MigrationDlpDetector[] =
  Object.freeze([
    'api-token',
    'aws-key',
    'credit-card',
    'iban',
    'private-key',
    'ssn',
  ]);

/** Which frontmatter keys keep a note away from the cloud. */
export type MigrationCloudSafePolicy = Readonly<{
  denyWhenFalseKeys?: readonly string[];
  denyWhenTrueKeys?: readonly string[];
  denyWhenValueIn?: Readonly<Record<string, readonly string[]>>;
  optInKeys?: readonly string[];
  requireExplicitOptIn?: boolean;
}>;

export type { StrictFrontmatterScalar } from '../frontmatter-fields.internal';

/** What the header of a note says, or why nobody can read it. */
type StrictFrontmatterClassification =
  | Readonly<{
      status: 'absent';
    }>
  | Readonly<{
      fields: Readonly<Record<string, StrictFrontmatterScalar>>;
      format: 'toml' | 'yaml';
      raw: string;
      status: 'valid';
    }>
  | Readonly<{
      code: string;
      status: 'malformed';
    }>;

/** Whether a note may leave for the cloud, and the key that says no. */
export type CloudSafeStrictEvaluation =
  | Readonly<{
      classification: StrictFrontmatterClassification;
      ok: true;
    }>
  | Readonly<{
      classification: StrictFrontmatterClassification;
      code: string;
      key?: string;
      ok: false;
      reason:
        | 'explicit-opt-in-required'
        | 'frontmatter-malformed'
        | 'frontmatter-private';
    }>;

/** One file of an export, as bytes or as text. */
export type MigrationInputEntry = Readonly<{
  bytes?: Uint8Array;
  path: string;
  text?: string;
}>;

/** An export, either as its files or as one archive. */
export type MigrationInput =
  | Readonly<{
      entries: readonly MigrationInputEntry[];
      kind: 'entries';
      sourceHint?: MigrationSourceFormat;
    }>
  | Readonly<{
      bytes: Uint8Array;
      filename?: string;
      kind: 'zip';
      sourceHint?: MigrationSourceFormat;
    }>;

/** The format that an export seems to have, and why. */
export type MigrationSourceDetection = Readonly<{
  confidence: number;
  counts: Readonly<{
    csv: number;
    docx: number;
    enex: number;
    html: number;
    markdown: number;
    other: number;
  }>;
  format: MigrationSourceFormat;
  reasons: readonly string[];
}>;

/** One file of an archive, after it was expanded and checked. */
export type MigrationArchiveEntry = Readonly<{
  bytes: Uint8Array;
  compressedSize: number;
  crc32: number;
  depth: number;
  path: string;
  uncompressedSize: number;
}>;

/** All files of an archive, and how much they took. */
export type MigrationArchiveReadResult = Readonly<{
  entries: readonly MigrationArchiveEntry[];
  skippedControlEntries: readonly string[];
  totalCompressedBytes: number;
  totalExpandedBytes: number;
}>;

/** How much an entry of the ledger matters. */
export type LossFidelitySeverity = 'info' | 'loss' | 'quarantined' | 'warning';

/** What an entry of the ledger is about. */
export type LossFidelityCategory =
  | 'asset'
  | 'dlp'
  | 'format'
  | 'formula'
  | 'frontmatter'
  | 'link'
  | 'macro'
  | 'path'
  | 'security';

/** Something that the migration changed, left out or could not keep. */
export type LossFidelityEntry = Readonly<{
  category: LossFidelityCategory;
  code: string;
  detail: string;
  severity: LossFidelitySeverity;
  sourcePath: string;
  suggestion?: string;
  targetPath?: string;
}>;

/** Where the steps of a migration write what they changed or refused. */
export type MigrationLog = Readonly<{
  ledger: LossFidelityEntry[];
  quarantine: QuarantineFinding[];
}>;

/** What reading an export needs, besides its files. */
export type ExtractContext = MigrationLog &
  Readonly<{ limits: Readonly<Required<MigrationLimits>> }>;
/** What every step behind the reading needs. */
export type MigrationRun = ExtractContext &
  Readonly<{
    cloudSafePolicy?: MigrationCloudSafePolicy;
    csvFormulaPolicy: MigrationCsvFormulaPolicy;
    dlpAction: MigrationDlpAction;
    dlpDetectors: readonly MigrationDlpDetector[];
    input: NormalizedWorkspaceInput;
    /** Takes secrets out of a value, unless the run only marks them as private. */
    redact: <T>(value: T) => T;
    /** Lower-case paths that are taken. */
    usedPaths: Set<string>;
  }>;

/** The kind of threat that a finding is. */
export type QuarantineCategory =
  | 'csv-injection'
  | 'dlp-pii'
  | 'encrypted-zip'
  | 'macro-vba'
  | 'path-traversal'
  | 'ssrf'
  | 'symlink'
  | 'xss'
  | 'xxe'
  | 'zip-bomb';

/** A threat that the migration made harmless. It never quotes the text that it found. */
export type QuarantineFinding = Readonly<{
  action:
    | 'auto-tagged-private'
    | 'blocked'
    | 'neutralized'
    | 'quarantined'
    | 'redacted'
    | 'stripped';
  category: QuarantineCategory;
  code: string;
  count: number;
  detector?: MigrationDlpDetector;
  offsets?: readonly number[];
  sourcePath: string;
  targetPath?: string;
}>;

/** Whether something stays private, and why. */
export type MigrationCloudSafeStatus = Readonly<{
  private: boolean;
  reasons: readonly string[];
}>;

/** A link before and after the migration. */
export type MigrationLinkRewrite = Readonly<{
  from: string;
  resolvedPath?: string;
  status: 'ambiguous' | 'broken' | 'resolved';
  to: string;
}>;

/** A note of the new vault. */
export type MigratedDocument = Readonly<{
  assets: readonly string[];
  body: string;
  cloudSafe: MigrationCloudSafeStatus;
  externalAssetUrls: readonly string[];
  frontmatter: Readonly<Record<string, StrictFrontmatterScalar>>;
  markdown: string;
  rewrittenLinks: readonly MigrationLinkRewrite[];
  sha256: string;
  sourceId?: string;
  sourcePath: string;
  title: string;
  vaultPath: string;
}>;

/** The type of a column, which comes from its values. */
export type MigratedRecordColumnKind =
  | 'boolean'
  | 'date'
  | 'email'
  | 'multi_select'
  | 'number'
  | 'select'
  | 'text'
  | 'url';

/** A column of a migrated table. */
export type MigratedRecordColumn = Readonly<{
  id: string;
  kind: MigratedRecordColumnKind;
  name: string;
  options?: readonly string[];
}>;

/** The value of one cell. */
export type MigratedRecordCell =
  | boolean
  | null
  | number
  | string
  | readonly string[];

/** A row of a migrated table, with the note that stands for it. */
export type MigratedRecordRow = Readonly<{
  cells: Readonly<Record<string, MigratedRecordCell>>;
  id: string;
  rowNotePath: string;
  title: string;
}>;

/** A migrated table as a `.base` file, as Markdown and as safe CSV. */
export type MigratedRecordTable = Readonly<{
  basePath: string;
  baseYaml: string;
  cloudSafe: MigrationCloudSafeStatus;
  columns: readonly MigratedRecordColumn[];
  csvExportSafe: string;
  markdownTable: string;
  name: string;
  rowNotePaths: readonly string[];
  rows: readonly MigratedRecordRow[];
  sha256: string;
  sourcePath: string;
}>;

/** A file that a note uses. */
export type MigratedAsset = Readonly<{
  bytes?: Uint8Array;
  cloudSafePrivate: boolean;
  externalUrl?: string;
  mimeType: string;
  referencedByDocs: readonly string[];
  referencedByPrivateDocs: readonly string[];
  rehostRequired: boolean;
  sha256: string;
  sizeBytes: number;
  sourcePath: string;
  vaultPath: string;
}>;

/** Every link that was found, by how it resolved. */
export type MigrationLinkGraph = Readonly<{
  ambiguous: ReadonlyArray<
    Readonly<{
      candidates: readonly string[];
      fromDoc: string;
      target: string;
    }>
  >;
  broken: ReadonlyArray<
    Readonly<{
      fromDoc: string;
      target: string;
    }>
  >;
  resolved: ReadonlyArray<
    Readonly<{
      fromDoc: string;
      target: string;
      toDoc: string;
    }>
  >;
}>;

/** One file of the new vault with its digest. */
export type MigrationArtifactManifestEntry = Readonly<{
  cloudSafePrivate: boolean;
  kind: 'asset' | 'base' | 'document' | 'ledger';
  path: string;
  sha256: string;
  sizeBytes: number;
}>;

/** The new vault, and everything that happened on the way. */
export type MigrationReport = Readonly<{
  assets: readonly MigratedAsset[];
  cloudSafePrivateCount: number;
  createdAt: string;
  dlpHitCount: number;
  documents: readonly MigratedDocument[];
  fidelityScore: number;
  inputSha256: string;
  ledger: readonly LossFidelityEntry[];
  ledgerSha256: string;
  linkGraph: MigrationLinkGraph;
  manifest: readonly MigrationArtifactManifestEntry[];
  manifestSha256: string;
  outputSha256: string;
  quarantine: readonly QuarantineFinding[];
  records: readonly MigratedRecordTable[];
  source: MigrationSourceFormat;
  stats: Readonly<{
    assetsCount: number;
    brokenLinks: number;
    documentsCount: number;
    lossCount: number;
    quarantinedCount: number;
    recordTablesCount: number;
    rewrittenLinks: number;
    warningCount: number;
  }>;
}>;

/** A note of any source, before it has a place in the vault. */
export type NormalizedSourceDocument = Readonly<{
  aliases?: readonly string[];
  body: string;
  bodyFormat?: 'confluence-html' | 'enml' | 'html' | 'markdown';
  created?: string;
  externalAssetUrls?: readonly string[];
  frontmatter?: Readonly<Record<string, StrictFrontmatterScalar>>;
  rawMarkdown?: string;
  sourceId?: string;
  sourcePath: string;
  tags?: readonly string[];
  title: string;
  updated?: string;
}>;

/** A table of any source. */
export type NormalizedSourceTable = Readonly<{
  name: string;
  rows: ReadonlyArray<Readonly<Record<string, string>>>;
  sourcePath: string;
}>;

/** A file of any source. */
export type NormalizedSourceAsset = Readonly<{
  bytes?: Uint8Array;
  externalUrl?: string;
  mimeType?: string;
  sourcePath: string;
}>;

/** What every source format turns into before the migration starts. */
export type NormalizedWorkspaceInput = Readonly<{
  assets?: readonly NormalizedSourceAsset[];
  documents: readonly NormalizedSourceDocument[];
  source: MigrationSourceFormat;
  tables?: readonly NormalizedSourceTable[];
}>;

/** What an AI step may see. Private notes are never in it. */
export type MigrationAiEnricherInput = Readonly<{
  ambiguousLinks: MigrationLinkGraph['ambiguous'];
  brokenLinks: MigrationLinkGraph['broken'];
  publicDocuments: readonly MigratedDocument[];
  publicRecords: readonly MigratedRecordTable[];
}>;

/** What an AI step may change. */
export type MigrationAiEnricherOutput = Readonly<{
  frontmatterPatches?: Readonly<
    Record<string, Readonly<Record<string, StrictFrontmatterScalar>>>
  >;
  linkResolutions?: Readonly<Record<string, string>>;
}>;

/** An optional AI step. Its output goes through the same checks as the input. */
export type MigrationAiEnricher = (
  input: MigrationAiEnricherInput
) => Promise<MigrationAiEnricherOutput> | MigrationAiEnricherOutput;

/** Options for `migrateWorkspace`. */
export type MigrateWorkspaceOptions = Readonly<{
  aiEnricher?: MigrationAiEnricher;
  autoTagCloudSafeOnDlp?: boolean;
  cloudSafePolicy?: MigrationCloudSafePolicy;
  csvFormulaPolicy?: MigrationCsvFormulaPolicy;
  dlpAction?: MigrationDlpAction;
  dlpDetectors?: readonly MigrationDlpDetector[];
  limits?: MigrationLimits;
  now?: () => Date;
  source?: MigrationSourceFormat;
}>;
