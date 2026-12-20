import { chunkedGet, getDocMainChunks, snapshotDocument } from './chunk-list';
import { getNodeAt, isSafeObjectKey, pathCompare } from './clone';
import {
  DESTROYED_DOC_VALUE,
  EDITOR_INTERNALS,
  type EditorSurfaceRuntime,
  getDocRootNodes,
} from './commit-pipeline';
import type { EditorRead, EditorReadView } from './editor-types';
import { readPersistedStateField } from './persistence';
import { withPluginProperties } from './plugin-properties';
import { isString } from './plugin-utils';
import { resolveSelectionRoot } from './selection-root';
import { getNodeAtDoc } from './steps';
import type { RecordCollectionRef } from './tx-types';
import type {
  Descendant,
  DocumentValue,
  ElementNode,
  Path,
  ReadView,
} from './types';
import { isTextNode } from './types';

const getOwn = <T>(
  o: Readonly<Record<string, T>> | undefined,
  k: string
): T | undefined => (o && Object.hasOwn(o, k) ? o[k] : undefined);

export function extractLeafMarks(
  leaf: Descendant | null
): Record<string, unknown> | null {
  if (!leaf || !isTextNode(leaf)) return null;
  let out: Record<string, unknown> | null = null;
  for (const k in leaf) {
    if (k === 'text' || !Object.hasOwn(leaf, k)) continue;
    const v = (leaf as Readonly<Record<string, unknown>>)[k];
    if (v !== undefined && v !== false) {
      (out ??= {})[k] = v;
    }
  }
  return out;
}

export function readMiddleware(rt: EditorSurfaceRuntime) {
  return <A, R>(name: string, arg: A, base: (resolved: unknown) => R): R =>
    rt.hasReadMiddleware(name)
      ? rt.runWithReadMiddleware(name, arg, base)
      : base(arg);
}

export function selectionInScope(selectionRoot?: string) {
  return ({ selection }: ReadView) =>
    selectionRoot === undefined ||
    (resolveSelectionRoot(selection) ?? 'main') === selectionRoot;
}

export function createKernelRead(
  rt: EditorSurfaceRuntime,
  selectionRoot = rt.scopedRoot
): EditorRead {
  const { scopedRoot } = rt;
  const withReadMw = readMiddleware(rt);
  const isSelectionInScope = selectionInScope(selectionRoot);
  const getSel = () => {
    const view = rt.getProjectedRead();
    return isSelectionInScope(view) ? view.selection : null;
  };

  const fastChunks = (root?: string) => {
    const targetRoot = root ?? scopedRoot;
    return !rt.isDestroyed() &&
      !rt.isProjected() &&
      !rt.hasReadMiddleware('children') &&
      (targetRoot === undefined || targetRoot === 'main')
      ? getDocMainChunks(rt.getSession().valueRef)
      : null;
  };

  const resolveCollection = (collection: RecordCollectionRef) => {
    const key = isString(collection)
      ? collection
      : String(collection?.key ?? collection?.name ?? '');
    return isSafeObjectKey(key)
      ? getOwn(rt.getProjectedRead().records, key)
      : undefined;
  };

  const getRecord = (collection: RecordCollectionRef, id?: string) => {
    const col = resolveCollection(collection);
    return id === undefined ? col : getOwn(col, id);
  };

  const sessionNum = (k: 'docVersion' | 'selectionVersion' | 'version') => () =>
    rt.isDestroyed() ? 0 : rt.getSession()[k];
  const getVersion = sessionNum('version');

  const read = Object.assign(
    (<T>(fn: (state: EditorRead) => T): T => fn(read)) as EditorRead,
    {
      blockAt: (index: number, root?: string) => {
        if (rt.isDestroyed()) return null;
        const c = fastChunks(root);
        return (c ? chunkedGet(c, index) : read.children(root)[index]) ?? null;
      },
      blockCount: (root?: string) =>
        rt.isDestroyed()
          ? 0
          : (fastChunks(root)?.length ?? read.children(root).length),
      children: (root?: string) =>
        withReadMw(
          'children',
          root,
          (resolvedRoot: unknown): readonly Descendant[] => {
            const targetRoot = isString(resolvedRoot)
              ? resolvedRoot
              : resolvedRoot === undefined
                ? scopedRoot
                : undefined;
            const v = rt.getProjectedRead();
            return getDocRootNodes(
              v,
              targetRoot === 'main' ? undefined : targetRoot
            );
          }
        ),
      chunks: fastChunks,
      docVersion: sessionNum('docVersion'),

      getField: <T = unknown>(field: {
        readonly collab?: string;
        readonly initial: () => T;
        readonly key?: string;
        readonly persist?: {
          readonly decode?: (raw: unknown) => T;
          readonly encode?: (value: T) => unknown;
        };
      }): T => {
        if (rt.isDestroyed()) return field.initial();
        const key = isString(field.key) ? field.key : undefined;
        if (key && (field.persist !== undefined || field.collab === 'shared')) {
          return readPersistedStateField(
            rt.getProjectedRead(),
            key,
            field,
            'read'
          );
        }
        const { stateFields } = rt.getSession();
        return stateFields.has(field)
          ? (stateFields.get(field) as T)
          : field.initial();
      },

      key: (at: Path | Descendant | string, root?: string) => {
        if (rt.isDestroyed() || isString(at)) return null;
        const target = Array.isArray(at)
          ? read.node(at as Path, root)
          : (at as Descendant);
        return target ? rt.getSession().getNodeKey(target) : null;
      },
      lastCommit: rt.getLastCommit,

      marks: () => {
        const view = rt.getProjectedRead();
        if (!isSelectionInScope(view)) return null;
        if (view.storedMarks !== null) return view.storedMarks;
        const sel = view.selection;
        if (sel?.kind !== 'text') return null;
        const start =
          pathCompare(sel.anchor.path, sel.focus.path) <= 0
            ? sel.anchor
            : sel.focus;
        return extractLeafMarks(read.node(start.path, sel.root));
      },
      meta: () => rt.getProjectedRead().meta,
      node: (at: Path, root?: string) =>
        rt.isDestroyed()
          ? null
          : fastChunks(root)
            ? getNodeAtDoc(rt.getSession().valueRef, at, undefined)
            : getNodeAt(read.children(root), at),

      persisted: (persistedOpts?: { readonly selection?: boolean }) => ({
        document: read.value() as DocumentValue & {
          readonly children: ReadonlyArray<
            ElementNode & { readonly children: readonly any[] }
          >;
        },
        schema: read.schema.identity(),
        ...(persistedOpts?.selection ? { selection: read.selection() } : {}),
      }),

      readOnly: rt.isReadOnly,
      record: getRecord,
      records: Object.assign(() => rt.getProjectedRead().records, {
        entries: (collection: RecordCollectionRef) =>
          Object.entries(resolveCollection(collection) ?? {}),
        get: getRecord,
        list: (collection: RecordCollectionRef) =>
          Object.values(resolveCollection(collection) ?? {}),
      }),
      revision: getVersion,
      root: (name: string) => {
        if (!isSafeObjectKey(name)) {
          return undefined as unknown as readonly Descendant[];
        }
        if (name === 'main') return read.children('main');
        return getOwn(
          rt.getProjectedRead().roots,
          name
        ) as unknown as readonly Descendant[];
      },

      selection: getSel,
      selectionVersion: sessionNum('selectionVersion'),

      transaction: <T>(fn: (tx: import('./tx').Transaction) => T) => {
        const source = rt.getEditor();
        const controls = EDITOR_INTERNALS.get(source);
        if (!controls || rt.isDestroyed()) {
          throw new Error('Cannot read a destroyed editor');
        }
        return controls.runReadTransaction(source, fn);
      },
      value: () =>
        withReadMw('value', undefined, () => {
          if (rt.isDestroyed()) {
            return DESTROYED_DOC_VALUE as DocumentValue & {
              readonly children: readonly ElementNode[];
            };
          }
          const doc = snapshotDocument(rt.getDocValue());
          return (
            rt.hasReadMiddleware('children')
              ? { ...doc, children: read.children() }
              : doc
          ) as DocumentValue & { readonly children: readonly ElementNode[] };
        }),
      version: getVersion,
    }
  );

  Object.defineProperties(read, {
    schema: {
      configurable: true,
      enumerable: true,
      get: () => rt.getEditor().kit.schema,
    },
    view: {
      configurable: true,
      enumerable: true,
      get: (): EditorReadView => ({
        ...rt.getProjectedRead(),
        ...(scopedRoot ? { children: read.children() } : {}),
        isFocused: rt.isFocused,
        isReadOnly: rt.isReadOnly,
        isViewing: rt.isViewing,
        root: rt.rootName,
      }),
    },
  });

  return withPluginProperties(read, (key) => {
    const editor = rt.getEditor();
    const entry = editor.kit.pluginsByKey.get(key);
    if (!entry) return undefined;
    const instance = editor.plugin(entry.handle);
    return instance.installed ? (instance.read ?? instance.api) : undefined;
  });
}
