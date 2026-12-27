/** Allowed migration source format values ('confluence' | 'docx' | 'enex' | 'logseq' | 'notion' (6 variants)) in the workspace migrator and CloudSafe import engine. */
export type MigrationSourceFormat =
  | 'confluence'
  | 'docx'
  | 'enex'
  | 'logseq'
  | 'notion'
  | 'obsidian';

/** Allowed migration dlp detector values ('api-token' | 'aws-key' | 'credit-card' | 'email' | 'iban' (7 variants)) in the workspace migrator and CloudSafe import engine. */
export type MigrationDlpDetector =
  | 'api-token'
  | 'aws-key'
  | 'credit-card'
  | 'email'
  | 'iban'
  | 'private-key'
  | 'ssn';

/** Allowed migration csv formula policy values ('block' | 'flag' | 'neutralize') in the workspace migrator and CloudSafe import engine. */
export type MigrationCsvFormulaPolicy = 'block' | 'flag' | 'neutralize';

/** Allowed migration dlp action values ('auto-tag-private' | 'block' | 'redact') in the workspace migrator and CloudSafe import engine. */
export type MigrationDlpAction = 'auto-tag-private' | 'block' | 'redact';

/** Allowed migration error code values ('migration-confluence-xml-backup-unsupported' | 'migration-input-too-large' | 'migration-xml-depth-exceeded' | 'migration-xml-nodes-exceeded' | 'migration-xml-xxe-blocked' (14 variants)) in the workspace migrator and CloudSafe import engine. */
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

/** Implements workspace migration error in the workspace migrator and CloudSafe import engine. */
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

/** Structured migration limits contract in the workspace migrator and CloudSafe import engine. */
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

/** Constant default migration dlp detectors used by the workspace migrator and CloudSafe import engine. */
export const DEFAULT_MIGRATION_DLP_DETECTORS: readonly MigrationDlpDetector[] =
  Object.freeze([
    'api-token',
    'aws-key',
    'credit-card',
    'iban',
    'private-key',
    'ssn',
  ]);

/** Structured migration cloud safe policy contract in the workspace migrator and CloudSafe import engine. */
export type MigrationCloudSafePolicy = Readonly<{
  denyWhenFalseKeys?: readonly string[];
  denyWhenTrueKeys?: readonly string[];
  denyWhenValueIn?: Readonly<Record<string, readonly string[]>>;
  optInKeys?: readonly string[];
  requireExplicitOptIn?: boolean;
}>;

/** Union of 5 strict frontmatter scalar shapes in the workspace migrator and CloudSafe import engine. */
export type StrictFrontmatterScalar =
  | boolean
  | null
  | number
  | string
  | readonly StrictFrontmatterScalar[];

/** Union of 3 strict frontmatter classification shapes in the workspace migrator and CloudSafe import engine. */
export type StrictFrontmatterClassification =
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

/** Union of 2 cloud safe strict evaluation shapes in the workspace migrator and CloudSafe import engine. */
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

/** Structured migration input entry contract in the workspace migrator and CloudSafe import engine. */
export type MigrationInputEntry = Readonly<{
  bytes?: Uint8Array;
  path: string;
  text?: string;
}>;

/** Union of 2 migration input shapes in the workspace migrator and CloudSafe import engine. */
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

/** Structured migration source detection contract in the workspace migrator and CloudSafe import engine. */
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

/** Structured migration archive entry contract in the workspace migrator and CloudSafe import engine. */
export type MigrationArchiveEntry = Readonly<{
  bytes: Uint8Array;
  compressedSize: number;
  crc32: number;
  depth: number;
  path: string;
  uncompressedSize: number;
}>;

/** Structured migration archive read result contract in the workspace migrator and CloudSafe import engine. */
export type MigrationArchiveReadResult = Readonly<{
  entries: readonly MigrationArchiveEntry[];
  skippedControlEntries: readonly string[];
  totalCompressedBytes: number;
  totalExpandedBytes: number;
}>;

/** Allowed migration xml mode values ('docx' | 'enex-inner' | 'enex-outer' | 'strict') in the workspace migrator and CloudSafe import engine. */
export type MigrationXmlMode = 'docx' | 'enex-inner' | 'enex-outer' | 'strict';

/** Structured migration xml event handlers contract in the workspace migrator and CloudSafe import engine. */
export type MigrationXmlEventHandlers = Readonly<{
  onCdata?: (text: string) => void;
  onCloseTag?: (tagName: string) => void;
  onOpenTag?: (
    tagName: string,
    attrs: Readonly<Record<string, string>>,
    selfClosing: boolean
  ) => void;
  onText?: (text: string) => void;
}>;

/** Allowed loss fidelity severity values ('info' | 'loss' | 'quarantined' | 'warning') in the workspace migrator and CloudSafe import engine. */
export type LossFidelitySeverity = 'info' | 'loss' | 'quarantined' | 'warning';

/** Allowed loss fidelity category values ('asset' | 'dlp' | 'format' | 'formula' | 'frontmatter' (9 variants)) in the workspace migrator and CloudSafe import engine. */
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

/** Structured loss fidelity entry contract in the workspace migrator and CloudSafe import engine. */
export type LossFidelityEntry = Readonly<{
  category: LossFidelityCategory;
  code: string;
  detail: string;
  severity: LossFidelitySeverity;
  sourcePath: string;
  suggestion?: string;
  targetPath?: string;
}>;

/** Allowed quarantine category values ('csv-injection' | 'dlp-pii' | 'encrypted-zip' | 'macro-vba' | 'path-traversal' (10 variants)) in the workspace migrator and CloudSafe import engine. */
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

/** Structured quarantine finding contract in the workspace migrator and CloudSafe import engine. */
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

/** Structured migration cloud safe status contract in the workspace migrator and CloudSafe import engine. */
export type MigrationCloudSafeStatus = Readonly<{
  private: boolean;
  reasons: readonly string[];
}>;

/** Structured migration link rewrite contract in the workspace migrator and CloudSafe import engine. */
export type MigrationLinkRewrite = Readonly<{
  from: string;
  resolvedPath?: string;
  status: 'ambiguous' | 'broken' | 'resolved';
  to: string;
}>;

/** Structured migrated document contract in the workspace migrator and CloudSafe import engine. */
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

/** Allowed migrated record column kind values ('boolean' | 'date' | 'email' | 'multi_select' | 'number' (8 variants)) in the workspace migrator and CloudSafe import engine. */
export type MigratedRecordColumnKind =
  | 'boolean'
  | 'date'
  | 'email'
  | 'multi_select'
  | 'number'
  | 'select'
  | 'text'
  | 'url';

/** Structured migrated record column contract in the workspace migrator and CloudSafe import engine. */
export type MigratedRecordColumn = Readonly<{
  id: string;
  kind: MigratedRecordColumnKind;
  name: string;
  options?: readonly string[];
}>;

/** Union of 5 migrated record cell shapes in the workspace migrator and CloudSafe import engine. */
export type MigratedRecordCell =
  | boolean
  | null
  | number
  | string
  | readonly string[];

/** Structured migrated record row contract in the workspace migrator and CloudSafe import engine. */
export type MigratedRecordRow = Readonly<{
  cells: Readonly<Record<string, MigratedRecordCell>>;
  id: string;
  rowNotePath: string;
  title: string;
}>;

/** Structured migrated record table contract in the workspace migrator and CloudSafe import engine. */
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

/** Structured migrated asset contract in the workspace migrator and CloudSafe import engine. */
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

/** Structured migration link graph contract in the workspace migrator and CloudSafe import engine. */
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

/** Structured migration artifact manifest entry contract in the workspace migrator and CloudSafe import engine. */
export type MigrationArtifactManifestEntry = Readonly<{
  cloudSafePrivate: boolean;
  kind: 'asset' | 'base' | 'document' | 'ledger';
  path: string;
  sha256: string;
  sizeBytes: number;
}>;

/** Structured migration report contract in the workspace migrator and CloudSafe import engine. */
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

/** Structured normalized source document contract in the workspace migrator and CloudSafe import engine. */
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

/** Structured normalized source table contract in the workspace migrator and CloudSafe import engine. */
export type NormalizedSourceTable = Readonly<{
  name: string;
  rows: ReadonlyArray<Readonly<Record<string, string>>>;
  sourcePath: string;
}>;

/** Structured normalized source asset contract in the workspace migrator and CloudSafe import engine. */
export type NormalizedSourceAsset = Readonly<{
  bytes?: Uint8Array;
  externalUrl?: string;
  mimeType?: string;
  sourcePath: string;
}>;

/** Structured normalized workspace input contract in the workspace migrator and CloudSafe import engine. */
export type NormalizedWorkspaceInput = Readonly<{
  assets?: readonly NormalizedSourceAsset[];
  documents: readonly NormalizedSourceDocument[];
  source: MigrationSourceFormat;
  tables?: readonly NormalizedSourceTable[];
}>;

/** Structured migration ai enricher input contract in the workspace migrator and CloudSafe import engine. */
export type MigrationAiEnricherInput = Readonly<{
  ambiguousLinks: MigrationLinkGraph['ambiguous'];
  brokenLinks: MigrationLinkGraph['broken'];
  publicDocuments: readonly MigratedDocument[];
  publicRecords: readonly MigratedRecordTable[];
}>;

/** Structured migration ai enricher output contract in the workspace migrator and CloudSafe import engine. */
export type MigrationAiEnricherOutput = Readonly<{
  frontmatterPatches?: Readonly<
    Record<string, Readonly<Record<string, StrictFrontmatterScalar>>>
  >;
  linkResolutions?: Readonly<Record<string, string>>;
}>;

/** Callback signature for migration ai enricher in the workspace migrator and CloudSafe import engine. */
export type MigrationAiEnricher = (
  input: MigrationAiEnricherInput
) => Promise<MigrationAiEnricherOutput> | MigrationAiEnricherOutput;

/** Structured migrate workspace options contract in the workspace migrator and CloudSafe import engine. */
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
