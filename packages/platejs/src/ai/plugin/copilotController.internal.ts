import {
  blockOf,
  type Editor,
  elementOf,
  getPluginStore,
  hasEdits,
  hasPlugin,
  isCollapsed,
  type LaneSnapshot,
  marksAt,
  type NodeJSON,
  type NodeKey,
  openSpeculativeLane,
  pluginElementType,
  point,
  type Point,
  rangeOf,
  type Receipt,
  selectionOf,
  span,
  type SpeculativeLane,
  type StateStore,
  textOf,
  type Transaction,
} from '../../core';
import { getRootOwner, hasNonWritableAt } from './aiDraftRuntime.internal';
import { pointEquals, spanEquals } from './aiTree.internal';
import {
  coalesceInlineNodes,
  getSuggestionPlainText,
  matchCopilotTypeAhead,
  normalizeTextMarks,
  splitNextSuggestionWord,
} from './copilotInline.internal';
import { createCopilotStreamRunner } from './copilotStream.internal';
import {
  captureCopilotTypeAheadOnInsertText,
  tryApplyCopilotTypeAheadCommit,
} from './copilotTypeAhead.internal';
import {
  type BaseCopilotPluginState,
  COPILOT_CLEAR_STREAM_TAG,
  COPILOT_LANE_ID,
  COPILOT_PLUGINS,
  COPILOT_SKIP_ABORT_TAG,
  COPILOT_STOP_STREAM_TAG,
  type CopilotCompleteOptions,
  type CopilotController,
  type CopilotDomViewAdapter,
  type CopilotLaneMeta,
  type CopilotRuntimeOps,
  EMPTY_COPILOT_NODES,
  getCopilotRuntime,
  insertCopilotInlineNodes,
  isCopilotComposing,
  parseCopilotInlineBlockText,
} from './copilotTypes.internal';

const PROMPT_EDITOR_PLUGIN_KEY = 'prompt_editor';
const PROMPT_EDITOR_RECEIVE_TAG = 'prompt-editor-receive';

const COPILOT_CONTROLLERS = new WeakMap<Editor, CopilotController>();

export function ensureCopilotController(rawEditor: Editor): CopilotController {
  const owner = getRootOwner(rawEditor);
  const existing = COPILOT_CONTROLLERS.get(owner);
  if (existing) return existing;

  const store = getPluginStore(
    owner,
    'copilot'
  ) as unknown as StateStore<BaseCopilotPluginState>;
  const rt = getCopilotRuntime(owner);
  rt.disposed = false;
  rt.store = store;

  const freezeCompleteOptionsHeaders = () => {
    if (rt.disposed) return;
    const opts = store.get().completeOptions;
    if (
      opts &&
      'headers' in opts &&
      Array.isArray(opts.headers) &&
      !Object.isFrozen(opts.headers)
    ) {
      const frozenTuples = Object.freeze(
        opts.headers.map((entry: unknown) =>
          Array.isArray(entry) ? Object.freeze([...entry]) : entry
        )
      );
      store.set('completeOptions', {
        ...opts,
        headers: frozenTuples as unknown as HeadersInit,
      } as CopilotCompleteOptions);
    }
  };
  const unsubHeaders = store.subscribe(freezeCompleteOptionsHeaders);

  const { domAdapters } = rt;

  const syncStoreFromSnapshot = (
    snap: LaneSnapshot<readonly NodeJSON[], CopilotLaneMeta> | null
  ) => {
    if (rt.disposed) return;
    const nextNodes =
      snap && snap.status === 'active' && snap.tail.length > 0
        ? snap.tail
        : EMPTY_COPILOT_NODES;
    const nextKey = nextNodes.length > 0 && snap ? snap.meta.blockKey : null;
    const currentStore = store.get();

    if (
      currentStore.suggestionNodeKey !== nextKey ||
      currentStore.suggestionNodes !== nextNodes
    ) {
      const footnoteType =
        (hasPlugin(owner, COPILOT_PLUGINS.footnote)
          ? pluginElementType(owner, COPILOT_PLUGINS.footnote)
          : undefined) ?? 'footnoteReference';

      store.set({
        suggestionNodeKey: nextKey,
        suggestionNodes: nextNodes,
        suggestionText: getSuggestionPlainText(nextNodes, footnoteType),
      });
    }
  };

  const readLiveLane = () => {
    if (!rt.activeLane) return null;
    const snap = rt.activeLane.snapshot();
    if (snap.status !== 'active') return null;
    return { lane: rt.activeLane, snap };
  };

  const readCurrentLane = () => {
    const live = readLiveLane();
    if (!live || live.snap.tail.length === 0) return null;
    return live;
  };

  const detachLane = () => {
    rt.unsubActiveLane?.();
    rt.unsubActiveLane = null;
    rt.activeLane = null;
    syncStoreFromSnapshot(null);
  };

  const stopStreamOnly = () => {
    rt.debouncedTrigger?.cancel();
    const { abortController } = store.get();
    rt.activeStream = null;
    rt.pendingTypeAhead = null;
    abortController?.abort();
    if (!rt.disposed) {
      store.set({ abortController: null, isLoading: false });
    }
  };

  const abortEmptyLane = () => {
    rt.activeStream = null;
    rt.pendingTypeAhead = null;
    const live = readLiveLane();
    if (live) {
      live.lane.abort();
      detachLane();
    }
  };

  const stop = () => {
    stopStreamOnly();
    const live = readLiveLane();
    if (live) {
      live.lane.abort();
      detachLane();
    }
  };

  const subscribeLane = (
    lane: SpeculativeLane<readonly NodeJSON[], CopilotLaneMeta>,
    attachImmediately: boolean
  ) => {
    const unsub = lane.subscribe((snap) => {
      if (snap.status === 'active') {
        if (rt.activeLane !== lane) {
          rt.unsubActiveLane?.();
          rt.activeLane = lane;
          rt.unsubActiveLane = unsub;
        }
        syncStoreFromSnapshot(snap);
      } else if (rt.activeLane === lane) {
        detachLane();
        if (snap.meta.clearStream) {
          stop();
          store.set({ completion: null });
        }
      } else {
        unsub();
        if (snap.meta.clearStream) {
          stop();
          store.set({ completion: null });
        }
      }
    });

    if (attachImmediately) {
      rt.unsubActiveLane?.();
      rt.activeLane = lane;
      rt.unsubActiveLane = unsub;
      syncStoreFromSnapshot(lane.snapshot());
    }
  };

  const openOrUpdateLane = (
    targetView: Editor,
    blockKey: NodeKey,
    at: Point | null,
    nodes: readonly NodeJSON[],
    options?: {
      allowEmpty?: boolean;
      consumedDelta?: readonly NodeJSON[];
    }
  ): SpeculativeLane<readonly NodeJSON[], CopilotLaneMeta> | null => {
    if ((nodes.length === 0 && !options?.allowEmpty) || !at) {
      if (rt.activeLane) {
        rt.activeLane.abort();
        detachLane();
      }
      return null;
    }

    const existingSnap = rt.activeLane?.snapshot();
    const samePoint =
      existingSnap &&
      existingSnap.status === 'active' &&
      pointEquals(existingSnap.at.anchor, at);
    const meta: CopilotLaneMeta = {
      blockKey,
      ...(options?.consumedDelta?.length
        ? { consumedDelta: options.consumedDelta }
        : {}),
    };

    if (rt.activeLane && samePoint) {
      const nextSnap = rt.activeLane.revise({
        meta,
        tail: nodes,
      });
      syncStoreFromSnapshot(nextSnap);
      return rt.activeLane;
    }

    if (rt.activeLane) {
      rt.activeLane.abort();
      detachLane();
    }

    const lane = openSpeculativeLane<readonly NodeJSON[], CopilotLaneMeta>(
      targetView,
      {
        at,
        id: COPILOT_LANE_ID,
        meta,
        onEdit: 'move',
        tail: nodes,
      }
    );

    subscribeLane(lane, true);
    return lane;
  };

  const isAIActive = () => {
    if (!hasPlugin(owner, 'ai')) return false;
    const aiState = getPluginStore(owner, 'ai').get() as Readonly<{
      open?: boolean;
      status?: string;
    }>;
    return (
      aiState.status === 'streaming' ||
      aiState.status === 'reviewing' ||
      Boolean(aiState.open)
    );
  };

  const isPromptEditorSuppressed = () => {
    if (!hasPlugin(owner, PROMPT_EDITOR_PLUGIN_KEY)) return false;
    const promptState = getPluginStore(
      owner,
      PROMPT_EDITOR_PLUGIN_KEY
    ).get() as Readonly<{
      isReceiving?: boolean;
      isTriggerActive?: (editor: Editor) => boolean;
    }>;
    return (
      Boolean(promptState.isReceiving) ||
      Boolean(promptState.isTriggerActive?.(owner))
    );
  };

  const isWritable = () => {
    if (rt.disposed || owner.readOnly) return false;
    const selection = selectionOf(owner);
    if (selection && hasNonWritableAt(owner, selection)) return false;
    return (
      !rt.mounted ||
      Array.from(domAdapters).some((adapter) => adapter.isWritable())
    );
  };

  const isMountedViewFocused = () =>
    Array.from(domAdapters).some((adapter) => adapter.isFocused());

  const rejectOutsideTx = () => {
    const live = readLiveLane();
    const { abortController } = store.get();
    if (!live && !abortController) return false;
    if (live) {
      live.lane.abort();
      detachLane();
    }
    stop();
    store.set({ completion: null });
    return true;
  };

  const { resolveTrigger } = createCopilotStreamRunner({
    abortEmptyLane,
    isAIActive,
    isPromptEditorSuppressed,
    isWritable,
    openOrUpdateLane,
    rt,
    stop,
    store,
  });

  type PendingTxLaneOp =
    | Readonly<{
        blockKey: NodeKey;
        consumed?: readonly NodeJSON[];
        kind: 'set';
        nodes: readonly NodeJSON[];
        point: Point | null;
      }>
    | Readonly<{ clearStream: boolean; kind: 'clear' }>;

  let activeTx: Transaction | null = null;
  let pendingTxOp: PendingTxLaneOp | null = null;
  let autoTriggerSeq = 0;

  const readEffectiveStateInTx = (
    tx: Transaction
  ): {
    readonly blockKey: NodeKey;
    readonly consumed?: readonly NodeJSON[];
    readonly tail: readonly NodeJSON[];
  } | null => {
    if (activeTx === tx && pendingTxOp) {
      if (pendingTxOp.kind === 'clear' || pendingTxOp.nodes.length === 0) {
        return null;
      }
      return {
        blockKey: pendingTxOp.blockKey,
        ...(pendingTxOp.consumed ? { consumed: pendingTxOp.consumed } : {}),
        tail: pendingTxOp.nodes,
      };
    }
    const current = readCurrentLane();
    if (!current) return null;
    const { anchor } = current.snap.at;
    const selRange = rangeOf(selectionOf(tx));
    let { tail } = current.snap;
    let consumed: readonly NodeJSON[] = EMPTY_COPILOT_NODES;
    if (
      selRange &&
      isCollapsed(selRange) &&
      selRange.anchor.root === anchor.root &&
      selRange.anchor.pos > anchor.pos
    ) {
      const delta = selRange.anchor.pos - anchor.pos;
      const sizeDelta =
        tx.state.doc.size(anchor.root) - tx.start.doc.size(anchor.root);
      const beforeBlk = blockOf(tx.start, anchor);
      const afterBlk = blockOf(tx.state, selRange.anchor);
      if (
        sizeDelta === delta &&
        beforeBlk &&
        afterBlk &&
        String(beforeBlk.key) === String(current.snap.meta.blockKey) &&
        String(afterBlk.key) === String(current.snap.meta.blockKey) &&
        beforeBlk.start === afterBlk.start
      ) {
        const prefixBefore = textOf(
          tx.start,
          span(beforeBlk.start, anchor.pos, anchor.root)
        );
        const prefixAfter = textOf(
          tx.state,
          span(afterBlk.start, anchor.pos, anchor.root)
        );
        const suffixBefore = textOf(
          tx.start,
          span(anchor.pos, beforeBlk.end, anchor.root)
        );
        const suffixAfter = textOf(
          tx.state,
          span(selRange.anchor.pos, afterBlk.end, anchor.root)
        );
        if (prefixBefore === prefixAfter && suffixBefore === suffixAfter) {
          const inserted = textOf(
            tx.state,
            span(anchor.pos, selRange.anchor.pos, anchor.root)
          );
          const effectiveMarks = normalizeTextMarks(marksAt(tx.state, anchor));
          const matched = matchCopilotTypeAhead(tail, inserted, effectiveMarks);
          if (matched) {
            ({ consumed, remaining: tail } = matched);
          }
        }
      }
    }
    if (tail.length === 0) return null;
    return {
      blockKey: current.snap.meta.blockKey,
      ...(consumed.length > 0 ? { consumed } : {}),
      tail,
    };
  };

  const recordTxOp = (
    tx: Transaction,
    op: PendingTxLaneOp,
    emitEffect = true
  ) => {
    activeTx = tx;
    pendingTxOp = op;
    if (emitEffect) {
      tx.emit('copilot', op.kind);
    }
  };

  const copilotOps: CopilotRuntimeOps = {
    accept: (editor: Editor, tx: Transaction) => {
      const current = readEffectiveStateInTx(tx);
      if (!current) return false;
      const range = rangeOf(selectionOf(tx));
      const block = range ? blockOf(tx, range.focus) : null;
      if (
        !range ||
        !block ||
        String(block.key) !== String(current.blockKey) ||
        hasNonWritableAt(editor, current.blockKey)
      ) {
        recordTxOp(tx, { clearStream: false, kind: 'clear' });
        return false;
      }
      rt.skipAbortOnNextCommit = true;
      insertCopilotInlineNodes(tx, current.tail);
      recordTxOp(tx, { clearStream: true, kind: 'clear' });
      return undefined;
    },
    acceptNextWord: (editor: Editor, tx: Transaction) => {
      const current = readEffectiveStateInTx(tx);
      const { getNextWord, isLoading } = store.get();
      if (!getNextWord || !current) return false;
      const range = rangeOf(selectionOf(tx));
      const block = range ? blockOf(tx, range.focus) : null;
      if (
        !range ||
        !block ||
        String(block.key) !== String(current.blockKey) ||
        hasNonWritableAt(editor, current.blockKey)
      ) {
        recordTxOp(tx, { clearStream: false, kind: 'clear' });
        return false;
      }
      const { accepted, remaining } = splitNextSuggestionWord(
        editor,
        current.tail,
        getNextWord,
        { holdTrailing: isLoading }
      );
      if (accepted.length === 0) return false;

      rt.skipAbortOnNextCommit = true;
      insertCopilotInlineNodes(tx, accepted);
      const prevConsumed =
        current.consumed ??
        (activeTx === tx && pendingTxOp?.kind === 'set' && pendingTxOp.consumed
          ? pendingTxOp.consumed
          : EMPTY_COPILOT_NODES);
      const totalConsumed = coalesceInlineNodes([...prevConsumed, ...accepted]);
      if (remaining.length > 0) {
        const nextRange = rangeOf(selectionOf(tx));
        const nextAnchor =
          nextRange && isCollapsed(nextRange) ? nextRange.anchor : null;
        recordTxOp(tx, {
          blockKey: current.blockKey,
          consumed: totalConsumed,
          kind: 'set',
          nodes: remaining,
          point: nextAnchor,
        });
      } else {
        recordTxOp(tx, { clearStream: false, kind: 'clear' });
      }
      return undefined;
    },
    isSuggested: (key: NodeKey) => {
      const state = store.get();
      return (
        state.suggestionNodeKey !== null &&
        String(state.suggestionNodeKey) === String(key) &&
        state.suggestionNodes.length > 0
      );
    },
    reject: (_editor: Editor, tx: Transaction) => {
      const hasLive =
        readEffectiveStateInTx(tx) !== null ||
        readLiveLane() !== null ||
        store.get().abortController !== null;
      if (!hasLive) return false;
      recordTxOp(tx, { clearStream: true, kind: 'clear' });
      return undefined;
    },
    setBlockSuggestion: (
      editor: Editor,
      tx: Transaction,
      {
        key = readCurrentLane()?.snap.meta.blockKey ?? null,
        text,
      }: { readonly key?: NodeKey | null; readonly text: string }
    ) => {
      const activeBlock = blockOf(tx);
      const blockKey = key ?? activeBlock?.key ?? null;
      if (!blockKey || hasNonWritableAt(editor, blockKey)) return;

      const nodes = parseCopilotInlineBlockText(editor, text);
      const liveRange = rangeOf(selectionOf(tx));
      const liveBlock = liveRange ? blockOf(tx, liveRange.focus) : null;
      const targetBlock =
        liveBlock && liveBlock.key === blockKey
          ? liveBlock
          : (elementOf(tx, blockKey) ?? activeBlock);
      const resolvedPoint =
        liveRange && isCollapsed(liveRange) && liveBlock?.key === blockKey
          ? liveRange.anchor
          : targetBlock
            ? point(targetBlock.end, targetBlock.root)
            : null;

      rt.skipAbortOnNextCommit = true;
      if (nodes.length === 0) {
        recordTxOp(tx, { clearStream: false, kind: 'clear' });
      } else {
        recordTxOp(tx, {
          blockKey,
          kind: 'set',
          nodes,
          point: resolvedPoint,
        });
      }
    },
    stop,
    triggerSuggestion: (editor: Editor) => resolveTrigger()(editor),
  };

  rt.ops = copilotOps;

  const onBlur = () => {
    if (rt.disposed) return;
    rejectOutsideTx();
    stop();
  };

  const onMouseDown = () => {
    if (rt.disposed) return;
    rejectOutsideTx();
    stop();
  };

  const onCompositionStart = () => {
    rt.composing = true;
  };

  const onCompositionEnd = () => {
    rt.composing = false;
  };

  const onCommit = (receipt: Receipt) => {
    if (rt.disposed) return;
    const hasCopilotEffect = receipt.change.effects.some(
      (effect) => effect.key === 'copilot'
    );
    const txOp =
      hasCopilotEffect || (pendingTxOp !== null && hasEdits(receipt))
        ? pendingTxOp
        : null;
    activeTx = null;
    pendingTxOp = null;

    if (txOp) {
      if (txOp.kind === 'clear') {
        const live = readLiveLane();
        if (live) {
          live.lane.abort();
          detachLane();
        }
        if (txOp.clearStream) {
          stopStreamOnly();
          store.set({ completion: null });
        }
      } else {
        if (txOp.consumed && txOp.consumed.length > 0 && rt.activeStream) {
          rt.activeStream.consumedNodes = coalesceInlineNodes([
            ...rt.activeStream.consumedNodes,
            ...txOp.consumed,
          ]);
        }
        const afterRange = rangeOf(receipt.after.selection);
        const resolvedAt =
          afterRange && isCollapsed(afterRange)
            ? afterRange.anchor
            : txOp.point;
        openOrUpdateLane(
          owner,
          txOp.blockKey,
          resolvedAt,
          txOp.nodes,
          txOp.consumed?.length ? { consumedDelta: txOp.consumed } : undefined
        );
      }
      rt.skipAbortOnNextCommit = false;
      rt.pendingTypeAhead = null;
      rt.previousSelection = rangeOf(selectionOf(owner));
      return;
    }

    const { tags } = receipt.change;
    if (tags.includes(COPILOT_CLEAR_STREAM_TAG)) {
      stopStreamOnly();
      store.set({ completion: null });
    } else if (tags.includes(COPILOT_STOP_STREAM_TAG)) {
      stopStreamOnly();
    }

    const skipAbort =
      rt.skipAbortOnNextCommit || tags.includes(COPILOT_SKIP_ABORT_TAG);
    rt.skipAbortOnNextCommit = false;

    const isHistoryRestore =
      receipt.change.origin === 'undo' || receipt.change.origin === 'redo';
    const live = readLiveLane();

    if (tags.includes(PROMPT_EDITOR_RECEIVE_TAG)) {
      if (live !== null || store.get().abortController) {
        rejectOutsideTx();
      }
      stop();
      syncStoreFromSnapshot(readCurrentLane()?.snap ?? null);
      rt.previousSelection = rangeOf(selectionOf(owner));
      return;
    }

    const suppressedNow = isPromptEditorSuppressed();
    if (suppressedNow) {
      if (live !== null || store.get().abortController) {
        rejectOutsideTx();
      }
      stop();
    }

    const beforeRange = rangeOf(receipt.before.selection);
    const afterRange = rangeOf(receipt.after.selection);
    const selectionChanged =
      (beforeRange === null) !== (afterRange === null) ||
      (beforeRange !== null &&
        afterRange !== null &&
        !spanEquals(beforeRange, afterRange));

    if (
      !isHistoryRestore &&
      (hasEdits(receipt) || selectionChanged) &&
      store.get().shouldAbort &&
      !skipAbort
    ) {
      const appliedTypeAhead = tryApplyCopilotTypeAheadCommit(
        owner,
        rt,
        receipt,
        live,
        detachLane
      );
      if (!appliedTypeAhead) {
        if (live !== null || store.get().abortController) {
          rejectOutsideTx();
          stop();
        } else {
          rt.debouncedTrigger?.cancel();
        }
      }
    } else if (
      isHistoryRestore &&
      (live !== null || store.get().abortController)
    ) {
      rt.pendingTypeAhead = null;
      stop();
    }

    syncStoreFromSnapshot(readCurrentLane()?.snap ?? null);

    if (!selectionChanged || isHistoryRestore) return;

    autoTriggerSeq += 1;
    const triggerSeq = autoTriggerSeq;
    if (
      afterRange &&
      (!rt.previousSelection ||
        !spanEquals(rt.previousSelection, afterRange)) &&
      !isCopilotComposing(owner) &&
      (!rt.mounted || isMountedViewFocused())
    ) {
      const rawDelay = store.get().debounceDelay;
      const delay =
        typeof rawDelay === 'number' &&
        Number.isFinite(rawDelay) &&
        rawDelay > 0
          ? rawDelay
          : 0;
      if (delay === 0) {
        queueMicrotask(() => {
          if (
            rt.disposed ||
            autoTriggerSeq !== triggerSeq ||
            isCopilotComposing(owner) ||
            isPromptEditorSuppressed() ||
            !store.get().autoTriggerQuery?.({ editor: owner }) ||
            (rt.mounted && !isMountedViewFocused())
          ) {
            return;
          }
          void resolveTrigger()(owner);
        });
      } else if (store.get().autoTriggerQuery?.({ editor: owner })) {
        void resolveTrigger()(owner);
      }
    }

    rt.previousSelection = afterRange;
  };

  const onInsertText: CopilotController['onInsertText'] = ({
    input,
    next,
    tx,
  }) => {
    if (rt.disposed) return next();
    const current = readCurrentLane();
    const liveSnap = current ? current.lane.snapshot() : null;
    const active =
      current && liveSnap && liveSnap.status === 'active'
        ? { lane: current.lane, snap: liveSnap }
        : null;
    captureCopilotTypeAheadOnInsertText(owner, rt, active, input, tx);
    const pendingTA = rt.pendingTypeAhead;
    let result: boolean;
    try {
      result = next();
    } catch (error) {
      if (rt.pendingTypeAhead === pendingTA) rt.pendingTypeAhead = null;
      throw error;
    }
    if (pendingTA && active && rt.pendingTypeAhead === pendingTA) {
      const nextRange = rangeOf(selectionOf(tx));
      const nextAnchor =
        nextRange && isCollapsed(nextRange) ? nextRange.anchor : null;
      if (pendingTA.remaining.length > 0) {
        recordTxOp(
          tx,
          {
            blockKey: active.snap.meta.blockKey,
            consumed: pendingTA.consumed,
            kind: 'set',
            nodes: pendingTA.remaining,
            point: nextAnchor,
          },
          false
        );
      } else {
        recordTxOp(tx, { clearStream: false, kind: 'clear' }, false);
      }
      rt.pendingTypeAhead = null;
    }
    return result;
  };

  const registerDomAdapter = (adapter: CopilotDomViewAdapter): (() => void) => {
    if (rt.disposed) return () => {};
    rt.mounted = true;
    domAdapters.add(adapter);
    if (!isWritable()) stop();
    return () => {
      domAdapters.delete(adapter);
      if (!rt.disposed && !isWritable()) stop();
    };
  };

  const dispose = () => {
    if (rt.disposed) return;
    rt.disposed = true;
    unsubHeaders();
    rt.debouncedTrigger?.cancel();
    rt.debouncedTrigger = null;
    rt.debouncedDelay = null;
    rt.pendingTypeAhead = null;
    const live = readLiveLane();
    if (live) {
      live.lane.abort();
    }
    rt.unsubActiveLane?.();
    rt.unsubActiveLane = null;
    rt.activeLane = null;
    const { activeStream } = rt;
    rt.activeStream = null;
    activeStream?.abortController.abort();
    const pendingAbort = store.get().abortController;
    if (pendingAbort && pendingAbort !== activeStream?.abortController) {
      pendingAbort.abort();
    }
    domAdapters.clear();
    COPILOT_CONTROLLERS.delete(owner);
  };

  const controller: CopilotController = {
    dispose,
    isWritable,
    onBlur,
    onCommit,
    onCompositionEnd,
    onCompositionStart,
    onInsertText,
    onMouseDown,
    ops: copilotOps,
    registerDomAdapter,
    stop,
  };
  COPILOT_CONTROLLERS.set(owner, controller);
  return controller;
}
