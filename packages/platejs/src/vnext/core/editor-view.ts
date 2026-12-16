import type { AnchorHandle, RangeAnchorHandle } from './anchors';
import { getNodeAt, isSafeObjectKey } from './clone';
import {
  AUTHORED_CAPABILITY_ID,
  DESTROYED_DOC_VALUE,
  DESTROYED_READ_VIEW,
  EDITOR_INTERNALS,
  type EditorSurfaceRuntime,
  EMPTY_CHILDREN,
  EMPTY_META,
  EMPTY_RECORDS,
  EMPTY_ROOTS,
  EMPTY_STEPS,
  preserveDocProjectedNodeKeys,
  registerProjectedTxWrapper,
  runReadProjectionCaps,
  type TxProjectorContext,
  unwrapProjectionOrigin,
  viewToDocumentValue,
} from './commit-pipeline';
import { withEditorReadOnlyGuard } from './editor';
import {
  createEditorApi,
  createEditorUpdate,
  createRootScope,
} from './editor-api';
import {
  buildEmptyPluginInstance,
  EDITOR_PLUGIN_RUNTIMES,
  makePluginViewStoreAdapter,
  type PluginReadMeta,
} from './editor-plugins';
import { createEditorRead } from './editor-read';
import type {
  CoreEditorViewScope,
  Editor,
  EditorAdmissionCheck,
  EditorKeyHelper,
  ExtractPluginApi,
  ExtractPluginCommands,
  ExtractPluginOptions,
  ExtractPluginState,
  PluginInstanceAccess,
} from './editor-types';
import {
  type AnyPluginHandle,
  type CompiledKit,
  createStateStore,
  type PluginHandle,
  type PluginHandleAccess,
  type StateStore,
} from './plugins';
import {
  AuthoredPolicyPort,
  HistoryReplayPort,
  HOOK_PROJECT_READ,
  LockPolicyPort,
  type LockPolicyPortApi,
  type PortToken,
} from './ports';
import type { DocumentSession, InternalSession } from './session';
import type { Transaction } from './transaction';
import type {
  Commit,
  CommitDraft,
  CommitMeta,
  Descendant,
  DocumentValue,
  ElementNode,
  HistoryReplayExtensions,
  NodeKey,
  Path,
  Point,
  ReadView,
  Selection,
} from './types';
import { isElementNode, isTextNode } from './types';

const getDocChildren = (
  doc: DocumentValue,
  root?: string
): readonly Descendant[] => {
  if (root === undefined || root === 'main') return doc.children;
  return isSafeObjectKey(root) && doc.roots && Object.hasOwn(doc.roots, root)
    ? doc.roots[root]
    : EMPTY_CHILDREN;
};

const overlayProxy = <T extends object>(
  target: T,
  overrides: Record<PropertyKey, unknown>
): T =>
  new Proxy(target, {
    get: (t, p) =>
      Object.hasOwn(overrides, p) ? overrides[p] : Reflect.get(t, p, t),
  });

const PATH_ROOT_ARG: Readonly<Record<string, number>> = {
  deleteText: 3,
  insertText: 3,
  joinNodes: 1,
  setLeafMarks: 2,
  setNodeProps: 2,
  splitLeaf: 2,
  splitNode: 3,
};

const NODE_OPTS_ARG: Readonly<Record<string, number>> = {
  insert: 1,
  move: 0,
  remove: 0,
  replace: 1,
  replaceChildren: 1,
  set: 1,
  split: 0,
  unset: 1,
  unwrap: 0,
  wrap: 1,
};

export function wrapProjectedTransaction(
  rawTx: Transaction,
  getRawValue: () => DocumentValue,
  getRawSel: () => Selection | null,
  getRawStoredMarks: () => Readonly<Record<string, unknown>> | null,
  projectView: (
    raw: DocumentValue,
    sel: Selection | null,
    storedMarks: Readonly<Record<string, unknown>> | null
  ) => ReadView,
  session: Pick<InternalSession, 'getNodeKey' | 'hasNodeKey'>,
  txEditor?: Editor
): Transaction {
  let cachedRaw: DocumentValue | null = null;
  let cachedSel: Selection | null | undefined;
  let cachedMarks: Readonly<Record<string, unknown>> | null | undefined;
  let cachedView: ReadView | null = null;
  let cachedDoc: DocumentValue | null = null;

  const getProjectedView = (): ReadView => {
    const raw = getRawValue();
    const sel = getRawSel();
    const marks = getRawStoredMarks();
    if (
      raw === cachedRaw &&
      sel === cachedSel &&
      marks === cachedMarks &&
      cachedView !== null
    ) {
      return cachedView;
    }
    const nextView = projectView(raw, sel, marks);
    cachedRaw = raw;
    cachedSel = sel;
    cachedMarks = marks;
    cachedView = nextView;
    cachedDoc = null;
    return nextView;
  };
  const getProjectedDoc = (): DocumentValue => {
    const view = getProjectedView();
    return (cachedDoc ??= viewToDocumentValue(view));
  };
  const getProjChildren = (root?: string): readonly Descendant[] =>
    getDocChildren(getProjectedDoc(), root);

  const mapProjBlockIdxToRaw = (projIdx: number, root?: string): number => {
    const projBlock = getProjChildren(root)[projIdx];
    if (!projBlock) return -1;
    const rawBlocks = getDocChildren(getRawValue(), root);
    const origin = unwrapProjectionOrigin(projBlock);
    const projKey = session.hasNodeKey(projBlock)
      ? session.getNodeKey(projBlock)
      : undefined;
    for (let i = 0; i < rawBlocks.length; i += 1) {
      const rb = rawBlocks[i];
      if (
        rb === projBlock ||
        rb === origin ||
        (projKey !== undefined &&
          session.hasNodeKey(rb) &&
          session.getNodeKey(rb) === projKey)
      ) {
        return i;
      }
    }
    return -1;
  };

  const mapPathToRaw = (path: Path, root?: string): Path => {
    if (path.length === 0) return path;
    const rawIdx = mapProjBlockIdxToRaw(path[0], root);
    return rawIdx === -1 ? path : [rawIdx, ...path.slice(1)];
  };

  const mapInsertIdx = (index: number, root?: string): number => {
    const ri = mapProjBlockIdxToRaw(index, root);
    if (ri !== -1) return ri;
    if (index > 0) {
      const prev = mapProjBlockIdxToRaw(index - 1, root);
      if (prev !== -1) return prev + 1;
    }
    return index;
  };

  const mapPt = (pt: Point, root?: string): Point => ({
    ...pt,
    path: mapPathToRaw(pt.path, root),
  });

  const mapSelectionToRaw = (sel: Selection | null): Selection | null => {
    if (!sel || sel.kind === 'record') return sel;
    const r = sel.root && sel.root !== 'main' ? sel.root : undefined;
    if (sel.kind === 'text') {
      return {
        ...sel,
        anchor: mapPt(sel.anchor, r),
        focus: mapPt(sel.focus, r),
      };
    }
    if (sel.kind === 'multi-range') {
      return {
        ...sel,
        ranges: sel.ranges.map((rng) => ({
          anchor: mapPt(rng.anchor, r),
          focus: mapPt(rng.focus, r),
        })),
      };
    }
    if (sel.kind === 'node') {
      return { ...sel, paths: sel.paths.map((p) => mapPathToRaw(p, r)) };
    }
    if (sel.kind === 'grid') {
      return { ...sel, tablePath: mapPathToRaw(sel.tablePath, r) };
    }
    return sel;
  };

  const entries = function* (opts?: {
    readonly match?: (node: Descendant, path: Path) => boolean;
    readonly reverse?: boolean;
    readonly root?: string;
  }): IterableIterator<readonly [Descendant, Path]> {
    const out: Array<readonly [Descendant, Path]> = [];
    const walk = (list: readonly Descendant[], prefix: Path) => {
      for (let i = 0; i < list.length; i += 1) {
        const n = list[i];
        const p = [...prefix, i];
        if (!opts?.match || opts.match(n, p)) out.push([n, p] as const);
        if (isElementNode(n)) walk(n.children, p);
      }
    };
    walk(getProjChildren(opts?.root), []);
    if (opts?.reverse) out.reverse();
    yield* out;
  };

  const mapAtToRaw = (at: unknown, root?: string): unknown => {
    if (Array.isArray(at)) return mapPathToRaw(at as Path, root);
    if (!at || typeof at !== 'object') return at;
    const rec = at as Record<string, unknown>;
    const r =
      typeof rec.root === 'string' && rec.root !== 'main' ? rec.root : root;
    if ('anchor' in rec && 'focus' in rec) {
      return {
        ...rec,
        anchor: mapPt(rec.anchor as Point, r),
        focus: mapPt(rec.focus as Point, r),
      };
    }
    if (Array.isArray(rec.path) && typeof rec.offset === 'number') {
      return mapPt(rec as unknown as Point, r);
    }
    for (const [n, p] of entries({ root })) {
      if (n === at) return mapPathToRaw(p, root);
    }
    return at;
  };

  const mapOpts = (
    opts?: Record<string, unknown>,
    insertRoot?: boolean
  ): Record<string, unknown> | undefined => {
    if (!opts) return opts;
    const r = typeof opts.root === 'string' ? opts.root : undefined;
    let next = opts;
    if (opts.at !== undefined) {
      const fromR = typeof opts.fromRoot === 'string' ? opts.fromRoot : r;
      next = {
        ...next,
        at:
          insertRoot && Array.isArray(opts.at) && opts.at.length === 1
            ? [mapInsertIdx(opts.at[0], fromR)]
            : mapAtToRaw(opts.at, fromR),
      };
    }
    if (Array.isArray(opts.to)) {
      next = {
        ...next,
        to: mapPathToRaw(
          opts.to as Path,
          typeof opts.toRoot === 'string' ? opts.toRoot : r
        ),
      };
    }
    return next;
  };

  const resolveCol = (
    col: string | { readonly key?: string; readonly name?: string }
  ): Readonly<Record<string, unknown>> | undefined => {
    const key =
      typeof col === 'string' ? col : String(col?.key ?? col?.name ?? '');
    const recs = isSafeObjectKey(key) ? getProjectedDoc().records : undefined;
    return recs && Object.hasOwn(recs, key) ? recs[key] : undefined;
  };

  const blocks = (opts?: {
    readonly match?: (node: ElementNode, path: Path) => boolean;
    readonly root?: string;
  }): Array<readonly [ElementNode, Path]> => {
    const out: Array<readonly [ElementNode, Path]> = [];
    for (const [n, p] of entries({ root: opts?.root })) {
      if (isElementNode(n) && (!opts?.match || opts.match(n, p))) {
        out.push([n, p] as const);
      }
    }
    return out;
  };

  const findProjPath = (
    target: Path | Descendant | undefined,
    root?: string
  ): Path | null => {
    if (target === undefined) return [];
    if (Array.isArray(target)) return target;
    for (const [n, p] of entries({ root })) if (n === target) return p;
    return null;
  };

  const findTextEdge = (
    target: Path | Descendant | undefined,
    root: string | undefined,
    first: boolean
  ): Point | null => {
    const normRoot = root === 'main' ? undefined : root;
    const tp = findProjPath(target, normRoot);
    if (!tp) return null;
    const list = getProjChildren(normRoot);
    const startNode = tp.length === 0 ? null : getNodeAt(list, tp);
    if (tp.length > 0 && !startNode) return null;
    const walk = (ns: readonly Descendant[], pre: Path): Point | null => {
      for (
        let i = first ? 0 : ns.length - 1;
        first ? i < ns.length : i >= 0;
        i += first ? 1 : -1
      ) {
        const n = ns[i];
        const p = [...pre, i];
        if (isTextNode(n)) {
          return {
            offset: first ? 0 : n.text.length,
            path: p,
            ...(normRoot ? { root: normRoot } : {}),
          };
        }
        const hit = walk(n.children, p);
        if (hit) return hit;
      }
      return null;
    };
    return startNode
      ? isTextNode(startNode)
        ? {
            offset: first ? 0 : startNode.text.length,
            path: tp,
            ...(normRoot ? { root: normRoot } : {}),
          }
        : walk(startNode.children, tp)
      : walk(list, []);
  };

  const setSelection = (sel: Selection | null): void => {
    rawTx.setSelection(mapSelectionToRaw(sel));
  };

  const nodeOverrides: Record<string, unknown> = {
    above: (opts?: {
      readonly at?: any;
      readonly match?: (node: Descendant, path: Path) => boolean;
      readonly root?: string;
      readonly type?: string | { readonly key?: string };
    }) => {
      const tType =
        typeof opts?.type === 'string' ? opts.type : opts?.type?.key;
      const at: Path = Array.isArray(opts?.at)
        ? opts.at
        : Array.isArray(opts?.at?.path)
          ? opts.at.path
          : [];
      const kids = getProjChildren(opts?.root);
      for (let len = at.length; len >= 1; len -= 1) {
        const p = at.slice(0, len);
        const n = getNodeAt(kids, p);
        if (
          n &&
          isElementNode(n) &&
          (!tType || n.type === tType) &&
          (!opts?.match || opts.match(n, p))
        ) {
          return [n, p] as const;
        }
      }
      return undefined;
    },
    block: (opts?: {
      readonly match?: (node: ElementNode, path: Path) => boolean;
      readonly root?: string;
    }) => blocks(opts)[0],
    blocks,
    byId: (id: string, root?: string) => {
      for (const [node, path] of blocks({ root })) {
        if (node.id === id) {
          return { key: session.getNodeKey(node), node, path, root };
        }
      }
      return undefined;
    },
    entries,
    get: (
      at?: Path | Descendant | NodeKey | string,
      opts?: string | Record<string, unknown>
    ) => {
      const root =
        typeof opts === 'string'
          ? opts
          : typeof opts?.root === 'string'
            ? opts.root
            : undefined;
      if (Array.isArray(at)) {
        const n = getNodeAt(getProjChildren(root), at);
        return n ? ([n, at] as const) : undefined;
      }
      for (const [n, p] of entries({ root })) {
        if (
          typeof at === 'number' || typeof at === 'string'
            ? String(session.getNodeKey(n)) === String(at)
            : n === at
        ) {
          return [n, p] as const;
        }
      }
      return undefined;
    },
    some: (opts?: {
      readonly match?: (node: Descendant, path: Path) => boolean;
      readonly root?: string;
    }) => !entries(opts).next().done,
    toArray: (opts?: {
      readonly match?: (node: Descendant, path: Path) => boolean;
      readonly reverse?: boolean;
      readonly root?: string;
    }) => Array.from(entries(opts)),
  };

  const nodes = new Proxy(rawTx.nodes, {
    get: (t, p) => {
      if (typeof p === 'string') {
        if (Object.hasOwn(nodeOverrides, p)) return nodeOverrides[p];
        if (Object.hasOwn(NODE_OPTS_ARG, p)) {
          const optIdx = NODE_OPTS_ARG[p];
          const fn = Reflect.get(t, p, t) as (...a: unknown[]) => unknown;
          return (...args: unknown[]) => {
            if (args[optIdx] && typeof args[optIdx] === 'object') {
              args[optIdx] = mapOpts(
                args[optIdx] as Record<string, unknown>,
                p === 'insert'
              );
            }
            return fn.apply(t, args);
          };
        }
      }
      return Reflect.get(t, p, t);
    },
  });

  const records = overlayProxy(rawTx.records, {
    entries: (
      col: string | { readonly key?: string; readonly name?: string }
    ) => {
      const c = resolveCol(col);
      return c ? Object.entries(c) : [];
    },
    get: (
      col: string | { readonly key?: string; readonly name?: string },
      id?: string
    ) => {
      const c = resolveCol(col);
      return id === undefined
        ? c
        : c && isSafeObjectKey(id) && Object.hasOwn(c, id)
          ? c[id]
          : undefined;
    },
    has: (
      col: string | { readonly key?: string; readonly name?: string },
      id: string
    ) => {
      const c = resolveCol(col);
      return Boolean(
        c && isSafeObjectKey(id) && Object.hasOwn(c, id) && c[id] !== undefined
      );
    },
  });

  const overrides: Record<PropertyKey, unknown> = {
    children: getProjChildren,
    getValue: getProjectedDoc,
    insertNode: (path: Path, node: Descendant, root?: string) =>
      path.length === 1
        ? rawTx.insertNodes([], mapInsertIdx(path[0], root), [node], root)
        : rawTx.insertNode(mapPathToRaw(path, root), node, root),
    insertNodes: (
      path: Path,
      index: number,
      list: readonly Descendant[],
      root?: string
    ) =>
      path.length === 0
        ? rawTx.insertNodes([], mapInsertIdx(index, root), list, root)
        : rawTx.insertNodes(mapPathToRaw(path, root), index, list, root),
    marks: overlayProxy(rawTx.marks, {
      set: (
        path: Path,
        marks: Readonly<Record<string, unknown>>,
        root?: string
      ) => rawTx.marks.set(mapPathToRaw(path, root), marks, root),
    }),
    moveNode: (from: Path, to: Path, fromRoot?: string, toRoot?: string) =>
      rawTx.moveNode(
        mapPathToRaw(from, fromRoot),
        to.length === 1
          ? [mapInsertIdx(to[0], toRoot)]
          : mapPathToRaw(to, toRoot),
        fromRoot,
        toRoot
      ),
    nodes,
    plugin: <THandle extends { readonly key: string }>(handle: THandle) => {
      if (!txEditor) return rawTx.plugin(handle);
      const inst = txEditor.plugin(handle);
      return {
        ...inst.api,
        ...inst.commands,
        api: inst.api,
        commands: inst.commands,
        do: inst.do,
        update: inst.update,
      };
    },
    points: {
      after: (target: Path | Descendant, root?: string): Point | null => {
        const normRoot = root === 'main' ? undefined : root;
        const p = findProjPath(target, normRoot);
        if (!p || p.length === 0) return null;
        const nextSib = [...p.slice(0, -1), (p.at(-1) ?? 0) + 1];
        const nextNode = getNodeAt(getProjChildren(normRoot), nextSib);
        return nextNode && isTextNode(nextNode)
          ? {
              offset: 0,
              path: nextSib,
              ...(normRoot ? { root: normRoot } : {}),
            }
          : null;
      },
      end: (target?: Path | Descendant, root?: string) =>
        findTextEdge(target, root, false),
      start: (target?: Path | Descendant, root?: string) =>
        findTextEdge(target, root, true),
    },
    records,
    removeNodes: (path: Path, index: number, count: number, root?: string) => {
      if (path.length === 0 && count > 0) {
        const rawIndices: number[] = [];
        for (let k = 0; k < count; k += 1) {
          const ri = mapProjBlockIdxToRaw(index + k, root);
          if (ri !== -1) rawIndices.push(ri);
        }
        if (rawIndices.length > 0) {
          for (const ri of Array.from(new Set(rawIndices)).sort(
            (a, b) => b - a
          )) {
            rawTx.removeNodes([], ri, 1, root);
          }
          return;
        }
        if (getProjChildren(root).length > 0) return;
      }
      rawTx.removeNodes(mapPathToRaw(path, root), index, count, root);
    },
    selection: Object.assign(() => getProjectedView().selection, {
      collapse: (opts?: Record<string, unknown>) => {
        if (getProjectedView().selection) rawTx.selection.collapse(opts);
      },
      move: (opts?: Record<string, unknown>) => {
        if (getProjectedView().selection) rawTx.selection.move(opts);
      },
      select: setSelection,
      set: setSelection,
    }),
    setSelection,
    slice: {
      replace: (slice: unknown, opts?: Record<string, unknown>) =>
        rawTx.slice.replace(slice, mapOpts(opts)),
    },
    steps: EMPTY_STEPS,
    text: {
      delete: (
        pathOrOpts?: Path | Record<string, unknown>,
        offset?: number,
        length?: number,
        root?: string
      ) => {
        if (Array.isArray(pathOrOpts)) {
          rawTx.text.delete(
            mapPathToRaw(pathOrOpts, root),
            offset,
            length,
            root
          );
        } else if (
          pathOrOpts &&
          typeof pathOrOpts === 'object' &&
          'at' in pathOrOpts &&
          pathOrOpts.at !== undefined
        ) {
          rawTx.text.delete(
            mapOpts(pathOrOpts as Record<string, unknown>),
            offset,
            length,
            root
          );
        } else if (getProjectedView().selection) {
          rawTx.text.delete(pathOrOpts, offset, length, root);
        }
      },
      insert: (
        pathOrText: Path | string,
        offsetOrOpts?: number | Record<string, unknown>,
        value?: string,
        root?: string
      ) => {
        if (typeof pathOrText === 'string') {
          if (
            offsetOrOpts &&
            typeof offsetOrOpts === 'object' &&
            'at' in offsetOrOpts &&
            offsetOrOpts.at !== undefined
          ) {
            rawTx.text.insert(pathOrText, mapOpts(offsetOrOpts), value, root);
          } else if (getProjectedView().selection) {
            rawTx.text.insert(pathOrText, offsetOrOpts, value, root);
          }
        } else {
          rawTx.text.insert(
            mapPathToRaw(pathOrText, root),
            offsetOrOpts,
            value,
            root
          );
        }
      },
    },
    value: Object.assign(() => getProjectedDoc(), {
      get: () => getProjectedDoc(),
      replace: rawTx.value.replace,
    }),
  };

  return new Proxy(rawTx, {
    get: (t, p) => {
      if (Object.hasOwn(overrides, p)) return overrides[p];
      if (typeof p === 'string' && Object.hasOwn(PATH_ROOT_ARG, p)) {
        const rootIdx = PATH_ROOT_ARG[p];
        const fn = Reflect.get(t, p, t) as (...a: unknown[]) => unknown;
        return (...args: unknown[]) => {
          if (Array.isArray(args[0])) {
            args[0] = mapPathToRaw(
              args[0] as Path,
              args[rootIdx] as string | undefined
            );
          }
          return fn.apply(t, args);
        };
      }
      return Reflect.get(t, p, t);
    },
  });
}

const INERT_ANCHOR: AnchorHandle & RangeAnchorHandle = Object.freeze({
  destroy: () => {},
  id: 0,
  read: () => null,
});

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function mapRawBlockIndexToProjected(
  rawBlock: Descendant | undefined,
  projBlocks: readonly Descendant[],
  session: InternalSession
): number {
  if (!rawBlock) return -1;
  const rawOrigin = unwrapProjectionOrigin(rawBlock);
  const rawKey = session.hasNodeKey(rawBlock)
    ? session.getNodeKey(rawBlock)
    : undefined;
  for (let i = 0; i < projBlocks.length; i += 1) {
    const pb = projBlocks[i];
    if (pb === rawBlock || unwrapProjectionOrigin(pb) === rawOrigin) return i;
    if (
      rawKey !== undefined &&
      session.hasNodeKey(pb) &&
      session.getNodeKey(pb) === rawKey
    ) {
      return i;
    }
  }
  return -1;
}

function clampPointOffsetInTree(
  blocks: readonly Descendant[],
  path: Path,
  offset: number
): Point {
  let cur: Descendant | undefined = blocks[path[0]];
  for (let i = 1; i < path.length; i += 1) {
    if (!cur || !isElementNode(cur)) return { offset: 0, path };
    cur = cur.children[path[i]];
  }
  return cur && isTextNode(cur)
    ? { offset: Math.max(0, Math.min(offset, cur.text.length)), path }
    : { offset, path };
}

function projectSelectionForLens(
  rawSel: Selection | null,
  rawView: ReadView,
  projDoc: DocumentValue,
  session: InternalSession
): Selection | null {
  if (!rawSel) return null;
  if (rawSel.kind === 'record') {
    const col =
      projDoc.records && Object.hasOwn(projDoc.records, rawSel.collection)
        ? projDoc.records[rawSel.collection]
        : undefined;
    const visibleIds = col
      ? rawSel.ids.filter(
          (id) => Object.hasOwn(col, id) && col[id] !== undefined
        )
      : [];
    if (visibleIds.length === 0) return null;
    return visibleIds.length === rawSel.ids.length
      ? rawSel
      : { ...rawSel, ids: visibleIds };
  }
  const selRoot = rawSel.root ?? 'main';
  const rawBlocks =
    selRoot === 'main'
      ? rawView.children
      : isSafeObjectKey(selRoot) && Object.hasOwn(rawView.roots, selRoot)
        ? rawView.roots[selRoot]
        : [];
  const projBlocks =
    selRoot === 'main'
      ? projDoc.children
      : projDoc.roots &&
          isSafeObjectKey(selRoot) &&
          Object.hasOwn(projDoc.roots, selRoot)
        ? projDoc.roots[selRoot]
        : null;
  if (!projBlocks) return null;

  if (rawSel.kind === 'text') {
    const aIdx = mapRawBlockIndexToProjected(
      rawBlocks[rawSel.anchor.path[0]],
      projBlocks,
      session
    );
    const fIdx = mapRawBlockIndexToProjected(
      rawBlocks[rawSel.focus.path[0]],
      projBlocks,
      session
    );
    if (aIdx === -1 || fIdx === -1) return null;
    const clampedAnchor = clampPointOffsetInTree(
      projBlocks,
      [aIdx, ...rawSel.anchor.path.slice(1)],
      rawSel.anchor.offset
    );
    const clampedFocus = clampPointOffsetInTree(
      projBlocks,
      [fIdx, ...rawSel.focus.path.slice(1)],
      rawSel.focus.offset
    );
    return {
      ...rawSel,
      anchor: {
        ...rawSel.anchor,
        offset: clampedAnchor.offset,
        path: clampedAnchor.path,
      },
      focus: {
        ...rawSel.focus,
        offset: clampedFocus.offset,
        path: clampedFocus.path,
      },
    };
  }
  if (rawSel.kind === 'node') {
    const mappedPaths: Path[] = [];
    for (const p of rawSel.paths) {
      const idx = mapRawBlockIndexToProjected(
        rawBlocks[p[0]],
        projBlocks,
        session
      );
      if (idx !== -1) mappedPaths.push([idx, ...p.slice(1)]);
    }
    return mappedPaths.length === 0 ? null : { ...rawSel, paths: mappedPaths };
  }
  if (rawSel.kind === 'grid') {
    const idx = mapRawBlockIndexToProjected(
      rawBlocks[rawSel.tablePath[0]],
      projBlocks,
      session
    );
    return idx === -1
      ? null
      : { ...rawSel, tablePath: [idx, ...rawSel.tablePath.slice(1)] };
  }
  return rawSel;
}

function collectLensCapabilityIds(
  lens: CoreEditorViewScope['lens']
): Set<symbol> {
  const ids = new Set<symbol>();
  if (!lens) return ids;
  if (lens.capabilityId) ids.add(lens.capabilityId);
  const caps = lens.plugin?.spec?.capabilities;
  if (Array.isArray(caps)) {
    for (const c of caps) ids.add(c.id);
  } else if (typeof caps === 'function') {
    for (const c of caps(lens.plugin?.defaultOptions ?? {})) ids.add(c.id);
  }
  return ids;
}

function toDocInput(v: ReadView): DocumentValue {
  return {
    children: v.children,
    ...(Object.keys(v.meta).length > 0 ? { meta: v.meta } : {}),
    ...(Object.keys(v.records).length > 0 ? { records: v.records } : {}),
    ...(Object.keys(v.roots).length > 0 ? { roots: v.roots } : {}),
  };
}

function applyLensToView(
  cur: ReadView,
  lens: NonNullable<CoreEditorViewScope['lens']>,
  session: InternalSession
): ReadView {
  // Fail-closed: NEVER swallow lens.projectValue errors.
  const lensDoc = lens.projectValue(toDocInput(cur));
  return {
    children: lensDoc.children,
    meta: lensDoc.meta ?? EMPTY_META,
    records: lensDoc.records ?? EMPTY_RECORDS,
    roots: lensDoc.roots ?? EMPTY_ROOTS,
    selection: projectSelectionForLens(cur.selection, cur, lensDoc, session),
    storedMarks: cur.storedMarks,
  };
}

/** Creates a scoped Editor view backed by the parent editor's core runtime and unified EDITOR_INTERNALS. */
export function createCoreEditorView(
  parentEditor: Editor,
  scope: CoreEditorViewScope
): Editor & {
  readonly destroy: () => void;
  readonly editor: Editor;
  readonly options: Record<string, unknown>;
} {
  registerProjectedTxWrapper(wrapProjectedTransaction);
  const parentControls = EDITOR_INTERNALS.get(parentEditor);
  const rootEditor = parentControls?.parentEditor ?? parentEditor;
  const rootControls = EDITOR_INTERNALS.get(rootEditor) ?? parentControls;
  const parentPluginRuntime = EDITOR_PLUGIN_RUNTIMES.get(rootEditor);
  const scopeChain: readonly CoreEditorViewScope[] = [
    ...(parentControls?.getViewScopeChain?.() ?? []),
    scope,
  ];

  let destroyed = false;
  let localReadOnly: boolean | undefined = scope.readOnly;
  let localViewing: boolean | undefined;
  let localFocused = false;
  let scopedRoot: string | undefined;
  let hasExplicitRoot = false;
  for (const s of scopeChain) {
    if (typeof s.root === 'string' && s.root.length > 0) {
      hasExplicitRoot = true;
      scopedRoot = s.root === 'main' ? undefined : s.root;
    }
  }
  const getRootName = (): string | undefined =>
    scopedRoot ?? (hasExplicitRoot ? 'main' : rootEditor.read.view.root());
  const ancestorLenses = scopeChain
    .map((s) => s.lens)
    .filter((l): l is NonNullable<CoreEditorViewScope['lens']> => Boolean(l));
  const anyReadOnlyLens = ancestorLenses.some((l) => l.readOnly);
  const hasProjection = scopeChain.some((s) =>
    Boolean(s.projectionMode || s.lens)
  );
  const scopedUserId = scope.userId ?? parentEditor.userId;

  const viewAdmissionChecks = new Set<EditorAdmissionCheck>();
  const viewCleanups = new Set<() => void>();
  const viewStateListeners = new Set<() => void>();
  let cachedPluginKit: CompiledKit | null = null;
  type ViewPluginEntry = {
    readonly access: PluginHandleAccess<any, any, any, any>;
    readonly readMeta: PluginReadMeta;
    readonly viewStore: StateStore<Record<string, unknown>>;
  };
  const viewPluginCache = new Map<AnyPluginHandle, ViewPluginEntry>();
  const resolvingViewPlugins = new Map<AnyPluginHandle, ViewPluginEntry>();

  const skipCapIds = new Set<symbol>();
  for (const lens of ancestorLenses) {
    for (const id of collectLensCapabilityIds(lens)) skipCapIds.add(id);
  }
  if (scopeChain.some((s) => Boolean(s.projectionMode))) {
    skipCapIds.add(AUTHORED_CAPABILITY_ID);
  }

  const isParentDestroyed = (): boolean =>
    Boolean(
      parentControls?.isDestroyed() ||
      rootControls?.isDestroyed() ||
      rootControls?.getRawSession().destroyed
    );
  const isViewReadOnly = (): boolean => {
    if (destroyed || anyReadOnlyLens || localReadOnly === true) {
      return true;
    }
    return Boolean(
      parentEditor.read.readOnly() || parentEditor.read.view.isReadOnly()
    );
  };
  const isWriteBlocked = (): boolean =>
    destroyed ||
    isParentDestroyed() ||
    isViewReadOnly() ||
    Boolean(rootControls?.isReadOnlyGuarded());

  const viewGateCheck: EditorAdmissionCheck | undefined = (
    draft: CommitDraft
  ) => {
    for (const lens of ancestorLenses) {
      const res = lens.checkWrite(draft);
      if (res && !res.allow) return res;
    }
    for (const check of [...viewAdmissionChecks]) {
      const res = check(draft);
      if (
        res === false ||
        (Boolean(res) &&
          typeof res === 'object' &&
          (('allow' in (res as object) &&
            (res as { allow?: unknown }).allow === false) ||
            ('ok' in (res as object) &&
              (res as { ok?: unknown }).ok === false)))
      ) {
        return res;
      }
    }
    return { allow: true };
  };

  let cachedSess: InternalSession | null = null;
  let cachedVer = -1;
  let cachedEpoch = -1;
  let cachedKit: CompiledKit | null = null;
  let cachedReadView: ReadView | null = null;
  let cachedDocValue: DocumentValue | null = null;

  let effectiveAuthoredScope: CoreEditorViewScope | undefined;
  for (const s of scopeChain) {
    if (s.projectionMode && s.projectAuthored) effectiveAuthoredScope = s;
  }

  const projectDocFromRaw = (
    rawValue: DocumentValue,
    rawSelection: Selection | null,
    rawStoredMarks: Readonly<Record<string, unknown>> | null,
    session: InternalSession,
    extraSkip?: ReadonlySet<symbol>
  ): ReadView => {
    const { kit } = parentEditor;
    const combinedSkip =
      extraSkip && extraSkip.size > 0
        ? new Set<symbol>([...skipCapIds, ...extraSkip])
        : skipCapIds;
    const rawView: ReadView = {
      children: rawValue.children,
      meta: rawValue.meta ?? EMPTY_META,
      records: rawValue.records ?? EMPTY_RECORDS,
      roots: rawValue.roots ?? EMPTY_ROOTS,
      selection: rawSelection,
      storedMarks: rawStoredMarks,
    };

    let curView: ReadView;
    if (
      effectiveAuthoredScope?.projectionMode &&
      effectiveAuthoredScope.projectAuthored &&
      !extraSkip?.has(AUTHORED_CAPABILITY_ID)
    ) {
      let filteredRecords = rawValue.records;
      for (const lens of ancestorLenses) {
        if (!filteredRecords || Object.keys(filteredRecords).length === 0) {
          break;
        }
        filteredRecords = lens.projectValue({
          children: rawValue.children,
          ...(rawValue.meta && Object.keys(rawValue.meta).length > 0
            ? { meta: rawValue.meta }
            : {}),
          records: filteredRecords,
          ...(rawValue.roots && Object.keys(rawValue.roots).length > 0
            ? { roots: rawValue.roots }
            : {}),
        }).records;
      }
      const docForAuthored: DocumentValue = {
        children: rawValue.children,
        ...(rawValue.meta && Object.keys(rawValue.meta).length > 0
          ? { meta: rawValue.meta }
          : {}),
        ...(filteredRecords && Object.keys(filteredRecords).length > 0
          ? { records: filteredRecords }
          : {}),
        ...(rawValue.roots && Object.keys(rawValue.roots).length > 0
          ? { roots: rawValue.roots }
          : {}),
      };
      const authoredDoc = effectiveAuthoredScope.projectAuthored(
        docForAuthored,
        effectiveAuthoredScope.projectionMode
      );
      curView = runReadProjectionCaps(
        session,
        {
          children: authoredDoc.children,
          meta: authoredDoc.meta ?? EMPTY_META,
          records: authoredDoc.records ?? EMPTY_RECORDS,
          roots: authoredDoc.roots ?? EMPTY_ROOTS,
          selection: rawSelection,
          storedMarks: rawStoredMarks,
        },
        kit.capabilities,
        combinedSkip
      );
    } else if (rootControls && rawValue === session.valueRef) {
      curView = rootControls.projectRawReadView(
        combinedSkip.size > 0 ? combinedSkip : undefined
      );
    } else {
      curView = runReadProjectionCaps(
        session,
        rawView,
        kit.capabilities,
        combinedSkip
      );
    }

    for (const lens of ancestorLenses) {
      curView = applyLensToView(curView, lens, session);
    }

    preserveDocProjectedNodeKeys(rawValue, curView, session.copyNodeKey);
    return curView;
  };

  const runInWriteGate = <T>(fn: () => T): T => {
    const withProjection =
      hasProjection && rootControls
        ? () =>
            rootControls.runWithTxProjector(
              {
                projectView: (rawDoc, rawSel, rawMarks) =>
                  projectDocFromRaw(
                    rawDoc,
                    rawSel,
                    rawMarks,
                    rootControls.getRawSession()
                  ),
                txEditor: view,
              },
              fn
            )
        : fn;
    return (ancestorLenses.length > 0 || viewAdmissionChecks.size > 0) &&
      rootControls
      ? rootControls.runWithAdmissionCheck(viewGateCheck, withProjection)
      : withProjection();
  };

  const getProjectedRead = (): ReadView => {
    if (destroyed || isParentDestroyed()) return DESTROYED_READ_VIEW;
    const rawSession = rootControls?.getRawSession();
    if (!rawSession || rawSession.destroyed) return DESTROYED_READ_VIEW;
    if (!hasProjection && rootControls) {
      return rootControls.projectRawReadView();
    }
    if (
      cachedReadView !== null &&
      cachedSess === rawSession &&
      cachedVer === rawSession.version &&
      cachedEpoch === rawSession.readEpoch &&
      cachedKit === parentEditor.kit
    ) {
      return cachedReadView;
    }
    const projected = projectDocFromRaw(
      rawSession.valueRef,
      rawSession.selection,
      rawSession.storedMarks,
      rawSession
    );
    cachedSess = rawSession;
    cachedVer = rawSession.version;
    cachedEpoch = rawSession.readEpoch;
    cachedKit = parentEditor.kit;
    cachedReadView = projected;
    cachedDocValue = viewToDocumentValue(projected);
    return projected;
  };

  const sanitizeCommit = (commit: Commit | null): Commit | null => {
    if (!commit || !hasProjection) return commit;
    const rawSession = rootControls?.getRawSession();
    if (!rawSession) return commit;
    const beforeView = projectDocFromRaw(
      commit.before,
      commit.selectionBefore,
      null,
      rawSession
    );
    const afterView = projectDocFromRaw(
      commit.after,
      commit.selectionAfter,
      null,
      rawSession
    );
    return {
      ...commit,
      after: viewToDocumentValue(afterView),
      before: viewToDocumentValue(beforeView),
      selectionAfter: afterView.selection,
      selectionBefore: beforeView.selection,
      steps: Object.freeze([]),
    };
  };

  const getGuardedHistoryPort = () => {
    if (destroyed || isParentDestroyed()) return undefined;
    const raw:
      | (import('./ports').HistoryReplayPortApi & HistoryReplayExtensions)
      | undefined = rootControls?.getRawSession().getPort(HistoryReplayPort);
    if (!raw) return undefined;
    const { restore, toJSON } = raw;
    const blockHistoryAdmin = () => isWriteBlocked() || hasProjection;
    return {
      ...raw,
      canRedo: () => (isWriteBlocked() ? false : raw.canRedo()),
      canUndo: () => (isWriteBlocked() ? false : raw.canUndo()),
      clear: () => {
        if (!blockHistoryAdmin()) runInWriteGate(() => raw.clear());
      },
      record: (
        effect: unknown,
        value: unknown,
        opts?: Readonly<Record<string, unknown>>
      ) => {
        if (!blockHistoryAdmin()) {
          runInWriteGate(() => raw.record?.(effect, value, opts));
        }
      },
      recordEffect: (label: string, undo: () => void, redo: () => void) => {
        if (!blockHistoryAdmin()) {
          runInWriteGate(() => raw.recordEffect?.(label, undo, redo));
        }
      },
      redo: () => (isWriteBlocked() ? false : runInWriteGate(() => raw.redo())),
      register: (...args: unknown[]) =>
        blockHistoryAdmin()
          ? () => {}
          : runInWriteGate(
              () =>
                (
                  raw.register as ((...a: unknown[]) => () => void) | undefined
                )?.(...args) ?? (() => {})
            ),
      ...(restore
        ? {
            restore: (snapshot: unknown) =>
              blockHistoryAdmin()
                ? false
                : runInWriteGate(() => restore(snapshot)),
          }
        : {}),
      ...(toJSON
        ? {
            toJSON: () =>
              hasProjection
                ? { redos: [], schema: {}, undos: [], version: 9 }
                : toJSON(),
          }
        : {}),
      undo: () => (isWriteBlocked() ? false : runInWriteGate(() => raw.undo())),
    };
  };

  const scopedTx: Editor['tx'] = (fn, meta) => {
    if (isWriteBlocked()) return null;
    const mergedMeta: CommitMeta | undefined =
      scopedUserId && !meta?.userId ? { ...meta, userId: scopedUserId } : meta;
    return runInWriteGate(() => rootEditor.tx(fn, mergedMeta));
  };

  const guardedProxyCache = new WeakMap<object, object>();
  const refusingProxyCache = new WeakMap<object, object>();

  const wrapGuardedValue = (val: unknown, targetObj: object): unknown => {
    if (typeof val === 'function') {
      return (...args: unknown[]) =>
        isWriteBlocked()
          ? withEditorReadOnlyGuard(rootEditor, () =>
              (val as (...a: unknown[]) => unknown).apply(targetObj, args)
            )
          : runInWriteGate(() =>
              (val as (...a: unknown[]) => unknown).apply(targetObj, args)
            );
    }
    return val && typeof val === 'object' ? wrapGuardedObject(val) : val;
  };

  const wrapGuardedObject = <T extends object>(target: T): T => {
    const cached = guardedProxyCache.get(target);
    if (cached) return cached as T;
    const proxy = new Proxy(target, {
      get: (obj, prop) => wrapGuardedValue(Reflect.get(obj, prop, obj), obj),
      getOwnPropertyDescriptor: (obj, prop) => {
        const desc = Reflect.getOwnPropertyDescriptor(obj, prop);
        if (!desc || !desc.configurable || desc.get || desc.set) return desc;
        return { ...desc, value: wrapGuardedValue(desc.value, obj) };
      },
    });
    guardedProxyCache.set(target, proxy);
    return proxy;
  };

  const wrapRefusingValue = (
    val: unknown,
    targetObj: object,
    refusedValue: unknown
  ): unknown => {
    if (typeof val === 'function') {
      return (...args: unknown[]) =>
        isWriteBlocked()
          ? refusedValue
          : runInWriteGate(() =>
              (val as (...a: unknown[]) => unknown).apply(targetObj, args)
            );
    }
    return val && isPlainObject(val)
      ? wrapRefusingObject(val, refusedValue)
      : val;
  };

  const wrapRefusingObject = <T extends object>(
    target: T,
    refusedValue: unknown = false
  ): T => {
    const cached = refusingProxyCache.get(target);
    if (cached) return cached as T;
    const proxy = new Proxy(target, {
      apply: (fn, thisArg, args) =>
        isWriteBlocked()
          ? refusedValue
          : runInWriteGate(() =>
              Reflect.apply(fn as (...a: unknown[]) => unknown, thisArg, args)
            ),
      get: (obj, prop) =>
        wrapRefusingValue(Reflect.get(obj, prop, obj), obj, refusedValue),
      getOwnPropertyDescriptor: (obj, prop) => {
        const desc = Reflect.getOwnPropertyDescriptor(obj, prop);
        if (!desc || !desc.configurable || desc.get || desc.set) return desc;
        return {
          ...desc,
          value: wrapRefusingValue(desc.value, obj, refusedValue),
        };
      },
    });
    refusingProxyCache.set(target, proxy);
    return proxy;
  };

  const wrapViewStateStore = <T extends object>(
    store: StateStore<T>
  ): StateStore<T> => ({
    get: store.get,
    set: ((...args: [any, any?]) => {
      if (!isWriteBlocked()) {
        const target = store.set as (...a: [any, any?]) => void;
        target(...args);
      }
    }) as StateStore<T>['set'],
    snapshot: () => store.snapshot(),
    subscribe: (listener) => {
      if (destroyed || isParentDestroyed()) return () => {};
      const unsub = store.subscribe(listener);
      viewCleanups.add(unsub);
      return () => {
        viewCleanups.delete(unsub);
        unsub();
      };
    },
  });

  const getOrResolveViewPlugin = (key: string, handle: AnyPluginHandle) => {
    const curKit = parentEditor.kit;
    if (cachedPluginKit !== curKit) {
      viewPluginCache.clear();
      cachedPluginKit = curKit;
    }
    const entry = curKit.pluginsByKey.get(key);
    const activeHandle = entry ? entry.handle : handle;
    let cached = viewPluginCache.get(activeHandle);
    if (cached) return cached;
    const inFlight = resolvingViewPlugins.get(activeHandle);
    if (inFlight) return inFlight;
    if (parentPluginRuntime) {
      try {
        cached = parentPluginRuntime.resolvePluginForView(
          view,
          key,
          activeHandle,
          wrapViewStateStore,
          (partial) => {
            resolvingViewPlugins.set(activeHandle, partial);
          }
        );
        viewPluginCache.set(activeHandle, cached);
      } finally {
        resolvingViewPlugins.delete(activeHandle);
      }
    }
    return cached;
  };

  const surface: EditorSurfaceRuntime = {
    getDocValue: () => {
      if (destroyed || isParentDestroyed()) return DESTROYED_DOC_VALUE;
      if (!hasProjection) return parentEditor.read.value();
      getProjectedRead();
      return cachedDocValue ?? DESTROYED_DOC_VALUE;
    },
    getEditor: () => view,
    getHistoryPort: getGuardedHistoryPort,
    getLastCommit: () =>
      destroyed || isParentDestroyed()
        ? null
        : sanitizeCommit(rootEditor.lastCommit()),
    getProjectedRead,
    getSession: () =>
      rootControls?.getRawSession() ??
      (parentEditor.getSession() as InternalSession),
    hasReadMiddleware: (name) =>
      parentPluginRuntime?.hasReadMiddleware(name) ?? false,
    isDestroyed: () => destroyed || isParentDestroyed(),
    isFocused: () =>
      !destroyed &&
      !isParentDestroyed() &&
      (localFocused || parentEditor.read.view.isFocused()),
    isProjected: () =>
      hasProjection ||
      Boolean(scopedRoot) ||
      (parentEditor.kit.hookMask & HOOK_PROJECT_READ) !== 0,
    isReadOnly: isViewReadOnly,
    isViewing: () => localViewing ?? parentEditor.read.view.isViewing(),
    isWriteBlocked,
    resolveInstalledPluginApi: (keys: readonly string[]) => {
      for (const key of keys) {
        const entry = parentEditor.kit.pluginsByKey.get(key);
        if (entry) {
          const resolved = getOrResolveViewPlugin(key, entry.handle);
          if (resolved?.access.api && typeof resolved.access.api === 'object') {
            return wrapGuardedObject(
              resolved.access.api as Record<string, unknown>
            );
          }
        }
      }
      return undefined;
    },
    rootName: getRootName,
    runWithCommandMiddleware: <T>(
      cmdName: string,
      input: unknown,
      baseFn: (resolvedInput: unknown) => T
    ): T =>
      parentPluginRuntime
        ? parentPluginRuntime.runWithCommandMiddleware(
            cmdName,
            input,
            baseFn,
            view
          )
        : baseFn(input),
    runWithReadMiddleware: (name, input, baseFn) =>
      parentPluginRuntime
        ? parentPluginRuntime.runWithReadMiddleware(name, input, baseFn, view)
        : baseFn(input),
    scopedRoot,
    setFocused: (focused: boolean) => {
      localFocused = focused;
    },
    tx: scopedTx,
    withoutMerging: (fn: () => void) =>
      parentEditor.update.history.withoutMerging(fn),
    withoutSaving: (fn: () => void) =>
      parentEditor.update.history.withoutSaving(fn),
  };

  const scopedRead = createEditorRead(surface);
  const scopedUpdate = createEditorUpdate(surface, scopedRead);
  const scopedApi = createEditorApi(surface, scopedRead);

  const viewCustomApiOverrides = new Map<string, unknown>();
  const baseApiKeys = new Set(Object.keys(scopedApi));
  for (const [k, desc] of Object.entries(
    Object.getOwnPropertyDescriptors(parentEditor.api)
  )) {
    if (baseApiKeys.has(k)) continue;
    Object.defineProperty(scopedApi, k, {
      configurable: true,
      enumerable: desc.enumerable ?? true,
      get: () =>
        viewCustomApiOverrides.has(k)
          ? viewCustomApiOverrides.get(k)
          : wrapGuardedValue(
              Reflect.get(parentEditor.api, k, parentEditor.api),
              parentEditor.api
            ),
      set: (val: unknown) => {
        if (!isWriteBlocked()) viewCustomApiOverrides.set(k, val);
      },
    });
  }

  const getGuardedPort = <T>(token: PortToken<T>): T | undefined => {
    if (destroyed) return undefined;
    if (token === (HistoryReplayPort as unknown as PortToken<T>)) {
      return getGuardedHistoryPort() as unknown as T | undefined;
    }
    const rawPort = parentEditor.getPort(token);
    if (!rawPort || typeof rawPort !== 'object') return rawPort;
    if (
      scopedRoot !== undefined &&
      token === (LockPolicyPort as unknown as PortToken<T>)
    ) {
      const lockPort = rawPort as unknown as LockPolicyPortApi;
      const wrapped: LockPolicyPortApi = {
        isPathLocked: (path, root, options) =>
          lockPort.isPathLocked(path, root ?? scopedRoot, options),
        isRootLocked: (root) => lockPort.isRootLocked(root ?? scopedRoot),
      };
      return wrapped as unknown as T;
    }
    if (token === (AuthoredPolicyPort as unknown as PortToken<T>)) {
      return new Proxy(rawPort as Record<string, unknown>, {
        get(obj, prop) {
          const val = Reflect.get(obj, prop, obj);
          if (typeof val !== 'function') return val;
          if (
            prop === 'getMode' ||
            prop === 'getViewMode' ||
            prop === 'project'
          ) {
            return (...args: unknown[]) =>
              (val as (...a: unknown[]) => unknown).apply(obj, args);
          }
          return (...args: unknown[]) =>
            isWriteBlocked()
              ? false
              : runInWriteGate(() =>
                  (val as (...a: unknown[]) => unknown).apply(obj, args)
                );
        },
      }) as unknown as T;
    }
    return wrapGuardedObject(rawPort);
  };

  const destroyView = (): void => {
    if (destroyed) return;
    destroyed = true;
    cachedReadView = null;
    cachedDocValue = null;
    for (const fn of [...viewCleanups]) {
      try {
        fn();
      } catch {
        /* isolate view cleanup errors */
      }
    }
    viewCleanups.clear();
    viewAdmissionChecks.clear();
    viewStateListeners.clear();
    viewPluginCache.clear();
  };

  const viewSessionFacade: DocumentSession = {
    destroy: destroyView,
    detach: destroyView,
    get epoch() {
      return parentEditor.getSession().epoch;
    },
    get id() {
      return `${parentEditor.getSession().id}:view`;
    },
    value: () => (destroyed ? DESTROYED_DOC_VALUE : scopedRead.value()),
  };

  const subscribeViewCommit = (
    subscribeFn: Editor['subscribe'],
    listener: (commit: Commit) => void
  ): (() => void) => {
    if (destroyed || isParentDestroyed()) return () => {};
    const unsub = subscribeFn((commit) => {
      if (destroyed || isParentDestroyed()) return;
      const safe = sanitizeCommit(commit);
      if (safe) listener(safe);
    });
    viewCleanups.add(unsub);
    return () => {
      viewCleanups.delete(unsub);
      unsub();
    };
  };

  const viewKey: EditorKeyHelper = Object.assign(
    (node?: Descendant | Path) => {
      if (!node || destroyed) return parentEditor.key.id;
      const rawSession = rootControls?.getRawSession();
      if (!rawSession) return parentEditor.key.id;
      const target = Array.isArray(node) ? scopedRead.node(node) : node;
      return target
        ? String(rawSession.getNodeKey(target))
        : parentEditor.key.id;
    },
    { id: parentEditor.key.id }
  );

  const view: Editor & {
    readonly destroy: () => void;
    readonly editor: Editor;
    readonly options: Record<string, unknown>;
  } = {
    _resolvePlugin: (key, handle) => {
      const resolved = getOrResolveViewPlugin(key, handle);
      const access =
        resolved?.access ?? parentEditor._resolvePlugin(key, handle);
      return {
        ...access,
        api:
          access.api && typeof access.api === 'object'
            ? wrapGuardedObject(access.api as object)
            : access.api,
        do:
          access.do && typeof access.do === 'object'
            ? wrapRefusingObject(access.do as object, false)
            : access.do,
        state: resolved ? access.state : wrapViewStateStore(access.state),
      };
    },
    anchor: <T = any>(target: any, aOpts?: Record<string, unknown>) => {
      if (destroyed || isParentDestroyed()) {
        return { release: () => {}, resolve: () => null };
      }
      const a = parentEditor.anchor<T>(target, aOpts);
      const release = () => {
        viewCleanups.delete(release);
        a.release();
      };
      viewCleanups.add(release);
      return {
        ...a,
        release,
        resolve: (ed?: any) =>
          destroyed || isParentDestroyed() ? null : a.resolve(ed),
      };
    },
    api: scopedApi,
    applySteps: (steps, meta) =>
      isWriteBlocked()
        ? null
        : runInWriteGate(() => rootEditor.applySteps(steps, meta)),
    attach: (lazyPlugins) => {
      if (!isWriteBlocked() && !hasProjection) parentEditor.attach(lazyPlugins);
    },
    can: Object.assign(
      (fn: Parameters<Editor['can']>[0]) =>
        isWriteBlocked() ? false : runInWriteGate(() => rootEditor.can(fn)),
      {
        command: (...args: unknown[]) =>
          isWriteBlocked() ? false : parentEditor.can.command(...args),
      }
    ),
    createAnchor: (point, root) => {
      if (destroyed || isParentDestroyed()) return INERT_ANCHOR;
      const effRoot = root === 'main' ? undefined : (root ?? scopedRoot);
      const handle = rootEditor.createAnchor(point, effRoot);
      const cleanup = () => handle.destroy();
      viewCleanups.add(cleanup);
      return {
        ...handle,
        destroy: () => {
          viewCleanups.delete(cleanup);
          handle.destroy();
        },
        read: () => (destroyed || isParentDestroyed() ? null : handle.read()),
      };
    },
    createRangeAnchor: (anchor, focus, root) => {
      if (destroyed || isParentDestroyed()) return INERT_ANCHOR;
      const effRoot = root === 'main' ? undefined : (root ?? scopedRoot);
      const handle = rootEditor.createRangeAnchor(anchor, focus, effRoot);
      const cleanup = () => handle.destroy();
      viewCleanups.add(cleanup);
      return {
        ...handle,
        destroy: () => {
          viewCleanups.delete(cleanup);
          handle.destroy();
        },
        read: () => (destroyed || isParentDestroyed() ? null : handle.read()),
      };
    },
    destroy: destroyView,
    editor: parentEditor,
    getPort: getGuardedPort,
    getSession: () => viewSessionFacade,
    id: parentEditor.id,
    key: viewKey,
    get kit() {
      return parentEditor.kit;
    },
    lastCommit: () =>
      destroyed || isParentDestroyed()
        ? null
        : sanitizeCommit(rootEditor.lastCommit()),
    options: scope.rawOptions ?? {},
    plugin: <THandle extends { readonly key: string }>(
      handle: THandle
    ): PluginInstanceAccess<THandle> => {
      if (!parentEditor.kit.pluginsByKey.has(handle.key)) {
        return buildEmptyPluginInstance<THandle>(
          handle.key,
          wrapViewStateStore(createStateStore<Record<string, unknown>>({}))
        );
      }
      const rawHandle = handle as unknown as AnyPluginHandle;
      const entry = parentEditor.kit.pluginsByKey.get(handle.key);
      const activeHandle = entry ? entry.handle : rawHandle;
      const resolved = getOrResolveViewPlugin(handle.key, activeHandle);
      const access =
        resolved?.access ?? parentEditor._resolvePlugin(handle.key, rawHandle);
      const guardedCommands =
        access.do && typeof access.do === 'object'
          ? wrapRefusingObject(access.do as object, false)
          : access.do;
      const guardedUpdateMethods = wrapRefusingObject(
        resolved?.readMeta.updateMethods ??
          (access.do as Record<string, unknown>),
        false
      );
      const viewStoreObj =
        resolved?.viewStore ??
        wrapViewStateStore(createStateStore<Record<string, unknown>>({}));
      const nodeType = activeHandle.spec.node?.type ?? activeHandle.key;
      return {
        ...access,
        api: (access.api && typeof access.api === 'object'
          ? wrapGuardedObject(access.api as object)
          : access.api) as ExtractPluginApi<THandle>,
        commands: guardedCommands as ExtractPluginCommands<THandle>,
        do: guardedCommands as ExtractPluginCommands<THandle>,
        installed: true,
        key: handle.key,
        options: access.options as ExtractPluginOptions<THandle>,
        read: wrapGuardedObject(
          resolved?.readMeta.readProxy ?? {
            list: () => [],
            reviewOf: () => ({ marks: [] }),
            ...(access.api as Record<string, unknown>),
          }
        ) as unknown as PluginInstanceAccess<THandle>['read'],
        rules: activeHandle.spec.rules ?? {},
        schema: {
          element: parentEditor.kit.schema.element(nodeType) ?? {},
          mark: {},
          property: {},
          type: nodeType,
        },
        shortcuts: activeHandle.spec.shortcuts ?? {},
        slots: resolved?.readMeta.slots ?? activeHandle.spec.slots ?? {},
        state: access.state as StateStore<ExtractPluginState<THandle>>,
        store: access.state as PluginInstanceAccess<THandle>['store'],
        update: Object.assign(
          (_uOpts?: Record<string, unknown>) => guardedUpdateMethods,
          guardedUpdateMethods
        ) as PluginInstanceAccess<THandle>['update'],
        viewStore: makePluginViewStoreAdapter(
          viewStoreObj
        ) as unknown as PluginInstanceAccess<THandle>['viewStore'],
      };
    },
    read: scopedRead,
    root: (name) =>
      createRootScope(
        { api: scopedApi, read: scopedRead, scopedRoot, tx: scopedTx },
        name
      ),
    subscribe: (listener) =>
      subscribeViewCommit(rootEditor.subscribe, listener),
    subscribeCommit: (listener) =>
      subscribeViewCommit(rootEditor.subscribeCommit, listener),
    swapSession: (next) =>
      isWriteBlocked() || hasProjection
        ? viewSessionFacade
        : parentEditor.swapSession(next),
    tx: scopedTx,
    update: scopedUpdate,
    use: ((handle: PluginHandle<any, any, any, any, any, any>) =>
      handle.of(view)) as Editor['use'],
    userId: scopedUserId,
  };

  EDITOR_INTERNALS.set(view, {
    admissionChecks: viewAdmissionChecks,
    getRawSession: () =>
      rootControls?.getRawSession() ??
      (parentEditor.getSession() as InternalSession),
    getViewFlags: () => ({
      focused: localFocused,
      readOnly: anyReadOnlyLens ? true : localReadOnly,
      root: getRootName(),
      viewing: localViewing,
    }),
    getViewScopeChain: () => scopeChain,
    isDestroyed: () => destroyed || isParentDestroyed(),
    isDryRun: () => rootControls?.isDryRun() ?? false,
    isReadOnlyGuarded: () => Boolean(rootControls?.isReadOnlyGuarded()),
    isView: true,
    parentEditor: rootEditor,
    projectRawReadView: (extraSkip) => {
      if (!extraSkip || extraSkip.size === 0) return getProjectedRead();
      const rawSession = rootControls?.getRawSession();
      if (!rawSession || destroyed || isParentDestroyed()) {
        return DESTROYED_READ_VIEW;
      }
      return projectDocFromRaw(
        rawSession.valueRef,
        rawSession.selection,
        rawSession.storedMarks,
        rawSession,
        extraSkip
      );
    },
    registerAdmissionCheck: (check) => {
      if (isWriteBlocked() || hasProjection) return () => {};
      viewAdmissionChecks.add(check);
      const dispose = () => {
        viewCleanups.delete(dispose);
        viewAdmissionChecks.delete(check);
      };
      viewCleanups.add(dispose);
      return dispose;
    },
    runReadOnlyGuarded: <T>(fn: () => T): T =>
      withEditorReadOnlyGuard(rootEditor, fn),
    runWithAdmissionCheck: <T>(check: EditorAdmissionCheck, fn: () => T): T =>
      rootControls ? rootControls.runWithAdmissionCheck(check, fn) : fn(),
    runWithTxProjector: <T>(projector: TxProjectorContext, fn: () => T): T =>
      rootControls ? rootControls.runWithTxProjector(projector, fn) : fn(),
    setViewFlags: (patch) => {
      let changed = false;
      if (patch.focused !== undefined && localFocused !== patch.focused) {
        localFocused = patch.focused;
        changed = true;
      }
      if (patch.readOnly !== undefined) {
        const nextRo = anyReadOnlyLens ? true : patch.readOnly;
        if (localReadOnly !== nextRo) {
          localReadOnly = nextRo;
          changed = true;
        }
      }
      if (patch.viewing !== undefined && localViewing !== patch.viewing) {
        localViewing = patch.viewing;
        changed = true;
      }
      if (changed) for (const l of [...viewStateListeners]) l();
    },
    subscribeViewState: (listener) => {
      viewStateListeners.add(listener);
      return () => {
        viewStateListeners.delete(listener);
      };
    },
  });

  return view;
}
