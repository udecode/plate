import type { ElementNode } from '../../core';

/** List style identifier such as disc, decimal, todo, or a custom marker name. */
export type ListType = 'decimal' | 'disc' | 'todo' | (string & {});

type ResolvedListLevel = Readonly<{
  label?: string;
  restartAfter?: number;
  start?: number;
  style?: string;
}>;
export type ResolvedListLevels = Readonly<Record<string, ResolvedListLevel>>;
export interface ResolvedListMarker {
  readonly cssStyle: string;
  readonly label: string | undefined;
  readonly ordinal: number | undefined;
  readonly style: string;
  readonly type: 'bulleted' | 'numbered' | 'task';
}

const BULLET_ONLY_LIST_STYLES = new Set(['disc', 'circle', 'square']);
export const NUMBERED_ONLY_LIST_STYLES = new Set([
  'decimal',
  'decimal-leading-zero',
  'lower-alpha',
  'lower-alpha-bracket-end',
  'lower-roman',
  'upper-alpha',
  'upper-alpha-bracket-end',
  'upper-roman',
]);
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

export const isSafeListOrdinal = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v);

export const isPlainListLevels = (v: unknown): v is ResolvedListLevels => {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  for (const [key, rule] of Object.entries(v as Record<string, unknown>)) {
    if (!/^[1-9]\d*$/.test(key)) return false;
    if (typeof rule !== 'object' || rule === null || Array.isArray(rule)) {
      return false;
    }
    const r = rule as Record<string, unknown>;
    if (r.label !== undefined && typeof r.label !== 'string') return false;
    if (
      r.restartAfter !== undefined &&
      (!isSafeListOrdinal(r.restartAfter) || r.restartAfter < 0)
    ) {
      return false;
    }
    if (r.start !== undefined && !isSafeListOrdinal(r.start)) return false;
    if (
      r.style !== undefined &&
      (typeof r.style !== 'string' || r.style.length === 0)
    ) {
      return false;
    }
  }
  return true;
};

export const readListLevelsObj = (
  raw: unknown
): ResolvedListLevels | undefined => {
  if (isPlainListLevels(raw)) return raw;
  if (Array.isArray(raw)) {
    const out: Record<string, ResolvedListLevel> = {};
    for (let i = 0; i < raw.length; i += 1) {
      const entry = raw[i];
      if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
        out[String(i + 1)] = entry as ResolvedListLevel;
      }
    }
    return Object.keys(out).length > 0 ? out : undefined;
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
  if (typeof label !== 'string' || label.length === 0) return false;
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

const formatListOrdinalValue = (
  ordinal: number,
  style: string | undefined = 'decimal'
): string => {
  switch (style) {
    case 'decimal-leading-zero': {
      return ordinal >= 0 && ordinal < 10 ? `0${ordinal}` : String(ordinal);
    }
    case 'lower-alpha':
    case 'lower-alpha-bracket-end': {
      return formatAlphaListOrdinal(ordinal);
    }
    case 'upper-alpha':
    case 'upper-alpha-bracket-end': {
      return formatAlphaListOrdinal(ordinal).toUpperCase();
    }
    case 'lower-roman': {
      return formatRomanListOrdinal(ordinal);
    }
    case 'upper-roman': {
      return formatRomanListOrdinal(ordinal).toUpperCase();
    }
    default: {
      return String(ordinal);
    }
  }
};

const formatCssMarkerString = (label: string): string => {
  const withSpace = /\s$/.test(label) ? label : `${label} `;
  const escaped = withSpace.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
  return `"${escaped}"`;
};

export const normalizeElementListKind = (
  el: ElementNode
): 'bulleted' | 'numbered' | 'task' | undefined => {
  const rawType =
    typeof el.listType === 'string'
      ? el.listType
      : typeof el.listStyleType === 'string'
        ? el.listStyleType
        : undefined;
  if (!rawType && el.type !== 'list') return undefined;
  if (
    rawType === 'task' ||
    rawType === 'todo' ||
    (!rawType && el.checked !== undefined)
  ) {
    return 'task';
  }
  if (
    rawType === 'numbered' ||
    rawType === 'decimal' ||
    rawType === 'decimal-leading-zero' ||
    rawType === 'lower-alpha' ||
    rawType === 'upper-alpha' ||
    rawType === 'lower-roman' ||
    rawType === 'upper-roman'
  ) {
    return 'numbered';
  }
  return 'bulleted';
};

export const resolveExplicitListStyle = (
  el: ElementNode
): string | undefined => {
  if (typeof el.listStyle === 'string' && el.listStyle.length > 0) {
    return el.listStyle;
  }
  if (
    typeof el.listStyleType === 'string' &&
    el.listStyleType.length > 0 &&
    el.listStyleType !== 'bulleted' &&
    el.listStyleType !== 'numbered' &&
    el.listStyleType !== 'task' &&
    el.listStyleType !== 'todo'
  ) {
    return el.listStyleType;
  }
  return undefined;
};

export type DefaultListStyleScheme = Readonly<
  Record<string, readonly string[]>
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

export const buildMarkerFromOrdinal = (
  el: ElementNode,
  kind: 'bulleted' | 'numbered' | 'task',
  ordinal: number | undefined,
  ancestors: ReadonlyMap<
    number,
    { readonly element: ElementNode; readonly ordinal: number }
  >,
  defaultLevelStyles?: DefaultListStyleScheme
): ResolvedListMarker => {
  if (kind === 'task') {
    return {
      cssStyle: 'none',
      label: undefined,
      ordinal: undefined,
      style:
        el.listStyle === 'no-strikethrough'
          ? 'no-strikethrough'
          : 'strikethrough',
      type: 'task',
    };
  }
  const depth =
    typeof el.indent === 'number' && el.indent > 0 ? Math.floor(el.indent) : 1;
  const levels = readListLevelsObj(el.listLevels);
  const levelRule = levels?.[String(depth)];
  const explicitStyle = resolveExplicitListStyle(el);
  const levelStyle = isCompatibleListLevelStyle(kind, levelRule?.style)
    ? levelRule.style
    : undefined;
  const defaultStyle = resolveDefaultListStyle(kind, depth, defaultLevelStyles);
  const style = explicitStyle ?? levelStyle ?? defaultStyle;

  if (kind === 'bulleted') {
    const customLabel =
      explicitStyle === undefined &&
      isCompatibleListLevelLabel('bulleted', levelRule?.label)
        ? levelRule.label
        : undefined;
    return {
      cssStyle:
        customLabel !== undefined ? formatCssMarkerString(customLabel) : style,
      label: customLabel,
      ordinal: undefined,
      style,
      type: 'bulleted',
    };
  }

  if (ordinal === undefined) {
    return {
      cssStyle: 'none',
      label: undefined,
      ordinal: undefined,
      style,
      type: 'numbered',
    };
  }

  const isOutlinePreset =
    explicitStyle === 'decimal-outline' ||
    el.listStyle === 'decimal-outline' ||
    el.listStyleType === 'decimal-outline';
  const effectiveStyle = isOutlinePreset ? 'decimal' : style;
  const template =
    levelRule?.label ??
    (isOutlinePreset && depth >= 2
      ? `${Array.from({ length: depth }, (_, i) => `%${i + 1}`).join('.')}.`
      : undefined);
  const hasCustomTemplate =
    isCompatibleListLevelLabel('numbered', template) &&
    template !== `%${depth}.`;
  const label = hasCustomTemplate
    ? template.replaceAll(/%([1-9]\d*)/g, (_m, rawDepth: string) => {
        const refDepth = Number(rawDepth);
        if (refDepth === depth) {
          return formatListOrdinalValue(ordinal, effectiveStyle);
        }
        const anc = refDepth < depth ? ancestors.get(refDepth) : undefined;
        const refOrdinal = anc?.ordinal ?? levels?.[rawDepth]?.start ?? 1;
        const ancExplicit = anc
          ? resolveExplicitListStyle(anc.element)
          : undefined;
        const rawRefStyle = levels?.[rawDepth]?.style;
        const refLevelStyle = isCompatibleListLevelStyle(
          'numbered',
          rawRefStyle
        )
          ? rawRefStyle
          : undefined;
        const refStyle =
          ancExplicit === 'decimal-outline'
            ? 'decimal'
            : (ancExplicit ??
              refLevelStyle ??
              resolveDefaultListStyle(
                'numbered',
                refDepth,
                defaultLevelStyles
              ));
        return formatListOrdinalValue(refOrdinal, refStyle);
      })
    : undefined;

  return {
    cssStyle:
      label !== undefined ? formatCssMarkerString(label) : effectiveStyle,
    label,
    ordinal,
    style: effectiveStyle,
    type: 'numbered',
  };
};

export const isStruckListElement = (el: ElementNode): boolean => {
  const raw = (el as Readonly<Record<string, unknown>>).authored;
  if (
    Array.isArray(raw) &&
    raw.some(
      (mark) =>
        Boolean(mark) &&
        typeof mark === 'object' &&
        (mark as Readonly<Record<string, unknown>>).kind === 'delete'
    )
  ) {
    return true;
  }
  return false;
};
