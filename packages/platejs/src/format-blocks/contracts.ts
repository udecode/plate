import { canonicalJson, bytesToHex } from '../internal/engine-kit';

/** Schema version used to write and validate stored style blueprints. */
export const FORMAT_BLOCKS_ENGINE_VERSION = '1' as const;

/** Canonical Plate element type string (`dropdownChip`) for inline status dropdown pills. */
export const DROPDOWN_CHIP_TYPE = 'dropdownChip' as const;

/** Maximum number of selectable options permitted in a dropdown chip or org preset. */
export const MAX_DROPDOWN_OPTIONS = 24;

/** Maximum total AST node count allowed inside a sanitized Building Block. */
export const MAX_BUILDING_BLOCK_NODES = 120;

/** Maximum AST nesting depth allowed inside a sanitized Building Block. */
export const MAX_BUILDING_BLOCK_DEPTH = 8;

/** Maximum serialized byte size allowed for a Building Block payload. */
export const MAX_BUILDING_BLOCK_BYTES = 65_536;

/** Maximum number of structural layout slots captured in a `StyleBlueprint`. */
export const MAX_STYLE_BLUEPRINT_SLOTS = 32;

/** Minimum character length required for exemplar canary tokens during bleed detection. */
export const MIN_EXEMPLAR_CANARY_LENGTH = 6;

/** Default author identifier (`agent:format-transfer`) attributed to format-transfer tracked proposals. */
export const FORMAT_TRANSFER_DEFAULT_AUTHOR_ID =
  'agent:format-transfer' as const;

/** Semantic color tone token for a dropdown status option pill. */
export type DropdownChipTone =
  | 'amber'
  | 'blue'
  | 'green'
  | 'pink'
  | 'purple'
  | 'red'
  | 'slate'
  | 'teal';

/** Ownership scope (`org` or `personal`) of a reusable Building Block. */
export type BuildingBlockScope = 'org' | 'personal';

/** Lifecycle governance status (`draft`, `approved`, or `deprecated`) of an org Building Block or preset. */
export type BuildingBlockStatus = 'approved' | 'deprecated' | 'draft';

/** UI dock layout mode (`bottom-bar` or `side-panel`) for the Format AI composer. */
export type FormatComposerDockMode = 'bottom-bar' | 'side-panel';

/** Style transfer mode: deterministic structure transfer (`match-format`) or BYOK prose rewrite (`match-style`). */
export type FormatTransferMode = 'match-format' | 'match-style';

/** Closed voice register classification extracted into a `StyleBlueprint` (`concise`, `executive`, `narrative`, or `technical`). */
export type StyleVoiceRegister =
  | 'concise'
  | 'executive'
  | 'narrative'
  | 'technical';

/** Closed tense preference (`active` or `neutral`) recorded in a `StyleBlueprint`. */
export type StyleTensePreference = 'active' | 'neutral';

/** Closed callout styling tone captured in a `StyleBlueprint`. */
export type StyleCalloutTone = 'info' | 'neutral' | 'success' | 'warning';

/** Single selectable option inside a dropdown chip with value, display label, and semantic tone. */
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

/** Governed reusable dropdown preset definition with approval metadata, options, and lock state. */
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

/** Governed reusable document snippet definition with sanitized nodes, scope, and approval metadata. */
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

/** Closed structural block-slot descriptor captured from an exemplar document without copying exemplar text. */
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

/** Closed typography and alignment styling tokens extracted into a `StyleBlueprint`. */
export interface StyleTypographyTokens {
  readonly alignment: 'justify' | 'left';
  readonly calloutTone: StyleCalloutTone;
  readonly fontFamily: 'mono' | 'sans' | 'serif';
  readonly headingScale: 'compact' | 'editorial' | 'standard';
  readonly lineHeight: 'normal' | 'relaxed' | 'tight';
  readonly paragraphSpacing: 'compact' | 'normal' | 'spacious';
}

/** Bucketed non-identifying prose rhythm metrics (sentence length, bullet density) captured in a `StyleBlueprint`. */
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

/** Outcome of allowlist-sanitizing Building Block nodes, including sanitized AST or refusal reason code. */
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

/** Caller role (`viewer`, `member`, `editor`, `admin`, or `owner`) evaluated by Building Block and preset governance rules. */
export type GovernanceActorRole =
  | 'admin'
  | 'editor'
  | 'member'
  | 'owner'
  | 'viewer';

/** Inputs for authorizing Building Block create, update, approve, lock, unlock, or deprecate actions. */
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

/** Decision payload approving or denying a Building Block governance mutation. */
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

/** Inputs for authorizing dropdown preset create, update, approve, lock, unlock, or deprecate actions. */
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

/** Decision payload approving or denying a dropdown preset governance mutation. */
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

/** Single structural transformation step produced when applying a `StyleBlueprint` to target blocks. */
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

/** Inputs for deterministically applying a `StyleBlueprint` to target document nodes. */
export interface ApplyStyleBlueprintInput {
  readonly blueprint: StyleBlueprint;
  readonly includeNeutralStatusRow?: boolean;
  readonly statusPresetId?: string;
  readonly targetNodes: ReadonlyArray<Record<string, unknown>>;
}

/** Lossless format-transfer plan containing transformation operations and proposed document nodes. */
export interface StyleBlueprintApplyPlan {
  readonly operations: readonly StyleBlueprintApplyOp[];
  readonly proposedNodes: ReadonlyArray<Record<string, unknown>>;
  readonly summary: string;
  readonly targetTokensPreserved: boolean;
}

/** Inputs for constructing a bounded, structure-only system and user prompt for BYOK style transfer. */
export interface BuildSafeFormatTransferPromptInput {
  readonly blueprint: unknown;
  readonly mode: FormatTransferMode;
  readonly targetText: string;
}

/** Validated style-transfer prompt payload carrying only the closed `StyleBlueprint` and target text. */
export interface SafeFormatTransferPrompt {
  readonly blueprint: StyleBlueprint;
  readonly mode: FormatTransferMode;
  readonly systemInstruction: string;
  readonly userInstruction: string;
}

/** Classification of detected exemplar data leakage (`canary`, `encoded-canary`, `identifier`, `secret-pattern`, `shingle`, or `target-subset-violation`). */
export type ExemplarBleedCategory =
  | 'canary'
  | 'encoded-canary'
  | 'identifier'
  | 'secret-pattern'
  | 'shingle'
  | 'target-subset-violation';

/** Inputs for scanning candidate format-transfer output against exemplar text, metadata, and canaries. */
export interface ScanExemplarBleedInput {
  readonly candidateNodes: readonly unknown[];
  readonly exemplarMeta?: Readonly<Record<string, unknown>> | null;
  readonly exemplarNodes: readonly unknown[];
  readonly extraCanaries?: readonly string[];
  readonly mode: FormatTransferMode;
  readonly secretPatterns?: readonly RegExp[];
  readonly targetNodes: readonly unknown[];
}

/** Scan result reporting whether exemplar bleed was detected and which leak categories triggered. */
export interface ExemplarBleedScanResult {
  readonly bleedDetected: boolean;
  readonly categories: readonly ExemplarBleedCategory[];
  readonly matchCount: number;
  readonly matchDigestsSha256: readonly string[];
}

/** Inputs for fail-closed CloudSafe inspection of document metadata and frontmatter before BYOK style transfer. */
export interface InspectFormatTransferCloudSafeInput {
  readonly customDeniedFrontmatterKeys?: readonly string[];
  readonly docMeta?: Readonly<Record<string, unknown>> | null;
  readonly frontmatter?: string | null;
  readonly sectionMetas?: ReadonlyArray<
    Readonly<Record<string, unknown>> | null | undefined
  >;
}

/** Fail-closed CloudSafe decision permitting or blocking cloud style-transfer egress. */
export interface FormatTransferCloudSafeDecision {
  readonly allowed: boolean;
  readonly code: 'allowed' | 'cloudsafe-blocked' | 'malformed-frontmatter';
  readonly reason?: string;
}

export const FORBIDDEN_OBJECT_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

export const DEFAULT_SECRET_PATTERNS: readonly RegExp[] = [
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

export function hasExactKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>
): boolean {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) return false;
  }
  return true;
}

export function asciiLower(text: string): string {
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

export function canonicalizeForScan(text: string): string {
  return asciiLower(stripInvisibleChars(text.normalize('NFKC')))
    .replace(/\s+/gu, ' ')
    .trim();
}

export function foldSeparators(text: string): string {
  return canonicalizeForScan(text).replace(/[^a-z0-9]+/gu, '');
}

/** Serializes a JSON value with deterministically sorted object keys for digest and HMAC computation. */
export function canonicalFormatBlocksJson(value: unknown): string {
  return canonicalJson(value);
}

/** Computes a lowercase hexadecimal SHA-256 digest of a canonicalized format-blocks payload. */
export async function computeFormatBlocksDigestSha256(
  value: unknown
): Promise<string> {
  const payload =
    typeof value === 'string' ? value : canonicalFormatBlocksJson(value);
  const data = new TextEncoder().encode(payload);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return bytesToHex(new Uint8Array(digest));
}

/** Computes an HMAC-SHA-256 binding tag tying a style blueprint to a specific exemplar document revision and scope. */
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

export function deepCloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
