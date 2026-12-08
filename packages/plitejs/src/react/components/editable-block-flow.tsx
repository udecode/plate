import React, { useContext } from 'react';
import { createPortal } from 'react-dom';

import type { Descendant, EditorCommit, NodeKey, Path } from '../..';
import type { DocumentIndex } from '../../core/change/document-index';
import { lazyRootOf } from '../../core/change/lazy-root';
import { getReadProjection } from '../../core/owner-store';
import { readSnapshotRootNodeKeys } from '../../core/snapshot-index';
import {
  IS_NODE_MAP_DIRTY,
  markDOMSyncMutationTarget,
} from '../../dom/internal';
import { useDecorationManager } from '../decoration-context';
import { EditableDOMRuntimeContext } from '../hooks/use-claim-editable-dom-commit';
import { useEditorContext } from '../hooks/use-editor-context';
import { useRequiredEditorSelectorContext } from '../hooks/use-editor-selector';
import { useIsomorphicLayoutEffect } from '../hooks/use-isomorphic-layout-effect';
import {
  findDirectRootChildForNodeKey,
  getDOMTextRenderRevision,
} from '../hooks/use-plite-node-ref';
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
  type RootBlockWidgetPortal,
  type RootBlockWidgetsMap,
  sameNodeKeyList,
  syncRootBlockWidgetContainers,
} from './editable-block-flow-islands';
import { isTextDescendant } from './editable-block-flow-probe';

export { canAttemptNativeBlockFlow } from './editable-block-flow-probe';

export const EditableBlockFlow = ({
  editableRootRef,
  onFallbackToReact,
  registerRootChange,
  renderElement,
  renderLeaf,
  renderReactBlock,
  renderText,
  rootBlockWidgets,
}: Readonly<{
  editableRootRef: React.RefObject<HTMLDivElement | null>;
  onFallbackToReact: () => void;
  registerRootChange: (
    handler: ((node: HTMLDivElement | null) => void) | null
  ) => void;
  renderElement?: unknown;
  renderLeaf?: unknown;
  renderReactBlock?: (nodeKey: NodeKey) => React.ReactNode;
  renderText?: unknown;
  rootBlockWidgets?: RootBlockWidgetsMap;
}>) => {
  const editor = useEditorContext();
  const editableRuntime = useContext(EditableDOMRuntimeContext);
  const decorationStore = useDecorationManager();
  const selectorContext = useRequiredEditorSelectorContext();
  const [commitTick, setCommitTick] = React.useState(0);
  const [reactIslandKeys, setReactIslandKeys] = React.useState<
    readonly NodeKey[]
  >([]);
  const [islandSyncTick, setIslandSyncTick] = React.useState(0);
  const [textPortals, setTextPortals] = React.useState<NativeTextPortalEntry[]>(
    []
  );
  const [widgetPortals, setWidgetPortals] = React.useState<
    RootBlockWidgetPortal[]
  >([]);

  const renderersRef = React.useRef({
    onFallbackToReact,
    renderElement,
    renderLeaf,
    renderReactBlock,
    renderText,
  });
  const reconcileRef = React.useRef<(() => void) | null>(null);
  const reconcileFreshRef = React.useRef<(() => void) | null>(null);
  const syncIslandsRef = React.useRef<(() => void) | null>(null);
  const syncWidgetsRef = React.useRef<
    ((widgets: RootBlockWidgetsMap | undefined) => void) | null
  >(null);
  const rootBlockWidgetsRef = React.useRef(rootBlockWidgets);
  const prevRenderersRef = React.useRef({
    renderElement,
    renderLeaf,
    renderText,
  });

  useIsomorphicLayoutEffect(() => {
    const prev = prevRenderersRef.current;
    const rendererChanged =
      prev.renderElement !== renderElement ||
      prev.renderLeaf !== renderLeaf ||
      prev.renderText !== renderText;

    prevRenderersRef.current = {
      renderElement,
      renderLeaf,
      renderText,
    };
    renderersRef.current = {
      onFallbackToReact,
      renderElement,
      renderLeaf,
      renderReactBlock,
      renderText,
    };
    if (rendererChanged) {
      reconcileFreshRef.current?.();
    }
  }, [
    onFallbackToReact,
    renderElement,
    renderLeaf,
    renderReactBlock,
    renderText,
  ]);

  useIsomorphicLayoutEffect(() => {
    rootBlockWidgetsRef.current = rootBlockWidgets;
    syncWidgetsRef.current?.(rootBlockWidgets);
  }, [rootBlockWidgets]);

  useIsomorphicLayoutEffect(() => {
    let activeRoot: HTMLDivElement | null = null;
    let activeCleanup: (() => void) | null = null;

    const detach = () => {
      const cleanup = activeCleanup;

      activeCleanup = null;
      activeRoot = null;
      reconcileRef.current = null;
      reconcileFreshRef.current = null;
      syncIslandsRef.current = null;
      syncWidgetsRef.current = null;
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
        onScheduleReactReconcile: () => setCommitTick((n) => n + 1),
        onTextPortalsChange: setTextPortals,
        renderersRef,
        rootEl,
        selectorContext,
      });
      const { elementRecordsByKey, islandRecordsByKey, reconciler } = host;

      let topRecords: NativeChildRecord[] = [];
      let lastDocIndex: DocumentIndex | null = null;
      let activeIslandKeys: readonly NodeKey[] = [];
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
            islandRecordsByKey,
            rootEl,
            widgetContainers,
            widgetsByTargetKey,
          })
        );

        return true;
      };
      syncWidgetsRef.current = (widgets) => {
        host.runOwned(() => syncRootBlockWidgets(widgets));
      };

      host.setHostCleanup(() => {
        unregisterImperativeCommit?.();
        unregisterImperativeCommit = null;
        lastDocIndex = null;
        lastImperativeOutcome = null;
        host.runOwned(() => {
          pendingInitialMount = false;
          clearWidgetContainers();
          for (const rec of topRecords) {
            reconciler.unbindSubtree(rec);
            if (rec.kind !== 'react-island' && rec.dom.parentNode === rootEl) {
              markDOMSyncMutationTarget(rootEl, 'childList');
              rec.dom.remove();
            }
          }
          topRecords = [];
          if (activeIslandKeys.length > 0) {
            activeIslandKeys = [];
            setReactIslandKeys([]);
          }
        });
      });

      const reconcileFromCurrentSnapshot = (
        forceSchema = false,
        forceSelectionExport = false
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

        if (schemaChanged) {
          host.clearSpecCaches();
        }

        const { isProjected, snapshot } = editor.read((state) => ({
          isProjected: Boolean(getReadProjection(editor)),
          snapshot: state.runtime.snapshot(),
        }));
        const nextDocIndex = lazyRootOf(snapshot, 'children') ?? null;
        const expandedForceKeys = expandBlockFlowForceKeys(
          snapshot.index,
          pending.forceKeys
        );

        reconciler.resetNeedsSelectionExport();
        const tailAnchor = getTailAnchor(rootEl);
        let updated: NativeChildRecord[] | null = null;
        let usedDelta = false;
        let deltaIslandMutated = false;
        let deltaSawIsland = false;

        const deltaResult = host.runOwned(() =>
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
              expandedForceKeys
            )
          );
        }

        if (!updated) {
          host.triggerFallback();

          return { handledWithoutReact: false };
        }
        topRecords = updated;
        lastDocIndex = nextDocIndex;

        const needIslandCheck =
          !usedDelta || activeIslandKeys.length > 0 || deltaSawIsland;
        let islandsChanged = false;

        if (needIslandCheck) {
          const nextIslandKeys = collectIslandKeys(topRecords);

          if (!sameNodeKeyList(activeIslandKeys, nextIslandKeys)) {
            activeIslandKeys = nextIslandKeys;
            islandsChanged = true;
            setReactIslandKeys(nextIslandKeys);
            setIslandSyncTick((n) => n + 1);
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
            !islandsChanged &&
            !textPortalsChanged &&
            !widgetsChanged &&
            !deltaIslandMutated &&
            activeIslandKeys.length === 0 &&
            !host.hasActiveTextPortals(),
        };
      };

      const syncIslandsAfterCommit = () => {
        if (!host.isActive()) return;
        for (const rec of topRecords) {
          if (rec.kind !== 'react-island') continue;
          if (!rec.dom || rec.dom.parentNode !== rootEl) {
            const resolved = findDirectRootChildForNodeKey(
              editor,
              rootEl,
              rec.nodeKey
            );

            if (!resolved) {
              host.triggerFallback();

              return;
            }
            rec.dom = resolved;
          }
        }
        if (pendingInitialMount) {
          pendingInitialMount = false;
          host.runOwned(() => {
            mountInitialNativeRunsAroundIslands(
              doc,
              rootEl,
              topRecords,
              getTailAnchor(rootEl)
            );
            syncRootBlockWidgets(rootBlockWidgetsRef.current);
          });
        } else {
          host.runOwned(() => {
            alignBlockFlowChildNodes(
              rootEl,
              topRecords,
              0,
              0,
              getTailAnchor(rootEl)
            );
            syncRootBlockWidgets(rootBlockWidgetsRef.current);
          });
        }
        host.finishCommit();
      };

      reconcileRef.current = () => reconcileFromCurrentSnapshot(false);
      reconcileFreshRef.current = () => reconcileFromCurrentSnapshot(true);
      syncIslandsRef.current = syncIslandsAfterCommit;

      const initialSnapshot = editor.read((state) => state.runtime.snapshot());
      const initialDocIndex = lazyRootOf(initialSnapshot, 'children') ?? null;
      const initialChildren = initialDocIndex ? null : initialSnapshot.children;
      const initialCount = initialDocIndex
        ? initialDocIndex.size
        : (initialChildren?.length ?? 0);
      const initialRootKeys = readSnapshotRootNodeKeys(initialSnapshot.index);
      const initialBuilt: NativeChildRecord[] = [];
      const initialIslandKeys: NodeKey[] = [];
      let mountOk = true;
      const runInitialBuild = () => {
        reconciler.setInBatchedInitialMount(true);
        try {
          for (let i = 0; i < initialCount; i += 1) {
            const child = (
              initialDocIndex ? initialDocIndex.child(i) : initialChildren?.[i]
            ) as Descendant;
            const childPath = [i] as Path;
            const childKey = initialRootKeys
              ? initialRootKeys[i]
              : initialSnapshot.index.keyAt(childPath);

            if (!childKey) {
              mountOk = false;
              break;
            }

            const rec = reconciler.buildRecord(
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
                  getDOMTextRenderRevision(editor, [childKey])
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
      if (initialIslandKeys.length > 0) {
        pendingInitialMount = true;
        activeIslandKeys = initialIslandKeys;
        setReactIslandKeys(initialIslandKeys);
        setIslandSyncTick((n) => n + 1);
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
        host.finishCommit(false);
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
          if (activeIslandKeys.length === 0) return;
          const nextDocIndex = lazyRootOf(snapshot, 'children') ?? null;
          let pruned: NodeKey[] | null = null;

          for (let idx = 0; idx < activeIslandKeys.length; idx += 1) {
            const key = activeIslandKeys[idx];
            const path = snapshot.index.pathOf(key);
            const rec = islandRecordsByKey.get(key);
            const liveNode =
              path && path.length === 1
                ? (((nextDocIndex
                    ? nextDocIndex.child(path[0])
                    : snapshot.children[path[0]]) as Descendant | undefined) ??
                  null)
                : null;
            const prevType =
              rec && !isTextDescendant(rec.node) ? rec.node.type : undefined;
            const nextType =
              liveNode && !isTextDescendant(liveNode)
                ? liveNode.type
                : undefined;

            if (!liveNode || prevType !== nextType) {
              if (!pruned) pruned = activeIslandKeys.slice(0, idx);
              continue;
            }
            if (pruned) pruned.push(key);
          }
          if (pruned) {
            activeIslandKeys = pruned;
            setReactIslandKeys(pruned);
          }
        },
        onCommit: (commit, snapshot) => {
          lastImperativeOutcome = null;
          if (!commit) {
            return false;
          }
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
            IS_NODE_MAP_DIRTY.set(editor, false);

            return true;
          }

          if (pendingInitialMount || host.hasPendingReconcile()) {
            return false;
          }

          if (!rootOrderChanged && host.tryPureTextCommit(commit, snapshot)) {
            lastDocIndex = lazyRootOf(snapshot, 'children') ?? null;
            lastImperativeOutcome = {
              handledWithoutReact:
                activeIslandKeys.length === 0 && !host.hasActiveTextPortals(),
              version: commit.version,
            };

            return true;
          }

          if (
            editableRuntime &&
            activeIslandKeys.length === 0 &&
            !host.hasActiveTextPortals()
          ) {
            editableRuntime.prepareImperativeRootCommit();
            const { handledWithoutReact } = reconcileFromCurrentSnapshot(
              false,
              commit.selectionChanged
            );

            if (handledWithoutReact) {
              editableRuntime.completeImperativeRootCommit();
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
    if (editableRootRef.current) {
      mountOnRoot(editableRootRef.current);
    }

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
    if (commitTick > 0) {
      reconcileRef.current?.();
    }
  }, [commitTick]);

  useIsomorphicLayoutEffect(() => {
    if (islandSyncTick > 0) {
      syncIslandsRef.current?.();
    }
  }, [islandSyncTick]);

  if (
    reactIslandKeys.length === 0 &&
    textPortals.length === 0 &&
    widgetPortals.length === 0
  ) {
    return null;
  }

  return (
    <>
      {renderReactBlock &&
        reactIslandKeys.map((nodeKey) => renderReactBlock(nodeKey))}
      {renderReactBlock &&
        textPortals.map(({ childKeys, container, elementKey }) =>
          createPortal(
            childKeys.map((childKey) => renderReactBlock(childKey)),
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
};
