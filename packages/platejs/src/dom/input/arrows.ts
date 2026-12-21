import {
  type Descendant,
  type Editor,
  type ElementNode,
  type Path,
  type Point,
  type Selection,
  type TextSelection,
  isElementNode,
  isTextNode,
  pathCompare,
} from '../../core';
import {
  codePointStep,
  comparePoints,
  findFirstLeafPath,
  findLastLeafPoint,
  isCollapsedSelection,
} from '../input-helpers';
import { toDOMPoint } from '../reconciler';
import { getCaretViewportRect } from '../selection-writes';
import type { MountedBlockSlotView } from '../types';
import { wordDeleteOffset } from './delete';
import { isObjectBlock } from './object-selection';

export interface ObjectArrowContext {
  readonly doc: Document;
  readonly editable: HTMLElement;
  readonly editor: Editor;
  readonly getBlock: (index: number) => Descendant | null;
  readonly isSetRoot: () => boolean;
  readonly readNode: (path: Path) => Descendant | null | undefined;
  readonly root?: string;
  readonly slotView: MountedBlockSlotView;
  readonly syncSelectionToDOM: (
    track?: undefined,
    forceResetRanges?: boolean
  ) => void;
}

const hasText = (node: Descendant): boolean =>
  isTextNode(node) ? node.text.length > 0 : node.children.some(hasText);

export function objectArrow(
  ctx: ObjectArrowContext,
  event: KeyboardEvent,
  current: Selection | null,
  sel: TextSelection | null,
  blockPath: (path: Path) => Path
): boolean {
  if (ctx.isSetRoot()) return false;
  const { key } = event;
  if (
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    event.shiftKey ||
    !/^Arrow(Up|Down|Left|Right)$/.test(key)
  ) {
    return false;
  }

  const { doc, editable, editor, getBlock, readNode, root, slotView } = ctx;
  const rootOpt = root ? { root } : {};
  const toText = (point: Point): TextSelection => ({
    anchor: point,
    focus: point,
    kind: 'text',
    ...rootOpt,
  });
  const toObject = (path: Path): Selection => ({
    anchorPath: path,
    focusPath: path,
    kind: 'node',
    mode: 'object',
    paths: [path],
    ...rootOpt,
  });
  const horiz = key === 'ArrowLeft' || key === 'ArrowRight';
  const styleOf = (el: HTMLElement | null) =>
    el && doc.defaultView?.getComputedStyle?.(el);
  const isBack = (el: HTMLElement | null) =>
    horiz
      ? (styleOf(el)?.direction === 'rtl') === (key === 'ArrowRight')
      : key === 'ArrowUp';
  const domFor = (path: Path) => {
    const el = slotView.getBlockElement(path[0]);
    if (!el || path.length === 1) return el;
    const node = readNode(path);
    const k = node && editor.read.key(node, root);
    return k == null
      ? el
      : (el.querySelector<HTMLElement>(
          `[data-widget-key="${k}"],[data-editor-node-key="${k}"]`
        ) ?? el);
  };
  const hasCaption = (path: Path, node: ElementNode) => {
    const el = domFor(path);
    if (!el) return hasText(node);
    const cap = el.querySelector<HTMLElement>(
      'figcaption,[data-widget-content="true"]'
    );
    return !!cap && isCaptionElementVisible(doc, editable, cap, el);
  };
  const step = (
    path: Path,
    back: boolean,
    caption: boolean
  ): Selection | null => {
    const i = (path.at(-1) ?? 0) + (back ? -1 : 1);
    if (i < 0) return null;
    const adjPath = [...path.slice(0, -1), i];
    const adj = readNode(adjPath);
    if (!adj) return null;
    if (isElementNode(adj) && isObjectBlock(editor, adj)) {
      return back && caption && hasCaption(adjPath, adj)
        ? toText(findLastLeafPoint(adj, adjPath))
        : toObject(adjPath);
    }
    return toText(
      back
        ? findLastLeafPoint(adj, adjPath)
        : {
            offset: 0,
            path: isElementNode(adj)
              ? findFirstLeafPath(adj.children, adjPath)
              : adjPath,
          }
    );
  };

  const resolve = (): Selection | 'keep' | null => {
    if (current?.kind === 'node' && current.paths.length) {
      if ((current.root === 'main' ? undefined : current.root) !== root) {
        return null;
      }
      if (current.mode === 'object') {
        const p = current.paths[0];
        const n = readNode(p);
        if (!isElementNode(n) || !isObjectBlock(editor, n)) return null;
        const back = isBack(domFor(p) ?? editable);
        if (!back && hasCaption(p, n)) {
          return toText({ offset: 0, path: findFirstLeafPath(n.children, p) });
        }
        return step(p, back, true) ?? 'keep';
      }
      if (!horiz) return null;
      const back = isBack(editable);
      const sorted = [...current.paths].sort(pathCompare);
      const p = back ? sorted[0] : sorted.at(-1);
      return p ? (step(p, back, false) ?? 'keep') : null;
    }

    if (!sel || !isCollapsedSelection(sel)) return null;
    if (
      !horiz &&
      /^(vertical|sideways)-/.test(
        styleOf(slotView.getBlockElement(sel.focus.path[0] ?? 0) ?? editable)
          ?.writingMode ?? ''
      )
    ) {
      return null;
    }

    const atEdge = (node: ElementNode, path: Path, back: boolean) => {
      const edge: Point = back
        ? { offset: 0, path: findFirstLeafPath(node.children, path) }
        : findLastLeafPoint(node, path);
      if (horiz || !comparePoints(sel.focus, edge)) {
        return !comparePoints(sel.focus, edge);
      }
      const caret = getCaretViewportRect(editable);
      const dom = toDOMPoint(slotView, edge, null, getBlock);
      if (!caret || !dom) return true;
      const r = doc.createRange();
      r.setStart(...dom);
      r.collapse(true);
      const er = r.getClientRects()[0] ?? r.getBoundingClientRect();
      return (
        !er ||
        (!er.height && !er.width) ||
        Math.abs(back ? caret.top - er.top : caret.bottom - er.bottom) <=
          Math.max(4, (caret.height || 16) * 0.6)
      );
    };

    for (let len = 1; len <= sel.focus.path.length; len += 1) {
      const p = sel.focus.path.slice(0, len);
      const n = readNode(p);
      if (!isElementNode(n) || !isObjectBlock(editor, n)) continue;
      const back = isBack(domFor(p));
      if (atEdge(n, p, back)) return back ? toObject(p) : step(p, false, true);
      break;
    }

    const bp = blockPath(sel.focus.path);
    const blk = readNode(bp);
    const back = isBack(domFor(bp));
    const i = (bp.at(-1) ?? 0) + (back ? -1 : 1);
    return isElementNode(blk) &&
      i >= 0 &&
      isObjectBlock(editor, readNode([...bp.slice(0, -1), i])) &&
      atEdge(blk, bp, back)
      ? step(bp, back, true)
      : null;
  };

  const next = resolve();
  if (!next) return false;
  // native-override: step into or out of object blocks and their captions in model selection.
  event.preventDefault();
  if (next !== 'keep') {
    editor.tx((tx) => tx.setSelection(next), {
      origin: 'dom:selection',
      save: false,
    });
    ctx.syncSelectionToDOM(undefined, true);
  }
  return true;
}

export function navigationPoint(
  editor: Editor,
  key: KeyboardEvent,
  p: Point,
  adjacent: (p: Point, forward: boolean) => Point | null,
  root?: string
): Point | null {
  const verticalText =
    (key.key === 'ArrowDown' || key.key === 'ArrowUp') &&
    key.currentTarget instanceof Element &&
    key.currentTarget.ownerDocument.defaultView
      ?.getComputedStyle(key.currentTarget)
      .writingMode.startsWith('vertical');
  const horizontal =
    verticalText || key.key === 'ArrowRight' || key.key === 'ArrowLeft';
  const forward =
    key.key === 'ArrowRight' || key.key === 'ArrowDown' || key.key === 'End';
  const edge = (
    node: ReturnType<Editor['read']['blockAt']>,
    path: number[]
  ): Point | null => {
    if (!node || !isElementNode(node)) return null;
    return forward
      ? findLastLeafPoint(node, path)
      : { path: findFirstLeafPath(node.children, path), offset: 0 };
  };
  if (!horizontal) {
    if (
      (key.metaKey && key.key.startsWith('Arrow')) ||
      (key.ctrlKey && (key.key === 'Home' || key.key === 'End'))
    ) {
      const i = forward ? editor.read.blockCount(root) - 1 : 0;
      return edge(editor.read.blockAt(i, root), [i]);
    }
    if (key.altKey && key.shiftKey && key.key.startsWith('Arrow')) {
      return edge(editor.read.blockAt(p.path[0], root), [p.path[0]]);
    }
    if (
      !key.metaKey &&
      !key.ctrlKey &&
      !key.altKey &&
      (key.key === 'ArrowDown' || key.key === 'ArrowUp')
    ) {
      const next = acrossInlineVoid(editor, p, forward, adjacent, root);
      return next && next.path[0] !== p.path[0] ? next : null;
    }
    return null;
  }
  if (key.metaKey) return null;
  const leaf = editor.read.node(p.path, root);
  if (!isTextNode(leaf)) return null;
  if (key.ctrlKey || key.altKey) {
    const offset = wordDeleteOffset(leaf.text, p.offset, forward);
    if (
      forward &&
      offset === leaf.text.length &&
      /^\s*$/.test(leaf.text.slice(p.offset))
    ) {
      const next = adjacent(p, true);
      const n = next && editor.read.node(next.path, root);
      if (next && isTextNode(n) && next.path[0] === p.path[0]) {
        return { ...next, offset: wordDeleteOffset(n.text, 0, true) };
      }
    }
    return offset === p.offset ? null : { path: p.path, offset };
  }
  if (
    (key.shiftKey || verticalText) &&
    !/[\u0590-\u08FF]/u.test(leaf.text) &&
    (forward ? p.offset < leaf.text.length : p.offset > 0)
  ) {
    const n = codePointStep(leaf.text, p.offset, forward);
    return { path: p.path, offset: p.offset + (forward ? n : -n) };
  }
  // Chromium prefers the end of the preceding mark at a shared caret position.
  if (
    !forward &&
    p.offset === 1 &&
    (p.path.at(-1) ?? 0) > 0 &&
    !/[\u0590-\u08FF]/u.test(leaf.text)
  ) {
    return { path: p.path, offset: 0 };
  }
  return acrossInlineVoid(editor, p, forward, adjacent, root);
}

/** Inline voids have one model stop even when the browser skips their non-editable DOM. */
function acrossInlineVoid(
  editor: Editor,
  point: Point,
  forward: boolean,
  adjacent: (p: Point, forward: boolean) => Point | null,
  root?: string
) {
  const leaf = editor.read.node(point.path, root);
  if (!isTextNode(leaf) || point.offset !== (forward ? leaf.text.length : 0)) {
    return null;
  }
  const next = adjacent(point, forward);
  if (!next) return null;
  const isVoid = (p: Point) => {
    const node = editor.read.node(p.path.slice(0, -1), root);
    return node && isElementNode(node) && editor.kit.schema.isVoid(node);
  };
  const parent = editor.read.node(next.path.slice(0, -1), root);
  if (
    isElementNode(parent) &&
    !editor.kit.schema.getElementBehavior(parent).selectable
  ) {
    const beyond = adjacent(next, forward);
    const text = beyond && editor.read.node(beyond.path, root);
    if (beyond && isTextNode(text)) {
      return {
        ...beyond,
        offset:
          beyond.offset +
          (forward ? 1 : -1) * codePointStep(text.text, beyond.offset, forward),
      };
    }
  }
  return isVoid(point) || isVoid(next) ? next : null;
}

export function isCaptionElementVisible(
  doc: Document,
  editable: HTMLElement,
  captionEl: HTMLElement | null,
  stopAt: HTMLElement | null
): boolean {
  if (!captionEl?.isConnected) return false;
  const win = doc.defaultView;
  const style = (el: Element) => win?.getComputedStyle?.(el);
  for (
    let cur: HTMLElement | null = captionEl;
    cur && cur !== stopAt && cur !== editable;
    cur = cur.parentElement
  ) {
    if (cur.hidden || cur.hasAttribute('hidden')) return false;
    const cs = style(cur);
    if (
      cs &&
      (cs.display === 'none' ||
        cs.visibility === 'hidden' ||
        cs.contentVisibility === 'hidden')
    ) {
      return false;
    }
  }
  if (style(captionEl)?.position !== 'fixed') {
    const r = captionEl.getBoundingClientRect?.();
    const h = (stopAt ?? editable).getBoundingClientRect?.();
    if (r && !r.width && !r.height && h && (h.width > 0 || h.height > 0)) {
      return false;
    }
  }
  return true;
}
