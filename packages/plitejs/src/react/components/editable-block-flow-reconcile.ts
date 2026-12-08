import type React from 'react';

import type { Descendant, Element as ElementNode, NodeKey, Path } from '../..';
import type { DocumentIndex } from '../../core/change/document-index';
import { markDOMSyncMutationTarget } from '../../dom/internal';
import type {
  NativeDOMElementSpec,
  NativeDOMLeafSpec,
} from '../../internal/dom-text-sync';
import type { useDecorationManager } from '../decoration-context';
import type { EditableDOMRuntime } from '../editable/editable-dom-runtime';
import { readPathByNodeKey } from '../editable/runtime-live-state';
import type { useEditorContext } from '../hooks/use-editor-context';
import {
  getDOMTextRenderRevision,
  getEditorTextRenderRevisionMap,
  type NativeNodeBinder,
} from '../hooks/use-plite-node-ref';
import { applyNodeDecorationsToElement } from '../node-decoration-host';
import {
  reconcileBlockFlowRootDelta,
  removeBlockFlowRecordRange,
  type RootDeltaReconcileResult,
} from './editable-block-flow-delta';
import {
  alignBlockFlowChildNodes,
  applyElementSpec,
  applyStyleObject,
  type BlockFlowRenderers,
  disposeTextFlowRecord as disposeFlowRecord,
  EMPTY_DECORATION_SLICES,
  type NativeChildRecord,
  type NativeElementRecord,
  type NativeTextFlowRecord,
  type NativeTextLeafRecord,
  populateTextSpan,
  sameDrawnChildKeys,
  scanUnchangedBlockFlowEdges,
  specsEqual,
  syncElementDirection,
  syncElementRenderedAttributes,
  unbindBlockFlowSubtree,
} from './editable-block-flow-dom';
import {
  createReactIslandRecord,
  mountBlockFlowTextFlow,
  mountOrUpdateTextStructuralPortal,
  type NativeReactIslandRecord,
  reconcileElementTextFlow,
  resolveTextStructuralPortalKeys,
  updateBlockFlowTextLeafRecord,
} from './editable-block-flow-islands';
import {
  createBlockFlowSpecResolver,
  isTextDescendant,
} from './editable-block-flow-probe';

export type BlockFlowReconcilerContext = Readonly<{
  binder: NativeNodeBinder;
  canUseReactIslands?: boolean;
  decorationStore: ReturnType<typeof useDecorationManager>;
  doc: Document;
  editableRuntime: EditableDOMRuntime | null;
  editor: ReturnType<typeof useEditorContext>;
  elementRecordsByKey: Map<NodeKey, NativeElementRecord>;
  elementSpecCache: Map<string, NativeDOMElementSpec | null>;
  getNodeRenderedAttributes:
    | ((nodeKey: NodeKey) => Readonly<Record<string, unknown>> | null)
    | null;
  islandRecordsByKey: Map<NodeKey, NativeReactIslandRecord>;
  leafSpecCache: Map<string, NativeDOMLeafSpec | null>;
  renderersRef: React.RefObject<BlockFlowRenderers>;
  textFlowByNodeKey: Map<NodeKey, NativeTextFlowRecord>;
  textLeafRecordsByKey: Map<NodeKey, NativeTextLeafRecord>;
}>;

export const createBlockFlowReconciler = (ctx: BlockFlowReconcilerContext) => {
  const {
    binder,
    canUseReactIslands = false,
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
  } = ctx;

  const { canElementUseRetainedTextFlow, resolveElementSpec, resolveLeafSpec } =
    createBlockFlowSpecResolver({
      editor,
      elementSpecCache,
      getRenderers: () => renderersRef.current,
      leafSpecCache,
    });

  const disposeTextFlowRecord = (tf: NativeTextFlowRecord) =>
    disposeFlowRecord(textFlowByNodeKey, tf);
  const unbindSubtree = (rec: NativeChildRecord) =>
    unbindBlockFlowSubtree(ctx, rec);

  let inBatchedInitialMount = false;
  const mountTextFlowOnElement = (
    rec: NativeElementRecord,
    parentPath: Path,
    drawnChildren: readonly Descendant[],
    heldChildKeys: readonly NodeKey[] | null,
    snapshotIndex: Readonly<{ keyAt: (p: Path) => NodeKey | null }>
  ): boolean =>
    mountBlockFlowTextFlow({
      decorationStore,
      doc,
      drawnChildren,
      editableRuntime,
      editor,
      heldChildKeys,
      inBatchedInitialMount,
      parentPath,
      rec,
      snapshotIndex,
      textFlowByNodeKey,
    });

  let needsSelectionExport = false;
  const buildRecord = (
    node: Descendant,
    nodeKey: NodeKey,
    path: Path,
    isLast: boolean,
    isSingleChild: boolean,
    parentElement: NativeElementRecord | null,
    snapshotIndex: Readonly<{ keyAt: (p: Path) => NodeKey | null }>
  ): NativeElementRecord | NativeTextLeafRecord | null => {
    const ownRenderRevision = getDOMTextRenderRevision(editor, [nodeKey]);

    if (isTextDescendant(node)) {
      const leafSpec = resolveLeafSpec(node);

      if (!leafSpec) return null;

      const span = doc.createElement('span');

      span.setAttribute('data-editor-node', 'text');
      binder.bind(span, node, nodeKey);
      needsSelectionExport = true;
      editableRuntime?.renderContract.noteBind(nodeKey);

      const decorations =
        decorationStore?.getNodeSnapshot(nodeKey) ?? EMPTY_DECORATION_SLICES;
      const parentIsInline = parentElement?.isInline ?? false;
      const fastTextNode = populateTextSpan(
        doc,
        renderersRef.current,
        span,
        node,
        leafSpec,
        decorations,
        isLast,
        isSingleChild,
        parentIsInline,
        false,
        parentElement?.node ?? null
      );

      const rec: NativeTextLeafRecord = {
        dom: span,
        fastTextNode,
        isLast,
        isSingleChild,
        kind: 'text-leaf',
        node,
        nodeKey,
        ownRenderRevision,
        parentElement,
        parentIsInline,
      };

      textLeafRecordsByKey.set(nodeKey, rec);

      return rec;
    }

    const resolved = resolveElementSpec(node);

    if (!resolved) return null;

    const { isInline, spec } = resolved;
    const el = doc.createElement(spec.tag);

    el.setAttribute('data-editor-node', 'element');
    if (isInline) {
      el.setAttribute('data-editor-inline', 'true');
    }
    applyElementSpec(el, spec);
    binder.bind(el, node, nodeKey);
    needsSelectionExport = true;
    editableRuntime?.renderContract.noteBind(nodeKey);

    let contentHost: HTMLElement = el;

    if (spec.wrapperTags) {
      for (let w = 0; w < spec.wrapperTags.length; w += 1) {
        const wrapper = doc.createElement(spec.wrapperTags[w]);
        const wCls = spec.wrapperClassNames?.[w];
        const wAttrs = spec.wrapperAttrs?.[w];
        const wStyle = spec.wrapperStyles?.[w];

        if (wCls) wrapper.className = wCls;
        if (wStyle) applyStyleObject(wrapper, wStyle);
        if (wAttrs) {
          for (const k of Object.keys(wAttrs)) {
            wrapper.setAttribute(k, wAttrs[k]);
          }
        }
        contentHost.appendChild(wrapper);
        contentHost = wrapper;
      }
    }

    const rec: NativeElementRecord = {
      appliedRenderedAttrs: null,
      children: [],
      contentHost,
      dir: undefined,
      dom: el,
      hasNodeDecorations: false,
      isInline,
      isLast,
      isSingleChild,
      kind: 'element',
      node,
      nodeKey,
      ownRenderRevision,
      parentElement,
      portalChildKeys: null,
      portalHost: null,
      spec,
      textFlow: null,
    };

    syncElementDirection(editor, rec, node);

    if (decorationStore?.hasSources()) {
      const nodeDecs = decorationStore.getNodeDecorationsSnapshot(nodeKey);

      if (nodeDecs.length > 0) {
        applyNodeDecorationsToElement(el, nodeDecs);
        rec.hasNodeDecorations = true;
      }
    }

    if (getNodeRenderedAttributes) {
      const viewAttrs = getNodeRenderedAttributes(nodeKey);

      if (viewAttrs) {
        rec.appliedRenderedAttrs = syncElementRenderedAttributes(
          el,
          spec,
          null,
          viewAttrs
        );
      }
    }

    const held =
      editableRuntime?.compositionLease?.heldChildren(nodeKey) ?? null;
    const drawnChildren = held?.children ?? node.children;
    const heldChildKeys = held?.childKeys ?? null;
    const portalKeys = resolveTextStructuralPortalKeys({
      canUseReactIslands,
      decorationStore,
      drawnChildren,
      heldChildKeys,
      parentPath: path,
      snapshotIndex,
    });

    if (portalKeys) {
      mountOrUpdateTextStructuralPortal({
        disposeTextFlowRecord,
        doc,
        markMutation: false,
        portalKeys,
        rec,
        unbindSubtree,
      });
    } else if (canElementUseRetainedTextFlow(drawnChildren)) {
      if (
        !mountTextFlowOnElement(
          rec,
          path,
          drawnChildren,
          heldChildKeys,
          snapshotIndex
        )
      ) {
        unbindSubtree(rec);

        return null;
      }
    } else {
      const childCount = drawnChildren.length;
      const childRecords = new Array<NativeChildRecord>(childCount);

      for (let i = 0; i < childCount; i += 1) {
        const child = drawnChildren[i];
        const childPath = [...path, i] as Path;
        const childKey = heldChildKeys
          ? heldChildKeys[i]
          : snapshotIndex.keyAt(childPath);

        if (!childKey) {
          for (let j = 0; j < i; j += 1) unbindSubtree(childRecords[j]);
          binder.unbind(el, node, nodeKey);

          return null;
        }

        const childRec = buildRecord(
          child,
          childKey,
          childPath,
          i === childCount - 1,
          childCount === 1,
          rec,
          snapshotIndex
        );

        if (!childRec) {
          for (let j = 0; j < i; j += 1) unbindSubtree(childRecords[j]);
          binder.unbind(el, node, nodeKey);

          return null;
        }
        childRecords[i] = childRec;
        contentHost.appendChild(childRec.dom);
      }
      rec.children = childRecords;
    }

    elementRecordsByKey.set(nodeKey, rec);

    return rec;
  };

  const reconcileElementInterior = (
    rec: NativeElementRecord,
    nextElement: ElementNode,
    parentPath: Path,
    snapshotIndex: Readonly<{ keyAt: (p: Path) => NodeKey | null }>,
    forceCheckSchema: boolean,
    forceKeys: ReadonlySet<NodeKey> | null
  ): boolean => {
    const lease = editableRuntime?.compositionLease;
    const held = lease?.heldChildren(rec.nodeKey) ?? null;
    const drawnChildren = held?.children ?? nextElement.children;
    const heldChildKeys = held?.childKeys ?? null;

    if (
      lease?.keepsDrawn(rec.nodeKey) &&
      getDOMTextRenderRevision(editor, [rec.nodeKey]) ===
        rec.ownRenderRevision &&
      (!held || sameDrawnChildKeys(rec, held.childKeys))
    ) {
      return true;
    }

    const compositionPinsFlow = Boolean(
      rec.textFlow &&
      (lease?.keepsDrawn(rec.nodeKey) || editableRuntime?.state.isComposing)
    );
    const portalKeys = compositionPinsFlow
      ? null
      : resolveTextStructuralPortalKeys({
          canUseReactIslands,
          decorationStore,
          drawnChildren,
          heldChildKeys,
          parentPath,
          snapshotIndex,
        });

    if (portalKeys) {
      if (
        mountOrUpdateTextStructuralPortal({
          disposeTextFlowRecord,
          doc,
          markMutation: true,
          portalKeys,
          rec,
          unbindSubtree,
        })
      ) {
        needsSelectionExport = true;
      }

      return true;
    }

    if (rec.portalHost) {
      if (rec.portalHost.parentNode === rec.contentHost) {
        markDOMSyncMutationTarget(rec.contentHost, 'childList');
        rec.portalHost.remove();
      }
      rec.portalHost = null;
      rec.portalChildKeys = null;
      needsSelectionExport = true;
    }

    const wantsTextFlow = canElementUseRetainedTextFlow(drawnChildren);

    if (wantsTextFlow) {
      const flowResult = reconcileElementTextFlow({
        decorationStore,
        disposeTextFlowRecord,
        doc,
        drawnChildren,
        editableRuntime,
        editor,
        forceCheckSchema,
        forceKeys,
        heldChildKeys,
        parentPath,
        rec,
        snapshotIndex,
        textFlowByNodeKey,
        unbindSubtree,
      });

      if (flowResult.mutated) needsSelectionExport = true;

      return flowResult.ok;
    }

    if (rec.textFlow) {
      const oldTf = rec.textFlow;

      rec.textFlow = null;
      disposeTextFlowRecord(oldTf);
      if (oldTf.dom.parentNode === rec.contentHost) {
        markDOMSyncMutationTarget(rec.contentHost, 'childList');
        oldTf.dom.remove();
      }
      needsSelectionExport = true;
    }

    const updatedKids = reconcileChildren(
      rec.contentHost,
      rec.children,
      drawnChildren,
      parentPath,
      rec,
      snapshotIndex,
      heldChildKeys,
      null,
      forceCheckSchema,
      forceKeys
    );

    if (!updatedKids) return false;
    rec.children = updatedKids;

    return true;
  };

  const reconcileSingleRecord = ({
    appendReplacementToContainer = false,
    child,
    childKey,
    childPath,
    contentHost,
    curRenderRevision,
    forceCheckSchema,
    forceKeys,
    isForced,
    isHeldDetached = false,
    isLast,
    isRootLevel,
    isSingleChild,
    lease,
    parentElement,
    prevRec,
    snapshotIndex,
  }: Readonly<{
    appendReplacementToContainer?: boolean;
    child: Descendant;
    childKey: NodeKey;
    childPath: Path;
    contentHost: HTMLElement;
    curRenderRevision: number;
    forceCheckSchema: boolean;
    forceKeys: ReadonlySet<NodeKey> | null;
    isForced: boolean;
    isHeldDetached?: boolean;
    isLast: boolean;
    isRootLevel: boolean;
    isSingleChild: boolean;
    lease: EditableDOMRuntime['compositionLease'] | undefined;
    parentElement: NativeElementRecord | null;
    prevRec: NativeChildRecord | undefined;
    snapshotIndex: Readonly<{ keyAt: (p: Path) => NodeKey | null }>;
  }>): NativeChildRecord | null => {
    if (prevRec?.kind === 'react-island') {
      const prevType = !isTextDescendant(prevRec.node)
        ? prevRec.node.type
        : undefined;
      const nextType = !isTextDescendant(child) ? child.type : undefined;

      if (!forceCheckSchema && prevType === nextType) {
        prevRec.node = child;
        prevRec.isLast = isLast;
        prevRec.isSingleChild = isSingleChild;
        prevRec.ownRenderRevision = curRenderRevision;

        return prevRec;
      }
      unbindSubtree(prevRec);
    } else if (prevRec) {
      if (isHeldDetached) {
        binder.unbind(prevRec.dom, prevRec.node, prevRec.nodeKey);
        needsSelectionExport = true;

        return prevRec;
      }

      const revisionChanged = curRenderRevision !== prevRec.ownRenderRevision;

      if (revisionChanged) {
        const keepConnectedTextLeaf =
          prevRec.kind === 'text-leaf' &&
          isTextDescendant(child) &&
          prevRec.dom.isConnected &&
          prevRec.dom.parentNode === contentHost;

        if (!keepConnectedTextLeaf) {
          const rebuilt = buildRecord(
            child,
            childKey,
            childPath,
            isLast,
            isSingleChild,
            parentElement,
            snapshotIndex
          );

          if (!rebuilt) return null;
          unbindSubtree(prevRec);
          if (prevRec.dom.parentNode === contentHost) {
            markDOMSyncMutationTarget(contentHost, 'childList');
            prevRec.dom.replaceWith(rebuilt.dom);
          } else if (appendReplacementToContainer) {
            markDOMSyncMutationTarget(contentHost, 'childList');
            contentHost.appendChild(rebuilt.dom);
          }

          return rebuilt;
        }
      }

      if (lease?.keepsDrawn(childKey)) {
        const heldForChild =
          prevRec.kind === 'element' ? lease.heldChildren(childKey) : null;
        const childDrawnMatches =
          prevRec.kind !== 'element' ||
          !heldForChild ||
          sameDrawnChildKeys(prevRec, heldForChild.childKeys);

        if (childDrawnMatches) {
          return prevRec;
        }
      }

      if (
        !forceCheckSchema &&
        !isForced &&
        !revisionChanged &&
        prevRec.node === child &&
        prevRec.isLast === isLast &&
        prevRec.isSingleChild === isSingleChild
      ) {
        return prevRec;
      }

      if (prevRec.kind === 'text-leaf' && isTextDescendant(child)) {
        const leafSpec = resolveLeafSpec(child);

        if (!leafSpec) return null;

        return updateBlockFlowTextLeafRecord({
          binder,
          child,
          childKey,
          curRenderRevision,
          decorationStore,
          doc,
          editableRuntime,
          isLast,
          isSingleChild,
          leafSpec,
          parentIsInline: parentElement?.isInline ?? false,
          prevRec,
          renderersRef,
          revisionChanged,
        });
      }

      if (prevRec.kind === 'element' && !isTextDescendant(child)) {
        const resolved = resolveElementSpec(child);
        const sameElement =
          resolved !== null &&
          prevRec.isInline === resolved.isInline &&
          specsEqual(prevRec.spec, resolved.spec);

        if (sameElement) {
          binder.update(prevRec.dom, prevRec.node, child, childKey);
          prevRec.node = child;
          prevRec.isLast = isLast;
          prevRec.isSingleChild = isSingleChild;
          syncElementDirection(editor, prevRec, child);

          if (
            reconcileElementInterior(
              prevRec,
              child,
              childPath,
              snapshotIndex,
              forceCheckSchema,
              forceKeys
            )
          ) {
            return prevRec;
          }
        } else if (resolved) {
          const replacement = buildRecord(
            child,
            childKey,
            childPath,
            isLast,
            isSingleChild,
            parentElement,
            snapshotIndex
          );

          if (replacement) {
            unbindSubtree(prevRec);
            if (prevRec.dom.parentNode === contentHost) {
              markDOMSyncMutationTarget(contentHost, 'childList');
              prevRec.dom.replaceWith(replacement.dom);
            } else if (appendReplacementToContainer) {
              markDOMSyncMutationTarget(contentHost, 'childList');
              contentHost.appendChild(replacement.dom);
            }

            return replacement;
          }
        }

        if (!isRootLevel || !canUseReactIslands) return null;
      }

      unbindSubtree(prevRec);
      if (prevRec.dom.parentNode === contentHost) {
        markDOMSyncMutationTarget(contentHost, 'childList');
        prevRec.dom.remove();
      }
      needsSelectionExport = true;
    }

    const built = buildRecord(
      child,
      childKey,
      childPath,
      isLast,
      isSingleChild,
      parentElement,
      snapshotIndex
    );

    if (!built) {
      if (!isRootLevel || !canUseReactIslands) return null;
      needsSelectionExport = true;

      return createReactIslandRecord(
        islandRecordsByKey,
        child,
        childKey,
        isLast,
        isSingleChild,
        curRenderRevision
      );
    }

    if (appendReplacementToContainer) {
      markDOMSyncMutationTarget(contentHost, 'childList');
      contentHost.appendChild(built.dom);
    }

    return built;
  };

  const reconcileChildren = (
    contentHost: HTMLElement,
    prevRecords: NativeChildRecord[],
    nextChildren: readonly Descendant[],
    parentPath: Path,
    parentElement: NativeElementRecord | null,
    snapshotIndex: Readonly<{ keyAt: (p: Path) => NodeKey | null }>,
    explicitKeys: readonly NodeKey[] | null,
    tailAnchor: ChildNode | null,
    forceCheckSchema: boolean,
    forceKeys: ReadonlySet<NodeKey> | null
  ): NativeChildRecord[] | null => {
    const lease = editableRuntime?.compositionLease;
    const prevCount = prevRecords.length;
    const nextCount = nextChildren.length;
    const isRootLevel = parentPath.length === 0;
    const checkHeldDetached = explicitKeys !== null && !isRootLevel;
    const revisionMap = getEditorTextRenderRevisionMap(editor);
    const nextRecords = new Array<NativeChildRecord>(nextCount);

    let prefixLen = 0;
    let suffixLen = 0;

    if (!forceCheckSchema && prevCount > 0 && nextCount > 0) {
      ({ prefixLen, suffixLen } = scanUnchangedBlockFlowEdges({
        checkHeldDetached,
        ctx,
        explicitKeys,
        forceKeys,
        isRootLevel,
        lease,
        nextChildren,
        nextRecords,
        parentPath,
        prevRecords,
        revisionMap,
        snapshotIndex,
      }));
    }

    const prevMiddleEnd = prevCount - suffixLen;
    const nextMiddleEnd = nextCount - suffixLen;

    if (prefixLen === nextMiddleEnd && prefixLen === prevMiddleEnd) {
      return nextRecords;
    }

    const middleNextCount = nextMiddleEnd - prefixLen;
    const middleNextKeys = new Array<NodeKey>(middleNextCount);

    if (explicitKeys) {
      for (let i = 0; i < middleNextCount; i += 1) {
        middleNextKeys[i] = explicitKeys[prefixLen + i];
      }
    } else {
      for (let i = 0; i < middleNextCount; i += 1) {
        const idx = prefixLen + i;
        const childPath = isRootLevel
          ? ([idx] as Path)
          : ([...parentPath, idx] as Path);
        const key = snapshotIndex.keyAt(childPath);

        if (!key) return null;
        middleNextKeys[i] = key;
      }
    }

    const prevByKey = new Map<NodeKey, NativeChildRecord>();

    for (let i = prefixLen; i < prevMiddleEnd; i += 1) {
      const rec = prevRecords[i];

      prevByKey.set(rec.nodeKey, rec);
    }
    const nextKeySet = new Set<NodeKey>(middleNextKeys);

    removeBlockFlowRecordRange({
      contentHost,
      doc,
      end: prevMiddleEnd,
      lease,
      markNeedsSelectionExport: () => {
        needsSelectionExport = true;
      },
      nextKeySet,
      prevRecords,
      runUnobserved: editableRuntime
        ? (fn) => editableRuntime.runUnobservedDOMMutation(fn)
        : undefined,
      start: prefixLen,
      unbindSubtree,
    });

    for (let i = prefixLen; i < nextMiddleEnd; i += 1) {
      const child = nextChildren[i];
      const childKey = middleNextKeys[i - prefixLen];
      const childPath = isRootLevel
        ? ([i] as Path)
        : ([...parentPath, i] as Path);
      const isLast = i === nextCount - 1;
      const isSingleChild = nextCount === 1;
      const isHeldDetached =
        checkHeldDetached && readPathByNodeKey(editor, childKey) === null;

      const prevRec = prevByKey.get(childKey);
      const curRenderRevision = revisionMap
        ? (revisionMap.get(childKey) ?? 0)
        : 0;
      const isForced = Boolean(forceKeys?.has(childKey));

      const nextRec = reconcileSingleRecord({
        child,
        childKey,
        childPath,
        contentHost,
        curRenderRevision,
        forceCheckSchema,
        forceKeys,
        isForced,
        isHeldDetached,
        isLast,
        isRootLevel,
        isSingleChild,
        lease,
        parentElement,
        prevRec,
        snapshotIndex,
      });

      if (!nextRec) return null;
      nextRecords[i] = nextRec;
    }

    if (
      alignBlockFlowChildNodes(
        contentHost,
        nextRecords,
        prefixLen,
        suffixLen,
        tailAnchor
      )
    ) {
      needsSelectionExport = true;
    }

    return nextRecords;
  };

  const tryReconcileRootByDelta = ({
    forceCheckSchema,
    forceKeys,
    isProjected,
    nextDocIndex,
    prevDocIndex,
    prevRecords,
    rootEl,
    snapshotIndex,
    tailAnchor,
  }: Readonly<{
    forceCheckSchema: boolean;
    forceKeys: ReadonlySet<NodeKey> | null;
    isProjected: boolean;
    nextDocIndex: DocumentIndex | null;
    prevDocIndex: DocumentIndex | null;
    prevRecords: NativeChildRecord[];
    rootEl: HTMLElement;
    snapshotIndex: Readonly<{ keyAt: (p: Path) => NodeKey | null }>;
    tailAnchor: ChildNode | null;
  }>): RootDeltaReconcileResult | null => {
    if (
      forceCheckSchema ||
      isProjected ||
      !prevDocIndex ||
      !nextDocIndex ||
      prevDocIndex.size !== prevRecords.length ||
      prevDocIndex.size <= 1 ||
      nextDocIndex.size <= 1 ||
      (forceKeys && forceKeys.size > 0)
    ) {
      return null;
    }

    for (const rec of islandRecordsByKey.values()) {
      if (!rec.dom) return null;
    }

    const lease = editableRuntime?.compositionLease;

    if (lease?.held) return null;

    const revisionMap = getEditorTextRenderRevisionMap(editor);

    if (revisionMap && revisionMap.size > 0) return null;

    return reconcileBlockFlowRootDelta({
      doc,
      lease,
      markNeedsSelectionExport: () => {
        needsSelectionExport = true;
      },
      nextDocIndex,
      prevDocIndex,
      prevRecords,
      reconcileRecord: ({
        child,
        childKey,
        childPath,
        isLast,
        isSingleChild,
        prevRec,
      }) =>
        reconcileSingleRecord({
          child,
          childKey,
          childPath,
          contentHost: rootEl,
          curRenderRevision: 0,
          forceCheckSchema: false,
          forceKeys: null,
          isForced: false,
          isHeldDetached: false,
          isLast,
          isRootLevel: true,
          isSingleChild,
          lease,
          parentElement: null,
          prevRec,
          snapshotIndex,
        }),
      rootEl,
      runUnobserved: editableRuntime
        ? (fn) => editableRuntime.runUnobservedDOMMutation(fn)
        : undefined,
      snapshotIndex,
      tailAnchor,
      unbindSubtree,
    });
  };

  return {
    buildRecord,
    consumeNeedsSelectionExport: () => {
      const value = needsSelectionExport;

      needsSelectionExport = false;

      return value;
    },
    markNeedsSelectionExport: () => {
      needsSelectionExport = true;
    },
    reconcileChildren,
    reconcileElementInterior,
    reconcileSingleRecord,
    resetNeedsSelectionExport: () => {
      needsSelectionExport = false;
    },
    resolveElementSpec,
    resolveLeafSpec,
    setInBatchedInitialMount: (value: boolean) => {
      inBatchedInitialMount = value;
    },
    tryReconcileRootByDelta,
    unbindSubtree,
  };
};
