import { comparePoints, sameValue } from './clone';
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
import { createMountedRead } from './editor-read';
import type { Editor } from './editor-types';
import { isObj, isString } from './plugin-utils';
import {
  nodesBlocks as queryNodesBlocks,
  nodesById as queryNodesById,
  nodesEntries as queryNodesEntries,
  nodesFind,
  nodesGet as queryNodesGet,
  nodesSome,
  nodesToArray,
  type QueryBlocksOptions,
  valueGet as queryValueGet,
} from './queries/nodes';
import {
  pointsEnd as queryPointsEnd,
  pointsStart as queryPointsStart,
} from './queries/points';
import { rangesGet as queryRangesGet } from './queries/ranges';
import { selectionNodeMode as querySelectionNodeMode } from './queries/selection';
import { sliceExport as querySliceExport } from './queries/slice';
import { textString as queryTextString } from './queries/text';
import { readStateOf } from './reader';
import { getTxScope } from './scope-coords';
import { explicitRootOf, trySelectionRoot } from './selection-root';
import { normalizeRoot } from './step-validate';
import { defineSurface, defineTxExtension } from './surfaces';
import { isPointLike, isRangeLike } from './tx-delete';
import { getTxDraft } from './tx-internal';
import { deleteRecord, getRecordCollection, setRecord } from './tx-operations';
import type { RecordCollectionRef, Transaction } from './tx-types';
import { optRoot, resolveCollectionKey } from './tx-utils';
import {
  isElementNode,
  type NodeKey,
  type Point,
  type Selection,
} from './types';
import * as blocks from './verbs/blocks';
import * as brk from './verbs/break';
import * as delVerbs from './verbs/delete';
import * as insert from './verbs/insert';
import * as marks from './verbs/marks';
import { nodesAbove, pointsAfter, pointsBefore } from './verbs/nodes';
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

const txEdgePoint =
  (fn: typeof queryPointsStart) =>
  (tx: Transaction, target?: any, root?: string) =>
    isPointLike(target)
      ? fn(tx, target.path, root ?? target.root)
      : isRangeLike(target)
        ? fn(
            tx,
            target.anchor.path,
            root ?? explicitRootOf(target) ?? trySelectionRoot(target)
          )
        : fn(tx, target, root);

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
    above: nodesAbove,
    block: (tx: Transaction, opts?: QueryBlocksOptions) =>
      txBlocks(tx, { mode: opts?.mode ?? 'lowest', ...opts })[0],
    blocks: txBlocks,
    byId: (tx: Transaction, id: string, root?: string) => {
      const targetRoot = normalizeRoot(root ?? readStateOf(tx).root);
      const hit = queryNodesById(tx, id, targetRoot ?? 'main');
      return hit
        ? {
            key: hit.key || id,
            node: hit.node,
            path: hit.path,
            ...optRoot(targetRoot),
          }
        : undefined;
    },
    entries: queryNodesEntries,
    find: nodesFind,
    get: queryNodesGet,
    insert: insert.nodesInsert,
    merge: remove.nodesMerge,
    move: remove.nodesMove,
    remove: remove.nodesRemove,
    replace: setVerbs.nodesReplace,
    replaceChildren: setVerbs.nodesReplaceChildren,
    set: setVerbs.nodesSet,
    some: nodesSome,
    split: split.nodesSplit,
    toArray: nodesToArray,
    unset: setVerbs.nodesUnset,
    unwrap: wrap.nodesUnwrap,
    wrap: wrap.nodesWrap,
  }),
  defineTxExtension('plugins', pluginsSurface),
  ext('points', {
    after: pointsAfter,
    before: pointsBefore,
    end: txEdgePoint(queryPointsEnd),
    start: txEdgePoint(queryPointsStart),
  }),
  ext('ranges', { get: queryRangesGet }),
  defineTxExtension('records', (tx) => {
    const draft = getTxDraft(tx);
    const scope = getTxScope(tx);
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
        return isObj(c) && !Array.isArray(c) ? Object.entries(c) : [];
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
        const existing = get(key, id);
        const base =
          isObj(existing) && !Array.isArray(existing) ? { ...existing } : {};
        const keys = Object.keys(patch);
        const isSetObj = isObj(patch.set) && !Array.isArray(patch.set);
        if (
          keys.length > 0 &&
          keys.every((k) => k === 'set' || k === 'unset') &&
          (isSetObj || Array.isArray(patch.unset))
        ) {
          if (isSetObj) {
            for (const [k, v] of Object.entries(
              patch.set as Record<string, unknown>
            )) {
              if (v === undefined) delete base[k];
              else base[k] = v;
            }
          }
          if (Array.isArray(patch.unset)) {
            for (const k of patch.unset) if (isString(k)) delete base[k];
          }
          tx.setRecord(key, id, base);
          return;
        }
        tx.setRecord(key, id, { ...base, ...patch });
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
      () => {
        const scope = getTxScope(tx);
        return (scope ? scope.getViewSelection() : getTxDraft(tx).curSel) as
          | (Selection & {
              readonly anchor: Point;
              readonly focus: Point;
              readonly root?: string;
            })
          | null;
      },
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
      if (s.isProjected) return querySliceExport(tx, { at: curSel });
      const editor = getTxDraft(tx).params.editor as Editor | undefined;
      return (
        editor?.read.slice.export({ at: curSel }) ?? {
          content: [],
          openEnd: 0,
          openStart: 0,
        }
      );
    },
    replace: slice.sliceReplace,
  }),
  ext('text', {
    delete: delVerbs.textDelete,
    deleteBackward: delVerbs.textDeleteBackward,
    deleteForward: delVerbs.textDeleteForward,
    insert: text.insertText,
    string: queryTextString,
  }),
  defineTxExtension('unique', (tx) => ({
    holder: (
      property: string,
      val: unknown,
      opts?: { readonly root?: string }
    ) => {
      const draft = getTxDraft(tx);
      if (val === undefined) return null;
      const rootNames: Array<string | undefined> =
        opts?.root !== undefined
          ? [normalizeRoot(opts.root)]
          : [undefined, ...Object.keys(draft.curValue.roots ?? {})];
      for (const r of rootNames) {
        for (const [node, path] of queryNodesEntries(tx, {
          root: r ?? 'main',
        })) {
          if (
            isElementNode(node) &&
            Object.hasOwn(node, property) &&
            sameValue(
              (node as Readonly<Record<string, unknown>>)[property],
              val
            )
          ) {
            const key = (
              draft.params.getNodeKey
                ? draft.params.getNodeKey(node)
                : isString(node.id)
                  ? node.id
                  : ''
            ) as NodeKey;
            return Object.freeze({ key, path, root: r ?? 'main' });
          }
        }
      }
      return null;
    },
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
      canCommand,
      createCompartment: (key, input) =>
        definePlugin({ key, options: { input } }),
      createEditorApi,
      createEditorRead,
      createEditorUpdate,
      createRootScope,
      insertText: text.insertTextRaw,
      reconfigurePlugins,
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
