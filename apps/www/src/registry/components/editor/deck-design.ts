import {
  type Editor,
  type EditorDocumentValue,
  definePlugin,
  defineRecordSet,
  property,
} from 'platejs';

import {
  DECK_THEMES,
  type DeckThemeName,
  type DeckThemeTokens,
  isDeckThemeName,
  resolveDeckTheme,
} from '@/registry/components/editor/deck-projection';

export const DECK_DESIGN_RECORD_SET = 'deckDesign';
export const DECK_DESIGN_RECORD_ID = 'deck';

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export type DeckDesignRecord = Readonly<{
  accent?: string;
  bg?: string;
  bodyFont?: string;
  bodySizePx?: number;
  displayFont?: string;
  heroSizePx?: number;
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
    bg: property.string(),
    bodyFont: property.string(),
    bodySizePx: property.number(),
    displayFont: property.string(),
    heroSizePx: property.number(),
    radiusPx: property.number(),
    text: property.string(),
    theme: property.enum(['minimal', 'editorial', 'swiss', 'dark'] as const),
  },
  mutable: true,
  scope: 'document',
  unknownFields: 'reject',
});

/** Installs persisted `deckDesign` CRDT records on a Plate editor. */
export const DeckDesignPlugin = definePlugin('deckDesign', {
  schema: {
    records: {
      [DECK_DESIGN_RECORD_SET]: deckDesignRecordSet,
    },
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
  const bg = sanitizeHexColor(record.bg);
  const bodyFont = sanitizeFont(record.bodyFont);
  const bodySizePx = clampInt(record.bodySizePx, 14, 48);
  const displayFont = sanitizeFont(record.displayFont);
  const heroSizePx = clampInt(record.heroSizePx, 36, 120);
  const radiusPx = clampInt(record.radiusPx, 0, 32);
  const text = sanitizeHexColor(record.text);
  const theme = isDeckThemeName(record.theme) ? record.theme : undefined;

  return {
    ...(accent ? { accent } : {}),
    ...(bg ? { bg } : {}),
    ...(bodyFont ? { bodyFont } : {}),
    ...(bodySizePx === undefined ? {} : { bodySizePx }),
    ...(displayFont ? { displayFont } : {}),
    ...(heroSizePx === undefined ? {} : { heroSizePx }),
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
    left.bg === right.bg &&
    left.bodyFont === right.bodyFont &&
    left.bodySizePx === right.bodySizePx &&
    left.displayFont === right.displayFont &&
    left.heroSizePx === right.heroSizePx &&
    left.radiusPx === right.radiusPx &&
    left.text === right.text &&
    left.theme === right.theme
  );
}

/** Read persisted `deckDesign` overrides directly from an editor without reading full children. */
export function readDeckDesignFromEditor(
  editor: Editor
): DeckDesignRecord | undefined {
  if (!editor.plugin(DeckDesignPlugin).installed) {
    return readDeckDesignRecord(editor.read.value());
  }

  const raw = editor.read.records.get(
    deckDesignRecordSet,
    DECK_DESIGN_RECORD_ID
  );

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
  const value = hex.replace('#', '');
  const r = Number.parseInt(value.slice(0, 2), 16);
  const g = Number.parseInt(value.slice(2, 4), 16);
  const b = Number.parseInt(value.slice(4, 6), 16);

  return (r * 299 + g * 587 + b * 114) / 1000 < 128;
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
    border: merged.bg ? (dark ? '#262626' : '#e5e7eb') : base.border,
    codeBackground: merged.bg
      ? dark
        ? '#171717'
        : '#f4f4f5'
      : base.codeBackground,
    fontFamily: merged.bodyFont ?? base.fontFamily,
    foreground,
    headingFontFamily: merged.displayFont ?? base.headingFontFamily,
    heroSizePx: merged.heroSizePx ?? base.heroSizePx,
    muted: merged.bg ? (dark ? '#1c1c1e' : '#f4f4f5') : base.muted,
    mutedForeground: merged.text
      ? dark
        ? '#a3a3a3'
        : '#52525b'
      : base.mutedForeground,
    radiusPx: merged.radiusPx ?? base.radiusPx,
    surface: merged.bg ? (dark ? '#141414' : '#f8fafc') : base.surface,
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
  if (!editor.plugin(DeckDesignPlugin).installed) return false;

  const cleanPatch = sanitizeDeckDesignRecord(patch);

  if (Object.keys(cleanPatch).length === 0) return false;

  const existing = readDeckDesignRecord(editor.read.value());
  const nextRecord: DeckDesignRecord = { ...existing, ...cleanPatch };

  editor.update((tx) => {
    tx.history.newBatch();
    if (existing) {
      tx.records.patch(deckDesignRecordSet, DECK_DESIGN_RECORD_ID, {
        set: cleanPatch,
      });
    } else {
      tx.records.put(deckDesignRecordSet, DECK_DESIGN_RECORD_ID, nextRecord);
    }
  });

  return true;
}

/** Reset persisted `deckDesign` overrides back to default minimal tokens. */
export function resetDeckDesign(editor: Editor): boolean {
  if (!editor.plugin(DeckDesignPlugin).installed) return false;

  const existing = readDeckDesignRecord(editor.read.value());

  if (!existing) return true;

  editor.update((tx) => {
    tx.history.newBatch();
    tx.records.drop(deckDesignRecordSet, DECK_DESIGN_RECORD_ID);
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
  const existing = readDeckDesignRecord(editor.read.value());
  const nextRecord: DeckDesignRecord = {
    ...(existing?.bodySizePx === undefined
      ? {}
      : { bodySizePx: existing.bodySizePx }),
    ...(existing?.heroSizePx === undefined
      ? {}
      : { heroSizePx: existing.heroSizePx }),
    theme,
  };

  if (!editor.plugin(DeckDesignPlugin).installed) return nextRecord;

  editor.update((tx) => {
    tx.history.newBatch();
    if (existing) {
      tx.records.drop(deckDesignRecordSet, DECK_DESIGN_RECORD_ID);
    }
    tx.records.put(deckDesignRecordSet, DECK_DESIGN_RECORD_ID, nextRecord);
  });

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
  const active = current ?? readDeckDesignRecord(editor.read.value());
  const currentIndex = DECK_DESIGN_SHUFFLE_PRESETS.findIndex(
    (preset) =>
      preset.bg.toLowerCase() === active?.bg?.toLowerCase() &&
      preset.accent.toLowerCase() === active?.accent?.toLowerCase()
  );
  const nextPreset =
    DECK_DESIGN_SHUFFLE_PRESETS[
      (currentIndex + 1) % DECK_DESIGN_SHUFFLE_PRESETS.length
    ];
  const nextRecord: DeckDesignRecord = {
    accent: nextPreset.accent,
    bg: nextPreset.bg,
    bodyFont: nextPreset.bodyFont,
    displayFont: nextPreset.displayFont,
    radiusPx: nextPreset.radiusPx,
    text: nextPreset.text,
    theme: nextPreset.theme,
  };

  applyDeckDesignUpdate(editor, nextRecord);

  return nextRecord;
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
