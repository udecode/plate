import {
  cloneValue,
  decorationFacet,
  type Descendant,
  type DocumentValue,
  type Editor,
  facet,
  MAIN_ROOT_KEY,
  type Path,
  type Range,
  type RootKey,
  type SchemaIdentityConfig,
} from '../../core';
import { createView } from '../../core/scope';
import { rootEditor } from '../../core/scope-root';

export type Value = readonly Descendant[];
export type EditorDocumentValue<V extends Value = Value> = DocumentValue & {
  readonly children: V;
};
export type EditorDocumentRecords = NonNullable<DocumentValue['records']>;
export type EditorApplicationSchema = SchemaIdentityConfig | undefined;
export type EditorSchemaRepairCode = string;

type PlateDecorationSource = Readonly<{
  readonly read: (args: {
    editor: Editor;
    entry: readonly [Descendant, Path];
  }) => ReadonlyArray<{
    readonly attributes?: Readonly<Record<string, unknown>>;
    readonly kind?: string;
    readonly range: Range;
  }>;
  readonly static?: boolean;
}>;

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const createDocxView = (
  editor: Editor,
  options?: Readonly<{
    authored?: Readonly<{
      intent?: 'edit' | 'propose';
      preview?: 'accepted' | 'proposed';
    }>;
    document?: DocumentValue;
    readOnly?: boolean;
    root?: string;
  }>
): Editor => {
  const rawOptions = {
    ...(options?.authored !== undefined ? { authored: options.authored } : {}),
    ...(options?.document !== undefined ? { document: options.document } : {}),
  };
  return createView(editor, {
    ...(options?.readOnly !== undefined ? { readOnly: options.readOnly } : {}),
    ...(options?.root !== undefined ? { root: options.root } : {}),
    ...(Object.keys(rawOptions).length > 0 ? { rawOptions } : {}),
  });
};

export const readNamedRootChildren = (
  source:
    | DocumentValue
    | Readonly<Record<string, readonly Descendant[]>>
    | undefined,
  root: RootKey
): readonly Descendant[] | undefined => {
  if (!source) return undefined;
  if ('children' in source && Array.isArray(source.children)) {
    const doc = source as DocumentValue;
    return root === MAIN_ROOT_KEY
      ? doc.children
      : doc.roots && Object.hasOwn(doc.roots, root)
        ? doc.roots[root]
        : undefined;
  }
  const map = source as Readonly<Record<string, readonly Descendant[]>>;
  return Object.hasOwn(map, root) ? map[root] : undefined;
};

export const readAttachedDocumentRecords = (
  document: DocumentValue
): EditorDocumentRecords | undefined => document.records;

export const deriveDocumentValue = <D extends DocumentValue>(
  base: D,
  patch: Partial<Pick<DocumentValue, 'children' | 'meta' | 'records' | 'roots'>>
): D => {
  const next: Record<string, unknown> = {
    children: patch.children ?? base.children,
  };
  for (const key of ['meta', 'records', 'roots'] as const) {
    const value = patch[key] !== undefined ? patch[key] : base[key];
    if (value !== undefined && Object.keys(value).length > 0) next[key] = value;
  }
  return next as D;
};

export const getEditorRuntimeOwner = (editor: Editor): Editor => {
  try {
    return rootEditor(editor);
  } catch {
    return editor;
  }
};

export const isDocumentView = (editor: Editor): boolean => {
  const opts =
    'options' in editor && isRecord(editor.options)
      ? editor.options
      : undefined;
  return isRecord(opts?.document) && Array.isArray(opts.document.children);
};

export const projectEditorView = (
  editor: Editor,
  options: Readonly<{ document?: DocumentValue; root?: string }>
): Editor => {
  const root =
    options.root && options.root !== MAIN_ROOT_KEY ? options.root : undefined;
  if (options.document) {
    return createDocxView(getEditorRuntimeOwner(editor), {
      authored: { intent: 'edit' },
      document: cloneValue(options.document),
      readOnly: true,
      ...(root ? { root } : {}),
    });
  }
  return root ? createDocxView(editor, { readOnly: true, root }) : editor;
};

export const getReaderRange = (range: Range, _root?: string): Range | null =>
  range ?? null;

export const getPlateDecorationSources = (
  editor: Editor
): readonly PlateDecorationSource[] =>
  facet(editor, decorationFacet).flatMap(({ decorate, pluginKey }) =>
    isRecord(decorate) && typeof decorate.read === 'function'
      ? [
          {
            read: decorate.read as PlateDecorationSource['read'],
            static:
              typeof decorate.static === 'boolean'
                ? decorate.static
                : pluginKey === 'code-highlight' ||
                  pluginKey === 'codeHighlight',
          },
        ]
      : []
  );
