import {
  blockAt,
  blockCount,
  type Descendant,
  type Editor,
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  nodeGet,
  type Path,
  pathEquals,
  type Point,
  pointEquals,
  type TextSelection,
  type Transaction,
} from '../core';
import { RTL_RE } from '../core/text-direction';
import { bidiLineBoundaryOffset } from './bidi';
import { elOf } from './dom-tree';
import {
  codePointStep,
  findLastLeafPoint,
  firstLeafPoint,
  isCollapsedSelection,
  isInlineTypeName,
  lineBounds,
  orderedSelectionPoints,
  sameTextLeafMarks,
} from './input-helpers';
import { getDeco } from './input/points';
import { collapsedRangeRect, getCaretViewportRect } from './selection-writes';
import type { MountedBlockSlotView, WidgetHoleHooks } from './types';

export function textBlockPath(
  path: Path,
  readNode: (path: Path) => Descendant | null | undefined,
  isInline: (type: string) => boolean
): Path {
  let parent = path.slice(0, -1);
  while (parent.length > 1) {
    const node = readNode(parent);
    if (isElementNode(node) && !isInlineTypeName(node.type, isInline)) break;
    parent = parent.slice(0, -1);
  }
  return parent;
}

export function deletionTarget(
  target: TextSelection | null,
  type: string,
  readNode: (path: Path) => Descendant | null | undefined
): TextSelection | null {
  if (!target || isCollapsedSelection(target)) return null;
  const [from, to] = orderedSelectionPoints(target);
  const leaf = pathEquals(from.path, to.path) ? readNode(from.path) : null;
  if (isTextNode(leaf)) {
    const fwd = type === 'deleteContentForward';
    if (
      ((fwd || type === 'deleteContentBackward') &&
        to.offset - from.offset <
          codePointStep(leaf.text, fwd ? from.offset : to.offset, fwd)) ||
      (type.endsWith('LineBackward') &&
        to.offset - from.offset > 1 &&
        leaf.text.slice(from.offset, to.offset).includes('\n'))
    ) {
      return null;
    }
  }
  return target;
}

export function wordDeleteOffset(
  text: string,
  offset: number,
  forward: boolean
): number {
  const m = forward
    ? /^\s*(?:[\p{L}\p{M}\p{N}_]+|[^\s\p{L}\p{M}\p{N}_]+)/u.exec(
        text.slice(offset)
      )
    : /(?:[\p{L}\p{M}\p{N}_]+|[^\s\p{L}\p{M}\p{N}_]+)\s*$/u.exec(
        text.slice(0, offset)
      );
  return m
    ? forward
      ? offset + m[0].length
      : m.index
    : forward
      ? text.length
      : 0;
}

export function removeInlineAndMergeSiblings(
  { root }: { readonly root?: string },
  tx: Transaction,
  enclosingPath: Path,
  inlineIdx: number,
  fallbackPt: Point,
  fallbackFirstLeaf = false
): Point {
  tx.removeNodes(enclosingPath, inlineIdx, 1, root);
  const block = getNodeAtDoc(tx.getValue(), enclosingPath, root);
  if (!isElementNode(block)) return fallbackPt;
  const prev = block.children[inlineIdx - 1];
  const next = block.children[inlineIdx];
  if (isTextNode(prev)) {
    if (
      isTextNode(next) &&
      sameTextLeafMarks(prev, next) &&
      !tx.tags.has?.('defer-composition-merge')
    ) {
      tx.joinNodes([...enclosingPath, inlineIdx], root);
    }
    return {
      offset: prev.text.length,
      path: [...enclosingPath, inlineIdx - 1],
    };
  }
  return isTextNode(next)
    ? { offset: 0, path: [...enclosingPath, inlineIdx] }
    : fallbackFirstLeaf
      ? firstLeafPoint(block.children, enclosingPath)
      : fallbackPt;
}

export const resolveBounceFreeMotion = (
  current: Point,
  candidate: Point | null,
  prevPrev: Point | null,
  fallbackLogicalStep: () => Point | null
): Point | null =>
  !candidate ||
  pointEquals(candidate, current) ||
  (prevPrev && pointEquals(candidate, prevPrev))
    ? fallbackLogicalStep()
    : candidate;

export function lineEdge(
  editor: Editor,
  dom: Selection | null,
  active: Point,
  block: HTMLElement | null,
  forward: boolean,
  adjacent: (point: Point, forward: boolean) => Point | null,
  blockPath: (path: Point['path']) => Point['path'],
  root?: string
): Point | null {
  const path = blockPath(active.path);
  const get = (p: Path) => nodeGet(editor, p, root);
  const leaf = get(active.path);
  if (!isTextNode(leaf)) return active;
  const [aStart, aEnd] = lineBounds(leaf.text, active.offset);
  const segs: Array<readonly [number, Path, string]> = [
    [aStart, active.path, leaf.text.slice(aStart, aEnd)],
  ];
  const scan = (fwd: boolean) => {
    for (let cur = active; ;) {
      const step = adjacent(cur, fwd);
      if (!step || !pathEquals(blockPath(step.path), path)) break;
      const n = get(step.path);
      if (!isTextNode(n)) break;
      const idx = fwd ? n.text.indexOf('\n') : n.text.lastIndexOf('\n');
      const off = fwd ? 0 : idx + 1;
      const seg = [
        off,
        step.path,
        n.text.slice(off, fwd && idx !== -1 ? idx : n.text.length),
      ] as const;
      if (fwd) segs.push(seg);
      else segs.unshift(seg);
      if (idx !== -1) break;
      cur = step;
    }
  };
  if (!aStart) scan(false);
  if (aEnd === leaf.text.length) scan(true);
  const dir = block?.ownerDocument.defaultView?.getComputedStyle(
    elOf(dom?.focusNode) ?? block
  ).direction;
  if (block && (dir === 'rtl' || segs.some((s) => RTL_RE.test(s[2])))) {
    const { assoc, offset } = bidiLineBoundaryOffset(
      segs.map((s) => s[2]).join(''),
      dir !== 'rtl',
      forward
    );
    let acc = 0;
    for (const [off, sp, txt] of segs) {
      if (offset <= acc + txt.length) {
        return { assoc, offset: off + (offset - acc), path: sp };
      }
      acc += txt.length;
    }
  }
  const [off, sp, txt] = segs[forward ? segs.length - 1 : 0];
  return {
    assoc: forward ? -1 : 1,
    offset: forward ? off + txt.length : off,
    path: sp,
  };
}

const blockEdge = (node: ElementNode, idx: number, end: boolean): Point =>
  end ? findLastLeafPoint(node, [idx]) : firstLeafPoint(node.children, [idx]);

export function navigationPoint(
  editor: Editor,
  key: KeyboardEvent,
  p: Point,
  adjacent: (p: Point, forward: boolean) => Point | null,
  root?: string,
  navigateVertical?: MountedBlockSlotView['navigateVertical'],
  hitPoint?: (x: number, y: number) => Point | null,
  getBlockEl?: (i: number) => HTMLElement | null,
  toDOM?: (p: Point) => readonly [Node, number] | null,
  canCrossWidget?: (cur: Point, next: Point) => boolean
): Point | null {
  const { altKey, ctrlKey, key: k, metaKey, shiftKey } = key;
  if (typeof k !== 'string') return null;
  const get = (path: Path) => nodeGet(editor, path, root);
  const blk = (i: number) => blockAt(editor, i, root);
  const target = key.currentTarget as Node | null;
  const el =
    target?.nodeType === 1
      ? (target as HTMLElement & { readonly __edWidgetHooks?: WidgetHoleHooks })
      : null;
  const isArrow = k.startsWith('Arrow');
  const vert = k === 'ArrowDown' || k === 'ArrowUp';
  const hooks = el?.__edWidgetHooks;
  const wm =
    el && (vert || (hooks?.syncStaticWidgetNav && isArrow))
      ? el.ownerDocument.defaultView?.getComputedStyle(el).writingMode
      : undefined;
  const vText = vert && Boolean(wm?.startsWith('vertical'));
  const forward = k === 'ArrowRight' || k === 'ArrowDown' || k === 'End';
  if (el && getBlockEl && isArrow) {
    hooks?.syncStaticWidgetNav?.(
      el,
      getBlockEl,
      p.path[0],
      (!vert && wm === 'vertical-rl' ? k === 'ArrowLeft' : forward) ? 1 : -1
    );
  }
  const edge = (i: number) => {
    const n = blk(i);
    return isElementNode(n) ? blockEdge(n, i, forward) : null;
  };
  const stepCodePoint = (text: string, off: number) =>
    off + (forward ? 1 : -1) * codePointStep(text, off, forward);
  const acrossVoid = (
    leaf = get(p.path),
    cross?: (cur: Point, next: Point) => boolean
  ): Point | null => {
    if (!isTextNode(leaf) || p.offset !== (forward ? leaf.text.length : 0)) {
      return null;
    }
    const next = adjacent(p, forward);
    if (!next) return null;
    const { schema } = editor.state;
    const parentOf = (pt: Point) => get(pt.path.slice(0, -1));
    const nextParent = parentOf(next);
    if (
      isElementNode(nextParent) &&
      !schema.getElementBehavior(nextParent).selectable
    ) {
      const beyond = adjacent(next, forward);
      const text = beyond && get(beyond.path);
      if (beyond && isTextNode(text)) {
        return { ...beyond, offset: stepCodePoint(text.text, beyond.offset) };
      }
    }
    const isVoid = (n: Descendant | null) =>
      isElementNode(n) && schema.isVoid(n);
    if (isVoid(parentOf(p)) || isVoid(nextParent)) return next;
    const nextLeaf = get(next.path);
    return next.path[0] !== p.path[0] &&
      !RTL_RE.test(leaf.text) &&
      !(isTextNode(nextLeaf) && RTL_RE.test(nextLeaf.text)) &&
      cross?.(p, next)
      ? next
      : null;
  };
  const vertDecoEntry = (): Point | null => {
    if (!getBlockEl || !toDOM || !hitPoint || !el) return null;
    const curIdx = p.path[0];
    const nextIdx = curIdx + (forward ? 1 : -1);
    const curBlock = blk(curIdx);
    const nextBlock = blk(nextIdx);
    const nextEl = nextBlock ? getBlockEl(nextIdx) : null;
    if (
      !isElementNode(curBlock) ||
      !isElementNode(nextBlock) ||
      (!nextEl?.matches('pre,code') &&
        !nextEl?.querySelector('[data-editor-decoration="true"],pre,code'))
    ) {
      return null;
    }
    const { path } = blockEdge(nextBlock, nextIdx, !forward);
    const leaf = get(path);
    if (!isTextNode(leaf) || !leaf.text.includes('\n')) return null;
    const doc = el.ownerDocument;
    const rect = (pt: Point) => {
      const dp = toDOM(pt);
      return dp && collapsedRangeRect(doc, dp[0], dp[1]);
    };
    const caret = getCaretViewportRect(el) ?? rect(p);
    const ce = rect(blockEdge(curBlock, curIdx, forward));
    if (
      !caret ||
      (ce && (forward ? caret.bottom < ce.top - 2 : caret.top > ce.bottom + 2))
    ) {
      return null;
    }
    const [start, end] = lineBounds(leaf.text, forward ? 0 : leaf.text.length);
    const sr = rect({ offset: start, path });
    if (!sr || caret.left <= sr.left + 1) return { offset: start, path };
    const er = end > start ? rect({ offset: end, path }) : sr;
    if (er && caret.left >= er.right - 1) return { offset: end, path };
    const hit = hitPoint(caret.left, (sr.top + sr.bottom) / 2);
    return {
      offset:
        hit && pathEquals(hit.path, path)
          ? Math.max(start, Math.min(end, hit.offset))
          : start,
      path,
    };
  };
  if (!(vText || k === 'ArrowRight' || k === 'ArrowLeft')) {
    if ((metaKey && isArrow) || (ctrlKey && (k === 'Home' || k === 'End'))) {
      return edge(forward ? blockCount(editor, root) - 1 : 0);
    }
    if (altKey && shiftKey && isArrow) return edge(p.path[0]);
    if (!metaKey && !ctrlKey && !altKey && vert) {
      const next = acrossVoid() ?? vertDecoEntry();
      return next && next.path[0] !== p.path[0]
        ? next
        : navigateVertical && hitPoint && el
          ? navigateVertical(editor, el, p, forward, root, hitPoint)
          : null;
    }
    return null;
  }
  if (metaKey) return null;
  const leaf = get(p.path);
  if (!isTextNode(leaf)) return null;
  const mod = ctrlKey || altKey;
  const decoStep = getDeco()?.step(
    getBlockEl?.(p.path[0]) ?? null,
    blk(p.path[0]),
    p,
    forward,
    mod
  );
  if (decoStep) return decoStep;
  if (mod) {
    if (forward && !leaf.text.length) {
      const next = adjacent(p, true);
      if (next && next.path[0] !== p.path[0]) return next;
    }
    const offset = wordDeleteOffset(leaf.text, p.offset, forward);
    if (
      forward &&
      offset === leaf.text.length &&
      /^\s*$/.test(leaf.text.slice(p.offset))
    ) {
      const next = adjacent(p, true);
      const n = next && get(next.path);
      if (next && isTextNode(n) && next.path[0] === p.path[0]) {
        return { ...next, offset: wordDeleteOffset(n.text, 0, true) };
      }
    }
    return offset === p.offset ? null : { offset, path: p.path };
  }
  if (!RTL_RE.test(leaf.text)) {
    if (
      (shiftKey || vText || el?.getRootNode().nodeType === 11) &&
      (forward ? p.offset < leaf.text.length : p.offset > 0)
    ) {
      return { offset: stepCodePoint(leaf.text, p.offset), path: p.path };
    }
    if (!forward && p.offset === 1 && (p.path.at(-1) ?? 0) > 0) {
      return { offset: 0, path: p.path };
    }
  }
  const hook = hooks?.canCrossStaticWidget;
  return acrossVoid(
    leaf,
    canCrossWidget ??
      (hook && getBlockEl && toDOM
        ? (cur, next) => hook(el as HTMLElement, getBlockEl, toDOM, cur, next)
        : undefined)
  );
}
