// Zero-import, strict Web-Standard ES2023+DOM ("types": []) Page Chrome Engine.
// 5-way byte-identical across MIT (apps/www/src/registry/lib), Pro (@plate-pro/docs-press),
// Business (@plate-business/security-kernel), and private-apps/{agent,paper} security mirrors.

export const PAGE_CHROME_ENGINE_VERSION = 1 as const;

export const PAGE_CHROME_SECTION_BREAK_TYPE = 'sectionBreak' as const;
export const PAGE_CHROME_INLINE_CAPTION_TYPE = 'inlineCaption' as const;
export const PAGE_CHROME_CROSS_REF_TYPE = 'crossRef' as const;
export const PAGE_CHROME_TABLE_OF_CAPTIONS_TYPE = 'tableOfCaptions' as const;

export const PAGELESS_WIDTH_PRESETS = [
  'narrow',
  'medium',
  'wide',
  'full',
] as const;

export type PagelessWidthPreset = (typeof PAGELESS_WIDTH_PRESETS)[number];

export const PAGELESS_WIDTH_PX: Readonly<
  Record<PagelessWidthPreset, number | null>
> = Object.freeze({
  full: null,
  medium: 768,
  narrow: 640,
  wide: 960,
});

export const INLINE_CAPTION_KINDS = [
  'figure',
  'table',
  'equation',
  'listing',
] as const;

export type InlineCaptionKind = (typeof INLINE_CAPTION_KINDS)[number];

export const INLINE_CAPTION_LABELS: Readonly<
  Record<InlineCaptionKind, string>
> = Object.freeze({
  equation: 'Equation',
  figure: 'Figure',
  listing: 'Listing',
  table: 'Table',
});

export const CROSS_REF_FORMATS = [
  'label-and-number',
  'full',
  'page-number',
  'text',
] as const;

export type CrossRefFormat = (typeof CROSS_REF_FORMATS)[number];

export const LINE_NUMBER_RESTART_MODES = [
  'continuous',
  'newPage',
  'newSection',
] as const;

export type LineNumberRestartMode = (typeof LINE_NUMBER_RESTART_MODES)[number];

export const WATERMARK_LAYOUTS = ['diagonal', 'tiled', 'banner'] as const;

export type WatermarkLayout = (typeof WATERMARK_LAYOUTS)[number];

export type PageChromeSectionBreakType =
  | 'continuous'
  | 'evenPage'
  | 'nextPage'
  | 'oddPage';

export type PageChromeMargins =
  | number
  | Readonly<{
      bottom: number;
      left: number;
      right: number;
      top: number;
    }>;

export type PageChromeStoryRoots = Readonly<{
  default?: string;
  even?: string;
  first?: string;
}>;

export type PageLineNumbersConfig = Readonly<{
  enabled: boolean;
  restart: LineNumberRestartMode;
  start: number;
  step: number;
}>;

export type PageWatermarkConfig = Readonly<{
  angleDeg: number;
  color: string;
  enabled: boolean;
  fontSizePx: number;
  layout: WatermarkLayout;
  opacity: number;
  text: string;
}>;

export type PageCoverConfig = Readonly<{
  alt?: string;
  focalY?: number;
  url: string;
}>;

export type PageFlowProps = Readonly<{
  keepLinesTogether?: boolean;
  keepWithNext?: boolean;
  pageBreakBefore?: boolean;
  widowControl?: boolean;
}>;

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
  preset?: 'a4' | 'letter';
  size?: Readonly<{ heightPx: number; widthPx: number }>;
}>;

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
  preset: 'a4' | 'letter';
  sections?: readonly PageChromeSectionSettings[];
  size?: Readonly<{ heightPx: number; widthPx: number }>;
}>;

export type PageChromeConfig = Readonly<{
  cover?: PageCoverConfig | null;
  lineNumbers?: PageLineNumbersConfig;
  pagelessWidth?: PagelessWidthPreset;
  watermark?: PageWatermarkConfig;
}>;

export type PageChromeNodeLike = Readonly<{
  [key: string]: unknown;
  children?: readonly PageChromeNodeLike[];
  text?: string;
  type?: string;
}>;

export type PageChromeDocumentLike = Readonly<{
  children?: readonly PageChromeNodeLike[];
  meta?: Readonly<Record<string, unknown>>;
  records?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  roots?: Readonly<Record<string, readonly PageChromeNodeLike[]>>;
}>;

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

export type IndexedCrossRefEntry = Readonly<{
  displayText: string;
  format: CrossRefFormat;
  resolved: boolean;
  targetId: string;
}>;

export type IndexedTableOfCaptions = Readonly<{
  blockIndex: number;
  captionKind: 'all' | InlineCaptionKind;
  entries: readonly IndexedCaptionEntry[];
  title: string;
}>;

export type PageChromeDocumentIndex = Readonly<{
  bookmarks: readonly IndexedBookmarkEntry[];
  bookmarksById: Readonly<Record<string, IndexedBookmarkEntry>>;
  brokenCrossRefs: readonly IndexedCrossRefEntry[];
  captions: readonly IndexedCaptionEntry[];
  captionsByBookmark: Readonly<Record<string, IndexedCaptionEntry>>;
  crossRefs: readonly IndexedCrossRefEntry[];
  tablesOfCaptions: readonly IndexedTableOfCaptions[];
}>;

export type StructuralLineNumberEntry = Readonly<{
  blockIndex: number;
  blockType: string;
  displayNumber: number | null;
  lineNumber: number;
  sectionIndex: number;
}>;

export type StructuralLineNumberSeal = Readonly<{
  entries: readonly StructuralLineNumberEntry[];
  lineNumberDigestSha256: string;
  sectionConfigs: readonly PageLineNumbersConfig[];
  totalLines: number;
}>;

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

export type PageChromePrintCompileResult = Readonly<{
  chromeDigestSha256: string;
  html: string;
  index: PageChromeDocumentIndex;
  lineNumberSeal: StructuralLineNumberSeal;
  sections: readonly PageChromeSectionSettings[];
}>;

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
const MAX_TREE_NODES = 25_000;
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

export const UNRESOLVED_CROSS_REF_LABEL = '[Unresolved reference]' as const;

export const DEFAULT_LINE_NUMBERS_CONFIG: PageLineNumbersConfig = Object.freeze(
  {
    enabled: false,
    restart: 'newPage',
    start: 1,
    step: 1,
  }
);

export const DEFAULT_WATERMARK_CONFIG: PageWatermarkConfig = Object.freeze({
  angleDeg: -38,
  color: '#64748b',
  enabled: false,
  fontSizePx: 44,
  layout: 'diagonal',
  opacity: 0.14,
  text: 'CONFIDENTIAL',
});

export const DEFAULT_PAGE_CHROME_SETTINGS: PageChromePageSettings =
  Object.freeze({
    margins: 72,
    orientation: 'portrait',
    preset: 'letter',
  });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const clampFinite = (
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

// Pure-TS synchronous SHA-256 and canonical JSON (zero Node/crypto imports)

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

const utf8BytesSync = (input: string): Uint8Array =>
  new TextEncoder().encode(input);

export function sha256HexSync(input: string | Uint8Array): string {
  const data = typeof input === 'string' ? utf8BytesSync(input) : input;
  const bitLenHi = Math.floor((data.length * 8) / 0x1_00_00_00_00);
  const bitLenLo = (data.length * 8) >>> 0;
  const paddedLen = (((data.length + 9 + 63) >> 6) << 6) >>> 0;
  const padded = new Uint8Array(paddedLen);
  padded.set(data);
  padded[data.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, bitLenHi, false);
  view.setUint32(paddedLen - 4, bitLenLo, false);

  const H = new Uint32Array(SHA256_INIT);
  const W = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      W[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const w15 = W[i - 15] ?? 0;
      const w2 = W[i - 2] ?? 0;
      const s0 =
        ((w15 >>> 7) | (w15 << 25)) ^
        ((w15 >>> 18) | (w15 << 14)) ^
        (w15 >>> 3);
      const s1 =
        ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
      W[i] = ((W[i - 16] ?? 0) + s0 + (W[i - 7] ?? 0) + s1) >>> 0;
    }

    let a = H[0] ?? 0;
    let b = H[1] ?? 0;
    let c = H[2] ?? 0;
    let d = H[3] ?? 0;
    let e = H[4] ?? 0;
    let f = H[5] ?? 0;
    let g = H[6] ?? 0;
    let h = H[7] ?? 0;

    for (let i = 0; i < 64; i += 1) {
      const S1 =
        ((e >>> 6) | (e << 26)) ^
        ((e >>> 11) | (e << 21)) ^
        ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + (SHA256_K[i] ?? 0) + (W[i] ?? 0)) >>> 0;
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

    H[0] = ((H[0] ?? 0) + a) >>> 0;
    H[1] = ((H[1] ?? 0) + b) >>> 0;
    H[2] = ((H[2] ?? 0) + c) >>> 0;
    H[3] = ((H[3] ?? 0) + d) >>> 0;
    H[4] = ((H[4] ?? 0) + e) >>> 0;
    H[5] = ((H[5] ?? 0) + f) >>> 0;
    H[6] = ((H[6] ?? 0) + g) >>> 0;
    H[7] = ((H[7] ?? 0) + h) >>> 0;
  }

  let hex = '';
  for (let i = 0; i < 8; i += 1) {
    hex += (H[i] ?? 0).toString(16).padStart(8, '0');
  }
  return hex;
}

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

export function isValidBookmarkSlug(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (!BOOKMARK_SLUG_RE.test(value)) return false;
  if (AUTO_BOOKMARK_RE.test(value)) return false;
  return true;
}

export function normalizeBookmarkSlug(value: string): string | null {
  const cleaned = value
    .trim()
    .replace(/[^A-Za-z0-9_]+/g, '_')
    .replace(/^[^A-Za-z]+/, '')
    .slice(0, 40);
  return isValidBookmarkSlug(cleaned) ? cleaned : null;
}

export function isValidTypstLabelSlug(value: unknown): value is string {
  return typeof value === 'string' && TYPST_LABEL_RE.test(value);
}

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

export function isCrossRefFormat(value: unknown): value is CrossRefFormat {
  return (
    value === 'label-and-number' ||
    value === 'full' ||
    value === 'page-number' ||
    value === 'text'
  );
}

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

export function normalizePagelessWidthPreset(
  value: unknown
): PagelessWidthPreset {
  return isPagelessWidthPreset(value) ? value : 'medium';
}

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

export function getCaptionSeqCategory(kind: InlineCaptionKind): string {
  return INLINE_CAPTION_LABELS[kind];
}

export function parseCaptionSeqCategory(raw: string): InlineCaptionKind | null {
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'figure' || normalized === 'fig') return 'figure';
  if (normalized === 'table' || normalized === 'tbl') return 'table';
  if (normalized === 'equation' || normalized === 'eq') return 'equation';
  if (normalized === 'listing' || normalized === 'code') return 'listing';
  return null;
}

export function buildCaptionSeqInstruction(kind: InlineCaptionKind): string {
  return `SEQ ${getCaptionSeqCategory(kind)} \\* ARABIC`;
}

export function parseCaptionSeqInstruction(
  instruction: string
): InlineCaptionKind | null {
  const match = /^\s*SEQ\s+"?([A-Za-z]+)"?(?:\s|$)/i.exec(instruction);
  return match?.[1] ? parseCaptionSeqCategory(match[1]) : null;
}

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

export function escapePageChromeHtml(value: string): string {
  return stripIllegalXmlControlChars(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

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

export function escapePageChromeTypstMarkup(value: string): string {
  return stripIllegalXmlControlChars(value).replace(
    /([\\#*_$@`<>[\]/~=\-+])/g,
    '\\$1'
  );
}

export function escapePageChromeTypstString(value: string): string {
  return stripIllegalXmlControlChars(value)
    .replaceAll('\\', '\\\\')
    .replaceAll('"', '\\"')
    .replaceAll('\r', '\\r')
    .replaceAll('\n', '\\n')
    .replaceAll('\t', '\\t');
}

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

export function normalizeClassificationText(raw: string): string {
  return stripInvisibleFormatChars(
    stripIllegalXmlControlChars(raw.normalize('NFKC'))
  )
    .replace(/\s+/g, ' ')
    .trim();
}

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

// JsonEditorValue layout.page reader and N+1 section projection

const parseMargins = (value: unknown): PageChromeMargins | undefined => {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return value;
  }
  if (!isRecord(value)) return undefined;
  const { bottom, left, right, top } = value;
  if (
    typeof bottom === 'number' &&
    typeof left === 'number' &&
    typeof right === 'number' &&
    typeof top === 'number' &&
    [bottom, left, right, top].every((n) => Number.isFinite(n) && n >= 0)
  ) {
    return { bottom, left, right, top };
  }
  return undefined;
};

const parseStoryRoots = (value: unknown): PageChromeStoryRoots | undefined => {
  if (!isRecord(value)) return undefined;
  const out: { default?: string; even?: string; first?: string } = {};
  for (const slot of ['default', 'even', 'first'] as const) {
    const raw = value[slot];
    if (typeof raw === 'string' && raw.trim().length > 0) {
      out[slot] = raw.trim();
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
};

const parseSectionBreakType = (
  value: unknown
): PageChromeSectionBreakType | undefined =>
  value === 'continuous' ||
  value === 'evenPage' ||
  value === 'nextPage' ||
  value === 'oddPage'
    ? value
    : undefined;

const parseSectionSettings = (
  raw: unknown
): PageChromeSectionSettings | null => {
  if (!isRecord(raw)) return null;
  const margins = parseMargins(raw.margins);
  const headerRoots = parseStoryRoots(raw.headerRoots);
  const footerRoots = parseStoryRoots(raw.footerRoots);
  const breakType = parseSectionBreakType(raw.breakType);
  const orientation =
    raw.orientation === 'portrait' || raw.orientation === 'landscape'
      ? raw.orientation
      : undefined;
  const preset =
    raw.preset === 'a4' || raw.preset === 'letter' ? raw.preset : undefined;
  const afterBlockIndex =
    typeof raw.afterBlockIndex === 'number' &&
    Number.isSafeInteger(raw.afterBlockIndex) &&
    raw.afterBlockIndex >= -1
      ? raw.afterBlockIndex
      : undefined;
  const differentFirstPage =
    typeof raw.differentFirstPage === 'boolean'
      ? raw.differentFirstPage
      : undefined;
  const lineNumbers = isRecord(raw.lineNumbers)
    ? normalizeLineNumbersConfig(raw.lineNumbers)
    : undefined;
  return {
    ...(afterBlockIndex !== undefined ? { afterBlockIndex } : {}),
    ...(breakType ? { breakType } : {}),
    ...(differentFirstPage !== undefined ? { differentFirstPage } : {}),
    ...(footerRoots ? { footerRoots } : {}),
    ...(headerRoots ? { headerRoots } : {}),
    ...(lineNumbers ? { lineNumbers } : {}),
    ...(margins !== undefined ? { margins } : {}),
    ...(orientation ? { orientation } : {}),
    ...(preset ? { preset } : {}),
  };
};

export function decodePageChromeSettings(
  raw: unknown
): PageChromePageSettings | null {
  if (!isRecord(raw)) return null;
  const preset =
    raw.preset === 'a4' || raw.preset === 'letter' ? raw.preset : null;
  const margins = parseMargins(raw.margins);
  if (!preset || margins === undefined) return null;
  const orientation =
    raw.orientation === 'portrait' || raw.orientation === 'landscape'
      ? raw.orientation
      : undefined;
  const headerRoots = parseStoryRoots(raw.headerRoots);
  const footerRoots = parseStoryRoots(raw.footerRoots);
  const sections = Array.isArray(raw.sections)
    ? raw.sections
        .map(parseSectionSettings)
        .filter((s): s is PageChromeSectionSettings => s !== null)
    : undefined;
  return {
    ...(typeof raw.differentFirstPage === 'boolean'
      ? { differentFirstPage: raw.differentFirstPage }
      : {}),
    ...(typeof raw.differentOddEven === 'boolean'
      ? { differentOddEven: raw.differentOddEven }
      : {}),
    ...(footerRoots ? { footerRoots } : {}),
    ...(headerRoots ? { headerRoots } : {}),
    margins,
    ...(orientation ? { orientation } : {}),
    preset,
    ...(sections && sections.length > 0 ? { sections } : {}),
  };
}

/**
 * Read `layout.page` from a `JsonEditorValue` envelope
 * (`records['shared-state']['layout.page'].value.value` -> `meta['layout.page']`).
 */
export function readDocumentPageSettings(
  doc: PageChromeDocumentLike | null | undefined
): PageChromePageSettings | null {
  if (!doc) return null;
  const sharedState = doc.records?.['shared-state'];
  const recordEntry = isRecord(sharedState)
    ? sharedState['layout.page']
    : undefined;
  if (isRecord(recordEntry)) {
    const outer = recordEntry.value;
    if (isRecord(outer) && 'value' in outer) {
      const decoded = decodePageChromeSettings(outer.value);
      if (decoded) return decoded;
    }
    const direct = decodePageChromeSettings(outer);
    if (direct) return direct;
  }
  if (doc.meta && 'layout.page' in doc.meta) {
    return decodePageChromeSettings(doc.meta['layout.page']);
  }
  return null;
}

/**
 * Project document `sectionBreak` nodes into OOXML/Plite N+1 `PageChromeSectionSettings`.
 * If `nodes` contains zero `sectionBreak` blocks and `baseSettings.sections` already
 * exists (such as an imported DOCX), existing `baseSettings.sections` are preserved.
 */
export function resolveEffectivePageSections(
  nodes: readonly PageChromeNodeLike[],
  baseSettings?: PageChromePageSettings | null
): readonly PageChromeSectionSettings[] {
  const effectiveBase = baseSettings ?? DEFAULT_PAGE_CHROME_SETTINGS;
  const breakIndices: Array<
    Readonly<{ index: number; node: PageChromeNodeLike }>
  > = [];

  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (node && node.type === PAGE_CHROME_SECTION_BREAK_TYPE) {
      breakIndices.push({ index: i, node });
    }
  }

  if (breakIndices.length === 0) {
    if (effectiveBase.sections && effectiveBase.sections.length > 0) {
      return effectiveBase.sections;
    }
    return [
      {
        differentFirstPage: effectiveBase.differentFirstPage,
        footerRoots: effectiveBase.footerRoots,
        headerRoots: effectiveBase.headerRoots,
        margins: effectiveBase.margins,
        orientation: effectiveBase.orientation ?? 'portrait',
        preset: effectiveBase.preset,
      },
    ];
  }

  const result: PageChromeSectionSettings[] = [];
  const firstBreak = breakIndices[0];
  if (!firstBreak) return result;
  result.push({
    afterBlockIndex: firstBreak.index,
    differentFirstPage: effectiveBase.differentFirstPage,
    footerRoots: effectiveBase.footerRoots,
    headerRoots: effectiveBase.headerRoots,
    margins: effectiveBase.margins,
    orientation: effectiveBase.orientation ?? 'portrait',
    preset: effectiveBase.preset,
  });

  for (let i = 0; i < breakIndices.length; i += 1) {
    const current = breakIndices[i];
    if (!current) continue;
    const next = breakIndices[i + 1];
    const parsed = parseSectionSettings(current.node);
    const isFinal = next === undefined;
    result.push({
      ...(!isFinal ? { afterBlockIndex: next.index } : {}),
      breakType: parsed?.breakType ?? 'nextPage',
      ...(parsed?.differentFirstPage !== undefined
        ? { differentFirstPage: parsed.differentFirstPage }
        : effectiveBase.differentFirstPage !== undefined
          ? { differentFirstPage: effectiveBase.differentFirstPage }
          : {}),
      footerRoots: parsed?.footerRoots ?? effectiveBase.footerRoots,
      headerRoots: parsed?.headerRoots ?? effectiveBase.headerRoots,
      ...(parsed?.lineNumbers ? { lineNumbers: parsed.lineNumbers } : {}),
      margins: parsed?.margins ?? effectiveBase.margins,
      orientation:
        parsed?.orientation ?? effectiveBase.orientation ?? 'portrait',
      preset: parsed?.preset ?? effectiveBase.preset,
    });
  }

  return result;
}

export function projectPageSettingsFromNodes(
  nodes: readonly PageChromeNodeLike[],
  baseSettings?: PageChromePageSettings | null
): PageChromePageSettings {
  const effectiveBase = baseSettings ?? DEFAULT_PAGE_CHROME_SETTINGS;
  const sections = resolveEffectivePageSections(nodes, effectiveBase);
  const stripSectionLineNumbers = (
    section: PageChromeSectionSettings
  ): PageChromeSectionSettings => {
    const { lineNumbers: _lineNumbers, ...rest } = section;
    return rest;
  };
  return {
    ...effectiveBase,
    ...(sections.length > 1
      ? { sections: sections.map(stripSectionLineNumbers) }
      : effectiveBase.sections && effectiveBase.sections.length > 1
        ? { sections: effectiveBase.sections.map(stripSectionLineNumbers) }
        : {}),
  };
}

export function resolveBlockSectionIndex(
  blockIndex: number,
  sections: readonly PageChromeSectionSettings[]
): number {
  if (sections.length <= 1) return 0;
  for (let i = 0; i < sections.length - 1; i += 1) {
    const boundary = sections[i]?.afterBlockIndex;
    if (boundary !== undefined && blockIndex <= boundary) {
      return i;
    }
  }
  return sections.length - 1;
}

export function resolvePageHeaderFooterRoots(
  input: Readonly<{
    pageIndex: number;
    pageSettings: PageChromePageSettings;
    section?: PageChromeSectionSettings;
    sectionPageIndex: number;
  }>
): Readonly<{
  footerRoot?: string;
  headerRoot?: string;
  slot: 'default' | 'even' | 'first';
}> {
  const { pageIndex, pageSettings, section, sectionPageIndex } = input;
  const diffFirst =
    section?.differentFirstPage ?? pageSettings.differentFirstPage ?? false;
  const diffOddEven = pageSettings.differentOddEven ?? false;

  const slot: 'default' | 'even' | 'first' =
    diffFirst && sectionPageIndex === 0
      ? 'first'
      : diffOddEven && (pageIndex + 1) % 2 === 0
        ? 'even'
        : 'default';

  const pick = (
    secRoots?: PageChromeStoryRoots,
    docRoots?: PageChromeStoryRoots
  ): string | undefined =>
    secRoots?.[slot] ??
    secRoots?.default ??
    docRoots?.[slot] ??
    docRoots?.default;

  return {
    footerRoot: pick(section?.footerRoots, pageSettings.footerRoots),
    headerRoot: pick(section?.headerRoots, pageSettings.headerRoots),
    slot,
  };
}

export type EffectiveChromeSlotDescriptor = Readonly<{
  footerRoot: string | undefined;
  headerRoot: string | undefined;
  sectionIndex: number;
  slot: 'default' | 'even' | 'first';
}>;

/**
 * Enumerate EVERY effective header/footer slot reachable on any page of any section.
 * Used by Business `policy.printChrome` to catch first-page, odd-even, and per-section
 * root redirection or omission.
 */
export function resolveAllEffectiveChromeSlots(
  pageSettings: PageChromePageSettings | null | undefined,
  sections: readonly PageChromeSectionSettings[]
): readonly EffectiveChromeSlotDescriptor[] {
  const effectiveSettings = pageSettings ?? DEFAULT_PAGE_CHROME_SETTINGS;
  const effectiveSections =
    sections.length > 0 ? sections : [effectiveSettings];
  const slots: EffectiveChromeSlotDescriptor[] = [];

  for (let s = 0; s < effectiveSections.length; s += 1) {
    const sec = effectiveSections[s];
    if (!sec) continue;
    const diffFirst =
      sec.differentFirstPage ?? effectiveSettings.differentFirstPage ?? false;
    const diffOddEven = effectiveSettings.differentOddEven ?? false;
    const activeSlotKinds: Array<'default' | 'even' | 'first'> = ['default'];
    if (diffFirst) activeSlotKinds.push('first');
    if (diffOddEven) activeSlotKinds.push('even');

    for (const slotKind of activeSlotKinds) {
      const pageIndex = slotKind === 'even' ? 1 : 0;
      const sectionPageIndex = slotKind === 'first' ? 0 : 1;
      const resolved = resolvePageHeaderFooterRoots({
        pageIndex,
        pageSettings: effectiveSettings,
        section: sec,
        sectionPageIndex,
      });
      slots.push({
        footerRoot: resolved.footerRoot,
        headerRoot: resolved.headerRoot,
        sectionIndex: s,
        slot: slotKind,
      });
    }
  }

  return slots;
}

// Captions, Bookmarks, Cross-References and Table of Captions indexer

export function formatCrossRefLabel(
  target: IndexedBookmarkEntry | undefined,
  format: CrossRefFormat,
  pageNumberHint?: number
): string {
  if (!target) return UNRESOLVED_CROSS_REF_LABEL;
  if (format === 'page-number') {
    return pageNumberHint !== undefined
      ? `p. ${pageNumberHint}`
      : `p. ${target.sectionIndex + 1}`;
  }
  if (format === 'text') {
    return target.text || target.displayLabel;
  }
  if (format === 'full') {
    return target.text
      ? `${target.displayLabel}: ${target.text}`
      : target.displayLabel;
  }
  return target.displayLabel;
}

export function indexPageChromeDocument(
  nodes: readonly PageChromeNodeLike[],
  sections?: readonly PageChromeSectionSettings[]
): PageChromeDocumentIndex {
  const effectiveSections =
    sections && sections.length > 0
      ? sections
      : resolveEffectivePageSections(nodes);

  const counters: Record<InlineCaptionKind, number> = {
    equation: 0,
    figure: 0,
    listing: 0,
    table: 0,
  };

  const captions: IndexedCaptionEntry[] = [];
  const captionsByBookmark: Record<string, IndexedCaptionEntry> = {};
  const bookmarks: IndexedBookmarkEntry[] = [];
  const bookmarksById: Record<string, IndexedBookmarkEntry> = {};
  const rawCrossRefs: Array<
    Readonly<{ format: CrossRefFormat; targetId: string }>
  > = [];
  const rawTables: Array<
    Readonly<{
      blockIndex: number;
      captionKind: 'all' | InlineCaptionKind;
      title: string;
    }>
  > = [];

  let visited = 0;

  const registerBookmark = (entry: IndexedBookmarkEntry) => {
    if (bookmarksById[entry.bookmark]) return;
    bookmarksById[entry.bookmark] = entry;
    bookmarks.push(entry);
  };

  const walk = (
    list: readonly PageChromeNodeLike[],
    topBlockIndex: number,
    sectionIndex: number
  ) => {
    for (let i = 0; i < list.length; i += 1) {
      if (visited >= MAX_TREE_NODES) return;
      visited += 1;
      const node = list[i];
      if (!isRecord(node)) continue;
      const blockIdx = topBlockIndex >= 0 ? topBlockIndex : i;
      const secIdx =
        topBlockIndex >= 0
          ? sectionIndex
          : resolveBlockSectionIndex(i, effectiveSections);

      if (node.type === PAGE_CHROME_INLINE_CAPTION_TYPE) {
        const captionKind: InlineCaptionKind = isInlineCaptionKind(
          node.captionKind
        )
          ? node.captionKind
          : 'figure';
        counters[captionKind] += 1;
        const num = counters[captionKind];
        const seqCategory = getCaptionSeqCategory(captionKind);
        const displayLabel = `${seqCategory} ${num}`;
        const captionText = extractVisiblePlainText(node.children).trim();
        const fullLabel = captionText
          ? `${displayLabel}: ${captionText}`
          : displayLabel;
        const bookmark = isValidBookmarkSlug(node.bookmark)
          ? node.bookmark
          : `${captionKind}_${num}`;

        const entry: IndexedCaptionEntry = {
          blockIndex: blockIdx,
          bookmark,
          captionKind,
          captionText,
          displayLabel,
          fullLabel,
          number: num,
          sectionIndex: secIdx,
          seqCategory,
        };
        captions.push(entry);
        if (!captionsByBookmark[bookmark]) {
          captionsByBookmark[bookmark] = entry;
        }
        registerBookmark({
          blockIndex: blockIdx,
          bookmark,
          captionKind,
          captionNumber: num,
          displayLabel,
          kind: 'caption',
          sectionIndex: secIdx,
          text: captionText,
        });
      } else if (node.type === PAGE_CHROME_CROSS_REF_TYPE) {
        const targetId =
          typeof node.targetId === 'string' ? node.targetId.trim() : '';
        const format: CrossRefFormat = isCrossRefFormat(node.format)
          ? node.format
          : 'label-and-number';
        rawCrossRefs.push({ format, targetId });
      } else if (node.type === PAGE_CHROME_TABLE_OF_CAPTIONS_TYPE) {
        const captionKind: 'all' | InlineCaptionKind = isInlineCaptionKind(
          node.captionKind
        )
          ? node.captionKind
          : 'all';
        const title =
          typeof node.title === 'string' && node.title.trim().length > 0
            ? node.title.trim()
            : captionKind === 'all'
              ? 'Table of Captions'
              : `List of ${INLINE_CAPTION_LABELS[captionKind]}s`;
        rawTables.push({ blockIndex: blockIdx, captionKind, title });
      } else {
        if (isValidBookmarkSlug(node.bookmark)) {
          const text = extractVisiblePlainText(node.children).trim();
          const isHeading =
            typeof node.type === 'string' &&
            (node.type === 'heading' || /^h[1-6]$/.test(node.type));
          registerBookmark({
            blockIndex: blockIdx,
            bookmark: node.bookmark,
            displayLabel: text || node.bookmark,
            kind: isHeading ? 'heading' : 'bookmark',
            sectionIndex: secIdx,
            text,
          });
        }
        // Interop with #17 citationTarget block property
        if (isRecord(node.citationTarget)) {
          const rawLabel = node.citationTarget.label;
          if (typeof rawLabel === 'string') {
            const slug = normalizeBookmarkSlug(rawLabel.replaceAll('-', '_'));
            const prefix = rawLabel.split('-')[0] ?? '';
            const kind = parseCaptionSeqCategory(prefix);
            if (slug && kind && !captionsByBookmark[slug]) {
              counters[kind] += 1;
              const num = counters[kind];
              const seqCategory = getCaptionSeqCategory(kind);
              const displayLabel = `${seqCategory} ${num}`;
              const captionText =
                typeof node.citationTarget.caption === 'string'
                  ? node.citationTarget.caption.trim()
                  : extractVisiblePlainText(node.children).trim();
              const entry: IndexedCaptionEntry = {
                blockIndex: blockIdx,
                bookmark: slug,
                captionKind: kind,
                captionText,
                displayLabel,
                fullLabel: captionText
                  ? `${displayLabel}: ${captionText}`
                  : displayLabel,
                number: num,
                sectionIndex: secIdx,
                seqCategory,
              };
              captions.push(entry);
              captionsByBookmark[slug] = entry;
              registerBookmark({
                blockIndex: blockIdx,
                bookmark: slug,
                captionKind: kind,
                captionNumber: num,
                displayLabel,
                kind: 'caption',
                sectionIndex: secIdx,
                text: captionText,
              });
            }
          }
        }
      }

      if (Array.isArray(node.children)) {
        walk(node.children, blockIdx, secIdx);
      }
    }
  };

  walk(nodes, -1, 0);

  const crossRefs: IndexedCrossRefEntry[] = [];
  const brokenCrossRefs: IndexedCrossRefEntry[] = [];
  for (const ref of rawCrossRefs) {
    const target = ref.targetId ? bookmarksById[ref.targetId] : undefined;
    const entry: IndexedCrossRefEntry = {
      displayText: formatCrossRefLabel(target, ref.format),
      format: ref.format,
      resolved: target !== undefined,
      targetId: ref.targetId,
    };
    crossRefs.push(entry);
    if (!entry.resolved) brokenCrossRefs.push(entry);
  }

  const tablesOfCaptions: IndexedTableOfCaptions[] = rawTables.map((table) => ({
    blockIndex: table.blockIndex,
    captionKind: table.captionKind,
    entries:
      table.captionKind === 'all'
        ? captions
        : captions.filter((c) => c.captionKind === table.captionKind),
    title: table.title,
  }));

  return {
    bookmarks,
    bookmarksById,
    brokenCrossRefs,
    captions,
    captionsByBookmark,
    crossRefs,
    tablesOfCaptions,
  };
}

// Repeating Table Header detection and Structural Block-Line Seal

export function isRepeatingHeaderRow(row: PageChromeNodeLike): boolean {
  if (row.header === true) return true;
  if (!Array.isArray(row.children) || row.children.length === 0) return false;
  return row.children.every(
    (cell) => isRecord(cell) && (cell.header === true || cell.type === 'th')
  );
}

export function splitTableHeaderRows(
  rows: readonly PageChromeNodeLike[]
): Readonly<{
  bodyRows: readonly PageChromeNodeLike[];
  headerRows: readonly PageChromeNodeLike[];
}> {
  let headerCount = 0;
  while (headerCount < rows.length) {
    const row = rows[headerCount];
    if (!row || !isRepeatingHeaderRow(row)) break;
    headerCount += 1;
  }
  return {
    bodyRows: rows.slice(headerCount),
    headerRows: rows.slice(0, headerCount),
  };
}

/**
 * Compute deterministic structural block-line numbering and SHA-256 seal.
 * Note: seals section break boundaries, line-number configuration parameters,
 * and canonical visible top-level block-line order (distinct from browser/font-wrapped
 * visual line breaks; Typst compiles actual visual line numbers via `par.line`).
 */
export function computeStructuralLineNumberSeal(
  nodes: readonly PageChromeNodeLike[],
  sections: readonly PageChromeSectionSettings[],
  defaultLineNumbers?: PageLineNumbersConfig
): StructuralLineNumberSeal {
  const baseCfg = normalizeLineNumbersConfig(defaultLineNumbers);
  const effectiveSections: readonly PageChromeSectionSettings[] =
    sections.length > 0 ? sections : [DEFAULT_PAGE_CHROME_SETTINGS];
  const sectionConfigs: PageLineNumbersConfig[] = effectiveSections.map(
    (sec) =>
      sec.lineNumbers ? normalizeLineNumbersConfig(sec.lineNumbers) : baseCfg
  );

  const entries: StructuralLineNumberEntry[] = [];
  let currentLine = sectionConfigs[0]?.start ?? 1;
  let lastSection = 0;

  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (!node || node.type === PAGE_CHROME_SECTION_BREAK_TYPE) continue;
    const secIdx = resolveBlockSectionIndex(i, effectiveSections);
    const secCfg = sectionConfigs[secIdx] ?? baseCfg;

    if (secIdx !== lastSection) {
      if (secCfg.restart === 'newSection' || secCfg.restart === 'newPage') {
        currentLine = secCfg.start;
      }
      lastSection = secIdx;
    }

    const lineNumber = currentLine;
    const displayNumber =
      secCfg.enabled &&
      (lineNumber === secCfg.start ||
        (lineNumber - secCfg.start) % secCfg.step === 0)
        ? lineNumber
        : null;

    entries.push({
      blockIndex: i,
      blockType: typeof node.type === 'string' ? node.type : 'p',
      displayNumber,
      lineNumber,
      sectionIndex: secIdx,
    });
    currentLine += 1;
  }

  const canonicalPayload = canonicalPageChromeJson({
    entries: entries.map((e) => ({
      b: e.blockIndex,
      d: e.displayNumber,
      l: e.lineNumber,
      s: e.sectionIndex,
      t: e.blockType,
    })),
    sectionConfigs,
  });

  return {
    entries,
    lineNumberDigestSha256: sha256HexSync(canonicalPayload),
    sectionConfigs,
    totalLines: entries.length,
  };
}

// 4-Context Compilers: @page Print HTML and Typst 0.15.1

const normalizeCssMargins = (
  margins: PageChromeMargins | undefined
): Readonly<{ bottom: number; left: number; right: number; top: number }> => {
  if (typeof margins === 'number' && Number.isFinite(margins) && margins >= 0) {
    return { bottom: margins, left: margins, right: margins, top: margins };
  }
  if (isRecord(margins)) {
    return {
      bottom: clampFinite(margins.bottom, 0, 400, 72),
      left: clampFinite(margins.left, 0, 400, 72),
      right: clampFinite(margins.right, 0, 400, 72),
      top: clampFinite(margins.top, 0, 400, 72),
    };
  }
  return { bottom: 72, left: 72, right: 72, top: 72 };
};

const renderInlineNodesHtml = (
  children: readonly PageChromeNodeLike[] | undefined,
  index: PageChromeDocumentIndex
): string => {
  if (!Array.isArray(children)) return '';
  let out = '';
  for (const child of children) {
    if (!isRecord(child)) continue;
    if (typeof child.text === 'string') {
      let textHtml = escapePageChromeHtml(child.text);
      if (child.code === true) textHtml = `<code>${textHtml}</code>`;
      if (child.bold === true) textHtml = `<strong>${textHtml}</strong>`;
      if (child.italic === true) textHtml = `<em>${textHtml}</em>`;
      if (child.underline === true) textHtml = `<u>${textHtml}</u>`;
      out += textHtml;
      continue;
    }
    if (child.type === PAGE_CHROME_CROSS_REF_TYPE) {
      const targetId =
        typeof child.targetId === 'string' ? child.targetId.trim() : '';
      const format: CrossRefFormat = isCrossRefFormat(child.format)
        ? child.format
        : 'label-and-number';
      const target = targetId ? index.bookmarksById[targetId] : undefined;
      const label = escapePageChromeHtml(formatCrossRefLabel(target, format));
      if (target) {
        out += `<a class="page-chrome-cross-ref" href="#${escapePageChromeHtml(target.bookmark)}">${label}</a>`;
      } else {
        out += `<span class="page-chrome-cross-ref page-chrome-cross-ref-broken">${label}</span>`;
      }
      continue;
    }
    if (child.type === 'a' || child.type === 'link') {
      const inner = renderInlineNodesHtml(
        Array.isArray(child.children) ? child.children : undefined,
        index
      );
      const url = typeof child.url === 'string' ? child.url.trim() : '';
      const safeHref =
        url.startsWith('#') ||
        url.startsWith('https://') ||
        url.startsWith('http://') ||
        url.startsWith('mailto:')
          ? escapePageChromeHtml(url)
          : '';
      out += safeHref ? `<a href="${safeHref}">${inner}</a>` : inner;
      continue;
    }
    if (Array.isArray(child.children)) {
      out += renderInlineNodesHtml(child.children, index);
    }
  }
  return out;
};

export function compilePageChromePrintHtml(
  nodes: readonly PageChromeNodeLike[],
  options: PageChromePrintCompileOptions = {}
): PageChromePrintCompileResult {
  const pageSettings = options.pageSettings ?? DEFAULT_PAGE_CHROME_SETTINGS;
  const sections = resolveEffectivePageSections(nodes, pageSettings);
  const index = indexPageChromeDocument(nodes, sections);
  const lineNumberSeal = computeStructuralLineNumberSeal(
    nodes,
    sections,
    options.chrome?.lineNumbers
  );
  const watermark = options.watermarkOverride
    ? normalizeWatermarkConfig(options.watermarkOverride)
    : normalizeWatermarkConfig(options.chrome?.watermark);

  const roots = options.roots ?? {};
  const banner = options.classificationBanner
    ? normalizeClassificationText(options.classificationBanner)
    : '';

  const pageCssRules: string[] = [];
  for (let s = 0; s < sections.length; s += 1) {
    const sec = sections[s];
    if (!sec) continue;
    const preset = sec.preset ?? pageSettings.preset ?? 'letter';
    const orientation =
      sec.orientation ?? pageSettings.orientation ?? 'portrait';
    const m = normalizeCssMargins(sec.margins ?? pageSettings.margins);
    const resolvedRoots = resolvePageHeaderFooterRoots({
      pageIndex: 0,
      pageSettings,
      section: sec,
      sectionPageIndex: 1,
    });
    const rawHeader =
      (resolvedRoots.headerRoot
        ? extractVisiblePlainText(roots[resolvedRoots.headerRoot]).trim()
        : '') ||
      options.headerTextFallback ||
      '';
    const rawFooter =
      (resolvedRoots.footerRoot
        ? extractVisiblePlainText(roots[resolvedRoots.footerRoot]).trim()
        : '') ||
      options.footerTextFallback ||
      '';
    const normalizedRawHeader = normalizeClassificationText(rawHeader);
    const effectiveHeader = banner
      ? normalizedRawHeader &&
        normalizedRawHeader.toLowerCase().includes(banner.toLowerCase())
        ? normalizedRawHeader
        : normalizedRawHeader
          ? `${banner} | ${normalizedRawHeader}`
          : banner
      : rawHeader;

    pageCssRules.push(
      `@page sec_${s} { ` +
        `size: ${preset} ${orientation}; ` +
        `margin: ${m.top}px ${m.right}px ${m.bottom}px ${m.left}px; ${
          effectiveHeader
            ? `@top-center { content: "${escapePageChromeCssString(effectiveHeader)}"; font-size: 9pt; color: #475569; } `
            : ''
        }${
          rawFooter
            ? `@bottom-left { content: "${escapePageChromeCssString(rawFooter)}"; font-size: 9pt; color: #475569; } `
            : ''
        }@bottom-right { content: "Page " counter(page) " of " counter(pages); font-size: 9pt; color: #475569; } }`
    );
  }

  const lineEntryByBlock = new Map<number, StructuralLineNumberEntry>();
  for (const entry of lineNumberSeal.entries) {
    lineEntryByBlock.set(entry.blockIndex, entry);
  }
  const tocByBlock = new Map<number, IndexedTableOfCaptions>();
  for (const t of index.tablesOfCaptions) {
    tocByBlock.set(t.blockIndex, t);
  }
  const captionByBlock = new Map<number, IndexedCaptionEntry>();
  for (const c of index.captions) {
    captionByBlock.set(c.blockIndex, c);
  }

  const sectionsHtml: string[] = [];
  for (let s = 0; s < sections.length; s += 1) {
    const secBlocks: string[] = [];
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      if (!node || node.type === PAGE_CHROME_SECTION_BREAK_TYPE) continue;
      if (resolveBlockSectionIndex(i, sections) !== s) continue;

      const flow = normalizePageFlowProps(node);
      const flowClasses: string[] = [];
      if (flow.keepWithNext) flowClasses.push('page-chrome-keep-with-next');
      if (flow.keepLinesTogether) flowClasses.push('page-chrome-keep-lines');
      if (flow.pageBreakBefore) {
        flowClasses.push('page-chrome-page-break-before');
      }
      if (flow.widowControl === false) {
        flowClasses.push('page-chrome-no-widow-control');
      }

      const lineEntry = lineEntryByBlock.get(i);
      const lineBadge =
        lineEntry?.displayNumber !== null &&
        lineEntry?.displayNumber !== undefined
          ? `<span class="page-chrome-line-num" aria-hidden="true">${lineEntry.displayNumber}</span>`
          : '';
      const bookmarkAttr = isValidBookmarkSlug(node.bookmark)
        ? ` id="${escapePageChromeHtml(node.bookmark)}"`
        : '';
      const classAttr =
        flowClasses.length > 0 ? ` class="${flowClasses.join(' ')}"` : '';

      if (node.type === PAGE_CHROME_TABLE_OF_CAPTIONS_TYPE) {
        const toc = tocByBlock.get(i);
        const items = (toc?.entries ?? [])
          .map(
            (c) =>
              `<li><a href="#${escapePageChromeHtml(c.bookmark)}"><strong>${escapePageChromeHtml(c.displayLabel)}</strong>${c.captionText ? `: ${escapePageChromeHtml(c.captionText)}` : ''}</a></li>`
          )
          .join('');
        secBlocks.push(
          `<nav class="page-chrome-toc-captions${flowClasses.length ? ` ${flowClasses.join(' ')}` : ''}">` +
            `<h3>${escapePageChromeHtml(toc?.title ?? 'Table of Captions')}</h3>` +
            `<ol>${items || '<li>No captions in document.</li>'}</ol></nav>`
        );
      } else if (node.type === PAGE_CHROME_INLINE_CAPTION_TYPE) {
        const cap = captionByBlock.get(i);
        const capId = cap?.bookmark ?? '';
        secBlocks.push(
          `<figcaption${capId ? ` id="${escapePageChromeHtml(capId)}"` : ''} class="page-chrome-inline-caption${flowClasses.length ? ` ${flowClasses.join(' ')}` : ''}">` +
            `${lineBadge}<strong>${escapePageChromeHtml(cap?.displayLabel ?? 'Figure')}</strong>` +
            `${cap?.captionText ? `: ${escapePageChromeHtml(cap.captionText)}` : ''}</figcaption>`
        );
      } else if (node.type === 'table') {
        const rows = Array.isArray(node.children) ? node.children : [];
        const { bodyRows, headerRows } = splitTableHeaderRows(rows);
        const renderRow = (row: PageChromeNodeLike, isHeader: boolean) => {
          const cells = Array.isArray(row.children) ? row.children : [];
          const tag = isHeader ? 'th' : 'td';
          return `<tr>${cells.map((cell) => `<${tag}>${renderInlineNodesHtml(cell.children, index)}</${tag}>`).join('')}</tr>`;
        };
        secBlocks.push(
          `<table class="page-chrome-print-table${flowClasses.length ? ` ${flowClasses.join(' ')}` : ''}">${
            headerRows.length > 0
              ? `<thead>${headerRows.map((r) => renderRow(r, true)).join('')}</thead>`
              : ''
          }<tbody>${bodyRows.map((r) => renderRow(r, false)).join('')}</tbody></table>`
        );
      } else if (
        typeof node.type === 'string' &&
        (node.type === 'heading' || /^h[1-6]$/.test(node.type))
      ) {
        const level =
          typeof node.level === 'number' && node.level >= 1 && node.level <= 6
            ? node.level
            : /^h([1-6])$/.test(node.type)
              ? Number(node.type.slice(1))
              : 2;
        secBlocks.push(
          `<h${level}${bookmarkAttr}${classAttr}>${lineBadge}${renderInlineNodesHtml(node.children, index)}</h${level}>`
        );
      } else {
        secBlocks.push(
          `<p${bookmarkAttr}${classAttr}>${lineBadge}${renderInlineNodesHtml(node.children, index)}</p>`
        );
      }
    }

    sectionsHtml.push(
      `<section class="page-chrome-section" style="page: sec_${s};" data-section-index="${s}">${secBlocks.join('\n')}</section>`
    );
  }

  const watermarkSvg = watermark.enabled ? renderWatermarkSvg(watermark) : '';
  const coverHtml =
    options.chrome?.cover &&
    isSafeCoverImageUrl(options.chrome.cover.url, { allowHttps: false })
      ? `<div class="page-chrome-cover"><img src="${escapePageChromeHtml(options.chrome.cover.url)}" alt="${escapePageChromeHtml(options.chrome.cover.alt ?? '')}" /></div>`
      : '';
  const bannerHtml = banner
    ? `<div class="page-chrome-classification-banner" role="banner">${escapePageChromeHtml(banner)}</div>`
    : '';
  const titleHtml = escapePageChromeHtml(options.title ?? 'Document');

  const html = [
    '<!DOCTYPE html>',
    '<html lang="en"><head><meta charset="utf-8" />',
    `<title>${titleHtml}</title>`,
    '<style>',
    pageCssRules.join('\n'),
    'body { font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; color: #0f172a; line-height: 1.6; }',
    '.page-chrome-keep-with-next { break-after: avoid; page-break-after: avoid; }',
    '.page-chrome-keep-lines { break-inside: avoid; page-break-inside: avoid; }',
    '.page-chrome-page-break-before { break-before: page; page-break-before: always; }',
    'p { orphans: 2; widows: 2; }',
    '.page-chrome-no-widow-control { orphans: 1; widows: 1; }',
    '.page-chrome-print-table { width: 100%; border-collapse: collapse; margin: 12px 0; }',
    '.page-chrome-print-table thead { display: table-header-group; }',
    '.page-chrome-print-table tr { break-inside: avoid; page-break-inside: avoid; }',
    '.page-chrome-print-table th, .page-chrome-print-table td { border: 1px solid #cbd5e1; padding: 6px 8px; text-align: left; }',
    '.page-chrome-watermark-layer { position: fixed; inset: 0; pointer-events: none; z-index: 0; }',
    '.page-chrome-classification-banner { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.08em; text-align: center; padding: 4px 8px; border-bottom: 1px solid #cbd5e1; margin-bottom: 12px; }',
    '.page-chrome-line-num { display: inline-block; width: 2.5em; margin-left: -2.8em; color: #64748b; font-size: 10px; font-variant-numeric: tabular-nums; user-select: none; }',
    '</style></head><body>',
    watermarkSvg
      ? `<div class="page-chrome-watermark-layer">${watermarkSvg}</div>`
      : '',
    bannerHtml,
    coverHtml,
    sectionsHtml.join('\n'),
    '</body></html>',
  ]
    .filter(Boolean)
    .join('\n');

  const chromeDigestSha256 = sha256HexSync(
    canonicalPageChromeJson({
      banner,
      html,
      lineNumberDigestSha256: lineNumberSeal.lineNumberDigestSha256,
      watermark,
    })
  );

  return {
    chromeDigestSha256,
    html,
    index,
    lineNumberSeal,
    sections,
  };
}

export function compilePageChromeToTypst(
  nodes: readonly PageChromeNodeLike[],
  options: PageChromePrintCompileOptions = {}
): PageChromeTypstCompileResult {
  const pageSettings = options.pageSettings ?? DEFAULT_PAGE_CHROME_SETTINGS;
  const sections = resolveEffectivePageSections(nodes, pageSettings);
  const index = indexPageChromeDocument(nodes, sections);
  const lineNumberSeal = computeStructuralLineNumberSeal(
    nodes,
    sections,
    options.chrome?.lineNumbers
  );
  const watermark = options.watermarkOverride
    ? normalizeWatermarkConfig(options.watermarkOverride)
    : normalizeWatermarkConfig(options.chrome?.watermark);
  const roots = options.roots ?? {};
  const banner = options.classificationBanner
    ? normalizeClassificationText(options.classificationBanner)
    : '';

  const chunks: string[] = [
    '// Page Chrome Typst 0.15.1 output',
    `#set document(title: "${escapePageChromeTypstString(options.title ?? 'Document')}")`,
  ];

  const renderInlineTypst = (
    children: readonly PageChromeNodeLike[] | undefined
  ): string => {
    if (!Array.isArray(children)) return '';
    let out = '';
    for (const child of children) {
      if (!isRecord(child)) continue;
      if (typeof child.text === 'string') {
        let txt = escapePageChromeTypstMarkup(child.text);
        if (child.bold === true) txt = `*${txt}*`;
        if (child.italic === true) txt = `_${txt}_`;
        out += txt;
        continue;
      }
      if (child.type === PAGE_CHROME_CROSS_REF_TYPE) {
        const targetId =
          typeof child.targetId === 'string' ? child.targetId.trim() : '';
        const format: CrossRefFormat = isCrossRefFormat(child.format)
          ? child.format
          : 'label-and-number';
        const target = targetId ? index.bookmarksById[targetId] : undefined;
        if (target && isValidTypstLabelSlug(target.bookmark)) {
          if (format === 'page-number') {
            out += `p. #context locate(<${target.bookmark}>).page()`;
          } else if (
            target.kind === 'caption' &&
            format === 'label-and-number'
          ) {
            out += `@${target.bookmark}`;
          } else {
            out += `#link(<${target.bookmark}>)[${escapePageChromeTypstMarkup(formatCrossRefLabel(target, format))}]`;
          }
        } else {
          out += escapePageChromeTypstMarkup(UNRESOLVED_CROSS_REF_LABEL);
        }
        continue;
      }
      if (Array.isArray(child.children)) {
        out += renderInlineTypst(child.children);
      }
    }
    return out;
  };

  const tocByBlock = new Map<number, IndexedTableOfCaptions>();
  for (const t of index.tablesOfCaptions) {
    tocByBlock.set(t.blockIndex, t);
  }
  const captionByBlock = new Map<number, IndexedCaptionEntry>();
  for (const c of index.captions) {
    captionByBlock.set(c.blockIndex, c);
  }

  for (let s = 0; s < sections.length; s += 1) {
    const sec = sections[s];
    if (!sec) continue;
    const preset =
      (sec.preset ?? pageSettings.preset) === 'a4' ? 'a4' : 'us-letter';
    const flipped =
      (sec.orientation ?? pageSettings.orientation) === 'landscape';
    const m = normalizeCssMargins(sec.margins ?? pageSettings.margins);
    const resolvedRoots = resolvePageHeaderFooterRoots({
      pageIndex: 0,
      pageSettings,
      section: sec,
      sectionPageIndex: 1,
    });
    const rawHeader =
      (resolvedRoots.headerRoot
        ? extractVisiblePlainText(roots[resolvedRoots.headerRoot]).trim()
        : '') ||
      options.headerTextFallback ||
      '';
    const rawFooter =
      (resolvedRoots.footerRoot
        ? extractVisiblePlainText(roots[resolvedRoots.footerRoot]).trim()
        : '') ||
      options.footerTextFallback ||
      '';
    const normalizedRawHeader = normalizeClassificationText(rawHeader);
    const effectiveHeader = banner
      ? normalizedRawHeader &&
        normalizedRawHeader.toLowerCase().includes(banner.toLowerCase())
        ? normalizedRawHeader
        : normalizedRawHeader
          ? `${banner} | ${normalizedRawHeader}`
          : banner
      : rawHeader;

    const bgExpr = watermark.enabled
      ? `place(center + horizon, rotate(${watermark.angleDeg}deg, text(size: ${watermark.fontSizePx}pt, weight: "bold", fill: rgb("${watermark.color}").transparentize(${Math.round((1 - watermark.opacity) * 100)}%), "${escapePageChromeTypstString(watermark.text)}")))`
      : 'none';

    const pageArgs = [
      `paper: "${preset}"`,
      `flipped: ${flipped ? 'true' : 'false'}`,
      `margin: (top: ${Math.round(m.top * 0.75)}pt, right: ${Math.round(m.right * 0.75)}pt, bottom: ${Math.round(m.bottom * 0.75)}pt, left: ${Math.round(m.left * 0.75)}pt)`,
      effectiveHeader
        ? `header: align(center, text(size: 9pt, "${escapePageChromeTypstString(effectiveHeader)}"))`
        : 'header: none',
      rawFooter
        ? `footer: context align(center, text(size: 9pt, "${escapePageChromeTypstString(rawFooter)} - Page " + str(counter(page).get().first()) + " of " + str(counter(page).final().first())))`
        : 'footer: context align(right, text(size: 9pt, "Page " + str(counter(page).get().first()) + " of " + str(counter(page).final().first())))',
      `background: ${bgExpr}`,
    ];

    chunks.push(`#set page(${pageArgs.join(', ')})`);

    const lineCfg =
      lineNumberSeal.sectionConfigs[s] ?? DEFAULT_LINE_NUMBERS_CONFIG;
    if (lineCfg.enabled) {
      chunks.push(
        `#set par.line(numbering: n => if calc.rem(n - ${lineCfg.start}, ${lineCfg.step}) == 0 and n >= ${lineCfg.start} { text(size: 8pt, fill: luma(110))[#n] }, numbering-scope: "${lineCfg.restart === 'newPage' ? 'page' : 'document'}")`
      );
    } else {
      chunks.push('#set par.line(numbering: none)');
    }

    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      if (!node || node.type === PAGE_CHROME_SECTION_BREAK_TYPE) continue;
      if (resolveBlockSectionIndex(i, sections) !== s) continue;

      const flow = normalizePageFlowProps(node);
      if (flow.pageBreakBefore) chunks.push('#pagebreak()');

      if (node.type === PAGE_CHROME_TABLE_OF_CAPTIONS_TYPE) {
        const toc = tocByBlock.get(i);
        chunks.push(
          `#outline(title: "${escapePageChromeTypstString(toc?.title ?? 'Table of Captions')}", target: figure)`
        );
      } else if (node.type === PAGE_CHROME_INLINE_CAPTION_TYPE) {
        const cap = captionByBlock.get(i);
        const labelSuffix =
          cap && isValidTypstLabelSlug(cap.bookmark)
            ? ` <${cap.bookmark}>`
            : '';
        chunks.push(
          `#figure(kind: "${escapePageChromeTypstString(cap?.captionKind ?? 'figure')}", supplement: [${escapePageChromeTypstMarkup(cap?.seqCategory ?? 'Figure')}], caption: [${escapePageChromeTypstMarkup(cap?.captionText ?? '')}])[ ]${labelSuffix}`
        );
      } else if (node.type === 'table') {
        const rows = Array.isArray(node.children) ? node.children : [];
        const { bodyRows, headerRows } = splitTableHeaderRows(rows);
        const colCount = Math.max(
          1,
          ...rows.map((r) =>
            Array.isArray(r.children) ? r.children.length : 0
          )
        );
        const renderCells = (row: PageChromeNodeLike) =>
          (Array.isArray(row.children) ? row.children : [])
            .map((cell) => `[${renderInlineTypst(cell.children)}]`)
            .join(', ');
        const headerPart =
          headerRows.length > 0
            ? `table.header(${headerRows.map(renderCells).join(', ')}), `
            : '';
        const bodyPart = bodyRows.map(renderCells).join(', ');
        chunks.push(`#table(columns: ${colCount}, ${headerPart}${bodyPart})`);
      } else if (
        typeof node.type === 'string' &&
        (node.type === 'heading' || /^h[1-6]$/.test(node.type))
      ) {
        const level =
          typeof node.level === 'number' && node.level >= 1 && node.level <= 6
            ? node.level
            : /^h([1-6])$/.test(node.type)
              ? Number(node.type.slice(1))
              : 2;
        const labelSuffix = isValidTypstLabelSlug(node.bookmark)
          ? ` <${node.bookmark}>`
          : '';
        chunks.push(
          `${'='.repeat(level)} ${renderInlineTypst(node.children)}${labelSuffix}`
        );
      } else {
        const body = renderInlineTypst(node.children);
        const wrapped = flow.keepLinesTogether
          ? `#block(breakable: false)[${body}]`
          : body;
        if (isValidTypstLabelSlug(node.bookmark)) {
          chunks.push(
            `#metadata("${escapePageChromeTypstString(node.bookmark)}") <${node.bookmark}>\n${wrapped}`
          );
        } else {
          chunks.push(wrapped);
        }
      }
    }
  }

  const typst = chunks.join('\n\n');
  const chromeDigestSha256 = sha256HexSync(
    canonicalPageChromeJson({
      banner,
      lineNumberDigestSha256: lineNumberSeal.lineNumberDigestSha256,
      typst,
      watermark,
    })
  );

  return {
    chromeDigestSha256,
    index,
    lineNumberSeal,
    sections,
    typst,
  };
}
