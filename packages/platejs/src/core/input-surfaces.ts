import {
  createEditorUpdate,
  createMountedApi,
  createRootScope,
} from '../framework/editor-api';
import { definePlugin } from './define-plugin';
import { createMountedRead } from './editor-read';
import { defineSurface, defineTxExtension } from './surfaces';
import { compileTransferFormats } from './transfer-formats';
import { getTxDraft } from './tx';
import type { Transaction } from './tx-types';
import type { Point, Selection } from './types';
import * as blocks from './verbs/blocks';
import * as brk from './verbs/break';
import * as marks from './verbs/marks';
import * as nodes from './verbs/nodes';
import {
  addNodeCommands,
  canCommand,
  createDefaultNodeUpdates,
  pluginsSurface,
  reconfigurePlugins,
} from './verbs/plugins';
import * as points from './verbs/points';
import { rangesGet } from './verbs/ranges';
import * as records from './verbs/records';
import * as roots from './verbs/roots';
import * as sel from './verbs/selection';
import * as slice from './verbs/slice';
import * as text from './verbs/text';
import { uniqueSurface } from './verbs/unique';
import * as value from './verbs/value';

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
    toggle: marks.marksToggle,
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
    after: points.pointsAfter,
    before: points.pointsBefore,
    end: points.pointsEnd,
    start: points.pointsStart,
  }),
  ext('ranges', { get: rangesGet }),
  ext('records', {
    delete: records.recordsDelete,
    drop: records.recordsDelete,
    entries: records.recordsEntries,
    get: records.recordsGet,
    has: records.recordsHas,
    patch: records.recordsPatch,
    put: records.recordsSet,
    set: records.recordsSet,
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
    delete: slice.sliceDelete,
    get: slice.sliceGet,
    replace: slice.sliceReplace,
  }),
  ext('text', {
    delete: text.textDelete,
    deleteBackward: text.textDeleteBackward,
    deleteForward: text.textDeleteForward,
    insert: text.textInsert,
    string: text.textString,
  }),
  defineTxExtension('unique', uniqueSurface),
  defineTxExtension('value', (tx) => {
    const get = value.valueGet.bind(null, tx);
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
      addNodeCommands,
      canCommand,
      compileTransferFormats,
      createCompartment: (key, input) =>
        definePlugin({ key, options: { input } }),
      createDefaultNodeUpdates,
      createEditorApi,
      createEditorRead,
      createEditorUpdate,
      createRootScope,
      insertText: text.insertText,
      reconfigurePlugins,
      settleSetRootSelection: sel.settleSetRootSelection,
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
