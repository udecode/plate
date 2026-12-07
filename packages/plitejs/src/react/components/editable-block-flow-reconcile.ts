import type React from 'react';

import {
  type Descendant,
  type Element as ElementNode,
  type NodeKey,
  type Path,
  PathApi,
  type Text as TextNode,
} from '../..';
import {
  NODE_TO_INDEX,
  NODE_TO_PARENT,
  markDOMSyncMutationTarget,
} from '../../dom/internal';
import type {
  NativeDOMElementSpec,
  NativeDOMLeafSpec,
} from '../../internal/dom-text-sync';
import type { useDecorationManager } from '../decoration-context';
import { getDOMTextSyncCapability } from '../dom-text-sync';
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
  shiftBlockFlowSubtreePaths,
  specsEqual,
  syncElementDirection,
  syncElementRenderedAttributes,
  unbindBlockFlowSubtree,
} from './editable-block-flow-dom';
import {
  createReactIslandRecord,
  mountBlockFlowTextFlow,
  type NativeReactIslandRecord,
} from './editable-block-flow-islands';
import {
  createBlockFlowSpecResolver,
  extractTextMarks,
  isTextDescendant,
} from './editable-block-flow-probe';
import {
  type EditableTextFlowEntry,
  runTextFlowReconcile,
  syncTextFlowHostInputs,
} from './editable-text-flow';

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
  const shiftSubtreePaths = (
    rec: NativeChildRecord,
    nextPath: Path,
    nextPathAttr: string,
    nextPathDotKey: string,
    skipLiveCheck = false
  ) =>
    shiftBlockFlowSubtreePaths(
      ctx,
      rec,
      nextPath,
      nextPathAttr,
      nextPathDotKey,
      skipLiveCheck
    );

  let inBatchedInitialMount = false;
  const mountTextFlowOnElement = (
    rec: NativeElementRecord,
    element: ElementNode,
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
      element,
      heldChildKeys,
      inBatchedInitialMount,
      rec,
      snapshotIndex,
      textFlowByNodeKey,
    });

  let needsSelectionExport = false;
  const buildRecord = (
    node: Descendant,
    nodeKey: NodeKey,
    path: Path,
    pathAttr: string,
    pathDotKey: string,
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
      binder.bind(span, node, path, pathAttr, pathDotKey, nodeKey);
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
        false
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
        path,
        pathAttr,
        pathDotKey,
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
    binder.bind(el, node, path, pathAttr, pathDotKey, nodeKey);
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
      path,
      pathAttr,
      pathDotKey,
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

    if (canElementUseRetainedTextFlow(drawnChildren)) {
      if (
        !mountTextFlowOnElement(
          rec,
          node,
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
        const childPathAttr = `${pathAttr},${i}`;
        const childPathDotKey = `${pathDotKey}.${i}`;
        const childKey = heldChildKeys
          ? heldChildKeys[i]
          : snapshotIndex.keyAt(childPath);

        if (!childKey) {
          for (let j = 0; j < i; j += 1) unbindSubtree(childRecords[j]);
          binder.unbind(el, node, pathDotKey, nodeKey);

          return null;
        }
        if (node.children[i] === child) {
          NODE_TO_INDEX.set(child, i);
          NODE_TO_PARENT.set(child, node);
        }

        const childRec = buildRecord(
          child,
          childKey,
          childPath,
          childPathAttr,
          childPathDotKey,
          i === childCount - 1,
          childCount === 1,
          rec,
          snapshotIndex
        );

        if (!childRec) {
          for (let j = 0; j < i; j += 1) unbindSubtree(childRecords[j]);
          binder.unbind(el, node, pathDotKey, nodeKey);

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

    const wantsTextFlow = canElementUseRetainedTextFlow(drawnChildren);

    if (wantsTextFlow) {
      if (rec.children.length > 0) {
        for (const oldChild of rec.children) {
          unbindSubtree(oldChild);
          if (oldChild.dom && oldChild.dom.parentNode === rec.contentHost) {
            markDOMSyncMutationTarget(rec.contentHost, 'childList');
            oldChild.dom.remove();
          }
        }
        rec.children = [];
        needsSelectionExport = true;
      }

      const nextEntries: EditableTextFlowEntry[] = [];

      for (let i = 0; i < drawnChildren.length; i += 1) {
        const child = drawnChildren[i] as TextNode;
        const childPath = [...rec.path, i] as Path;
        const childKey = heldChildKeys
          ? heldChildKeys[i]
          : snapshotIndex.keyAt(childPath);

        if (!childKey) return false;
        if (nextElement.children[i] === child) {
          NODE_TO_INDEX.set(child, i);
          NODE_TO_PARENT.set(child, nextElement);
        }
        nextEntries.push({
          isLast: i === drawnChildren.length - 1,
          node: child,
          nodeKey: childKey,
          path: childPath,
        });
      }

      if (rec.textFlow) {
        const sameFlowWindow =
          rec.textFlow.entries.length === nextEntries.length &&
          rec.textFlow.entries[0]?.nodeKey === nextEntries[0]?.nodeKey &&
          rec.textFlow.entries.at(-1)?.nodeKey === nextEntries.at(-1)?.nodeKey;

        if (sameFlowWindow) {
          const unchangedEntries =
            !forceCheckSchema &&
            rec.textFlow.entries.every((oldEntry, idx) => {
              const nextEntry = nextEntries[idx];

              return (
                oldEntry.node === nextEntry.node &&
                oldEntry.nodeKey === nextEntry.nodeKey &&
                oldEntry.isLast === nextEntry.isLast &&
                PathApi.equals(oldEntry.path, nextEntry.path)
              );
            });

          if (unchangedEntries) {
            return true;
          }

          for (const oldEntry of rec.textFlow.entries) {
            if (textFlowByNodeKey.get(oldEntry.nodeKey) === rec.textFlow) {
              textFlowByNodeKey.delete(oldEntry.nodeKey);
            }
          }
          rec.textFlow.entries = nextEntries;
          for (const nextEntry of nextEntries) {
            textFlowByNodeKey.set(nextEntry.nodeKey, rec.textFlow);
          }
          syncTextFlowHostInputs(
            rec.textFlow.host,
            editor,
            decorationStore,
            editableRuntime,
            nextEntries
          );
          runTextFlowReconcile(rec.textFlow.host, true);

          return true;
        }

        const oldTf = rec.textFlow;

        rec.textFlow = null;
        disposeTextFlowRecord(oldTf);
        if (oldTf.dom.parentNode === rec.contentHost) {
          markDOMSyncMutationTarget(rec.contentHost, 'childList');
          oldTf.dom.remove();
        }
        needsSelectionExport = true;
      }

      markDOMSyncMutationTarget(rec.contentHost, 'childList');

      return mountTextFlowOnElement(
        rec,
        nextElement,
        drawnChildren,
        heldChildKeys,
        snapshotIndex
      );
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
      nextElement,
      rec.contentHost,
      rec.children,
      drawnChildren,
      rec.path,
      rec.pathAttr,
      rec.pathDotKey,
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

  const reconcileChildren = (
    parentNode: ElementNode | typeof editor,
    contentHost: HTMLElement,
    prevRecords: NativeChildRecord[],
    nextChildren: readonly Descendant[],
    parentPath: Path,
    parentPathAttr: string,
    parentPathDotKey: string,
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
        parentNode,
        parentPath,
        parentPathAttr,
        parentPathDotKey,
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

    for (let i = prefixLen; i < prevMiddleEnd; i += 1) {
      const rec = prevRecords[i];

      if (!nextKeySet.has(rec.nodeKey)) {
        unbindSubtree(rec);
        if (rec.kind !== 'react-island' && rec.dom.parentNode === contentHost) {
          markDOMSyncMutationTarget(contentHost, 'childList');
          rec.dom.remove();
        }
        needsSelectionExport = true;
      }
    }

    for (let i = prefixLen; i < nextMiddleEnd; i += 1) {
      const child = nextChildren[i];
      const childKey = middleNextKeys[i - prefixLen];
      const childPath = isRootLevel
        ? ([i] as Path)
        : ([...parentPath, i] as Path);
      const childPathAttr = isRootLevel ? String(i) : `${parentPathAttr},${i}`;
      const childPathDotKey = isRootLevel
        ? String(i)
        : `${parentPathDotKey}.${i}`;
      const isLast = i === nextCount - 1;
      const isSingleChild = nextCount === 1;
      const isHeldDetached =
        checkHeldDetached && readPathByNodeKey(editor, childKey) === null;

      if (!isHeldDetached) {
        NODE_TO_INDEX.set(child, i);
        NODE_TO_PARENT.set(child, parentNode as ElementNode);
      }

      const prevRec = prevByKey.get(childKey);
      const curRenderRevision = revisionMap
        ? (revisionMap.get(childKey) ?? 0)
        : 0;
      const isForced = Boolean(forceKeys?.has(childKey));

      if (prevRec?.kind === 'react-island') {
        const prevType = !isTextDescendant(prevRec.node)
          ? prevRec.node.type
          : undefined;
        const nextType = !isTextDescendant(child) ? child.type : undefined;

        if (!forceCheckSchema && prevType === nextType) {
          prevRec.node = child;
          prevRec.path = childPath;
          prevRec.pathAttr = childPathAttr;
          prevRec.pathDotKey = childPathDotKey;
          prevRec.isLast = isLast;
          prevRec.isSingleChild = isSingleChild;
          prevRec.ownRenderRevision = curRenderRevision;
          nextRecords[i] = prevRec;
          continue;
        }
        unbindSubtree(prevRec);
      } else if (prevRec) {
        if (isHeldDetached) {
          binder.unbind(
            prevRec.dom,
            prevRec.node,
            prevRec.pathDotKey,
            prevRec.nodeKey
          );
          needsSelectionExport = true;
          nextRecords[i] = prevRec;
          continue;
        }
        const revisionChanged = curRenderRevision !== prevRec.ownRenderRevision;

        if (revisionChanged) {
          if (
            prevRec.kind === 'text-leaf' &&
            isTextDescendant(child) &&
            prevRec.dom.isConnected &&
            prevRec.dom.parentNode === contentHost
          ) {
            prevRec.ownRenderRevision = curRenderRevision;
          } else {
            const rebuilt = buildRecord(
              child,
              childKey,
              childPath,
              childPathAttr,
              childPathDotKey,
              isLast,
              isSingleChild,
              parentElement,
              snapshotIndex
            );

            if (!rebuilt) return null;
            unbindSubtree(prevRec);
            if (rebuilt.kind === 'element') {
              elementRecordsByKey.set(childKey, rebuilt);
            } else {
              textLeafRecordsByKey.set(childKey, rebuilt);
            }
            if (prevRec.dom.parentNode === contentHost) {
              markDOMSyncMutationTarget(contentHost, 'childList');
              prevRec.dom.replaceWith(rebuilt.dom);
            }
            nextRecords[i] = rebuilt;
            continue;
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
            if (prevRec.pathAttr !== childPathAttr) {
              shiftSubtreePaths(
                prevRec,
                childPath,
                childPathAttr,
                childPathDotKey
              );
            }
            nextRecords[i] = prevRec;
            continue;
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
          if (prevRec.pathAttr !== childPathAttr) {
            shiftSubtreePaths(
              prevRec,
              childPath,
              childPathAttr,
              childPathDotKey
            );
          }
          nextRecords[i] = prevRec;
          continue;
        }

        if (prevRec.kind === 'text-leaf' && isTextDescendant(child)) {
          const leafSpec = resolveLeafSpec(child);

          if (!leafSpec) return null;
          const decorations =
            decorationStore?.getNodeSnapshot(childKey) ??
            EMPTY_DECORATION_SLICES;
          const parentIsInline = parentElement?.isInline ?? false;

          binder.update(
            prevRec.dom,
            prevRec.node,
            child,
            childPath,
            childPathAttr,
            prevRec.pathAttr,
            prevRec.pathDotKey,
            childPathDotKey,
            childKey
          );

          const applyLeafDOM = () => {
            const { renderLeaf: curRenderLeaf, renderText: curRenderText } =
              renderersRef.current;
            const domSync = getDOMTextSyncCapability({
              decorations,
              hasText: child.text.length > 0,
              marks: extractTextMarks(child),
              renderLeaf: curRenderLeaf,
              renderText: curRenderText,
            });
            const canPatchPlainInPlace =
              !revisionChanged &&
              prevRec.fastTextNode !== null &&
              child.text.length > 0 &&
              leafSpec.tags.length === 0 &&
              !leafSpec.className &&
              !leafSpec.style &&
              !leafSpec.attrs &&
              decorations.length === 0 &&
              !(isLast && child.text.endsWith('\n')) &&
              domSync.enabled ===
                (prevRec.dom.getAttribute('data-editor-dom-sync') === 'true');

            if (canPatchPlainInPlace && prevRec.fastTextNode) {
              if (prevRec.fastTextNode.data !== child.text) {
                markDOMSyncMutationTarget(
                  prevRec.fastTextNode,
                  'characterData'
                );
                prevRec.fastTextNode.data = child.text;
              }
            } else {
              prevRec.fastTextNode = populateTextSpan(
                doc,
                renderersRef.current,
                prevRec.dom,
                child,
                leafSpec,
                decorations,
                isLast,
                isSingleChild,
                parentIsInline,
                true
              );
            }
          };

          if (
            !editableRuntime?.deferCompositionDOMWrite(
              prevRec.dom,
              applyLeafDOM
            )
          ) {
            applyLeafDOM();
          }

          prevRec.node = child;
          prevRec.path = childPath;
          prevRec.pathAttr = childPathAttr;
          prevRec.pathDotKey = childPathDotKey;
          prevRec.isLast = isLast;
          prevRec.isSingleChild = isSingleChild;
          prevRec.parentIsInline = parentIsInline;
          nextRecords[i] = prevRec;
          continue;
        }

        if (prevRec.kind === 'element' && !isTextDescendant(child)) {
          const resolved = resolveElementSpec(child);
          const sameElement =
            resolved !== null &&
            prevRec.isInline === resolved.isInline &&
            specsEqual(prevRec.spec, resolved.spec);

          if (sameElement) {
            binder.update(
              prevRec.dom,
              prevRec.node,
              child,
              childPath,
              childPathAttr,
              prevRec.pathAttr,
              prevRec.pathDotKey,
              childPathDotKey,
              childKey
            );
            prevRec.node = child;
            prevRec.path = childPath;
            prevRec.pathAttr = childPathAttr;
            prevRec.pathDotKey = childPathDotKey;
            prevRec.isLast = isLast;
            prevRec.isSingleChild = isSingleChild;
            syncElementDirection(editor, prevRec, child);

            if (
              reconcileElementInterior(
                prevRec,
                child,
                snapshotIndex,
                forceCheckSchema,
                forceKeys
              )
            ) {
              nextRecords[i] = prevRec;
              continue;
            }
          } else if (resolved) {
            const replacement = buildRecord(
              child,
              childKey,
              childPath,
              childPathAttr,
              childPathDotKey,
              isLast,
              isSingleChild,
              parentElement,
              snapshotIndex
            );

            if (replacement) {
              unbindSubtree(prevRec);
              if (replacement.kind === 'element') {
                elementRecordsByKey.set(childKey, replacement);
              }
              if (prevRec.dom.parentNode === contentHost) {
                markDOMSyncMutationTarget(contentHost, 'childList');
                prevRec.dom.replaceWith(replacement.dom);
              }
              nextRecords[i] = replacement;
              continue;
            }
          }

          if (!isRootLevel || !canUseReactIslands) return null;
        }

        unbindSubtree(prevRec);
        if (prevRec.dom.parentNode === contentHost) {
          markDOMSyncMutationTarget(contentHost, 'childList');
          prevRec.dom.remove();
        }
      }

      const built = buildRecord(
        child,
        childKey,
        childPath,
        childPathAttr,
        childPathDotKey,
        isLast,
        isSingleChild,
        parentElement,
        snapshotIndex
      );

      if (!built) {
        if (!isRootLevel || !canUseReactIslands) return null;
        nextRecords[i] = createReactIslandRecord(
          islandRecordsByKey,
          child,
          childKey,
          childPath,
          childPathAttr,
          childPathDotKey,
          isLast,
          isSingleChild,
          curRenderRevision
        );
        continue;
      }
      nextRecords[i] = built;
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

  return {
    buildRecord,
    consumeNeedsSelectionExport: () => {
      const value = needsSelectionExport;

      needsSelectionExport = false;

      return value;
    },
    reconcileChildren,
    resetNeedsSelectionExport: () => {
      needsSelectionExport = false;
    },
    resolveLeafSpec,
    setInBatchedInitialMount: (value: boolean) => {
      inBatchedInitialMount = value;
    },
    unbindSubtree,
  };
};
