import type React from 'react';

import type { Descendant, EditorSnapshot, NodeKey } from '../..';
import { lazyRootOf } from '../../core/change/lazy-root';
import { getCommitReboundNodeKeys } from '../../core/commit';
import { getEditorRuntime } from '../../core/editor-runtime';
import { DOMEditor, IS_NODE_MAP_DIRTY } from '../../dom/internal';
import { getNativeRendererTemplateResolver } from '../../internal/dom-text-sync';
import type { useDecorationManager } from '../decoration-context';
import type { EditableDOMRuntime } from '../editable/editable-dom-runtime';
import {
  subscribeEditorViewState,
  toInternalRoot,
} from '../editable/runtime-editor-api';
import type { useEditorContext } from '../hooks/use-editor-context';
import type { useRequiredEditorSelectorContext } from '../hooks/use-editor-selector';
import {
  createNativeNodeBinder,
  findDirectRootChildForNodeKey,
  type NativeNodeBinder,
} from '../hooks/use-plite-node-ref';
import {
  applyNodeDecorationsToElement,
  clearNodeDecorationsFromElement,
} from '../node-decoration-host';
import { toPublicRootOption } from '../root-key';
import {
  alignBlockFlowChildNodes,
  type BlockFlowRenderers,
  getTailAnchor,
  type NativeChildRecord,
  type NativeElementRecord,
  type NativeTextFlowRecord,
  type NativeTextLeafRecord,
  syncElementDirection,
  syncElementRenderedAttributes,
} from './editable-block-flow-dom';
import {
  applyBlockFlowMarkDecorations,
  collectActiveTextPortals,
  collectNestedIslandPortals,
  collectStructuralPortalForceKeys,
  type NativeReactIslandRecord,
  type NativeTextPortalEntry,
  type NestedIslandPortalEntry,
} from './editable-block-flow-islands';
import { createBlockFlowReconciler } from './editable-block-flow-reconcile';
import { isTextDescendant } from './editable-block-flow-spec';
import { scheduleImperativeTextFlowReconcile } from './editable-text-flow';

type RuntimeSubscribeFn = ReturnType<typeof getEditorRuntime>['subscribe'];
type RuntimeCommit = Parameters<Parameters<RuntimeSubscribeFn>[0]>[0];
type RuntimeSnapshot = Parameters<Parameters<RuntimeSubscribeFn>[0]>[1];

const attachBlockFlowCommitListener = (
  editor: ReturnType<typeof useEditorContext>,
  selectorContext: ReturnType<typeof useRequiredEditorSelectorContext>,
  listener: (
    commit: RuntimeCommit | undefined,
    snapshot: RuntimeSnapshot
  ) => void
) =>
  selectorContext.addCommitListener
    ? selectorContext.addCommitListener((commit) => {
        listener(
          commit,
          editor.read((state) => state.runtime.snapshot())
        );
      })
    : getEditorRuntime(editor).subscribe(listener);

export const expandBlockFlowForceKeys = (
  snapshotIndex: EditorSnapshot['index'],
  forceKeys: ReadonlySet<NodeKey> | null,
  getParentElement?: (key: NodeKey) => NativeElementRecord | null
): Set<NodeKey> | null => {
  if (!forceKeys || forceKeys.size === 0) return null;

  const expanded = new Set<NodeKey>(forceKeys);
  const visitedOld = getParentElement ? new Set<NodeKey>() : null;
  const visitedNew = new Set<NodeKey>();

  for (const key of forceKeys) {
    if (getParentElement && visitedOld) {
      let anc = getParentElement(key);

      while (anc) {
        if (visitedOld.has(anc.nodeKey)) break;
        visitedOld.add(anc.nodeKey);
        expanded.add(anc.nodeKey);
        anc = anc.parentElement;
      }
    }

    const p = snapshotIndex.pathOf(key);

    if (!p) continue;
    for (let len = p.length - 1; len >= 1; len -= 1) {
      const ancKey = snapshotIndex.keyAt(p.slice(0, len));

      if (!ancKey) continue;
      if (visitedNew.has(ancKey)) break;
      visitedNew.add(ancKey);
      expanded.add(ancKey);
    }
  }

  return expanded;
};

const readSnapshotRootChild = (
  snapshot: EditorSnapshot,
  index: number
): Descendant | undefined => {
  const lazyIndex = lazyRootOf(snapshot, 'children');

  return lazyIndex
    ? (lazyIndex.child(index) as Descendant | undefined)
    : snapshot.children[index];
};

const updateAncestorDirectionFromSnapshot = (
  editor: ReturnType<typeof useEditorContext>,
  parentEl: NativeElementRecord | null,
  snapshot: EditorSnapshot
) => {
  if (!parentEl || parentEl.isInline) return;
  const parentPath = snapshot.index.pathOf(parentEl.nodeKey);

  if (!parentPath || parentPath.length === 0) return;

  let cur: Descendant | undefined = readSnapshotRootChild(
    snapshot,
    parentPath[0]
  );

  for (
    let d = 1;
    d < parentPath.length && cur && !isTextDescendant(cur);
    d += 1
  ) {
    cur = cur.children[parentPath[d]];
  }
  if (cur && !isTextDescendant(cur)) {
    syncElementDirection(editor, parentEl, cur);
  }
};

export type PendingBlockFlowReconcile = Readonly<{
  forceKeys: Set<NodeKey> | null;
  hadDocCommit: boolean;
  schemaChanged: boolean;
  skipDelta: boolean;
}>;

type BlockFlowHostControllerOptions = Readonly<{
  canUseReactIslands: boolean;
  decorationStore: ReturnType<typeof useDecorationManager>;
  doc: Document;
  editableRuntime: EditableDOMRuntime | null;
  editor: ReturnType<typeof useEditorContext>;
  onFallbackToReact: () => void;
  onNestedIslandsChange?: (portals: NestedIslandPortalEntry[]) => void;
  onScheduleReactReconcile: () => void;
  onTextPortalsChange: (portals: NativeTextPortalEntry[]) => void;
  renderersRef: React.RefObject<BlockFlowRenderers>;
  rootEl: HTMLElement;
  selectorContext: ReturnType<typeof useRequiredEditorSelectorContext>;
  supportsRootBlockWidgets?: boolean;
}>;

export const createBlockFlowHostController = ({
  canUseReactIslands,
  decorationStore,
  doc,
  editableRuntime,
  editor,
  onFallbackToReact,
  onNestedIslandsChange,
  onScheduleReactReconcile,
  onTextPortalsChange,
  renderersRef,
  rootEl,
  selectorContext,
  supportsRootBlockWidgets = true,
}: BlockFlowHostControllerOptions) => {
  const binder: NativeNodeBinder = createNativeNodeBinder(editor);
  const rootKey = toInternalRoot(editor.read((state) => state.view.root()));
  const publicRoot = toPublicRootOption(rootKey);
  const initialRenderers = renderersRef.current;
  const elementTemplateResolver = getNativeRendererTemplateResolver(
    initialRenderers.renderElement
  );
  const getNodeRenderedAttributes =
    elementTemplateResolver?.getNodeRenderedAttributes ?? null;
  const subscribeBlockRedraws =
    elementTemplateResolver?.subscribeBlockRedraws ?? null;
  const subscribeNodeRenderedAttributes =
    elementTemplateResolver?.subscribeNodeRenderedAttributes ?? null;
  const elementRecordsByKey = new Map<NodeKey, NativeElementRecord>();
  const islandRecordsByKey = new Map<NodeKey, NativeReactIslandRecord>();
  const textLeafRecordsByKey = new Map<NodeKey, NativeTextLeafRecord>();
  const textFlowByNodeKey = new Map<NodeKey, NativeTextFlowRecord>();

  const reconciler = createBlockFlowReconciler({
    binder,
    canUseReactIslands,
    decorationStore,
    doc,
    editableRuntime,
    editor,
    elementRecordsByKey,
    getNodeRenderedAttributes,
    islandRecordsByKey,
    renderersRef,
    textFlowByNodeKey,
    textLeafRecordsByKey,
  });

  let disposed = false;
  let fellBack = false;
  let pendingSchemaChanged = false;
  let pendingDocCommit = false;
  let pendingSkipDelta = false;
  let pendingForceKeys: Set<NodeKey> | null = null;
  let activeTextPortals: NativeTextPortalEntry[] = [];
  let activeNestedIslands: NestedIslandPortalEntry[] = [];
  let deferredBlockingFallback = false;
  let deferredReconcileDuringComposition = false;
  let compositionEndCleanup: (() => void) | null = null;
  let hostCleanup: (() => void) | null = null;

  const isActive = () => !disposed && !fellBack;
  const hasPendingReconcile = () =>
    pendingSchemaChanged ||
    pendingDocCommit ||
    (pendingForceKeys !== null && pendingForceKeys.size > 0);

  const runOwned = <T>(fn: () => T): T =>
    editableRuntime
      ? editableRuntime.runOwnedDOMMutation('scheduler', fn)
      : fn();

  const clearCompositionEndListener = () => {
    const cleanup = compositionEndCleanup;

    compositionEndCleanup = null;
    cleanup?.();
  };

  const hasBlockingStructuralDecorations = () =>
    decorationStore?.hasNonRootWidgetStructuralDecorations?.({
      allowRootBlockWidgets: supportsRootBlockWidgets,
      allowTextStructural: canUseReactIslands,
    }) ??
    decorationStore?.hasStructuralDecorations() ??
    false;

  const syncTextPortals = (): boolean => {
    if (
      !isActive() ||
      (activeTextPortals.length === 0 &&
        !decorationStore?.hasStructuralDecorations())
    ) {
      return false;
    }
    const nextPortals = collectActiveTextPortals(
      elementRecordsByKey,
      activeTextPortals
    );

    if (nextPortals) {
      activeTextPortals = nextPortals;
      onTextPortalsChange(nextPortals);

      return true;
    }

    return false;
  };

  const syncNestedIslands = (): boolean => {
    if (!isActive() || !onNestedIslandsChange) return false;
    if (activeNestedIslands.length === 0 && islandRecordsByKey.size === 0) {
      return false;
    }
    const nextPortals = collectNestedIslandPortals(
      islandRecordsByKey,
      activeNestedIslands
    );

    if (nextPortals) {
      activeNestedIslands = nextPortals;
      onNestedIslandsChange(nextPortals);

      return true;
    }

    return false;
  };

  const clearRecordMaps = () => {
    elementRecordsByKey.clear();
    islandRecordsByKey.clear();
    textLeafRecordsByKey.clear();
    textFlowByNodeKey.clear();
    if (activeTextPortals.length > 0) {
      activeTextPortals = [];
      onTextPortalsChange([]);
    }
    if (activeNestedIslands.length > 0) {
      activeNestedIslands = [];
      onNestedIslandsChange?.([]);
    }
  };

  const requestReconcile = ({
    docCommit = false,
    forceKeys,
    schemaChanged = false,
    skipDelta = false,
  }: Readonly<{
    docCommit?: boolean;
    forceKeys?: Iterable<NodeKey>;
    schemaChanged?: boolean;
    skipDelta?: boolean;
  }>) => {
    if (!isActive()) return;
    if (schemaChanged) pendingSchemaChanged = true;
    if (docCommit) pendingDocCommit = true;
    if (skipDelta) pendingSkipDelta = true;
    if (forceKeys) {
      for (const key of forceKeys) {
        pendingForceKeys ??= new Set<NodeKey>();
        pendingForceKeys.add(key);
      }
    }
    onScheduleReactReconcile();
  };

  const consumePendingReconcile = (): PendingBlockFlowReconcile => {
    const result: PendingBlockFlowReconcile = {
      forceKeys: pendingForceKeys,
      hadDocCommit: pendingDocCommit,
      schemaChanged: pendingSchemaChanged,
      skipDelta: pendingSkipDelta,
    };

    pendingSchemaChanged = false;
    pendingDocCommit = false;
    pendingSkipDelta = false;
    pendingForceKeys = null;
    if (!editableRuntime?.compositionLease?.held) {
      deferredBlockingFallback = false;
      deferredReconcileDuringComposition = false;
      clearCompositionEndListener();
    }

    return result;
  };

  const triggerFallback = () => {
    if (!isActive()) return;
    fellBack = true;
    deferredBlockingFallback = false;
    deferredReconcileDuringComposition = false;
    clearCompositionEndListener();
    hostCleanup?.();
    clearRecordMaps();
    onFallbackToReact();
  };

  const settleDeferredCompositionFallback = () => {
    if (
      !isActive() ||
      !deferredBlockingFallback ||
      editableRuntime?.compositionLease?.held
    ) {
      return;
    }
    deferredBlockingFallback = false;
    const needsReplay = deferredReconcileDuringComposition;

    deferredReconcileDuringComposition = false;
    if (hasBlockingStructuralDecorations()) {
      triggerFallback();
    } else if (needsReplay) {
      requestReconcile({ docCommit: true, skipDelta: true });
    }
  };

  const resolveCompositionTarget = (): HTMLElement =>
    DOMEditor.editable(editor) ??
    rootEl.closest<HTMLElement>('[data-editor="true"]') ??
    rootEl;

  const deferFallbackAfterComposition = (
    skippedReconcile = false,
    forceSchema = false,
    forceKeys?: readonly NodeKey[]
  ): boolean => {
    if (!editableRuntime?.compositionLease?.held) {
      return false;
    }
    if (forceSchema) {
      pendingSchemaChanged = true;
    }
    if (forceKeys && forceKeys.length > 0) {
      pendingForceKeys ??= new Set<NodeKey>();
      for (const key of forceKeys) pendingForceKeys.add(key);
    }
    if (skippedReconcile) {
      deferredReconcileDuringComposition = true;
    }
    deferredBlockingFallback = true;
    if (!compositionEndCleanup) {
      const target = resolveCompositionTarget();
      const onCompositionEnd = () => {
        clearCompositionEndListener();
        queueMicrotask(settleDeferredCompositionFallback);
      };

      target.addEventListener('compositionend', onCompositionEnd, {
        once: true,
      });
      compositionEndCleanup = () => {
        target.removeEventListener('compositionend', onCompositionEnd);
      };
    }

    return true;
  };

  const finishCommit = (
    exportSelection = true,
    forceSelectionExport = false
  ) => {
    IS_NODE_MAP_DIRTY.set(editor, false);
    editableRuntime?.claimReactCommit();
    if (exportSelection) {
      if (reconciler.consumeNeedsSelectionExport() || forceSelectionExport) {
        editableRuntime?.requestSelectionExportAfterDOMCommit();
      }
    } else {
      reconciler.resetNeedsSelectionExport();
    }
  };

  const collectPureTextFlows = (
    commit: NonNullable<RuntimeCommit>,
    snapshot: RuntimeSnapshot
  ): Set<NativeTextFlowRecord> | null => {
    const isPureTextCommit =
      !commit.changed.hasAny('configuration') &&
      commit.changed.has('text', publicRoot) &&
      !commit.changed.has('structure', publicRoot) &&
      !commit.changed.has('properties', publicRoot) &&
      !commit.changed.has('root-order', publicRoot);

    if (!isPureTextCommit) return null;

    const textKeys = commit.changed.nodeKeys('text', publicRoot);

    if (textKeys.length === 0) return null;

    const touchedFlows = new Set<NativeTextFlowRecord>();

    for (const key of textKeys) {
      const tf = textFlowByNodeKey.get(key);

      if (!tf) return null;
      const nextPath = snapshot.index.pathOf(key);

      if (!nextPath) return null;
      let cur: Descendant | undefined = readSnapshotRootChild(
        snapshot,
        nextPath[0]
      );

      for (
        let d = 1;
        d < nextPath.length && cur && !isTextDescendant(cur);
        d += 1
      ) {
        cur = cur.children[nextPath[d]];
      }
      if (!cur || !isTextDescendant(cur) || cur.text.length === 0) {
        return null;
      }
      touchedFlows.add(tf);
    }

    return touchedFlows;
  };

  const tryPureTextCommit = (
    commit: NonNullable<RuntimeCommit>,
    snapshot: RuntimeSnapshot
  ): boolean => {
    const touchedFlows = collectPureTextFlows(commit, snapshot);

    if (!touchedFlows) return false;

    runOwned(() => {
      for (const tf of touchedFlows) {
        updateAncestorDirectionFromSnapshot(editor, tf.parentElement, snapshot);
      }
    });
    for (const tf of touchedFlows) {
      scheduleImperativeTextFlowReconcile(tf.host, false, true);
    }
    IS_NODE_MAP_DIRTY.set(editor, false);

    return true;
  };

  const setHostCleanup = (cleanup: () => void) => {
    hostCleanup = cleanup;
  };

  const attachSubscriptions = ({
    onBeforeDocCommit,
    onCommit,
  }: Readonly<{
    onBeforeDocCommit?: (snapshot: RuntimeSnapshot) => void;
    onCommit?: (
      commit: RuntimeCommit | undefined,
      snapshot: RuntimeSnapshot
    ) => boolean;
  }> = {}) => {
    const unsubscribeCommit = attachBlockFlowCommitListener(
      editor,
      selectorContext,
      (commit, snapshot) => {
        if (!isActive()) return;
        if (onCommit?.(commit, snapshot)) {
          return;
        }
        if (!commit) {
          requestReconcile({ docCommit: true, skipDelta: true });

          return;
        }
        const schemaChanged = commit.changed.hasAny('configuration');
        const rootOrderChanged = commit.changed.has('root-order', publicRoot);

        if (
          !schemaChanged &&
          !rootOrderChanged &&
          !commit.changed.has('document', publicRoot)
        ) {
          IS_NODE_MAP_DIRTY.set(editor, false);

          return;
        }

        const reboundKeys = getCommitReboundNodeKeys(commit);

        if (
          !reboundKeys &&
          !hasPendingReconcile() &&
          tryPureTextCommit(commit, snapshot)
        ) {
          return;
        }

        onBeforeDocCommit?.(snapshot);
        requestReconcile({
          docCommit: true,
          forceKeys:
            reboundKeys && reboundKeys !== 'all' ? reboundKeys : undefined,
          schemaChanged: schemaChanged || reboundKeys === 'all',
        });
      }
    );

    const unsubscribeInvalidations = selectorContext.addInvalidationListener?.(
      (nodeKeys) => {
        if (!isActive()) return;
        requestReconcile({ forceKeys: nodeKeys });
      }
    );

    const unsubscribeViewState = subscribeEditorViewState(editor, (change) => {
      if (!isActive() || change === 'focused') return;
      const isCompositionChange =
        change === 'composing' || change === 'composition';

      if (
        isCompositionChange &&
        deferredBlockingFallback &&
        !editableRuntime?.compositionLease?.held
      ) {
        clearCompositionEndListener();
        settleDeferredCompositionFallback();
        if (!isActive()) return;
      }

      const forceList =
        canUseReactIslands &&
        isCompositionChange &&
        decorationStore?.hasStructuralDecorations()
          ? collectStructuralPortalForceKeys(activeTextPortals, decorationStore)
          : undefined;

      requestReconcile({
        docCommit: true,
        forceKeys: forceList,
        schemaChanged:
          change === 'readOnly' ||
          change === 'authored' ||
          change === 'admission',
        skipDelta: true,
      });
    });

    const unsubscribeStructuralPresence =
      decorationStore?.subscribeStructuralPresence(() => {
        if (!isActive()) return;
        if (hasBlockingStructuralDecorations()) {
          if (deferFallbackAfterComposition(false)) return;
          triggerFallback();

          return;
        }
        if (!canUseReactIslands) return;
        const forceList = collectStructuralPortalForceKeys(
          activeTextPortals,
          decorationStore
        );

        if (forceList.length > 0) {
          requestReconcile({ forceKeys: forceList });
        }
      });

    const unsubscribeMarkDecorations = decorationStore?.subscribe(
      (changedKeys) => {
        if (!isActive()) return;
        if (hasBlockingStructuralDecorations()) {
          if (
            deferFallbackAfterComposition(
              changedKeys.length > 0,
              false,
              changedKeys
            )
          ) {
            return;
          }
          triggerFallback();

          return;
        }
        if (changedKeys.length === 0) return;
        applyBlockFlowMarkDecorations({
          canUseReactIslands,
          changedNodeKeys: changedKeys,
          decorationStore,
          doc,
          editableRuntime,
          editor,
          isActive,
          onLeafNeedsIsland: (leafKey, parentKey) => {
            requestReconcile({
              forceKeys: parentKey ? [parentKey, leafKey] : [leafKey],
            });
          },
          renderersRef,
          resolveLeafSpec: reconciler.resolveLeafSpec,
          runOwned,
          textFlowByNodeKey,
          textLeafRecordsByKey,
          triggerFallback,
        });
      }
    );

    const unsubscribeNodeDecorations =
      decorationStore?.subscribeAllNodeDecorations?.((changedKeys) => {
        if (!isActive()) return;
        runOwned(() => {
          for (const key of changedKeys) {
            const rec = elementRecordsByKey.get(key);

            if (!rec) continue;
            const nextDecs = decorationStore.getNodeDecorationsSnapshot(key);

            if (nextDecs.length > 0) {
              applyNodeDecorationsToElement(rec.dom, nextDecs);
              rec.hasNodeDecorations = true;
            } else if (rec.hasNodeDecorations) {
              clearNodeDecorationsFromElement(rec.dom);
              rec.hasNodeDecorations = false;
            }
          }
        });
      });

    const unsubscribeBlockRedraws = subscribeBlockRedraws?.((changedKeys) => {
      if (!isActive() || changedKeys.length === 0) return;
      requestReconcile({ forceKeys: changedKeys });
    });

    const unsubscribeRenderedAttributes = subscribeNodeRenderedAttributes?.(
      (changedKeys) => {
        if (!isActive() || !getNodeRenderedAttributes) return;
        runOwned(() => {
          for (const key of changedKeys) {
            const rec = elementRecordsByKey.get(key);

            if (!rec) continue;
            rec.appliedRenderedAttrs = syncElementRenderedAttributes(
              rec.dom,
              rec.spec,
              rec.appliedRenderedAttrs,
              getNodeRenderedAttributes(key)
            );
          }
        });
      }
    );

    return () => {
      disposed = true;
      deferredBlockingFallback = false;
      deferredReconcileDuringComposition = false;
      clearCompositionEndListener();
      unsubscribeCommit();
      unsubscribeInvalidations?.();
      unsubscribeViewState();
      unsubscribeStructuralPresence?.();
      unsubscribeMarkDecorations?.();
      unsubscribeNodeDecorations?.();
      unsubscribeBlockRedraws?.();
      unsubscribeRenderedAttributes?.();
      hostCleanup?.();
      clearRecordMaps();
    };
  };

  const needsIslandSync = (
    rootIslandsChanged: boolean,
    nestedChanged: boolean
  ): boolean => {
    if (rootIslandsChanged || nestedChanged) return true;
    for (const rec of islandRecordsByKey.values()) {
      if (!rec.dom) return true;
    }

    return false;
  };

  const refreshDetachedIslands = (
    mountedEntries?: ReadonlyMap<
      NodeKey,
      { measured: boolean; rowEl: HTMLDivElement | null }
    > | null
  ): Readonly<{
    rootIslandDomChanged: boolean;
    touchedNestedParents: Set<NativeElementRecord> | null;
  }> | null => {
    if (islandRecordsByKey.size === 0) return null;

    let touchedNestedParents: Set<NativeElementRecord> | null = null;
    let rootIslandDomChanged = false;

    for (const rec of islandRecordsByKey.values()) {
      const entry = !rec.parentElement
        ? mountedEntries?.get(rec.nodeKey)
        : undefined;
      const container = rec.parentElement
        ? rec.parentElement.contentHost
        : (entry?.rowEl ?? rootEl);

      if (rec.dom && rec.dom.parentNode !== container) {
        rec.dom = findDirectRootChildForNodeKey(editor, container, rec.nodeKey);
        if (rec.parentElement) {
          touchedNestedParents ??= new Set<NativeElementRecord>();
          touchedNestedParents.add(rec.parentElement);
        } else {
          rootIslandDomChanged = true;
          if (entry) entry.measured = false;
        }
      }
    }

    return touchedNestedParents || rootIslandDomChanged
      ? { rootIslandDomChanged, touchedNestedParents }
      : null;
  };

  const alignRefreshedIslands = (
    refreshed: Readonly<{
      rootIslandDomChanged: boolean;
      touchedNestedParents: ReadonlySet<NativeElementRecord> | null;
    }> | null,
    topRecords?: readonly NativeChildRecord[]
  ) => {
    if (!refreshed) return;
    runOwned(() => {
      if (refreshed.touchedNestedParents) {
        for (const parent of refreshed.touchedNestedParents) {
          if (elementRecordsByKey.get(parent.nodeKey) === parent) {
            alignBlockFlowChildNodes(
              parent.contentHost,
              parent.children,
              0,
              0,
              null
            );
          }
        }
      }
      if (refreshed.rootIslandDomChanged && topRecords) {
        alignBlockFlowChildNodes(
          rootEl,
          topRecords,
          0,
          0,
          getTailAnchor(rootEl as HTMLDivElement)
        );
      }
    });
  };

  const getParentElement = (key: NodeKey): NativeElementRecord | null =>
    elementRecordsByKey.get(key)?.parentElement ??
    textLeafRecordsByKey.get(key)?.parentElement ??
    islandRecordsByKey.get(key)?.parentElement ??
    textFlowByNodeKey.get(key)?.parentElement ??
    null;

  return {
    alignRefreshedIslands,
    attachSubscriptions,
    binder,
    consumePendingReconcile,
    deferFallbackAfterComposition,
    elementRecordsByKey,
    finishCommit,
    getParentElement,
    hasActiveNestedIslands: () => activeNestedIslands.length > 0,
    hasActiveTextPortals: () => activeTextPortals.length > 0,
    hasBlockingStructuralDecorations,
    hasPendingReconcile,
    isActive,
    islandRecordsByKey,
    needsIslandSync,
    publicRoot,
    reconciler,
    refreshDetachedIslands,
    requestReconcile,
    runOwned,
    setHostCleanup,
    syncNestedIslands,
    syncTextPortals,
    textFlowByNodeKey,
    textLeafRecordsByKey,
    triggerFallback,
    tryPureTextCommit,
  };
};
