/**
 * Pure, zero-import, Web-Standard (ES2023 + DOM) dual-target compiler for
 * Plate Bento newsletters and emails. Shared byte-for-byte across MIT, Pro
 * (`@plate-pro/emailpress`), and Business (`@plate-business/security-kernel`).
 */

export type EmailPressChannel = 'email' | 'rss' | 'text' | 'web';

export type EmailPressAudienceChannels = 'both' | 'email' | 'web';

export type EmailPressAudience = Readonly<{
  channels?: EmailPressAudienceChannels;
  minTier?: string;
  tiers?: readonly string[];
}>;

export type BentoCardSurface =
  | 'accent'
  | 'dark'
  | 'default'
  | 'outline'
  | 'subtle';

export type BentoCardPadding = 'lg' | 'md' | 'sm';

export type BentoCardRadius = 'lg' | 'md' | 'none';

export type BentoCardStyle = Readonly<{
  accentColor?: string;
  badge?: string;
  padding?: BentoCardPadding;
  radius?: BentoCardRadius;
  surface?: BentoCardSurface;
}>;

export type EmailPressJsonNode = Readonly<Record<string, unknown>>;

export type EmailPressDocument = Readonly<{
  children: readonly EmailPressJsonNode[];
  meta?: Readonly<Record<string, unknown>>;
  records?: Readonly<Record<string, unknown>>;
  roots?: Readonly<Record<string, readonly EmailPressJsonNode[]>>;
}>;

export type EmailPressWarning = Readonly<{
  code:
    | 'GMAIL_CLIP_EXCEEDED'
    | 'HIGH_COLUMN_COUNT'
    | 'IMAGE_MISSING_ALT'
    | 'NESTED_MSO_GUARD'
    | 'NODE_LIMIT_REACHED'
    | 'UNSAFE_URL_STRIPPED';
  detail: string;
  severity: 'error' | 'warning';
}>;

export type PruneForAudienceOptions = Readonly<{
  channel: EmailPressChannel;
  maxDepth?: number;
  maxNodes?: number;
  paywallBehavior?: 'cta' | 'omit';
  preserveSingleColumnCard?: boolean;
  stripAudienceMetadata?: boolean;
  stripLegacyReviewMarks?: boolean;
  tier: string;
  tierOrder?: readonly string[];
}>;

export type PruneForAudienceStats = Readonly<{
  paywallTruncated: boolean;
  strippedBlockCount: number;
  strippedChannelBlockCount: number;
  strippedFootnoteCount: number;
  strippedMalformedAudienceCount: number;
  strippedTierBlockCount: number;
}>;

export type PruneForAudienceResult = Readonly<{
  document: Readonly<{ children: readonly EmailPressJsonNode[] }>;
  paywallNode?: EmailPressJsonNode;
  stats: PruneForAudienceStats;
}>;

export type RenderStaticEmailHtmlOptions = Readonly<{
  accentColor?: string;
  allowHttpUrls?: boolean;
  allowedLinkHosts?: readonly string[];
  allowedMediaHosts?: readonly string[];
  containerWidthPx?: number;
  footerAddress?: string;
  fromName?: string;
  gutterPx?: number;
  lang?: string;
  paywallBehavior?: 'cta' | 'omit';
  /** Caller already ran `pruneForAudience` (e.g. Business tagged intersection). Still rejects unprojected `authored` marks. */
  prePruned?: boolean;
  preheader?: string;
  publicationName?: string;
  rejectCrlfHeaders?: boolean;
  replyTo?: string;
  subject?: string;
  tier?: string;
  tierOrder?: readonly string[];
  unsubscribeMailto?: string;
  unsubscribeUrl?: string;
  viewInBrowserUrl?: string;
}>;

export type CompiledEmailHeaders = Readonly<{
  'List-Unsubscribe'?: string;
  'List-Unsubscribe-Post'?: 'List-Unsubscribe=One-Click';
  'Reply-To'?: string;
  Subject: string;
}>;

export type CompiledEmailHtmlResult = Readonly<{
  byteLength: number;
  clippedByGmail: boolean;
  document: Readonly<{ children: readonly EmailPressJsonNode[] }>;
  gmailClipLimitBytes: number;
  headers: CompiledEmailHeaders;
  headroomBytes: number;
  html: string;
  preheader: string;
  stats: PruneForAudienceStats;
  text: string;
  warnings: readonly EmailPressWarning[];
}>;

export type CompileWebHtmlOptions = Readonly<{
  accentColor?: string;
  allowHttpUrls?: boolean;
  allowedLinkHosts?: readonly string[];
  allowedMediaHosts?: readonly string[];
  canonicalUrl?: string;
  paywallBehavior?: 'cta' | 'omit';
  prePruned?: boolean;
  publicationName?: string;
  tier?: string;
  tierOrder?: readonly string[];
  title?: string;
}>;

export type CompiledWebHtmlResult = Readonly<{
  byteLength: number;
  document: Readonly<{ children: readonly EmailPressJsonNode[] }>;
  html: string;
  stats: PruneForAudienceStats;
  text: string;
  warnings: readonly EmailPressWarning[];
}>;

export type CompileRssHtmlOptions = Readonly<{
  allowHttpUrls?: boolean;
  allowedLinkHosts?: readonly string[];
  allowedMediaHosts?: readonly string[];
  guid?: string;
  link?: string;
  paywallBehavior?: 'cta' | 'omit';
  prePruned?: boolean;
  pubDate?: string;
  tier?: string;
  tierOrder?: readonly string[];
  title?: string;
}>;

export type CompiledRssHtmlResult = Readonly<{
  byteLength: number;
  document: Readonly<{ children: readonly EmailPressJsonNode[] }>;
  html: string;
  itemXml: string;
  stats: PruneForAudienceStats;
  text: string;
  warnings: readonly EmailPressWarning[];
}>;

export type CompileEmailPressIssueOptions = Readonly<{
  accentColor?: string;
  allowHttpUrls?: boolean;
  allowedLinkHosts?: readonly string[];
  allowedMediaHosts?: readonly string[];
  canonicalUrl?: string;
  containerWidthPx?: number;
  footerAddress?: string;
  fromName?: string;
  guid?: string;
  gutterPx?: number;
  lang?: string;
  paywallBehavior?: 'cta' | 'omit';
  preheader?: string;
  pubDate?: string;
  publicationName?: string;
  rejectCrlfHeaders?: boolean;
  replyTo?: string;
  subject?: string;
  tier?: string;
  tierOrder?: readonly string[];
  title?: string;
  unsubscribeMailto?: string;
  unsubscribeUrl?: string;
  viewInBrowserUrl?: string;
}>;

export type CompiledEmailPressIssue = Readonly<{
  email: CompiledEmailHtmlResult;
  rss: CompiledRssHtmlResult;
  tier: string;
  warnings: readonly EmailPressWarning[];
  web: CompiledWebHtmlResult;
}>;

export const DEFAULT_TIER_ORDER = ['public', 'free', 'paid'] as const;
export const GMAIL_CLIP_LIMIT_BYTES = 102_400;
export const EMAILPRESS_DEFAULT_CONTAINER_WIDTH_PX = 600;
export const EMAILPRESS_DEFAULT_GUTTER_PX = 12;

const MAX_DEFAULT_DEPTH = 24;
const MAX_DEFAULT_NODES = 20_000;
const MIN_COLUMN_WIDTH_PX = 80;
const MAX_MSO_FONT_WIDTH_PCT = 500;

const BLOCKED_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const VALID_AUDIENCE_KEYS = new Set(['channels', 'minTier', 'tiers']);
const VALID_AUDIENCE_CHANNELS = new Set<EmailPressAudienceChannels>([
  'both',
  'email',
  'web',
]);
const VALID_BENTO_KEYS = new Set([
  'accentColor',
  'badge',
  'padding',
  'radius',
  'surface',
]);
const VALID_BENTO_SURFACES = new Set<BentoCardSurface>([
  'accent',
  'dark',
  'default',
  'outline',
  'subtle',
]);
const VALID_BENTO_PADDINGS = new Set<BentoCardPadding>(['lg', 'md', 'sm']);
const VALID_BENTO_RADII = new Set<BentoCardRadius>(['lg', 'md', 'none']);

const NAMED_CSS_COLORS = new Set([
  'amber',
  'black',
  'blue',
  'coral',
  'crimson',
  'cyan',
  'darkblue',
  'darkgreen',
  'darkred',
  'dimgray',
  'gold',
  'gray',
  'green',
  'grey',
  'indigo',
  'ivory',
  'lavender',
  'lightgray',
  'lightgrey',
  'lime',
  'magenta',
  'maroon',
  'navy',
  'olive',
  'orange',
  'orchid',
  'pink',
  'plum',
  'purple',
  'rebeccapurple',
  'red',
  'royalblue',
  'salmon',
  'seagreen',
  'silver',
  'skyblue',
  'slateblue',
  'slategray',
  'snow',
  'steelblue',
  'tan',
  'teal',
  'tomato',
  'transparent',
  'turquoise',
  'violet',
  'white',
  'whitesmoke',
  'yellow',
]);

const HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const RGB_COLOR_RE =
  /^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/i;
const TIER_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/i;
const MAILTO_ADDR_RE =
  /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;
function hasHeaderControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (
      code === 0x0a ||
      code === 0x0d ||
      code === 0x00 ||
      (code >= 0x01 && code <= 0x08) ||
      code === 0x0b ||
      code === 0x0c ||
      (code >= 0x0e && code <= 0x1f) ||
      code === 0x7f
    ) {
      return true;
    }
  }
  return false;
}

function stripHeaderControlChars(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    const isControl =
      code === 0x0a ||
      code === 0x0d ||
      code === 0x00 ||
      (code >= 0x01 && code <= 0x08) ||
      code === 0x0b ||
      code === 0x0c ||
      (code >= 0x0e && code <= 0x1f) ||
      code === 0x7f;
    out += isControl ? ' ' : value[i];
  }
  return out;
}

function formatUnknownUrlSnippet(value: unknown): string {
  return typeof value === 'string' ? value.slice(0, 80) : '';
}
const LEGACY_HEADING_RE = /^h([1-6])$/i;

/**
 * Thrown when a document with unprojected `authored` marks reaches the
 * zero-import EmailPress compiler. Callers must run `projectAuthoredDocument`
 * (`projection: 'accepted'`) first so pending drafts never publish.
 */
export class EmailPressUnprojectedAuthoredError extends Error {
  readonly code = 'UNPROJECTED_AUTHORED_MARKS';

  constructor(
    message = 'Document contains unprojected authored marks. Project accepted content before compiling for publication.'
  ) {
    super(message);
    this.name = 'EmailPressUnprojectedAuthoredError';
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasUnsafeKey(record: Record<string, unknown>): boolean {
  for (const key of Object.keys(record)) {
    if (BLOCKED_PROTO_KEYS.has(key)) return true;
  }
  return false;
}

export function utf8ByteLength(value: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(value).byteLength;
  }
  let bytes = 0;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x8_00) {
      bytes += 2;
    } else if (code >= 0xd8_00 && code <= 0xdb_ff) {
      bytes += 4;
      i += 1;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

export function escapeCdata(value: string): string {
  return value.replaceAll(']]>', ']]]]><![CDATA[>');
}

export function sanitizeCssColor(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 48) return null;
  if (/[;{}()\\'"<>]|url|expression|var\(/i.test(trimmed)) {
    const rgbMatch = RGB_COLOR_RE.exec(trimmed);
    if (!rgbMatch) return null;
    const r = Number(rgbMatch[1]);
    const g = Number(rgbMatch[2]);
    const b = Number(rgbMatch[3]);
    if (r > 255 || g > 255 || b > 255) return null;
    return `rgb(${r}, ${g}, ${b})`;
  }
  if (HEX_COLOR_RE.test(trimmed)) return trimmed.toLowerCase();
  const lower = trimmed.toLowerCase();
  if (NAMED_CSS_COLORS.has(lower)) return lower;
  return null;
}

export function sanitizeEmailHeader(
  value: string,
  options?: Readonly<{ maxLength?: number; rejectCrlf?: boolean }>
): string {
  const maxLength = options?.maxLength ?? 240;
  if (options?.rejectCrlf && hasHeaderControlChars(value)) {
    throw new Error(
      'Email header value contains disallowed CRLF or control characters.'
    );
  }
  const cleaned = stripHeaderControlChars(value).replace(/\s+/g, ' ').trim();
  return cleaned.length > maxLength ? cleaned.slice(0, maxLength) : cleaned;
}

export function sanitizeMailtoUrl(url: string): string | null {
  const trimmed = url.trim();
  if (trimmed.length === 0 || trimmed.length > 2048) return null;
  if (
    hasHeaderControlChars(trimmed) ||
    /%0[ad0]/i.test(trimmed) ||
    !trimmed.toLowerCase().startsWith('mailto:')
  ) {
    return null;
  }
  const rest = trimmed.slice('mailto:'.length);
  const queryIdx = rest.indexOf('?');
  const addrPart = queryIdx !== -1 ? rest.slice(0, queryIdx) : rest;
  const queryPart = queryIdx !== -1 ? rest.slice(queryIdx + 1) : '';
  if (!MAILTO_ADDR_RE.test(addrPart)) return null;
  if (queryPart.length === 0) {
    return `mailto:${addrPart.toLowerCase()}`;
  }
  const safePairs: string[] = [];
  for (const segment of queryPart.split('&')) {
    if (!segment) continue;
    const eq = segment.indexOf('=');
    const key = (eq !== -1 ? segment.slice(0, eq) : segment).toLowerCase();
    const rawVal = eq !== -1 ? segment.slice(eq + 1) : '';
    if (key !== 'subject' && key !== 'body') continue;
    let decoded = rawVal;
    try {
      decoded = decodeURIComponent(rawVal.replaceAll('+', ' '));
    } catch {
      return null;
    }
    if (hasHeaderControlChars(decoded)) return null;
    safePairs.push(`${key}=${encodeURIComponent(decoded)}`);
  }
  return safePairs.length > 0
    ? `mailto:${addrPart.toLowerCase()}?${safePairs.join('&')}`
    : `mailto:${addrPart.toLowerCase()}`;
}

function hostMatchesAllowlist(
  hostname: string,
  allowlist: readonly string[]
): boolean {
  const lower = hostname.toLowerCase().replace(/\.$/, '');
  for (const entry of allowlist) {
    const normalized = entry.trim().toLowerCase().replace(/\.$/, '');
    if (!normalized) continue;
    if (normalized.startsWith('*.')) {
      const suffix = normalized.slice(1);
      if (
        lower.endsWith(suffix) &&
        lower.length > suffix.length &&
        !lower.slice(0, -suffix.length).includes('.')
      ) {
        return true;
      }
    } else if (lower === normalized) {
      return true;
    }
  }
  return false;
}

export function sanitizeEmailUrl(
  url: unknown,
  options?: Readonly<{
    allowHttp?: boolean;
    allowMailto?: boolean;
    allowedHosts?: readonly string[];
  }>
): string | null {
  if (typeof url !== 'string') return null;
  const trimmed = url.trim();
  if (trimmed.length === 0 || trimmed.length > 4096) return null;
  if (hasHeaderControlChars(trimmed)) return null;

  if (trimmed.toLowerCase().startsWith('mailto:')) {
    if (!options?.allowMailto) return null;
    return sanitizeMailtoUrl(trimmed);
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  const protocol = parsed.protocol.toLowerCase();
  const allowHttp = options?.allowHttp ?? true;
  if (protocol !== 'https:' && !(allowHttp && protocol === 'http:')) {
    return null;
  }
  if (parsed.username || parsed.password) return null;
  if (
    options?.allowedHosts &&
    options.allowedHosts.length > 0 &&
    !hostMatchesAllowlist(parsed.hostname, options.allowedHosts)
  ) {
    return null;
  }
  return parsed.toString();
}

export function isEmailPressAudience(
  value: unknown
): value is EmailPressAudience {
  if (!isPlainRecord(value) || hasUnsafeKey(value)) return false;
  const keys = Object.keys(value);
  if (keys.length === 0) return false;
  for (const key of keys) {
    if (!VALID_AUDIENCE_KEYS.has(key)) return false;
  }
  if (
    value.channels !== undefined &&
    (typeof value.channels !== 'string' ||
      !VALID_AUDIENCE_CHANNELS.has(
        value.channels as EmailPressAudienceChannels
      ))
  ) {
    return false;
  }
  if (
    value.minTier !== undefined &&
    (typeof value.minTier !== 'string' || !TIER_NAME_RE.test(value.minTier))
  ) {
    return false;
  }
  if (value.tiers !== undefined) {
    if (
      !Array.isArray(value.tiers) ||
      value.tiers.length === 0 ||
      value.tiers.length > 16
    ) {
      return false;
    }
    for (const item of value.tiers) {
      if (typeof item !== 'string' || !TIER_NAME_RE.test(item)) return false;
    }
  }
  return true;
}

export function isBentoCardStyle(value: unknown): value is BentoCardStyle {
  if (!isPlainRecord(value) || hasUnsafeKey(value)) return false;
  const keys = Object.keys(value);
  if (keys.length === 0) return false;
  for (const key of keys) {
    if (!VALID_BENTO_KEYS.has(key)) return false;
  }
  if (
    value.surface !== undefined &&
    (typeof value.surface !== 'string' ||
      !VALID_BENTO_SURFACES.has(value.surface as BentoCardSurface))
  ) {
    return false;
  }
  if (
    value.padding !== undefined &&
    (typeof value.padding !== 'string' ||
      !VALID_BENTO_PADDINGS.has(value.padding as BentoCardPadding))
  ) {
    return false;
  }
  if (
    value.radius !== undefined &&
    (typeof value.radius !== 'string' ||
      !VALID_BENTO_RADII.has(value.radius as BentoCardRadius))
  ) {
    return false;
  }
  if (
    value.badge !== undefined &&
    (typeof value.badge !== 'string' || value.badge.length > 64)
  ) {
    return false;
  }
  if (
    value.accentColor !== undefined &&
    sanitizeCssColor(value.accentColor) === null
  ) {
    return false;
  }
  return true;
}

export function hasUnprojectedAuthoredMarks(value: unknown): boolean {
  const stack: unknown[] = [value];
  const maxSteps = MAX_DEFAULT_NODES * 4;
  let steps = 0;
  while (stack.length > 0 && steps < maxSteps) {
    steps += 1;
    const current = stack.pop();
    if (!current || typeof current !== 'object') continue;
    if (Array.isArray(current)) {
      for (let i = current.length - 1; i >= 0; i -= 1) {
        stack.push(current[i]);
      }
      continue;
    }
    const record = current as Record<string, unknown>;
    if (
      'authored' in record &&
      record.authored !== undefined &&
      record.authored !== null
    ) {
      return true;
    }
    for (const [key, child] of Object.entries(record)) {
      if (key === 'children') continue;
      if (child && typeof child === 'object') stack.push(child);
    }
    // Push `children` last onto the LIFO stack so document content pops first.
    if (record.children && typeof record.children === 'object') {
      stack.push(record.children);
    }
  }
  // Fail closed when the traversal step budget is exhausted before finishing.
  return stack.length > 0;
}

function isLegacySuggestionInsert(node: Record<string, unknown>): boolean {
  for (const [key, value] of Object.entries(node)) {
    if (!key.startsWith('suggestion_')) continue;
    if (isPlainRecord(value) && value.type === 'insert') return true;
  }
  return false;
}

function stripLegacyReviewMarksFromNodes(
  nodes: readonly EmailPressJsonNode[]
): EmailPressJsonNode[] {
  const out: EmailPressJsonNode[] = [];
  for (const node of nodes) {
    if (!isPlainRecord(node)) continue;
    if (isLegacySuggestionInsert(node)) continue;
    const cleaned: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node)) {
      if (
        key === 'comment' ||
        key.startsWith('comment_') ||
        key === 'suggestion' ||
        key.startsWith('suggestion_')
      ) {
        continue;
      }
      if (key === 'children' && Array.isArray(value)) {
        const nextChildren = stripLegacyReviewMarksFromNodes(
          value as readonly EmailPressJsonNode[]
        );
        cleaned.children =
          nextChildren.length === 0 && value.length > 0
            ? [{ text: '' }]
            : nextChildren;
      } else {
        cleaned[key] = value;
      }
    }
    out.push(cleaned);
  }
  return out;
}

function channelMatches(
  ruleChannels: EmailPressAudienceChannels | undefined,
  targetChannel: EmailPressChannel
): boolean {
  if (!ruleChannels || ruleChannels === 'both') return true;
  if (ruleChannels === 'web') {
    return targetChannel === 'web' || targetChannel === 'rss';
  }
  return targetChannel === 'email' || targetChannel === 'text';
}

function tierAllowed(
  viewerTier: string,
  tierOrder: readonly string[],
  minTier: string | undefined,
  allowedTiers: readonly string[] | undefined
): boolean {
  const viewerRank = tierOrder.indexOf(viewerTier);
  if (minTier !== undefined) {
    const reqRank = tierOrder.indexOf(minTier);
    if (reqRank === -1 || viewerRank === -1 || viewerRank < reqRank) {
      return false;
    }
  }
  if (allowedTiers !== undefined) {
    if (allowedTiers.length === 0) return false;
    // Fail closed if any listed tier is unrecognized or viewer tier is absent
    let viewerMatched = false;
    for (const candidate of allowedTiers) {
      if (!tierOrder.includes(candidate)) return false;
      if (candidate === viewerTier) viewerMatched = true;
    }
    if (!viewerMatched) return false;
  }
  return true;
}

function evaluateNodeAudience(
  node: EmailPressJsonNode,
  channel: EmailPressChannel,
  tier: string,
  tierOrder: readonly string[]
): 'allow' | 'deny-channel' | 'deny-malformed' | 'deny-tier' {
  if (!('audience' in node) || node.audience === undefined) {
    return 'allow';
  }
  if (!isEmailPressAudience(node.audience)) {
    return 'deny-malformed';
  }
  if (!channelMatches(node.audience.channels, channel)) {
    return 'deny-channel';
  }
  if (
    !tierAllowed(tier, tierOrder, node.audience.minTier, node.audience.tiers)
  ) {
    return 'deny-tier';
  }
  return 'allow';
}

function isFootnoteDefinitionNode(node: EmailPressJsonNode): boolean {
  return node.type === 'footnoteDefinition';
}

function collectFootnoteRefs(
  nodes: readonly EmailPressJsonNode[],
  out: Set<string>
): void {
  const stack: EmailPressJsonNode[] = [...nodes];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current || !isPlainRecord(current)) continue;
    if (
      (current.type === 'footnote' || current.type === 'footnoteReference') &&
      typeof current.ref === 'string' &&
      current.ref.length > 0
    ) {
      out.add(current.ref);
    }
    if (Array.isArray(current.children)) {
      for (const child of current.children) {
        if (isPlainRecord(child)) stack.push(child);
      }
    }
  }
}

function stripAudienceProp(
  node: EmailPressJsonNode,
  strip: boolean
): EmailPressJsonNode {
  if (!strip || !('audience' in node)) return node;
  const clone: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === 'audience') continue;
    clone[key] = value;
  }
  return clone;
}

function isTextLeaf(node: unknown): node is Readonly<{ text: string }> {
  return isPlainRecord(node) && typeof node.text === 'string';
}

function hasAnyBlockChild(children: readonly unknown[]): boolean {
  return children.some(
    (child) => isPlainRecord(child) && typeof child.type === 'string'
  );
}

/**
 * Pure AST audience & paywall pruner. Always runs BEFORE any rendering.
 *
 * - Rejects unprojected `authored` marks fail-closed.
 * - Partitions end-matter `footnoteDefinition` blocks before paywall truncation
 *   so public footnote definitions survive while paid/unreferenced ones drop.
 * - Propagates `paywallTruncated` upward across nested containers so an
 *   unauthorized `paywall` at any depth truncates all following content.
 * - Repairs emptied containers (`columnGroup` min:2, `column` min:1,
 *   `tableCell`, empty root) so pruned output remains schema-valid Plate JSON.
 */
export function pruneForAudience(
  document: EmailPressDocument,
  options: PruneForAudienceOptions
): PruneForAudienceResult {
  if (hasUnprojectedAuthoredMarks(document)) {
    throw new EmailPressUnprojectedAuthoredError();
  }

  const tierOrder =
    options.tierOrder && options.tierOrder.length > 0
      ? options.tierOrder
      : DEFAULT_TIER_ORDER;
  const maxDepth = options.maxDepth ?? MAX_DEFAULT_DEPTH;
  const maxNodes = options.maxNodes ?? MAX_DEFAULT_NODES;
  const stripMeta = options.stripAudienceMetadata ?? true;
  const preserveSingleColumnCard = options.preserveSingleColumnCard ?? true;

  const rawTop =
    options.stripLegacyReviewMarks === false
      ? document.children
      : stripLegacyReviewMarksFromNodes(document.children);

  // Partition end-matter footnoteDefinition blocks before paywall truncation.
  const bodyBlocks: EmailPressJsonNode[] = [];
  const footnoteDefs: EmailPressJsonNode[] = [];
  for (const block of rawTop) {
    if (!isPlainRecord(block)) continue;
    if (isFootnoteDefinitionNode(block)) {
      footnoteDefs.push(block);
    } else {
      bodyBlocks.push(block);
    }
  }

  const state = {
    paywallNode: null as EmailPressJsonNode | null,
    paywallTruncated: false,
    strippedBlockCount: 0,
    strippedChannelBlockCount: 0,
    strippedFootnoteCount: 0,
    strippedMalformedAudienceCount: 0,
    strippedTierBlockCount: 0,
    visitedNodes: 0,
  };

  const pruneList = (
    nodes: readonly EmailPressJsonNode[],
    depth: number
  ): EmailPressJsonNode[] => {
    if (depth > maxDepth) return [];
    const out: EmailPressJsonNode[] = [];

    for (const node of nodes) {
      if (!isPlainRecord(node)) continue;
      state.visitedNodes += 1;
      if (state.visitedNodes > maxNodes) break;

      if (state.paywallTruncated) {
        state.strippedBlockCount += 1;
        state.strippedTierBlockCount += 1;
        continue;
      }

      if (isTextLeaf(node)) {
        out.push(node);
        continue;
      }

      // Evaluate paywall dividers before any `audience` metadata so attaching
      // an audience attribute to a paywall can never disable truncation.
      if (node.type === 'paywall') {
        const minTier =
          typeof node.minTier === 'string' && node.minTier.length > 0
            ? node.minTier
            : 'paid';
        const allowed = tierAllowed(
          options.tier,
          tierOrder,
          minTier,
          undefined
        );
        if (!allowed) {
          state.paywallTruncated = true;
          state.paywallNode = node;
        }
        // Authorized viewers don't render the paywall divider itself.
        continue;
      }

      const verdict = evaluateNodeAudience(
        node,
        options.channel,
        options.tier,
        tierOrder
      );
      if (verdict !== 'allow') {
        state.strippedBlockCount += 1;
        if (verdict === 'deny-channel') state.strippedChannelBlockCount += 1;
        else if (verdict === 'deny-tier') state.strippedTierBlockCount += 1;
        else state.strippedMalformedAudienceCount += 1;
        continue;
      }

      const rawChildren = Array.isArray(node.children)
        ? (node.children as readonly EmailPressJsonNode[])
        : null;

      if (!rawChildren) {
        out.push(stripAudienceProp(node, stripMeta));
        continue;
      }

      const prunedChildren = pruneList(rawChildren, depth + 1);
      const nodeType = typeof node.type === 'string' ? node.type : '';

      if (nodeType === 'column') {
        if (prunedChildren.length === 0 || !hasAnyBlockChild(prunedChildren)) {
          state.strippedBlockCount += 1;
          continue;
        }
        out.push(
          stripAudienceProp({ ...node, children: prunedChildren }, stripMeta)
        );
        continue;
      }

      if (nodeType === 'columnGroup') {
        const survivingColumns = prunedChildren.filter(
          (child) => isPlainRecord(child) && child.type === 'column'
        );
        if (survivingColumns.length === 0) {
          state.strippedBlockCount += 1;
          continue;
        }
        if (survivingColumns.length === 1) {
          // BaseColumnGroupPlugin requires min: 2 columns. Promote single
          // surviving Bento card to a schema-valid callout, or unwrap plain blocks.
          const solo = survivingColumns[0];
          const soloChildren = Array.isArray(solo.children)
            ? (solo.children as readonly EmailPressJsonNode[])
            : [];
          if (
            preserveSingleColumnCard &&
            solo.bentoCard !== undefined &&
            isBentoCardStyle(solo.bentoCard) &&
            soloChildren.length > 0
          ) {
            out.push({
              bentoCard: solo.bentoCard,
              children: soloChildren,
              type: 'callout',
              variant: 'default',
            });
          } else {
            for (const child of soloChildren) {
              out.push(child);
            }
          }
          continue;
        }
        out.push(
          stripAudienceProp({ ...node, children: survivingColumns }, stripMeta)
        );
        continue;
      }

      if (nodeType === 'tableRow' || nodeType === 'tr') {
        if (prunedChildren.length === 0) {
          state.strippedBlockCount += 1;
          continue;
        }
        out.push(
          stripAudienceProp({ ...node, children: prunedChildren }, stripMeta)
        );
        continue;
      }

      if (nodeType === 'table') {
        if (prunedChildren.length === 0) {
          state.strippedBlockCount += 1;
          continue;
        }
        out.push(
          stripAudienceProp({ ...node, children: prunedChildren }, stripMeta)
        );
        continue;
      }

      if (
        nodeType === 'tableCell' ||
        nodeType === 'tableHeaderCell' ||
        nodeType === 'td' ||
        nodeType === 'th'
      ) {
        const nextCells =
          prunedChildren.length === 0
            ? [{ children: [{ text: '' }], type: 'paragraph' }]
            : prunedChildren;
        out.push(
          stripAudienceProp({ ...node, children: nextCells }, stripMeta)
        );
        continue;
      }

      if (
        (nodeType === 'blockquote' ||
          nodeType === 'callout' ||
          nodeType === 'details') &&
        prunedChildren.length === 0
      ) {
        state.strippedBlockCount += 1;
        continue;
      }

      const nextChildren =
        prunedChildren.length === 0 && rawChildren.length > 0
          ? [{ text: '' }]
          : prunedChildren;
      out.push(
        stripAudienceProp({ ...node, children: nextChildren }, stripMeta)
      );
    }

    return out;
  };

  const survivingBody = pruneList(bodyBlocks, 0);

  // Append safe synthetic paywall CTA block at top level when truncated.
  if (
    state.paywallTruncated &&
    state.paywallNode &&
    options.paywallBehavior !== 'omit'
  ) {
    const pw = state.paywallNode;
    const minTier =
      typeof pw.minTier === 'string' && TIER_NAME_RE.test(pw.minTier)
        ? pw.minTier
        : 'paid';
    survivingBody.push({
      ...(typeof pw.body === 'string' ? { body: pw.body } : {}),
      children: [{ text: '' }],
      ...(typeof pw.ctaLabel === 'string' ? { ctaLabel: pw.ctaLabel } : {}),
      ...(typeof pw.ctaUrl === 'string' ? { ctaUrl: pw.ctaUrl } : {}),
      ...(typeof pw.heading === 'string' ? { heading: pw.heading } : {}),
      locked: true,
      minTier,
      type: 'paywall',
    });
  }

  // Retain only footnoteDefinition end-matter blocks that are BOTH transitively
  // referenced by surviving body/footnotes AND authorized by their own audience rule.
  const referencedRefs = new Set<string>();
  collectFootnoteRefs(survivingBody, referencedRefs);

  const keptFootnoteIndices = new Set<number>();
  const prunedFootnotesByIndex = new Map<number, EmailPressJsonNode>();
  let addedNewRef = true;
  while (addedNewRef) {
    addedNewRef = false;
    for (let i = 0; i < footnoteDefs.length; i += 1) {
      if (keptFootnoteIndices.has(i)) continue;
      const def = footnoteDefs[i];
      const ref = typeof def.ref === 'string' ? def.ref : '';
      if (!ref || !referencedRefs.has(ref)) continue;

      const verdict = evaluateNodeAudience(
        def,
        options.channel,
        options.tier,
        tierOrder
      );
      if (verdict !== 'allow') continue;

      // Prune definition children in isolated non-paywall-inherited state
      const prevTruncated = state.paywallTruncated;
      state.paywallTruncated = false;
      const rawDefChildren = Array.isArray(def.children)
        ? (def.children as readonly EmailPressJsonNode[])
        : [];
      const prunedDefChildren = pruneList(rawDefChildren, 1);
      state.paywallTruncated = prevTruncated;

      if (prunedDefChildren.length === 0) continue;

      const keptDef = stripAudienceProp(
        { ...def, children: prunedDefChildren },
        stripMeta
      );
      keptFootnoteIndices.add(i);
      prunedFootnotesByIndex.set(i, keptDef);

      const beforeSize = referencedRefs.size;
      collectFootnoteRefs([keptDef], referencedRefs);
      if (referencedRefs.size > beforeSize) {
        addedNewRef = true;
      }
    }
  }

  const survivingFootnotes: EmailPressJsonNode[] = [];
  for (let i = 0; i < footnoteDefs.length; i += 1) {
    const kept = prunedFootnotesByIndex.get(i);
    if (kept) {
      survivingFootnotes.push(kept);
    } else {
      state.strippedFootnoteCount += 1;
      state.strippedBlockCount += 1;
    }
  }

  const finalChildren = [...survivingBody, ...survivingFootnotes];
  if (finalChildren.length === 0) {
    finalChildren.push({ children: [{ text: '' }], type: 'paragraph' });
  }

  return {
    document: { children: finalChildren },
    ...(state.paywallNode ? { paywallNode: state.paywallNode } : {}),
    stats: {
      paywallTruncated: state.paywallTruncated,
      strippedBlockCount: state.strippedBlockCount,
      strippedChannelBlockCount: state.strippedChannelBlockCount,
      strippedFootnoteCount: state.strippedFootnoteCount,
      strippedMalformedAudienceCount: state.strippedMalformedAudienceCount,
      strippedTierBlockCount: state.strippedTierBlockCount,
    },
  };
}

function getHeadingLevel(node: EmailPressJsonNode): number | null {
  if (node.type === 'heading') {
    const lvl = typeof node.level === 'number' ? Math.round(node.level) : 1;
    return Math.min(6, Math.max(1, lvl));
  }
  if (typeof node.type === 'string') {
    const match = LEGACY_HEADING_RE.exec(node.type);
    if (match) return Number(match[1]);
  }
  return null;
}

function extractInlinePlainText(
  nodes: readonly unknown[],
  urlOpts?: Readonly<{
    allowHttp?: boolean;
    allowMailto?: boolean;
    allowedHosts?: readonly string[];
  }>
): string {
  const parts: string[] = [];
  for (const node of nodes) {
    if (!isPlainRecord(node)) continue;
    if (typeof node.text === 'string') {
      parts.push(node.text);
      continue;
    }
    if (node.type === 'footnote' || node.type === 'footnoteReference') {
      if (typeof node.ref === 'string' && node.ref.length > 0) {
        parts.push(`[${node.ref}]`);
      }
      continue;
    }
    if (node.type === 'link' || node.type === 'a') {
      const label = Array.isArray(node.children)
        ? extractInlinePlainText(node.children, urlOpts)
        : '';
      const safeUrl = sanitizeEmailUrl(node.url ?? node.href, {
        allowHttp: urlOpts?.allowHttp ?? true,
        allowMailto: true,
        allowedHosts: urlOpts?.allowedHosts,
      });
      parts.push(safeUrl ? `${label} (${safeUrl})` : label);
      continue;
    }
    if (Array.isArray(node.children)) {
      parts.push(extractInlinePlainText(node.children, urlOpts));
    }
  }
  return parts.join('');
}

function extractNodePlainText(
  nodes: readonly EmailPressJsonNode[],
  urlOpts?: Readonly<{
    allowHttp?: boolean;
    allowedLinkHosts?: readonly string[];
  }>
): string {
  const lines: string[] = [];
  let numberedRunCounter = 0;
  for (const node of nodes) {
    if (!isPlainRecord(node)) {
      numberedRunCounter = 0;
      continue;
    }
    const type = typeof node.type === 'string' ? node.type : '';
    const nodeListType =
      type === 'paragraph' || type === 'p'
        ? typeof node.listType === 'string'
          ? node.listType
          : typeof node.listStyleType === 'string'
            ? node.listStyleType
            : ''
        : '';
    if (nodeListType !== 'numbered' && nodeListType !== 'decimal') {
      numberedRunCounter = 0;
    }
    const children = Array.isArray(node.children)
      ? (node.children as readonly EmailPressJsonNode[])
      : [];

    if (type === 'horizontalRule' || type === 'hr') {
      lines.push('---');
      continue;
    }
    if (type === 'ctaButton') {
      const label =
        typeof node.label === 'string' && node.label.trim().length > 0
          ? node.label.trim()
          : 'Read more';
      const safeUrl = sanitizeEmailUrl(node.url, {
        allowHttp: urlOpts?.allowHttp ?? true,
        allowMailto: true,
        allowedHosts: urlOpts?.allowedLinkHosts,
      });
      lines.push(safeUrl ? `${label}: ${safeUrl}` : label);
      continue;
    }
    if (type === 'paywall') {
      if (node.locked) {
        const heading =
          typeof node.heading === 'string' && node.heading.trim().length > 0
            ? node.heading.trim()
            : 'Subscribers only';
        const body =
          typeof node.body === 'string' && node.body.trim().length > 0
            ? node.body.trim()
            : 'Upgrade your subscription to continue reading.';
        const ctaLabel =
          typeof node.ctaLabel === 'string' && node.ctaLabel.trim().length > 0
            ? node.ctaLabel.trim()
            : 'Upgrade';
        const safeUrl = sanitizeEmailUrl(node.ctaUrl, {
          allowHttp: urlOpts?.allowHttp ?? true,
          allowMailto: true,
          allowedHosts: urlOpts?.allowedLinkHosts,
        });
        lines.push(
          safeUrl
            ? `[${heading}]\n${body}\n${ctaLabel}: ${safeUrl}`
            : `[${heading}]\n${body}`
        );
      }
      continue;
    }
    if (type === 'image' || type === 'img') {
      const alt = typeof node.alt === 'string' ? node.alt.trim() : '';
      if (alt) lines.push(`[Image: ${alt}]`);
      continue;
    }
    if (type === 'columnGroup') {
      for (const col of children) {
        if (!isPlainRecord(col)) continue;
        const badge =
          isBentoCardStyle(col.bentoCard) && col.bentoCard.badge
            ? `[${col.bentoCard.badge}]\n`
            : '';
        const colChildren = Array.isArray(col.children)
          ? (col.children as readonly EmailPressJsonNode[])
          : [];
        const colText = extractNodePlainText(colChildren, urlOpts);
        if (colText) lines.push(`${badge}${colText}`);
      }
      continue;
    }
    if (type === 'callout' || type === 'blockquote') {
      const badge =
        isBentoCardStyle(node.bentoCard) && node.bentoCard.badge
          ? `[${node.bentoCard.badge}] `
          : '';
      const inner = extractNodePlainText(children, urlOpts);
      if (inner) lines.push(`${badge}${inner}`);
      continue;
    }
    if (type === 'footnoteDefinition') {
      const ref = typeof node.ref === 'string' ? node.ref : '';
      const inner = extractNodePlainText(children, urlOpts);
      if (inner) lines.push(`[${ref}] ${inner}`);
      continue;
    }
    if (type === 'table') {
      for (const row of children) {
        if (!isPlainRecord(row) || !Array.isArray(row.children)) continue;
        const cells: string[] = [];
        for (const cell of row.children) {
          if (!isPlainRecord(cell) || !Array.isArray(cell.children)) continue;
          cells.push(
            extractNodePlainText(
              cell.children as readonly EmailPressJsonNode[],
              urlOpts
            ).replace(/\n+/g, ' ')
          );
        }
        if (cells.length > 0) lines.push(cells.join(' | '));
      }
      continue;
    }
    if (type === 'codeBlock' || type === 'code_block') {
      const codeLines = children.map((child) =>
        isPlainRecord(child) && Array.isArray(child.children)
          ? extractInlinePlainText(child.children)
          : isPlainRecord(child) && typeof child.text === 'string'
            ? child.text
            : ''
      );
      lines.push(codeLines.join('\n'));
      continue;
    }
    if (type === 'ul' || type === 'ol') {
      children.forEach((item, idx) => {
        if (!isPlainRecord(item) || !Array.isArray(item.children)) return;
        const prefix = type === 'ol' ? `${idx + 1}. ` : '- ';
        const text = extractNodePlainText(
          item.children as readonly EmailPressJsonNode[],
          urlOpts
        );
        if (text) lines.push(`${prefix}${text}`);
      });
      continue;
    }

    const headingLevel = getHeadingLevel(node);
    if (headingLevel !== null) {
      const text = extractInlinePlainText(children, {
        allowHttp: urlOpts?.allowHttp,
        allowedHosts: urlOpts?.allowedLinkHosts,
      }).trim();
      if (text) lines.push(`${'#'.repeat(headingLevel)} ${text}`);
      continue;
    }

    const text = extractInlinePlainText(children, {
      allowHttp: urlOpts?.allowHttp,
      allowedHosts: urlOpts?.allowedLinkHosts,
    }).trim();
    if (!text) continue;
    const listType =
      typeof node.listType === 'string'
        ? node.listType
        : typeof node.listStyleType === 'string'
          ? node.listStyleType
          : '';
    if (listType === 'task' || listType === 'todo') {
      lines.push(`${node.checked ? '[x]' : '[ ]'} ${text}`);
    } else if (listType === 'numbered' || listType === 'decimal') {
      numberedRunCounter =
        typeof node.listStart === 'number'
          ? node.listStart
          : numberedRunCounter + 1;
      lines.push(`${numberedRunCounter}. ${text}`);
    } else if (listType) {
      lines.push(`- ${text}`);
    } else {
      lines.push(text);
    }
  }
  return lines.join('\n\n').trim();
}

function derivePreheader(
  prunedChildren: readonly EmailPressJsonNode[],
  explicitPreheader: string | undefined
): string {
  if (explicitPreheader !== undefined && explicitPreheader.trim().length > 0) {
    return sanitizeEmailHeader(explicitPreheader, { maxLength: 180 });
  }
  const nonPaywall = prunedChildren.filter(
    (node) => node.type !== 'paywall' && node.type !== 'footnoteDefinition'
  );
  const raw = extractNodePlainText(nonPaywall)
    .replace(/^#+\s*/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
  return raw.length > 140 ? `${raw.slice(0, 137).trimEnd()}...` : raw;
}

/**
 * React Email Grade A pattern: pad hidden preview text up to 200 chars with
 * invisible whitespace that omits `U+200E`/`U+200F` (flagged by `rspamd`).
 */
function renderRspamdSafePreheaderHtml(preheader: string): string {
  if (!preheader) return '';
  const padUnit = '\u00A0\u200C\u200B\u200D\uFEFF';
  const remaining = Math.max(0, 150 - preheader.length);
  const padding =
    remaining > 0 ? padUnit.repeat(Math.ceil(remaining / padUnit.length)) : '';
  return `<div style="display:none;overflow:hidden;line-height:1px;opacity:0;max-height:0;max-width:0;" data-skip-in-text="true">${escapeHtml(preheader)}<div>${padding}</div></div>`;
}

function getBentoPaddingPx(padding: BentoCardPadding | undefined): number {
  if (padding === 'sm') return 12;
  if (padding === 'lg') return 24;
  return 16;
}

function getBentoRadiusPx(radius: BentoCardRadius | undefined): number {
  if (radius === 'none') return 0;
  if (radius === 'md') return 8;
  return 12;
}

function getBentoSurfaceTokens(
  surface: BentoCardSurface | undefined,
  accentColor: string
): Readonly<{
  badgeBg: string;
  badgeColor: string;
  bg: string;
  border: string;
  className: string;
  textColor: string;
}> {
  switch (surface) {
    case 'accent': {
      return {
        badgeBg: accentColor,
        badgeColor: '#ffffff',
        bg: '#eff6ff',
        border: accentColor,
        className: 'ep-card ep-card-accent',
        textColor: '#111827',
      };
    }
    case 'dark': {
      return {
        badgeBg: '#374151',
        badgeColor: '#f9fafb',
        bg: '#111827',
        border: '#1f2937',
        className: 'ep-card ep-card-dark',
        textColor: '#f9fafb',
      };
    }
    case 'outline': {
      return {
        badgeBg: '#f3f4f6',
        badgeColor: '#374151',
        bg: '#ffffff',
        border: '#d1d5db',
        className: 'ep-card ep-card-outline',
        textColor: '#111827',
      };
    }
    case 'subtle': {
      return {
        badgeBg: '#e5e7eb',
        badgeColor: '#374151',
        bg: '#f8fafc',
        border: '#e2e8f0',
        className: 'ep-card ep-card-subtle',
        textColor: '#111827',
      };
    }
    default: {
      return {
        badgeBg: '#f3f4f6',
        badgeColor: '#374151',
        bg: '#ffffff',
        border: '#e5e7eb',
        className: 'ep-card ep-card-default',
        textColor: '#111827',
      };
    }
  }
}

/**
 * React Email Grade A MSO-safe button pattern (`mso-padding-alt` +
 * `mso-text-raise` + `&#8202;` hair-space padding shims capped at `500%`).
 */
function renderEmailButtonHtml(
  params: Readonly<{
    align?: string;
    backgroundColor: string;
    label: string;
    textColor: string;
    url: string;
  }>
): string {
  const align =
    params.align === 'left' || params.align === 'right'
      ? params.align
      : 'center';
  const py = 12;
  const px = 22;
  const textRaisePt = Math.round((py * 2 * 3) / 4);
  const fontWidthPct = Math.min(
    MAX_MSO_FONT_WIDTH_PCT,
    Math.round((px / 10) * 100)
  );
  const safeHref = escapeHtml(params.url);
  const safeLabel = escapeHtml(params.label);

  return (
    `<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="border-collapse:separate;mso-table-lspace:0pt;mso-table-rspace:0pt;margin:16px 0;">` +
    `<tr><td align="${align}">` +
    `<a href="${safeHref}" target="_blank" rel="noopener noreferrer" class="ep-btn" ` +
    `style="display:inline-block;background-color:${params.backgroundColor};color:${params.textColor};` +
    `font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;` +
    `font-size:15px;font-weight:600;line-height:100%;text-decoration:none;border-radius:8px;` +
    `padding:${py}px ${px}px;mso-padding-alt:0px;">` +
    `<!--[if mso]><i style="mso-font-width:${fontWidthPct}%;mso-text-raise:${textRaisePt}pt" hidden>&#8202;&#8202;</i><![endif]-->` +
    `<span style="max-width:100%;display:inline-block;line-height:120%;mso-padding-alt:0px;mso-text-raise:${Math.round(textRaisePt / 2)}pt;">${safeLabel}</span>` +
    `<!--[if mso]><i style="mso-font-width:${fontWidthPct}%" hidden>&#8202;&#8202;</i><![endif]-->` +
    `</a></td></tr></table>`
  );
}

function renderInlineHtml(
  nodes: readonly unknown[],
  ctx: Readonly<{
    accentColor: string;
    allowHttpUrls: boolean;
    allowedLinkHosts?: readonly string[];
    mode: 'email' | 'rss' | 'web';
    warnings: EmailPressWarning[];
  }>
): string {
  let out = '';
  for (const node of nodes) {
    if (!isPlainRecord(node)) continue;
    if (typeof node.text === 'string') {
      let html = escapeHtml(node.text).replaceAll('\n', '<br />');
      const inlineStyles: string[] = [];
      const textColor = sanitizeCssColor(node.color);
      const bgColor = sanitizeCssColor(node.backgroundColor);
      if (textColor) inlineStyles.push(`color:${textColor}`);
      if (bgColor) inlineStyles.push(`background-color:${bgColor}`);

      if (node.code) {
        html = `<code style="font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:0.9em;background-color:#f3f4f6;color:#111827;padding:2px 5px;border-radius:4px;">${html}</code>`;
      }
      if (node.bold) html = `<strong>${html}</strong>`;
      if (node.italic) html = `<em>${html}</em>`;
      if (node.underline) html = `<u>${html}</u>`;
      if (node.strikethrough) html = `<s>${html}</s>`;
      if (node.superscript) html = `<sup>${html}</sup>`;
      if (node.subscript) html = `<sub>${html}</sub>`;
      if (inlineStyles.length > 0) {
        html = `<span style="${inlineStyles.join(';')}">${html}</span>`;
      }
      out += html;
      continue;
    }

    if (node.type === 'footnote' || node.type === 'footnoteReference') {
      const ref = typeof node.ref === 'string' ? node.ref : '';
      if (ref) {
        const safeRef = escapeHtml(ref);
        out += `<sup style="font-size:11px;line-height:0;"><a href="#fn-${safeRef}" style="color:${ctx.accentColor};text-decoration:none;">[${safeRef}]</a></sup>`;
      }
      continue;
    }

    if (node.type === 'link' || node.type === 'a') {
      const inner = Array.isArray(node.children)
        ? renderInlineHtml(node.children, ctx)
        : '';
      const rawUrl = node.url ?? node.href;
      const safeUrl = sanitizeEmailUrl(rawUrl, {
        allowHttp: ctx.allowHttpUrls,
        allowMailto: true,
        allowedHosts: ctx.allowedLinkHosts,
      });
      if (!safeUrl) {
        ctx.warnings.push({
          code: 'UNSAFE_URL_STRIPPED',
          detail: `Stripped disallowed link URL: ${formatUnknownUrlSnippet(rawUrl)}`,
          severity: 'warning',
        });
        out += inner;
      } else {
        out += `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" style="color:${ctx.accentColor};text-decoration:underline;">${inner}</a>`;
      }
      continue;
    }

    if (Array.isArray(node.children)) {
      out += renderInlineHtml(node.children, ctx);
    }
  }
  return out;
}

function computeColumnWidthsPx(
  columns: readonly EmailPressJsonNode[],
  availableWidthPx: number,
  gutterPx: number
): number[] {
  const count = columns.length;
  if (count === 0) return [];
  const totalGutter = Math.max(0, count - 1) * gutterPx;
  const usable = Math.max(
    count * MIN_COLUMN_WIDTH_PX,
    availableWidthPx - totalGutter
  );

  const weights = columns.map((col) => {
    const w =
      typeof col.width === 'number' && Number.isFinite(col.width)
        ? col.width
        : 1;
    return Math.min(100, Math.max(0.1, w));
  });
  const totalWeight = weights.reduce((acc, w) => acc + w, 0) || count;

  const widths = weights.map((w) =>
    Math.max(MIN_COLUMN_WIDTH_PX, Math.floor((usable * w) / totalWeight))
  );
  // Adjust last column so sum(widths) + totalGutter === availableWidthPx (when space allows).
  if (availableWidthPx - totalGutter >= count * MIN_COLUMN_WIDTH_PX) {
    const sumExceptLast = widths.slice(0, -1).reduce((acc, w) => acc + w, 0);
    widths[widths.length - 1] = Math.max(
      MIN_COLUMN_WIDTH_PX,
      availableWidthPx - totalGutter - sumExceptLast
    );
  }
  return widths;
}

function renderEmailBlocks(
  nodes: readonly EmailPressJsonNode[],
  ctx: Readonly<{
    accentColor: string;
    allowHttpUrls: boolean;
    allowedLinkHosts?: readonly string[];
    allowedMediaHosts?: readonly string[];
    availableWidthPx: number;
    gutterPx: number;
    insideMsoConditional: boolean;
    textColor: string;
    warnings: EmailPressWarning[];
  }>
): string {
  const parts: string[] = [];
  let i = 0;

  while (i < nodes.length) {
    const node = nodes[i];
    if (!isPlainRecord(node)) {
      i += 1;
      continue;
    }
    const type = typeof node.type === 'string' ? node.type : '';
    const children = Array.isArray(node.children)
      ? (node.children as readonly EmailPressJsonNode[])
      : [];

    // Group contiguous Plate v2 list paragraphs (`listType` / `listStyleType`) into real <ul>/<ol>.
    const listType =
      type === 'paragraph' || type === 'p'
        ? typeof node.listType === 'string'
          ? node.listType
          : typeof node.listStyleType === 'string'
            ? node.listStyleType
            : ''
        : '';
    if (listType) {
      const isOrdered = listType === 'numbered' || listType === 'decimal';
      const isTask = listType === 'task' || listType === 'todo';
      const listTag = isOrdered ? 'ol' : 'ul';
      const items: string[] = [];
      while (i < nodes.length) {
        const cur = nodes[i];
        if (!isPlainRecord(cur)) break;
        const curType = typeof cur.type === 'string' ? cur.type : '';
        const curList =
          curType === 'paragraph' || curType === 'p'
            ? typeof cur.listType === 'string'
              ? cur.listType
              : typeof cur.listStyleType === 'string'
                ? cur.listStyleType
                : ''
            : '';
        if (!curList) break;
        const curOrdered = curList === 'numbered' || curList === 'decimal';
        const curTask = curList === 'task' || curList === 'todo';
        if (curOrdered !== isOrdered || curTask !== isTask) break;
        const indent =
          typeof cur.indent === 'number' && cur.indent > 1
            ? Math.min(6, Math.floor(cur.indent) - 1) * 18
            : 0;
        const checkboxPrefix = curTask
          ? cur.checked
            ? '&#9745; '
            : '&#9744; '
          : '';
        const itemHtml = renderInlineHtml(
          Array.isArray(cur.children) ? cur.children : [],
          { ...ctx, mode: 'email' }
        );
        const itemStyle = curTask
          ? `list-style-type:none;margin:0 0 6px ${indent}px;color:${ctx.textColor};font-size:15px;line-height:1.6;`
          : `margin:0 0 6px ${indent}px;color:${ctx.textColor};font-size:15px;line-height:1.6;`;
        items.push(
          `<li class="ep-text" style="${itemStyle}">${checkboxPrefix}${itemHtml}</li>`
        );
        i += 1;
      }
      const listStyle = isTask
        ? `margin:0 0 14px 0;padding-left:6px;list-style:none;color:${ctx.textColor};`
        : `margin:0 0 14px 0;padding-left:22px;color:${ctx.textColor};`;
      parts.push(
        `<${listTag} style="${listStyle}">${items.join('')}</${listTag}>`
      );
      continue;
    }

    i += 1;

    const headingLevel = getHeadingLevel(node);
    if (headingLevel !== null) {
      const sizes = [28, 22, 18, 16, 15, 14];
      const fontSize = sizes[headingLevel - 1] ?? 16;
      const align =
        typeof node.align === 'string' &&
        (node.align === 'center' ||
          node.align === 'right' ||
          node.align === 'left')
          ? `text-align:${node.align};`
          : '';
      const inner = renderInlineHtml(children, { ...ctx, mode: 'email' });
      parts.push(
        `<h${headingLevel} class="ep-heading" style="margin:0 0 12px 0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:${fontSize}px;font-weight:700;line-height:1.3;color:${ctx.textColor};${align}">${inner}</h${headingLevel}>`
      );
      continue;
    }

    if (type === 'paragraph' || type === 'p') {
      const align =
        typeof node.align === 'string' &&
        (node.align === 'center' ||
          node.align === 'right' ||
          node.align === 'left')
          ? `text-align:${node.align};`
          : '';
      const inner = renderInlineHtml(children, { ...ctx, mode: 'email' });
      parts.push(
        `<p class="ep-text" style="margin:0 0 14px 0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.6;color:${ctx.textColor};${align}">${inner || '&nbsp;'}</p>`
      );
      continue;
    }

    if (type === 'horizontalRule' || type === 'hr') {
      parts.push(
        `<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="margin:18px 0;"><tr><td style="border-top:1px solid #e5e7eb;font-size:1px;line-height:1px;">&nbsp;</td></tr></table>`
      );
      continue;
    }

    if (type === 'blockquote') {
      const inner = renderEmailBlocks(children, {
        ...ctx,
        availableWidthPx: Math.max(160, ctx.availableWidthPx - 20),
      });
      parts.push(
        `<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="margin:14px 0;"><tr><td style="border-left:3px solid ${ctx.accentColor};padding:4px 0 4px 16px;color:#4b5563;">${inner}</td></tr></table>`
      );
      continue;
    }

    if (type === 'callout') {
      const bento = isBentoCardStyle(node.bentoCard)
        ? node.bentoCard
        : undefined;
      const cardAccent =
        sanitizeCssColor(bento?.accentColor) ?? ctx.accentColor;
      const surface = getBentoSurfaceTokens(
        bento?.surface ?? 'subtle',
        cardAccent
      );
      const customBg = sanitizeCssColor(node.backgroundColor);
      const bg = customBg ?? surface.bg;
      const pad = getBentoPaddingPx(bento?.padding);
      const radius = getBentoRadiusPx(bento?.radius);
      const badgeHtml = bento?.badge
        ? `<div style="margin:0 0 8px 0;"><span style="display:inline-block;background-color:${surface.badgeBg};color:${surface.badgeColor};font-size:11px;font-weight:700;letter-spacing:0.04em;text-transform:uppercase;padding:3px 8px;border-radius:999px;">${escapeHtml(bento.badge)}</span></div>`
        : '';
      const inner = renderEmailBlocks(children, {
        ...ctx,
        availableWidthPx: Math.max(160, ctx.availableWidthPx - pad * 2),
        textColor: surface.textColor,
      });
      parts.push(
        `<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" class="${surface.className}" bgcolor="${bg}" style="margin:14px 0;background-color:${bg};border:1px solid ${surface.border};border-radius:${radius}px;border-collapse:separate;">` +
          `<tr><td style="padding:${pad}px;color:${surface.textColor};">${badgeHtml}${inner}</td></tr></table>`
      );
      continue;
    }

    if (type === 'columnGroup') {
      const cols = children.filter(
        (child) => isPlainRecord(child) && child.type === 'column'
      );
      if (cols.length === 0) continue;
      if (cols.length > 4) {
        ctx.warnings.push({
          code: 'HIGH_COLUMN_COUNT',
          detail: `Column group has ${cols.length} columns; Classic Outlook renders best with 2 to 4 columns.`,
          severity: 'warning',
        });
      }
      const colWidths = computeColumnWidthsPx(
        cols,
        ctx.availableWidthPx,
        ctx.gutterPx
      );

      if (ctx.insideMsoConditional) {
        ctx.warnings.push({
          code: 'NESTED_MSO_GUARD',
          detail:
            'Nested column group rendered with plain HTML table fallback to avoid nested MSO conditionals.',
          severity: 'warning',
        });
        const tds = cols
          .map((col, idx) => {
            const colWidth = colWidths[idx] ?? 180;
            const inner = renderEmailColumnCard(col, colWidth, ctx, true);
            const padRight = idx < cols.length - 1 ? ctx.gutterPx : 0;
            return `<td valign="top" width="${colWidth}" style="width:${colWidth}px;padding-right:${padRight}px;">${inner}</td>`;
          })
          .join('');
        parts.push(
          `<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="margin:14px 0;border-collapse:collapse;"><tr>${tds}</tr></table>`
        );
        continue;
      }

      // MJML-grade fluid-hybrid inline-block columns + MSO ghost table.
      const colBlocks = cols
        .map((col, idx) => {
          const colWidth = colWidths[idx] ?? 280;
          const inner = renderEmailColumnCard(col, colWidth, ctx, true);
          const spacerTd =
            idx < cols.length - 1
              ? `<!--[if mso | IE]><td width="${ctx.gutterPx}" style="width:${ctx.gutterPx}px;font-size:1px;line-height:1px;">&nbsp;</td><![endif]-->`
              : '';
          const marginRight = idx < cols.length - 1 ? ctx.gutterPx : 0;
          return (
            `<!--[if mso | IE]><td valign="top" width="${colWidth}" style="width:${colWidth}px;"><![endif]-->` +
            `<div class="ep-col mj-outlook-group-fix" style="display:inline-block;vertical-align:top;width:100%;max-width:${colWidth}px;margin-right:${marginRight}px;margin-bottom:12px;font-size:15px;text-align:left;">` +
            `${inner}</div>` +
            `<!--[if mso | IE]></td><![endif]-->${spacerTd}`
          );
        })
        .join('');

      parts.push(
        `<div style="margin:14px 0;font-size:0;text-align:left;">` +
          `<!--[if mso | IE]><table role="presentation" border="0" cellpadding="0" cellspacing="0" width="${ctx.availableWidthPx}" style="width:${ctx.availableWidthPx}px;border-collapse:collapse;"><tr><![endif]-->${
            colBlocks
          }<!--[if mso | IE]></tr></table><![endif]--></div>`
      );
      continue;
    }

    if (type === 'ctaButton') {
      const label =
        typeof node.label === 'string' && node.label.trim().length > 0
          ? node.label.trim()
          : 'Continue reading';
      const safeUrl = sanitizeEmailUrl(node.url, {
        allowHttp: ctx.allowHttpUrls,
        allowMailto: true,
        allowedHosts: ctx.allowedLinkHosts,
      });
      if (!safeUrl) {
        ctx.warnings.push({
          code: 'UNSAFE_URL_STRIPPED',
          detail: `Stripped CTA button with disallowed URL: ${formatUnknownUrlSnippet(node.url)}`,
          severity: 'warning',
        });
        continue;
      }
      const isSecondary =
        node.variant === 'secondary' || node.variant === 'outline';
      const bg =
        sanitizeCssColor(node.backgroundColor) ??
        (isSecondary ? '#f3f4f6' : ctx.accentColor);
      const fg =
        sanitizeCssColor(node.textColor) ??
        (isSecondary ? '#111827' : '#ffffff');
      parts.push(
        renderEmailButtonHtml({
          align: typeof node.align === 'string' ? node.align : 'center',
          backgroundColor: bg,
          label,
          textColor: fg,
          url: safeUrl,
        })
      );
      continue;
    }

    if (type === 'paywall' && node.locked) {
      const heading =
        typeof node.heading === 'string' && node.heading.trim().length > 0
          ? node.heading.trim()
          : 'Paid subscribers only';
      const body =
        typeof node.body === 'string' && node.body.trim().length > 0
          ? node.body.trim()
          : 'Upgrade your subscription to unlock the rest of this issue.';
      const ctaLabel =
        typeof node.ctaLabel === 'string' && node.ctaLabel.trim().length > 0
          ? node.ctaLabel.trim()
          : 'Upgrade subscription';
      const safeUrl = sanitizeEmailUrl(node.ctaUrl, {
        allowHttp: ctx.allowHttpUrls,
        allowMailto: true,
        allowedHosts: ctx.allowedLinkHosts,
      });
      const btnHtml = safeUrl
        ? renderEmailButtonHtml({
            align: 'center',
            backgroundColor: ctx.accentColor,
            label: ctaLabel,
            textColor: '#ffffff',
            url: safeUrl,
          })
        : '';
      parts.push(
        `<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" class="ep-card ep-card-subtle" bgcolor="#f8fafc" style="margin:20px 0;background-color:#f8fafc;border:1px solid #cbd5e1;border-radius:12px;border-collapse:separate;">` +
          `<tr><td align="center" style="padding:24px 20px;text-align:center;">` +
          `<div style="margin:0 0 6px 0;font-size:11px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:${ctx.accentColor};">Subscriber Paywall</div>` +
          `<h3 class="ep-heading" style="margin:0 0 8px 0;font-size:18px;font-weight:700;color:#111827;">${escapeHtml(heading)}</h3>` +
          `<p class="ep-text" style="margin:0 0 12px 0;font-size:14px;line-height:1.5;color:#4b5563;">${escapeHtml(body)}</p>` +
          `${btnHtml}</td></tr></table>`
      );
      continue;
    }

    if (type === 'image' || type === 'img') {
      const safeSrc = sanitizeEmailUrl(node.url ?? node.src, {
        allowHttp: ctx.allowHttpUrls,
        allowMailto: false,
        allowedHosts: ctx.allowedMediaHosts,
      });
      if (!safeSrc) {
        ctx.warnings.push({
          code: 'UNSAFE_URL_STRIPPED',
          detail: `Blocked unsafe or data: image URL: ${formatUnknownUrlSnippet(node.url ?? node.src)}`,
          severity: 'warning',
        });
        continue;
      }
      const alt = typeof node.alt === 'string' ? node.alt.trim() : '';
      if (!alt) {
        ctx.warnings.push({
          code: 'IMAGE_MISSING_ALT',
          detail: `Image ${safeSrc.slice(0, 80)} has empty alt text.`,
          severity: 'warning',
        });
      }
      const rawWidth =
        typeof node.width === 'number' && Number.isFinite(node.width)
          ? Math.round(node.width)
          : ctx.availableWidthPx;
      const clampedWidth = Math.min(
        ctx.availableWidthPx,
        Math.max(48, rawWidth)
      );
      parts.push(
        `<div style="margin:14px 0;"><img src="${escapeHtml(safeSrc)}" alt="${escapeHtml(alt)}" width="${clampedWidth}" style="display:block;width:100%;max-width:${clampedWidth}px;height:auto;border:0;border-radius:8px;" /></div>`
      );
      continue;
    }

    if (type === 'codeBlock' || type === 'code_block') {
      const codeText = children
        .map((child) =>
          isPlainRecord(child) && Array.isArray(child.children)
            ? extractInlinePlainText(child.children)
            : isPlainRecord(child) && typeof child.text === 'string'
              ? child.text
              : ''
        )
        .join('\n');
      parts.push(
        `<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" bgcolor="#0f172a" style="margin:14px 0;background-color:#0f172a;border-radius:8px;border-collapse:separate;">` +
          `<tr><td style="padding:14px 16px;"><pre style="margin:0;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:13px;line-height:1.5;color:#f8fafc;white-space:pre-wrap;word-break:break-word;">${escapeHtml(codeText)}</pre></td></tr></table>`
      );
      continue;
    }

    if (type === 'table') {
      const rowsHtml = children
        .map((row) => {
          if (!isPlainRecord(row) || !Array.isArray(row.children)) return '';
          const cellsHtml = (row.children as readonly EmailPressJsonNode[])
            .map((cell) => {
              if (!isPlainRecord(cell)) return '';
              const isHeader =
                cell.type === 'tableHeaderCell' || cell.type === 'th';
              const tag = isHeader ? 'th' : 'td';
              const bg = isHeader ? '#f1f5f9' : '#ffffff';
              const cellInner = renderEmailBlocks(
                Array.isArray(cell.children)
                  ? (cell.children as readonly EmailPressJsonNode[])
                  : [],
                {
                  ...ctx,
                  availableWidthPx: Math.max(
                    120,
                    Math.floor(
                      ctx.availableWidthPx /
                        Math.max(1, (row.children as readonly unknown[]).length)
                    )
                  ),
                }
              );
              return `<${tag} valign="top" bgcolor="${bg}" style="border:1px solid #e2e8f0;padding:8px 10px;text-align:left;background-color:${bg};">${cellInner}</${tag}>`;
            })
            .join('');
          return `<tr>${cellsHtml}</tr>`;
        })
        .join('');
      parts.push(
        `<table role="grid" border="0" cellpadding="0" cellspacing="0" width="100%" style="margin:14px 0;border-collapse:collapse;border:1px solid #e2e8f0;">${rowsHtml}</table>`
      );
      continue;
    }

    if (type === 'ul' || type === 'ol') {
      const lis = children
        .map((li) => {
          if (!isPlainRecord(li) || !Array.isArray(li.children)) return '';
          const inner = renderInlineHtml(li.children, {
            ...ctx,
            mode: 'email',
          });
          return `<li class="ep-text" style="margin:0 0 6px 0;color:${ctx.textColor};font-size:15px;line-height:1.6;">${inner}</li>`;
        })
        .join('');
      parts.push(
        `<${type} style="margin:0 0 14px 0;padding-left:22px;color:${ctx.textColor};">${lis}</${type}>`
      );
      continue;
    }

    if (type === 'footnoteDefinition') {
      const ref = typeof node.ref === 'string' ? node.ref : '';
      const safeRef = escapeHtml(ref);
      const inner = renderEmailBlocks(children, ctx);
      parts.push(
        `<div id="fn-${safeRef}" class="ep-muted" style="margin:8px 0;padding-left:10px;border-left:2px solid #cbd5e1;font-size:13px;line-height:1.5;color:#64748b;"><strong>[${safeRef}]</strong> ${inner}</div>`
      );
      continue;
    }

    if (children.length > 0) {
      parts.push(renderEmailBlocks(children, ctx));
    }
  }

  return parts.join('');
}

function renderEmailColumnCard(
  col: EmailPressJsonNode,
  colWidthPx: number,
  ctx: Readonly<{
    accentColor: string;
    allowHttpUrls: boolean;
    allowedLinkHosts?: readonly string[];
    allowedMediaHosts?: readonly string[];
    availableWidthPx: number;
    gutterPx: number;
    insideMsoConditional: boolean;
    textColor: string;
    warnings: EmailPressWarning[];
  }>,
  insideMso: boolean
): string {
  const children = Array.isArray(col.children)
    ? (col.children as readonly EmailPressJsonNode[])
    : [];
  const bento = isBentoCardStyle(col.bentoCard) ? col.bentoCard : undefined;
  const cardAccent = sanitizeCssColor(bento?.accentColor) ?? ctx.accentColor;
  const surface = getBentoSurfaceTokens(bento?.surface, cardAccent);
  const pad = bento ? getBentoPaddingPx(bento.padding) : 8;
  const radius = bento ? getBentoRadiusPx(bento.radius) : 0;
  const innerWidth = Math.max(MIN_COLUMN_WIDTH_PX, colWidthPx - pad * 2);

  const innerHtml = renderEmailBlocks(children, {
    ...ctx,
    availableWidthPx: innerWidth,
    insideMsoConditional: insideMso,
    textColor: bento ? surface.textColor : ctx.textColor,
  });

  if (!bento) {
    return (
      `<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="border-collapse:collapse;">` +
      `<tr><td style="padding:${pad}px;">${innerHtml}</td></tr></table>`
    );
  }

  const badgeHtml = bento.badge
    ? `<div style="margin:0 0 8px 0;"><span style="display:inline-block;background-color:${surface.badgeBg};color:${surface.badgeColor};font-size:11px;font-weight:700;letter-spacing:0.04em;text-transform:uppercase;padding:3px 8px;border-radius:999px;">${escapeHtml(bento.badge)}</span></div>`
    : '';

  return (
    `<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" class="${surface.className}" bgcolor="${surface.bg}" style="background-color:${surface.bg};border:1px solid ${surface.border};border-radius:${radius}px;border-collapse:separate;">` +
    `<tr><td style="padding:${pad}px;color:${surface.textColor};">${badgeHtml}${innerHtml}</td></tr></table>`
  );
}

/**
 * Compiles a Plate document into Outlook / Gmail / dark-mode-safe XHTML 1.0
 * Transitional table HTML email with fluid-hybrid Bento ghost tables,
 * MSO hair-space buttons, downleveled Level-3 `<style>`, RFC 8058 headers,
 * plain-text fallback, and exact UTF-8 Gmail 102 KB clip telemetry.
 */
export function renderStaticEmailHtml(
  document: EmailPressDocument,
  options: RenderStaticEmailHtmlOptions = {}
): CompiledEmailHtmlResult {
  const tier = options.tier ?? 'public';
  const tierOrder = options.tierOrder ?? DEFAULT_TIER_ORDER;
  const warnings: EmailPressWarning[] = [];

  const pruned: PruneForAudienceResult = options.prePruned
    ? (() => {
        if (hasUnprojectedAuthoredMarks(document)) {
          throw new EmailPressUnprojectedAuthoredError();
        }
        return {
          document: { children: document.children },
          stats: {
            paywallTruncated: false,
            strippedBlockCount: 0,
            strippedChannelBlockCount: 0,
            strippedFootnoteCount: 0,
            strippedMalformedAudienceCount: 0,
            strippedTierBlockCount: 0,
          },
        };
      })()
    : pruneForAudience(document, {
        channel: 'email',
        paywallBehavior: options.paywallBehavior ?? 'cta',
        tier,
        tierOrder,
      });

  const accentColor = sanitizeCssColor(options.accentColor) ?? '#2563eb';
  const allowHttpUrls = options.allowHttpUrls ?? true;
  const containerWidthPx = Math.min(
    720,
    Math.max(
      320,
      Math.round(
        options.containerWidthPx ?? EMAILPRESS_DEFAULT_CONTAINER_WIDTH_PX
      )
    )
  );
  const gutterPx = Math.min(
    32,
    Math.max(4, Math.round(options.gutterPx ?? EMAILPRESS_DEFAULT_GUTTER_PX))
  );
  const lang =
    options.lang && /^[a-z]{2,3}(?:-[a-z0-9]{2,8})?$/i.test(options.lang)
      ? options.lang
      : 'en';

  const rejectCrlf = options.rejectCrlfHeaders ?? false;
  const subject = sanitizeEmailHeader(options.subject ?? 'Newsletter Issue', {
    maxLength: 200,
    rejectCrlf,
  });
  const replyTo = options.replyTo
    ? sanitizeEmailHeader(options.replyTo, { maxLength: 200, rejectCrlf })
    : undefined;
  const publicationName = options.publicationName
    ? sanitizeEmailHeader(options.publicationName, {
        maxLength: 120,
        rejectCrlf,
      })
    : undefined;

  const preheader = derivePreheader(
    pruned.document.children,
    options.preheader
  );

  // Validate RFC 8058 unsubscribe URL + optional mailto
  const safeUnsubscribeUrl = options.unsubscribeUrl
    ? sanitizeEmailUrl(options.unsubscribeUrl, {
        allowHttp: allowHttpUrls,
        allowMailto: false,
        allowedHosts: options.allowedLinkHosts,
      })
    : null;
  if (options.unsubscribeUrl && !safeUnsubscribeUrl) {
    if (rejectCrlf && hasHeaderControlChars(options.unsubscribeUrl)) {
      throw new Error(
        'List-Unsubscribe URL contains disallowed CRLF or control characters.'
      );
    }
    warnings.push({
      code: 'UNSAFE_URL_STRIPPED',
      detail: 'Stripped invalid unsubscribeUrl.',
      severity: 'warning',
    });
  }
  const safeUnsubscribeMailto = options.unsubscribeMailto
    ? sanitizeMailtoUrl(options.unsubscribeMailto)
    : null;
  if (options.unsubscribeMailto && !safeUnsubscribeMailto) {
    if (rejectCrlf && hasHeaderControlChars(options.unsubscribeMailto)) {
      throw new Error(
        'List-Unsubscribe mailto contains disallowed CRLF or control characters.'
      );
    }
    warnings.push({
      code: 'UNSAFE_URL_STRIPPED',
      detail: 'Stripped invalid unsubscribeMailto.',
      severity: 'warning',
    });
  }

  const listUnsubscribeParts: string[] = [];
  if (safeUnsubscribeMailto) {
    listUnsubscribeParts.push(`<${safeUnsubscribeMailto}>`);
  }
  if (safeUnsubscribeUrl) {
    listUnsubscribeParts.push(`<${safeUnsubscribeUrl}>`);
  }

  const headers: CompiledEmailHeaders = {
    ...(listUnsubscribeParts.length > 0
      ? { 'List-Unsubscribe': listUnsubscribeParts.join(', ') }
      : {}),
    ...(safeUnsubscribeUrl
      ? { 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' as const }
      : {}),
    ...(replyTo ? { 'Reply-To': replyTo } : {}),
    Subject: subject,
  };

  const safeViewInBrowserUrl = options.viewInBrowserUrl
    ? sanitizeEmailUrl(options.viewInBrowserUrl, {
        allowHttp: allowHttpUrls,
        allowMailto: false,
        allowedHosts: options.allowedLinkHosts,
      })
    : null;

  // Account for 1px sheet border + 24px cell padding on each side (50px total)
  // so fluid-hybrid inline-block columns never overflow and wrap on desktop.
  const contentInnerWidthPx = containerWidthPx - 50;
  const bodyHtml = renderEmailBlocks(pruned.document.children, {
    accentColor,
    allowHttpUrls,
    allowedLinkHosts: options.allowedLinkHosts,
    allowedMediaHosts: options.allowedMediaHosts,
    availableWidthPx: contentInnerWidthPx,
    gutterPx,
    insideMsoConditional: false,
    textColor: '#111827',
    warnings,
  });

  const topBarHtml =
    publicationName || safeViewInBrowserUrl
      ? `<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="margin:0 0 18px 0;border-bottom:1px solid #e5e7eb;padding-bottom:12px;"><tr>` +
        `<td align="left" style="font-size:13px;font-weight:700;color:#374151;" class="ep-muted">${publicationName ? escapeHtml(publicationName) : ''}</td>` +
        `<td align="right" style="font-size:12px;color:#6b7280;">${safeViewInBrowserUrl ? `<a href="${escapeHtml(safeViewInBrowserUrl)}" target="_blank" rel="noopener noreferrer" style="color:#6b7280;text-decoration:underline;">View in browser</a>` : ''}</td>` +
        `</tr></table>`
      : '';

  const footerParts: string[] = [];
  if (options.footerAddress) {
    footerParts.push(
      `<div style="margin:0 0 6px 0;">${escapeHtml(sanitizeEmailHeader(options.footerAddress, { maxLength: 240 }))}</div>`
    );
  }
  if (safeUnsubscribeUrl) {
    footerParts.push(
      `<div><a href="${escapeHtml(safeUnsubscribeUrl)}" target="_blank" rel="noopener noreferrer" style="color:#6b7280;text-decoration:underline;">Unsubscribe</a></div>`
    );
  }
  const footerHtml =
    footerParts.length > 0
      ? `<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="margin:24px 0 0 0;border-top:1px solid #e5e7eb;"><tr><td align="center" class="ep-muted" style="padding:16px 0 0 0;font-size:12px;line-height:1.5;color:#6b7280;text-align:center;">${footerParts.join('')}</td></tr></table>`
      : '';

  // Strictly Level-3 CSS with zero nesting so Gmail never drops the <style> block.
  const styleBlock =
    `<style type="text/css">` +
    `body{margin:0;padding:0;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;}` +
    `table,td{border-collapse:collapse;mso-table-lspace:0pt;mso-table-rspace:0pt;}` +
    `img{border:0;height:auto;line-height:100%;outline:none;text-decoration:none;}` +
    `@media only screen and (max-width:600px){` +
    `.ep-container{width:100% !important;max-width:100% !important;}` +
    `.ep-col{display:block !important;width:100% !important;max-width:100% !important;margin-right:0 !important;}` +
    `}` +
    `@media (prefers-color-scheme:dark){` +
    `body,.ep-outer{background-color:#0b1120 !important;color:#f1f5f9 !important;}` +
    `.ep-sheet{background-color:#111827 !important;border-color:#1f2937 !important;}` +
    `.ep-heading,.ep-text{color:#f8fafc !important;}` +
    `.ep-muted{color:#94a3b8 !important;}` +
    `.ep-card-default,.ep-card-subtle,.ep-card-outline{background-color:#1e293b !important;border-color:#334155 !important;color:#f8fafc !important;}` +
    `.ep-card-accent{background-color:#172554 !important;border-color:#3b82f6 !important;color:#f8fafc !important;}` +
    `li::marker{color:#94a3b8 !important;}` +
    `}` +
    `[data-ogsc] .ep-heading,[data-ogsc] .ep-text{color:#f8fafc !important;}` +
    `[data-ogsc] .ep-muted{color:#94a3b8 !important;}` +
    `[data-ogsb].ep-outer,[data-ogsb] .ep-outer{background-color:#0b1120 !important;}` +
    `[data-ogsb] .ep-sheet{background-color:#111827 !important;}` +
    `[data-ogsb] .ep-card-default,[data-ogsb] .ep-card-subtle,[data-ogsb] .ep-card-outline{background-color:#1e293b !important;}` +
    `[data-ogsb] .ep-card-accent{background-color:#172554 !important;border-color:#3b82f6 !important;}` +
    `</style>`;

  const html =
    `<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd">` +
    `<html lang="${lang}" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">` +
    `<head>` +
    `<meta http-equiv="Content-Type" content="text/html; charset=UTF-8" />` +
    `<meta name="viewport" content="width=device-width, initial-scale=1.0" />` +
    `<meta name="color-scheme" content="light dark" />` +
    `<meta name="supported-color-schemes" content="light dark only" />` +
    `<title>${escapeHtml(subject)}</title>` +
    `<!--[if mso]><noscript><xml><o:OfficeDocumentSettings><o:AllowPNG/><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml></noscript><style type="text/css">.mj-outlook-group-fix{width:100% !important;}</style><![endif]-->${
      styleBlock
    }</head>` +
    `<body class="ep-outer" bgcolor="#f1f5f9" style="margin:0;padding:0;background-color:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#111827;">${renderRspamdSafePreheaderHtml(
      preheader
    )}<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" class="ep-outer" bgcolor="#f1f5f9" style="background-color:#f1f5f9;">` +
    `<tr><td align="center" style="padding:24px 12px;">` +
    `<!--[if mso | IE]><table role="presentation" align="center" border="0" cellpadding="0" cellspacing="0" width="${containerWidthPx}" style="width:${containerWidthPx}px;"><tr><td><![endif]-->` +
    `<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" class="ep-container ep-sheet" bgcolor="#ffffff" style="width:100%;max-width:${containerWidthPx}px;background-color:#ffffff;border:1px solid #e2e8f0;border-radius:12px;border-collapse:separate;">` +
    `<tr><td style="padding:24px;">${topBarHtml}${bodyHtml}${footerHtml}</td></tr></table>` +
    `<!--[if mso | IE]></td></tr></table><![endif]-->` +
    `</td></tr></table>` +
    `</body></html>`;

  const byteLength = utf8ByteLength(html);
  const clippedByGmail = byteLength > GMAIL_CLIP_LIMIT_BYTES;
  if (clippedByGmail) {
    warnings.push({
      code: 'GMAIL_CLIP_EXCEEDED',
      detail: `Compiled email HTML is ${byteLength} bytes, exceeding Gmail's ${GMAIL_CLIP_LIMIT_BYTES}-byte clip limit by ${byteLength - GMAIL_CLIP_LIMIT_BYTES} bytes.`,
      severity: 'error',
    });
  }

  const bodyText = extractNodePlainText(pruned.document.children, {
    allowHttp: allowHttpUrls,
    allowedLinkHosts: options.allowedLinkHosts,
  });
  const textLines: string[] = [bodyText];
  if (options.footerAddress) {
    textLines.push(
      `---\n${sanitizeEmailHeader(options.footerAddress, { maxLength: 240 })}`
    );
  }
  if (safeUnsubscribeUrl) {
    textLines.push(`Unsubscribe: ${safeUnsubscribeUrl}`);
  }

  return {
    byteLength,
    clippedByGmail,
    document: pruned.document,
    gmailClipLimitBytes: GMAIL_CLIP_LIMIT_BYTES,
    headers,
    headroomBytes: GMAIL_CLIP_LIMIT_BYTES - byteLength,
    html,
    preheader,
    stats: pruned.stats,
    text: textLines.filter(Boolean).join('\n\n'),
    warnings,
  };
}

function renderSemanticBlocks(
  nodes: readonly EmailPressJsonNode[],
  ctx: Readonly<{
    accentColor: string;
    allowHttpUrls: boolean;
    allowedLinkHosts?: readonly string[];
    allowedMediaHosts?: readonly string[];
    mode: 'rss' | 'web';
    warnings: EmailPressWarning[];
  }>
): string {
  const parts: string[] = [];
  let i = 0;

  while (i < nodes.length) {
    const node = nodes[i];
    if (!isPlainRecord(node)) {
      i += 1;
      continue;
    }
    const type = typeof node.type === 'string' ? node.type : '';
    const children = Array.isArray(node.children)
      ? (node.children as readonly EmailPressJsonNode[])
      : [];

    const listType =
      type === 'paragraph' || type === 'p'
        ? typeof node.listType === 'string'
          ? node.listType
          : typeof node.listStyleType === 'string'
            ? node.listStyleType
            : ''
        : '';
    if (listType) {
      const isOrdered = listType === 'numbered' || listType === 'decimal';
      const isTask = listType === 'task' || listType === 'todo';
      const tag = isOrdered ? 'ol' : 'ul';
      const items: string[] = [];
      while (i < nodes.length) {
        const cur = nodes[i];
        if (!isPlainRecord(cur)) break;
        const curType = typeof cur.type === 'string' ? cur.type : '';
        const curList =
          curType === 'paragraph' || curType === 'p'
            ? typeof cur.listType === 'string'
              ? cur.listType
              : typeof cur.listStyleType === 'string'
                ? cur.listStyleType
                : ''
            : '';
        if (!curList) break;
        const curOrdered = curList === 'numbered' || curList === 'decimal';
        const curTask = curList === 'task' || curList === 'todo';
        if (curOrdered !== isOrdered || curTask !== isTask) {
          break;
        }
        const prefix = curTask ? (cur.checked ? '&#9745; ' : '&#9744; ') : '';
        items.push(
          `<li>${prefix}${renderInlineHtml(Array.isArray(cur.children) ? cur.children : [], ctx)}</li>`
        );
        i += 1;
      }
      parts.push(
        isTask
          ? `<${tag} style="list-style:none;padding-left:0;">${items.join('')}</${tag}>`
          : `<${tag}>${items.join('')}</${tag}>`
      );
      continue;
    }

    i += 1;

    const headingLevel = getHeadingLevel(node);
    if (headingLevel !== null) {
      parts.push(
        `<h${headingLevel}>${renderInlineHtml(children, ctx)}</h${headingLevel}>`
      );
      continue;
    }

    if (type === 'paragraph' || type === 'p') {
      parts.push(`<p>${renderInlineHtml(children, ctx)}</p>`);
      continue;
    }

    if (type === 'horizontalRule' || type === 'hr') {
      parts.push('<hr />');
      continue;
    }

    if (type === 'blockquote') {
      parts.push(
        `<blockquote>${renderSemanticBlocks(children, ctx)}</blockquote>`
      );
      continue;
    }

    if (type === 'callout') {
      const bento = isBentoCardStyle(node.bentoCard)
        ? node.bentoCard
        : undefined;
      const surface = bento?.surface ?? 'subtle';
      const badgeHtml = bento?.badge
        ? `<div class="ep-badge">${escapeHtml(bento.badge)}</div>`
        : '';
      parts.push(
        `<aside class="ep-web-card ep-web-card-${surface}">${badgeHtml}${renderSemanticBlocks(children, ctx)}</aside>`
      );
      continue;
    }

    if (type === 'columnGroup') {
      const cols = children.filter(
        (child) => isPlainRecord(child) && child.type === 'column'
      );
      if (cols.length === 0) continue;
      const colHtml = cols
        .map((col) => {
          const w =
            typeof col.width === 'number' &&
            Number.isFinite(col.width) &&
            col.width > 0
              ? col.width
              : 1;
          const bento = isBentoCardStyle(col.bentoCard)
            ? col.bentoCard
            : undefined;
          const surfaceClass = bento
            ? ` ep-web-card ep-web-card-${bento.surface ?? 'default'}`
            : '';
          const badgeHtml = bento?.badge
            ? `<div class="ep-badge">${escapeHtml(bento.badge)}</div>`
            : '';
          const colChildren = Array.isArray(col.children)
            ? (col.children as readonly EmailPressJsonNode[])
            : [];
          return `<div class="ep-web-col${surfaceClass}" style="flex:${w} 1 0%;">${badgeHtml}${renderSemanticBlocks(colChildren, ctx)}</div>`;
        })
        .join('');
      parts.push(`<div class="ep-web-bento">${colHtml}</div>`);
      continue;
    }

    if (type === 'ctaButton') {
      const label =
        typeof node.label === 'string' && node.label.trim().length > 0
          ? node.label.trim()
          : 'Continue reading';
      const safeUrl = sanitizeEmailUrl(node.url, {
        allowHttp: ctx.allowHttpUrls,
        allowMailto: true,
        allowedHosts: ctx.allowedLinkHosts,
      });
      if (!safeUrl) {
        ctx.warnings.push({
          code: 'UNSAFE_URL_STRIPPED',
          detail: `Stripped CTA button with disallowed URL: ${formatUnknownUrlSnippet(node.url)}`,
          severity: 'warning',
        });
        continue;
      }
      parts.push(
        `<p class="ep-web-cta"><a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" class="ep-web-btn">${escapeHtml(label)}</a></p>`
      );
      continue;
    }

    if (type === 'paywall' && node.locked) {
      const heading =
        typeof node.heading === 'string' && node.heading.trim().length > 0
          ? node.heading.trim()
          : 'Paid subscribers only';
      const body =
        typeof node.body === 'string' && node.body.trim().length > 0
          ? node.body.trim()
          : 'Upgrade your subscription to unlock the rest of this issue.';
      const ctaLabel =
        typeof node.ctaLabel === 'string' && node.ctaLabel.trim().length > 0
          ? node.ctaLabel.trim()
          : 'Upgrade subscription';
      const safeUrl = sanitizeEmailUrl(node.ctaUrl, {
        allowHttp: ctx.allowHttpUrls,
        allowMailto: true,
        allowedHosts: ctx.allowedLinkHosts,
      });
      const ctaHtml = safeUrl
        ? `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" class="ep-web-btn">${escapeHtml(ctaLabel)}</a>`
        : '';
      parts.push(
        `<section class="ep-web-paywall"><h3>${escapeHtml(heading)}</h3><p>${escapeHtml(body)}</p>${ctaHtml}</section>`
      );
      continue;
    }

    if (type === 'image' || type === 'img') {
      const safeSrc = sanitizeEmailUrl(node.url ?? node.src, {
        allowHttp: ctx.allowHttpUrls,
        allowMailto: false,
        allowedHosts: ctx.allowedMediaHosts,
      });
      if (!safeSrc) {
        ctx.warnings.push({
          code: 'UNSAFE_URL_STRIPPED',
          detail: `Blocked unsafe or data: image URL: ${formatUnknownUrlSnippet(node.url ?? node.src)}`,
          severity: 'warning',
        });
        continue;
      }
      const alt = typeof node.alt === 'string' ? node.alt.trim() : '';
      parts.push(
        `<figure><img src="${escapeHtml(safeSrc)}" alt="${escapeHtml(alt)}" loading="lazy" /></figure>`
      );
      continue;
    }

    if (type === 'codeBlock' || type === 'code_block') {
      const codeText = children
        .map((child) =>
          isPlainRecord(child) && Array.isArray(child.children)
            ? extractInlinePlainText(child.children)
            : isPlainRecord(child) && typeof child.text === 'string'
              ? child.text
              : ''
        )
        .join('\n');
      parts.push(`<pre><code>${escapeHtml(codeText)}</code></pre>`);
      continue;
    }

    if (type === 'table') {
      const rows = children
        .map((row) => {
          if (!isPlainRecord(row) || !Array.isArray(row.children)) return '';
          const cells = (row.children as readonly EmailPressJsonNode[])
            .map((cell) => {
              if (!isPlainRecord(cell)) return '';
              const tag =
                cell.type === 'tableHeaderCell' || cell.type === 'th'
                  ? 'th'
                  : 'td';
              return `<${tag}>${renderSemanticBlocks(Array.isArray(cell.children) ? (cell.children as readonly EmailPressJsonNode[]) : [], ctx)}</${tag}>`;
            })
            .join('');
          return `<tr>${cells}</tr>`;
        })
        .join('');
      parts.push(`<table>${rows}</table>`);
      continue;
    }

    if (type === 'ul' || type === 'ol') {
      const lis = children
        .map((li) =>
          isPlainRecord(li) && Array.isArray(li.children)
            ? `<li>${renderInlineHtml(li.children, ctx)}</li>`
            : ''
        )
        .join('');
      parts.push(`<${type}>${lis}</${type}>`);
      continue;
    }

    if (type === 'footnoteDefinition') {
      const ref = typeof node.ref === 'string' ? node.ref : '';
      const safeRef = escapeHtml(ref);
      parts.push(
        `<div id="fn-${safeRef}" class="ep-web-footnote"><strong>[${safeRef}]</strong> ${renderSemanticBlocks(children, ctx)}</div>`
      );
      continue;
    }

    if (children.length > 0) {
      parts.push(renderSemanticBlocks(children, ctx));
    }
  }

  return parts.join('');
}

export function compileWebHtml(
  document: EmailPressDocument,
  options: CompileWebHtmlOptions = {}
): CompiledWebHtmlResult {
  const tier = options.tier ?? 'public';
  const tierOrder = options.tierOrder ?? DEFAULT_TIER_ORDER;
  const warnings: EmailPressWarning[] = [];

  const pruned: PruneForAudienceResult = options.prePruned
    ? (() => {
        if (hasUnprojectedAuthoredMarks(document)) {
          throw new EmailPressUnprojectedAuthoredError();
        }
        return {
          document: { children: document.children },
          stats: {
            paywallTruncated: false,
            strippedBlockCount: 0,
            strippedChannelBlockCount: 0,
            strippedFootnoteCount: 0,
            strippedMalformedAudienceCount: 0,
            strippedTierBlockCount: 0,
          },
        };
      })()
    : pruneForAudience(document, {
        channel: 'web',
        paywallBehavior: options.paywallBehavior ?? 'cta',
        tier,
        tierOrder,
      });

  const accentColor = sanitizeCssColor(options.accentColor) ?? '#2563eb';
  const allowHttpUrls = options.allowHttpUrls ?? true;
  const bodyHtml = renderSemanticBlocks(pruned.document.children, {
    accentColor,
    allowHttpUrls,
    allowedLinkHosts: options.allowedLinkHosts,
    allowedMediaHosts: options.allowedMediaHosts,
    mode: 'web',
    warnings,
  });

  const safeCanonical = options.canonicalUrl
    ? sanitizeEmailUrl(options.canonicalUrl, {
        allowHttp: allowHttpUrls,
        allowMailto: false,
        allowedHosts: options.allowedLinkHosts,
      })
    : null;
  const title = sanitizeEmailHeader(options.title ?? 'Newsletter Issue', {
    maxLength: 200,
  });

  const html =
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8" />` +
    `<meta name="viewport" content="width=device-width,initial-scale=1" />` +
    `<title>${escapeHtml(title)}</title>${
      safeCanonical
        ? `<link rel="canonical" href="${escapeHtml(safeCanonical)}" />`
        : ''
    }<style>` +
    `:root{color-scheme:light dark;--ep-accent:${accentColor};--ep-bg:#ffffff;--ep-fg:#0f172a;--ep-muted:#475569;--ep-surface:#f8fafc;--ep-border:#e2e8f0;}` +
    `@media (prefers-color-scheme:dark){:root{--ep-bg:#0b1120;--ep-fg:#f8fafc;--ep-muted:#94a3b8;--ep-surface:#1e293b;--ep-border:#334155;}}` +
    `body{margin:0;padding:32px 16px;background:var(--ep-bg);color:var(--ep-fg);font-family:system-ui,-apple-system,sans-serif;line-height:1.65;}` +
    `.ep-article{max-width:740px;margin:0 auto;}` +
    `.ep-web-bento{display:flex;gap:16px;margin:20px 0;flex-wrap:wrap;}` +
    `.ep-web-col{min-width:220px;box-sizing:border-box;}` +
    `.ep-web-card{padding:18px;border-radius:12px;border:1px solid var(--ep-border);background:var(--ep-surface);}` +
    `.ep-web-card-accent{border-color:var(--ep-accent);}` +
    `.ep-web-card-dark{background:#0f172a;color:#f8fafc;border-color:#1e293b;}` +
    `.ep-badge{display:inline-block;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.05em;padding:2px 8px;border-radius:999px;background:var(--ep-border);margin-bottom:8px;}` +
    `.ep-web-btn{display:inline-block;padding:10px 20px;border-radius:8px;background:var(--ep-accent);color:#ffffff;text-decoration:none;font-weight:600;}` +
    `.ep-web-paywall{margin:24px 0;padding:24px;border-radius:12px;border:1px solid var(--ep-border);background:var(--ep-surface);text-align:center;}` +
    `.ep-web-footnote{margin-top:12px;font-size:13px;color:var(--ep-muted);}` +
    `img{max-width:100%;height:auto;border-radius:8px;}pre{padding:16px;border-radius:8px;background:#0f172a;color:#f8fafc;overflow:auto;}` +
    `table{width:100%;border-collapse:collapse;margin:16px 0;}th,td{border:1px solid var(--ep-border);padding:8px 10px;text-align:left;}` +
    `</style></head><body><article class="ep-article">${bodyHtml}</article></body></html>`;

  return {
    byteLength: utf8ByteLength(html),
    document: pruned.document,
    html,
    stats: pruned.stats,
    text: extractNodePlainText(pruned.document.children, {
      allowHttp: allowHttpUrls,
      allowedLinkHosts: options.allowedLinkHosts,
    }),
    warnings,
  };
}

export function compileRssHtml(
  document: EmailPressDocument,
  options: CompileRssHtmlOptions = {}
): CompiledRssHtmlResult {
  const tier = options.tier ?? 'public';
  const tierOrder = options.tierOrder ?? DEFAULT_TIER_ORDER;
  const warnings: EmailPressWarning[] = [];

  const pruned: PruneForAudienceResult = options.prePruned
    ? (() => {
        if (hasUnprojectedAuthoredMarks(document)) {
          throw new EmailPressUnprojectedAuthoredError();
        }
        return {
          document: { children: document.children },
          stats: {
            paywallTruncated: false,
            strippedBlockCount: 0,
            strippedChannelBlockCount: 0,
            strippedFootnoteCount: 0,
            strippedMalformedAudienceCount: 0,
            strippedTierBlockCount: 0,
          },
        };
      })()
    : pruneForAudience(document, {
        channel: 'rss',
        paywallBehavior: options.paywallBehavior ?? 'cta',
        tier,
        tierOrder,
      });

  const allowHttpUrls = options.allowHttpUrls ?? true;
  const html = renderSemanticBlocks(pruned.document.children, {
    accentColor: '#2563eb',
    allowHttpUrls,
    allowedLinkHosts: options.allowedLinkHosts,
    allowedMediaHosts: options.allowedMediaHosts,
    mode: 'rss',
    warnings,
  });
  const text = extractNodePlainText(pruned.document.children, {
    allowHttp: allowHttpUrls,
    allowedLinkHosts: options.allowedLinkHosts,
  });

  const rawTitle = sanitizeEmailHeader(options.title ?? 'Newsletter Issue', {
    maxLength: 200,
  });
  const title = escapeXml(rawTitle);
  const safeLink = options.link
    ? sanitizeEmailUrl(options.link, {
        allowHttp: allowHttpUrls,
        allowMailto: false,
        allowedHosts: options.allowedLinkHosts,
      })
    : null;
  const rawGuid = sanitizeEmailHeader(options.guid ?? safeLink ?? rawTitle, {
    maxLength: 240,
  });
  const guid = escapeXml(rawGuid);
  const pubDate = escapeXml(
    sanitizeEmailHeader(options.pubDate ?? new Date(0).toUTCString(), {
      maxLength: 80,
    })
  );
  const description = escapeXml(
    derivePreheader(pruned.document.children, undefined)
  );
  const itemXml =
    `<item>` +
    `<title>${title}</title>${
      safeLink ? `<link>${escapeXml(safeLink)}</link>` : ''
    }<guid isPermaLink="${safeLink && guid === escapeXml(safeLink) ? 'true' : 'false'}">${guid}</guid>` +
    `<pubDate>${pubDate}</pubDate>` +
    `<description>${description}</description>` +
    `<content:encoded><![CDATA[${escapeCdata(html)}]]></content:encoded>` +
    `</item>`;

  return {
    byteLength: utf8ByteLength(html),
    document: pruned.document,
    html,
    itemXml,
    stats: pruned.stats,
    text,
    warnings,
  };
}

export function compileEmailPressIssue(
  document: EmailPressDocument,
  options: CompileEmailPressIssueOptions = {}
): CompiledEmailPressIssue {
  const tier = options.tier ?? 'public';
  const web = compileWebHtml(document, {
    accentColor: options.accentColor,
    allowHttpUrls: options.allowHttpUrls,
    allowedLinkHosts: options.allowedLinkHosts,
    allowedMediaHosts: options.allowedMediaHosts,
    canonicalUrl: options.canonicalUrl,
    paywallBehavior: options.paywallBehavior,
    publicationName: options.publicationName,
    tier,
    tierOrder: options.tierOrder,
    title: options.title ?? options.subject,
  });

  const email = renderStaticEmailHtml(document, {
    accentColor: options.accentColor,
    allowHttpUrls: options.allowHttpUrls,
    allowedLinkHosts: options.allowedLinkHosts,
    allowedMediaHosts: options.allowedMediaHosts,
    containerWidthPx: options.containerWidthPx,
    footerAddress: options.footerAddress,
    fromName: options.fromName,
    gutterPx: options.gutterPx,
    lang: options.lang,
    paywallBehavior: options.paywallBehavior,
    preheader: options.preheader,
    publicationName: options.publicationName,
    rejectCrlfHeaders: options.rejectCrlfHeaders,
    replyTo: options.replyTo,
    subject: options.subject ?? options.title,
    tier,
    tierOrder: options.tierOrder,
    unsubscribeMailto: options.unsubscribeMailto,
    unsubscribeUrl: options.unsubscribeUrl,
    viewInBrowserUrl: options.viewInBrowserUrl ?? options.canonicalUrl,
  });

  const rss = compileRssHtml(document, {
    allowHttpUrls: options.allowHttpUrls,
    allowedLinkHosts: options.allowedLinkHosts,
    allowedMediaHosts: options.allowedMediaHosts,
    guid: options.guid,
    link: options.canonicalUrl,
    paywallBehavior: options.paywallBehavior,
    pubDate: options.pubDate,
    tier,
    tierOrder: options.tierOrder,
    title: options.title ?? options.subject,
  });

  return {
    email,
    rss,
    tier,
    warnings: [...web.warnings, ...email.warnings, ...rss.warnings],
    web,
  };
}
