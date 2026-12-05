/**
 * Pure zero-import engine for Format & Style Transfer (`Match doc format` /
 * `Match writing style`), Org Building Blocks, and inline Dropdown status chips.
 *
 * Strictly zero runtime imports (`ES2023+DOM`, `"types": []`, zero locale/ICU
 * APIs) so this file stays SHA-256 byte-identical across MIT
 * (`apps/www/src/registry/lib/`), Pro (`api/pro/registry/format-blocks/`),
 * Business (`business/src/registry/security-kernel/`), and template mirrors
 * (`private-apps/{agent,paper}`).
 */

export const FORMAT_BLOCKS_ENGINE_VERSION = '1' as const;
export const DROPDOWN_CHIP_TYPE = 'dropdownChip' as const;
export const MAX_DROPDOWN_OPTIONS = 24;
export const MAX_BUILDING_BLOCK_NODES = 120;
export const MAX_BUILDING_BLOCK_DEPTH = 8;
export const MAX_BUILDING_BLOCK_BYTES = 65_536;
export const MAX_STYLE_BLUEPRINT_SLOTS = 32;
export const MIN_EXEMPLAR_CANARY_LENGTH = 6;
export const FORMAT_TRANSFER_DEFAULT_AUTHOR_ID =
  'agent:format-transfer' as const;

export type DropdownChipTone =
  | 'amber'
  | 'blue'
  | 'green'
  | 'pink'
  | 'purple'
  | 'red'
  | 'slate'
  | 'teal';

export type BuildingBlockScope = 'org' | 'personal';
export type BuildingBlockStatus = 'approved' | 'deprecated' | 'draft';
export type FormatComposerDockMode = 'bottom-bar' | 'side-panel';
export type FormatTransferMode = 'match-format' | 'match-style';
export type StyleVoiceRegister =
  | 'concise'
  | 'executive'
  | 'narrative'
  | 'technical';
export type StyleTensePreference = 'active' | 'neutral';
export type StyleCalloutTone = 'info' | 'neutral' | 'success' | 'warning';

export interface DropdownOption {
  readonly label: string;
  readonly tone: DropdownChipTone;
  readonly value: string;
}

/**
 * Preset-bound chips store ONLY `{ presetId, selectedValue }` (zero `locked`
 * key so `BaseLockPlugin` never blocks status switches, and zero duplicated
 * client-writable option lists). Ad-hoc chips carry explicit `options`.
 */
export type DropdownChipNodeData =
  | Readonly<{
      presetId: string;
      selectedValue: string;
    }>
  | Readonly<{
      label?: string;
      options: readonly DropdownOption[];
      selectedValue: string;
    }>;

export type DropdownPreset = Readonly<
  {
    readonly approvedAtMs?: number;
    readonly approvedBy?: string;
    readonly authorId: string;
    readonly contentDigestSha256: string;
    readonly contributorIds: readonly string[];
    readonly defaultValue: string;
    readonly description?: string;
    readonly label: string;
    readonly options: readonly DropdownOption[];
    readonly presetId: string;
    readonly revision: number;
    readonly status: BuildingBlockStatus;
    readonly updatedAtMs: number;
    readonly updatedBy: string;
  } & (
    | { readonly allowCustomValues: false; readonly locked: true }
    | { readonly allowCustomValues: boolean; readonly locked: false }
  ) &
    (
      | {
          readonly scope: 'org';
          readonly spaceId?: string;
          readonly tenantId: string;
        }
      | {
          readonly scope: 'personal';
          readonly spaceId?: string;
          readonly tenantId?: string;
        }
    )
>;

export type BuildingBlockDefinition = Readonly<
  {
    readonly approvedAtMs?: number;
    readonly approvedBy?: string;
    readonly authorId: string;
    readonly blockId: string;
    readonly category: string;
    readonly contentDigestSha256: string;
    readonly contributorIds: readonly string[];
    readonly description: string;
    readonly locked: boolean;
    readonly nodes: ReadonlyArray<Record<string, unknown>>;
    readonly revision: number;
    readonly slug: string;
    readonly status: BuildingBlockStatus;
    readonly title: string;
    readonly updatedAtMs: number;
    readonly updatedBy: string;
  } & (
    | {
        readonly scope: 'org';
        readonly spaceId?: string;
        readonly tenantId: string;
      }
    | {
        readonly scope: 'personal';
        readonly spaceId?: string;
        readonly tenantId?: string;
      }
  )
>;

export type StyleBlueprintSlot =
  | Readonly<{ kind: 'heading'; level: 1 | 2 | 3 | 4 }>
  | Readonly<{ kind: 'paragraph' }>
  | Readonly<{ kind: 'list'; ordered: boolean }>
  | Readonly<{ kind: 'callout'; tone: StyleCalloutTone }>
  | Readonly<{
      columnCount: 2 | 3 | 4 | 5 | 6;
      hasHeaderRow: boolean;
      kind: 'table';
    }>
  | Readonly<{ kind: 'dropdown-row' }>
  | Readonly<{ kind: 'divider' }>;

export interface StyleTypographyTokens {
  readonly alignment: 'justify' | 'left';
  readonly calloutTone: StyleCalloutTone;
  readonly fontFamily: 'mono' | 'sans' | 'serif';
  readonly headingScale: 'compact' | 'editorial' | 'standard';
  readonly lineHeight: 'normal' | 'relaxed' | 'tight';
  readonly paragraphSpacing: 'compact' | 'normal' | 'spacious';
}

export interface StyleWritingMetrics {
  readonly avgSentenceWordsBucket: 8 | 12 | 16 | 20 | 24 | 30;
  readonly bulletDensity: 'high' | 'low' | 'medium';
  readonly headingCadence: 'balanced' | 'dense' | 'sparse';
  readonly medianParagraphSentencesBucket: 1 | 2 | 3 | 4 | 5;
  readonly tensePreference: StyleTensePreference;
  readonly usesDropdownChips: boolean;
  readonly voiceRegister: StyleVoiceRegister;
}

/**
 * Strictly closed structural payload transferable to client previews or BYOK
 * LLMs: zero free strings, zero document IDs, zero hashes, zero timestamps.
 */
export interface StyleBlueprint {
  readonly metrics: StyleWritingMetrics;
  readonly outlineSlots: readonly StyleBlueprintSlot[];
  readonly schemaVersion: typeof FORMAT_BLOCKS_ENGINE_VERSION;
  readonly typography: StyleTypographyTokens;
}

/** Store-side metadata record wrapping a closed `StyleBlueprint`. */
export interface StyleBlueprintRecord {
  readonly blueprint: StyleBlueprint;
  readonly blueprintDigestSha256: string;
  readonly blueprintId: string;
  readonly createdAtMs: number;
  readonly createdBy: string;
  readonly exemplarBindingHmacSha256: string;
  readonly label: string;
  readonly spaceId: string;
  readonly tenantId: string;
}

export interface SanitizedBuildingBlockNodesResult {
  readonly changed: boolean;
  readonly code?:
    | 'depth-exceeded'
    | 'disallowed-node'
    | 'disallowed-url'
    | 'empty-nodes'
    | 'invalid-dropdown'
    | 'size-exceeded';
  readonly nodes: ReadonlyArray<Record<string, unknown>>;
  readonly ok: boolean;
  readonly rejectedTypes: readonly string[];
}

export type GovernanceActorRole =
  | 'admin'
  | 'editor'
  | 'member'
  | 'owner'
  | 'viewer';

export interface EvaluateBuildingBlockMutationInput {
  readonly action:
    | 'approve'
    | 'create'
    | 'deprecate'
    | 'lock'
    | 'unlock'
    | 'update';
  readonly actorId: string;
  readonly actorIsAgent?: boolean;
  readonly actorRole: GovernanceActorRole;
  readonly candidateContentDigestSha256?: string;
  readonly candidateNodes?: readonly unknown[];
  readonly enforceApprovalSoD?: boolean;
  readonly existing?: BuildingBlockDefinition | null;
  readonly expectedContentDigestSha256?: string;
  readonly expectedRevision?: number;
  readonly requireStrictSanitizedInput?: boolean;
  readonly scope: BuildingBlockScope;
  readonly sourceCloudSafeBlocked?: boolean;
  readonly tenantId?: string;
}

export interface BuildingBlockMutationDecision {
  readonly allowed: boolean;
  readonly code:
    | 'agent-forbidden'
    | 'allowed'
    | 'block-locked'
    | 'cloudsafe-source-blocked'
    | 'content-digest-mismatch'
    | 'invalid-nodes'
    | 'missing-tenant'
    | 'not-found'
    | 'revision-conflict'
    | 'role-forbidden'
    | 'secret-taint-blocked'
    | 'self-approval-forbidden'
    | 'unsanitized-nodes';
  readonly nextStatus?: BuildingBlockStatus;
  readonly reason: string;
}

export interface EvaluateDropdownPresetMutationInput {
  readonly action:
    | 'approve'
    | 'create'
    | 'deprecate'
    | 'lock'
    | 'unlock'
    | 'update';
  readonly actorId: string;
  readonly actorIsAgent?: boolean;
  readonly actorRole: GovernanceActorRole;
  readonly allowCustomValues?: boolean;
  readonly candidateOptions?: readonly DropdownOption[];
  readonly defaultValue?: string;
  readonly enforceApprovalSoD?: boolean;
  readonly existing?: DropdownPreset | null;
  readonly expectedContentDigestSha256?: string;
  readonly expectedRevision?: number;
  readonly locked?: boolean;
  readonly scope: BuildingBlockScope;
  readonly tenantId?: string;
}

export interface DropdownPresetMutationDecision {
  readonly allowed: boolean;
  readonly code:
    | 'agent-forbidden'
    | 'allowed'
    | 'content-digest-mismatch'
    | 'invalid-default-value'
    | 'invalid-lock-config'
    | 'invalid-options'
    | 'missing-tenant'
    | 'not-found'
    | 'preset-locked'
    | 'revision-conflict'
    | 'role-forbidden'
    | 'self-approval-forbidden';
  readonly nextStatus?: BuildingBlockStatus;
  readonly reason: string;
}

export type StyleBlueprintApplyOp =
  | Readonly<{
      kind: 'set-block-style';
      nodeIndex: number;
      props: Readonly<Record<string, unknown>>;
    }>
  | Readonly<{
      kind: 'normalize-heading';
      level: 1 | 2 | 3 | 4;
      nodeIndex: number;
    }>
  | Readonly<{
      kind: 'harmonize-callout';
      nodeIndex: number;
      tone: StyleCalloutTone;
    }>
  | Readonly<{
      kind: 'insert-neutral-dropdown-row';
      presetId: string;
    }>;

export interface ApplyStyleBlueprintInput {
  readonly blueprint: StyleBlueprint;
  readonly includeNeutralStatusRow?: boolean;
  readonly statusPresetId?: string;
  readonly targetNodes: ReadonlyArray<Record<string, unknown>>;
}

export interface StyleBlueprintApplyPlan {
  readonly operations: readonly StyleBlueprintApplyOp[];
  readonly proposedNodes: ReadonlyArray<Record<string, unknown>>;
  readonly summary: string;
  readonly targetTokensPreserved: boolean;
}

export interface BuildSafeFormatTransferPromptInput {
  readonly blueprint: unknown;
  readonly mode: FormatTransferMode;
  readonly targetText: string;
}

export interface SafeFormatTransferPrompt {
  readonly blueprint: StyleBlueprint;
  readonly mode: FormatTransferMode;
  readonly systemInstruction: string;
  readonly userInstruction: string;
}

export type ExemplarBleedCategory =
  | 'canary'
  | 'encoded-canary'
  | 'identifier'
  | 'secret-pattern'
  | 'shingle'
  | 'target-subset-violation';

export interface ScanExemplarBleedInput {
  readonly candidateNodes: readonly unknown[];
  readonly exemplarMeta?: Readonly<Record<string, unknown>> | null;
  readonly exemplarNodes: readonly unknown[];
  readonly extraCanaries?: readonly string[];
  readonly mode: FormatTransferMode;
  readonly secretPatterns?: readonly RegExp[];
  readonly targetNodes: readonly unknown[];
}

export interface ExemplarBleedScanResult {
  readonly bleedDetected: boolean;
  readonly categories: readonly ExemplarBleedCategory[];
  readonly matchCount: number;
  readonly matchDigestsSha256: readonly string[];
}

export interface InspectFormatTransferCloudSafeInput {
  readonly customDeniedFrontmatterKeys?: readonly string[];
  readonly docMeta?: Readonly<Record<string, unknown>> | null;
  readonly frontmatter?: string | null;
  readonly sectionMetas?: ReadonlyArray<
    Readonly<Record<string, unknown>> | null | undefined
  >;
}

export interface FormatTransferCloudSafeDecision {
  readonly allowed: boolean;
  readonly code: 'allowed' | 'cloudsafe-blocked' | 'malformed-frontmatter';
  readonly reason?: string;
}

const VALID_TONES = new Set<DropdownChipTone>([
  'slate',
  'blue',
  'green',
  'amber',
  'red',
  'purple',
  'pink',
  'teal',
]);

const VALID_CALLOUT_TONES = new Set<StyleCalloutTone>([
  'info',
  'warning',
  'success',
  'neutral',
]);

const VALID_FONT_FAMILIES = new Set<StyleTypographyTokens['fontFamily']>([
  'sans',
  'serif',
  'mono',
]);

const VALID_HEADING_SCALES = new Set<StyleTypographyTokens['headingScale']>([
  'compact',
  'standard',
  'editorial',
]);

const VALID_LINE_HEIGHTS = new Set<StyleTypographyTokens['lineHeight']>([
  'tight',
  'normal',
  'relaxed',
]);

const VALID_PARAGRAPH_SPACINGS = new Set<
  StyleTypographyTokens['paragraphSpacing']
>(['compact', 'normal', 'spacious']);

const VALID_ALIGNMENTS = new Set<StyleTypographyTokens['alignment']>([
  'left',
  'justify',
]);

const VALID_VOICE_REGISTERS = new Set<StyleVoiceRegister>([
  'concise',
  'executive',
  'technical',
  'narrative',
]);

const VALID_TENSE_PREFERENCES = new Set<StyleTensePreference>([
  'active',
  'neutral',
]);

const VALID_DENSITIES = new Set<StyleWritingMetrics['bulletDensity']>([
  'low',
  'medium',
  'high',
]);

const VALID_CADENCES = new Set<StyleWritingMetrics['headingCadence']>([
  'sparse',
  'balanced',
  'dense',
]);

const VALID_AVG_WORD_BUCKETS = new Set<
  StyleWritingMetrics['avgSentenceWordsBucket']
>([8, 12, 16, 20, 24, 30]);

const VALID_MEDIAN_PARAGRAPH_BUCKETS = new Set<
  StyleWritingMetrics['medianParagraphSentencesBucket']
>([1, 2, 3, 4, 5]);

const ALLOWED_BLOCK_TYPES = new Set<string>([
  'paragraph',
  'p',
  'heading',
  'h1',
  'h2',
  'h3',
  'h4',
  'blockquote',
  'callout',
  'list',
  'ul',
  'ol',
  'li',
  'lic',
  'list_item',
  'table',
  'tr',
  'td',
  'th',
  'table_row',
  'table_cell',
  'table_header_cell',
  'hr',
  'divider',
  'link',
  'a',
  'code_block',
  'code_line',
  DROPDOWN_CHIP_TYPE,
]);

const ALLOWED_TEXT_MARKS = new Set<string>([
  'bold',
  'italic',
  'underline',
  'strikethrough',
  'code',
]);

const ALLOWED_PROPS_BY_TYPE: Readonly<Record<string, ReadonlySet<string>>> = {
  a: new Set(['url']),
  blockquote: new Set(['align']),
  callout: new Set(['align', 'icon', 'tone', 'variant']),
  code_block: new Set(['lang']),
  code_line: new Set(),
  divider: new Set(),
  dropdownChip: new Set(['label', 'options', 'presetId', 'selectedValue']),
  h1: new Set(['align', 'fontFamily', 'lineHeight']),
  h2: new Set(['align', 'fontFamily', 'lineHeight']),
  h3: new Set(['align', 'fontFamily', 'lineHeight']),
  h4: new Set(['align', 'fontFamily', 'lineHeight']),
  heading: new Set(['align', 'fontFamily', 'level', 'lineHeight']),
  hr: new Set(),
  li: new Set(['checked']),
  lic: new Set(),
  link: new Set(['url']),
  list: new Set(['ordered']),
  list_item: new Set(['checked']),
  ol: new Set(),
  p: new Set(['align', 'fontFamily', 'indent', 'lineHeight', 'listStyleType']),
  paragraph: new Set([
    'align',
    'fontFamily',
    'indent',
    'lineHeight',
    'listStyleType',
  ]),
  table: new Set(['colSizes']),
  table_cell: new Set(['colSpan', 'rowSpan']),
  table_header_cell: new Set(['colSpan', 'rowSpan']),
  table_row: new Set(),
  td: new Set(['colSpan', 'rowSpan']),
  th: new Set(['colSpan', 'rowSpan']),
  tr: new Set(),
  ul: new Set(),
};

const FORBIDDEN_OBJECT_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

const DEFAULT_SECRET_PATTERNS: readonly RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{16,}\b/u,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/u,
  /\bAKIA[0-9A-Z]{16}\b/u,
  /\bAIza[0-9A-Za-z_-]{35}\b/u,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/u,
  /-----BEGIN [A-Z0-9 ]+ PRIVATE KEY-----/u,
  /\b\d{3}-\d{2}-\d{4}\b/u,
  /\b(?:4\d{3}|5[1-5]\d{2}|3[47]\d{2}|6011)[-\s]?\d{4}[-\s]?\d{4}[-\s]?\d{3,4}\b/u,
  /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/u,
];

const STOP_WORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'by',
  'for',
  'from',
  'has',
  'have',
  'in',
  'is',
  'it',
  'of',
  'on',
  'or',
  'that',
  'the',
  'this',
  'to',
  'was',
  'we',
  'with',
]);

const CLOUDSAFE_DENY_BOOL_KEYS = new Set([
  'private',
  'noai',
  'no_ai',
  'no-ai',
  'localonly',
  'local_only',
  'local-only',
  'nocloud',
  'no_cloud',
  'no-cloud',
]);

const CLOUDSAFE_REQUIRE_TRUE_KEYS = new Set([
  'cloudsafe',
  'cloud_safe',
  'cloud-safe',
  'ai',
  'ai_allowed',
  'ai-allowed',
]);

const CLOUDSAFE_DENIED_VISIBILITIES = new Set([
  'confidential',
  'internal',
  'local',
  'private',
  'restricted',
  'secret',
]);

const CLOUDSAFE_DENIED_SYNC_VALUES = new Set([
  'disabled',
  'local',
  'none',
  'off',
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasExactKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>
): boolean {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) return false;
  }
  return true;
}

function asciiLower(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    out += code >= 65 && code <= 90 ? String.fromCharCode(code + 32) : text[i];
  }
  return out;
}

function stripInvisibleChars(text: string): string {
  // Strip zero-width spaces, soft hyphens, bidi controls, and non-whitespace control chars.
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    const isControl =
      code <= 0x08 ||
      code === 0x0b ||
      code === 0x0c ||
      (code >= 0x0e && code <= 0x1f) ||
      code === 0x7f ||
      code === 0xad ||
      code === 0x03_4f ||
      code === 0x06_1c ||
      code === 0x11_5f ||
      code === 0x11_60 ||
      code === 0x17_b4 ||
      code === 0x17_b5 ||
      code === 0x18_0e ||
      (code >= 0x20_0b && code <= 0x20_0f) ||
      (code >= 0x20_2a && code <= 0x20_2e) ||
      (code >= 0x20_60 && code <= 0x20_6f) ||
      code === 0xfe_ff;
    if (!isControl) out += text[i];
  }
  return out;
}

function canonicalizeForScan(text: string): string {
  return asciiLower(stripInvisibleChars(text.normalize('NFKC')))
    .replace(/\s+/gu, ' ')
    .trim();
}

function foldSeparators(text: string): string {
  return canonicalizeForScan(text).replace(/[^a-z0-9]+/gu, '');
}

export function canonicalFormatBlocksJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalFormatBlocksJson(item)).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((k) => record[k] !== undefined)
    .sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${canonicalFormatBlocksJson(record[k])}`)
    .join(',')}}`;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) {
    out += byte.toString(16).padStart(2, '0');
  }
  return out;
}

export async function computeFormatBlocksDigestSha256(
  value: unknown
): Promise<string> {
  const payload =
    typeof value === 'string' ? value : canonicalFormatBlocksJson(value);
  const data = new TextEncoder().encode(payload);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return bytesToHex(new Uint8Array(digest));
}

export async function computeExemplarBindingHmacSha256(
  secret: string,
  parts: Readonly<{
    docId: string;
    revision: number | string;
    spaceId: string;
    tenantId: string;
  }>
): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { hash: 'SHA-256', name: 'HMAC' },
    false,
    ['sign']
  );
  const message = `${parts.tenantId}|${parts.spaceId}|${parts.docId}|${String(parts.revision)}`;
  const sig = await crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(message)
  );
  return bytesToHex(new Uint8Array(sig));
}

export function isValidDropdownTone(value: unknown): value is DropdownChipTone {
  return (
    typeof value === 'string' && VALID_TONES.has(value as DropdownChipTone)
  );
}

export function normalizeDropdownOptions(
  options: readonly DropdownOption[]
): DropdownOption[] {
  if (!Array.isArray(options)) return [];
  const seen = new Set<string>();
  const normalized: DropdownOption[] = [];

  for (const raw of options) {
    if (!isPlainRecord(raw)) continue;
    const value =
      typeof raw.value === 'string' ? raw.value.trim().slice(0, 64) : '';
    const label =
      typeof raw.label === 'string' ? raw.label.trim().slice(0, 64) : '';
    const tone = isValidDropdownTone(raw.tone) ? raw.tone : 'slate';
    if (!value || !label || seen.has(value)) continue;
    seen.add(value);
    normalized.push({ label, tone, value });
    if (normalized.length >= MAX_DROPDOWN_OPTIONS) break;
  }

  return normalized;
}

export function isPresetBoundDropdownChip(
  data: DropdownChipNodeData
): data is Readonly<{ presetId: string; selectedValue: string }> {
  return 'presetId' in data && typeof data.presetId === 'string';
}

export function parseDropdownChipNodeData(
  value: unknown
): DropdownChipNodeData | null {
  if (!isPlainRecord(value)) return null;
  const selectedValue =
    typeof value.selectedValue === 'string' ? value.selectedValue.trim() : '';
  if (!selectedValue || selectedValue.length > 64) return null;

  const hasPresetId =
    typeof value.presetId === 'string' && value.presetId.trim().length > 0;
  const hasOptions = Array.isArray(value.options);

  if (hasPresetId) {
    // Preset-bound chips must never carry per-node `options` or `locked`.
    if (hasOptions || 'locked' in value) return null;
    const presetId = (value.presetId as string).trim();
    if (!/^[a-zA-Z0-9._:-]{1,80}$/u.test(presetId)) return null;
    return { presetId, selectedValue };
  }

  if (!hasOptions || 'locked' in value) return null;
  const rawOptions = value.options as readonly DropdownOption[];
  const options = normalizeDropdownOptions(rawOptions);
  if (options.length === 0 || options.length !== rawOptions.length) return null;
  if (!options.some((opt) => opt.value === selectedValue)) return null;

  const label =
    typeof value.label === 'string' && value.label.trim().length > 0
      ? value.label.trim().slice(0, 64)
      : undefined;

  return label ? { label, options, selectedValue } : { options, selectedValue };
}

function isSafeBuildingBlockUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  if (
    trimmed.startsWith('#') ||
    (trimmed.startsWith('/') && !trimmed.startsWith('//'))
  ) {
    return true;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol === 'mailto:') {
    return trimmed.length <= 320;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return false;
  }
  if (parsed.username || parsed.password) return false;
  const host = asciiLower(parsed.hostname.replace(/^\[|\]$/gu, ''));
  if (
    !host ||
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === '::' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.startsWith('127.') ||
    host.startsWith('10.') ||
    host.startsWith('169.254.') ||
    host.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[0-1])\./u.test(host) ||
    /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./u.test(host) ||
    host.startsWith('fc') ||
    host.startsWith('fd') ||
    host.startsWith('fe80')
  ) {
    return false;
  }
  return true;
}

export function sanitizeBuildingBlockNodes(
  nodes: readonly unknown[]
): SanitizedBuildingBlockNodesResult {
  if (!Array.isArray(nodes) || nodes.length === 0) {
    return {
      changed: true,
      code: 'empty-nodes',
      nodes: [],
      ok: false,
      rejectedTypes: [],
    };
  }

  let totalNodes = 0;
  let changed = false;
  const rejectedTypes = new Set<string>();
  let failureCode: SanitizedBuildingBlockNodesResult['code'];

  const sanitizeNode = (
    raw: unknown,
    depth: number
  ): Record<string, unknown> | null => {
    if (depth > MAX_BUILDING_BLOCK_DEPTH) {
      failureCode = 'depth-exceeded';
      return null;
    }
    if (!isPlainRecord(raw)) {
      changed = true;
      failureCode = 'disallowed-node';
      return null;
    }

    totalNodes += 1;
    if (totalNodes > MAX_BUILDING_BLOCK_NODES) {
      failureCode = 'size-exceeded';
      return null;
    }

    // Text leaf
    if (typeof raw.text === 'string' && raw.type === undefined) {
      const out: Record<string, unknown> = { text: raw.text };
      for (const [key, val] of Object.entries(raw)) {
        if (key === 'text') continue;
        if (FORBIDDEN_OBJECT_KEYS.has(key)) {
          changed = true;
          continue;
        }
        if (ALLOWED_TEXT_MARKS.has(key) && typeof val === 'boolean') {
          if (val) out[key] = true;
          else changed = true;
        } else {
          changed = true;
        }
      }
      return out;
    }

    const type = typeof raw.type === 'string' ? raw.type : '';
    if (!type || !ALLOWED_BLOCK_TYPES.has(type)) {
      rejectedTypes.add(type || 'unknown');
      failureCode = 'disallowed-node';
      return null;
    }

    const allowedProps = ALLOWED_PROPS_BY_TYPE[type] ?? new Set<string>();
    const out: Record<string, unknown> = { type };

    if (type === DROPDOWN_CHIP_TYPE) {
      const parsed = parseDropdownChipNodeData(raw);
      if (!parsed) {
        failureCode = 'invalid-dropdown';
        return null;
      }
      if ('presetId' in parsed) {
        out.presetId = parsed.presetId;
      } else {
        if (parsed.label) out.label = parsed.label;
        out.options = parsed.options;
      }
      out.selectedValue = parsed.selectedValue;
      for (const key of Object.keys(raw)) {
        if (key !== 'type' && key !== 'children' && !(key in out)) {
          changed = true;
        }
      }
      out.children = [{ text: '' }];
      return out;
    }

    for (const [key, val] of Object.entries(raw)) {
      if (key === 'type' || key === 'children') continue;
      if (FORBIDDEN_OBJECT_KEYS.has(key) || !allowedProps.has(key)) {
        changed = true;
        continue;
      }
      if (key === 'url') {
        if (typeof val !== 'string' || !isSafeBuildingBlockUrl(val)) {
          failureCode = 'disallowed-url';
          return null;
        }
        out.url = val.trim();
        if (out.url !== val) changed = true;
        continue;
      }
      if (key === 'level') {
        if (val === 1 || val === 2 || val === 3 || val === 4) {
          out.level = val;
        } else {
          changed = true;
        }
        continue;
      }
      if (key === 'colSizes') {
        if (
          Array.isArray(val) &&
          val.length <= 12 &&
          val.every(
            (n) =>
              typeof n === 'number' &&
              Number.isFinite(n) &&
              n >= 40 &&
              n <= 1200
          )
        ) {
          out.colSizes = [...val];
        } else {
          changed = true;
        }
        continue;
      }
      if (
        typeof val === 'string' ||
        typeof val === 'boolean' ||
        (typeof val === 'number' && Number.isFinite(val))
      ) {
        if (typeof val === 'string' && val.length > 120) {
          changed = true;
          out[key] = val.slice(0, 120);
        } else {
          out[key] = val;
        }
      } else {
        changed = true;
      }
    }

    if (!Array.isArray(raw.children) || raw.children.length === 0) {
      out.children = [{ text: '' }];
      changed = true;
      return out;
    }

    const children: Array<Record<string, unknown>> = [];
    for (const child of raw.children) {
      const cleanChild = sanitizeNode(child, depth + 1);
      if (!cleanChild) return null;
      children.push(cleanChild);
    }
    out.children = children;
    return out;
  };

  const sanitized: Array<Record<string, unknown>> = [];
  for (const node of nodes) {
    const clean = sanitizeNode(node, 1);
    if (!clean) {
      return {
        changed: true,
        code: failureCode ?? 'disallowed-node',
        nodes: [],
        ok: false,
        rejectedTypes: [...rejectedTypes],
      };
    }
    sanitized.push(clean);
  }

  const serializedBytes = new TextEncoder().encode(
    canonicalFormatBlocksJson(sanitized)
  ).byteLength;
  if (serializedBytes > MAX_BUILDING_BLOCK_BYTES) {
    return {
      changed: true,
      code: 'size-exceeded',
      nodes: [],
      ok: false,
      rejectedTypes: [],
    };
  }

  const inputCanonical = canonicalFormatBlocksJson(nodes);
  const outputCanonical = canonicalFormatBlocksJson(sanitized);
  if (inputCanonical !== outputCanonical) {
    changed = true;
  }

  return {
    changed,
    nodes: sanitized,
    ok: true,
    rejectedTypes: [],
  };
}

export function extractDropdownPresetIdsFromNodes(
  nodes: readonly unknown[]
): string[] {
  const ids = new Set<string>();
  const walk = (item: unknown): void => {
    if (Array.isArray(item)) {
      for (const child of item) walk(child);
      return;
    }
    if (!isPlainRecord(item)) return;
    if (item.type === DROPDOWN_CHIP_TYPE && typeof item.presetId === 'string') {
      const id = item.presetId.trim();
      if (id) ids.add(id);
    }
    if (Array.isArray(item.children)) {
      for (const child of item.children) walk(child);
    }
  };
  walk(nodes);
  return [...ids].sort();
}

function isCanonicalBuiltinDefaultDropdownChip(
  value: Record<string, unknown>
): boolean {
  if (value.type !== DROPDOWN_CHIP_TYPE) return false;
  if (
    typeof value.presetId !== 'string' ||
    typeof value.selectedValue !== 'string'
  ) {
    return false;
  }
  for (const key of Object.keys(value)) {
    if (
      key !== 'type' &&
      key !== 'presetId' &&
      key !== 'selectedValue' &&
      key !== 'children'
    ) {
      return false;
    }
  }
  return BUILTIN_DROPDOWN_PRESETS.some(
    (preset) =>
      preset.presetId === value.presetId &&
      preset.defaultValue === value.selectedValue
  );
}

function collectAllStrings(value: unknown, out: string[]): void {
  if (typeof value === 'string') {
    if (value.trim().length > 0) out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectAllStrings(item, out);
    return;
  }
  if (isPlainRecord(value)) {
    const skipBuiltinPresetFields =
      isCanonicalBuiltinDefaultDropdownChip(value);
    for (const [key, val] of Object.entries(value)) {
      if (
        key === 'type' ||
        key === 'tone' ||
        key === 'variant' ||
        key === 'align' ||
        key === 'fontFamily' ||
        key === 'lineHeight' ||
        (skipBuiltinPresetFields &&
          (key === 'presetId' || key === 'selectedValue'))
      ) {
        continue;
      }
      collectAllStrings(val, out);
    }
  }
}

function hasDefaultSecretPattern(
  text: string,
  extraPatterns?: readonly RegExp[]
): boolean {
  for (const pattern of DEFAULT_SECRET_PATTERNS) {
    if (pattern.test(text)) return true;
  }
  if (extraPatterns) {
    for (const pattern of extraPatterns) {
      if (pattern.test(text)) return true;
    }
  }
  return false;
}

export function evaluateBuildingBlockMutation(
  input: EvaluateBuildingBlockMutationInput
): BuildingBlockMutationDecision {
  if (input.actorIsAgent) {
    return {
      allowed: false,
      code: 'agent-forbidden',
      reason:
        'Agents cannot create, modify, approve, or lock org Building Blocks.',
    };
  }

  const isOrg = input.scope === 'org';
  if (isOrg && (!input.tenantId || input.tenantId.trim().length === 0)) {
    return {
      allowed: false,
      code: 'missing-tenant',
      reason: 'Org-scoped Building Blocks require a non-empty tenantId.',
    };
  }

  const isAdmin = input.actorRole === 'admin' || input.actorRole === 'owner';
  const canEdit =
    isAdmin || input.actorRole === 'editor' || input.actorRole === 'member';

  if (input.action === 'create') {
    if (!canEdit) {
      return {
        allowed: false,
        code: 'role-forbidden',
        reason: 'Role cannot create Building Blocks.',
      };
    }
    if (isOrg && input.sourceCloudSafeBlocked) {
      return {
        allowed: false,
        code: 'cloudsafe-source-blocked',
        reason:
          'Source document is CloudSafe-restricted and cannot be published as an org Building Block.',
      };
    }
    if (!input.candidateNodes) {
      return {
        allowed: false,
        code: 'invalid-nodes',
        reason: 'Building Block creation requires nodes.',
      };
    }
    const sanitized = sanitizeBuildingBlockNodes(input.candidateNodes);
    if (!sanitized.ok) {
      return {
        allowed: false,
        code: 'invalid-nodes',
        reason: `Building Block nodes failed allowlist validation (${sanitized.code ?? 'invalid'}).`,
      };
    }
    if (input.requireStrictSanitizedInput && sanitized.changed) {
      return {
        allowed: false,
        code: 'unsanitized-nodes',
        reason:
          'Submitted Building Block nodes contained disallowed properties or structure.',
      };
    }
    if (isOrg) {
      const strings: string[] = [];
      collectAllStrings(sanitized.nodes, strings);
      if (hasDefaultSecretPattern(strings.join('\n'))) {
        return {
          allowed: false,
          code: 'secret-taint-blocked',
          reason: 'Org Building Block nodes contain secret or PII patterns.',
        };
      }
    }
    return {
      allowed: true,
      code: 'allowed',
      nextStatus: isOrg ? 'draft' : 'approved',
      reason: isOrg
        ? 'Org Building Block created as draft awaiting non-contributor approval.'
        : 'Personal Building Block created.',
    };
  }

  const { existing } = input;
  if (!existing) {
    return {
      allowed: false,
      code: 'not-found',
      reason: 'Building Block not found.',
    };
  }

  if (
    input.expectedRevision !== undefined &&
    existing.revision !== input.expectedRevision
  ) {
    return {
      allowed: false,
      code: 'revision-conflict',
      reason: `Expected revision ${input.expectedRevision}, found ${existing.revision}.`,
    };
  }

  if (
    input.expectedContentDigestSha256 !== undefined &&
    existing.contentDigestSha256 !== input.expectedContentDigestSha256
  ) {
    return {
      allowed: false,
      code: 'content-digest-mismatch',
      reason: 'Building Block content digest changed since review.',
    };
  }

  if (input.action === 'approve') {
    if (!isAdmin) {
      return {
        allowed: false,
        code: 'role-forbidden',
        reason: 'Only admin or owner roles can approve org Building Blocks.',
      };
    }
    const enforceSoD = input.enforceApprovalSoD ?? true;
    const contributors = new Set([
      existing.authorId,
      existing.updatedBy,
      ...existing.contributorIds,
    ]);
    if (enforceSoD && contributors.has(input.actorId)) {
      return {
        allowed: false,
        code: 'self-approval-forbidden',
        reason:
          'Building Block author or contributor cannot self-approve org publication.',
      };
    }
    return {
      allowed: true,
      code: 'allowed',
      nextStatus: 'approved',
      reason: 'Org Building Block approved.',
    };
  }

  if (
    input.action === 'lock' ||
    input.action === 'unlock' ||
    input.action === 'deprecate'
  ) {
    if (isOrg && !isAdmin) {
      return {
        allowed: false,
        code: 'role-forbidden',
        reason: `Only admin or owner roles can ${input.action} org Building Blocks.`,
      };
    }
    return {
      allowed: true,
      code: 'allowed',
      nextStatus:
        input.action === 'deprecate'
          ? 'deprecated'
          : input.action === 'unlock'
            ? 'draft'
            : existing.status,
      reason: `Building Block ${input.action} authorized.`,
    };
  }

  // update
  if (!canEdit) {
    return {
      allowed: false,
      code: 'role-forbidden',
      reason: 'Role cannot update Building Blocks.',
    };
  }
  if (existing.locked) {
    return {
      allowed: false,
      code: 'block-locked',
      reason:
        'Locked org Building Blocks cannot be mutated directly; unlock or open a new draft.',
    };
  }
  if (input.candidateNodes) {
    const sanitized = sanitizeBuildingBlockNodes(input.candidateNodes);
    if (!sanitized.ok) {
      return {
        allowed: false,
        code: 'invalid-nodes',
        reason: `Building Block nodes failed allowlist validation (${sanitized.code ?? 'invalid'}).`,
      };
    }
    if (input.requireStrictSanitizedInput && sanitized.changed) {
      return {
        allowed: false,
        code: 'unsanitized-nodes',
        reason:
          'Submitted Building Block nodes contained disallowed properties or structure.',
      };
    }
    if (isOrg) {
      const strings: string[] = [];
      collectAllStrings(sanitized.nodes, strings);
      if (hasDefaultSecretPattern(strings.join('\n'))) {
        return {
          allowed: false,
          code: 'secret-taint-blocked',
          reason: 'Org Building Block nodes contain secret or PII patterns.',
        };
      }
    }
  }

  return {
    allowed: true,
    code: 'allowed',
    nextStatus: isOrg ? 'draft' : existing.status,
    reason: isOrg
      ? 'Org Building Block updated as draft requiring fresh non-contributor approval.'
      : 'Personal Building Block updated.',
  };
}

export function evaluateDropdownPresetMutation(
  input: EvaluateDropdownPresetMutationInput
): DropdownPresetMutationDecision {
  if (input.actorIsAgent) {
    return {
      allowed: false,
      code: 'agent-forbidden',
      reason: 'Agents cannot mutate org Dropdown presets.',
    };
  }

  const isOrg = input.scope === 'org';
  if (isOrg && (!input.tenantId || input.tenantId.trim().length === 0)) {
    return {
      allowed: false,
      code: 'missing-tenant',
      reason: 'Org Dropdown presets require a non-empty tenantId.',
    };
  }

  const isAdmin = input.actorRole === 'admin' || input.actorRole === 'owner';
  const canEdit =
    isAdmin || input.actorRole === 'editor' || input.actorRole === 'member';

  if (input.locked === true && input.allowCustomValues === true) {
    return {
      allowed: false,
      code: 'invalid-lock-config',
      reason: 'Locked Dropdown presets must set allowCustomValues to false.',
    };
  }

  const validateOptions = (
    opts: readonly DropdownOption[] | undefined,
    defaultVal: string | undefined
  ): DropdownPresetMutationDecision | null => {
    if (!opts) return null;
    const normalized = normalizeDropdownOptions(opts);
    if (normalized.length === 0 || normalized.length !== opts.length) {
      return {
        allowed: false,
        code: 'invalid-options',
        reason:
          'Dropdown preset options must be unique, bounded, and use closed tones.',
      };
    }
    if (
      defaultVal !== undefined &&
      !normalized.some((o) => o.value === defaultVal)
    ) {
      return {
        allowed: false,
        code: 'invalid-default-value',
        reason: 'Dropdown preset defaultValue must exist in options.',
      };
    }
    return null;
  };

  if (input.action === 'create') {
    if (!canEdit) {
      return {
        allowed: false,
        code: 'role-forbidden',
        reason: 'Role cannot create Dropdown presets.',
      };
    }
    if (isOrg && !isAdmin && input.locked === true) {
      return {
        allowed: false,
        code: 'role-forbidden',
        reason: 'Only admin or owner roles can lock org Dropdown presets.',
      };
    }
    const err = validateOptions(input.candidateOptions, input.defaultValue);
    if (err) return err;
    if (!input.candidateOptions || input.candidateOptions.length === 0) {
      return {
        allowed: false,
        code: 'invalid-options',
        reason: 'Dropdown preset creation requires at least one option.',
      };
    }
    return {
      allowed: true,
      code: 'allowed',
      nextStatus: isOrg ? 'draft' : 'approved',
      reason: isOrg
        ? 'Org Dropdown preset created as draft awaiting non-contributor approval.'
        : 'Personal Dropdown preset created.',
    };
  }

  const { existing } = input;
  if (!existing) {
    return {
      allowed: false,
      code: 'not-found',
      reason: 'Dropdown preset not found.',
    };
  }

  if (
    input.expectedRevision !== undefined &&
    existing.revision !== input.expectedRevision
  ) {
    return {
      allowed: false,
      code: 'revision-conflict',
      reason: `Expected revision ${input.expectedRevision}, found ${existing.revision}.`,
    };
  }

  if (
    input.expectedContentDigestSha256 !== undefined &&
    existing.contentDigestSha256 !== input.expectedContentDigestSha256
  ) {
    return {
      allowed: false,
      code: 'content-digest-mismatch',
      reason: 'Dropdown preset content digest changed since review.',
    };
  }

  if (input.action === 'approve') {
    if (!isAdmin) {
      return {
        allowed: false,
        code: 'role-forbidden',
        reason: 'Only admin or owner roles can approve org Dropdown presets.',
      };
    }
    const enforceSoD = input.enforceApprovalSoD ?? true;
    const contributors = new Set([
      existing.authorId,
      existing.updatedBy,
      ...existing.contributorIds,
    ]);
    if (enforceSoD && contributors.has(input.actorId)) {
      return {
        allowed: false,
        code: 'self-approval-forbidden',
        reason: 'Dropdown preset author or contributor cannot self-approve.',
      };
    }
    return {
      allowed: true,
      code: 'allowed',
      nextStatus: 'approved',
      reason: 'Org Dropdown preset approved.',
    };
  }

  if (
    input.action === 'lock' ||
    input.action === 'unlock' ||
    input.action === 'deprecate'
  ) {
    if (isOrg && !isAdmin) {
      return {
        allowed: false,
        code: 'role-forbidden',
        reason: `Only admin or owner roles can ${input.action} org Dropdown presets.`,
      };
    }
    return {
      allowed: true,
      code: 'allowed',
      nextStatus:
        input.action === 'deprecate'
          ? 'deprecated'
          : input.action === 'unlock'
            ? 'draft'
            : existing.status,
      reason: `Dropdown preset ${input.action} authorized.`,
    };
  }

  if (!canEdit) {
    return {
      allowed: false,
      code: 'role-forbidden',
      reason: 'Role cannot update Dropdown presets.',
    };
  }
  if (existing.locked) {
    return {
      allowed: false,
      code: 'preset-locked',
      reason:
        'Locked org Dropdown presets are immutable; unlock first to open a new draft.',
    };
  }
  if (isOrg && !isAdmin && input.locked === true) {
    return {
      allowed: false,
      code: 'role-forbidden',
      reason: 'Only admin or owner roles can lock org Dropdown presets.',
    };
  }
  const err = validateOptions(input.candidateOptions, input.defaultValue);
  if (err) return err;

  return {
    allowed: true,
    code: 'allowed',
    nextStatus: isOrg ? 'draft' : existing.status,
    reason: isOrg
      ? 'Org Dropdown preset updated as draft requiring fresh non-contributor approval.'
      : 'Personal Dropdown preset updated.',
  };
}

const CALLOUT_TONE_BY_VARIANT: Readonly<Record<string, StyleCalloutTone>> = {
  info: 'info',
  neutral: 'neutral',
  note: 'info',
  success: 'success',
  tip: 'success',
  warning: 'warning',
};

function resolveCalloutTone(node: Record<string, unknown>): StyleCalloutTone {
  if (
    typeof node.tone === 'string' &&
    VALID_CALLOUT_TONES.has(node.tone as StyleCalloutTone)
  ) {
    return node.tone as StyleCalloutTone;
  }
  if (typeof node.variant === 'string') {
    const mapped = CALLOUT_TONE_BY_VARIANT[node.variant];
    if (mapped) return mapped;
  }
  return 'info';
}

function extractNodePlainText(node: unknown): string {
  if (!isPlainRecord(node)) return '';
  if (typeof node.text === 'string') return node.text;
  if (!Array.isArray(node.children)) return '';
  return node.children.map((child) => extractNodePlainText(child)).join('');
}

function quantizeAvgSentenceWords(
  avg: number
): StyleWritingMetrics['avgSentenceWordsBucket'] {
  if (avg <= 10) return 8;
  if (avg <= 14) return 12;
  if (avg <= 18) return 16;
  if (avg <= 22) return 20;
  if (avg <= 27) return 24;
  return 30;
}

function quantizeMedianParagraphSentences(
  median: number
): StyleWritingMetrics['medianParagraphSentencesBucket'] {
  if (median <= 1) return 1;
  if (median <= 2) return 2;
  if (median <= 3) return 3;
  if (median <= 4) return 4;
  return 5;
}

function clampColumnCount(count: number): 2 | 3 | 4 | 5 | 6 {
  if (count <= 2) return 2;
  if (count === 3) return 3;
  if (count === 4) return 4;
  if (count === 5) return 5;
  return 6;
}

function classifyHeadingLevel(
  node: Record<string, unknown>
): 1 | 2 | 3 | 4 | null {
  const type = typeof node.type === 'string' ? node.type : '';
  if (type === 'h1') return 1;
  if (type === 'h2') return 2;
  if (type === 'h3') return 3;
  if (type === 'h4') return 4;
  if (type === 'heading') {
    const lvl = node.level;
    if (lvl === 1 || lvl === 2 || lvl === 3 || lvl === 4) return lvl;
    return 2;
  }
  return null;
}

function containsDropdownChip(node: unknown): boolean {
  if (Array.isArray(node)) {
    return node.some((item) => containsDropdownChip(item));
  }
  if (!isPlainRecord(node)) return false;
  if (node.type === DROPDOWN_CHIP_TYPE) return true;
  return Array.isArray(node.children) && containsDropdownChip(node.children);
}

/**
 * Extracts a strictly structural `StyleBlueprint` from already-authorized,
 * redacted exemplar nodes. Zero free text, zero titles, zero IDs, and zero
 * hashes enter the returned object.
 */
export function extractStyleBlueprint(
  nodes: readonly unknown[]
): StyleBlueprint {
  const slots: StyleBlueprintSlot[] = [];
  const sentenceWordCounts: number[] = [];
  const paragraphSentenceCounts: number[] = [];
  let headingCount = 0;
  let listCount = 0;
  let totalBlocks = 0;
  let usesDropdownChips = false;
  let activeVerbs = 0;
  let passiveMatches = 0;
  let serifVotes = 0;
  let monoVotes = 0;
  let justifyVotes = 0;
  let calloutTone: StyleCalloutTone = 'info';
  let sawCalloutTone = false;

  const pushSlot = (slot: StyleBlueprintSlot): void => {
    if (slots.length < MAX_STYLE_BLUEPRINT_SLOTS) {
      slots.push(slot);
    }
  };

  for (const raw of nodes) {
    if (!isPlainRecord(raw)) continue;
    const type = typeof raw.type === 'string' ? raw.type : 'paragraph';
    totalBlocks += 1;

    if (raw.fontFamily === 'serif') serifVotes += 1;
    if (raw.fontFamily === 'mono' || type === 'code_block') monoVotes += 1;
    if (raw.align === 'justify') justifyVotes += 1;

    if (containsDropdownChip(raw)) {
      usesDropdownChips = true;
    }

    const headingLevel = classifyHeadingLevel(raw);
    if (headingLevel !== null) {
      headingCount += 1;
      pushSlot({ kind: 'heading', level: headingLevel });
      continue;
    }

    if (type === 'callout') {
      const tone = resolveCalloutTone(raw);
      if (!sawCalloutTone) {
        calloutTone = tone;
        sawCalloutTone = true;
      }
      pushSlot({ kind: 'callout', tone });
      continue;
    }

    if (type === 'table') {
      const rows = Array.isArray(raw.children) ? raw.children : [];
      const firstRow = isPlainRecord(rows[0]) ? rows[0] : null;
      const firstCells =
        firstRow && Array.isArray(firstRow.children) ? firstRow.children : [];
      const hasHeaderRow = firstCells.some(
        (c) =>
          isPlainRecord(c) &&
          (c.type === 'th' || c.type === 'table_header_cell')
      );
      pushSlot({
        columnCount: clampColumnCount(firstCells.length),
        hasHeaderRow,
        kind: 'table',
      });
      continue;
    }

    if (type === 'hr' || type === 'divider') {
      pushSlot({ kind: 'divider' });
      continue;
    }

    if (
      type === 'ul' ||
      type === 'ol' ||
      type === 'list' ||
      raw.listStyleType !== undefined
    ) {
      listCount += 1;
      const ordered =
        type === 'ol' ||
        raw.ordered === true ||
        raw.listStyleType === 'decimal';
      pushSlot({ kind: 'list', ordered });
      continue;
    }

    if (containsDropdownChip(raw)) {
      pushSlot({ kind: 'dropdown-row' });
      continue;
    }

    pushSlot({ kind: 'paragraph' });
    const text = extractNodePlainText(raw).trim();
    if (text.length > 0) {
      const sentences = text
        .split(/[.!?]+/u)
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
      paragraphSentenceCounts.push(Math.max(1, sentences.length));
      for (const sentence of sentences) {
        const words = sentence.split(/\s+/u).filter((w) => w.length > 0);
        if (words.length > 0) sentenceWordCounts.push(words.length);
        const lower = asciiLower(sentence);
        if (/\b(?:was|were|been|being|is|are)\s+[a-z]+ed\b/u.test(lower)) {
          passiveMatches += 1;
        } else if (words.length >= 3) {
          activeVerbs += 1;
        }
      }
    }
  }

  const avgWords =
    sentenceWordCounts.length > 0
      ? sentenceWordCounts.reduce((sum, n) => sum + n, 0) /
        sentenceWordCounts.length
      : 14;
  const sortedParaCounts = [...paragraphSentenceCounts].sort((a, b) => a - b);
  const medianPara =
    sortedParaCounts.length > 0
      ? (sortedParaCounts[Math.floor(sortedParaCounts.length / 2)] ?? 2)
      : 2;

  const safeBlocks = Math.max(1, totalBlocks);
  const listRatio = listCount / safeBlocks;
  const headingRatio = headingCount / safeBlocks;

  const bulletDensity: StyleWritingMetrics['bulletDensity'] =
    listRatio >= 0.35 ? 'high' : listRatio >= 0.15 ? 'medium' : 'low';
  const headingCadence: StyleWritingMetrics['headingCadence'] =
    headingRatio >= 0.3
      ? 'dense'
      : headingRatio >= 0.12
        ? 'balanced'
        : 'sparse';

  const avgSentenceWordsBucket = quantizeAvgSentenceWords(avgWords);
  const medianParagraphSentencesBucket =
    quantizeMedianParagraphSentences(medianPara);

  let voiceRegister: StyleVoiceRegister = 'executive';
  if (monoVotes > 0) {
    voiceRegister = 'technical';
  } else if (avgSentenceWordsBucket <= 12 && bulletDensity !== 'low') {
    voiceRegister = 'concise';
  } else if (avgSentenceWordsBucket >= 20 && bulletDensity === 'low') {
    voiceRegister = 'narrative';
  }

  const fontFamily: StyleTypographyTokens['fontFamily'] =
    serifVotes > monoVotes && serifVotes > 0
      ? 'serif'
      : monoVotes > 0
        ? 'mono'
        : 'sans';

  const headingScale: StyleTypographyTokens['headingScale'] =
    fontFamily === 'serif'
      ? 'editorial'
      : avgSentenceWordsBucket <= 12
        ? 'compact'
        : 'standard';

  const lineHeight: StyleTypographyTokens['lineHeight'] =
    fontFamily === 'serif'
      ? 'relaxed'
      : avgSentenceWordsBucket <= 12
        ? 'tight'
        : 'normal';

  const paragraphSpacing: StyleTypographyTokens['paragraphSpacing'] =
    medianParagraphSentencesBucket >= 4
      ? 'spacious'
      : bulletDensity === 'high'
        ? 'compact'
        : 'normal';

  return {
    metrics: {
      avgSentenceWordsBucket,
      bulletDensity,
      headingCadence,
      medianParagraphSentencesBucket,
      tensePreference: activeVerbs >= passiveMatches ? 'active' : 'neutral',
      usesDropdownChips,
      voiceRegister,
    },
    outlineSlots: slots,
    schemaVersion: FORMAT_BLOCKS_ENGINE_VERSION,
    typography: {
      alignment: justifyVotes > 0 ? 'justify' : 'left',
      calloutTone,
      fontFamily,
      headingScale,
      lineHeight,
      paragraphSpacing,
    },
  };
}

const BLUEPRINT_TOP_KEYS = new Set([
  'schemaVersion',
  'typography',
  'metrics',
  'outlineSlots',
]);

const BLUEPRINT_TYPOGRAPHY_KEYS = new Set([
  'alignment',
  'calloutTone',
  'fontFamily',
  'headingScale',
  'lineHeight',
  'paragraphSpacing',
]);

const BLUEPRINT_METRICS_KEYS = new Set([
  'avgSentenceWordsBucket',
  'bulletDensity',
  'headingCadence',
  'medianParagraphSentencesBucket',
  'tensePreference',
  'usesDropdownChips',
  'voiceRegister',
]);

const SLOT_HEADING_KEYS = new Set(['kind', 'level']);
const SLOT_KIND_ONLY_KEYS = new Set(['kind']);
const SLOT_LIST_KEYS = new Set(['kind', 'ordered']);
const SLOT_CALLOUT_KEYS = new Set(['kind', 'tone']);
const SLOT_TABLE_KEYS = new Set(['kind', 'columnCount', 'hasHeaderRow']);

/**
 * Recursively closed runtime validator & reconstructor for `StyleBlueprint`.
 * Rejects any unknown extra property, free string, out-of-range bucket, or
 * invalid slot shape so exemplar text cannot sneak through structural typing.
 */
export function parseStyleBlueprint(value: unknown): StyleBlueprint | null {
  if (!isPlainRecord(value) || !hasExactKeys(value, BLUEPRINT_TOP_KEYS)) {
    return null;
  }
  if (value.schemaVersion !== FORMAT_BLOCKS_ENGINE_VERSION) return null;

  const rawTypo = value.typography;
  if (
    !isPlainRecord(rawTypo) ||
    !hasExactKeys(rawTypo, BLUEPRINT_TYPOGRAPHY_KEYS)
  ) {
    return null;
  }
  if (
    !VALID_ALIGNMENTS.has(
      rawTypo.alignment as StyleTypographyTokens['alignment']
    ) ||
    !VALID_CALLOUT_TONES.has(rawTypo.calloutTone as StyleCalloutTone) ||
    !VALID_FONT_FAMILIES.has(
      rawTypo.fontFamily as StyleTypographyTokens['fontFamily']
    ) ||
    !VALID_HEADING_SCALES.has(
      rawTypo.headingScale as StyleTypographyTokens['headingScale']
    ) ||
    !VALID_LINE_HEIGHTS.has(
      rawTypo.lineHeight as StyleTypographyTokens['lineHeight']
    ) ||
    !VALID_PARAGRAPH_SPACINGS.has(
      rawTypo.paragraphSpacing as StyleTypographyTokens['paragraphSpacing']
    )
  ) {
    return null;
  }

  const rawMetrics = value.metrics;
  if (
    !isPlainRecord(rawMetrics) ||
    !hasExactKeys(rawMetrics, BLUEPRINT_METRICS_KEYS)
  ) {
    return null;
  }
  if (
    !VALID_AVG_WORD_BUCKETS.has(
      rawMetrics.avgSentenceWordsBucket as StyleWritingMetrics['avgSentenceWordsBucket']
    ) ||
    !VALID_DENSITIES.has(
      rawMetrics.bulletDensity as StyleWritingMetrics['bulletDensity']
    ) ||
    !VALID_CADENCES.has(
      rawMetrics.headingCadence as StyleWritingMetrics['headingCadence']
    ) ||
    !VALID_MEDIAN_PARAGRAPH_BUCKETS.has(
      rawMetrics.medianParagraphSentencesBucket as StyleWritingMetrics['medianParagraphSentencesBucket']
    ) ||
    !VALID_TENSE_PREFERENCES.has(
      rawMetrics.tensePreference as StyleTensePreference
    ) ||
    typeof rawMetrics.usesDropdownChips !== 'boolean' ||
    !VALID_VOICE_REGISTERS.has(rawMetrics.voiceRegister as StyleVoiceRegister)
  ) {
    return null;
  }

  if (
    !Array.isArray(value.outlineSlots) ||
    value.outlineSlots.length > MAX_STYLE_BLUEPRINT_SLOTS
  ) {
    return null;
  }

  const cleanSlots: StyleBlueprintSlot[] = [];
  for (const rawSlot of value.outlineSlots) {
    if (!isPlainRecord(rawSlot)) return null;
    switch (rawSlot.kind) {
      case 'heading': {
        if (
          !hasExactKeys(rawSlot, SLOT_HEADING_KEYS) ||
          (rawSlot.level !== 1 &&
            rawSlot.level !== 2 &&
            rawSlot.level !== 3 &&
            rawSlot.level !== 4)
        ) {
          return null;
        }
        cleanSlots.push({ kind: 'heading', level: rawSlot.level });
        break;
      }
      case 'paragraph':
      case 'dropdown-row':
      case 'divider': {
        if (!hasExactKeys(rawSlot, SLOT_KIND_ONLY_KEYS)) return null;
        cleanSlots.push({ kind: rawSlot.kind });
        break;
      }
      case 'list': {
        if (
          !hasExactKeys(rawSlot, SLOT_LIST_KEYS) ||
          typeof rawSlot.ordered !== 'boolean'
        ) {
          return null;
        }
        cleanSlots.push({ kind: 'list', ordered: rawSlot.ordered });
        break;
      }
      case 'callout': {
        if (
          !hasExactKeys(rawSlot, SLOT_CALLOUT_KEYS) ||
          !VALID_CALLOUT_TONES.has(rawSlot.tone as StyleCalloutTone)
        ) {
          return null;
        }
        cleanSlots.push({
          kind: 'callout',
          tone: rawSlot.tone as StyleCalloutTone,
        });
        break;
      }
      case 'table': {
        if (
          !hasExactKeys(rawSlot, SLOT_TABLE_KEYS) ||
          typeof rawSlot.hasHeaderRow !== 'boolean' ||
          (rawSlot.columnCount !== 2 &&
            rawSlot.columnCount !== 3 &&
            rawSlot.columnCount !== 4 &&
            rawSlot.columnCount !== 5 &&
            rawSlot.columnCount !== 6)
        ) {
          return null;
        }
        cleanSlots.push({
          columnCount: rawSlot.columnCount,
          hasHeaderRow: rawSlot.hasHeaderRow,
          kind: 'table',
        });
        break;
      }
      default: {
        return null;
      }
    }
  }

  return {
    metrics: {
      avgSentenceWordsBucket:
        rawMetrics.avgSentenceWordsBucket as StyleWritingMetrics['avgSentenceWordsBucket'],
      bulletDensity:
        rawMetrics.bulletDensity as StyleWritingMetrics['bulletDensity'],
      headingCadence:
        rawMetrics.headingCadence as StyleWritingMetrics['headingCadence'],
      medianParagraphSentencesBucket:
        rawMetrics.medianParagraphSentencesBucket as StyleWritingMetrics['medianParagraphSentencesBucket'],
      tensePreference: rawMetrics.tensePreference as StyleTensePreference,
      usesDropdownChips: rawMetrics.usesDropdownChips,
      voiceRegister: rawMetrics.voiceRegister as StyleVoiceRegister,
    },
    outlineSlots: cleanSlots,
    schemaVersion: FORMAT_BLOCKS_ENGINE_VERSION,
    typography: {
      alignment: rawTypo.alignment as StyleTypographyTokens['alignment'],
      calloutTone: rawTypo.calloutTone as StyleCalloutTone,
      fontFamily: rawTypo.fontFamily as StyleTypographyTokens['fontFamily'],
      headingScale:
        rawTypo.headingScale as StyleTypographyTokens['headingScale'],
      lineHeight: rawTypo.lineHeight as StyleTypographyTokens['lineHeight'],
      paragraphSpacing:
        rawTypo.paragraphSpacing as StyleTypographyTokens['paragraphSpacing'],
    },
  };
}

function deepCloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * Deterministic lossless `match-format` application. Preserves 100% of target
 * document text, table cells, and locked blocks while harmonizing heading
 * levels, typography tokens, callout tones, and optional neutral status-row
 * scaffolding.
 */
export function applyStyleBlueprint(
  input: ApplyStyleBlueprintInput
): StyleBlueprintApplyPlan {
  const cleanBlueprint = parseStyleBlueprint(input.blueprint);
  if (!cleanBlueprint) {
    return {
      operations: [],
      proposedNodes: deepCloneJson(input.targetNodes),
      summary: 'Rejected invalid style blueprint.',
      targetTokensPreserved: true,
    };
  }

  const operations: StyleBlueprintApplyOp[] = [];
  const proposedNodes: Array<Record<string, unknown>> = [
    ...deepCloneJson(input.targetNodes),
  ];
  const headingSlots = cleanBlueprint.outlineSlots.filter(
    (slot): slot is Readonly<{ kind: 'heading'; level: 1 | 2 | 3 | 4 }> =>
      slot.kind === 'heading'
  );
  let headingCursor = 0;

  for (let i = 0; i < proposedNodes.length; i++) {
    const node = proposedNodes[i];
    if (!isPlainRecord(node) || node.locked === true) continue;

    const currentHeading = classifyHeadingLevel(node);
    if (currentHeading !== null) {
      const targetLevel =
        headingSlots[
          Math.min(headingCursor, Math.max(0, headingSlots.length - 1))
        ]?.level ?? currentHeading;
      headingCursor += 1;
      if (targetLevel !== currentHeading) {
        if (node.type === 'heading') {
          node.level = targetLevel;
        } else {
          node.type = `h${targetLevel}`;
        }
        operations.push({
          kind: 'normalize-heading',
          level: targetLevel,
          nodeIndex: i,
        });
      }
      const styleProps: Record<string, unknown> = {
        align: cleanBlueprint.typography.alignment,
        fontFamily: cleanBlueprint.typography.fontFamily,
        lineHeight: cleanBlueprint.typography.lineHeight,
      };
      Object.assign(node, styleProps);
      operations.push({
        kind: 'set-block-style',
        nodeIndex: i,
        props: styleProps,
      });
      continue;
    }

    if (node.type === 'callout') {
      if (resolveCalloutTone(node) !== cleanBlueprint.typography.calloutTone) {
        node.tone = cleanBlueprint.typography.calloutTone;
        operations.push({
          kind: 'harmonize-callout',
          nodeIndex: i,
          tone: cleanBlueprint.typography.calloutTone,
        });
      }
      continue;
    }

    if (node.type === 'p' || node.type === 'paragraph') {
      const styleProps: Record<string, unknown> = {
        align: cleanBlueprint.typography.alignment,
        fontFamily: cleanBlueprint.typography.fontFamily,
        lineHeight: cleanBlueprint.typography.lineHeight,
      };
      Object.assign(node, styleProps);
      operations.push({
        kind: 'set-block-style',
        nodeIndex: i,
        props: styleProps,
      });
    }
  }

  const targetHasDropdown = proposedNodes.some((n) => containsDropdownChip(n));
  if (
    input.includeNeutralStatusRow &&
    cleanBlueprint.metrics.usesDropdownChips &&
    !targetHasDropdown
  ) {
    const presetId = input.statusPresetId ?? 'project-status';
    const preset = BUILTIN_DROPDOWN_PRESETS.find(
      (p) => p.presetId === presetId
    );
    const defaultValue = preset?.defaultValue ?? 'in-progress';
    const firstNode = proposedNodes[0];
    const insertAt =
      firstNode && classifyHeadingLevel(firstNode) !== null ? 1 : 0;
    proposedNodes.splice(insertAt, 0, {
      children: [
        { text: '' },
        {
          children: [{ text: '' }],
          presetId,
          selectedValue: defaultValue,
          type: DROPDOWN_CHIP_TYPE,
        },
        { text: '' },
      ],
      type: 'p',
    });
    operations.push({ kind: 'insert-neutral-dropdown-row', presetId });
  }

  const beforeText = input.targetNodes
    .map((n) => extractNodePlainText(n))
    .join('\n');
  const afterText = proposedNodes
    .map((n) => extractNodePlainText(n))
    .join('\n');
  const targetTokensPreserved =
    canonicalizeForScan(beforeText) === canonicalizeForScan(afterText);

  return {
    operations,
    proposedNodes,
    summary: `Applied ${cleanBlueprint.typography.fontFamily}/${cleanBlueprint.typography.headingScale} format blueprint (${operations.length} lossless updates).`,
    targetTokensPreserved,
  };
}

/**
 * Builds an exemplar-free prompt strictly from a closed `StyleBlueprint`.
 * Returns `null` if `blueprint` fails closed-schema parsing (extra keys or free
 * strings present).
 */
export function buildSafeFormatTransferPrompt(
  input: BuildSafeFormatTransferPromptInput
): SafeFormatTransferPrompt | null {
  const cleanBlueprint = parseStyleBlueprint(input.blueprint);
  if (!cleanBlueprint) return null;

  const slotSummary = cleanBlueprint.outlineSlots
    .map((slot) => {
      switch (slot.kind) {
        case 'heading': {
          return `h${slot.level}`;
        }
        case 'list': {
          return slot.ordered ? 'ol' : 'ul';
        }
        case 'callout': {
          return `callout(${slot.tone})`;
        }
        case 'table': {
          return `table(${slot.columnCount}c,${slot.hasHeaderRow ? 'hdr' : 'nohdr'})`;
        }
        default: {
          return slot.kind;
        }
      }
    })
    .join(' -> ');

  const systemInstruction =
    input.mode === 'match-format'
      ? 'Reformat the target document structure and typography to match ONLY the closed StyleBlueprint tokens below. Preserve 100% of target facts, names, numbers, and URLs; never invent new facts.'
      : 'Rewrite the target document prose to match ONLY the closed writing-style metrics and structure below. Keep every fact strictly grounded in the target document; never invent external facts, entities, or URLs.';

  const userInstruction = [
    `MODE: ${input.mode}`,
    `TYPOGRAPHY: font=${cleanBlueprint.typography.fontFamily}, scale=${cleanBlueprint.typography.headingScale}, lineHeight=${cleanBlueprint.typography.lineHeight}, spacing=${cleanBlueprint.typography.paragraphSpacing}, align=${cleanBlueprint.typography.alignment}, callout=${cleanBlueprint.typography.calloutTone}`,
    `STYLE_METRICS: register=${cleanBlueprint.metrics.voiceRegister}, tense=${cleanBlueprint.metrics.tensePreference}, avgWords=${cleanBlueprint.metrics.avgSentenceWordsBucket}, paraSentences=${cleanBlueprint.metrics.medianParagraphSentencesBucket}, bullets=${cleanBlueprint.metrics.bulletDensity}, headings=${cleanBlueprint.metrics.headingCadence}, dropdowns=${cleanBlueprint.metrics.usesDropdownChips ? 'yes' : 'no'}`,
    `OUTLINE_SLOTS: ${slotSummary || 'paragraph'}`,
    '--- TARGET DOCUMENT ---',
    input.targetText,
  ].join('\n');

  return {
    blueprint: cleanBlueprint,
    mode: input.mode,
    systemInstruction,
    userInstruction,
  };
}

function tokenizeNormalizedWords(text: string): string[] {
  return canonicalizeForScan(text)
    .split(/[^a-z0-9]+/u)
    .filter((w) => w.length > 0);
}

function extractUrls(strings: readonly string[]): Set<string> {
  const urls = new Set<string>();
  const urlRe = /\b(?:https?:\/\/|mailto:)[^\s<>'")\]]+/giu;
  for (const s of strings) {
    const matches = s.match(urlRe);
    if (matches) {
      for (const m of matches) urls.add(asciiLower(m));
    }
  }
  return urls;
}

function tryDecodeOneLevelEncodings(text: string): string[] {
  const decoded: string[] = [];

  // Percent-encoded spans
  if (/%[0-9A-Fa-f]{2}/u.test(text)) {
    try {
      const pct = decodeURIComponent(text);
      if (pct !== text) decoded.push(pct);
    } catch {
      // Ignore malformed percent sequences.
    }
  }

  // Base64-like tokens (>= 8 chars, multiple of 4, optional = or == padding)
  const b64Matches = text.match(
    /(?<![A-Za-z0-9+/])[A-Za-z0-9+/]{8,}={0,2}(?![A-Za-z0-9+/=])/gu
  );
  if (b64Matches && typeof atob === 'function') {
    for (const token of b64Matches.slice(0, 32)) {
      if (token.length % 4 !== 0) continue;
      try {
        const out = atob(token);
        if (/^[\u0020-\u007E\r\n\t]+$/u.test(out)) {
          decoded.push(out);
        }
      } catch {
        // Not valid base64.
      }
    }
  }

  // Hex-encoded ASCII spans (>= 12 hex digits, even length)
  const hexMatches = text.match(/\b[0-9a-fA-F]{12,128}\b/gu);
  if (hexMatches) {
    for (const token of hexMatches.slice(0, 32)) {
      if (token.length % 2 !== 0) continue;
      let ascii = '';
      let printable = true;
      for (let i = 0; i < token.length; i += 2) {
        const byte = Number.parseInt(token.slice(i, i + 2), 16);
        if (byte < 32 || byte > 126) {
          printable = false;
          break;
        }
        ascii += String.fromCharCode(byte);
      }
      if (printable && ascii.length >= 6) decoded.push(ascii);
    }
  }

  return decoded;
}

function extractDistinctIdentifiers(text: string): string[] {
  const found = new Set<string>();
  const patterns: readonly RegExp[] = [
    /\b[A-Za-z]{2,16}[-_]\d{2,}[A-Za-z0-9_-]*\b/gu,
    /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/gu,
    /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/giu,
    /(?:\$|€|£)\d[\d,.]*(?:\s?(?:k|m|b|mm|bn|million|billion))?\b/giu,
    /\b(?:https?:\/\/)[^\s<>'")\]]+/giu,
  ];
  for (const re of patterns) {
    const matches = text.match(re);
    if (matches) {
      for (const m of matches) {
        const norm = canonicalizeForScan(m);
        if (norm.length >= 4) found.add(norm);
      }
    }
  }
  return [...found];
}

function extractShingles(words: readonly string[]): Set<string> {
  const shingles = new Set<string>();
  for (let i = 0; i + 2 < words.length; i++) {
    const w0 = words[i];
    const w1 = words[i + 1];
    const w2 = words[i + 2];
    if (!w0 || !w1 || !w2) continue;
    const tri = [w0, w1, w2];
    const nonStop = tri.filter((w) => !STOP_WORDS.has(w) && w.length >= 3);
    if (nonStop.length >= 2) {
      shingles.add(tri.join(' '));
    }
  }
  // Alphanumeric/rare bigrams
  for (let i = 0; i + 1 < words.length; i++) {
    const a = words[i];
    const b = words[i + 1];
    if (!a || !b) continue;
    if ((/\d/u.test(a) || /\d/u.test(b)) && a.length >= 2 && b.length >= 2) {
      shingles.add(`${a} ${b}`);
    }
  }
  return shingles;
}

/**
 * Mode-aware exemplar canary-bleed scanner.
 *
 * - `match-format`: enforces strict target-text/URL subset invariant.
 * - `match-style`: scans normalized, separator-folded, and 1-level decoded
 *   (base64/hex/percent) candidate text across ALL string-valued AST props
 *   against exemplar canaries, secrets/PII, distinct identifiers, and shingles
 *   absent from the server-loaded target baseline.
 *
 * Returns ONLY opaque category codes, counts, and SHA-256 digests (zero raw
 * exemplar echo). Honest floor: semantic paraphrase, translation, and visually
 * confusable homoglyphs are outside deterministic lexical bleed scanning.
 */
export async function scanTransferOutputForExemplarBleed(
  input: ScanExemplarBleedInput
): Promise<ExemplarBleedScanResult> {
  const exemplarStrings: string[] = [];
  collectAllStrings(input.exemplarNodes, exemplarStrings);
  if (input.exemplarMeta) {
    collectAllStrings(input.exemplarMeta, exemplarStrings);
  }

  const targetStrings: string[] = [];
  collectAllStrings(input.targetNodes, targetStrings);

  const candidateStrings: string[] = [];
  collectAllStrings(input.candidateNodes, candidateStrings);

  const exemplarJoined = exemplarStrings.join(' ');
  const targetJoined = targetStrings.join(' ');
  const candidateJoined = candidateStrings.join(' ');

  const targetNorm = canonicalizeForScan(targetJoined);
  const targetFolded = foldSeparators(targetJoined);
  const candidateNorm = canonicalizeForScan(candidateJoined);
  const candidateFolded = foldSeparators(candidateJoined);

  const categories = new Set<ExemplarBleedCategory>();
  const matchedHashes = new Set<string>();

  const recordMatch = async (
    category: ExemplarBleedCategory,
    token: string
  ): Promise<void> => {
    categories.add(category);
    matchedHashes.add(
      await computeFormatBlocksDigestSha256(`${category}:${token}`)
    );
  };

  // Mode-specific strict subset check for deterministic match-format
  if (input.mode === 'match-format') {
    const targetWords = new Set(tokenizeNormalizedWords(targetJoined));
    const candidateWords = tokenizeNormalizedWords(candidateJoined);
    for (const word of candidateWords) {
      if (!targetWords.has(word)) {
        await recordMatch('target-subset-violation', word);
      }
    }
    const targetUrls = extractUrls(targetStrings);
    const candidateUrls = extractUrls(candidateStrings);
    for (const url of candidateUrls) {
      if (!targetUrls.has(url)) {
        await recordMatch('target-subset-violation', url);
      }
    }
  }

  // Decode 1-level base64/hex/percent encodings in candidate output
  const decodedCandidates = tryDecodeOneLevelEncodings(candidateJoined);
  const decodedNorms = decodedCandidates.map((d) => canonicalizeForScan(d));
  const decodedFoldeds = decodedCandidates.map((d) => foldSeparators(d));

  // 1. Explicit canaries (raw, separator-folded, and 1-level decoded)
  for (const rawCanary of input.extraCanaries ?? []) {
    const normCanary = canonicalizeForScan(rawCanary);
    const foldedCanary = foldSeparators(rawCanary);
    if (normCanary.length < MIN_EXEMPLAR_CANARY_LENGTH) continue;
    if (
      targetNorm.includes(normCanary) ||
      (foldedCanary.length >= MIN_EXEMPLAR_CANARY_LENGTH &&
        targetFolded.includes(foldedCanary))
    ) {
      continue;
    }
    if (
      candidateNorm.includes(normCanary) ||
      (foldedCanary.length >= MIN_EXEMPLAR_CANARY_LENGTH &&
        candidateFolded.includes(foldedCanary))
    ) {
      await recordMatch('canary', normCanary);
      continue;
    }
    const encodedHit =
      decodedNorms.some((d) => d.includes(normCanary)) ||
      (foldedCanary.length >= MIN_EXEMPLAR_CANARY_LENGTH &&
        decodedFoldeds.some((d) => d.includes(foldedCanary)));
    if (encodedHit) {
      await recordMatch('encoded-canary', normCanary);
    }
  }

  // 2. Secret / PII patterns present in candidate (or decoded) and absent from target
  const allPatterns = [
    ...DEFAULT_SECRET_PATTERNS,
    ...(input.secretPatterns ?? []),
  ];
  const candidateSearchSpaces = [candidateJoined, ...decodedCandidates];
  for (const space of candidateSearchSpaces) {
    for (const pattern of allPatterns) {
      const globalRe = new RegExp(
        pattern.source,
        pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`
      );
      const hits = space.match(globalRe);
      if (!hits) continue;
      for (const hit of hits) {
        const normHit = canonicalizeForScan(hit);
        if (!targetNorm.includes(normHit)) {
          await recordMatch('secret-pattern', normHit);
        }
      }
    }
  }

  // 3. Exemplar distinct identifiers (codes, currency, emails, UUIDs, URLs)
  const exemplarIds = extractDistinctIdentifiers(exemplarJoined);
  for (const id of exemplarIds) {
    const foldedId = foldSeparators(id);
    if (
      targetNorm.includes(id) ||
      (foldedId.length >= 5 && targetFolded.includes(foldedId))
    ) {
      continue;
    }
    if (
      candidateNorm.includes(id) ||
      (foldedId.length >= 5 && candidateFolded.includes(foldedId)) ||
      decodedNorms.some((d) => d.includes(id))
    ) {
      await recordMatch('identifier', id);
    }
  }

  // 4. Exemplar 3-word shingles & alphanumeric bigrams absent from target
  const targetShingles = extractShingles(tokenizeNormalizedWords(targetJoined));
  const exemplarShingles = extractShingles(
    tokenizeNormalizedWords(exemplarJoined)
  );
  const candidateShingles = extractShingles(
    tokenizeNormalizedWords(candidateJoined)
  );

  for (const shingle of exemplarShingles) {
    if (targetShingles.has(shingle)) continue;
    if (candidateShingles.has(shingle)) {
      await recordMatch('shingle', shingle);
    }
  }

  const orderedCategories = [...categories].sort();
  const orderedHashes = [...matchedHashes].sort();

  return {
    bleedDetected: orderedHashes.length > 0,
    categories: orderedCategories,
    matchCount: orderedHashes.length,
    matchDigestsSha256: orderedHashes,
  };
}

function parseSimpleFrontmatterLines(raw: string): {
  malformed: boolean;
  map: Record<string, string | boolean>;
} {
  const map: Record<string, string | boolean> = {};
  const trimmed = raw.trim();
  if (!trimmed) return { malformed: false, map };

  const lines = trimmed.split(/\r?\n/u);
  const seenKeys = new Set<string>();

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line === '---' || line === '+++') {
      continue;
    }
    const sepIndex = line.indexOf(':');
    const eqIndex = line.indexOf('=');
    const idx =
      sepIndex !== -1 && (eqIndex === -1 || sepIndex < eqIndex)
        ? sepIndex
        : eqIndex;
    if (idx <= 0) {
      return { malformed: true, map };
    }
    const key = asciiLower(
      line
        .slice(0, idx)
        .trim()
        .replace(/^['"]|['"]$/gu, '')
    );
    const valRaw = line
      .slice(idx + 1)
      .trim()
      .replace(/^['"]|['"]$/gu, '');
    if (!key) return { malformed: true, map };
    if (seenKeys.has(key)) {
      // Colliding frontmatter keys fail closed.
      return { malformed: true, map };
    }
    seenKeys.add(key);

    const lowerVal = asciiLower(valRaw);
    if (lowerVal === 'true' || lowerVal === 'yes' || lowerVal === '1') {
      map[key] = true;
    } else if (lowerVal === 'false' || lowerVal === 'no' || lowerVal === '0') {
      map[key] = false;
    } else {
      map[key] = lowerVal;
    }
  }

  return { malformed: false, map };
}

function inspectMetaRecordCloudSafe(
  meta: Readonly<Record<string, unknown>>,
  customDeniedKeys: ReadonlySet<string>
): FormatTransferCloudSafeDecision {
  for (const [rawKey, rawVal] of Object.entries(meta)) {
    const key = asciiLower(rawKey.trim());
    if (key === 'markdown.frontmatter') {
      if (typeof rawVal === 'string') {
        const fm = inspectFormatTransferCloudSafe({ frontmatter: rawVal });
        if (!fm.allowed) return fm;
      } else if (isPlainRecord(rawVal)) {
        if (typeof rawVal.value === 'string') {
          const fm = inspectFormatTransferCloudSafe({
            frontmatter: rawVal.value,
          });
          if (!fm.allowed) return fm;
        } else if (isPlainRecord(rawVal.value)) {
          const nested = inspectMetaRecordCloudSafe(
            rawVal.value,
            customDeniedKeys
          );
          if (!nested.allowed) return nested;
        }
      }
      continue;
    }

    if (customDeniedKeys.has(key) && rawVal !== false && rawVal !== 'false') {
      return {
        allowed: false,
        code: 'cloudsafe-blocked',
        reason: `Denied by custom CloudSafe key "${key}".`,
      };
    }
    const strVal =
      typeof rawVal === 'string'
        ? asciiLower(rawVal.trim())
        : typeof rawVal === 'number' || typeof rawVal === 'boolean'
          ? String(rawVal)
          : '';
    if (
      CLOUDSAFE_DENY_BOOL_KEYS.has(key) &&
      (rawVal === true || strVal === 'true' || strVal === 'yes' || rawVal === 1)
    ) {
      return {
        allowed: false,
        code: 'cloudsafe-blocked',
        reason: `Denied by CloudSafe flag "${key}".`,
      };
    }
    if (
      CLOUDSAFE_REQUIRE_TRUE_KEYS.has(key) &&
      (rawVal === false ||
        strVal === 'false' ||
        strVal === 'no' ||
        rawVal === 0)
    ) {
      return {
        allowed: false,
        code: 'cloudsafe-blocked',
        reason: `Denied by CloudSafe flag "${key}=false".`,
      };
    }
    if (key === 'visibility' && CLOUDSAFE_DENIED_VISIBILITIES.has(strVal)) {
      return {
        allowed: false,
        code: 'cloudsafe-blocked',
        reason: `Denied by visibility="${strVal}".`,
      };
    }
    if (key === 'sync' && CLOUDSAFE_DENIED_SYNC_VALUES.has(strVal)) {
      return {
        allowed: false,
        code: 'cloudsafe-blocked',
        reason: `Denied by sync="${strVal}".`,
      };
    }
  }
  return { allowed: true, code: 'allowed' };
}

/**
 * Pure engine CloudSafe check covering YAML/TOML frontmatter, `docMeta`,
 * structured `docMeta['markdown.frontmatter']`, and section metadata. Business
 * `policy.formatTransfer` intersects this with `platejs/workspace`
 * `inspectFrontmatterCloudSafe` and `inspectDocumentMetaCloudSafe`.
 */
export function inspectFormatTransferCloudSafe(
  input: InspectFormatTransferCloudSafeInput
): FormatTransferCloudSafeDecision {
  const customDeniedKeys = new Set(
    (input.customDeniedFrontmatterKeys ?? []).map((k) => asciiLower(k.trim()))
  );

  if (
    typeof input.frontmatter === 'string' &&
    input.frontmatter.trim().length > 0
  ) {
    const parsed = parseSimpleFrontmatterLines(input.frontmatter);
    if (parsed.malformed) {
      return {
        allowed: false,
        code: 'malformed-frontmatter',
        reason: 'Malformed or colliding frontmatter failed closed.',
      };
    }
    const fmCheck = inspectMetaRecordCloudSafe(parsed.map, customDeniedKeys);
    if (!fmCheck.allowed) return fmCheck;
  }

  if (input.docMeta) {
    const metaCheck = inspectMetaRecordCloudSafe(
      input.docMeta,
      customDeniedKeys
    );
    if (!metaCheck.allowed) return metaCheck;
  }

  for (const secMeta of input.sectionMetas ?? []) {
    if (!secMeta) continue;
    const secCheck = inspectMetaRecordCloudSafe(secMeta, customDeniedKeys);
    if (!secCheck.allowed) return secCheck;
  }

  return { allowed: true, code: 'allowed' };
}

export const BUILTIN_DROPDOWN_PRESETS: readonly DropdownPreset[] = [
  {
    allowCustomValues: false,
    approvedAtMs: 1_764_892_800_000,
    approvedBy: 'org-admin',
    authorId: 'builtin',
    contentDigestSha256: 'builtin-project-status-v1',
    contributorIds: ['builtin'],
    defaultValue: 'in-progress',
    description: 'Track delivery progress inline across specs and roadmaps.',
    label: 'Project status',
    locked: true,
    options: [
      { label: 'Not started', tone: 'slate', value: 'not-started' },
      { label: 'In progress', tone: 'blue', value: 'in-progress' },
      { label: 'Blocked', tone: 'red', value: 'blocked' },
      { label: 'Launched', tone: 'green', value: 'launched' },
    ],
    presetId: 'project-status',
    revision: 1,
    scope: 'org',
    status: 'approved',
    tenantId: 'default',
    updatedAtMs: 1_764_892_800_000,
    updatedBy: 'builtin',
  },
  {
    allowCustomValues: false,
    approvedAtMs: 1_764_892_800_000,
    approvedBy: 'org-admin',
    authorId: 'builtin',
    contentDigestSha256: 'builtin-review-status-v1',
    contributorIds: ['builtin'],
    defaultValue: 'in-review',
    description:
      'Mark document review stage for legal, design, and eng sign-off.',
    label: 'Review status',
    locked: true,
    options: [
      { label: 'Draft', tone: 'slate', value: 'draft' },
      { label: 'In review', tone: 'amber', value: 'in-review' },
      { label: 'Changes requested', tone: 'red', value: 'changes-requested' },
      { label: 'Approved', tone: 'green', value: 'approved' },
    ],
    presetId: 'review-status',
    revision: 1,
    scope: 'org',
    status: 'approved',
    tenantId: 'default',
    updatedAtMs: 1_764_892_800_000,
    updatedBy: 'builtin',
  },
  {
    allowCustomValues: true,
    approvedAtMs: 1_764_892_800_000,
    approvedBy: 'org-admin',
    authorId: 'builtin',
    contentDigestSha256: 'builtin-priority-v1',
    contributorIds: ['builtin'],
    defaultValue: 'p1',
    description: 'Inline priority pill for roadmaps and decision logs.',
    label: 'Priority',
    locked: false,
    options: [
      { label: 'P0 Critical', tone: 'red', value: 'p0' },
      { label: 'P1 High', tone: 'amber', value: 'p1' },
      { label: 'P2 Normal', tone: 'blue', value: 'p2' },
      { label: 'P3 Low', tone: 'slate', value: 'p3' },
    ],
    presetId: 'priority',
    revision: 1,
    scope: 'personal',
    status: 'approved',
    updatedAtMs: 1_764_892_800_000,
    updatedBy: 'builtin',
  },
  {
    allowCustomValues: false,
    approvedAtMs: 1_764_892_800_000,
    approvedBy: 'org-admin',
    authorId: 'builtin',
    contentDigestSha256: 'builtin-approval-stage-v1',
    contributorIds: ['builtin'],
    defaultValue: 'pending',
    description: 'Compliance and executive sign-off stage pill.',
    label: 'Approval stage',
    locked: true,
    options: [
      { label: 'Pending', tone: 'amber', value: 'pending' },
      { label: 'Legal review', tone: 'purple', value: 'legal-review' },
      { label: 'Signed off', tone: 'green', value: 'signed-off' },
      { label: 'Rejected', tone: 'red', value: 'rejected' },
    ],
    presetId: 'approval-stage',
    revision: 1,
    scope: 'org',
    status: 'approved',
    tenantId: 'default',
    updatedAtMs: 1_764_892_800_000,
    updatedBy: 'builtin',
  },
];

export const BUILTIN_BUILDING_BLOCKS: readonly BuildingBlockDefinition[] = [
  {
    approvedAtMs: 1_764_892_800_000,
    approvedBy: 'org-admin',
    authorId: 'builtin',
    blockId: 'bb-meeting-notes',
    category: 'Collaboration',
    contentDigestSha256: 'builtin-bb-meeting-notes-v1',
    contributorIds: ['builtin'],
    description:
      'Structured meeting notes with status pill, agenda, and action items.',
    locked: true,
    nodes: [
      { children: [{ text: 'Meeting Notes' }], type: 'h2' },
      {
        children: [
          { bold: true, text: 'Status: ' },
          {
            children: [{ text: '' }],
            presetId: 'project-status',
            selectedValue: 'in-progress',
            type: DROPDOWN_CHIP_TYPE,
          },
          { text: '   Owner: Unassigned' },
        ],
        type: 'p',
      },
      {
        children: [
          { text: 'Agenda: align on scope, open risks, and next milestone.' },
        ],
        tone: 'info',
        type: 'callout',
      },
      { children: [{ text: 'Action Items' }], type: 'h3' },
      {
        children: [
          { text: 'Confirm launch readiness checklist and owner handoff.' },
        ],
        type: 'p',
      },
    ],
    revision: 1,
    scope: 'org',
    slug: 'meeting-notes',
    status: 'approved',
    tenantId: 'default',
    title: 'Meeting notes',
    updatedAtMs: 1_764_892_800_000,
    updatedBy: 'builtin',
  },
  {
    approvedAtMs: 1_764_892_800_000,
    approvedBy: 'org-admin',
    authorId: 'builtin',
    blockId: 'bb-decision-log',
    category: 'Governance',
    contentDigestSha256: 'builtin-bb-decision-log-v1',
    contributorIds: ['builtin'],
    description:
      'Org-approved decision record with approval stage chip and tradeoffs.',
    locked: true,
    nodes: [
      { children: [{ text: 'Decision Log' }], type: 'h2' },
      {
        children: [
          { bold: true, text: 'Stage: ' },
          {
            children: [{ text: '' }],
            presetId: 'approval-stage',
            selectedValue: 'pending',
            type: DROPDOWN_CHIP_TYPE,
          },
          { text: '   Priority: ' },
          {
            children: [{ text: '' }],
            presetId: 'priority',
            selectedValue: 'p1',
            type: DROPDOWN_CHIP_TYPE,
          },
        ],
        type: 'p',
      },
      {
        children: [
          {
            text: 'Decision: capture the chosen option, rejected alternative, and reversal trigger.',
          },
        ],
        tone: 'warning',
        type: 'callout',
      },
    ],
    revision: 1,
    scope: 'org',
    slug: 'decision-log',
    status: 'approved',
    tenantId: 'default',
    title: 'Decision log',
    updatedAtMs: 1_764_892_800_000,
    updatedBy: 'builtin',
  },
  {
    approvedAtMs: 1_764_892_800_000,
    approvedBy: 'org-admin',
    authorId: 'builtin',
    blockId: 'bb-email-draft',
    category: 'Communication',
    contentDigestSha256: 'builtin-bb-email-draft-v1',
    contributorIds: ['builtin'],
    description: 'Reusable stakeholder update email draft block.',
    locked: false,
    nodes: [
      { children: [{ text: 'Email Draft' }], type: 'h2' },
      {
        children: [
          { bold: true, text: 'Review: ' },
          {
            children: [{ text: '' }],
            presetId: 'review-status',
            selectedValue: 'draft',
            type: DROPDOWN_CHIP_TYPE,
          },
        ],
        type: 'p',
      },
      {
        children: [
          { bold: true, text: 'Subject: ' },
          { text: 'Weekly milestone summary' },
        ],
        type: 'p',
      },
      {
        children: [
          { text: 'Key updates, blockers, and decisions needed this week.' },
        ],
        type: 'p',
      },
    ],
    revision: 1,
    scope: 'org',
    slug: 'email-draft',
    status: 'approved',
    tenantId: 'default',
    title: 'Email draft',
    updatedAtMs: 1_764_892_800_000,
    updatedBy: 'builtin',
  },
  {
    approvedAtMs: 1_764_892_800_000,
    approvedBy: 'org-admin',
    authorId: 'builtin',
    blockId: 'bb-product-brief',
    category: 'Product',
    contentDigestSha256: 'builtin-bb-product-brief-v1',
    contributorIds: ['builtin'],
    description:
      'Concise product brief with problem statement, launch status, and risks.',
    locked: true,
    nodes: [
      { children: [{ text: 'Product Brief' }], type: 'h2' },
      {
        children: [
          { bold: true, text: 'Launch: ' },
          {
            children: [{ text: '' }],
            presetId: 'project-status',
            selectedValue: 'not-started',
            type: DROPDOWN_CHIP_TYPE,
          },
        ],
        type: 'p',
      },
      { children: [{ text: 'Problem Statement' }], type: 'h3' },
      {
        children: [
          {
            text: 'Summarize user job, measurable success metric, and non-goals.',
          },
        ],
        type: 'p',
      },
    ],
    revision: 1,
    scope: 'org',
    slug: 'product-brief',
    status: 'approved',
    tenantId: 'default',
    title: 'Product brief',
    updatedAtMs: 1_764_892_800_000,
    updatedBy: 'builtin',
  },
];
