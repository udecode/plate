import React, { useContext } from 'react';
import { createPortal } from 'react-dom';

import type { Descendant, NodeKey, Path, Text as TextNode } from '../..';
import { getEditorRuntime } from '../../core/editor-runtime';
import { readSnapshotRootNodeKeys } from '../../core/snapshot-index';
import {
  IS_NODE_MAP_DIRTY,
  NODE_TO_INDEX,
  NODE_TO_PARENT,
  markDOMSyncMutationTarget,
} from '../../dom/internal';
import {
  getNativeRendererTemplateResolver,
  type NativeDOMElementSpec,
  type NativeDOMLeafSpec,
} from '../../internal/dom-text-sync';
import { useDecorationManager } from '../decoration-context';
import {
  subscribeEditorViewState,
  toInternalRoot,
} from '../editable/runtime-editor-api';
import { readNodeByKey } from '../editable/runtime-live-state';
import { EditableDOMRuntimeContext } from '../hooks/use-claim-editable-dom-commit';
import { useEditorContext } from '../hooks/use-editor-context';
import { useRequiredEditorSelectorContext } from '../hooks/use-editor-selector';
import { useIsomorphicLayoutEffect } from '../hooks/use-isomorphic-layout-effect';
import {
  createNativeNodeBinder,
  findDirectRootChildForNodeKey,
  getDOMTextRenderRevision,
  type NativeNodeBinder,
} from '../hooks/use-plite-node-ref';
import {
  applyNodeDecorationsToElement,
  clearNodeDecorationsFromElement,
} from '../node-decoration-host';
import { toPublicRootOption } from '../root-key';
import { BlockWidgetHost } from './decoration-widget-host';
import {
  alignBlockFlowChildNodes,
  EMPTY_DECORATION_SLICES,
  getTailAnchor,
  type NativeChildRecord,
  type NativeElementRecord,
  type NativeTextFlowRecord,
  type NativeTextLeafRecord,
  populateTextSpan,
  syncElementDirection,
  syncElementRenderedAttributes,
} from './editable-block-flow-dom';
import {
  collectActiveTextPortals,
  collectIslandKeys,
  collectStructuralPortalForceKeys,
  createReactIslandRecord,
  mountInitialNativeRunsAroundIslands,
  type NativeReactIslandRecord,
  type NativeTextPortalEntry,
  type RootBlockWidgetPortal,
  type RootBlockWidgetsMap,
  sameNodeKeyList,
  syncRootBlockWidgetContainers,
} from './editable-block-flow-islands';
import { isTextDescendant } from './editable-block-flow-probe';
import { createBlockFlowReconciler } from './editable-block-flow-reconcile';
import { scheduleImperativeTextFlowReconcile } from './editable-text-flow';

export { canAttemptNativeBlockFlow } from './editable-block-flow-probe';

const attachBlockFlowCommitListener = (
  editor: ReturnType<typeof useEditorContext>,
  selectorContext: ReturnType<typeof useRequiredEditorSelectorContext>,
  listener: (
    commit:
      | Parameters<
          Parameters<ReturnType<typeof getEditorRuntime>['subscribe']>[0]
        >[0]
      | undefined,
    snapshot: Parameters<
      Parameters<ReturnType<typeof getEditorRuntime>['subscribe']>[0]
    >[1]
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

const attachBlockFlowDecorationListener = (
  decorationStore: ReturnType<typeof useDecorationManager>,
  listener: (changedNodeKeys: readonly NodeKey[]) => void
) => decorationStore?.subscribe(listener);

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
      const binder: NativeNodeBinder = createNativeNodeBinder(editor);
      const rootKey = toInternalRoot(editor.read((state) => state.view.root()));
      const publicRoot = toPublicRootOption(rootKey);
      const initialRenderers = renderersRef.current;
      const elementTemplateResolver = getNativeRendererTemplateResolver(
        initialRenderers.renderElement
      );
      const getNodeRenderedAttributes =
        elementTemplateResolver?.getNodeRenderedAttributes ?? null;
      const subscribeNodeRenderedAttributes =
        elementTemplateResolver?.subscribeNodeRenderedAttributes ?? null;
      const elementSpecCache = new Map<string, NativeDOMElementSpec | null>();
      const leafSpecCache = new Map<string, NativeDOMLeafSpec | null>();
      const elementRecordsByKey = new Map<NodeKey, NativeElementRecord>();
      const islandRecordsByKey = new Map<NodeKey, NativeReactIslandRecord>();
      const textLeafRecordsByKey = new Map<NodeKey, NativeTextLeafRecord>();
      const textFlowByNodeKey = new Map<NodeKey, NativeTextFlowRecord>();
      const canUseReactIslands = Boolean(initialRenderers.renderReactBlock);
      let topRecords: NativeChildRecord[] = [];
      let activeIslandKeys: readonly NodeKey[] = [];
      let pendingInitialMount = false;
      let disposed = false;
      let fellBack = false;
      let pendingSchemaChanged = false;
      let pendingForceKeys: Set<NodeKey> | null = null;

      const reconciler = createBlockFlowReconciler({
        binder,
        canUseReactIslands,
        decorationStore,
        doc,
        editableRuntime,
        editor,
        elementRecordsByKey,
        elementSpecCache,
        getNodeRenderedAttributes,
        islandRecordsByKey,
        leafSpecCache,
        renderersRef,
        textFlowByNodeKey,
        textLeafRecordsByKey,
      });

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

      const hasBlockingStructuralDecorations = () =>
        decorationStore?.hasNonRootWidgetStructuralDecorations?.({
          allowTextStructural: canUseReactIslands,
        }) ??
        decorationStore?.hasStructuralDecorations() ??
        false;

      let activeTextPortals: NativeTextPortalEntry[] = [];

      const syncTextPortals = () => {
        if (
          disposed ||
          fellBack ||
          (activeTextPortals.length === 0 &&
            !decorationStore?.hasStructuralDecorations())
        ) {
          return;
        }
        const nextPortals = collectActiveTextPortals(
          elementRecordsByKey,
          activeTextPortals
        );

        if (nextPortals) {
          activeTextPortals = nextPortals;
          setTextPortals(nextPortals);
        }
      };

      const syncRootBlockWidgets = (
        widgetsByTargetKey: RootBlockWidgetsMap | undefined
      ) => {
        if (disposed || fellBack) return;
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
      syncWidgetsRef.current = syncRootBlockWidgets;

      const runOwned = <T,>(fn: () => T): T =>
        editableRuntime
          ? editableRuntime.runOwnedDOMMutation('scheduler', fn)
          : fn();

      const cleanupAll = () => {
        runOwned(() => {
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
          elementRecordsByKey.clear();
          islandRecordsByKey.clear();
          textLeafRecordsByKey.clear();
          textFlowByNodeKey.clear();
          if (activeIslandKeys.length > 0) {
            activeIslandKeys = [];
            setReactIslandKeys([]);
          }
          if (activeTextPortals.length > 0) {
            activeTextPortals = [];
            setTextPortals([]);
          }
        });
      };

      const triggerFallback = () => {
        if (fellBack || disposed) return;
        fellBack = true;
        cleanupAll();
        renderersRef.current.onFallbackToReact();
      };

      const deferFallbackAfterComposition = () => {
        if (editableRuntime?.compositionLease?.held) {
          rootEl.addEventListener(
            'compositionend',
            () => {
              queueMicrotask(() => {
                if (
                  !disposed &&
                  !fellBack &&
                  hasBlockingStructuralDecorations()
                ) {
                  triggerFallback();
                }
              });
            },
            { once: true }
          );

          return true;
        }

        return false;
      };

      const reconcileFromCurrentSnapshot = () => {
        if (disposed || fellBack) return;
        const schemaChanged = pendingSchemaChanged;
        const forceKeys = pendingForceKeys;

        pendingSchemaChanged = false;
        pendingForceKeys = null;

        if (schemaChanged) {
          elementSpecCache.clear();
          leafSpecCache.clear();
        }
        if (hasBlockingStructuralDecorations()) {
          if (deferFallbackAfterComposition()) return;
          triggerFallback();

          return;
        }

        const snapshot = editor.read((state) => state.runtime.snapshot());
        let expandedForceKeys: Set<NodeKey> | null = null;

        if (forceKeys && forceKeys.size > 0) {
          expandedForceKeys = new Set<NodeKey>(forceKeys);
          for (const key of forceKeys) {
            const p = snapshot.index.pathOf(key);

            if (!p) continue;
            for (let len = 1; len < p.length; len += 1) {
              const ancKey = snapshot.index.keyAt(p.slice(0, len));

              if (ancKey) expandedForceKeys.add(ancKey);
            }
          }
        }
        reconciler.resetNeedsSelectionExport();
        const nextRootKeys = readSnapshotRootNodeKeys(snapshot.index);
        const updated = runOwned(() =>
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
          triggerFallback();

          return;
        }
        topRecords = updated;
        const nextIslandKeys = collectIslandKeys(topRecords);

        if (!sameNodeKeyList(activeIslandKeys, nextIslandKeys)) {
          activeIslandKeys = nextIslandKeys;
          setReactIslandKeys(nextIslandKeys);
          setIslandSyncTick((n) => n + 1);
          syncTextPortals();

          return;
        }
        syncTextPortals();
        runOwned(() => syncRootBlockWidgets(rootBlockWidgetsRef.current));
        IS_NODE_MAP_DIRTY.set(editor, false);
        editableRuntime?.claimReactCommit();
        if (reconciler.consumeNeedsSelectionExport()) {
          editableRuntime?.requestSelectionExportAfterDOMCommit();
        }
      };

      const syncIslandsAfterCommit = () => {
        if (disposed || fellBack) return;
        for (const rec of topRecords) {
          if (rec.kind !== 'react-island') continue;
          if (!rec.dom || rec.dom.parentNode !== rootEl) {
            const resolved = findDirectRootChildForNodeKey(
              editor,
              rootEl,
              rec.nodeKey
            );

            if (!resolved) {
              triggerFallback();

              return;
            }
            rec.dom = resolved;
          }
        }
        if (pendingInitialMount) {
          pendingInitialMount = false;
          runOwned(() => {
            mountInitialNativeRunsAroundIslands(
              doc,
              rootEl,
              topRecords,
              getTailAnchor(rootEl)
            );
            syncRootBlockWidgets(rootBlockWidgetsRef.current);
          });
        } else {
          runOwned(() => {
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
        IS_NODE_MAP_DIRTY.set(editor, false);
        editableRuntime?.claimReactCommit();
        if (reconciler.consumeNeedsSelectionExport()) {
          editableRuntime?.requestSelectionExportAfterDOMCommit();
        }
      };

      reconcileRef.current = reconcileFromCurrentSnapshot;
      reconcileFreshRef.current = () => {
        pendingSchemaChanged = true;
        reconcileFromCurrentSnapshot();
      };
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

      runOwned(runInitialBuild);

      if (!mountOk) {
        for (const rec of initialBuilt) reconciler.unbindSubtree(rec);
        triggerFallback();

        return;
      }

      topRecords = initialBuilt;
      if (initialIslandKeys.length > 0) {
        pendingInitialMount = true;
        activeIslandKeys = initialIslandKeys;
        setReactIslandKeys(initialIslandKeys);
        setIslandSyncTick((n) => n + 1);
        syncTextPortals();
      } else {
        const fragment = doc.createDocumentFragment();

        for (const rec of initialBuilt) {
          if (rec.dom) fragment.appendChild(rec.dom);
        }
        runOwned(() => {
          markDOMSyncMutationTarget(rootEl, 'childList');
          const initialTailAnchor = getTailAnchor(rootEl);

          if (initialTailAnchor) initialTailAnchor.before(fragment);
          else rootEl.append(fragment);
          syncRootBlockWidgets(rootBlockWidgetsRef.current);
        });
        syncTextPortals();
        IS_NODE_MAP_DIRTY.set(editor, false);
        editableRuntime?.claimReactCommit();
      }

      const updateAncestorDirectionFromSnapshot = (
        parentEl: NativeElementRecord | null,
        snapshotChildren: readonly Descendant[]
      ) => {
        if (!parentEl || parentEl.isInline) return;
        let cur: Descendant | undefined = snapshotChildren[parentEl.path[0]];

        for (
          let d = 1;
          d < parentEl.path.length && cur && !isTextDescendant(cur);
          d += 1
        ) {
          cur = cur.children[parentEl.path[d]];
        }
        if (cur && !isTextDescendant(cur)) {
          syncElementDirection(editor, parentEl, cur);
        }
      };

      const requestReactReconcile = (
        schemaChanged: boolean,
        invalidatedKeys?: readonly NodeKey[]
      ) => {
        if (schemaChanged) pendingSchemaChanged = true;
        if (invalidatedKeys && invalidatedKeys.length > 0) {
          pendingForceKeys ??= new Set();
          for (const k of invalidatedKeys) pendingForceKeys.add(k);
        }
        setCommitTick((n) => n + 1);
      };

      const unsubscribeEditor = attachBlockFlowCommitListener(
        editor,
        selectorContext,
        (commit, snapshot) => {
          if (disposed || fellBack) return;
          if (!commit) {
            requestReactReconcile(false);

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

          const isPureTextCommit =
            !schemaChanged &&
            commit.changed.has('text', publicRoot) &&
            !commit.changed.has('structure', publicRoot) &&
            !commit.changed.has('properties', publicRoot) &&
            !commit.changed.has('root-order', publicRoot);

          if (isPureTextCommit) {
            const textKeys = commit.changed.nodeKeys('text', publicRoot);
            let allInTextFlow = textKeys.length > 0;
            const touchedFlows = new Set<NativeTextFlowRecord>();

            for (const key of textKeys) {
              const tf = textFlowByNodeKey.get(key);

              if (!tf) {
                allInTextFlow = false;
                break;
              }
              const nextPath = snapshot.index.pathOf(key);

              if (!nextPath) {
                allInTextFlow = false;
                break;
              }
              let cur: Descendant | undefined = snapshot.children[nextPath[0]];

              for (
                let d = 1;
                d < nextPath.length && cur && !isTextDescendant(cur);
                d += 1
              ) {
                cur = cur.children[nextPath[d]];
              }
              if (!cur || !isTextDescendant(cur) || cur.text.length === 0) {
                allInTextFlow = false;
                break;
              }
              touchedFlows.add(tf);
            }

            if (allInTextFlow) {
              for (const tf of touchedFlows) {
                updateAncestorDirectionFromSnapshot(
                  tf.parentElement,
                  snapshot.children
                );
                scheduleImperativeTextFlowReconcile(tf.host, false, true);
              }
              IS_NODE_MAP_DIRTY.set(editor, false);

              return;
            }
          }

          if (activeIslandKeys.length > 0) {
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
          }

          requestReactReconcile(schemaChanged);
        }
      );

      const unsubscribeInvalidations =
        selectorContext.addInvalidationListener?.((nodeKeys) => {
          if (disposed || fellBack) return;
          requestReactReconcile(false, nodeKeys);
        });

      const unsubscribeViewState = subscribeEditorViewState(
        editor,
        (change) => {
          if (disposed || fellBack) return;
          const forceList =
            canUseReactIslands &&
            (change === 'composing' || change === 'composition') &&
            decorationStore?.hasStructuralDecorations()
              ? collectStructuralPortalForceKeys(
                  activeTextPortals,
                  decorationStore
                )
              : undefined;

          requestReactReconcile(
            change === 'readOnly' ||
              change === 'authored' ||
              change === 'admission',
            forceList
          );
        }
      );

      const unsubscribeStructuralPresence =
        decorationStore?.subscribeStructuralPresence(() => {
          if (disposed || fellBack) return;
          if (hasBlockingStructuralDecorations()) {
            if (deferFallbackAfterComposition()) return;
            triggerFallback();

            return;
          }
          if (!canUseReactIslands) return;
          const forceList = collectStructuralPortalForceKeys(
            activeTextPortals,
            decorationStore
          );

          if (forceList.length > 0) {
            requestReactReconcile(false, forceList);
          }
        });

      const unsubscribeMarkDecorations = attachBlockFlowDecorationListener(
        decorationStore,
        (changedNodeKeys) => {
          if (disposed || fellBack) return;
          if (hasBlockingStructuralDecorations()) {
            if (deferFallbackAfterComposition()) return;
            triggerFallback();

            return;
          }
          const touchedFlows = new Set<NativeTextFlowRecord>();
          const immediateApplies: Array<() => void> = [];

          for (const key of changedNodeKeys) {
            const tf = textFlowByNodeKey.get(key);

            if (tf) {
              touchedFlows.add(tf);
              continue;
            }

            const rec = textLeafRecordsByKey.get(key);

            if (!rec) continue;
            const applyDecoration = () => {
              if (disposed || fellBack) return;
              const live = readNodeByKey(editor, key).node;
              const liveText =
                live && 'text' in live && typeof live.text === 'string'
                  ? (live as TextNode)
                  : rec.node;
              const leafSpec = reconciler.resolveLeafSpec(liveText);

              if (!leafSpec) {
                triggerFallback();

                return;
              }
              const decorations =
                decorationStore?.getNodeSnapshot(key) ??
                EMPTY_DECORATION_SLICES;

              rec.node = liveText;
              rec.fastTextNode = populateTextSpan(
                doc,
                renderersRef.current,
                rec.dom,
                liveText,
                leafSpec,
                decorations,
                rec.isLast,
                rec.isSingleChild,
                rec.parentIsInline,
                true
              );
            };

            if (
              !editableRuntime?.deferCompositionDOMWrite(rec.dom, () => {
                runOwned(applyDecoration);
              })
            ) {
              immediateApplies.push(applyDecoration);
            }
          }

          if (immediateApplies.length > 0) {
            runOwned(() => {
              for (const apply of immediateApplies) {
                apply();
              }
            });
          }

          for (const tf of touchedFlows) {
            scheduleImperativeTextFlowReconcile(tf.host, true);
          }
        }
      );

      const unsubscribeNodeDecorations =
        decorationStore?.subscribeAllNodeDecorations?.((changedNodeKeys) => {
          if (disposed || fellBack) return;
          runOwned(() => {
            for (const key of changedNodeKeys) {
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

      const unsubscribeRenderedAttributes = subscribeNodeRenderedAttributes?.(
        (changedNodeKeys) => {
          if (disposed || fellBack || !getNodeRenderedAttributes) return;
          runOwned(() => {
            for (const key of changedNodeKeys) {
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

      activeCleanup = () => {
        disposed = true;
        unsubscribeEditor();
        unsubscribeInvalidations?.();
        unsubscribeViewState();
        unsubscribeStructuralPresence?.();
        unsubscribeMarkDecorations?.();
        unsubscribeNodeDecorations?.();
        unsubscribeRenderedAttributes?.();
        cleanupAll();
      };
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
