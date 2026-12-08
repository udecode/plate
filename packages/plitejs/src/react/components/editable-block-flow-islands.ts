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
import type { NativeDOMLeafSpec } from '../../internal/dom-text-sync';
import type { useDecorationManager } from '../decoration-context';
import type { ContainerBlockDecorations } from '../decoration-source';
import { getDOMTextSyncCapability } from '../dom-text-sync';
import type { EditableDOMRuntime } from '../editable/editable-dom-runtime';
import { readNodeByKey } from '../editable/runtime-live-state';
import type { useEditorContext } from '../hooks/use-editor-context';
import type { NativeNodeBinder } from '../hooks/use-plite-node-ref';
import {
  type BlockFlowRenderers,
  EMPTY_DECORATION_SLICES,
  type NativeChildRecord,
  type NativeElementRecord,
  type NativeTextFlowRecord,
  type NativeTextLeafRecord,
  populateTextSpan,
} from './editable-block-flow-dom';
import {
  extractTextMarks,
  isTextDescendant,
} from './editable-block-flow-probe';
import {
  createEditableTextFlowHost,
  type EditableTextFlowEntry,
  runTextFlowReconcile,
  scheduleImperativeTextFlowReconcile,
  syncTextFlowHostInputs,
} from './editable-text-flow';

export type RootBlockWidgetsMap =
  ContainerBlockDecorations<React.ReactNode>['widgetsByTargetKey'];
type RootBlockWidgetEntry =
  ContainerBlockDecorations<React.ReactNode>['widgetsByTargetKey'] extends ReadonlyMap<
    NodeKey,
    Readonly<{ before: ReadonlyArray<infer TWidget> }>
  >
    ? TWidget
    : never;

export type RootBlockWidgetPortal = Readonly<{
  container: HTMLDivElement;
  widget: RootBlockWidgetEntry;
}>;

export type NativeTextPortalEntry = Readonly<{
  childKeys: readonly NodeKey[];
  container: HTMLSpanElement;
  elementKey: NodeKey;
}>;

export const resolveTextStructuralPortalKeys = ({
  canUseReactIslands,
  decorationStore,
  drawnChildren,
  element,
  heldChildKeys,
  parentPath,
  snapshotIndex,
}: Readonly<{
  canUseReactIslands: boolean;
  decorationStore: ReturnType<typeof useDecorationManager>;
  drawnChildren: readonly Descendant[];
  element: ElementNode;
  heldChildKeys: readonly NodeKey[] | null;
  parentPath: Path;
  snapshotIndex: Readonly<{ keyAt: (p: Path) => NodeKey | null }>;
}>): NodeKey[] | null => {
  if (!canUseReactIslands || !decorationStore?.hasStructuralDecorations()) {
    return null;
  }

  let hasStructural = false;

  for (let i = 0; i < drawnChildren.length; i += 1) {
    if (!isTextDescendant(drawnChildren[i])) continue;
    const childKey = heldChildKeys
      ? heldChildKeys[i]
      : snapshotIndex.keyAt([...parentPath, i]);

    if (childKey && decorationStore.hasTextStructuralDecoration(childKey)) {
      hasStructural = true;
      break;
    }
  }
  if (!hasStructural) return null;

  const portalKeys = new Array<NodeKey>(drawnChildren.length);

  for (let i = 0; i < drawnChildren.length; i += 1) {
    const child = drawnChildren[i];
    const childKey = heldChildKeys
      ? heldChildKeys[i]
      : snapshotIndex.keyAt([...parentPath, i]);

    if (!childKey) return null;
    if (element.children[i] === child) {
      NODE_TO_INDEX.set(child, i);
      NODE_TO_PARENT.set(child, element);
    }
    portalKeys[i] = childKey;
  }

  return portalKeys;
};

export const mountOrUpdateTextStructuralPortal = ({
  disposeTextFlowRecord,
  doc,
  markMutation,
  portalKeys,
  rec,
  unbindSubtree,
}: Readonly<{
  disposeTextFlowRecord: (tf: NativeTextFlowRecord) => void;
  doc: Document;
  markMutation: boolean;
  portalKeys: readonly NodeKey[];
  rec: NativeElementRecord;
  unbindSubtree: (child: NativeChildRecord) => void;
}>): boolean => {
  let mutated = false;

  if (rec.textFlow) {
    const oldTf = rec.textFlow;

    rec.textFlow = null;
    disposeTextFlowRecord(oldTf);
    if (oldTf.dom.parentNode === rec.contentHost) {
      if (markMutation) markDOMSyncMutationTarget(rec.contentHost, 'childList');
      oldTf.dom.remove();
    }
    mutated = true;
  }
  if (rec.children.length > 0) {
    for (const oldChild of rec.children) {
      unbindSubtree(oldChild);
      if (oldChild.dom && oldChild.dom.parentNode === rec.contentHost) {
        if (markMutation) {
          markDOMSyncMutationTarget(rec.contentHost, 'childList');
        }
        oldChild.dom.remove();
      }
    }
    rec.children = [];
    mutated = true;
  }
  if (!rec.portalHost) {
    const portalHost = doc.createElement('span');

    portalHost.style.display = 'contents';
    portalHost.setAttribute('data-editor-structural-portal', 'true');
    if (markMutation) markDOMSyncMutationTarget(rec.contentHost, 'childList');
    rec.contentHost.appendChild(portalHost);
    rec.portalHost = portalHost;
    mutated = true;
  }
  rec.portalChildKeys = portalKeys;

  return mutated;
};

export const collectStructuralPortalForceKeys = (
  activeTextPortals: readonly NativeTextPortalEntry[],
  decorationStore: ReturnType<typeof useDecorationManager>
): NodeKey[] => {
  const forceList: NodeKey[] = [];

  for (const entry of activeTextPortals) {
    forceList.push(entry.elementKey);
  }
  const structuralTextKeys = decorationStore?.getStructuralTextKeys?.();

  if (structuralTextKeys) {
    for (const key of structuralTextKeys) {
      forceList.push(key);
    }
  }

  return forceList;
};

export const collectActiveTextPortals = (
  elementRecordsByKey: ReadonlyMap<NodeKey, NativeElementRecord>,
  prev: readonly NativeTextPortalEntry[]
): NativeTextPortalEntry[] | null => {
  const next: NativeTextPortalEntry[] = [];

  for (const rec of elementRecordsByKey.values()) {
    if (rec.portalHost && rec.portalChildKeys) {
      next.push({
        childKeys: rec.portalChildKeys,
        container: rec.portalHost,
        elementKey: rec.nodeKey,
      });
    }
  }
  if (next.length !== prev.length) return next;
  for (let i = 0; i < next.length; i += 1) {
    const left = prev[i];
    const right = next[i];

    if (
      left.elementKey !== right.elementKey ||
      left.container !== right.container ||
      !sameNodeKeyList(left.childKeys, right.childKeys)
    ) {
      return next;
    }
  }

  return null;
};

export const mountBlockFlowTextFlow = ({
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
}: Readonly<{
  decorationStore: ReturnType<typeof useDecorationManager>;
  doc: Document;
  drawnChildren: readonly Descendant[];
  editableRuntime: EditableDOMRuntime | null;
  editor: ReturnType<typeof useEditorContext>;
  element: ElementNode;
  heldChildKeys: readonly NodeKey[] | null;
  inBatchedInitialMount: boolean;
  rec: NativeElementRecord;
  snapshotIndex: Readonly<{ keyAt: (p: Path) => NodeKey | null }>;
  textFlowByNodeKey: Map<NodeKey, NativeTextFlowRecord>;
}>): boolean => {
  const entries: EditableTextFlowEntry[] = [];

  for (let i = 0; i < drawnChildren.length; i += 1) {
    const child = drawnChildren[i] as TextNode;
    const childPath = [...rec.path, i] as Path;
    const childKey = heldChildKeys
      ? heldChildKeys[i]
      : snapshotIndex.keyAt(childPath);

    if (!childKey) return false;
    if (element.children[i] === child) {
      NODE_TO_INDEX.set(child, i);
      NODE_TO_PARENT.set(child, element);
    }
    entries.push({
      isLast: i === drawnChildren.length - 1,
      node: child,
      nodeKey: childKey,
      path: childPath,
    });
  }

  const span = doc.createElement('span');

  span.setAttribute('data-editor-text-flow', 'true');
  const host = createEditableTextFlowHost(
    editor,
    decorationStore,
    editableRuntime,
    entries
  );

  host.bindRoot(span);
  runTextFlowReconcile(host, true, inBatchedInitialMount);
  rec.contentHost.appendChild(span);

  const tf: NativeTextFlowRecord = {
    dom: span,
    entries,
    host,
    parentElement: rec,
  };

  rec.textFlow = tf;
  for (const entry of entries) {
    textFlowByNodeKey.set(entry.nodeKey, tf);
  }

  return true;
};

export type NativeReactIslandRecord = {
  dom: HTMLElement | null;
  isLast: boolean;
  isSingleChild: boolean;
  kind: 'react-island';
  node: Descendant;
  nodeKey: NodeKey;
  ownRenderRevision: number;
  path: Path;
  pathAttr: string;
  pathDotKey: string;
};

export const createReactIslandRecord = (
  islandRecordsByKey: Map<NodeKey, NativeReactIslandRecord>,
  node: Descendant,
  nodeKey: NodeKey,
  path: Path,
  pathAttr: string,
  pathDotKey: string,
  isLast: boolean,
  isSingleChild: boolean,
  ownRenderRevision: number
): NativeReactIslandRecord => {
  const rec: NativeReactIslandRecord = {
    dom: null,
    isLast,
    isSingleChild,
    kind: 'react-island',
    node,
    nodeKey,
    ownRenderRevision,
    path,
    pathAttr,
    pathDotKey,
  };

  islandRecordsByKey.set(nodeKey, rec);

  return rec;
};

export const collectIslandKeys = (
  records: ReadonlyArray<{ kind: string; nodeKey: NodeKey }>
): NodeKey[] => {
  const keys: NodeKey[] = [];

  for (const rec of records) {
    if (rec.kind === 'react-island') {
      keys.push(rec.nodeKey);
    }
  }

  return keys;
};

export const sameNodeKeyList = (
  left: readonly NodeKey[],
  right: readonly NodeKey[]
): boolean => {
  if (left.length !== right.length) return false;

  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return false;
  }

  return true;
};

export const reconcileElementTextFlow = ({
  decorationStore,
  disposeTextFlowRecord,
  doc,
  drawnChildren,
  editableRuntime,
  editor,
  forceCheckSchema,
  forceKeys,
  heldChildKeys,
  nextElement,
  rec,
  snapshotIndex,
  textFlowByNodeKey,
  unbindSubtree,
}: Readonly<{
  decorationStore: ReturnType<typeof useDecorationManager>;
  disposeTextFlowRecord: (tf: NativeTextFlowRecord) => void;
  doc: Document;
  drawnChildren: readonly Descendant[];
  editableRuntime: EditableDOMRuntime | null;
  editor: ReturnType<typeof useEditorContext>;
  forceCheckSchema: boolean;
  forceKeys?: ReadonlySet<NodeKey> | null;
  heldChildKeys: readonly NodeKey[] | null;
  nextElement: ElementNode;
  rec: NativeElementRecord;
  snapshotIndex: Readonly<{ keyAt: (p: Path) => NodeKey | null }>;
  textFlowByNodeKey: Map<NodeKey, NativeTextFlowRecord>;
  unbindSubtree: (child: NativeChildRecord) => void;
}>): { mutated: boolean; ok: boolean } => {
  let mutated = false;

  if (rec.children.length > 0) {
    for (const oldChild of rec.children) {
      unbindSubtree(oldChild);
      if (oldChild.dom && oldChild.dom.parentNode === rec.contentHost) {
        markDOMSyncMutationTarget(rec.contentHost, 'childList');
        oldChild.dom.remove();
      }
    }
    rec.children = [];
    mutated = true;
  }

  const nextEntries: EditableTextFlowEntry[] = [];

  for (let i = 0; i < drawnChildren.length; i += 1) {
    const child = drawnChildren[i] as TextNode;
    const childPath = [...rec.path, i] as Path;
    const childKey = heldChildKeys
      ? heldChildKeys[i]
      : snapshotIndex.keyAt(childPath);

    if (!childKey) return { mutated, ok: false };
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
      const forcedFlow = Boolean(
        forceKeys &&
        (forceKeys.has(rec.nodeKey) ||
          nextEntries.some((entry) => forceKeys.has(entry.nodeKey)))
      );
      const unchangedEntries =
        !forceCheckSchema &&
        !forcedFlow &&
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
        return { mutated, ok: true };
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

      return { mutated, ok: true };
    }

    const oldTf = rec.textFlow;

    rec.textFlow = null;
    disposeTextFlowRecord(oldTf);
    if (oldTf.dom.parentNode === rec.contentHost) {
      markDOMSyncMutationTarget(rec.contentHost, 'childList');
      oldTf.dom.remove();
    }
    mutated = true;
  }

  markDOMSyncMutationTarget(rec.contentHost, 'childList');

  return {
    mutated,
    ok: mountBlockFlowTextFlow({
      decorationStore,
      doc,
      drawnChildren,
      editableRuntime,
      editor,
      element: nextElement,
      heldChildKeys,
      inBatchedInitialMount: false,
      rec,
      snapshotIndex,
      textFlowByNodeKey,
    }),
  };
};

export const syncRootBlockWidgetContainers = ({
  doc,
  elementRecordsByKey,
  islandRecordsByKey,
  rootEl,
  widgetContainers,
  widgetsByTargetKey,
}: Readonly<{
  doc: Document;
  elementRecordsByKey: ReadonlyMap<NodeKey, NativeElementRecord>;
  islandRecordsByKey: ReadonlyMap<NodeKey, NativeReactIslandRecord>;
  rootEl: HTMLDivElement;
  widgetContainers: Map<string, HTMLDivElement>;
  widgetsByTargetKey: RootBlockWidgetsMap;
}>): RootBlockWidgetPortal[] => {
  const nextPortals: RootBlockWidgetPortal[] = [];
  const keepIds = new Set<string>();

  for (const [targetKey, widgets] of widgetsByTargetKey) {
    const targetRec =
      elementRecordsByKey.get(targetKey) ?? islandRecordsByKey.get(targetKey);

    if (!targetRec?.dom || targetRec.dom.parentNode !== rootEl) continue;
    for (const widget of widgets.before) {
      const id = `b:${targetKey}:${widget.identity}`;

      keepIds.add(id);
      let host = widgetContainers.get(id);

      if (!host) {
        host = doc.createElement('div');
        host.style.display = 'contents';
        host.setAttribute('data-editor-root-chrome-ignore', 'true');
        widgetContainers.set(id, host);
      }
      if (host.nextSibling !== targetRec.dom) {
        markDOMSyncMutationTarget(rootEl, 'childList');
        targetRec.dom.before(host);
      }
      nextPortals.push({ container: host, widget });
    }
    for (const widget of widgets.after) {
      const id = `a:${targetKey}:${widget.identity}`;

      keepIds.add(id);
      let host = widgetContainers.get(id);

      if (!host) {
        host = doc.createElement('div');
        host.style.display = 'contents';
        host.setAttribute('data-editor-root-chrome-ignore', 'true');
        widgetContainers.set(id, host);
      }
      if (host.previousSibling !== targetRec.dom) {
        markDOMSyncMutationTarget(rootEl, 'childList');
        targetRec.dom.after(host);
      }
      nextPortals.push({ container: host, widget });
    }
  }
  for (const [id, container] of widgetContainers) {
    if (!keepIds.has(id)) {
      if (container.parentNode === rootEl) {
        markDOMSyncMutationTarget(rootEl, 'childList');
        container.remove();
      }
      widgetContainers.delete(id);
    }
  }

  return nextPortals;
};

export const mountInitialNativeRunsAroundIslands = (
  doc: Document,
  rootEl: HTMLDivElement,
  topRecords: ReadonlyArray<{ dom: HTMLElement | null; kind: string }>,
  tailAnchor: ChildNode | null
): void => {
  let runFragment: DocumentFragment | null = null;

  for (const rec of topRecords) {
    if (rec.kind === 'react-island') {
      if (runFragment && rec.dom && rec.dom.parentNode === rootEl) {
        markDOMSyncMutationTarget(rootEl, 'childList');
        rec.dom.before(runFragment);
        runFragment = null;
      }
      continue;
    }
    if (!rec.dom) continue;
    runFragment ??= doc.createDocumentFragment();
    runFragment.appendChild(rec.dom);
  }

  if (runFragment) {
    markDOMSyncMutationTarget(rootEl, 'childList');
    if (tailAnchor) tailAnchor.before(runFragment);
    else rootEl.append(runFragment);
  }
};

export const applyBlockFlowMarkDecorations = ({
  changedNodeKeys,
  decorationStore,
  doc,
  editableRuntime,
  editor,
  isActive,
  renderersRef,
  resolveLeafSpec,
  runOwned,
  textFlowByNodeKey,
  textLeafRecordsByKey,
  triggerFallback,
}: Readonly<{
  changedNodeKeys: readonly NodeKey[];
  decorationStore: ReturnType<typeof useDecorationManager>;
  doc: Document;
  editableRuntime: EditableDOMRuntime | null;
  editor: ReturnType<typeof useEditorContext>;
  isActive: () => boolean;
  renderersRef: React.RefObject<BlockFlowRenderers>;
  resolveLeafSpec: (
    text: TextNode
  ) => import('../../internal/dom-text-sync').NativeDOMLeafSpec | null;
  runOwned: <T>(fn: () => T) => T;
  textFlowByNodeKey: ReadonlyMap<NodeKey, NativeTextFlowRecord>;
  textLeafRecordsByKey: ReadonlyMap<NodeKey, NativeTextLeafRecord>;
  triggerFallback: () => void;
}>): void => {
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
      if (!isActive()) return;
      const live = readNodeByKey(editor, key).node;
      const liveText =
        live && 'text' in live && typeof live.text === 'string'
          ? (live as TextNode)
          : rec.node;
      const leafSpec = resolveLeafSpec(liveText);

      if (!leafSpec) {
        triggerFallback();

        return;
      }
      const decorations =
        decorationStore?.getNodeSnapshot(key) ?? EMPTY_DECORATION_SLICES;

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
      for (const apply of immediateApplies) apply();
    });
  }

  for (const tf of touchedFlows) {
    scheduleImperativeTextFlowReconcile(tf.host, true);
  }
};

export const updateBlockFlowTextLeafRecord = ({
  binder,
  child,
  childKey,
  childPath,
  childPathAttr,
  childPathDotKey,
  curRenderRevision,
  decorationStore,
  doc,
  editableRuntime,
  isLast,
  isSingleChild,
  leafSpec,
  parentIsInline,
  prevRec,
  renderersRef,
  revisionChanged,
}: Readonly<{
  binder: NativeNodeBinder;
  child: TextNode;
  childKey: NodeKey;
  childPath: Path;
  childPathAttr: string;
  childPathDotKey: string;
  curRenderRevision: number;
  decorationStore: ReturnType<typeof useDecorationManager>;
  doc: Document;
  editableRuntime: EditableDOMRuntime | null;
  isLast: boolean;
  isSingleChild: boolean;
  leafSpec: NativeDOMLeafSpec;
  parentIsInline: boolean;
  prevRec: NativeTextLeafRecord;
  renderersRef: React.RefObject<BlockFlowRenderers>;
  revisionChanged: boolean;
}>): NativeTextLeafRecord => {
  const decorations =
    decorationStore?.getNodeSnapshot(childKey) ?? EMPTY_DECORATION_SLICES;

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
        markDOMSyncMutationTarget(prevRec.fastTextNode, 'characterData');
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
    prevRec.ownRenderRevision = curRenderRevision;
  };

  if (!editableRuntime?.deferCompositionDOMWrite(prevRec.dom, applyLeafDOM)) {
    applyLeafDOM();
  }

  prevRec.node = child;
  prevRec.path = childPath;
  prevRec.pathAttr = childPathAttr;
  prevRec.pathDotKey = childPathDotKey;
  prevRec.isLast = isLast;
  prevRec.isSingleChild = isSingleChild;
  prevRec.parentIsInline = parentIsInline;

  return prevRec;
};
