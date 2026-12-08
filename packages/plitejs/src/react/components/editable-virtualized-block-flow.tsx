import React, { useContext } from 'react';
import { createPortal } from 'react-dom';

import type { Descendant, EditorSnapshot, NodeKey, Path } from '../..';
import { getEditorRuntime } from '../../core/editor-runtime';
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
import { EditableDOMRuntimeContext } from '../hooks/use-claim-editable-dom-commit';
import { useEditorContext } from '../hooks/use-editor-context';
import { useRequiredEditorSelectorContext } from '../hooks/use-editor-selector';
import { useIsomorphicLayoutEffect } from '../hooks/use-isomorphic-layout-effect';
import {
  createNativeNodeBinder,
  getDOMTextRenderRevision,
  type NativeNodeBinder,
} from '../hooks/use-plite-node-ref';
import {
  applyNodeDecorationsToElement,
  clearNodeDecorationsFromElement,
} from '../node-decoration-host';
import { toPublicRootOption } from '../root-key';
import type { EditableViewportPlan } from '../viewport-plan';
import {
  type NativeChildRecord,
  type NativeElementRecord,
  type NativeTextFlowRecord,
  type NativeTextLeafRecord,
  specsEqual,
  syncElementDirection,
  syncElementRenderedAttributes,
} from './editable-block-flow-dom';
import {
  applyBlockFlowMarkDecorations,
  collectActiveTextPortals,
  createReactIslandRecord,
  type NativeReactIslandRecord,
  type NativeTextPortalEntry,
} from './editable-block-flow-islands';
import { isTextDescendant } from './editable-block-flow-probe';
import { createBlockFlowReconciler } from './editable-block-flow-reconcile';
import { scheduleImperativeTextFlowReconcile } from './editable-text-flow';

type MountedVirtualRow = {
  index: number;
  nodeKey: NodeKey;
  rec: NativeChildRecord;
  rowEl: HTMLDivElement;
  start: number;
};

type VirtualIslandEntry = Readonly<{
  host: HTMLDivElement;
  nodeKey: NodeKey;
}>;

const sameIslandEntries = (
  a: readonly VirtualIslandEntry[],
  b: readonly VirtualIslandEntry[]
) => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].nodeKey !== b[i].nodeKey || a[i].host !== b[i].host) return false;
  }

  return true;
};

const attachCommitListener = (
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

export const EditableVirtualizedBlockFlow = ({
  foldedContinuationKeys,
  missingBoundaries,
  offscreenLeadingFolds,
  onFallbackToReact,
  renderElement,
  renderLeaf,
  renderReactBlock,
  renderText,
  viewportPlan,
}: Readonly<{
  foldedContinuationKeys: ReadonlySet<NodeKey>;
  missingBoundaries: React.ReactNode;
  offscreenLeadingFolds: React.ReactNode;
  onFallbackToReact: () => void;
  renderElement?: unknown;
  renderLeaf?: unknown;
  renderReactBlock?: (nodeKey: NodeKey) => React.ReactNode;
  renderText?: unknown;
  viewportPlan: EditableViewportPlan;
}>) => {
  const editor = useEditorContext();
  const editableRuntime = useContext(EditableDOMRuntimeContext);
  const decorationStore = useDecorationManager();
  const selectorContext = useRequiredEditorSelectorContext();
  const viewportRef = React.useRef<HTMLDivElement | null>(null);
  const rowsHostRef = React.useRef<HTMLDivElement | null>(null);
  const [commitTick, setCommitTick] = React.useState(0);
  const [islandEntries, setIslandEntries] = React.useState<
    readonly VirtualIslandEntry[]
  >([]);
  const [textPortals, setTextPortals] = React.useState<NativeTextPortalEntry[]>(
    []
  );

  const renderersRef = React.useRef({
    onFallbackToReact,
    renderElement,
    renderLeaf,
    renderReactBlock,
    renderText,
  });
  const viewportPlanRef = React.useRef(viewportPlan);
  const foldedKeysRef = React.useRef(foldedContinuationKeys);
  const syncViewportRef = React.useRef<
    ((forceSchema?: boolean) => void) | null
  >(null);
  const reconcileCommitRef = React.useRef<(() => void) | null>(null);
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

    prevRenderersRef.current = { renderElement, renderLeaf, renderText };
    renderersRef.current = {
      onFallbackToReact,
      renderElement,
      renderLeaf,
      renderReactBlock,
      renderText,
    };
    if (rendererChanged) {
      syncViewportRef.current?.(true);
    }
  }, [
    onFallbackToReact,
    renderElement,
    renderLeaf,
    renderReactBlock,
    renderText,
  ]);

  useIsomorphicLayoutEffect(() => {
    const viewportEl = rowsHostRef.current;

    if (!viewportEl) return undefined;

    const doc = viewportEl.ownerDocument;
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
    const mountedRows = new Map<NodeKey, MountedVirtualRow>();
    const canUseReactIslands = Boolean(initialRenderers.renderReactBlock);

    let activeIslands: readonly VirtualIslandEntry[] = [];
    let activeTextPortals: NativeTextPortalEntry[] = [];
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

    const runOwned = <T,>(fn: () => T): T =>
      editableRuntime
        ? editableRuntime.runOwnedDOMMutation('scheduler', fn)
        : fn();

    const hasBlockingStructuralDecorations = () =>
      decorationStore?.hasNonRootWidgetStructuralDecorations?.({
        allowTextStructural: canUseReactIslands,
      }) ??
      decorationStore?.hasStructuralDecorations() ??
      false;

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

    const syncIslandEntries = () => {
      if (disposed || fellBack) return;
      const nextIslands: VirtualIslandEntry[] = [];

      for (const row of mountedRows.values()) {
        if (row.rec.kind === 'react-island') {
          nextIslands.push({ host: row.rowEl, nodeKey: row.nodeKey });
        }
      }
      if (!sameIslandEntries(activeIslands, nextIslands)) {
        activeIslands = nextIslands;
        setIslandEntries(nextIslands);
      }
    };

    const cleanupAll = () => {
      runOwned(() => {
        for (const row of mountedRows.values()) {
          reconciler.unbindSubtree(row.rec);
          if (row.rowEl.parentNode === viewportEl) {
            markDOMSyncMutationTarget(viewportEl, 'childList');
            row.rowEl.remove();
          }
        }
        mountedRows.clear();
        elementRecordsByKey.clear();
        islandRecordsByKey.clear();
        textLeafRecordsByKey.clear();
        textFlowByNodeKey.clear();
        if (activeIslands.length > 0) {
          activeIslands = [];
          setIslandEntries([]);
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

    const buildRowRecord = (
      child: Descendant,
      nodeKey: NodeKey,
      index: number,
      totalCount: number,
      snapshotIndex: EditorSnapshot['index']
    ): NativeChildRecord | null => {
      const path = [index] as Path;
      const pathStr = String(index);
      const isLast = index === totalCount - 1;
      const isSingleChild = totalCount === 1;

      NODE_TO_INDEX.set(child, index);
      NODE_TO_PARENT.set(child, editor);

      const built = reconciler.buildRecord(
        child,
        nodeKey,
        path,
        pathStr,
        pathStr,
        isLast,
        isSingleChild,
        null,
        snapshotIndex
      );

      if (built) return built;
      if (!canUseReactIslands) return null;

      return createReactIslandRecord(
        islandRecordsByKey,
        child,
        nodeKey,
        path,
        pathStr,
        pathStr,
        isLast,
        isSingleChild,
        getDOMTextRenderRevision(editor, [nodeKey])
      );
    };

    const reconcileMountedRow = (
      row: MountedVirtualRow,
      child: Descendant,
      index: number,
      totalCount: number,
      snapshotIndex: EditorSnapshot['index'],
      forceCheckSchema: boolean,
      forceKeys: ReadonlySet<NodeKey> | null
    ): boolean => {
      const path = [index] as Path;
      const pathStr = String(index);
      const isLast = index === totalCount - 1;
      const isSingleChild = totalCount === 1;
      const prevRec = row.rec;
      const isForced = Boolean(forceKeys?.has(row.nodeKey));

      NODE_TO_INDEX.set(child, index);
      NODE_TO_PARENT.set(child, editor);

      if (
        !forceCheckSchema &&
        !isForced &&
        prevRec.node === child &&
        prevRec.isLast === isLast &&
        prevRec.isSingleChild === isSingleChild
      ) {
        if (prevRec.path[0] !== index) {
          reconciler.shiftSubtreePaths(prevRec, path, pathStr, pathStr, true);
        }

        return true;
      }

      if (prevRec.kind === 'react-island') {
        const prevType = !isTextDescendant(prevRec.node)
          ? prevRec.node.type
          : undefined;
        const nextType = !isTextDescendant(child) ? child.type : undefined;

        if (!forceCheckSchema && prevType === nextType) {
          prevRec.node = child;
          prevRec.path = path;
          prevRec.pathAttr = pathStr;
          prevRec.pathDotKey = pathStr;
          prevRec.isLast = isLast;
          prevRec.isSingleChild = isSingleChild;
          prevRec.ownRenderRevision = getDOMTextRenderRevision(editor, [
            row.nodeKey,
          ]);

          return true;
        }
        reconciler.unbindSubtree(prevRec);
      } else if (prevRec.kind === 'element' && !isTextDescendant(child)) {
        const resolved = reconciler.resolveElementSpec(child);
        const sameElement =
          resolved !== null &&
          prevRec.isInline === resolved.isInline &&
          specsEqual(prevRec.spec, resolved.spec);

        if (sameElement) {
          binder.update(
            prevRec.dom,
            prevRec.node,
            child,
            path,
            pathStr,
            prevRec.pathAttr,
            prevRec.pathDotKey,
            pathStr,
            row.nodeKey
          );
          prevRec.node = child;
          prevRec.path = path;
          prevRec.pathAttr = pathStr;
          prevRec.pathDotKey = pathStr;
          prevRec.isLast = isLast;
          prevRec.isSingleChild = isSingleChild;
          syncElementDirection(editor, prevRec, child);

          if (
            reconciler.reconcileElementInterior(
              prevRec,
              child,
              snapshotIndex,
              forceCheckSchema,
              forceKeys
            )
          ) {
            return true;
          }
        }
        reconciler.unbindSubtree(prevRec);
        if (prevRec.dom.parentNode === row.rowEl) {
          markDOMSyncMutationTarget(row.rowEl, 'childList');
          prevRec.dom.remove();
        }
      } else {
        reconciler.unbindSubtree(prevRec);
        if (prevRec.dom.parentNode === row.rowEl) {
          markDOMSyncMutationTarget(row.rowEl, 'childList');
          prevRec.dom.remove();
        }
      }

      const replacement = buildRowRecord(
        child,
        row.nodeKey,
        index,
        totalCount,
        snapshotIndex
      );

      if (!replacement) return false;
      row.rec = replacement;
      if (replacement.kind !== 'react-island') {
        markDOMSyncMutationTarget(row.rowEl, 'childList');
        row.rowEl.appendChild(replacement.dom);
      }
      reconciler.markNeedsSelectionExport();

      return true;
    };

    const syncViewport = (forceCheckSchema = false) => {
      if (disposed || fellBack) return;
      if (forceCheckSchema) {
        elementSpecCache.clear();
        leafSpecCache.clear();
      }
      if (hasBlockingStructuralDecorations()) {
        triggerFallback();

        return;
      }

      const plan = viewportPlanRef.current;
      const folded = foldedKeysRef.current;
      const snapshot = editor.read((state) => state.runtime.snapshot());
      const { children } = snapshot;
      const totalCount = children.length;
      const nextKeys = new Set<NodeKey>();

      for (const item of plan.items) {
        if (!folded.has(item.nodeKey)) nextKeys.add(item.nodeKey);
      }

      reconciler.resetNeedsSelectionExport();
      let ok = true;
      const enteredRows: HTMLDivElement[] = [];

      runOwned(() => {
        for (const [key, row] of mountedRows) {
          if (!nextKeys.has(key)) {
            reconciler.unbindSubtree(row.rec);
            if (row.rowEl.parentNode === viewportEl) {
              markDOMSyncMutationTarget(viewportEl, 'childList');
              row.rowEl.remove();
            }
            mountedRows.delete(key);
          }
        }

        const orderedRows: MountedVirtualRow[] = [];
        let allEnteredAtEnd = true;
        let sawExistingAfterEntered = false;
        let sawEntered = false;
        const enteredSet = new Set<HTMLDivElement>();

        for (const item of plan.items) {
          if (folded.has(item.nodeKey)) continue;
          const child = children[item.index];

          if (!child) continue;

          const existing = mountedRows.get(item.nodeKey);

          if (existing) {
            if (sawEntered) {
              allEnteredAtEnd = false;
              sawExistingAfterEntered = true;
            }
            if (existing.index !== item.index) {
              existing.index = item.index;
              existing.rowEl.setAttribute('data-index', String(item.index));
            }
            if (existing.start !== item.start) {
              existing.start = item.start;
              existing.rowEl.style.transform = `translateY(${item.start}px)`;
            }
            if (
              !reconcileMountedRow(
                existing,
                child,
                item.index,
                totalCount,
                snapshot.index,
                forceCheckSchema,
                null
              )
            ) {
              ok = false;
              return;
            }
            orderedRows.push(existing);
            continue;
          }

          sawEntered = true;
          const rec = buildRowRecord(
            child,
            item.nodeKey,
            item.index,
            totalCount,
            snapshot.index
          );

          if (!rec) {
            ok = false;
            return;
          }
          const rowEl = doc.createElement('div');

          rowEl.setAttribute('data-index', String(item.index));
          rowEl.setAttribute('data-editor-virtualized-row', 'true');
          rowEl.style.cssText = `left:0;pointer-events:auto;position:absolute;top:0;width:100%;transform:translateY(${item.start}px)`;
          if (rec.kind !== 'react-island') {
            rowEl.appendChild(rec.dom);
          }

          const row: MountedVirtualRow = {
            index: item.index,
            nodeKey: item.nodeKey,
            rec,
            rowEl,
            start: item.start,
          };

          mountedRows.set(item.nodeKey, row);
          orderedRows.push(row);
          enteredRows.push(rowEl);
          enteredSet.add(rowEl);
        }

        if (enteredRows.length > 0) {
          markDOMSyncMutationTarget(viewportEl, 'childList');
          if (allEnteredAtEnd) {
            const frag = doc.createDocumentFragment();

            for (const rowEl of enteredRows) frag.appendChild(rowEl);
            viewportEl.appendChild(frag);
          } else if (
            sawExistingAfterEntered &&
            enteredRows.length < orderedRows.length &&
            enteredSet.has(orderedRows[0].rowEl) &&
            !enteredSet.has(orderedRows[enteredRows.length].rowEl)
          ) {
            const frag = doc.createDocumentFragment();

            for (const rowEl of enteredRows) frag.appendChild(rowEl);
            orderedRows[enteredRows.length].rowEl.before(frag);
          } else {
            let nextAnchor: HTMLElement | null = null;

            for (let i = orderedRows.length - 1; i >= 0; i -= 1) {
              const { rowEl } = orderedRows[i];

              if (
                rowEl.parentNode !== viewportEl ||
                rowEl.nextSibling !== nextAnchor
              ) {
                if (nextAnchor) {
                  nextAnchor.before(rowEl);
                } else {
                  viewportEl.append(rowEl);
                }
              }
              nextAnchor = rowEl;
            }
          }
        }
      });

      if (!ok) {
        triggerFallback();

        return;
      }

      if (enteredRows.length > 0 && plan.measureElement) {
        for (const rowEl of enteredRows) {
          plan.measureElement(rowEl);
        }
      }

      syncIslandEntries();
      syncTextPortals();
      IS_NODE_MAP_DIRTY.set(editor, false);
      editableRuntime?.claimReactCommit();
      if (reconciler.consumeNeedsSelectionExport()) {
        editableRuntime?.requestSelectionExportAfterDOMCommit();
      }
    };

    const reconcileMountedOnCommit = (
      forceKeys: ReadonlySet<NodeKey> | null,
      forceCheckSchema = false
    ) => {
      if (disposed || fellBack || mountedRows.size === 0) return;
      if (forceCheckSchema) {
        elementSpecCache.clear();
        leafSpecCache.clear();
      }
      if (hasBlockingStructuralDecorations()) {
        triggerFallback();

        return;
      }

      const snapshot = editor.read((state) => state.runtime.snapshot());
      const { children } = snapshot;
      const totalCount = children.length;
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
      let ok = true;

      runOwned(() => {
        for (const [key, row] of mountedRows) {
          if (expandedForceKeys && !expandedForceKeys.has(key)) continue;
          const livePath = snapshot.index.pathOf(key);

          if (!livePath || livePath.length !== 1) {
            reconciler.unbindSubtree(row.rec);
            if (row.rowEl.parentNode === viewportEl) {
              markDOMSyncMutationTarget(viewportEl, 'childList');
              row.rowEl.remove();
            }
            mountedRows.delete(key);
            continue;
          }

          const nextIndex = livePath[0];
          const child = children[nextIndex];

          if (!child) continue;
          if (row.index !== nextIndex) {
            row.index = nextIndex;
            row.rowEl.setAttribute('data-index', String(nextIndex));
          }
          if (
            !reconcileMountedRow(
              row,
              child,
              nextIndex,
              totalCount,
              snapshot.index,
              forceCheckSchema,
              expandedForceKeys
            )
          ) {
            ok = false;
            return;
          }
        }
      });

      if (!ok) {
        triggerFallback();

        return;
      }

      syncIslandEntries();
      syncTextPortals();
      IS_NODE_MAP_DIRTY.set(editor, false);
      editableRuntime?.claimReactCommit();
      if (reconciler.consumeNeedsSelectionExport()) {
        editableRuntime?.requestSelectionExportAfterDOMCommit();
      }
    };

    const requestReactReconcile = (
      schemaChanged: boolean,
      forceKeys?: readonly NodeKey[]
    ) => {
      if (disposed || fellBack) return;
      if (schemaChanged) pendingSchemaChanged = true;
      if (forceKeys && forceKeys.length > 0) {
        pendingForceKeys ??= new Set<NodeKey>();
        for (const key of forceKeys) pendingForceKeys.add(key);
      }
      setCommitTick((n) => n + 1);
    };

    reconcileCommitRef.current = () => {
      const schemaChanged = pendingSchemaChanged;
      const forceKeys = pendingForceKeys;

      pendingSchemaChanged = false;
      pendingForceKeys = null;
      reconcileMountedOnCommit(forceKeys, schemaChanged);
    };
    syncViewportRef.current = syncViewport;
    syncViewport(false);

    const unsubscribeCommit = attachCommitListener(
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
              scheduleImperativeTextFlowReconcile(tf.host, false, true);
            }
            IS_NODE_MAP_DIRTY.set(editor, false);

            return;
          }
        }

        requestReactReconcile(schemaChanged);
      }
    );
    const unsubscribeInvalidations = selectorContext.addInvalidationListener?.(
      (nodeKeys) => {
        if (disposed || fellBack) return;
        requestReactReconcile(false, nodeKeys);
      }
    );
    const unsubscribeViewState = subscribeEditorViewState(editor, (change) => {
      if (disposed || fellBack) return;
      requestReactReconcile(
        change === 'readOnly' || change === 'authored' || change === 'admission'
      );
    });
    const unsubscribeDecorations = decorationStore?.subscribe((changedKeys) => {
      if (disposed || fellBack || changedKeys.length === 0) return;
      if (hasBlockingStructuralDecorations()) {
        triggerFallback();

        return;
      }
      applyBlockFlowMarkDecorations({
        changedNodeKeys: changedKeys,
        decorationStore,
        doc,
        editableRuntime,
        editor,
        isActive: () => !disposed && !fellBack,
        renderersRef,
        resolveLeafSpec: reconciler.resolveLeafSpec,
        runOwned,
        textFlowByNodeKey,
        textLeafRecordsByKey,
        triggerFallback,
      });
    });
    const unsubscribeNodeDecorations =
      decorationStore?.subscribeAllNodeDecorations?.((changedKeys) => {
        if (disposed || fellBack) return;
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
    const unsubscribeRenderedAttrs = subscribeNodeRenderedAttributes?.(
      (changedKeys) => {
        if (disposed || fellBack || !getNodeRenderedAttributes) return;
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
      syncViewportRef.current = null;
      reconcileCommitRef.current = null;
      unsubscribeCommit();
      unsubscribeInvalidations?.();
      unsubscribeViewState();
      unsubscribeDecorations?.();
      unsubscribeNodeDecorations?.();
      unsubscribeRenderedAttrs?.();
      cleanupAll();
    };
  }, [decorationStore, editableRuntime, editor, selectorContext]);

  useIsomorphicLayoutEffect(() => {
    if (commitTick > 0) {
      reconcileCommitRef.current?.();
    }
  }, [commitTick]);

  useIsomorphicLayoutEffect(() => {
    viewportPlanRef.current = viewportPlan;
    foldedKeysRef.current = foldedContinuationKeys;
    syncViewportRef.current?.(false);
  }, [foldedContinuationKeys, viewportPlan]);

  return (
    <div
      data-editor-virtualized-viewport="true"
      ref={viewportRef}
      style={{
        height: viewportPlan.totalSize,
        position: 'relative',
        width: '100%',
      }}
    >
      {missingBoundaries}
      {offscreenLeadingFolds}
      <div
        data-editor-virtualized-rows-host="true"
        ref={rowsHostRef}
        style={{ display: 'contents' }}
      />
      {islandEntries.map(({ host, nodeKey }) =>
        createPortal(renderReactBlock?.(nodeKey) ?? null, host, nodeKey)
      )}
      {renderReactBlock &&
        textPortals.map(({ childKeys, container, elementKey }) =>
          createPortal(
            childKeys.map((childKey) => renderReactBlock(childKey)),
            container,
            `tp:${elementKey}`
          )
        )}
    </div>
  );
};
