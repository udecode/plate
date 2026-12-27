import {
  type Commit,
  type Descendant,
  type Editor,
  getPluginStore,
  hasPlugin,
  isEditorFocused,
  isEditorProjected,
  isRange,
  type NodeKey,
  nodesBlock,
  nodesGet,
  openSpeculativeLane,
  pluginElementType,
  type Point,
  pointEquals,
  pointsEnd,
  PromptEditorPolicyPort,
  rangeEquals,
  rangeIsCollapsed,
  selectionGet,
  selectionRoot as plateSelectionRoot,
  type SpeculativeLane,
  type SpeculativeLaneSnapshot,
  type Transaction,
} from '../../core';
import { getTxDraft } from '../../core/tx-internal';
import { isEditorViewComposing } from '../../core/view-composition';
import { getRootOwner, hasNonWritableAt } from './aiDraftRuntime.internal';
import {
  coalesceInlineNodes,
  getSuggestionPlainText,
  splitNextSuggestionWord,
} from './copilotInline.internal';
import { createCopilotStreamRunner } from './copilotStream.internal';
import {
  accumulateTxConsumed,
  applyPendingCopilotTypeAheadInTx,
  captureCopilotTypeAheadOnInsertText,
  type CopilotDraftLaneEntry,
  getTxRecordedSteps,
  isDirectTextInsertStep,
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
  parseCopilotInlineBlockText,
} from './copilotTypes.internal';

const COPILOT_CONTROLLERS = new WeakMap<Editor, CopilotController>();

export function ensureCopilotController(rawEditor: Editor): CopilotController {
  const owner = getRootOwner(rawEditor);
  const existing = COPILOT_CONTROLLERS.get(owner);
  if (existing) return existing;

  const store = getPluginStore<BaseCopilotPluginState>(owner, 'copilot');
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

  const { domAdapters, txDraftLanes } = rt;

  const syncStoreFromSnapshot = (
    snap: SpeculativeLaneSnapshot<readonly Descendant[], CopilotLaneMeta> | null
  ) => {
    if (rt.disposed) return;
    const nextNodes =
      snap && snap.status === 'active' && snap.hypothesisTail.length > 0
        ? snap.hypothesisTail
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
    if (!live || live.snap.hypothesisTail.length === 0) return null;
    return live;
  };

  const getDraftLaneEntry = (tx: object) =>
    txDraftLanes.has(tx)
      ? { has: true as const, value: txDraftLanes.get(tx) ?? null }
      : { has: false as const, value: null };

  const setDraftLaneEntry = (
    tx: object,
    value: {
      blockKey: NodeKey;
      lane: SpeculativeLane<readonly Descendant[], CopilotLaneMeta>;
      nodes: readonly Descendant[];
    } | null
  ) => {
    txDraftLanes.set(tx, value);
  };

  const readDraftLane = (tx: object) => {
    const entry = getDraftLaneEntry(tx);
    if (entry.has) return entry.value;
    const current = readCurrentLane();
    if (!current) return null;
    return {
      blockKey: current.snap.meta.blockKey,
      lane: current.lane,
      nodes: current.snap.hypothesisTail,
    };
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
    lane: SpeculativeLane<readonly Descendant[], CopilotLaneMeta>,
    attachImmediately: boolean
  ) => {
    let lastConsumedDelta: readonly Descendant[] | undefined;
    const unsub = lane.subscribe((rawSnap) => {
      const snap = rawSnap ?? lane.snapshot();
      const delta = snap.meta.consumedDelta;
      if (delta && delta.length > 0 && delta !== lastConsumedDelta) {
        lastConsumedDelta = delta;
        if (rt.activeStream) {
          rt.activeStream.consumedNodes = coalesceInlineNodes([
            ...rt.activeStream.consumedNodes,
            ...delta,
          ]);
        }
      }
      if (snap.status === 'active') {
        if (rt.activeLane !== lane) {
          rt.unsubActiveLane?.();
          rt.activeLane = lane;
          rt.unsubActiveLane = unsub;
        }
        syncStoreFromSnapshot(snap);
      } else if (rt.activeLane === lane) {
        if (snap.status === 'stale') {
          lane.abort();
        }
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

  const toOwnerPoint = (
    viewOrTx: Editor | Transaction,
    blockKey: NodeKey,
    point: Point | null
  ): Point | null => {
    if (!point || viewOrTx === owner) return point;
    const txDraft = getTxDraft(viewOrTx as Transaction);
    if (txDraft) {
      if (txDraft.txHandle === viewOrTx) return point;
      const viewBlock = nodesGet(viewOrTx as Transaction, blockKey);
      const rawBlock = nodesGet(txDraft.txHandle, blockKey);
      if (!viewBlock || !rawBlock) return point;
      const viewPrefix = viewBlock[1];
      if (
        viewPrefix.length === 0 ||
        point.path.length < viewPrefix.length ||
        viewPrefix.some((segment, index) => point.path[index] !== segment)
      ) {
        return point;
      }
      return {
        ...point,
        path: [...rawBlock[1], ...point.path.slice(viewPrefix.length)],
      };
    }
    if (!isEditorProjected(viewOrTx as Editor)) return point;
    const viewBlock = nodesGet(viewOrTx as Editor, blockKey);
    const rawBlock = nodesGet(owner, blockKey);
    if (!viewBlock || !rawBlock) return point;
    const viewPrefix = viewBlock[1];
    if (
      viewPrefix.length === 0 ||
      point.path.length < viewPrefix.length ||
      viewPrefix.some((segment, index) => point.path[index] !== segment)
    ) {
      return point;
    }
    return {
      ...point,
      path: [...rawBlock[1], ...point.path.slice(viewPrefix.length)],
    };
  };

  const openOrUpdateLane = (
    targetView: Editor,
    blockKey: NodeKey,
    point: Point | null,
    nodes: readonly Descendant[],
    options?: {
      allowEmpty?: boolean;
      flush?: boolean;
      tx?: Transaction;
    }
  ): SpeculativeLane<readonly Descendant[], CopilotLaneMeta> | null => {
    const ownerPoint = toOwnerPoint(options?.tx ?? targetView, blockKey, point);
    if ((nodes.length === 0 && !options?.allowEmpty) || !ownerPoint) {
      const draftToAbort = options?.tx
        ? getDraftLaneEntry(options.tx).value
        : undefined;
      if (draftToAbort && options?.tx) {
        draftToAbort.lane.abort({ tx: options.tx });
      } else if (rt.activeLane) {
        if (options?.tx) {
          rt.activeLane.abort({ tx: options.tx });
        } else {
          rt.activeLane.abort();
          detachLane();
        }
      }
      return null;
    }

    const existingDraft = options?.tx
      ? getDraftLaneEntry(options.tx).value
      : undefined;
    const existingSnap = existingDraft ? null : rt.activeLane?.snapshot();
    const targetRoot = ownerPoint.root ?? targetView.state.root ?? 'main';
    const samePoint =
      !existingDraft &&
      existingSnap &&
      existingSnap.status === 'active' &&
      existingSnap.anchor?.kind === 'point' &&
      pointEquals(existingSnap.anchor.at, ownerPoint) &&
      (existingSnap.anchor.root ?? 'main') === targetRoot;

    if (rt.activeLane && samePoint) {
      const nextSnap = rt.activeLane.revise(
        { hypothesisTail: nodes, meta: { blockKey } },
        options?.tx ? { tx: options.tx } : undefined
      );
      if (!options?.tx) {
        syncStoreFromSnapshot(nextSnap);
      }
      return rt.activeLane;
    }

    if (existingDraft && options?.tx) {
      existingDraft.lane.abort({ tx: options.tx });
    } else if (rt.activeLane) {
      if (options?.tx) {
        rt.activeLane.abort({ tx: options.tx });
      } else {
        rt.activeLane.abort();
        detachLane();
      }
    }

    const lane = openSpeculativeLane<readonly Descendant[], CopilotLaneMeta>(
      targetView,
      {
        anchor: {
          association: 'forward',
          at: ownerPoint,
          deletion: 'drop',
          kind: 'point',
          nodeKey: blockKey,
          ...(ownerPoint.root !== undefined ? { root: ownerPoint.root } : {}),
          side: 1,
        },
        deferDuringComposition: true,
        hypothesisTail: nodes,
        id: COPILOT_LANE_ID,
        meta: { blockKey },
        onConflict: 'abort',
        scheduler: options?.flush ? 'sync' : 'microtask',
        ...(options?.tx ? { tx: options.tx } : {}),
      }
    );

    subscribeLane(lane, !options?.tx);
    return lane;
  };

  const isAIActive = () => {
    if (!hasPlugin(owner, 'ai')) return false;
    const aiState = getPluginStore<{
      readonly open?: boolean;
      readonly status?: string;
    }>(owner, 'ai').get();
    return (
      aiState.status === 'streaming' ||
      aiState.status === 'reviewing' ||
      Boolean(aiState.open)
    );
  };

  const isPromptEditorSuppressed = () => {
    const port = owner.getPort(PromptEditorPolicyPort);
    if (!port) return false;
    return Boolean(port.isReceiving?.(owner)) || port.isTriggerActive(owner);
  };

  const isWritable = () => {
    if (rt.disposed || owner.state.readOnly) return false;
    const selection = selectionGet(owner);
    if (selection && hasNonWritableAt(owner, selection)) return false;
    return (
      !rt.mounted ||
      Array.from(domAdapters).some((adapter) => adapter.isWritable())
    );
  };

  const isMountedViewFocused = () => {
    if (isEditorFocused(owner)) return true;
    return Array.from(domAdapters).some((adapter) => adapter.isFocused());
  };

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

  const applyPendingTypeAheadInTx = (
    tx: Transaction,
    current: CopilotDraftLaneEntry
  ): CopilotDraftLaneEntry | null =>
    applyPendingCopilotTypeAheadInTx(
      rt,
      tx,
      current,
      getDraftLaneEntry(tx).has,
      setDraftLaneEntry
    );

  const copilotOps: CopilotRuntimeOps = {
    accept: (editor: Editor, tx: Transaction) => {
      const rawCurrent = readDraftLane(tx);
      if (!rawCurrent) return false;
      const current = applyPendingTypeAheadInTx(tx, rawCurrent);
      if (!current) {
        tx.tags.add(COPILOT_SKIP_ABORT_TAG);
        return undefined;
      }
      const selection = tx.selection();
      const block = selection ? nodesBlock(tx, { at: selection }) : undefined;
      const liveBlockKey = block ? tx.key(block[0]) : null;
      if (
        !selection ||
        String(liveBlockKey) !== String(current.blockKey) ||
        hasNonWritableAt(editor, selection)
      ) {
        current.lane.abort({ tx });
        setDraftLaneEntry(tx, null);
        return false;
      }
      const promoteResult = current.lane.promote({
        apply: (targetTx, ctx) => {
          insertCopilotInlineNodes(targetTx, ctx.payload);
        },
        history: 'new-batch',
        selection: 'unchanged',
        tx,
      });
      if (promoteResult.status !== 'staged') return false;
      tx.tags.add(COPILOT_STOP_STREAM_TAG);
      tx.tags.add(COPILOT_SKIP_ABORT_TAG);
      setDraftLaneEntry(tx, null);
      return undefined;
    },
    acceptNextWord: (editor: Editor, tx: Transaction) => {
      const rawCurrent = readDraftLane(tx);
      const { getNextWord, isLoading } = store.get();
      if (!getNextWord || !rawCurrent) return false;
      const current = applyPendingTypeAheadInTx(tx, rawCurrent);
      if (!current) {
        tx.tags.add(COPILOT_SKIP_ABORT_TAG);
        return undefined;
      }
      const selection = tx.selection();
      const block = selection ? nodesBlock(tx, { at: selection }) : undefined;
      const liveBlockKey = block ? tx.key(block[0]) : null;
      if (
        !selection ||
        String(liveBlockKey) !== String(current.blockKey) ||
        hasNonWritableAt(editor, selection)
      ) {
        current.lane.abort({ tx });
        setDraftLaneEntry(tx, null);
        return false;
      }
      const { accepted, remaining } = splitNextSuggestionWord(
        editor,
        current.nodes,
        getNextWord,
        { holdTrailing: isLoading }
      );
      if (accepted.length === 0) return false;

      tx.tags.add('history-push');
      tx.tags.add('history-isolate');
      (
        tx as { readonly history?: { readonly isolate?: () => void } }
      ).history?.isolate?.();
      tx.tags.add(COPILOT_SKIP_ABORT_TAG);
      insertCopilotInlineNodes(tx, accepted);
      const accumulated = accumulateTxConsumed(rt, tx, accepted);
      const consumedMeta: CopilotLaneMeta = {
        ...current.lane.snapshot(tx).meta,
        blockKey: current.blockKey,
        consumedDelta: accumulated,
      };
      if (remaining.length > 0) {
        const nextSel = tx.selection();
        const rawAnchor = current.lane.snapshot().anchor;
        const pointAnchor = rawAnchor?.kind === 'point' ? rawAnchor : null;
        const nextRoot =
          nextSel && isRange(nextSel) ? plateSelectionRoot(nextSel) : undefined;
        const nextAnchorPoint =
          nextSel && isRange(nextSel) && rangeIsCollapsed(nextSel)
            ? toOwnerPoint(tx, current.blockKey, nextSel.anchor)
            : null;
        current.lane.revise(
          {
            ...(nextAnchorPoint
              ? {
                  anchor: {
                    ...pointAnchor,
                    at: nextAnchorPoint,
                    kind: 'point' as const,
                    nodeKey: current.blockKey,
                    ...(nextRoot !== undefined ? { root: nextRoot } : {}),
                  },
                }
              : {}),
            hypothesisTail: remaining,
            meta: consumedMeta,
          },
          { tx }
        );
        setDraftLaneEntry(tx, {
          blockKey: current.blockKey,
          lane: current.lane,
          nodes: remaining,
        });
      } else {
        current.lane.abort({ meta: consumedMeta, tx });
        setDraftLaneEntry(tx, null);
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
      const draftEntry = getDraftLaneEntry(tx);
      const hasDraft = draftEntry.has;
      const draft = draftEntry.value;
      const live = hasDraft
        ? draft
          ? { lane: draft.lane, meta: { blockKey: draft.blockKey } }
          : null
        : (() => {
            const liveLane = readLiveLane();
            return liveLane
              ? { lane: liveLane.lane, meta: liveLane.snap.meta }
              : null;
          })();
      const { abortController } = store.get();
      if (!live && (hasDraft || !abortController)) return false;
      if (live) {
        live.lane.revise({ meta: { ...live.meta, clearStream: true } }, { tx });
        live.lane.abort({ tx });
      }
      tx.tags.add(COPILOT_CLEAR_STREAM_TAG);
      setDraftLaneEntry(tx, null);
      return undefined;
    },
    setBlockSuggestion: (
      editor: Editor,
      tx: Transaction,
      {
        key = readDraftLane(tx)?.blockKey ?? null,
        text,
      }: { readonly key?: NodeKey | null; readonly text: string }
    ) => {
      const block = nodesBlock(tx);
      const blockKey = key ?? (block ? tx.key(block[0]) : null);
      if (!blockKey || hasNonWritableAt(editor, blockKey)) return;

      const nodes = parseCopilotInlineBlockText(editor, text);
      const liveSelection = tx.selection();
      const liveBlock = liveSelection
        ? nodesBlock(tx, { at: liveSelection })
        : undefined;
      const liveBlockKey = liveBlock ? tx.key(liveBlock[0]) : null;
      const targetBlockPath =
        liveBlockKey === blockKey && liveBlock
          ? liveBlock[1]
          : (nodesGet(tx, blockKey)?.[1] ?? block?.[1]);
      const resolvedPoint =
        liveSelection &&
        rangeIsCollapsed(liveSelection) &&
        liveBlockKey === blockKey
          ? liveSelection.anchor
          : targetBlockPath
            ? (pointsEnd(tx, targetBlockPath) ?? null)
            : null;

      tx.tags.add(COPILOT_SKIP_ABORT_TAG);
      const lane = openOrUpdateLane(
        editor,
        blockKey,
        resolvedPoint ?? null,
        nodes,
        { flush: true, tx }
      );
      setDraftLaneEntry(
        tx,
        lane && nodes.length > 0 ? { blockKey, lane, nodes } : null
      );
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

  const onCommit = (commit: Commit) => {
    if (rt.disposed) return;
    if (commit.tags.includes(COPILOT_CLEAR_STREAM_TAG)) {
      stopStreamOnly();
      store.set({ completion: null });
    } else if (commit.tags.includes(COPILOT_STOP_STREAM_TAG)) {
      stopStreamOnly();
    }

    const isHistoryRestore = commit.tags.includes('history-restore');
    const isHistoric = commit.tags.includes('historic');
    const live = readLiveLane();
    const promptReceiveTag = owner.getPort(PromptEditorPolicyPort)?.receiveTag;

    if (
      (promptReceiveTag && commit.tags.includes(promptReceiveTag)) ||
      isPromptEditorSuppressed()
    ) {
      if (live !== null || store.get().abortController) {
        rejectOutsideTx();
      }
      stop();
      syncStoreFromSnapshot(readCurrentLane()?.snap ?? null);
      rt.previousSelection = selectionGet(owner);
      return;
    }

    if (
      !isHistoryRestore &&
      (!commit.changes.empty || commit.selectionChanged) &&
      store.get().shouldAbort &&
      !commit.tags.includes(COPILOT_SKIP_ABORT_TAG)
    ) {
      const appliedTypeAhead = tryApplyCopilotTypeAheadCommit(
        owner,
        rt,
        commit,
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
    } else if (isHistoric && store.get().abortController) {
      rt.pendingTypeAhead = null;
      stop();
    }

    syncStoreFromSnapshot(readCurrentLane()?.snap ?? null);

    if (!commit.selectionChanged || isHistoryRestore || isHistoric) return;

    const selection = selectionGet(owner);
    if (
      selection &&
      (!rt.previousSelection ||
        !rangeEquals(rt.previousSelection, selection)) &&
      !isEditorViewComposing(owner) &&
      store.get().autoTriggerQuery?.({ editor: owner }) &&
      (!rt.mounted || isMountedViewFocused())
    ) {
      void resolveTrigger()(owner);
    }

    rt.previousSelection = selection;
  };

  const onInsertText: CopilotController['onInsertText'] = ({
    input,
    next,
    tx,
  }) => {
    if (rt.disposed) return next();
    const current = readCurrentLane();
    const liveSnap = current ? current.lane.snapshot(tx) : null;
    const active =
      current && liveSnap && liveSnap.status === 'active'
        ? { lane: current.lane, snap: liveSnap }
        : null;
    captureCopilotTypeAheadOnInsertText(
      owner,
      rt,
      active,
      input,
      tx,
      toOwnerPoint
    );
    const pendingTA = rt.pendingTypeAhead;
    const stepCountBefore = getTxRecordedSteps(tx).length;
    let result: boolean;
    try {
      result = next();
    } catch (error) {
      if (rt.pendingTypeAhead === pendingTA) rt.pendingTypeAhead = null;
      throw error;
    }
    if (pendingTA && active && rt.pendingTypeAhead === pendingTA) {
      rt.pendingTypeAhead = null;
      const addedSteps = getTxRecordedSteps(tx)
        .slice(stepCountBefore)
        .filter((s) => s.kind !== 'setSelection');
      const postSel = selectionGet(tx);
      const inserted =
        addedSteps.length === 1 && isDirectTextInsertStep(addedSteps[0]);
      if (
        inserted &&
        postSel &&
        isRange(postSel) &&
        rangeIsCollapsed(postSel)
      ) {
        tx.tags.add(COPILOT_SKIP_ABORT_TAG);
        const accumulated = accumulateTxConsumed(rt, tx, pendingTA.consumed);
        const consumedMeta: CopilotLaneMeta = {
          ...active.snap.meta,
          consumedDelta: accumulated,
        };
        if (pendingTA.remaining.length > 0) {
          const pointAnchor =
            active.snap.anchor?.kind === 'point' ? active.snap.anchor : null;
          const nextAnchorPoint =
            toOwnerPoint(tx, active.snap.meta.blockKey, postSel.anchor) ??
            postSel.anchor;
          active.lane.revise(
            {
              anchor: {
                ...pointAnchor,
                at: nextAnchorPoint,
                kind: 'point' as const,
                nodeKey: active.snap.meta.blockKey,
              },
              hypothesisTail: pendingTA.remaining,
              meta: consumedMeta,
            },
            { tx }
          );
          setDraftLaneEntry(tx, {
            blockKey: active.snap.meta.blockKey,
            lane: active.lane,
            nodes: pendingTA.remaining,
          });
        } else {
          active.lane.abort({ meta: consumedMeta, tx });
          setDraftLaneEntry(tx, null);
        }
      }
    } else if (pendingTA && rt.pendingTypeAhead === pendingTA) {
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
    onInsertText,
    onMouseDown,
    ops: copilotOps,
    registerDomAdapter,
    stop,
  };
  COPILOT_CONTROLLERS.set(owner, controller);
  return controller;
}
