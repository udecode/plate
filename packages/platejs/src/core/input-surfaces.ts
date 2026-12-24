import { comparePoints } from './clone';
import { definePlugin } from './define-plugin';
import {
  createEditorUpdate,
  createMountedApi,
  createRootScope,
} from './editor-api';
import {
  canCommand,
  pluginsSurface,
  reconfigurePlugins,
} from './editor-plugins';
import {
  createMountedRead,
  SHARED_NODE_QUERIES,
  SHARED_POINT_QUERIES,
} from './editor-read';
import { isObj, isString } from './plugin-utils';
import { uniqueHolder } from './queries/editor';
import {
  nodesBlock as queryNodesBlock,
  nodesBlocks as queryNodesBlocks,
  nodesById as queryNodesById,
  nodesEntries as queryNodesEntries,
  type QueryBlocksOptions,
  valueGet as queryValueGet,
} from './queries/nodes';
import { rangesGet as queryRangesGet } from './queries/ranges';
import { selectionNodeMode as querySelectionNodeMode } from './queries/selection';
import { sliceExport as querySliceExport } from './queries/slice';
import { textString as queryTextString } from './queries/text';
import { readStateOf } from './reader';
import { getTxScope } from './scope-coords';
import { explicitRootOf, trySelectionRoot } from './selection-root';
import { normalizeRoot } from './step-validate';
import { defineSurface, defineTxExtension } from './surfaces';
import { getTxDraft } from './tx-internal';
import { deleteRecord, getRecordCollection, setRecord } from './tx-operations';
import type { RecordCollectionRef, Transaction } from './tx-types';
import { resolveCollectionKey } from './tx-utils';
import type { Point, Selection } from './types';
import * as blocks from './verbs/blocks';
import * as brk from './verbs/break';
import * as delVerbs from './verbs/delete';
import * as insert from './verbs/insert';
import * as marks from './verbs/marks';
import * as remove from './verbs/remove';
import * as roots from './verbs/roots';
import * as sel from './verbs/selection';
import * as setVerbs from './verbs/set';
import * as slice from './verbs/slice';
import * as split from './verbs/split';
import * as text from './verbs/text';
import * as value from './verbs/value';
import * as wrap from './verbs/wrap';

type TxFn = (tx: Transaction, ...args: any[]) => any;
type BoundFns<T extends Record<string, TxFn>> = {
  [K in keyof T]: T[K] extends (tx: Transaction, ...args: infer A) => infer R
    ? (...args: A) => R
    : never;
};
const bindAll = <T extends Record<string, TxFn>>(
  tx: Transaction,
  fns: T
): BoundFns<T> => {
  const out: Record<string, (...args: any[]) => any> = {};
  const draft = getTxDraft(tx);
  for (const [k, fn] of Object.entries(fns)) {
    out[k] = (...args: any[]) => {
      if (tx === draft.txHandle && draft.hasInterceptors) {
        draft.activeBagFns ??= new Set();
        const active = draft.activeBagFns;
        active.add(fn);
        try {
          return fn(tx, ...args);
        } finally {
          active.delete(fn);
        }
      }
      return fn(tx, ...args);
    };
  }
  return out as BoundFns<T>;
};
const ext = <K extends keyof Transaction>(name: K, fns: Record<string, TxFn>) =>
  defineTxExtension(name, (tx) => bindAll(tx, fns) as Transaction[K]);

const txBlocks = (tx: Transaction, opts?: QueryBlocksOptions) => {
  const curSel = readStateOf(tx).selection;
  const root =
    opts?.root ??
    explicitRootOf(opts?.at) ??
    trySelectionRoot(opts?.at) ??
    explicitRootOf(curSel) ??
    trySelectionRoot(curSel);
  return queryNodesBlocks(tx, {
    ...opts,
    at: opts?.at === undefined ? curSel : opts.at,
    ...(root !== undefined ? { root } : {}),
  });
};

const makeCommands = () => [
  ext('blocks', {
    duplicate: blocks.blocksDuplicate,
    insert: blocks.blocksInsert,
    reset: blocks.blocksReset,
    set: blocks.blocksSet,
  }),
  ext('break', { exit: brk.breakExit, insert: brk.breakInsert }),
  ext('marks', {
    add: marks.marksAdd,
    remove: marks.marksRemove,
    set: marks.marksSet,
    setStored: marks.marksSetStored,
    toggle: marks.toggleMark,
  }),
  ext('nodes', {
    ...SHARED_NODE_QUERIES,
    block: (tx: Transaction, opts?: QueryBlocksOptions) =>
      txBlocks(tx, { mode: opts?.mode ?? 'lowest', ...opts })[0],
    blocks: txBlocks,
    byId: (tx: Transaction, id: string, root?: string) => {
      const hit = queryNodesById(
        tx,
        id,
        normalizeRoot(root ?? readStateOf(tx).root) ?? 'main'
      );
      if (!hit) return undefined;
      return {
        key: hit.key || id,
        node: hit.node,
        path: hit.path,
        ...(hit.root && hit.root !== 'main' ? { root: hit.root } : undefined),
      };
    },
    entries: queryNodesEntries,
    insert: insert.nodesInsert,
    merge: remove.nodesMerge,
    move: remove.nodesMove,
    remove: remove.nodesRemove,
    replace: setVerbs.nodesReplace,
    replaceChildren: setVerbs.nodesReplaceChildren,
    set: setVerbs.nodesSet,
    split: split.nodesSplit,
    unset: setVerbs.nodesUnset,
    unwrap: wrap.nodesUnwrap,
    wrap: wrap.nodesWrap,
  }),
  defineTxExtension('plugins', pluginsSurface),
  ext('points', SHARED_POINT_QUERIES),
  ext('ranges', { get: queryRangesGet }),
  defineTxExtension('records', (tx) => {
    const draft = getTxDraft(tx);
    const scope = getTxScope(tx);
    const isRec = (v: unknown): v is Record<string, unknown> =>
      isObj(v) && !Array.isArray(v);
    const del = (col: RecordCollectionRef, id: string) =>
      deleteRecord(draft, resolveCollectionKey(col), id);
    const get = (col: RecordCollectionRef, id?: string) => {
      if (scope?.isProjected) return scope.readViewRecord(col, id);
      const c = getRecordCollection(draft, col);
      return id === undefined
        ? c
        : c && Object.hasOwn(c, id)
          ? c[id]
          : undefined;
    };
    const set = (col: RecordCollectionRef, id: string, val?: unknown) =>
      setRecord(draft, resolveCollectionKey(col), id, val);
    return {
      delete: del,
      drop: del,
      entries: (col: RecordCollectionRef) => {
        const c = get(col);
        return isRec(c) ? Object.entries(c) : [];
      },
      get,
      has: (col: RecordCollectionRef, id: string) => get(col, id) !== undefined,
      patch: (
        col: RecordCollectionRef,
        id: string,
        patch?: Record<string, unknown>
      ) => {
        if (!isObj(patch)) return;
        const key = resolveCollectionKey(col);
        const cur = get(key, id);
        const base = isRec(cur) ? { ...cur } : {};
        const setObj = isRec(patch.set) ? patch.set : null;
        const unset = Array.isArray(patch.unset) ? patch.unset : null;
        const ks = Object.keys(patch);
        if (
          ks.length &&
          ks.every((k) => k === 'set' || k === 'unset') &&
          (setObj || unset)
        ) {
          if (setObj) {
            for (const [k, v] of Object.entries(setObj)) {
              if (v === undefined) delete base[k];
              else base[k] = v;
            }
          }
          if (unset) for (const k of unset) if (isString(k)) delete base[k];
          tx.setRecord(key, id, base);
        } else {
          tx.setRecord(key, id, { ...base, ...patch });
        }
      },
      put: set,
      set,
    };
  }),
  ext('roots', {
    create: roots.rootsCreate,
    delete: roots.rootsDelete,
    fork: roots.rootsFork,
    replace: roots.rootsReplace,
  }),
  defineTxExtension('selection', (tx) =>
    Object.assign(
      () =>
        readStateOf(tx).selection as
          | (Selection & {
              readonly anchor: Point;
              readonly focus: Point;
              readonly root?: string;
            })
          | null,
      bindAll(tx, {
        collapse: sel.selectionCollapse,
        move: sel.selectionMove,
        nodeMode: querySelectionNodeMode,
        select: sel.selectionSet,
        set: sel.selectionSet,
        setNodes: sel.selectionSetNodes,
      })
    )
  ),
  ext('slice', {
    delete: slice.sliceDelete,
    get: (tx: Transaction) => {
      const s = readStateOf(tx);
      const curSel = s.selection;
      if (
        !curSel ||
        (s.isProjected &&
          (curSel.kind !== 'text' ||
            comparePoints(curSel.anchor, curSel.focus) === 0))
      ) {
        return { content: [], openEnd: 0, openStart: 0 };
      }
      return querySliceExport(tx, { at: curSel });
    },
    replace: slice.sliceReplace,
  }),
  ext('text', {
    delete: delVerbs.textDelete,
    deleteBackward: delVerbs.textDeleteBackward,
    deleteForward: delVerbs.textDeleteForward,
    insert: text.textInsert,
    string: queryTextString,
  }),
  defineTxExtension('unique', (tx) => ({
    holder: (
      property: string,
      val: unknown,
      opts?: { readonly root?: string }
    ) => uniqueHolder(tx, property, val, opts),
  })),
  defineTxExtension('value', (tx) => {
    const get = queryValueGet.bind(null, tx);
    return Object.assign(
      get,
      bindAll(tx, {
        repair: value.valueRepair,
        replace: value.valueReplace,
      }),
      { get }
    );
  }),
];

export function inputSurfaces(
  createEditorRead: typeof createMountedRead,
  createEditorApi: import('./surfaces').EditorSurface['createEditorApi'],
  extra?: Readonly<Record<string, unknown>>
) {
  return [
    defineSurface({
      blocksInsert: blocks.blocksInsert,
      breakInsert: brk.breakInsert,
      canCommand,
      createCompartment: (key, input) =>
        definePlugin({ key, options: { input } }),
      createEditorApi,
      createEditorRead,
      createEditorUpdate,
      createRootScope,
      insertText: text.insertTextRaw,
      nodesBlock: queryNodesBlock,
      nodesBlocks: queryNodesBlocks,
      nodesRemove: remove.nodesRemove,
      reconfigurePlugins,
      sliceReplace: slice.sliceReplace,
      textDelete: delVerbs.textDelete,
      textDeleteBackward: delVerbs.textDeleteBackward,
      textDeleteForward: delVerbs.textDeleteForward,
      textInsert: text.textInsert,
      ...extra,
    }),
    ...makeCommands(),
  ];
}

export const MountedSurfacesPlugin =
  /*#__PURE__*/
  (() =>
    definePlugin({
      key: '__mountedSurfaces',
      surfaces: inputSurfaces(createMountedRead, createMountedApi),
    }))();
