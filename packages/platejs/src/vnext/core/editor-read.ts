import { chunkedGet, getDocMainChunks } from './chunk-list';
import { getNodeAt, isSafeObjectKey, pathCompare } from './clone';
import { DESTROYED_DOC_VALUE, EMPTY_CHILDREN } from './commit-pipeline';
import type {
  EditorRead,
  EditorReadView,
  ReadNodesHelper,
  ReadNodesOptions,
  ReadSelectionHelper,
} from './editor-types';
import type { CompiledKit } from './plugins';
import type { HistoryReplayPortApi } from './ports';
import type { InternalSession } from './session';
import { getNodeAtDoc } from './steps';
import type {
  Commit,
  Descendant,
  DocumentValue,
  ElementNode,
  HistoryReadSnapshot,
  HistoryReplayExtensions,
  NodeKey,
  Path,
  Point,
  ReadView,
  Selection,
} from './types';
import { isElementNode } from './types';

interface ReadRuntime {
  readonly getActiveKit: () => CompiledKit;
  readonly getDocValue: () => DocumentValue;
  readonly getHistoryPort: () =>
    | (HistoryReplayPortApi & HistoryReplayExtensions)
    | undefined;
  readonly getLastCommit: () => Commit | null;
  readonly getProjectedRead: () => ReadView;
  readonly getSession: () => InternalSession;
  readonly hasReadMiddleware: (readName: string) => boolean;
  readonly isDestroyed: () => boolean;
  readonly isFocused: () => boolean;
  readonly isProjected: () => boolean;
  readonly isReadOnly: () => boolean;
  readonly isViewing: () => boolean;
  readonly isWriteBlocked: () => boolean;
  readonly rootName: () => string | undefined;
  readonly runWithReadMiddleware: <T>(
    readName: string,
    initialInput: unknown,
    baseFn: (resolvedInput: unknown) => T
  ) => T;
  readonly scopedRoot?: string;
}

export function getOrderedSelectionEndpointsFromView(view: ReadView): {
  readonly end: Point;
  readonly root?: string;
  readonly start: Point;
} | null {
  const sel = view.selection;
  if (!sel || sel.kind !== 'text') return null;
  const cmp = pathCompare(sel.anchor.path, sel.focus.path);
  const anchorFirst =
    cmp < 0 || (cmp === 0 && sel.anchor.offset <= sel.focus.offset);
  return {
    end: anchorFirst ? sel.focus : sel.anchor,
    root: sel.root,
    start: anchorFirst ? sel.anchor : sel.focus,
  };
}

function comparePoints(a: Point, b: Point): -1 | 0 | 1 {
  const cmp = pathCompare(a.path, b.path);
  if (cmp !== 0) return cmp;
  if (a.offset < b.offset) return -1;
  if (a.offset > b.offset) return 1;
  return 0;
}

function isPathPrefixOrEqual(prefix: Path, target: Path): boolean {
  return (
    prefix.length <= target.length &&
    prefix.every((seg, i) => seg === target[i])
  );
}

export function createEditorRead(rt: ReadRuntime): EditorRead {
  const { scopedRoot } = rt;

  const nodesIter = function* (
    opts?: ReadNodesOptions
  ): IterableIterator<readonly [Descendant, Path]> {
    const list = read.children(opts?.root);
    const entries: Array<readonly [Descendant, Path]> = [];
    const walk = (nodes: readonly Descendant[], prefix: Path) => {
      for (let i = 0; i < nodes.length; i += 1) {
        const item = nodes[i];
        const p = [...prefix, i];
        if (!opts?.match || opts.match(item, p)) {
          entries.push([item, p] as const);
        }
        if (isElementNode(item)) {
          walk(item.children, p);
        }
      }
    };
    walk(list, []);
    if (opts?.reverse) entries.reverse();
    for (const entry of entries) yield entry;
  };

  const readNodesHelper: ReadNodesHelper = Object.assign(nodesIter, {
    above: (opts?: ReadNodesOptions) => {
      const sel = read.selection();
      const targetPath: Path | undefined = Array.isArray(opts?.at)
        ? opts.at
        : sel?.kind === 'text'
          ? (sel as { readonly anchor: Point }).anchor.path
          : undefined;
      if (!targetPath) return undefined;
      for (let len = targetPath.length; len >= 1; len -= 1) {
        const p = targetPath.slice(0, len);
        const n = read.node(p, opts?.root);
        if (n && isElementNode(n) && (!opts?.match || opts.match(n, p))) {
          return [n, p] as const;
        }
      }
      return undefined;
    },
    block: (opts?: {
      readonly at?: any;
      readonly match?: (node: ElementNode, path: Path) => boolean;
      readonly mode?: 'all' | 'highest' | 'lowest';
      readonly root?: string;
    }) => readNodesHelper.blocks(opts)[0],
    blocks: (opts?: {
      readonly at?: any;
      readonly match?: (node: ElementNode, path: Path) => boolean;
      readonly mode?: 'all' | 'highest' | 'lowest';
      readonly root?: string;
    }) => {
      const out: Array<readonly [ElementNode, Path]> = [];
      for (const [n, p] of nodesIter({
        at: opts?.at,
        mode: opts?.mode,
        root: opts?.root,
      })) {
        if (isElementNode(n) && (!opts?.match || opts.match(n, p))) {
          out.push([n, p] as const);
        }
      }
      return out;
    },
    byId: (id: string | undefined, root?: string) => {
      if (!id) return undefined;
      const session = rt.getSession();
      for (const [node, path] of readNodesHelper.blocks({ root })) {
        if (node.id === id) {
          return {
            key: session.getNodeKey(node),
            node,
            path,
            root: root ?? scopedRoot,
          };
        }
      }
      return undefined;
    },
    byType: (
      type:
        | string
        | { readonly key: string }
        | ReadonlyArray<string | { readonly key: string }>,
      opts?: ReadNodesOptions
    ) => {
      const targetTypes = new Set(
        (Array.isArray(type) ? type : [type]).map((t) =>
          typeof t === 'string' ? t : t.key
        )
      );
      return readNodesHelper
        .blocks({
          ...opts,
          match: (n) => targetTypes.has(n.type),
        })
        .map(([node, path]) => ({ node, path }));
    },
    children: (at?: Path | Selection, root?: string) => {
      const path = Array.isArray(at) ? at : [];
      if (path.length === 0) return read.children(root);
      const parent = read.node(path, root);
      return parent && isElementNode(parent) ? parent.children : [];
    },
    elementReadOnly: () => false,
    entries: nodesIter as ReadNodesHelper['entries'],
    first: (at?: Path | Selection) => {
      const p = Array.isArray(at) ? at : [];
      const n = p.length === 0 ? read.children()[0] : read.node(p);
      return n ? ([n, p.length === 0 ? [0] : p] as const) : undefined;
    },
    fragment: () => read.children(),
    get: ((
      at?: Path | Selection | NodeKey | Descendant | string,
      opts?: string | Record<string, unknown>
    ) => {
      const root =
        typeof opts === 'string'
          ? opts
          : typeof opts?.root === 'string'
            ? opts.root
            : undefined;
      if (Array.isArray(at)) {
        const found = read.node(at, root);
        return found ? ([found, at] as const) : undefined;
      }
      const session = rt.getSession();
      if (typeof at === 'number' || typeof at === 'string') {
        for (const [n, p] of nodesIter({ root })) {
          if (String(session.getNodeKey(n)) === String(at)) {
            return [n, p] as const;
          }
        }
      }
      if (at && typeof at === 'object' && ('text' in at || 'children' in at)) {
        for (const [n, p] of nodesIter({ root })) {
          if (n === at) return [n, p] as const;
        }
      }
      return undefined;
    }) as ReadNodesHelper['get'],
    isContent: (node: Descendant) =>
      isElementNode(node) ? !rt.getActiveKit().schema.isVoid(node.type) : true,
    isEmpty: (at?: Descendant | Path | Selection) => {
      if (!at) return read.children().length === 0;
      const node = Array.isArray(at)
        ? read.node(at)
        : 'children' in at || 'text' in at
          ? at
          : null;
      if (!node) return true;
      return !isElementNode(node)
        ? node.text.length === 0
        : readNodesHelper.string(Array.isArray(at) ? at : undefined).length ===
            0;
    },
    isInline: (node: Descendant) =>
      isElementNode(node)
        ? rt.getActiveKit().schema.isInline(node.type)
        : false,
    isVoid: (node: Descendant) =>
      isElementNode(node) ? rt.getActiveKit().schema.isVoid(node.type) : false,
    last: (_at?: Path | Selection) => {
      const kids = read.children();
      const idx = kids.length - 1;
      return idx >= 0 ? ([kids[idx], [idx]] as const) : undefined;
    },
    leaf: (at?: Path | Selection) => {
      const n = Array.isArray(at) ? read.node(at) : null;
      return n && !isElementNode(n) ? n : null;
    },
    levels: nodesIter,
    next: () => undefined,
    parent: (at: Path | Descendant | NodeKey, root?: string) => {
      const resolvedPath = Array.isArray(at)
        ? (at as Path)
        : readNodesHelper.path(at, root);
      if (!resolvedPath || resolvedPath.length <= 1) return undefined;
      const p = resolvedPath.slice(0, -1);
      const n = read.node(p, root);
      return n && isElementNode(n) ? ([n, p] as const) : undefined;
    },
    path: (at: Path | Descendant | NodeKey | string, root?: string) => {
      if (Array.isArray(at)) return at as Path;
      const session = rt.getSession();
      if (typeof at === 'number' || typeof at === 'string') {
        for (const [n, p] of nodesIter({ root })) {
          if (String(session.getNodeKey(n)) === String(at)) return p;
        }
        return null;
      }
      for (const [n, p] of nodesIter({ root })) {
        if (n === at) return p;
      }
      return null;
    },
    previous: () => undefined,
    some: (opts?: ReadNodesOptions) => {
      const iter = nodesIter(opts);
      return !iter.next().done;
    },
    string: (at?: Path | Selection, root?: string) => {
      const n = Array.isArray(at) ? read.node(at, root) : null;
      const collect = (node: Descendant): string =>
        isElementNode(node) ? node.children.map(collect).join('') : node.text;
      return n ? collect(n) : read.children(root).map(collect).join('\n');
    },
    toArray: (opts?: ReadNodesOptions) => Array.from(nodesIter(opts)),
  });

  const getOrderedEndpoints = () =>
    getOrderedSelectionEndpointsFromView(rt.getProjectedRead());

  const readSelectionHelper: ReadSelectionHelper = Object.assign(
    () =>
      rt.getProjectedRead().selection as
        | (Selection & {
            readonly anchor: Point;
            readonly focus: Point;
            readonly root?: string;
          })
        | null,
    {
      contains: (
        target: Path | Point | { readonly anchor: Point; readonly focus: Point }
      ) => {
        const ep = getOrderedEndpoints();
        if (!ep) return false;
        if (Array.isArray(target)) {
          return (
            pathCompare(ep.start.path, target) <= 0 &&
            pathCompare(target, ep.end.path) <= 0
          );
        }
        if ('anchor' in target && 'focus' in target) {
          const cmp = comparePoints(target.anchor, target.focus);
          const tStart = cmp <= 0 ? target.anchor : target.focus;
          const tEnd = cmp <= 0 ? target.focus : target.anchor;
          return (
            comparePoints(ep.start, tStart) <= 0 &&
            comparePoints(tEnd, ep.end) <= 0
          );
        }
        if ('path' in target && 'offset' in target) {
          return (
            comparePoints(ep.start, target) <= 0 &&
            comparePoints(target, ep.end) <= 0
          );
        }
        return false;
      },
      grid: () => {
        const sel = rt.getProjectedRead().selection;
        return sel?.kind === 'grid' ? sel : null;
      },
      intersects: (
        target: Path | Point | { readonly anchor: Point; readonly focus: Point }
      ) => {
        const ep = getOrderedEndpoints();
        if (!ep) return false;
        if (Array.isArray(target)) {
          return (
            isPathPrefixOrEqual(target, ep.start.path) ||
            isPathPrefixOrEqual(target, ep.end.path) ||
            (pathCompare(ep.start.path, target) <= 0 &&
              pathCompare(target, ep.end.path) <= 0)
          );
        }
        if ('anchor' in target && 'focus' in target) {
          const cmp = comparePoints(target.anchor, target.focus);
          const tStart = cmp <= 0 ? target.anchor : target.focus;
          const tEnd = cmp <= 0 ? target.focus : target.anchor;
          return (
            comparePoints(ep.start, tEnd) <= 0 &&
            comparePoints(tStart, ep.end) <= 0
          );
        }
        if ('path' in target && 'offset' in target) {
          return (
            comparePoints(ep.start, target) <= 0 &&
            comparePoints(target, ep.end) <= 0
          );
        }
        return false;
      },
      isAcrossBlocks: () => {
        const ep = getOrderedEndpoints();
        if (!ep) return false;
        return ep.start.path[0] !== ep.end.path[0];
      },
      isAtBlockEnd: () => {
        const ep = getOrderedEndpoints();
        if (!ep) return false;
        const focusPath = ep.end.path;
        if (focusPath.length === 0) return false;
        const blockPath = focusPath.slice(0, 1);
        const block = read.node(blockPath, ep.root);
        if (!block || !isElementNode(block)) return false;
        const lastLeaf = read.node(focusPath, ep.root);
        if (!lastLeaf || isElementNode(lastLeaf)) return false;
        if (ep.end.offset !== lastLeaf.text.length) return false;
        let cur: Descendant = block;
        for (let depth = 1; depth < focusPath.length; depth += 1) {
          if (!isElementNode(cur)) return false;
          if (focusPath[depth] !== cur.children.length - 1) return false;
          cur = cur.children[focusPath[depth]];
        }
        return true;
      },
      isCollapsed: () => {
        const sel = rt.getProjectedRead().selection;
        if (!sel || sel.kind !== 'text') return true;
        return (
          sel.anchor.offset === sel.focus.offset &&
          sel.anchor.path.length === sel.focus.path.length &&
          sel.anchor.path.every((v, i) => v === sel.focus.path[i])
        );
      },
      isExpanded: () => !readSelectionHelper.isCollapsed(),
      isValid: () => rt.getProjectedRead().selection !== null,
      nodeMode: () => rt.getProjectedRead().selection?.kind === 'node',
      nodes: (opts?: Record<string, unknown>) =>
        Array.from(readNodesHelper(opts as ReadNodesOptions)),
      range: () => {
        const sel = rt.getProjectedRead().selection;
        return sel?.kind === 'text'
          ? { anchor: sel.anchor, focus: sel.focus }
          : null;
      },
      ranges: () => {
        const sel = rt.getProjectedRead().selection;
        return sel?.kind === 'text'
          ? [{ anchor: sel.anchor, focus: sel.focus }]
          : [];
      },
      value: () => rt.getProjectedRead().selection,
    }
  );

  const getHistoryPending = (): 'redo' | 'undo' | null =>
    rt.getHistoryPort()?.pending?.() ?? null;
  const readHistoryHelper = Object.assign(
    (): HistoryReadSnapshot =>
      rt.getHistoryPort()?.getSnapshot?.() ?? {
        pending: getHistoryPending,
        redos: [],
        undos: [],
      },
    {
      canRedo: () =>
        rt.isWriteBlocked() ? false : (rt.getHistoryPort()?.canRedo() ?? false),
      canUndo: () =>
        rt.isWriteBlocked() ? false : (rt.getHistoryPort()?.canUndo() ?? false),
      hasRedo: () =>
        rt.isWriteBlocked() ? false : (rt.getHistoryPort()?.canRedo() ?? false),
      hasUndo: () =>
        rt.isWriteBlocked() ? false : (rt.getHistoryPort()?.canUndo() ?? false),
      pending: getHistoryPending,
    }
  );

  const canUseFastMainPath = (root?: string): boolean => {
    const targetRoot = root ?? scopedRoot;
    return (
      !rt.isProjected() &&
      !rt.hasReadMiddleware('children') &&
      (targetRoot === undefined || targetRoot === 'main')
    );
  };

  const resolveCollection = (collection: any) => {
    const key =
      typeof collection === 'string'
        ? collection
        : String(collection?.key ?? collection?.name ?? '');
    const recs = rt.getProjectedRead().records;
    return Object.hasOwn(recs, key) ? recs[key] : undefined;
  };

  const read = Object.assign(<T>(fn: (state: EditorRead) => T): T => fn(read), {
    blockAt: (index: number, root?: string) => {
      if (rt.isDestroyed()) return null;
      if (canUseFastMainPath(root)) {
        return (
          chunkedGet(getDocMainChunks(rt.getSession().valueRef), index) ?? null
        );
      }
      const list = read.children(root);
      return index >= 0 && index < list.length ? list[index] : null;
    },
    blockCount: (root?: string) => {
      if (rt.isDestroyed()) return 0;
      if (canUseFastMainPath(root)) {
        return getDocMainChunks(rt.getSession().valueRef).length;
      }
      return read.children(root).length;
    },
    children: (root?: string) => {
      const base = (resolvedRoot: unknown): readonly Descendant[] => {
        const targetRoot =
          typeof resolvedRoot === 'string'
            ? resolvedRoot
            : resolvedRoot === undefined
              ? scopedRoot
              : undefined;
        const v = rt.getProjectedRead();
        if (targetRoot === undefined || targetRoot === 'main') {
          return v.children;
        }
        if (!isSafeObjectKey(targetRoot)) return EMPTY_CHILDREN;
        return Object.hasOwn(v.roots, targetRoot)
          ? v.roots[targetRoot]
          : EMPTY_CHILDREN;
      };
      return rt.hasReadMiddleware('children')
        ? rt.runWithReadMiddleware('children', root, base)
        : base(root);
    },
    chunks: (root?: string) => {
      if (rt.isDestroyed()) return null;
      if (canUseFastMainPath(root)) {
        return getDocMainChunks(rt.getSession().valueRef);
      }
      return null;
    },
    docVersion: () => (rt.isDestroyed() ? 0 : rt.getSession().docVersion),
    fragment: () => read.children(),
    getField: <T = unknown>(field: { readonly initial: () => T }): T => {
      if (rt.isDestroyed()) return field.initial();
      const session = rt.getSession();
      return session.stateFields.has(field)
        ? (session.stateFields.get(field) as T)
        : field.initial();
    },
    history: readHistoryHelper,
    index: <T>(
      index: { readonly compute?: (ctx: any, arg?: any) => T },
      arg?: any
    ): T => (index.compute ? index.compute(read, arg) : (undefined as T)),
    key: (at: Path | Descendant | string, root?: string) => {
      if (rt.isDestroyed()) return null;
      if (typeof at === 'string') return null;
      const target = Array.isArray(at)
        ? read.node(at as Path, root)
        : (at as Descendant);
      return target ? rt.getSession().getNodeKey(target) : null;
    },
    lastCommit: () => rt.getLastCommit(),
    marks: () => rt.getProjectedRead().storedMarks,
    meta: () => rt.getProjectedRead().meta,
    node: (at: Path, root?: string) => {
      if (rt.isDestroyed()) return null;
      if (canUseFastMainPath(root)) {
        return getNodeAtDoc(rt.getSession().valueRef, at, undefined);
      }
      return getNodeAt(read.children(root), at);
    },
    nodes: readNodesHelper,
    persisted: () => read.value(),
    points: {
      end: () => null,
      start: () => null,
    },
    ranges: {},
    readOnly: () => rt.isReadOnly(),
    record: (collection: string, id: string) => {
      if (!isSafeObjectKey(collection) || !isSafeObjectKey(id)) {
        return undefined;
      }
      const recs = rt.getProjectedRead().records;
      if (!Object.hasOwn(recs, collection)) return undefined;
      const col = recs[collection];
      return col && Object.hasOwn(col, id) ? col[id] : undefined;
    },
    records: Object.assign(() => rt.getProjectedRead().records, {
      entries: (collection: any) => {
        const col = resolveCollection(collection);
        return col ? Object.entries(col) : [];
      },
      get: (collection: any, id?: string) => {
        const col = resolveCollection(collection);
        if (id === undefined) return col;
        return col && Object.hasOwn(col, id) ? col[id] : undefined;
      },
      list: (collection: any) => {
        const col = resolveCollection(collection);
        return col ? Object.values(col) : [];
      },
    }),
    revision: () => (rt.isDestroyed() ? 0 : rt.getSession().version),
    root: (name: string) => {
      if (!isSafeObjectKey(name)) {
        return undefined as unknown as readonly Descendant[];
      }
      if (name === 'main') {
        return read.children();
      }
      const { roots } = rt.getProjectedRead();
      return Object.hasOwn(roots, name)
        ? roots[name]
        : (undefined as unknown as readonly Descendant[]);
    },
    roots: () => {
      const { roots } = rt.getProjectedRead();
      return Object.keys(roots).map((root) => ({ owners: [], root }));
    },
    selection: readSelectionHelper,
    selectionVersion: () =>
      rt.isDestroyed() ? 0 : rt.getSession().selectionVersion,
    text: {
      string: (at?: Path | Selection, root?: string) => {
        const base = (resolved: unknown) => {
          if (
            resolved &&
            typeof resolved === 'object' &&
            !Array.isArray(resolved)
          ) {
            const r = resolved as { at?: Path | Selection; root?: string };
            return readNodesHelper.string(r.at, r.root);
          }
          return readNodesHelper.string(at, root);
        };
        return rt.hasReadMiddleware('text.string')
          ? rt.runWithReadMiddleware('text.string', { at, root }, base)
          : base({ at, root });
      },
    },
    transfer: {
      check: (input?: unknown) => {
        if (rt.isWriteBlocked()) return { admitted: false };
        const base = () => ({ admitted: true });
        return rt.hasReadMiddleware('transfer.check')
          ? rt.runWithReadMiddleware('transfer.check', input, base)
          : base();
      },
      nodes: (opts?: Record<string, unknown>) => {
        const base = () => [];
        return rt.hasReadMiddleware('transfer.nodes')
          ? rt.runWithReadMiddleware('transfer.nodes', opts, base)
          : base();
      },
    },
    value: () => {
      const base = () => {
        if (rt.isDestroyed()) {
          return DESTROYED_DOC_VALUE as DocumentValue & {
            readonly children: readonly ElementNode[];
          };
        }
        const doc = rt.getDocValue();
        if (rt.hasReadMiddleware('children')) {
          return {
            ...doc,
            children: read.children(),
          } as DocumentValue & { readonly children: readonly ElementNode[] };
        }
        return doc as DocumentValue & {
          readonly children: readonly ElementNode[];
        };
      };
      return rt.hasReadMiddleware('value')
        ? rt.runWithReadMiddleware('value', undefined, base)
        : base();
    },
    version: () => (rt.isDestroyed() ? 0 : rt.getSession().version),
  }) as unknown as EditorRead;

  Object.defineProperties(read, {
    schema: {
      configurable: true,
      enumerable: true,
      get: () => rt.getActiveKit().schema,
    },
    view: {
      configurable: true,
      enumerable: true,
      get: (): EditorReadView => {
        const base = rt.getProjectedRead();
        return {
          ...base,
          ...(scopedRoot ? { children: read.children() } : {}),
          isFocused: () => rt.isFocused(),
          isReadOnly: () => rt.isReadOnly(),
          isViewing: () => rt.isViewing(),
          root: () => rt.rootName(),
        };
      },
    },
  });

  return read;
}
