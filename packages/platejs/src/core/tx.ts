import { hasSameLeafMarks } from './clone';
import { type Command, runCommand } from './command';
import type { Editor } from './editor-types';
import { BUILTIN_CMD_RUNNER } from './extension-core';
import { findInTxDraft } from './node-index';
import { persistedFieldKey, readPersistedStateField } from './persistence';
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
import { deleteExpandedTextRange } from './tx-delete';
import { TX_DRAFT, TX_SURFACE_EDITOR, getTxDraft } from './tx-internal';
import {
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
  spliceText,
  splitLeaf,
  moveNode,
  splitNode,
} from './tx-operations';
import { setSelection } from './tx-selection';
import type {
  ExtractTxPluginAccess,
  Transaction,
  TxCore,
  TxOptions,
  TxDraft,
} from './tx-types';
import { copyOwnSafeProps, parentAndIndex } from './tx-utils';
import { type Descendant, isElementNode, isTextNode } from './types';

export type { Transaction, TxCore } from './tx-types';
export { dedupeNodeSelectionPaths } from './tx-utils';
export { getTxDraft };

export function createTransactionHandle(params: TxOptions): TxDraft {
  countWork('tx.build');
  const txHandle: Transaction = Object.create(params.kit.surfaces.tx);
  const draft: TxDraft = {
    params,
    txHandle,
    get operations() {
      return draftOperations;
    },
    curValue: params.beforeValue,
    curSel: params.beforeSel,
    curStoredMarks: params.beforeStoredMarks,
    recordedSteps: [],
    sealed: false,
    activeSchema: params.kit.schema,
  };
  Object.defineProperty(txHandle, TX_DRAFT, { value: draft });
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
  const primitives: TxCore = {
    effects: {
      emit: (type: unknown, value: unknown) => {
        assertOpen(draft);
        (draft.emittedEffects ??= []).push({ type, value });
      },
    },
    getField: <T>(field: TxStateField<T>): T => {
      const key = persistedFieldKey(field);
      if (key) {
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
    pushStep: pushStep.bind(null, draft) as Transaction['pushStep'],
    setSelection: setSelection.bind(null, draft),
    setStoredMarks: setStoredMarks.bind(null, draft),
    get steps() {
      return Object.freeze(draft.recordedSteps.slice());
    },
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
      has: (tag: string) => draft.txTags?.has(tag) ?? false,
    },

    selection: () => draft.curSel,
  };
  const noMerge = (fn?: () => void) => {
    draft.mergeFlag = false;
    fn?.();
  };
  const noSave = (fn?: () => void) => {
    draft.saveFlag = false;
    fn?.();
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
      const rawPath = mintRawPath(path);
      const leaf = getNode(draft, rawPath, normRoot);
      if (!isTextNode(leaf)) {
        failErr(`Expected text at [${path.join(',')}]`);
      }
      const removed = leaf.text.slice(offset, offset + length);
      if (removed) spliceText(draft, rawPath, offset, '', normRoot, removed);
    },
    dom: {},
    insertNode: (path, node, root) => {
      const [parentPath, index] = parentAndIndex(path);
      txHandle.insertNodes(parentPath, index, [node], root);
    },
    insertNodes: insertNodes.bind(null, draft) as Transaction['insertNodes'],
    insertText:
      params.kit.surfaces.editor?.insertText.bind(null, draft) ??
      ((path, offset, text, root) => {
        if (text) {
          spliceText(
            draft,
            mintRawPath(path),
            offset,
            text,
            normalizeRoot(root)
          );
        }
      }),
    joinNodes: (path, root) => {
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
              pushJoin(
                rawChild(prevPath, pos),
                left.text.length,
                right,
                'text'
              );
            }
          }
        }
      } else if (isTextNode(prevNode) && isTextNode(curNode)) {
        pushJoin(rawPath, prevNode.text.length, curNode, 'text');
      }
    },
    moveNode: moveNode.bind(null, draft) as Transaction['moveNode'],
    removeNodes: removeNodes.bind(null, draft) as Transaction['removeNodes'],
    setLeafMarks: setLeafMarks.bind(null, draft) as Transaction['setLeafMarks'],
    setMeta: setMeta.bind(null, draft),
    setNodeProps: setNodeProps.bind(null, draft) as Transaction['setNodeProps'],
    setRecord: setRecord.bind(null, draft),
    splitLeaf: splitLeaf.bind(null, draft) as Transaction['splitLeaf'],
    splitNode: splitNode.bind(null, draft) as Transaction['splitNode'],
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
    key: (node?: unknown) => {
      const target = Array.isArray(node)
        ? getNode(draft, mintRawPath(node))
        : node;
      return target && typeof target === 'object' && params.getNodeKey
        ? params.getNodeKey(target)
        : '';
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
    run: bindTxRun(txHandle, txHandle),
    schema: draft.activeSchema,
    view: {},
  } satisfies Partial<Transaction>;
  const draftOperations: TxDraft['operations'] = {
    deleteExpandedTextRange: deleteExpandedTextRange.bind(null, draft),
    deleteText: operations.deleteText,
    insertNodes: operations.insertNodes,
    joinNodes: operations.joinNodes,
    removeNodes: operations.removeNodes,
    schema: operations.schema,
  };
  const descriptors = Object.getOwnPropertyDescriptors(primitives);
  if (Object.hasOwn(params.kit.surfaces.tx, 'selection')) {
    Reflect.deleteProperty(descriptors, 'selection');
  }
  Object.defineProperties(txHandle, descriptors);
  draft.basePushStep = primitives.pushStep;
  Object.defineProperties(
    txHandle,
    Object.getOwnPropertyDescriptors(operations)
  );
  if (!Object.hasOwn(params.kit.surfaces.tx, 'value')) {
    Object.defineProperty(txHandle, 'value', { value: txHandle.getValue });
  }
  Object.defineProperty(txHandle, '~state', {
    configurable: true,
    enumerable: false,
    get: (): ReadState => buildTxReadState(txHandle, draft),
  });

  return draft;
}

const txExts = (d: TxDraft) => d.params.extensions ?? d.params.kit.extensions;

type BuiltinCmdRunner = <In, Out>(
  targetTx: Transaction,
  d: TxDraft,
  command: Command<In, Out>,
  raw: In,
  ov: ReturnType<typeof txExts> extends infer E
    ? E extends { readonly commandOverrides: infer M }
      ? M
      : never
    : never
) => Out;

const bindTxRun =
  (rawTx: Transaction, targetTx: Transaction) =>
  <In, Out>(command: Command<In, Out>, ...input: unknown[]): Out => {
    const d = getTxDraft(rawTx);
    const ov = txExts(d)?.commandOverrides;
    const raw = input[0] as In;
    const runner = (
      command as { readonly [BUILTIN_CMD_RUNNER]?: BuiltinCmdRunner }
    )[BUILTIN_CMD_RUNNER];
    return runner
      ? runner(targetTx, d, command, raw, ov)
      : runCommand(targetTx, command, raw, ov);
  };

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

/** Handles `'~state'` and `'run'` property traps on a scoped transaction proxy. */
export function scopedTxExtraProp(
  rawTx: Transaction,
  scopedTx: Transaction,
  prop: PropertyKey
): unknown {
  if (prop === '~state') return buildTxReadState(scopedTx);
  if (prop === 'run') return bindTxRun(rawTx, scopedTx);
  return undefined;
}

function buildTxReadState(
  tx: Transaction,
  draft: TxDraft = getTxDraft(tx)
): ReadState {
  const scope = getTxScope(tx);
  const { params } = draft;
  const ver = params.session;
  return {
    destroyed: false,
    doc: scope ? scope.getViewDoc() : draft.curValue,
    docVersion: ver?.docVersion ?? 0,
    findNodeEntry: !scope?.isProjected
      ? (at, root, idOnly) =>
          findInTxDraft(draft, at, root ?? scope?.defaultRoot, idOnly)
      : undefined,
    getFacet: txExts(draft)?.getFacet,
    getField: tx.getField,
    getNodeKey: params.getNodeKey,
    isProjected: Boolean(scope?.isProjected),
    readOnly: false,
    root: scope?.defaultRoot,
    schema: draft.activeSchema,
    selection: scope ? scope.getViewSelection() : draft.curSel,
    selectionVersion: ver?.selectionVersion ?? 0,
    storedMarks: scope ? scope.getViewStoredMarks() : draft.curStoredMarks,
    version: ver?.version ?? 0,
  };
}
