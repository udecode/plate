import type { Descendant, Editor, ElementNode } from '../core';

export type ResolvedListLevel = Readonly<{
  label?: string;
  restartAfter?: number;
  start?: number;
  style?: string;
}>;
export type ResolvedListLevels = Readonly<Record<string, ResolvedListLevel>>;
export type ListMarkerReader = (
  nodes: readonly Descendant[],
  node: ElementNode
) =>
  | Readonly<{
      cssStyle: string;
      ordinal: number | undefined;
      type: 'bulleted' | 'numbered' | 'task';
    }>
  | undefined;
export type ListHtmlActivator = (
  editor: Editor,
  resolveMarker?: ListMarkerReader
) => (() => void) | undefined;

const markers =
  /*#__PURE__*/
  new WeakMap<Editor, ListMarkerReader>();
export const setListMarkerReader = (e: Editor, r?: ListMarkerReader) => {
  if (r) markers.set(e, r);
  else markers.delete(e);
};
export const getListMarkerReader = (e: Editor) => markers.get(e);

export const listKind = (
  el: ElementNode
): 'bulleted' | 'numbered' | 'task' | null => {
  const lt = el.listType;
  if (lt === 'bulleted' || lt === 'numbered' || lt === 'task') return lt;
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

export const NUMBERED_ONLY_LIST_STYLES =
  /*#__PURE__*/
  new Set([
    'decimal',
    'decimal-leading-zero',
    'lower-alpha',
    'lower-alpha-bracket-end',
    'lower-roman',
    'upper-alpha',
    'upper-alpha-bracket-end',
    'upper-roman',
  ]);

export const num = (v: unknown, fb = 0) => (typeof v === 'number' ? v : fb);

export const resolveIndentOptions = (options: unknown) => {
  const rec =
    options && typeof options === 'object'
      ? (options as Record<string, unknown>)
      : undefined;
  const init =
    rec?.initialState && typeof rec.initialState === 'object'
      ? (rec.initialState as Record<string, unknown>)
      : undefined;
  const s = { ...rec, ...init };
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

export const isSafeListOrdinal = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v);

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
