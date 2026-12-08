// Zero-import, strict Web-Standard ES2023+DOM ("types": []) Page Chrome Engine.
// 5-way byte-identical across MIT (apps/www/src/registry/lib), Pro (@plate-pro/docs-press),
// Business (@plate-business/security-kernel), and private-apps/{agent,paper} security mirrors.

/** Version tag included in page-chrome digests and compiled print seals. */
export const PAGE_CHROME_ENGINE_VERSION = 1 as const;

/** Canonical Plate element type (`sectionBreak`) dividing document pagination sections. */
export const PAGE_CHROME_SECTION_BREAK_TYPE = 'sectionBreak' as const;

/** Canonical Plate element type (`inlineCaption`) for auto-numbered figure, table, equation, and listing captions. */
export const PAGE_CHROME_INLINE_CAPTION_TYPE = 'inlineCaption' as const;

/** Canonical Plate element type (`crossRef`) for live bookmark and caption cross-references. */
export const PAGE_CHROME_CROSS_REF_TYPE = 'crossRef' as const;

/** Canonical Plate element type (`tableOfCaptions`) for generated lists of figures or tables. */
export const PAGE_CHROME_TABLE_OF_CAPTIONS_TYPE = 'tableOfCaptions' as const;

/** Supported editor content-width presets in pageless view (`narrow`, `medium`, `wide`, `full`). */
export const PAGELESS_WIDTH_PRESETS = [
  'narrow',
  'medium',
  'wide',
  'full',
] as const;

/** Union of supported pageless viewport width presets. */
export type PagelessWidthPreset = (typeof PAGELESS_WIDTH_PRESETS)[number];

/** Pixel widths mapped to each `PagelessWidthPreset` (`null` for `full`). */
export const PAGELESS_WIDTH_PX: Readonly<
  Record<PagelessWidthPreset, number | null>
> = Object.freeze({
  full: null,
  medium: 768,
  narrow: 640,
  wide: 960,
});

/** Supported auto-numbered caption categories (`figure`, `table`, `equation`, `listing`). */
export const INLINE_CAPTION_KINDS = [
  'figure',
  'table',
  'equation',
  'listing',
] as const;

/** Union of supported auto-numbered inline caption categories. */
export type InlineCaptionKind = (typeof INLINE_CAPTION_KINDS)[number];

/** Human-readable singular prefix labels mapped to each `InlineCaptionKind`. */
export const INLINE_CAPTION_LABELS: Readonly<
  Record<InlineCaptionKind, string>
> = Object.freeze({
  equation: 'Equation',
  figure: 'Figure',
  listing: 'Listing',
  table: 'Table',
});

/** Supported display formats for `crossRef` nodes (`label-and-number`, `full`, `page-number`, `text`). */
export const CROSS_REF_FORMATS = [
  'label-and-number',
  'full',
  'page-number',
  'text',
] as const;

/** Union of supported cross-reference rendering formats. */
export type CrossRefFormat = (typeof CROSS_REF_FORMATS)[number];

/** Legal line-numbering restart modes (`continuous`, `newPage`, `newSection`). */
export const LINE_NUMBER_RESTART_MODES = [
  'continuous',
  'newPage',
  'newSection',
] as const;

/** Union of supported legal line-numbering restart modes. */
export type LineNumberRestartMode = (typeof LINE_NUMBER_RESTART_MODES)[number];

/** Supported page watermark layout styles (`diagonal`, `tiled`, `banner`). */
export const WATERMARK_LAYOUTS = ['diagonal', 'tiled', 'banner'] as const;

/** Union of supported page watermark layout modes. */
export type WatermarkLayout = (typeof WATERMARK_LAYOUTS)[number];

/** Pagination break behavior for a section break (`continuous`, `evenPage`, `nextPage`, `oddPage`). */
export type PageChromeSectionBreakType =
  | 'continuous'
  | 'evenPage'
  | 'nextPage'
  | 'oddPage';

/** Uniform margin in points or per-edge `{ top, right, bottom, left }` page margins. */
export type PageChromeMargins =
  | number
  | Readonly<{
      bottom: number;
      left: number;
      right: number;
      top: number;
    }>;

/** Header or footer band placement for dynamic page numbers. */
export type PageChromeNumberPosition = 'footer' | 'header';

/** Page numbering settings persisted in `layout.page` (position, first-page visibility, starting number). */
export type PageChromeNumbering = Readonly<{
  position?: PageChromeNumberPosition;
  showOnFirstPage?: boolean;
  startAt?: number;
}>;

/** Named document root IDs holding default, first-page, and even-page header or footer stories. */
export type PageChromeStoryRoots = Readonly<{
  default?: string;
  even?: string;
  first?: string;
}>;

/** Legal line-numbering configuration (enabled flag, restart mode, start number, and step). */
export type PageLineNumbersConfig = Readonly<{
  enabled: boolean;
  restart: LineNumberRestartMode;
  start: number;
  step: number;
}>;

/** Page watermark configuration (text, layout, angle, color, opacity, and font size). */
export type PageWatermarkConfig = Readonly<{
  angleDeg: number;
  color: string;
  enabled: boolean;
  fontSizePx: number;
  layout: WatermarkLayout;
  opacity: number;
  text: string;
}>;

/** Document cover banner image configuration with validated URL, alt text, and vertical focal point. */
export type PageCoverConfig = Readonly<{
  alt?: string;
  focalY?: number;
  url: string;
}>;

/** Paragraph pagination-flow attributes (`pageBreakBefore`, `keepWithNext`, `keepLinesTogether`, `widowControl`). */
export type PageFlowProps = Readonly<{
  keepLinesTogether?: boolean;
  keepWithNext?: boolean;
  pageBreakBefore?: boolean;
  widowControl?: boolean;
}>;

/** Per-section page geometry, orientation, columns, headers/footers, and line-numbering settings. */
export type PageChromeSectionSettings = Readonly<{
  afterBlockIndex?: number;
  breakType?: PageChromeSectionBreakType;
  columns?: Readonly<{
    count: number;
    separator?: boolean;
    spacePx?: number;
  }>;
  differentFirstPage?: boolean;
  footerRoots?: PageChromeStoryRoots;
  headerRoots?: PageChromeStoryRoots;
  lineNumbers?: PageLineNumbersConfig;
  margins?: PageChromeMargins;
  orientation?: 'landscape' | 'portrait';
  pageNumbering?: PageChromeNumbering;
  preset?: 'a4' | 'letter';
  size?: Readonly<{ heightPx: number; widthPx: number }>;
}>;

/** Document-level page setup settings including defaults and per-section overrides. */
export type PageChromePageSettings = Readonly<{
  columns?: Readonly<{
    count: number;
    separator?: boolean;
    spacePx?: number;
  }>;
  differentFirstPage?: boolean;
  differentOddEven?: boolean;
  footerRoots?: PageChromeStoryRoots;
  headerRoots?: PageChromeStoryRoots;
  margins: PageChromeMargins;
  orientation?: 'landscape' | 'portrait';
  pageNumbering?: PageChromeNumbering;
  preset: 'a4' | 'letter';
  sections?: readonly PageChromeSectionSettings[];
  size?: Readonly<{ heightPx: number; widthPx: number }>;
}>;

/** Top-level page chrome configuration combining cover, watermark, line numbers, and pageless width. */
export type PageChromeConfig = Readonly<{
  cover?: PageCoverConfig | null;
  lineNumbers?: PageLineNumbersConfig;
  pagelessWidth?: PagelessWidthPreset;
  watermark?: PageWatermarkConfig;
}>;

/** Minimal Plate AST node shape accepted by page-chrome indexing and print compilers. */
export type PageChromeNodeLike = Readonly<{
  [key: string]: unknown;
  children?: readonly PageChromeNodeLike[];
  text?: string;
  type?: string;
}>;

/** Minimal rooted document shape accepted by page-chrome settings readers. */
export type PageChromeDocumentLike = Readonly<{
  children?: readonly PageChromeNodeLike[];
  meta?: Readonly<Record<string, unknown>>;
  records?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  roots?: Readonly<Record<string, readonly PageChromeNodeLike[]>>;
}>;

/** Indexed caption entry recording sequential number, bookmark slug, label, and block index. */
export type IndexedCaptionEntry = Readonly<{
  blockIndex: number;
  bookmark: string;
  captionKind: InlineCaptionKind;
  captionText: string;
  displayLabel: string;
  fullLabel: string;
  number: number;
  sectionIndex: number;
  seqCategory: string;
}>;

/** Indexed named bookmark target usable by cross-references and TOC/caption tables. */
export type IndexedBookmarkEntry = Readonly<{
  blockIndex: number;
  bookmark: string;
  captionKind?: InlineCaptionKind;
  captionNumber?: number;
  displayLabel: string;
  kind: 'bookmark' | 'caption' | 'heading';
  sectionIndex: number;
  text: string;
}>;

/** Resolved or unresolved cross-reference occurrence with formatted display text. */
export type IndexedCrossRefEntry = Readonly<{
  displayText: string;
  format: CrossRefFormat;
  resolved: boolean;
  targetId: string;
}>;

/** Compiled list-of-captions entry collecting matching `IndexedCaptionEntry` rows for one block. */
export type IndexedTableOfCaptions = Readonly<{
  blockIndex: number;
  captionKind: 'all' | InlineCaptionKind;
  entries: readonly IndexedCaptionEntry[];
  title: string;
}>;

/** Complete document index of bookmarks, numbered captions, cross-references, and caption tables. */
export type PageChromeDocumentIndex = Readonly<{
  bookmarks: readonly IndexedBookmarkEntry[];
  bookmarksById: Readonly<Record<string, IndexedBookmarkEntry>>;
  brokenCrossRefs: readonly IndexedCrossRefEntry[];
  captions: readonly IndexedCaptionEntry[];
  captionsByBookmark: Readonly<Record<string, IndexedCaptionEntry>>;
  crossRefs: readonly IndexedCrossRefEntry[];
  tablesOfCaptions: readonly IndexedTableOfCaptions[];
}>;

/** Single block-level structural line-number record used to build a legal line-number seal. */
export type StructuralLineNumberEntry = Readonly<{
  blockIndex: number;
  blockType: string;
  displayNumber: number | null;
  lineNumber: number;
  sectionIndex: number;
}>;

/** SHA-256-sealed structural line-number manifest binding numbered blocks to section line-number configs. */
export type StructuralLineNumberSeal = Readonly<{
  entries: readonly StructuralLineNumberEntry[];
  lineNumberDigestSha256: string;
  sectionConfigs: readonly PageLineNumbersConfig[];
  totalLines: number;
}>;

/** Options for compiling browser `@media print` `@page` rules from live page settings and story roots. */
export type PageChromeBrowserPrintCssOptions = Readonly<{
  pageSettings?: PageChromePageSettings | null;
  roots?: Readonly<Record<string, readonly PageChromeNodeLike[]>>;
}>;

/** Options for compiling print HTML or Typst output, including chrome config and classification banners. */
export type PageChromePrintCompileOptions = Readonly<{
  chrome?: PageChromeConfig;
  classificationBanner?: string;
  footerTextFallback?: string;
  headerTextFallback?: string;
  pageSettings?: PageChromePageSettings;
  roots?: Readonly<Record<string, readonly PageChromeNodeLike[]>>;
  title?: string;
  watermarkOverride?: PageWatermarkConfig;
}>;

/** Compiled print HTML result with document index, line-number seal, and canonical chrome SHA-256 digest. */
export type PageChromePrintCompileResult = Readonly<{
  chromeDigestSha256: string;
  html: string;
  index: PageChromeDocumentIndex;
  lineNumberSeal: StructuralLineNumberSeal;
  sections: readonly PageChromeSectionSettings[];
}>;

/** Compiled Typst markup result with document index, line-number seal, and canonical chrome SHA-256 digest. */
export type PageChromeTypstCompileResult = Readonly<{
  chromeDigestSha256: string;
  index: PageChromeDocumentIndex;
  lineNumberSeal: StructuralLineNumberSeal;
  sections: readonly PageChromeSectionSettings[];
  typst: string;
}>;

const BOOKMARK_SLUG_RE = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;

const AUTO_BOOKMARK_RE = /^bookmark_\d+$/i;

const TYPST_LABEL_RE = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

const RASTER_DATA_URL_RE =
  /^data:image\/(?:png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/i;

export const MAX_TREE_NODES = 25_000;

const MAX_WATERMARK_TEXT_CHARS = 200;

const stripIllegalXmlControlChars = (value: string): string => {
  let out = '';
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (
      code <= 0x08 ||
      code === 0x0b ||
      code === 0x0c ||
      (code >= 0x0e && code <= 0x1f) ||
      code === 0x7f
    ) {
      continue;
    }
    out += value[i] ?? '';
  }
  return out;
};

const stripInvisibleFormatChars = (value: string): string => {
  let out = '';
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (
      code === 0x00_ad ||
      code === 0x03_4f ||
      code === 0x06_1c ||
      code === 0x18_0e ||
      (code >= 0x20_0b && code <= 0x20_0f) ||
      (code >= 0x20_2a && code <= 0x20_2e) ||
      (code >= 0x20_60 && code <= 0x20_6f) ||
      code === 0xfe_ff
    ) {
      continue;
    }
    out += value[i] ?? '';
  }
  return out;
};

/** Fallback display text (`[Unresolved reference]`) rendered when a cross-reference target is missing. */
export const UNRESOLVED_CROSS_REF_LABEL = '[Unresolved reference]' as const;

/** Frozen default disabled legal line-numbering configuration. */
export const DEFAULT_LINE_NUMBERS_CONFIG: PageLineNumbersConfig = Object.freeze(
  {
    enabled: false,
    restart: 'newPage',
    start: 1,
    step: 1,
  }
);

/** Frozen default disabled diagonal watermark configuration. */
export const DEFAULT_WATERMARK_CONFIG: PageWatermarkConfig = Object.freeze({
  angleDeg: -38,
  color: '#64748b',
  enabled: false,
  fontSizePx: 44,
  layout: 'diagonal',
  opacity: 0.14,
  text: 'CONFIDENTIAL',
});

/** Frozen default US Letter portrait page settings with 1-inch (`72 pt`) margins. */
export const DEFAULT_PAGE_CHROME_SETTINGS: PageChromePageSettings =
  Object.freeze({
    margins: 72,
    orientation: 'portrait',
    preset: 'letter',
  });

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const clampFinite = (
  value: unknown,
  min: number,
  max: number,
  fallback: number
): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
};

const clampInt = (
  value: unknown,
  min: number,
  max: number,
  fallback: number
): number => Math.round(clampFinite(value, min, max, fallback));

/** Serializes a JSON value with deterministically sorted object keys for chrome digest calculation. */
export function canonicalPageChromeJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalPageChromeJson(item)).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  const parts: string[] = [];
  for (const key of keys) {
    const v = (value as Record<string, unknown>)[key];
    if (v === undefined) continue;
    parts.push(`${JSON.stringify(key)}:${canonicalPageChromeJson(v)}`);
  }
  return `{${parts.join(',')}}`;
}

// Validators and normalizers

/** Type guard validating safe OOXML/HTML bookmark slug syntax. */
export function isValidBookmarkSlug(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (!BOOKMARK_SLUG_RE.test(value)) return false;
  if (AUTO_BOOKMARK_RE.test(value)) return false;
  return true;
}

/** Normalizes arbitrary text into a valid bookmark slug, returning `null` if empty. */
export function normalizeBookmarkSlug(value: string): string | null {
  const cleaned = value
    .trim()
    .replace(/[^A-Za-z0-9_]+/g, '_')
    .replace(/^[^A-Za-z]+/, '')
    .slice(0, 40);
  return isValidBookmarkSlug(cleaned) ? cleaned : null;
}

/** Type guard verifying whether a string is safe to emit as a Typst `<label>` identifier. */
export function isValidTypstLabelSlug(value: unknown): value is string {
  return typeof value === 'string' && TYPST_LABEL_RE.test(value);
}

/** Type guard checking whether an unknown value is a supported `InlineCaptionKind`. */
export function isInlineCaptionKind(
  value: unknown
): value is InlineCaptionKind {
  return (
    value === 'figure' ||
    value === 'table' ||
    value === 'equation' ||
    value === 'listing'
  );
}

/** Type guard checking whether an unknown value is a supported `CrossRefFormat`. */
export function isCrossRefFormat(value: unknown): value is CrossRefFormat {
  return (
    value === 'label-and-number' ||
    value === 'full' ||
    value === 'page-number' ||
    value === 'text'
  );
}

/** Type guard checking whether an unknown value is a supported `PagelessWidthPreset`. */
export function isPagelessWidthPreset(
  value: unknown
): value is PagelessWidthPreset {
  return (
    value === 'narrow' ||
    value === 'medium' ||
    value === 'wide' ||
    value === 'full'
  );
}

/** Normalizes an unknown width preset to a valid `PagelessWidthPreset`, defaulting to `medium`. */
export function normalizePagelessWidthPreset(
  value: unknown
): PagelessWidthPreset {
  return isPagelessWidthPreset(value) ? value : 'medium';
}

/** Validates a cover image URL against safe scheme allowlists before rendering or export. */
export function isSafeCoverImageUrl(
  url: unknown,
  options?: Readonly<{ allowHttps?: boolean }>
): url is string {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (trimmed.length === 0 || trimmed.length > 4_000_000) return false;
  if (RASTER_DATA_URL_RE.test(trimmed)) return true;
  if (options?.allowHttps !== false) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'https:' && parsed.hostname.length > 0) {
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}

/** Sanitizes raw page-numbering settings into a valid `PageChromeNumbering` object, or `undefined` when empty. */
export function normalizePageNumbering(
  input: unknown
): PageChromeNumbering | undefined {
  if (!isRecord(input)) return undefined;
  const position: PageChromeNumberPosition | undefined =
    input.position === 'header' || input.position === 'footer'
      ? input.position
      : undefined;
  const showOnFirstPage =
    typeof input.showOnFirstPage === 'boolean'
      ? input.showOnFirstPage
      : undefined;
  const startAt =
    typeof input.startAt === 'number' &&
    Number.isSafeInteger(input.startAt) &&
    input.startAt >= 0 &&
    input.startAt <= 99_999
      ? input.startAt
      : undefined;

  if (
    position === undefined &&
    showOnFirstPage === undefined &&
    startAt === undefined
  ) {
    return undefined;
  }

  return {
    ...(position !== undefined ? { position } : {}),
    ...(showOnFirstPage !== undefined ? { showOnFirstPage } : {}),
    ...(startAt !== undefined ? { startAt } : {}),
  };
}

/** Sanitizes and bounds raw line-numbering config input into a valid `PageLineNumbersConfig`. */
export function normalizeLineNumbersConfig(
  input: unknown
): PageLineNumbersConfig {
  if (!isRecord(input)) return DEFAULT_LINE_NUMBERS_CONFIG;
  const restart: LineNumberRestartMode =
    input.restart === 'continuous' ||
    input.restart === 'newPage' ||
    input.restart === 'newSection'
      ? input.restart
      : 'newPage';
  return {
    enabled: input.enabled === true,
    restart,
    start: clampInt(input.start, 1, 99_999, 1),
    step: clampInt(input.step, 1, 100, 1),
  };
}

/** Sanitizes and bounds raw watermark config input into a valid `PageWatermarkConfig`. */
export function normalizeWatermarkConfig(input: unknown): PageWatermarkConfig {
  if (!isRecord(input)) return DEFAULT_WATERMARK_CONFIG;
  const rawText =
    typeof input.text === 'string'
      ? stripIllegalXmlControlChars(input.text)
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, MAX_WATERMARK_TEXT_CHARS)
      : DEFAULT_WATERMARK_CONFIG.text;
  const layout: WatermarkLayout =
    input.layout === 'diagonal' ||
    input.layout === 'tiled' ||
    input.layout === 'banner'
      ? input.layout
      : 'diagonal';
  const color =
    typeof input.color === 'string' && HEX_COLOR_RE.test(input.color)
      ? input.color.toLowerCase()
      : DEFAULT_WATERMARK_CONFIG.color;
  return {
    angleDeg: clampInt(input.angleDeg, -90, 90, -38),
    color,
    enabled: input.enabled === true,
    fontSizePx: clampInt(input.fontSizePx, 14, 96, 44),
    layout,
    opacity: Number(clampFinite(input.opacity, 0.04, 0.5, 0.14).toFixed(3)),
    text: rawText || DEFAULT_WATERMARK_CONFIG.text,
  };
}

/** Extracts boolean paragraph pagination-flow attributes from an arbitrary block node. */
export function normalizePageFlowProps(node: unknown): PageFlowProps {
  if (!isRecord(node)) return {};
  return {
    ...(node.keepLinesTogether === true ? { keepLinesTogether: true } : {}),
    ...(node.keepWithNext === true ? { keepWithNext: true } : {}),
    ...(node.pageBreakBefore === true ? { pageBreakBefore: true } : {}),
    ...(typeof node.widowControl === 'boolean'
      ? { widowControl: node.widowControl }
      : {}),
  };
}

/** Maps an `InlineCaptionKind` to its Word `SEQ` field sequence identifier. */
export function getCaptionSeqCategory(kind: InlineCaptionKind): string {
  return INLINE_CAPTION_LABELS[kind];
}

/** Parses a Word `SEQ` sequence category label back into an `InlineCaptionKind`. */
export function parseCaptionSeqCategory(raw: string): InlineCaptionKind | null {
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'figure' || normalized === 'fig') return 'figure';
  if (normalized === 'table' || normalized === 'tbl') return 'table';
  if (normalized === 'equation' || normalized === 'eq') return 'equation';
  if (normalized === 'listing' || normalized === 'code') return 'listing';
  return null;
}

/** Builds a native Word `SEQ <Category> \* ARABIC` field instruction for an inline caption. */
export function buildCaptionSeqInstruction(kind: InlineCaptionKind): string {
  return `SEQ ${getCaptionSeqCategory(kind)} \\* ARABIC`;
}

/** Parses a Word `SEQ` field instruction string back into its `InlineCaptionKind`. */
export function parseCaptionSeqInstruction(
  instruction: string
): InlineCaptionKind | null {
  const match = /^\s*SEQ\s+"?([A-Za-z]+)"?(?:\s|$)/i.exec(instruction);
  return match?.[1] ? parseCaptionSeqCategory(match[1]) : null;
}

/** Builds a native Word `REF` or `PAGEREF` field instruction for a bookmark cross-reference. */
export function buildCrossRefInstruction(
  targetId: string,
  format: CrossRefFormat
): string {
  const slug = isValidBookmarkSlug(targetId) ? targetId : 'ref_target';
  if (format === 'page-number') {
    return `PAGEREF ${slug} \\h`;
  }
  return `REF ${slug} \\h`;
}

/** Parses a Word `REF` or `PAGEREF` field instruction into its target bookmark slug and `CrossRefFormat`. */
export function parseCrossRefInstruction(
  instruction: string
): Readonly<{ format: CrossRefFormat; targetId: string }> | null {
  const match =
    /^\s*(PAGEREF|REF)\s+([A-Za-z][A-Za-z0-9_]{0,39})(?:\s|$)/i.exec(
      instruction
    );
  if (!match?.[1] || !match[2]) return null;
  if (!isValidBookmarkSlug(match[2])) return null;
  const fieldType = match[1].toUpperCase();
  return {
    format: fieldType === 'PAGEREF' ? 'page-number' : 'label-and-number',
    targetId: match[2],
  };
}

// 4-Context Escaping (HTML, CSS @page, SVG/XML, Typst)

/** Escapes XML-illegal controls and HTML metacharacters for injection-safe print HTML output. */
export function escapePageChromeHtml(value: string): string {
  return stripIllegalXmlControlChars(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** Escapes characters for safe interpolation inside CSS quoted string literals. */
export function escapePageChromeCssString(value: string): string {
  let out = '';
  for (const ch of stripIllegalXmlControlChars(value)) {
    const code = ch.codePointAt(0) ?? 0;
    if (ch === '\\') out += '\\\\';
    else if (ch === '"') out += '\\"';
    else if (ch === "'") out += "\\'";
    else if (ch === '<') out += '\\3C ';
    else if (ch === '>') out += '\\3E ';
    else if (ch === '/') out += '\\2F ';
    else if (code === 0x0a) out += '\\A ';
    else if (code === 0x0d) out += '\\D ';
    else if (code === 0x20_28) out += '\\2028 ';
    else if (code === 0x20_29) out += '\\2029 ';
    else out += ch;
  }
  return out;
}

/** Escapes Typst markup characters so untrusted document text cannot inject Typst directives. */
export function escapePageChromeTypstMarkup(value: string): string {
  return stripIllegalXmlControlChars(value).replace(
    /([\\#*_$@`<>[\]/~=\-+])/g,
    '\\$1'
  );
}

/** Escapes backslashes and quotes for safe interpolation inside Typst string literals. */
export function escapePageChromeTypstString(value: string): string {
  return stripIllegalXmlControlChars(value)
    .replaceAll('\\', '\\\\')
    .replaceAll('"', '\\"')
    .replaceAll('\r', '\\r')
    .replaceAll('\n', '\\n')
    .replaceAll('\t', '\\t');
}

/** Renders a self-contained inline SVG overlay for a normalized `PageWatermarkConfig`. */
export function renderWatermarkSvg(configInput: PageWatermarkConfig): string {
  const cfg = normalizeWatermarkConfig(configInput);
  if (!cfg.enabled) return '';
  const safeText = escapePageChromeHtml(cfg.text);
  const { opacity } = cfg;
  const fontSize = cfg.fontSizePx;
  const angle = cfg.angleDeg;
  const { color } = cfg;

  if (cfg.layout === 'banner') {
    return (
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 60" width="100%" height="60" aria-hidden="true">` +
      `<text x="400" y="36" text-anchor="middle" fill="${color}" fill-opacity="${opacity}" ` +
      `font-family="ui-sans-serif, system-ui, sans-serif" font-size="${Math.min(fontSize, 20)}" font-weight="600" letter-spacing="1.2">${safeText}</text>` +
      `</svg>`
    );
  }

  if (cfg.layout === 'tiled') {
    return (
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 1000" width="100%" height="100%" preserveAspectRatio="xMidYMid slice" aria-hidden="true">` +
      `<g fill="${color}" fill-opacity="${opacity}" font-family="ui-sans-serif, system-ui, sans-serif" font-size="${Math.min(fontSize, 26)}" font-weight="700" letter-spacing="2">` +
      `<text x="200" y="220" text-anchor="middle" transform="rotate(${angle} 200 220)">${safeText}</text>` +
      `<text x="600" y="220" text-anchor="middle" transform="rotate(${angle} 600 220)">${safeText}</text>` +
      `<text x="200" y="540" text-anchor="middle" transform="rotate(${angle} 200 540)">${safeText}</text>` +
      `<text x="600" y="540" text-anchor="middle" transform="rotate(${angle} 600 540)">${safeText}</text>` +
      `<text x="200" y="860" text-anchor="middle" transform="rotate(${angle} 200 860)">${safeText}</text>` +
      `<text x="600" y="860" text-anchor="middle" transform="rotate(${angle} 600 860)">${safeText}</text>` +
      `</g></svg>`
    );
  }

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 1000" width="100%" height="100%" preserveAspectRatio="xMidYMid meet" aria-hidden="true">` +
    `<text x="400" y="500" text-anchor="middle" dominant-baseline="middle" ` +
    `transform="rotate(${angle} 400 500)" fill="${color}" fill-opacity="${opacity}" ` +
    `font-family="ui-sans-serif, system-ui, sans-serif" font-size="${fontSize}" font-weight="700" letter-spacing="3">${safeText}</text>` +
    `</svg>`
  );
}

// Visible text extraction and classification normalization (anti-spoofing)

const normalizeColorToken = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : null;
};

const isVisuallySuppressedLeaf = (node: PageChromeNodeLike): boolean => {
  if (node.hidden === true) return true;
  if (typeof node.opacity === 'number' && node.opacity <= 0.05) return true;
  if (typeof node.fontSize === 'number' && node.fontSize <= 1) return true;
  if (typeof node.fontSize === 'string') {
    const parsed = Number.parseFloat(node.fontSize);
    if (Number.isFinite(parsed) && parsed <= 1) return true;
  }
  if (typeof node.fontSizePt === 'number' && node.fontSizePt <= 1) return true;
  const color = normalizeColorToken(node.color);
  const bg = normalizeColorToken(node.backgroundColor);
  if (color && bg && color === bg) return true;
  if (
    color === 'transparent' ||
    color === 'rgba(0,0,0,0)' ||
    color === 'rgba(0, 0, 0, 0)'
  ) {
    return true;
  }
  const { authored } = node;
  if (isRecord(authored) && authored.kind === 'delete') return true;
  const { suggestion } = node;
  if (isRecord(suggestion) && suggestion.type === 'remove') return true;
  return false;
};

/** Applies NFKC normalization and strips invisible characters when comparing classification banners. */
export function normalizeClassificationText(raw: string): string {
  return stripInvisibleFormatChars(
    stripIllegalXmlControlChars(raw.normalize('NFKC'))
  )
    .replace(/\s+/g, ' ')
    .trim();
}

/** Extracts visible plain text from page-chrome nodes while optionally skipping visually suppressed runs. */
export function extractVisiblePlainText(
  nodes: readonly PageChromeNodeLike[] | undefined,
  options?: Readonly<{ includeSuppressed?: boolean }>
): string {
  if (!Array.isArray(nodes) || nodes.length === 0) return '';
  const parts: string[] = [];
  let visited = 0;

  const walk = (list: readonly PageChromeNodeLike[]) => {
    for (const node of list) {
      if (visited >= MAX_TREE_NODES) return;
      visited += 1;
      if (!isRecord(node)) continue;
      if (!options?.includeSuppressed && isVisuallySuppressedLeaf(node)) {
        continue;
      }
      if (typeof node.text === 'string') {
        parts.push(node.text);
        continue;
      }
      if (Array.isArray(node.children)) {
        walk(node.children);
      }
    }
  };

  walk(nodes);
  return parts.join('');
}

/** Checks whether header, footer, or banner nodes visibly contain required classification text. */
export function hasRequiredClassificationText(
  nodes: readonly PageChromeNodeLike[] | undefined,
  requiredText: string
): boolean {
  const expected = normalizeClassificationText(requiredText).toLowerCase();
  if (!expected) return true;
  const actual = normalizeClassificationText(
    extractVisiblePlainText(nodes)
  ).toLowerCase();
  return actual.includes(expected);
}
