import { sameValue } from './clone';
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
import { isObj, isString } from './plugin-utils';
import { normalizeRoot } from './step-validate';
import { defineSurface, defineTxExtension } from './surfaces';
import { getTxDraft } from './tx';
import { deleteRecord, getRecordCollection, setRecord } from './tx-operations';
import type { RecordCollectionRef, Transaction } from './tx-types';
import { resolveCollectionKey } from './tx-utils';
import {
  type Descendant,
  isElementNode,
  type NodeKey,
  type Point,
  type Selection,
} from './types';
import * as nodes from './verbs/nodes';
import * as roots from './verbs/roots';
import * as sel from './verbs/selection';
import * as text from './verbs/text';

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
  for (const [k, fn] of Object.entries(fns)) out[k] = fn.bind(null, tx);
  return out as BoundFns<T>;
};
const ext = <K extends keyof Transaction>(name: K, fns: Record<string, TxFn>) =>
  defineTxExtension(name, (tx) => bindAll(tx, fns) as Transaction[K]);

const makeCommands = () => [
  ext('blocks', {
    duplicate: nodes.blocksDuplicate,
    insert: nodes.blocksInsert,
    reset: nodes.blocksReset,
    set: nodes.blocksSet,
  }),
  ext('break', { exit: nodes.breakExit, insert: nodes.breakInsert }),
  ext('marks', {
    add: text.marksAdd,
    remove: text.marksRemove,
    set: text.marksSet,
    setStored: text.marksSetStored,
    toggle: text.marksToggle,
  }),
  ext('nodes', {
    above: nodes.nodesAbove,
    block: nodes.nodesBlock,
    blocks: nodes.nodesBlocks,
    byId: nodes.nodesById,
    entries: nodes.nodesEntries,
    find: nodes.nodesFind,
    get: nodes.nodesGet,
    insert: nodes.nodesInsert,
    merge: nodes.nodesMerge,
    move: nodes.nodesMove,
    remove: nodes.nodesRemove,
    replace: nodes.nodesReplace,
    replaceChildren: nodes.nodesReplaceChildren,
    set: nodes.nodesSet,
    some: nodes.nodesSome,
    split: nodes.nodesSplit,
    toArray: nodes.nodesToArray,
    unset: nodes.nodesUnset,
    unwrap: nodes.nodesUnwrap,
    wrap: nodes.nodesWrap,
  }),
  defineTxExtension('plugins', pluginsSurface),
  ext('points', {
    after: nodes.pointsAfter,
    before: nodes.pointsBefore,
    end: nodes.pointsEnd,
    start: nodes.pointsStart,
  }),
  ext('ranges', { get: nodes.rangesGet }),
  defineTxExtension('records', (tx) => {
    const draft = getTxDraft(tx);
    const del = (col: RecordCollectionRef, id: string) =>
      deleteRecord(draft, resolveCollectionKey(col), id);
    const get = (col: RecordCollectionRef, id?: string) => {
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
        const c = getRecordCollection(draft, col);
        return c ? Object.entries(c) : [];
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
      () =>
        getTxDraft(tx).curSel as
          | (Selection & {
              readonly anchor: Point;
              readonly focus: Point;
              readonly root?: string;
            })
          | null,
      bindAll(tx, {
        collapse: sel.selectionCollapse,
        move: sel.selectionMove,
        nodeMode: sel.selectionNodeMode,
        select: sel.selectionSet,
        set: sel.selectionSet,
        setNodes: sel.selectionSetNodes,
      })
    )
  ),
  ext('slice', {
    delete: text.sliceDelete,
    get: text.sliceGet,
    replace: text.sliceReplace,
  }),
  ext('text', {
    delete: text.textDelete,
    deleteBackward: text.textDeleteBackward,
    deleteForward: text.textDeleteForward,
    insert: text.textInsert,
    string: text.textString,
  }),
  defineTxExtension('unique', (tx) => ({
    holder: (
      property: string,
      val: unknown,
      opts?: { readonly root?: string }
    ) => {
      const draft = getTxDraft(tx);
      if (val === undefined) return null;
      const found = nodes.findNodeAcrossRoots(
        draft,
        (n: Descendant) =>
          isElementNode(n) &&
          Object.hasOwn(n, property) &&
          sameValue((n as Readonly<Record<string, unknown>>)[property], val),
        normalizeRoot(opts?.root),
        opts?.root === 'main'
      );
      if (!found) return null;
      const key = (
        draft.params.getNodeKey
          ? draft.params.getNodeKey(found.node)
          : isElementNode(found.node) && isString(found.node.id)
            ? found.node.id
            : ''
      ) as NodeKey;
      return Object.freeze({
        key,
        path: found.path,
        root: found.root ?? 'main',
      });
    },
  })),
  defineTxExtension('value', (tx) => {
    const get = text.valueGet.bind(null, tx);
    return Object.assign(
      get,
      bindAll(tx, {
        repair: text.valueRepair,
        replace: text.valueReplace,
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
      insertText: text.insertText,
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
