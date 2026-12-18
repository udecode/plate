import React, { useContext } from 'react';
import { createPortal } from 'react-dom';

import type { Descendant, EditorCommit, NodeKey, Path } from '../..';
import { DocumentIndex } from '../../core/change/document-index';
import { lazyRootOf } from '../../core/change/lazy-root';
import { getCommitReboundNodeKeys } from '../../core/commit';
import { getReadProjection } from '../../core/owner-store';
import { readSnapshotRootNodeKeys } from '../../core/snapshot-index';
import {
  clearDOMNodeMapDirty,
  IS_NODE_MAP_DIRTY,
  markDOMSyncMutationTarget,
} from '../../dom/internal';
import { useDecorationManager } from '../decoration-context';
import type { VirtualizedFlowItemRole } from '../editable/aria-roles';
import {
  EditableDOMRuntimeContext,
  useClaimEditableDOMInsertionCommit,
} from '../hooks/use-claim-editable-dom-commit';
import { useEditorContext } from '../hooks/use-editor-context';
import { useRequiredEditorSelectorContext } from '../hooks/use-editor-selector';
import { useIsomorphicLayoutEffect } from '../hooks/use-isomorphic-layout-effect';
import { getDOMTextRenderRevision } from '../hooks/use-plite-node-ref';
import type { EditableViewportPlan } from '../viewport-plan';
import { BlockWidgetHost } from './decoration-widget-host';
import {
  alignBlockFlowChildNodes,
  getTailAnchor,
  type NativeChildRecord,
} from './editable-block-flow-dom';
import {
  createBlockFlowHostController,
  expandBlockFlowForceKeys,
} from './editable-block-flow-host';
import {
  collectIslandKeys,
  createReactIslandRecord,
  mountInitialNativeRunsAroundIslands,
  type NativeTextPortalEntry,
  type NestedIslandPortalEntry,
  type RootBlockWidgetPortal,
  type RootBlockWidgetsMap,
  syncRootBlockWidgetContainers,
} from './editable-block-flow-islands';
import {
  canAttemptNativeBlockFlow,
  type EditorDOMSpec,
} from './editable-block-flow-spec';
import {
  alignOrderedRootChildren,
  alignResolvedNestedParents,
  buildOrderedRootElements,
  createBlockFlowSpacerPool,
  type MountedTopLevelEntry,
  populateWindowedEntriesFromFlat,
  pruneBlockFlowIslandsBeforeCommit,
  reconcileWindowedTopLevel,
  resolveBlockFlowIslandsAfterCommit,
  type RootIslandEntry,
  sameRootIslandEntries,
  unwrapWindowedEntriesToFlat,
} from './editable-block-flow-viewport';
import { EditableDOMCommitFence } from './editable-dom-commit-fence';

export { canAttemptNativeBlockFlow, type EditorDOMSpec };

type BlockFlowHostBridge = Readonly<{
  reconcile: () => void;
  reconcileFresh: () => void;
  reconcilePlaceholder: () => void;
  syncIslands: () => void;
  syncViewport: () => void;
  syncWidgets: (widgets: RootBlockWidgetsMap | undefined) => void;
}>;

const EMPTY_FOLDED_KEYS: ReadonlySet<NodeKey> = new Set();

export const EditableBlockFlow = ({
  domSpec,
  editableRootRef,
  foldedContinuationKeys = EMPTY_FOLDED_KEYS,
  itemRole = null,
  onFallbackToReact,
  placeholderActive = false,
  registerRootChange,
  renderElement,
  renderLeaf,
  renderReactBlock,
  renderText,
  rootBlockWidgets,
  viewportPlan = null,
}: Readonly<{
  domSpec?: EditorDOMSpec<any>;
  editableRootRef: React.RefObject<HTMLDivElement | null>;
  foldedContinuationKeys?: ReadonlySet<NodeKey>;
  itemRole?: VirtualizedFlowItemRole | null;
  onFallbackToReact: () => void;
  placeholderActive?: boolean;
  registerRootChange: (
    handler: ((node: HTMLDivElement | null) => void) | null
  ) => void;
  renderElement?: unknown;
  renderLeaf?: unknown;
  renderReactBlock?: (nodeKey: NodeKey) => React.ReactNode;
  renderText?: unknown;
  rootBlockWidgets?: RootBlockWidgetsMap;
  viewportPlan?: EditableViewportPlan | null;
}>) => {
  const editor = useEditorContext();
  const editableRuntime = useContext(EditableDOMRuntimeContext);
  const decorationStore = useDecorationManager();
  const selectorContext = useRequiredEditorSelectorContext();

  const [commitTick, setCommitTick] = React.useState(0);
  const [rootIslands, setRootIslands] = React.useState<
    readonly RootIslandEntry[]
  >([]);
  const [nestedIslands, setNestedIslands] = React.useState<
    NestedIslandPortalEntry[]
  >([]);
  const [islandSyncTick, setIslandSyncTick] = React.useState(0);
  const [textPortals, setTextPortals] = React.useState<NativeTextPortalEntry[]>(
    []
  );
  const [widgetPortals, setWidgetPortals] = React.useState<
    RootBlockWidgetPortal[]
  >([]);
  const hasIslands =
    rootIslands.length > 0 ||
    nestedIslands.length > 0 ||
    textPortals.length > 0 ||
    widgetPortals.length > 0;
  const [everHadIslands, setEverHadIslands] = React.useState(false);

  useClaimEditableDOMInsertionCommit(hasIslands || everHadIslands);
  useIsomorphicLayoutEffect(() => {
    if (hasIslands && !everHadIslands) setEverHadIslands(true);
  }, [everHadIslands, hasIslands]);

  const renderersRef = React.useRef({
    domSpec,
    onFallbackToReact,
    renderElement,
    renderLeaf,
    renderReactBlock,
    renderText,
  });
  const viewportPlanRef = React.useRef(viewportPlan);
  const foldedKeysRef = React.useRef(foldedContinuationKeys);
  const itemRoleRef = React.useRef<VirtualizedFlowItemRole | null>(itemRole);
  const placeholderActiveRef = React.useRef(placeholderActive);
  const hostBridgeRef = React.useRef<BlockFlowHostBridge | null>(null);
  const rootBlockWidgetsRef = React.useRef(rootBlockWidgets);
  const lastSyncedCommitTickRef = React.useRef(0);
  const lastSyncedIslandTickRef = React.useRef(0);

  useIsomorphicLayoutEffect(() => {
    let activeRoot: HTMLDivElement | null = null;
    let activeCleanup: (() => void) | null = null;

    const detach = () => {
      const cleanup = activeCleanup;

      activeCleanup = null;
      activeRoot = null;
      hostBridgeRef.current = null;
      cleanup?.();
    };

    const mountOnRoot = (rootEl: HTMLDivElement | null) => {
      if (!rootEl || rootEl === activeRoot) return;
      detach();
      activeRoot = rootEl;

      const doc = rootEl.ownerDocument;
      const canUseReactIslands = Boolean(renderersRef.current.renderReactBlock);
      const host = createBlockFlowHostController({
        canUseReactIslands,
        decorationStore,
        doc,
        editableRuntime,
        editor,
        onFallbackToReact: () => renderersRef.current.onFallbackToReact(),
        onNestedIslandsChange: setNestedIslands,
        onScheduleReactReconcile: () => setCommitTick((n) => n + 1),
        onTextPortalsChange: setTextPortals,
        renderersRef,
        rootEl,
        selectorContext,
      });
      const { elementRecordsByKey, islandRecordsByKey, reconciler } = host;
      const spacerPool = createBlockFlowSpacerPool(
        doc,
        rootEl,
        () => editableRuntime?.domCoverage ?? null
      );

      let topRecords: NativeChildRecord[] = [];
      const mountedEntries = new Map<NodeKey, MountedTopLevelEntry>();
      let orderedEntries: MountedTopLevelEntry[] = [];
      let activeSpacerEls: HTMLDivElement[] = [];
      let isWindowedOrWrapped =
        viewportPlanRef.current !== null || itemRoleRef.current !== null;
      let lastDocIndex: DocumentIndex | null = null;
      let lastChildren: readonly Descendant[] | null = null;
      let activeRootIslands: readonly RootIslandEntry[] = [];
      let pendingInitialMount = false;
      let lastImperativeOutcome: Readonly<{
        handledWithoutReact: boolean;
        version: number;
      }> | null = null;
      let unregisterImperativeCommit: (() => void) | null = null;

      const widgetContainers = new Map<string, HTMLDivElement>();
      const clearWidgetContainers = (): boolean => {
        if (widgetContainers.size === 0) return false;
        for (const container of widgetContainers.values()) {
          if (container.parentNode === rootEl) {
            markDOMSyncMutationTarget(rootEl, 'childList');
            container.remove();
          }
        }
        widgetContainers.clear();
        setWidgetPortals([]);

        return true;
      };

      const getTopLevelTargetDom = (key: NodeKey): HTMLElement | null => {
        if (isWindowedOrWrapped) {
          const entry = mountedEntries.get(key);

          return entry ? (entry.rowEl ?? entry.rec.dom) : null;
        }

        return (
          elementRecordsByKey.get(key)?.dom ??
          islandRecordsByKey.get(key)?.dom ??
          null
        );
      };

      const syncRootBlockWidgets = (
        widgetsByTargetKey: RootBlockWidgetsMap | undefined
      ): boolean => {
        if (!host.isActive()) return false;
        if (!widgetsByTargetKey || widgetsByTargetKey.size === 0) {
          return clearWidgetContainers();
        }
        setWidgetPortals(
          syncRootBlockWidgetContainers({
            doc,
            elementRecordsByKey,
            getTargetDom: getTopLevelTargetDom,
            islandRecordsByKey,
            rootEl,
            widgetContainers,
            widgetsByTargetKey,
          })
        );

        return true;
      };

      const updateRootIslands = (next: readonly RootIslandEntry[]): boolean => {
        if (sameRootIslandEntries(activeRootIslands, next)) return false;
        activeRootIslands = next;
        setRootIslands(next);

        return true;
      };

      const convertFlatToWindowed = () => {
        orderedEntries = populateWindowedEntriesFromFlat(
          mountedEntries,
          topRecords
        );
        topRecords = [];
        lastDocIndex = null;
        lastChildren = null;
        isWindowedOrWrapped = true;
      };

      const convertWindowedToFlat = () => {
        spacerPool.clear();
        activeSpacerEls = [];
        topRecords = unwrapWindowedEntriesToFlat(rootEl, orderedEntries);
        mountedEntries.clear();
        orderedEntries = [];
        lastDocIndex = null;
        lastChildren = null;
        isWindowedOrWrapped = false;
      };

      const scheduleIslandSync = () => {
        editableRuntime?.setPendingIslandSync(true);
        IS_NODE_MAP_DIRTY.set(editor, true);
        setIslandSyncTick((n) => n + 1);
      };

      host.setHostCleanup(() => {
        editableRuntime?.setPendingIslandSync(false);
        unregisterImperativeCommit?.();
        unregisterImperativeCommit = null;
        lastDocIndex = null;
        lastChildren = null;
        lastImperativeOutcome = null;
        host.runOwned(() => {
          pendingInitialMount = false;
          clearWidgetContainers();
          spacerPool.clear();
          activeSpacerEls = [];
          for (const rec of topRecords) {
            reconciler.unbindSubtree(rec);
            if (rec.kind !== 'react-island' && rec.dom.parentNode === rootEl) {
              markDOMSyncMutationTarget(rootEl, 'childList');
              rec.dom.remove();
            }
          }
          topRecords = [];
          for (const entry of mountedEntries.values()) {
            reconciler.unbindSubtree(entry.rec);
            const target =
              entry.rowEl ??
              (entry.rec.kind !== 'react-island' ? entry.rec.dom : null);

            if (target && target.parentNode === rootEl) {
              markDOMSyncMutationTarget(rootEl, 'childList');
              target.remove();
            }
          }
          mountedEntries.clear();
          orderedEntries = [];
          if (activeRootIslands.length > 0) {
            activeRootIslands = [];
            setRootIslands([]);
          }
        });
      });

      const runWindowedReconcile = (
        forceCheckSchema = false,
        forceKeys: ReadonlySet<NodeKey> | null = null,
        forceSelectionExport = false
      ): Readonly<{ handledWithoutReact: boolean }> => {
        const plan = viewportPlanRef.current;
        const refreshedIslands = host.refreshDetachedIslands(mountedEntries);
        const result = reconcileWindowedTopLevel({
          activeItemRole: itemRoleRef.current,
          canUseReactIslands,
          doc,
          editableRuntime,
          editor,
          folded: foldedKeysRef.current,
          forceCheckSchema,
          forceKeys,
          forcePlaceholderZero: placeholderActiveRef.current,
          getParentElement: host.getParentElement,
          islandRecordsByKey,
          mountedEntries,
          plan,
          reconciler,
          rootEl,
          runOwned: host.runOwned,
          spacerPool,
        });

        if (!result.ok) {
          host.triggerFallback();

          return { handledWithoutReact: false };
        }

        ({ activeSpacerEls, nextOrdered: orderedEntries } = result);

        if (plan?.measureElement && result.enteredForMeasure.length > 0) {
          for (const el of result.enteredForMeasure) {
            plan.measureElement(el);
          }
        }

        const rootIslandsChanged = updateRootIslands(result.nextRootIslands);
        const nestedChanged = host.syncNestedIslands();
        const textPortalsChanged = host.syncTextPortals();

        host.alignRefreshedIslands(refreshedIslands);
        if (host.needsIslandSync(rootIslandsChanged, nestedChanged)) {
          scheduleIslandSync();

          return { handledWithoutReact: false };
        }

        const widgetsChanged = host.runOwned(() =>
          syncRootBlockWidgets(rootBlockWidgetsRef.current)
        );

        host.finishCommit(true, forceSelectionExport);

        return {
          handledWithoutReact:
            !rootIslandsChanged &&
            !nestedChanged &&
            !textPortalsChanged &&
            !widgetsChanged &&
            !result.islandMutated &&
            activeRootIslands.length === 0 &&
            !host.hasActiveNestedIslands() &&
            !host.hasActiveTextPortals(),
        };
      };

      const reconcileFromCurrentSnapshot = (
        forceSchema = false,
        forceSelectionExport = false,
        extraForceKeys: ReadonlySet<NodeKey> | null = null
      ): Readonly<{ handledWithoutReact: boolean }> => {
        if (!host.isActive()) return { handledWithoutReact: false };
        if (host.hasBlockingStructuralDecorations()) {
          if (host.deferFallbackAfterComposition(true, forceSchema)) {
            return { handledWithoutReact: false };
          }
          host.triggerFallback();
          return { handledWithoutReact: false };
        }
        const pending = host.consumePendingReconcile();
        const schemaChanged = forceSchema || pending.schemaChanged;
        const mergedForceKeys =
          extraForceKeys && pending.forceKeys
            ? new Set<NodeKey>([...pending.forceKeys, ...extraForceKeys])
            : (extraForceKeys ?? pending.forceKeys);
        const wantsWindowedOrWrapped =
          viewportPlanRef.current !== null || itemRoleRef.current !== null;

        if (wantsWindowedOrWrapped) {
          if (!isWindowedOrWrapped) host.runOwned(convertFlatToWindowed);
          return runWindowedReconcile(
            schemaChanged,
            mergedForceKeys,
            forceSelectionExport
          );
        }
        if (isWindowedOrWrapped) host.runOwned(convertWindowedToFlat);

        const { isProjected, snapshot } = editor.read((state) => ({
          isProjected: Boolean(getReadProjection(editor)),
          snapshot: state.runtime.snapshot(),
        }));
        const nextDocIndex = lazyRootOf(snapshot, 'children') ?? null;

        if (
          lastDocIndex === null &&
          lastChildren !== null &&
          lastChildren.length === topRecords.length
        ) {
          lastDocIndex = DocumentIndex.fromLazyValue(lastChildren);
          lastChildren = null;
        }
        const expandedForceKeys = expandBlockFlowForceKeys(
          snapshot.index,
          mergedForceKeys,
          host.getParentElement
        );
        const forcePlaceholderZero = placeholderActiveRef.current;
        const refreshedIslands = host.refreshDetachedIslands();

        reconciler.resetNeedsSelectionExport();
        const tailAnchor = getTailAnchor(rootEl);
        let updated: NativeChildRecord[] | null = null;
        let usedDelta = false;
        let deltaIslandMutated = false;
        let deltaSawIsland = false;
        const deltaResult =
          forcePlaceholderZero || pending.skipDelta
            ? null
            : host.runOwned(() =>
                reconciler.tryReconcileRootByDelta({
                  forceCheckSchema: schemaChanged,
                  forceKeys: expandedForceKeys,
                  isProjected,
                  nextDocIndex,
                  prevDocIndex: lastDocIndex,
                  prevRecords: topRecords,
                  rootEl,
                  snapshotIndex: snapshot.index,
                  tailAnchor,
                })
              );

        if (deltaResult) {
          if (deltaResult.kind === 'fallback') {
            host.triggerFallback();
            return { handledWithoutReact: false };
          }
          usedDelta = true;
          updated = deltaResult.nextRecords;
          deltaIslandMutated = deltaResult.islandMutated;
          deltaSawIsland = deltaResult.sawIsland;
        } else {
          const nextRootKeys = readSnapshotRootNodeKeys(snapshot.index);

          updated = host.runOwned(() =>
            reconciler.reconcileChildren(
              rootEl,
              topRecords,
              snapshot.children,
              [],
              null,
              snapshot.index,
              nextRootKeys,
              tailAnchor,
              schemaChanged,
              expandedForceKeys,
              forcePlaceholderZero
            )
          );
        }

        if (!updated) {
          host.triggerFallback();

          return { handledWithoutReact: false };
        }
        const hasHeldComposition = Boolean(
          editableRuntime?.compositionLease?.held ||
          editableRuntime?.state.isComposing
        );
        topRecords = updated;
        lastDocIndex = hasHeldComposition ? null : nextDocIndex;
        lastChildren =
          hasHeldComposition || nextDocIndex ? null : snapshot.children;

        host.alignRefreshedIslands(refreshedIslands, topRecords);

        const needIslandCheck =
          !usedDelta ||
          activeRootIslands.length > 0 ||
          deltaSawIsland ||
          host.hasActiveNestedIslands() ||
          islandRecordsByKey.size > 0;
        let rootIslandsChanged = false;
        let nestedChanged = false;

        if (needIslandCheck) {
          const nextEntries = collectIslandKeys(topRecords).map((nodeKey) => ({
            host: null,
            nodeKey,
          }));

          rootIslandsChanged = updateRootIslands(nextEntries);
          nestedChanged = host.syncNestedIslands();
          if (host.needsIslandSync(rootIslandsChanged, nestedChanged)) {
            scheduleIslandSync();
            host.syncTextPortals();

            return { handledWithoutReact: false };
          }
        }
        const textPortalsChanged = host.syncTextPortals();
        const widgetsChanged = host.runOwned(() =>
          syncRootBlockWidgets(rootBlockWidgetsRef.current)
        );

        host.finishCommit(true, forceSelectionExport);

        return {
          handledWithoutReact:
            !rootIslandsChanged &&
            !nestedChanged &&
            !textPortalsChanged &&
            !widgetsChanged &&
            !deltaIslandMutated &&
            activeRootIslands.length === 0 &&
            !host.hasActiveNestedIslands() &&
            !host.hasActiveTextPortals(),
        };
      };

      const syncIslandsAfterCommit = () => {
        if (!host.isActive()) return;
        const plan = viewportPlanRef.current;
        const resolved = resolveBlockFlowIslandsAfterCommit({
          editor,
          isWindowedOrWrapped,
          islandRecordsByKey,
          mountedEntries,
          plan,
          rootEl,
        });

        if (!resolved.ok) {
          host.triggerFallback();

          return;
        }

        host.runOwned(() => {
          alignResolvedNestedParents(resolved.touchedNestedParents);

          if (isWindowedOrWrapped) {
            const orderedDOM = buildOrderedRootElements(
              plan,
              orderedEntries,
              activeSpacerEls,
              rootEl
            );

            alignOrderedRootChildren(
              doc,
              rootEl,
              orderedDOM,
              getTailAnchor(rootEl)
            );
          } else if (pendingInitialMount) {
            pendingInitialMount = false;
            mountInitialNativeRunsAroundIslands(
              doc,
              rootEl,
              topRecords,
              getTailAnchor(rootEl)
            );
          } else {
            alignBlockFlowChildNodes(
              rootEl,
              topRecords,
              0,
              0,
              getTailAnchor(rootEl)
            );
          }
          syncRootBlockWidgets(rootBlockWidgetsRef.current);
        });

        if (plan?.measureElement && resolved.newlyMeasuredIslands.length > 0) {
          for (const el of resolved.newlyMeasuredIslands) {
            plan.measureElement(el);
          }
        }

        editableRuntime?.setPendingIslandSync(false);
        host.finishCommit();
      };

      hostBridgeRef.current = {
        reconcile: () => reconcileFromCurrentSnapshot(false),
        reconcileFresh: () => reconcileFromCurrentSnapshot(true),
        reconcilePlaceholder: () => {
          const firstKey = editor.read((state) => state.key([0]));

          reconcileFromCurrentSnapshot(
            false,
            false,
            firstKey ? new Set([firstKey]) : null
          );
        },
        syncIslands: syncIslandsAfterCommit,
        syncViewport: () => {
          if (host.isActive()) reconcileFromCurrentSnapshot(false);
        },
        syncWidgets: (widgets) => {
          host.runOwned(() => syncRootBlockWidgets(widgets));
        },
      };

      if (isWindowedOrWrapped) {
        runWindowedReconcile(false, null, false);
      } else {
        const initialSnapshot = editor.read((state) =>
          state.runtime.snapshot()
        );
        const initialDocIndex = lazyRootOf(initialSnapshot, 'children') ?? null;
        const initialChildren = initialDocIndex
          ? null
          : initialSnapshot.children;
        const initialCount = initialDocIndex
          ? initialDocIndex.size
          : (initialChildren?.length ?? 0);
        const initialRootKeys = readSnapshotRootNodeKeys(initialSnapshot.index);
        const initialBuilt: NativeChildRecord[] = [];
        const initialIslandKeys: NodeKey[] = [];
        const forcePlaceholderZero = placeholderActiveRef.current;
        let mountOk = true;
        const runInitialBuild = () => {
          reconciler.setInBatchedInitialMount(true);
          try {
            for (let i = 0; i < initialCount; i += 1) {
              const child = (
                initialDocIndex
                  ? initialDocIndex.child(i)
                  : initialChildren?.[i]
              ) as Descendant;
              const childPath = [i] as Path;
              const childKey = initialRootKeys
                ? initialRootKeys[i]
                : initialSnapshot.index.keyAt(childPath);

              if (!childKey) {
                mountOk = false;
                break;
              }

              const rec =
                forcePlaceholderZero && i === 0
                  ? null
                  : reconciler.buildRecord(
                      child,
                      childKey,
                      childPath,
                      i === initialCount - 1,
                      initialCount === 1,
                      null,
                      initialSnapshot.index
                    );

              if (!rec) {
                if (!canUseReactIslands) {
                  mountOk = false;
                  break;
                }
                initialBuilt.push(
                  createReactIslandRecord(
                    islandRecordsByKey,
                    child,
                    childKey,
                    i === initialCount - 1,
                    initialCount === 1,
                    getDOMTextRenderRevision(editor, [childKey]),
                    null
                  )
                );
                initialIslandKeys.push(childKey);
                continue;
              }
              initialBuilt.push(rec);
            }
          } finally {
            reconciler.setInBatchedInitialMount(false);
          }
        };

        host.runOwned(runInitialBuild);

        if (!mountOk) {
          for (const rec of initialBuilt) reconciler.unbindSubtree(rec);
          activeRoot = null;
          host.triggerFallback();

          return;
        }

        topRecords = initialBuilt;
        lastDocIndex = initialDocIndex;
        lastChildren = initialDocIndex ? null : initialChildren;
        const initialNestedChanged = host.syncNestedIslands();

        if (initialIslandKeys.length > 0) {
          pendingInitialMount = true;
          updateRootIslands(
            initialIslandKeys.map((nodeKey) => ({ host: null, nodeKey }))
          );
          scheduleIslandSync();
          host.syncTextPortals();
        } else {
          const fragment = doc.createDocumentFragment();

          for (const rec of initialBuilt) {
            if (rec.dom) fragment.appendChild(rec.dom);
          }
          host.runOwned(() => {
            markDOMSyncMutationTarget(rootEl, 'childList');
            const initialTailAnchor = getTailAnchor(rootEl);

            if (initialTailAnchor) initialTailAnchor.before(fragment);
            else rootEl.append(fragment);
            syncRootBlockWidgets(rootBlockWidgetsRef.current);
          });
          host.syncTextPortals();
          if (initialNestedChanged) {
            scheduleIslandSync();
          } else {
            host.finishCommit(false);
          }
        }
      }

      const tryCommitImperatively = (commit: EditorCommit): boolean => {
        if (
          !lastImperativeOutcome ||
          lastImperativeOutcome.version !== commit.version
        ) {
          return false;
        }
        const { handledWithoutReact } = lastImperativeOutcome;

        lastImperativeOutcome = null;

        return handledWithoutReact;
      };

      unregisterImperativeCommit =
        editableRuntime?.registerImperativeRootCommitHandler(
          tryCommitImperatively
        ) ?? null;

      activeCleanup = host.attachSubscriptions({
        onBeforeDocCommit: (snapshot) => {
          const { prunedRootIslands, removedNested } =
            pruneBlockFlowIslandsBeforeCommit({
              activeRootIslands,
              hasActiveNestedIslands: host.hasActiveNestedIslands(),
              islandRecordsByKey,
              snapshot,
            });

          if (prunedRootIslands) {
            activeRootIslands = prunedRootIslands;
            setRootIslands(prunedRootIslands);
          }
          if (removedNested) {
            host.syncNestedIslands();
          }
        },
        onCommit: (commit, snapshot) => {
          lastImperativeOutcome = null;
          if (!commit) return false;
          const schemaChanged = commit.changed.hasAny('configuration');
          const rootOrderChanged = commit.changed.has(
            'root-order',
            host.publicRoot
          );
          const docChanged = commit.changed.has('document', host.publicRoot);

          if (schemaChanged || commit.changed.hasAny('state')) {
            return false;
          }

          if (!rootOrderChanged && !docChanged) {
            clearDOMNodeMapDirty(editor);

            return true;
          }

          if (pendingInitialMount || host.hasPendingReconcile()) {
            return false;
          }

          const hasAnyIslandsOrPortals =
            activeRootIslands.length > 0 ||
            host.hasActiveNestedIslands() ||
            host.hasActiveTextPortals();

          const reboundKeys = getCommitReboundNodeKeys(commit);

          if (
            !reboundKeys &&
            !rootOrderChanged &&
            host.tryPureTextCommit(commit, snapshot)
          ) {
            lastDocIndex = lazyRootOf(snapshot, 'children') ?? null;
            lastChildren = lastDocIndex ? null : snapshot.children;
            lastImperativeOutcome = {
              handledWithoutReact: !hasAnyIslandsOrPortals,
              version: commit.version,
            };

            return true;
          }

          if (
            !isWindowedOrWrapped &&
            editableRuntime &&
            !hasAnyIslandsOrPortals
          ) {
            editableRuntime.prepareImperativeRootCommit();
            let handledWithoutReact = false;

            try {
              ({ handledWithoutReact } = reconcileFromCurrentSnapshot(
                reboundKeys === 'all',
                commit.selectionChanged,
                reboundKeys && reboundKeys !== 'all' ? reboundKeys : null
              ));
            } finally {
              editableRuntime.completeImperativeRootCommit(handledWithoutReact);
            }

            if (handledWithoutReact) {
              lastImperativeOutcome = {
                handledWithoutReact: true,
                version: commit.version,
              };
            }

            return true;
          }

          return false;
        },
      });
    };

    registerRootChange(mountOnRoot);
    if (editableRootRef.current) mountOnRoot(editableRootRef.current);

    return () => {
      registerRootChange(null);
      detach();
    };
  }, [
    decorationStore,
    editableRootRef,
    editableRuntime,
    editor,
    registerRootChange,
    selectorContext,
  ]);

  useIsomorphicLayoutEffect(() => {
    const bridge = hostBridgeRef.current;
    const prev = renderersRef.current;
    const rendererChanged =
      prev.domSpec !== domSpec ||
      prev.renderElement !== renderElement ||
      prev.renderLeaf !== renderLeaf ||
      prev.renderText !== renderText;

    renderersRef.current = {
      domSpec,
      onFallbackToReact,
      renderElement,
      renderLeaf,
      renderReactBlock,
      renderText,
    };
    if (rendererChanged) bridge?.reconcileFresh();
    const prevPlaceholderActive = placeholderActiveRef.current;

    placeholderActiveRef.current = placeholderActive;
    if (placeholderActive && !prevPlaceholderActive) {
      bridge?.reconcilePlaceholder();
    }
    if (rootBlockWidgetsRef.current !== rootBlockWidgets) {
      rootBlockWidgetsRef.current = rootBlockWidgets;
      bridge?.syncWidgets(rootBlockWidgets);
    }
    if (
      viewportPlanRef.current !== viewportPlan ||
      foldedKeysRef.current !== foldedContinuationKeys ||
      itemRoleRef.current !== itemRole
    ) {
      viewportPlanRef.current = viewportPlan;
      foldedKeysRef.current = foldedContinuationKeys;
      itemRoleRef.current = itemRole;
      bridge?.syncViewport();
    }
    if (commitTick !== lastSyncedCommitTickRef.current) {
      lastSyncedCommitTickRef.current = commitTick;
      if (commitTick > 0) bridge?.reconcile();
    }
    if (islandSyncTick !== lastSyncedIslandTickRef.current) {
      lastSyncedIslandTickRef.current = islandSyncTick;
      if (islandSyncTick > 0) bridge?.syncIslands();
    }
  });

  if (
    !rootIslands.length &&
    !nestedIslands.length &&
    !textPortals.length &&
    !widgetPortals.length
  ) {
    return null;
  }

  const portals = (
    <>
      {renderReactBlock &&
        rootIslands.map(({ host: rowHost, nodeKey }) =>
          rowHost
            ? createPortal(renderReactBlock(nodeKey), rowHost, `ri:${nodeKey}`)
            : renderReactBlock(nodeKey)
        )}
      {renderReactBlock &&
        nestedIslands.map(({ container, nodeKey }) =>
          createPortal(renderReactBlock(nodeKey), container, `ni:${nodeKey}`)
        )}
      {renderReactBlock &&
        textPortals.map(({ childKeys, container, elementKey }) =>
          createPortal(
            childKeys.map(renderReactBlock),
            container,
            `tp:${elementKey}`
          )
        )}
      {widgetPortals.map(({ container, widget }) =>
        createPortal(
          <BlockWidgetHost key={`bw:${widget.identity}`} widget={widget} />,
          container
        )
      )}
    </>
  );

  return editableRuntime ? (
    <EditableDOMCommitFence runtime={editableRuntime} skipRootImperativeCommit>
      {portals}
    </EditableDOMCommitFence>
  ) : (
    portals
  );
};
