'use client';

import type { Editor } from 'platejs/react';
import * as React from 'react';

const MAX_RECENT_COLORS = 10;
const CHANNEL_EPSILON = 0.004;
const ALPHA_EPSILON = 0.005;
const HEX_COLOR = /^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i;
const NUM = String.raw`[+-]?(?:\d+(?:\.\d+)?|\.\d+)`;
const RGB_COMMA = new RegExp(
  String.raw`^rgba?\(\s*(${NUM})(%?)\s*,\s*(${NUM})(%?)\s*,\s*(${NUM})(%?)(?:\s*,\s*(${NUM})(%?))?\s*\)$`,
  'i'
);
const RGB_SPACE = new RegExp(
  String.raw`^rgba?\(\s*(${NUM})(%?)\s+(${NUM})(%?)\s+(${NUM})(%?)(?:\s*\/\s*(${NUM})(%?))?\s*\)$`,
  'i'
);
const HSL_COMMA = new RegExp(
  String.raw`^hsla?\(\s*(${NUM})(deg|rad|grad|turn)?\s*,\s*(${NUM})%\s*,\s*(${NUM})%(?:\s*,\s*(${NUM})(%?))?\s*\)$`,
  'i'
);
const HSL_SPACE = new RegExp(
  String.raw`^hsla?\(\s*(${NUM})(deg|rad|grad|turn)?\s+(${NUM})%\s+(${NUM})%(?:\s*\/\s*(${NUM})(%?))?\s*\)$`,
  'i'
);

/** sRGB channels and alpha, each from 0 to 1. */
type SrgbColor = Readonly<{
  alpha: number;
  coords: readonly [red: number, green: number, blue: number];
}>;

/** Hue in degrees, the other channels from 0 to 1. */
export type HsvColor = Readonly<{
  alpha: number;
  hue: number;
  saturation: number;
  value: number;
}>;

const clamp = (value: number) => Math.min(1, Math.max(0, value));

function hueToDegrees(raw: number, unit?: string): number {
  const scaled =
    unit === 'rad'
      ? (raw * 180) / Math.PI
      : unit === 'grad'
        ? raw * 0.9
        : unit === 'turn'
          ? raw * 360
          : raw;
  return ((scaled % 360) + 360) % 360;
}

function hslToSrgb(
  hue: number,
  saturation: number,
  lightness: number,
  alpha: number
): SrgbColor {
  const s = clamp(saturation / 100);
  const l = clamp(lightness / 100);
  const chroma = (1 - Math.abs(2 * l - 1)) * s;
  const h = hue / 60;
  const x = chroma * (1 - Math.abs((h % 2) - 1));
  const m = l - chroma / 2;
  let r = 0;
  let g = 0;
  let b = 0;

  if (h < 1) {
    r = chroma;
    g = x;
  } else if (h < 2) {
    r = x;
    g = chroma;
  } else if (h < 3) {
    g = chroma;
    b = x;
  } else if (h < 4) {
    g = x;
    b = chroma;
  } else if (h < 5) {
    r = x;
    b = chroma;
  } else {
    r = chroma;
    b = x;
  }

  return {
    alpha: clamp(alpha),
    coords: [clamp(r + m), clamp(g + m), clamp(b + m)],
  };
}

let paint: CanvasRenderingContext2D | null | undefined;

/** Lets the browser resolve names, `oklch()` and later notations. */
function paintSrgb(color: string): SrgbColor | null {
  if (typeof document === 'undefined') return null;

  paint ??= document
    .createElement('canvas')
    .getContext('2d', { willReadFrequently: true });

  if (!paint) return null;

  // An invalid color leaves `fillStyle` alone, so only a valid one survives
  // both resets with the same result.
  paint.fillStyle = '#000';
  paint.fillStyle = color;
  const resolved = paint.fillStyle;

  paint.fillStyle = '#fff';
  paint.fillStyle = color;
  if (paint.fillStyle !== resolved) return null;

  if (typeof resolved === 'string' && resolved !== color) {
    const direct = parseLiteralSrgb(resolved);
    if (direct) return direct;
  }

  paint.clearRect(0, 0, 1, 1);
  paint.fillRect(0, 0, 1, 1);
  const [red, green, blue, alpha] = paint.getImageData(0, 0, 1, 1).data;

  return {
    alpha: alpha / 255,
    coords: [red / 255, green / 255, blue / 255],
  };
}

function parseLiteralSrgb(color: string): SrgbColor | null {
  if (HEX_COLOR.test(color)) {
    const digits = color.slice(1);
    const size = digits.length < 6 ? 1 : 2;
    const channel = (index: number) =>
      Number.parseInt(
        digits.slice(index * size, (index + 1) * size).repeat(3 - size),
        16
      ) / 255;

    return {
      alpha: digits.length % 4 === 0 ? channel(3) : 1,
      coords: [channel(0), channel(1), channel(2)],
    };
  }

  const rgb = RGB_COMMA.exec(color) ?? RGB_SPACE.exec(color);

  if (rgb) {
    const [, r, rPct, g, gPct, b, bPct, alpha = '1', alphaPct] = rgb;
    // Comma syntax requires matching channel units.
    if (RGB_COMMA.test(color) && (rPct !== gPct || gPct !== bPct)) return null;
    const values = [Number(r), Number(g), Number(b), Number(alpha)];
    if (!values.every(Number.isFinite)) return null;

    return {
      alpha: clamp(values[3] / (alphaPct ? 100 : 1)),
      coords: [
        clamp(values[0] / (rPct ? 100 : 255)),
        clamp(values[1] / (gPct ? 100 : 255)),
        clamp(values[2] / (bPct ? 100 : 255)),
      ],
    };
  }

  const hsl = HSL_COMMA.exec(color) ?? HSL_SPACE.exec(color);

  if (hsl) {
    const [, h, unit, s, l, alpha = '1', alphaPct] = hsl;
    const values = [Number(h), Number(s), Number(l), Number(alpha)];
    if (!values.every(Number.isFinite)) return null;

    return hslToSrgb(
      hueToDegrees(values[0], unit?.toLowerCase()),
      values[1],
      values[2],
      values[3] / (alphaPct ? 100 : 1)
    );
  }

  return null;
}

/** Resolves a CSS color to sRGB, or `null` when it is not a color. */
export function parseSrgb(input: string): SrgbColor | null {
  const color = input.trim();
  if (!color) return null;
  return parseLiteralSrgb(color) ?? paintSrgb(color);
}

export function srgbToHsv({ alpha, coords }: SrgbColor): HsvColor {
  const [red, green, blue] = coords;
  const value = Math.max(red, green, blue);
  const chroma = value - Math.min(red, green, blue);
  let hue = 0;

  if (chroma > 0) {
    if (value === red) hue = (green - blue) / chroma;
    else if (value === green) hue = (blue - red) / chroma + 2;
    else hue = (red - green) / chroma + 4;
  }

  return {
    alpha,
    hue: (hue * 60 + 360) % 360,
    saturation: value === 0 ? 0 : chroma / value,
    value,
  };
}

/** Writes hex when opaque and `rgba()` otherwise, like the color presets. */
export function formatHsv({ alpha, hue, saturation, value }: HsvColor): string {
  const channel = (offset: number) => {
    const position = (offset + hue / 60) % 6;

    return Math.round(
      255 *
        (value -
          value * saturation * Math.max(0, Math.min(position, 4 - position, 1)))
    );
  };
  const channels = [channel(5), channel(3), channel(1)];

  return alpha < 1 - ALPHA_EPSILON
    ? `rgba(${channels.join(', ')}, ${Number(alpha.toFixed(2))})`
    : `#${channels.map((item) => item.toString(16).padStart(2, '0')).join('')}`;
}

/** Whether two CSS colors draw the same sRGB color, whatever their notation. */
export function sameColor(left: string, right: string) {
  const a = parseSrgb(left);
  const b = parseSrgb(right);

  if (!a || !b) return false;

  return (
    Math.abs(a.coords[0] - b.coords[0]) <= CHANNEL_EPSILON &&
    Math.abs(a.coords[1] - b.coords[1]) <= CHANNEL_EPSILON &&
    Math.abs(a.coords[2] - b.coords[2]) <= CHANNEL_EPSILON &&
    Math.abs(a.alpha - b.alpha) <= ALPHA_EPSILON
  );
}

export function hasAlpha(color: string) {
  const parsed = parseSrgb(color);

  return parsed ? parsed.alpha < 1 - ALPHA_EPSILON : false;
}

/** Drops unparseable and repeated colors, keeping the most recent first. */
export function normalizeRecentColors(colors: readonly string[]): string[] {
  const result: string[] = [];

  for (const color of colors) {
    const value = color.trim();

    if (result.length >= MAX_RECENT_COLORS) break;
    if (
      parseSrgb(value) !== null &&
      !result.some((recentColor) => sameColor(recentColor, value))
    ) {
      result.push(value);
    }
  }

  return result;
}

export type RecentEditorColorKind = 'background' | 'text';

type RecentTextColor = Readonly<{
  kind: RecentEditorColorKind;
  label: string;
  value: string;
}>;

type RecentColorStore = {
  entries: readonly RecentTextColor[];
  listeners: Set<() => void>;
};

const EMPTY_RECENT_COLORS: readonly RecentTextColor[] = [];
const recentColorStoresByEditor = new WeakMap<Editor, RecentColorStore>();

function getRecentColorStore(editor: Editor): RecentColorStore {
  let store = recentColorStoresByEditor.get(editor);

  if (!store) {
    store = { entries: EMPTY_RECENT_COLORS, listeners: new Set() };
    recentColorStoresByEditor.set(editor, store);
  }

  return store;
}

/**
 * Records a recently applied text or background color for all color pickers on
 * an editor. Pass the model editor, which every view of a document shares.
 */
export function recordRecentEditorColor(
  editor: Editor,
  entry: Readonly<{
    kind: RecentEditorColorKind;
    label?: string;
    value: string;
  }>
): readonly RecentTextColor[] {
  const value = entry.value.trim();

  if (parseSrgb(value) === null) {
    return (
      recentColorStoresByEditor.get(editor)?.entries ?? EMPTY_RECENT_COLORS
    );
  }

  const store = getRecentColorStore(editor);
  const normalized: RecentTextColor = {
    kind: entry.kind,
    label: entry.label ?? value,
    value,
  };
  const deduped = [
    normalized,
    ...store.entries.filter(
      (item) => !(item.kind === normalized.kind && sameColor(item.value, value))
    ),
  ];
  const counts = { background: 0, text: 0 };
  const next: RecentTextColor[] = [];

  for (const item of deduped) {
    if (counts[item.kind] >= MAX_RECENT_COLORS) continue;
    counts[item.kind] += 1;
    next.push(item);
  }

  store.entries = next;
  for (const listener of store.listeners) {
    listener();
  }

  return next;
}

export function useRecentEditorColors(
  editor: Editor
): readonly RecentTextColor[] {
  const subscribe = React.useCallback(
    (onStoreChange: () => void) => {
      const store = getRecentColorStore(editor);

      store.listeners.add(onStoreChange);

      return () => {
        store.listeners.delete(onStoreChange);
      };
    },
    [editor]
  );

  const getSnapshot = React.useCallback(
    () => recentColorStoresByEditor.get(editor)?.entries ?? EMPTY_RECENT_COLORS,
    [editor]
  );

  return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export type ColorOption = {
  isBrightColor: boolean;
  name: string;
  value: string;
};

/** Named text colors for `TextColorToolbarButton`, readable on light and dark pages. */
export const TEXT_COLORS: readonly ColorOption[] = [
  { isBrightColor: false, name: 'Gray', value: '#787774' },
  { isBrightColor: false, name: 'Brown', value: '#9f6b53' },
  { isBrightColor: false, name: 'Orange', value: '#d9730d' },
  { isBrightColor: false, name: 'Yellow', value: '#cb912f' },
  { isBrightColor: false, name: 'Green', value: '#448361' },
  { isBrightColor: false, name: 'Blue', value: '#337ea9' },
  { isBrightColor: false, name: 'Purple', value: '#9065b0' },
  { isBrightColor: false, name: 'Pink', value: '#c14c8a' },
  { isBrightColor: false, name: 'Red', value: '#d44c47' },
];

/** Translucent background tints for `TextColorToolbarButton`. */
export const BACKGROUND_COLORS: readonly ColorOption[] = [
  { isBrightColor: true, name: 'Gray', value: 'rgba(140, 140, 140, 0.2)' },
  { isBrightColor: true, name: 'Brown', value: 'rgba(159, 107, 83, 0.2)' },
  { isBrightColor: true, name: 'Orange', value: 'rgba(217, 115, 13, 0.2)' },
  { isBrightColor: true, name: 'Yellow', value: 'rgba(223, 171, 1, 0.2)' },
  { isBrightColor: true, name: 'Green', value: 'rgba(68, 131, 97, 0.2)' },
  { isBrightColor: true, name: 'Blue', value: 'rgba(51, 126, 169, 0.2)' },
  { isBrightColor: true, name: 'Purple', value: 'rgba(144, 101, 176, 0.2)' },
  { isBrightColor: true, name: 'Pink', value: 'rgba(193, 76, 138, 0.2)' },
  { isBrightColor: true, name: 'Red', value: 'rgba(212, 76, 71, 0.2)' },
];

/** The same colors by their command name, such as `Blue text`. */
export const NAMED_COLORS: ReadonlyArray<
  Readonly<{ kind: RecentEditorColorKind; label: string; value: string }>
> = [
  ...TEXT_COLORS.map(({ name, value }) => ({
    kind: 'text' as const,
    label: `${name} text`,
    value,
  })),
  ...BACKGROUND_COLORS.map(({ name, value }) => ({
    kind: 'background' as const,
    label: `${name} background`,
    value,
  })),
];
