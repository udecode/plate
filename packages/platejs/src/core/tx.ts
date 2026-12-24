import { hasSameLeafMarks } from './clone';
import { type Command, runCommand } from './command';
import type { Editor } from './editor-types';
import { findInTxDraft } from './node-index';
import { persistedFieldKey, readPersistedStateField } from './persistence';
import { BUILTIN_CMD_RUNNER } from './plugin-core';
import { failErr, isFunction, isNumber } from './plugin-utils';
import { countWork, HistoryReplayPort } from './ports';
import type { ReadState } from './reader';
import {
  getTxScope,
  mintRawPath,
  rawChild,
  rawParent,
  type RawPath,
} from './scope-coords';
import { normalizeRoot } from './step-validate';
import { getTxDraft, TX_DRAFT, TX_SURFACE_EDITOR } from './tx-internal';
import {
  assertOpen,
  createRoot,
  deleteRecord,
  deleteRoot,
  getNode,
  getRootChildren,
  getValue,
  insertNodes,
  moveNode,
  pushRootStep,
  pushStep,
  removeNodes,
  setLeafMarks,
  setMeta,
  setNodeProps,
  setRecord,
  setStoredMarks,
  spliceText,
  splitLeaf,
  splitNode,
} from './tx-operations';
import { setSelection } from './tx-selection';
import type { Transaction, TxDraft, TxOptions } from './tx-types';
import { copyOwnSafeProps, parentAndIndex } from './tx-utils';
import { type Descendant, isElementNode, isTextNode } from './types';

export type { Transaction } from './tx-types';
export { dedupeNodeSelectionPaths } from './tx-utils';
export { getTxDraft };

type TxStateField<T> = {
  readonly collab?: string;
  readonly initial: () => T;
  readonly key?: string;
  readonly persist?: {
    readonly decode?: (raw: unknown) => T;
    readonly encode?: (value: T) => unknown;
    readonly version?: number;
  };
};

type BuiltinCmdRunner = <In, Out>(
  targetTx: Transaction,
  d: TxDraft,
  command: Command<In, Out>,
  raw: In,
  ov: TxOptions['plugins']['commandOverrides'] | undefined
) => Out;

export const bindTxRun =
  (rawTx: Transaction, targetTx: Transaction) =>
  <In, Out>(command: Command<In, Out>, ...input: unknown[]): Out => {
    const d = getTxDraft(rawTx);
    const ov = d.params.plugins.commandOverrides;
    const raw = input[0] as In;
    const runner = (
      command as { readonly [BUILTIN_CMD_RUNNER]?: BuiltinCmdRunner }
    )[BUILTIN_CMD_RUNNER];
    return runner
      ? runner(targetTx, d, command, raw, ov)
      : runCommand(targetTx, command, raw, ov);
  };

export function createTransactionHandle(params: TxOptions): TxDraft {
  countWork('tx.build');
  const draft: TxDraft = {
    activeSchema: params.schema,
    curSel: params.beforeSel,
    curStoredMarks: params.beforeStoredMarks,
    curValue: params.beforeValue,
    get operations() {
      return draftOperations;
    },
    params,
    recordedSteps: [],
    sealed: false,
    txHandle: null as unknown as Transaction,
  };

  const emit = <T>(type: unknown, value: T) => {
    assertOpen(draft);
    (draft.emittedEffects ??= []).push({ type, value });
  };

  const noMerge = (fn?: () => void) => {
    draft.mergeFlag = false;
    fn?.();
  };
  const noSave = (fn?: () => void) => {
    draft.saveFlag = false;
    fn?.();
  };

  const bind = <F extends (d: TxDraft, ...args: any[]) => any>(fn: F) =>
    fn.bind(null, draft) as F extends (d: TxDraft, ...args: infer A) => infer R
      ? (...args: A) => R
      : never;
  const boundInsertNodes = bind(insertNodes) as Transaction['insertNodes'];
  const boundRemoveNodes = bind(removeNodes) as Transaction['removeNodes'];
  const boundPushStep = bind(pushStep) as Transaction['pushStep'];
  draft.basePushStep = boundPushStep;

  const deleteText: Transaction['deleteText'] = (
    path,
    offset,
    length,
    root
  ) => {
    if (length <= 0) return;
    const normRoot = normalizeRoot(root);
    const rawPath = mintRawPath(path);
    const leaf = getNode(draft, rawPath, normRoot);
    if (!isTextNode(leaf)) {
      failErr(`Expected text at [${path.join(',')}]`);
    }
    const removed = leaf.text.slice(offset, offset + length);
    if (removed) spliceText(draft, rawPath, offset, '', normRoot, removed);
  };

  const joinNodes: Transaction['joinNodes'] = (path, root) => {
    const idx = path.at(-1);
    if (idx === undefined || idx <= 0) return;
    const normRoot = normalizeRoot(root);
    const rawPath = mintRawPath(path);
    const prevPath = rawChild(rawParent(rawPath), idx - 1);
    const prevNode = getNode(draft, prevPath, normRoot);
    const curNode = getNode(draft, rawPath, normRoot);
    if (!prevNode || !curNode) return;
    const pushJoin = (
      p: RawPath,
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
      pushJoin(rawPath, pos, curNode, 'children');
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
            hasSameLeafMarks(left, right) &&
            !draft.txTags?.has('defer-composition-merge')
          ) {
            pushJoin(rawChild(prevPath, pos), left.text.length, right, 'text');
          }
        }
      }
    } else if (isTextNode(prevNode) && isTextNode(curNode)) {
      pushJoin(rawPath, prevNode.text.length, curNode, 'text');
    }
  };

  const txHandle: Transaction = {
    get '~state'(): ReadState {
      return buildTxReadState(txHandle, draft);
    },
    children: bind(getRootChildren),
    createRoot: bind(createRoot),
    deleteRecord: bind(deleteRecord),
    deleteRoot: bind(deleteRoot),
    deleteText,
    emit,
    getField: <T>(field: TxStateField<T>): T => {
      const key = persistedFieldKey(field);
      if (key) {
        return readPersistedStateField(
          draft.curValue,
          key,
          field,
          'transaction'
        );
      }
      return draft.stagedFields?.has(field)
        ? (draft.stagedFields.get(field) as T)
        : params.stateFields?.has(field)
          ? (params.stateFields.get(field) as T)
          : field.initial();
    },
    getValue: bind(getValue),
    history: {
      isolate: () => {
        draft.mergeFlag = false;
        (draft.txTags ??= new Set<string>()).add('history-isolate');
      },
      merge: () => {
        draft.mergeFlag = true;
      },
      newBatch: noMerge,
      restore: (snapshot) => {
        assertOpen(draft);
        return (
          (params.editor as Editor | undefined)
            ?.getPort(HistoryReplayPort)
            ?.restore?.(snapshot) ?? false
        );
      },
      skip: noSave,
      withoutMerging: noMerge,
      withoutSaving: noSave,
    },
    insertNode: (path, node, root) => {
      const [parentPath, index] = parentAndIndex(path);
      txHandle.insertNodes(parentPath, index, [node], root);
    },
    insertNodes: boundInsertNodes,
    insertText: (path, offset, text, root) => {
      if (text) {
        spliceText(draft, mintRawPath(path), offset, text, normalizeRoot(root));
      }
    },
    joinNodes,
    key: (node?: unknown) => {
      const target = Array.isArray(node)
        ? getNode(draft, mintRawPath(node))
        : node;
      return target && typeof target === 'object' && params.getNodeKey
        ? params.getNodeKey(target)
        : '';
    },
    moveNode: bind(moveNode) as Transaction['moveNode'],
    pushStep: boundPushStep,
    removeNodes: boundRemoveNodes,
    run: null as unknown as Transaction['run'],
    schema: draft.activeSchema,
    selection: () => draft.curSel as ReturnType<Transaction['selection']>,
    setField: <T>(field: TxStateField<T>, value: T) => {
      assertOpen(draft);
      const key = persistedFieldKey(field);
      if (key) {
        const encoded = isFunction(field.persist?.encode)
          ? field.persist.encode(value)
          : value;
        if (field.collab === 'shared') {
          txHandle.setRecord('shared-state', key, { value: encoded });
        } else {
          txHandle.setMeta({
            [key]: isNumber(field.persist?.version)
              ? { value: encoded, version: field.persist.version }
              : { value: encoded },
          });
        }
        return;
      }
      (draft.stagedFields ??= new Map<object, unknown>()).set(field, value);
      if (field.key) emit({ key: `state:${field.key}` }, value);
    },
    setLeafMarks: bind(setLeafMarks) as Transaction['setLeafMarks'],
    setMeta: bind(setMeta),
    setNodeProps: bind(setNodeProps) as Transaction['setNodeProps'],
    setRecord: bind(setRecord),
    setSelection: bind(setSelection),
    setStoredMarks: bind(setStoredMarks),
    splitLeaf: bind(splitLeaf) as Transaction['splitLeaf'],
    splitNode: bind(splitNode) as Transaction['splitNode'],
    get steps() {
      return Object.freeze(draft.recordedSteps.slice());
    },
    tags: {
      add: (tag: string) => {
        assertOpen(draft);
        (draft.txTags ??= new Set<string>()).add(tag);
        if (tag === 'history-skip') draft.saveFlag = false;
      },
      has: (tag: string) => draft.txTags?.has(tag) ?? false,
    },
  };

  Object.defineProperty(txHandle, TX_DRAFT, { value: draft });
  Object.defineProperty(txHandle, 'run', {
    configurable: true,
    value: bindTxRun(txHandle, txHandle),
  });
  (draft as { txHandle: Transaction }).txHandle = txHandle;

  const draftOperations: TxDraft['operations'] = {
    deleteText,
    insertNodes: boundInsertNodes,
    joinNodes,
    removeNodes: boundRemoveNodes,
    schema: draft.activeSchema,
  };

  return draft;
}

/** Wraps a raw transaction to attribute command/input-rule calls to `surfaceEditor` without mutating `rawTx`. */
export function wrapSurfaceTransaction(
  rawTx: Transaction,
  surfaceEditor: Editor
): Transaction {
  const viewTx: Transaction = Object.create(rawTx, {
    [TX_SURFACE_EDITOR]: { value: surfaceEditor },
  });
  Object.defineProperty(viewTx, 'run', {
    configurable: true,
    value: bindTxRun(rawTx, viewTx),
  });
  return viewTx;
}

export function buildTxReadState(
  tx: Transaction,
  draft: TxDraft = getTxDraft(tx)
): ReadState {
  const scope = getTxScope(tx);
  const { params } = draft;
  const ver = params.session;
  const editor =
    scope?.txEditor ??
    (tx as unknown as Record<symbol, Editor | undefined>)[TX_SURFACE_EDITOR] ??
    (params.editor as Editor | undefined);
  return {
    destroyed: false,
    doc: scope ? scope.getViewDoc() : draft.curValue,
    docVersion: ver?.docVersion ?? 0,
    ...(editor ? { editor } : {}),
    findNodeEntry: !scope?.isProjected
      ? (at, root, idOnly) =>
          findInTxDraft(draft, at, root ?? scope?.defaultRoot, idOnly)
      : undefined,
    getFacet: params.plugins.getFacet,
    getField: tx.getField,
    getNodeKey: params.getNodeKey,
    isProjected: Boolean(scope?.isProjected),
    plugins: params.plugins,
    readOnly: false,
    root: scope?.defaultRoot,
    schema: draft.activeSchema,
    selection: scope ? scope.getViewSelection() : draft.curSel,
    selectionVersion: ver?.selectionVersion ?? 0,
    storedMarks: scope ? scope.getViewStoredMarks() : draft.curStoredMarks,
    version: ver?.version ?? 0,
  };
}
