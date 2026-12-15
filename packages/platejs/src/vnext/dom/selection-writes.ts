import type { ForeignSurfaceRegistry } from './types';

export function getSelectionForEditable(
  editable: HTMLElement
): Selection | null {
  const rootNode = editable.getRootNode();
  if (rootNode.nodeType === 11) {
    const shadowGetSelection = (
      rootNode as ShadowRoot & { getSelection?: () => Selection | null }
    ).getSelection;
    if (typeof shadowGetSelection === 'function') {
      return shadowGetSelection.call(rootNode);
    }
  }
  const doc = editable.ownerDocument;
  return doc.defaultView?.getSelection?.() ?? doc.getSelection?.() ?? null;
}

/** Returns a detached clone of the live DOM Selection range for read-only geometry/inspection. */
export function readEditableDOMSelectionRange(
  editable: HTMLElement,
  index = 0
): Range | null {
  const domSel = getSelectionForEditable(editable);
  if (!domSel || index < 0 || index >= domSel.rangeCount) return null;
  return domSel.getRangeAt(index).cloneRange();
}

function isValidDOMOffset(node: Node, offset: number): boolean {
  if (!Number.isInteger(offset) || offset < 0) return false;
  const maxOffset =
    node.nodeType === 3 ||
    node.nodeType === 4 ||
    node.nodeType === 7 ||
    node.nodeType === 8
      ? (node as CharacterData).length
      : node.childNodes.length;
  return offset <= maxOffset;
}

function canWriteEditableDOMSelection(
  editable: HTMLElement,
  anchorNode: Node,
  anchorOffset: number,
  focusNode: Node,
  focusOffset: number,
  foreignSurfaces?: ForeignSurfaceRegistry
): boolean {
  if (!editable.contains(anchorNode) || !editable.contains(focusNode)) {
    return false;
  }
  if (
    foreignSurfaces?.contains(anchorNode) ||
    foreignSurfaces?.contains(focusNode)
  ) {
    return false;
  }
  if (
    !isValidDOMOffset(anchorNode, anchorOffset) ||
    !isValidDOMOffset(focusNode, focusOffset)
  ) {
    return false;
  }

  const doc = editable.ownerDocument;
  const rootNode = editable.getRootNode();
  if (rootNode.nodeType === 11) {
    const shadowRoot = rootNode as ShadowRoot;
    const shadowActive = shadowRoot.activeElement;
    if (shadowActive) {
      if (foreignSurfaces?.contains(shadowActive)) return false;
      if (!editable.contains(shadowActive)) return false;
    } else if (
      editable.isConnected &&
      doc.activeElement &&
      doc.activeElement !== doc.body &&
      doc.activeElement !== doc.documentElement &&
      doc.activeElement !== shadowRoot.host
    ) {
      return false;
    }
    return true;
  }

  const active = doc.activeElement;
  if (active && foreignSurfaces?.contains(active)) {
    return false;
  }
  if (
    editable.isConnected &&
    active &&
    active !== doc.body &&
    active !== doc.documentElement &&
    !editable.contains(active)
  ) {
    return false;
  }

  return true;
}

/**
 * Editable-scoped DOM selection write gate for `platejs` vNext.
 * Refuses writes outside `editable`, into registered foreign surfaces, or when
 * focus belongs to another interactive surface.
 */
export function writeEditableDOMSelection(
  editable: HTMLElement,
  anchorNode: Node,
  anchorOffset: number,
  focusNode: Node,
  focusOffset: number,
  options?: {
    backward?: boolean;
    foreignSurfaces?: ForeignSurfaceRegistry;
  }
): boolean {
  const domSel = getSelectionForEditable(editable);
  if (!domSel) return false;
  if (
    !canWriteEditableDOMSelection(
      editable,
      anchorNode,
      anchorOffset,
      focusNode,
      focusOffset,
      options?.foreignSurfaces
    )
  ) {
    return false;
  }
  if (
    domSel.rangeCount > 0 &&
    domSel.anchorNode === anchorNode &&
    domSel.anchorOffset === anchorOffset &&
    domSel.focusNode === focusNode &&
    domSel.focusOffset === focusOffset
  ) {
    return false;
  }

  if (
    anchorNode === focusNode &&
    anchorOffset === focusOffset &&
    typeof domSel.collapse === 'function'
  ) {
    domSel.collapse(anchorNode, anchorOffset);
  } else if (typeof domSel.setBaseAndExtent === 'function') {
    domSel.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset);
  } else {
    const range = editable.ownerDocument.createRange();
    const [startNode, startOffset, endNode, endOffset] = options?.backward
      ? [focusNode, focusOffset, anchorNode, anchorOffset]
      : [anchorNode, anchorOffset, focusNode, focusOffset];
    range.setStart(startNode, startOffset);
    range.setEnd(endNode, endOffset);
    domSel.removeAllRanges();
    domSel.addRange(range);
  }
  return true;
}
