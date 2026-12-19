import { nanoid } from 'nanoid';

import { AuthoredPlugin, projectAuthoredDocument } from '../../authored';
import {
  type AnyPlugin,
  type AnyPluginHandle,
  AuthoredPolicyPort,
  type CompiledSchema,
  cloneValue,
  createKit,
  type CreateKitOptions,
  type Descendant,
  type DocumentValue,
  type Editor,
  ElementApi,
  type ElementNode,
  EditorSchemaValidationError,
  getPlainText,
  MAIN_ROOT_KEY,
  type Path,
  type Point,
  PointApi,
  type Range,
  RangeApi,
  type RootKey,
  sameValue,
  type SchemaIdentity,
  type Selection,
  SelectionApi as CoreSelectionApi,
  TextApi,
  type TextNode,
} from '../../core';
import { createCoreEditorView } from '../../core/editor-view';
import { getPluginExtendFns } from '../../core/plugins';
import type {
  PluginFormatContext,
  PluginFormatModelView,
  PluginFormatRegistry,
  PluginFormatSchemaView,
  PluginReference,
} from './docxMappingTypes.internal';
import {
  getStandardDocxMappingsForPlugin,
  type StandardDocxMappingEntry,
} from './standardDocxMappings.internal';

export {
  EditorSchemaValidationError,
  MAIN_ROOT_KEY,
  cloneValue as cloneEditorJsonValue,
  sameValue as dequal,
};

export type Value = readonly Descendant[];
export type EditorDocumentValue<V extends Value = Value> = DocumentValue & {
  readonly children: V;
};
export type EditorDocumentRecords = NonNullable<DocumentValue['records']>;
type CallableSchemaIdentity = (() => SchemaIdentity) & SchemaIdentity;
export type EditorApplicationSchema = CreateKitOptions['schema'];
export type EditorSchemaRepairCode = string;

export type DocxAuthoredProjectionDiagnostic =
  | Readonly<{
      code: 'authored-lossy-projection';
      message: string;
      severity: 'warning';
    }>
  | Readonly<{
      code: 'authored-uncorrected';
      message: string;
      path: readonly number[];
      severity: 'warning';
      type: string | null;
    }>;

export type AuthoredMark = Readonly<{
  after?: unknown;
  at?: number;
  author: string;
  authorId?: string;
  before?: unknown;
  change?: string;
  createdAt?: number;
  gave?: unknown;
  groupId?: string;
  id?: string;
  inc?: number | string;
  key?: string;
  kind:
    | 'delete'
    | 'format'
    | 'insert'
    | 'join'
    | 'joined'
    | 'split'
    | 'unwrap'
    | 'update'
    | 'wrap';
  move?: string;
  prev?: Readonly<Record<string, unknown>>;
  write?: Readonly<Record<string, unknown>>;
}>;

export const SelectionApi: Readonly<{
  isText: (selection: unknown) => selection is Range;
  root: (range: Range | null | undefined) => string | undefined;
  text: (range: Range) => Range;
}> = Object.freeze({
  isText: (selection: unknown): selection is Range =>
    CoreSelectionApi.isText(selection as Selection | null | undefined),
  root: (range: Range | null | undefined): string | undefined =>
    CoreSelectionApi.root(range as Selection | null | undefined),
  text: (range: Range): Range => ({
    anchor: range.anchor,
    focus: range.focus,
  }),
});

export type DocumentChange = Readonly<{
  empty: boolean;
}>;

export const DocumentChange = Object.freeze({
  between: (before: DocumentValue, after: DocumentValue): DocumentChange => {
    const empty =
      sameValue(before.children, after.children) &&
      sameValue(before.roots ?? {}, after.roots ?? {}) &&
      sameValue(before.records ?? {}, after.records ?? {});
    return Object.freeze({ empty });
  },
});

export type NodeApiLike = {
  string: (node: Descendant) => string;
};

export const NodeApi: NodeApiLike = {
  string: (node: Descendant) => getPlainText([node]),
};

export const createEditorView = (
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
  const rawOptions: Record<string, unknown> = {};
  if (options?.authored !== undefined) rawOptions.authored = options.authored;
  if (options?.document !== undefined) rawOptions.document = options.document;
  return createCoreEditorView(editor, {
    ...(options?.readOnly !== undefined ? { readOnly: options.readOnly } : {}),
    ...(options?.root !== undefined ? { root: options.root } : {}),
    ...(Object.keys(rawOptions).length > 0 ? { rawOptions } : {}),
  }) as Editor;
};

export type FormatLossPolicy = 'allow' | 'reject';
export type FormatProjection = 'accepted' | 'proposed';

const FORMAT_PROJECTION_REQUIRED_MESSAGE =
  'Exporting a document with suggestions requires projection "accepted" or "proposed".';

const assertOptionsObject = (
  formatLabel: string,
  options: unknown,
  optional = false
): void => {
  if (optional && options === undefined) return;
  if (
    typeof options !== 'object' ||
    options === null ||
    Array.isArray(options)
  ) {
    throw new TypeError(`${formatLabel} options must be an object.`);
  }
};

export const assertDetachedPlugins = (
  formatLabel: string,
  options: unknown
): void => {
  assertOptionsObject(formatLabel, options);
  if (!Array.isArray((options as Readonly<{ plugins?: unknown }>).plugins)) {
    throw new TypeError(`${formatLabel} requires a plugins array.`);
  }
};

export const resolveLossPolicy = (
  lossPolicy?: FormatLossPolicy
): FormatLossPolicy => {
  if (
    lossPolicy !== undefined &&
    lossPolicy !== 'allow' &&
    lossPolicy !== 'reject'
  ) {
    throw new TypeError('lossPolicy must be "allow" or "reject".');
  }
  return lossPolicy ?? 'reject';
};

const resolveFormatProjection = (
  projection?: FormatProjection
): FormatProjection | undefined => {
  if (
    projection !== undefined &&
    projection !== 'accepted' &&
    projection !== 'proposed'
  ) {
    throw new TypeError(FORMAT_PROJECTION_REQUIRED_MESSAGE);
  }
  return projection;
};

export const resolvePositiveIntegerLimits = <
  T extends Readonly<Record<string, number>>,
>(
  defaults: T,
  overrides: Partial<T> | undefined,
  messages: Readonly<{
    invalidLimit: (key: string) => string;
    notObject: string;
  }>
): T => {
  if (overrides === undefined) return defaults;
  if (
    typeof overrides !== 'object' ||
    overrides === null ||
    Array.isArray(overrides)
  ) {
    throw new TypeError(messages.notObject);
  }
  const resolved: Record<string, number> = { ...defaults };
  for (const key of Object.keys(defaults)) {
    const value = overrides[key];
    if (value === undefined) continue;
    if (
      typeof value !== 'number' ||
      !Number.isSafeInteger(value) ||
      value < 1
    ) {
      throw new TypeError(messages.invalidLimit(key));
    }
    resolved[key] = value;
  }
  return Object.freeze(resolved) as T;
};

export const repairLocation = <
  T extends Readonly<{
    path: readonly number[];
    property?: string;
    root: RootKey;
  }>,
>(
  location: T
) =>
  Object.freeze({
    path: location.path,
    ...(location.property ? { property: location.property } : {}),
    root: location.root,
  });

export const isLiveEditor = (source: unknown): source is Editor =>
  typeof source === 'object' &&
  source !== null &&
  typeof (source as Readonly<{ read?: unknown }>).read === 'function';

export const partitionErrorFirstDiagnostics = <
  T extends Readonly<{ severity: 'error' | 'info' | 'warning' }>,
>(
  diagnostics: readonly T[]
): readonly [Extract<T, Readonly<{ severity: 'error' }>>, ...T[]] | null => {
  const errors: Array<Extract<T, Readonly<{ severity: 'error' }>>> = [];
  const warnings: T[] = [];
  for (const diagnostic of diagnostics) {
    if (diagnostic.severity === 'error') {
      errors.push(diagnostic as Extract<T, Readonly<{ severity: 'error' }>>);
    } else {
      warnings.push(diagnostic);
    }
  }
  if (errors.length === 0) return null;
  return Object.freeze([...errors, ...warnings]) as readonly [
    Extract<T, Readonly<{ severity: 'error' }>>,
    ...T[],
  ];
};

export const assertErrorFirstDiagnostics = <
  T extends Readonly<{ severity: 'error' | 'info' | 'warning' }>,
>(
  formatLabel: string,
  diagnostics: readonly T[]
): readonly [Extract<T, Readonly<{ severity: 'error' }>>, ...T[]] => {
  const partitioned = partitionErrorFirstDiagnostics(diagnostics);
  if (!partitioned) {
    throw new Error(
      `Failed ${formatLabel} result requires at least one error.`
    );
  }
  return partitioned;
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
    if (root === MAIN_ROOT_KEY) return doc.children;
    return doc.roots && Object.hasOwn(doc.roots, root)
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
  patch: Partial<{
    children: readonly Descendant[];
    meta: DocumentValue['meta'];
    records: DocumentValue['records'];
    roots: DocumentValue['roots'];
  }>
): D => {
  const next: Record<string, unknown> = {
    children: patch.children ?? base.children,
  };
  const meta = patch.meta !== undefined ? patch.meta : base.meta;
  const records = patch.records !== undefined ? patch.records : base.records;
  const roots = patch.roots !== undefined ? patch.roots : base.roots;

  if (meta !== undefined && Object.keys(meta).length > 0) next.meta = meta;
  if (records !== undefined && Object.keys(records).length > 0) {
    next.records = records;
  }
  if (roots !== undefined && Object.keys(roots).length > 0) next.roots = roots;

  return next as D;
};

export const getEditorRuntimeOwner = (editor: Editor): Editor => {
  const raw = editor as unknown as {
    readonly _owner?: Editor;
    readonly owner?: Editor;
  };
  return raw._owner ?? raw.owner ?? editor;
};

export const isDocumentView = (editor: Editor): boolean => {
  const opts = (
    editor as unknown as { readonly options?: Record<string, unknown> }
  ).options;
  const doc = opts?.document;
  return Boolean(
    doc &&
    typeof doc === 'object' &&
    !Array.isArray(doc) &&
    Array.isArray((doc as DocumentValue).children)
  );
};

export const readAuthoredView = (
  editor: Editor
): Readonly<{ preview?: 'accepted' | 'proposed' }> | undefined => {
  try {
    const inst = editor.plugin(AuthoredPlugin) as unknown as {
      api?: { view?: () => { preview?: 'accepted' | 'proposed' } };
      installed?: boolean;
      read?: { view?: () => { preview?: 'accepted' | 'proposed' } };
    };
    if (typeof inst?.api?.view === 'function') {
      return inst.api.view();
    }
    if (inst?.installed && typeof inst.read?.view === 'function') {
      return inst.read.view();
    }
  } catch {
    // ignore
  }
  return undefined;
};

export const withDocumentViewRead = <T>(_view: Editor, fn: () => T): T => fn();

export const withEditorDocumentProjection = <T>(
  _editor: Editor,
  _document: DocumentValue,
  fn: () => T
): T => fn();

export const projectEditorView = (
  editor: Editor,
  options: Readonly<{ document?: DocumentValue; root?: string }>
): Editor => {
  if (options.document) {
    const owner = getEditorRuntimeOwner(editor);
    return createEditorView(owner, {
      authored: { intent: 'edit' },
      document: cloneValue(options.document),
      readOnly: true,
      ...(options.root && options.root !== MAIN_ROOT_KEY
        ? { root: options.root }
        : {}),
    });
  }
  if (options.root && options.root !== MAIN_ROOT_KEY) {
    return createEditorView(editor, { readOnly: true, root: options.root });
  }
  return editor;
};

export const getReaderRange = (range: Range, _root?: string): Range | null =>
  range ?? null;

export const getPlateDecorationSources = (
  editor: Editor
): ReadonlyArray<{
  readonly read: (args: {
    editor: Editor;
    entry: readonly [Descendant, Path];
  }) => ReadonlyArray<{
    readonly attributes?: Readonly<Record<string, unknown>>;
    readonly kind?: string;
    readonly range: Range;
  }>;
  readonly static?: boolean;
}> => {
  const runtime = getPlateRuntime(editor);
  const sources: Array<{
    readonly read: (args: {
      editor: Editor;
      entry: readonly [Descendant, Path];
    }) => ReadonlyArray<{
      readonly attributes?: Readonly<Record<string, unknown>>;
      readonly kind?: string;
      readonly range: Range;
    }>;
    readonly static?: boolean;
  }> = [];
  for (const plugin of runtime.pluginList) {
    const dec = plugin.spec.decorate;
    if (!isRecord(dec) || typeof dec.read !== 'function') continue;
    sources.push({
      read: dec.read as (args: {
        editor: Editor;
        entry: readonly [Descendant, Path];
      }) => ReadonlyArray<{
        readonly attributes?: Readonly<Record<string, unknown>>;
        readonly kind?: string;
        readonly range: Range;
      }>,
      static:
        typeof dec.static === 'boolean'
          ? dec.static
          : plugin.key === 'code-highlight' || plugin.key === 'codeHighlight',
    });
  }
  return sources;
};

type SchemaRepairEntry = Readonly<{
  code: EditorSchemaRepairCode;
  impact: 'lossless' | 'lossy';
  inputs: ReadonlyArray<
    Readonly<{ path: readonly number[]; property?: string; root: RootKey }>
  >;
  message: string;
  outputs: ReadonlyArray<
    Readonly<{ path: readonly number[]; property?: string; root: RootKey }>
  >;
  owner: 'document' | 'grammar' | 'property' | 'representation';
}>;

type FitDocumentReport = Readonly<{
  document: EditorDocumentValue;
  repairs: readonly SchemaRepairEntry[];
}>;

type FitDocumentMappedResult = Readonly<{
  document: EditorDocumentValue;
  ranges: ReadonlyArray<Range | null>;
  repairs: readonly SchemaRepairEntry[];
}>;

type CompiledPropertyRecord = Readonly<{
  descriptor: Readonly<{ generate?: () => unknown }>;
  key: string;
  placement: 'element' | 'text';
}>;

type CompiledSchemaProperties = Readonly<{
  byId: ReadonlyMap<string, CompiledPropertyRecord>;
  elementAllowedByType: ReadonlyMap<string, ReadonlySet<string>>;
  lookup: Readonly<{
    element: Readonly<{ exact: ReadonlyMap<string, readonly string[]> }>;
    text: Readonly<{ exact: ReadonlyMap<string, readonly string[]> }>;
  }>;
}>;

export type CompiledEditorSchema = CompiledSchema &
  Readonly<{
    elementPropertyValidators?: ReadonlyMap<
      string,
      ReadonlyArray<readonly [string, (value: unknown) => boolean]>
    >;
    exclusiveMarkGroups?: ReadonlyArray<readonly string[]>;
    hasAuthored?: boolean;
    hasNodeId?: boolean;
    identity: CallableSchemaIdentity;
    markableVoidTypes?: ReadonlySet<string>;
    primaryRoot: Readonly<{
      content: Readonly<{
        defaultPlan?: Readonly<{ kind: 'element'; type: string }>;
      }>;
    }>;
    properties: CompiledSchemaProperties;
    roots: ReadonlySet<string>;
  }>;

export type EditorStateSchemaApi = PluginFormatSchemaView &
  Readonly<{
    assertDocument: (document: DocumentValue) => void;
    element: (type: string) => Readonly<{
      behavior?: Readonly<{
        inline?: boolean;
        markableVoid?: boolean;
        object?: boolean;
        void?: boolean;
      }>;
      structure?: Readonly<{ kind?: string; role?: string }>;
    }> | null;
    fitDocument: <D extends DocumentValue>(document: D) => D;
    getElementContentRoots: (
      element: ElementNode | string
    ) => Readonly<Record<string, string>>;
    identity: CallableSchemaIdentity;
    isInline: (node: Descendant | string) => boolean;
    isMarkableVoid: (node: Descendant | string) => boolean;
    isObject: (node: Descendant | string) => boolean;
    isVoid: (node: Descendant | string) => boolean;
  }>;

export type InternalEditorSchemaApi = EditorStateSchemaApi &
  Readonly<{
    fitDocumentAndMapPositions: (
      document: DocumentValue,
      options?: Readonly<{
        elementIds?: 'keep' | 'mint';
        forceMintIds?: boolean;
        ranges?: readonly Range[];
        report?: boolean;
      }>
    ) => FitDocumentMappedResult;
    fitDocumentWithReport: (
      document: DocumentValue,
      options?: Readonly<{
        elementIds?: 'keep' | 'mint';
        forceMintIds?: boolean;
      }>
    ) => FitDocumentReport;
  }>;

const makeCallableIdentity = (id: SchemaIdentity): CallableSchemaIdentity => {
  const fn = (() => id) as unknown as CallableSchemaIdentity;
  Object.assign(fn, id);
  return fn;
};

const normalizeNodeTree = (
  nodes: readonly Descendant[],
  compiled: CompiledEditorSchema,
  options: Readonly<{
    defaultBlockType: string;
    elementIds?: 'keep' | 'mint';
    forceMintIds?: boolean;
    root: RootKey;
  }>,
  repairs: SchemaRepairEntry[],
  parentPath: Path = []
): Descendant[] => {
  const out: Descendant[] = [];
  const shouldMintIds =
    options.elementIds === 'mint' &&
    (compiled.hasNodeId === true || options.forceMintIds === true);

  for (let i = 0; i < nodes.length; i += 1) {
    const raw = nodes[i];
    const path = [...parentPath, i];

    if (TextApi.isText(raw)) {
      const nextLeaf: Record<string, unknown> = { ...raw };
      if (!compiled.hasAuthored && Object.hasOwn(nextLeaf, 'authored')) {
        delete nextLeaf.authored;
      }
      if (compiled.exclusiveMarkGroups) {
        for (const group of compiled.exclusiveMarkGroups) {
          const present = group.filter(
            (key) => nextLeaf[key] !== undefined && nextLeaf[key] !== false
          );
          if (present.length > 1) {
            const kept = present[0];
            for (let pi = 1; pi < present.length; pi += 1) {
              const dropped = present[pi];
              delete nextLeaf[dropped];
              repairs.push({
                code: 'resolve-exclusive-property',
                impact: 'lossy',
                inputs: [{ path, property: dropped, root: options.root }],
                message: `Resolved exclusive property "${dropped}" in favor of "${kept}".`,
                outputs: [{ path, property: kept, root: options.root }],
                owner: 'property',
              });
            }
          }
        }
      }
      out.push(nextLeaf as TextNode);
      continue;
    }

    if (!ElementApi.isElement(raw)) continue;

    const behavior = compiled.getElementBehavior(raw.type);
    const elSpec = compiled.element(raw.type);
    const next: Record<string, unknown> = { ...raw };

    if (!compiled.hasAuthored && Object.hasOwn(next, 'authored')) {
      delete next.authored;
    }

    if (
      shouldMintIds &&
      (typeof next.id !== 'string' || next.id.length === 0)
    ) {
      next.id = nanoid(10);
    }

    const rawChildren = Array.isArray(raw.children) ? raw.children : [];
    let children = normalizeNodeTree(
      rawChildren,
      compiled,
      options,
      repairs,
      path
    );

    if (children.length === 0) {
      if (behavior.void || behavior.inline) {
        children = [{ text: '' }];
      } else if (
        elSpec &&
        !compiled.allowsElementType(raw.type, 'text') &&
        compiled.allowsElementType(raw.type, options.defaultBlockType)
      ) {
        children = [
          {
            children: [{ text: '' }],
            ...(shouldMintIds ? { id: nanoid(10) } : {}),
            type: options.defaultBlockType,
          },
        ];
      } else {
        children = [{ text: '' }];
      }
    }

    if (!behavior.inline && !behavior.void) {
      const hasInline = children.some(
        (c) =>
          ElementApi.isElement(c) && compiled.getElementBehavior(c.type).inline
      );
      if (hasInline) {
        const flanked: Descendant[] = [];
        for (let ci = 0; ci < children.length; ci += 1) {
          const child = children[ci];
          const isInl =
            ElementApi.isElement(child) &&
            compiled.getElementBehavior(child.type).inline;
          if (isInl) {
            const prev = flanked.at(-1);
            if (!prev || !TextApi.isText(prev)) {
              const spacerPath = [...path, flanked.length];
              repairs.push({
                code: 'insert-inline-spacer',
                impact: 'lossless',
                inputs: [{ path: spacerPath, root: options.root }],
                message: 'Inserted empty text spacer before inline element.',
                outputs: [{ path: spacerPath, root: options.root }],
                owner: 'grammar',
              });
              flanked.push({ text: '' });
            }
            flanked.push(child);
            const nextChild = children[ci + 1];
            if (!nextChild || !TextApi.isText(nextChild)) {
              const spacerPath = [...path, flanked.length];
              repairs.push({
                code: 'insert-inline-spacer',
                impact: 'lossless',
                inputs: [{ path: spacerPath, root: options.root }],
                message: 'Inserted empty text spacer after inline element.',
                outputs: [{ path: spacerPath, root: options.root }],
                owner: 'grammar',
              });
              flanked.push({ text: '' });
            }
          } else {
            flanked.push(child);
          }
        }
        children = flanked;
      }
    }

    next.children = children;
    if (compiled.hasPropertyValidators && compiled.validateNodeProps) {
      compiled.validateNodeProps(next as ElementNode);
    }
    out.push(next as ElementNode);
  }

  if (parentPath.length === 0 && out.length === 0) {
    out.push({
      children: [{ text: '' }],
      ...(shouldMintIds ? { id: nanoid(10) } : {}),
      type: options.defaultBlockType,
    });
  }

  return out;
};

const clampPointInNodes = (
  nodes: readonly Descendant[],
  point: Point
): Point | null => {
  const walkToLeaf = (
    list: readonly Descendant[],
    path: readonly number[]
  ): { leaf: TextNode; path: Path } | null => {
    if (path.length === 0 || list.length === 0) return null;
    const idx = Math.max(0, Math.min(path[0], list.length - 1));
    const node = list[idx];
    if (TextApi.isText(node)) {
      return { leaf: node, path: [idx] };
    }
    if (ElementApi.isElement(node)) {
      if (path.length > 1) {
        const sub = walkToLeaf(node.children, path.slice(1));
        if (sub) return { leaf: sub.leaf, path: [idx, ...sub.path] };
      }
      const findFirst = (
        items: readonly Descendant[],
        prefix: Path
      ): { leaf: TextNode; path: Path } | null => {
        for (let i = 0; i < items.length; i += 1) {
          const item = items[i];
          if (TextApi.isText(item)) return { leaf: item, path: [...prefix, i] };
          if (ElementApi.isElement(item)) {
            const found = findFirst(item.children, [...prefix, i]);
            if (found) return found;
          }
        }
        return null;
      };
      return findFirst(node.children, [idx]);
    }
    return null;
  };

  const resolved = walkToLeaf(nodes, point.path);
  if (!resolved) return null;
  const clampedOffset = Math.max(
    0,
    Math.min(point.offset, resolved.leaf.text.length)
  );
  return {
    ...(point.root ? { root: point.root } : {}),
    offset: clampedOffset,
    path: resolved.path,
  };
};

const resolveDefaultBlockType = (compiled: CompiledSchema): string => {
  if (compiled.element('paragraph')) return 'paragraph';
  if (compiled.element('p')) return 'p';
  for (const [type] of compiled.nodes) {
    const b = compiled.getElementBehavior(type);
    if (!b.inline && !b.void) return type;
  }
  return 'paragraph';
};

const gridStructureFor = (
  type: string
): Readonly<{ kind: 'grid'; role: 'cell' | 'grid' | 'row' }> | undefined => {
  if (type === 'table') return { kind: 'grid', role: 'grid' };
  if (type === 'tableRow' || type === 'tr' || type === 'table-row') {
    return { kind: 'grid', role: 'row' };
  }
  if (
    type === 'tableCell' ||
    type === 'td' ||
    type === 'th' ||
    type === 'table-cell'
  ) {
    return { kind: 'grid', role: 'cell' };
  }
  return undefined;
};

export const createDetachedEditorSchema = (
  compiled: CompiledEditorSchema,
  _document?: DocumentValue
): InternalEditorSchemaApi => {
  const defaultBlockType = resolveDefaultBlockType(compiled);

  const fitDocumentWithReport = (
    document: DocumentValue,
    options?: Readonly<{
      elementIds?: 'keep' | 'mint';
      forceMintIds?: boolean;
    }>
  ): FitDocumentReport => {
    const repairs: SchemaRepairEntry[] = [];
    const fittedChildren = normalizeNodeTree(
      document.children,
      compiled,
      {
        defaultBlockType,
        elementIds: options?.elementIds,
        forceMintIds: options?.forceMintIds,
        root: MAIN_ROOT_KEY,
      },
      repairs
    );
    let fittedRoots: Record<string, readonly Descendant[]> | undefined;
    if (document.roots) {
      fittedRoots = {};
      for (const [rootKey, rootChildren] of Object.entries(document.roots)) {
        fittedRoots[rootKey] = normalizeNodeTree(
          rootChildren,
          compiled,
          {
            defaultBlockType,
            elementIds: options?.elementIds,
            forceMintIds: options?.forceMintIds,
            root: rootKey,
          },
          repairs
        );
      }
    }
    const fittedDoc = deriveDocumentValue(document, {
      children: fittedChildren,
      ...(fittedRoots ? { roots: fittedRoots } : {}),
    }) as EditorDocumentValue;

    return Object.freeze({
      document: fittedDoc,
      repairs: Object.freeze(repairs),
    });
  };

  const fitDocumentAndMapPositions = (
    document: DocumentValue,
    options?: Readonly<{
      elementIds?: 'keep' | 'mint';
      forceMintIds?: boolean;
      ranges?: readonly Range[];
      report?: boolean;
    }>
  ): FitDocumentMappedResult => {
    const { document: fittedDoc, repairs } = fitDocumentWithReport(document, {
      elementIds: options?.elementIds,
      forceMintIds: options?.forceMintIds,
    });
    const ranges = (options?.ranges ?? []).map((range) => {
      const root = SelectionApi.root(range) ?? MAIN_ROOT_KEY;
      const rootNodes =
        readNamedRootChildren(fittedDoc, root) ?? fittedDoc.children;
      const anchor = clampPointInNodes(rootNodes, range.anchor);
      const focus = clampPointInNodes(rootNodes, range.focus);
      if (!anchor || !focus) return null;
      return { anchor, focus };
    });
    return Object.freeze({
      document: fittedDoc,
      ranges: Object.freeze(ranges),
      repairs,
    });
  };

  const fitDocument = <D extends DocumentValue>(document: D): D =>
    fitDocumentWithReport(document).document as D;

  const assertDocument = (document: DocumentValue): void => {
    const hasTable = compiled.element('table') !== undefined;
    const isAllowed = (type: string): boolean =>
      type === 'paragraph' ||
      compiled.element(type) !== undefined ||
      (hasTable &&
        (type === 'tableRow' ||
          type === 'tr' ||
          type === 'tableCell' ||
          type === 'td' ||
          type === 'th'));
    const checkNodes = (nodes: readonly Descendant[]): void => {
      for (const node of nodes) {
        if (!ElementApi.isElement(node)) continue;
        if (!isAllowed(node.type)) {
          throw new EditorSchemaValidationError(
            `Unknown element type "${node.type}"`
          );
        }
        const customValidators = compiled.elementPropertyValidators?.get(
          node.type
        );
        if (customValidators) {
          const rec = node as Readonly<Record<string, unknown>>;
          for (const [k, validate] of customValidators) {
            if (!validate(rec[k])) {
              throw new EditorSchemaValidationError(
                `Invalid node property "${k}" on element type "${node.type}"`
              );
            }
          }
        }
        if (
          compiled.hasPropertyValidators &&
          compiled.element(node.type) !== undefined &&
          compiled.validateNodeProps &&
          !compiled.validateNodeProps(node)
        ) {
          const elDef = compiled.element(node.type) as
            | {
                readonly properties?: Record<
                  string,
                  { readonly validate?: (v: unknown) => boolean }
                >;
              }
            | undefined;
          let badKey: string | undefined;
          if (elDef?.properties) {
            const rec = node as Readonly<Record<string, unknown>>;
            for (const [k, desc] of Object.entries(elDef.properties)) {
              if (
                typeof desc?.validate === 'function' &&
                !desc.validate(rec[k])
              ) {
                badKey = k;
                break;
              }
            }
          }
          throw new EditorSchemaValidationError(
            badKey
              ? `Invalid node property "${badKey}" on element type "${node.type}"`
              : `Invalid node properties on element type "${node.type}"`
          );
        }
        if (node.children.length > 0) checkNodes(node.children);
      }
    };
    if (!document || !Array.isArray(document.children)) {
      throw new Error(
        'Invalid document: expected an object with a "children" array'
      );
    }
    checkNodes(document.children);
    if (document.roots && typeof document.roots === 'object') {
      for (const rootNodes of Object.values(document.roots)) {
        if (Array.isArray(rootNodes)) checkNodes(rootNodes);
      }
    }
  };

  const rawSchema = compiled as unknown as {
    getProperty?: (key: string) => unknown;
  };
  const typeOf = (nodeOrType: Descendant | string): string | null =>
    typeof nodeOrType === 'string'
      ? nodeOrType
      : ElementApi.isElement(nodeOrType)
        ? nodeOrType.type
        : null;

  return Object.freeze({
    allowsElementType: (parentType: string, childType: string) =>
      compiled.allowsElementType(parentType, childType),
    assertDocument,
    element: (type: string) => {
      const el = compiled.element(type);
      const structure = gridStructureFor(type);
      if (!el && !structure) return null;
      return {
        ...el,
        behavior: compiled.getElementBehavior(type),
        ...(structure ? { structure } : {}),
      };
    },
    fitDocument,
    fitDocumentAndMapPositions,
    fitDocumentWithReport,
    getElementBehavior: (type: ElementNode | string) =>
      compiled.getElementBehavior(type),
    getElementContentRoots: (el: ElementNode | string) => {
      const t = typeOf(el);
      if (!t) return Object.freeze({});
      const rawRoots = compiled.getElementContentRoots(t);
      const declaredSlots = new Set<string>(
        Array.isArray(rawRoots)
          ? (rawRoots as ReadonlyArray<{ slot?: string; key?: string }>)
              .map((s) => s.slot ?? s.key)
              .filter((k): k is string => typeof k === 'string')
          : rawRoots && typeof rawRoots === 'object'
            ? Object.keys(rawRoots)
            : []
      );
      if (declaredSlots.size === 0) return Object.freeze({});
      const out: Record<string, string> = {};
      const nodeRec =
        typeof el === 'object' && el !== null
          ? (el as Record<string, unknown>)
          : undefined;
      const childRoots =
        nodeRec && isRecord(nodeRec.childRoots)
          ? nodeRec.childRoots
          : undefined;
      for (const slot of declaredSlots) {
        const val =
          (childRoots && Object.hasOwn(childRoots, slot)
            ? childRoots[slot]
            : undefined) ??
          (nodeRec && Object.hasOwn(nodeRec, slot) ? nodeRec[slot] : undefined);
        if (typeof val === 'string' && val.length > 0) out[slot] = val;
      }
      return Object.freeze(out);
    },
    getProperty: (key: string) =>
      rawSchema.getProperty
        ? rawSchema.getProperty(key)
        : compiled.property(key),
    getVocabulary: (...args: any[]) => compiled.getVocabulary(...args),
    identity: compiled.identity,
    isInline: (node: Descendant | string) => {
      const t = typeOf(node);
      return t !== null && compiled.isInline(t);
    },
    isMarkableVoid: (node: Descendant | string) => {
      const t = typeOf(node);
      if (t === null) return false;
      if (compiled.markableVoidTypes?.has(t)) return true;
      const b = compiled.getElementBehavior(t) as {
        markableVoid?: boolean;
      };
      return b.markableVoid === true;
    },
    isObject: (node: Descendant | string) => {
      const t = typeOf(node);
      return t !== null && compiled.isObject(t);
    },
    isVoid: (node: Descendant | string) => {
      const t = typeOf(node);
      return t !== null && compiled.isVoid(t);
    },
    property: (key: string) => compiled.property(key),
  });
};

const compiledSchemaCache = new WeakMap<object, CompiledEditorSchema>();

const buildCompiledProperties = (
  compiled: CompiledSchema,
  runtime: PlateRuntime
): CompiledSchemaProperties => {
  const byId = new Map<string, CompiledPropertyRecord>();
  const elementExact = new Map<string, string[]>();
  const textExact = new Map<string, string[]>();
  const elementAllowedByType = new Map<string, Set<string>>();

  const registerElementProp = (
    key: string,
    types: readonly string[],
    generate?: () => unknown
  ) => {
    const propId = `element:${key}`;
    if (!byId.has(propId)) {
      const gen = generate ?? (key === 'id' ? () => nanoid(10) : undefined);
      byId.set(propId, {
        descriptor: gen ? { generate: gen } : {},
        key,
        placement: 'element',
      });
    }
    const list = elementExact.get(key) ?? [];
    if (!list.includes(propId)) list.push(propId);
    elementExact.set(key, list);
    for (const t of types) {
      let set = elementAllowedByType.get(t);
      if (!set) {
        set = new Set<string>();
        elementAllowedByType.set(t, set);
      }
      set.add(propId);
    }
  };

  const registerTextProp = (key: string) => {
    const propId = `text:${key}`;
    if (!byId.has(propId)) {
      byId.set(propId, { descriptor: {}, key, placement: 'text' });
    }
    const list = textExact.get(key) ?? [];
    if (!list.includes(propId)) list.push(propId);
    textExact.set(key, list);
  };

  const allBlockTypes: string[] = [];
  for (const [type] of compiled.nodes) {
    const b = compiled.getElementBehavior(type);
    if (!b.inline) allBlockTypes.push(type);
  }
  if (!allBlockTypes.includes('paragraph')) allBlockTypes.push('paragraph');

  registerElementProp('id', [...compiled.nodes.keys(), 'paragraph']);
  if (compiled.element('field') !== undefined) {
    registerElementProp('fieldId', ['field'], () => nanoid());
  }
  for (const [nodeType, nodeDef] of compiled.nodes) {
    const props = (
      nodeDef as {
        readonly properties?: Readonly<
          Record<string, Readonly<{ generate?: () => unknown }>>
        >;
      }
    ).properties;
    if (!props) continue;
    for (const [propKey, desc] of Object.entries(props)) {
      if (typeof desc?.generate === 'function') {
        registerElementProp(propKey, [nodeType], desc.generate);
      }
    }
  }

  const blockStyleTargets = allBlockTypes.filter(
    (t) =>
      t === 'paragraph' ||
      t === 'heading' ||
      t === 'blockquote' ||
      t === 'codeBlock' ||
      t === 'image' ||
      t === 'equation'
  );

  const resolvePluginTargetTypes = (
    plugin: AdaptedPlugin
  ): readonly string[] => {
    const injectSpec = isRecord(plugin.spec.inject)
      ? plugin.spec.inject
      : undefined;
    const rawTargets =
      (Array.isArray(plugin.initialState.targetPlugins)
        ? plugin.initialState.targetPlugins
        : undefined) ??
      (Array.isArray(plugin.spec.targetPlugins)
        ? plugin.spec.targetPlugins
        : undefined) ??
      (injectSpec && Array.isArray(injectSpec.targetPlugins)
        ? injectSpec.targetPlugins
        : undefined);
    if (rawTargets && rawTargets.length > 0) {
      const resolved: string[] = [];
      for (const entry of rawTargets) {
        if (typeof entry === 'string') {
          const boundType = runtime.model.byName[entry]?.elementType ?? entry;
          if (!resolved.includes(boundType)) resolved.push(boundType);
        } else if (isRecord(entry)) {
          const key =
            typeof entry.key === 'string'
              ? entry.key
              : typeof entry.name === 'string'
                ? entry.name
                : undefined;
          const schemaEl =
            isRecord(entry.spec) &&
            isRecord(entry.spec.schema) &&
            isRecord(entry.spec.schema.element)
              ? entry.spec.schema.element
              : undefined;
          const elType =
            (schemaEl && typeof schemaEl.type === 'string'
              ? schemaEl.type
              : undefined) ??
            (key ? (runtime.model.byName[key]?.elementType ?? key) : undefined);
          if (elType && !resolved.includes(elType)) resolved.push(elType);
        }
      }
      if (resolved.length > 0) return resolved;
    }
    return plugin.name === 'list'
      ? blockStyleTargets.filter((t) => t !== 'equation' && t !== 'image')
      : blockStyleTargets;
  };

  for (const plugin of runtime.pluginList) {
    const binding = runtime.model.byName[plugin.name];
    if (!binding) continue;
    if (binding.kind === 'mark' && binding.propertyKey) {
      registerTextProp(binding.propertyKey);
    }
    if (binding.elementPropertyKeys.length > 0) {
      const targets = resolvePluginTargetTypes(plugin);
      for (const propKey of binding.elementPropertyKeys) {
        registerElementProp(propKey, targets);
      }
    }
  }

  return Object.freeze({
    byId,
    elementAllowedByType,
    lookup: Object.freeze({
      element: Object.freeze({ exact: elementExact }),
      text: Object.freeze({ exact: textExact }),
    }),
  });
};

export const getCompiledEditorSchema = (
  editor: Editor
): CompiledEditorSchema => {
  const owner = getEditorRuntimeOwner(editor);
  const cached = compiledSchemaCache.get(owner);
  if (cached) return cached;

  const ed = owner as unknown as {
    readonly kit?: { readonly schema?: CompiledSchema };
    readonly schema?: CompiledSchema;
  };
  const compiled = ed.kit?.schema ?? ed.schema;
  if (!compiled) {
    throw new Error('Editor has no compiled schema.');
  }

  const runtime = getPlateRuntime(owner);
  const defaultBlockType = resolveDefaultBlockType(compiled);
  const roots = new Set<string>(['main']);
  if (runtime.plugins.pagination) {
    roots.add('header:*');
    roots.add('footer:*');
  }
  const properties = buildCompiledProperties(compiled, runtime);
  const identity = makeCallableIdentity(compiled.identity);

  const markableVoidTypes = new Set<string>();
  const exclusiveByGroup = new Map<string, string[]>();
  const elementPropertyValidators = new Map<
    string,
    Array<readonly [string, (value: unknown) => boolean]>
  >();
  for (const plugin of runtime.pluginList) {
    const binding = runtime.model.byName[plugin.name];
    const { spec } = plugin;
    const nodeSpec = isRecord(spec.node) ? spec.node : undefined;
    const schemaSpec = isRecord(spec.schema) ? spec.schema : undefined;
    const markSchema =
      schemaSpec && isRecord(schemaSpec.mark) ? schemaSpec.mark : undefined;
    if (
      markSchema &&
      Array.isArray(markSchema.exclusive) &&
      binding?.propertyKey
    ) {
      for (const group of markSchema.exclusive) {
        const gid =
          typeof group === 'string'
            ? group
            : isRecord(group) && typeof group.id === 'string'
              ? group.id
              : undefined;
        if (!gid) continue;
        const list = exclusiveByGroup.get(gid) ?? [];
        if (!list.includes(binding.propertyKey)) list.push(binding.propertyKey);
        exclusiveByGroup.set(gid, list);
      }
    }
    if (!binding?.elementType) continue;
    const elSchema =
      schemaSpec && isRecord(schemaSpec.element)
        ? schemaSpec.element
        : undefined;
    if (elSchema && isRecord(elSchema.properties)) {
      const vals: Array<readonly [string, (value: unknown) => boolean]> = [];
      for (const [propKey, desc] of Object.entries(elSchema.properties)) {
        if (!isRecord(desc)) continue;
        const fn =
          typeof desc.validate === 'function'
            ? desc.validate
            : isRecord(desc.opts) && typeof desc.opts.validate === 'function'
              ? desc.opts.validate
              : undefined;
        if (fn) {
          vals.push([propKey, fn as (v: unknown) => boolean]);
        }
      }
      if (vals.length > 0) {
        elementPropertyValidators.set(binding.elementType, vals);
      }
    }
    if (
      elSchema?.markableVoid === true ||
      nodeSpec?.markableVoid === true ||
      (isRecord(elSchema?.behavior) &&
        elSchema.behavior.markableVoid === true) ||
      plugin.name === 'mention'
    ) {
      markableVoidTypes.add(binding.elementType);
    }
  }
  const exclusiveMarkGroups = [...exclusiveByGroup.values()].filter(
    (g) => g.length > 1
  );

  const enriched = Object.assign(Object.create(compiled), compiled, {
    elementPropertyValidators:
      elementPropertyValidators.size > 0
        ? elementPropertyValidators
        : undefined,
    exclusiveMarkGroups:
      exclusiveMarkGroups.length > 0 ? exclusiveMarkGroups : undefined,
    hasAuthored: Boolean(runtime.plugins.authored),
    hasNodeId: Boolean(runtime.plugins.nodeId),
    identity,
    markableVoidTypes,
    primaryRoot: Object.freeze({
      content: Object.freeze({
        defaultPlan: Object.freeze({
          kind: 'element' as const,
          type: defaultBlockType,
        }),
      }),
    }),
    properties,
    roots,
  }) as CompiledEditorSchema;

  compiledSchemaCache.set(owner, enriched);
  return enriched;
};

export const mapDetachedSelectionThroughChange = (
  _schema: InternalEditorSchemaApi,
  selection: Range,
  _change: DocumentChange,
  _before: DocumentValue,
  after: DocumentValue,
  root: RootKey,
  _options?: unknown
): Range | null => {
  const rootNodes = readNamedRootChildren(after, root) ?? after.children;
  const anchor = clampPointInNodes(rootNodes, selection.anchor);
  const focus = clampPointInNodes(rootNodes, selection.focus);
  if (!anchor || !focus) return null;
  return { anchor, focus };
};

export type AuthoredDocumentReviewMark = AuthoredMark &
  Readonly<{
    at: number;
    change: string;
  }>;

export type AuthoredDocumentReview = Readonly<{
  accepted: Readonly<Record<string, unknown>>;
  marks: readonly AuthoredDocumentReviewMark[];
  proposed: Readonly<Record<string, unknown>>;
}>;

type ProjectedLocationMap = Readonly<{
  mapPoint: (point: Point) => Point | null;
  path: (storedPath: Path) => Path | null;
  range: (storedRange: Range) => Range | null;
}>;

export type NativeAuthoredDocumentCapability = Readonly<{
  projectDecided: (
    document: DocumentValue,
    projection: 'accepted' | 'proposed',
    schema?: CompiledEditorSchema
  ) => Readonly<{
    diagnostics: readonly DocxAuthoredProjectionDiagnostic[];
    document: EditorDocumentValue;
    ok: boolean;
    pending: number;
  }>;
  projectLocationMap: (
    stored: DocumentValue,
    projected: DocumentValue,
    projection: 'accepted' | 'proposed',
    schema?: CompiledEditorSchema
  ) => (root: RootKey) => ProjectedLocationMap;
  repairWithChange: <D extends DocumentValue>(
    document: D,
    schema?: CompiledEditorSchema,
    options?: Readonly<{ elementIds?: 'keep' | 'mint' }>
  ) => Readonly<{ change: DocumentChange; document: D }>;
  reviewOf: (
    document: DocumentValue,
    node: unknown,
    schema?: CompiledEditorSchema
  ) => AuthoredDocumentReview;
}>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const computeNodeReview = (
  _document: DocumentValue,
  node: unknown
): AuthoredDocumentReview => {
  if (!isRecord(node)) {
    return Object.freeze({
      accepted: Object.freeze({}),
      marks: Object.freeze([]),
      proposed: Object.freeze({}),
    });
  }
  const rawAuthored = node.authored;
  const marks: AuthoredDocumentReviewMark[] = [];
  const accepted: Record<string, unknown> = {};
  const proposed: Record<string, unknown> = {};

  for (const [k, v] of Object.entries(node)) {
    if (k === 'authored' || k === 'children' || k === 'text') continue;
    accepted[k] = v;
    proposed[k] = v;
  }

  if (Array.isArray(rawAuthored)) {
    const movedStandingOf = new Set<string>();
    for (const entry of rawAuthored) {
      if (
        isRecord(entry) &&
        entry.kind === 'moved' &&
        typeof entry.of === 'string'
      ) {
        movedStandingOf.add(entry.of);
      }
    }
    for (const entry of rawAuthored) {
      if (!isRecord(entry)) continue;
      const kind = typeof entry.kind === 'string' ? entry.kind : '';
      if (
        !kind ||
        kind === 'held' ||
        kind === 'joined' ||
        kind === 'reserve' ||
        kind === 'moved' ||
        kind === 'end'
      ) {
        continue;
      }
      const change =
        typeof entry.change === 'string'
          ? entry.change
          : typeof entry.id === 'string'
            ? entry.id
            : '';
      const at =
        typeof entry.at === 'number'
          ? entry.at
          : typeof entry.createdAt === 'number'
            ? entry.createdAt
            : 0;
      if (
        kind === 'insert' &&
        movedStandingOf.has(JSON.stringify([change, at]))
      ) {
        continue;
      }
      const author =
        typeof entry.author === 'string'
          ? entry.author
          : typeof entry.authorId === 'string'
            ? entry.authorId
            : 'unknown';

      const normalizedMark: Record<string, unknown> = {
        ...entry,
        at,
        author,
        change,
        kind,
      };
      marks.push(Object.freeze(normalizedMark) as AuthoredDocumentReviewMark);

      if (
        (kind === 'format' || kind === 'update') &&
        typeof entry.key === 'string'
      ) {
        if (Object.hasOwn(entry, 'after')) {
          if (entry.after === undefined) {
            delete proposed[entry.key];
          } else {
            proposed[entry.key] = entry.after;
          }
        } else if (isRecord(entry.write)) {
          if (entry.write.kind === 'set') {
            proposed[entry.key] = entry.write.value;
          } else if (
            entry.write.kind === 'unset' ||
            entry.write.kind === 'remove'
          ) {
            delete proposed[entry.key];
          }
        }
      }
    }

    for (let i = rawAuthored.length - 1; i >= 0; i -= 1) {
      const entry = rawAuthored[i];
      if (!isRecord(entry)) continue;
      const kind = typeof entry.kind === 'string' ? entry.kind : '';
      if (kind !== 'format' && kind !== 'update') continue;
      if (typeof entry.key === 'string') {
        const beforeVal = Object.hasOwn(entry, 'before')
          ? entry.before
          : isRecord(entry.prev) && Object.hasOwn(entry.prev, entry.key)
            ? entry.prev[entry.key]
            : undefined;
        accepted[entry.key] = beforeVal;
      } else if (isRecord(entry.prev)) {
        for (const [pk, pv] of Object.entries(entry.prev)) {
          accepted[pk] = pv;
        }
      }
    }
  }

  return Object.freeze({
    accepted: Object.freeze(accepted),
    marks: Object.freeze(marks),
    proposed: Object.freeze(proposed),
  });
};

const isNodeExcludedInProjection = (
  node: Descendant,
  projection: 'accepted' | 'proposed'
): boolean => {
  const raw = (node as Record<string, unknown>).authored;
  if (!Array.isArray(raw)) return false;
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    if (projection === 'accepted' && entry.kind === 'insert') return true;
    if (projection === 'proposed' && entry.kind === 'delete') return true;
  }
  return false;
};

interface LeafSpan {
  readonly end: number;
  readonly path: Path;
  readonly start: number;
  readonly textLen: number;
}

const collectLinearLeaves = (
  nodes: readonly Descendant[],
  projection?: 'accepted' | 'proposed'
): LeafSpan[] => {
  const spans: LeafSpan[] = [];
  let cursor = 0;

  const walk = (list: readonly Descendant[], prefix: Path): void => {
    for (let i = 0; i < list.length; i += 1) {
      const node = list[i];
      if (projection && isNodeExcludedInProjection(node, projection)) continue;
      const path = [...prefix, i];
      if (TextApi.isText(node)) {
        const len = node.text.length;
        spans.push({ end: cursor + len, path, start: cursor, textLen: len });
        cursor += len;
      } else if (ElementApi.isElement(node)) {
        walk(node.children, path);
        if (prefix.length === 0) cursor += 1;
      }
    }
  };
  walk(nodes, []);
  return spans;
};

const pathEquals = (a: Path, b: Path): boolean =>
  a.length === b.length && a.every((v, idx) => v === b[idx]);

const EMPTY_LOCATION_MAP: ProjectedLocationMap = Object.freeze({
  mapPoint: () => null,
  path: () => null,
  range: () => null,
});

const buildRootLocationMap = (
  storedNodes: readonly Descendant[],
  projectedNodes: readonly Descendant[],
  projection: 'accepted' | 'proposed'
): ProjectedLocationMap => {
  const survivingStored = collectLinearLeaves(storedNodes, projection);
  const projectedLeaves = collectLinearLeaves(projectedNodes);
  const totalProjectedLen = projectedLeaves.at(-1)?.end ?? 0;

  // Map top-level stored block index -> projected block index
  const blockIndexMap = new Map<number, number>();
  let projBlockIdx = 0;
  for (let i = 0; i < storedNodes.length; i += 1) {
    if (
      !isNodeExcludedInProjection(storedNodes[i], projection) &&
      projBlockIdx < projectedNodes.length
    ) {
      blockIndexMap.set(i, projBlockIdx);
      projBlockIdx += 1;
    }
  }

  const linearOffsetToProjectedPoint = (
    linearOffset: number,
    root?: RootKey
  ): Point | null => {
    const last = projectedLeaves.at(-1);
    if (!last) return null;
    const clamped = Math.max(0, Math.min(linearOffset, totalProjectedLen));
    for (const span of projectedLeaves) {
      if (clamped <= span.end) {
        return {
          ...(root && root !== MAIN_ROOT_KEY ? { root } : {}),
          offset: Math.max(0, Math.min(clamped - span.start, span.textLen)),
          path: span.path,
        };
      }
    }
    return {
      ...(root && root !== MAIN_ROOT_KEY ? { root } : {}),
      offset: last.textLen,
      path: last.path,
    };
  };

  const storedPointToLinear = (
    point: Point
  ): { linear: number; survived: boolean } | null => {
    for (const span of survivingStored) {
      if (pathEquals(span.path, point.path)) {
        const off = Math.max(0, Math.min(point.offset, span.textLen));
        return { linear: span.start + off, survived: true };
      }
    }
    for (const span of survivingStored) {
      const cmp = PointApi.compare(
        { offset: point.offset, path: point.path },
        { offset: 0, path: span.path }
      );
      if (cmp <= 0) {
        return { linear: span.start, survived: false };
      }
    }
    const last = survivingStored.at(-1);
    if (!last) return null;
    return { linear: last.end, survived: false };
  };

  const mapPoint = (point: Point): Point | null => {
    const pos = storedPointToLinear(point);
    if (!pos) return null;
    return linearOffsetToProjectedPoint(pos.linear, point.root);
  };

  const mapPath = (storedPath: Path): Path | null => {
    if (storedPath.length === 0) return [];
    const mappedTop = blockIndexMap.get(storedPath[0]);
    if (mappedTop === undefined) return null;
    return [mappedTop, ...storedPath.slice(1)];
  };

  const mapRange = (range: Range): Range | null => {
    const [start, end] = RangeApi.edges(range);
    const isCollapsed = PointApi.equals(start, end);
    const s = storedPointToLinear(start);
    const e = storedPointToLinear(end);
    if (!s || !e) return null;

    if (isCollapsed) {
      if (!s.survived) return null;
      const pt = linearOffsetToProjectedPoint(s.linear, start.root);
      return pt ? { anchor: pt, focus: pt } : null;
    }

    if (!s.survived && !e.survived && s.linear === e.linear) return null;
    if (s.linear > e.linear) return null;

    const mappedStart = linearOffsetToProjectedPoint(s.linear, start.root);
    const mappedEnd = linearOffsetToProjectedPoint(e.linear, end.root);
    if (!mappedStart || !mappedEnd) return null;

    const backward = RangeApi.isBackward(range);
    return backward
      ? { anchor: mappedEnd, focus: mappedStart }
      : { anchor: mappedStart, focus: mappedEnd };
  };

  return Object.freeze({ mapPoint, path: mapPath, range: mapRange });
};

const normalizeAuthoredDiagnostics = (
  raw: ReadonlyArray<{
    code?: string;
    message: string;
    path?: readonly number[];
    type?: string | null;
  }>
): readonly DocxAuthoredProjectionDiagnostic[] =>
  Object.freeze(
    raw.map((d): DocxAuthoredProjectionDiagnostic =>
      d.code === 'authored-uncorrected'
        ? {
            code: 'authored-uncorrected',
            message: d.message,
            path: d.path ?? [],
            severity: 'warning',
            type: d.type ?? null,
          }
        : {
            code: 'authored-lossy-projection',
            message: d.message,
            severity: 'warning',
          }
    )
  );

const stripMovedStandingNodes = (
  nodes: readonly Descendant[]
): readonly Descendant[] => {
  let changed = false;
  const next = nodes.map((node) => {
    let updated: Record<string, unknown> | null = null;
    if ('authored' in node && Array.isArray(node.authored)) {
      const movedOf = new Set<string>();
      for (const entry of node.authored) {
        if (
          isRecord(entry) &&
          entry.kind === 'moved' &&
          typeof entry.of === 'string'
        ) {
          movedOf.add(entry.of);
        }
      }
      const filtered = node.authored.filter((entry) => {
        if (!isRecord(entry)) return true;
        const kind = typeof entry.kind === 'string' ? entry.kind : '';
        if (kind === 'moved' || kind === 'joined' || kind === 'held') {
          return false;
        }
        if (kind === 'insert' && movedOf.size > 0) {
          const change =
            typeof entry.change === 'string'
              ? entry.change
              : typeof entry.id === 'string'
                ? entry.id
                : '';
          const at =
            typeof entry.at === 'number'
              ? entry.at
              : typeof entry.createdAt === 'number'
                ? entry.createdAt
                : 0;
          if (movedOf.has(JSON.stringify([change, at]))) return false;
        }
        return true;
      });
      if (filtered.length !== node.authored.length) {
        updated = { ...(node as Record<string, unknown>) };
        if (filtered.length > 0) updated.authored = filtered;
        else delete updated.authored;
      }
    }
    if (ElementApi.isElement(node)) {
      const nextChildren = stripMovedStandingNodes(node.children);
      if (nextChildren !== node.children) {
        updated = {
          ...(updated ?? node),
          children: nextChildren,
        };
      }
    }
    if (updated) {
      changed = true;
      return updated as unknown as Descendant;
    }
    return node;
  });
  return changed ? next : nodes;
};

const stripMovedStandingDocument = (document: DocumentValue): DocumentValue => {
  const nextChildren = stripMovedStandingNodes(document.children);
  let nextRoots = document.roots;
  if (document.roots) {
    let rootsChanged = false;
    const mapped: Record<string, readonly Descendant[]> = {};
    for (const [k, v] of Object.entries(document.roots)) {
      const nv = stripMovedStandingNodes(v);
      if (nv !== v) rootsChanged = true;
      mapped[k] = nv;
    }
    if (rootsChanged) nextRoots = mapped;
  }
  if (nextChildren === document.children && nextRoots === document.roots) {
    return document;
  }
  return deriveDocumentValue(document, {
    children: nextChildren,
    ...(nextRoots !== undefined ? { roots: nextRoots } : {}),
  });
};

const createNativeAuthoredCapability = (): NativeAuthoredDocumentCapability =>
  Object.freeze({
    projectDecided: (document, projection) => {
      const result = projectAuthoredDocument(
        stripMovedStandingDocument(document),
        { projection }
      );
      const normalized = normalizeAuthoredDiagnostics(result.diagnostics);
      const diagnostics =
        result.pending > 0 &&
        !normalized.some((d) => d.code === 'authored-lossy-projection')
          ? Object.freeze([
              ...normalized,
              Object.freeze({
                code: 'authored-lossy-projection' as const,
                message:
                  'Pending review changes were resolved by the requested projection.',
                severity: 'warning' as const,
              }),
            ])
          : normalized;
      return Object.freeze({
        diagnostics,
        document: result.document,
        ok: true,
        pending: result.pending,
      });
    },
    projectLocationMap: (stored, projected, projection) => {
      const cache = new Map<RootKey, ProjectedLocationMap>();
      return (root: RootKey) => {
        const existing = cache.get(root);
        if (existing) return existing;
        const storedNodes = readNamedRootChildren(stored, root);
        const projectedNodes = readNamedRootChildren(projected, root);
        if (!storedNodes || !projectedNodes) {
          cache.set(root, EMPTY_LOCATION_MAP);
          return EMPTY_LOCATION_MAP;
        }
        const map = buildRootLocationMap(
          storedNodes,
          projectedNodes,
          projection
        );
        cache.set(root, map);
        return map;
      };
    },
    repairWithChange: <D extends DocumentValue>(
      document: D,
      compiled?: CompiledEditorSchema,
      options?: Readonly<{ elementIds?: 'keep' | 'mint' }>
    ) => {
      if (compiled) {
        const schemaApi = createDetachedEditorSchema(compiled, document);
        const { document: fitted } = schemaApi.fitDocumentWithReport(document, {
          elementIds: options?.elementIds,
        });
        return Object.freeze({
          change: Object.freeze({ empty: true }),
          document: fitted as D,
        });
      }
      return Object.freeze({
        change: Object.freeze({ empty: true }),
        document,
      });
    },
    reviewOf: computeNodeReview,
  });

const SHARED_AUTHORED_CAPABILITY = createNativeAuthoredCapability();

export const getEditorAuthoredDocumentCapability = (
  editor: Editor
): NativeAuthoredDocumentCapability | undefined => {
  const ed = editor as unknown as {
    readonly getPort?: (token: unknown) => unknown;
    readonly kit?: { readonly pluginsByKey?: ReadonlyMap<string, unknown> };
  };
  if (
    ed.kit?.pluginsByKey?.has('authored') ||
    ed.getPort?.(AuthoredPolicyPort)
  ) {
    return SHARED_AUTHORED_CAPABILITY;
  }
  return undefined;
};

export type AdaptedPlugin = Readonly<{
  enabled?: boolean;
  formats?: Readonly<Record<string, unknown>>;
  handle: { readonly key: string };
  initialState: Readonly<Record<string, unknown>>;
  key: string;
  name: string;
  spec: Record<string, unknown>;
}>;

type CompiledModelBinding = Readonly<{
  elementPropertyKeys: readonly string[];
  elementType: string | null;
  kind: 'element' | 'mark' | 'none';
  name: string;
  propertyKey: string | null;
  schema: Readonly<{
    key?: string;
    type?: string;
  }>;
}>;

export type CompiledPlateModel = Readonly<{
  bindings: readonly CompiledModelBinding[];
  byKey: Readonly<Record<string, CompiledModelBinding | undefined>>;
  byName: Readonly<Record<string, CompiledModelBinding | undefined>>;
  byType: Readonly<Record<string, CompiledModelBinding | undefined>>;
  revision: object;
}>;

export type PlateRuntime = Readonly<{
  model: CompiledPlateModel;
  pluginList: readonly AdaptedPlugin[];
  plugins: Readonly<Record<string, AdaptedPlugin | undefined>>;
}>;

const KNOWN_STANDARD_BINDINGS: Readonly<
  Record<
    string,
    Readonly<{
      elementPropertyKeys?: readonly string[];
      elementType?: string;
      kind: 'element' | 'mark' | 'none';
      propertyKey?: string;
    }>
  >
> = {
  audio: { elementType: 'audio', kind: 'element' },
  backgroundColor: { kind: 'mark', propertyKey: 'backgroundColor' },
  blockquote: { elementType: 'blockquote', kind: 'element' },
  board: { elementType: 'board', kind: 'element' },
  bold: { kind: 'mark', propertyKey: 'bold' },
  bookmark: {
    elementPropertyKeys: ['bookmark'],
    kind: 'none',
    propertyKey: 'bookmark',
  },
  callout: { elementType: 'callout', kind: 'element' },
  code: { kind: 'mark', propertyKey: 'code' },
  codeBlock: { elementType: 'codeBlock', kind: 'element' },
  color: { kind: 'mark', propertyKey: 'color' },
  column: { elementType: 'column', kind: 'element' },
  columnGroup: { elementType: 'columnGroup', kind: 'element' },
  database: { elementType: 'database', kind: 'element' },
  date: { elementType: 'date', kind: 'element' },
  details: { elementType: 'details', kind: 'element' },
  detailsSummary: { elementType: 'detailsSummary', kind: 'element' },
  equation: { elementType: 'equation', kind: 'element' },
  field: { elementType: 'field', kind: 'element' },
  file: { elementType: 'file', kind: 'element' },
  fontFamily: { kind: 'mark', propertyKey: 'fontFamily' },
  fontSize: { kind: 'mark', propertyKey: 'fontSize' },
  footnote: { elementType: 'footnoteReference', kind: 'element' },
  footnoteDefinition: { elementType: 'footnoteDefinition', kind: 'element' },
  footnoteReference: { elementType: 'footnoteReference', kind: 'element' },
  heading: { elementType: 'heading', kind: 'element' },
  highlight: { kind: 'mark', propertyKey: 'highlight' },
  horizontalRule: { elementType: 'horizontalRule', kind: 'element' },
  image: { elementType: 'image', kind: 'element' },
  indent: {
    elementPropertyKeys: [
      'indent',
      'indentStart',
      'indentEnd',
      'firstLineIndent',
      'tabStops',
    ],
    kind: 'none',
    propertyKey: 'indent',
  },
  inlineEquation: { elementType: 'inlineEquation', kind: 'element' },
  italic: { kind: 'mark', propertyKey: 'italic' },
  kbd: { kind: 'mark', propertyKey: 'kbd' },
  lineHeight: {
    elementPropertyKeys: ['lineHeight', 'spaceBefore', 'spaceAfter'],
    kind: 'none',
    propertyKey: 'lineHeight',
  },
  link: { elementType: 'link', kind: 'element' },
  list: {
    elementPropertyKeys: [
      'listType',
      'listStyle',
      'listId',
      'listRestart',
      'listLevels',
      'checked',
    ],
    kind: 'none',
    propertyKey: 'listType',
  },
  lock: {
    elementPropertyKeys: ['locked'],
    kind: 'none',
    propertyKey: 'locked',
  },
  mediaEmbed: { elementType: 'mediaEmbed', kind: 'element' },
  mention: { elementType: 'mention', kind: 'element' },
  pageFlow: {
    elementPropertyKeys: [
      'keepWithNext',
      'keepLinesTogether',
      'pageBreakBefore',
      'widowControl',
    ],
    kind: 'none',
    propertyKey: 'keepWithNext',
  },
  paragraph: { elementType: 'paragraph', kind: 'element' },
  reference: { elementType: 'reference', kind: 'element' },
  script: { kind: 'mark', propertyKey: 'script' },
  strikethrough: { kind: 'mark', propertyKey: 'strikethrough' },
  table: { elementType: 'table', kind: 'element' },
  tableCell: { elementType: 'tableCell', kind: 'element' },
  tableRow: { elementType: 'tableRow', kind: 'element' },
  textAlign: {
    elementPropertyKeys: ['textAlign'],
    kind: 'none',
    propertyKey: 'textAlign',
  },
  toc: { elementType: 'toc', kind: 'element' },
  underline: { kind: 'mark', propertyKey: 'underline' },
  upload: { elementType: 'upload', kind: 'element' },
  video: { elementType: 'video', kind: 'element' },
};

const runtimeCache = new WeakMap<object, PlateRuntime>();

const extractPluginBinding = (
  key: string,
  spec: Record<string, unknown>
): CompiledModelBinding => {
  const known = KNOWN_STANDARD_BINDINGS[key];
  const nodeSpec = isRecord(spec.node) ? spec.node : undefined;
  let resolvedSchema: Record<string, unknown> | undefined;
  if (isRecord(spec.schema)) {
    resolvedSchema = spec.schema;
  } else if (typeof spec.schema === 'function') {
    try {
      const fnResult = (
        spec.schema as (ctx: Record<string, unknown>) => unknown
      )({
        plugins: {
          blockContent: () => ({}),
          inlineContent: () => ({}),
        },
        targetElementTypes: [],
      });
      if (isRecord(fnResult)) resolvedSchema = fnResult;
    } catch {
      resolvedSchema = undefined;
    }
  }
  const schemaSpec = resolvedSchema;
  const elSchema =
    schemaSpec && isRecord(schemaSpec.element) ? schemaSpec.element : undefined;
  const propsSchema =
    schemaSpec && isRecord(schemaSpec.properties)
      ? schemaSpec.properties
      : undefined;

  let elementType: string | null = null;
  if (known?.kind === 'none') {
    elementType = null;
  } else if (typeof nodeSpec?.type === 'string') {
    elementType = nodeSpec.type;
  } else if (typeof elSchema?.type === 'string') {
    elementType = elSchema.type;
  } else if (elSchema) {
    elementType = key;
  } else if (known?.elementType) {
    ({ elementType } = known);
  }

  let kind: 'element' | 'mark' | 'none' = known?.kind ?? 'none';
  let propertyKey: string | null = known?.propertyKey ?? null;
  const elementPropertyKeys: string[] = [...(known?.elementPropertyKeys ?? [])];

  if (elementType) {
    kind = 'element';
  } else if (schemaSpec?.mark !== undefined || nodeSpec?.isLeaf === true) {
    kind = 'mark';
    propertyKey ??= key;
  }
  if (propsSchema) {
    const keys = Object.keys(propsSchema);
    for (const k of keys) {
      if (!elementPropertyKeys.includes(k)) elementPropertyKeys.push(k);
    }
    if (propertyKey === null && keys.length > 0) {
      propertyKey = keys.includes(key) ? key : keys[0];
    }
  }

  return Object.freeze({
    elementPropertyKeys: Object.freeze(elementPropertyKeys),
    elementType,
    kind,
    name: key,
    propertyKey,
    schema: Object.freeze({
      ...(propertyKey ? { key: propertyKey } : {}),
      ...(elementType ? { type: elementType } : {}),
    }),
  });
};

type ResolvedPluginFormatBlock = Readonly<{
  formats: Readonly<Record<string, unknown>>;
  targetPluginKey?: string;
}>;

const resolvePluginFormatBlocks = (
  spec: Record<string, unknown>,
  binding: CompiledModelBinding,
  handle?: unknown
): readonly ResolvedPluginFormatBlock[] => {
  const defineFormatsFn = (first: unknown, second?: unknown): unknown => {
    if (second !== undefined && isRecord(second)) {
      let targetPluginKey: string | undefined;
      if (typeof first === 'string') {
        targetPluginKey = first;
      } else if (isRecord(first)) {
        targetPluginKey =
          typeof first.key === 'string'
            ? first.key
            : typeof first.name === 'string'
              ? first.name
              : isRecord(first.handle) && typeof first.handle.key === 'string'
                ? first.handle.key
                : undefined;
      }
      return {
        __targetPluginKey: targetPluginKey,
        formats: second,
      };
    }
    return first;
  };

  const formatCtx = {
    defineFormats: defineFormatsFn,
    schema: {
      ...(binding.propertyKey ? { key: binding.propertyKey } : {}),
      ...(binding.elementType ? { type: binding.elementType } : {}),
    },
    type: binding.elementType ?? binding.name,
  };

  const collectFromRaw = (
    rawInput: unknown,
    out: ResolvedPluginFormatBlock[]
  ) => {
    let raw = rawInput;
    if (typeof raw === 'function') {
      try {
        raw = (raw as (ctx: Record<string, unknown>) => unknown)(formatCtx);
      } catch {
        raw = undefined;
      }
    }
    const items = Array.isArray(raw) ? raw : raw !== undefined ? [raw] : [];
    for (const item of items) {
      if (!isRecord(item)) continue;
      if ('__targetPluginKey' in item && isRecord(item.formats)) {
        out.push({
          formats: item.formats,
          ...(typeof item.__targetPluginKey === 'string'
            ? { targetPluginKey: item.__targetPluginKey }
            : {}),
        });
      } else {
        out.push({ formats: item });
      }
    }
  };

  const out: ResolvedPluginFormatBlock[] = [];
  if (handle && typeof handle === 'object') {
    const extFns = getPluginExtendFns(handle as AnyPluginHandle);
    // Walk extend layers latest-first so .extend({ formats }) overrides base formats
    for (let i = extFns.length - 1; i >= 0; i -= 1) {
      try {
        const res = extFns[i](formatCtx);
        if (isRecord(res) && res.formats !== undefined) {
          collectFromRaw(res.formats, out);
        }
      } catch {
        // Ignore extend functions that require live editor context
      }
    }
  }
  if (out.length === 0) {
    collectFromRaw(spec.formats, out);
  }
  return out;
};

const resolvePluginFormats = (
  spec: Record<string, unknown>,
  binding: CompiledModelBinding,
  handle?: unknown
): Readonly<Record<string, unknown>> | undefined => {
  const blocks = resolvePluginFormatBlocks(spec, binding, handle);
  const own = blocks.find((b) => !b.targetPluginKey);
  return own?.formats;
};

export const getPlateRuntime = (editor: Editor): PlateRuntime => {
  const owner = getEditorRuntimeOwner(editor);
  const cached = runtimeCache.get(owner);
  if (cached) return cached;

  const ed = owner as unknown as {
    readonly kit?: {
      readonly pluginsOrdered?: ReadonlyArray<{
        readonly handle?: {
          readonly key: string;
          readonly spec?: Record<string, unknown>;
        };
        readonly initialState?: Record<string, unknown>;
        readonly key?: string;
        readonly options?: Record<string, unknown>;
      }>;
    };
  };

  const entries = ed.kit?.pluginsOrdered ?? [];
  const pluginList: AdaptedPlugin[] = [];
  const plugins: Record<string, AdaptedPlugin> = {};
  const bindings: CompiledModelBinding[] = [];
  const byKey: Record<string, CompiledModelBinding> = {};
  const byName: Record<string, CompiledModelBinding> = {};
  const byType: Record<string, CompiledModelBinding> = {};

  for (const entry of entries) {
    const { handle } = entry;
    const key = entry.key ?? handle?.key;
    if (!key) continue;
    const spec = isRecord(handle?.spec) ? handle.spec : {};
    const binding = extractPluginBinding(key, spec);
    const formats = resolvePluginFormats(spec, binding, handle);

    const initialState: Record<string, unknown> = {};
    if (isRecord(spec.options)) Object.assign(initialState, spec.options);
    if (isRecord(spec.initialState)) {
      Object.assign(initialState, spec.initialState);
    }
    if (isRecord(entry.options)) {
      Object.assign(initialState, entry.options);
      if (isRecord(entry.options.initialState)) {
        Object.assign(initialState, entry.options.initialState);
      }
    }
    if (isRecord(entry.initialState)) {
      Object.assign(initialState, entry.initialState);
    }

    const adapted: AdaptedPlugin = Object.freeze({
      enabled: true,
      ...(formats ? { formats } : {}),
      handle: handle ?? { key },
      initialState: Object.freeze(initialState),
      key,
      name: key,
      spec,
    });

    pluginList.push(adapted);
    plugins[key] = adapted;
    bindings.push(binding);
    byName[key] = binding;
    if (binding.propertyKey) byKey[binding.propertyKey] = binding;
    if (binding.elementType) byType[binding.elementType] = binding;
  }

  const hasCustomParagraphDocxDecoder = pluginList.some((plugin) => {
    const raw = plugin.formats?.docx;
    if (!raw) return false;
    const list = Array.isArray(raw) ? raw : [raw];
    return list.some((entry) => isRecord(entry) && entry.node === 'paragraph');
  });

  if (
    !byName.paragraph &&
    !byType.paragraph &&
    !hasCustomParagraphDocxDecoder
  ) {
    const pBinding = extractPluginBinding('paragraph', {});
    const pPlugin: AdaptedPlugin = Object.freeze({
      enabled: true,
      handle: { key: 'paragraph' },
      initialState: Object.freeze({}),
      key: 'paragraph',
      name: 'paragraph',
      spec: {},
    });
    pluginList.push(pPlugin);
    plugins.paragraph = pPlugin;
    bindings.push(pBinding);
    byName.paragraph = pBinding;
    byType.paragraph = pBinding;
  }

  if (plugins.list && !plugins.indent) {
    const indentBinding = extractPluginBinding('indent', {});
    const listTargets = plugins.list.initialState.targetPlugins;
    const indentPlugin: AdaptedPlugin = Object.freeze({
      enabled: true,
      handle: { key: 'indent' },
      initialState: Object.freeze(
        Array.isArray(listTargets) ? { targetPlugins: listTargets } : {}
      ),
      key: 'indent',
      name: 'indent',
      spec: {},
    });
    pluginList.push(indentPlugin);
    plugins.indent = indentPlugin;
    bindings.push(indentBinding);
    byName.indent = indentBinding;
    if (indentBinding.propertyKey) {
      byKey[indentBinding.propertyKey] = indentBinding;
    }
  }

  if (plugins.table) {
    if (!byName.tableRow) {
      const rowBinding = extractPluginBinding('tableRow', {});
      byName.tableRow = rowBinding;
      byType.tableRow = rowBinding;
    }
    if (!byName.tableCell) {
      const cellBinding = extractPluginBinding('tableCell', {});
      byName.tableCell = cellBinding;
      byType.tableCell = cellBinding;
    }
  }

  const model: CompiledPlateModel = Object.freeze({
    bindings: Object.freeze(bindings),
    byKey: Object.freeze(byKey),
    byName: Object.freeze(byName),
    byType: Object.freeze(byType),
    revision: Object.freeze({}),
  });

  const runtime: PlateRuntime = Object.freeze({
    model,
    pluginList: Object.freeze(pluginList),
    plugins: Object.freeze(plugins),
  });

  runtimeCache.set(owner, runtime);
  return runtime;
};

export const getCompiledPlateModel = (editor: Editor): CompiledPlateModel =>
  getPlateRuntime(editor).model;

export const getCompiledPlatePlugin = (
  editor: Editor,
  name: string
): AdaptedPlugin | undefined => getPlateRuntime(editor).plugins[name];

export type NodeMappingContribution = Readonly<{
  declaration: Readonly<Record<string, unknown>>;
  format: string;
  owner: string;
  ownerPlugin: AdaptedPlugin;
  ownedPropertyKeys: readonly string[];
  schema: CompiledModelBinding['schema'];
  targetKind: CompiledModelBinding['kind'];
  targetKey: string | null;
  targetPlugin: string;
  targetType: string | null;
}>;

const mappingCache = new WeakMap<
  object,
  ReadonlyMap<string, readonly NodeMappingContribution[]>
>();

export const getPlateNodeMappingContributions = (
  editor: Editor,
  format: 'docx' | 'markdown' | 'plainText'
): readonly NodeMappingContribution[] => {
  const owner = getEditorRuntimeOwner(editor);
  let byFormat = mappingCache.get(owner);

  if (!byFormat) {
    const runtime = getPlateRuntime(owner);
    const map = new Map<string, NodeMappingContribution[]>();
    const docxList: NodeMappingContribution[] = [];

    for (const plugin of runtime.pluginList) {
      const binding = runtime.model.byName[plugin.name];
      if (!binding) continue;

      const formatBlocks = resolvePluginFormatBlocks(
        plugin.spec,
        binding,
        plugin.handle
      );
      const hasExplicitOwnDocx = formatBlocks.some(
        (b) => !b.targetPluginKey && b.formats.docx !== undefined
      );

      for (const block of formatBlocks) {
        const explicitDocx = block.formats.docx;
        if (explicitDocx === undefined) continue;
        const targetBinding = block.targetPluginKey
          ? runtime.model.byName[block.targetPluginKey]
          : binding;
        if (!targetBinding) continue;

        const declarations = (
          Array.isArray(explicitDocx) ? explicitDocx : [explicitDocx]
        ) as StandardDocxMappingEntry[];

        for (const decl of declarations) {
          if (!isRecord(decl)) continue;
          const targetKey =
            (typeof decl.property === 'string' ? decl.property : null) ??
            targetBinding.propertyKey ??
            (!targetBinding.elementType &&
            targetBinding.elementPropertyKeys.length === 1
              ? targetBinding.elementPropertyKeys[0]
              : null);

          if (
            targetBinding.kind === 'none' &&
            targetBinding.elementPropertyKeys.length === 0 &&
            !targetKey
          ) {
            throw new Error(
              `Plugin "${plugin.name}" declares a DOCX format mapping and must own an element type or property key.`
            );
          }

          const effectiveTargetKind =
            typeof decl.property === 'string' ? 'none' : targetBinding.kind;

          docxList.push(
            Object.freeze({
              declaration: Object.freeze({ ...decl }),
              format: 'docx',
              owner: plugin.name,
              ownerPlugin: plugin,
              ownedPropertyKeys: targetBinding.elementPropertyKeys,
              schema: targetBinding.schema,
              targetKind: effectiveTargetKind,
              targetKey,
              targetPlugin: targetBinding.name,
              targetType:
                effectiveTargetKind === 'none'
                  ? null
                  : targetBinding.elementType,
            })
          );
        }
      }

      if (!hasExplicitOwnDocx) {
        const standardDecls = getStandardDocxMappingsForPlugin(
          plugin.name,
          binding.elementType
        );
        for (const decl of standardDecls) {
          if (!isRecord(decl)) continue;
          const targetKey =
            (typeof decl.property === 'string' ? decl.property : null) ??
            binding.propertyKey ??
            (!binding.elementType && binding.elementPropertyKeys.length === 1
              ? binding.elementPropertyKeys[0]
              : null);

          docxList.push(
            Object.freeze({
              declaration: Object.freeze({ ...decl }),
              format: 'docx',
              owner: plugin.name,
              ownerPlugin: plugin,
              ownedPropertyKeys: binding.elementPropertyKeys,
              schema: binding.schema,
              targetKind: binding.kind,
              targetKey,
              targetPlugin: plugin.name,
              targetType: binding.elementType,
            })
          );
        }
      }
    }

    map.set('docx', Object.freeze(docxList) as NodeMappingContribution[]);
    byFormat = map;
    mappingCache.set(owner, byFormat);
  }

  return byFormat.get(format) ?? Object.freeze([]);
};

const nodeAt = (
  nodes: readonly Descendant[],
  path: Path
): Descendant | undefined => {
  let current: Descendant | undefined;
  let children = nodes;
  for (const index of path) {
    current = children[index];
    if (!current) return undefined;
    children = ElementApi.isElement(current) ? current.children : [];
  }
  return current;
};

export const createPluginFormatModelView = (
  document: DocumentValue,
  node: Descendant,
  path: Path,
  root: RootKey
): PluginFormatModelView => {
  const rootNodes = readNamedRootChildren(document, root) ?? [];
  const parentNode =
    path.length > 1 ? nodeAt(rootNodes, path.slice(0, -1)) : undefined;
  const index = path.at(-1) ?? 0;
  const previousSibling =
    index > 0
      ? nodeAt(rootNodes, [...path.slice(0, -1), index - 1])
      : undefined;

  return Object.freeze({
    document,
    node,
    parent: ElementApi.isElement(parentNode) ? parentNode : null,
    path,
    previousSibling: previousSibling ?? null,
    root,
  });
};

export const createPluginFormatOperationContext = (
  editor: Editor,
  model: CompiledPlateModel,
  plugins: readonly AdaptedPlugin[]
) => {
  const pluginsByName = new Map(plugins.map((p) => [p.name, p]));
  const resolveRefName = (
    ref: PluginReference | string
  ): string | undefined => {
    if (typeof ref === 'string') return ref;
    return ref.key ?? ref.name;
  };
  const registry: PluginFormatRegistry = Object.freeze({
    has: (ref) => {
      const name = resolveRefName(ref);
      return (
        name !== undefined &&
        (pluginsByName.has(name) || Boolean(model.byName[name]))
      );
    },
    type: (ref) => {
      const name = resolveRefName(ref);
      return name ? (model.byName[name]?.elementType ?? undefined) : undefined;
    },
  });

  const compiledSchema = getCompiledEditorSchema(editor);
  const detachedSchema = createDetachedEditorSchema(compiledSchema);

  return (
    plugin: AdaptedPlugin | string,
    _state: unknown,
    _operationKey: object
  ): PluginFormatContext => {
    const pluginName = typeof plugin === 'string' ? plugin : plugin.name;
    const candidate = pluginsByName.get(pluginName);
    if (!candidate) {
      throw new Error(`Plate format owner "${pluginName}" is not installed.`);
    }

    let liveState: Record<string, unknown> = { ...candidate.initialState };
    try {
      const inst = editor.plugin(candidate.handle as AnyPlugin) as unknown as {
        store?: { get?: () => unknown };
      };
      if (typeof inst?.store?.get === 'function') {
        const current = inst.store.get();
        if (isRecord(current)) liveState = { ...liveState, ...current };
      }
    } catch {
      // detached or stateless plugin
    }

    return Object.freeze({
      name: candidate.name,
      pluginState: Object.freeze(liveState),
      registry,
      schema: detachedSchema,
    });
  };
};

export const projectPlateFormatDocument = (
  editor: Editor,
  document: EditorDocumentValue,
  projection: 'accepted' | 'proposed' | undefined,
  _skipInitialAssert = false
) => {
  const resolvedProjection = resolveFormatProjection(projection);
  const authored = getEditorAuthoredDocumentCapability(editor);
  if (resolvedProjection && authored) {
    return authored.projectDecided(
      document,
      resolvedProjection,
      getCompiledEditorSchema(editor)
    );
  }
  return Object.freeze({
    diagnostics: Object.freeze(
      [] as readonly DocxAuthoredProjectionDiagnostic[]
    ),
    document,
    ok: true,
    pending: 0,
  });
};

export type FormatReadState = Readonly<{
  schema: InternalEditorSchemaApi;
  value: () => EditorDocumentValue;
}>;

export const withPlateFormatCompilation = <T>(
  options: Readonly<{
    plugins: readonly AnyPlugin[];
    schema?: EditorApplicationSchema;
  }>,
  run: (
    context: Readonly<{
      assertDocument: (document: EditorDocumentValue) => Readonly<{
        document: EditorDocumentValue;
        schema: EditorStateSchemaApi;
      }>;
      authored: NativeAuthoredDocumentCapability | undefined;
      editor: Editor;
      readDocument: <R>(
        document: EditorDocumentValue,
        projection: 'accepted' | 'proposed' | undefined,
        read: (
          state: FormatReadState,
          document: EditorDocumentValue,
          diagnostics: readonly DocxAuthoredProjectionDiagnostic[]
        ) => R
      ) => R;
      readState: <R>(read: (state: FormatReadState) => R) => R;
      schema: CompiledEditorSchema;
    }>
  ) => T
): T => {
  const kit = createKit(
    options.plugins,
    options.schema ? { schema: options.schema } : undefined
  );
  const emptyDoc: EditorDocumentValue = Object.freeze({
    children: Object.freeze([
      Object.freeze({
        children: Object.freeze([Object.freeze({ text: '' })]),
        type: 'paragraph',
      }),
    ]),
  });
  const readStateObj = () => ({
    schema: detachedSchema,
    value: () => emptyDoc,
  });
  const readFn = Object.assign(
    <R>(fn: (state: FormatReadState) => R): R => fn(readStateObj()),
    {
      children: () => emptyDoc.children,
      value: () => emptyDoc,
    }
  );
  const editor = {
    kit,
    read: readFn,
    schema: kit.schema,
  } as unknown as Editor;
  const compiled = getCompiledEditorSchema(editor);
  const detachedSchema = createDetachedEditorSchema(compiled);
  const authored = getEditorAuthoredDocumentCapability(editor);

  return run(
    Object.freeze({
      assertDocument: (document) => {
        detachedSchema.assertDocument(document);
        const owned = cloneValue(document);
        return Object.freeze({
          document: owned,
          schema: createDetachedEditorSchema(compiled, owned),
        });
      },
      authored,
      editor,
      readDocument: (document, projection, read) => {
        const projected = projectPlateFormatDocument(
          editor,
          document,
          projection
        );
        return read(
          {
            schema: detachedSchema,
            value: () => projected.document,
          },
          projected.document,
          projected.diagnostics
        );
      },
      readState: (read) =>
        read({
          schema: detachedSchema,
          value: () => emptyDoc,
        }),
      schema: compiled,
    })
  );
};
