import { chunkedGet, getDocMainChunks } from './chunk-list';
import {
  getNodeAt,
  isSafeObjectKey,
  pathCompare,
  pathStartsWith,
} from './clone';
import {
  DESTROYED_DOC_VALUE,
  type EditorSurfaceRuntime,
  EMPTY_CHILDREN,
} from './commit-pipeline';
import type {
  EditorRead,
  EditorReadView,
  ReadNodesHelper,
  ReadNodesOptions,
  ReadSelectionHelper,
} from './editor-types';
import { getNodeAtDoc } from './steps';
import type {
  Descendant,
  DocumentValue,
  ElementNode,
  HistoryReadSnapshot,
  NodeKey,
  Path,
  Point,
  ReadView,
  Selection,
} from './types';
import { isElementNode } from './types';

function comparePoints(a: Point, b: Point): -1 | 0 | 1 {
  const cmp = pathCompare(a.path, b.path);
  return cmp !== 0
    ? cmp
    : a.offset < b.offset
      ? -1
      : a.offset > b.offset
        ? 1
        : 0;
}

export function getOrderedSelectionEndpointsFromView(view: ReadView): {
  readonly end: Point;
  readonly root?: string;
  readonly start: Point;
} | null {
  const sel = view.selection;
  if (!sel || sel.kind !== 'text') return null;
  const anchorFirst = comparePoints(sel.anchor, sel.focus) <= 0;
  return {
    end: anchorFirst ? sel.focus : sel.anchor,
    root: sel.root,
    start: anchorFirst ? sel.anchor : sel.focus,
  };
}

const collectText = (node: Descendant): string =>
  isElementNode(node) ? node.children.map(collectText).join('') : node.text;

const noopNull = () => null;
const noopUndef = () => undefined;
const getOwn = <T>(
  o: Readonly<Record<string, T>> | undefined,
  k: string
): T | undefined => (o && Object.hasOwn(o, k) ? o[k] : undefined);

export function createEditorRead(rt: EditorSurfaceRuntime): EditorRead {
  const { scopedRoot } = rt;
  const getSchema = () => rt.getEditor().kit.schema;
  const withReadMw = <A, R>(
    name: string,
    arg: A,
    base: (resolved: any) => R
  ): R =>
    rt.hasReadMiddleware(name)
      ? rt.runWithReadMiddleware(name, arg, base)
      : base(arg);

  const collectNodes = (
    opts?: ReadNodesOptions
  ): Array<readonly [Descendant, Path]> => {
    const entries: Array<readonly [Descendant, Path]> = [];
    const walk = (nodes: readonly Descendant[], prefix: Path) => {
      for (let i = 0; i < nodes.length; i += 1) {
        const item = nodes[i];
        const p = [...prefix, i];
        if (!opts?.match || opts.match(item, p)) entries.push([item, p]);
        if (isElementNode(item)) walk(item.children, p);
      }
    };
    walk(read.children(opts?.root), []);
    if (opts?.reverse) entries.reverse();
    return entries;
  };

  const nodesIter = function* (
    opts?: ReadNodesOptions
  ): IterableIterator<readonly [Descendant, Path]> {
    yield* collectNodes(opts);
  };

  const findByKeyOrRef = (
    at: unknown,
    root?: string
  ): readonly [Descendant, Path] | undefined => {
    const byKey = typeof at === 'number' || typeof at === 'string';
    if (
      !byKey &&
      (!at || typeof at !== 'object' || !('text' in at || 'children' in at))
    ) {
      return undefined;
    }
    const session = rt.getSession();
    const keyStr = byKey ? String(at) : '';
    for (const entry of collectNodes({ root })) {
      if (
        byKey
          ? String(session.getNodeKey(entry[0])) === keyStr
          : entry[0] === at
      ) {
        return entry;
      }
    }
    return undefined;
  };

  const readNodesHelper: ReadNodesHelper = Object.assign(nodesIter, {
    above: (opts?: ReadNodesOptions) => {
      const sel = read.selection();
      const targetPath: Path | undefined = Array.isArray(opts?.at)
        ? opts.at
        : sel?.kind === 'text'
          ? sel.anchor.path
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
    }) =>
      collectNodes({
        match: (n, p) => isElementNode(n) && (!opts?.match || opts.match(n, p)),
        root: opts?.root,
      }) as Array<readonly [ElementNode, Path]>,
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
        .blocks({ ...opts, match: (n) => targetTypes.has(n.type) })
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
      return findByKeyOrRef(at, root);
    }) as ReadNodesHelper['get'],
    isContent: (node: Descendant) =>
      !isElementNode(node) || !getSchema().isVoid(node.type),
    isEmpty: (at?: Descendant | Path | Selection) => {
      if (!at) return read.children().length === 0;
      const node = Array.isArray(at)
        ? read.node(at)
        : 'children' in at || 'text' in at
          ? at
          : null;
      return !node
        ? true
        : isElementNode(node)
          ? readNodesHelper.string(Array.isArray(at) ? at : undefined)
              .length === 0
          : node.text.length === 0;
    },
    isInline: (node: Descendant) =>
      isElementNode(node) && getSchema().isInline(node.type),
    isVoid: (node: Descendant) =>
      isElementNode(node) && getSchema().isVoid(node.type),
    last: () => {
      const kids = read.children();
      const idx = kids.length - 1;
      return idx >= 0 ? ([kids[idx], [idx]] as const) : undefined;
    },
    leaf: (at?: Path | Selection) => {
      const n = Array.isArray(at) ? read.node(at) : null;
      return n && !isElementNode(n) ? n : null;
    },
    levels: nodesIter,
    next: noopUndef,
    parent: (at: Path | Descendant | NodeKey, root?: string) => {
      const resolvedPath = Array.isArray(at)
        ? (at as Path)
        : readNodesHelper.path(at, root);
      if (!resolvedPath || resolvedPath.length <= 1) return undefined;
      const p = resolvedPath.slice(0, -1);
      const n = read.node(p, root);
      return n && isElementNode(n) ? ([n, p] as const) : undefined;
    },
    path: (at: Path | Descendant | NodeKey | string, root?: string) =>
      Array.isArray(at)
        ? (at as Path)
        : (findByKeyOrRef(at, root)?.[1] ?? null),
    previous: noopUndef,
    some: (opts?: ReadNodesOptions) => collectNodes(opts).length > 0,
    string: (at?: Path | Selection, root?: string) => {
      const n = Array.isArray(at) ? read.node(at, root) : null;
      return n
        ? collectText(n)
        : read.children(root).map(collectText).join('\n');
    },
    toArray: collectNodes,
  });

  const getSel = () => rt.getProjectedRead().selection;
  const getOrderedEndpoints = () =>
    getOrderedSelectionEndpointsFromView(rt.getProjectedRead());

  const matchSelectionTarget = (
    target: Path | Point | { readonly anchor: Point; readonly focus: Point },
    intersect: boolean
  ): boolean => {
    const ep = getOrderedEndpoints();
    if (!ep) return false;
    if (Array.isArray(target)) {
      return (
        (intersect &&
          (pathStartsWith(ep.start.path, target) ||
            pathStartsWith(ep.end.path, target))) ||
        (pathCompare(ep.start.path, target) <= 0 &&
          pathCompare(target, ep.end.path) <= 0)
      );
    }
    if ('anchor' in target && 'focus' in target) {
      const fwd = comparePoints(target.anchor, target.focus) <= 0;
      const s = fwd ? target.anchor : target.focus;
      const e = fwd ? target.focus : target.anchor;
      return (
        comparePoints(ep.start, intersect ? e : s) <= 0 &&
        comparePoints(intersect ? s : e, ep.end) <= 0
      );
    }
    return 'path' in target && 'offset' in target
      ? comparePoints(ep.start, target) <= 0 &&
          comparePoints(target, ep.end) <= 0
      : false;
  };

  const getTextRange = () => {
    const sel = getSel();
    return sel?.kind === 'text'
      ? { anchor: sel.anchor, focus: sel.focus }
      : null;
  };

  const readSelectionHelper: ReadSelectionHelper = Object.assign(
    () =>
      getSel() as
        | (Selection & {
            readonly anchor: Point;
            readonly focus: Point;
            readonly root?: string;
          })
        | null,
    {
      contains: (
        target: Path | Point | { readonly anchor: Point; readonly focus: Point }
      ) => matchSelectionTarget(target, false),
      grid: () => {
        const sel = getSel();
        return sel?.kind === 'grid' ? sel : null;
      },
      intersects: (
        target: Path | Point | { readonly anchor: Point; readonly focus: Point }
      ) => matchSelectionTarget(target, true),
      isAcrossBlocks: () => {
        const ep = getOrderedEndpoints();
        return Boolean(ep && ep.start.path[0] !== ep.end.path[0]);
      },
      isAtBlockEnd: () => {
        const ep = getOrderedEndpoints();
        if (!ep || ep.end.path.length === 0) return false;
        const focusPath = ep.end.path;
        const block = read.node(focusPath.slice(0, 1), ep.root);
        const lastLeaf = read.node(focusPath, ep.root);
        if (
          !block ||
          !isElementNode(block) ||
          !lastLeaf ||
          isElementNode(lastLeaf) ||
          ep.end.offset !== lastLeaf.text.length
        ) {
          return false;
        }
        let cur: Descendant = block;
        for (let depth = 1; depth < focusPath.length; depth += 1) {
          if (
            !isElementNode(cur) ||
            focusPath[depth] !== cur.children.length - 1
          ) {
            return false;
          }
          cur = cur.children[focusPath[depth]];
        }
        return true;
      },
      isCollapsed: () => {
        const sel = getSel();
        return (
          !sel ||
          sel.kind !== 'text' ||
          comparePoints(sel.anchor, sel.focus) === 0
        );
      },
      isExpanded: () => !readSelectionHelper.isCollapsed(),
      isValid: () => getSel() !== null,
      nodeMode: () => getSel()?.kind === 'node',
      nodes: (opts?: Record<string, unknown>) =>
        collectNodes(opts as ReadNodesOptions),
      range: getTextRange,
      ranges: () => {
        const r = getTextRange();
        return r ? [r] : [];
      },
      value: getSel,
    }
  );

  const getHistoryPending = (): 'redo' | 'undo' | null =>
    rt.getHistoryPort()?.pending?.() ?? null;
  const historyCan = (method: 'canRedo' | 'canUndo') => () =>
    !rt.isWriteBlocked() && (rt.getHistoryPort()?.[method]() ?? false);
  const canRedo = historyCan('canRedo');
  const canUndo = historyCan('canUndo');
  const readHistoryHelper = Object.assign(
    (): HistoryReadSnapshot =>
      rt.getHistoryPort()?.getSnapshot?.() ?? {
        pending: getHistoryPending,
        redos: [],
        undos: [],
      },
    {
      canRedo,
      canUndo,
      hasRedo: canRedo,
      hasUndo: canUndo,
      pending: getHistoryPending,
    }
  );

  const fastChunks = (root?: string) => {
    const targetRoot = root ?? scopedRoot;
    return !rt.isDestroyed() &&
      !rt.isProjected() &&
      !rt.hasReadMiddleware('children') &&
      (targetRoot === undefined || targetRoot === 'main')
      ? getDocMainChunks(rt.getSession().valueRef)
      : null;
  };

  const resolveCollection = (collection: any) => {
    const key =
      typeof collection === 'string'
        ? collection
        : String(collection?.key ?? collection?.name ?? '');
    return isSafeObjectKey(key)
      ? getOwn(rt.getProjectedRead().records, key)
      : undefined;
  };

  const getRecord = (collection: any, id?: string) => {
    const col = resolveCollection(collection);
    return id === undefined ? col : getOwn(col, id);
  };

  const sessionNum = (k: 'docVersion' | 'selectionVersion' | 'version') => () =>
    rt.isDestroyed() ? 0 : rt.getSession()[k];
  const getVersion = sessionNum('version');

  const read = Object.assign(<T>(fn: (state: EditorRead) => T): T => fn(read), {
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
          return (
            (isSafeObjectKey(targetRoot)
              ? getOwn(v.roots, targetRoot)
              : undefined) ?? EMPTY_CHILDREN
          );
        }
      ),
    chunks: fastChunks,
    docVersion: sessionNum('docVersion'),
    fragment: () => read.children(),
    getField: <T = unknown>(field: { readonly initial: () => T }): T => {
      if (rt.isDestroyed()) return field.initial();
      const { stateFields } = rt.getSession();
      return stateFields.has(field)
        ? (stateFields.get(field) as T)
        : field.initial();
    },
    history: readHistoryHelper,
    index: <T>(
      index: { readonly compute?: (ctx: any, arg?: any) => T },
      arg?: any
    ): T => (index.compute ? index.compute(read, arg) : (undefined as T)),
    key: (at: Path | Descendant | string, root?: string) => {
      if (rt.isDestroyed() || typeof at === 'string') return null;
      const target = Array.isArray(at)
        ? read.node(at as Path, root)
        : (at as Descendant);
      return target ? rt.getSession().getNodeKey(target) : null;
    },
    lastCommit: rt.getLastCommit,
    marks: () => rt.getProjectedRead().storedMarks,
    meta: () => rt.getProjectedRead().meta,
    node: (at: Path, root?: string) =>
      rt.isDestroyed()
        ? null
        : fastChunks(root)
          ? getNodeAtDoc(rt.getSession().valueRef, at, undefined)
          : getNodeAt(read.children(root), at),
    nodes: readNodesHelper,
    persisted: () => read.value(),
    points: { end: noopNull, start: noopNull },
    ranges: {},
    readOnly: rt.isReadOnly,
    record: (collection: string, id: string) =>
      isSafeObjectKey(id) ? getRecord(collection, id) : undefined,
    records: Object.assign(() => rt.getProjectedRead().records, {
      entries: (collection: any) =>
        Object.entries(resolveCollection(collection) ?? {}),
      get: getRecord,
      list: (collection: any) =>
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
    roots: () =>
      Object.keys(rt.getProjectedRead().roots).map((root) => ({
        owners: [],
        root,
      })),
    selection: readSelectionHelper,
    selectionVersion: sessionNum('selectionVersion'),
    text: {
      string: (at?: Path | Selection, root?: string) =>
        withReadMw('text.string', { at, root }, (r: unknown) =>
          r && typeof r === 'object' && !Array.isArray(r)
            ? readNodesHelper.string(
                (r as { at?: Path | Selection; root?: string }).at,
                (r as { at?: Path | Selection; root?: string }).root
              )
            : readNodesHelper.string(at, root)
        ),
    },
    transfer: {
      check: (input?: unknown) =>
        rt.isWriteBlocked()
          ? { admitted: false }
          : withReadMw('transfer.check', input, () => ({ admitted: true })),
      nodes: (opts?: Record<string, unknown>) =>
        withReadMw('transfer.nodes', opts, () => []),
    },
    value: () =>
      withReadMw('value', undefined, () => {
        if (rt.isDestroyed()) {
          return DESTROYED_DOC_VALUE as DocumentValue & {
            readonly children: readonly ElementNode[];
          };
        }
        const doc = rt.getDocValue();
        return (
          rt.hasReadMiddleware('children')
            ? { ...doc, children: read.children() }
            : doc
        ) as DocumentValue & { readonly children: readonly ElementNode[] };
      }),
    version: getVersion,
  }) as unknown as EditorRead;

  Object.defineProperties(read, {
    schema: { configurable: true, enumerable: true, get: getSchema },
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

  return read;
}
