import {
  type Editor,
  type EditorDocumentValue,
  definePlugin,
  defineRecordSet,
  property,
  recordDelete,
  recordGet,
  recordPatch,
  recordSet,
  schemaContribution,
  valueGet,
  hasPlugin,
} from 'platejs';
import {
  DECK_THEMES,
  type DeckStageSize,
  type DeckThemeName,
  type DeckThemeTokens,
  isDeckThemeName,
  resolveDeckTheme,
} from 'platejs/labs/deck';

export const DECK_DESIGN_RECORD_SET = 'deckDesign';
export const DECK_DESIGN_RECORD_ID = 'deck';

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export type DeckAspectRatio = '1:1' | '16:9' | '4:5' | '9:16';

export type DeckAccentStyle = 'color' | 'pill' | 'underline';

export type DeckPhotoTextStyle = 'box' | 'outline' | 'plain' | 'shadow';

export type DeckAspectRatioPreset = Readonly<{
  description: string;
  height: number;
  id: DeckAspectRatio;
  label: string;
  width: number;
}>;

export const DECK_ASPECT_RATIO_NAMES: readonly DeckAspectRatio[] = [
  '16:9',
  '4:5',
  '1:1',
  '9:16',
];

export const DECK_ASPECT_RATIOS: Readonly<
  Record<DeckAspectRatio, DeckAspectRatioPreset>
> = {
  '1:1': {
    description: 'Square carousel',
    height: 1080,
    id: '1:1',
    label: '1:1',
    width: 1080,
  },
  '16:9': {
    description: 'Widescreen deck',
    height: 720,
    id: '16:9',
    label: '16:9',
    width: 1280,
  },
  '4:5': {
    description: 'Social carousel',
    height: 1350,
    id: '4:5',
    label: '4:5',
    width: 1080,
  },
  '9:16': {
    description: 'Vertical story',
    height: 1920,
    id: '9:16',
    label: '9:16',
    width: 1080,
  },
};

export const DECK_ACCENT_STYLES: readonly DeckAccentStyle[] = [
  'color',
  'pill',
  'underline',
];

export const DECK_PHOTO_TEXT_STYLES: readonly DeckPhotoTextStyle[] = [
  'plain',
  'shadow',
  'outline',
  'box',
];

export type DeckReadabilityIssue = Readonly<{
  code: string;
  fix?: string;
  level: 'error' | 'warning';
  message: string;
  slideIndex?: number;
}>;

export type DeckSafeZone = Readonly<{
  heightPct: number;
  id: string;
  label: string;
  leftPct: number;
  topPct: number;
  widthPct: number;
}>;

export type DeckBrandKitProposal = Readonly<{
  accent?: string;
  bg?: string;
  bodyFont?: string;
  displayFont?: string;
  logoUrl?: string;
  source?: string;
  text?: string;
  theme?: DeckThemeName;
  warnings?: readonly string[];
}>;

export function isDeckAspectRatio(value: unknown): value is DeckAspectRatio {
  return (
    value === '16:9' || value === '4:5' || value === '1:1' || value === '9:16'
  );
}

export function isDeckAccentStyle(value: unknown): value is DeckAccentStyle {
  return value === 'color' || value === 'pill' || value === 'underline';
}

export function isDeckPhotoTextStyle(
  value: unknown
): value is DeckPhotoTextStyle {
  return (
    value === 'plain' ||
    value === 'shadow' ||
    value === 'outline' ||
    value === 'box'
  );
}

export function resolveDeckStageSize(
  aspectRatio?: DeckAspectRatio
): DeckStageSize {
  const preset = DECK_ASPECT_RATIOS[aspectRatio ?? '16:9'];

  return { height: preset.height, width: preset.width };
}

export type DeckDesignRecord = Readonly<{
  accent?: string;
  accentStyle?: DeckAccentStyle;
  aspectRatio?: DeckAspectRatio;
  autoFit?: boolean;
  bg?: string;
  bodyFont?: string;
  bodySizePx?: number;
  displayFont?: string;
  heroSizePx?: number;
  photoTextStyle?: DeckPhotoTextStyle;
  radiusPx?: number;
  text?: string;
  theme?: DeckThemeName;
}>;

export type DeckDesignShufflePreset = Readonly<{
  accent: string;
  bg: string;
  bodyFont: string;
  displayFont: string;
  id: string;
  label: string;
  radiusPx: number;
  text: string;
  theme: DeckThemeName;
}>;

export type DeckFontPreset = Readonly<{
  googleFamily?: string;
  label: string;
  value: string;
}>;

export const DECK_FONT_PRESETS: readonly DeckFontPreset[] = [
  {
    label: 'System Sans',
    value:
      'Inter, ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  },
  {
    googleFamily: 'Plus Jakarta Sans:wght@400;600;700;800',
    label: 'Plus Jakarta Sans',
    value: '"Plus Jakarta Sans", ui-sans-serif, system-ui, sans-serif',
  },
  {
    googleFamily: 'Space Grotesk:wght@400;600;700',
    label: 'Space Grotesk',
    value: '"Space Grotesk", ui-sans-serif, system-ui, sans-serif',
  },
  {
    label: 'Georgia Serif',
    value: 'Georgia, Cambria, "Times New Roman", serif',
  },
  {
    googleFamily: 'Newsreader:ital,wght@0,400;0,600;0,700;1,400',
    label: 'Newsreader',
    value: '"Newsreader", Georgia, serif',
  },
  {
    googleFamily: 'Playfair Display:wght@600;700;800',
    label: 'Playfair Display',
    value: '"Playfair Display", Georgia, serif',
  },
  {
    googleFamily: 'IBM Plex Mono:wght@400;600;700',
    label: 'IBM Plex Mono',
    value: '"IBM Plex Mono", ui-monospace, SFMono-Regular, monospace',
  },
];

export const DECK_DESIGN_SHUFFLE_PRESETS: readonly DeckDesignShufflePreset[] = [
  {
    accent: DECK_THEMES.minimal.accent,
    bg: DECK_THEMES.minimal.background,
    bodyFont: DECK_THEMES.minimal.fontFamily,
    displayFont: DECK_THEMES.minimal.headingFontFamily,
    id: 'minimal',
    label: 'Minimal',
    radiusPx: DECK_THEMES.minimal.radiusPx ?? 14,
    text: DECK_THEMES.minimal.foreground,
    theme: 'minimal',
  },
  {
    accent: DECK_THEMES.editorial.accent,
    bg: DECK_THEMES.editorial.background,
    bodyFont: DECK_THEMES.editorial.fontFamily,
    displayFont: DECK_THEMES.editorial.headingFontFamily,
    id: 'editorial',
    label: 'Editorial',
    radiusPx: DECK_THEMES.editorial.radiusPx ?? 10,
    text: DECK_THEMES.editorial.foreground,
    theme: 'editorial',
  },
  {
    accent: DECK_THEMES.swiss.accent,
    bg: DECK_THEMES.swiss.background,
    bodyFont: DECK_THEMES.swiss.fontFamily,
    displayFont: DECK_THEMES.swiss.headingFontFamily,
    id: 'swiss',
    label: 'Swiss',
    radiusPx: DECK_THEMES.swiss.radiusPx ?? 4,
    text: DECK_THEMES.swiss.foreground,
    theme: 'swiss',
  },
  {
    accent: DECK_THEMES.dark.accent,
    bg: DECK_THEMES.dark.background,
    bodyFont: DECK_THEMES.dark.fontFamily,
    displayFont: DECK_THEMES.dark.headingFontFamily,
    id: 'dark',
    label: 'Dark',
    radiusPx: DECK_THEMES.dark.radiusPx ?? 14,
    text: DECK_THEMES.dark.foreground,
    theme: 'dark',
  },
  {
    accent: '#e04f33',
    bg: '#fbf8f2',
    bodyFont: '"Plus Jakarta Sans", ui-sans-serif, system-ui, sans-serif',
    displayFont: '"Plus Jakarta Sans", ui-sans-serif, system-ui, sans-serif',
    id: 'warm-paper',
    label: 'Warm Paper',
    radiusPx: 14,
    text: '#1c1917',
    theme: 'editorial',
  },
  {
    accent: '#38bdf8',
    bg: '#0a1628',
    bodyFont: '"Space Grotesk", ui-sans-serif, system-ui, sans-serif',
    displayFont: '"Space Grotesk", ui-sans-serif, system-ui, sans-serif',
    id: 'blueprint',
    label: 'Blueprint',
    radiusPx: 8,
    text: '#f1f5f9',
    theme: 'dark',
  },
  {
    accent: '#15803d',
    bg: '#f4f7f2',
    bodyFont: 'Inter, ui-sans-serif, system-ui, sans-serif',
    displayFont: '"Newsreader", Georgia, serif',
    id: 'forest',
    label: 'Forest Ink',
    radiusPx: 12,
    text: '#14261c',
    theme: 'editorial',
  },
  {
    accent: '#e11d48',
    bg: '#fff7f8',
    bodyFont: 'Inter, ui-sans-serif, system-ui, sans-serif',
    displayFont: '"Playfair Display", Georgia, serif',
    id: 'rose-studio',
    label: 'Rose Studio',
    radiusPx: 16,
    text: '#1f1218',
    theme: 'editorial',
  },
];

/**
 * CRDT-synced, undoable document record set for persisted Deck design tokens.
 * Keeps slide styling out of canonical document blocks while syncing across
 * collaborative sessions and driving DeckWorkbench, DeckPresenter, DeckEmbed,
 * and printDeck from one source of truth.
 */
export const deckDesignRecordSet = defineRecordSet(DECK_DESIGN_RECORD_SET, {
  fields: {
    accent: property.string(),
    accentStyle: property.enum(['color', 'pill', 'underline'] as const),
    aspectRatio: property.enum(['16:9', '4:5', '1:1', '9:16'] as const),
    autoFit: property.boolean(),
    bg: property.string(),
    bodyFont: property.string(),
    bodySizePx: property.number(),
    displayFont: property.string(),
    heroSizePx: property.number(),
    photoTextStyle: property.enum([
      'plain',
      'shadow',
      'outline',
      'box',
    ] as const),
    radiusPx: property.number(),
    text: property.string(),
    theme: property.enum(['minimal', 'editorial', 'swiss', 'dark'] as const),
  },
  mutable: true,
  scope: 'document',
  unknownFields: 'reject',
});

/** Installs persisted `deckDesign` CRDT records on a Plate editor. */
export const DeckDesignPlugin = definePlugin({
  key: 'deckDesign',
  build() {
    return [
      schemaContribution(
        {
          records: {
            [DECK_DESIGN_RECORD_SET]: deckDesignRecordSet,
          },
        },
        'deckDesign'
      ),
    ];
  },
});

function clampInt(
  value: unknown,
  min: number,
  max: number
): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;

  return Math.max(min, Math.min(max, Math.round(value)));
}

function sanitizeHexColor(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();

  return HEX_COLOR_RE.test(trimmed) ? trimmed : undefined;
}

function sanitizeFont(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();

  if (!trimmed || trimmed.length > 160 || /[;{}<>]/.test(trimmed)) {
    return undefined;
  }

  return trimmed;
}

export function sanitizeDeckDesignRecord(raw: unknown): DeckDesignRecord {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return {};
  }

  const record = raw as Record<string, unknown>;
  const accent = sanitizeHexColor(record.accent);
  const accentStyle = isDeckAccentStyle(record.accentStyle)
    ? record.accentStyle
    : undefined;
  const aspectRatio = isDeckAspectRatio(record.aspectRatio)
    ? record.aspectRatio
    : undefined;
  const autoFit =
    typeof record.autoFit === 'boolean' ? record.autoFit : undefined;
  const bg = sanitizeHexColor(record.bg);
  const bodyFont = sanitizeFont(record.bodyFont);
  const bodySizePx = clampInt(record.bodySizePx, 14, 48);
  const displayFont = sanitizeFont(record.displayFont);
  const heroSizePx = clampInt(record.heroSizePx, 36, 120);
  const photoTextStyle = isDeckPhotoTextStyle(record.photoTextStyle)
    ? record.photoTextStyle
    : undefined;
  const radiusPx = clampInt(record.radiusPx, 0, 32);
  const text = sanitizeHexColor(record.text);
  const theme = isDeckThemeName(record.theme) ? record.theme : undefined;

  return {
    ...(accent ? { accent } : {}),
    ...(accentStyle ? { accentStyle } : {}),
    ...(aspectRatio ? { aspectRatio } : {}),
    ...(autoFit === undefined ? {} : { autoFit }),
    ...(bg ? { bg } : {}),
    ...(bodyFont ? { bodyFont } : {}),
    ...(bodySizePx === undefined ? {} : { bodySizePx }),
    ...(displayFont ? { displayFont } : {}),
    ...(heroSizePx === undefined ? {} : { heroSizePx }),
    ...(photoTextStyle ? { photoTextStyle } : {}),
    ...(radiusPx === undefined ? {} : { radiusPx }),
    ...(text ? { text } : {}),
    ...(theme ? { theme } : {}),
  };
}

/** Compare two `DeckDesignRecord` values structurally. */
export function sameDeckDesignRecord(
  left: DeckDesignRecord | undefined,
  right: DeckDesignRecord | undefined
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;

  return (
    left.accent === right.accent &&
    left.accentStyle === right.accentStyle &&
    left.aspectRatio === right.aspectRatio &&
    left.autoFit === right.autoFit &&
    left.bg === right.bg &&
    left.bodyFont === right.bodyFont &&
    left.bodySizePx === right.bodySizePx &&
    left.displayFont === right.displayFont &&
    left.heroSizePx === right.heroSizePx &&
    left.photoTextStyle === right.photoTextStyle &&
    left.radiusPx === right.radiusPx &&
    left.text === right.text &&
    left.theme === right.theme
  );
}

/** Read persisted `deckDesign` overrides directly from an editor without reading full children. */
export function readDeckDesignFromEditor(
  editor: Editor
): DeckDesignRecord | undefined {
  if (!hasPlugin(editor, DeckDesignPlugin)) {
    return readDeckDesignRecord(valueGet(editor));
  }

  const raw = recordGet(editor, deckDesignRecordSet, DECK_DESIGN_RECORD_ID);

  if (raw === undefined) return undefined;

  const clean = sanitizeDeckDesignRecord(raw);

  return Object.keys(clean).length > 0 ? clean : undefined;
}

/** Read persisted `deckDesign` overrides from a document value. */
export function readDeckDesignRecord(
  value: EditorDocumentValue | undefined
): DeckDesignRecord | undefined {
  const bag = value?.records?.[DECK_DESIGN_RECORD_SET];

  if (typeof bag !== 'object' || bag === null || Array.isArray(bag)) {
    return undefined;
  }

  const raw = Reflect.get(bag, DECK_DESIGN_RECORD_ID);

  if (raw === undefined) return undefined;

  const clean = sanitizeDeckDesignRecord(raw);

  return Object.keys(clean).length > 0 ? clean : undefined;
}

function isDarkHex(hex: string): boolean {
  return getRelativeLuminance(hex) < 0.179;
}

function parseHexRgb(hex: string): readonly [number, number, number] {
  const clean = hex.trim().replace(/^#/, '');

  if (clean.length === 3) {
    return [
      Number.parseInt((clean[0] ?? '0').repeat(2), 16),
      Number.parseInt((clean[1] ?? '0').repeat(2), 16),
      Number.parseInt((clean[2] ?? '0').repeat(2), 16),
    ];
  }

  return [
    Number.parseInt(clean.slice(0, 2) || '00', 16),
    Number.parseInt(clean.slice(2, 4) || '00', 16),
    Number.parseInt(clean.slice(4, 6) || '00', 16),
  ];
}

function mixHex(hexA: string, hexB: string, weightB: number): string {
  const [rA, gA, bA] = parseHexRgb(hexA);
  const [rB, gB, bB] = parseHexRgb(hexB);
  const t = Math.max(0, Math.min(1, weightB));
  const mix = (a: number, b: number) =>
    Math.round(a + (b - a) * t)
      .toString(16)
      .padStart(2, '0');

  return `#${mix(rA, rB)}${mix(gA, gB)}${mix(bA, bB)}`;
}

/** WCAG 2.1 relative luminance (`0` black to `1` white) for a hex color. */
export function getRelativeLuminance(hex: string): number {
  const [r, g, b] = parseHexRgb(hex).map((channel) => {
    const srgb = channel / 255;

    return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  });

  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2.1 contrast ratio (`1` to `21`) between two hex colors. */
export function getContrastRatio(hexA: string, hexB: string): number {
  const lumA = getRelativeLuminance(hexA);
  const lumB = getRelativeLuminance(hexB);
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);

  return (lighter + 0.05) / (darker + 0.05);
}

/** Choose `#111111` or `#ffffff` with higher WCAG contrast on `bgHex`. */
export function getReadableForeground(bgHex: string): '#111111' | '#ffffff' {
  return getContrastRatio('#111111', bgHex) >=
    getContrastRatio('#ffffff', bgHex)
    ? '#111111'
    : '#ffffff';
}

/**
 * Audit Deck palette contrast against WCAG AA thresholds (`>= 4.5:1` for text
 * and `>= 3:1` for accents). Returns actionable issues for the Design panel
 * and Slide Agent drawer.
 */
export function checkDeckDesignContrast(
  tokens: DeckThemeTokens,
  accentStyle: DeckAccentStyle = 'color'
): readonly DeckReadabilityIssue[] {
  const issues: DeckReadabilityIssue[] = [];
  const textRatio = getContrastRatio(tokens.foreground, tokens.background);

  if (textRatio < 3) {
    issues.push({
      code: 'text-contrast',
      fix: `Switch text to ${getReadableForeground(tokens.background)} for readable contrast.`,
      level: 'error',
      message: `Text contrast is ${textRatio.toFixed(1)}:1 (minimum 4.5:1 for readable slides).`,
    });
  } else if (textRatio < 4.5) {
    issues.push({
      code: 'text-contrast',
      fix: `Increase text/background contrast to at least 4.5:1 (suggested text: ${getReadableForeground(tokens.background)}).`,
      level: 'warning',
      message: `Text contrast is ${textRatio.toFixed(1)}:1 (below 4.5:1 WCAG AA).`,
    });
  }

  if (accentStyle !== 'pill') {
    const accentRatio = getContrastRatio(tokens.accent, tokens.background);

    if (accentRatio < 3) {
      issues.push({
        code: 'accent-contrast',
        fix: 'Use Pill accent style or pick a higher-contrast accent color.',
        level: 'warning',
        message: `Accent contrast is ${accentRatio.toFixed(1)}:1 (recommended >= 3.0:1).`,
      });
    }
  }

  return issues;
}

/**
 * Safe-zone overlay rectangles (in percentage coordinates of the slide stage)
 * covering platform chrome on social carousels and title-safe margins on 16:9.
 */
export function getDeckSafeZones(
  aspectRatio: DeckAspectRatio = '16:9'
): readonly DeckSafeZone[] {
  if (aspectRatio === '16:9') {
    return [
      {
        heightPct: 5,
        id: 'top-safe',
        label: 'Top title safe',
        leftPct: 0,
        topPct: 0,
        widthPct: 100,
      },
      {
        heightPct: 6,
        id: 'bottom-safe',
        label: 'Presenter HUD / captions',
        leftPct: 0,
        topPct: 94,
        widthPct: 100,
      },
    ];
  }

  const { height: h, width: w } = DECK_ASPECT_RATIOS[aspectRatio];
  const screenH = Math.round((w * 16) / 9);
  const offset = Math.round((screenH - h) / 2);
  const clipZone = (
    id: string,
    label: string,
    x0: number,
    y0Screen: number,
    x1: number,
    y1Screen: number
  ): DeckSafeZone | null => {
    const y0 = Math.max(0, y0Screen - offset);
    const y1 = Math.min(h, y1Screen - offset);

    if (y1 <= y0) return null;

    return {
      heightPct: ((y1 - y0) / h) * 100,
      id,
      label,
      leftPct: (x0 / w) * 100,
      topPct: (y0 / h) * 100,
      widthPct: ((x1 - x0) / w) * 100,
    };
  };

  return [
    clipZone('top-tabs', 'Top platform tabs', 0, 0, w, screenH * 0.085),
    clipZone(
      'right-actions',
      'Right action rail',
      w * 0.87,
      screenH * 0.42,
      w,
      screenH * 0.9
    ),
    clipZone(
      'bottom-caption',
      'Bottom caption & controls',
      0,
      screenH * 0.8,
      w,
      screenH
    ),
  ].filter((zone): zone is DeckSafeZone => zone !== null);
}

/**
 * 16-angle hard shadow ring that outlines display text outside the glyph
 * boundary without eroding thin strokes (unlike `-webkit-text-stroke`).
 */
export function buildDeckOutlineTextShadow(fontSizePx = 44): string {
  const radius = Math.max(2, Math.round(fontSizePx * 0.05));
  const rings: string[] = [];

  for (let i = 0; i < 16; i += 1) {
    const angle = (i / 16) * Math.PI * 2;

    rings.push(
      `${(Math.cos(angle) * radius).toFixed(1)}px ${(Math.sin(angle) * radius).toFixed(1)}px 0 #000000`
    );
  }

  return rings.join(', ');
}

/**
 * Sample the photo pixels behind an overlaid text region in a browser Canvas 2D
 * context and flag low brightness contrast (`< 2.6:1`) or high visual busyness
 * (`stdev > 72`). Returns `null` when outline/box text styles provide their own
 * contrast or when cross-origin tainting blocks pixel reads.
 */
export function analyzePhotoRegionReadability(
  image: HTMLImageElement,
  region: Readonly<{ height: number; width: number; x: number; y: number }>,
  scrimOpacity = 0,
  photoTextStyle: DeckPhotoTextStyle = 'plain',
  slideIndex?: number
): DeckReadabilityIssue | null {
  if (
    typeof document === 'undefined' ||
    photoTextStyle === 'outline' ||
    photoTextStyle === 'box' ||
    !image.complete ||
    image.naturalWidth <= 0 ||
    image.naturalHeight <= 0 ||
    region.width < 8 ||
    region.height < 8
  ) {
    return null;
  }

  try {
    const sampleW = Math.min(128, Math.max(8, Math.round(region.width)));
    const sampleH = Math.min(128, Math.max(8, Math.round(region.height)));
    const canvas = document.createElement('canvas');

    canvas.width = sampleW;
    canvas.height = sampleH;

    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    if (!ctx) return null;

    ctx.drawImage(
      image,
      Math.max(0, region.x),
      Math.max(0, region.y),
      Math.max(1, region.width),
      Math.max(1, region.height),
      0,
      0,
      sampleW,
      sampleH
    );

    const { data } = ctx.getImageData(0, 0, sampleW, sampleH);
    const count = data.length / 4;

    if (count <= 0) return null;

    let sum = 0;
    let sumSq = 0;

    for (let i = 0; i < data.length; i += 4) {
      const grey =
        0.2126 * (data[i] ?? 0) +
        0.7152 * (data[i + 1] ?? 0) +
        0.0722 * (data[i + 2] ?? 0);

      sum += grey;
      sumSq += grey * grey;
    }

    const mean = sum / count;
    const variance = Math.max(0, sumSq / count - mean * mean);
    const stdev = Math.sqrt(variance);
    const keep = 1 - Math.max(0, Math.min(0.95, scrimOpacity));
    const effectiveGrey = Math.max(0, Math.min(255, Math.round(mean * keep)));
    const hex = `#${effectiveGrey.toString(16).padStart(2, '0').repeat(3)}`;
    const ratio = 1.05 / (getRelativeLuminance(hex) + 0.05);

    if (ratio < 2.6) {
      return {
        code: 'photo-contrast',
        fix: 'Switch Photo text to Outline or Box, or darken the background.',
        level: 'warning',
        message: `Photo behind text is bright (${ratio.toFixed(1)}:1 contrast).`,
        slideIndex,
      };
    }

    if (stdev * keep > 72) {
      return {
        code: 'busy-photo',
        fix: 'Switch Photo text to Outline or Box for cleaner legibility over detail.',
        level: 'warning',
        message:
          'Photo behind text is visually busy; letters may blur into detail.',
        slideIndex,
      };
    }

    return null;
  } catch {
    return null;
  }
}

function rgbToSaturation(r: number, g: number, b: number): number {
  const max = Math.max(r, g, b) / 255;
  const min = Math.min(r, g, b) / 255;

  if (max === 0 || max === min) return 0;

  return (max - min) / max;
}

function normalizeCssColorToHex(raw: string): string | null {
  const trimmed = raw.trim().toLowerCase();

  if (/^#[0-9a-f]{6}$/.test(trimmed)) return trimmed;
  if (/^#[0-9a-f]{3}$/.test(trimmed)) {
    return `#${trimmed[1]}${trimmed[1]}${trimmed[2]}${trimmed[2]}${trimmed[3]}${trimmed[3]}`;
  }

  const rgbMatch =
    /^rgba?\(\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})/.exec(
      trimmed
    );

  if (!rgbMatch) return null;

  const clampByte = (v: string) =>
    Math.max(0, Math.min(255, Number.parseInt(v, 10)))
      .toString(16)
      .padStart(2, '0');

  return `#${clampByte(rgbMatch[1] ?? '0')}${clampByte(rgbMatch[2] ?? '0')}${clampByte(rgbMatch[3] ?? '0')}`;
}

/**
 * Parse CSS custom properties (`--brand`, `--primary`, `--accent`, `--bg`,
 * `--background`) and hex/rgb tokens locally with zero network calls.
 */
export function extractDeckBrandKitFromCss(
  cssText: string
): DeckBrandKitProposal | null {
  const scores = new Map<string, number>();
  const addScore = (hex: string | null, weight: number) => {
    if (!hex) return;
    scores.set(hex, (scores.get(hex) ?? 0) + weight);
  };

  for (const match of cssText.matchAll(
    /--([a-z0-9_-]+)\s*:\s*(#[0-9a-f]{3,6}|rgba?\([^)]+\))/gi
  )) {
    const varName = (match[1] ?? '').toLowerCase();
    const hex = normalizeCssColorToHex(match[2] ?? '');
    const isBrandVar = /(?:brand|primary|accent|main|theme)/i.test(varName);

    addScore(hex, isBrandVar ? 25 : 4);
  }

  for (const match of cssText.matchAll(
    /(#[0-9a-f]{6}|#[0-9a-f]{3}|rgba?\(\s*\d{1,3}\s*[,\s]\s*\d{1,3}\s*[,\s]\s*\d{1,3}[^)]*\))/gi
  )) {
    addScore(normalizeCssColorToHex(match[1] ?? ''), 1);
  }

  if (scores.size === 0) return null;

  const ranked = [...scores.entries()].sort((a, b) => b[1] - a[1]);
  let accent: string | undefined;
  let darkNeutral: string | undefined;
  let lightNeutral: string | undefined;

  for (const [hex] of ranked) {
    const [r, g, b] = parseHexRgb(hex);
    const sat = rgbToSaturation(r, g, b);
    const lum = getRelativeLuminance(hex);

    if (!accent && sat > 0.35 && lum > 0.03 && lum < 0.85) {
      accent = hex;
    } else if (!darkNeutral && sat < 0.14 && lum < 0.08) {
      darkNeutral = hex;
    } else if (!lightNeutral && sat < 0.14 && lum > 0.82) {
      lightNeutral = hex;
    }
  }

  const bg = lightNeutral ?? darkNeutral;
  const text = bg ? getReadableForeground(bg) : undefined;
  const warnings: string[] = [];

  if (accent && bg && getContrastRatio(accent, bg) < 3) {
    warnings.push(
      `Accent ${accent} has low contrast against ${bg}; consider Pill accent style.`
    );
  }

  const fontMatch = /font-family\s*:\s*([^;}{]+)/i.exec(cssText);
  const rawFont = fontMatch?.[1]?.toLowerCase() ?? '';
  const theme: DeckThemeName =
    /serif|playfair|newsreader|georgia|instrument/.test(rawFont)
      ? 'editorial'
      : bg && isDarkHex(bg)
        ? 'dark'
        : 'minimal';

  return {
    ...(accent ? { accent } : {}),
    ...(bg ? { bg } : {}),
    source: 'css',
    ...(text ? { text } : {}),
    theme,
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

/**
 * Apply a `DeckBrandKitProposal` to the editor with WCAG contrast protection.
 * When `preservePhotoContrast` is `true`, only the accent color is updated so
 * photo-backed slides keep readable white-on-photo text.
 */
export function applyDeckBrandKit(
  editor: Editor,
  kit: DeckBrandKitProposal,
  options?: Readonly<{ preservePhotoContrast?: boolean }>
): DeckDesignRecord {
  const bg = sanitizeHexColor(kit.bg);
  const rawText = sanitizeHexColor(kit.text);
  const safeText =
    bg && (!rawText || getContrastRatio(rawText, bg) < 4.5)
      ? getReadableForeground(bg)
      : rawText;
  const accent = sanitizeHexColor(kit.accent);

  const patch: DeckDesignRecord = options?.preservePhotoContrast
    ? {
        ...(accent ? { accent } : {}),
      }
    : {
        ...(accent ? { accent } : {}),
        ...(bg ? { bg } : {}),
        ...(kit.bodyFont ? { bodyFont: kit.bodyFont } : {}),
        ...(kit.displayFont ? { displayFont: kit.displayFont } : {}),
        ...(safeText ? { text: safeText } : {}),
        ...(kit.theme ? { theme: kit.theme } : {}),
      };

  applyDeckDesignUpdate(editor, patch);

  return sanitizeDeckDesignRecord(patch);
}

/**
 * Resolve effective `DeckThemeTokens` directly from a persisted
 * `DeckDesignRecord` without re-reading the full document.
 */
export function resolveDeckDesignTokensFromRecord(
  stored: DeckDesignRecord | undefined,
  fallbackTheme: DeckThemeName | DeckThemeTokens = 'minimal',
  overrideRecord?: DeckDesignRecord
): DeckThemeTokens {
  const merged: DeckDesignRecord = {
    ...stored,
    ...overrideRecord,
  };
  const base = merged.theme
    ? DECK_THEMES[merged.theme]
    : resolveDeckTheme(fallbackTheme);
  const background = merged.bg ?? base.background;
  const foreground = merged.text ?? base.foreground;
  const dark = isDarkHex(background);

  return {
    ...base,
    accent: merged.accent ?? base.accent,
    background,
    bodySizePx: merged.bodySizePx ?? base.bodySizePx,
    border: merged.bg
      ? mixHex(background, foreground, dark ? 0.18 : 0.14)
      : base.border,
    codeBackground: merged.bg
      ? mixHex(background, foreground, dark ? 0.09 : 0.05)
      : base.codeBackground,
    fontFamily: merged.bodyFont ?? base.fontFamily,
    foreground,
    headingFontFamily: merged.displayFont ?? base.headingFontFamily,
    heroSizePx: merged.heroSizePx ?? base.heroSizePx,
    muted: merged.bg
      ? mixHex(background, foreground, dark ? 0.09 : 0.04)
      : base.muted,
    mutedForeground:
      merged.text || merged.bg
        ? mixHex(foreground, background, 0.38)
        : base.mutedForeground,
    radiusPx: merged.radiusPx ?? base.radiusPx,
    surface: merged.bg
      ? dark
        ? mixHex(background, '#ffffff', 0.05)
        : mixHex(background, '#ffffff', 0.65)
      : base.surface,
  };
}

/**
 * Resolve effective `DeckThemeTokens` by merging persisted `deckDesign`
 * document records over the base theme (or explicit fallback).
 */
export function resolveDeckDesignTokens(
  value: EditorDocumentValue | undefined,
  fallbackTheme: DeckThemeName | DeckThemeTokens = 'minimal',
  overrideRecord?: DeckDesignRecord
): DeckThemeTokens {
  return resolveDeckDesignTokensFromRecord(
    readDeckDesignRecord(value),
    fallbackTheme,
    overrideRecord
  );
}

/**
 * Persist a partial `DeckDesignRecord` update on the editor as one undoable
 * CRDT record batch. Returns `false` when `DeckDesignPlugin` is not installed.
 */
export function applyDeckDesignUpdate(
  editor: Editor,
  patch: DeckDesignRecord
): boolean {
  if (!hasPlugin(editor, DeckDesignPlugin)) return false;

  const cleanPatch = sanitizeDeckDesignRecord(patch);

  if (Object.keys(cleanPatch).length === 0) return false;

  const existing = readDeckDesignRecord(valueGet(editor));
  const nextRecord: DeckDesignRecord = { ...existing, ...cleanPatch };

  editor.update((tx) => {
    tx.history.newBatch();
    if (existing) {
      recordPatch(tx, deckDesignRecordSet, DECK_DESIGN_RECORD_ID, {
        set: cleanPatch,
      });
    } else {
      recordSet(tx, deckDesignRecordSet, DECK_DESIGN_RECORD_ID, nextRecord);
    }
  });

  return true;
}

/** Reset persisted `deckDesign` overrides back to default minimal tokens. */
export function resetDeckDesign(editor: Editor): boolean {
  if (!hasPlugin(editor, DeckDesignPlugin)) return false;

  const existing = readDeckDesignRecord(valueGet(editor));

  if (!existing) return true;

  editor.update((tx) => {
    tx.history.newBatch();
    recordDelete(tx, deckDesignRecordSet, DECK_DESIGN_RECORD_ID);
  });

  return true;
}

/**
 * Switch to a base theme preset in one undo step. Drops color and font
 * overrides (so the preset palette actually shows) but keeps type sizes.
 */
export function applyDeckThemePreset(
  editor: Editor,
  theme: DeckThemeName
): DeckDesignRecord {
  const existing = readDeckDesignRecord(valueGet(editor));
  const nextRecord: DeckDesignRecord = {
    ...(existing?.accentStyle ? { accentStyle: existing.accentStyle } : {}),
    ...(existing?.aspectRatio ? { aspectRatio: existing.aspectRatio } : {}),
    ...(existing?.autoFit === undefined ? {} : { autoFit: existing.autoFit }),
    ...(existing?.bodySizePx === undefined
      ? {}
      : { bodySizePx: existing.bodySizePx }),
    ...(existing?.heroSizePx === undefined
      ? {}
      : { heroSizePx: existing.heroSizePx }),
    ...(existing?.photoTextStyle
      ? { photoTextStyle: existing.photoTextStyle }
      : {}),
    theme,
  };

  if (!hasPlugin(editor, DeckDesignPlugin)) return nextRecord;

  editor.update((tx) => {
    tx.history.newBatch();
    if (existing) {
      recordDelete(tx, deckDesignRecordSet, DECK_DESIGN_RECORD_ID);
    }
    recordSet(tx, deckDesignRecordSet, DECK_DESIGN_RECORD_ID, nextRecord);
  });

  return nextRecord;
}

/**
 * Apply one of the curated `DECK_DESIGN_SHUFFLE_PRESETS` directly while
 * preserving aspect ratio, auto-fit, and accent/photo-text choices.
 */
export function applyDeckDesignPreset(
  editor: Editor,
  preset: DeckDesignShufflePreset
): DeckDesignRecord {
  const nextRecord: DeckDesignRecord = {
    accent: preset.accent,
    bg: preset.bg,
    bodyFont: preset.bodyFont,
    displayFont: preset.displayFont,
    radiusPx: preset.radiusPx,
    text: preset.text,
    theme: preset.theme,
  };

  applyDeckDesignUpdate(editor, nextRecord);

  return nextRecord;
}

/**
 * Cycle to the next curated high-contrast `DeckDesignShufflePreset` and
 * persist it when `DeckDesignPlugin` is installed.
 */
export function shuffleDeckDesign(
  editor: Editor,
  current?: DeckDesignRecord
): DeckDesignRecord {
  const active = current ?? readDeckDesignRecord(valueGet(editor));
  const currentIndex = DECK_DESIGN_SHUFFLE_PRESETS.findIndex(
    (preset) =>
      preset.bg.toLowerCase() === active?.bg?.toLowerCase() &&
      preset.accent.toLowerCase() === active?.accent?.toLowerCase()
  );
  const nextPreset =
    DECK_DESIGN_SHUFFLE_PRESETS[
      (currentIndex + 1) % DECK_DESIGN_SHUFFLE_PRESETS.length
    ];

  return applyDeckDesignPreset(editor, nextPreset);
}

const LOADED_GOOGLE_FONTS = new Set<string>();

/**
 * Load a Google Font stylesheet on demand in the browser with zero API key.
 * Safe to call repeatedly or in SSR/test environments.
 */
export function loadDeckGoogleFont(fontFamily: string): void {
  if (typeof document === 'undefined' || !document.head) return;

  const preset = DECK_FONT_PRESETS.find(
    (item) => item.value === fontFamily && item.googleFamily
  );
  const familySpec = preset?.googleFamily;

  if (!familySpec || LOADED_GOOGLE_FONTS.has(familySpec)) return;

  LOADED_GOOGLE_FONTS.add(familySpec);

  const linkId = `deck-gfont-${familySpec.replaceAll(/[^a-zA-Z0-9]+/g, '-').toLowerCase()}`;

  if (document.getElementById(linkId)) return;

  const link = document.createElement('link');

  link.id = linkId;
  link.rel = 'stylesheet';
  link.href = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(familySpec).replaceAll('%3A', ':').replaceAll('%3B', ';').replaceAll('%40', '@')}&display=swap`;
  document.head.append(link);
}
