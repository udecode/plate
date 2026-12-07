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

/** Structured resolved migration limits contract in the workspace migrator and CloudSafe import engine. */
export type ResolvedMigrationLimits = Readonly<Required<MigrationLimits>>;

/** Constant default migration limits used by the workspace migrator and CloudSafe import engine. */
export const DEFAULT_MIGRATION_LIMITS: ResolvedMigrationLimits = Object.freeze({
  maxAssetBytes: 4 * 1024 * 1024,
  maxAssets: 256,
  maxCompressionRatio: 100,
  maxDocs: 1000,
  maxEntries: 2048,
  maxEntryBytes: 4 * 1024 * 1024,
  maxExpandedBytes: 48 * 1024 * 1024,
  maxInputBytes: 16 * 1024 * 1024,
  maxRecordTables: 64,
  maxWorkCount: 500_000,
  maxXmlDepth: 64,
  maxXmlNodes: 200_000,
  maxZipNestingDepth: 1,
  minRatioCheckBytes: 65_536,
});

/** Constant hard max zip nesting depth used by the workspace migrator and CloudSafe import engine. */
export const HARD_MAX_ZIP_NESTING_DEPTH = 1;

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

/** Constant default migration cloud safe policy used by the workspace migrator and CloudSafe import engine. */
export const DEFAULT_MIGRATION_CLOUD_SAFE_POLICY: Readonly<
  Required<MigrationCloudSafePolicy>
> = Object.freeze({
  denyWhenFalseKeys: Object.freeze([
    'ai',
    'ai-allowed',
    'ai-context',
    'ai_allowed',
    'aiallowed',
    'cloud',
    'cloud-safe',
    'cloud_safe',
    'cloudsafe',
  ]),
  denyWhenTrueKeys: Object.freeze([
    'local-only',
    'local_only',
    'localonly',
    'no-ai',
    'no-cloud',
    'no_ai',
    'no_cloud',
    'noai',
    'nocloud',
    'private',
  ]),
  denyWhenValueIn: Object.freeze({
    sync: Object.freeze(['disabled', 'local', 'none', 'off']),
    visibility: Object.freeze([
      'confidential',
      'internal',
      'local',
      'private',
      'restricted',
      'secret',
    ]),
  }),
  optInKeys: Object.freeze(['cloud-safe', 'cloud_safe', 'cloudsafe', 'public']),
  requireExplicitOptIn: false,
});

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

// Pure-TS Encoding, SHA-256, MD5, CRC-32 & Canonical JSON

export const UTF8_ENCODER = new TextEncoder();

export const UTF8_DECODER_FATAL = new TextDecoder('utf-8', { fatal: true });

export const UTF8_DECODER_LENIENT = new TextDecoder('utf-8', { fatal: false });

export const BOM = '\uFEFF';

const MD5_S = new Uint8Array([
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5,
  9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11,
  16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15,
  21,
]);

const MD5_K = new Uint32Array(64);
for (let i = 0; i < 64; i += 1) {
  MD5_K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x1_00_00_00_00) >>> 0;
}

/** Evaluates md5 hex sync in the workspace migrator and CloudSafe import engine. */
export function md5HexSync(input: string | Uint8Array): string {
  const bytes = typeof input === 'string' ? UTF8_ENCODER.encode(input) : input;
  const bitLen = bytes.length * 8;
  const padLen = ((bytes.length + 9 + 63) >> 6) << 6;
  const buf = new Uint8Array(padLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(padLen - 8, bitLen >>> 0, true);
  view.setUint32(padLen - 4, Math.floor(bitLen / 0x1_00_00_00_00) >>> 0, true);

  let a0 = 0x67_45_23_01;
  let b0 = 0xef_cd_ab_89;
  let c0 = 0x98_ba_dc_fe;
  let d0 = 0x10_32_54_76;

  const m = new Uint32Array(16);
  for (let offset = 0; offset < padLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      m[i] = view.getUint32(offset + i * 4, true);
    }
    let a = a0;
    let b = b0;
    let c = c0;
    let d = d0;

    for (let i = 0; i < 64; i += 1) {
      let f = 0;
      let g = 0;
      if (i < 16) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (i < 32) {
        f = (d & b) | (~d & c);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g = (3 * i + 5) % 16;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) % 16;
      }
      const sum = (a + f + MD5_K[i] + m[g]) >>> 0;
      const rot = ((sum << MD5_S[i]) | (sum >>> (32 - MD5_S[i]))) >>> 0;
      a = d;
      d = c;
      c = b;
      b = (b + rot) >>> 0;
    }

    a0 = (a0 + a) >>> 0;
    b0 = (b0 + b) >>> 0;
    c0 = (c0 + c) >>> 0;
    d0 = (d0 + d) >>> 0;
  }

  const out = new Uint8Array(16);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, a0, true);
  outView.setUint32(4, b0, true);
  outView.setUint32(8, c0, true);
  outView.setUint32(12, d0, true);
  let hex = '';
  for (let i = 0; i < 16; i += 1) {
    hex += out[i].toString(16).padStart(2, '0');
  }
  return hex;
}

const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) !== 0 ? 0xed_b8_83_20 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

export function stripControlChars(input: string, replacement = ''): string {
  let out = '';
  for (const ch of input) {
    const code = ch.charCodeAt(0);
    if (code <= 0x1f || code === 0x7f) {
      out += replacement;
    } else {
      out += ch;
    }
  }
  return out;
}

export function stripLeadingZeroWidthAndControls(input: string): string {
  let idx = 0;
  while (idx < input.length) {
    const code = input.charCodeAt(idx);
    const isSkip =
      code <= 0x20 ||
      (code >= 0x20_0b && code <= 0x20_0f) ||
      (code >= 0x20_2a && code <= 0x20_2e) ||
      code === 0xfe_ff;
    if (!isSkip) break;
    idx += 1;
  }
  return input.slice(idx);
}

export function hasControlChar(input: string): boolean {
  for (const ch of input) {
    const code = ch.charCodeAt(0);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export function computeCrc32(bytes: Uint8Array): number {
  let crc = 0xff_ff_ff_ff;
  for (const byte of bytes) {
    crc = CRC32_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xff_ff_ff_ff) >>> 0;
}

export function compareBytewise(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}
