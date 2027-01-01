import type { ElementNode } from '../../core';
import { isPlainObj, isString } from '../../core/plugin-utils';
import {
  isPlainListLevels,
  isSafeListOrdinal,
  num,
  NUMBERED_ONLY_LIST_STYLES,
  type ResolvedListLevel,
  type ResolvedListLevels,
} from '../../html/engine/list';

export { isPlainListLevels, isSafeListOrdinal, type ResolvedListLevels };

/** Semantic list kind stored on list item blocks. */
export type ListType = 'bulleted' | 'numbered' | 'task';

/** CSS list marker style or task strikethrough mode. */
export type ListStyle =
  | 'circle'
  | 'decimal'
  | 'decimal-leading-zero'
  | 'disc'
  | 'lower-alpha'
  | 'lower-roman'
  | 'no-strikethrough'
  | 'square'
  | 'strikethrough'
  | 'upper-alpha'
  | 'upper-roman'
  | (string & {});

/** Editor-wide default bullet and number styles per nesting depth. */
export type ListStyleScheme = Readonly<
  Partial<Record<'bulleted' | 'numbered', readonly ListStyle[]>>
>;

/** Resolved display marker returned by `ListPlugin.read.marker`. */
export interface ListMarker {
  readonly cssStyle: string;
  readonly label: string | undefined;
  readonly ordinal: number | undefined;
  readonly style: ListStyle;
  readonly type: ListType;
}

const BULLET_ONLY_LIST_STYLES =
  /*#__PURE__*/
  new Set(['disc', 'circle', 'square']);
const LIST_LEVEL_PLACEHOLDER_RE = /%[1-9]\d*/;
const LIST_ROMAN_NUMERALS: ReadonlyArray<readonly [number, string]> = [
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

export const readListLevelsObj = (
  raw: unknown
): ResolvedListLevels | undefined => {
  if (isPlainListLevels(raw)) return raw;
  if (Array.isArray(raw)) {
    const levels = [...raw.entries()].filter(([, level]) => isPlainObj(level));
    if (!levels.length) return undefined;
    return Object.fromEntries(levels.map(([i, level]) => [i + 1, level]));
  }
  return undefined;
};

export const isCompatibleListLevelStyle = (
  type: 'bulleted' | 'numbered' | 'task',
  style: string | undefined
): style is string => {
  if (!style) return false;
  if (type === 'numbered') return !BULLET_ONLY_LIST_STYLES.has(style);
  if (type === 'bulleted') return !NUMBERED_ONLY_LIST_STYLES.has(style);
  return false;
};

export const isCompatibleListLevelLabel = (
  type: 'bulleted' | 'numbered' | 'task',
  label: string | undefined
): label is string => {
  if (!label || !isString(label)) return false;
  if (type === 'numbered') return LIST_LEVEL_PLACEHOLDER_RE.test(label);
  if (type === 'bulleted') return !LIST_LEVEL_PLACEHOLDER_RE.test(label);
  return false;
};

const formatAlphaListOrdinal = (ordinal: number): string => {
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

const formatRomanListOrdinal = (ordinal: number): string => {
  if (!Number.isSafeInteger(ordinal) || ordinal <= 0 || ordinal >= 4000) {
    return String(ordinal);
  }
  let remaining = ordinal;
  let result = '';
  for (const [value, numeral] of LIST_ROMAN_NUMERALS) {
    while (remaining >= value) {
      result += numeral;
      remaining -= value;
    }
  }
  return result;
};

const formatListOrdinalValue = (ordinal: number, style: string): string => {
  const [, letters, alpha] =
    /^(lower|upper)-(?:(alpha)(?:-bracket-end)?|roman)$/.exec(style) ?? [];
  if (!letters) {
    return style === 'decimal-leading-zero' && ordinal >= 0 && ordinal < 10
      ? `0${ordinal}`
      : String(ordinal);
  }
  const text = (alpha ? formatAlphaListOrdinal : formatRomanListOrdinal)(
    ordinal
  );
  return letters === 'upper' ? text.toUpperCase() : text;
};

const formatCssMarkerString = (label: string): string => {
  const withSpace = /\s$/.test(label) ? label : `${label} `;
  const escaped = withSpace.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
  return `"${escaped}"`;
};

const NUMBERED_KIND_RE =
  /^(?:numbered|decimal(?:-leading-zero)?|(?:lower|upper)-(?:alpha|roman))$/;
const textOr = (...values: readonly unknown[]): string | undefined =>
  values.find(isString);

export const normalizeElementListKind = (
  el: ElementNode
): 'bulleted' | 'numbered' | 'task' | undefined => {
  const type = textOr(el.listType, el.listStyleType);
  if (!type) {
    if (el.type !== 'list') return undefined;
    return el.checked === undefined ? 'bulleted' : 'task';
  }
  if (type === 'task' || type === 'todo') return 'task';
  return NUMBERED_KIND_RE.test(type) ? 'numbered' : 'bulleted';
};

export const resolveExplicitListStyle = (
  el: ElementNode
): string | undefined => {
  const type = textOr(el.listStyleType);
  const isKind = !type || /^(?:bulleted|numbered|task|todo)$/.test(type);
  return textOr(el.listStyle || undefined, isKind ? undefined : type);
};

export type DefaultListStyleScheme = Readonly<
  Partial<Record<string, readonly string[]>>
>;

export const resolveDefaultListStyle = (
  kind: 'bulleted' | 'numbered' | 'task',
  depth: number,
  defaultLevelStyles?: DefaultListStyleScheme
): string => {
  const styles = defaultLevelStyles?.[kind];
  if (styles && styles.length > 0) {
    return styles[(Math.max(1, depth) - 1) % styles.length];
  }
  return kind === 'numbered' ? 'decimal' : 'disc';
};

const markerOf = (
  type: ListType,
  style: ListStyle,
  label?: string,
  ordinal?: number,
  cssStyle = label === undefined ? style : formatCssMarkerString(label)
): ListMarker => ({ cssStyle, label, ordinal, style, type });

/** The style that holds at a depth: the one of the block, of its level, or the default. */
const styleAt = (
  kind: 'bulleted' | 'numbered',
  depth: number,
  explicit: string | undefined,
  level: ResolvedListLevel | undefined,
  scheme: DefaultListStyleScheme | undefined
): string =>
  explicit ??
  (isCompatibleListLevelStyle(kind, level?.style)
    ? level.style
    : resolveDefaultListStyle(kind, depth, scheme));

export const buildMarkerFromOrdinal = (
  el: ElementNode,
  kind: ListType,
  ordinal: number | undefined,
  ancestors: ReadonlyMap<
    number,
    { readonly element: ElementNode; readonly ordinal: number }
  >,
  scheme?: DefaultListStyleScheme
): ListMarker => {
  const none = (style: ListStyle) =>
    markerOf(kind, style, undefined, undefined, 'none');
  if (kind === 'task') {
    return none(
      el.listStyle === 'no-strikethrough' ? 'no-strikethrough' : 'strikethrough'
    );
  }
  const depth = Math.floor(Math.max(num(el.indent), 0)) || 1;
  const levels = readListLevelsObj(el.listLevels);
  const level = levels?.[depth];
  const explicit = resolveExplicitListStyle(el);
  const style = styleAt(kind, depth, explicit, level, scheme);

  if (kind === 'bulleted') {
    return markerOf(
      kind,
      style,
      explicit === undefined && isCompatibleListLevelLabel(kind, level?.label)
        ? level.label
        : undefined
    );
  }
  if (ordinal === undefined) return none(style);

  const isOutline = [explicit, el.listStyle, el.listStyleType].includes(
    'decimal-outline'
  );
  const shown = isOutline ? 'decimal' : style;
  const template =
    level?.label ??
    (isOutline && depth > 1
      ? `${Array.from({ length: depth }, (_, i) => `%${i + 1}`).join('.')}.`
      : undefined);
  const label =
    isCompatibleListLevelLabel(kind, template) && template !== `%${depth}.`
      ? template.replaceAll(/%([1-9]\d*)/g, (_, digits: string) => {
          const at = Number(digits);
          if (at === depth) return formatListOrdinalValue(ordinal, shown);
          const above = at < depth ? ancestors.get(at) : undefined;
          const ref = styleAt(
            kind,
            at,
            above && resolveExplicitListStyle(above.element),
            levels?.[digits],
            scheme
          );
          return formatListOrdinalValue(
            above?.ordinal ?? levels?.[digits]?.start ?? 1,
            ref
          );
        })
      : undefined;
  return markerOf(kind, shown, label, ordinal);
};

export const isStruckListElement = ({
  authored,
}: Readonly<Record<string, unknown>>): boolean =>
  Array.isArray(authored) && authored.some((mark) => mark?.kind === 'delete');
