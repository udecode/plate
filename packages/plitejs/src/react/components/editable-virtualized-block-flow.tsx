import React, { useContext } from 'react';
import { createPortal } from 'react-dom';

import type { Descendant, EditorSnapshot, NodeKey, Path } from '../..';
import {
  NODE_TO_INDEX,
  NODE_TO_PARENT,
  markDOMSyncMutationTarget,
} from '../../dom/internal';
import { useDecorationManager } from '../decoration-context';
import type { VirtualizedFlowItemRole } from '../editable/aria-roles';
import { EditableDOMRuntimeContext } from '../hooks/use-claim-editable-dom-commit';
import { useEditorContext } from '../hooks/use-editor-context';
import { useRequiredEditorSelectorContext } from '../hooks/use-editor-selector';
import { useIsomorphicLayoutEffect } from '../hooks/use-isomorphic-layout-effect';
import { getDOMTextRenderRevision } from '../hooks/use-plite-node-ref';
import type { EditableViewportPlan } from '../viewport-plan';
import type { NativeChildRecord } from './editable-block-flow-dom';
import {
  createBlockFlowHostController,
  expandBlockFlowForceKeys,
  type PendingBlockFlowReconcile,
} from './editable-block-flow-host';
import {
  createReactIslandRecord,
  type NativeTextPortalEntry,
} from './editable-block-flow-islands';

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

const syncVirtualRowAria = (
  rowEl: HTMLDivElement,
  index: number,
  totalCount: number,
  itemRole: VirtualizedFlowItemRole | null
) => {
  if (itemRole !== null) {
    rowEl.setAttribute('role', itemRole);
    rowEl.setAttribute('aria-posinset', String(index + 1));
    rowEl.setAttribute('aria-setsize', String(totalCount));
  } else {
    rowEl.removeAttribute('role');
    rowEl.removeAttribute('aria-posinset');
    rowEl.removeAttribute('aria-setsize');
  }
};

export const EditableVirtualizedBlockFlow = ({
  foldedContinuationKeys,
  itemRole = null,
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
  itemRole?: VirtualizedFlowItemRole | null;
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
  const itemRoleRef = React.useRef<VirtualizedFlowItemRole | null>(itemRole);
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
      rootEl: viewportEl,
      selectorContext,
      supportsRootBlockWidgets: false,
    });
    const { islandRecordsByKey, reconciler } = host;
    const mountedRows = new Map<NodeKey, MountedVirtualRow>();
    let activeIslands: readonly VirtualIslandEntry[] = [];
    let deferredViewportSync = false;
    let lastTotalCount = -1;
    let lastItemRole: VirtualizedFlowItemRole | null = null;

    const syncIslandEntries = () => {
      if (!host.isActive()) return;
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

    host.setHostCleanup(() => {
      host.runOwned(() => {
        for (const row of mountedRows.values()) {
          reconciler.unbindSubtree(row.rec);
          if (row.rowEl.parentNode === viewportEl) {
            markDOMSyncMutationTarget(viewportEl, 'childList');
            row.rowEl.remove();
          }
        }
        mountedRows.clear();
        if (activeIslands.length > 0) {
          activeIslands = [];
          setIslandEntries([]);
        }
      });
    });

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

      NODE_TO_INDEX.set(child, index);
      NODE_TO_PARENT.set(child, editor);

      const nextRec = reconciler.reconcileSingleRecord({
        appendReplacementToContainer: true,
        child,
        childKey: row.nodeKey,
        childPath: path,
        childPathAttr: pathStr,
        childPathDotKey: pathStr,
        contentHost: row.rowEl,
        curRenderRevision: getDOMTextRenderRevision(editor, [row.nodeKey]),
        forceCheckSchema,
        forceKeys,
        isForced: Boolean(forceKeys?.has(row.nodeKey)),
        isLast: index === totalCount - 1,
        isRootLevel: true,
        isSingleChild: totalCount === 1,
        lease: editableRuntime?.compositionLease,
        parentElement: null,
        prevRec: row.rec,
        skipLiveCheck: true,
        snapshotIndex,
      });

      if (!nextRec) return false;
      row.rec = nextRec;

      return true;
    };

    const syncViewport = (
      forceCheckSchema = false,
      forceKeys: ReadonlySet<NodeKey> | null = null
    ) => {
      if (!host.isActive()) return;
      if (host.hasBlockingStructuralDecorations()) {
        if (
          host.deferFallbackAfterComposition(
            true,
            forceCheckSchema,
            forceKeys ? [...forceKeys] : undefined
          )
        ) {
          deferredViewportSync = true;

          return;
        }
        host.triggerFallback();

        return;
      }
      deferredViewportSync = false;
      if (forceCheckSchema) {
        host.clearSpecCaches();
      }

      const plan = viewportPlanRef.current;
      const folded = foldedKeysRef.current;
      const activeItemRole = itemRoleRef.current;
      const snapshot = editor.read((state) => state.runtime.snapshot());
      const { children } = snapshot;
      const totalCount = children.length;
      const setSizeOrRoleChanged =
        totalCount !== lastTotalCount || activeItemRole !== lastItemRole;
      const expandedForceKeys = expandBlockFlowForceKeys(
        snapshot.index,
        forceKeys
      );
      const nextKeys = new Set<NodeKey>();

      for (const item of plan.items) {
        if (!folded.has(item.nodeKey)) nextKeys.add(item.nodeKey);
      }

      reconciler.resetNeedsSelectionExport();
      let ok = true;
      const enteredRows: HTMLDivElement[] = [];

      host.runOwned(() => {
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
        let allEnteredAtStart = true;
        let existingOrderIntact = true;
        let expectedExistingEl: ChildNode | null = viewportEl.firstChild;
        let sawExisting = false;
        let sawEntered = false;

        for (const item of plan.items) {
          if (folded.has(item.nodeKey)) continue;
          const child = children[item.index];

          if (!child) continue;

          const existing = mountedRows.get(item.nodeKey);

          if (existing) {
            sawExisting = true;
            if (sawEntered) {
              allEnteredAtEnd = false;
            }
            if (existingOrderIntact) {
              if (existing.rowEl === expectedExistingEl) {
                expectedExistingEl = existing.rowEl.nextSibling;
              } else {
                existingOrderIntact = false;
              }
            }
            if (existing.index !== item.index) {
              existing.index = item.index;
              existing.rowEl.setAttribute('data-index', String(item.index));
              if (activeItemRole !== null) {
                existing.rowEl.setAttribute(
                  'aria-posinset',
                  String(item.index + 1)
                );
              }
            }
            if (setSizeOrRoleChanged) {
              syncVirtualRowAria(
                existing.rowEl,
                existing.index,
                totalCount,
                activeItemRole
              );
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
                expandedForceKeys
              )
            ) {
              ok = false;

              return;
            }
            orderedRows.push(existing);
            continue;
          }

          sawEntered = true;
          if (sawExisting) {
            allEnteredAtStart = false;
          }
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
          syncVirtualRowAria(rowEl, item.index, totalCount, activeItemRole);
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
        }

        if (enteredRows.length > 0 || !existingOrderIntact) {
          markDOMSyncMutationTarget(viewportEl, 'childList');
          if (
            existingOrderIntact &&
            allEnteredAtEnd &&
            enteredRows.length > 0
          ) {
            const frag = doc.createDocumentFragment();

            for (const rowEl of enteredRows) frag.appendChild(rowEl);
            viewportEl.appendChild(frag);
          } else if (
            existingOrderIntact &&
            allEnteredAtStart &&
            sawExisting &&
            enteredRows.length > 0 &&
            enteredRows.length < orderedRows.length
          ) {
            const frag = doc.createDocumentFragment();

            for (const rowEl of enteredRows) frag.appendChild(rowEl);
            orderedRows[enteredRows.length].rowEl.before(frag);
          } else {
            let nextAnchor: HTMLElement | null = null;
            let movedExistingRow = false;

            for (let i = orderedRows.length - 1; i >= 0; i -= 1) {
              const { rowEl } = orderedRows[i];

              if (
                rowEl.parentNode !== viewportEl ||
                rowEl.nextSibling !== nextAnchor
              ) {
                if (rowEl.parentNode === viewportEl) {
                  movedExistingRow = true;
                }
                if (nextAnchor) {
                  nextAnchor.before(rowEl);
                } else {
                  viewportEl.append(rowEl);
                }
              }
              nextAnchor = rowEl;
            }
            if (movedExistingRow) {
              reconciler.markNeedsSelectionExport();
            }
          }
        }
      });

      if (!ok) {
        host.triggerFallback();

        return;
      }

      lastTotalCount = totalCount;
      lastItemRole = activeItemRole;
      if (enteredRows.length > 0 && plan.measureElement) {
        for (const rowEl of enteredRows) {
          plan.measureElement(rowEl);
        }
      }

      lastTotalCount = totalCount;
      lastItemRole = activeItemRole;
      syncIslandEntries();
      host.syncTextPortals();
      host.finishCommit();
    };

    const reconcileMountedOnCommit = ({
      forceKeys,
      hadDocCommit,
      schemaChanged,
    }: PendingBlockFlowReconcile) => {
      if (!host.isActive() || mountedRows.size === 0) return;
      if (schemaChanged) {
        host.clearSpecCaches();
      }

      const snapshot = editor.read((state) => state.runtime.snapshot());
      const { children } = snapshot;
      const totalCount = children.length;
      const activeItemRole = itemRoleRef.current;
      const setSizeOrRoleChanged =
        totalCount !== lastTotalCount || activeItemRole !== lastItemRole;
      const expandedForceKeys = expandBlockFlowForceKeys(
        snapshot.index,
        forceKeys
      );
      const filterToForcedRows =
        !hadDocCommit && !schemaChanged && expandedForceKeys !== null;

      reconciler.resetNeedsSelectionExport();
      let ok = true;

      host.runOwned(() => {
        for (const [key, row] of mountedRows) {
          if (filterToForcedRows && !expandedForceKeys.has(key)) {
            if (setSizeOrRoleChanged) {
              syncVirtualRowAria(
                row.rowEl,
                row.index,
                totalCount,
                activeItemRole
              );
            }
            continue;
          }
          const livePath = snapshot.index.pathOf(key);

          if (!livePath || livePath.length !== 1) {
            reconciler.unbindSubtree(row.rec);
            if (row.rowEl.parentNode === viewportEl) {
              markDOMSyncMutationTarget(viewportEl, 'childList');
              row.rowEl.remove();
            }
            mountedRows.delete(key);
            reconciler.markNeedsSelectionExport();
            continue;
          }

          const nextIndex = livePath[0];
          const child = children[nextIndex];

          if (!child) continue;
          if (row.index !== nextIndex) {
            row.index = nextIndex;
            row.rowEl.setAttribute('data-index', String(nextIndex));
            if (activeItemRole !== null) {
              row.rowEl.setAttribute('aria-posinset', String(nextIndex + 1));
            }
          }
          if (setSizeOrRoleChanged) {
            syncVirtualRowAria(
              row.rowEl,
              row.index,
              totalCount,
              activeItemRole
            );
          }
          if (
            !reconcileMountedRow(
              row,
              child,
              nextIndex,
              totalCount,
              snapshot.index,
              schemaChanged,
              expandedForceKeys
            )
          ) {
            ok = false;

            return;
          }
        }
      });

      if (!ok) {
        host.triggerFallback();

        return;
      }

      lastTotalCount = totalCount;
      lastItemRole = activeItemRole;
      syncIslandEntries();
      host.syncTextPortals();
      host.finishCommit();
    };

    reconcileCommitRef.current = () => {
      if (!host.isActive()) return;
      if (host.hasBlockingStructuralDecorations()) {
        if (host.deferFallbackAfterComposition(true)) return;
        host.triggerFallback();

        return;
      }
      const pending = host.consumePendingReconcile();

      if (deferredViewportSync) {
        syncViewport(pending.schemaChanged, pending.forceKeys);

        return;
      }
      reconcileMountedOnCommit(pending);
    };
    syncViewportRef.current = syncViewport;
    syncViewport(false);

    const disposeSubscriptions = host.attachSubscriptions();

    return () => {
      syncViewportRef.current = null;
      reconcileCommitRef.current = null;
      disposeSubscriptions();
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
    itemRoleRef.current = itemRole;
    syncViewportRef.current?.(false);
  }, [foldedContinuationKeys, itemRole, viewportPlan]);

  const presentationRole = itemRole !== null ? 'presentation' : undefined;

  return (
    <div
      data-editor-virtualized-viewport="true"
      ref={viewportRef}
      role={presentationRole}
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
        role={presentationRole}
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
