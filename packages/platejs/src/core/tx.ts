import { hasSameLeafMarks } from './clone';
import type { Editor } from './editor-types';
import { readPersistedStateField } from './persistence';
import { isNumber, isString, isFunction } from './plugin-utils';
import { countWork, HistoryReplayPort } from './ports';
import {
  repairEmptyElements,
  repairInlineBoundaries,
  repairRootPrefix,
} from './repair';
import { normalizeRoot } from './step-validate';
import {
  gcOrphanedChildRoots,
  assertOpen,
  getNode,
  getRootChildren,
  pushStep,
  pushRootStep,
  insertNodes,
  removeNodes,
  setNodeProps,
  setMeta,
  createRoot,
  deleteRecord,
  deleteRoot,
  getValue,
  setLeafMarks,
  setRecord,
  setStoredMarks,
  splitLeaf,
  moveNode,
  splitNode,
} from './tx-operations';
import type {
  ExtractTxPluginAccess,
  Transaction,
  TxCore,
  TransactionRunnerState,
  TxOptions,
  TxDraft,
} from './tx-types';
import {
  DEFAULT_TX_SCHEMA,
  copyOwnSafeProps,
  parentAndIndex,
} from './tx-utils';
import { type Descendant, type Path, isElementNode, isTextNode } from './types';
import { setSelection } from './verbs/selection';
import { spliceText } from './verbs/text';

const EMPTY_TX_EFFECTS: ReadonlyArray<{
  readonly type: unknown;
  readonly value: unknown;
}> = Object.freeze([]);

const EMPTY_TX_TAGS: readonly string[] = Object.freeze([]);

const EMPTY_HISTORY_FLAGS: {
  readonly merge?: boolean;
  readonly save?: boolean;
} = Object.freeze({});

export type { Transaction, TransactionRunnerState, TxCore } from './tx-types';
export {
  dedupeNodeSelectionPaths,
  visitAllRootRefs,
  TABLE_CELL_NODE_TYPES,
} from './tx-utils';

const TX_DRAFT = Symbol('draft');
export function getTxDraft(tx: Transaction): TxDraft {
  return (tx as Transaction & { [TX_DRAFT]: TxDraft })[TX_DRAFT];
}

export function createTransactionHandle(
  params: TxOptions
): TransactionRunnerState {
  countWork('tx.build');
  const txHandle: Transaction = Object.create(params.surfaces.tx);
  const draft: TxDraft = {
    params,
    txHandle,
    get operations() {
      return operations;
    },
    curValue: params.beforeValue,
    curSel: params.beforeSel,
    curStoredMarks: params.beforeStoredMarks,
    recordedSteps: [],
    stagedFields: null,
    reconfiguration: undefined,
    emittedEffects: null,
    txTags: null,
    removedChildRootCandidates: null,
    saveFlag: undefined,
    mergeFlag: undefined,
    replacing: false,
    valueReplaced: false,
    replacementEnd: -1,
    repairRequested: false,
    sealed: false,
    activeSchema: params.schema ?? DEFAULT_TX_SCHEMA,
    pendingEmptyRepairForceSel: new Set<string>(),
  };
  Object.defineProperty(txHandle, TX_DRAFT, { value: draft });
  const primitives: TxCore = {
    effects: {
      emit: (type: unknown, value: unknown) => {
        assertOpen(draft);
        (draft.emittedEffects ??= []).push({ type, value });
      },
    },
    getField: <T>(field: {
      readonly collab?: string;
      readonly initial: () => T;
      readonly key?: string;
      readonly persist?: {
        readonly decode?: (raw: unknown) => T;
        readonly encode?: (value: T) => unknown;
      };
    }): T => {
      const key = isString(field.key) ? field.key : undefined;
      if (key && (field.persist !== undefined || field.collab === 'shared')) {
        return field.persist || field.collab === 'shared'
          ? readPersistedStateField(draft.curValue, key, field, 'transaction')
          : field.initial();
      }
      if (draft.stagedFields?.has(field)) {
        return draft.stagedFields.get(field) as T;
      }
      if (params.stateFields?.has(field)) {
        return params.stateFields.get(field) as T;
      }
      return field.initial();
    },
    getValue: getValue.bind(null, draft),
    pushStep: pushStep.bind(null, draft),
    setSelection: setSelection.bind(null, draft),
    setStoredMarks: setStoredMarks.bind(null, draft),
    get steps() {
      return Object.freeze(draft.recordedSteps.slice());
    },
    setField: <T>(
      field: {
        readonly collab?: string;
        readonly initial: () => T;
        readonly key?: string;
        readonly persist?: {
          readonly decode?: (raw: unknown) => T;
          readonly encode?: (value: T) => unknown;
          readonly version?: number;
        };
      },
      value: T
    ) => {
      assertOpen(draft);
      if (
        isString(field.key) &&
        field.key.length > 0 &&
        (field.persist !== undefined || field.collab === 'shared')
      ) {
        const encoded = isFunction(field.persist?.encode)
          ? field.persist.encode(value)
          : value;
        if (field.collab === 'shared') {
          txHandle.setRecord('shared-state', field.key, { value: encoded });
        } else {
          txHandle.setMeta({
            [field.key]: isNumber(field.persist?.version)
              ? { value: encoded, version: field.persist.version }
              : { value: encoded },
          });
        }
        return;
      }
      (draft.stagedFields ??= new Map<object, unknown>()).set(field, value);
      if (field.key) {
        txHandle.effects.emit({ key: `state:${field.key}` }, value);
      }
    },
    tags: {
      add: (tag: string) => {
        assertOpen(draft);
        (draft.txTags ??= new Set<string>()).add(tag);
        if (tag === 'history-skip') {
          draft.saveFlag = false;
        }
      },
      has: (tag: string) => (draft.txTags ? draft.txTags.has(tag) : false),
    },

    selection: () => draft.curSel,
  };
  const operations = {
    anchor: () => null,
    children: getRootChildren.bind(null, draft),
    command: () => false,
    createRoot: createRoot.bind(null, draft),
    deleteRecord: deleteRecord.bind(null, draft),
    deleteRoot: deleteRoot.bind(null, draft),
    deleteText: (path, offset, length, root) => {
      if (length <= 0) return;
      const normRoot = normalizeRoot(root);
      const leaf = getNode(draft, path, normRoot);
      if (!isTextNode(leaf)) {
        throw new Error(`Expected text at [${path.join(',')}]`);
      }
      const removed = leaf.text.slice(offset, offset + length);
      if (removed.length === 0) return;
      pushRootStep(
        draft,
        { insert: '', kind: 'spliceText', offset, path, removed },
        normRoot
      );
    },
    dom: {},
    insertNode: (path, node, root) => {
      const [parentPath, index] = parentAndIndex(path);
      txHandle.insertNodes(parentPath, index, [node], root);
    },
    insertNodes: insertNodes.bind(null, draft),
    insertText:
      params.surfaces.editor?.insertText.bind(null, draft) ??
      ((path, offset, text, root) => {
        if (text) spliceText(draft, path, offset, text, normalizeRoot(root));
      }),
    joinNodes: (path, root) => {
      const idx = path.at(-1);
      if (idx === undefined || idx <= 0) return;
      const normRoot = normalizeRoot(root);
      const prevPath = [...path.slice(0, -1), idx - 1];
      const prevNode = getNode(draft, prevPath, normRoot);
      const curNode = getNode(draft, path, normRoot);
      if (!prevNode || !curNode) return;
      const pushJoin = (
        p: Path,
        position: number,
        src: Descendant,
        exclude: string
      ) =>
        pushRootStep(
          draft,
          {
            kind: 'joinNodes',
            path: p,
            position,
            prevProps: copyOwnSafeProps(src, exclude),
          },
          normRoot
        );
      if (isElementNode(curNode)) {
        const pos = isElementNode(prevNode) ? prevNode.children.length : 0;
        pushJoin(path, pos, curNode, 'children');
        if (pos > 0) {
          const merged = getNode(draft, prevPath, normRoot);
          if (isElementNode(merged)) {
            const left = merged.children[pos - 1];
            const right = merged.children[pos];
            if (
              left &&
              right &&
              isTextNode(left) &&
              isTextNode(right) &&
              hasSameLeafMarks(left, right)
            ) {
              pushJoin([...prevPath, pos], left.text.length, right, 'text');
            }
          }
        }
      } else if (isTextNode(prevNode) && isTextNode(curNode)) {
        pushJoin(path, prevNode.text.length, curNode, 'text');
      }
    },
    moveNode: moveNode.bind(null, draft),
    removeNodes: removeNodes.bind(null, draft),
    setLeafMarks: setLeafMarks.bind(null, draft),
    setMeta: setMeta.bind(null, draft),
    setNodeProps: setNodeProps.bind(null, draft),
    setRecord: setRecord.bind(null, draft),
    splitLeaf: splitLeaf.bind(null, draft),
    splitNode: splitNode.bind(null, draft),
    history: {
      isolate: () => {
        draft.mergeFlag = false;
        (draft.txTags ??= new Set<string>()).add('history-isolate');
      },
      merge: () => {
        draft.mergeFlag = true;
      },
      newBatch: () => {
        draft.mergeFlag = false;
      },
      restore: (snapshot) => {
        assertOpen(draft);
        return (
          (params.editor as Editor | undefined)
            ?.getPort(HistoryReplayPort)
            ?.restore?.(snapshot) ?? false
        );
      },
      skip: () => {
        draft.saveFlag = false;
      },
      withoutMerging: (fn: () => void) => {
        draft.mergeFlag = false;
        fn();
      },
      withoutSaving: (fn: () => void) => {
        draft.saveFlag = false;
        fn();
      },
    },
    key: (node?: unknown) => {
      if (Array.isArray(node)) {
        const target = getNode(draft, node);
        return target && params.getNodeKey ? params.getNodeKey(target) : '';
      }
      if (node && typeof node === 'object' && params.getNodeKey) {
        return params.getNodeKey(node);
      }
      return '';
    },
    plugin: <
      THandle extends {
        readonly handle?: { readonly key: string };
        readonly key?: string;
      },
    >(
      handle: THandle
    ) =>
      (params.resolvePlugin?.(handle) ?? {}) as ExtractTxPluginAccess<THandle>,
    schema: draft.activeSchema,
    view: {},
  } satisfies Partial<Transaction>;
  const descriptors = Object.getOwnPropertyDescriptors(primitives);
  if (Object.hasOwn(params.surfaces.tx, 'selection')) {
    Reflect.deleteProperty(descriptors, 'selection');
  }
  Object.defineProperties(txHandle, descriptors);
  Object.defineProperties(
    txHandle,
    Object.getOwnPropertyDescriptors(operations)
  );
  if (!Object.hasOwn(params.surfaces.tx, 'value')) {
    Object.defineProperty(txHandle, 'value', { value: txHandle.getValue });
  }

  return {
    applyStagedFields: () => {
      if (!params.stateFields || !draft.stagedFields) return;
      for (const [field, value] of draft.stagedFields) {
        params.stateFields.set(field, value);
      }
    },
    gcOrphanedChildRoots: gcOrphanedChildRoots.bind(null, draft),
    getCurSel: () => draft.curSel,
    getCurStoredMarks: () => draft.curStoredMarks,
    getCurValue: () => draft.curValue,
    getEffects: () =>
      draft.emittedEffects ? draft.emittedEffects.slice() : EMPTY_TX_EFFECTS,
    getHistoryFlags: () =>
      draft.mergeFlag === undefined && draft.saveFlag === undefined
        ? EMPTY_HISTORY_FLAGS
        : {
            ...(draft.mergeFlag !== undefined
              ? { merge: draft.mergeFlag }
              : {}),
            ...(draft.saveFlag !== undefined ? { save: draft.saveFlag } : {}),
          },
    getSteps: () => draft.recordedSteps,
    getReconfiguration: () => draft.reconfiguration,
    getTags: () => (draft.txTags ? Array.from(draft.txTags) : EMPTY_TX_TAGS),
    hasFieldChanges: () =>
      draft.stagedFields ? draft.stagedFields.size > 0 : false,
    isRepairRequested: () => draft.repairRequested,
    isValueReplace: () => draft.valueReplaced,
    isPureReplacement: () =>
      draft.recordedSteps.length === draft.replacementEnd,
    repairEmptyElements: repairEmptyElements.bind(null, draft),
    repairInlineBoundaries: repairInlineBoundaries.bind(null, draft),
    repairRootPrefix: repairRootPrefix.bind(null, draft),
    seal: () => {
      draft.sealed = true;
    },
    txHandle,
  };
}
