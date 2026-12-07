// Pure zero-import Web-Standard Git/MDX sync engine shared verbatim across MIT, Pro, and Business.
/** Allowed git dialect values ('md' | 'mdx') in the GitSync markdown span, conflict, and vault sync engine. */
export type GitDialect = 'md' | 'mdx';

/** Allowed git source unit kind values ('frontmatter' | 'html-comment' | 'markdown' | 'mdx-esm' | 'mdx-jsx' (6 variants)) in the GitSync markdown span, conflict, and vault sync engine. */
export type GitSourceUnitKind =
  | 'frontmatter'
  | 'html-comment'
  | 'markdown'
  | 'mdx-esm'
  | 'mdx-jsx'
  | 'reference-defs';

/** Structured git markdown conventions contract in the GitSync markdown span, conflict, and vault sync engine. */
export type GitMarkdownConventions = Readonly<{
  bulletChar: '*' | '+' | '-';
  emphasisChar: '*' | '_';
  eol: '\n' | '\r\n';
  fenceChar: '`' | '~';
  ruleChar: '*' | '-' | '_';
  strongChar: '*' | '_';
}>;

/** Allowed git frontmatter format values ('toml' | 'yaml') in the GitSync markdown span, conflict, and vault sync engine. */
export type GitFrontmatterFormat = 'toml' | 'yaml';

/** Structured git frontmatter block contract in the GitSync markdown span, conflict, and vault sync engine. */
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

/** Structured git source unit contract in the GitSync markdown span, conflict, and vault sync engine. */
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

/** Structured git source diagnostic contract in the GitSync markdown span, conflict, and vault sync engine. */
export type GitSourceDiagnostic = Readonly<{
  code:
    | 'unbalanced-html-comment'
    | 'unbalanced-mdx-esm'
    | 'unbalanced-mdx-jsx'
    | 'unclosed-fence';
  line: number;
  message: string;
}>;

/** Structured git source document contract in the GitSync markdown span, conflict, and vault sync engine. */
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

/** Structured parse git source options contract in the GitSync markdown span, conflict, and vault sync engine. */
export type ParseGitSourceOptions = Readonly<{
  dialect?: GitDialect;
  filePath?: string;
}>;

/** Structured git frontmatter field contract in the GitSync markdown span, conflict, and vault sync engine. */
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

/** Structured git frontmatter patch contract in the GitSync markdown span, conflict, and vault sync engine. */
export type GitFrontmatterPatch = Readonly<{
  remove?: readonly string[];
  set?: Readonly<Record<string, boolean | number | string>>;
}>;

/** Union of 2 git frontmatter patch result shapes in the GitSync markdown span, conflict, and vault sync engine. */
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

/** Structured frontmatter visibility inspection contract in the GitSync markdown span, conflict, and vault sync engine. */
export type FrontmatterVisibilityInspection = Readonly<{
  hasVisibilityKey: boolean;
  isAmbiguous: boolean;
  rawValues: readonly string[];
  resolvedPublic: boolean;
  resolvedValue: string | null;
}>;

/** Structured rfc checklist item contract in the GitSync markdown span, conflict, and vault sync engine. */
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

/** Structured rfc readiness summary contract in the GitSync markdown span, conflict, and vault sync engine. */
export type RfcReadinessSummary = Readonly<{
  checked: number;
  completionPercent: number;
  open: number;
  ready: boolean;
  total: number;
}>;

/** Structured git checklist toggle contract in the GitSync markdown span, conflict, and vault sync engine. */
export type GitChecklistToggle = Readonly<{
  checked: boolean;
  expectedChecked?: boolean;
  expectedText?: string;
  id: string;
}>;

/** Union of 4 git source patch op shapes in the GitSync markdown span, conflict, and vault sync engine. */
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

/** Structured git source patch contract in the GitSync markdown span, conflict, and vault sync engine. */
export type GitSourcePatch = Readonly<{
  allowOpaqueEdits?: boolean;
  checklistToggles?: readonly GitChecklistToggle[];
  expectedBaseSha256?: string;
  filePath?: string;
  frontmatterPatch?: GitFrontmatterPatch;
  operations?: readonly GitSourcePatchOp[];
}>;

/** Structured git unified diff hunk contract in the GitSync markdown span, conflict, and vault sync engine. */
export type GitUnifiedDiffHunk = Readonly<{
  header: string;
  lines: readonly string[];
  newCount: number;
  newStart: number;
  oldCount: number;
  oldStart: number;
}>;

/** Structured git unified diff contract in the GitSync markdown span, conflict, and vault sync engine. */
export type GitUnifiedDiff = Readonly<{
  addedLines: number;
  bulkChangeWarning: boolean;
  changedChars: number;
  hunks: readonly GitUnifiedDiffHunk[];
  removedLines: number;
  text: string;
}>;

/** Structured unified diff options contract in the GitSync markdown span, conflict, and vault sync engine. */
export type UnifiedDiffOptions = Readonly<{
  bulkChangeCharThreshold?: number;
  contextLines?: number;
  filePath?: string;
  maxLcsCells?: number;
}>;

/** Union of 2 git source patch result shapes in the GitSync markdown span, conflict, and vault sync engine. */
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

/** Structured extracted heading contract in the GitSync markdown span, conflict, and vault sync engine. */
export type ExtractedHeading = Readonly<{
  level: number;
  line: number;
  slug: string;
  text: string;
}>;

/** Structured extracted link contract in the GitSync markdown span, conflict, and vault sync engine. */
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

/** Structured extracted links and headings contract in the GitSync markdown span, conflict, and vault sync engine. */
export type ExtractedLinksAndHeadings = Readonly<{
  headings: readonly ExtractedHeading[];
  links: readonly ExtractedLink[];
}>;

/** Allowed repo link issue code values ('broken-anchor' | 'broken-file' | 'extension-leak' | 'path-traversal' | 'unsafe-scheme') in the GitSync markdown span, conflict, and vault sync engine. */
export type RepoLinkIssueCode =
  | 'broken-anchor'
  | 'broken-file'
  | 'extension-leak'
  | 'path-traversal'
  | 'unsafe-scheme';

/** Structured repo link issue contract in the GitSync markdown span, conflict, and vault sync engine. */
export type RepoLinkIssue = Readonly<{
  code: RepoLinkIssueCode;
  destination: string;
  line: number;
  message: string;
}>;

/** Structured validate repo links input contract in the GitSync markdown span, conflict, and vault sync engine. */
export type ValidateRepoLinksInput = Readonly<{
  content: string;
  dialect?: GitDialect;
  filePath: string;
  forbidExtensionLinks?: boolean;
  repoFiles: Readonly<Record<string, string>>;
}>;

/** Structured repo link validation result contract in the GitSync markdown span, conflict, and vault sync engine. */
export type RepoLinkValidationResult = Readonly<{
  checkedLinks: number;
  issues: readonly RepoLinkIssue[];
  ok: boolean;
}>;

/** Allowed secret finding location values ('code' | 'comment' | 'frontmatter' | 'mdx' | 'prose') in the GitSync markdown span, conflict, and vault sync engine. */
export type SecretFindingLocation =
  | 'code'
  | 'comment'
  | 'frontmatter'
  | 'mdx'
  | 'prose';

/** Allowed secret finding encoding values ('base64' | 'hex' | 'normalized' | 'percent' | 'raw') in the GitSync markdown span, conflict, and vault sync engine. */
export type SecretFindingEncoding =
  | 'base64'
  | 'hex'
  | 'normalized'
  | 'percent'
  | 'raw';

/** Structured secret finding contract in the GitSync markdown span, conflict, and vault sync engine. */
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

/** Structured secret scan options contract in the GitSync markdown span, conflict, and vault sync engine. */
export type SecretScanOptions = Readonly<{
  allowlistPatterns?: readonly RegExp[];
  dialect?: GitDialect;
  maxDecodeBytes?: number;
  maxDecodeDepth?: number;
}>;

/** Structured secret scan result contract in the GitSync markdown span, conflict, and vault sync engine. */
export type SecretScanResult = Readonly<{
  findings: readonly SecretFinding[];
  ok: boolean;
}>;

/** Structured markdown section slice contract in the GitSync markdown span, conflict, and vault sync engine. */
export type MarkdownSectionSlice = Readonly<{
  headingLevel: number;
  headingText: string;
  slug: string;
  startLine: number;
  endLine: number;
  unitIds: readonly string[];
  raw: string;
}>;

/** Structured source redaction violation contract in the GitSync markdown span, conflict, and vault sync engine. */
export type SourceRedactionViolation = Readonly<{
  code:
    | 'ambiguous-visibility'
    | 'internal-marker'
    | 'internal-visibility'
    | 'restricted-section';
  detail: string;
  line: number;
}>;

/** Structured source redaction policy contract in the GitSync markdown span, conflict, and vault sync engine. */
export type SourceRedactionPolicy = Readonly<{
  canReadSection?: (section: MarkdownSectionSlice) => boolean;
  publicTarget: boolean;
  requireExplicitPublicVisibility?: boolean;
  restrictedHeadingPatterns?: readonly RegExp[];
}>;

/** Structured git sync unit conflict contract in the GitSync markdown span, conflict, and vault sync engine. */
export type GitSyncUnitConflict = Readonly<{
  baseRaw: string | null;
  kind: GitSourceUnitKind;
  localRaw: string | null;
  reason: 'both-modified' | 'frontmatter-key-conflict' | 'modify-delete';
  remoteRaw: string | null;
  sectionPath: readonly string[];
  unitId: string;
}>;

/** Structured git sync conflict report contract in the GitSync markdown span, conflict, and vault sync engine. */
export type GitSyncConflictReport = Readonly<{
  autoMergedContent: string | null;
  autoMergedUnits: number;
  conflicts: readonly GitSyncUnitConflict[];
  hasConflicts: boolean;
}>;

export const PROTOTYPE_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

export const HTML_VOID_TAGS = new Set([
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

const BASE64_CHARS =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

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

/** Evaluates decode base64 to bytes in the GitSync markdown span, conflict, and vault sync engine. */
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

export type SplitLine = Readonly<{
  eol: string;
  lineNumber: number;
  startOffset: number;
  text: string;
}>;

export function splitLinesPreservingOffsets(text: string): SplitLine[] {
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

export function inferDialect(options?: ParseGitSourceOptions): GitDialect {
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

export function parseLeadingFrontmatter(lines: readonly SplitLine[]): {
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

export function matchFenceOpen(
  line: string
): { char: '`' | '~'; length: number } | null {
  const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
  if (!match) return null;
  const fence = match[1];
  const rest = match[2] ?? '';
  if (fence.startsWith('`') && rest.includes('`')) return null;
  return { char: fence[0] as '`' | '~', length: fence.length };
}

export function matchFenceClose(
  line: string,
  fence: { char: '`' | '~'; length: number }
): boolean {
  const match = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
  if (!match) return false;
  const run = match[1];
  return run.startsWith(fence.char) && run.length >= fence.length;
}

export function isMdxEsmStart(line: string): boolean {
  if (/^(?: {4}|\t)/.test(line)) return false;
  return (
    /^import\s+(?:type\s+)?(?:['"`*{(]|[A-Za-z_$][\w$]*)/.test(line) ||
    /^export\s+(?:default\b|const\b|let\b|var\b|function\b|async\s+function\b|class\b|type\b|interface\b|\*|\{)/.test(
      line
    )
  );
}
