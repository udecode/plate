import {
  type Descendant,
  type Editor,
  HistoryReplayPort,
  isElementNode,
  isTextNode,
  pathCompare,
  pathEquals,
  type Path,
  type Point,
  type TextSelection,
  type Transaction,
} from '../core';
import { toDOMPoint } from './reconciler';
import type {
  EditorDomElement,
  ForeignSurfaceRegistry,
  MountedBlockSlotView,
  MountEditorOptions,
} from './types';

function formatShortcut(event: KeyboardEvent): string {
  const parts: string[] = [];
  if (event.metaKey || event.ctrlKey) parts.push('Mod');
  if (event.altKey) parts.push('Alt');
  if (event.shiftKey) parts.push('Shift');
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  parts.push(key);
  return parts.join('+');
}

function comparePoints(a: Point, b: Point): -1 | 0 | 1 {
  const cmp = pathCompare(a.path, b.path);
  if (cmp !== 0) return cmp;
  if (a.offset < b.offset) return -1;
  if (a.offset > b.offset) return 1;
  return 0;
}

function isCollapsedSelection(sel: TextSelection): boolean {
  return (
    sel.anchor.offset === sel.focus.offset &&
    pathEquals(sel.anchor.path, sel.focus.path)
  );
}

// Surrogate-pair safe backward deletion step (deletes full UTF-16 pair for emoji/astral chars).
function prevCodePointLength(text: string, offset: number): number {
  if (offset <= 0) return 0;
  if (offset >= 2) {
    const low = text.charCodeAt(offset - 1);
    const high = text.charCodeAt(offset - 2);
    if (
      low >= 0xdc_00 &&
      low <= 0xdf_ff &&
      high >= 0xd8_00 &&
      high <= 0xdb_ff
    ) {
      return 2;
    }
  }
  return 1;
}

// Surrogate-pair safe forward deletion step.
function nextCodePointLength(text: string, offset: number): number {
  if (offset >= text.length) return 0;
  if (offset + 1 < text.length) {
    const high = text.charCodeAt(offset);
    const low = text.charCodeAt(offset + 1);
    if (
      high >= 0xd8_00 &&
      high <= 0xdb_ff &&
      low >= 0xdc_00 &&
      low <= 0xdf_ff
    ) {
      return 2;
    }
  }
  return 1;
}

function findWordBackwardStart(text: string, offset: number): number {
  let i = offset;
  while (i > 0 && /\s/.test(text[i - 1])) i -= 1;
  while (i > 0 && !/\s/.test(text[i - 1])) i -= 1;
  return i;
}

function findFirstLeafPath(
  children: readonly Descendant[],
  prefix: Path = []
): Path {
  for (let i = 0; i < children.length; i += 1) {
    const n = children[i];
    if (isTextNode(n)) return [...prefix, i];
    if (isElementNode(n) && n.children.length > 0) {
      return findFirstLeafPath(n.children, [...prefix, i]);
    }
  }
  return [...prefix, 0];
}

function findLastLeafPoint(node: Descendant, prefix: Path): Point {
  if (isTextNode(node)) {
    return { offset: node.text.length, path: prefix };
  }
  if (node.children.length === 0) {
    return { offset: 0, path: [...prefix, 0] };
  }
  const lastIdx = node.children.length - 1;
  return findLastLeafPoint(node.children[lastIdx], [...prefix, lastIdx]);
}

function findEnclosingBlockEl(
  editable: HTMLElement,
  node: Node | null
): EditorDomElement | null {
  let cur: Node | null = node;
  while (cur && cur !== editable) {
    if (cur.nodeType === 1) {
      const el = cur as EditorDomElement;
      if (typeof el.__edBlockIdx === 'number') return el;
    }
    cur = cur.parentNode;
  }
  return null;
}

function fromDOMPoint(
  editable: HTMLElement,
  children: readonly Descendant[],
  node: Node | null,
  offset: number
): Point | null {
  if (!node || !editable.contains(node)) return null;
  const blockEl = findEnclosingBlockEl(editable, node);
  if (!blockEl || typeof blockEl.__edBlockIdx !== 'number') return null;
  const blockIdx = blockEl.__edBlockIdx;
  const blockNode = children[blockIdx];
  if (!blockNode) return null;

  // Fast lane: direct single-leaf block text node
  if (blockEl.__edTextNode && node === blockEl.__edTextNode) {
    return {
      offset: Math.max(0, Math.min(offset, blockEl.__edTextNode.data.length)),
      path: [blockIdx, 0],
    };
  }

  // Structural reverse walk: collect (TextNode -> Path) pairs inside blockEl in document order
  const textNodes: globalThis.Text[] = [];
  const walkDom = (n: Node) => {
    if (n.nodeType === 3) {
      textNodes.push(n as globalThis.Text);
      return;
    }
    if (n.nodeType === 1) {
      const el = n as HTMLElement;
      if (
        el.hasAttribute('data-widget-portal') ||
        el.hasAttribute('data-foreign-surface')
      ) {
        return;
      }
      for (const child of n.childNodes) walkDom(child);
    }
  };
  walkDom(blockEl);

  const nonEmptyLeafPaths: Array<{
    readonly len: number;
    readonly path: Path;
  }> = [];
  const walkModel = (n: Descendant, p: Path) => {
    if (isTextNode(n)) {
      if (n.text.length > 0) {
        nonEmptyLeafPaths.push({ len: n.text.length, path: p });
      }
      return;
    }
    for (let i = 0; i < n.children.length; i += 1) {
      walkModel(n.children[i], [...p, i]);
    }
  };
  walkModel(blockNode, [blockIdx]);

  if (node.nodeType === 3) {
    const idx = textNodes.indexOf(node as globalThis.Text);
    if (idx !== -1 && idx < nonEmptyLeafPaths.length) {
      const target = nonEmptyLeafPaths[idx];
      return {
        offset: Math.max(0, Math.min(offset, target.len)),
        path: target.path,
      };
    }
  }

  // Fallback to first leaf in block when caret is on element boundary (e.g. empty block <p><br></p>)
  const firstLeafPath = findFirstLeafPath(
    isElementNode(blockNode) ? blockNode.children : [blockNode],
    [blockIdx]
  );
  return { offset: 0, path: firstLeafPath };
}

function deleteSelectedRange(
  tx: Transaction,
  sel: TextSelection,
  root: string | undefined
): Point {
  const [from, to] =
    comparePoints(sel.anchor, sel.focus) <= 0
      ? [sel.anchor, sel.focus]
      : [sel.focus, sel.anchor];

  if (pathEquals(from.path, to.path)) {
    const len = to.offset - from.offset;
    if (len > 0) tx.deleteText(from.path, from.offset, len, root);
    return from;
  }

  // Same top-level block, different leaves
  if (
    from.path[0] === to.path[0] &&
    from.path.length === 2 &&
    to.path.length === 2
  ) {
    const blockIdx = from.path[0];
    const startLeafIdx = from.path[1];
    const endLeafIdx = to.path[1];
    const doc = tx.getValue();
    const list =
      root === undefined
        ? doc.children
        : doc.roots && Object.hasOwn(doc.roots, root)
          ? doc.roots[root]
          : [];
    const block = list[blockIdx];
    if (block && isElementNode(block)) {
      const endLeaf = block.children[endLeafIdx];
      if (endLeaf && isTextNode(endLeaf) && to.offset > 0) {
        tx.deleteText([blockIdx, endLeafIdx], 0, to.offset, root);
      }
      if (endLeafIdx > startLeafIdx + 1) {
        tx.removeNodes(
          [blockIdx],
          startLeafIdx + 1,
          endLeafIdx - startLeafIdx - 1,
          root
        );
      }
      const startLeaf = block.children[startLeafIdx];
      if (startLeaf && isTextNode(startLeaf)) {
        const tailLen = startLeaf.text.length - from.offset;
        if (tailLen > 0) {
          tx.deleteText([blockIdx, startLeafIdx], from.offset, tailLen, root);
        }
      }
    }
    return from;
  }

  // Cross-block range deletion: trim tail of start block, trim head of end block, remove middle blocks, join start+end.
  const startBlock = from.path[0];
  const endBlock = to.path[0];
  const getCurList = () => {
    const doc = tx.getValue();
    return root === undefined
      ? doc.children
      : doc.roots && Object.hasOwn(doc.roots, root)
        ? doc.roots[root]
        : [];
  };

  // Trim end leaf prefix
  if (to.offset > 0) {
    tx.deleteText(to.path, 0, to.offset, root);
  }
  // Remove intermediate blocks between startBlock and endBlock
  if (endBlock > startBlock + 1) {
    tx.removeNodes([], startBlock + 1, endBlock - startBlock - 1, root);
  }
  // Trim start leaf suffix
  const curStartBlock = getCurList()[startBlock];
  if (curStartBlock && isElementNode(curStartBlock)) {
    const startLeaf =
      from.path.length === 2 ? curStartBlock.children[from.path[1]] : null;
    if (startLeaf && isTextNode(startLeaf)) {
      const tailLen = startLeaf.text.length - from.offset;
      if (tailLen > 0) {
        tx.deleteText(from.path, from.offset, tailLen, root);
      }
    }
  }
  // Join end block (now at startBlock + 1) into startBlock
  if (startBlock + 1 < getCurList().length) {
    tx.joinNodes([startBlock + 1], root);
  }
  return from;
}

export interface InputControllerHandle {
  readonly destroy: () => void;
  readonly syncSelectionToDOM: () => void;
  readonly updateReadOnly: (readOnly: boolean) => void;
  readonly updateSemanticClick: (
    handler: MountEditorOptions['onSemanticClick']
  ) => void;
}

export function attachInputController(
  editable: HTMLElement,
  editor: Editor,
  slotView: MountedBlockSlotView,
  foreignSurfaces: ForeignSurfaceRegistry,
  options: MountEditorOptions
): InputControllerHandle {
  const { root } = options;
  const doc = editable.ownerDocument;
  let readOnly = Boolean(options.readOnly);
  let { onSemanticClick } = options;
  let composing = false;
  let suppressSelectionSync = false;

  const getActiveSelection = (): TextSelection | null => {
    const sel = editor.read.selection();
    if (sel && sel.kind === 'text' && sel.root === root) {
      return sel;
    }
    return null;
  };

  const getActiveTextPoint = (): Point => {
    const sel = getActiveSelection();
    if (sel) return sel.anchor;
    const children = editor.read.children(root);
    const first = children[0];
    if (first && isElementNode(first) && first.children.length > 0) {
      const firstPath = findFirstLeafPath(first.children, [0]);
      const leaf = editor.read.node(firstPath, root);
      return {
        offset: leaf && isTextNode(leaf) ? leaf.text.length : 0,
        path: firstPath,
      };
    }
    return { offset: 0, path: [0, 0] };
  };

  const syncSelectionToDOM = () => {
    if (composing) return;
    const sel = getActiveSelection();
    const domSel = doc.defaultView?.getSelection?.();
    if (!sel || !domSel) return;
    const children = editor.read.children(root);
    const anchorDom = toDOMPoint(slotView, sel.anchor, children);
    const focusDom = toDOMPoint(slotView, sel.focus, children);
    if (!anchorDom || !focusDom) return;
    if (
      domSel.anchorNode === anchorDom[0] &&
      domSel.anchorOffset === anchorDom[1] &&
      domSel.focusNode === focusDom[0] &&
      domSel.focusOffset === focusDom[1]
    ) {
      return;
    }
    suppressSelectionSync = true;
    try {
      if (typeof domSel.setBaseAndExtent === 'function') {
        domSel.setBaseAndExtent(
          anchorDom[0],
          anchorDom[1],
          focusDom[0],
          focusDom[1]
        );
      } else {
        const range = doc.createRange();
        const forward = comparePoints(sel.anchor, sel.focus) <= 0;
        const [startDom, endDom] = forward
          ? [anchorDom, focusDom]
          : [focusDom, anchorDom];
        range.setStart(startDom[0], startDom[1]);
        range.setEnd(endDom[0], endDom[1]);
        domSel.removeAllRanges();
        domSel.addRange(range);
      }
    } finally {
      suppressSelectionSync = false;
    }
  };

  const onSelectionChange = () => {
    if (composing || suppressSelectionSync) return;
    const domSel = doc.defaultView?.getSelection?.();
    if (!domSel || !domSel.anchorNode || !domSel.focusNode) return;
    if (!editable.contains(domSel.anchorNode)) return;
    if (foreignSurfaces.contains(domSel.anchorNode)) return;

    const children = editor.read.children(root);
    const anchor = fromDOMPoint(
      editable,
      children,
      domSel.anchorNode,
      domSel.anchorOffset
    );
    const focus = fromDOMPoint(
      editable,
      children,
      domSel.focusNode,
      domSel.focusOffset
    );
    if (!anchor || !focus) return;

    const prev = getActiveSelection();
    if (
      prev &&
      prev.anchor.offset === anchor.offset &&
      prev.focus.offset === focus.offset &&
      pathEquals(prev.anchor.path, anchor.path) &&
      pathEquals(prev.focus.path, focus.path)
    ) {
      return;
    }

    editor.tx(
      (tx) => {
        tx.setSelection({
          anchor,
          focus,
          kind: 'text',
          ...(root !== undefined ? { root } : {}),
        });
      },
      { origin: 'dom:selection', save: false }
    );
  };

  const onCompositionStart = (event: Event) => {
    if (foreignSurfaces.contains(event.target)) return;
    composing = true;
    const pt = getActiveTextPoint();
    slotView.pinBlock?.(pt.path[0] ?? 0, 'composition');
  };

  const onCompositionEnd = (rawEvent: Event) => {
    if (foreignSurfaces.contains(rawEvent.target)) return;
    composing = false;
    slotView.clearPins?.('composition');
    if (readOnly) return;
    const event = rawEvent as CompositionEvent;
    const data = typeof event.data === 'string' ? event.data : '';
    if (data.length === 0) return;

    const activeSel = getActiveSelection();
    editor.tx(
      (tx) => {
        const pt =
          activeSel && !isCollapsedSelection(activeSel)
            ? deleteSelectedRange(tx, activeSel, root)
            : getActiveTextPoint();
        tx.insertText(pt.path, pt.offset, data, root);
        const nextPt: Point = {
          offset: pt.offset + data.length,
          path: pt.path,
        };
        tx.setSelection({
          anchor: nextPt,
          focus: nextPt,
          kind: 'text',
          ...(root !== undefined ? { root } : {}),
        });
      },
      { merge: false, origin: 'input:compositionEnd' }
    );
  };

  const commitCollapsedSelection = (tx: Transaction, pt: Point) => {
    tx.setSelection({
      anchor: pt,
      focus: pt,
      kind: 'text',
      ...(root !== undefined ? { root } : {}),
    });
  };

  const onBeforeInput = (rawEvent: Event) => {
    if (readOnly || composing) return;
    if (foreignSurfaces.contains(rawEvent.target)) return;
    const event = rawEvent as InputEvent;
    const { inputType } = event;
    const activeSel = getActiveSelection();
    const isRange = activeSel !== null && !isCollapsedSelection(activeSel);

    if (inputType === 'insertText' && typeof event.data === 'string') {
      // native-override: vNext DOM controller routes beforeinput text inserts through canonical steps
      event.preventDefault();
      const inserted = event.data;
      let caretAfter: Point = getActiveTextPoint();
      editor.tx(
        (tx) => {
          const pt = isRange
            ? deleteSelectedRange(tx, activeSel, root)
            : getActiveTextPoint();
          tx.insertText(pt.path, pt.offset, inserted, root);
          caretAfter = { offset: pt.offset + inserted.length, path: pt.path };
          commitCollapsedSelection(tx, caretAfter);
        },
        { merge: !isRange, origin: 'input:insertText' }
      );
      const leaf = editor.read.node(caretAfter.path, root);
      if (leaf && isTextNode(leaf) && editor.kit.inputRules.length > 0) {
        const beforeCursor = leaf.text.slice(0, caretAfter.offset);
        for (const rule of editor.kit.inputRules) {
          const match = beforeCursor.match(rule.match);
          if (match) {
            const handled = rule.run(editor, match, caretAfter);
            if (handled) break;
          }
        }
      }
      return;
    }

    if (inputType === 'deleteContentBackward') {
      // native-override: canonical backward deletion (range, grapheme, or offset-0 block join)
      event.preventDefault();
      if (isRange) {
        editor.tx(
          (tx) => {
            const collapsed = deleteSelectedRange(tx, activeSel, root);
            commitCollapsedSelection(tx, collapsed);
          },
          { merge: false, origin: 'input:deleteBackward' }
        );
        return;
      }
      const pt = getActiveTextPoint();
      const leaf = editor.read.node(pt.path, root);
      if (pt.offset > 0 && leaf && isTextNode(leaf)) {
        const delLen = prevCodePointLength(leaf.text, pt.offset);
        editor.tx(
          (tx) => {
            tx.deleteText(pt.path, pt.offset - delLen, delLen, root);
            commitCollapsedSelection(tx, {
              offset: pt.offset - delLen,
              path: pt.path,
            });
          },
          { merge: true, origin: 'input:deleteBackward' }
        );
        return;
      }
      // Offset 0: join with previous block when available
      const blockPath = pt.path.slice(0, -1);
      const blockIdx = blockPath.at(-1) ?? 0;
      if (blockIdx > 0) {
        const prevBlockPath = [...blockPath.slice(0, -1), blockIdx - 1];
        const prevBlock = editor.read.node(prevBlockPath, root);
        const joinTarget = prevBlock
          ? findLastLeafPoint(prevBlock, prevBlockPath)
          : { offset: 0, path: [...prevBlockPath, 0] };
        editor.tx(
          (tx) => {
            tx.joinNodes(blockPath, root);
            commitCollapsedSelection(tx, joinTarget);
          },
          { merge: false, origin: 'input:deleteBackwardJoin' }
        );
      }
      return;
    }

    if (inputType === 'deleteContentForward') {
      // native-override: canonical forward deletion (range, grapheme, or end-of-block join)
      event.preventDefault();
      if (isRange) {
        editor.tx(
          (tx) => {
            const collapsed = deleteSelectedRange(tx, activeSel, root);
            commitCollapsedSelection(tx, collapsed);
          },
          { merge: false, origin: 'input:deleteForward' }
        );
        return;
      }
      const pt = getActiveTextPoint();
      const leaf = editor.read.node(pt.path, root);
      if (leaf && isTextNode(leaf) && pt.offset < leaf.text.length) {
        const delLen = nextCodePointLength(leaf.text, pt.offset);
        editor.tx(
          (tx) => {
            tx.deleteText(pt.path, pt.offset, delLen, root);
            commitCollapsedSelection(tx, pt);
          },
          { merge: true, origin: 'input:deleteForward' }
        );
        return;
      }
      const blockPath = pt.path.slice(0, -1);
      const nextBlockPath = [
        ...blockPath.slice(0, -1),
        (blockPath.at(-1) ?? 0) + 1,
      ];
      if (editor.read.node(nextBlockPath, root)) {
        editor.tx(
          (tx) => {
            tx.joinNodes(nextBlockPath, root);
            commitCollapsedSelection(tx, pt);
          },
          { merge: false, origin: 'input:deleteForwardJoin' }
        );
      }
      return;
    }

    if (
      inputType === 'deleteWordBackward' ||
      inputType === 'deleteSoftLineBackward' ||
      inputType === 'deleteByCut'
    ) {
      // native-override: canonical word/line/cut deletion through vNext steps
      event.preventDefault();
      if (isRange) {
        editor.tx(
          (tx) => {
            const collapsed = deleteSelectedRange(tx, activeSel, root);
            commitCollapsedSelection(tx, collapsed);
          },
          { merge: false, origin: `input:${inputType}` }
        );
        return;
      }
      const pt = getActiveTextPoint();
      const leaf = editor.read.node(pt.path, root);
      if (!leaf || !isTextNode(leaf) || pt.offset <= 0) return;
      const startOff =
        inputType === 'deleteSoftLineBackward'
          ? 0
          : findWordBackwardStart(leaf.text, pt.offset);
      const delLen = pt.offset - startOff;
      if (delLen <= 0) return;
      editor.tx(
        (tx) => {
          tx.deleteText(pt.path, startOff, delLen, root);
          commitCollapsedSelection(tx, { offset: startOff, path: pt.path });
        },
        { merge: false, origin: `input:${inputType}` }
      );
      return;
    }

    if (inputType === 'insertParagraph' || inputType === 'insertLineBreak') {
      // native-override: canonical paragraph split preserving nested block paths
      event.preventDefault();
      editor.tx(
        (tx) => {
          const pt = isRange
            ? deleteSelectedRange(tx, activeSel, root)
            : getActiveTextPoint();
          tx.splitNode(pt.path, pt.offset, undefined, root);
          const blockPath = pt.path.slice(0, -1);
          const nextBlockPath = [
            ...blockPath.slice(0, -1),
            (blockPath.at(-1) ?? 0) + 1,
          ];
          const nextPt: Point = { offset: 0, path: [...nextBlockPath, 0] };
          commitCollapsedSelection(tx, nextPt);
        },
        { merge: false, origin: 'input:insertParagraph' }
      );
      return;
    }

    if (inputType === 'historyUndo') {
      // native-override: route browser historyUndo to vNext HistoryReplayPort
      event.preventDefault();
      editor.getPort(HistoryReplayPort)?.undo();
      return;
    }

    if (inputType === 'historyRedo') {
      // native-override: route browser historyRedo to vNext HistoryReplayPort
      event.preventDefault();
      editor.getPort(HistoryReplayPort)?.redo();
    }
  };

  const onKeyDown = (rawEvent: Event) => {
    if (readOnly || composing) return;
    if (foreignSurfaces.contains(rawEvent.target)) return;
    const event = rawEvent as KeyboardEvent;
    const combo = formatShortcut(event);
    const bindings = editor.kit.shortcuts.get(combo);
    if (!bindings || bindings.length === 0) return;

    for (const b of bindings) {
      const entry = editor.kit.pluginsByKey.get(b.pluginKey);
      if (!entry) continue;
      const access = editor.use(entry.handle);
      const handled = b.handler({
        editor,
        options: access.options,
        state: access.state,
      });
      if (handled) {
        // native-override: plugin keyboard shortcut explicitly handled keydown
        event.preventDefault();
        break;
      }
    }
  };

  const onPaste = (rawEvent: Event) => {
    if (readOnly) return;
    if (foreignSurfaces.contains(rawEvent.target)) return;
    const event = rawEvent as ClipboardEvent;
    const text = event.clipboardData?.getData('text/plain');
    if (!text) return;
    // native-override: canonical clipboard plain-text paste replacing any selected range
    event.preventDefault();
    const activeSel = getActiveSelection();
    const isRange = activeSel !== null && !isCollapsedSelection(activeSel);
    editor.tx(
      (tx) => {
        const pt = isRange
          ? deleteSelectedRange(tx, activeSel, root)
          : getActiveTextPoint();
        tx.insertText(pt.path, pt.offset, text, root);
        const nextPt: Point = {
          offset: pt.offset + text.length,
          path: pt.path,
        };
        commitCollapsedSelection(tx, nextPt);
      },
      { merge: false, origin: 'clipboard:paste' }
    );
  };

  // Lane 2 delegated root click handler for DOM-owned semantic spans & links
  const onClick = (rawEvent: Event) => {
    if (!onSemanticClick) return;
    if (foreignSurfaces.contains(rawEvent.target)) return;
    const event = rawEvent as MouseEvent;
    let cur = event.target as HTMLElement | null;
    while (cur && cur !== editable) {
      for (const attr of [
        'data-comment-id',
        'data-suggestion-id',
        'data-semantic-link',
      ]) {
        const val = cur.getAttribute?.(attr);
        if (val !== null && val !== undefined) {
          onSemanticClick({
            attrName: attr,
            attrValue: val,
            element: cur,
            event,
          });
          return;
        }
      }
      cur = cur.parentElement;
    }
  };

  editable.addEventListener('compositionstart', onCompositionStart);
  editable.addEventListener('compositionend', onCompositionEnd);
  editable.addEventListener('beforeinput', onBeforeInput);
  editable.addEventListener('keydown', onKeyDown);
  editable.addEventListener('paste', onPaste);
  editable.addEventListener('click', onClick);
  doc.addEventListener('selectionchange', onSelectionChange);

  return {
    destroy: () => {
      editable.removeEventListener('compositionstart', onCompositionStart);
      editable.removeEventListener('compositionend', onCompositionEnd);
      editable.removeEventListener('beforeinput', onBeforeInput);
      editable.removeEventListener('keydown', onKeyDown);
      editable.removeEventListener('paste', onPaste);
      editable.removeEventListener('click', onClick);
      doc.removeEventListener('selectionchange', onSelectionChange);
    },
    syncSelectionToDOM,
    updateReadOnly: (next) => {
      readOnly = next;
    },
    updateSemanticClick: (handler) => {
      onSemanticClick = handler;
    },
  };
}
