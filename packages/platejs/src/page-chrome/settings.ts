import { escapeHtmlAttr } from '../core/render-values';
import { isRecord } from '../internal/engine-kit';
import type {
  PageSectionSettings,
  PageSettings,
} from '../pagination/page-settings';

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

const WATERMARK_LAYOUTS = ['diagonal', 'tiled', 'banner'] as const;

/** Supported page watermark layout modes. */
export type WatermarkLayout = (typeof WATERMARK_LAYOUTS)[number];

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

/** Per-section page geometry, orientation, columns, headers/footers, and line-numbering settings. */
export type PageChromeSectionSettings = PageSectionSettings &
  Readonly<{
    lineNumbers?: PageLineNumbersConfig;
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

/** Options for compiling browser `@media print` `@page` rules from live page settings and story roots. */
export type PageChromeBrowserPrintCssOptions = Readonly<{
  pageSettings?: PageSettings | null;
  roots?: Readonly<Record<string, readonly PageChromeNodeLike[]>>;
}>;

const BOOKMARK_SLUG_RE = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;

const AUTO_BOOKMARK_RE = /^bookmark_\d+$/i;

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

const RASTER_DATA_URL_RE =
  /^data:image\/(?:png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/i;

export const MAX_TREE_NODES = 25_000;

const MAX_WATERMARK_TEXT_CHARS = 200;

/** Control characters that XML has no place for. */
const ILLEGAL_RE = /[^\P{Cc}\t\n\r\u0080-\u009F]/gu;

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

const clampFinite = (
  value: unknown,
  min: number,
  max: number,
  fallback: number
): number =>
  typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback;

const clampInt = (
  value: unknown,
  min: number,
  max: number,
  fallback: number
): number => Math.round(clampFinite(value, min, max, fallback));

// Validators and normalizers

const isOneOf = <T>(all: readonly T[], value: unknown): value is T =>
  all.some((each) => each === value);

/** Type guard validating safe OOXML/HTML bookmark slug syntax. */
export const isValidBookmarkSlug = (value: unknown): value is string =>
  typeof value === 'string' &&
  BOOKMARK_SLUG_RE.test(value) &&
  !AUTO_BOOKMARK_RE.test(value);

/** Normalizes arbitrary text into a valid bookmark slug, returning `null` if empty. */
export function normalizeBookmarkSlug(value: string): string | null {
  const cleaned = value
    .trim()
    .replace(/[^A-Za-z0-9_]+/g, '_')
    .replace(/^[^A-Za-z]+/, '')
    .slice(0, 40);
  return isValidBookmarkSlug(cleaned) ? cleaned : null;
}

/** Type guard checking whether an unknown value is a supported `InlineCaptionKind`. */
export const isInlineCaptionKind = (
  value: unknown
): value is InlineCaptionKind => isOneOf(INLINE_CAPTION_KINDS, value);

/** Type guard checking whether an unknown value is a supported `CrossRefFormat`. */
export const isCrossRefFormat = (value: unknown): value is CrossRefFormat =>
  isOneOf(CROSS_REF_FORMATS, value);

/** Validates a cover image URL against safe scheme allowlists before rendering or export. */
export function isSafeCoverImageUrl(
  url: unknown,
  { allowHttps = true }: Readonly<{ allowHttps?: boolean }> = {}
): url is string {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (trimmed.length === 0 || trimmed.length > 4_000_000) return false;
  return (
    RASTER_DATA_URL_RE.test(trimmed) ||
    (allowHttps &&
      URL.canParse(trimmed) &&
      new URL(trimmed).protocol === 'https:')
  );
}

/** Sanitizes and bounds raw line-numbering config input into a valid `PageLineNumbersConfig`. */
export function normalizeLineNumbersConfig(
  input: unknown
): PageLineNumbersConfig {
  if (!isRecord(input)) return DEFAULT_LINE_NUMBERS_CONFIG;
  return {
    enabled: input.enabled === true,
    restart: isOneOf(LINE_NUMBER_RESTART_MODES, input.restart)
      ? input.restart
      : 'newPage',
    start: clampInt(input.start, 1, 99_999, 1),
    step: clampInt(input.step, 1, 100, 1),
  };
}

/** Sanitizes and bounds raw watermark config input into a valid `PageWatermarkConfig`. */
export function normalizeWatermarkConfig(input: unknown): PageWatermarkConfig {
  if (!isRecord(input)) return DEFAULT_WATERMARK_CONFIG;
  const rawText =
    typeof input.text === 'string'
      ? input.text
          .replace(ILLEGAL_RE, '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, MAX_WATERMARK_TEXT_CHARS)
      : DEFAULT_WATERMARK_CONFIG.text;
  const color =
    typeof input.color === 'string' && HEX_COLOR_RE.test(input.color)
      ? input.color.toLowerCase()
      : DEFAULT_WATERMARK_CONFIG.color;
  return {
    angleDeg: clampInt(input.angleDeg, -90, 90, -38),
    color,
    enabled: input.enabled === true,
    fontSizePx: clampInt(input.fontSizePx, 14, 96, 44),
    layout: isOneOf(WATERMARK_LAYOUTS, input.layout)
      ? input.layout
      : 'diagonal',
    opacity: Number(clampFinite(input.opacity, 0.04, 0.5, 0.14).toFixed(3)),
    text: rawText || DEFAULT_WATERMARK_CONFIG.text,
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
  return `${format === 'page-number' ? 'PAGEREF' : 'REF'} ${slug} \\h`;
}

/** Parses a Word `REF` or `PAGEREF` field instruction into its target bookmark slug and `CrossRefFormat`. */
export function parseCrossRefInstruction(
  instruction: string
): Readonly<{ format: CrossRefFormat; targetId: string }> | null {
  const [, field, targetId] =
    /^\s*(PAGEREF|REF)\s+([A-Za-z][A-Za-z0-9_]{0,39})(?:\s|$)/i.exec(
      instruction
    ) ?? [];
  return isValidBookmarkSlug(targetId)
    ? {
        format:
          field.toUpperCase() === 'PAGEREF'
            ? 'page-number'
            : 'label-and-number',
        targetId,
      }
    : null;
}

/** Escapes characters for safe interpolation inside CSS quoted string literals. */
export const escapePageChromeCssString = (value: string): string =>
  value
    .replace(ILLEGAL_RE, '')
    .replace(/[\\"']/g, '\\$&')
    .replace(
      /[<>/\n\r\u2028\u2029]/g,
      (ch) => `\\${ch.charCodeAt(0).toString(16).toUpperCase()} `
    );

/** Renders a self-contained inline SVG overlay for a normalized `PageWatermarkConfig`. */
export function renderWatermarkSvg(configInput: PageWatermarkConfig): string {
  const { angleDeg, color, enabled, fontSizePx, layout, opacity, text } =
    normalizeWatermarkConfig(configInput);
  if (!enabled) return '';
  const safeText = escapeHtmlAttr(text);
  const svg = (height: number, size: string, content: string) =>
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 ${height}" width="100%" ${size} aria-hidden="true">${content}</svg>`;
  const look = (most: number, weight: number, spacing: number) =>
    `fill="${color}" fill-opacity="${opacity}" font-family="ui-sans-serif, system-ui, sans-serif" font-size="${Math.min(fontSizePx, most)}" font-weight="${weight}" letter-spacing="${spacing}"`;
  const at = (x: number, y: number) =>
    `x="${x}" y="${y}" text-anchor="middle" transform="rotate(${angleDeg} ${x} ${y})"`;
  if (layout === 'banner') {
    return svg(
      60,
      'height="60"',
      `<text x="400" y="36" text-anchor="middle" ${look(20, 600, 1.2)}>${safeText}</text>`
    );
  }
  if (layout === 'tiled') {
    const tiles = [220, 540, 860].flatMap((y) =>
      [200, 600].map((x) => `<text ${at(x, y)}>${safeText}</text>`)
    );
    return svg(
      1000,
      'height="100%" preserveAspectRatio="xMidYMid slice"',
      `<g ${look(26, 700, 2)}>${tiles.join('')}</g>`
    );
  }
  return svg(
    1000,
    'height="100%" preserveAspectRatio="xMidYMid meet"',
    `<text ${at(400, 500)} dominant-baseline="middle" ${look(fontSizePx, 700, 3)}>${safeText}</text>`
  );
}

// Visible text extraction and classification normalization (anti-spoofing)

const nameOf = (color: unknown) =>
  typeof color === 'string' ? color.trim().toLowerCase() : '';
const isAtMost = (value: unknown, most: number) =>
  Number.parseFloat(String(value)) <= most;

const isVisuallySuppressedLeaf = (node: PageChromeNodeLike): boolean => {
  const { authored, suggestion } = node;
  const color = nameOf(node.color);
  return (
    node.hidden === true ||
    isAtMost(node.opacity, 0.05) ||
    isAtMost(node.fontSize, 1) ||
    isAtMost(node.fontSizePt, 1) ||
    (!!color && color === nameOf(node.backgroundColor)) ||
    /^(transparent|rgba\(0, ?0, ?0, ?0\))$/.test(color) ||
    (isRecord(authored) && authored.kind === 'delete') ||
    (isRecord(suggestion) && suggestion.type === 'remove')
  );
};

/** Extracts the plain text that a reader can see from page-chrome nodes. */
export function extractVisiblePlainText(
  nodes: readonly PageChromeNodeLike[] | undefined
): string {
  let left = MAX_TREE_NODES;
  const textOf = (list: unknown): string =>
    Array.isArray(list)
      ? list
          .map((node) => {
            left -= 1;
            if (left < 0 || !isRecord(node) || isVisuallySuppressedLeaf(node)) {
              return '';
            }
            return typeof node.text === 'string'
              ? node.text
              : textOf(node.children);
          })
          .join('')
      : '';
  return textOf(nodes);
}
