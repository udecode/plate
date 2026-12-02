// Pure zero-import Web-Standard Git/MDX sync engine shared verbatim across MIT, Pro, and Business.

export type GitDialect = 'md' | 'mdx';

export type GitSourceUnitKind =
  | 'frontmatter'
  | 'html-comment'
  | 'markdown'
  | 'mdx-esm'
  | 'mdx-jsx'
  | 'reference-defs';

export type GitMarkdownConventions = Readonly<{
  bulletChar: '*' | '+' | '-';
  emphasisChar: '*' | '_';
  eol: '\n' | '\r\n';
  fenceChar: '`' | '~';
  ruleChar: '*' | '-' | '_';
  strongChar: '*' | '_';
}>;

export type GitFrontmatterFormat = 'toml' | 'yaml';

export type GitFrontmatterBlock = Readonly<{
  closeFence: string;
  endLine: number;
  endOffset: number;
  format: GitFrontmatterFormat;
  openFence: string;
  raw: string;
  startLine: number;
  startOffset: number;
  value: string;
}>;

export type GitSourceUnit = Readonly<{
  editable: boolean;
  editabilityReason?: string;
  endLine: number;
  endOffset: number;
  headingLevel?: number;
  headingText?: string;
  id: string;
  kind: GitSourceUnitKind;
  raw: string;
  rawDigest: string;
  sectionPath: readonly string[];
  separatorAfter: string;
  startLine: number;
  startOffset: number;
}>;

export type GitSourceDiagnostic = Readonly<{
  code:
    | 'unbalanced-html-comment'
    | 'unbalanced-mdx-esm'
    | 'unbalanced-mdx-jsx'
    | 'unclosed-fence';
  line: number;
  message: string;
}>;

export type GitSourceDocument = Readonly<{
  baseSourceSha256: string;
  bom: boolean;
  conventions: GitMarkdownConventions;
  dialect: GitDialect;
  diagnostics: readonly GitSourceDiagnostic[];
  eol: '\n' | '\r\n';
  frontmatter: GitFrontmatterBlock | null;
  leadingPrefix: string;
  source: string;
  trailingNewline: boolean;
  units: readonly GitSourceUnit[];
}>;

export type ParseGitSourceOptions = Readonly<{
  dialect?: GitDialect;
  filePath?: string;
}>;

export type GitFrontmatterField = Readonly<{
  comment?: string;
  editable: boolean;
  endLine: number;
  key: string;
  quoteStyle: 'double' | 'none' | 'single';
  rawKey: string;
  rawValue: string;
  startLine: number;
  unsupported?: boolean;
  unsupportedReason?: string;
  value: string;
}>;

export type GitFrontmatterPatch = Readonly<{
  remove?: readonly string[];
  set?: Readonly<Record<string, boolean | number | string>>;
}>;

export type GitFrontmatterPatchResult =
  | Readonly<{
      changedKeys: readonly string[];
      ok: true;
      raw: string;
      unchangedLines: number;
    }>
  | Readonly<{
      error: string;
      key: string;
      ok: false;
    }>;

export type FrontmatterVisibilityInspection = Readonly<{
  hasVisibilityKey: boolean;
  isAmbiguous: boolean;
  rawValues: readonly string[];
  resolvedPublic: boolean;
  resolvedValue: string | null;
}>;

export type RfcChecklistItem = Readonly<{
  checked: boolean;
  fileRefs: readonly string[];
  id: string;
  indent: string;
  issueRefs: readonly string[];
  line: number;
  marker: string;
  normalizedText: string;
  occurrence: number;
  ownerRefs: readonly string[];
  rawLine: string;
  sectionPath: readonly string[];
  text: string;
  unitId: string;
  unitLineOffset: number;
}>;

export type RfcReadinessSummary = Readonly<{
  checked: number;
  completionPercent: number;
  open: number;
  ready: boolean;
  total: number;
}>;

export type GitChecklistToggle = Readonly<{
  checked: boolean;
  expectedChecked?: boolean;
  expectedText?: string;
  id: string;
}>;

export type GitSourcePatchOp =
  | Readonly<{
      afterUnitId: string | null;
      content: string;
      op: 'insert';
      separatorBefore?: string;
    }>
  | Readonly<{
      content: string;
      op: 'replace';
      unitId: string;
    }>
  | Readonly<{
      op: 'delete';
      unitId: string;
    }>
  | Readonly<{
      op: 'keep';
      unitId: string;
    }>;

export type GitSourcePatch = Readonly<{
  allowOpaqueEdits?: boolean;
  checklistToggles?: readonly GitChecklistToggle[];
  expectedBaseSha256?: string;
  filePath?: string;
  frontmatterPatch?: GitFrontmatterPatch;
  operations?: readonly GitSourcePatchOp[];
}>;

export type GitUnifiedDiffHunk = Readonly<{
  header: string;
  lines: readonly string[];
  newCount: number;
  newStart: number;
  oldCount: number;
  oldStart: number;
}>;

export type GitUnifiedDiff = Readonly<{
  addedLines: number;
  bulkChangeWarning: boolean;
  changedChars: number;
  hunks: readonly GitUnifiedDiffHunk[];
  removedLines: number;
  text: string;
}>;

export type UnifiedDiffOptions = Readonly<{
  bulkChangeCharThreshold?: number;
  contextLines?: number;
  filePath?: string;
  maxLcsCells?: number;
}>;

export type GitSourcePatchResult =
  | Readonly<{
      bulkChangeWarning: boolean;
      content: string;
      deletedUnitIds: readonly string[];
      diff: GitUnifiedDiff;
      insertedCount: number;
      ok: true;
      patchedSha256: string;
      patchedUnitIds: readonly string[];
      unchangedUnitIds: readonly string[];
    }>
  | Readonly<{
      code:
        | 'base-sha-mismatch'
        | 'checklist-conflict'
        | 'checklist-not-found'
        | 'conflicting-unit-patch'
        | 'frontmatter-missing'
        | 'frontmatter-unsupported'
        | 'invalid-operation'
        | 'opaque-unit-not-editable'
        | 'unit-not-found';
      detail: string;
      ok: false;
    }>;

export type ExtractedHeading = Readonly<{
  level: number;
  line: number;
  slug: string;
  text: string;
}>;

export type ExtractedLink = Readonly<{
  destination: string;
  kind:
    | 'html-a'
    | 'html-img'
    | 'markdown-image'
    | 'markdown-link'
    | 'mdx-prop'
    | 'reference-def';
  line: number;
  raw: string;
}>;

export type ExtractedLinksAndHeadings = Readonly<{
  headings: readonly ExtractedHeading[];
  links: readonly ExtractedLink[];
}>;

export type RepoLinkIssueCode =
  | 'broken-anchor'
  | 'broken-file'
  | 'extension-leak'
  | 'path-traversal'
  | 'unsafe-scheme';

export type RepoLinkIssue = Readonly<{
  code: RepoLinkIssueCode;
  destination: string;
  line: number;
  message: string;
}>;

export type ValidateRepoLinksInput = Readonly<{
  content: string;
  dialect?: GitDialect;
  filePath: string;
  forbidExtensionLinks?: boolean;
  repoFiles: Readonly<Record<string, string>>;
}>;

export type RepoLinkValidationResult = Readonly<{
  checkedLinks: number;
  issues: readonly RepoLinkIssue[];
  ok: boolean;
}>;

export type SecretFindingLocation =
  | 'code'
  | 'comment'
  | 'frontmatter'
  | 'mdx'
  | 'prose';

export type SecretFindingEncoding =
  | 'base64'
  | 'hex'
  | 'normalized'
  | 'percent'
  | 'raw';

export type SecretFinding = Readonly<{
  digestSha256: string;
  encoding: SecretFindingEncoding;
  line: number;
  location: SecretFindingLocation;
  maskedPreview: string;
  ruleId:
    | 'aws-access-key'
    | 'generic-high-entropy-secret'
    | 'github-pat'
    | 'jwt-bearer'
    | 'openai-anthropic'
    | 'private-key'
    | 'slack-token'
    | 'stripe-live';
}>;

export type SecretScanOptions = Readonly<{
  allowlistPatterns?: readonly RegExp[];
  dialect?: GitDialect;
  maxDecodeBytes?: number;
  maxDecodeDepth?: number;
}>;

export type SecretScanResult = Readonly<{
  findings: readonly SecretFinding[];
  ok: boolean;
}>;

export type MarkdownSectionSlice = Readonly<{
  headingLevel: number;
  headingText: string;
  slug: string;
  startLine: number;
  endLine: number;
  unitIds: readonly string[];
  raw: string;
}>;

export type SourceRedactionViolation = Readonly<{
  code:
    | 'ambiguous-visibility'
    | 'internal-marker'
    | 'internal-visibility'
    | 'restricted-section';
  detail: string;
  line: number;
}>;

export type SourceRedactionPolicy = Readonly<{
  canReadSection?: (section: MarkdownSectionSlice) => boolean;
  publicTarget: boolean;
  requireExplicitPublicVisibility?: boolean;
  restrictedHeadingPatterns?: readonly RegExp[];
}>;

export type GitSyncUnitConflict = Readonly<{
  baseRaw: string | null;
  kind: GitSourceUnitKind;
  localRaw: string | null;
  reason: 'both-modified' | 'frontmatter-key-conflict' | 'modify-delete';
  remoteRaw: string | null;
  sectionPath: readonly string[];
  unitId: string;
}>;

export type GitSyncConflictReport = Readonly<{
  autoMergedContent: string | null;
  autoMergedUnits: number;
  conflicts: readonly GitSyncUnitConflict[];
  hasConflicts: boolean;
}>;

const PROTOTYPE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const HTML_VOID_TAGS = new Set([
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

const SHA256_INIT = new Uint32Array([
  0x6a_09_e6_67, 0xbb_67_ae_85, 0x3c_6e_f3_72, 0xa5_4f_f5_3a, 0x51_0e_52_7f,
  0x9b_05_68_8c, 0x1f_83_d9_ab, 0x5b_e0_cd_19,
]);

const BASE64_CHARS =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/**
 * Pure synchronous FIPS 180-4 SHA-256 returning lowercase 64-char hex.
 * Works identically in browser, Cloudflare Workers, Deno, Bun, and Node with zero imports.
 */
export function sha256HexSync(input: string | Uint8Array): string {
  const bytes =
    typeof input === 'string' ? new TextEncoder().encode(input) : input;
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;

  const view = new DataView(padded.buffer);
  const highBits = Math.floor(bitLen / 0x1_00_00_00_00);
  const lowBits = bitLen >>> 0;
  view.setUint32(paddedLen - 8, highBits, false);
  view.setUint32(paddedLen - 4, lowBits, false);

  let h0 = SHA256_INIT[0];
  let h1 = SHA256_INIT[1];
  let h2 = SHA256_INIT[2];
  let h3 = SHA256_INIT[3];
  let h4 = SHA256_INIT[4];
  let h5 = SHA256_INIT[5];
  let h6 = SHA256_INIT[6];
  let h7 = SHA256_INIT[7];

  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const w15 = w[i - 15];
      const s0 =
        ((w15 >>> 7) | (w15 << 25)) ^
        ((w15 >>> 18) | (w15 << 14)) ^
        (w15 >>> 3);
      const w2 = w[i - 2];
      const s1 =
        ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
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
    .map((n) => n.toString(16).padStart(8, '0'))
    .join('');
}

/**
 * UTF-8 safe standard Base64 encoder that never throws InvalidCharacterError on CJK/emoji
 * and never overflows call stacks on large files.
 */
export function encodeUtf8Base64(input: string | Uint8Array): string {
  const bytes =
    typeof input === 'string' ? new TextEncoder().encode(input) : input;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < bytes.length;
    const has2 = i + 2 < bytes.length;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;
    const triplet = (b0 << 16) | (b1 << 8) | b2;
    parts.push(
      BASE64_CHARS[(triplet >>> 18) & 63],
      BASE64_CHARS[(triplet >>> 12) & 63],
      has1 ? BASE64_CHARS[(triplet >>> 6) & 63] : '=',
      has2 ? BASE64_CHARS[triplet & 63] : '='
    );
  }
  return parts.join('');
}

/**
 * Strict Base64-to-UTF-8 decoder preserving leading BOM and refusing invalid UTF-8 sequences.
 */
export function decodeUtf8Base64Strict(base64: string): string {
  const cleaned = base64.replace(/[\r\n\t ]+/g, '');
  if (cleaned.length % 4 !== 0) {
    throw new Error('Invalid Base64 length');
  }
  const bytes = decodeBase64ToBytes(cleaned);
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
    bytes
  );
}

export function decodeBase64ToBytes(base64: string): Uint8Array {
  const cleaned = base64.replace(/[\r\n\t ]+/g, '');
  if (cleaned.length === 0) return new Uint8Array(0);
  if (cleaned.length % 4 !== 0) {
    throw new Error('Invalid Base64 length');
  }
  const firstPad = cleaned.indexOf('=');
  if (
    firstPad !== -1 &&
    (firstPad < cleaned.length - 2 ||
      (firstPad === cleaned.length - 2 && cleaned.at(-1) !== '='))
  ) {
    throw new Error('Invalid Base64 padding');
  }
  const padding = cleaned.endsWith('==') ? 2 : cleaned.endsWith('=') ? 1 : 0;
  const out = new Uint8Array((cleaned.length / 4) * 3 - padding);
  let outIdx = 0;
  for (let i = 0; i < cleaned.length; i += 4) {
    const c0 = BASE64_CHARS.indexOf(cleaned[i]);
    const c1 = BASE64_CHARS.indexOf(cleaned[i + 1]);
    const ch2 = cleaned[i + 2];
    const ch3 = cleaned[i + 3];
    const c2 = ch2 === '=' ? 0 : BASE64_CHARS.indexOf(ch2);
    const c3 = ch3 === '=' ? 0 : BASE64_CHARS.indexOf(ch3);
    if (
      c0 === -1 ||
      c1 === -1 ||
      (ch2 !== '=' && c2 < 0) ||
      (ch3 !== '=' && c3 < 0)
    ) {
      throw new Error('Invalid Base64 character');
    }
    const n = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    out[outIdx] = (n >>> 16) & 0xff;
    outIdx += 1;
    if (ch2 !== '=') {
      out[outIdx] = (n >>> 8) & 0xff;
      outIdx += 1;
    }
    if (ch3 !== '=') {
      out[outIdx] = n & 0xff;
      outIdx += 1;
    }
  }
  return out;
}

type SplitLine = Readonly<{
  eol: string;
  lineNumber: number;
  startOffset: number;
  text: string;
}>;

function splitLinesPreservingOffsets(text: string): SplitLine[] {
  const lines: SplitLine[] = [];
  let offset = 0;
  let lineNumber = 1;
  while (offset < text.length) {
    const lf = text.indexOf('\n', offset);
    if (lf === -1) {
      lines.push({
        eol: '',
        lineNumber,
        startOffset: offset,
        text: text.slice(offset),
      });
      break;
    }
    const isCrlf = lf > offset && text[lf - 1] === '\r';
    const endText = isCrlf ? lf - 1 : lf;
    lines.push({
      eol: isCrlf ? '\r\n' : '\n',
      lineNumber,
      startOffset: offset,
      text: text.slice(offset, endText),
    });
    offset = lf + 1;
    lineNumber += 1;
  }
  return lines;
}

function inferDialect(options?: ParseGitSourceOptions): GitDialect {
  if (options?.dialect) return options.dialect;
  if (options?.filePath?.toLowerCase().endsWith('.mdx')) return 'mdx';
  return 'md';
}

function isYamlSettingLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#')) return false;
  if (trimmed.startsWith('{') || /^\?(?:\s|$)/.test(trimmed)) return true;
  return /^(?:"(?:\\.|[^"\n])+"|'(?:''|[^'\n])+'|[^\s#][^#\n]*?)\s*:(?:\s|$)/.test(
    trimmed
  );
}

function isTomlSettingLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#')) return false;
  if (/^\[[^\]]+\]$/.test(trimmed)) return true;
  return /^(?:"(?:\\.|[^"\n])+"|'[^'\n]+'|[A-Za-z0-9_.-]+)\s*=/.test(trimmed);
}

function parseLeadingFrontmatter(lines: readonly SplitLine[]): {
  block: GitFrontmatterBlock;
  nextIndex: number;
} | null {
  if (lines.length < 3) return null;
  const first = lines[0];
  const openTrimmed = first.text.trimEnd();
  let format: GitFrontmatterFormat | null = null;
  if (openTrimmed === '---') {
    format = 'yaml';
  } else if (openTrimmed === '+++') {
    format = 'toml';
  } else {
    return null;
  }

  let firstMeaningfulChecked = false;
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.text.trimEnd();
    const isClose =
      format === 'yaml'
        ? trimmed === '---' || trimmed === '...'
        : trimmed === '+++';

    if (isClose) {
      if (!firstMeaningfulChecked) return null;
      const rawParts: string[] = [];
      const innerParts: string[] = [];
      for (let j = 0; j <= i; j += 1) {
        const cur = lines[j];
        rawParts.push(j < i ? cur.text + cur.eol : cur.text);
        if (j > 0 && j < i) {
          innerParts.push(cur.text);
        }
      }
      const raw = rawParts.join('');
      return {
        block: {
          closeFence: trimmed,
          endLine: line.lineNumber,
          endOffset: first.startOffset + raw.length,
          format,
          openFence: openTrimmed,
          raw,
          startLine: first.lineNumber,
          startOffset: first.startOffset,
          value: innerParts.join('\n'),
        },
        nextIndex: i + 1,
      };
    }

    if (!firstMeaningfulChecked) {
      const stripped = line.text.trim();
      if (stripped.length === 0 || stripped.startsWith('#')) {
        continue;
      }
      const ok =
        format === 'yaml'
          ? isYamlSettingLine(line.text)
          : isTomlSettingLine(line.text);
      if (!ok) return null;
      firstMeaningfulChecked = true;
    }
  }
  return null;
}

function matchFenceOpen(
  line: string
): { char: '`' | '~'; length: number } | null {
  const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
  if (!match) return null;
  const fence = match[1];
  const rest = match[2] ?? '';
  if (fence.startsWith('`') && rest.includes('`')) return null;
  return { char: fence[0] as '`' | '~', length: fence.length };
}

function matchFenceClose(
  line: string,
  fence: { char: '`' | '~'; length: number }
): boolean {
  const match = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
  if (!match) return false;
  const run = match[1];
  return run.startsWith(fence.char) && run.length >= fence.length;
}

function isMdxEsmStart(line: string): boolean {
  if (/^(?: {4}|\t)/.test(line)) return false;
  return (
    /^import\s+(?:type\s+)?(?:['"`*{(]|[A-Za-z_$][\w$]*)/.test(line) ||
    /^export\s+(?:default\b|const\b|let\b|var\b|function\b|async\s+function\b|class\b|type\b|interface\b|\*|\{)/.test(
      line
    )
  );
}

function scanMdxEsmBlock(
  lines: readonly SplitLine[],
  startIndex: number
): { endIndex: number; unbalanced: boolean } {
  let paren = 0;
  let brace = 0;
  let bracket = 0;
  let quote: '"' | "'" | '`' | null = null;
  let idx = startIndex;

  while (idx < lines.length) {
    const { text } = lines[idx];
    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i];
      if (quote) {
        if (ch === '\\') {
          i += 1;
          continue;
        }
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === '/' && text[i + 1] === '/') break;
      if (ch === '"' || ch === "'" || ch === '`') {
        quote = ch;
        continue;
      }
      if (ch === '(') paren += 1;
      else if (ch === ')') paren = Math.max(0, paren - 1);
      else if (ch === '{') brace += 1;
      else if (ch === '}') brace = Math.max(0, brace - 1);
      else if (ch === '[') bracket += 1;
      else if (ch === ']') bracket = Math.max(0, bracket - 1);
    }

    const balanced =
      paren === 0 && brace === 0 && bracket === 0 && quote === null;
    if (balanced) {
      const trimmedCur = text.replace(/\/\/.*$/, '').trimEnd();
      const continuesNext =
        /(?:[=,:?+\-*/&|]|=>|\b(?:from|extends|implements|return))$/.test(
          trimmedCur
        );
      const next = lines[idx + 1]?.text ?? '';
      if (!continuesNext && (next.trim() === '' || !/^\s+/.test(next))) {
        return { endIndex: idx, unbalanced: false };
      }
    }
    idx += 1;
  }

  return { endIndex: lines.length - 1, unbalanced: true };
}

function isStandaloneHtmlCommentStart(line: string): boolean {
  if (/^(?: {4}|\t)/.test(line)) return false;
  return /^ {0,3}<!--/.test(line);
}

function scanHtmlCommentBlock(
  lines: readonly SplitLine[],
  startIndex: number
): { endIndex: number; unbalanced: boolean } {
  for (let i = startIndex; i < lines.length; i += 1) {
    if (lines[i].text.includes('-->')) {
      return { endIndex: i, unbalanced: false };
    }
  }
  return { endIndex: lines.length - 1, unbalanced: true };
}

function isMdxCommentStart(line: string): boolean {
  if (/^(?: {4}|\t)/.test(line)) return false;
  return /^ {0,3}\{\/\*/.test(line);
}

function scanMdxCommentBlock(
  lines: readonly SplitLine[],
  startIndex: number
): { endIndex: number; unbalanced: boolean } {
  for (let i = startIndex; i < lines.length; i += 1) {
    const closeIdx = lines[i].text.indexOf('*/}');
    if (closeIdx !== -1) {
      return { endIndex: i, unbalanced: false };
    }
  }
  return { endIndex: lines.length - 1, unbalanced: true };
}

interface ParsedOpeningTag {
  endOffsetInLine: number;
  isFragment: boolean;
  selfClosing: boolean;
  tagName: string;
}

function parseTopLevelJsxOpenLine(line: string): ParsedOpeningTag | null {
  if (/^(?: {4}|\t)/.test(line)) return null;
  const trimmedStart = line.trimStart();
  if (!trimmedStart.startsWith('<')) return null;
  if (trimmedStart.startsWith('<!--') || trimmedStart.startsWith('</')) {
    return null;
  }
  if (/^<https?:\/\//i.test(trimmedStart) || /^<mailto:/i.test(trimmedStart)) {
    return null;
  }

  const startOffset = line.length - trimmedStart.length;
  if (trimmedStart.startsWith('<>')) {
    const rest = trimmedStart.slice(2).trim();
    if (rest.length === 0 || rest.startsWith('</>')) {
      return {
        endOffsetInLine: startOffset + 2,
        isFragment: true,
        selfClosing: rest.startsWith('</>'),
        tagName: '',
      };
    }
    return null;
  }

  const nameMatch = /^<([A-Za-z][A-Za-z0-9._:-]*)(?=[\s/>]|$)/.exec(
    trimmedStart
  );
  if (!nameMatch) return null;
  const tagName = nameMatch[1];

  // Scan attributes respecting quotes and {...} JSX expressions so `title="a > b"` and `show={x > 0}` work.
  let i = startOffset + 1 + tagName.length;
  let quote: '"' | "'" | null = null;
  let braceDepth = 0;
  while (i < line.length) {
    const ch = line[i];
    if (quote) {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      i += 1;
      continue;
    }
    if (ch === '{') {
      braceDepth += 1;
      i += 1;
      continue;
    }
    if (ch === '}') {
      braceDepth = Math.max(0, braceDepth - 1);
      i += 1;
      continue;
    }
    if (braceDepth === 0 && ch === '>') {
      const selfClosing = i > startOffset && line[i - 1] === '/';
      const trailing = line.slice(i + 1).trim();
      // If trailing text is ordinary prose (not a closing tag for this same tag), treat as markdown paragraph!
      if (
        trailing.length > 0 &&
        !trailing.startsWith(`</${tagName}>`) &&
        !selfClosing
      ) {
        return null;
      }
      if (selfClosing && trailing.length > 0) {
        return null;
      }
      return {
        endOffsetInLine: i + 1,
        isFragment: false,
        selfClosing: selfClosing || HTML_VOID_TAGS.has(tagName.toLowerCase()),
        tagName,
      };
    }
    i += 1;
  }

  // Multiline opening tag header (no `>` on first line)
  return {
    endOffsetInLine: -1,
    isFragment: false,
    selfClosing: false,
    tagName,
  };
}

function scanMdxJsxBlock(
  lines: readonly SplitLine[],
  startIndex: number,
  openInfo: ParsedOpeningTag
): { endIndex: number; unbalanced: boolean } {
  const targetName = openInfo.tagName;
  if (openInfo.selfClosing) {
    return { endIndex: startIndex, unbalanced: false };
  }

  // Handle single-line `<Callout>text</Callout>` or `<>text</>`
  if (openInfo.endOffsetInLine !== -1) {
    const afterOpen = lines[startIndex].text.slice(openInfo.endOffsetInLine);
    const closeToken = openInfo.isFragment ? '</>' : `</${targetName}>`;
    if (afterOpen.includes(closeToken)) {
      return { endIndex: startIndex, unbalanced: false };
    }
  }

  let depth = 1;
  let inOpenTagHeader = openInfo.endOffsetInLine === -1;
  let fence: { char: '`' | '~'; length: number } | null = null;
  let quote: '"' | "'" | null = null;
  let braceDepth = 0;

  for (let idx = startIndex + 1; idx < lines.length; idx += 1) {
    const { text } = lines[idx];
    if (!inOpenTagHeader) {
      if (fence) {
        if (matchFenceClose(text, fence)) fence = null;
        continue;
      }
      const openedFence = matchFenceOpen(text);
      if (openedFence) {
        fence = openedFence;
        continue;
      }
    }

    let inInlineCode = false;
    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i];
      if (inOpenTagHeader) {
        if (quote) {
          if (ch === '\\') {
            i += 1;
            continue;
          }
          if (ch === quote) quote = null;
          continue;
        }
        if (ch === '"' || ch === "'") {
          quote = ch;
          continue;
        }
        if (ch === '{') {
          braceDepth += 1;
          continue;
        }
        if (ch === '}') {
          braceDepth = Math.max(0, braceDepth - 1);
          continue;
        }
        if (braceDepth === 0 && ch === '>') {
          const selfClose = i > 0 && text[i - 1] === '/';
          inOpenTagHeader = false;
          if (selfClose || HTML_VOID_TAGS.has(targetName.toLowerCase())) {
            return { endIndex: idx, unbalanced: false };
          }
        }
        continue;
      }

      if (ch === '`') {
        inInlineCode = !inInlineCode;
        continue;
      }
      if (inInlineCode) continue;

      if (openInfo.isFragment) {
        if (text.startsWith('<>', i)) {
          depth += 1;
          i += 1;
        } else if (text.startsWith('</>', i)) {
          depth -= 1;
          i += 2;
          if (depth === 0) return { endIndex: idx, unbalanced: false };
        }
        continue;
      }

      if (text.startsWith(`</${targetName}`, i)) {
        const nextCh = text[i + 2 + targetName.length];
        if (nextCh === '>' || nextCh === ' ' || nextCh === '\t') {
          depth -= 1;
          if (depth === 0) return { endIndex: idx, unbalanced: false };
        }
      } else if (text.startsWith(`<${targetName}`, i)) {
        const nextCh = text[i + 1 + targetName.length];
        if (
          nextCh === '>' ||
          nextCh === '/' ||
          nextCh === ' ' ||
          nextCh === '\t' ||
          nextCh === undefined
        ) {
          // Check if self-closing on this line
          let j = i + 1 + targetName.length;
          let q: '"' | "'" | null = null;
          let b = 0;
          let selfClose = false;
          while (j < text.length) {
            const c = text[j];
            if (q) {
              if (c === '\\') {
                j += 2;
                continue;
              }
              if (c === q) q = null;
            } else if (c === '"' || c === "'") {
              q = c;
            } else if (c === '{') {
              b += 1;
            } else if (c === '}') {
              b = Math.max(0, b - 1);
            } else if (b === 0 && c === '>') {
              selfClose = text[j - 1] === '/';
              break;
            }
            j += 1;
          }
          if (!selfClose && !HTML_VOID_TAGS.has(targetName.toLowerCase())) {
            depth += 1;
          }
        }
      }
    }
  }

  return { endIndex: lines.length - 1, unbalanced: true };
}

function isReferenceDefLine(line: string): boolean {
  if (/^(?: {4}|\t)/.test(line)) return false;
  return /^ {0,3}\[[^\]]+\]:\s*\S/.test(line);
}

function isAtxHeading(line: string): { level: number; text: string } | null {
  const match = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*#*$/.exec(line);
  if (!match) return null;
  return { level: match[1].length, text: (match[2] ?? '').trim() };
}

function isSetextUnderline(line: string): 1 | 2 | null {
  if (/^ {0,3}=+[ \t]*$/.test(line)) return 1;
  if (/^ {0,3}-+[ \t]*$/.test(line)) return 2;
  return null;
}

function isThematicBreak(line: string): boolean {
  return /^ {0,3}(?:(\*[ \t]*){3,}|(-[ \t]*){3,}|(_[ \t]*){3,})$/.test(line);
}

function isListStart(line: string): boolean {
  return /^ {0,3}(?:[-*+][ \t]+|\d{1,9}[.)][ \t]+)/.test(line);
}

function isTableRow(line: string): boolean {
  return line.includes('|') && !/^(?: {4}|\t)/.test(line);
}

function isTableSeparator(line: string): boolean {
  return /^ {0,3}\|?[ \t]*:?-{1,}:?[ \t]*(?:\|[ \t]*:?-{1,}:?[ \t]*)+\|?[ \t]*$/.test(
    line
  );
}

function stripCommonMarkCodeSpans(text: string): string {
  const out: string[] = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\' && i + 1 < text.length) {
      out.push(ch, text[i + 1]);
      i += 2;
      continue;
    }
    if (ch === '`') {
      let tickLen = 1;
      while (i + tickLen < text.length && text[i + tickLen] === '`') {
        tickLen += 1;
      }
      let j = i + tickLen;
      let closeStart = -1;
      while (j < text.length) {
        if (text[j] === '`') {
          let run = 1;
          while (j + run < text.length && text[j + run] === '`') {
            run += 1;
          }
          if (run === tickLen) {
            closeStart = j;
            break;
          }
          j += run;
          continue;
        }
        j += 1;
      }
      if (closeStart !== -1) {
        const spanEnd = closeStart + tickLen;
        for (let k = i; k < spanEnd; k += 1) {
          out.push(text[k] === '\n' ? '\n' : ' ');
        }
        i = spanEnd;
        continue;
      }
      out.push(text.slice(i, i + tickLen));
      i += tickLen;
      continue;
    }
    out.push(ch);
    i += 1;
  }
  return out.join('');
}

function hasInlineUnsafeSyntax(
  raw: string,
  dialect: GitDialect
): string | undefined {
  // Strip fenced code blocks and CommonMark inline code spans before inspecting prose for inline HTML/comments/MDX expressions.
  const lines = raw.split(/\r?\n/);
  let fence: { char: '`' | '~'; length: number } | null = null;
  const proseLines: string[] = [];
  for (const line of lines) {
    if (fence) {
      if (matchFenceClose(line, fence)) fence = null;
      proseLines.push('');
      continue;
    }
    const opened = matchFenceOpen(line);
    if (opened) {
      fence = opened;
      proseLines.push('');
      continue;
    }
    if (/^(?: {4}|\t)/.test(line)) {
      proseLines.push('');
      continue;
    }
    proseLines.push(line);
  }

  const strippedWhole = stripCommonMarkCodeSpans(proseLines.join('\n'));
  const strippedLines = strippedWhole.split('\n');
  let mdxBraceDepth = 0;
  for (const stripped of strippedLines) {
    if (stripped.includes('<!--') || stripped.includes('-->')) {
      return 'inline-html-comment';
    }
    if (/<\/?[A-Za-z][A-Za-z0-9._:-]*(?:[\s/>]|$)/.test(stripped)) {
      return 'inline-html-or-jsx';
    }
    if (dialect === 'mdx') {
      if (/(?<!\\)\{[^}]*\}/.test(stripped)) {
        return 'inline-mdx-expression';
      }
      for (let i = 0; i < stripped.length; i += 1) {
        if (stripped[i] === '\\') {
          i += 1;
          continue;
        }
        if (stripped[i] === '{') mdxBraceDepth += 1;
        else if (stripped[i] === '}' && mdxBraceDepth > 0) {
          return 'inline-mdx-expression';
        }
      }
    }
  }
  if (dialect === 'mdx' && mdxBraceDepth > 0) {
    return 'inline-mdx-expression';
  }
  return undefined;
}

function detectConventions(
  lines: readonly SplitLine[],
  eol: '\n' | '\r\n'
): GitMarkdownConventions {
  let bulletChar: '*' | '+' | '-' = '-';
  let emphasisChar: '*' | '_' = '*';
  let strongChar: '*' | '_' = '*';
  let ruleChar: '*' | '-' | '_' = '-';
  let fenceChar: '`' | '~' = '`';
  let sawBullet = false;
  let sawEmphasis = false;
  let sawStrong = false;
  let sawRule = false;
  let sawFence = false;

  let fence: { char: '`' | '~'; length: number } | null = null;
  for (const { text } of lines) {
    if (fence) {
      if (matchFenceClose(text, fence)) fence = null;
      continue;
    }
    const opened = matchFenceOpen(text);
    if (opened) {
      if (!sawFence) {
        fenceChar = opened.char;
        sawFence = true;
      }
      fence = opened;
      continue;
    }
    if (!sawBullet) {
      const b = /^ {0,3}([-*+])[ \t]+/.exec(text);
      if (b) {
        bulletChar = b[1] as '*' | '+' | '-';
        sawBullet = true;
      }
    }
    if (!sawRule && isThematicBreak(text)) {
      const trimmed = text.trim();
      ruleChar = trimmed[0] as '*' | '-' | '_';
      sawRule = true;
    }
    if (!sawStrong) {
      if (/__[^\s_][^_]*__/.test(text)) {
        strongChar = '_';
        sawStrong = true;
      } else if (/\*\*[^\s*][^*]*\*\*/.test(text)) {
        strongChar = '*';
        sawStrong = true;
      }
    }
    if (!sawEmphasis) {
      if (/(?:^|[^\w_])_[^\s_][^_]*_(?:$|[^\w_])/.test(text)) {
        emphasisChar = '_';
        sawEmphasis = true;
      } else if (/(?:^|[^*])\*[^\s*][^*]*\*(?:$|[^*])/.test(text)) {
        emphasisChar = '*';
        sawEmphasis = true;
      }
    }
  }

  return {
    bulletChar,
    emphasisChar,
    eol,
    fenceChar,
    ruleChar,
    strongChar,
  };
}

/**
 * Partitions a `.md` or `.mdx` file into ordered top-level source units preserving exact raw spans,
 * BOM, EOLs, frontmatter, MDX ESM/JSX islands, HTML comments, reference definitions, and heading paths.
 */
export function parseGitSourceDocument(
  source: string,
  options?: ParseGitSourceOptions
): GitSourceDocument {
  const dialect = inferDialect(options);
  const bom = source.startsWith('\uFEFF');
  const body = bom ? source.slice(1) : source;
  const eol: '\n' | '\r\n' = body.includes('\r\n') ? '\r\n' : '\n';
  const trailingNewline = body.endsWith('\n');
  const baseSourceSha256 = sha256HexSync(source);

  const lines = splitLinesPreservingOffsets(body);
  const conventions = detectConventions(lines, eol);
  const diagnostics: GitSourceDiagnostic[] = [];
  const units: GitSourceUnit[] = [];

  let frontmatter: GitFrontmatterBlock | null = null;
  let idx = 0;

  const fm = parseLeadingFrontmatter(lines);
  if (fm) {
    frontmatter = fm.block;
    const sepLines: string[] = [];
    let sepIdx = fm.nextIndex;
    // Separator starts with the EOL of the frontmatter closing fence line
    sepLines.push(lines[fm.nextIndex - 1].eol);
    while (sepIdx < lines.length && lines[sepIdx].text.trim() === '') {
      sepLines.push(lines[sepIdx].text + lines[sepIdx].eol);
      sepIdx += 1;
    }
    units.push({
      editable: false,
      editabilityReason: 'frontmatter-uses-structured-patch',
      endLine: fm.block.endLine,
      endOffset: fm.block.endOffset,
      id: 'u_frontmatter',
      kind: 'frontmatter',
      raw: fm.block.raw,
      rawDigest: sha256HexSync(fm.block.raw),
      sectionPath: [],
      separatorAfter: sepLines.join(''),
      startLine: fm.block.startLine,
      startOffset: fm.block.startOffset,
    });
    idx = sepIdx;
  }

  const headingStack: Array<{ level: number; text: string }> = [];
  const idCounts = new Map<string, number>();

  const makeUnitId = (kind: GitSourceUnitKind, rawDigest: string): string => {
    const base = `u_${kind.replace('-', '_')}_${rawDigest.slice(0, 8)}`;
    const count = idCounts.get(base) ?? 0;
    idCounts.set(base, count + 1);
    return count === 0 ? base : `${base}_${count}`;
  };

  const pushUnit = (
    kind: GitSourceUnitKind,
    startIdx: number,
    endIdx: number,
    opts?: {
      editable?: boolean;
      editabilityReason?: string;
      headingLevel?: number;
      headingText?: string;
    }
  ): number => {
    const rawParts: string[] = [];
    for (let j = startIdx; j <= endIdx; j += 1) {
      const cur = lines[j];
      rawParts.push(j < endIdx ? cur.text + cur.eol : cur.text);
    }
    const raw = rawParts.join('');
    const sepParts: string[] = [lines[endIdx].eol];
    let nextIdx = endIdx + 1;
    while (nextIdx < lines.length && lines[nextIdx].text.trim() === '') {
      sepParts.push(lines[nextIdx].text + lines[nextIdx].eol);
      nextIdx += 1;
    }
    const rawDigest = sha256HexSync(raw);
    const id = makeUnitId(kind, rawDigest);
    const sectionPath = headingStack.map((h) => h.text);
    const startLineObj = lines[startIdx];
    const endLineObj = lines[endIdx];
    const computedEditable =
      opts?.editable !== undefined
        ? opts.editable
        : kind === 'markdown' &&
          hasInlineUnsafeSyntax(raw, dialect) === undefined;
    const editabilityReason =
      opts?.editabilityReason ??
      (kind === 'markdown'
        ? hasInlineUnsafeSyntax(raw, dialect)
        : `opaque-${kind}`);

    units.push({
      editable: computedEditable,
      ...(editabilityReason ? { editabilityReason } : {}),
      endLine: endLineObj.lineNumber,
      endOffset: startLineObj.startOffset + raw.length,
      ...(opts?.headingLevel !== undefined
        ? { headingLevel: opts.headingLevel }
        : {}),
      ...(opts?.headingText !== undefined
        ? { headingText: opts.headingText }
        : {}),
      id,
      kind,
      raw,
      rawDigest,
      sectionPath,
      separatorAfter: sepParts.join(''),
      startLine: startLineObj.lineNumber,
      startOffset: startLineObj.startOffset,
    });
    return nextIdx;
  };

  // Preserve leading blank lines verbatim before the first unit when no frontmatter exists
  let leadingPrefix = '';
  if (!frontmatter) {
    while (idx < lines.length && lines[idx].text.trim() === '') {
      leadingPrefix += lines[idx].text + lines[idx].eol;
      idx += 1;
    }
  }

  while (idx < lines.length) {
    const cur = lines[idx];
    if (cur.text.trim() === '') {
      idx += 1;
      continue;
    }

    // 1. Fenced code block (must be checked BEFORE JSX/ESM/comments!)
    const fence = matchFenceOpen(cur.text);
    if (fence) {
      let endIdx = idx + 1;
      let closed = false;
      while (endIdx < lines.length) {
        if (matchFenceClose(lines[endIdx].text, fence)) {
          closed = true;
          break;
        }
        endIdx += 1;
      }
      if (!closed) {
        endIdx = lines.length - 1;
        diagnostics.push({
          code: 'unclosed-fence',
          line: cur.lineNumber,
          message: `Unclosed ${fence.char.repeat(fence.length)} code fence starting at line ${cur.lineNumber}`,
        });
      }
      idx = pushUnit('markdown', idx, endIdx, { editable: true });
      continue;
    }

    // 2. Standalone HTML comment
    if (isStandaloneHtmlCommentStart(cur.text)) {
      const res = scanHtmlCommentBlock(lines, idx);
      if (res.unbalanced) {
        diagnostics.push({
          code: 'unbalanced-html-comment',
          line: cur.lineNumber,
          message: `Unbalanced HTML comment starting at line ${cur.lineNumber}`,
        });
      }
      idx = pushUnit('html-comment', idx, res.endIndex, { editable: false });
      continue;
    }

    // 3. MDX ESM (`import` / `export`) and MDX JSX / comment islands (only in `mdx` dialect)
    if (dialect === 'mdx') {
      if (isMdxEsmStart(cur.text)) {
        const res = scanMdxEsmBlock(lines, idx);
        if (res.unbalanced) {
          diagnostics.push({
            code: 'unbalanced-mdx-esm',
            line: cur.lineNumber,
            message: `Unbalanced MDX import/export statement at line ${cur.lineNumber}`,
          });
        }
        idx = pushUnit('mdx-esm', idx, res.endIndex, { editable: false });
        continue;
      }
      if (isMdxCommentStart(cur.text)) {
        const res = scanMdxCommentBlock(lines, idx);
        if (res.unbalanced) {
          diagnostics.push({
            code: 'unbalanced-mdx-jsx',
            line: cur.lineNumber,
            message: `Unbalanced MDX comment starting at line ${cur.lineNumber}`,
          });
        }
        idx = pushUnit('mdx-jsx', idx, res.endIndex, { editable: false });
        continue;
      }
      const jsxOpen = parseTopLevelJsxOpenLine(cur.text);
      if (jsxOpen) {
        const res = scanMdxJsxBlock(lines, idx, jsxOpen);
        if (res.unbalanced) {
          diagnostics.push({
            code: 'unbalanced-mdx-jsx',
            line: cur.lineNumber,
            message: `Unbalanced MDX JSX block <${jsxOpen.tagName || 'Fragment'}> at line ${cur.lineNumber}`,
          });
        }
        idx = pushUnit('mdx-jsx', idx, res.endIndex, { editable: false });
        continue;
      }
    }

    // 4. Reference / footnote definitions
    if (isReferenceDefLine(cur.text)) {
      let endIdx = idx;
      while (endIdx + 1 < lines.length) {
        const nextLine = lines[endIdx + 1].text;
        if (isReferenceDefLine(nextLine) || /^(?: {2,}|\t)/.test(nextLine)) {
          endIdx += 1;
          continue;
        }
        break;
      }
      idx = pushUnit('reference-defs', idx, endIdx, { editable: false });
      continue;
    }

    // 5. ATX Heading
    const atx = isAtxHeading(cur.text);
    if (atx) {
      while (
        headingStack.length > 0 &&
        (headingStack.at(-1)?.level ?? 0) >= atx.level
      ) {
        headingStack.pop();
      }
      headingStack.push({ level: atx.level, text: atx.text });
      idx = pushUnit('markdown', idx, idx, {
        headingLevel: atx.level,
        headingText: atx.text,
      });
      continue;
    }

    // 6. Thematic break
    if (isThematicBreak(cur.text)) {
      idx = pushUnit('markdown', idx, idx);
      continue;
    }

    // 7. Blockquote
    if (/^ {0,3}>/.test(cur.text)) {
      let endIdx = idx;
      while (endIdx + 1 < lines.length) {
        const nextText = lines[endIdx + 1].text;
        if (nextText.trim() === '') break;
        if (
          /^ {0,3}>/.test(nextText) ||
          (!isListStart(nextText) && !isAtxHeading(nextText))
        ) {
          endIdx += 1;
          continue;
        }
        break;
      }
      idx = pushUnit('markdown', idx, endIdx);
      continue;
    }

    // 8. List / Task list (keeps loose lists and indented nested fences together in one unit)
    if (isListStart(cur.text)) {
      let endIdx = idx;
      let innerFence: { char: '`' | '~'; length: number } | null = null;
      let scan = idx + 1;
      while (scan < lines.length) {
        const t = lines[scan].text;
        if (innerFence) {
          endIdx = scan;
          if (matchFenceClose(t.trimStart(), innerFence)) innerFence = null;
          scan += 1;
          continue;
        }
        if (t.trim() === '') {
          // Peek ahead for loose list continuation
          let peek = scan + 1;
          while (peek < lines.length && lines[peek].text.trim() === '') {
            peek += 1;
          }
          if (
            peek < lines.length &&
            (isListStart(lines[peek].text) ||
              /^(?: {2,}|\t)/.test(lines[peek].text))
          ) {
            scan = peek;
            continue;
          }
          break;
        }
        const nestedFenceMatch = /^ {2,}(`{3,}|~{3,})/.exec(t);
        if (nestedFenceMatch) {
          innerFence = {
            char: nestedFenceMatch[1][0] as '`' | '~',
            length: nestedFenceMatch[1].length,
          };
          endIdx = scan;
          scan += 1;
          continue;
        }
        if (isListStart(t) || /^(?: {2,}|\t)/.test(t)) {
          endIdx = scan;
          scan += 1;
          continue;
        }
        // Lazy list continuation line if not starting another block
        if (
          !isAtxHeading(t) &&
          !isThematicBreak(t) &&
          !matchFenceOpen(t) &&
          !/^ {0,3}>/.test(t) &&
          !(
            dialect === 'mdx' &&
            (isMdxEsmStart(t) || parseTopLevelJsxOpenLine(t))
          )
        ) {
          endIdx = scan;
          scan += 1;
          continue;
        }
        break;
      }
      idx = pushUnit('markdown', idx, endIdx);
      continue;
    }

    // 9. GFM Table
    if (
      idx + 1 < lines.length &&
      isTableRow(cur.text) &&
      isTableSeparator(lines[idx + 1].text)
    ) {
      let endIdx = idx + 1;
      while (
        endIdx + 1 < lines.length &&
        lines[endIdx + 1].text.trim() !== '' &&
        isTableRow(lines[endIdx + 1].text)
      ) {
        endIdx += 1;
      }
      idx = pushUnit('markdown', idx, endIdx);
      continue;
    }

    // 10. 4-space indented code block
    if (/^(?: {4}|\t)/.test(cur.text)) {
      let endIdx = idx;
      let scan = idx + 1;
      while (scan < lines.length) {
        const t = lines[scan].text;
        if (/^(?: {4}|\t)/.test(t)) {
          endIdx = scan;
          scan += 1;
          continue;
        }
        if (t.trim() === '') {
          let peek = scan + 1;
          while (peek < lines.length && lines[peek].text.trim() === '') {
            peek += 1;
          }
          if (peek < lines.length && /^(?: {4}|\t)/.test(lines[peek].text)) {
            scan = peek;
            continue;
          }
          break;
        }
        break;
      }
      idx = pushUnit('markdown', idx, endIdx, {
        editable: false,
        editabilityReason: 'indented-code-block',
      });
      continue;
    }

    // 11. Paragraph or Setext heading
    let endIdx = idx;
    while (endIdx + 1 < lines.length) {
      const nextText = lines[endIdx + 1].text;
      if (nextText.trim() === '') break;
      const setext = isSetextUnderline(nextText);
      if (setext) {
        const headingText = lines
          .slice(idx, endIdx + 1)
          .map((l) => l.text.trim())
          .join(' ');
        while (
          headingStack.length > 0 &&
          (headingStack.at(-1)?.level ?? 0) >= setext
        ) {
          headingStack.pop();
        }
        headingStack.push({ level: setext, text: headingText });
        endIdx += 1;
        idx = pushUnit('markdown', idx, endIdx, {
          editable: false,
          editabilityReason: 'setext-heading',
          headingLevel: setext,
          headingText,
        });
        endIdx = -1;
        break;
      }
      if (
        matchFenceOpen(nextText) ||
        isAtxHeading(nextText) ||
        isThematicBreak(nextText) ||
        isListStart(nextText) ||
        /^ {0,3}>/.test(nextText) ||
        isStandaloneHtmlCommentStart(nextText) ||
        isReferenceDefLine(nextText) ||
        (dialect === 'mdx' &&
          (isMdxEsmStart(nextText) ||
            isMdxCommentStart(nextText) ||
            parseTopLevelJsxOpenLine(nextText) !== null))
      ) {
        break;
      }
      endIdx += 1;
    }
    if (endIdx !== -1) {
      idx = pushUnit('markdown', idx, endIdx);
    }
  }

  return {
    baseSourceSha256,
    bom,
    conventions,
    dialect,
    diagnostics,
    eol,
    frontmatter,
    leadingPrefix,
    source,
    trailingNewline,
    units,
  };
}

function splitCommentOutsideQuotes(valuePart: string): {
  comment: string | undefined;
  rawValue: string;
} {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < valuePart.length; i += 1) {
    const ch = valuePart[i];
    if (quote) {
      if (ch === '\\' && quote === '"') {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '#' && (i === 0 || /\s/.test(valuePart[i - 1]))) {
      return {
        comment: valuePart.slice(i),
        rawValue: valuePart.slice(0, i).trimEnd(),
      };
    }
  }
  return { comment: undefined, rawValue: valuePart.trimEnd() };
}

function unquoteScalar(raw: string): {
  quoteStyle: 'double' | 'none' | 'single';
  unclosed: boolean;
  value: string;
} {
  const trimmed = raw.trim();
  if (trimmed.startsWith('"')) {
    if (trimmed.length >= 2 && trimmed.endsWith('"')) {
      const inner = trimmed.slice(1, -1);
      const decoded = inner.replace(
        /\\(?:u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|([nrt"\\]))/g,
        (
          full,
          u4: string | undefined,
          x2: string | undefined,
          ch: string | undefined
        ) => {
          if (u4) return String.fromCharCode(Number.parseInt(u4, 16));
          if (x2) return String.fromCharCode(Number.parseInt(x2, 16));
          if (ch === 'n') return '\n';
          if (ch === 'r') return '\r';
          if (ch === 't') return '\t';
          if (ch === '"' || ch === '\\') return ch;
          return full;
        }
      );
      return {
        quoteStyle: 'double',
        unclosed: false,
        value: decoded,
      };
    }
    return { quoteStyle: 'double', unclosed: true, value: trimmed };
  }
  if (trimmed.startsWith("'")) {
    if (trimmed.length >= 2 && trimmed.endsWith("'")) {
      return {
        quoteStyle: 'single',
        unclosed: false,
        value: trimmed.slice(1, -1).replace(/''/g, "'"),
      };
    }
    return { quoteStyle: 'single', unclosed: true, value: trimmed };
  }
  return { quoteStyle: 'none', unclosed: false, value: trimmed };
}

/**
 * Parses top-level YAML or TOML frontmatter fields capturing complete multi-line value spans
 * and marking nested maps, block scalars, anchors, tags, and duplicate keys unsupported for lossy edits.
 */
export function parseFrontmatterFields(
  frontmatter: GitFrontmatterBlock
): readonly GitFrontmatterField[] {
  const lines = frontmatter.value.split('\n');
  const fields: GitFrontmatterField[] = [];
  const seenKeys = new Map<string, number[]>();

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      i += 1;
      continue;
    }

    if (frontmatter.format === 'toml') {
      if (trimmed.startsWith('[')) {
        // TOML table section — keep unsupported for scalar line patch
        let end = i;
        while (
          end + 1 < lines.length &&
          !lines[end + 1].trim().startsWith('[')
        ) {
          end += 1;
        }
        fields.push({
          editable: false,
          endLine: frontmatter.startLine + 1 + end,
          key: trimmed,
          quoteStyle: 'none',
          rawKey: trimmed,
          rawValue: lines.slice(i + 1, end + 1).join('\n'),
          startLine: frontmatter.startLine + 1 + i,
          unsupported: true,
          unsupportedReason: 'toml-table-section',
          value: '',
        });
        i = end + 1;
        continue;
      }
      const eqMatch =
        /^("(?:\\.|[^"\n])+"|'[^'\n]+'|[A-Za-z0-9_.-]+)[ \t]*=[ \t]*(.*)$/.exec(
          line
        );
      if (!eqMatch) {
        i += 1;
        continue;
      }
      const rawKey = eqMatch[1];
      const key = unquoteScalar(rawKey).value;
      const { comment, rawValue } = splitCommentOutsideQuotes(eqMatch[2]);
      const unq = unquoteScalar(rawValue);
      let end = i;
      if (rawValue.startsWith('"""') && !rawValue.slice(3).includes('"""')) {
        while (end + 1 < lines.length) {
          end += 1;
          if (lines[end].includes('"""')) break;
        }
      } else if (
        rawValue.startsWith("'''") &&
        !rawValue.slice(3).includes("'''")
      ) {
        while (end + 1 < lines.length) {
          end += 1;
          if (lines[end].includes("'''")) break;
        }
      } else if (rawValue.startsWith('[') || rawValue.startsWith('{')) {
        const openCh = rawValue[0];
        const closeCh = openCh === '[' ? ']' : '}';
        let depth = 0;
        let scanLine = i;
        while (scanLine < lines.length) {
          const text = scanLine === i ? rawValue : lines[scanLine];
          for (const ch of text) {
            if (ch === openCh) depth += 1;
            else if (ch === closeCh) depth = Math.max(0, depth - 1);
          }
          end = scanLine;
          if (depth === 0) break;
          scanLine += 1;
        }
      }
      const isMultiline =
        end > i ||
        rawValue.startsWith('"""') ||
        rawValue.startsWith("'''") ||
        unq.unclosed ||
        rawValue.startsWith('[') ||
        rawValue.startsWith('{');
      const idx = fields.length;
      const list = seenKeys.get(key) ?? [];
      list.push(idx);
      seenKeys.set(key, list);
      fields.push({
        ...(comment ? { comment } : {}),
        editable: !isMultiline && !PROTOTYPE_KEYS.has(key),
        endLine: frontmatter.startLine + 1 + end,
        key,
        quoteStyle: unq.quoteStyle,
        rawKey,
        rawValue:
          end > i
            ? [rawValue, ...lines.slice(i + 1, end + 1)].join('\n')
            : rawValue,
        startLine: frontmatter.startLine + 1 + i,
        ...(isMultiline
          ? { unsupported: true, unsupportedReason: 'toml-complex-value' }
          : {}),
        value: unq.value,
      });
      i = end + 1;
      continue;
    }

    // YAML top-level key (zero leading indentation)
    const yamlMatch =
      /^("(?:\\.|[^"\n])+"|'(?:''|[^'\n])+'|[^:#[\]{},\s\n][^:\n]*?)[ \t]*:[ \t]*(.*)$/.exec(
        line
      );
    if (!yamlMatch) {
      i += 1;
      continue;
    }

    const rawKey = yamlMatch[1].trimEnd();
    const key = unquoteScalar(rawKey).value;
    const { comment, rawValue } = splitCommentOutsideQuotes(yamlMatch[2]);

    // Collect any indented continuation lines OR 0-indent YAML block sequence items belonging to this key
    const isZeroIndentSeqItem = (l: string): boolean =>
      rawValue === '' && /^-[ \t]+|^-$/.test(l);
    let end = i;
    while (end + 1 < lines.length) {
      const next = lines[end + 1];
      if (next.trim() === '' || next.trim().startsWith('#')) {
        // Blank or comment line stays part of continuation only if followed by indented content or 0-indent sequence item
        let peek = end + 2;
        while (
          peek < lines.length &&
          (lines[peek].trim() === '' || lines[peek].trim().startsWith('#'))
        ) {
          peek += 1;
        }
        if (
          peek < lines.length &&
          (/^[ \t]+/.test(lines[peek]) || isZeroIndentSeqItem(lines[peek]))
        ) {
          end = peek;
          continue;
        }
        break;
      }
      if (/^[ \t]+/.test(next) || isZeroIndentSeqItem(next)) {
        end += 1;
        continue;
      }
      break;
    }

    const hasContinuation = end > i;
    const isBlockScalar = /^[|>][+-]?\d*$/.test(rawValue);
    const isTaggedOrAnchored =
      rawValue.startsWith('!') ||
      rawValue.startsWith('&') ||
      rawValue.startsWith('*');
    const isFlowCollection =
      rawValue.startsWith('[') || rawValue.startsWith('{');
    const unq = unquoteScalar(rawValue);

    let resolvedValue = unq.value;
    let unsupportedReason: string | undefined;

    if (isBlockScalar && hasContinuation) {
      const blockLines = lines.slice(i + 1, end + 1);
      const minIndent = blockLines
        .filter((l) => l.trim().length > 0)
        .reduce(
          (min, l) => Math.min(min, l.length - l.trimStart().length),
          Infinity
        );
      const dedented = blockLines.map((l) =>
        l.trim().length === 0
          ? ''
          : l.slice(Number.isFinite(minIndent) ? minIndent : 0)
      );
      resolvedValue = rawValue.startsWith('>')
        ? dedented.join(' ').trim()
        : dedented.join('\n').trim();
      unsupportedReason = 'yaml-multiline-block-scalar';
    } else if (hasContinuation) {
      unsupportedReason = 'yaml-nested-or-multiline';
    } else if (isTaggedOrAnchored) {
      unsupportedReason = 'yaml-tag-or-anchor';
    } else if (unq.unclosed) {
      unsupportedReason = 'yaml-unclosed-quote';
    } else if (isFlowCollection) {
      unsupportedReason = 'yaml-flow-collection';
    } else if (PROTOTYPE_KEYS.has(key)) {
      unsupportedReason = 'prototype-key';
    }

    const idx = fields.length;
    const list = seenKeys.get(key) ?? [];
    list.push(idx);
    seenKeys.set(key, list);

    fields.push({
      ...(comment ? { comment } : {}),
      editable: unsupportedReason === undefined,
      endLine: frontmatter.startLine + 1 + end,
      key,
      quoteStyle: unq.quoteStyle,
      rawKey,
      rawValue: hasContinuation
        ? [rawValue, ...lines.slice(i + 1, end + 1)].join('\n')
        : rawValue,
      startLine: frontmatter.startLine + 1 + i,
      ...(unsupportedReason ? { unsupported: true, unsupportedReason } : {}),
      value: resolvedValue,
    });

    i = end + 1;
  }

  // Mark duplicate keys non-editable so surgical patch never silently mutates one of two duplicates
  const duplicateIndexes = new Set<number>();
  for (const indexes of seenKeys.values()) {
    if (indexes.length > 1) {
      for (const idx of indexes) duplicateIndexes.add(idx);
    }
  }
  if (duplicateIndexes.size === 0) return fields;
  return fields.map((f, idx) =>
    duplicateIndexes.has(idx)
      ? {
          ...f,
          editable: false,
          unsupported: true,
          unsupportedReason: 'duplicate-key',
        }
      : f
  );
}

const YAML_AMBIGUOUS_SCALAR =
  /^(?:y|yes|n|no|on|off|true|false|null|~|0[0-9]+|0x[0-9a-f_]+|0o[0-7_]+|0b[01_]+|[-+]?(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:[eE][-+]?\d+)?|\d{4}-\d{2}-\d{2}(?:[tT ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:[zZ]|[+-]\d{2}:?\d{2})?)?|\.nan|\.inf|-\.inf|\+\.inf)$/i;

const YAML_BOOL_RE = /^(?:true|false)$/i;
const YAML_NUMBER_RE = /^[-+]?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][-+]?\d+)?$/;

function coercePreservedScalarType(
  val: boolean | number | string,
  existing: GitFrontmatterField | undefined
): boolean | number | string {
  if (typeof val !== 'string' || !existing || existing.quoteStyle !== 'none') {
    return val;
  }
  const orig = existing.rawValue.trim();
  if (YAML_BOOL_RE.test(orig) && YAML_BOOL_RE.test(val.trim())) {
    return val.trim().toLowerCase() === 'true';
  }
  if (YAML_NUMBER_RE.test(orig) && YAML_NUMBER_RE.test(val.trim())) {
    const num = Number(val.trim());
    if (Number.isFinite(num)) return num;
  }
  return val;
}

function formatYamlScalar(
  value: boolean | number | string,
  preferredQuote: 'double' | 'none' | 'single'
): string {
  if (typeof value === 'boolean' || typeof value === 'number') {
    return String(value);
  }
  const needsQuote =
    value === '' ||
    value.trim() !== value ||
    YAML_AMBIGUOUS_SCALAR.test(value) ||
    /^[-?:](?:\s|$)/.test(value) ||
    /[:#[\]{},&*!|>'"%@`\r\n]/.test(value);

  if (preferredQuote === 'single' && !value.includes('\n')) {
    return `'${value.replace(/'/g, "''")}'`;
  }
  if (preferredQuote === 'double' || needsQuote) {
    return `"${value
      .replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"')
      .replace(/\r/g, '\\r')
      .replace(/\n/g, '\\n')}"`;
  }
  return value;
}

function formatTomlScalar(
  value: boolean | number | string,
  preferredQuote: 'double' | 'none' | 'single'
): string {
  if (typeof value === 'boolean' || typeof value === 'number') {
    return String(value);
  }
  if (
    preferredQuote === 'single' &&
    !value.includes("'") &&
    !value.includes('\n')
  ) {
    return `'${value}'`;
  }
  return `"${value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')}"`;
}

/**
 * Surgically patches YAML or TOML frontmatter while preserving untouched lines, comments,
 * key order, quote styles, and YAML 1.1 safe quoting. Refuses unsupported/multiline/duplicate keys.
 */
export function patchFrontmatterRaw(
  frontmatter: GitFrontmatterBlock,
  patch: GitFrontmatterPatch
): GitFrontmatterPatchResult {
  if (!patch || typeof patch !== 'object') {
    return { error: 'Invalid frontmatter patch object', key: '', ok: false };
  }
  if (patch.remove !== undefined && !Array.isArray(patch.remove)) {
    return {
      error: 'frontmatterPatch.remove must be an array of keys',
      key: '',
      ok: false,
    };
  }
  if (
    patch.set !== undefined &&
    (typeof patch.set !== 'object' ||
      patch.set === null ||
      Array.isArray(patch.set))
  ) {
    return {
      error: 'frontmatterPatch.set must be a plain key-value object',
      key: '',
      ok: false,
    };
  }

  const fields = parseFrontmatterFields(frontmatter);
  const fieldByKey = new Map<string, GitFrontmatterField>();
  for (const field of fields) {
    if (!fieldByKey.has(field.key)) {
      fieldByKey.set(field.key, field);
    }
  }

  const removeSet = new Set<string>();
  for (const item of patch.remove ?? []) {
    if (typeof item !== 'string') {
      return {
        error: 'frontmatterPatch.remove keys must be strings',
        key: '',
        ok: false,
      };
    }
    removeSet.add(item);
  }
  const setEntries = Object.entries(patch.set ?? {});

  for (const key of removeSet) {
    if (PROTOTYPE_KEYS.has(key)) {
      return { error: `Prototype key "${key}" is forbidden`, key, ok: false };
    }
    const existing = fieldByKey.get(key);
    if (existing && !existing.editable) {
      return {
        error: `Cannot remove unsupported frontmatter key "${key}" (${existing.unsupportedReason})`,
        key,
        ok: false,
      };
    }
  }

  for (const [key, val] of setEntries) {
    if (
      typeof val !== 'string' &&
      typeof val !== 'number' &&
      typeof val !== 'boolean'
    ) {
      return {
        error: `Invalid frontmatter value type for key "${key}"`,
        key,
        ok: false,
      };
    }
    if (PROTOTYPE_KEYS.has(key) || !/^[A-Za-z0-9_.-]+$/.test(key)) {
      return { error: `Invalid frontmatter key "${key}"`, key, ok: false };
    }
    const existing = fieldByKey.get(key);
    if (existing && !existing.editable) {
      return {
        error: `Cannot patch unsupported frontmatter key "${key}" (${existing.unsupportedReason})`,
        key,
        ok: false,
      };
    }
  }

  const rawLines = splitLinesPreservingOffsets(frontmatter.raw);
  const defaultEol =
    rawLines[0]?.eol || (frontmatter.raw.includes('\r\n') ? '\r\n' : '\n');
  const openLine = rawLines[0];
  const closeLine = rawLines.at(-1);
  const innerSplitLines = rawLines.slice(1, Math.max(1, rawLines.length - 1));
  const lineMutations = new Map<number, string | null>();
  const changedKeys: string[] = [];

  for (const key of removeSet) {
    const existing = fieldByKey.get(key);
    if (!existing) continue;
    const localIdx = existing.startLine - (frontmatter.startLine + 1);
    lineMutations.set(localIdx, null);
    changedKeys.push(key);
  }

  const appendedLines: string[] = [];
  for (const [key, val] of setEntries) {
    if (removeSet.has(key)) continue;
    const existing = fieldByKey.get(key);
    const typedVal = coercePreservedScalarType(val, existing);
    const formatted =
      frontmatter.format === 'toml'
        ? formatTomlScalar(typedVal, existing?.quoteStyle ?? 'double')
        : formatYamlScalar(typedVal, existing?.quoteStyle ?? 'none');

    if (existing) {
      const localIdx = existing.startLine - (frontmatter.startLine + 1);
      const currentLine = innerSplitLines[localIdx]?.text ?? '';
      const commentSuffix = existing.comment ? ` ${existing.comment}` : '';
      const sep = frontmatter.format === 'toml' ? ' = ' : ': ';
      const nextLine = `${existing.rawKey}${sep}${formatted}${commentSuffix}`;
      if (nextLine !== currentLine) {
        lineMutations.set(localIdx, nextLine);
        changedKeys.push(key);
      }
    } else {
      const sep = frontmatter.format === 'toml' ? ' = ' : ': ';
      appendedLines.push(`${key}${sep}${formatted}`);
      changedKeys.push(key);
    }
  }

  // Locate first real TOML [table] header line using parsed fields (avoids splitting inside multiline values)
  const firstTomlTableLineOffset =
    frontmatter.format === 'toml'
      ? (() => {
          const tableField = fields.find(
            (f) => f.unsupportedReason === 'toml-table-section'
          );
          return tableField
            ? tableField.startLine - (frontmatter.startLine + 1)
            : -1;
        })()
      : -1;

  const nextInner: Array<{ eol: string; text: string }> = [];
  let unchangedLines = 0;
  let firstTomlTableInsertPos = -1;
  for (let i = 0; i < innerSplitLines.length; i += 1) {
    if (
      frontmatter.format === 'toml' &&
      firstTomlTableInsertPos === -1 &&
      i === firstTomlTableLineOffset
    ) {
      firstTomlTableInsertPos = nextInner.length;
    }
    const orig = innerSplitLines[i];
    if (lineMutations.has(i)) {
      const replacement = lineMutations.get(i);
      if (replacement !== null && replacement !== undefined) {
        nextInner.push({ eol: orig.eol || defaultEol, text: replacement });
      }
    } else {
      nextInner.push({ eol: orig.eol || defaultEol, text: orig.text });
      unchangedLines += 1;
    }
  }
  if (appendedLines.length > 0) {
    const appendedEntries = appendedLines.map((text) => ({
      eol: defaultEol,
      text,
    }));
    if (frontmatter.format === 'toml' && firstTomlTableInsertPos !== -1) {
      nextInner.splice(firstTomlTableInsertPos, 0, ...appendedEntries);
    } else {
      nextInner.push(...appendedEntries);
    }
  }

  const raw = `${openLine?.text ?? frontmatter.openFence}${openLine?.eol || defaultEol}${nextInner
    .map((l) => `${l.text}${l.eol}`)
    .join('')}${closeLine?.text ?? frontmatter.closeFence}`;

  return {
    changedKeys,
    ok: true,
    raw,
    unchangedLines,
  };
}

/**
 * Inspects frontmatter `visibility` with strict allow-list semantics:
 * any case/quoted/duplicate/multiline/tagged visibility key is detected, and `resolvedPublic`
 * is `true` ONLY when a single unambiguous plain scalar equals `public`.
 */
function stripYamlCommentOutsideQuotes(line: string): string {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote === '"') {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === '"') quote = null;
      continue;
    }
    if (quote === "'") {
      if (ch === "'" && line[i + 1] === "'") {
        i += 1;
        continue;
      }
      if (ch === "'") quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i);
    }
  }
  return line;
}

function stripQuotedYamlSegments(line: string): string {
  let out = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote === '"') {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === '"') {
        quote = null;
        out += '""';
      }
      continue;
    }
    if (quote === "'") {
      if (ch === "'" && line[i + 1] === "'") {
        i += 1;
        continue;
      }
      if (ch === "'") {
        quote = null;
        out += "''";
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else {
      out += ch;
    }
  }
  return out;
}

function extractHiddenLeadingFrontmatter(source: string): string | null {
  const withoutBom = source.startsWith('\uFEFF') ? source.slice(1) : source;
  const lines = withoutBom.split(/\r?\n/);
  let idx = 0;
  let skippedPrefix = false;
  while (idx < lines.length) {
    const trimmed = lines[idx].trim();
    if (trimmed === '' || /^%(?:YAML|TAG)\b/i.test(trimmed)) {
      skippedPrefix = true;
      idx += 1;
      continue;
    }
    break;
  }
  if (!skippedPrefix || idx >= lines.length) return null;
  const open = lines[idx].trimEnd();
  if (open !== '---' && open !== '+++') return null;
  const closeFn =
    open === '---'
      ? (s: string) => s === '---' || s === '...'
      : (s: string) => s === '+++';
  for (let j = idx + 1; j < lines.length; j += 1) {
    if (closeFn(lines[j].trimEnd())) {
      return lines.slice(idx + 1, j).join('\n');
    }
  }
  return null;
}

function countRawVisibilitySignals(rawFrontmatterValue: string): {
  count: number;
  hasExplicitMultilineKey: boolean;
} {
  const rawLines = rawFrontmatterValue.split('\n');
  let count = 0;
  let hasExplicitMultilineKey = false;
  let pendingExplicitKey = false;
  for (const rawLine of rawLines) {
    const uncommented = stripYamlCommentOutsideQuotes(rawLine);
    const trimmed = uncommented.trim();
    if (!trimmed) continue;

    if (pendingExplicitKey) {
      if (
        /^(?:"visibility"|'visibility'|visibility)(?:\s|:|$)/i.test(trimmed)
      ) {
        count += 1;
        hasExplicitMultilineKey = true;
      }
      pendingExplicitKey = false;
      continue;
    }

    if (/^\?$/.test(trimmed)) {
      pendingExplicitKey = true;
      continue;
    }

    if (
      /^\s*(?:"visibility"|'visibility'|visibility)\s*[:=]/i.test(
        uncommented
      ) ||
      /^\s*\?\s*(?:"visibility"|'visibility'|visibility)(?:\s|$)/i.test(
        uncommented
      )
    ) {
      count += 1;
      continue;
    }

    // Flow-mapping visibility key inside `{ ... }` (ignoring quoted scalar values on other keys)
    const unquoted = stripQuotedYamlSegments(uncommented);
    if (/[{,]\s*(?:"visibility"|'visibility'|visibility)\s*:/i.test(unquoted)) {
      count += 1;
    }
  }
  return { count, hasExplicitMultilineKey };
}

export function inspectFrontmatterVisibility(
  source: string,
  options?: ParseGitSourceOptions
): FrontmatterVisibilityInspection {
  const parsed = parseGitSourceDocument(source, options);
  if (!parsed.frontmatter) {
    const hidden = extractHiddenLeadingFrontmatter(source);
    if (hidden !== null) {
      const hiddenSignals = countRawVisibilitySignals(hidden);
      if (hiddenSignals.count > 0) {
        return {
          hasVisibilityKey: true,
          isAmbiguous: true,
          rawValues: [],
          resolvedPublic: false,
          resolvedValue: null,
        };
      }
    }
    return {
      hasVisibilityKey: false,
      isAmbiguous: false,
      rawValues: [],
      resolvedPublic: false,
      resolvedValue: null,
    };
  }

  const fields = parseFrontmatterFields(parsed.frontmatter);
  const matching = fields.filter((f) => f.key.toLowerCase() === 'visibility');

  // Also check uncommented raw lines for flow-mapping, explicit `?`, or malformed/tagged visibility-like keys the parser skipped
  const rawSignals = countRawVisibilitySignals(parsed.frontmatter.value);
  const rawVisibilityLineCount = rawSignals.count;

  if (matching.length === 0 && rawVisibilityLineCount === 0) {
    return {
      hasVisibilityKey: false,
      isAmbiguous: false,
      rawValues: [],
      resolvedPublic: false,
      resolvedValue: null,
    };
  }

  const rawValues = matching.map((m) => m.value);
  if (
    matching.length !== 1 ||
    rawVisibilityLineCount > 1 ||
    rawSignals.hasExplicitMultilineKey
  ) {
    return {
      hasVisibilityKey: true,
      isAmbiguous: true,
      rawValues,
      resolvedPublic: false,
      resolvedValue: null,
    };
  }

  const only = matching[0];
  if (only.unsupported) {
    // Even if multiline scalar resolved to 'internal', treat non-plain/tagged/multiline visibility as ambiguous for public allow-list
    return {
      hasVisibilityKey: true,
      isAmbiguous: true,
      rawValues,
      resolvedPublic: false,
      resolvedValue: only.value.trim().toLowerCase() || null,
    };
  }

  const normalized = only.value.trim().toLowerCase();
  return {
    hasVisibilityKey: true,
    isAmbiguous: false,
    rawValues,
    resolvedPublic: normalized === 'public',
    resolvedValue: normalized || null,
  };
}

const CHECKLIST_LINE_RE =
  /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]+)\[([ xX])\]([ \t]+)(.*)$/;

function normalizeChecklistText(text: string): string {
  return text.trim().replace(/\s+/g, ' ');
}

/**
 * Extracts GFM RFC spec checklist items across markdown units while skipping frontmatter,
 * fenced code (including fences opening after list markers), 4-space indented code, MDX islands, and HTML comments.
 * Assigns stable IDs from `(sectionPath, normalizedText, occurrence)`.
 */
export function extractRfcChecklists(
  source: string,
  options?: ParseGitSourceOptions
): readonly RfcChecklistItem[] {
  const parsed = parseGitSourceDocument(source, options);
  const items: RfcChecklistItem[] = [];
  const occurrenceCounts = new Map<string, number>();

  for (const unit of parsed.units) {
    if (unit.kind !== 'markdown') continue;
    const unitLines = unit.raw.split(/\r?\n/);
    let fence: { char: '`' | '~'; length: number } | null = null;
    let inHtmlComment = false;

    for (let offset = 0; offset < unitLines.length; offset += 1) {
      const rawLine = unitLines[offset];
      if (inHtmlComment) {
        if (rawLine.includes('-->')) inHtmlComment = false;
        continue;
      }
      if (fence) {
        if (matchFenceClose(rawLine.trimStart(), fence)) fence = null;
        continue;
      }
      const trimmedLead = rawLine.trimStart();
      const leadSpaces = rawLine.length - trimmedLead.length;
      const listStripped = trimmedLead.replace(
        /^(?:[-*+]|\d{1,9}[.)])[ \t]+/,
        ''
      );
      const openedFence =
        matchFenceOpen(trimmedLead) ??
        (listStripped !== trimmedLead ? matchFenceOpen(listStripped) : null);
      if (openedFence) {
        fence = openedFence;
        continue;
      }
      if (trimmedLead.startsWith('<!--')) {
        if (!trimmedLead.includes('-->')) inHtmlComment = true;
        continue;
      }
      // Skip 4-space indented code blocks at top-level (not nested list items)
      if (
        unit.editabilityReason === 'indented-code-block' ||
        (offset === 0 && leadSpaces >= 4)
      ) {
        continue;
      }

      const match = CHECKLIST_LINE_RE.exec(rawLine);
      if (!match) continue;

      const indent = match[1];
      const marker = match[2];
      const checked = match[4].toLowerCase() === 'x';
      const text = match[6];
      const normalizedText = normalizeChecklistText(text);
      const sectionKey = `${unit.sectionPath.join(' > ')}\0${normalizedText}`;
      const occurrence = occurrenceCounts.get(sectionKey) ?? 0;
      occurrenceCounts.set(sectionKey, occurrence + 1);

      const id = `chk_${sha256HexSync(`${sectionKey}\0${occurrence}`).slice(0, 12)}`;
      const fileRefs = Array.from(text.matchAll(/@file:([^\s`'")\]]+)/g)).map(
        (m) => m[1]
      );
      const issueRefs = Array.from(text.matchAll(/(?:^|[\s(])(#[0-9]+)/g)).map(
        (m) => m[1]
      );
      const ownerRefs = Array.from(
        text.matchAll(/owner:(@[A-Za-z0-9_-]+)/g)
      ).map((m) => m[1]);

      items.push({
        checked,
        fileRefs,
        id,
        indent,
        issueRefs,
        line: unit.startLine + offset,
        marker,
        normalizedText,
        occurrence,
        ownerRefs,
        rawLine,
        sectionPath: unit.sectionPath,
        text,
        unitId: unit.id,
        unitLineOffset: offset,
      });
    }
  }

  return items;
}

export function computeRfcReadiness(
  items: readonly RfcChecklistItem[]
): RfcReadinessSummary {
  const total = items.length;
  const checked = items.filter((item) => item.checked).length;
  const open = total - checked;
  return {
    checked,
    completionPercent: total === 0 ? 100 : Math.round((checked / total) * 100),
    open,
    ready: total > 0 && open === 0,
    total,
  };
}

/**
 * Surgically toggles one RFC checklist item `[ ]` <-> `[x]` in place with conflict validation.
 */
export function patchChecklistItem(
  source: string,
  toggle: GitChecklistToggle,
  options?: ParseGitSourceOptions
): GitSourcePatchResult {
  const parsed = parseGitSourceDocument(source, options);
  return patchGitSourceDocument(parsed, {
    checklistToggles: [toggle],
    filePath: options?.filePath,
  });
}

function toggleChecklistLineInUnit(
  unitRaw: string,
  unitLineOffset: number,
  checked: boolean
): string {
  const split = splitLinesPreservingOffsets(unitRaw);
  const target = split[unitLineOffset];
  if (!target) return unitRaw;
  const match = CHECKLIST_LINE_RE.exec(target.text);
  if (!match) return unitRaw;
  const currentChecked = match[4].toLowerCase() === 'x';
  if (currentChecked === checked) return unitRaw;
  const mark = checked ? 'x' : ' ';
  const nextText = `${match[1]}${match[2]}${match[3]}[${mark}]${match[5]}${match[6]}`;
  return split
    .map(
      (line, idx) => (idx === unitLineOffset ? nextText : line.text) + line.eol
    )
    .join('');
}

/**
 * Computes a deterministic unified Git diff (`--- a/...`, `+++ b/...`, `@@ ... @@`)
 * with bounded LCS memory and a Mintlify-style 10,000-char bulk-change warning.
 */
export function computeUnifiedDiff(
  before: string,
  after: string,
  options?: UnifiedDiffOptions
): GitUnifiedDiff {
  const filePath = options?.filePath ?? 'document.mdx';
  const contextLines = options?.contextLines ?? 3;
  const maxLcsCells = options?.maxLcsCells ?? 250_000;
  const bulkThreshold = options?.bulkChangeCharThreshold ?? 10_000;

  if (before === after) {
    return {
      addedLines: 0,
      bulkChangeWarning: false,
      changedChars: 0,
      hunks: [],
      removedLines: 0,
      text: '',
    };
  }

  const beforeHasEofNewline = before.endsWith('\n');
  const afterHasEofNewline = after.endsWith('\n');
  const beforeNorm = before.replace(/\r\n/g, '\n');
  const afterNorm = after.replace(/\r\n/g, '\n');
  if (beforeNorm === afterNorm && before !== after) {
    // Pure CRLF <-> LF line-ending change: count every affected line so budget gates cannot miss whole-file EOL rewrites.
    const bSplit = splitLinesPreservingOffsets(before);
    const aSplit = splitLinesPreservingOffsets(after);
    const eolLines: string[] = [];
    let added = 0;
    let removed = 0;
    let chars = 0;
    const maxLen = Math.max(bSplit.length, aSplit.length);
    for (let idx = 0; idx < maxLen; idx += 1) {
      const bLine = bSplit[idx];
      const aLine = aSplit[idx];
      if (bLine && aLine && bLine.eol !== aLine.eol) {
        eolLines.push(`-${bLine.text}${bLine.eol === '\r\n' ? '^M' : ''}`);
        eolLines.push(`+${aLine.text}${aLine.eol === '\r\n' ? '^M' : ''}`);
        removed += 1;
        added += 1;
        chars += bLine.text.length + aLine.text.length + 2;
      }
    }
    const header = `@@ -1,${bSplit.length} +1,${aSplit.length} @@`;
    return {
      addedLines: added,
      bulkChangeWarning: chars >= bulkThreshold,
      changedChars: chars,
      hunks: [
        {
          header,
          lines: eolLines,
          newCount: aSplit.length,
          newStart: 1,
          oldCount: bSplit.length,
          oldStart: 1,
        },
      ],
      removedLines: removed,
      text: `--- a/${filePath}\n+++ b/${filePath}\n${header}\n${eolLines.join('\n')}\n`,
    };
  }
  const beforeLines =
    beforeNorm.length === 0
      ? []
      : (beforeHasEofNewline ? beforeNorm.slice(0, -1) : beforeNorm).split(
          '\n'
        );
  const afterLines =
    afterNorm.length === 0
      ? []
      : (afterHasEofNewline ? afterNorm.slice(0, -1) : afterNorm).split('\n');

  // Trim common prefix and suffix to keep LCS minimal and fast
  let prefix = 0;
  while (
    prefix < beforeLines.length &&
    prefix < afterLines.length &&
    beforeLines[prefix] === afterLines[prefix]
  ) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < beforeLines.length - prefix &&
    suffix < afterLines.length - prefix &&
    beforeLines[beforeLines.length - 1 - suffix] ===
      afterLines[afterLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  type EditOp = Readonly<{
    kind: 'add' | 'del' | 'eq';
    line: string;
    newLine?: number;
    oldLine?: number;
  }>;
  const edits: EditOp[] = [];

  for (let i = 0; i < prefix; i += 1) {
    edits.push({
      kind: 'eq',
      line: beforeLines[i],
      newLine: i + 1,
      oldLine: i + 1,
    });
  }

  const midBefore = beforeLines.slice(prefix, beforeLines.length - suffix);
  const midAfter = afterLines.slice(prefix, afterLines.length - suffix);

  if (midBefore.length * midAfter.length <= maxLcsCells) {
    const m = midBefore.length;
    const n = midAfter.length;
    const dp = new Int32Array((m + 1) * (n + 1));
    const width = n + 1;
    for (let i = m - 1; i >= 0; i -= 1) {
      for (let j = n - 1; j >= 0; j -= 1) {
        if (midBefore[i] === midAfter[j]) {
          dp[i * width + j] = dp[(i + 1) * width + (j + 1)] + 1;
        } else {
          const down = dp[(i + 1) * width + j];
          const right = dp[i * width + (j + 1)];
          dp[i * width + j] = down >= right ? down : right;
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m || j < n) {
      if (i < m && j < n && midBefore[i] === midAfter[j]) {
        edits.push({
          kind: 'eq',
          line: midBefore[i],
          newLine: prefix + j + 1,
          oldLine: prefix + i + 1,
        });
        i += 1;
        j += 1;
      } else if (
        j < n &&
        (i === m || dp[i * width + (j + 1)] >= dp[(i + 1) * width + j])
      ) {
        edits.push({
          kind: 'add',
          line: midAfter[j],
          newLine: prefix + j + 1,
        });
        j += 1;
      } else {
        edits.push({
          kind: 'del',
          line: midBefore[i],
          oldLine: prefix + i + 1,
        });
        i += 1;
      }
    }
  } else {
    // Bounded fallback when diff matrix exceeds cell cap
    for (let i = 0; i < midBefore.length; i += 1) {
      edits.push({ kind: 'del', line: midBefore[i], oldLine: prefix + i + 1 });
    }
    for (let j = 0; j < midAfter.length; j += 1) {
      edits.push({ kind: 'add', line: midAfter[j], newLine: prefix + j + 1 });
    }
  }

  for (let s = 0; s < suffix; s += 1) {
    const oldIdx = beforeLines.length - suffix + s;
    const newIdx = afterLines.length - suffix + s;
    edits.push({
      kind: 'eq',
      line: beforeLines[oldIdx],
      newLine: newIdx + 1,
      oldLine: oldIdx + 1,
    });
  }

  let addedLines = 0;
  let removedLines = 0;
  let changedChars = 0;
  for (const e of edits) {
    if (e.kind === 'add') {
      addedLines += 1;
      changedChars += e.line.length + 1;
    } else if (e.kind === 'del') {
      removedLines += 1;
      changedChars += e.line.length + 1;
    }
  }

  // Group into hunks with contextLines
  const changeIndexes: number[] = [];
  for (let k = 0; k < edits.length; k += 1) {
    if (edits[k].kind !== 'eq') changeIndexes.push(k);
  }

  const hunks: GitUnifiedDiffHunk[] = [];
  if (changeIndexes.length > 0) {
    let groupStart = Math.max(0, changeIndexes[0] - contextLines);
    let groupEnd = Math.min(edits.length - 1, changeIndexes[0] + contextLines);

    const flushHunk = (start: number, end: number): void => {
      const slice = edits.slice(start, end + 1);
      let oldStart = 0;
      let newStart = 0;
      let oldCount = 0;
      let newCount = 0;
      const lines: string[] = [];

      for (const e of slice) {
        if (e.kind === 'eq' || e.kind === 'del') {
          if (oldStart === 0 && e.oldLine !== undefined) oldStart = e.oldLine;
          oldCount += 1;
        }
        if (e.kind === 'eq' || e.kind === 'add') {
          if (newStart === 0 && e.newLine !== undefined) newStart = e.newLine;
          newCount += 1;
        }
        const prefixChar =
          e.kind === 'add' ? '+' : e.kind === 'del' ? '-' : ' ';
        lines.push(`${prefixChar}${e.line}`);
      }

      if (
        end === edits.length - 1 &&
        beforeHasEofNewline !== afterHasEofNewline
      ) {
        lines.push('\\ No newline at end of file');
      }

      const header = `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`;
      hunks.push({ header, lines, newCount, newStart, oldCount, oldStart });
    };

    for (let c = 1; c < changeIndexes.length; c += 1) {
      const nextStart = Math.max(0, changeIndexes[c] - contextLines);
      const nextEnd = Math.min(
        edits.length - 1,
        changeIndexes[c] + contextLines
      );
      if (nextStart > groupEnd + 1) {
        flushHunk(groupStart, groupEnd);
        groupStart = nextStart;
      }
      groupEnd = nextEnd;
    }
    flushHunk(groupStart, groupEnd);
  } else if (
    beforeHasEofNewline !== afterHasEofNewline &&
    beforeLines.length > 0
  ) {
    const lastIdx = beforeLines.length;
    const lastLine = beforeLines[lastIdx - 1];
    const lines = [
      `-${lastLine}`,
      ...(beforeHasEofNewline ? [] : ['\\ No newline at end of file']),
      `+${lastLine}`,
      ...(afterHasEofNewline ? [] : ['\\ No newline at end of file']),
    ];
    hunks.push({
      header: `@@ -${lastIdx},1 +${lastIdx},1 @@`,
      lines,
      newCount: 1,
      newStart: lastIdx,
      oldCount: 1,
      oldStart: lastIdx,
    });
  }

  const beforeCrCount = (before.match(/\r\n/g) ?? []).length;
  const afterCrCount = (after.match(/\r\n/g) ?? []).length;
  const totalChangedChars =
    changedChars + Math.abs(beforeCrCount - afterCrCount) * 2;

  const text =
    hunks.length === 0
      ? ''
      : [
          `--- a/${filePath}`,
          `+++ b/${filePath}`,
          ...hunks.flatMap((h) => [h.header, ...h.lines]),
        ].join('\n');

  return {
    addedLines,
    bulkChangeWarning: totalChangedChars > bulkThreshold,
    changedChars: totalChangedChars,
    hunks,
    removedLines,
    text,
  };
}

/**
 * Applies revision-bound ordered edits (`frontmatterPatch`, `operations`, `checklistToggles`)
 * onto a parsed `GitSourceDocument` while emitting exact original bytes for untouched units.
 */
export function patchGitSourceDocument(
  parsed: GitSourceDocument,
  patch: GitSourcePatch
): GitSourcePatchResult {
  if (
    patch.expectedBaseSha256 &&
    patch.expectedBaseSha256 !== parsed.baseSourceSha256
  ) {
    return {
      code: 'base-sha-mismatch',
      detail: `Expected base SHA-256 ${patch.expectedBaseSha256}, got ${parsed.baseSourceSha256}`,
      ok: false,
    };
  }

  const unitMap = new Map<string, GitSourceUnit>();
  for (const unit of parsed.units) {
    unitMap.set(unit.id, unit);
  }

  const replacements = new Map<string, string>();
  const deletions = new Set<string>();
  const insertsAfter = new Map<
    string | null,
    Array<{ content: string; separatorBefore: string }>
  >();

  const allowOpaqueEdits = patch.allowOpaqueEdits === true;
  const frontmatterTargetedByOp = new Set<string>();

  for (const op of patch.operations ?? []) {
    if (!op || typeof op !== 'object') {
      return {
        code: 'invalid-operation',
        detail: 'Each patch operation must be a non-null object',
        ok: false,
      };
    }
    if (op.op === 'keep') {
      if (typeof op.unitId !== 'string' || !unitMap.has(op.unitId)) {
        return {
          code: 'unit-not-found',
          detail: `Unit "${String((op as { unitId?: unknown }).unitId)}" not found`,
          ok: false,
        };
      }
      continue;
    }
    if (op.op === 'replace') {
      if (typeof op.unitId !== 'string' || typeof op.content !== 'string') {
        return {
          code: 'invalid-operation',
          detail: 'Replace operation requires string unitId and content',
          ok: false,
        };
      }
      const targetUnit = unitMap.get(op.unitId);
      if (!targetUnit) {
        return {
          code: 'unit-not-found',
          detail: `Unit "${op.unitId}" not found`,
          ok: false,
        };
      }
      if (!allowOpaqueEdits && !targetUnit.editable) {
        return {
          code: 'opaque-unit-not-editable',
          detail: `Unit "${op.unitId}" (${targetUnit.kind}) is preserved as non-editable and cannot be replaced without allowOpaqueEdits`,
          ok: false,
        };
      }
      if (deletions.has(op.unitId)) {
        return {
          code: 'conflicting-unit-patch',
          detail: `Unit "${op.unitId}" cannot be both replaced and deleted`,
          ok: false,
        };
      }
      if (op.unitId === 'u_frontmatter') {
        frontmatterTargetedByOp.add(op.unitId);
      }
      replacements.set(op.unitId, op.content);
    } else if (op.op === 'delete') {
      if (typeof op.unitId !== 'string') {
        return {
          code: 'invalid-operation',
          detail: 'Delete operation requires string unitId',
          ok: false,
        };
      }
      const targetUnit = unitMap.get(op.unitId);
      if (!targetUnit) {
        return {
          code: 'unit-not-found',
          detail: `Unit "${op.unitId}" not found`,
          ok: false,
        };
      }
      if (!allowOpaqueEdits && !targetUnit.editable) {
        return {
          code: 'opaque-unit-not-editable',
          detail: `Unit "${op.unitId}" (${targetUnit.kind}) is preserved as non-editable and cannot be deleted without allowOpaqueEdits`,
          ok: false,
        };
      }
      if (replacements.has(op.unitId)) {
        return {
          code: 'conflicting-unit-patch',
          detail: `Unit "${op.unitId}" cannot be both replaced and deleted`,
          ok: false,
        };
      }
      if (op.unitId === 'u_frontmatter') {
        frontmatterTargetedByOp.add(op.unitId);
      }
      deletions.add(op.unitId);
    } else if (op.op === 'insert') {
      if (typeof op.content !== 'string') {
        return {
          code: 'invalid-operation',
          detail: 'Insert operation requires string content',
          ok: false,
        };
      }
      if (
        op.afterUnitId !== null &&
        (typeof op.afterUnitId !== 'string' || !unitMap.has(op.afterUnitId))
      ) {
        return {
          code: 'unit-not-found',
          detail: `Insert anchor "${String(op.afterUnitId)}" not found`,
          ok: false,
        };
      }
      // Keep leading frontmatter at offset 0: inserting with afterUnitId: null lands right after u_frontmatter when present.
      const anchor =
        op.afterUnitId === null &&
        parsed.frontmatter &&
        !deletions.has('u_frontmatter')
          ? 'u_frontmatter'
          : op.afterUnitId;
      const list = insertsAfter.get(anchor) ?? [];
      list.push({
        content: op.content,
        separatorBefore: op.separatorBefore ?? `${parsed.eol}${parsed.eol}`,
      });
      insertsAfter.set(anchor, list);
    } else {
      return {
        code: 'invalid-operation',
        detail: `Unsupported patch operation "${String((op as { op?: unknown }).op)}"`,
        ok: false,
      };
    }
  }

  // Frontmatter patch
  if (patch.frontmatterPatch) {
    if (!parsed.frontmatter) {
      return {
        code: 'frontmatter-missing',
        detail: 'Document has no leading frontmatter block to patch',
        ok: false,
      };
    }
    if (frontmatterTargetedByOp.has('u_frontmatter')) {
      return {
        code: 'conflicting-unit-patch',
        detail:
          'Cannot combine frontmatterPatch with an operation targeting u_frontmatter',
        ok: false,
      };
    }
    const fmRes = patchFrontmatterRaw(
      parsed.frontmatter,
      patch.frontmatterPatch
    );
    if (!fmRes.ok) {
      return {
        code: 'frontmatter-unsupported',
        detail: fmRes.error,
        ok: false,
      };
    }
    if (fmRes.raw !== parsed.frontmatter.raw) {
      replacements.set('u_frontmatter', fmRes.raw);
    }
  }

  // Checklist toggles
  const checklistPatchedUnitIds = new Set<string>();
  if (patch.checklistToggles && patch.checklistToggles.length > 0) {
    const items = extractRfcChecklists(parsed.source, {
      dialect: parsed.dialect,
    });
    const itemById = new Map<string, RfcChecklistItem>();
    for (const item of items) {
      itemById.set(item.id, item);
    }
    const perUnitToggles = new Map<
      string,
      Array<{ checked: boolean; offset: number }>
    >();
    for (const toggle of patch.checklistToggles) {
      if (
        !toggle ||
        typeof toggle !== 'object' ||
        typeof toggle.id !== 'string' ||
        typeof toggle.checked !== 'boolean'
      ) {
        return {
          code: 'invalid-operation',
          detail:
            'Checklist toggle entry must be an object with string id and boolean checked',
          ok: false,
        };
      }
      const item = itemById.get(toggle.id);
      if (!item) {
        return {
          code: 'checklist-not-found',
          detail: `Checklist item "${toggle.id}" not found`,
          ok: false,
        };
      }
      if (
        toggle.expectedText !== undefined &&
        normalizeChecklistText(toggle.expectedText) !== item.normalizedText
      ) {
        return {
          code: 'checklist-conflict',
          detail: `Checklist item "${toggle.id}" text changed since capture`,
          ok: false,
        };
      }
      if (
        toggle.expectedChecked !== undefined &&
        toggle.expectedChecked !== item.checked
      ) {
        return {
          code: 'checklist-conflict',
          detail: `Checklist item "${toggle.id}" state changed since capture`,
          ok: false,
        };
      }
      if (replacements.has(item.unitId) || deletions.has(item.unitId)) {
        return {
          code: 'conflicting-unit-patch',
          detail: `Cannot combine checklistToggle and unit replace/delete on unit "${item.unitId}"`,
          ok: false,
        };
      }
      const list = perUnitToggles.get(item.unitId) ?? [];
      list.push({ checked: toggle.checked, offset: item.unitLineOffset });
      perUnitToggles.set(item.unitId, list);
    }

    for (const [unitId, toggles] of perUnitToggles) {
      const unit = unitMap.get(unitId);
      if (!unit) continue;
      let nextRaw = unit.raw;
      for (const t of toggles) {
        nextRaw = toggleChecklistLineInUnit(nextRaw, t.offset, t.checked);
      }
      if (nextRaw !== unit.raw) {
        replacements.set(unitId, nextRaw);
        checklistPatchedUnitIds.add(unitId);
      }
    }
  }

  const normalizeInsertedEol = (text: string): string =>
    parsed.eol === '\r\n'
      ? text.replace(/\r?\n/g, '\r\n')
      : text.replace(/\r\n/g, '\n');

  const chunks: string[] = [];
  if (parsed.leadingPrefix) {
    chunks.push(parsed.leadingPrefix);
  }
  const patchedUnitIds: string[] = [];
  const unchangedUnitIds: string[] = [];
  const deletedUnitIds: string[] = [];
  let insertedCount = 0;

  // Inserts at start (afterUnitId === null, only when no surviving frontmatter)
  const leadingInserts = insertsAfter.get(null) ?? [];
  for (const ins of leadingInserts) {
    chunks.push(normalizeInsertedEol(ins.content));
    chunks.push(
      parsed.units.length > 0
        ? normalizeInsertedEol(ins.separatorBefore)
        : parsed.trailingNewline
          ? parsed.eol
          : ''
    );
    insertedCount += 1;
  }

  // Track last surviving unit index so deleting the trailing unit trims its orphaned blank separator
  let lastSurvivingIdx = -1;
  for (let i = parsed.units.length - 1; i >= 0; i -= 1) {
    if (!deletions.has(parsed.units[i].id)) {
      lastSurvivingIdx = i;
      break;
    }
  }

  for (let i = 0; i < parsed.units.length; i += 1) {
    const unit = parsed.units[i];
    const isDeleted = deletions.has(unit.id);
    const afterInserts = insertsAfter.get(unit.id) ?? [];
    const hasTrailingInsertsAfterThis =
      afterInserts.length > 0 ||
      parsed.units
        .slice(i + 1)
        .some((u) => (insertsAfter.get(u.id)?.length ?? 0) > 0);
    const effectiveSep =
      i === lastSurvivingIdx &&
      !hasTrailingInsertsAfterThis &&
      deletedUnitIds.length +
        parsed.units.slice(i + 1).filter((u) => deletions.has(u.id)).length >
        0 &&
      i < parsed.units.length - 1
        ? parsed.trailingNewline
          ? parsed.eol
          : ''
        : unit.separatorAfter;

    if (isDeleted) {
      deletedUnitIds.push(unit.id);
    } else if (replacements.has(unit.id)) {
      const replacementRaw = replacements.get(unit.id) ?? unit.raw;
      // Preserve exact EOLs for frontmatter/checklist edits that already preserve per-line EOLs
      const nextContent =
        unit.id === 'u_frontmatter' ||
        checklistPatchedUnitIds.has(unit.id) ||
        replacementRaw.includes('\r\n') ||
        parsed.eol === '\n'
          ? replacementRaw
          : normalizeInsertedEol(replacementRaw);
      chunks.push(nextContent);
      chunks.push(effectiveSep);
      if (nextContent !== unit.raw) {
        patchedUnitIds.push(unit.id);
      } else {
        unchangedUnitIds.push(unit.id);
      }
    } else {
      chunks.push(unit.raw);
      chunks.push(effectiveSep);
      unchangedUnitIds.push(unit.id);
    }

    for (const ins of afterInserts) {
      // Ensure previous chunk ends with a clean separator before splicing
      const prev = chunks.at(-1) ?? '';
      if (chunks.length > 0 && !prev.endsWith('\n')) {
        chunks.push(normalizeInsertedEol(ins.separatorBefore));
      } else if (chunks.length > 0 && prev === parsed.eol) {
        chunks.push(parsed.eol);
      }
      chunks.push(normalizeInsertedEol(ins.content));
      const hasMoreSurviving = parsed.units
        .slice(i + 1)
        .some((u) => !deletions.has(u.id));
      chunks.push(
        hasMoreSurviving
          ? normalizeInsertedEol(ins.separatorBefore)
          : parsed.trailingNewline
            ? parsed.eol
            : ''
      );
      insertedCount += 1;
    }
  }

  const content = (parsed.bom ? '\uFEFF' : '') + chunks.join('');
  const diff = computeUnifiedDiff(parsed.source, content, {
    filePath: patch.filePath,
  });

  return {
    bulkChangeWarning: diff.bulkChangeWarning,
    content,
    deletedUnitIds,
    diff,
    insertedCount,
    ok: true,
    patchedSha256: sha256HexSync(content),
    patchedUnitIds,
    unchangedUnitIds,
  };
}

/**
 * GitHub-compatible heading slugger: strips inline Markdown, preserves Unicode letters/digits
 * and consecutive hyphens (`a - b` -> `a---b`), and deduplicates against `usedSlugs`.
 */
export function githubSlug(heading: string, usedSlugs?: Set<string>): string {
  const plain = heading
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/(^|\s)__([^\s_](?:[^_]*[^\s_])?)__(?=\s|$)/g, '$1$2')
    .replace(/(^|\s)_([^\s_](?:[^_]*[^\s_])?)_(?=\s|$)/g, '$1$2')
    .replace(/(?:^|\s)[*~]+|[*~]+(?=\s|$)/g, (m) =>
      m.startsWith(' ') || m.startsWith('\t') ? m[0] : ''
    )
    .replace(/[*~]/g, '')
    .trim()
    .toLowerCase();

  let base = '';
  for (const ch of plain) {
    if (ch === ' ' || ch === '-') {
      base += '-';
    } else if (/[\p{L}\p{N}_]/u.test(ch)) {
      base += ch;
    }
  }

  if (!usedSlugs) return base;
  if (!usedSlugs.has(base)) {
    usedSlugs.add(base);
    return base;
  }
  let suffix = 1;
  while (usedSlugs.has(`${base}-${suffix}`)) {
    suffix += 1;
  }
  const unique = `${base}-${suffix}`;
  usedSlugs.add(unique);
  return unique;
}

/**
 * Extracts GitHub-slugged headings and Markdown/HTML/MDX links outside fenced and inline code.
 */
export function extractMarkdownLinksAndHeadings(
  source: string,
  options?: ParseGitSourceOptions
): ExtractedLinksAndHeadings {
  const parsed = parseGitSourceDocument(source, options);
  const headings: ExtractedHeading[] = [];
  const links: ExtractedLink[] = [];
  const usedSlugs = new Set<string>();

  for (const unit of parsed.units) {
    if (
      unit.kind === 'frontmatter' ||
      unit.kind === 'html-comment' ||
      unit.kind === 'mdx-esm'
    ) {
      continue;
    }

    if (unit.headingLevel !== undefined && unit.headingText !== undefined) {
      headings.push({
        level: unit.headingLevel,
        line: unit.startLine,
        slug: githubSlug(unit.headingText, usedSlugs),
        text: unit.headingText,
      });
    }

    if (unit.kind === 'reference-defs') {
      const refLines = unit.raw.split(/\r?\n/);
      for (let i = 0; i < refLines.length; i += 1) {
        const m = /^ {0,3}\[[^\]]+\]:\s*(?:<([^>\n]+)>|([^\s]+))/.exec(
          refLines[i]
        );
        if (m) {
          links.push({
            destination: (m[1] ?? m[2] ?? '').trim(),
            kind: 'reference-def',
            line: unit.startLine + i,
            raw: refLines[i],
          });
        }
      }
      continue;
    }

    const unitLines = unit.raw.split(/\r?\n/);
    let fence: { char: '`' | '~'; length: number } | null = null;
    const nonFencedLines: string[] = [];
    for (const line of unitLines) {
      if (fence) {
        if (matchFenceClose(line.trimStart(), fence)) fence = null;
        nonFencedLines.push('');
        continue;
      }
      const opened = matchFenceOpen(line.trimStart());
      if (opened) {
        fence = opened;
        nonFencedLines.push('');
        continue;
      }
      if (unit.editabilityReason === 'indented-code-block') {
        nonFencedLines.push('');
        continue;
      }
      nonFencedLines.push(line);
    }

    const joined = nonFencedLines.join('\n');
    const codeStripped = stripCommonMarkCodeSpans(joined);
    const lineAtOffset = (offset: number): number => {
      let count = 0;
      for (let k = 0; k < offset && k < joined.length; k += 1) {
        if (joined[k] === '\n') count += 1;
      }
      return unit.startLine + count;
    };

    // Extract single-line and multiline balanced Markdown links `[label](\n./target\n)` after CommonMark code-span stripping
    {
      let i = 0;
      while (i < codeStripped.length) {
        const ch = codeStripped[i];
        if (ch === '\\' && i + 1 < codeStripped.length) {
          i += 2;
          continue;
        }
        const isImage = ch === '!' && codeStripped[i + 1] === '[';
        if (ch === '[' || isImage) {
          const start = i;
          const bracketStart = isImage ? i + 1 : i;
          let j = bracketStart + 1;
          let depth = 1;
          while (j < codeStripped.length && depth > 0) {
            if (codeStripped[j] === '\\') {
              j += 2;
              continue;
            }
            if (codeStripped[j] === '[') depth += 1;
            else if (codeStripped[j] === ']') depth -= 1;
            j += 1;
          }
          if (depth === 0 && codeStripped[j] === '(') {
            let k = j + 1;
            while (
              k < codeStripped.length &&
              (codeStripped[k] === ' ' ||
                codeStripped[k] === '\t' ||
                codeStripped[k] === '\n' ||
                codeStripped[k] === '\r')
            ) {
              k += 1;
            }
            if (codeStripped[k] === '<') {
              const closeAngle = codeStripped.indexOf('>', k + 1);
              if (closeAngle !== -1) {
                const destination = joined.slice(k + 1, closeAngle).trim();
                const closeParen = codeStripped.indexOf(')', closeAngle + 1);
                if (closeParen !== -1 && destination.length > 0) {
                  links.push({
                    destination,
                    kind: isImage ? 'markdown-image' : 'markdown-link',
                    line: lineAtOffset(start),
                    raw: joined.slice(start, closeParen + 1),
                  });
                  i = closeParen + 1;
                  continue;
                }
              }
            } else {
              let parenDepth = 1;
              const destStart = k;
              let destEnd = -1;
              while (k < codeStripped.length && parenDepth > 0) {
                const c = codeStripped[k];
                if (c === '\\') {
                  k += 2;
                  continue;
                }
                if (c === '(') parenDepth += 1;
                else if (c === ')') {
                  parenDepth -= 1;
                  if (parenDepth === 0) {
                    if (destEnd === -1) destEnd = k;
                    break;
                  }
                } else if (
                  (c === ' ' || c === '\t' || c === '\n' || c === '\r') &&
                  parenDepth === 1 &&
                  destEnd === -1
                ) {
                  destEnd = k;
                }
                k += 1;
              }
              if (parenDepth === 0 && destEnd !== -1) {
                const destination = joined.slice(destStart, destEnd).trim();
                if (destination.length > 0) {
                  links.push({
                    destination,
                    kind: isImage ? 'markdown-image' : 'markdown-link',
                    line: lineAtOffset(start),
                    raw: joined.slice(start, k + 1),
                  });
                }
                i = k + 1;
                continue;
              }
            }
          }
        }
        i += 1;
      }
    }

    // Extract single-line and multiline HTML / MDX href & src attributes (including JSX string expressions) strictly inside each opening tag
    const withoutInlineCode = codeStripped;
    {
      let pos = 0;
      while (pos < withoutInlineCode.length) {
        const openIdx = withoutInlineCode.indexOf('<', pos);
        if (openIdx === -1) break;
        const tagMatch = /^<([A-Za-z][A-Za-z0-9._:-]*)(?=[\s/>])/.exec(
          withoutInlineCode.slice(openIdx)
        );
        if (!tagMatch) {
          pos = openIdx + 1;
          continue;
        }
        const tag = tagMatch[1].toLowerCase();
        // Scan to the matching `>` of this opening tag, respecting quotes and JSX `{...}`
        let cur = openIdx + tagMatch[0].length;
        let quote: '"' | "'" | null = null;
        let braceDepth = 0;
        let closeIdx = -1;
        while (cur < withoutInlineCode.length) {
          const ch = withoutInlineCode[cur];
          if (quote) {
            if (ch === '\\') {
              cur += 2;
              continue;
            }
            if (ch === quote) quote = null;
          } else if (ch === '"' || ch === "'") {
            quote = ch;
          } else if (ch === '{') {
            braceDepth += 1;
          } else if (ch === '}' && braceDepth > 0) {
            braceDepth -= 1;
          } else if (ch === '>' && braceDepth === 0) {
            closeIdx = cur;
            break;
          }
          cur += 1;
        }
        if (closeIdx === -1) {
          pos = openIdx + 1;
          continue;
        }
        const tagText = withoutInlineCode.slice(openIdx, closeIdx + 1);
        for (const attrMatch of tagText.matchAll(
          /\b(href|src)\s*=\s*(?:"([^"]+)"|'([^']+)'|\{\s*(?:"([^"]+)"|'([^']+)'|`([^`$\r\n]+)`)\s*\})/g
        )) {
          const attr = attrMatch[1];
          const dest = (
            attrMatch[2] ??
            attrMatch[3] ??
            attrMatch[4] ??
            attrMatch[5] ??
            attrMatch[6] ??
            ''
          ).trim();
          if (!dest) continue;
          const kind: ExtractedLink['kind'] =
            tag === 'a' && attr === 'href'
              ? 'html-a'
              : tag === 'img' && attr === 'src'
                ? 'html-img'
                : 'mdx-prop';
          links.push({
            destination: dest,
            kind,
            line: lineAtOffset(openIdx + (attrMatch.index ?? 0)),
            raw: attrMatch[0],
          });
        }
        pos = closeIdx + 1;
      }
    }
  }

  return { headings, links };
}

function normalizePosixPath(pathStr: string): string | null {
  if (pathStr.includes('\0') || pathStr.includes('\\')) return null;
  const parts = pathStr.split('/');
  const stack: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (stack.length === 0) return null;
      stack.pop();
    } else {
      stack.push(part);
    }
  }
  return stack.join('/');
}

function safeDecodeUriSegment(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * Deterministic offline validator for relative links, image assets, `#anchor` heading slugs,
 * unsafe schemes, `.mdx` extension leaks, and `../` repo-root traversal.
 */
export function validateRepoLinks(
  input: ValidateRepoLinksInput
): RepoLinkValidationResult {
  const { content, dialect, filePath, forbidExtensionLinks, repoFiles } = input;
  const normalizedSelf = normalizePosixPath(filePath);
  const currentDir =
    normalizedSelf && normalizedSelf.includes('/')
      ? normalizedSelf.slice(0, normalizedSelf.lastIndexOf('/'))
      : '';

  const extracted = extractMarkdownLinksAndHeadings(content, {
    dialect,
    filePath,
  });

  const normalizedRepo = new Map<string, string>();
  for (const [k, v] of Object.entries(repoFiles)) {
    const nk = normalizePosixPath(k);
    if (nk !== null) normalizedRepo.set(nk, v);
  }
  if (normalizedSelf !== null) {
    normalizedRepo.set(normalizedSelf, content);
  }

  const headingsCache = new Map<string, Set<string>>();
  const getHeadingSlugs = (targetPath: string): Set<string> => {
    const cached = headingsCache.get(targetPath);
    if (cached) return cached;
    const targetContent = normalizedRepo.get(targetPath);
    if (targetContent === undefined) return new Set();
    const res = extractMarkdownLinksAndHeadings(targetContent, {
      filePath: targetPath,
    });
    const set = new Set(res.headings.map((h) => h.slug));
    headingsCache.set(targetPath, set);
    return set;
  };

  const issues: RepoLinkIssue[] = [];
  let checkedLinks = 0;

  for (const link of extracted.links) {
    const dest = link.destination.trim();
    if (!dest) continue;

    // External safe schemes skipped offline
    if (/^(?:https?|mailto|tel):/i.test(dest)) continue;
    checkedLinks += 1;

    // Reject dangerous URI schemes
    if (/^(?:javascript|data|vbscript|file):/i.test(dest)) {
      issues.push({
        code: 'unsafe-scheme',
        destination: dest,
        line: link.line,
        message: `Unsafe link scheme in "${dest}"`,
      });
      continue;
    }

    // Check URL-encoded traversal or backslashes/nulls
    const decoded = safeDecodeUriSegment(dest);
    if (
      decoded.includes('\0') ||
      decoded.includes('\\') ||
      (/(?:^|\/)\.\.(?:\/|$)/.test(decoded) &&
        normalizePosixPath(
          dest.startsWith('/')
            ? decoded.slice(1).split(/[?#]/)[0]
            : `${currentDir ? `${currentDir}/` : ''}${decoded.split(/[?#]/)[0]}`
        ) === null)
    ) {
      issues.push({
        code: 'path-traversal',
        destination: dest,
        line: link.line,
        message: `Link "${dest}" escapes repository root`,
      });
      continue;
    }

    const hashIdx = dest.indexOf('#');
    const pathAndQuery = hashIdx === -1 ? dest : dest.slice(0, hashIdx);
    const rawAnchor = hashIdx === -1 ? null : dest.slice(hashIdx + 1);
    const anchor =
      rawAnchor !== null ? safeDecodeUriSegment(rawAnchor).toLowerCase() : null;
    const rawPathPart = pathAndQuery.split('?')[0];
    const pathPart = safeDecodeUriSegment(rawPathPart);

    // Same-file anchor
    if (!pathPart) {
      if (anchor !== null && normalizedSelf !== null) {
        const slugs = getHeadingSlugs(normalizedSelf);
        if (!slugs.has(anchor)) {
          issues.push({
            code: 'broken-anchor',
            destination: dest,
            line: link.line,
            message: `Heading anchor "#${anchor}" not found in ${filePath}`,
          });
        }
      }
      continue;
    }

    const joined = pathPart.startsWith('/')
      ? pathPart.slice(1)
      : currentDir
        ? `${currentDir}/${pathPart}`
        : pathPart;
    const resolved = normalizePosixPath(joined);
    if (resolved === null) {
      issues.push({
        code: 'path-traversal',
        destination: dest,
        line: link.line,
        message: `Link "${dest}" escapes repository root`,
      });
      continue;
    }

    if (
      forbidExtensionLinks &&
      (resolved.endsWith('.mdx') || resolved.endsWith('.md'))
    ) {
      issues.push({
        code: 'extension-leak',
        destination: dest,
        line: link.line,
        message: `Clean-URL docs link "${dest}" leaks raw file extension`,
      });
    }

    const candidates = [
      resolved,
      `${resolved}.mdx`,
      `${resolved}.md`,
      `${resolved}/index.mdx`,
      `${resolved}/index.md`,
    ];
    const matchedPath = candidates.find((c) => normalizedRepo.has(c));
    if (!matchedPath) {
      issues.push({
        code: 'broken-file',
        destination: dest,
        line: link.line,
        message: `Target file "${resolved}" not found in repository`,
      });
      continue;
    }

    if (
      anchor !== null &&
      (matchedPath.endsWith('.md') || matchedPath.endsWith('.mdx'))
    ) {
      const slugs = getHeadingSlugs(matchedPath);
      if (!slugs.has(anchor)) {
        issues.push({
          code: 'broken-anchor',
          destination: dest,
          line: link.line,
          message: `Heading anchor "#${anchor}" not found in ${matchedPath}`,
        });
      }
    }
  }

  return {
    checkedLinks,
    issues,
    ok: issues.length === 0,
  };
}

function shannonEntropy(str: string): number {
  if (str.length === 0) return 0;
  const freq = new Map<string, number>();
  for (const ch of str) {
    freq.set(ch, (freq.get(ch) ?? 0) + 1);
  }
  let entropy = 0;
  for (const count of freq.values()) {
    const p = count / str.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

const DEFAULT_SECRET_PLACEHOLDER_PATTERNS: readonly RegExp[] = [
  /^\$\{\{\s*secrets\.[A-Za-z0-9_]+\s*\}\}$/,
  /^\{\{[^}]+\}\}$/,
  /^(?:EXAMPLE|YOUR|DUMMY|FAKE|PLACEHOLDER|REDACTED|TEST)_[A-Z0-9_-]*$/i,
  /^<REDACTED>$/i,
];

const PURE_HEX_OR_UUID =
  /^(?:[0-9a-f]{32}|[0-9a-f]{40}|[0-9a-f]{64}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

const PREFIX_SECRET_RULES: ReadonlyArray<{
  pattern: RegExp;
  ruleId: SecretFinding['ruleId'];
}> = [
  {
    pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,255}\b/g,
    ruleId: 'github-pat',
  },
  {
    pattern: /\bgithub_pat_[A-Za-z0-9_]{22,255}\b/g,
    ruleId: 'github-pat',
  },
  {
    pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
    ruleId: 'aws-access-key',
  },
  {
    pattern: /\b(?:sk|rk)_live_[A-Za-z0-9]{16,128}\b/g,
    ruleId: 'stripe-live',
  },
  {
    pattern: /\bsk-(?:proj|ant)-[A-Za-z0-9_-]{20,200}\b/g,
    ruleId: 'openai-anthropic',
  },
  {
    pattern: /\bxox[baprs]-[0-9]{8,16}-[0-9]{8,16}-[A-Za-z0-9]{16,64}\b/g,
    ruleId: 'slack-token',
  },
  {
    pattern: /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/g,
    ruleId: 'private-key',
  },
  {
    pattern:
      /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{16,}\b/g,
    ruleId: 'jwt-bearer',
  },
];

const GENERIC_ASSIGNMENT_RE =
  /(?:^|[^A-Za-z0-9])(?:[A-Za-z0-9_-]*?(?:secret|token|password|passwd|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret|auth[_-]?token))["']?[ \t]*[:=][ \t]*["']?([A-Za-z0-9/+_=.-]{20,160})["']?/gi;

function maskSecretPreview(raw: string): string {
  if (raw.length <= 8) return '****';
  return `${raw.slice(0, 4)}...${raw.slice(-2)}`;
}

function classifyLineLocations(
  source: string,
  dialect: GitDialect
): Map<number, SecretFindingLocation> {
  const parsed = parseGitSourceDocument(source, { dialect });
  const map = new Map<number, SecretFindingLocation>();
  for (const unit of parsed.units) {
    if (unit.kind === 'frontmatter') {
      for (let l = unit.startLine; l <= unit.endLine; l += 1) {
        map.set(l, 'frontmatter');
      }
    } else if (unit.kind === 'html-comment') {
      for (let l = unit.startLine; l <= unit.endLine; l += 1) {
        map.set(l, 'comment');
      }
    } else if (unit.kind === 'mdx-esm' || unit.kind === 'mdx-jsx') {
      const unitLines = unit.raw.split(/\r?\n/);
      for (let i = 0; i < unitLines.length; i += 1) {
        const isComment =
          unitLines[i].includes('{/*') || unitLines[i].includes('<!--');
        map.set(unit.startLine + i, isComment ? 'comment' : 'mdx');
      }
    } else {
      const unitLines = unit.raw.split(/\r?\n/);
      let fence: { char: '`' | '~'; length: number } | null = null;
      for (let i = 0; i < unitLines.length; i += 1) {
        const line = unitLines[i];
        const lineNo = unit.startLine + i;
        if (fence) {
          map.set(lineNo, 'code');
          if (matchFenceClose(line.trimStart(), fence)) fence = null;
          continue;
        }
        const opened = matchFenceOpen(line.trimStart());
        if (opened) {
          fence = opened;
          map.set(lineNo, 'code');
          continue;
        }
        if (unit.editabilityReason === 'indented-code-block') {
          map.set(lineNo, 'code');
        } else if (line.includes('<!--') || line.includes('{/*')) {
          map.set(lineNo, 'comment');
        } else {
          map.set(lineNo, 'prose');
        }
      }
    }
  }
  return map;
}

function normalizeForEvasion(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g, '');
}

/**
 * Multi-pass deterministic secret scanner (raw, NFKC/zero-width normalized, plus bounded
 * base64/percent/hex decoded spans) returning only masked previews and SHA-256 digests.
 */
export function scanGitContentSecrets(
  content: string,
  options?: SecretScanOptions
): SecretScanResult {
  const dialect = options?.dialect ?? 'mdx';
  const maxDecodeDepth = Math.min(options?.maxDecodeDepth ?? 2, 2);
  const maxDecodeBytes = Math.min(options?.maxDecodeBytes ?? 65_536, 262_144);
  const allowlist = [
    ...DEFAULT_SECRET_PLACEHOLDER_PATTERNS,
    ...(options?.allowlistPatterns ?? []),
  ];

  const locations = classifyLineLocations(content, dialect);
  const findings: SecretFinding[] = [];
  const seenKeys = new Set<string>();
  let decodedBudget = maxDecodeBytes;

  const isAllowlisted = (candidate: string): boolean =>
    allowlist.some((re) => re.test(candidate));

  const record = (
    ruleId: SecretFinding['ruleId'],
    rawMatch: string,
    line: number,
    encoding: SecretFindingEncoding
  ): void => {
    if (isAllowlisted(rawMatch)) return;
    const digestSha256 = sha256HexSync(rawMatch);
    const dedupeKey = `${ruleId}:${line}:${digestSha256}`;
    if (seenKeys.has(dedupeKey)) return;
    seenKeys.add(dedupeKey);
    findings.push({
      digestSha256,
      encoding,
      line,
      location: locations.get(line) ?? 'prose',
      maskedPreview: maskSecretPreview(rawMatch),
      ruleId,
    });
  };

  const scanTextAtLine = (
    text: string,
    line: number,
    encoding: SecretFindingEncoding,
    depth: number
  ): void => {
    for (const rule of PREFIX_SECRET_RULES) {
      rule.pattern.lastIndex = 0;
      let match = rule.pattern.exec(text);
      while (match) {
        record(rule.ruleId, match[0], line, encoding);
        match = rule.pattern.exec(text);
      }
    }

    GENERIC_ASSIGNMENT_RE.lastIndex = 0;
    let generic = GENERIC_ASSIGNMENT_RE.exec(text);
    while (generic) {
      const candidate = generic[1];
      if (
        !PURE_HEX_OR_UUID.test(candidate) &&
        !candidate.startsWith('http') &&
        !candidate.startsWith('sha256-') &&
        !candidate.startsWith('sha384-') &&
        !candidate.startsWith('sha512-') &&
        shannonEntropy(candidate) >= 4
      ) {
        record('generic-high-entropy-secret', candidate, line, encoding);
      }
      generic = GENERIC_ASSIGNMENT_RE.exec(text);
    }

    if (depth >= maxDecodeDepth || decodedBudget <= 0) return;

    // 1. Percent-encoded spans (decode each valid %XX run independently so stray '%' never skips the line)
    if (text.includes('%')) {
      const decoded = text.replace(/(?:%[0-9a-fA-F]{2})+/g, (seq) => {
        try {
          return decodeURIComponent(seq);
        } catch {
          return seq;
        }
      });
      if (decoded !== text && decoded.length <= decodedBudget) {
        decodedBudget -= decoded.length;
        scanTextAtLine(decoded, line, 'percent', depth + 1);
      }
    }

    // 2. Base64 & Base64URL tokens (padded or unpadded, >= 20 chars up to 4096 chars for encoded PEM blocks)
    for (const m of text.matchAll(
      /(?:^|[^A-Za-z0-9+/_-])([A-Za-z0-9+/_-]{20,4096}={0,2})(?=$|[^A-Za-z0-9+/_=-])/g
    )) {
      const rawToken = m[1];
      if (PURE_HEX_OR_UUID.test(rawToken)) continue;
      const unpadded = rawToken.replace(/=+$/, '');
      const rem = unpadded.length % 4;
      if (rem === 1) continue;
      const standardB64 =
        unpadded.replace(/-/g, '+').replace(/_/g, '/') +
        (rem === 2 ? '==' : rem === 3 ? '=' : '');
      if (standardB64.length > decodedBudget) continue;
      try {
        const bytes = decodeBase64ToBytes(standardB64);
        const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        if (/^[\t\n\r\u0020-\u007E]+$/.test(decoded)) {
          decodedBudget -= decoded.length;
          scanTextAtLine(decoded, line, 'base64', depth + 1);
        }
      } catch {
        // Not valid UTF-8 base64
      }
    }

    // 3. Even-length hex strings (>= 32 hex chars, e.g., hex-encoded token)
    for (const m of text.matchAll(/\b([0-9a-fA-F]{32,256})\b/g)) {
      const hex = m[1];
      if (hex.length % 2 !== 0 || hex.length / 2 > decodedBudget) continue;
      const bytes = new Uint8Array(hex.length / 2);
      for (let k = 0; k < bytes.length; k += 1) {
        bytes[k] = Number.parseInt(hex.slice(k * 2, k * 2 + 2), 16);
      }
      try {
        const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        if (/^[\t\n\r\u0020-\u007E]+$/.test(decoded)) {
          decodedBudget -= decoded.length;
          scanTextAtLine(decoded, line, 'hex', depth + 1);
        }
      } catch {
        // Random commit/SHA digest — ignore
      }
    }
  };

  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const lineNo = i + 1;
    const rawLine = lines[i];
    scanTextAtLine(rawLine, lineNo, 'raw', 0);
    const normalized = normalizeForEvasion(rawLine);
    if (normalized !== rawLine) {
      scanTextAtLine(normalized, lineNo, 'normalized', 0);
    }
  }

  return {
    findings,
    ok: findings.length === 0,
  };
}

/**
 * Extracts heading-scoped sections from a parsed `GitSourceDocument` for source-space redaction checks.
 */
export function extractMarkdownSections(
  parsed: GitSourceDocument
): readonly MarkdownSectionSlice[] {
  const sections: MarkdownSectionSlice[] = [];
  const usedSlugs = new Set<string>();

  for (let i = 0; i < parsed.units.length; i += 1) {
    const u = parsed.units[i];
    if (u.headingLevel === undefined || u.headingText === undefined) continue;
    const unitIds: string[] = [u.id];
    const rawParts: string[] = [u.raw];
    let { endLine } = u;
    let j = i + 1;
    while (j < parsed.units.length) {
      const next = parsed.units[j];
      if (
        next.headingLevel !== undefined &&
        next.headingLevel <= u.headingLevel
      ) {
        break;
      }
      unitIds.push(next.id);
      rawParts.push(next.raw);
      ({ endLine } = next);
      j += 1;
    }
    sections.push({
      endLine,
      headingLevel: u.headingLevel,
      headingText: u.headingText,
      raw: rawParts.join('\n\n'),
      slug: githubSlug(u.headingText, usedSlugs),
      startLine: u.startLine,
      unitIds,
    });
  }
  return sections;
}

const DEFAULT_RESTRICTED_HEADINGS: readonly RegExp[] = [
  /\[(?:RESTRICTED|INTERNAL|CONFIDENTIAL|PRIVATE)\]/i,
];

const INTERNAL_MARKERS: readonly RegExp[] = [
  /<!--[\s\S]*?\bplate:internal\b[\s\S]*?-->/gi,
  /<InternalOnly\b/g,
];

function lineNumberAtIndex(source: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < source.length; i += 1) {
    if (source[i] === '\n') line += 1;
  }
  return line;
}

/**
 * Evaluates source-space redaction & public-visibility rules directly on `.md`/`.mdx` bytes.
 */
export function detectSourceRedactionViolations(
  source: string,
  policy: SourceRedactionPolicy,
  options?: ParseGitSourceOptions
): readonly SourceRedactionViolation[] {
  const violations: SourceRedactionViolation[] = [];
  const parsed = parseGitSourceDocument(source, options);

  if (policy.publicTarget) {
    const vis = inspectFrontmatterVisibility(source, options);
    if (vis.isAmbiguous) {
      violations.push({
        code: 'ambiguous-visibility',
        detail:
          'Ambiguous, duplicate, or multiline frontmatter visibility cannot publish to a public target',
        line: parsed.frontmatter?.startLine ?? 1,
      });
    } else if (vis.hasVisibilityKey && !vis.resolvedPublic) {
      violations.push({
        code: 'internal-visibility',
        detail: `Frontmatter visibility "${vis.resolvedValue ?? 'unknown'}" is not allowed on a public target`,
        line: parsed.frontmatter?.startLine ?? 1,
      });
    } else if (
      !vis.hasVisibilityKey &&
      policy.requireExplicitPublicVisibility
    ) {
      violations.push({
        code: 'internal-visibility',
        detail:
          'Public target requires explicit frontmatter "visibility: public"',
        line: 1,
      });
    }

    // Raw internal markers (whole-document scan so multiline `<!--\nplate:internal\n-->` cannot evade)
    for (const marker of INTERNAL_MARKERS) {
      marker.lastIndex = 0;
      let match = marker.exec(source);
      while (match) {
        violations.push({
          code: 'internal-marker',
          detail: 'Internal-only marker cannot appear in public Git export',
          line: lineNumberAtIndex(source, match.index),
        });
        match = marker.exec(source);
      }
    }
  }

  // Heading-based section predicates & restricted heading patterns (default restricted patterns apply to public targets; explicit patterns/predicates always apply)
  const headingPatterns =
    policy.restrictedHeadingPatterns ??
    (policy.publicTarget ? DEFAULT_RESTRICTED_HEADINGS : []);
  const sections = extractMarkdownSections(parsed);
  for (const section of sections) {
    const patternBlocked = headingPatterns.some((re) =>
      re.test(section.headingText)
    );
    const predicateBlocked =
      policy.canReadSection !== undefined && !policy.canReadSection(section);
    if (patternBlocked || predicateBlocked) {
      violations.push({
        code: 'restricted-section',
        detail: `Restricted section "${section.headingText}" cannot be exported`,
        line: section.startLine,
      });
    }
  }

  return violations;
}

/**
 * GitBook-style 3-way unit conflict detector using LCS alignment over `rawDigest`
 * plus key-level 3-way merge on frontmatter units.
 */
export function detectGitSyncConflicts(
  baseSource: string,
  localSource: string,
  remoteSource: string,
  options?: ParseGitSourceOptions
): GitSyncConflictReport {
  if (localSource === remoteSource) {
    const parsed = parseGitSourceDocument(localSource, options);
    return {
      autoMergedContent: localSource,
      autoMergedUnits: parsed.units.length,
      conflicts: [],
      hasConflicts: false,
    };
  }
  if (localSource === baseSource) {
    const parsed = parseGitSourceDocument(remoteSource, options);
    return {
      autoMergedContent: remoteSource,
      autoMergedUnits: parsed.units.length,
      conflicts: [],
      hasConflicts: false,
    };
  }
  if (remoteSource === baseSource) {
    const parsed = parseGitSourceDocument(localSource, options);
    return {
      autoMergedContent: localSource,
      autoMergedUnits: parsed.units.length,
      conflicts: [],
      hasConflicts: false,
    };
  }

  const base = parseGitSourceDocument(baseSource, options);
  const local = parseGitSourceDocument(localSource, options);
  const remote = parseGitSourceDocument(remoteSource, options);

  const MAX_CONFLICT_LCS_CELLS = 1_000_000;
  const lcsMap = (
    from: readonly GitSourceUnit[],
    to: readonly GitSourceUnit[]
  ): Map<number, number> => {
    const m = from.length;
    const n = to.length;
    const matched = new Map<number, number>();
    let prefix = 0;
    while (
      prefix < m &&
      prefix < n &&
      from[prefix].rawDigest === to[prefix].rawDigest
    ) {
      matched.set(prefix, prefix);
      prefix += 1;
    }
    let suffix = 0;
    while (
      suffix < m - prefix &&
      suffix < n - prefix &&
      from[m - 1 - suffix].rawDigest === to[n - 1 - suffix].rawDigest
    ) {
      matched.set(m - 1 - suffix, n - 1 - suffix);
      suffix += 1;
    }
    const midM = m - prefix - suffix;
    const midN = n - prefix - suffix;
    if (midM <= 0 || midN <= 0) return matched;
    if (midM * midN > MAX_CONFLICT_LCS_CELLS) {
      // Bounded linear fallback when unit counts exceed LCS memory cap
      let cursor = prefix;
      for (let i = prefix; i < m - suffix; i += 1) {
        for (let j = cursor; j < n - suffix; j += 1) {
          if (from[i].rawDigest === to[j].rawDigest) {
            matched.set(i, j);
            cursor = j + 1;
            break;
          }
        }
      }
      return matched;
    }
    const dp = new Int32Array((midM + 1) * (midN + 1));
    const w = midN + 1;
    for (let i = midM - 1; i >= 0; i -= 1) {
      for (let j = midN - 1; j >= 0; j -= 1) {
        if (from[prefix + i].rawDigest === to[prefix + j].rawDigest) {
          dp[i * w + j] = dp[(i + 1) * w + (j + 1)] + 1;
        } else {
          dp[i * w + j] = Math.max(dp[(i + 1) * w + j], dp[i * w + (j + 1)]);
        }
      }
    }
    let i = 0;
    let j = 0;
    while (i < midM && j < midN) {
      if (from[prefix + i].rawDigest === to[prefix + j].rawDigest) {
        matched.set(prefix + i, prefix + j);
        i += 1;
        j += 1;
      } else if (dp[(i + 1) * w + j] >= dp[i * w + (j + 1)]) {
        i += 1;
      } else {
        j += 1;
      }
    }
    return matched;
  };

  const baseToLocal = lcsMap(base.units, local.units);
  const baseToRemote = lcsMap(base.units, remote.units);

  const conflicts: GitSyncUnitConflict[] = [];
  const mergedChunks: string[] = [];
  if (base.leadingPrefix) {
    mergedChunks.push(base.leadingPrefix);
  }
  let autoMergedUnits = 0;

  let localCursor = 0;
  let remoteCursor = 0;

  const pushMergedUnit = (raw: string, sep: string) => {
    if (mergedChunks.length > 0) {
      const prev = mergedChunks.at(-1) ?? '';
      if (!prev.endsWith('\n\n') && !prev.endsWith('\r\n\r\n')) {
        if (prev.endsWith('\r\n') || prev.endsWith('\n')) {
          mergedChunks.push(base.eol);
        } else if (prev.length > 0) {
          mergedChunks.push(`${base.eol}${base.eol}`);
        }
      }
    }
    mergedChunks.push(raw + sep);
  };

  const parseScalarTyped = (
    f: GitFrontmatterField
  ): boolean | number | string => {
    if (f.quoteStyle !== 'none') return f.value;
    const raw = f.rawValue.trim();
    if (YAML_BOOL_RE.test(raw)) return raw.toLowerCase() === 'true';
    if (YAML_NUMBER_RE.test(raw)) {
      const num = Number(raw);
      if (Number.isFinite(num)) return num;
    }
    return f.value;
  };

  const mergeFrontmatter3Way = (
    bFm: GitFrontmatterBlock,
    lFm: GitFrontmatterBlock,
    rFm: GitFrontmatterBlock
  ): string | null => {
    const bFields = new Map(parseFrontmatterFields(bFm).map((f) => [f.key, f]));
    const lFields = new Map(parseFrontmatterFields(lFm).map((f) => [f.key, f]));
    const rFields = new Map(parseFrontmatterFields(rFm).map((f) => [f.key, f]));
    const allKeys = new Set([
      ...bFields.keys(),
      ...lFields.keys(),
      ...rFields.keys(),
    ]);

    const localSet: Record<string, boolean | number | string> = {};
    const localRemove: string[] = [];
    const remoteSet: Record<string, boolean | number | string> = {};
    const remoteRemove: string[] = [];
    const combinedSet: Record<string, boolean | number | string> = {};
    const combinedRemove: string[] = [];

    for (const key of allKeys) {
      const bf = bFields.get(key);
      const lf = lFields.get(key);
      const rf = rFields.get(key);
      const lChanged = (lf?.rawValue ?? null) !== (bf?.rawValue ?? null);
      const rChanged = (rf?.rawValue ?? null) !== (bf?.rawValue ?? null);
      if (
        lChanged &&
        rChanged &&
        (lf?.rawValue ?? null) !== (rf?.rawValue ?? null)
      ) {
        return null;
      }
      if (lChanged) {
        if (!lf) {
          localRemove.push(key);
          combinedRemove.push(key);
        } else if (!lf.editable) return null;
        else {
          const val = parseScalarTyped(lf);
          localSet[key] = val;
          combinedSet[key] = val;
        }
      }
      if (rChanged) {
        if (!rf) {
          remoteRemove.push(key);
          if (!combinedRemove.includes(key)) combinedRemove.push(key);
        } else if (!rf.editable) return null;
        else {
          const val = parseScalarTyped(rf);
          remoteSet[key] = val;
          combinedSet[key] = val;
        }
      }
    }

    // Verify neither side made unmodeled comment/whitespace/ordering edits that field-patching from base would discard
    const lCheck = patchFrontmatterRaw(bFm, {
      remove: localRemove,
      set: localSet,
    });
    const rCheck = patchFrontmatterRaw(bFm, {
      remove: remoteRemove,
      set: remoteSet,
    });
    const lHasRawOnlyEdits = !lCheck.ok || lCheck.raw !== lFm.raw;
    const rHasRawOnlyEdits = !rCheck.ok || rCheck.raw !== rFm.raw;
    if (lHasRawOnlyEdits && rHasRawOnlyEdits) {
      return null;
    }
    if (rHasRawOnlyEdits) {
      const appliedLocalOnRemote = patchFrontmatterRaw(rFm, {
        remove: localRemove,
        set: localSet,
      });
      return appliedLocalOnRemote.ok ? appliedLocalOnRemote.raw : null;
    }
    if (lHasRawOnlyEdits) {
      const appliedRemoteOnLocal = patchFrontmatterRaw(lFm, {
        remove: remoteRemove,
        set: remoteSet,
      });
      return appliedRemoteOnLocal.ok ? appliedRemoteOnLocal.raw : null;
    }

    const patched = patchFrontmatterRaw(bFm, {
      remove: combinedRemove,
      set: combinedSet,
    });
    return patched.ok ? patched.raw : null;
  };

  for (let bIdx = 0; bIdx < base.units.length; bIdx += 1) {
    const bUnit = base.units[bIdx];
    const lExact = baseToLocal.get(bIdx);
    const rExact = baseToRemote.get(bIdx);

    // Emit any pure insertions that occurred in THIS slot (between prior cursor and this anchor)
    const slotLocalStart = localCursor;
    if (lExact !== undefined) {
      while (localCursor < lExact) {
        const ins = local.units[localCursor];
        pushMergedUnit(ins.raw, ins.separatorAfter);
        autoMergedUnits += 1;
        localCursor += 1;
      }
    }
    if (rExact !== undefined) {
      while (remoteCursor < rExact) {
        const ins = remote.units[remoteCursor];
        // Dedupe only against insertions in THIS slot (slotLocalStart..lExact), never earlier doc occurrences
        const already =
          lExact !== undefined &&
          local.units
            .slice(slotLocalStart, lExact)
            .some((u) => u.rawDigest === ins.rawDigest);
        if (!already) {
          pushMergedUnit(ins.raw, ins.separatorAfter);
          autoMergedUnits += 1;
        }
        remoteCursor += 1;
      }
    }

    if (lExact !== undefined && rExact !== undefined) {
      const lSep = local.units[lExact]?.separatorAfter ?? bUnit.separatorAfter;
      const rSep = remote.units[rExact]?.separatorAfter ?? bUnit.separatorAfter;
      const mergedSep =
        lSep !== bUnit.separatorAfter && rSep === bUnit.separatorAfter
          ? lSep
          : rSep !== bUnit.separatorAfter && lSep === bUnit.separatorAfter
            ? rSep
            : bUnit.separatorAfter;
      pushMergedUnit(bUnit.raw, mergedSep);
      autoMergedUnits += 1;
      localCursor = lExact + 1;
      remoteCursor = rExact + 1;
      continue;
    }

    // Check next matched anchor to find modified span on local/remote
    const nextLocalAnchor = (() => {
      for (let k = bIdx + 1; k < base.units.length; k += 1) {
        const mapped = baseToLocal.get(k);
        if (mapped !== undefined) return mapped;
      }
      return local.units.length;
    })();
    const nextRemoteAnchor = (() => {
      for (let k = bIdx + 1; k < base.units.length; k += 1) {
        const mapped = baseToRemote.get(k);
        if (mapped !== undefined) return mapped;
      }
      return remote.units.length;
    })();

    const lCand =
      lExact === undefined && localCursor < nextLocalAnchor
        ? local.units[localCursor]
        : undefined;
    const rCand =
      rExact === undefined && remoteCursor < nextRemoteAnchor
        ? remote.units[remoteCursor]
        : undefined;

    if (lExact !== undefined && rExact === undefined) {
      // Only remote modified or deleted
      if (rCand) {
        pushMergedUnit(rCand.raw, rCand.separatorAfter);
        remoteCursor += 1;
      }
      localCursor = lExact + 1;
      autoMergedUnits += 1;
      continue;
    }

    if (rExact !== undefined && lExact === undefined) {
      // Only local modified or deleted
      if (lCand) {
        pushMergedUnit(lCand.raw, lCand.separatorAfter);
        localCursor += 1;
      }
      remoteCursor = rExact + 1;
      autoMergedUnits += 1;
      continue;
    }

    // Both sides deleted this unit identically -> clean auto-merge (no conflict)
    if (!lCand && !rCand) {
      autoMergedUnits += 1;
      continue;
    }

    // Both sides changed this unit identically
    if (lCand && rCand && lCand.raw === rCand.raw) {
      pushMergedUnit(lCand.raw, lCand.separatorAfter);
      localCursor += 1;
      remoteCursor += 1;
      autoMergedUnits += 1;
      continue;
    }

    if (
      bUnit.kind === 'frontmatter' &&
      base.frontmatter &&
      local.frontmatter &&
      remote.frontmatter
    ) {
      const mergedFm = mergeFrontmatter3Way(
        base.frontmatter,
        local.frontmatter,
        remote.frontmatter
      );
      if (mergedFm !== null) {
        pushMergedUnit(mergedFm, bUnit.separatorAfter);
        localCursor += 1;
        remoteCursor += 1;
        autoMergedUnits += 1;
        continue;
      }
      conflicts.push({
        baseRaw: bUnit.raw,
        kind: 'frontmatter',
        localRaw: lCand?.raw ?? null,
        reason: 'frontmatter-key-conflict',
        remoteRaw: rCand?.raw ?? null,
        sectionPath: bUnit.sectionPath,
        unitId: bUnit.id,
      });
      if (lCand) localCursor += 1;
      if (rCand) remoteCursor += 1;
      continue;
    }

    conflicts.push({
      baseRaw: bUnit.raw,
      kind: bUnit.kind,
      localRaw: lCand?.raw ?? null,
      reason: lCand && rCand ? 'both-modified' : 'modify-delete',
      remoteRaw: rCand?.raw ?? null,
      sectionPath: bUnit.sectionPath,
      unitId: bUnit.id,
    });
    if (lCand) localCursor += 1;
    if (rCand) remoteCursor += 1;
  }

  // Trailing insertions (deduplicating identical trailing insertions across both sides)
  const trailingLocalStart = localCursor;
  while (localCursor < local.units.length) {
    const ins = local.units[localCursor];
    pushMergedUnit(ins.raw, ins.separatorAfter);
    autoMergedUnits += 1;
    localCursor += 1;
  }
  while (remoteCursor < remote.units.length) {
    const ins = remote.units[remoteCursor];
    const already = local.units
      .slice(trailingLocalStart)
      .some((u) => u.rawDigest === ins.rawDigest);
    if (!already) {
      pushMergedUnit(ins.raw, ins.separatorAfter);
      autoMergedUnits += 1;
    }
    remoteCursor += 1;
  }

  // Trim orphaned trailing blank-line separator when tail units were deleted cleanly
  if (conflicts.length === 0 && mergedChunks.length >= 1) {
    const lastIdx = mergedChunks.length - 1;
    const lastChunk = mergedChunks[lastIdx] ?? '';
    const doubleEol = `${base.eol}${base.eol}`;
    if (lastChunk.endsWith(doubleEol)) {
      let trimmed = lastChunk;
      while (trimmed.endsWith(base.eol)) {
        trimmed = trimmed.slice(0, -base.eol.length);
      }
      mergedChunks[lastIdx] = base.trailingNewline
        ? `${trimmed}${base.eol}`
        : trimmed;
    }
  }

  const autoMergedContent =
    conflicts.length === 0
      ? (base.bom ? '\uFEFF' : '') + mergedChunks.join('')
      : null;

  return {
    autoMergedContent,
    autoMergedUnits,
    conflicts,
    hasConflicts: conflicts.length > 0,
  };
}
