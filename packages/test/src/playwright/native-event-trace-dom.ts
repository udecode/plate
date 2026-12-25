import type { readEditorNodePath } from './dom-eval-helpers';
import type {
  BrowserNativeEventTraceDOMDelta,
  BrowserNativeEventTraceNodeSnapshot,
  BrowserNativeEventTraceRect,
  BrowserNativeEventTraceSelectionSnapshot,
  BrowserNativeEventTraceTargetRangeSnapshot,
  BrowserNativeEventTraceTextNodeDelta,
  BrowserNativeEventTraceTextNodeSnapshot,
} from './types';

// Self-contained factory embedded into startBrowserNativeEventTrace; keep all
// helpers inside so Playwright serializes it with zero external closures.
export function createNativeTraceDomTools(
  element: HTMLElement,
  readPath: typeof readEditorNodePath
) {
  const nodeIds = new WeakMap<Text, string>();
  let nodeId = 0;

  const rootNode = element.getRootNode() as Document | ShadowRoot;
  const { ownerDocument } = element;
  const handle = (element as Record<string, any>).__EDITOR_BROWSER_HANDLE__;

  const getRootSelection = () =>
    'getSelection' in rootNode
      ? rootNode.getSelection()
      : ownerDocument.getSelection();

  const readElementPath = (target: Element | null | undefined) => {
    const resolved = readPath(target, handle);
    return resolved ? resolved.join(',') : null;
  };

  const getParentSignature = (parent: Element | null) => {
    if (!parent) return null;
    const path = readElementPath(parent.closest('[data-editor-node="text"]'));
    const ownPath = readElementPath(parent);
    const directParent = parent.parentElement;
    const sameTagIndex = directParent
      ? Array.from(directParent.children)
          .filter((sibling) => sibling.tagName === parent.tagName)
          .indexOf(parent)
      : 0;
    return `${parent.tagName.toLowerCase()}[${sameTagIndex}]${
      ownPath ? `[path=${ownPath}]` : ''
    }${path ? `[text=${path}]` : ''}`;
  };

  const getNodeSnapshot = (
    node: Node | null
  ): BrowserNativeEventTraceNodeSnapshot => {
    if (!node) {
      return {
        nodeName: null,
        parentNodeName: null,
        parentPath: null,
        parentSignature: null,
        path: null,
        text: null,
      };
    }
    const elementNode =
      node.nodeType === Node.ELEMENT_NODE ? (node as Element) : null;
    const parent =
      node.nodeType === Node.TEXT_NODE
        ? node.parentElement
        : (elementNode?.parentElement ?? null);
    const textNodeOwner = (elementNode ?? parent)?.closest(
      '[data-editor-node="text"]'
    );
    return {
      nodeName: node.nodeName,
      parentNodeName: parent?.nodeName ?? null,
      parentPath: readElementPath(parent),
      parentSignature: getParentSignature(parent),
      path: readElementPath(textNodeOwner),
      text: node.textContent ?? null,
    };
  };

  const takeSelection = (): BrowserNativeEventTraceSelectionSnapshot => {
    const selection = getRootSelection();
    if (!selection || selection.rangeCount === 0) {
      return {
        anchor: null,
        anchorOffset: null,
        collapsed: null,
        focus: null,
        focusOffset: null,
        rangeCount: selection?.rangeCount ?? 0,
        selectedText: '',
      };
    }
    return {
      anchor: getNodeSnapshot(selection.anchorNode),
      anchorOffset: selection.anchorOffset,
      collapsed: selection.isCollapsed,
      focus: getNodeSnapshot(selection.focusNode),
      focusOffset: selection.focusOffset,
      rangeCount: selection.rangeCount,
      selectedText: (selection.toString() ?? '').replace(/\uFEFF/g, ''),
    };
  };

  const toRectSnapshots = (
    rects: DOMRectList | readonly DOMRect[]
  ): BrowserNativeEventTraceRect[] =>
    Array.from(rects).map((rect) => ({
      height: rect.height,
      width: rect.width,
      x: rect.x,
      y: rect.y,
    }));

  const takeTargetRanges = (
    event: InputEvent
  ): BrowserNativeEventTraceTargetRangeSnapshot[] =>
    Array.from(event.getTargetRanges?.() ?? []).map((range) => {
      let rects: BrowserNativeEventTraceRect[] = [];
      try {
        const liveRange = ownerDocument.createRange();
        liveRange.setStart(range.startContainer, range.startOffset);
        liveRange.setEnd(range.endContainer, range.endOffset);
        rects = toRectSnapshots(liveRange.getClientRects());
      } catch {
        rects = [];
      }
      return {
        collapsed: range.collapsed,
        end: getNodeSnapshot(range.endContainer),
        endOffset: range.endOffset,
        rects,
        start: getNodeSnapshot(range.startContainer),
        startOffset: range.startOffset,
      };
    });

  const getTextNodeId = (textNode: Text) => {
    let id = nodeIds.get(textNode);
    if (!id) {
      id = `text-${(nodeId += 1)}`;
      nodeIds.set(textNode, id);
    }
    return id;
  };

  const snapshotTextNodes = (): BrowserNativeEventTraceTextNodeSnapshot[] => {
    const snapshot: BrowserNativeEventTraceTextNodeSnapshot[] = [];
    const walker = ownerDocument.createTreeWalker(
      element,
      NodeFilter.SHOW_TEXT
    );
    let node = walker.nextNode();
    while (node) {
      const textNode = node as Text;
      const parent = textNode.parentElement;
      if (parent) {
        snapshot.push({
          id: getTextNodeId(textNode),
          parentPath: readElementPath(parent),
          parentSignature: getParentSignature(parent) ?? parent.nodeName,
          text: textNode.data,
        });
      }
      node = walker.nextNode();
    }
    return snapshot;
  };

  const diffTextNodes = (
    before: BrowserNativeEventTraceTextNodeSnapshot[] | null,
    after: BrowserNativeEventTraceTextNodeSnapshot[]
  ): BrowserNativeEventTraceDOMDelta | null => {
    if (!before) return null;
    const deltas: BrowserNativeEventTraceTextNodeDelta[] = [];
    const afterById = new Map(after.map((node) => [node.id, node]));
    const beforeById = new Map(before.map((node) => [node.id, node]));
    for (const beforeNode of before) {
      const afterNode = afterById.get(beforeNode.id);
      if (!afterNode) {
        deltas.push({ after: null, before: beforeNode, type: 'deleted' });
      } else if (beforeNode.text !== afterNode.text) {
        deltas.push({ after: afterNode, before: beforeNode, type: 'modified' });
      } else if (beforeNode.parentSignature !== afterNode.parentSignature) {
        deltas.push({ after: afterNode, before: beforeNode, type: 'moved' });
      }
    }
    for (const afterNode of after) {
      if (!beforeById.has(afterNode.id)) {
        deltas.push({ after: afterNode, before: null, type: 'added' });
      }
    }
    return { textNodes: deltas };
  };

  return {
    diffTextNodes,
    ownerDocument,
    snapshotTextNodes,
    takeSelection,
    takeTargetRanges,
  };
}
