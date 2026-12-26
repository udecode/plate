import { cloneValue, hasSameLeafMarks, sameValue } from './clone';
import type { Command } from './command';
import type { Editor } from './editor-types';
import {
  IGNORED_HISTORY_STEPS,
  persistedFieldKey,
  readPersistedStateField,
} from './persistence';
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
import { type Descendant, isElementNode, isTextNode, type Path } from './types';

export type { Transaction } from './tx-types';
export { dedupeNodeSelectionPaths } from './tx-utils';
export { getTxDraft };

type TxStateField<T> = {
  readonly collab?: string;
  readonly history?: 'ignore' | 'push';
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

const execCmd = <In, Out>(
  targetTx: Transaction,
  d: TxDraft,
  command: Command<In, Out>,
  raw: In
): Out => {
  const runner = (
    command as { readonly [BUILTIN_CMD_RUNNER]?: BuiltinCmdRunner }
  )[BUILTIN_CMD_RUNNER];
  return runner
    ? runner(targetTx, d, command, raw, d.params.plugins.commandOverrides)
    : command.run(targetTx, raw);
};

export const bindTxRun =
  (rawTx: Transaction, targetTx: Transaction) =>
  <In, Out>(command: Command<In, Out>, ...input: unknown[]): Out =>
    execCmd(targetTx, getTxDraft(rawTx), command, input[0] as In);

class TxHistoryApi {
  private readonly _d: TxDraft;
  constructor(d: TxDraft) {
    this._d = d;
  }
  isolate() {
    this._d.mergeFlag = false;
    (this._d.txTags ??= new Set()).add('history-isolate');
  }
  merge() {
    this._d.mergeFlag = true;
  }
  newBatch(fn?: () => void) {
    this._d.mergeFlag = false;
    fn?.();
  }
  restore(snapshot: unknown) {
    assertOpen(this._d);
    return (
      (this._d.params.editor as Editor | undefined)
        ?.getPort(HistoryReplayPort)
        ?.restore?.(snapshot) ?? false
    );
  }
  skip(fn?: () => void) {
    this._d.saveFlag = false;
    fn?.();
  }
  withoutMerging(fn?: () => void) {
    this.newBatch(fn);
  }
  withoutSaving(fn?: () => void) {
    this.skip(fn);
  }
}

const BIND_KEYS =
  'deleteRecord deleteText insertNodes insertText joinNodes removeNodes setLeafMarks setNodeProps setRecord setSelection setStoredMarks splitLeaf splitNode'.split(
    ' '
  );

/** Binds Transaction mutators onto the instance when an interceptor captures detached originals. */
export function bindTxForInterceptors(tx: Transaction): void {
  const rec = tx as unknown as Record<string, unknown>;
  for (const k of BIND_KEYS) {
    if (isFunction(rec[k])) {
      rec[k] = (rec[k] as (...args: unknown[]) => unknown).bind(tx);
    }
  }
}

/** Class-based Transaction handle eliminating per-transaction closures. */
class CoreTransaction implements Transaction {
  readonly [TX_DRAFT]: TxDraft;
  readonly schema: TxDraft['activeSchema'];
  private _history?: Transaction['history'];
  private _tags?: Transaction['tags'];

  constructor(draft: TxDraft) {
    this[TX_DRAFT] = draft;
    this.schema = draft.activeSchema;
  }

  get '~state'(): ReadState {
    return buildTxReadState(this, this[TX_DRAFT]);
  }
  get steps() {
    return Object.freeze(this[TX_DRAFT].recordedSteps.slice());
  }
  get history(): Transaction['history'] {
    return (this._history ??= new TxHistoryApi(
      this[TX_DRAFT]
    ) as unknown as Transaction['history']);
  }
  set history(v: Transaction['history']) {
    this._history = v;
  }
  get tags(): Transaction['tags'] {
    if (!this._tags) {
      const d = this[TX_DRAFT];
      this._tags = {
        add: (tag: string) => {
          assertOpen(d);
          (d.txTags ??= new Set()).add(tag);
          if (tag === 'history-skip') d.saveFlag = false;
        },
        has: (tag: string) => d.txTags?.has(tag) ?? false,
      };
    }
    return this._tags;
  }
  set tags(v: Transaction['tags']) {
    this._tags = v;
  }

  children(root?: string) {
    return getRootChildren(this[TX_DRAFT], root);
  }
  createRoot(name: string, children?: readonly Descendant[]) {
    createRoot(this[TX_DRAFT], name, children);
  }
  deleteRecord(collection: string, id: string) {
    deleteRecord(this[TX_DRAFT], collection, id);
  }
  deleteRoot(name: string) {
    deleteRoot(this[TX_DRAFT], name);
  }
  deleteText(path: Path, offset: number, length: number, root?: string) {
    if (length <= 0) return;
    const d = this[TX_DRAFT];
    const nr = normalizeRoot(root);
    const rp = mintRawPath(path);
    const leaf = getNode(d, rp, nr);
    if (!isTextNode(leaf)) failErr(`Expected text at [${path.join(',')}]`);
    const rem = leaf.text.slice(offset, offset + length);
    if (rem) spliceText(d, rp, offset, '', nr, rem);
  }
  emit<T>(type: unknown, value: T) {
    const d = this[TX_DRAFT];
    assertOpen(d);
    (d.emittedEffects ??= []).push({ type, value });
  }
  getField = <T>(field: TxStateField<T>): T => {
    const d = this[TX_DRAFT];
    const key = persistedFieldKey(field);
    if (key) return readPersistedStateField(d.curValue, key, field);
    return d.stagedFields?.has(field)
      ? cloneValue(d.stagedFields.get(field) as T)
      : d.params.stateFields?.has(field)
        ? cloneValue(d.params.stateFields.get(field) as T)
        : field.initial();
  };
  getValue() {
    return this[TX_DRAFT].curValue;
  }
  insertNode(path: Path, node: Descendant, root?: string) {
    const [pp, idx] = parentAndIndex(path);
    this.insertNodes(pp, idx, [node], root);
  }
  insertNodes(
    path: Path,
    index: number,
    nodes: readonly Descendant[],
    root?: string
  ) {
    insertNodes(this[TX_DRAFT], mintRawPath(path), index, nodes, root);
  }
  insertText(path: Path, offset: number, text: string, root?: string) {
    if (text) {
      spliceText(
        this[TX_DRAFT],
        mintRawPath(path),
        offset,
        text,
        normalizeRoot(root)
      );
    }
  }
  joinNodes(path: Path, root?: string) {
    const idx = path.at(-1);
    if (idx === undefined || idx <= 0) return;
    const d = this[TX_DRAFT];
    const nr = normalizeRoot(root);
    const rp = mintRawPath(path);
    const pp = rawChild(rawParent(rp), idx - 1);
    const prevNode = getNode(d, pp, nr);
    const curNode = getNode(d, rp, nr);
    if (!prevNode || !curNode) return;
    const pushJoin = (p: RawPath, pos: number, src: Descendant, ex: string) =>
      pushRootStep(
        d,
        {
          kind: 'joinNodes',
          path: p,
          position: pos,
          prevProps: copyOwnSafeProps(src, ex),
        },
        nr
      );
    if (isElementNode(curNode)) {
      const pos = isElementNode(prevNode) ? prevNode.children.length : 0;
      pushJoin(rp, pos, curNode, 'children');
      if (pos > 0) {
        const m = getNode(d, pp, nr);
        if (isElementNode(m)) {
          const l = m.children[pos - 1];
          const r = m.children[pos];
          if (
            l &&
            r &&
            isTextNode(l) &&
            isTextNode(r) &&
            hasSameLeafMarks(l, r) &&
            !d.txTags?.has('defer-composition-merge')
          ) {
            pushJoin(rawChild(pp, pos), l.text.length, r, 'text');
          }
        }
      }
    } else if (isTextNode(prevNode) && isTextNode(curNode)) {
      pushJoin(rp, prevNode.text.length, curNode, 'text');
    }
  }
  key(node?: unknown) {
    const d = this[TX_DRAFT];
    const target = Array.isArray(node) ? getNode(d, mintRawPath(node)) : node;
    return target && typeof target === 'object' && d.params.getNodeKey
      ? d.params.getNodeKey(target)
      : '';
  }
  moveNode(from: Path, to: Path, fromRoot?: string, toRoot?: string) {
    moveNode(
      this[TX_DRAFT],
      mintRawPath(from),
      mintRawPath(to),
      fromRoot,
      toRoot
    );
  }
  pushStep = ((step: Parameters<Transaction['pushStep']>[0]) => {
    pushStep(this[TX_DRAFT], step as any);
  }) as Transaction['pushStep'];
  removeNodes(path: Path, index: number, count: number, root?: string) {
    removeNodes(this[TX_DRAFT], mintRawPath(path), index, count, root);
  }
  run<In, Out>(command: Command<In, Out>, ...input: unknown[]): Out {
    return execCmd(this, this[TX_DRAFT], command, input[0] as In);
  }
  selection() {
    return this[TX_DRAFT].curSel as ReturnType<Transaction['selection']>;
  }
  setField<T>(field: TxStateField<T>, value: T) {
    const d = this[TX_DRAFT];
    assertOpen(d);
    const key = persistedFieldKey(field);
    if (key) {
      try {
        const cur = readPersistedStateField(d.curValue, key, field);
        if (sameValue(cur, value)) return;
      } catch {
        // Allow overwriting malformed or version-mismatched persisted entries.
      }
      const enc = isFunction(field.persist?.encode)
        ? field.persist.encode(value)
        : value;
      const ver = field.persist?.version;
      const before = d.recordedSteps.length;
      if (field.collab === 'shared') {
        this.setRecord('shared-state', key, {
          value: isNumber(ver) ? { value: enc, version: ver } : enc,
        });
      } else {
        this.setMeta({
          [key]: isNumber(ver) ? { value: enc, version: ver } : { value: enc },
        });
      }
      if (field.history === 'ignore' && d.recordedSteps.length > before) {
        const s = d.recordedSteps.at(-1);
        if (s) IGNORED_HISTORY_STEPS.add(s);
      }
      return;
    }
    const base = d.params.stateFields?.has(field)
      ? d.params.stateFields.get(field)
      : field.initial();
    const prev = d.stagedFields?.has(field) ? d.stagedFields.get(field) : base;
    if (sameValue(prev, value)) return;
    const fxKey = field.key ? `state:${field.key}` : undefined;
    if (sameValue(base, value)) {
      d.stagedFields?.delete(field);
      if (field.key) d.dirtyFieldKeys?.delete(field.key);
      if (fxKey && d.emittedEffects) {
        d.emittedEffects = d.emittedEffects.filter(
          (e) => (e.type as { key?: unknown } | null)?.key !== fxKey
        );
      }
      return;
    }
    const iso = cloneValue(value);
    (d.stagedFields ??= new Map()).set(field, iso);
    if (field.key) {
      (d.dirtyFieldKeys ??= new Set()).add(field.key);
      this.emit({ key: fxKey }, cloneValue(iso));
    }
  }
  setLeafMarks(
    path: Path,
    marks: Readonly<Record<string, unknown>>,
    root?: string
  ) {
    setLeafMarks(this[TX_DRAFT], mintRawPath(path), marks, root);
  }
  setMeta(patch: Readonly<Record<string, unknown>>) {
    setMeta(this[TX_DRAFT], patch);
  }
  setNodeProps(
    path: Path,
    props: Readonly<Record<string, unknown>>,
    root?: string
  ) {
    setNodeProps(this[TX_DRAFT], mintRawPath(path), props, root);
  }
  setRecord(collection: string, id: string, value: unknown) {
    setRecord(this[TX_DRAFT], collection, id, value);
  }
  setSelection(selection: Parameters<Transaction['setSelection']>[0]) {
    setSelection(this[TX_DRAFT], selection);
  }
  setStoredMarks(marks: Readonly<Record<string, unknown>> | null) {
    setStoredMarks(this[TX_DRAFT], marks);
  }
  splitLeaf(path: Path, position: number, root?: string) {
    splitLeaf(this[TX_DRAFT], mintRawPath(path), position, root);
  }
  splitNode(
    path: Path,
    position: number,
    props?: Readonly<Record<string, unknown>>,
    root?: string
  ) {
    splitNode(this[TX_DRAFT], mintRawPath(path), position, props, root);
  }
}

export function createTransactionHandle(params: TxOptions): TxDraft {
  countWork('tx.build');
  const draft: TxDraft = {
    activeSchema: params.schema,
    curSel: params.beforeSel,
    curStoredMarks: params.beforeStoredMarks,
    curValue: params.beforeValue,
    operations: null as unknown as TxDraft['operations'],
    params,
    recordedSteps: [],
    sealed: false,
    txHandle: null as unknown as Transaction,
  };
  const txHandle = new CoreTransaction(draft);
  draft.basePushStep = txHandle.pushStep;
  (draft as { operations: TxDraft['operations'] }).operations = txHandle;
  (draft as { txHandle: Transaction }).txHandle = txHandle;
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
    ...(editor && { editor }),
    getFacet: params.plugins.getFacet,
    getField: tx.getField,
    getLiveNodeByKey: ver ? (k) => ver.getLiveNodeByKey?.(k) : undefined,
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
