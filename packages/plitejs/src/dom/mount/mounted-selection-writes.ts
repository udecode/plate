export const getMountedSelection = (
  tree: Document | ShadowRoot
): globalThis.Selection | null => {
  const shadowSel = (
    tree as ShadowRoot & { getSelection?: () => globalThis.Selection | null }
  ).getSelection;

  if (typeof shadowSel === 'function') {
    return shadowSel.call(tree);
  }
  const doc = tree.nodeType === 9 ? (tree as Document) : tree.ownerDocument;

  return doc?.defaultView?.getSelection?.() ?? doc?.getSelection?.() ?? null;
};

/** Clear a DOM `Selection` for zero-React `mountEditor` views. */
export const clearMountedDOMSelection = (tree: Document | ShadowRoot): void => {
  getMountedSelection(tree)?.removeAllRanges();
};

/** Write a DOM `Selection` directly for zero-React `mountEditor` views without readback layout thrash. */
export const writeMountedDOMSelection = (
  selection: globalThis.Selection,
  anchorNode: Node,
  anchorOffset: number,
  focusNode: Node,
  focusOffset: number
): void => {
  if (
    anchorNode === focusNode &&
    anchorOffset === focusOffset &&
    typeof selection.collapse === 'function'
  ) {
    selection.collapse(anchorNode, anchorOffset);

    return;
  }
  if (typeof selection.setBaseAndExtent === 'function') {
    selection.setBaseAndExtent(
      anchorNode,
      anchorOffset,
      focusNode,
      focusOffset
    );

    return;
  }
  const doc = anchorNode.ownerDocument;

  if (!doc) return;
  const range = doc.createRange();

  range.setStart(anchorNode, anchorOffset);
  range.setEnd(focusNode, focusOffset);
  selection.removeAllRanges();
  selection.addRange(range);
};
