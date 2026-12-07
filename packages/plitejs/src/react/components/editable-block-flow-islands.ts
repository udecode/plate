import type {
  Descendant,
  Element as ElementNode,
  NodeKey,
  Path,
  Text as TextNode,
} from '../..';
import {
  NODE_TO_INDEX,
  NODE_TO_PARENT,
  markDOMSyncMutationTarget,
} from '../../dom/internal';
import type { useDecorationManager } from '../decoration-context';
import type { EditableDOMRuntime } from '../editable/editable-dom-runtime';
import type { useEditorContext } from '../hooks/use-editor-context';
import type {
  NativeElementRecord,
  NativeTextFlowRecord,
} from './editable-block-flow-dom';
import {
  createEditableTextFlowHost,
  type EditableTextFlowEntry,
  runTextFlowReconcile,
} from './editable-text-flow';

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
