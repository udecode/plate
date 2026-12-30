import type { ElementNode, NodeJSON as Descendant } from '../../core';
import { words } from '../../core/render-values';

export type ResolvedListLevel = Readonly<{
  label?: string;
  restartAfter?: number;
  start?: number;
  style?: string;
}>;
export type ResolvedListLevels = Readonly<Record<string, ResolvedListLevel>>;
export type ListMarker = Readonly<{
  cssStyle: string;
  ordinal: number | undefined;
  type: 'bulleted' | 'numbered' | 'task';
}>;
export type ListMarkerReader = (
  nodes: readonly Descendant[],
  node: ElementNode
) => ListMarker | undefined;

export const LIST_MARKER = 'html.list-marker';

/*#__PURE__*/
export const NUMBERED_ONLY_LIST_STYLES = words(
  'decimal decimal-leading-zero lower-alpha lower-alpha-bracket-end lower-roman upper-alpha upper-alpha-bracket-end upper-roman'
);

export const num = (v: unknown, fb = 0) => (typeof v === 'number' ? v : fb);
export const isSafeListOrdinal = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v);

export const listKind = (
  el: ElementNode
): 'bulleted' | 'numbered' | 'task' | null => {
  if (
    el.listType === 'bulleted' ||
    el.listType === 'numbered' ||
    el.listType === 'task'
  ) {
    return el.listType;
  }
  if (typeof el.listStyleType === 'string' && el.listStyleType) {
    const t = el.listStyleType.toLowerCase();
    return t === 'todo' || t === 'task'
      ? 'task'
      : /^(?:disc|circle|square|bulleted)$/.test(t)
        ? 'bulleted'
        : 'numbered';
  }
  return null;
};

export const resolveIndentOptions = (options: unknown) => {
  const rec =
    options && typeof options === 'object'
      ? (options as Record<string, unknown>)
      : undefined;
  const s = {
    ...rec,
    ...(rec?.initialState && typeof rec.initialState === 'object'
      ? (rec.initialState as Record<string, unknown>)
      : undefined),
  };
  return {
    indentMax:
      typeof s.indentMax === 'number' && Number.isFinite(s.indentMax)
        ? Math.max(0, Math.trunc(s.indentMax))
        : Number.MAX_SAFE_INTEGER,
    offset: typeof s.offset === 'number' && s.offset > 0 ? s.offset : 24,
    unit: typeof s.unit === 'string' ? s.unit : 'px',
  };
};

export const indentTargetTypes = (options: Record<string, unknown>) =>
  Array.isArray(options.targetPlugins)
    ? options.targetPlugins.map((t) => (typeof t === 'string' ? t : t.key))
    : ['paragraph'];

export const isPlainListLevels = (v: unknown): v is ResolvedListLevels =>
  Boolean(v && typeof v === 'object' && !Array.isArray(v)) &&
  Object.entries(v as Record<string, unknown>).every(([k, r]) => {
    if (
      !/^[1-9]\d*$/.test(k) ||
      !r ||
      typeof r !== 'object' ||
      Array.isArray(r)
    ) {
      return false;
    }
    const o = r as Record<string, unknown>;
    return (
      (o.label === undefined || typeof o.label === 'string') &&
      (o.restartAfter === undefined ||
        (isSafeListOrdinal(o.restartAfter) && o.restartAfter >= 0)) &&
      (o.start === undefined || isSafeListOrdinal(o.start)) &&
      (o.style === undefined ||
        (typeof o.style === 'string' && o.style.length > 0))
    );
  });
