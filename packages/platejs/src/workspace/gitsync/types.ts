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
