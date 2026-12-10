import type { Descendant, EditorSnapshot, NodeKey, Path } from '../..';
import { lazyRootOf } from '../../core/change/lazy-root';
import { readSnapshotRootNodeKeys } from '../../core/snapshot-index';
import {
  type DOMCoverageSession,
  markDOMSyncMutationTarget,
} from '../../dom/internal';
import type { VirtualizedFlowItemRole } from '../editable/aria-roles';
import type { EditableDOMRuntime } from '../editable/editable-dom-runtime';
import type { useEditorContext } from '../hooks/use-editor-context';
import {
  findDirectRootChildForNodeKey,
  getDOMTextRenderRevision,
} from '../hooks/use-plite-node-ref';
import type { EditableViewportPlan } from '../viewport-plan';
import {
  alignBlockFlowChildNodes,
  getTailAnchor,
  type NativeChildRecord,
  type NativeElementRecord,
} from './editable-block-flow-dom';
import { expandBlockFlowForceKeys } from './editable-block-flow-host';
import {
  createReactIslandRecord,
  type NativeReactIslandRecord,
} from './editable-block-flow-islands';
import type { createBlockFlowReconciler } from './editable-block-flow-reconcile';
import { isTextDescendant } from './editable-block-flow-spec';

type MissingRange = EditableViewportPlan['missingRanges'][number];
type BlockFlowReconciler = ReturnType<typeof createBlockFlowReconciler>;

export type MountedTopLevelEntry = {
  index: number;
  measured: boolean;
  nodeKey: NodeKey;
  rec: NativeChildRecord;
  rowEl: HTMLDivElement | null;
};

export type RootIslandEntry = Readonly<{
  host: HTMLDivElement | null;
  nodeKey: NodeKey;
}>;

export const sameRootIslandEntries = (
  a: readonly RootIslandEntry[],
  b: readonly RootIslandEntry[]
) => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].nodeKey !== b[i].nodeKey || a[i].host !== b[i].host) return false;
  }

  return true;
};

type SpacerSlot = {
  anchorNodeKey: NodeKey | null;
  boundaryId: string;
  el: HTMLDivElement;
  endIndex: number;
  focusNodeKey: NodeKey | null;
  height: number;
  startIndex: number;
  unregister: (() => void) | null;
  visible: boolean;
};

export type BlockFlowSpacerPool = Readonly<{
  clear: () => void;
  sync: (missingRanges: readonly MissingRange[]) => HTMLDivElement[];
}>;

export const createBlockFlowSpacerPool = (
  doc: Document,
  rootEl: HTMLDivElement,
  getCoverage: () => DOMCoverageSession | null
): BlockFlowSpacerPool => {
  const slots: SpacerSlot[] = [];

  const registerSlotBoundary = (slot: SpacerSlot) => {
    slot.unregister?.();
    slot.unregister = null;
    const coverage = getCoverage();

    if (!coverage) return;

    slot.unregister = coverage.registerBoundary({
      anchor: { type: 'placeholder' },
      boundaryId: slot.boundaryId,
      copyPolicy: 'model',
      coveredPathRanges: [
        {
          anchor: [slot.startIndex] as Path,
          focus: [slot.endIndex] as Path,
        },
      ],
      coveredRuntimeRanges:
        slot.anchorNodeKey && slot.focusNodeKey
          ? [{ anchor: slot.anchorNodeKey, focus: slot.focusNodeKey }]
          : [],
      ownerNodeKey: null,
      ownerPath: [] as Path,
      reason: 'viewport-virtualization',
      selectionPolicy: 'materialize',
      state: 'virtualized',
      version: 1,
    });
  };

  const createSlot = (range: MissingRange): SpacerSlot => {
    const el = doc.createElement('div');

    el.setAttribute('aria-hidden', 'true');
    el.setAttribute('contenteditable', 'false');
    el.setAttribute('data-editor-dom-coverage-boundary', range.boundaryId);
    el.setAttribute('data-editor-dom-coverage-edge', 'owner');
    el.setAttribute('data-editor-root-chrome-ignore', 'true');
    el.setAttribute('data-editor-viewport-boundary', 'true');

    const height = Math.max(0, range.spacerHeight ?? 0);
    const visible = range.spacerHeight !== undefined && height > 0;

    if (visible) {
      el.setAttribute('data-editor-viewport-spacer', 'true');
      el.style.cssText = `height:${height}px;margin:0;padding:0;pointer-events:none;width:100%`;
    } else {
      el.hidden = true;
    }

    const slot: SpacerSlot = {
      anchorNodeKey: range.anchorNodeKey,
      boundaryId: range.boundaryId,
      el,
      endIndex: range.endIndex,
      focusNodeKey: range.focusNodeKey,
      height,
      startIndex: range.startIndex,
      unregister: null,
      visible,
    };

    registerSlotBoundary(slot);

    return slot;
  };

  const sync = (missingRanges: readonly MissingRange[]): HTMLDivElement[] => {
    const nextEls = new Array<HTMLDivElement>(missingRanges.length);

    for (let i = 0; i < missingRanges.length; i += 1) {
      const range = missingRanges[i];
      let slot = slots[i];

      if (!slot) {
        slot = createSlot(range);
        slots.push(slot);
      } else {
        const boundaryChanged =
          slot.boundaryId !== range.boundaryId ||
          slot.startIndex !== range.startIndex ||
          slot.endIndex !== range.endIndex ||
          slot.anchorNodeKey !== range.anchorNodeKey ||
          slot.focusNodeKey !== range.focusNodeKey;

        if (boundaryChanged) {
          slot.boundaryId = range.boundaryId;
          slot.startIndex = range.startIndex;
          slot.endIndex = range.endIndex;
          slot.anchorNodeKey = range.anchorNodeKey;
          slot.focusNodeKey = range.focusNodeKey;
          slot.el.setAttribute(
            'data-editor-dom-coverage-boundary',
            range.boundaryId
          );
          registerSlotBoundary(slot);
        }

        const height = Math.max(0, range.spacerHeight ?? 0);
        const visible = range.spacerHeight !== undefined && height > 0;

        if (visible !== slot.visible) {
          slot.visible = visible;
          slot.height = height;
          if (visible) {
            slot.el.hidden = false;
            slot.el.setAttribute('data-editor-viewport-spacer', 'true');
            slot.el.style.cssText = `height:${height}px;margin:0;padding:0;pointer-events:none;width:100%`;
          } else {
            slot.el.removeAttribute('data-editor-viewport-spacer');
            slot.el.style.cssText = '';
            slot.el.hidden = true;
          }
        } else if (visible && Math.abs(slot.height - height) > 0.01) {
          slot.height = height;
          slot.el.style.height = `${height}px`;
        }
      }

      nextEls[i] = slot.el;
    }

    while (slots.length > missingRanges.length) {
      const removed = slots.pop();

      if (!removed) break;
      removed.unregister?.();
      removed.unregister = null;
      if (removed.el.parentNode === rootEl) {
        markDOMSyncMutationTarget(rootEl, 'childList');
        removed.el.remove();
      }
    }

    return nextEls;
  };

  const clear = () => {
    while (slots.length > 0) {
      const removed = slots.pop();

      if (!removed) break;
      removed.unregister?.();
      removed.unregister = null;
      if (removed.el.parentNode === rootEl) {
        markDOMSyncMutationTarget(rootEl, 'childList');
        removed.el.remove();
      }
    }
  };

  return { clear, sync };
};

const createItemRoleWrapper = (
  doc: Document,
  nodeKey: NodeKey,
  index: number,
  totalCount: number,
  itemRole: VirtualizedFlowItemRole,
  isVirtualized: boolean
): HTMLDivElement => {
  const rowEl = doc.createElement('div');

  rowEl.setAttribute('role', itemRole);
  rowEl.setAttribute('aria-posinset', String(index + 1));
  rowEl.setAttribute('aria-setsize', String(totalCount));
  rowEl.setAttribute('data-editor-virtualized-item-key', nodeKey);
  if (isVirtualized) {
    rowEl.setAttribute('data-index', String(index));
  }

  return rowEl;
};

const syncItemRoleWrapper = (
  rowEl: HTMLDivElement,
  index: number,
  totalCount: number,
  itemRole: VirtualizedFlowItemRole,
  isVirtualized: boolean
) => {
  if (rowEl.getAttribute('role') !== itemRole) {
    rowEl.setAttribute('role', itemRole);
  }
  const posInset = String(index + 1);

  if (rowEl.getAttribute('aria-posinset') !== posInset) {
    rowEl.setAttribute('aria-posinset', posInset);
  }
  const setSize = String(totalCount);

  if (rowEl.getAttribute('aria-setsize') !== setSize) {
    rowEl.setAttribute('aria-setsize', setSize);
  }
  if (isVirtualized) {
    const idx = String(index);

    if (rowEl.getAttribute('data-index') !== idx) {
      rowEl.setAttribute('data-index', idx);
    }
  } else if (rowEl.hasAttribute('data-index')) {
    rowEl.removeAttribute('data-index');
  }
};

const syncDirectBlockIndexAttr = (
  el: HTMLElement | null,
  index: number,
  isVirtualized: boolean
) => {
  if (!el) return;
  if (isVirtualized) {
    const idx = String(index);

    if (el.getAttribute('data-index') !== idx) {
      el.setAttribute('data-index', idx);
    }
  } else if (el.hasAttribute('data-index')) {
    el.removeAttribute('data-index');
  }
};

const getMountedRootElement = (
  entry: MountedTopLevelEntry,
  rootEl: HTMLDivElement
): HTMLElement | null => {
  if (entry.rowEl) return entry.rowEl;
  const { rec } = entry;

  if (rec.kind === 'react-island' && rec.dom && rec.dom.parentNode !== rootEl) {
    return null;
  }

  return rec.dom;
};

export const buildOrderedRootElements = (
  plan: EditableViewportPlan | null,
  entries: readonly MountedTopLevelEntry[],
  spacers: readonly HTMLDivElement[],
  rootEl: HTMLDivElement
): HTMLElement[] => {
  const result: HTMLElement[] = [];

  if (!plan) {
    for (const entry of entries) {
      const dom = getMountedRootElement(entry, rootEl);

      if (dom) result.push(dom);
    }

    return result;
  }

  let missingIdx = 0;
  let itemIdx = 0;

  while (missingIdx < plan.missingRanges.length || itemIdx < entries.length) {
    const range = plan.missingRanges[missingIdx];
    const entry = entries[itemIdx];

    if (range && (!entry || range.startIndex < entry.index)) {
      const spacer = spacers[missingIdx];

      if (spacer) result.push(spacer);
      missingIdx += 1;
    } else if (entry) {
      const dom = getMountedRootElement(entry, rootEl);

      if (dom) result.push(dom);
      itemIdx += 1;
    }
  }

  return result;
};

export const alignOrderedRootChildren = (
  doc: Document,
  rootEl: HTMLDivElement,
  orderedElements: readonly HTMLElement[],
  tailAnchor: ChildNode | null
): boolean => {
  let cursor: ChildNode | null = tailAnchor;
  let movedExisting = false;
  let i = orderedElements.length - 1;

  while (i >= 0) {
    const el = orderedElements[i];

    if (el.parentNode === rootEl && el.nextSibling === cursor) {
      cursor = el;
      i -= 1;
      continue;
    }

    if (el.parentNode !== rootEl) {
      let start = i;

      while (start > 0 && orderedElements[start - 1].parentNode !== rootEl) {
        start -= 1;
      }
      markDOMSyncMutationTarget(rootEl, 'childList');
      if (start === i) {
        if (cursor) cursor.before(el);
        else rootEl.append(el);
      } else {
        const frag = doc.createDocumentFragment();

        for (let k = start; k <= i; k += 1) {
          frag.appendChild(orderedElements[k]);
        }
        if (cursor) cursor.before(frag);
        else rootEl.append(frag);
      }
      cursor = orderedElements[start];
      i = start - 1;
      continue;
    }

    markDOMSyncMutationTarget(rootEl, 'childList');
    movedExisting = true;
    if (cursor) cursor.before(el);
    else rootEl.append(el);
    cursor = el;
    i -= 1;
  }

  return movedExisting;
};

const readSnapshotNodeAtPath = (
  snapshot: EditorSnapshot,
  path: Path
): Descendant | null => {
  if (path.length === 0) return null;
  const nextDocIndex = lazyRootOf(snapshot, 'children') ?? null;
  let cur: Descendant | undefined = (
    nextDocIndex ? nextDocIndex.child(path[0]) : snapshot.children[path[0]]
  ) as Descendant | undefined;

  for (let i = 1; i < path.length && cur && !isTextDescendant(cur); i += 1) {
    cur = cur.children[path[i]];
  }

  return cur ?? null;
};

export const reconcileWindowedTopLevel = ({
  activeItemRole,
  canUseReactIslands,
  doc,
  editableRuntime,
  editor,
  folded,
  forceCheckSchema,
  forceKeys,
  forcePlaceholderZero,
  islandRecordsByKey,
  mountedEntries,
  plan,
  reconciler,
  rootEl,
  runOwned,
  spacerPool,
  trustIdenticalChildKeys = false,
}: Readonly<{
  activeItemRole: VirtualizedFlowItemRole | null;
  canUseReactIslands: boolean;
  doc: Document;
  editableRuntime: EditableDOMRuntime | null;
  editor: ReturnType<typeof useEditorContext>;
  folded: ReadonlySet<NodeKey>;
  forceCheckSchema: boolean;
  forceKeys: ReadonlySet<NodeKey> | null;
  forcePlaceholderZero: boolean;
  islandRecordsByKey: Map<NodeKey, NativeReactIslandRecord>;
  mountedEntries: Map<NodeKey, MountedTopLevelEntry>;
  plan: EditableViewportPlan | null;
  reconciler: BlockFlowReconciler;
  rootEl: HTMLDivElement;
  runOwned: <T>(fn: () => T) => T;
  spacerPool: BlockFlowSpacerPool;
  trustIdenticalChildKeys?: boolean;
}>): Readonly<{
  activeSpacerEls: HTMLDivElement[];
  enteredForMeasure: HTMLElement[];
  islandMutated: boolean;
  nextOrdered: MountedTopLevelEntry[];
  nextRootIslands: RootIslandEntry[];
  ok: boolean;
}> => {
  const isVirtualized = plan !== null;
  const snapshot = editor.read((state) => state.runtime.snapshot());
  const lazyIndex = lazyRootOf(snapshot, 'children') ?? null;
  const totalCount = lazyIndex ? lazyIndex.size : snapshot.children.length;
  const rootKeys =
    plan === null ? readSnapshotRootNodeKeys(snapshot.index) : null;
  const expandedForceKeys = expandBlockFlowForceKeys(snapshot.index, forceKeys);

  const targetItems: Array<{ index: number; nodeKey: NodeKey }> = [];
  const nextKeys = new Set<NodeKey>();

  if (plan) {
    for (const item of plan.items) {
      if (folded.has(item.nodeKey)) continue;
      const livePath = snapshot.index.pathOf(item.nodeKey);

      if (!livePath || livePath.length !== 1) continue;
      targetItems.push({ index: livePath[0], nodeKey: item.nodeKey });
      nextKeys.add(item.nodeKey);
    }
    targetItems.sort((a, b) => a.index - b.index);
  } else {
    for (let i = 0; i < totalCount; i += 1) {
      const key = rootKeys ? rootKeys[i] : snapshot.index.keyAt([i] as Path);

      if (!key || folded.has(key)) continue;
      targetItems.push({ index: i, nodeKey: key });
      nextKeys.add(key);
    }
  }

  reconciler.resetNeedsSelectionExport();
  let ok = true;
  let islandMutated = false;
  const enteredForMeasure: HTMLElement[] = [];
  const nextOrdered: MountedTopLevelEntry[] = [];
  const nextRootIslands: RootIslandEntry[] = [];
  let activeSpacerEls: HTMLDivElement[] = [];

  runOwned(() => {
    for (const [key, entry] of mountedEntries) {
      if (!nextKeys.has(key)) {
        reconciler.unbindSubtree(entry.rec);
        const domToRemove =
          entry.rowEl ??
          (entry.rec.kind !== 'react-island' ? entry.rec.dom : null);

        if (domToRemove && domToRemove.parentNode === rootEl) {
          markDOMSyncMutationTarget(rootEl, 'childList');
          domToRemove.remove();
        }
        mountedEntries.delete(key);
      }
    }

    for (const { index, nodeKey } of targetItems) {
      const child = (
        lazyIndex ? lazyIndex.child(index) : snapshot.children[index]
      ) as Descendant | undefined;

      if (!child) continue;
      const isLast = index === totalCount - 1;
      const isSingleChild = totalCount === 1;
      const forceIsland = forcePlaceholderZero && index === 0;
      const existing = mountedEntries.get(nodeKey);

      if (existing) {
        if (activeItemRole !== null && !existing.rowEl) {
          const rowEl = createItemRoleWrapper(
            doc,
            nodeKey,
            index,
            totalCount,
            activeItemRole,
            isVirtualized
          );

          if (existing.rec.kind !== 'react-island' && existing.rec.dom) {
            syncDirectBlockIndexAttr(existing.rec.dom, index, false);
            rowEl.appendChild(existing.rec.dom);
          }
          existing.rowEl = rowEl;
          existing.measured = false;
        } else if (activeItemRole === null && existing.rowEl) {
          if (
            existing.rec.dom &&
            existing.rec.dom.parentNode === existing.rowEl
          ) {
            existing.rowEl.before(existing.rec.dom);
          }
          if (existing.rowEl.parentNode === rootEl) {
            markDOMSyncMutationTarget(rootEl, 'childList');
            existing.rowEl.remove();
          }
          existing.rowEl = null;
          existing.measured = false;
        }

        if (existing.rec.kind === 'react-island') {
          const container = existing.rowEl ?? rootEl;

          if (existing.rec.dom && existing.rec.dom.parentNode !== container) {
            existing.rec.dom = findDirectRootChildForNodeKey(
              editor,
              container,
              existing.rec.nodeKey
            );
            existing.measured = false;
          }
        }

        existing.index = index;
        if (existing.rowEl && activeItemRole !== null) {
          syncItemRoleWrapper(
            existing.rowEl,
            index,
            totalCount,
            activeItemRole,
            isVirtualized
          );
        } else {
          syncDirectBlockIndexAttr(existing.rec.dom, index, isVirtualized);
        }

        const curRevision = getDOMTextRenderRevision(editor, [nodeKey]);
        const unchangedExisting =
          !forceCheckSchema &&
          !forceIsland &&
          !expandedForceKeys?.has(nodeKey) &&
          (trustIdenticalChildKeys || existing.rec.kind !== 'element') &&
          existing.rec.node === child &&
          existing.rec.isLast === isLast &&
          existing.rec.isSingleChild === isSingleChild &&
          existing.rec.ownRenderRevision === curRevision;

        if (!unchangedExisting) {
          const prevKind = existing.rec.kind;
          const prevDom = existing.rec.dom;
          const container = existing.rowEl ?? rootEl;
          const nextRec = reconciler.withTrustKeys(
            trustIdenticalChildKeys,
            () =>
              reconciler.reconcileSingleRecord({
                appendReplacementToContainer: Boolean(existing.rowEl),
                child,
                childKey: nodeKey,
                childPath: [index] as Path,
                contentHost: container,
                curRenderRevision: curRevision,
                forceCheckSchema,
                forceIsland,
                forceKeys: expandedForceKeys,
                isForced: Boolean(expandedForceKeys?.has(nodeKey)),
                isLast,
                isRootLevel: true,
                isSingleChild,
                lease: editableRuntime?.compositionLease,
                parentElement: null,
                prevRec: existing.rec,
                snapshotIndex: snapshot.index,
              })
          );

          if (!nextRec) {
            ok = false;

            return;
          }
          existing.rec = nextRec;
          if (prevKind === 'react-island' || nextRec.kind === 'react-island') {
            islandMutated = true;
          }
          if (!existing.rowEl) {
            syncDirectBlockIndexAttr(nextRec.dom, index, isVirtualized);
            if (nextRec.dom !== prevDom) existing.measured = false;
          }
        }

        if (isVirtualized && !existing.measured) {
          const targetEl = existing.rowEl ?? existing.rec.dom;

          if (targetEl) {
            enteredForMeasure.push(targetEl);
            existing.measured = true;
          }
        } else if (!isVirtualized) {
          existing.measured = false;
        }

        if (existing.rec.kind === 'react-island') {
          nextRootIslands.push({ host: existing.rowEl, nodeKey });
        }
        nextOrdered.push(existing);
        continue;
      }

      const curRevision = getDOMTextRenderRevision(editor, [nodeKey]);
      const built = forceIsland
        ? null
        : reconciler.buildRecord(
            child,
            nodeKey,
            [index] as Path,
            isLast,
            isSingleChild,
            null,
            snapshot.index
          );
      const rec =
        built ??
        (canUseReactIslands
          ? createReactIslandRecord(
              islandRecordsByKey,
              child,
              nodeKey,
              isLast,
              isSingleChild,
              curRevision,
              null
            )
          : null);

      if (!rec) {
        ok = false;

        return;
      }

      let rowEl: HTMLDivElement | null = null;
      let measured = false;

      if (activeItemRole !== null) {
        rowEl = createItemRoleWrapper(
          doc,
          nodeKey,
          index,
          totalCount,
          activeItemRole,
          isVirtualized
        );
        if (rec.kind !== 'react-island') {
          rowEl.appendChild(rec.dom);
        }
        if (isVirtualized) {
          enteredForMeasure.push(rowEl);
          measured = true;
        }
      } else if (rec.kind !== 'react-island') {
        syncDirectBlockIndexAttr(rec.dom, index, isVirtualized);
        if (isVirtualized) {
          enteredForMeasure.push(rec.dom);
          measured = true;
        }
      }

      const entry: MountedTopLevelEntry = {
        index,
        measured,
        nodeKey,
        rec,
        rowEl,
      };

      mountedEntries.set(nodeKey, entry);
      nextOrdered.push(entry);
      if (rec.kind === 'react-island') {
        islandMutated = true;
        nextRootIslands.push({ host: rowEl, nodeKey });
      }
    }

    if (!ok) return;

    activeSpacerEls = plan ? spacerPool.sync(plan.missingRanges) : [];
    if (!plan) spacerPool.clear();

    const orderedDOM = buildOrderedRootElements(
      plan,
      nextOrdered,
      activeSpacerEls,
      rootEl
    );

    if (
      alignOrderedRootChildren(doc, rootEl, orderedDOM, getTailAnchor(rootEl))
    ) {
      reconciler.markNeedsSelectionExport();
    }
  });

  return {
    activeSpacerEls,
    enteredForMeasure,
    islandMutated,
    nextOrdered,
    nextRootIslands,
    ok,
  };
};

export const pruneBlockFlowIslandsBeforeCommit = ({
  activeRootIslands,
  hasActiveNestedIslands,
  islandRecordsByKey,
  snapshot,
}: Readonly<{
  activeRootIslands: readonly RootIslandEntry[];
  hasActiveNestedIslands: boolean;
  islandRecordsByKey: Map<NodeKey, NativeReactIslandRecord>;
  snapshot: EditorSnapshot;
}>): Readonly<{
  prunedRootIslands: RootIslandEntry[] | null;
  removedNested: boolean;
}> => {
  let prunedRootIslands: RootIslandEntry[] | null = null;

  if (activeRootIslands.length > 0) {
    for (let idx = 0; idx < activeRootIslands.length; idx += 1) {
      const entry = activeRootIslands[idx];
      const path = snapshot.index.pathOf(entry.nodeKey);
      const rec = islandRecordsByKey.get(entry.nodeKey);
      const liveNode =
        path && path.length === 1
          ? readSnapshotNodeAtPath(snapshot, path)
          : null;
      const prevType =
        rec && !isTextDescendant(rec.node) ? rec.node.type : undefined;
      const nextType =
        liveNode && !isTextDescendant(liveNode) ? liveNode.type : undefined;

      if (!liveNode || prevType !== nextType) {
        if (!prunedRootIslands) {
          prunedRootIslands = activeRootIslands.slice(0, idx);
        }
        continue;
      }
      if (prunedRootIslands) prunedRootIslands.push(entry);
    }
  }

  let removedNested = false;

  if (hasActiveNestedIslands) {
    for (const [key, rec] of islandRecordsByKey) {
      if (!rec.parentElement) continue;
      const path = snapshot.index.pathOf(key);
      const liveNode = path ? readSnapshotNodeAtPath(snapshot, path) : null;
      const prevType = !isTextDescendant(rec.node) ? rec.node.type : undefined;
      const nextType =
        liveNode && !isTextDescendant(liveNode) ? liveNode.type : undefined;

      if (!liveNode || prevType !== nextType) {
        islandRecordsByKey.delete(key);
        removedNested = true;
      }
    }
  }

  return { prunedRootIslands, removedNested };
};

export const resolveBlockFlowIslandsAfterCommit = ({
  editor,
  isWindowedOrWrapped,
  islandRecordsByKey,
  mountedEntries,
  plan,
  rootEl,
}: Readonly<{
  editor: ReturnType<typeof useEditorContext>;
  isWindowedOrWrapped: boolean;
  islandRecordsByKey: ReadonlyMap<NodeKey, NativeReactIslandRecord>;
  mountedEntries: ReadonlyMap<NodeKey, MountedTopLevelEntry>;
  plan: EditableViewportPlan | null;
  rootEl: HTMLDivElement;
}>): Readonly<{
  newlyMeasuredIslands: HTMLElement[];
  ok: boolean;
  touchedNestedParents: Set<NativeElementRecord>;
}> => {
  const newlyMeasuredIslands: HTMLElement[] = [];
  const touchedNestedParents = new Set<NativeElementRecord>();

  for (const rec of islandRecordsByKey.values()) {
    if (rec.parentElement) {
      const container = rec.parentElement.contentHost;

      if (!rec.dom || rec.dom.parentNode !== container) {
        const resolved = findDirectRootChildForNodeKey(
          editor,
          container,
          rec.nodeKey
        );

        if (!resolved) {
          return { newlyMeasuredIslands, ok: false, touchedNestedParents };
        }
        rec.dom = resolved;
      }
      touchedNestedParents.add(rec.parentElement);
      continue;
    }

    if (isWindowedOrWrapped) {
      const entry = mountedEntries.get(rec.nodeKey);

      if (!entry) continue;
      const container = entry.rowEl ?? rootEl;

      if (!rec.dom || rec.dom.parentNode !== container) {
        const resolved = findDirectRootChildForNodeKey(
          editor,
          container,
          rec.nodeKey
        );

        if (!resolved) {
          return { newlyMeasuredIslands, ok: false, touchedNestedParents };
        }
        rec.dom = resolved;
        if (!entry.rowEl && plan) {
          syncDirectBlockIndexAttr(resolved, entry.index, true);
          if (!entry.measured) {
            newlyMeasuredIslands.push(resolved);
            entry.measured = true;
          }
        }
      }
    } else if (!rec.dom || rec.dom.parentNode !== rootEl) {
      const resolved = findDirectRootChildForNodeKey(
        editor,
        rootEl,
        rec.nodeKey
      );

      if (!resolved) {
        return { newlyMeasuredIslands, ok: false, touchedNestedParents };
      }
      rec.dom = resolved;
    }
  }

  return { newlyMeasuredIslands, ok: true, touchedNestedParents };
};

export const alignResolvedNestedParents = (
  touchedNestedParents: ReadonlySet<NativeElementRecord>
) => {
  for (const parent of touchedNestedParents) {
    alignBlockFlowChildNodes(parent.contentHost, parent.children, 0, 0, null);
  }
};

export const populateWindowedEntriesFromFlat = (
  mountedEntries: Map<NodeKey, MountedTopLevelEntry>,
  topRecords: readonly NativeChildRecord[]
): MountedTopLevelEntry[] => {
  mountedEntries.clear();
  for (let i = 0; i < topRecords.length; i += 1) {
    const rec = topRecords[i];

    mountedEntries.set(rec.nodeKey, {
      index: i,
      measured: false,
      nodeKey: rec.nodeKey,
      rec,
      rowEl: null,
    });
  }

  return Array.from(mountedEntries.values());
};

export const unwrapWindowedEntriesToFlat = (
  rootEl: HTMLElement,
  orderedEntries: readonly MountedTopLevelEntry[]
): NativeChildRecord[] => {
  const carried: NativeChildRecord[] = [];

  for (const entry of orderedEntries) {
    if (entry.rowEl) {
      if (entry.rec.dom && entry.rec.dom.parentNode === entry.rowEl) {
        entry.rowEl.before(entry.rec.dom);
      }
      if (entry.rowEl.parentNode === rootEl) {
        markDOMSyncMutationTarget(rootEl, 'childList');
        entry.rowEl.remove();
      }
    }
    syncDirectBlockIndexAttr(entry.rec.dom, entry.index, false);
    carried.push(entry.rec);
  }

  return carried;
};
