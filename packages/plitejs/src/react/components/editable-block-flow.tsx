import React, { useContext } from 'react';
import { createPortal } from 'react-dom';

import type { NodeKey, Path } from '../..';
import { readSnapshotRootNodeKeys } from '../../core/snapshot-index';
import {
  NODE_TO_INDEX,
  NODE_TO_PARENT,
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
      let activeIslandKeys: readonly NodeKey[] = [];
      let pendingInitialMount = false;

      const widgetContainers = new Map<string, HTMLDivElement>();
      const clearWidgetContainers = () => {
        if (widgetContainers.size === 0) return;
        for (const container of widgetContainers.values()) {
          if (container.parentNode === rootEl) {
            markDOMSyncMutationTarget(rootEl, 'childList');
            container.remove();
          }
        }
        widgetContainers.clear();
        setWidgetPortals([]);
      };

      const syncRootBlockWidgets = (
        widgetsByTargetKey: RootBlockWidgetsMap | undefined
      ) => {
        if (!host.isActive()) return;
        if (!widgetsByTargetKey || widgetsByTargetKey.size === 0) {
          clearWidgetContainers();

          return;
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
      };
      syncWidgetsRef.current = (widgets) => {
        host.runOwned(() => syncRootBlockWidgets(widgets));
      };

      host.setHostCleanup(() => {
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

      const reconcileFromCurrentSnapshot = (forceSchema = false) => {
        if (!host.isActive()) return;
        if (host.hasBlockingStructuralDecorations()) {
          if (host.deferFallbackAfterComposition(true, forceSchema)) return;
          host.triggerFallback();

          return;
        }
        const pending = host.consumePendingReconcile();
        const schemaChanged = forceSchema || pending.schemaChanged;

        if (schemaChanged) {
          host.clearSpecCaches();
        }

        const snapshot = editor.read((state) => state.runtime.snapshot());
        const expandedForceKeys = expandBlockFlowForceKeys(
          snapshot.index,
          pending.forceKeys
        );

        reconciler.resetNeedsSelectionExport();
        const nextRootKeys = readSnapshotRootNodeKeys(snapshot.index);
        const updated = host.runOwned(() =>
          reconciler.reconcileChildren(
            editor,
            rootEl,
            topRecords,
            snapshot.children,
            [],
            '',
            '',
            null,
            snapshot.index,
            nextRootKeys,
            getTailAnchor(rootEl),
            schemaChanged,
            expandedForceKeys
          )
        );

        if (!updated) {
          host.triggerFallback();

          return;
        }
        topRecords = updated;
        const nextIslandKeys = collectIslandKeys(topRecords);

        if (!sameNodeKeyList(activeIslandKeys, nextIslandKeys)) {
          activeIslandKeys = nextIslandKeys;
          setReactIslandKeys(nextIslandKeys);
          setIslandSyncTick((n) => n + 1);
          host.syncTextPortals();

          return;
        }
        host.syncTextPortals();
        host.runOwned(() => syncRootBlockWidgets(rootBlockWidgetsRef.current));
        host.finishCommit();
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
      const initialChildren = initialSnapshot.children;
      const initialRootKeys = readSnapshotRootNodeKeys(initialSnapshot.index);
      const initialBuilt: NativeChildRecord[] = [];
      const initialIslandKeys: NodeKey[] = [];
      let mountOk = true;
      const runInitialBuild = () => {
        reconciler.setInBatchedInitialMount(true);
        try {
          for (let i = 0; i < initialChildren.length; i += 1) {
            const child = initialChildren[i];
            const childPath = [i] as Path;
            const childKey = initialRootKeys
              ? initialRootKeys[i]
              : initialSnapshot.index.keyAt(childPath);

            if (!childKey) {
              mountOk = false;
              break;
            }
            NODE_TO_INDEX.set(child, i);
            NODE_TO_PARENT.set(child, editor);

            const rec = reconciler.buildRecord(
              child,
              childKey,
              childPath,
              String(i),
              String(i),
              i === initialChildren.length - 1,
              initialChildren.length === 1,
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
                  childPath,
                  String(i),
                  String(i),
                  i === initialChildren.length - 1,
                  initialChildren.length === 1,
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

      activeCleanup = host.attachSubscriptions({
        onBeforeDocCommit: (snapshot) => {
          if (activeIslandKeys.length === 0) return;
          let pruned: NodeKey[] | null = null;

          for (let idx = 0; idx < activeIslandKeys.length; idx += 1) {
            const key = activeIslandKeys[idx];
            const path = snapshot.index.pathOf(key);
            const rec = islandRecordsByKey.get(key);
            const liveNode =
              path && path.length === 1 ? snapshot.children[path[0]] : null;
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
