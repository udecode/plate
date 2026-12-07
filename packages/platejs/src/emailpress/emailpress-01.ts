/**
 * Pure, zero-import, Web-Standard (ES2023 + DOM) dual-target compiler for
 * Plate Bento newsletters and emails. Shared byte-for-byte across MIT, Pro
 * (`@plate-pro/emailpress`), and Business (`@plate-business/security-kernel`).
 */

/** Target publication channel evaluated during audience pruning and compilation. */
export type EmailPressChannel = 'email' | 'rss' | 'text' | 'web';

/** Channel visibility scope declared on a block's `audience` rule. */
export type EmailPressAudienceChannels = 'both' | 'email' | 'web';

/** Per-block audience gating rule restricting visibility by channel and subscriber tier. */
export type EmailPressAudience = Readonly<{
  channels?: EmailPressAudienceChannels;
  minTier?: string;
  tiers?: readonly string[];
}>;

/** Visual surface preset applied to a Bento card container in email and web output. */
export type BentoCardSurface =
  | 'accent'
  | 'dark'
  | 'default'
  | 'outline'
  | 'subtle';

/** Inner padding scale token for a Bento card container. */
export type BentoCardPadding = 'lg' | 'md' | 'sm';

/** Corner radius scale token for a Bento card container. */
export type BentoCardRadius = 'lg' | 'md' | 'none';

/** Styling configuration attached to a callout or column rendered as a Bento card. */
export type BentoCardStyle = Readonly<{
  accentColor?: string;
  badge?: string;
  padding?: BentoCardPadding;
  radius?: BentoCardRadius;
  surface?: BentoCardSurface;
}>;

/** Read-only JSON representation of a Plate element or text node consumed by EmailPress. */
export type EmailPressJsonNode = Readonly<Record<string, unknown>>;

/** Root Plate document payload accepted by the EmailPress pruner and compilers. */
export type EmailPressDocument = Readonly<{
  children: readonly EmailPressJsonNode[];
  meta?: Readonly<Record<string, unknown>>;
  records?: Readonly<Record<string, unknown>>;
  roots?: Readonly<Record<string, readonly EmailPressJsonNode[]>>;
}>;

/** Diagnostic warning or error emitted during HTML compilation or URL sanitization. */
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

/** Configuration controlling channel, tier, depth, paywall, and metadata stripping for `pruneForAudience`. */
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

/** Telemetry counters recording how many blocks and footnotes were removed during audience pruning. */
export type PruneForAudienceStats = Readonly<{
  paywallTruncated: boolean;
  strippedBlockCount: number;
  strippedChannelBlockCount: number;
  strippedFootnoteCount: number;
  strippedMalformedAudienceCount: number;
  strippedTierBlockCount: number;
}>;

/** Output of `pruneForAudience` containing the sanitized document tree, optional paywall trigger, and removal stats. */
export type PruneForAudienceResult = Readonly<{
  document: Readonly<{ children: readonly EmailPressJsonNode[] }>;
  paywallNode?: EmailPressJsonNode;
  stats: PruneForAudienceStats;
}>;

/** Compilation options for rendering a Plate document into static table-based HTML email. */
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

/** Sanitized RFC 5322 and RFC 8058 email headers produced alongside compiled email HTML. */
export type CompiledEmailHeaders = Readonly<{
  'List-Unsubscribe'?: string;
  'List-Unsubscribe-Post'?: 'List-Unsubscribe=One-Click';
  'Reply-To'?: string;
  Subject: string;
}>;

/** Result of `renderStaticEmailHtml` with compiled XHTML, plain-text fallback, headers, and Gmail clip metrics. */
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

/** Compilation options for rendering a Plate document into a standalone semantic web article. */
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

/** Result of `compileWebHtml` with compiled HTML, plain-text body, pruned AST, and diagnostics. */
export type CompiledWebHtmlResult = Readonly<{
  byteLength: number;
  document: Readonly<{ children: readonly EmailPressJsonNode[] }>;
  html: string;
  stats: PruneForAudienceStats;
  text: string;
  warnings: readonly EmailPressWarning[];
}>;

/** Compilation options for rendering a Plate document into RSS HTML and an RSS `<item>` XML fragment. */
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

/** Result of `compileRssHtml` with semantic HTML, XML `<item>` payload, plain-text body, and diagnostics. */
export type CompiledRssHtmlResult = Readonly<{
  byteLength: number;
  document: Readonly<{ children: readonly EmailPressJsonNode[] }>;
  html: string;
  itemXml: string;
  stats: PruneForAudienceStats;
  text: string;
  warnings: readonly EmailPressWarning[];
}>;

/** Shared compilation options for compiling a newsletter issue across web, email, and RSS targets in one call. */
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

/** Combined web, email, and RSS compilation outputs with merged warnings for a single issue tier. */
export type CompiledEmailPressIssue = Readonly<{
  email: CompiledEmailHtmlResult;
  rss: CompiledRssHtmlResult;
  tier: string;
  warnings: readonly EmailPressWarning[];
  web: CompiledWebHtmlResult;
}>;

/** Default subscriber tier progression from least privileged (`public`) to paid (`paid`). */
export const DEFAULT_TIER_ORDER = ['public', 'free', 'paid'] as const;

/** Maximum UTF-8 HTML byte budget (102,400 bytes) before Gmail clips an incoming email message. */
export const GMAIL_CLIP_LIMIT_BYTES = 102_400;

/** Default outer email sheet width in pixels when `containerWidthPx` is omitted. */
export const EMAILPRESS_DEFAULT_CONTAINER_WIDTH_PX = 600;

/** Default horizontal gutter spacing in pixels between Bento columns in compiled email output. */
export const EMAILPRESS_DEFAULT_GUTTER_PX = 12;

export const MAX_DEFAULT_DEPTH = 24;
export const MAX_DEFAULT_NODES = 20_000;
export const MIN_COLUMN_WIDTH_PX = 80;
export const MAX_MSO_FONT_WIDTH_PCT = 500;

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
export const TIER_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/i;
const MAILTO_ADDR_RE =
  /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;
export const LEGACY_HEADING_RE = /^h([1-6])$/i;

export function hasHeaderControlChars(value: string): boolean {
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

export function formatUnknownUrlSnippet(value: unknown): string {
  return typeof value === 'string' ? value.slice(0, 80) : '';
}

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

export function isPlainRecord(
  value: unknown
): value is Record<string, unknown> {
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

/** Measures the exact UTF-8 byte length of a string for email size budgets without Node buffers. */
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

/** Escapes HTML text and attribute metacharacters (`&`, `<`, `>`, `"`, `'`). */
export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** Escapes XML text and attribute metacharacters using `&apos;` for single quotes. */
export function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

/** Splits any embedded `]]>` sequence so HTML content embeds safely inside an XML CDATA section. */
export function escapeCdata(value: string): string {
  return value.replaceAll(']]>', ']]]]><![CDATA[>');
}

/** Validates and normalizes hex, `rgb(...)`, or allowlisted named CSS colors, rejecting CSS injection tokens. */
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

/** Removes or rejects CRLF and control characters from an email header value and enforces a maximum length. */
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

/** Validates a `mailto:` URI, rejecting header-injection characters and retaining only safe `subject` and `body` query parameters. */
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

/** Validates an `https:`, optional `http:`, or optional `mailto:` URL against protocol, credential, and host-allowlist checks. */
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

/** Runtime type guard verifying that an unknown value is a well-formed, prototype-safe `EmailPressAudience` rule. */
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

/** Runtime type guard verifying that an unknown value is a valid, prototype-safe `BentoCardStyle` descriptor. */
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

/** Iteratively scans a document tree for unprojected `authored` marks, failing closed if the traversal step budget is exhausted. */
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
