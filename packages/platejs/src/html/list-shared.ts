import type {
  Descendant,
  Editor,
  EditorHtmlPortApi,
  ElementNode,
} from '../core';

const editorBaseHtmlApis =
  /*#__PURE__*/
  new WeakMap<Editor, EditorHtmlPortApi>();

export const setBaseEditorHtmlApi = (
  editor: Editor,
  api: EditorHtmlPortApi
): void => {
  editorBaseHtmlApis.set(editor, api);
};

export const deleteBaseEditorHtmlApi = (editor: Editor): void => {
  editorBaseHtmlApis.delete(editor);
};

export const getBaseEditorHtmlApi = (
  editor: Editor
): EditorHtmlPortApi | undefined => editorBaseHtmlApis.get(editor);

export type ResolvedListLevel = Readonly<{
  label?: string;
  restartAfter?: number;
  start?: number;
  style?: string;
}>;

export type ResolvedListLevels = Readonly<Record<string, ResolvedListLevel>>;

interface ResolvedHtmlListMarker {
  readonly cssStyle: string;
  readonly ordinal: number | undefined;
  readonly type: 'bulleted' | 'numbered' | 'task';
}

export type ListMarkerReader = (
  nodes: readonly Descendant[],
  node: ElementNode
) => ResolvedHtmlListMarker | undefined;

export type ListHtmlActivator = (
  editor: Editor,
  resolveMarker?: ListMarkerReader
) => (() => void) | undefined;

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

export const num = (v: unknown, fb = 0): number =>
  typeof v === 'number' ? v : fb;

export const resolveIndentOptions = (options: unknown) => {
  const rec =
    options && typeof options === 'object'
      ? (options as Record<string, unknown>)
      : undefined;
  const initialState =
    rec?.initialState && typeof rec.initialState === 'object'
      ? (rec.initialState as Record<string, unknown>)
      : undefined;
  const settings = { ...rec, ...initialState };
  const indentMax =
    typeof settings.indentMax === 'number' &&
    Number.isFinite(settings.indentMax)
      ? Math.max(0, Math.trunc(settings.indentMax))
      : Number.MAX_SAFE_INTEGER;
  const offset =
    typeof settings.offset === 'number' && settings.offset > 0
      ? settings.offset
      : 24;
  const unit = typeof settings.unit === 'string' ? settings.unit : 'px';
  return { indentMax, offset, unit };
};

export const indentTargetTypes = (options: Record<string, unknown>) =>
  Array.isArray(options.targetPlugins)
    ? options.targetPlugins.map((t) => (typeof t === 'string' ? t : t.key))
    : ['paragraph'];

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
