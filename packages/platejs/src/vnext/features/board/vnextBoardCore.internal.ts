import {
  type CompiledSchema,
  ContentSlice,
  type Descendant,
  type DocumentValue,
  type Editor,
  type ElementNode,
  isElementNode,
  LockPolicyPort,
  type NodeKey,
  type Path,
  type Transaction,
} from '../../core';
import { EDITOR_INTERNALS } from '../../core/commit-pipeline';

const NANOID_ALPHABET =
  'useandom-26T198340PX75pxJACKVERYMINDBUSHWOLF_GQZbfghjklqvwyzrict';

export const boardNanoid = (size = 21): string => {
  const bytes = new Uint8Array(size);
  const cryptoObj = (
    globalThis as {
      crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array };
    }
  ).crypto;
  if (cryptoObj?.getRandomValues) {
    cryptoObj.getRandomValues(bytes);
  } else {
    for (let i = 0; i < size; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let id = '';
  for (let i = 0; i < size; i++) {
    id += NANOID_ALPHABET[bytes[i] & 63];
  }
  return id;
};

export type BoardUniqueHolder = Readonly<{
  key: NodeKey;
  path: Path;
  root: string;
}>;

export type BoardPresentationToken = Readonly<{ __boardPresentation: true }>;

const PRESENTATION_TOKENS = new WeakMap<object, BoardPresentationToken>();

const canonicalBoardEditor = (editor: object): object => {
  let cur: unknown = editor;

  for (
    let depth = 0;
    depth < 16 && cur && typeof cur === 'object';
    depth += 1
  ) {
    const parent = EDITOR_INTERNALS.get(cur as Editor)?.parentEditor;

    if (parent && typeof parent === 'object' && parent !== cur) {
      cur = parent;
      continue;
    }
    const wrapped = (cur as { readonly editor?: unknown }).editor;

    if (wrapped && typeof wrapped === 'object' && wrapped !== cur) {
      cur = wrapped;
      continue;
    }
    break;
  }

  return cur && typeof cur === 'object' ? cur : editor;
};

export const getBoardPresentationToken = (
  editor: object
): BoardPresentationToken => {
  const canonical = canonicalBoardEditor(editor);
  let token = PRESENTATION_TOKENS.get(canonical);

  if (!token) {
    token = Object.freeze({ __boardPresentation: true as const });
    PRESENTATION_TOKENS.set(canonical, token);
  }

  return token;
};

export const readNamedRootChildren = (
  roots: Readonly<Record<string, readonly Descendant[]>> | undefined,
  name: string
): readonly Descendant[] | undefined =>
  roots && Object.hasOwn(roots, name) ? roots[name] : undefined;

export const getBoardShapeId = (node: ElementNode): string => {
  if (typeof node.shapeId === 'string' && node.shapeId.length > 0) {
    return node.shapeId;
  }
  if (typeof node.id === 'string' && node.id.length > 0) {
    return node.id;
  }

  return '';
};

interface CachedShapeEntry {
  readonly node: ElementNode;
  readonly path: Path;
  readonly root: string;
}

const SHAPE_INDEX_BY_DOC = new WeakMap<
  DocumentValue,
  Map<string, CachedShapeEntry>
>();

const buildShapeIndex = (doc: DocumentValue): Map<string, CachedShapeEntry> => {
  const index = new Map<string, CachedShapeEntry>();
  const { roots } = doc;

  if (roots) {
    for (const rootName of Object.keys(roots)) {
      if (!Object.hasOwn(roots, rootName)) continue;
      const list = roots[rootName];

      if (!Array.isArray(list)) continue;
      for (let i = 0; i < list.length; i += 1) {
        const child = list[i];

        if (!isElementNode(child)) continue;
        const id = getBoardShapeId(child);

        if (id && !index.has(id)) {
          index.set(id, { node: child, path: [i], root: rootName });
        }
      }
    }
  }

  return index;
};

const getShapeIndex = (doc: DocumentValue): Map<string, CachedShapeEntry> => {
  let index = SHAPE_INDEX_BY_DOC.get(doc);

  if (!index) {
    index = buildShapeIndex(doc);
    SHAPE_INDEX_BY_DOC.set(doc, index);
  }

  return index;
};

export type BoardStateLike = Readonly<{
  getValue?: () => DocumentValue;
  key?: (node: Descendant) => NodeKey | string | null;
  nodes: {
    readonly get: (
      at: any,
      opts?: any
    ) => readonly [Descendant, Path] | undefined;
  };
  root?: (name: string) => readonly Descendant[];
  schema: CompiledSchema;
  value?: () => DocumentValue;
}>;

const readDocOf = (reader: BoardStateLike): DocumentValue | null => {
  if (typeof reader.getValue === 'function') return reader.getValue();
  if (typeof reader.value === 'function') return reader.value();

  return null;
};

export const readTxRootChildren = (
  reader: BoardStateLike,
  name: string
): readonly Descendant[] => {
  if (typeof reader.root === 'function') return reader.root(name);

  return readNamedRootChildren(readDocOf(reader)?.roots, name) ?? [];
};

export const withSliceContent = (
  slice: ContentSlice,
  content: readonly Descendant[]
): ContentSlice =>
  ContentSlice.closed(content, {
    ...(slice.records ? { records: slice.records } : {}),
    ...(slice.roots ? { roots: slice.roots } : {}),
  });

const resolveKeyOf = (
  reader: BoardStateLike,
  node: ElementNode,
  path: Path,
  root: string
): NodeKey => {
  if (typeof reader.key === 'function') {
    const k = reader.key(node);

    if (k !== null && k !== undefined && k !== '') {
      return String(k);
    }
  }

  return `${root}:${path.join(',')}`;
};

/**
 * O(1)-amortized lookup of a board member by `shapeId` across named roots.
 */
export const findUniqueShapeHolder = (
  reader: BoardStateLike,
  id: string
): readonly [BoardUniqueHolder, ElementNode] | undefined => {
  if (!id) return undefined;
  const doc = readDocOf(reader);

  if (!doc) return undefined;
  const hit = getShapeIndex(doc).get(id);

  if (!hit) return undefined;
  const key = resolveKeyOf(reader, hit.node, hit.path, hit.root);

  return [{ key, path: hit.path, root: hit.root }, hit.node] as const;
};

export const isBoardSchemaObject = (
  schema: CompiledSchema,
  node: Descendant
): boolean => {
  if (!isElementNode(node)) return false;
  const def = schema.element(node.type) as
    | { readonly object?: boolean }
    | undefined;

  return def?.object === true;
};

export const isBoardSchemaVoid = (
  schema: CompiledSchema,
  node: Descendant
): boolean => isElementNode(node) && schema.isVoid(node.type);

export const getBoardSchemaPropertyDef = (
  schema: CompiledSchema,
  type: string,
  key: string
): Record<string, unknown> | undefined => {
  const raw = schema.property?.(type, key) as
    | Record<string, unknown>
    | undefined;

  if (raw) return raw;
  const el = schema.element(type) as
    | { readonly properties?: Readonly<Record<string, unknown>> }
    | undefined;
  const prop =
    el?.properties && Object.hasOwn(el.properties, key)
      ? el.properties[key]
      : undefined;

  return prop && typeof prop === 'object'
    ? (prop as Record<string, unknown>)
    : undefined;
};

export const getBoardPropertyDefault = (
  schema: CompiledSchema,
  type: string,
  key: string
): unknown => {
  const def = getBoardSchemaPropertyDef(schema, type, key);

  if (!def) return undefined;
  if ('default' in def) return def.default;
  if (
    def.value &&
    typeof def.value === 'object' &&
    'default' in (def.value as Record<string, unknown>)
  ) {
    return (def.value as Record<string, unknown>).default;
  }

  return undefined;
};

export const getBoardNodeProperty = (
  schema: CompiledSchema,
  node: ElementNode,
  key: string
): unknown => {
  const raw = (node as Record<string, unknown>)[key];

  return raw !== undefined
    ? raw
    : getBoardPropertyDefault(schema, node.type, key);
};

export const createBoardNode = (
  schema: CompiledSchema,
  type: string,
  props: Readonly<Record<string, unknown>>,
  children?: readonly Descendant[]
): ElementNode => {
  const elDef = schema.element(type) as
    | {
        readonly properties?: Readonly<Record<string, unknown>>;
        readonly void?: boolean;
      }
    | undefined;
  const defaults: Record<string, unknown> = {};

  if (elDef?.properties) {
    for (const [key, spec] of Object.entries(elDef.properties)) {
      if (props[key] !== undefined) continue;
      if (spec && typeof spec === 'object') {
        const rec = spec as Record<string, unknown>;

        if ('default' in rec && rec.default !== undefined) {
          defaults[key] = rec.default;
        } else if (
          rec.value &&
          typeof rec.value === 'object' &&
          'default' in (rec.value as Record<string, unknown>)
        ) {
          defaults[key] = (rec.value as Record<string, unknown>).default;
        }
      }
    }
  }

  const isVoid = schema.isVoid(type) || elDef?.void === true;
  const resolvedChildren: readonly Descendant[] =
    children && children.length > 0
      ? [...children]
      : isVoid
        ? [{ text: '' }]
        : [{ children: [{ text: '' }], type: 'paragraph' }];

  return {
    ...defaults,
    ...props,
    children: resolvedChildren,
    type,
  };
};

export const getBoardMemberTypes = (editor: Editor): readonly string[] => {
  const out = new Set<string>();
  const boardEntry = editor.kit.pluginsByKey.get('board');
  const rawTargets = (
    boardEntry?.handle.spec as
      | { readonly targetPlugins?: readonly unknown[] }
      | undefined
  )?.targetPlugins;

  if (Array.isArray(rawTargets)) {
    for (const target of rawTargets) {
      if (typeof target === 'string') {
        if (editor.kit.pluginsByKey.has(target)) out.add(target);
      } else if (target && typeof target === 'object') {
        const rec = target as {
          readonly handle?: {
            readonly key?: string;
            readonly spec?: { readonly node?: { readonly type?: string } };
          };
          readonly key?: string;
          readonly spec?: { readonly node?: { readonly type?: string } };
        };
        const key = rec.handle?.key ?? rec.key;
        const entry = key ? editor.kit.pluginsByKey.get(key) : undefined;

        if (entry) {
          const type = entry.handle.spec.node?.type ?? entry.handle.key;

          if (type) out.add(type);
        }
      }
    }
  }

  for (const entry of editor.kit.pluginsOrdered) {
    const spec = entry.handle.spec as {
      readonly __isBoardShape?: boolean;
      readonly node?: { readonly type?: string };
    };
    const type = spec.node?.type ?? entry.handle.key;

    if (
      spec.__isBoardShape ||
      type === 'boardNote' ||
      type === 'boardGeo' ||
      type === 'boardText' ||
      type === 'boardArrow' ||
      type === 'boardFrame' ||
      type === 'boardStroke' ||
      type === 'boardImage'
    ) {
      out.add(type);
    }
  }

  return [...out];
};

export const hasBoardLockPolicy = (editor: Editor): boolean =>
  editor.getPort(LockPolicyPort) !== undefined;

export const isBoardRootLocked = (editor: Editor, root: string): boolean =>
  Boolean(editor.getPort(LockPolicyPort)?.isRootLocked(root));

export const isBoardPathLocked = (
  editor: Editor,
  path: Path,
  root?: string
): boolean => Boolean(editor.getPort(LockPolicyPort)?.isPathLocked(path, root));

export const resolveTxKey = (tx: Transaction, node: ElementNode): NodeKey =>
  tx.key(node) as NodeKey;
