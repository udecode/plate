import type { Element } from '../../../core';
import type { ListStyle, ListType } from './BaseListPlugin';

export const LIST_TYPES = [
  'bulleted',
  'numbered',
  'task',
] as const satisfies readonly ListType[];

/** One level's numbering and marker rules, as Word stores them per list. */
export type ListLevel = Readonly<{
  /** Word-compatible level template (such as `%1.%2.`, `%1)`, `(%1)`) or custom bullet glyph (such as `❖`). */
  label?: string;
  /**
   * The deepest shallower level whose items restart this level: 0 never
   * restarts it, and a missing value restarts it after any shallower item.
   */
  restartAfter?: number;
  /** The number a run at this level opens with when its item sets none. */
  start?: number;
  /** Per-depth marker style (such as `'decimal'`, `'lower-alpha'`, `'circle'`, `'square'`). */
  style?: ListStyle;
}>;

/** Level rules of one list, keyed by 1-based depth, copied onto each of its items. */
export type ListLevels = Readonly<Record<string, ListLevel>>;

/** Default per-depth marker style cycles for bulleted and numbered lists. */
export type ListStyleScheme = Readonly<{
  bulleted?: readonly ListStyle[];
  numbered?: readonly ListStyle[];
}>;

/** Built-in multi-level list preset identifiers. */
export type ListPresetId =
  | 'bulletArrow'
  | 'bulletDash'
  | 'bulletDefault'
  | 'bulletDiamond'
  | 'bulletHollow'
  | 'bulletSquare'
  | 'decimalAlphaRoman'
  | 'decimalOutline'
  | 'parenAlphaRoman'
  | 'romanAlphaDecimal'
  | 'upperAlpha'
  | 'zeroAlphaRoman';

/** Built-in multi-level list preset definition. */
export type ListPreset = Readonly<{
  id: ListPresetId;
  levels: ListLevels;
  preview: readonly [string, string, string];
  type: Exclude<ListType, 'task'>;
}>;

/** Resolved visual marker for a list item. */
export type ListMarker = Readonly<{
  /** CSS `list-style-type` value ready for rendering (CSS keyword or quoted `<string>` marker). */
  cssStyle: string;
  /** Expanded compound or custom marker label (such as `'1.1.'`, `'1)'`, `'❖'`), or `undefined` when standard CSS renders it. */
  label: string | undefined;
  /** Current 1-based ordinal for numbered items (`undefined` for bullets/tasks or uncounted items). */
  ordinal: number | undefined;
  /** Resolved semantic `ListStyle` (`'decimal'`, `'lower-alpha'`, `'disc'`, `'circle'`, `'square'`, ...). */
  style: ListStyle;
  /** List kind (`'bulleted' | 'numbered' | 'task'`). */
  type: ListType;
}>;

export type AncestorValue = Readonly<{
  element?: Element;
  ordinal: number;
}>;

/**
 * Builds a 1-based `ListLevels` map across depths `1..depthCount` (default `9`),
 * either by cycling `levels` or by invoking `levels(depth)` for each depth.
 */
export const createListLevels = (
  levels: readonly ListLevel[] | ((depth: number) => ListLevel),
  { depthCount = 9 }: Readonly<{ depthCount?: number }> = {}
): ListLevels => {
  const result: Record<string, ListLevel> = {};

  for (let depth = 1; depth <= depthCount; depth += 1) {
    const entry =
      typeof levels === 'function'
        ? levels(depth)
        : levels.length > 0
          ? levels[(depth - 1) % levels.length]
          : undefined;

    if (entry && Object.keys(entry).length > 0) {
      result[String(depth)] = entry;
    }
  }

  return result;
};

/** Built-in default per-depth style schemes for `BaseListPlugin` configuration. */
export const LIST_STYLE_SCHEMES = {
  /** Cycles `1. -> a. -> i.` for numbered lists and `• -> ◦ -> ▪` for bulleted lists. */
  classic: {
    bulleted: ['disc', 'circle', 'square'] as readonly ListStyle[],
    numbered: ['decimal', 'lower-alpha', 'lower-roman'] as readonly ListStyle[],
  },
  /** Keeps `'decimal'` and `'disc'` flat across all depths. */
  flat: {
    bulleted: ['disc'] as readonly ListStyle[],
    numbered: ['decimal'] as readonly ListStyle[],
  },
} as const satisfies Readonly<Record<string, ListStyleScheme>>;

const parenCycle = ['decimal', 'lower-alpha', 'lower-roman'] as const;

/** Built-in multi-level presets for numbered and bulleted lists. */
export const LIST_PRESETS = {
  bulletArrow: {
    id: 'bulletArrow',
    levels: createListLevels([
      { label: '▸', style: 'disc' },
      { style: 'circle' },
      { style: 'square' },
    ]),
    preview: ['▸', '◦', '▪'],
    type: 'bulleted',
  },
  bulletDash: {
    id: 'bulletDash',
    levels: createListLevels([
      { label: '–', style: 'disc' },
      { style: 'circle' },
      { style: 'square' },
    ]),
    preview: ['–', '◦', '▪'],
    type: 'bulleted',
  },
  bulletDefault: {
    id: 'bulletDefault',
    levels: createListLevels([
      { style: 'disc' },
      { style: 'circle' },
      { style: 'square' },
    ]),
    preview: ['•', '◦', '▪'],
    type: 'bulleted',
  },
  bulletDiamond: {
    id: 'bulletDiamond',
    levels: createListLevels([
      { label: '❖', style: 'disc' },
      { label: '➢', style: 'circle' },
      { style: 'square' },
    ]),
    preview: ['❖', '➢', '▪'],
    type: 'bulleted',
  },
  bulletHollow: {
    id: 'bulletHollow',
    levels: createListLevels([
      { style: 'circle' },
      { style: 'square' },
      { style: 'disc' },
    ]),
    preview: ['◦', '▪', '•'],
    type: 'bulleted',
  },
  bulletSquare: {
    id: 'bulletSquare',
    levels: createListLevels([
      { style: 'square' },
      { style: 'circle' },
      { style: 'disc' },
    ]),
    preview: ['▪', '◦', '•'],
    type: 'bulleted',
  },
  decimalAlphaRoman: {
    id: 'decimalAlphaRoman',
    levels: createListLevels([
      { style: 'decimal' },
      { style: 'lower-alpha' },
      { style: 'lower-roman' },
    ]),
    preview: ['1.', 'a.', 'i.'],
    type: 'numbered',
  },
  decimalOutline: {
    id: 'decimalOutline',
    levels: createListLevels((depth) => {
      const tokens = Array.from({ length: depth }, (_, i) => `%${i + 1}`).join(
        '.'
      );

      return depth === 1
        ? { style: 'decimal' }
        : { label: `${tokens}.`, style: 'decimal' };
    }),
    preview: ['1.', '1.1.', '1.1.1.'],
    type: 'numbered',
  },
  parenAlphaRoman: {
    id: 'parenAlphaRoman',
    levels: createListLevels((depth) => ({
      label: `%${depth})`,
      style: parenCycle[(depth - 1) % parenCycle.length],
    })),
    preview: ['1)', 'a)', 'i)'],
    type: 'numbered',
  },
  romanAlphaDecimal: {
    id: 'romanAlphaDecimal',
    levels: createListLevels([
      { style: 'upper-roman' },
      { style: 'upper-alpha' },
      { style: 'decimal' },
    ]),
    preview: ['I.', 'A.', '1.'],
    type: 'numbered',
  },
  upperAlpha: {
    id: 'upperAlpha',
    levels: createListLevels([
      { style: 'upper-alpha' },
      { style: 'lower-alpha' },
      { style: 'lower-roman' },
    ]),
    preview: ['A.', 'a.', 'i.'],
    type: 'numbered',
  },
  zeroAlphaRoman: {
    id: 'zeroAlphaRoman',
    levels: createListLevels([
      { style: 'decimal-leading-zero' },
      { style: 'lower-alpha' },
      { style: 'lower-roman' },
    ]),
    preview: ['01.', 'a.', 'i.'],
    type: 'numbered',
  },
} as const satisfies Readonly<Record<ListPresetId, ListPreset>>;

const ROMAN_NUMERALS: ReadonlyArray<readonly [number, string]> = [
  [1000, 'm'],
  [900, 'cm'],
  [500, 'd'],
  [400, 'cd'],
  [100, 'c'],
  [90, 'xc'],
  [50, 'l'],
  [40, 'xl'],
  [10, 'x'],
  [9, 'ix'],
  [5, 'v'],
  [4, 'iv'],
  [1, 'i'],
];

const formatAlphaOrdinal = (ordinal: number): string => {
  if (!Number.isSafeInteger(ordinal) || ordinal <= 0) return String(ordinal);

  let remaining = ordinal;
  let result = '';

  while (remaining > 0) {
    remaining -= 1;
    result = String.fromCodePoint(97 + (remaining % 26)) + result;
    remaining = Math.floor(remaining / 26);
  }

  return result;
};

const formatRomanOrdinal = (ordinal: number): string => {
  if (!Number.isSafeInteger(ordinal) || ordinal <= 0 || ordinal >= 4000) {
    return String(ordinal);
  }

  let remaining = ordinal;
  let result = '';

  for (const [value, numeral] of ROMAN_NUMERALS) {
    while (remaining >= value) {
      result += numeral;
      remaining -= value;
    }
  }

  return result;
};

/** Formats a numeric list ordinal according to its CSS `ListStyle`. */
export const formatListOrdinal = (
  ordinal: number,
  style: ListStyle | undefined = 'decimal'
): string => {
  switch (style) {
    case 'decimal-leading-zero': {
      return ordinal >= 0 && ordinal < 10 ? `0${ordinal}` : String(ordinal);
    }
    case 'lower-alpha':
    case 'lower-alpha-bracket-end': {
      return formatAlphaOrdinal(ordinal);
    }
    case 'upper-alpha':
    case 'upper-alpha-bracket-end': {
      return formatAlphaOrdinal(ordinal).toUpperCase();
    }
    case 'lower-roman': {
      return formatRomanOrdinal(ordinal);
    }
    case 'upper-roman': {
      return formatRomanOrdinal(ordinal).toUpperCase();
    }
    default: {
      return String(ordinal);
    }
  }
};

export const formatCssListMarker = (label: string): string => {
  const withSpace = /\s$/.test(label) ? label : `${label} `;
  const escaped = withSpace.replaceAll('\\', '\\\\').replaceAll('"', '\\"');

  return `"${escaped}"`;
};

export const isListOrdinal = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value);

const isListLevel = (value: unknown): value is ListLevel => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }

  const { label, restartAfter, start, style, ...rest } = value as Record<
    string,
    unknown
  >;

  return (
    Object.keys(rest).length === 0 &&
    (label === undefined || typeof label === 'string') &&
    (restartAfter === undefined ||
      (isListOrdinal(restartAfter) && restartAfter >= 0)) &&
    (start === undefined || isListOrdinal(start)) &&
    (style === undefined || (typeof style === 'string' && style.length > 0))
  );
};

export const isListLevels = (value: unknown): value is ListLevels =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  Object.entries(value).every(
    ([level, rule]) => /^[1-9]\d*$/.test(level) && isListLevel(rule)
  );

export const isListType = (value: unknown): value is ListType =>
  LIST_TYPES.some((type) => type === value);

export const isListItem = (node: Element) => isListType(node.listType);

export const listItemDepth = (node: Element) =>
  typeof node.indent === 'number' ? node.indent : 1;

export const listDepth = (node: Element) =>
  isListItem(node) ? listItemDepth(node) : Number(node.indent ?? 0);

export const normalizeListStyle = (
  type: ListType,
  style: ListStyle | undefined
) =>
  (type === 'bulleted' && style === 'disc') ||
  (type === 'numbered' && style === 'decimal') ||
  type === 'task'
    ? undefined
    : style;

export const getElementListStyle = (element: Element): string | undefined => {
  const style =
    typeof element.listStyle === 'string' ? element.listStyle : undefined;

  return isListType(element.listType)
    ? normalizeListStyle(element.listType, style)
    : style;
};

export const resolveDefaultListStyle = (
  type: ListType,
  depth: number,
  scheme?: ListStyleScheme
): ListStyle => {
  if (type === 'task') return 'none';

  const cycle = type === 'numbered' ? scheme?.numbered : scheme?.bulleted;
  const fallback: ListStyle = type === 'numbered' ? 'decimal' : 'disc';

  if (!cycle || cycle.length === 0) return fallback;

  const index = Math.max(0, depth - 1) % cycle.length;

  return cycle[index] || fallback;
};

export const resolveElementListStyle = (
  element: Element,
  scheme?: ListStyleScheme
): ListStyle | undefined => {
  if (!isListType(element.listType)) return undefined;
  if (element.listType === 'task') return 'none';

  const depth = Math.max(1, listItemDepth(element));
  const explicit =
    typeof element.listStyle === 'string' && element.listStyle.length > 0
      ? element.listStyle
      : undefined;

  if (explicit) return explicit;

  const levelStyle = isListLevels(element.listLevels)
    ? element.listLevels[String(depth)]?.style
    : undefined;

  return levelStyle ?? resolveDefaultListStyle(element.listType, depth, scheme);
};

const expandListLabel = (
  template: string,
  {
    ancestors,
    depth,
    levels,
    ordinal,
    scheme,
    style,
  }: Readonly<{
    ancestors?: ReadonlyMap<number, AncestorValue>;
    depth: number;
    levels: ListLevels | undefined;
    ordinal: number;
    scheme?: ListStyleScheme;
    style: ListStyle;
  }>
): string =>
  template.replaceAll(/%([1-9]\d*)/g, (_match, rawDepth: string) => {
    const refDepth = Number(rawDepth);

    if (refDepth === depth) return formatListOrdinal(ordinal, style);

    const ancestor = ancestors?.get(refDepth);
    const refOrdinal = ancestor?.ordinal ?? levels?.[rawDepth]?.start ?? 1;
    const refStyle =
      (ancestor?.element
        ? resolveElementListStyle(ancestor.element, scheme)
        : undefined) ??
      levels?.[rawDepth]?.style ??
      resolveDefaultListStyle('numbered', refDepth, scheme);

    return formatListOrdinal(refOrdinal, refStyle);
  });

export const buildListMarker = (
  element: Element,
  ordinal: number | undefined,
  ancestors: ReadonlyMap<number, AncestorValue> | undefined,
  scheme?: ListStyleScheme
): ListMarker | undefined => {
  if (!isListType(element.listType)) return undefined;

  const type = element.listType;

  if (type === 'task') {
    return {
      cssStyle: 'none',
      label: undefined,
      ordinal: undefined,
      style: 'none',
      type,
    };
  }

  const depth = Math.max(1, listItemDepth(element));
  const levels = isListLevels(element.listLevels)
    ? element.listLevels
    : undefined;
  const levelRule = levels?.[String(depth)];
  const explicitStyle =
    typeof element.listStyle === 'string' && element.listStyle.length > 0
      ? element.listStyle
      : undefined;
  const style =
    explicitStyle ??
    levelRule?.style ??
    resolveDefaultListStyle(type, depth, scheme);

  if (type === 'bulleted') {
    const customLabel =
      explicitStyle === undefined &&
      typeof levelRule?.label === 'string' &&
      levelRule.label.length > 0
        ? levelRule.label
        : undefined;

    return {
      cssStyle:
        customLabel !== undefined ? formatCssListMarker(customLabel) : style,
      label: customLabel,
      ordinal: undefined,
      style,
      type,
    };
  }

  if (ordinal === undefined) {
    return {
      cssStyle: 'none',
      label: undefined,
      ordinal: undefined,
      style,
      type,
    };
  }

  const template = levelRule?.label;
  const hasCustomTemplate =
    typeof template === 'string' &&
    template.length > 0 &&
    template !== `%${depth}.`;
  const label = hasCustomTemplate
    ? expandListLabel(template, {
        ancestors,
        depth,
        levels,
        ordinal,
        scheme,
        style,
      })
    : undefined;

  return {
    cssStyle: label !== undefined ? formatCssListMarker(label) : style,
    label,
    ordinal,
    style,
    type,
  };
};
