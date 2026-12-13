import {
  type Descendant,
  type Node,
  NodeApi,
  type Path,
  type Range,
  type Value,
} from '../..';
import {
  above as editorAbove,
  after as editorAfter,
  before as editorBefore,
  hasPath as editorHasPath,
  isBlock as editorIsBlock,
  isInline as editorIsInline,
  isVoid as editorIsVoid,
  point as editorPoint,
  range as editorRange,
} from '../../core/editor-static-api';
import { isDOMElement, isDOMNode } from '../utils/dom';
import { readDOMFragmentData } from './dom-clipboard-runtime';
import type { DOMEditor } from './dom-editor';

export const eventCarriesBlockFragment = <V extends Value>(
  editor: DOMEditor<V>,
  event: DragEvent | ClipboardEvent
) => {
  const data =
    'dataTransfer' in event ? event.dataTransfer : event.clipboardData;

  if (!data) {
    return false;
  }

  const slice = readDOMFragmentData(editor, data);

  if (!slice || slice.content.length === 0) {
    return false;
  }

  let nodes: readonly Descendant[] = slice.content;
  const sharedOpen = Math.min(slice.openStart, slice.openEnd);

  for (let depth = 0; depth < sharedOpen; depth += 1) {
    if (nodes.length !== 1) {
      break;
    }

    const only = nodes[0];

    if (!NodeApi.isElement(only) || editorIsInline(editor, only)) {
      break;
    }

    nodes = only.children;
  }

  return nodes.some(
    (node) => NodeApi.isElement(node) && !editorIsInline(editor, node)
  );
};

export const resolveBlockFragmentDropRange = <V extends Value>(
  editor: DOMEditor<V>,
  {
    path,
    resolveDOMNode,
    y,
  }: {
    path: Path | null;
    resolveDOMNode: (node: Node) => HTMLElement | null;
    y: number;
  }
): Range | null => {
  if (!path || !editorHasPath(editor, path)) {
    return null;
  }

  const targetNode = NodeApi.get(editor, path);
  const blockMatch =
    NodeApi.isElement(targetNode) && editorIsBlock(editor, targetNode)
      ? ([targetNode, path] as const)
      : editorAbove(editor, {
          at: path,
          match: (node) =>
            NodeApi.isElement(node) && editorIsBlock(editor, node),
        });

  if (!blockMatch) {
    return null;
  }

  const [block, blockPath] = blockMatch;

  if (!NodeApi.isElement(block) || editorIsVoid(editor, block)) {
    return null;
  }

  const blockElement = resolveDOMNode(block);

  if (!blockElement) {
    return null;
  }

  const rect = blockElement.getBoundingClientRect();
  const isBefore = y - rect.top < rect.bottom - y;
  const edge = editorPoint(editor, blockPath, {
    edge: isBefore ? 'start' : 'end',
  });
  const point = isBefore
    ? (editorBefore(editor, edge) ?? edge)
    : (editorAfter(editor, edge) ?? edge);

  return editorRange(editor, point);
};

export const resolveVoidEventRange = <V extends Value>(
  editor: DOMEditor<V>,
  {
    node,
    path,
    resolveDOMNode,
    target,
    x,
    y,
  }: {
    node: Node | null;
    path: Path | null;
    resolveDOMNode?: (node: Node) => HTMLElement | null;
    target: EventTarget | null;
    x: number;
    y: number;
  }
): Range | null => {
  if (
    !node ||
    !path ||
    !NodeApi.isElement(node) ||
    !editorIsVoid(editor, node)
  ) {
    return null;
  }

  const targetElement = isDOMElement(target)
    ? target
    : isDOMNode(target)
      ? target.parentElement
      : null;

  if (!targetElement) {
    return null;
  }

  const voidHost =
    resolveDOMNode?.(node) ??
    targetElement.closest<HTMLElement>(
      '[data-editor-node][data-editor-void="true"]'
    ) ??
    targetElement;
  const rect = voidHost.getBoundingClientRect();
  const isInline = editorIsInline(editor, node);
  const directionHost = voidHost.parentElement ?? voidHost;
  const isRtl =
    isInline &&
    directionHost.ownerDocument.defaultView?.getComputedStyle(directionHost)
      .direction === 'rtl';
  const isLeftHalf = x - rect.left < rect.left + rect.width - x;
  const isPrev = isInline
    ? isRtl
      ? !isLeftHalf
      : isLeftHalf
    : y - rect.top < rect.top + rect.height - y;

  const edge = editorPoint(editor, path, {
    edge: isPrev ? 'start' : 'end',
  });
  const point = isPrev ? editorBefore(editor, edge) : editorAfter(editor, edge);

  return point ? editorRange(editor, point) : null;
};
