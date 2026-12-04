// Zero-import, Web-Standard (ES2023 + DOM) batch workspace migration engine.
// Shared byte-identically across MIT (@plate/workspace-migrator-engine),
// Pro (@plate-pro/workspace-migrator), and Business (@plate-business/security-kernel).

export type MigrationSourceFormat =
  | 'confluence'
  | 'docx'
  | 'enex'
  | 'logseq'
  | 'notion'
  | 'obsidian';

export type MigrationDlpDetector =
  | 'api-token'
  | 'aws-key'
  | 'credit-card'
  | 'email'
  | 'iban'
  | 'private-key'
  | 'ssn';

export type MigrationCsvFormulaPolicy = 'block' | 'flag' | 'neutralize';

export type MigrationDlpAction = 'auto-tag-private' | 'block' | 'redact';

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

export type ResolvedMigrationLimits = Readonly<Required<MigrationLimits>>;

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

export const HARD_MAX_ZIP_NESTING_DEPTH = 1;

export const DEFAULT_MIGRATION_DLP_DETECTORS: readonly MigrationDlpDetector[] =
  Object.freeze([
    'api-token',
    'aws-key',
    'credit-card',
    'iban',
    'private-key',
    'ssn',
  ]);

export type MigrationCloudSafePolicy = Readonly<{
  denyWhenFalseKeys?: readonly string[];
  denyWhenTrueKeys?: readonly string[];
  denyWhenValueIn?: Readonly<Record<string, readonly string[]>>;
  optInKeys?: readonly string[];
  requireExplicitOptIn?: boolean;
}>;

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

export type StrictFrontmatterScalar =
  | boolean
  | null
  | number
  | string
  | readonly StrictFrontmatterScalar[];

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

export type MigrationInputEntry = Readonly<{
  bytes?: Uint8Array;
  path: string;
  text?: string;
}>;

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

export type MigrationArchiveEntry = Readonly<{
  bytes: Uint8Array;
  compressedSize: number;
  crc32: number;
  depth: number;
  path: string;
  uncompressedSize: number;
}>;

export type MigrationArchiveReadResult = Readonly<{
  entries: readonly MigrationArchiveEntry[];
  skippedControlEntries: readonly string[];
  totalCompressedBytes: number;
  totalExpandedBytes: number;
}>;

export type MigrationXmlMode = 'docx' | 'enex-inner' | 'enex-outer' | 'strict';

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

export type LossFidelitySeverity = 'info' | 'loss' | 'quarantined' | 'warning';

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

export type LossFidelityEntry = Readonly<{
  category: LossFidelityCategory;
  code: string;
  detail: string;
  severity: LossFidelitySeverity;
  sourcePath: string;
  suggestion?: string;
  targetPath?: string;
}>;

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

export type MigrationCloudSafeStatus = Readonly<{
  private: boolean;
  reasons: readonly string[];
}>;

export type MigrationLinkRewrite = Readonly<{
  from: string;
  resolvedPath?: string;
  status: 'ambiguous' | 'broken' | 'resolved';
  to: string;
}>;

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

export type MigratedRecordColumnKind =
  | 'boolean'
  | 'date'
  | 'email'
  | 'multi_select'
  | 'number'
  | 'select'
  | 'text'
  | 'url';

export type MigratedRecordColumn = Readonly<{
  id: string;
  kind: MigratedRecordColumnKind;
  name: string;
  options?: readonly string[];
}>;

export type MigratedRecordCell =
  | boolean
  | null
  | number
  | string
  | readonly string[];

export type MigratedRecordRow = Readonly<{
  cells: Readonly<Record<string, MigratedRecordCell>>;
  id: string;
  rowNotePath: string;
  title: string;
}>;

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

export type MigrationArtifactManifestEntry = Readonly<{
  cloudSafePrivate: boolean;
  kind: 'asset' | 'base' | 'document' | 'ledger';
  path: string;
  sha256: string;
  sizeBytes: number;
}>;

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

export type NormalizedSourceTable = Readonly<{
  name: string;
  rows: ReadonlyArray<Readonly<Record<string, string>>>;
  sourcePath: string;
}>;

export type NormalizedSourceAsset = Readonly<{
  bytes?: Uint8Array;
  externalUrl?: string;
  mimeType?: string;
  sourcePath: string;
}>;

export type NormalizedWorkspaceInput = Readonly<{
  assets?: readonly NormalizedSourceAsset[];
  documents: readonly NormalizedSourceDocument[];
  source: MigrationSourceFormat;
  tables?: readonly NormalizedSourceTable[];
}>;

export type MigrationAiEnricherInput = Readonly<{
  ambiguousLinks: MigrationLinkGraph['ambiguous'];
  brokenLinks: MigrationLinkGraph['broken'];
  publicDocuments: readonly MigratedDocument[];
  publicRecords: readonly MigratedRecordTable[];
}>;

export type MigrationAiEnricherOutput = Readonly<{
  frontmatterPatches?: Readonly<
    Record<string, Readonly<Record<string, StrictFrontmatterScalar>>>
  >;
  linkResolutions?: Readonly<Record<string, string>>;
}>;

export type MigrationAiEnricher = (
  input: MigrationAiEnricherInput
) => Promise<MigrationAiEnricherOutput> | MigrationAiEnricherOutput;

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

const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER_FATAL = new TextDecoder('utf-8', { fatal: true });
const UTF8_DECODER_LENIENT = new TextDecoder('utf-8', { fatal: false });
const BOM = '\uFEFF';

const SHA256_K = new Uint32Array([
  0x42_8a_2f_98, 0x71_37_44_91, 0xb5_c0_fb_cf, 0xe9_b5_db_a5, 0x39_56_c2_5b,
  0x59_f1_11_f1, 0x92_3f_82_a4, 0xab_1c_5e_d5, 0xd8_07_aa_98, 0x12_83_5b_01,
  0x24_31_85_be, 0x55_0c_7d_c3, 0x72_be_5d_74, 0x80_de_b1_fe, 0x9b_dc_06_a7,
  0xc1_9b_f1_74, 0xe4_9b_69_c1, 0xef_be_47_86, 0x0f_c1_9d_c6, 0x24_0c_a1_cc,
  0x2d_e9_2c_6f, 0x4a_74_84_aa, 0x5c_b0_a9_dc, 0x76_f9_88_da, 0x98_3e_51_52,
  0xa8_31_c6_6d, 0xb0_03_27_c8, 0xbf_59_7f_c7, 0xc6_e0_0b_f3, 0xd5_a7_91_47,
  0x06_ca_63_51, 0x14_29_29_67, 0x27_b7_0a_85, 0x2e_1b_21_38, 0x4d_2c_6d_fc,
  0x53_38_0d_13, 0x65_0a_73_54, 0x76_6a_0a_bb, 0x81_c2_c9_2e, 0x92_72_2c_85,
  0xa2_bf_e8_a1, 0xa8_1a_66_4b, 0xc2_4b_8b_70, 0xc7_6c_51_a3, 0xd1_92_e8_19,
  0xd6_99_06_24, 0xf4_0e_35_85, 0x10_6a_a0_70, 0x19_a4_c1_16, 0x1e_37_6c_08,
  0x27_48_77_4c, 0x34_b0_bc_b5, 0x39_1c_0c_b3, 0x4e_d8_aa_4a, 0x5b_9c_ca_4f,
  0x68_2e_6f_f3, 0x74_8f_82_ee, 0x78_a5_63_6f, 0x84_c8_78_14, 0x8c_c7_02_08,
  0x90_be_ff_fa, 0xa4_50_6c_eb, 0xbe_f9_a3_f7, 0xc6_71_78_f2,
]);

export function sha256HexSync(input: string | Uint8Array): string {
  const bytes = typeof input === 'string' ? UTF8_ENCODER.encode(input) : input;
  const bitLen = bytes.length * 8;
  const padLen = ((bytes.length + 9 + 63) >> 6) << 6;
  const buf = new Uint8Array(padLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const view = new DataView(buf.buffer);
  const hi = Math.floor(bitLen / 0x1_00_00_00_00);
  const lo = bitLen >>> 0;
  view.setUint32(padLen - 8, hi, false);
  view.setUint32(padLen - 4, lo, false);

  let h0 = 0x6a_09_e6_67;
  let h1 = 0xbb_67_ae_85;
  let h2 = 0x3c_6e_f3_72;
  let h3 = 0xa5_4f_f5_3a;
  let h4 = 0x51_0e_52_7f;
  let h5 = 0x9b_05_68_8c;
  let h6 = 0x1f_83_d9_ab;
  let h7 = 0x5b_e0_cd_19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < padLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 =
        ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^
        ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^
        (w[i - 15] >>> 3);
      const s1 =
        ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^
        ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^
        (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const S1 =
        ((e >>> 6) | (e << 26)) ^
        ((e >>> 11) | (e << 21)) ^
        ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 =
        ((a >>> 2) | (a << 30)) ^
        ((a >>> 13) | (a << 19)) ^
        ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((x) => x.toString(16).padStart(8, '0'))
    .join('');
}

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

function stripControlChars(input: string, replacement = ''): string {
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

function stripLeadingZeroWidthAndControls(input: string): string {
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

function hasControlChar(input: string): boolean {
  for (const ch of input) {
    const code = ch.charCodeAt(0);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function computeCrc32(bytes: Uint8Array): number {
  let crc = 0xff_ff_ff_ff;
  for (const byte of bytes) {
    crc = CRC32_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xff_ff_ff_ff) >>> 0;
}

function compareBytewise(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort(compareBytewise);
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`)
    .join(',')}}`;
}

function decodeBase64ToBytes(raw: string): Uint8Array | null {
  const cleaned = raw.replaceAll(/[\r\n\t ]+/g, '');
  if (cleaned.length === 0) return new Uint8Array(0);
  if (cleaned.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned)) {
    return null;
  }
  const alphabet =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const padding = cleaned.endsWith('==') ? 2 : cleaned.endsWith('=') ? 1 : 0;
  const out = new Uint8Array((cleaned.length / 4) * 3 - padding);
  let outIdx = 0;
  for (let i = 0; i < cleaned.length; i += 4) {
    const c0 = alphabet.indexOf(cleaned[i]);
    const c1 = alphabet.indexOf(cleaned[i + 1]);
    const c2 = cleaned[i + 2] === '=' ? 0 : alphabet.indexOf(cleaned[i + 2]);
    const c3 = cleaned[i + 3] === '=' ? 0 : alphabet.indexOf(cleaned[i + 3]);
    if (c0 === -1 || c1 === -1 || c2 < 0 || c3 < 0) return null;
    const triple = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    if (outIdx < out.length) {
      out[outIdx] = (triple >>> 16) & 0xff;
      outIdx += 1;
    }
    if (outIdx < out.length) {
      out[outIdx] = (triple >>> 8) & 0xff;
      outIdx += 1;
    }
    if (outIdx < out.length) {
      out[outIdx] = triple & 0xff;
      outIdx += 1;
    }
  }
  return out;
}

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

export function resolveMigrationLimits(
  limits?: MigrationLimits
): ResolvedMigrationLimits {
  const requestedDepth =
    limits?.maxZipNestingDepth ?? DEFAULT_MIGRATION_LIMITS.maxZipNestingDepth;
  const safeDepth = Math.max(
    0,
    Math.min(HARD_MAX_ZIP_NESTING_DEPTH, Math.floor(requestedDepth))
  );
  return Object.freeze({
    maxAssetBytes: Math.max(
      1024,
      limits?.maxAssetBytes ?? DEFAULT_MIGRATION_LIMITS.maxAssetBytes
    ),
    maxAssets: Math.max(
      1,
      limits?.maxAssets ?? DEFAULT_MIGRATION_LIMITS.maxAssets
    ),
    maxCompressionRatio: Math.max(
      1,
      limits?.maxCompressionRatio ??
        DEFAULT_MIGRATION_LIMITS.maxCompressionRatio
    ),
    maxDocs: Math.max(1, limits?.maxDocs ?? DEFAULT_MIGRATION_LIMITS.maxDocs),
    maxEntries: Math.max(
      1,
      limits?.maxEntries ?? DEFAULT_MIGRATION_LIMITS.maxEntries
    ),
    maxEntryBytes: Math.max(
      1024,
      limits?.maxEntryBytes ?? DEFAULT_MIGRATION_LIMITS.maxEntryBytes
    ),
    maxExpandedBytes: Math.max(
      4096,
      limits?.maxExpandedBytes ?? DEFAULT_MIGRATION_LIMITS.maxExpandedBytes
    ),
    maxInputBytes: Math.max(
      1024,
      limits?.maxInputBytes ?? DEFAULT_MIGRATION_LIMITS.maxInputBytes
    ),
    maxRecordTables: Math.max(
      1,
      limits?.maxRecordTables ?? DEFAULT_MIGRATION_LIMITS.maxRecordTables
    ),
    maxWorkCount: Math.max(
      1000,
      limits?.maxWorkCount ?? DEFAULT_MIGRATION_LIMITS.maxWorkCount
    ),
    maxXmlDepth: Math.max(
      8,
      limits?.maxXmlDepth ?? DEFAULT_MIGRATION_LIMITS.maxXmlDepth
    ),
    maxXmlNodes: Math.max(
      100,
      limits?.maxXmlNodes ?? DEFAULT_MIGRATION_LIMITS.maxXmlNodes
    ),
    maxZipNestingDepth: safeDepth,
    minRatioCheckBytes: Math.max(
      1024,
      limits?.minRatioCheckBytes ?? DEFAULT_MIGRATION_LIMITS.minRatioCheckBytes
    ),
  });
}

// Strict CloudSafe Frontmatter Classifier & Deterministic Emitter
// Exact behavioral parity with packages/plitejs/src/workspace/frontmatter-cloud-safe.ts

type ResolvedCloudSafePolicy = Readonly<{
  denyWhenFalse: ReadonlySet<string>;
  denyWhenTrue: ReadonlySet<string>;
  denyWhenValueIn: ReadonlyMap<string, ReadonlySet<string>>;
  optInKeys: ReadonlySet<string>;
  requireExplicitOptIn: boolean;
}>;

function resolveCloudSafePolicy(
  policy?: MigrationCloudSafePolicy
): ResolvedCloudSafePolicy {
  const denyWhenFalse = new Set(
    (
      policy?.denyWhenFalseKeys ??
      DEFAULT_MIGRATION_CLOUD_SAFE_POLICY.denyWhenFalseKeys
    ).map((k) => k.trim().toLowerCase())
  );
  const denyWhenTrue = new Set(
    (
      policy?.denyWhenTrueKeys ??
      DEFAULT_MIGRATION_CLOUD_SAFE_POLICY.denyWhenTrueKeys
    ).map((k) => k.trim().toLowerCase())
  );
  const rawValueIn =
    policy?.denyWhenValueIn ??
    DEFAULT_MIGRATION_CLOUD_SAFE_POLICY.denyWhenValueIn;
  const denyWhenValueIn = new Map<string, ReadonlySet<string>>();
  for (const key of Object.keys(rawValueIn)) {
    denyWhenValueIn.set(
      key.trim().toLowerCase(),
      new Set(rawValueIn[key].map((v) => v.trim().toLowerCase()))
    );
  }
  const optInKeys = new Set(
    (policy?.optInKeys ?? DEFAULT_MIGRATION_CLOUD_SAFE_POLICY.optInKeys).map(
      (k) => k.trim().toLowerCase()
    )
  );
  return {
    denyWhenFalse,
    denyWhenTrue,
    denyWhenValueIn,
    optInKeys,
    requireExplicitOptIn:
      policy?.requireExplicitOptIn ??
      DEFAULT_MIGRATION_CLOUD_SAFE_POLICY.requireExplicitOptIn,
  };
}

function getAllPolicyKeys(
  resolved: ResolvedCloudSafePolicy
): ReadonlySet<string> {
  const all = new Set<string>();
  for (const k of resolved.denyWhenTrue) all.add(k);
  for (const k of resolved.denyWhenFalse) all.add(k);
  for (const k of resolved.denyWhenValueIn.keys()) all.add(k);
  for (const k of resolved.optInKeys) all.add(k);
  return all;
}

function stripInlineFrontmatterComment(raw: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === '\\' && inDouble) {
      i += 1;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (
      ch === '#' &&
      !inSingle &&
      !inDouble &&
      (i === 0 || raw[i - 1] === ' ' || raw[i - 1] === '\t')
    ) {
      return raw.slice(0, i).trim();
    }
  }
  return raw.trim();
}

function unquoteStrictScalar(
  raw: string
): Readonly<{ ok: true; value: string }> | Readonly<{ ok: false }> {
  if (raw.startsWith('"')) {
    if (!raw.endsWith('"') || raw.length < 2) return { ok: false };
    try {
      const parsed: unknown = JSON.parse(raw);
      return typeof parsed === 'string'
        ? { ok: true, value: parsed }
        : { ok: false };
    } catch {
      return { ok: false };
    }
  }
  if (raw.startsWith("'")) {
    if (!raw.endsWith("'") || raw.length < 2) return { ok: false };
    return { ok: true, value: raw.slice(1, -1).replaceAll("''", "'") };
  }
  return { ok: true, value: raw };
}

function parseStrictScalarValue(
  raw: string,
  format: 'toml' | 'yaml'
):
  | Readonly<{ ok: true; value: StrictFrontmatterScalar }>
  | Readonly<{ code: string; ok: false }> {
  const cleaned = stripInlineFrontmatterComment(raw);
  if (cleaned.length === 0) {
    if (format === 'toml') return { code: 'frontmatter-toml-empty', ok: false };
    return { ok: true, value: '' };
  }
  if (
    /^[&*{!|>%@`?]/.test(cleaned) ||
    cleaned === '|-' ||
    cleaned === '>-' ||
    cleaned === '|+' ||
    cleaned === '>+'
  ) {
    return { code: 'frontmatter-unsupported-scalar', ok: false };
  }
  if (cleaned.startsWith('[')) {
    if (!cleaned.endsWith(']')) {
      return { code: 'frontmatter-unclosed-array', ok: false };
    }
    const inner = cleaned.slice(1, -1).trim();
    if (inner.length === 0) return { ok: true, value: [] };
    const items: StrictFrontmatterScalar[] = [];
    let current = '';
    let inSingle = false;
    let inDouble = false;
    for (let i = 0; i < inner.length; i += 1) {
      const ch = inner[i];
      if (ch === '\\' && inDouble && i + 1 < inner.length) {
        current += ch + inner[i + 1];
        i += 1;
        continue;
      }
      if (ch === "'" && !inDouble) inSingle = !inSingle;
      else if (ch === '"' && !inSingle) inDouble = !inDouble;
      else if (ch === ',' && !inSingle && !inDouble) {
        const parsed = parseStrictScalarValue(current, format);
        if (!parsed.ok) return parsed;
        items.push(parsed.value);
        current = '';
        continue;
      }
      current += ch;
    }
    if (inSingle || inDouble) {
      return { code: 'frontmatter-unterminated-quote', ok: false };
    }
    if (current.trim().length > 0) {
      const parsed = parseStrictScalarValue(current, format);
      if (!parsed.ok) return parsed;
      items.push(parsed.value);
    }
    return { ok: true, value: items };
  }
  if (cleaned.startsWith('"') || cleaned.startsWith("'")) {
    const unquoted = unquoteStrictScalar(cleaned);
    return unquoted.ok
      ? { ok: true, value: unquoted.value }
      : { code: 'frontmatter-malformed-quote', ok: false };
  }
  if (cleaned === 'true') return { ok: true, value: true };
  if (cleaned === 'false') return { ok: true, value: false };
  if (format === 'yaml' && (cleaned === 'null' || cleaned === '~')) {
    return { ok: true, value: null };
  }
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(cleaned)) {
    const num = Number(cleaned);
    if (Number.isFinite(num)) return { ok: true, value: num };
  }
  if (
    format === 'toml' &&
    /^\d{4}-\d{2}-\d{2}(?:[Tt ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[Zz]|[+-]\d{2}:\d{2})?)?$/.test(
      cleaned
    )
  ) {
    return { ok: true, value: cleaned };
  }
  if (format === 'toml') {
    return { code: 'frontmatter-toml-unquoted', ok: false };
  }
  if (/[[\]{}]/.test(cleaned) || /(?:^|[^\\]):(?:[ \t]|$)/.test(cleaned)) {
    return { code: 'frontmatter-yaml-unquoted-indicator', ok: false };
  }
  return { ok: true, value: cleaned };
}

function parseStrictYamlLines(body: string):
  | Readonly<{
      fields: Readonly<Record<string, StrictFrontmatterScalar>>;
      ok: true;
    }>
  | Readonly<{ code: string; ok: false }> {
  const lines = body.length === 0 ? [] : body.split('\n');
  const fields: Record<string, StrictFrontmatterScalar> = {};
  const seenLower = new Set<string>();
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) {
      i += 1;
      continue;
    }
    if (/^[ \t]/.test(line)) {
      return { code: 'frontmatter-yaml-unexpected-indent', ok: false };
    }
    if (
      /^(?:---|\.\.\.|\+\+\+)[ \t]*$/.test(trimmed) ||
      /^%(?:YAML|TAG)\b/i.test(trimmed)
    ) {
      return { code: 'frontmatter-embedded-fence', ok: false };
    }
    if (/^[?{[&*!|>%@`]/.test(trimmed) || trimmed.startsWith('<<')) {
      return { code: 'frontmatter-unsupported-construct', ok: false };
    }

    let rawKey = '';
    let rest = '';
    if (trimmed.startsWith('"') || trimmed.startsWith("'")) {
      const quote = trimmed[0];
      let endQuote = -1;
      for (let j = 1; j < trimmed.length; j += 1) {
        if (quote === '"' && trimmed[j] === '\\') {
          j += 1;
          continue;
        }
        if (trimmed[j] === quote) {
          endQuote = j;
          break;
        }
      }
      if (endQuote === -1 || trimmed[endQuote + 1] !== ':') {
        return { code: 'frontmatter-malformed-quoted-key', ok: false };
      }
      const unquoted = unquoteStrictScalar(trimmed.slice(0, endQuote + 1));
      if (!unquoted.ok) {
        return { code: 'frontmatter-invalid-quoted-key', ok: false };
      }
      rawKey = unquoted.value;
      rest = trimmed.slice(endQuote + 2);
    } else {
      const colonIdx = trimmed.indexOf(':');
      if (colonIdx <= 0) {
        return { code: 'frontmatter-malformed-yaml-line', ok: false };
      }
      rawKey = trimmed.slice(0, colonIdx).trim();
      if (/[{}[\]&*!|>%@`?]/.test(rawKey)) {
        return { code: 'frontmatter-unsupported-key-syntax', ok: false };
      }
      rest = trimmed.slice(colonIdx + 1);
    }

    if (
      rawKey.length === 0 ||
      rawKey === '__proto__' ||
      rawKey === 'constructor' ||
      rawKey === 'prototype'
    ) {
      return { code: 'frontmatter-disallowed-key', ok: false };
    }
    const lowerKey = rawKey.toLowerCase();
    if (seenLower.has(lowerKey)) {
      return { code: 'frontmatter-duplicate-key', ok: false };
    }
    seenLower.add(lowerKey);

    if (rest.length > 0 && !rest.startsWith(' ') && !rest.startsWith('\t')) {
      return { code: 'frontmatter-malformed-separator', ok: false };
    }
    const cleanedRest = stripInlineFrontmatterComment(rest);
    if (cleanedRest.length === 0) {
      const listItems: StrictFrontmatterScalar[] = [];
      let nextIdx = i + 1;
      let sawBlockList = false;
      while (nextIdx < lines.length) {
        const subLine = lines[nextIdx];
        const subTrimmed = subLine.trim();
        if (subTrimmed.length === 0 || subTrimmed.startsWith('#')) {
          nextIdx += 1;
          continue;
        }
        if (!/^[ \t]+/.test(subLine)) break;
        if (!subTrimmed.startsWith('-')) {
          return { code: 'frontmatter-nested-yaml-block', ok: false };
        }
        sawBlockList = true;
        const parsedItem = parseStrictScalarValue(
          subTrimmed.slice(1).trim(),
          'yaml'
        );
        if (!parsedItem.ok) return parsedItem;
        listItems.push(parsedItem.value);
        nextIdx += 1;
      }
      fields[rawKey] = sawBlockList ? listItems : null;
      i = nextIdx;
      continue;
    }

    const parsedValue = parseStrictScalarValue(cleanedRest, 'yaml');
    if (!parsedValue.ok) return parsedValue;
    fields[rawKey] = parsedValue.value;
    i += 1;
  }

  return { fields, ok: true };
}

function parseStrictTomlLines(body: string):
  | Readonly<{
      fields: Readonly<Record<string, StrictFrontmatterScalar>>;
      ok: true;
    }>
  | Readonly<{ code: string; ok: false }> {
  const lines = body.length === 0 ? [] : body.split('\n');
  const fields: Record<string, StrictFrontmatterScalar> = {};
  const seenLower = new Set<string>();

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) continue;
    if (/^(?:---|\.\.\.|\+\+\+)[ \t]*$/.test(trimmed)) {
      return { code: 'frontmatter-embedded-fence', ok: false };
    }
    if (trimmed.startsWith('[')) {
      return { code: 'frontmatter-toml-table-header', ok: false };
    }
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) {
      return { code: 'frontmatter-malformed-toml-line', ok: false };
    }
    const keyPart = trimmed.slice(0, eqIdx).trim();
    const unquoted =
      keyPart.startsWith('"') || keyPart.startsWith("'")
        ? unquoteStrictScalar(keyPart)
        : { ok: true as const, value: keyPart };
    if (!unquoted.ok || unquoted.value.length === 0) {
      return { code: 'frontmatter-invalid-toml-key', ok: false };
    }
    const rawKey = unquoted.value;
    if (
      rawKey === '__proto__' ||
      rawKey === 'constructor' ||
      rawKey === 'prototype'
    ) {
      return { code: 'frontmatter-disallowed-key', ok: false };
    }
    const lowerKey = rawKey.toLowerCase();
    if (seenLower.has(lowerKey)) {
      return { code: 'frontmatter-duplicate-key', ok: false };
    }
    seenLower.add(lowerKey);
    const parsedValue = parseStrictScalarValue(
      trimmed.slice(eqIdx + 1),
      'toml'
    );
    if (!parsedValue.ok) return parsedValue;
    fields[rawKey] = parsedValue.value;
  }

  return { fields, ok: true };
}

const LOOKS_LIKE_YAML_SETTING =
  /^[ \t]*(?:"[^"]*"|'[^']*'|[^\s#\-?:,[\]{}&*!|>'"%@\u0060<+=~][^\r\n]*?[ \t]*:(?:[ \t]|$)|\{|<<[ \t]*:|[?&*!|>])/;
const LOOKS_LIKE_TOML_SETTING = /^[ \t]*[A-Za-z0-9_.-]+[ \t]*=/;

export function parseStrictFrontmatterLocal(
  source: string | Uint8Array
): StrictFrontmatterClassification {
  let text: string;
  if (typeof source === 'string') {
    text = source;
  } else {
    try {
      text = UTF8_DECODER_FATAL.decode(source);
    } catch {
      return Object.freeze({
        code: 'frontmatter-invalid-utf8',
        status: 'malformed',
      });
    }
  }

  const normalized = (text.startsWith(BOM) ? text.slice(1) : text).replaceAll(
    /\r\n?/g,
    '\n'
  );
  const lines = normalized.split('\n');
  const firstLine = lines[0] ?? '';

  if (/^%(?:YAML|TAG)\b/i.test(firstLine.trim())) {
    return Object.freeze({
      code: 'frontmatter-directive-denied',
      status: 'malformed',
    });
  }

  const format: 'toml' | 'yaml' | null = /^---[ \t]*$/.test(firstLine)
    ? 'yaml'
    : /^\+\+\+[ \t]*$/.test(firstLine)
      ? 'toml'
      : null;

  if (!format) {
    return Object.freeze({ status: 'absent' });
  }

  const closePattern =
    format === 'yaml' ? /^(?:---|\.\.\.)[ \t]*$/ : /^\+\+\+[ \t]*$/;
  let closeLineIndex = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (closePattern.test(lines[i])) {
      closeLineIndex = i;
      break;
    }
  }

  if (
    closeLineIndex !== -1 &&
    format === 'yaml' &&
    /^\.\.\.[ \t]*$/.test(lines[closeLineIndex])
  ) {
    return Object.freeze({
      code: 'frontmatter-yaml-ellipsis-denied',
      status: 'malformed',
    });
  }

  if (closeLineIndex === -1) {
    const restLines = lines.slice(1);
    const hasSettingLike = restLines.some((line) =>
      format === 'yaml'
        ? LOOKS_LIKE_YAML_SETTING.test(line)
        : LOOKS_LIKE_TOML_SETTING.test(line)
    );
    if (hasSettingLike) {
      return Object.freeze({
        code: 'frontmatter-unclosed-fence',
        status: 'malformed',
      });
    }
    return Object.freeze({ status: 'absent' });
  }

  const rawBody = lines.slice(1, closeLineIndex).join('\n');
  if (rawBody.trim().length === 0) {
    return Object.freeze({
      fields: Object.freeze({}),
      format,
      raw: rawBody,
      status: 'valid',
    });
  }

  const parsed =
    format === 'yaml'
      ? parseStrictYamlLines(rawBody)
      : parseStrictTomlLines(rawBody);
  if (!parsed.ok) {
    return Object.freeze({
      code: parsed.code,
      status: 'malformed',
    });
  }

  return Object.freeze({
    fields: parsed.fields,
    format,
    raw: rawBody,
    status: 'valid',
  });
}

function isTruthyPolicyValue(value: StrictFrontmatterScalar): boolean {
  if (value === true || value === 1) return true;
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase();
    return (
      lower === 'true' || lower === 'yes' || lower === 'on' || lower === '1'
    );
  }
  return false;
}

function isFalsyPolicyValue(value: StrictFrontmatterScalar): boolean {
  if (value === false || value === 0) return true;
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase();
    return (
      lower === 'false' || lower === 'no' || lower === 'off' || lower === '0'
    );
  }
  return false;
}

export function classifyFrontmatterCloudSafeStrict(
  source: string | Uint8Array,
  policy?: MigrationCloudSafePolicy
): CloudSafeStrictEvaluation {
  const classification = parseStrictFrontmatterLocal(source);
  if (classification.status === 'malformed') {
    return Object.freeze({
      classification,
      code: classification.code,
      ok: false,
      reason: 'frontmatter-malformed',
    });
  }

  const resolved = resolveCloudSafePolicy(policy);
  let sawExplicitOptIn = false;

  if (classification.status === 'valid') {
    for (const [key, value] of Object.entries(classification.fields)) {
      const lowerKey = key.trim().toLowerCase();
      if (
        resolved.denyWhenTrue.has(lowerKey) &&
        (isTruthyPolicyValue(value) || (value !== false && value !== null))
      ) {
        return Object.freeze({
          classification,
          code: 'cloudsafe-deny-true-key',
          key,
          ok: false,
          reason: 'frontmatter-private',
        });
      }
      if (
        resolved.denyWhenFalse.has(lowerKey) &&
        (isFalsyPolicyValue(value) || value !== true)
      ) {
        return Object.freeze({
          classification,
          code: 'cloudsafe-deny-false-key',
          key,
          ok: false,
          reason: 'frontmatter-private',
        });
      }
      const deniedValues = resolved.denyWhenValueIn.get(lowerKey);
      if (deniedValues) {
        if (typeof value !== 'string') {
          return Object.freeze({
            classification,
            code: 'cloudsafe-deny-non-string-value',
            key,
            ok: false,
            reason: 'frontmatter-private',
          });
        }
        if (deniedValues.has(value.trim().toLowerCase())) {
          return Object.freeze({
            classification,
            code: 'cloudsafe-deny-value-in',
            key,
            ok: false,
            reason: 'frontmatter-private',
          });
        }
      }
      if (resolved.optInKeys.has(lowerKey) && value === true) {
        sawExplicitOptIn = true;
      }
      if (
        lowerKey === 'visibility' &&
        typeof value === 'string' &&
        value.trim().toLowerCase() === 'public'
      ) {
        sawExplicitOptIn = true;
      }
    }
  }

  if (resolved.requireExplicitOptIn && !sawExplicitOptIn) {
    return Object.freeze({
      classification,
      code: 'cloudsafe-opt-in-required',
      ok: false,
      reason: 'explicit-opt-in-required',
    });
  }

  return Object.freeze({
    classification,
    ok: true,
  });
}

function splitFrontmatterAndBody(raw: string): Readonly<{
  body: string;
  format: 'toml' | 'yaml' | null;
  rawHeader: string | null;
}> {
  const normalized = (raw.startsWith(BOM) ? raw.slice(1) : raw).replaceAll(
    /\r\n?/g,
    '\n'
  );
  const lines = normalized.split('\n');
  const firstLine = lines[0] ?? '';
  const format: 'toml' | 'yaml' | null = /^---[ \t]*$/.test(firstLine)
    ? 'yaml'
    : /^\+\+\+[ \t]*$/.test(firstLine)
      ? 'toml'
      : null;

  if (!format) {
    return { body: normalized, format: null, rawHeader: null };
  }
  const closePattern =
    format === 'yaml' ? /^(?:---|\.\.\.)[ \t]*$/ : /^\+\+\+[ \t]*$/;
  for (let i = 1; i < lines.length; i += 1) {
    if (closePattern.test(lines[i])) {
      return {
        body: lines
          .slice(i + 1)
          .join('\n')
          .replace(/^\n+/, ''),
        format,
        rawHeader: lines.slice(1, i).join('\n'),
      };
    }
  }
  return {
    body: lines.slice(1).join('\n').replace(/^\n+/, ''),
    format,
    rawHeader: lines.slice(1).join('\n'),
  };
}

const SAFE_FRONTMATTER_IDENTIFIER_RE = /^[A-Za-z][A-Za-z0-9_-]*$/;

function formatYamlKey(key: string): string {
  if (SAFE_FRONTMATTER_IDENTIFIER_RE.test(key)) return key;
  return JSON.stringify(key);
}

function formatStrictScalar(
  value: StrictFrontmatterScalar,
  format: 'toml' | 'yaml'
): string {
  if (value === null) {
    return format === 'toml' ? '""' : 'null';
  }
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '0';
  }
  if (typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    const flat = value.map((item) => {
      if (Array.isArray(item)) {
        return JSON.stringify(JSON.stringify(item));
      }
      return formatStrictScalar(item, format);
    });
    return `[${flat.join(', ')}]`;
  }
  return JSON.stringify(String(value));
}

function sanitizeFrontmatterKeyName(
  rawKey: string,
  options: Readonly<{
    namespacePolicyKeys: boolean;
    policyKeys: ReadonlySet<string>;
  }>
): string {
  let key = stripControlChars(rawKey.trim(), ' ')
    .replaceAll(/\s+/g, ' ')
    .trim();
  if (key.length === 0) key = 'prop_field';
  const lower = key.toLowerCase();
  if (
    lower === '__proto__' ||
    lower === 'constructor' ||
    lower === 'prototype'
  ) {
    return `prop_${lower.replaceAll(/[^a-z0-9_]/g, '')}`;
  }
  if (options.namespacePolicyKeys && options.policyKeys.has(lower)) {
    return `prop_${lower.replaceAll(/[^a-z0-9_-]/g, '_')}`;
  }
  return key;
}

export type EmitStrictFrontmatterOptions = Readonly<{
  cloudSafePolicy?: MigrationCloudSafePolicy;
  format?: 'toml' | 'yaml';
  namespaceImportedPolicyKeys?: boolean;
  priorityCloudSafeFields?: Readonly<Record<string, StrictFrontmatterScalar>>;
}>;

export function emitStrictFrontmatter(
  fields: Readonly<Record<string, StrictFrontmatterScalar>>,
  body: string,
  options?: EmitStrictFrontmatterOptions
): Readonly<{
  fields: Readonly<Record<string, StrictFrontmatterScalar>>;
  markdown: string;
}> {
  const format = options?.format ?? 'yaml';
  const resolved = resolveCloudSafePolicy(options?.cloudSafePolicy);
  const policyKeys = getAllPolicyKeys(resolved);
  const ordered = new Map<
    string,
    Readonly<{ key: string; value: StrictFrontmatterScalar }>
  >();

  if (options?.priorityCloudSafeFields) {
    for (const [k, v] of Object.entries(options.priorityCloudSafeFields)) {
      const safeKey = sanitizeFrontmatterKeyName(k, {
        namespacePolicyKeys: false,
        policyKeys,
      });
      ordered.set(safeKey.toLowerCase(), { key: safeKey, value: v });
    }
  }

  for (const [k, v] of Object.entries(fields)) {
    const safeKey = sanitizeFrontmatterKeyName(k, {
      namespacePolicyKeys: Boolean(options?.namespaceImportedPolicyKeys),
      policyKeys,
    });
    const lower = safeKey.toLowerCase();
    if (!ordered.has(lower)) {
      ordered.set(lower, { key: safeKey, value: v });
    }
  }

  const emittedFields: Record<string, StrictFrontmatterScalar> = {};
  const lines: string[] = [];
  for (const { key, value } of ordered.values()) {
    emittedFields[key] = value;
    const formattedKey = formatYamlKey(key);
    const formattedValue = formatStrictScalar(value, format);
    lines.push(
      format === 'toml'
        ? `${formattedKey} = ${formattedValue}`
        : `${formattedKey}: ${formattedValue}`
    );
  }

  const cleanBody = body.replaceAll(/\r\n?/g, '\n').replace(/^\n+/, '');
  if (lines.length === 0) {
    return { fields: emittedFields, markdown: cleanBody };
  }
  const fence = format === 'toml' ? '+++' : '---';
  const markdown =
    cleanBody.length > 0
      ? `${fence}\n${lines.join('\n')}\n${fence}\n\n${cleanBody}`
      : `${fence}\n${lines.join('\n')}\n${fence}\n`;

  return { fields: emittedFields, markdown };
}

export type ApplyCloudSafeTagOptions = Readonly<{
  cloudSafePolicy?: MigrationCloudSafePolicy;
  reason?: string;
}>;

/**
 * Single shared CloudSafe frontmatter tagger reused by MIT, Pro, and Business.
 * Guarantees valid leading frontmatter that denies cloud/AI egress under the active policy,
 * including custom denyWhenTrueKeys / denyWhenFalseKeys policies and malformed/TOML sources.
 */
export function applyCloudSafeFrontmatterTag(
  markdown: string,
  options?: ApplyCloudSafeTagOptions
): Readonly<{
  fields: Readonly<Record<string, StrictFrontmatterScalar>>;
  markdown: string;
}> {
  const resolved = resolveCloudSafePolicy(options?.cloudSafePolicy);
  const parsed = parseStrictFrontmatterLocal(markdown);
  const split = splitFrontmatterAndBody(markdown);
  const priorityFields: Record<string, StrictFrontmatterScalar> = {};

  // Always set canonical keys plus the active policy's first deny key when custom keys are configured.
  const firstDenyTrue = [...resolved.denyWhenTrue].sort(compareBytewise)[0];
  const firstDenyFalse = [...resolved.denyWhenFalse].sort(compareBytewise)[0];
  if (resolved.denyWhenTrue.has('private')) {
    priorityFields.private = true;
  } else if (firstDenyTrue) {
    priorityFields[firstDenyTrue] = true;
  }
  if (resolved.denyWhenFalse.has('cloud_safe')) {
    priorityFields.cloud_safe = false;
  } else if (firstDenyFalse) {
    priorityFields[firstDenyFalse] = false;
  }
  if (!priorityFields.private && !firstDenyTrue && !firstDenyFalse) {
    const firstValueEntry = [...resolved.denyWhenValueIn.entries()][0];
    if (firstValueEntry) {
      const [k, vals] = firstValueEntry;
      const firstVal = [...vals][0];
      if (firstVal) priorityFields[k] = firstVal;
    } else {
      priorityFields.private = true;
      priorityFields.cloud_safe = false;
    }
  }
  if (options?.reason) {
    priorityFields.cloudsafe_reason = options.reason;
  }

  let existingFields: Readonly<Record<string, StrictFrontmatterScalar>> = {};
  let finalBody = split.body;
  let format: 'toml' | 'yaml' = 'yaml';

  if (parsed.status === 'valid') {
    ({ format } = parsed);
    const filtered: Record<string, StrictFrontmatterScalar> = {};
    for (const [k, v] of Object.entries(parsed.fields)) {
      const lower = k.toLowerCase();
      // Remove conflicting opt-in keys when forcing privacy.
      if (resolved.optInKeys.has(lower) && v === true) continue;
      if (
        lower === 'visibility' &&
        typeof v === 'string' &&
        v.trim().toLowerCase() === 'public'
      ) {
        continue;
      }
      filtered[k] = v;
    }
    existingFields = filtered;
  } else if (parsed.status === 'malformed') {
    const preservedBlock = split.rawHeader?.trim();
    if (preservedBlock) {
      finalBody =
        `> [!warning] Preserved malformed frontmatter (CloudSafe locked)\n\n` +
        `~~~~text\n${preservedBlock.replaceAll('~~~~', '~~~')}\n~~~~\n\n${split.body}`;
    }
  }

  return emitStrictFrontmatter(existingFields, finalBody, {
    cloudSafePolicy: options?.cloudSafePolicy,
    format,
    namespaceImportedPolicyKeys: false,
    priorityCloudSafeFields: priorityFields,
  });
}

// Unified Derived Path Sanitizer & Collision Allocator

const WINDOWS_RESERVED_NAMES = new Set([
  'aux',
  'com1',
  'com2',
  'com3',
  'com4',
  'com5',
  'com6',
  'com7',
  'com8',
  'com9',
  'con',
  'lpt1',
  'lpt2',
  'lpt3',
  'lpt4',
  'lpt5',
  'lpt6',
  'lpt7',
  'lpt8',
  'lpt9',
  'nul',
  'prn',
]);

const RESERVED_CONTROL_SEGMENTS = new Set([
  '.git',
  '.obsidian',
  '.trash',
  '.workspace',
  '__macosx',
  'logseq',
]);

export function sanitizeMigratedSegment(
  raw: string,
  fallback = 'untitled'
): string {
  const nfc = raw.normalize('NFC');
  let cleaned = stripControlChars(nfc)
    .replaceAll(/[<>:"/\\|?*#]/g, '-')
    .replaceAll(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '');

  if (cleaned.length === 0 || cleaned === '.' || cleaned === '..') {
    cleaned = fallback;
  }

  const dotIdx = cleaned.lastIndexOf('.');
  const stem = dotIdx > 0 ? cleaned.slice(0, dotIdx) : cleaned;
  const ext = dotIdx > 0 ? cleaned.slice(dotIdx) : '';
  const lowerStem = stem.toLowerCase();

  if (
    WINDOWS_RESERVED_NAMES.has(lowerStem) ||
    RESERVED_CONTROL_SEGMENTS.has(cleaned.toLowerCase())
  ) {
    cleaned = `doc-${stem}${ext}`;
  }

  if (cleaned.length > 120) {
    cleaned = `${stem.slice(0, 100)}${ext}`;
  }
  return cleaned;
}

export function sanitizeMigratedVaultPath(
  rawPath: string,
  options?: Readonly<{
    defaultExt?: string;
    prefixDir?: string;
  }>
): string {
  const normalized = rawPath.normalize('NFC').replaceAll('\\', '/');
  const rawSegments = normalized
    .split('/')
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s !== '.' && s !== '..');

  const safeSegments: string[] = [];
  for (let i = 0; i < rawSegments.length; i += 1) {
    const seg = rawSegments[i];
    if (RESERVED_CONTROL_SEGMENTS.has(seg.toLowerCase())) continue;
    safeSegments.push(
      sanitizeMigratedSegment(
        seg,
        i === rawSegments.length - 1 ? 'untitled' : 'folder'
      )
    );
  }

  if (safeSegments.length === 0) {
    safeSegments.push('untitled');
  }

  if (options?.defaultExt) {
    const lastIdx = safeSegments.length - 1;
    const last = safeSegments[lastIdx];
    if (!last.toLowerCase().endsWith(options.defaultExt.toLowerCase())) {
      const dotIdx = last.lastIndexOf('.');
      const stem = dotIdx > 0 ? last.slice(0, dotIdx) : last;
      safeSegments[lastIdx] = `${stem}${options.defaultExt}`;
    }
  }

  if (options?.prefixDir) {
    const prefix = sanitizeMigratedSegment(options.prefixDir, 'docs');
    if (safeSegments[0]?.toLowerCase() !== prefix.toLowerCase()) {
      return `${prefix}/${safeSegments.join('/')}`;
    }
  }

  return safeSegments.join('/');
}

function allocateUniqueVaultPath(
  desiredPath: string,
  usedLowerPaths: Set<string>
): Readonly<{ collided: boolean; path: string }> {
  const lower = desiredPath.toLowerCase();
  if (!usedLowerPaths.has(lower)) {
    usedLowerPaths.add(lower);
    return { collided: false, path: desiredPath };
  }
  const slashIdx = desiredPath.lastIndexOf('/');
  const dir = slashIdx !== -1 ? desiredPath.slice(0, slashIdx + 1) : '';
  const file = slashIdx !== -1 ? desiredPath.slice(slashIdx + 1) : desiredPath;
  const dotIdx = file.lastIndexOf('.');
  const stem = dotIdx > 0 ? file.slice(0, dotIdx) : file;
  const ext = dotIdx > 0 ? file.slice(dotIdx) : '';

  let suffix = 2;
  while (true) {
    const candidate = `${dir}${stem}-${suffix}${ext}`;
    const candidateLower = candidate.toLowerCase();
    if (!usedLowerPaths.has(candidateLower)) {
      usedLowerPaths.add(candidateLower);
      return { collided: true, path: candidate };
    }
    suffix += 1;
  }
}

// Hardened Web-Standard PKZIP Reader & Deterministic STORE Writer

const ZIP_EOCD_SIG = 0x06_05_4b_50;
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
  if (typeof DecompressionStream === 'undefined') {
    throw new WorkspaceMigrationError(
      'migration-zip-invalid',
      'DecompressionStream is unavailable in this runtime.'
    );
  }
  const stream = new DecompressionStream('deflate-raw');
  const writer = stream.writable.getWriter();
  const reader = stream.readable.getReader();

  const writePromise = (async () => {
    try {
      await writer.write(
        compressed.buffer.slice(
          compressed.byteOffset,
          compressed.byteOffset + compressed.byteLength
        ) as ArrayBuffer
      );
      await writer.close();
    } catch {
      // Reader abort surfaces below.
    }
  })();

  const chunks: Uint8Array[] = [];
  let total = 0;
  const effectiveMax = Math.min(maxEntryBytes, remainingExpandedBytes);
  const compBasis = Math.max(1, compressed.byteLength, outerCompressedBasis);

  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      const chunk = next.value;
      total += chunk.byteLength;
      if (total > effectiveMax) {
        await reader.cancel();
        throw new WorkspaceMigrationError(
          'migration-zip-bomb',
          'ZIP entry exceeded expanded byte limit during streaming inflation.'
        );
      }
      if (
        total >= minRatioCheckBytes &&
        total / compBasis > maxCompressionRatio
      ) {
        await reader.cancel();
        throw new WorkspaceMigrationError(
          'migration-zip-bomb',
          'ZIP entry exceeded compression ratio limit during streaming inflation.'
        );
      }
      chunks.push(chunk);
    }
  } finally {
    await writePromise;
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

function findEocdOffset(bytes: Uint8Array): number {
  const minPos = Math.max(0, bytes.length - 65_557);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let pos = bytes.length - 22; pos >= minPos; pos -= 1) {
    if (view.getUint32(pos, true) === ZIP_EOCD_SIG) {
      const commentLen = view.getUint16(pos + 20, true);
      if (pos + 22 + commentLen === bytes.length) {
        return pos;
      }
    }
  }
  return -1;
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
  budget.entries.sort((a, b) => compareBytewise(a.path, b.path));
  return {
    entries: budget.entries,
    skippedControlEntries: budget.skippedControlEntries,
    totalCompressedBytes: budget.totalCompressedBytes,
    totalExpandedBytes: budget.totalExpandedBytes,
  };
}

export function buildDeterministicZipArchive(
  entries: ReadonlyArray<Readonly<{ bytes: Uint8Array; path: string }>>
): Uint8Array {
  const sorted = [...entries].sort((a, b) => compareBytewise(a.path, b.path));
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of sorted) {
    const nameBytes = UTF8_ENCODER.encode(entry.path);
    const data = entry.bytes;
    const crc = computeCrc32(data);

    // Local File Header (fixed DOS time 00:00:00, date 1980-01-01 = 0x0021)
    const lfh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lfh.buffer);
    lv.setUint32(0, ZIP_LFH_SIG, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, ZIP_UTF8_FLAG, true);
    lv.setUint16(8, 0, true);
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0x00_21, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.byteLength, true);
    lv.setUint32(22, data.byteLength, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    lfh.set(nameBytes, 30);

    localParts.push(lfh, data);

    const cdh = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cdh.buffer);
    cv.setUint32(0, ZIP_CDH_SIG, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, ZIP_UTF8_FLAG, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0x00_21, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.byteLength, true);
    cv.setUint32(24, data.byteLength, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    cdh.set(nameBytes, 46);
    cdParts.push(cdh);

    offset += lfh.byteLength + data.byteLength;
  }

  let cdSize = 0;
  for (const p of cdParts) cdSize += p.byteLength;

  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, ZIP_EOCD_SIG, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, sorted.length, true);
  ev.setUint16(10, sorted.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const out = new Uint8Array(offset + cdSize + 22);
  let pos = 0;
  for (const p of localParts) {
    out.set(p, pos);
    pos += p.byteLength;
  }
  for (const p of cdParts) {
    out.set(p, pos);
    pos += p.byteLength;
  }
  out.set(eocd, pos);
  return out;
}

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

// Hardened XXE-Safe XML Scanner & HTML-Aware Scanner

const XHTML_NAMED_ENTITIES: Readonly<Record<string, string>> = Object.freeze({
  amp: '&',
  apos: "'",
  bull: '\u2022',
  copy: '\u00A9',
  divide: '\u00F7',
  gt: '>',
  hellip: '\u2026',
  laquo: '\u00AB',
  ldquo: '\u201C',
  lsquo: '\u2018',
  lt: '<',
  mdash: '\u2014',
  middot: '\u00B7',
  nbsp: '\u00A0',
  ndash: '\u2013',
  quot: '"',
  raquo: '\u00BB',
  rdquo: '\u201D',
  reg: '\u00AE',
  rsquo: '\u2019',
  times: '\u00D7',
  trade: '\u2122',
});

export function decodeHtmlXmlEntities(text: string): string {
  return text.replaceAll(
    /&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|[A-Za-z][A-Za-z0-9]{1,16});/g,
    (match, body: string) => {
      if (body.startsWith('#x') || body.startsWith('#X')) {
        const cp = Number.parseInt(body.slice(2), 16);
        if (cp > 0 && cp <= 0x10_ff_ff) return String.fromCodePoint(cp);
        return match;
      }
      if (body.startsWith('#')) {
        const cp = Number.parseInt(body.slice(1), 10);
        if (cp > 0 && cp <= 0x10_ff_ff) return String.fromCodePoint(cp);
        return match;
      }
      const mapped = XHTML_NAMED_ENTITIES[body.toLowerCase()];
      return mapped ?? match;
    }
  );
}

const EVERNOTE_OUTER_DOCTYPE_RE =
  /^<!DOCTYPE\s+en-export\s+SYSTEM\s+["']https?:\/\/xml\.evernote\.com\/pub\/evernote-export[234]?\.dtd["']\s*>$/i;
const EVERNOTE_INNER_DOCTYPE_RE =
  /^<!DOCTYPE\s+en-note\s+SYSTEM\s+["']https?:\/\/xml\.evernote\.com\/pub\/enml2?\.dtd["']\s*>$/i;

function parseXmlAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe =
    /([A-Za-z_:@][A-Za-z0-9_.:-]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(raw)) !== null) {
    const name = m[1];
    const val = m[2] ?? m[3] ?? m[4] ?? '';
    attrs[name] = decodeHtmlXmlEntities(val);
  }
  return attrs;
}

export function scanMigrationXmlSafe(
  xml: string,
  handlers: MigrationXmlEventHandlers,
  options?: Readonly<{
    limits?: MigrationLimits;
    mode?: MigrationXmlMode;
  }>
): void {
  const limits = resolveMigrationLimits(options?.limits);
  const mode = options?.mode ?? 'strict';
  if (xml.includes('\u0000')) {
    throw new WorkspaceMigrationError(
      'migration-xml-xxe-blocked',
      'XML payload contains NUL bytes.'
    );
  }

  let i = 0;
  let depth = 0;
  let nodes = 0;
  const len = xml.length;

  while (i < len) {
    const lt = xml.indexOf('<', i);
    if (lt === -1) {
      if (i < len && handlers.onText) {
        handlers.onText(decodeHtmlXmlEntities(xml.slice(i)));
      }
      break;
    }
    if (lt > i && handlers.onText) {
      handlers.onText(decodeHtmlXmlEntities(xml.slice(i, lt)));
    }

    if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9);
      if (end === -1) {
        throw new WorkspaceMigrationError(
          'migration-xml-xxe-blocked',
          'Unterminated CDATA section in XML.'
        );
      }
      const cdata = xml.slice(lt + 9, end);
      if (handlers.onCdata) handlers.onCdata(cdata);
      else if (handlers.onText) handlers.onText(cdata);
      i = end + 3;
      continue;
    }

    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      if (end === -1) break;
      i = end + 3;
      continue;
    }

    if (xml.startsWith('<?', lt)) {
      const end = xml.indexOf('?>', lt + 2);
      if (end === -1) break;
      i = end + 2;
      continue;
    }

    if (xml.startsWith('<!', lt)) {
      // Find closing '>' outside quotes/brackets to detect internal subsets.
      let pos = lt + 2;
      let sawBracket = false;
      let quote = '';
      while (pos < len) {
        const ch = xml[pos];
        if (quote) {
          if (ch === quote) quote = '';
        } else if (ch === '"' || ch === "'") {
          quote = ch;
        } else if (ch === '[') {
          sawBracket = true;
        } else if (ch === '>' && !sawBracket) {
          break;
        } else if (ch === ']' && sawBracket) {
          const nextGt = xml.indexOf('>', pos + 1);
          pos = nextGt === -1 ? len : nextGt;
          break;
        }
        pos += 1;
      }
      const decl = xml.slice(lt, Math.min(len, pos + 1)).trim();
      const upperDecl = decl.toUpperCase();

      if (
        sawBracket ||
        upperDecl.startsWith('<!ENTITY') ||
        upperDecl.startsWith('<!ELEMENT') ||
        upperDecl.startsWith('<!ATTLIST') ||
        upperDecl.startsWith('<!NOTATION')
      ) {
        throw new WorkspaceMigrationError(
          'migration-xml-xxe-blocked',
          'Blocked XML entity/DTD declaration (XXE defense).'
        );
      }
      if (upperDecl.startsWith('<!DOCTYPE')) {
        const allowed =
          (mode === 'enex-outer' && EVERNOTE_OUTER_DOCTYPE_RE.test(decl)) ||
          (mode === 'enex-inner' && EVERNOTE_INNER_DOCTYPE_RE.test(decl));
        if (!allowed) {
          throw new WorkspaceMigrationError(
            'migration-xml-xxe-blocked',
            'Blocked disallowed XML DOCTYPE declaration.'
          );
        }
        i = pos + 1;
        continue;
      }
      throw new WorkspaceMigrationError(
        'migration-xml-xxe-blocked',
        'Blocked unknown XML markup declaration.'
      );
    }

    // Parse tag end respecting attribute quotes
    let end = lt + 1;
    let quote = '';
    while (end < len) {
      const ch = xml[end];
      if (quote) {
        if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
      end += 1;
    }
    if (end >= len) break;

    const inner = xml.slice(lt + 1, end).trim();
    i = end + 1;
    if (inner.length === 0) continue;

    if (inner.startsWith('/')) {
      const closeName = inner.slice(1).trim().split(/\s+/)[0] ?? '';
      depth = Math.max(0, depth - 1);
      handlers.onCloseTag?.(closeName);
      continue;
    }

    const selfClosing = inner.endsWith('/');
    const tagBody = selfClosing ? inner.slice(0, -1).trim() : inner;
    const spaceIdx = tagBody.search(/\s/);
    const tagName = spaceIdx === -1 ? tagBody : tagBody.slice(0, spaceIdx);
    const attrStr = spaceIdx === -1 ? '' : tagBody.slice(spaceIdx + 1);

    nodes += 1;
    if (nodes > limits.maxXmlNodes) {
      throw new WorkspaceMigrationError(
        'migration-xml-nodes-exceeded',
        `XML node count exceeded limit (${limits.maxXmlNodes}).`
      );
    }

    if (!selfClosing) {
      depth += 1;
      if (depth > limits.maxXmlDepth) {
        throw new WorkspaceMigrationError(
          'migration-xml-depth-exceeded',
          `XML nesting depth exceeded limit (${limits.maxXmlDepth}).`
        );
      }
    }

    const attrs = attrStr ? parseXmlAttributes(attrStr) : {};
    handlers.onOpenTag?.(tagName, attrs, selfClosing);
    if (selfClosing) {
      handlers.onCloseTag?.(tagName);
    }
  }
}

const HTML_VOID_ELEMENTS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

const HTML_RAW_TEXT_ELEMENTS = new Set(['script', 'style']);

function scanMigrationHtmlSafe(
  html: string,
  handlers: MigrationXmlEventHandlers,
  limits?: MigrationLimits
): void {
  const resolved = resolveMigrationLimits(limits);
  if (html.includes('\u0000')) {
    throw new WorkspaceMigrationError(
      'migration-xml-xxe-blocked',
      'HTML payload contains NUL bytes.'
    );
  }
  let i = 0;
  let nodes = 0;
  const len = html.length;
  const openStack: string[] = [];

  while (i < len) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      if (i < len && handlers.onText) {
        handlers.onText(decodeHtmlXmlEntities(html.slice(i)));
      }
      break;
    }
    if (lt > i && handlers.onText) {
      handlers.onText(decodeHtmlXmlEntities(html.slice(i, lt)));
    }

    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      i = end === -1 ? len : end + 3;
      continue;
    }
    if (html.startsWith('<![CDATA[', lt)) {
      const end = html.indexOf(']]>', lt + 9);
      if (end === -1) break;
      const cdata = html.slice(lt + 9, end);
      if (handlers.onCdata) handlers.onCdata(cdata);
      else if (handlers.onText) handlers.onText(cdata);
      i = end + 3;
      continue;
    }
    if (html.startsWith('<!', lt)) {
      const gt = html.indexOf('>', lt + 2);
      const decl = html.slice(lt, gt === -1 ? len : gt + 1).trim();
      const upper = decl.toUpperCase();
      if (
        decl.includes('[') ||
        upper.startsWith('<!ENTITY') ||
        upper.startsWith('<!ELEMENT') ||
        upper.startsWith('<!ATTLIST')
      ) {
        throw new WorkspaceMigrationError(
          'migration-xml-xxe-blocked',
          'Blocked XML entity/DTD subset inside HTML document.'
        );
      }
      if (
        upper.startsWith('<!DOCTYPE') &&
        !/^<!DOCTYPE\s+html(?:\s+[^[]*)?>$/i.test(decl)
      ) {
        throw new WorkspaceMigrationError(
          'migration-xml-xxe-blocked',
          'Blocked non-HTML DOCTYPE declaration.'
        );
      }
      i = gt === -1 ? len : gt + 1;
      continue;
    }

    let end = lt + 1;
    let quote = '';
    while (end < len) {
      const ch = html[end];
      if (quote) {
        if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
      end += 1;
    }
    if (end >= len) break;

    const inner = html.slice(lt + 1, end).trim();
    i = end + 1;
    if (inner.length === 0) continue;

    if (inner.startsWith('/')) {
      const closeName = (
        inner.slice(1).trim().split(/\s+/)[0] ?? ''
      ).toLowerCase();
      const idx = openStack.lastIndexOf(closeName);
      if (idx !== -1) {
        while (openStack.length > idx) {
          const popped = openStack.pop();
          if (popped !== undefined) handlers.onCloseTag?.(popped);
        }
      }
      continue;
    }

    const explicitSelfClosing = inner.endsWith('/');
    const tagBody = explicitSelfClosing ? inner.slice(0, -1).trim() : inner;
    const spaceIdx = tagBody.search(/\s/);
    const rawTag = spaceIdx === -1 ? tagBody : tagBody.slice(0, spaceIdx);
    const tagName = rawTag.toLowerCase();
    const attrStr = spaceIdx === -1 ? '' : tagBody.slice(spaceIdx + 1);

    nodes += 1;
    if (nodes > resolved.maxXmlNodes) {
      throw new WorkspaceMigrationError(
        'migration-xml-nodes-exceeded',
        `HTML node count exceeded limit (${resolved.maxXmlNodes}).`
      );
    }

    const isVoid = explicitSelfClosing || HTML_VOID_ELEMENTS.has(tagName);
    const attrs = attrStr ? parseXmlAttributes(attrStr) : {};
    handlers.onOpenTag?.(tagName, attrs, isVoid);

    if (HTML_RAW_TEXT_ELEMENTS.has(tagName) && !explicitSelfClosing) {
      const closeRe = new RegExp(`</${tagName}\\s*>`, 'i');
      const rest = html.slice(i);
      const closeMatch = closeRe.exec(rest);
      if (closeMatch) {
        i += closeMatch.index + closeMatch[0].length;
      } else {
        i = len;
      }
      handlers.onCloseTag?.(tagName);
      continue;
    }

    if (isVoid) {
      handlers.onCloseTag?.(tagName);
    } else {
      openStack.push(tagName);
      if (openStack.length > resolved.maxXmlDepth) {
        // Implied-close recovery for unclosed HTML tags like <p> or <li>
        if (
          tagName === 'p' ||
          tagName === 'li' ||
          tagName === 'tr' ||
          tagName === 'td'
        ) {
          const prev = openStack.indexOf(tagName);
          if (prev !== -1 && prev < openStack.length - 1) {
            openStack.splice(prev, 1);
          }
        }
        if (openStack.length > resolved.maxXmlDepth) {
          throw new WorkspaceMigrationError(
            'migration-xml-depth-exceeded',
            `HTML nesting depth exceeded limit (${resolved.maxXmlDepth}).`
          );
        }
      }
    }
  }

  while (openStack.length > 0) {
    const popped = openStack.pop();
    if (popped !== undefined) handlers.onCloseTag?.(popped);
  }
}

// URL / SSRF Classification, Code-Aware XSS Sanitization, CWE-1236 & DLP

const SAFE_URL_SCHEMES = new Set(['http:', 'https:', 'mailto:']);

export function normalizeUrlForCheck(rawUrl: string): string {
  const decoded = decodeHtmlXmlEntities(rawUrl);
  return stripControlChars(decoded).replaceAll(' ', '').trim();
}

export function isPrivateOrBlockedHostLiteral(host: string): boolean {
  const lower = host.trim().toLowerCase().replace(/\.+$/, '');
  if (!lower) return true;
  if (
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower === 'metadata.google.internal' ||
    lower === 'instance-data'
  ) {
    return true;
  }
  const bare =
    lower.startsWith('[') && lower.endsWith(']') ? lower.slice(1, -1) : lower;
  // IPv6 loopback, link-local, ULA, IPv4-mapped
  if (bare.includes(':')) {
    if (
      bare === '::1' ||
      bare === '::' ||
      bare.startsWith('fe80:') ||
      bare.startsWith('fc') ||
      bare.startsWith('fd') ||
      bare.startsWith('::ffff:')
    ) {
      return true;
    }
    return false;
  }
  // IPv4 decimal / hex / octal / integer literal checks
  if (/^(?:0x[0-9a-f]+|\d+)$/i.test(bare)) return true;
  const parts = bare.split('.');
  if (parts.length === 4 && parts.every((p) => /^\d+$/.test(p))) {
    const octets = parts.map((p) => Number.parseInt(p, 10));
    if (octets.some((o) => o < 0 || o > 255)) return true;
    const [a, b] = octets;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
  }
  return false;
}

export type UrlSafetyCheck = Readonly<{
  kind: 'allowed' | 'blocked-scheme' | 'blocked-ssrf' | 'relative';
  normalized: string;
}>;

export function classifyUrlSafety(rawUrl: string): UrlSafetyCheck {
  const normalized = normalizeUrlForCheck(rawUrl);
  if (normalized.length === 0) {
    return { kind: 'relative', normalized: '' };
  }
  if (normalized.startsWith('//')) {
    return { kind: 'blocked-scheme', normalized };
  }
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*:)/.exec(normalized);
  if (!schemeMatch) {
    return { kind: 'relative', normalized };
  }
  const scheme = schemeMatch[1].toLowerCase();
  if (!SAFE_URL_SCHEMES.has(scheme)) {
    return { kind: 'blocked-scheme', normalized };
  }
  if (scheme === 'mailto:') {
    return { kind: 'allowed', normalized };
  }
  try {
    const parsed = new URL(normalized);
    if (parsed.username || parsed.password) {
      return { kind: 'blocked-ssrf', normalized };
    }
    if (isPrivateOrBlockedHostLiteral(parsed.hostname)) {
      return { kind: 'blocked-ssrf', normalized };
    }
    return { kind: 'allowed', normalized };
  } catch {
    return { kind: 'blocked-scheme', normalized };
  }
}

/**
 * Splits Markdown into alternating prose and code-fence/inline-code segments
 * so XSS stripping and [[wikilink]] rewriting never corrupt code blocks.
 */
function mapMarkdownProseOnly(
  markdown: string,
  transformProse: (prose: string) => string
): string {
  const lines = markdown.split('\n');
  const outLines: string[] = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;

  for (const line of lines) {
    const fenceMatch = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!inFence) {
        inFence = true;
        fenceChar = marker[0];
        fenceLen = marker.length;
      } else if (marker.startsWith(fenceChar) && marker.length >= fenceLen) {
        inFence = false;
        fenceChar = '';
        fenceLen = 0;
      }
      outLines.push(line);
      continue;
    }
    if (inFence) {
      outLines.push(line);
      continue;
    }

    // Split line by inline backtick spans
    let result = '';
    let i = 0;
    let proseStart = 0;
    while (i < line.length) {
      if (line[i] === '`') {
        let tickEnd = i;
        while (tickEnd < line.length && line[tickEnd] === '`') tickEnd += 1;
        const tickCount = tickEnd - i;
        const closing = line.indexOf('`'.repeat(tickCount), tickEnd);
        if (closing !== -1) {
          if (i > proseStart) {
            result += transformProse(line.slice(proseStart, i));
          }
          result += line.slice(i, closing + tickCount);
          i = closing + tickCount;
          proseStart = i;
          continue;
        }
        i = tickEnd;
        continue;
      }
      i += 1;
    }
    if (proseStart < line.length) {
      result += transformProse(line.slice(proseStart));
    }
    outLines.push(result);
  }
  return outLines.join('\n');
}

function escapeMarkdownTextFromHtml(text: string): string {
  return text.replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function sanitizeMarkdownXssAndLinks(
  markdown: string,
  sourcePath: string,
  quarantine: QuarantineFinding[],
  ledger: LossFidelityEntry[],
  externalUrls: Set<string>
): string {
  let xssCount = 0;
  let ssrfCount = 0;

  const cleaned = mapMarkdownProseOnly(markdown, (prose) => {
    let next = prose;

    // Strip active HTML tags (<script>, <iframe>, <object>, <embed>, <svg>, <math>, <style>, <meta http-equiv="refresh">)
    next = next.replaceAll(
      /<(script|iframe|object|embed|svg|math|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,
      () => {
        xssCount += 1;
        return '';
      }
    );
    next = next.replaceAll(
      /<(script|iframe|object|embed|svg|math|style|meta)\b[^>]*\/?>/gi,
      () => {
        xssCount += 1;
        return '';
      }
    );
    // Strip inline event handlers & dangerous HTML tags carrying on* attributes
    next = next.replaceAll(/<[a-zA-Z][^>]*\bon[a-zA-Z]+\s*=[^>]*>/gi, () => {
      xssCount += 1;
      return '';
    });
    // Strip angle-bracket autolinks with dangerous schemes (<javascript:...>)
    next = next.replaceAll(
      /<([a-zA-Z][a-zA-Z0-9+.-]*:[^>\s]+)>/g,
      (m, url: string) => {
        const check = classifyUrlSafety(url);
        if (check.kind === 'blocked-scheme') {
          xssCount += 1;
          return '';
        }
        if (check.kind === 'blocked-ssrf') {
          ssrfCount += 1;
          return '';
        }
        return m;
      }
    );

    // Validate Markdown links and images [label](url) / ![alt](url)
    next = next.replaceAll(
      /(!?\[[^\]]*\])\((<[^>]+>|[^)\s]+(?:\s+"[^"]*")?)\)/g,
      (full, labelPart: string, rawTarget: string) => {
        const stripped =
          rawTarget.startsWith('<') && rawTarget.endsWith('>')
            ? rawTarget.slice(1, -1)
            : rawTarget.replace(/\s+"[^"]*"$/, '');
        const check = classifyUrlSafety(stripped);
        if (check.kind === 'blocked-scheme') {
          xssCount += 1;
          return labelPart.startsWith('!') ? '' : labelPart.slice(1, -1);
        }
        if (check.kind === 'blocked-ssrf') {
          ssrfCount += 1;
          return labelPart.startsWith('!') ? '' : labelPart.slice(1, -1);
        }
        if (
          labelPart.startsWith('!') &&
          check.kind === 'allowed' &&
          (check.normalized.startsWith('http://') ||
            check.normalized.startsWith('https://'))
        ) {
          externalUrls.add(check.normalized);
        }
        return full;
      }
    );

    // Validate Markdown reference link definitions: [id]: javascript:...
    next = next.replaceAll(
      /^([ \t]{0,3}\[[^\]]+\]:[ \t]*)(<[^>]+>|\S+)/gm,
      (full, prefix: string, rawTarget: string) => {
        const stripped =
          rawTarget.startsWith('<') && rawTarget.endsWith('>')
            ? rawTarget.slice(1, -1)
            : rawTarget;
        const check = classifyUrlSafety(stripped);
        if (check.kind === 'blocked-scheme') {
          xssCount += 1;
          return `${prefix}#blocked-unsafe-url`;
        }
        if (check.kind === 'blocked-ssrf') {
          ssrfCount += 1;
          return `${prefix}#blocked-ssrf-url`;
        }
        return full;
      }
    );

    return next;
  });

  if (xssCount > 0) {
    quarantine.push({
      action: 'stripped',
      category: 'xss',
      code: 'migration-xss-stripped',
      count: xssCount,
      sourcePath,
    });
    ledger.push({
      category: 'security',
      code: 'migration-xss-stripped',
      detail: `Stripped ${xssCount} active script, event handler, or disallowed URL scheme payload(s).`,
      severity: 'quarantined',
      sourcePath,
    });
  }
  if (ssrfCount > 0) {
    quarantine.push({
      action: 'stripped',
      category: 'ssrf',
      code: 'migration-ssrf-url-blocked',
      count: ssrfCount,
      sourcePath,
    });
    ledger.push({
      category: 'security',
      code: 'migration-ssrf-url-blocked',
      detail: `Blocked ${ssrfCount} private, loopback, or metadata remote URL(s).`,
      severity: 'quarantined',
      sourcePath,
    });
  }
  return cleaned;
}

// Smart CWE-1236 / DDE detection preserving legitimate negative numbers (-5), phone numbers (+1 555 0100), and @handles
const FULLWIDTH_FORMULA_LEAD_MAP: Readonly<Record<string, string>> =
  Object.freeze({
    '\uFF0B': '+',
    '\uFF0D': '-',
    '\uFF1D': '=',
    '\uFF20': '@',
  });

export function isDangerousCsvFormulaCell(raw: string): boolean {
  if (raw.length === 0) return false;
  const trimmed = stripLeadingZeroWidthAndControls(raw);
  if (trimmed.length === 0) return false;

  const first = FULLWIDTH_FORMULA_LEAD_MAP[trimmed[0]] ?? trimmed[0];
  // Any leading '=' is always a spreadsheet formula / DDE vector
  if (first === '=') return true;

  // Leading tab/CR/LF followed by formula trigger is a classic CWE-1236 bypass
  if (/^[\t\r\n]/.test(raw) && /^[=+\-@]/.test(trimmed)) return true;

  // Allow plain negative numbers (-5, -12.34, -$100) and international phone numbers (+1 555 0100)
  if (first === '-' || first === '+') {
    if (/^[+-]\s?\$?\d[\d,]*(?:\.\d+)?%?$/.test(trimmed)) return false;
    if (/^\+\d[\d\s().-]{6,20}$/.test(trimmed)) return false;
    // Flag formula/DDE expressions like +CMD|' /C calc'!A0, +1+1, -2+3, +SUM(A1:A2)
    if (
      /[|!(]|^[+-][A-Za-z_][A-Za-z0-9_.]*\(|^[+-]\d+\s*[+\-*/]/.test(trimmed)
    ) {
      return true;
    }
    return false;
  }

  // Allow simple @handles (@alice, @team-ops), flag @SUM(...), @CMD|...
  if (first === '@') {
    if (/^@[A-Za-z0-9_.-]{1,64}$/.test(trimmed)) return false;
    return true;
  }

  return false;
}

export function sanitizeCsvExportCell(raw: string): string {
  const trimmed = stripLeadingZeroWidthAndControls(raw);
  if (trimmed.length === 0) return raw;
  const first = FULLWIDTH_FORMULA_LEAD_MAP[trimmed[0]] ?? trimmed[0];
  if (
    first === '=' ||
    first === '+' ||
    first === '-' ||
    first === '@' ||
    /^[\t\r\n]/.test(raw)
  ) {
    return `'${raw}`;
  }
  return raw;
}

// Deterministic DLP Scanner (Zero Raw Secret Echo)

function passesLuhn(digits: string): boolean {
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let dbl = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let d = digits.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return false;
    if (dbl) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

function hasCardIinPrefix(digits: string): boolean {
  const p2 = Number.parseInt(digits.slice(0, 2), 10);
  const p4 = Number.parseInt(digits.slice(0, 4), 10);
  if (digits.startsWith('4')) return true;
  if ((p2 >= 51 && p2 <= 55) || (p4 >= 2221 && p4 <= 2720)) return true;
  if (p2 === 34 || p2 === 37) return true;
  if (digits.startsWith('6011') || digits.startsWith('65')) return true;
  return false;
}

function passesIbanMod97(raw: string): boolean {
  const compact = raw.replaceAll(/[\s-]+/g, '').toUpperCase();
  if (compact.length < 15 || compact.length > 34) return false;
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]+$/.test(compact)) return false;
  const rearranged = compact.slice(4) + compact.slice(0, 4);
  let remainder = 0;
  for (let i = 0; i < rearranged.length; i += 1) {
    const code = rearranged.charCodeAt(i);
    if (code >= 48 && code <= 57) {
      remainder = (remainder * 10 + (code - 48)) % 97;
    } else {
      const val = code - 55;
      remainder = (remainder * 100 + val) % 97;
    }
  }
  return remainder === 1;
}

export type DlpScanMatch = Readonly<{
  detector: MigrationDlpDetector;
  end: number;
  start: number;
}>;

export function scanMigrationDlpMatches(
  text: string,
  detectors: readonly MigrationDlpDetector[] = DEFAULT_MIGRATION_DLP_DETECTORS
): readonly DlpScanMatch[] {
  const active = new Set(detectors);
  const matches: DlpScanMatch[] = [];

  if (active.has('private-key')) {
    const re =
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]{16,4096}?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      matches.push({
        detector: 'private-key',
        end: m.index + m[0].length,
        start: m.index,
      });
    }
  }

  if (active.has('aws-key')) {
    const re = /\b(?:AKIA|ASIA|AGPA|AIDA|AROA|AIPA|ANPA|ANVA)[0-9A-Z]{16}\b/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      matches.push({
        detector: 'aws-key',
        end: m.index + m[0].length,
        start: m.index,
      });
    }
  }

  if (active.has('api-token')) {
    const re =
      /\b(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|sk_live_[A-Za-z0-9]{16,}|xox[baprs]-[A-Za-z0-9-]{16,}|AIza[0-9A-Za-z_-]{35})\b/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      matches.push({
        detector: 'api-token',
        end: m.index + m[0].length,
        start: m.index,
      });
    }
  }

  if (active.has('ssn')) {
    const re = /\b(?!000|666|9\d\d)(\d{3})-(?!00)(\d{2})-(?!0000)(\d{4})\b/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      matches.push({
        detector: 'ssn',
        end: m.index + m[0].length,
        start: m.index,
      });
    }
  }

  if (active.has('credit-card')) {
    const re = /\b(?:\d[ -]*?){13,19}\b/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const digits = m[0].replaceAll(/[^0-9]/g, '');
      if (hasCardIinPrefix(digits) && passesLuhn(digits)) {
        matches.push({
          detector: 'credit-card',
          end: m.index + m[0].length,
          start: m.index,
        });
      }
    }
  }

  if (active.has('iban')) {
    const re =
      /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){3,7}(?:[ ]?[A-Z0-9]{1,4})?\b/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      if (passesIbanMod97(m[0])) {
        matches.push({
          detector: 'iban',
          end: m.index + m[0].length,
          start: m.index,
        });
      }
    }
  }

  if (active.has('email')) {
    const re = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      matches.push({
        detector: 'email',
        end: m.index + m[0].length,
        start: m.index,
      });
    }
  }

  return matches.sort((a, b) => a.start - b.start || a.end - b.end);
}

export function redactDlpText(
  text: string,
  matches: readonly DlpScanMatch[]
): string {
  if (matches.length === 0) return text;
  let out = '';
  let cursor = 0;
  for (const m of matches) {
    if (m.start < cursor) continue;
    out += text.slice(cursor, m.start);
    out += `[REDACTED:${m.detector}]`;
    cursor = m.end;
  }
  out += text.slice(cursor);
  return out;
}

// CSV Parser & Records Table Materializer (.base + Row Notes)

export function parseCsvTable(text: string): Readonly<{
  headers: readonly string[];
  rows: ReadonlyArray<Readonly<Record<string, string>>>;
}> {
  const cleaned = (text.startsWith(BOM) ? text.slice(1) : text).replaceAll(
    /\r\n?/g,
    '\n'
  );
  const grid: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    if (inQuotes) {
      if (ch === '"') {
        if (cleaned[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      if (row.some((c) => c.trim().length > 0)) {
        grid.push(row);
      }
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  row.push(cell);
  if (row.some((c) => c.trim().length > 0)) {
    grid.push(row);
  }
  if (grid.length === 0) return { headers: [], rows: [] };

  const headers = grid[0].map((h, idx) => h.trim() || `Column ${idx + 1}`);
  const rows: Array<Record<string, string>> = [];
  for (let r = 1; r < grid.length; r += 1) {
    const rec: Record<string, string> = {};
    for (let c = 0; c < headers.length; c += 1) {
      rec[headers[c]] = (grid[r][c] ?? '').trim();
    }
    rows.push(rec);
  }
  return { headers, rows };
}

function inferColumnKind(values: readonly string[]): Readonly<{
  kind: MigratedRecordColumnKind;
  options?: readonly string[];
}> {
  const nonEmpty = values.map((v) => v.trim()).filter((v) => v.length > 0);
  if (nonEmpty.length === 0) return { kind: 'text' };

  if (
    nonEmpty.every((v) => /^(?:true|false|yes|no|checked|unchecked)$/i.test(v))
  ) {
    return { kind: 'boolean' };
  }
  if (nonEmpty.every((v) => /^-?\$?\d[\d,]*(?:\.\d+)?%?$/.test(v))) {
    return { kind: 'number' };
  }
  if (nonEmpty.every((v) => /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2})?/.test(v))) {
    return { kind: 'date' };
  }
  if (nonEmpty.every((v) => /^https?:\/\/\S+$/i.test(v))) {
    return { kind: 'url' };
  }
  if (
    nonEmpty.every((v) =>
      /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(v)
    )
  ) {
    return { kind: 'email' };
  }
  const unique = [...new Set(nonEmpty)].sort(compareBytewise);
  if (
    unique.length <= 12 &&
    nonEmpty.length >= 2 &&
    unique.length < nonEmpty.length
  ) {
    return { kind: 'select', options: unique };
  }
  return { kind: 'text' };
}

function coerceRecordCell(
  raw: string,
  kind: MigratedRecordColumnKind
): MigratedRecordCell {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (kind === 'boolean') {
    return /^(?:true|yes|checked)$/i.test(trimmed);
  }
  if (kind === 'number') {
    const num = Number(trimmed.replaceAll(/[$%,]/g, ''));
    return Number.isFinite(num) ? num : trimmed;
  }
  return trimmed;
}

function escapeCsvField(raw: string): string {
  const safe = sanitizeCsvExportCell(raw);
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replaceAll('"', '""')}"`;
  }
  return safe;
}

function escapeMdTableCell(raw: string): string {
  return raw.replaceAll('|', '\\|').replaceAll(/\r?\n/g, ' ');
}

// Source Detection & Per-Format Adapters (Notion, Obsidian, Logseq, ENEX, Confluence, DOCX)

const NOTION_UUID_SUFFIX_RE = /^(.*?)\s+([0-9a-f]{32})(?:_all)?$/i;

function stripNotionUuid(name: string): Readonly<{
  isAllCsv: boolean;
  notionId?: string;
  title: string;
}> {
  const dotIdx = name.lastIndexOf('.');
  const stem = dotIdx > 0 ? name.slice(0, dotIdx) : name;
  const isAllCsv = /_all$/i.test(stem);
  const m = NOTION_UUID_SUFFIX_RE.exec(stem);
  if (m) {
    return {
      isAllCsv,
      notionId: m[2].toLowerCase(),
      title: m[1].trim() || 'Untitled',
    };
  }
  return { isAllCsv, title: stem.trim() || 'Untitled' };
}

function inferMimeTypeFromPath(path: string): string {
  const lower = path.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  if (lower.endsWith('.pdf')) return 'application/pdf';
  if (lower.endsWith('.csv')) return 'text/csv';
  if (lower.endsWith('.docx')) {
    return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  }
  if (lower.endsWith('.txt') || lower.endsWith('.md')) return 'text/plain';
  return 'application/octet-stream';
}

export function detectMigrationSource(
  entries: readonly MigrationInputEntry[],
  hint?: MigrationSourceFormat
): MigrationSourceDetection {
  let markdown = 0;
  let csv = 0;
  let docx = 0;
  let enex = 0;
  let html = 0;
  let other = 0;

  let notionUuidHits = 0;
  let obsidianHits = 0;
  let logseqHits = 0;
  let confluenceHits = 0;

  for (const e of entries) {
    const p = e.path.replaceAll('\\', '/');
    const lower = p.toLowerCase();
    if (lower.endsWith('.md') || lower.endsWith('.markdown')) {
      markdown += 1;
      const base = p.split('/').pop() ?? p;
      if (NOTION_UUID_SUFFIX_RE.test(base.replace(/\.(md|markdown)$/i, ''))) {
        notionUuidHits += 1;
      }
      if (lower.startsWith('pages/') || lower.startsWith('journals/')) {
        logseqHits += 1;
      }
      if (e.text && /(?:^|\n)[a-zA-Z0-9_-]+::\s+/.test(e.text)) {
        logseqHits += 1;
      }
    } else if (lower.endsWith('.csv')) {
      csv += 1;
      const base = p.split('/').pop() ?? p;
      if (NOTION_UUID_SUFFIX_RE.test(base.replace(/\.csv$/i, ''))) {
        notionUuidHits += 1;
      }
    } else if (lower.endsWith('.docx')) {
      docx += 1;
    } else if (lower.endsWith('.enex')) {
      enex += 1;
    } else if (
      lower.endsWith('.html') ||
      lower.endsWith('.htm') ||
      lower.endsWith('.xhtml')
    ) {
      html += 1;
      if (
        lower.endsWith('index.html') ||
        /_\d+\.html$/i.test(lower) ||
        (e.text &&
          /ac:structured-macro|confluence-information-macro/i.test(e.text))
      ) {
        confluenceHits += 1;
      }
    } else {
      other += 1;
      if (lower.includes('.obsidian/')) obsidianHits += 2;
      if (lower.startsWith('logseq/')) logseqHits += 2;
      if (lower === 'entities.xml' || lower.endsWith('/entities.xml')) {
        confluenceHits += 2;
      }
    }
  }

  const counts = { csv, docx, enex, html, markdown, other };
  if (hint) {
    return {
      confidence: 1,
      counts,
      format: hint,
      reasons: [`Explicit source format: ${hint}`],
    };
  }
  if (enex > 0) {
    return {
      confidence: 0.98,
      counts,
      format: 'enex',
      reasons: [`Detected ${enex} Evernote .enex file(s)`],
    };
  }
  if (docx > 0 && markdown === 0 && html === 0) {
    return {
      confidence: 0.96,
      counts,
      format: 'docx',
      reasons: [`Detected ${docx} .docx document(s)`],
    };
  }
  if (confluenceHits > 0 || (html > 0 && markdown === 0)) {
    return {
      confidence: 0.92,
      counts,
      format: 'confluence',
      reasons: [`Detected Confluence HTML/storage dump (${html} HTML file(s))`],
    };
  }
  if (notionUuidHits > 0) {
    return {
      confidence: 0.95,
      counts,
      format: 'notion',
      reasons: [`Detected ${notionUuidHits} Notion 32-hex UUID filename(s)`],
    };
  }
  if (logseqHits > 0) {
    return {
      confidence: 0.9,
      counts,
      format: 'logseq',
      reasons: [`Detected Logseq pages/journals or property:: syntax`],
    };
  }
  return {
    confidence: obsidianHits > 0 ? 0.95 : 0.75,
    counts,
    format: 'obsidian',
    reasons: [
      obsidianHits > 0
        ? 'Detected .obsidian vault metadata'
        : 'Defaulted to Obsidian Markdown vault format',
    ],
  };
}

function getEntryText(entry: MigrationInputEntry): string {
  if (typeof entry.text === 'string') return entry.text;
  if (entry.bytes) return UTF8_DECODER_LENIENT.decode(entry.bytes);
  return '';
}

function getEntryBytes(entry: MigrationInputEntry): Uint8Array {
  if (entry.bytes) return entry.bytes;
  return UTF8_ENCODER.encode(entry.text ?? '');
}

// --- Notion Adapter ---

function extractNotionEntries(
  entries: readonly MigrationInputEntry[],
  ledger: LossFidelityEntry[]
): NormalizedWorkspaceInput {
  const documents: NormalizedSourceDocument[] = [];
  const tables: NormalizedSourceTable[] = [];
  const assets: NormalizedSourceAsset[] = [];

  // Deduplicate Notion <DB> <uuid>_all.csv when <DB> <uuid>.csv exists
  const csvBaseIds = new Set<string>();
  for (const e of entries) {
    if (e.path.toLowerCase().endsWith('.csv')) {
      const base = e.path.split('/').pop() ?? e.path;
      const info = stripNotionUuid(base);
      if (info.notionId && !info.isAllCsv) {
        csvBaseIds.add(info.notionId);
      }
    }
  }

  for (const entry of entries) {
    const lower = entry.path.toLowerCase();
    const baseName = entry.path.split('/').pop() ?? entry.path;

    if (lower.endsWith('.md') || lower.endsWith('.markdown')) {
      const text = getEntryText(entry);
      const info = stripNotionUuid(baseName);
      const lines = text.replaceAll(/\r\n?/g, '\n').split('\n');
      let { title } = info;
      const frontmatter: Record<string, StrictFrontmatterScalar> = {};
      if (info.notionId) frontmatter.source_id = info.notionId;

      let idx = 0;
      if (lines[0]?.startsWith('# ')) {
        title = lines[0].slice(2).trim() || title;
        idx = 1;
        while (idx < lines.length && lines[idx].trim() === '') idx += 1;
        // Extract Notion top-of-page "Property: Value" metadata lines before blank line
        while (idx < lines.length && lines[idx].trim() !== '') {
          const propMatch = /^([A-Za-z][A-Za-z0-9 _-]{0,40}):\s+(.+)$/.exec(
            lines[idx]
          );
          if (!propMatch) break;
          const k = propMatch[1].trim().toLowerCase().replaceAll(/\s+/g, '_');
          frontmatter[k] = propMatch[2].trim();
          idx += 1;
        }
      }
      const body = lines.slice(idx).join('\n').trim();
      if (/\[Synced Block\]|<aside>/i.test(body)) {
        ledger.push({
          category: 'macro',
          code: 'notion-callout-or-synced-block',
          detail: 'Converted Notion <aside> callout or flagged synced block.',
          severity: 'warning',
          sourcePath: entry.path,
        });
      }
      const cleanBody = body.replaceAll(
        /<aside>\s*([\s\S]*?)\s*<\/aside>/gi,
        (_m, inner: string) =>
          inner
            .trim()
            .split('\n')
            .map((l) => `> ${l}`)
            .join('\n')
      );

      documents.push({
        body: cleanBody,
        frontmatter,
        rawMarkdown: text,
        sourceId: info.notionId,
        sourcePath: entry.path,
        title,
      });
    } else if (lower.endsWith('.csv')) {
      const info = stripNotionUuid(baseName);
      if (info.isAllCsv && info.notionId && csvBaseIds.has(info.notionId)) {
        ledger.push({
          category: 'format',
          code: 'notion-duplicate-all-csv-skipped',
          detail:
            'Skipped duplicate Notion _all.csv export in favor of canonical database CSV.',
          severity: 'info',
          sourcePath: entry.path,
        });
        continue;
      }
      const parsed = parseCsvTable(getEntryText(entry));
      if (parsed.headers.length > 0) {
        tables.push({
          name: info.title,
          rows: parsed.rows,
          sourcePath: entry.path,
        });
      }
    } else {
      assets.push({
        bytes: getEntryBytes(entry),
        mimeType: inferMimeTypeFromPath(entry.path),
        sourcePath: entry.path,
      });
    }
  }

  return { assets, documents, source: 'notion', tables };
}

// --- Obsidian Adapter ---

function extractObsidianEntries(
  entries: readonly MigrationInputEntry[],
  ledger: LossFidelityEntry[]
): NormalizedWorkspaceInput {
  const documents: NormalizedSourceDocument[] = [];
  const tables: NormalizedSourceTable[] = [];
  const assets: NormalizedSourceAsset[] = [];

  for (const entry of entries) {
    const normalized = entry.path.replaceAll('\\', '/');
    const lower = normalized.toLowerCase();
    if (
      lower.startsWith('.obsidian/') ||
      lower.includes('/.obsidian/') ||
      lower.startsWith('.trash/') ||
      lower.includes('/.trash/')
    ) {
      ledger.push({
        category: 'path',
        code: 'obsidian-control-dir-skipped',
        detail: 'Skipped Obsidian internal metadata file.',
        severity: 'info',
        sourcePath: entry.path,
      });
      continue;
    }

    if (lower.endsWith('.md') || lower.endsWith('.markdown')) {
      const raw = getEntryText(entry);
      const parsedFm = parseStrictFrontmatterLocal(raw);
      const split = splitFrontmatterAndBody(raw);
      const base = normalized.split('/').pop() ?? normalized;
      const stem = base.replace(/\.(md|markdown)$/i, '');
      const fmFields =
        parsedFm.status === 'valid'
          ? { ...parsedFm.fields }
          : ({} as Record<string, StrictFrontmatterScalar>);
      const title =
        typeof fmFields.title === 'string' && fmFields.title.trim().length > 0
          ? fmFields.title.trim()
          : stem;
      const aliases: string[] = [];
      if (Array.isArray(fmFields.aliases)) {
        for (const a of fmFields.aliases) {
          if (typeof a === 'string' && a.trim()) aliases.push(a.trim());
        }
      } else if (typeof fmFields.alias === 'string' && fmFields.alias.trim()) {
        aliases.push(fmFields.alias.trim());
      }
      documents.push({
        aliases,
        body: split.body,
        frontmatter: fmFields,
        rawMarkdown: raw,
        sourcePath: entry.path,
        title,
      });
    } else if (lower.endsWith('.csv')) {
      const base = normalized.split('/').pop() ?? normalized;
      const parsed = parseCsvTable(getEntryText(entry));
      if (parsed.headers.length > 0) {
        tables.push({
          name: base.replace(/\.csv$/i, ''),
          rows: parsed.rows,
          sourcePath: entry.path,
        });
      }
    } else {
      assets.push({
        bytes: getEntryBytes(entry),
        mimeType: inferMimeTypeFromPath(entry.path),
        sourcePath: entry.path,
      });
    }
  }

  return { assets, documents, source: 'obsidian', tables };
}

// --- Logseq Adapter ---

function extractLogseqEntries(
  entries: readonly MigrationInputEntry[],
  ledger: LossFidelityEntry[]
): NormalizedWorkspaceInput {
  const documents: NormalizedSourceDocument[] = [];
  const assets: NormalizedSourceAsset[] = [];
  const blockIndex = new Map<string, string>();
  const rawDocs: Array<{ entry: MigrationInputEntry; text: string }> = [];

  for (const entry of entries) {
    const normalized = entry.path.replaceAll('\\', '/');
    const lower = normalized.toLowerCase();
    if (lower.startsWith('logseq/') || lower.includes('/logseq/')) {
      ledger.push({
        category: 'path',
        code: 'logseq-config-skipped',
        detail: 'Skipped Logseq graph configuration file.',
        severity: 'info',
        sourcePath: entry.path,
      });
      continue;
    }
    if (lower.endsWith('.md')) {
      const text = getEntryText(entry);
      rawDocs.push({ entry, text });
      // Index block UUIDs (id:: <uuid>) for ((uuid)) block reference resolution
      const lines = text.replaceAll(/\r\n?/g, '\n').split('\n');
      for (let i = 0; i < lines.length; i += 1) {
        const idMatch = /^[ \t]*id::\s+([0-9a-f-]{8,64})\s*$/i.exec(lines[i]);
        if (idMatch && i > 0) {
          const prevText = lines[i - 1].replace(/^[ \t]*-\s+/, '').trim();
          if (prevText.length > 0) {
            blockIndex.set(idMatch[1].toLowerCase(), prevText);
          }
        }
      }
    } else {
      assets.push({
        bytes: getEntryBytes(entry),
        mimeType: inferMimeTypeFromPath(entry.path),
        sourcePath: entry.path,
      });
    }
  }

  for (const { entry, text } of rawDocs) {
    const normalized = entry.path.replaceAll('\\', '/');
    const base = normalized.split('/').pop() ?? normalized;
    const rawStem = base.replace(/\.md$/i, '');
    const isJournal = normalized.toLowerCase().startsWith('journals/');
    const title = isJournal
      ? rawStem.replaceAll('_', '-')
      : rawStem.replaceAll('___', '/');
    const aliases: string[] = [];
    if (rawStem.includes('___')) aliases.push(rawStem);
    if (isJournal) aliases.push(rawStem);

    const lines = text.replaceAll(/\r\n?/g, '\n').split('\n');
    const frontmatter: Record<string, StrictFrontmatterScalar> = {};
    const bodyLines: string[] = [];
    let inPageProps = true;
    let inOrgBlock: 'quote' | 'src' | 'tip' | null = null;
    let unresolvedBlockRefs = 0;

    for (const rawLine of lines) {
      const trimmed = rawLine.trim();
      // Skip block-level internal properties (id::, collapsed::, logseq.*::)
      if (/^(?:id|collapsed|heading|logseq\.[a-z0-9_-]+)::\s*/i.test(trimmed)) {
        continue;
      }
      if (
        inPageProps &&
        !rawLine.startsWith('-') &&
        !rawLine.startsWith('\t')
      ) {
        const propMatch = /^([A-Za-z][A-Za-z0-9 _-]{0,40})::\s*(.+)$/.exec(
          trimmed
        );
        if (propMatch) {
          const k = propMatch[1].trim().toLowerCase().replaceAll(/\s+/g, '_');
          const v = propMatch[2].trim();
          if (k === 'tags') {
            frontmatter.tags = v
              .split(/[,\s]+/)
              .map((t) => t.replaceAll(/^\[\[|\]\]$|^#/g, '').trim())
              .filter((t) => t.length > 0);
          } else {
            frontmatter[k] = v;
          }
          continue;
        }
        if (trimmed.length === 0) continue;
        inPageProps = false;
      }

      if (/^#\+BEGIN_SRC(?:\s+(\S+))?/i.test(trimmed)) {
        const lang = /^#\+BEGIN_SRC\s+(\S+)/i.exec(trimmed)?.[1] ?? '';
        inOrgBlock = 'src';
        bodyLines.push(`\`\`\`${lang}`);
        continue;
      }
      if (/^#\+END_SRC/i.test(trimmed) && inOrgBlock === 'src') {
        inOrgBlock = null;
        bodyLines.push('```');
        continue;
      }
      if (/^#\+BEGIN_(?:QUOTE|TIP)/i.test(trimmed)) {
        inOrgBlock = /^#\+BEGIN_TIP/i.test(trimmed) ? 'tip' : 'quote';
        if (inOrgBlock === 'tip') bodyLines.push('> [!tip]');
        continue;
      }
      if (/^#\+END_(?:QUOTE|TIP)/i.test(trimmed) && inOrgBlock) {
        inOrgBlock = null;
        continue;
      }

      let line = rawLine;
      // Convert Logseq task markers
      line = line.replace(
        /^([ \t]*-\s+)(?:TODO|LATER|NOW|DOING|WAITING|IN-PROGRESS)\s+/,
        '$1[ ] '
      );
      line = line.replace(/^([ \t]*-\s+)(?:DONE|CANCELED)\s+/, '$1[x] ');
      // Resolve ((uuid)) block references
      line = line.replaceAll(
        /\(\(([0-9a-f-]{8,64})\)\)/gi,
        (_m, uuid: string) => {
          const resolved = blockIndex.get(uuid.toLowerCase());
          if (resolved) return resolved;
          unresolvedBlockRefs += 1;
          return `[unresolved-block:${uuid.slice(0, 8)}]`;
        }
      );

      if (inOrgBlock === 'quote' || inOrgBlock === 'tip') {
        bodyLines.push(`> ${line.replace(/^[ \t]*-\s+/, '')}`);
      } else {
        bodyLines.push(line);
      }
    }

    if (unresolvedBlockRefs > 0) {
      ledger.push({
        category: 'link',
        code: 'logseq-unresolved-block-ref',
        detail: `${unresolvedBlockRefs} Logseq ((uuid)) block reference(s) had no matching id:: target.`,
        severity: 'loss',
        sourcePath: entry.path,
      });
    }

    documents.push({
      aliases,
      body: bodyLines.join('\n').trim(),
      frontmatter,
      rawMarkdown: text,
      sourcePath: entry.path,
      title,
    });
  }

  return { assets, documents, source: 'logseq' };
}

// --- Evernote .enex Adapter (Two-Pass Safe XML + Pure-TS MD5 Resource Binding) ---

function convertEnmlToMarkdown(
  enml: string,
  resourceByMd5: ReadonlyMap<string, string>,
  sourcePath: string,
  limits: ResolvedMigrationLimits,
  ledger: LossFidelityEntry[],
  quarantine: QuarantineFinding[],
  externalUrls: Set<string>
): string {
  const out: string[] = [];
  let inLinkHref: string | null = null;
  let linkText = '';
  let listDepth = 0;
  let skipDepth = 0;
  let xssBlocked = 0;
  let cryptCount = 0;

  scanMigrationXmlSafe(
    enml,
    {
      onCloseTag: (rawTag) => {
        const tag = rawTag.toLowerCase();
        if (skipDepth > 0) {
          if (
            tag === 'script' ||
            tag === 'iframe' ||
            tag === 'object' ||
            tag === 'embed' ||
            tag === 'style'
          ) {
            skipDepth -= 1;
          }
          return;
        }
        if (tag === 'a' && inLinkHref !== null) {
          const check = classifyUrlSafety(inLinkHref);
          const safeLabel = escapeMarkdownTextFromHtml(
            linkText.trim() || inLinkHref
          );
          if (check.kind === 'blocked-scheme') {
            xssBlocked += 1;
            out.push(safeLabel);
          } else if (check.kind === 'blocked-ssrf') {
            out.push(safeLabel);
          } else {
            out.push(`[${safeLabel}](${check.normalized})`);
          }
          inLinkHref = null;
          linkText = '';
          return;
        }
        if (tag === 'strong' || tag === 'b') out.push('**');
        else if (tag === 'em' || tag === 'i') out.push('*');
        else if (tag === 'code') out.push('`');
        else if (tag === 'ul' || tag === 'ol') {
          listDepth = Math.max(0, listDepth - 1);
          out.push('\n');
        } else if (
          tag === 'div' ||
          tag === 'p' ||
          tag === 'li' ||
          /^h[1-6]$/.test(tag) ||
          tag === 'tr'
        ) {
          out.push('\n');
        }
      },
      onOpenTag: (rawTag, attrs) => {
        const tag = rawTag.toLowerCase();
        if (
          tag === 'script' ||
          tag === 'iframe' ||
          tag === 'object' ||
          tag === 'embed' ||
          tag === 'style'
        ) {
          xssBlocked += 1;
          skipDepth += 1;
          return;
        }
        if (skipDepth > 0) return;

        // Detect event handlers on any element
        for (const attrKey of Object.keys(attrs)) {
          if (/^on[a-z]/i.test(attrKey)) {
            xssBlocked += 1;
          }
        }

        if (tag === 'en-crypt') {
          cryptCount += 1;
          out.push('[encrypted-evernote-span]');
          return;
        }
        if (tag === 'en-todo') {
          out.push(attrs.checked === 'true' ? '- [x] ' : '- [ ] ');
          return;
        }
        if (tag === 'en-media') {
          const hash = (attrs.hash ?? '').toLowerCase();
          const assetPath = resourceByMd5.get(hash);
          if (assetPath) {
            out.push(`\n![[${assetPath}]]\n`);
          } else {
            ledger.push({
              category: 'asset',
              code: 'enex-unmatched-media-hash',
              detail: `Evernote <en-media> hash ${hash.slice(0, 12)} had no matching <resource>.`,
              severity: 'loss',
              sourcePath,
            });
          }
          return;
        }
        if (tag === 'img' && attrs.src) {
          const check = classifyUrlSafety(attrs.src);
          if (check.kind === 'allowed') {
            externalUrls.add(check.normalized);
            out.push(
              `![${escapeMarkdownTextFromHtml(attrs.alt ?? '')}](${check.normalized})`
            );
          } else {
            xssBlocked += 1;
          }
          return;
        }
        if (tag === 'a') {
          inLinkHref = attrs.href ?? '';
          linkText = '';
          return;
        }
        if (/^h([1-6])$/.test(tag)) {
          const level = Number.parseInt(tag[1], 10);
          out.push(`\n${'#'.repeat(level)} `);
        } else if (tag === 'strong' || tag === 'b') out.push('**');
        else if (tag === 'em' || tag === 'i') out.push('*');
        else if (tag === 'code') out.push('`');
        else if (tag === 'br') out.push('\n');
        else if (tag === 'hr') out.push('\n---\n');
        else if (tag === 'ul' || tag === 'ol') listDepth += 1;
        else if (tag === 'li') {
          out.push(`${'  '.repeat(Math.max(0, listDepth - 1))}- `);
        }
      },
      onText: (text) => {
        if (skipDepth > 0) return;
        const safe = escapeMarkdownTextFromHtml(text);
        if (inLinkHref !== null) {
          linkText += safe;
        } else {
          out.push(safe);
        }
      },
    },
    { limits, mode: 'enex-inner' }
  );

  if (xssBlocked > 0) {
    quarantine.push({
      action: 'stripped',
      category: 'xss',
      code: 'enex-xss-stripped',
      count: xssBlocked,
      sourcePath,
    });
  }
  if (cryptCount > 0) {
    ledger.push({
      category: 'format',
      code: 'enex-encrypted-span-loss',
      detail: `${cryptCount} <en-crypt> encrypted span(s) could not be decrypted automatically.`,
      severity: 'loss',
      sourcePath,
    });
  }

  return out
    .join('')
    .replaceAll(/\n{3,}/g, '\n\n')
    .trim();
}

function extractEnexEntries(
  entries: readonly MigrationInputEntry[],
  limits: ResolvedMigrationLimits,
  ledger: LossFidelityEntry[],
  quarantine: QuarantineFinding[]
): NormalizedWorkspaceInput {
  const documents: NormalizedSourceDocument[] = [];
  const assets: NormalizedSourceAsset[] = [];

  for (const entry of entries) {
    if (!entry.path.toLowerCase().endsWith('.enex')) continue;
    const xml = getEntryText(entry);
    let noteIndex = 0;

    type WorkingResource = {
      base64: string;
      fileName: string;
      mime: string;
    };
    type WorkingNote = {
      content: string;
      created: string;
      resources: WorkingResource[];
      tags: string[];
      title: string;
      updated: string;
    };

    let currentNote: WorkingNote | null = null;
    let currentResource: WorkingResource | null = null;
    let currentTag = '';
    let textBuf = '';

    scanMigrationXmlSafe(
      xml,
      {
        onCdata: (cdata) => {
          textBuf += cdata;
        },
        onCloseTag: (rawTag) => {
          const tag = rawTag.toLowerCase();
          if (tag === 'note' && currentNote) {
            noteIndex += 1;
            const resMap = new Map<string, string>();
            for (const res of currentNote.resources) {
              const decoded = decodeBase64ToBytes(res.base64);
              if (!decoded) {
                ledger.push({
                  category: 'asset',
                  code: 'enex-invalid-resource-base64',
                  detail:
                    'Skipped Evernote resource with invalid base64 payload.',
                  severity: 'warning',
                  sourcePath: entry.path,
                });
                continue;
              }
              if (decoded.byteLength > limits.maxAssetBytes) {
                ledger.push({
                  category: 'asset',
                  code: 'enex-asset-too-large',
                  detail: `Skipped Evernote resource exceeding ${limits.maxAssetBytes} bytes.`,
                  severity: 'warning',
                  sourcePath: entry.path,
                });
                continue;
              }
              const md5 = md5HexSync(decoded);
              const ext = res.mime.includes('png')
                ? '.png'
                : res.mime.includes('jpeg') || res.mime.includes('jpg')
                  ? '.jpg'
                  : res.mime.includes('pdf')
                    ? '.pdf'
                    : '.bin';
              const assetName = sanitizeMigratedSegment(
                res.fileName || `enex-${md5.slice(0, 8)}${ext}`
              );
              const assetSourcePath = `assets/${md5.slice(0, 8)}-${assetName}`;
              resMap.set(md5, assetSourcePath);
              assets.push({
                bytes: decoded,
                mimeType: res.mime || inferMimeTypeFromPath(assetSourcePath),
                sourcePath: assetSourcePath,
              });
            }

            const externalUrls = new Set<string>();
            const mdBody = convertEnmlToMarkdown(
              currentNote.content,
              resMap,
              entry.path,
              limits,
              ledger,
              quarantine,
              externalUrls
            );
            const fm: Record<string, StrictFrontmatterScalar> = {};
            if (currentNote.created) fm.created = currentNote.created;
            if (currentNote.updated) fm.updated = currentNote.updated;
            if (currentNote.tags.length > 0) fm.tags = currentNote.tags;

            documents.push({
              body: mdBody,
              externalAssetUrls: [...externalUrls],
              frontmatter: fm,
              sourceId: `enex-${noteIndex}`,
              sourcePath: `${entry.path}#note-${noteIndex}`,
              tags: currentNote.tags,
              title: currentNote.title.trim() || `Evernote Note ${noteIndex}`,
            });
            currentNote = null;
          } else if (tag === 'resource' && currentNote && currentResource) {
            currentNote.resources.push(currentResource);
            currentResource = null;
          } else if (currentResource) {
            if (tag === 'data') currentResource.base64 += textBuf;
            else if (tag === 'mime') currentResource.mime = textBuf.trim();
            else if (tag === 'file-name') {
              currentResource.fileName = textBuf.trim();
            }
          } else if (currentNote) {
            if (tag === 'title') currentNote.title = textBuf.trim();
            else if (tag === 'content') currentNote.content = textBuf;
            else if (tag === 'created') currentNote.created = textBuf.trim();
            else if (tag === 'updated') currentNote.updated = textBuf.trim();
            else if (tag === 'tag' && textBuf.trim()) {
              currentNote.tags.push(textBuf.trim());
            }
          }
          textBuf = '';
          currentTag = '';
        },
        onOpenTag: (rawTag) => {
          const tag = rawTag.toLowerCase();
          currentTag = tag;
          textBuf = '';
          if (tag === 'note') {
            currentNote = {
              content: '',
              created: '',
              resources: [],
              tags: [],
              title: '',
              updated: '',
            };
          } else if (tag === 'resource' && currentNote) {
            currentResource = { base64: '', fileName: '', mime: '' };
          }
        },
        onText: (t) => {
          if (currentTag) textBuf += t;
        },
      },
      { limits, mode: 'enex-outer' }
    );
  }

  return { assets, documents, source: 'enex' };
}

// --- Confluence HTML / Storage Format Adapter ---

function extractConfluenceEntries(
  entries: readonly MigrationInputEntry[],
  limits: ResolvedMigrationLimits,
  ledger: LossFidelityEntry[],
  quarantine: QuarantineFinding[]
): NormalizedWorkspaceInput {
  const documents: NormalizedSourceDocument[] = [];
  const assets: NormalizedSourceAsset[] = [];

  for (const entry of entries) {
    const lower = entry.path.toLowerCase();
    if (lower === 'entities.xml' || lower.endsWith('/entities.xml')) {
      throw new WorkspaceMigrationError(
        'migration-confluence-xml-backup-unsupported',
        'Confluence full XML backup (entities.xml) requires HTML or REST API v2 migration.',
        entry.path
      );
    }
    if (
      !lower.endsWith('.html') &&
      !lower.endsWith('.htm') &&
      !lower.endsWith('.xhtml')
    ) {
      assets.push({
        bytes: getEntryBytes(entry),
        mimeType: inferMimeTypeFromPath(entry.path),
        sourcePath: entry.path,
      });
      continue;
    }

    const html = getEntryText(entry);
    const out: string[] = [];
    const externalUrls = new Set<string>();
    let title = '';
    let inTitle = false;
    let inLinkHref: string | null = null;
    let linkBuf = '';
    let inCodeMacro = false;
    let inCalloutMacro: string | null = null;
    let skipDepth = 0;
    let xssBlocked = 0;

    scanMigrationHtmlSafe(
      html,
      {
        onCdata: (cdata) => {
          if (skipDepth > 0) return;
          if (inCodeMacro) {
            out.push(`\n\`\`\`\n${cdata}\n\`\`\`\n`);
          } else {
            out.push(escapeMarkdownTextFromHtml(cdata));
          }
        },
        onCloseTag: (tag) => {
          if (skipDepth > 0) {
            if (
              tag === 'script' ||
              tag === 'style' ||
              tag === 'iframe' ||
              tag === 'object' ||
              tag === 'embed'
            ) {
              skipDepth -= 1;
            }
            return;
          }
          if (tag === 'title') {
            inTitle = false;
            return;
          }
          if (tag === 'ac:structured-macro') {
            inCodeMacro = false;
            inCalloutMacro = null;
            out.push('\n');
            return;
          }
          if (tag === 'a' && inLinkHref !== null) {
            const label = escapeMarkdownTextFromHtml(
              linkBuf.trim() || inLinkHref
            );
            const check = classifyUrlSafety(inLinkHref);
            if (
              check.kind === 'blocked-scheme' ||
              check.kind === 'blocked-ssrf'
            ) {
              xssBlocked += 1;
              out.push(label);
            } else {
              out.push(`[${label}](${check.normalized})`);
            }
            inLinkHref = null;
            linkBuf = '';
            return;
          }
          if (tag === 'strong' || tag === 'b') out.push('**');
          else if (tag === 'em' || tag === 'i') out.push('*');
          else if (tag === 'code') out.push('`');
          else if (
            tag === 'p' ||
            tag === 'div' ||
            tag === 'li' ||
            /^h[1-6]$/.test(tag)
          ) {
            out.push('\n');
          }
        },
        onOpenTag: (tag, attrs) => {
          if (
            tag === 'script' ||
            tag === 'style' ||
            tag === 'iframe' ||
            tag === 'object' ||
            tag === 'embed'
          ) {
            xssBlocked += 1;
            skipDepth += 1;
            return;
          }
          if (skipDepth > 0) return;

          for (const k of Object.keys(attrs)) {
            if (/^on[a-z]/i.test(k)) xssBlocked += 1;
          }

          if (tag === 'title') {
            inTitle = true;
            return;
          }
          if (tag === 'ac:structured-macro') {
            const macroName = (attrs['ac:name'] ?? '').toLowerCase();
            if (macroName === 'code') {
              inCodeMacro = true;
            } else if (
              macroName === 'info' ||
              macroName === 'note' ||
              macroName === 'warning' ||
              macroName === 'tip' ||
              macroName === 'panel'
            ) {
              inCalloutMacro = macroName === 'panel' ? 'note' : macroName;
              out.push(`\n> [!${inCalloutMacro}]\n> `);
            } else if (macroName) {
              ledger.push({
                category: 'macro',
                code: `confluence-unsupported-macro:${macroName}`,
                detail: `Confluence macro "${macroName}" has no direct Markdown equivalent.`,
                severity: 'loss',
                sourcePath: entry.path,
                suggestion:
                  'Replace with a Plate block or smart chip after import.',
              });
            }
            return;
          }
          if (tag === 'ri:page' && attrs['ri:content-title']) {
            out.push(`[[${attrs['ri:content-title']}]]`);
            return;
          }
          if (tag === 'a') {
            inLinkHref = attrs.href ?? '';
            linkBuf = '';
            return;
          }
          if (tag === 'img' && attrs.src) {
            const check = classifyUrlSafety(attrs.src);
            if (check.kind === 'relative') {
              out.push(
                `![${escapeMarkdownTextFromHtml(attrs.alt ?? '')}](${check.normalized})`
              );
            } else if (check.kind === 'allowed') {
              externalUrls.add(check.normalized);
              out.push(
                `![${escapeMarkdownTextFromHtml(attrs.alt ?? '')}](${check.normalized})`
              );
            } else {
              xssBlocked += 1;
            }
            return;
          }
          if (/^h([1-6])$/.test(tag)) {
            out.push(`\n${'#'.repeat(Number.parseInt(tag[1], 10))} `);
          } else if (tag === 'strong' || tag === 'b') out.push('**');
          else if (tag === 'em' || tag === 'i') out.push('*');
          else if (tag === 'code') out.push('`');
          else if (tag === 'br') out.push('\n');
          else if (tag === 'li') out.push('- ');
        },
        onText: (text) => {
          if (skipDepth > 0) return;
          if (inTitle) {
            title += text;
            return;
          }
          const safe = escapeMarkdownTextFromHtml(text);
          if (inLinkHref !== null) {
            linkBuf += safe;
          } else if (inCalloutMacro) {
            out.push(safe.replaceAll('\n', '\n> '));
          } else {
            out.push(safe);
          }
        },
      },
      limits
    );

    if (xssBlocked > 0) {
      quarantine.push({
        action: 'stripped',
        category: 'xss',
        code: 'confluence-xss-stripped',
        count: xssBlocked,
        sourcePath: entry.path,
      });
    }

    const base = (entry.path.split('/').pop() ?? entry.path).replace(
      /\.(html|htm|xhtml)$/i,
      ''
    );
    const idMatch = /_(\d+)$/.exec(base);
    documents.push({
      body: out
        .join('')
        .replaceAll(/\n{3,}/g, '\n\n')
        .trim(),
      externalAssetUrls: [...externalUrls],
      sourceId: idMatch?.[1],
      sourcePath: entry.path,
      title:
        title.trim() || base.replace(/_\d+$/, '').replaceAll(/[_-]+/g, ' '),
    });
  }

  return { assets, documents, source: 'confluence' };
}

// --- Pure-TS Hardened .docx Adapter ---

async function extractDocxEntries(
  entries: readonly MigrationInputEntry[],
  limits: ResolvedMigrationLimits,
  ledger: LossFidelityEntry[],
  quarantine: QuarantineFinding[]
): Promise<NormalizedWorkspaceInput> {
  const documents: NormalizedSourceDocument[] = [];
  const tables: NormalizedSourceTable[] = [];
  const assets: NormalizedSourceAsset[] = [];

  for (const entry of entries) {
    if (!entry.path.toLowerCase().endsWith('.docx')) continue;
    const docxBytes = getEntryBytes(entry);
    // Unpack each .docx at nesting depth 0 (never recursively inflating nested zips)
    const pkg = await readMigrationArchiveSafe(
      docxBytes,
      { ...limits, maxZipNestingDepth: 0 },
      { unpackNestedZips: false }
    );
    const byPath = new Map<string, Uint8Array>();
    for (const part of pkg.entries) {
      byPath.set(part.path.toLowerCase(), part.bytes);
    }

    // 1. Detect VBA macros & ActiveX across parts and [Content_Types].xml
    let hasMacroOrActiveX = false;
    const contentTypesBytes = byPath.get('[content_types].xml');
    if (contentTypesBytes) {
      const ctXml = UTF8_DECODER_LENIENT.decode(contentTypesBytes);
      if (/vbaProject|macroEnabled|activeX/i.test(ctXml)) {
        hasMacroOrActiveX = true;
      }
    }
    for (const partPath of byPath.keys()) {
      if (
        partPath.includes('vbaproject') ||
        partPath.includes('vbadata') ||
        partPath.includes('word/activex/')
      ) {
        hasMacroOrActiveX = true;
      }
    }
    if (hasMacroOrActiveX) {
      quarantine.push({
        action: 'quarantined',
        category: 'macro-vba',
        code: 'docx-vba-macro-quarantined',
        count: 1,
        sourcePath: entry.path,
      });
      ledger.push({
        category: 'security',
        code: 'docx-vba-macro-quarantined',
        detail:
          'Quarantined VBA macro or ActiveX payload inside .docx package.',
        severity: 'quarantined',
        sourcePath: entry.path,
      });
    }

    // 2. Scan ALL *.rels parts for external template/OLE injection & collect hyperlinks/images
    let mainDocPath = 'word/document.xml';
    const rootRelsBytes = byPath.get('_rels/.rels');
    if (rootRelsBytes) {
      const rootRelsXml = UTF8_DECODER_LENIENT.decode(rootRelsBytes);
      scanMigrationXmlSafe(
        rootRelsXml,
        {
          onOpenTag: (tag, attrs) => {
            if (
              tag.toLowerCase().endsWith('relationship') &&
              attrs.Type?.toLowerCase().includes('officedocument') &&
              attrs.Target
            ) {
              mainDocPath = attrs.Target.replace(/^\/+/, '').toLowerCase();
            }
          },
        },
        { limits, mode: 'docx' }
      );
    }

    const docRels = new Map<
      string,
      Readonly<{ target: string; type: string }>
    >();
    let blockedExternalRels = 0;

    for (const [partPath, partBytes] of byPath.entries()) {
      if (!partPath.endsWith('.rels')) continue;
      const relsXml = UTF8_DECODER_LENIENT.decode(partBytes);
      const isDocRels =
        partPath ===
        mainDocPath.replace(/([^/]+)$/, '_rels/$1.rels').toLowerCase();
      scanMigrationXmlSafe(
        relsXml,
        {
          onOpenTag: (tag, attrs) => {
            if (!tag.toLowerCase().endsWith('relationship')) return;
            const target = attrs.Target ?? '';
            const relType = (attrs.Type ?? '').toLowerCase();
            const isExternal =
              (attrs.TargetMode ?? '').toLowerCase() === 'external';

            if (relType.includes('vbaproject')) {
              hasMacroOrActiveX = true;
            }
            if (isExternal) {
              // Template injection (attachedTemplate) and external OLE objects are always blocked.
              if (
                relType.includes('attachedtemplate') ||
                relType.includes('oleobject') ||
                relType.includes('frame')
              ) {
                blockedExternalRels += 1;
                return;
              }
              const urlCheck = classifyUrlSafety(target);
              if (
                urlCheck.kind === 'blocked-scheme' ||
                urlCheck.kind === 'blocked-ssrf'
              ) {
                blockedExternalRels += 1;
                return;
              }
            }
            if (isDocRels && attrs.Id) {
              docRels.set(attrs.Id, { target, type: relType });
            }
          },
        },
        { limits, mode: 'docx' }
      );
    }

    if (blockedExternalRels > 0) {
      quarantine.push({
        action: 'blocked',
        category: 'ssrf',
        code: 'docx-external-relationship-blocked',
        count: blockedExternalRels,
        sourcePath: entry.path,
      });
      ledger.push({
        category: 'security',
        code: 'docx-external-relationship-blocked',
        detail: `Blocked ${blockedExternalRels} external template, OLE, or unsafe .docx relationship(s).`,
        severity: 'quarantined',
        sourcePath: entry.path,
      });
    }

    // 3. Parse styles.xml for localized heading style IDs
    const headingStyles = new Map<string, number>();
    const stylesBytes = byPath.get('word/styles.xml');
    if (stylesBytes) {
      let currentStyleId = '';
      scanMigrationXmlSafe(
        UTF8_DECODER_LENIENT.decode(stylesBytes),
        {
          onCloseTag: (t) => {
            if (t.toLowerCase() === 'w:style') currentStyleId = '';
          },
          onOpenTag: (t, attrs) => {
            const lt = t.toLowerCase();
            if (lt === 'w:style') currentStyleId = attrs['w:styleId'] ?? '';
            else if (lt === 'w:name' && currentStyleId && attrs['w:val']) {
              const hm = /^heading\s*([1-6])$/i.exec(attrs['w:val'].trim());
              if (hm) {
                headingStyles.set(currentStyleId, Number.parseInt(hm[1], 10));
              }
            }
          },
        },
        { limits, mode: 'docx' }
      );
    }

    // 4. Extract media files under word/media/
    const mediaMap = new Map<string, string>();
    for (const [partPath, partBytes] of byPath.entries()) {
      if (!partPath.startsWith('word/media/')) continue;
      if (partBytes.byteLength > limits.maxAssetBytes) continue;
      const hash = sha256HexSync(partBytes).slice(0, 8);
      const fileName = sanitizeMigratedSegment(
        partPath.slice('word/media/'.length)
      );
      const assetPath = `assets/${hash}-${fileName}`;
      mediaMap.set(partPath.slice('word/'.length), assetPath);
      assets.push({
        bytes: partBytes,
        mimeType: inferMimeTypeFromPath(assetPath),
        sourcePath: assetPath,
      });
    }

    // 5. Parse word/document.xml merging split <w:t> runs cleanly per paragraph and table cell
    const docXmlBytes = byPath.get(mainDocPath);
    if (!docXmlBytes) {
      ledger.push({
        category: 'format',
        code: 'docx-missing-main-document',
        detail:
          'Skipped .docx archive with no readable main document XML part.',
        severity: 'loss',
        sourcePath: entry.path,
      });
      continue;
    }

    const blocks: string[] = [];
    let currentPara = '';
    let paraHeading = 0;
    let paraIsList = false;
    let inRun = false;
    let runBold = false;
    let runItalic = false;
    let runText = '';
    let inText = false;
    let activeHyperlinkTarget: string | null = null;
    let hyperlinkBuf = '';
    let inTable = false;
    let currentTableRows: string[][] = [];
    let currentRow: string[] = [];
    let currentCellText = '';

    scanMigrationXmlSafe(
      UTF8_DECODER_LENIENT.decode(docXmlBytes),
      {
        onCloseTag: (t) => {
          const lt = t.toLowerCase();
          if (lt === 'w:t') {
            inText = false;
          } else if (lt === 'w:r') {
            let formatted = escapeMarkdownTextFromHtml(runText);
            if (formatted.trim().length > 0) {
              if (runBold) formatted = `**${formatted}**`;
              if (runItalic) formatted = `*${formatted}*`;
            }
            if (activeHyperlinkTarget !== null) hyperlinkBuf += formatted;
            else if (inTable) currentCellText += formatted;
            else currentPara += formatted;
            inRun = false;
            runBold = false;
            runItalic = false;
            runText = '';
          } else if (lt === 'w:hyperlink' && activeHyperlinkTarget !== null) {
            const linkMd = `[${hyperlinkBuf.trim() || activeHyperlinkTarget}](${activeHyperlinkTarget})`;
            if (inTable) currentCellText += linkMd;
            else currentPara += linkMd;
            activeHyperlinkTarget = null;
            hyperlinkBuf = '';
          } else if (lt === 'w:tc' && inTable) {
            currentRow.push(currentCellText.trim());
            currentCellText = '';
          } else if (lt === 'w:tr' && inTable) {
            if (currentRow.length > 0) currentTableRows.push(currentRow);
            currentRow = [];
          } else if (lt === 'w:tbl' && inTable) {
            inTable = false;
            if (
              currentTableRows.length >= 2 &&
              currentTableRows[0].length >= 2
            ) {
              const headers = currentTableRows[0].map(
                (h, idx) => h || `Col ${idx + 1}`
              );
              const tableRows: Array<Record<string, string>> = [];
              for (let r = 1; r < currentTableRows.length; r += 1) {
                const rowObj: Record<string, string> = {};
                for (let c = 0; c < headers.length; c += 1) {
                  rowObj[headers[c]] = currentTableRows[r][c] ?? '';
                }
                tableRows.push(rowObj);
              }
              const baseStem = (
                entry.path.split('/').pop() ?? entry.path
              ).replace(/\.docx$/i, '');
              tables.push({
                name: `${baseStem} Table ${tables.length + 1}`,
                rows: tableRows,
                sourcePath: entry.path,
              });
              // Also render Markdown table inline
              blocks.push(
                [
                  `| ${headers.map(escapeMdTableCell).join(' | ')} |`,
                  `| ${headers.map(() => '---').join(' | ')} |`,
                  ...currentTableRows
                    .slice(1)
                    .map(
                      (r) =>
                        `| ${headers.map((_, idx) => escapeMdTableCell(r[idx] ?? '')).join(' | ')} |`
                    ),
                ].join('\n')
              );
            }
            currentTableRows = [];
          } else if (lt === 'w:p' && !inTable) {
            const trimmed = currentPara.trim();
            if (trimmed.length > 0) {
              if (paraHeading > 0) {
                blocks.push(`${'#'.repeat(paraHeading)} ${trimmed}`);
              } else if (paraIsList) {
                blocks.push(`- ${trimmed}`);
              } else {
                blocks.push(trimmed);
              }
            }
            currentPara = '';
            paraHeading = 0;
            paraIsList = false;
          }
        },
        onOpenTag: (t, attrs) => {
          const lt = t.toLowerCase();
          if (lt === 'w:tbl') {
            inTable = true;
            currentTableRows = [];
          } else if (lt === 'w:tr' && inTable) {
            currentRow = [];
          } else if (lt === 'w:tc' && inTable) {
            currentCellText = '';
          } else if (lt === 'w:pStyle') {
            const val = attrs['w:val'] ?? '';
            const mapped = headingStyles.get(val);
            if (mapped) {
              paraHeading = mapped;
            } else {
              const hm = /^Heading([1-6])$/i.exec(val);
              if (hm) paraHeading = Number.parseInt(hm[1], 10);
            }
          } else if (lt === 'w:numPr') {
            paraIsList = true;
          } else if (lt === 'w:r') {
            inRun = true;
            runBold = false;
            runItalic = false;
            runText = '';
          } else if (lt === 'w:b' && inRun && attrs['w:val'] !== '0') {
            runBold = true;
          } else if (lt === 'w:i' && inRun && attrs['w:val'] !== '0') {
            runItalic = true;
          } else if (lt === 'w:t' && inRun) {
            inText = true;
          } else if (lt === 'w:hyperlink' && attrs['r:id']) {
            const rel = docRels.get(attrs['r:id']);
            if (rel) {
              activeHyperlinkTarget = rel.target;
              hyperlinkBuf = '';
            }
          } else if (lt === 'a:blip' && attrs['r:embed']) {
            const rel = docRels.get(attrs['r:embed']);
            if (rel) {
              const mappedAsset = mediaMap.get(rel.target.toLowerCase());
              if (mappedAsset) {
                currentPara += `![[${mappedAsset}]]`;
              }
            }
          }
        },
        onText: (text) => {
          if (inText) runText += text;
        },
      },
      { limits, mode: 'docx' }
    );

    const baseName = (entry.path.split('/').pop() ?? entry.path).replace(
      /\.docx$/i,
      ''
    );
    documents.push({
      body: blocks.join('\n\n').trim(),
      sourcePath: entry.path,
      title: baseName,
    });
  }

  return { assets, documents, source: 'docx', tables };
}

// Unified Migration Pipeline (migrateNormalizedWorkspace + migrateWorkspace)

function normalizeLookupKey(raw: string): string {
  return raw
    .normalize('NFC')
    .trim()
    .toLowerCase()
    .replace(/\.(md|markdown|html|htm|docx)$/i, '')
    .replaceAll(/[_\s]+/g, ' ');
}

function escapeWikilinkAlias(raw: string): string {
  return raw.replaceAll('|', '\\|').replaceAll('#', '\\#').trim();
}

export async function migrateNormalizedWorkspace(
  input: NormalizedWorkspaceInput,
  options?: MigrateWorkspaceOptions,
  precomputed?: Readonly<{
    inputSha256?: string;
    ledger?: LossFidelityEntry[];
    quarantine?: QuarantineFinding[];
  }>
): Promise<MigrationReport> {
  const limits = resolveMigrationLimits(options?.limits);
  const csvFormulaPolicy = options?.csvFormulaPolicy ?? 'neutralize';
  const dlpDetectors = options?.dlpDetectors ?? DEFAULT_MIGRATION_DLP_DETECTORS;
  const dlpAction =
    options?.dlpAction ??
    (options?.autoTagCloudSafeOnDlp === false ? 'redact' : 'auto-tag-private');
  const cloudSafePolicy = options?.cloudSafePolicy;
  const createdAt = (options?.now ? options.now() : new Date()).toISOString();

  const ledger: LossFidelityEntry[] = [...(precomputed?.ledger ?? [])];
  const quarantine: QuarantineFinding[] = [...(precomputed?.quarantine ?? [])];
  const usedPaths = new Set<string>();

  // Step 1: Allocate collision-safe deterministic vault paths BEFORE link rewriting
  type StagedDoc = {
    aliases: string[];
    body: string;
    cloudSafeReasons: string[];
    externalAssetUrls: Set<string>;
    frontmatter: Record<string, StrictFrontmatterScalar>;
    isPrivate: boolean;
    rawMarkdown?: string;
    sourceId?: string;
    sourcePath: string;
    title: string;
    vaultPath: string;
  };

  const stagedDocs: StagedDoc[] = [];
  const docBySourceId = new Map<string, StagedDoc>();
  const docByLookupKey = new Map<string, StagedDoc[]>();

  const registerLookup = (key: string, doc: StagedDoc) => {
    const norm = normalizeLookupKey(key);
    if (!norm) return;
    const list = docByLookupKey.get(norm) ?? [];
    if (!list.includes(doc)) {
      list.push(doc);
      docByLookupKey.set(norm, list);
    }
  };

  const limitedDocs = input.documents.slice(0, limits.maxDocs);
  if (input.documents.length > limits.maxDocs) {
    ledger.push({
      category: 'format',
      code: 'migration-max-docs-truncated',
      detail: `Truncated ${input.documents.length - limits.maxDocs} documents past maxDocs (${limits.maxDocs}).`,
      severity: 'loss',
      sourcePath: '(workspace)',
    });
  }

  for (const src of limitedDocs) {
    const baseDesired = sanitizeMigratedVaultPath(`${src.title}.md`, {
      defaultExt: '.md',
      prefixDir: 'docs',
    });
    const alloc = allocateUniqueVaultPath(baseDesired, usedPaths);
    if (alloc.collided) {
      ledger.push({
        category: 'path',
        code: 'migration-path-collision-disambiguated',
        detail: `Disambiguated colliding path "${baseDesired}" to "${alloc.path}".`,
        severity: 'info',
        sourcePath: src.sourcePath,
        targetPath: alloc.path,
      });
    }

    // Check raw input bytes/frontmatter BEFORE conversion for monotonic CloudSafe preservation
    const cloudSafeReasons: string[] = [];
    let isPrivate = false;
    if (src.rawMarkdown) {
      const rawCheck = classifyFrontmatterCloudSafeStrict(
        src.rawMarkdown,
        cloudSafePolicy
      );
      if (!rawCheck.ok) {
        isPrivate = true;
        cloudSafeReasons.push(
          rawCheck.reason === 'frontmatter-malformed'
            ? 'source-frontmatter-malformed'
            : 'source-cloudsafe-preserved'
        );
      }
    }

    const fm: Record<string, StrictFrontmatterScalar> = {
      ...src.frontmatter,
      source: input.source,
      title: src.title,
    };
    if (src.sourceId) fm.source_id = src.sourceId;
    if (src.tags && src.tags.length > 0 && !fm.tags) fm.tags = [...src.tags];
    if (src.created && !fm.created) fm.created = src.created;
    if (src.updated && !fm.updated) fm.updated = src.updated;

    const staged: StagedDoc = {
      aliases: [...(src.aliases ?? [])],
      body: src.body,
      cloudSafeReasons,
      externalAssetUrls: new Set(src.externalAssetUrls),
      frontmatter: fm,
      isPrivate,
      rawMarkdown: src.rawMarkdown,
      sourceId: src.sourceId,
      sourcePath: src.sourcePath,
      title: src.title,
      vaultPath: alloc.path,
    };
    stagedDocs.push(staged);
    if (src.sourceId) {
      docBySourceId.set(src.sourceId.toLowerCase(), staged);
    }
    registerLookup(src.title, staged);
    registerLookup(src.sourcePath.split('/').pop() ?? src.sourcePath, staged);
    registerLookup(src.sourcePath, staged);
    for (const a of staged.aliases) registerLookup(a, staged);
  }

  // Step 2: Materialize Assets with collision-safe paths
  type StagedAsset = {
    bytes?: Uint8Array;
    cloudSafePrivate: boolean;
    externalUrl?: string;
    mimeType: string;
    referencedByDocs: Set<string>;
    referencedByPrivateDocs: Set<string>;
    rehostRequired: boolean;
    sha256: string;
    sizeBytes: number;
    sourcePath: string;
    vaultPath: string;
  };

  const stagedAssets: StagedAsset[] = [];
  const assetBySourcePath = new Map<string, StagedAsset>();
  const assetByBaseName = new Map<string, StagedAsset>();

  for (const srcAsset of (input.assets ?? []).slice(0, limits.maxAssets)) {
    const assetBytes = srcAsset.bytes;
    if (assetBytes && assetBytes.byteLength > limits.maxAssetBytes) {
      ledger.push({
        category: 'asset',
        code: 'migration-asset-exceeds-limit',
        detail: `Skipped asset exceeding maxAssetBytes (${limits.maxAssetBytes}).`,
        severity: 'warning',
        sourcePath: srcAsset.sourcePath,
      });
      continue;
    }
    const desired = sanitizeMigratedVaultPath(srcAsset.sourcePath, {
      prefixDir: 'assets',
    });
    const alloc = allocateUniqueVaultPath(desired, usedPaths);
    const sha = assetBytes
      ? sha256HexSync(assetBytes)
      : sha256HexSync(srcAsset.externalUrl ?? srcAsset.sourcePath);
    let cloudSafePrivate = false;

    // Scan text-like assets (.txt, .csv, .svg, .pem, .json) for DLP hits
    if (
      assetBytes &&
      /\.(txt|csv|svg|pem|json|md|xml|env)$/i.test(srcAsset.sourcePath)
    ) {
      const assetText = UTF8_DECODER_LENIENT.decode(assetBytes);
      const hits = scanMigrationDlpMatches(assetText, dlpDetectors);
      if (hits.length > 0) {
        cloudSafePrivate = true;
        quarantine.push({
          action: 'auto-tagged-private',
          category: 'dlp-pii',
          code: 'migration-asset-dlp-private',
          count: hits.length,
          detector: hits[0].detector,
          offsets: hits.slice(0, 8).map((h) => h.start),
          sourcePath: srcAsset.sourcePath,
          targetPath: alloc.path,
        });
      }
    }

    const staged: StagedAsset = {
      bytes: assetBytes,
      cloudSafePrivate,
      externalUrl: srcAsset.externalUrl,
      mimeType: srcAsset.mimeType ?? inferMimeTypeFromPath(alloc.path),
      referencedByDocs: new Set<string>(),
      referencedByPrivateDocs: new Set<string>(),
      rehostRequired: Boolean(srcAsset.externalUrl && !assetBytes),
      sha256: sha,
      sizeBytes: assetBytes?.byteLength ?? 0,
      sourcePath: srcAsset.sourcePath,
      vaultPath: alloc.path,
    };
    stagedAssets.push(staged);
    assetBySourcePath.set(srcAsset.sourcePath.toLowerCase(), staged);
    assetBySourcePath.set(alloc.path.toLowerCase(), staged);
    const base = (
      srcAsset.sourcePath.split('/').pop() ?? srcAsset.sourcePath
    ).toLowerCase();
    if (!assetByBaseName.has(base)) assetByBaseName.set(base, staged);
  }

  // Step 3: Materialize Records Tables (typed columns + row-notes + .base YAML + CWE-1236)
  const records: MigratedRecordTable[] = [];
  const rowNoteDocs: MigratedDocument[] = [];

  for (const srcTable of (input.tables ?? []).slice(
    0,
    limits.maxRecordTables
  )) {
    const headerSet = new Set<string>();
    for (const r of srcTable.rows) {
      for (const k of Object.keys(r)) headerSet.add(k);
    }
    const headers = [...headerSet];
    if (headers.length === 0) continue;

    const columns: MigratedRecordColumn[] = headers.map((name, idx) => {
      const values = srcTable.rows.map((r) => r[name] ?? '');
      const inferred = inferColumnKind(values);
      return {
        id: sanitizeMigratedSegment(name, `col_${idx + 1}`)
          .toLowerCase()
          .replaceAll(/[^a-z0-9]+/g, '_'),
        kind: inferred.kind,
        name,
        ...(inferred.options ? { options: inferred.options } : {}),
      };
    });

    const tableSlug = sanitizeMigratedSegment(srcTable.name, 'table')
      .toLowerCase()
      .replaceAll(/\s+/g, '-');
    const baseAlloc = allocateUniqueVaultPath(
      `bases/${tableSlug}.base`,
      usedPaths
    );

    let tablePrivate = false;
    const tablePrivateReasons: string[] = [];
    let csvFormulaHits = 0;
    const migratedRows: MigratedRecordRow[] = [];
    const rowNotePaths: string[] = [];

    for (let rIdx = 0; rIdx < srcTable.rows.length; rIdx += 1) {
      const rawRow = srcTable.rows[rIdx];
      const cells: Record<string, MigratedRecordCell> = {};
      const rowFm: Record<string, StrictFrontmatterScalar> = {
        record_table: tableSlug,
        source: input.source,
      };
      let rowHasDlp = false;

      for (const col of columns) {
        let rawVal = rawRow[col.name] ?? '';
        if (isDangerousCsvFormulaCell(rawVal)) {
          csvFormulaHits += 1;
          if (csvFormulaPolicy === 'neutralize') {
            rawVal = `'${rawVal}`;
          } else if (csvFormulaPolicy === 'block') {
            rawVal = '[BLOCKED:formula]';
          }
        }
        const dlpHits = scanMigrationDlpMatches(rawVal, dlpDetectors);
        if (dlpHits.length > 0) {
          rowHasDlp = true;
          tablePrivate = true;
          if (!tablePrivateReasons.includes('dlp-auto-tag')) {
            tablePrivateReasons.push('dlp-auto-tag');
          }
          quarantine.push({
            action:
              dlpAction === 'redact'
                ? 'redacted'
                : dlpAction === 'block'
                  ? 'blocked'
                  : 'auto-tagged-private',
            category: 'dlp-pii',
            code: 'migration-record-dlp-hit',
            count: dlpHits.length,
            detector: dlpHits[0].detector,
            offsets: dlpHits.slice(0, 8).map((h) => h.start),
            sourcePath: srcTable.sourcePath,
            targetPath: baseAlloc.path,
          });
          if (dlpAction === 'redact') {
            rawVal = redactDlpText(rawVal, dlpHits);
          } else if (dlpAction === 'block') {
            rawVal = '[QUARANTINED:dlp]';
          }
        }
        const coerced = coerceRecordCell(rawVal, col.kind);
        cells[col.id] = coerced;
        rowFm[col.id] = coerced;
      }

      const firstVal = cells[columns[0].id];
      const rowTitle =
        typeof firstVal === 'string' && firstVal.trim().length > 0
          ? firstVal.trim()
          : `${srcTable.name} Row ${rIdx + 1}`;
      rowFm.title = rowTitle;

      const rowNoteAlloc = allocateUniqueVaultPath(
        sanitizeMigratedVaultPath(`docs/${tableSlug}/${rowTitle}.md`, {
          defaultExt: '.md',
        }),
        usedPaths
      );
      rowNotePaths.push(rowNoteAlloc.path);

      const emittedRow = emitStrictFrontmatter(
        rowFm,
        `# ${escapeMarkdownTextFromHtml(rowTitle)}\n`,
        {
          cloudSafePolicy,
          namespaceImportedPolicyKeys: true,
          ...(rowHasDlp || tablePrivate
            ? {
                priorityCloudSafeFields: {
                  cloud_safe: false,
                  cloudsafe_reason: 'dlp-auto-tag',
                  private: true,
                },
              }
            : {}),
        }
      );

      rowNoteDocs.push({
        assets: [],
        body: `# ${escapeMarkdownTextFromHtml(rowTitle)}`,
        cloudSafe: {
          private: rowHasDlp || tablePrivate,
          reasons: rowHasDlp || tablePrivate ? ['dlp-auto-tag'] : [],
        },
        externalAssetUrls: [],
        frontmatter: emittedRow.fields,
        markdown: emittedRow.markdown,
        rewrittenLinks: [],
        sha256: sha256HexSync(emittedRow.markdown),
        sourcePath: `${srcTable.sourcePath}#row-${rIdx + 1}`,
        title: rowTitle,
        vaultPath: rowNoteAlloc.path,
      });

      migratedRows.push({
        cells,
        id: `${tableSlug}-${rIdx + 1}`,
        rowNotePath: rowNoteAlloc.path,
        title: rowTitle,
      });
    }

    if (csvFormulaHits > 0) {
      quarantine.push({
        action:
          csvFormulaPolicy === 'block'
            ? 'blocked'
            : csvFormulaPolicy === 'neutralize'
              ? 'neutralized'
              : 'quarantined',
        category: 'csv-injection',
        code: 'migration-csv-formula-injection',
        count: csvFormulaHits,
        sourcePath: srcTable.sourcePath,
        targetPath: baseAlloc.path,
      });
      ledger.push({
        category: 'formula',
        code: 'migration-csv-formula-injection',
        detail: `${csvFormulaPolicy === 'block' ? 'Blocked' : 'Neutralized'} ${csvFormulaHits} spreadsheet formula/DDE payload(s) in "${srcTable.name}".`,
        severity: 'quarantined',
        sourcePath: srcTable.sourcePath,
        targetPath: baseAlloc.path,
      });
    }

    const mdTableLines = [
      `| ${columns.map((c) => escapeMdTableCell(c.name)).join(' | ')} |`,
      `| ${columns.map(() => '---').join(' | ')} |`,
      ...migratedRows.map(
        (r) =>
          `| ${columns
            .map((c) => escapeMdTableCell(String(r.cells[c.id] ?? '')))
            .join(' | ')} |`
      ),
    ];
    const csvLines = [
      columns.map((c) => escapeCsvField(c.name)).join(','),
      ...migratedRows.map((r) =>
        columns
          .map((c) => escapeCsvField(String(r.cells[c.id] ?? '')))
          .join(',')
      ),
    ];
    // Plate-compatible .base YAML referencing materialized row-notes under docs/<tableSlug>/
    const baseYaml = [
      `name: ${JSON.stringify(srcTable.name)}`,
      `cloud_safe_private: ${tablePrivate ? 'true' : 'false'}`,
      'filters:',
      `  and:`,
      `    - ${JSON.stringify(`record_table == "${tableSlug}"`)}`,
      'views:',
      '  - type: table',
      `    name: ${JSON.stringify(srcTable.name)}`,
      '    order:',
      ...columns.map((c) => `      - ${JSON.stringify(c.id)}`),
      '',
    ].join('\n');

    records.push({
      basePath: baseAlloc.path,
      baseYaml,
      cloudSafe: {
        private: tablePrivate,
        reasons: tablePrivateReasons,
      },
      columns,
      csvExportSafe: `${csvLines.join('\n')}\n`,
      markdownTable: mdTableLines.join('\n'),
      name: srcTable.name,
      rowNotePaths,
      rows: migratedRows,
      sha256: sha256HexSync(baseYaml + csvLines.join('\n')),
      sourcePath: srcTable.sourcePath,
    });
  }

  // Step 4: Rewrite Links, Sanitize XSS/SSRF, Scan DLP & Enforce CloudSafe Monotonicity
  const resolvedLinks: Array<{
    fromDoc: string;
    target: string;
    toDoc: string;
  }> = [];
  const brokenLinks: Array<{ fromDoc: string; target: string }> = [];
  const ambiguousLinks: Array<{
    candidates: readonly string[];
    fromDoc: string;
    target: string;
  }> = [];
  const documents: MigratedDocument[] = [];

  const resolveLinkTarget = (
    rawTarget: string
  ):
    | Readonly<{ kind: 'ambiguous'; candidates: readonly string[] }>
    | Readonly<{ kind: 'asset'; asset: StagedAsset }>
    | Readonly<{ kind: 'broken' }>
    | Readonly<{ kind: 'doc'; doc: StagedDoc }> => {
    const decoded = (() => {
      try {
        return decodeURIComponent(rawTarget.trim());
      } catch {
        return rawTarget.trim();
      }
    })();

    // Check Notion 32-hex UUID in target or notion.so URL
    const uuidMatch =
      /([0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i.exec(
        decoded
      );
    if (uuidMatch) {
      const compactId = uuidMatch[1].replaceAll('-', '').toLowerCase();
      const byId = docBySourceId.get(compactId);
      if (byId) return { doc: byId, kind: 'doc' };
    }

    // Check Confluence page ID _12345.html
    const confIdMatch = /_(\d+)\.html?$/i.exec(decoded);
    if (confIdMatch) {
      const byId = docBySourceId.get(confIdMatch[1]);
      if (byId) return { doc: byId, kind: 'doc' };
    }

    // Check asset lookup
    const cleanAssetKey = decoded.replace(/^\.\//, '').toLowerCase();
    const assetMatch =
      assetBySourcePath.get(cleanAssetKey) ??
      assetByBaseName.get(cleanAssetKey.split('/').pop() ?? cleanAssetKey);
    if (assetMatch) return { asset: assetMatch, kind: 'asset' };

    // Strip heading / block anchor before doc lookup
    const baseTarget = decoded.split('#')[0] ?? decoded;
    const norm = normalizeLookupKey(baseTarget);
    const candidates = docByLookupKey.get(norm);
    if (candidates && candidates.length === 1) {
      return { doc: candidates[0], kind: 'doc' };
    }
    if (candidates && candidates.length > 1) {
      return {
        candidates: candidates.map((c) => c.vaultPath).sort(compareBytewise),
        kind: 'ambiguous',
      };
    }
    return { kind: 'broken' };
  };

  for (const staged of stagedDocs) {
    const docRewrittenLinks: MigrationLinkRewrite[] = [];
    const docAssets = new Set<string>();

    // Sanitize XSS / SSRF in prose (skipping code blocks)
    let body = sanitizeMarkdownXssAndLinks(
      staged.body,
      staged.sourcePath,
      quarantine,
      ledger,
      staged.externalAssetUrls
    );

    // Rewrite relative Markdown links [text](relative.md / .html / .docx) and ![[embeds]] / [[wikilinks]] in prose only
    body = mapMarkdownProseOnly(body, (prose) => {
      // 1. Rewrite ![[embed]] and [[wikilink]]
      let next = prose.replaceAll(
        /(!?)\[\[([^\]\n]+)\]\]/g,
        (full, bang: string, inner: string) => {
          const pipeIdx = inner.indexOf('|');
          const rawTarget = (
            pipeIdx !== -1 ? inner.slice(0, pipeIdx) : inner
          ).trim();
          const rawAlias =
            pipeIdx !== -1 ? inner.slice(pipeIdx + 1).trim() : '';
          const hashIdx = rawTarget.indexOf('#');
          const pagePart =
            hashIdx !== -1 ? rawTarget.slice(0, hashIdx) : rawTarget;
          const anchorPart = hashIdx !== -1 ? rawTarget.slice(hashIdx) : '';

          const res = resolveLinkTarget(pagePart);
          if (res.kind === 'asset') {
            docAssets.add(res.asset.vaultPath);
            const aliasSuffix = rawAlias ? `|${rawAlias}` : '';
            const rewritten = `${bang}[[${res.asset.vaultPath}${aliasSuffix}]]`;
            docRewrittenLinks.push({
              from: full,
              resolvedPath: res.asset.vaultPath,
              status: 'resolved',
              to: rewritten,
            });
            return rewritten;
          }
          if (res.kind === 'doc') {
            const targetSlug = res.doc.vaultPath.replace(/\.md$/i, '');
            const aliasSuffix = rawAlias
              ? `|${escapeWikilinkAlias(rawAlias)}`
              : '';
            const rewritten = `${bang}[[${targetSlug}${anchorPart}${aliasSuffix}]]`;
            resolvedLinks.push({
              fromDoc: staged.vaultPath,
              target: rawTarget,
              toDoc: res.doc.vaultPath,
            });
            docRewrittenLinks.push({
              from: full,
              resolvedPath: res.doc.vaultPath,
              status: 'resolved',
              to: rewritten,
            });
            return rewritten;
          }
          if (res.kind === 'ambiguous') {
            ambiguousLinks.push({
              candidates: res.candidates,
              fromDoc: staged.vaultPath,
              target: rawTarget,
            });
            docRewrittenLinks.push({
              from: full,
              status: 'ambiguous',
              to: full,
            });
            ledger.push({
              category: 'link',
              code: 'migration-ambiguous-wikilink',
              detail: `Ambiguous link "${rawTarget}" matched ${res.candidates.length} targets.`,
              severity: 'warning',
              sourcePath: staged.sourcePath,
              targetPath: staged.vaultPath,
            });
            return full;
          }
          brokenLinks.push({
            fromDoc: staged.vaultPath,
            target: rawTarget,
          });
          docRewrittenLinks.push({
            from: full,
            status: 'broken',
            to: full,
          });
          ledger.push({
            category: 'link',
            code: 'migration-broken-wikilink',
            detail: `Unresolved wikilink target "${rawTarget}".`,
            severity: 'loss',
            sourcePath: staged.sourcePath,
            targetPath: staged.vaultPath,
          });
          return full;
        }
      );

      // 2. Rewrite Markdown links [label](target) & images ![alt](target) pointing to local docs/assets or notion.so UUIDs
      next = next.replaceAll(
        /(!?)\[([^\]]*)\]\((<[^>]+>|[^)\s]+)\)/g,
        (full, bang: string, label: string, rawHref: string) => {
          const href =
            rawHref.startsWith('<') && rawHref.endsWith('>')
              ? rawHref.slice(1, -1)
              : rawHref;
          const isExternalHttp = /^https?:\/\//i.test(href);
          const isNotionUrl = /^https?:\/\/(?:www\.)?notion\.so\//i.test(href);
          if (isExternalHttp && !isNotionUrl) {
            return full;
          }
          if (href.startsWith('mailto:') || href.startsWith('#')) return full;

          const res = resolveLinkTarget(href);
          if (res.kind === 'asset') {
            docAssets.add(res.asset.vaultPath);
            const rewritten = `${bang}[[${res.asset.vaultPath}${label ? `|${escapeWikilinkAlias(label)}` : ''}]]`;
            docRewrittenLinks.push({
              from: full,
              resolvedPath: res.asset.vaultPath,
              status: 'resolved',
              to: rewritten,
            });
            return rewritten;
          }
          if (res.kind === 'doc') {
            const targetSlug = res.doc.vaultPath.replace(/\.md$/i, '');
            const alias =
              label.trim() &&
              label.trim().toLowerCase() !== res.doc.title.toLowerCase()
                ? `|${escapeWikilinkAlias(label)}`
                : '';
            const rewritten = `${bang}[[${targetSlug}${alias}]]`;
            resolvedLinks.push({
              fromDoc: staged.vaultPath,
              target: href,
              toDoc: res.doc.vaultPath,
            });
            docRewrittenLinks.push({
              from: full,
              resolvedPath: res.doc.vaultPath,
              status: 'resolved',
              to: rewritten,
            });
            return rewritten;
          }
          if (!isExternalHttp) {
            brokenLinks.push({ fromDoc: staged.vaultPath, target: href });
            docRewrittenLinks.push({ from: full, status: 'broken', to: full });
            ledger.push({
              category: 'link',
              code: 'migration-broken-relative-link',
              detail: `Unresolved relative link "${href}".`,
              severity: 'loss',
              sourcePath: staged.sourcePath,
              targetPath: staged.vaultPath,
            });
          }
          return full;
        }
      );

      return next;
    });

    // Emit strict frontmatter (namespacing user properties that collide with CloudSafe policy keys)
    const initialEmitted = emitStrictFrontmatter(staged.frontmatter, body, {
      cloudSafePolicy,
      namespaceImportedPolicyKeys: true,
    });
    let finalMarkdown = initialEmitted.markdown;
    let finalFields = initialEmitted.fields;

    // Scan FULL emitted text (frontmatter + body) for DLP matches
    const dlpMatches = scanMigrationDlpMatches(finalMarkdown, dlpDetectors);
    if (dlpMatches.length > 0) {
      staged.isPrivate = true;
      if (!staged.cloudSafeReasons.includes('dlp-auto-tag')) {
        staged.cloudSafeReasons.push('dlp-auto-tag');
      }
      const byDetector = new Map<MigrationDlpDetector, number[]>();
      for (const m of dlpMatches) {
        const list = byDetector.get(m.detector) ?? [];
        list.push(m.start);
        byDetector.set(m.detector, list);
      }
      for (const [detector, offsets] of byDetector.entries()) {
        quarantine.push({
          action:
            dlpAction === 'redact'
              ? 'redacted'
              : dlpAction === 'block'
                ? 'blocked'
                : 'auto-tagged-private',
          category: 'dlp-pii',
          code: `migration-dlp-${detector}`,
          count: offsets.length,
          detector,
          offsets: offsets.slice(0, 8),
          sourcePath: staged.sourcePath,
          targetPath: staged.vaultPath,
        });
      }
      ledger.push({
        category: 'dlp',
        code: 'migration-dlp-cloudsafe-tagged',
        detail: `Detected ${dlpMatches.length} sensitive DLP match(es); applied CloudSafe private protection.`,
        severity: 'quarantined',
        sourcePath: staged.sourcePath,
        targetPath: staged.vaultPath,
      });

      if (dlpAction === 'redact') {
        body = redactDlpText(body, scanMigrationDlpMatches(body, dlpDetectors));
        const reEmitted = emitStrictFrontmatter(staged.frontmatter, body, {
          cloudSafePolicy,
          namespaceImportedPolicyKeys: true,
        });
        finalMarkdown = reEmitted.markdown;
        finalFields = reEmitted.fields;
      } else if (dlpAction === 'block') {
        body = '> [!warning] Document quarantined due to DLP policy match.';
        const reEmitted = emitStrictFrontmatter(staged.frontmatter, body, {
          cloudSafePolicy,
          namespaceImportedPolicyKeys: true,
        });
        finalMarkdown = reEmitted.markdown;
        finalFields = reEmitted.fields;
      }
    }

    // Apply CloudSafe tagging whenever source was denied/malformed OR DLP hit triggered
    if (staged.isPrivate) {
      const tagged = applyCloudSafeFrontmatterTag(finalMarkdown, {
        cloudSafePolicy,
        reason: staged.cloudSafeReasons[0] ?? 'dlp-auto-tag',
      });
      finalMarkdown = tagged.markdown;
      finalFields = tagged.fields;
    }

    // Propagate privacy to every referenced asset (blocks cloud R2 re-hosting of private assets)
    for (const assetPath of docAssets) {
      const assetObj = assetBySourcePath.get(assetPath.toLowerCase());
      if (assetObj) {
        assetObj.referencedByDocs.add(staged.vaultPath);
        if (staged.isPrivate) {
          assetObj.referencedByPrivateDocs.add(staged.vaultPath);
          assetObj.cloudSafePrivate = true;
        }
      }
    }

    // Register any external URLs referenced by this doc as assets needing re-hosting (unless doc is private!)
    for (const extUrl of staged.externalAssetUrls) {
      const existing = assetBySourcePath.get(extUrl.toLowerCase());
      if (existing) {
        existing.referencedByDocs.add(staged.vaultPath);
        if (staged.isPrivate) {
          existing.referencedByPrivateDocs.add(staged.vaultPath);
          existing.cloudSafePrivate = true;
          existing.rehostRequired = false;
        }
      } else {
        const hash = sha256HexSync(extUrl).slice(0, 12);
        const extAsset: StagedAsset = {
          cloudSafePrivate: staged.isPrivate,
          externalUrl: extUrl,
          mimeType: inferMimeTypeFromPath(extUrl),
          referencedByDocs: new Set([staged.vaultPath]),
          referencedByPrivateDocs: staged.isPrivate
            ? new Set([staged.vaultPath])
            : new Set(),
          rehostRequired: !staged.isPrivate,
          sha256: sha256HexSync(extUrl),
          sizeBytes: 0,
          sourcePath: extUrl,
          vaultPath: `assets/external-${hash}.bin`,
        };
        stagedAssets.push(extAsset);
        assetBySourcePath.set(extUrl.toLowerCase(), extAsset);
      }
    }

    documents.push({
      assets: [...docAssets].sort(compareBytewise),
      body,
      cloudSafe: {
        private: staged.isPrivate,
        reasons: [...staged.cloudSafeReasons],
      },
      externalAssetUrls: [...staged.externalAssetUrls].sort(compareBytewise),
      frontmatter: finalFields,
      markdown: finalMarkdown,
      rewrittenLinks: docRewrittenLinks,
      sha256: sha256HexSync(finalMarkdown),
      sourceId: staged.sourceId,
      sourcePath: staged.sourcePath,
      title: staged.title,
      vaultPath: staged.vaultPath,
    });
  }

  // Append materialized row-note docs so .base views resolve real workspace docs
  for (const rowDoc of rowNoteDocs) {
    documents.push(rowDoc);
  }

  // Step 5: Optional AI Enricher (strictly POST-CloudSafe; skips ALL private docs & tables; re-scans outputs)
  if (options?.aiEnricher) {
    const publicDocs = documents.filter((d) => !d.cloudSafe.private);
    const publicRecords = records.filter((r) => !r.cloudSafe.private);
    const enrichment = await options.aiEnricher({
      ambiguousLinks,
      brokenLinks,
      publicDocuments: publicDocs,
      publicRecords,
    });

    if (enrichment.frontmatterPatches) {
      for (let i = 0; i < documents.length; i += 1) {
        const doc = documents[i];
        // Hard CloudSafe invariant: never mutate private docs via AI
        if (doc.cloudSafe.private) continue;
        const patch = enrichment.frontmatterPatches[doc.vaultPath];
        if (!patch) continue;
        const merged = { ...doc.frontmatter, ...patch };
        const reEmitted = emitStrictFrontmatter(merged, doc.body, {
          cloudSafePolicy,
          namespaceImportedPolicyKeys: true,
        });
        // Re-scan AI output for DLP hits
        const postHits = scanMigrationDlpMatches(
          reEmitted.markdown,
          dlpDetectors
        );
        let finalMd = reEmitted.markdown;
        let finalFm = reEmitted.fields;
        let nowPrivate = false;
        const reasons: string[] = [];
        if (postHits.length > 0) {
          nowPrivate = true;
          reasons.push('dlp-auto-tag');
          const tagged = applyCloudSafeFrontmatterTag(finalMd, {
            cloudSafePolicy,
            reason: 'dlp-auto-tag',
          });
          finalMd = tagged.markdown;
          finalFm = tagged.fields;
        }
        documents[i] = {
          ...doc,
          cloudSafe: { private: nowPrivate, reasons },
          frontmatter: finalFm,
          markdown: finalMd,
          sha256: sha256HexSync(finalMd),
        };
      }
    }
  }

  // Sort deterministically
  documents.sort((a, b) => compareBytewise(a.vaultPath, b.vaultPath));
  records.sort((a, b) => compareBytewise(a.basePath, b.basePath));

  const finalAssets: MigratedAsset[] = stagedAssets
    .map((a) => ({
      ...(a.bytes ? { bytes: a.bytes } : {}),
      cloudSafePrivate: a.cloudSafePrivate,
      ...(a.externalUrl ? { externalUrl: a.externalUrl } : {}),
      mimeType: a.mimeType,
      referencedByDocs: [...a.referencedByDocs].sort(compareBytewise),
      referencedByPrivateDocs: [...a.referencedByPrivateDocs].sort(
        compareBytewise
      ),
      rehostRequired: a.rehostRequired && !a.cloudSafePrivate,
      sha256: a.sha256,
      sizeBytes: a.sizeBytes,
      sourcePath: a.sourcePath,
      vaultPath: a.vaultPath,
    }))
    .sort((a, b) => compareBytewise(a.vaultPath, b.vaultPath));

  // Build artifact manifest (binds every emitted file's exact bytes & CloudSafe flag)
  const manifest: MigrationArtifactManifestEntry[] = [];
  for (const d of documents) {
    manifest.push({
      cloudSafePrivate: d.cloudSafe.private,
      kind: 'document',
      path: d.vaultPath,
      sha256: d.sha256,
      sizeBytes: UTF8_ENCODER.encode(d.markdown).byteLength,
    });
  }
  for (const r of records) {
    manifest.push({
      cloudSafePrivate: r.cloudSafe.private,
      kind: 'base',
      path: r.basePath,
      sha256: r.sha256,
      sizeBytes: UTF8_ENCODER.encode(r.baseYaml).byteLength,
    });
  }
  for (const a of finalAssets) {
    manifest.push({
      cloudSafePrivate: a.cloudSafePrivate,
      kind: 'asset',
      path: a.vaultPath,
      sha256: a.sha256,
      sizeBytes: a.sizeBytes,
    });
  }
  manifest.sort((a, b) => compareBytewise(a.path, b.path));

  const lossCount = ledger.filter((e) => e.severity === 'loss').length;
  const warningCount = ledger.filter((e) => e.severity === 'warning').length;
  const quarantinedCount = quarantine.reduce((sum, q) => sum + q.count, 0);
  const dlpHitCount = quarantine
    .filter((q) => q.category === 'dlp-pii')
    .reduce((sum, q) => sum + q.count, 0);
  const cloudSafePrivateCount =
    documents.filter((d) => d.cloudSafe.private).length +
    records.filter((r) => r.cloudSafe.private).length;

  const fidelityScore = Math.max(
    0,
    Math.min(
      100,
      100 - lossCount * 8 - warningCount * 2 - brokenLinks.length * 4
    )
  );

  const inputSha256 =
    precomputed?.inputSha256 ??
    sha256HexSync(
      canonicalJson({
        docs: input.documents.map((d) => ({
          body: d.body,
          path: d.sourcePath,
          title: d.title,
        })),
        source: input.source,
        tables: (input.tables ?? []).map((t) => ({
          name: t.name,
          rows: t.rows,
        })),
      })
    );
  const ledgerSha256 = sha256HexSync(canonicalJson({ ledger, quarantine }));
  const manifestSha256 = sha256HexSync(canonicalJson(manifest));

  const partialReport: MigrationReport = {
    assets: finalAssets,
    cloudSafePrivateCount,
    createdAt,
    dlpHitCount,
    documents,
    fidelityScore,
    inputSha256,
    ledger,
    ledgerSha256,
    linkGraph: {
      ambiguous: ambiguousLinks,
      broken: brokenLinks,
      resolved: resolvedLinks,
    },
    manifest,
    manifestSha256,
    outputSha256: '',
    quarantine,
    records,
    source: input.source,
    stats: {
      assetsCount: finalAssets.length,
      brokenLinks: brokenLinks.length,
      documentsCount: documents.length,
      lossCount,
      quarantinedCount,
      recordTablesCount: records.length,
      rewrittenLinks: resolvedLinks.length,
      warningCount,
    },
  };

  const zipBytes = exportMigratedVaultZip(partialReport);
  const outputSha256 = sha256HexSync(zipBytes);

  return Object.freeze({
    ...partialReport,
    outputSha256,
  });
}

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
