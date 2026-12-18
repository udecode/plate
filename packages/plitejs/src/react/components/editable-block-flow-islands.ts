import type React from 'react';

import type { Descendant, NodeKey, Path, Text as TextNode } from '../..';
import { markDOMSyncMutationTarget } from '../../dom/internal';
import { isTrailingDisplayNewline } from '../../dom/plugin/dom-text-display';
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
  leafSpecsEqual,
  type NativeChildRecord,
  type NativeElementRecord,
  type NativeTextFlowRecord,
  type NativeTextLeafRecord,
  populateTextSpan,
} from './editable-block-flow-dom';
import {
  extractTextMarks,
  isTextDescendant,
  type NormalizedDOMLeafSpec,
} from './editable-block-flow-spec';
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
  heldChildKeys,
  parentPath,
  snapshotIndex,
}: Readonly<{
  canUseReactIslands: boolean;
  decorationStore: ReturnType<typeof useDecorationManager>;
  drawnChildren: readonly Descendant[];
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
    const childKey = heldChildKeys
      ? heldChildKeys[i]
      : snapshotIndex.keyAt([...parentPath, i]);

    if (!childKey) return null;
    portalKeys[i] = childKey;
  }

  return portalKeys;
};

const clearNativeElementChildren = (
  rec: NativeElementRecord,
  unbindSubtree: (child: NativeChildRecord) => void,
  markMutation: boolean
): boolean => {
  if (rec.children.length === 0) return false;

  for (const oldChild of rec.children) {
    unbindSubtree(oldChild);
    // Nested React islands unmount via their portal container; detaching them here breaks React's removeChildFromContainer.
    if (
      oldChild.kind !== 'react-island' &&
      oldChild.dom &&
      oldChild.dom.parentNode === rec.contentHost
    ) {
      if (markMutation) {
        markDOMSyncMutationTarget(rec.contentHost, 'childList');
      }
      oldChild.dom.remove();
    }
  }
  rec.children = [];

  return true;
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
  if (clearNativeElementChildren(rec, unbindSubtree, markMutation)) {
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
  heldChildKeys,
  inBatchedInitialMount,
  parentPath,
  rec,
  snapshotIndex,
  textFlowByNodeKey,
}: Readonly<{
  decorationStore: ReturnType<typeof useDecorationManager>;
  doc: Document;
  drawnChildren: readonly Descendant[];
  editableRuntime: EditableDOMRuntime | null;
  editor: ReturnType<typeof useEditorContext>;
  heldChildKeys: readonly NodeKey[] | null;
  inBatchedInitialMount: boolean;
  parentPath: Path;
  rec: NativeElementRecord;
  snapshotIndex: Readonly<{ keyAt: (p: Path) => NodeKey | null }>;
  textFlowByNodeKey: Map<NodeKey, NativeTextFlowRecord>;
}>): boolean => {
  const entries: EditableTextFlowEntry[] = [];

  for (let i = 0; i < drawnChildren.length; i += 1) {
    const child = drawnChildren[i] as TextNode;
    const childKey = heldChildKeys
      ? heldChildKeys[i]
      : snapshotIndex.keyAt([...parentPath, i] as Path);

    if (!childKey) return false;
    entries.push({
      isLast: i === drawnChildren.length - 1,
      node: child,
      nodeKey: childKey,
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
  parentElement: NativeElementRecord | null;
};

export type NestedIslandPortalEntry = Readonly<{
  container: HTMLElement;
  nodeKey: NodeKey;
  parentKey: NodeKey;
}>;

export const createReactIslandRecord = (
  islandRecordsByKey: Map<NodeKey, NativeReactIslandRecord>,
  node: Descendant,
  nodeKey: NodeKey,
  isLast: boolean,
  isSingleChild: boolean,
  ownRenderRevision: number,
  parentElement: NativeElementRecord | null = null
): NativeReactIslandRecord => {
  const rec: NativeReactIslandRecord = {
    dom: null,
    isLast,
    isSingleChild,
    kind: 'react-island',
    node,
    nodeKey,
    ownRenderRevision,
    parentElement,
  };

  islandRecordsByKey.set(nodeKey, rec);

  return rec;
};

const updateReactIslandRecord = (
  rec: NativeReactIslandRecord,
  input: Readonly<{
    child: Descendant;
    curRenderRevision: number;
    isLast: boolean;
    isSingleChild: boolean;
  }>
): NativeReactIslandRecord => {
  rec.node = input.child;
  rec.isLast = input.isLast;
  rec.isSingleChild = input.isSingleChild;
  rec.ownRenderRevision = input.curRenderRevision;

  return rec;
};

export const reconcileExistingReactIsland = (
  islandRecordsByKey: Map<NodeKey, NativeReactIslandRecord>,
  prevRec: NativeReactIslandRecord,
  input: Readonly<{
    appendReplacementToContainer?: boolean;
    child: Descendant;
    childKey: NodeKey;
    contentHost: HTMLElement;
    curRenderRevision: number;
    forceCheckSchema: boolean;
    forceIsland?: boolean;
    isForced?: boolean;
    isLast: boolean;
    isSingleChild: boolean;
    parentElement: NativeElementRecord | null;
  }>,
  canIslandHere: boolean,
  buildNative: () => NativeElementRecord | NativeTextLeafRecord | null,
  markNeedsSelectionExport: () => void,
  unbindSubtree: (rec: NativeChildRecord) => void
): NativeChildRecord | null => {
  const forceIsland = input.forceIsland ?? false;
  const sameParent = prevRec.parentElement === input.parentElement;
  const sameType =
    (!isTextDescendant(prevRec.node) ? prevRec.node.type : undefined) ===
    (!isTextDescendant(input.child) ? input.child.type : undefined);

  if (
    sameParent &&
    (forceIsland || (!input.forceCheckSchema && !input.isForced && sameType))
  ) {
    return updateReactIslandRecord(prevRec, input);
  }

  const built = forceIsland ? null : buildNative();

  if (built) {
    unbindSubtree(prevRec);
    markNeedsSelectionExport();
    if (input.appendReplacementToContainer) {
      markDOMSyncMutationTarget(input.contentHost, 'childList');
      input.contentHost.appendChild(built.dom);
    }

    return built;
  }

  if (!canIslandHere) {
    unbindSubtree(prevRec);

    return null;
  }

  // Keep the live island record and resolved DOM handle across schema rechecks
  // so sibling alignment does not skip it as unresolved.
  if (
    sameParent &&
    sameType &&
    islandRecordsByKey.get(input.childKey) === prevRec
  ) {
    return updateReactIslandRecord(prevRec, input);
  }

  unbindSubtree(prevRec);
  markNeedsSelectionExport();

  return createReactIslandRecord(
    islandRecordsByKey,
    input.child,
    input.childKey,
    input.isLast,
    input.isSingleChild,
    input.curRenderRevision,
    input.parentElement
  );
};

export const collectNestedIslandPortals = (
  islandRecordsByKey: ReadonlyMap<NodeKey, NativeReactIslandRecord>,
  prev: readonly NestedIslandPortalEntry[]
): NestedIslandPortalEntry[] | null => {
  const next: NestedIslandPortalEntry[] = [];

  for (const rec of islandRecordsByKey.values()) {
    if (rec.parentElement) {
      next.push({
        container: rec.parentElement.contentHost,
        nodeKey: rec.nodeKey,
        parentKey: rec.parentElement.nodeKey,
      });
    }
  }
  if (next.length !== prev.length) return next;
  for (let i = 0; i < next.length; i += 1) {
    if (
      prev[i].nodeKey !== next[i].nodeKey ||
      prev[i].container !== next[i].container ||
      prev[i].parentKey !== next[i].parentKey
    ) {
      return next;
    }
  }

  return null;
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

const sameNodeKeyList = (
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
  parentPath,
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
  parentPath: Path;
  rec: NativeElementRecord;
  snapshotIndex: Readonly<{ keyAt: (p: Path) => NodeKey | null }>;
  textFlowByNodeKey: Map<NodeKey, NativeTextFlowRecord>;
  unbindSubtree: (child: NativeChildRecord) => void;
}>): { mutated: boolean; ok: boolean } => {
  let mutated = false;

  if (clearNativeElementChildren(rec, unbindSubtree, true)) {
    mutated = true;
  }

  const nextEntries: EditableTextFlowEntry[] = [];

  for (let i = 0; i < drawnChildren.length; i += 1) {
    const child = drawnChildren[i] as TextNode;
    const childKey = heldChildKeys
      ? heldChildKeys[i]
      : snapshotIndex.keyAt([...parentPath, i] as Path);

    if (!childKey) return { mutated, ok: false };
    nextEntries.push({
      isLast: i === drawnChildren.length - 1,
      node: child,
      nodeKey: childKey,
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
            oldEntry.isLast === nextEntry.isLast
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
      heldChildKeys,
      inBatchedInitialMount: false,
      parentPath,
      rec,
      snapshotIndex,
      textFlowByNodeKey,
    }),
  };
};

export const syncRootBlockWidgetContainers = ({
  doc,
  elementRecordsByKey,
  getTargetDom,
  islandRecordsByKey,
  rootEl,
  widgetContainers,
  widgetsByTargetKey,
}: Readonly<{
  doc: Document;
  elementRecordsByKey: ReadonlyMap<NodeKey, NativeElementRecord>;
  getTargetDom?: (targetKey: NodeKey) => HTMLElement | null;
  islandRecordsByKey: ReadonlyMap<NodeKey, NativeReactIslandRecord>;
  rootEl: HTMLDivElement;
  widgetContainers: Map<string, HTMLDivElement>;
  widgetsByTargetKey: RootBlockWidgetsMap;
}>): RootBlockWidgetPortal[] => {
  const nextPortals: RootBlockWidgetPortal[] = [];
  const keepIds = new Set<string>();

  for (const [targetKey, widgets] of widgetsByTargetKey) {
    const targetDom =
      getTargetDom?.(targetKey) ??
      (elementRecordsByKey.get(targetKey) ?? islandRecordsByKey.get(targetKey))
        ?.dom ??
      null;

    if (!targetDom || targetDom.parentNode !== rootEl) continue;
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
      if (host.nextSibling !== targetDom) {
        markDOMSyncMutationTarget(rootEl, 'childList');
        targetDom.before(host);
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
      if (host.previousSibling !== targetDom) {
        markDOMSyncMutationTarget(rootEl, 'childList');
        targetDom.after(host);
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
  canUseReactIslands,
  changedNodeKeys,
  decorationStore,
  doc,
  editableRuntime,
  editor,
  isActive,
  onLeafNeedsIsland,
  renderersRef,
  resolveLeafSpec,
  runOwned,
  textFlowByNodeKey,
  textLeafRecordsByKey,
  triggerFallback,
}: Readonly<{
  canUseReactIslands: boolean;
  changedNodeKeys: readonly NodeKey[];
  decorationStore: ReturnType<typeof useDecorationManager>;
  doc: Document;
  editableRuntime: EditableDOMRuntime | null;
  editor: ReturnType<typeof useEditorContext>;
  isActive: () => boolean;
  onLeafNeedsIsland: (leafKey: NodeKey, parentKey: NodeKey | null) => void;
  renderersRef: React.RefObject<BlockFlowRenderers>;
  resolveLeafSpec: (text: TextNode) => NormalizedDOMLeafSpec | null;
  runOwned: <T>(fn: () => T) => T;
  textFlowByNodeKey: ReadonlyMap<NodeKey, NativeTextFlowRecord>;
  textLeafRecordsByKey: ReadonlyMap<NodeKey, NativeTextLeafRecord>;
  triggerFallback: () => void;
}>): void => {
  const touchedFlows = new Set<NativeTextFlowRecord>();
  const immediateApplies: Array<() => boolean> = [];

  for (const key of changedNodeKeys) {
    const tf = textFlowByNodeKey.get(key);

    if (tf) {
      touchedFlows.add(tf);
      continue;
    }

    const rec = textLeafRecordsByKey.get(key);

    if (!rec) continue;
    const applyDecoration = (): boolean => {
      if (!isActive()) return false;
      const live = readNodeByKey(editor, key).node;
      const liveText =
        live && 'text' in live && typeof live.text === 'string'
          ? (live as TextNode)
          : rec.node;
      const leafSpec = resolveLeafSpec(liveText);

      if (!leafSpec) {
        if (canUseReactIslands) {
          onLeafNeedsIsland(key, rec.parentElement?.nodeKey ?? null);
        } else {
          triggerFallback();
        }

        return false;
      }
      const decorations =
        decorationStore?.getNodeSnapshot(key) ?? EMPTY_DECORATION_SLICES;

      rec.node = liveText;
      rec.leafSpec = leafSpec;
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
        true,
        rec.parentElement?.node ?? null
      );

      return true;
    };

    if (
      !editableRuntime?.deferCompositionDOMWrite(rec.dom, () => {
        if (runOwned(applyDecoration)) {
          editableRuntime.requestSelectionExportAfterDOMCommit();
        }
      })
    ) {
      immediateApplies.push(applyDecoration);
    }
  }

  if (immediateApplies.length > 0) {
    let mutated = false;

    runOwned(() => {
      for (const apply of immediateApplies) {
        if (apply()) mutated = true;
      }
    });
    if (mutated) {
      editableRuntime?.requestSelectionExportAfterDOMCommit();
    }
  }

  for (const tf of touchedFlows) {
    scheduleImperativeTextFlowReconcile(tf.host, true);
  }
};

export const buildBlockFlowTextLeafRecord = ({
  binder,
  decorationStore,
  doc,
  editableRuntime,
  isLast,
  isSingleChild,
  leafSpec,
  node,
  nodeKey,
  ownRenderRevision,
  parentElement,
  renderersRef,
  textLeafRecordsByKey,
}: Readonly<{
  binder: NativeNodeBinder;
  decorationStore: ReturnType<typeof useDecorationManager>;
  doc: Document;
  editableRuntime: EditableDOMRuntime | null;
  isLast: boolean;
  isSingleChild: boolean;
  leafSpec: NormalizedDOMLeafSpec;
  node: TextNode;
  nodeKey: NodeKey;
  ownRenderRevision: number;
  parentElement: NativeElementRecord | null;
  renderersRef: React.RefObject<BlockFlowRenderers>;
  textLeafRecordsByKey: Map<NodeKey, NativeTextLeafRecord>;
}>): NativeTextLeafRecord => {
  const span = doc.createElement('span');

  span.setAttribute('data-editor-node', 'text');
  binder.bind(span, node, nodeKey);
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
    leafSpec,
    node,
    nodeKey,
    ownRenderRevision,
    parentElement,
    parentIsInline,
  };

  textLeafRecordsByKey.set(nodeKey, rec);

  return rec;
};

export const updateBlockFlowTextLeafRecord = ({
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
  onDOMMutated,
  parentIsInline,
  prevRec,
  renderersRef,
  revisionChanged,
}: Readonly<{
  binder: NativeNodeBinder;
  child: TextNode;
  childKey: NodeKey;
  curRenderRevision: number;
  decorationStore: ReturnType<typeof useDecorationManager>;
  doc: Document;
  editableRuntime: EditableDOMRuntime | null;
  isLast: boolean;
  isSingleChild: boolean;
  leafSpec: NormalizedDOMLeafSpec;
  onDOMMutated?: () => void;
  parentIsInline: boolean;
  prevRec: NativeTextLeafRecord;
  renderersRef: React.RefObject<BlockFlowRenderers>;
  revisionChanged: boolean;
}>): NativeTextLeafRecord => {
  const decorations =
    decorationStore?.getNodeSnapshot(childKey) ?? EMPTY_DECORATION_SLICES;

  binder.update(prevRec.dom, prevRec.node, child, childKey);

  const applyLeafDOM = (): boolean => {
    const {
      domSpec,
      renderLeaf: curRenderLeaf,
      renderText: curRenderText,
    } = renderersRef.current;
    const domSync = getDOMTextSyncCapability({
      decorations,
      hasText: child.text.length > 0,
      marks: extractTextMarks(child),
      renderLeaf: domSpec?.leaf ? undefined : curRenderLeaf,
      renderText: curRenderText,
    });
    const canPatchInPlace =
      !revisionChanged &&
      prevRec.fastTextNode !== null &&
      prevRec.fastTextNode.isConnected &&
      prevRec.dom.contains(prevRec.fastTextNode) &&
      prevRec.fastTextNode.parentNode?.childNodes.length === 1 &&
      child.text.length > 0 &&
      decorations.length === 0 &&
      !isTrailingDisplayNewline(child.text, true, isLast) &&
      leafSpecsEqual(prevRec.leafSpec, leafSpec) &&
      domSync.enabled ===
        (prevRec.dom.getAttribute('data-editor-dom-sync') === 'true') &&
      (domSync.reason ?? null) ===
        prevRec.dom.getAttribute('data-editor-dom-sync-reason');

    let mutated = false;

    if (canPatchInPlace && prevRec.fastTextNode) {
      if (prevRec.fastTextNode.data !== child.text) {
        markDOMSyncMutationTarget(prevRec.fastTextNode, 'characterData');
        prevRec.fastTextNode.data = child.text;
        mutated = true;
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
        true,
        prevRec.parentElement?.node ?? null
      );
      mutated = true;
    }
    prevRec.leafSpec = leafSpec;
    prevRec.ownRenderRevision = curRenderRevision;

    return mutated;
  };

  const deferred = editableRuntime?.deferCompositionDOMWrite(
    prevRec.dom,
    () => {
      if (applyLeafDOM()) {
        editableRuntime.requestSelectionExportAfterDOMCommit();
      }
    }
  );

  if (!deferred && applyLeafDOM()) {
    onDOMMutated?.();
  }

  prevRec.node = child;
  prevRec.isLast = isLast;
  prevRec.isSingleChild = isSingleChild;
  prevRec.parentIsInline = parentIsInline;

  return prevRec;
};
