import {
  createMountedApi,
  createEditorUpdate,
  createRootScope,
} from '../framework/editor-api';
import { createMountedRead } from './editor-read';
import { definePlugin } from './plugins';
import { setRootStorageContract } from './set-root-storage';
import { defineTxExtension, defineSurface } from './surfaces';
import { compileTransferFormats } from './transfer-formats';
import { getTxDraft } from './tx';
import type { Transaction, TxNodesHelper } from './tx-types';
import type { Selection, Point } from './types';
import {
  blocksDuplicate,
  blocksInsert,
  blocksReset,
  blocksSet,
} from './verbs/blocks';
import { breakExit, breakInsert } from './verbs/break';
import {
  marksAdd,
  marksRemove,
  marksSet,
  marksSetStored,
  marksToggle,
} from './verbs/marks';
import {
  nodesAbove,
  nodesBlock,
  nodesBlocks,
  nodesById,
  nodesEntries,
  nodesFind,
  nodesGet,
  nodesInsert,
  nodesMerge,
  nodesMove,
  nodesRemove,
  nodesReplace,
  nodesReplaceChildren,
  nodesSet,
  nodesSome,
  nodesSplit,
  nodesToArray,
  nodesUnset,
  nodesUnwrap,
  nodesWrap,
} from './verbs/nodes';
import {
  pluginsSurface,
  addNodeCommands,
  canCommand,
  createDefaultNodeUpdates,
  reconfigurePlugins,
} from './verbs/plugins';
import {
  pointsAfter,
  pointsBefore,
  pointsEnd,
  pointsStart,
} from './verbs/points';
import { rangesGet } from './verbs/ranges';
import {
  recordsDelete,
  recordsEntries,
  recordsGet,
  recordsHas,
  recordsPatch,
  recordsSet,
} from './verbs/records';
import {
  rootsCreate,
  rootsDelete,
  rootsFork,
  rootsReplace,
} from './verbs/roots';
import {
  selectionCollapse,
  selectionMove,
  selectionNodeMode,
  selectionSelect,
  selectionSet,
  selectionSetNodes,
} from './verbs/selection';
import { sliceDelete, sliceGet, sliceReplace } from './verbs/slice';
import {
  textDelete,
  textDeleteBackward,
  textDeleteForward,
  textInsert,
  textString,
  insertText,
} from './verbs/text';
import { uniqueSurface } from './verbs/unique';
import { valueGet, valueRepair, valueReplace } from './verbs/value';

function blocksSurface(tx: Transaction) {
  return {
    duplicate: blocksDuplicate.bind(null, tx),
    insert: blocksInsert.bind(null, tx),
    reset: blocksReset.bind(null, tx),
    set: blocksSet.bind(null, tx),
  };
}

function breaks(tx: Transaction) {
  return { exit: breakExit.bind(null, tx), insert: breakInsert.bind(null, tx) };
}

function marksSurface(tx: Transaction) {
  return {
    add: marksAdd.bind(null, tx),
    remove: marksRemove.bind(null, tx),
    set: marksSet.bind(null, tx),
    setStored: marksSetStored.bind(null, tx),
    toggle: marksToggle.bind(null, tx),
  };
}

function nodesSurface(tx: Transaction) {
  return {
    above: nodesAbove.bind(null, tx),
    block: nodesBlock.bind(null, tx),
    blocks: nodesBlocks.bind(null, tx),
    byId: nodesById.bind(null, tx),
    entries: nodesEntries.bind(null, tx),
    find: nodesFind.bind(null, tx),
    get: nodesGet.bind(null, tx) as TxNodesHelper['get'],
    insert: nodesInsert.bind(null, tx),
    merge: nodesMerge.bind(null, tx),
    move: nodesMove.bind(null, tx),
    remove: nodesRemove.bind(null, tx),
    replace: nodesReplace.bind(null, tx),
    replaceChildren: nodesReplaceChildren.bind(null, tx),
    set: nodesSet.bind(null, tx),
    some: nodesSome.bind(null, tx),
    split: nodesSplit.bind(null, tx),
    toArray: nodesToArray.bind(null, tx),
    unset: nodesUnset.bind(null, tx),
    unwrap: nodesUnwrap.bind(null, tx),
    wrap: nodesWrap.bind(null, tx),
  };
}

function pointsSurface(tx: Transaction) {
  return {
    after: pointsAfter.bind(null, tx),
    before: pointsBefore.bind(null, tx),
    end: pointsEnd.bind(null, tx),
    start: pointsStart.bind(null, tx),
  };
}

function rangesSurface(tx: Transaction) {
  return { get: rangesGet.bind(null, tx) };
}

function recordsSurface(tx: Transaction) {
  return {
    delete: recordsDelete.bind(null, tx),
    drop: recordsDelete.bind(null, tx),
    entries: recordsEntries.bind(null, tx),
    get: recordsGet.bind(null, tx),
    has: recordsHas.bind(null, tx),
    patch: recordsPatch.bind(null, tx),
    put: recordsSet.bind(null, tx),
    set: recordsSet.bind(null, tx),
  };
}

function rootsSurface(tx: Transaction) {
  return {
    create: rootsCreate.bind(null, tx),
    delete: rootsDelete.bind(null, tx),
    fork: rootsFork.bind(null, tx),
    replace: rootsReplace.bind(null, tx),
  };
}

function selectionSurface(tx: Transaction) {
  return Object.assign(
    () =>
      getTxDraft(tx).curSel as
        | (Selection & {
            readonly anchor: Point;
            readonly focus: Point;
            readonly root?: string;
          })
        | null,
    {
      collapse: selectionCollapse.bind(null, tx),
      move: selectionMove.bind(null, tx),
      nodeMode: selectionNodeMode.bind(null, tx),
      select: selectionSelect.bind(null, tx),
      set: selectionSet.bind(null, tx),
      setNodes: selectionSetNodes.bind(null, tx),
    }
  );
}

function sliceSurface(tx: Transaction) {
  return {
    delete: sliceDelete.bind(null, tx),
    get: sliceGet.bind(null, tx),
    replace: sliceReplace.bind(null, tx),
  };
}

function textSurface(tx: Transaction) {
  return {
    delete: textDelete.bind(null, tx),
    deleteBackward: textDeleteBackward.bind(null, tx),
    deleteForward: textDeleteForward.bind(null, tx),
    insert: textInsert.bind(null, tx),
    string: textString.bind(null, tx),
  };
}

function valueSurface(tx: Transaction) {
  return Object.assign(valueGet.bind(null, tx), {
    get: valueGet.bind(null, tx),
    repair: valueRepair.bind(null, tx),
    replace: valueReplace.bind(null, tx),
  });
}

const commands = [
  defineTxExtension('blocks', blocksSurface),
  defineTxExtension('break', breaks),
  defineTxExtension('marks', marksSurface),
  defineTxExtension('nodes', nodesSurface),
  defineTxExtension('plugins', pluginsSurface),
  defineTxExtension('points', pointsSurface),
  defineTxExtension('ranges', rangesSurface),
  defineTxExtension('records', recordsSurface),
  defineTxExtension('roots', rootsSurface),
  defineTxExtension('selection', selectionSurface),
  defineTxExtension('slice', sliceSurface),
  defineTxExtension('text', textSurface),
  defineTxExtension('unique', uniqueSurface),
  defineTxExtension('value', valueSurface),
];

export function inputSurfaces(
  createEditorRead: typeof createMountedRead,
  createEditorApi: import('./surfaces').EditorSurface['createEditorApi']
) {
  return [
    defineSurface({
      addNodeCommands,
      canCommand,
      compileTransferFormats,
      createCompartment: (key, input) =>
        definePlugin({ key, options: { input } }),
      createDefaultNodeUpdates,
      createEditorRead,
      createEditorApi,
      createEditorUpdate,
      createRootScope,
      insertText,
      reconfigurePlugins,
      setRootStorageContract,
    }),
    ...commands,
  ];
}

export const MountedSurfacesPlugin =
  /*#__PURE__*/
  definePlugin({
    key: '__mountedSurfaces',
    surfaces: inputSurfaces(createMountedRead, createMountedApi),
  });
