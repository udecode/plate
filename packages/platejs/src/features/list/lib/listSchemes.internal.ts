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

export const DEFAULT_LIST_STYLE_SCHEME: ListStyleScheme = Object.freeze({
  bulleted: Object.freeze(['disc'] as readonly ListStyle[]),
  numbered: Object.freeze(['decimal'] as readonly ListStyle[]),
});

const BULLET_ONLY_STYLES = new Set<string>(['disc', 'circle', 'square']);
const NUMBERED_ONLY_STYLES = new Set<string>([
  'decimal',
  'decimal-leading-zero',
  'lower-alpha',
  'lower-alpha-bracket-end',
  'lower-roman',
  'upper-alpha',
  'upper-alpha-bracket-end',
  'upper-roman',
]);
const LEVEL_PLACEHOLDER_RE = /%[1-9]\d*/;

export const isCompatibleLevelStyle = (
  type: ListType,
  style: string | undefined
): style is ListStyle => {
  if (!style) return false;
  if (type === 'numbered') return !BULLET_ONLY_STYLES.has(style);
  if (type === 'bulleted') return !NUMBERED_ONLY_STYLES.has(style);

  return false;
};

export const isCompatibleLevelLabel = (
  type: ListType,
  label: string | undefined
): label is string => {
  if (typeof label !== 'string' || label.length === 0) return false;
  if (type === 'numbered') return LEVEL_PLACEHOLDER_RE.test(label);
  if (type === 'bulleted') return !LEVEL_PLACEHOLDER_RE.test(label);

  return false;
};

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

const formatListOrdinal = (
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

const formatCssListMarker = (label: string): string => {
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

export const resolveDefaultListStyle = (
  type: ListType,
  depth: number,
  scheme?: ListStyleScheme
): ListStyle => {
  if (type === 'task') return 'strikethrough';

  const cycle = type === 'numbered' ? scheme?.numbered : scheme?.bulleted;
  const fallback: ListStyle = type === 'numbered' ? 'decimal' : 'disc';

  if (!cycle || cycle.length === 0) return fallback;

  const index = Math.max(0, depth - 1) % cycle.length;

  return cycle[index] || fallback;
};

const resolveInheritedListStyle = (
  element: Element,
  scheme?: ListStyleScheme
): ListStyle | undefined => {
  if (!isListType(element.listType)) return undefined;
  if (element.listType === 'task') return 'strikethrough';

  const depth = Math.max(1, listItemDepth(element));
  const rawLevelStyle = isListLevels(element.listLevels)
    ? element.listLevels[String(depth)]?.style
    : undefined;
  const levelStyle = isCompatibleLevelStyle(element.listType, rawLevelStyle)
    ? rawLevelStyle
    : undefined;

  return levelStyle ?? resolveDefaultListStyle(element.listType, depth, scheme);
};

export const normalizeListStyle = (
  type: ListType,
  style: ListStyle | undefined,
  inheritedStyle?: ListStyle
) => {
  if (type === 'task') {
    return style === 'no-strikethrough' ? 'no-strikethrough' : undefined;
  }

  const baseline = inheritedStyle ?? (type === 'numbered' ? 'decimal' : 'disc');

  return style === baseline ? undefined : style;
};

export const getElementListStyle = (
  element: Element,
  scheme?: ListStyleScheme
): string | undefined => {
  const style =
    typeof element.listStyle === 'string' && element.listStyle.length > 0
      ? element.listStyle
      : undefined;

  if (!isListType(element.listType)) return style;
  if (element.listType === 'task') return normalizeListStyle('task', style);
  if (!style) return undefined;

  const depth = Math.max(1, listItemDepth(element));
  const levelRule = isListLevels(element.listLevels)
    ? element.listLevels[String(depth)]
    : undefined;

  if (
    element.listType === 'bulleted' &&
    isCompatibleLevelLabel('bulleted', levelRule?.label)
  ) {
    return style;
  }

  return normalizeListStyle(
    element.listType,
    style,
    resolveInheritedListStyle(element, scheme)
  );
};

export const resolveElementListStyle = (
  element: Element,
  scheme?: ListStyleScheme
): ListStyle | undefined => {
  if (!isListType(element.listType)) return undefined;
  if (element.listType === 'task') {
    return element.listStyle === 'no-strikethrough'
      ? 'no-strikethrough'
      : 'strikethrough';
  }

  const explicit =
    typeof element.listStyle === 'string' && element.listStyle.length > 0
      ? element.listStyle
      : undefined;

  if (explicit) return explicit;

  return resolveInheritedListStyle(element, scheme);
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
    const rawLevelStyle = levels?.[rawDepth]?.style;
    const refLevelStyle = isCompatibleLevelStyle('numbered', rawLevelStyle)
      ? rawLevelStyle
      : undefined;
    const refStyle =
      (ancestor?.element
        ? resolveElementListStyle(ancestor.element, scheme)
        : undefined) ??
      refLevelStyle ??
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
      style:
        element.listStyle === 'no-strikethrough'
          ? 'no-strikethrough'
          : 'strikethrough',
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
  const levelStyle = isCompatibleLevelStyle(type, levelRule?.style)
    ? levelRule.style
    : undefined;
  const style =
    explicitStyle ?? levelStyle ?? resolveDefaultListStyle(type, depth, scheme);

  if (type === 'bulleted') {
    const customLabel =
      explicitStyle === undefined &&
      isCompatibleLevelLabel('bulleted', levelRule?.label)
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
    isCompatibleLevelLabel('numbered', template) && template !== `%${depth}.`;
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

/** Rebases pasted `listLevels` keys, `%N` label tokens, and `restartAfter` by `levelOffset`. */
export const rebaseListLevels = (
  levels: ListLevels,
  levelOffset: number
): ListLevels | undefined => {
  const rebased: Record<string, ListLevel> = {};

  for (const [level, rule] of Object.entries(levels)) {
    const landed = Number(level) + levelOffset;

    if (landed < 1) continue;

    let rebasedLabel = rule.label;

    if (typeof rule.label === 'string' && /%[1-9]\d*/.test(rule.label)) {
      let invalidRef = false;

      rebasedLabel = rule.label.replaceAll(
        /%([1-9]\d*)/g,
        (_match, rawRef: string) => {
          const shifted = Number(rawRef) + levelOffset;

          if (shifted < 1) {
            invalidRef = true;

            return '';
          }

          return `%${shifted}`;
        }
      );
      if (invalidRef) rebasedLabel = undefined;
    }

    const {
      label: _oldLabel,
      restartAfter: oldRestartAfter,
      ...restRule
    } = rule;
    const rebasedRestartAfter =
      oldRestartAfter === undefined
        ? undefined
        : oldRestartAfter === 0
          ? 0
          : Math.max(0, oldRestartAfter + levelOffset);

    rebased[landed] = {
      ...restRule,
      ...(rebasedLabel !== undefined ? { label: rebasedLabel } : {}),
      ...(rebasedRestartAfter !== undefined
        ? { restartAfter: rebasedRestartAfter }
        : {}),
    };
  }

  return Object.keys(rebased).length > 0 ? rebased : undefined;
};
