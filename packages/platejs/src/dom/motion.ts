import {
  type Descendant,
  type Editor,
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  type Path,
  pathEquals,
  type Point,
  type TextSelection,
  type Transaction,
} from '../core';
import { bidiLineBoundaryOffset } from './bidi';
import {
  codePointStep,
  findFirstLeafPath,
  findLastLeafPoint,
  isCollapsedSelection,
  isInlineTypeName,
  orderedSelectionPoints,
  sameTextLeafMarks,
} from './input-helpers';
import { getCaretViewportRect } from './selection-writes';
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
  if (pathEquals(from.path, to.path)) {
    const leaf = readNode(from.path);
    if (isTextNode(leaf)) {
      if (type === 'deleteContentBackward' || type === 'deleteContentForward') {
        const forward = type === 'deleteContentForward';
        const step = codePointStep(
          leaf.text,
          forward ? from.offset : to.offset,
          forward
        );
        if (step > 0 && to.offset - from.offset < step) {
          return null;
        }
      }
      if (
        type.endsWith('LineBackward') &&
        to.offset - from.offset > 1 &&
        leaf.text.slice(from.offset, to.offset).includes('\n')
      ) {
        return null;
      }
    }
  }
  return target;
}

export function wordDeleteOffset(
  text: string,
  offset: number,
  forward: boolean
): number {
  const span = forward
    ? /^\s*(?:[\p{L}\p{M}\p{N}_]+|[^\s\p{L}\p{M}\p{N}_]+)/u.exec(
        text.slice(offset)
      )
    : /(?:[\p{L}\p{M}\p{N}_]+|[^\s\p{L}\p{M}\p{N}_]+)\s*$/u.exec(
        text.slice(0, offset)
      );
  return span
    ? forward
      ? offset + span[0].length
      : span.index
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
      ? { offset: 0, path: findFirstLeafPath(block.children, enclosingPath) }
      : fallbackPt;
}

const samePoint = (
  a: Point | null | undefined,
  b: Point | null | undefined
): boolean =>
  Boolean(a && b && a.offset === b.offset && pathEquals(a.path, b.path));

/**
 * Escapes browser `unicode-bidi: plaintext` zero-progress and 2-step oscillation
 * traps (`nextPos === prevPrevPos`, w3c/editing#553) via logical grapheme stepping.
 */
export function resolveBounceFreeMotion(
  current: Point,
  candidate: Point | null,
  prevPrev: Point | null,
  fallbackLogicalStep: () => Point | null
): Point | null {
  return !candidate ||
    samePoint(candidate, current) ||
    samePoint(candidate, prevPrev)
    ? fallbackLogicalStep()
    : candidate;
}

const RTL_RE = /[\u0590-\u08FF\uFB1D-\uFDFD\uFE70-\uFEFC]/u;

export function lineEdge(
  editor: Editor,
  dom: Selection | null,
  active: Point,
  block: HTMLElement | null,
  _extend: boolean,
  forward: boolean,
  adjacent: (point: Point, forward: boolean) => Point | null,
  blockPath: (path: Point['path']) => Point['path'],
  root?: string
): Point | null {
  const path = blockPath(active.path);
  const leafAtActive = editor.read.node(active.path, root);
  if (!isTextNode(leafAtActive)) return active;
  const aStart = active.offset
    ? leafAtActive.text.lastIndexOf('\n', active.offset - 1) + 1
    : 0;
  const nl = leafAtActive.text.indexOf('\n', active.offset);
  const segs = [
    {
      off: aStart,
      path: active.path,
      text: leafAtActive.text.slice(
        aStart,
        nl === -1 ? leafAtActive.text.length : nl
      ),
    },
  ];
  const scan = (fwd: boolean) => {
    let cur: Point = fwd
      ? { offset: leafAtActive.text.length, path: active.path }
      : active;
    for (;;) {
      const step = adjacent(cur, fwd);
      if (!step || !pathEquals(blockPath(step.path), path)) break;
      const leaf = editor.read.node(step.path, root);
      if (!isTextNode(leaf)) break;
      const idx = fwd ? leaf.text.indexOf('\n') : leaf.text.lastIndexOf('\n');
      const off = fwd ? 0 : idx + 1;
      const seg = {
        off,
        path: step.path,
        text: leaf.text.slice(off, fwd && idx !== -1 ? idx : leaf.text.length),
      };
      if (fwd) segs.push(seg);
      else segs.unshift(seg);
      if (idx !== -1) break;
      cur = { offset: fwd ? leaf.text.length : 0, path: step.path };
    }
  };
  if (!aStart) scan(false);
  if (nl === -1) scan(true);
  const focus = dom?.focusNode;
  const dir = block?.ownerDocument.defaultView?.getComputedStyle(
    (focus?.nodeType === 1 ? (focus as Element) : focus?.parentElement) ?? block
  ).direction;
  if (block && (dir === 'rtl' || segs.some((s) => RTL_RE.test(s.text)))) {
    const { assoc, offset } = bidiLineBoundaryOffset(
      segs.map((s) => s.text).join(''),
      dir !== 'rtl',
      forward
    );
    let acc = 0;
    for (const s of segs) {
      if (offset <= acc + s.text.length) {
        return { assoc, offset: s.off + (offset - acc), path: s.path };
      }
      acc += s.text.length;
    }
  }
  const edge = (forward ? segs.at(-1) : segs[0]) ?? segs[0];
  return {
    assoc: forward ? -1 : 1,
    offset: forward ? edge.off + edge.text.length : edge.off,
    path: edge.path,
  };
}

function verticalDecoratedBlockEntry(
  editor: Editor,
  editable: HTMLElement,
  point: Point,
  forward: boolean,
  root: string | undefined,
  getBlockEl: (i: number) => HTMLElement | null,
  toDOM: (p: Point) => readonly [Node, number] | null,
  hitPoint: (x: number, y: number) => Point | null
): Point | null {
  const curIdx = point.path[0];
  const nextIdx = curIdx + (forward ? 1 : -1);
  const curBlock = editor.read.blockAt(curIdx, root);
  const nextBlock = editor.read.blockAt(nextIdx, root);
  const nextEl = nextBlock ? getBlockEl(nextIdx) : null;
  if (
    !isElementNode(curBlock) ||
    !isElementNode(nextBlock) ||
    (!nextEl?.matches('pre,code') &&
      !nextEl?.querySelector('[data-editor-decoration="true"],pre,code'))
  ) {
    return null;
  }
  const path = forward
    ? findFirstLeafPath(nextBlock.children, [nextIdx])
    : findLastLeafPoint(nextBlock, [nextIdx]).path;
  const leaf = editor.read.node(path, root);
  if (!isTextNode(leaf) || !leaf.text.includes('\n')) return null;

  const doc = editable.ownerDocument;
  const rect = (p: Point) => {
    const pt = toDOM(p);
    if (!pt) return null;
    try {
      const r = doc.createRange();
      r.setStart(pt[0], pt[1]);
      r.collapse(true);
      const h = r.getClientRects?.()[0] ?? r.getBoundingClientRect?.();
      return h && (h.height > 0 || h.width > 0) ? h : null;
    } catch {
      return null;
    }
  };
  const caret = getCaretViewportRect(editable) ?? rect(point);
  const edge = rect(
    forward
      ? findLastLeafPoint(curBlock, [curIdx])
      : { offset: 0, path: findFirstLeafPath(curBlock.children, [curIdx]) }
  );
  if (
    !caret ||
    (edge &&
      (forward ? caret.bottom < edge.top - 2 : caret.top > edge.bottom + 2))
  ) {
    return null;
  }
  const start = forward ? 0 : leaf.text.lastIndexOf('\n') + 1;
  const nl = forward ? leaf.text.indexOf('\n') : -1;
  const end = nl === -1 ? leaf.text.length : nl;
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
}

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
  if (typeof key.key !== 'string') return null;
  const target = key.currentTarget as Node | null;
  const el =
    target?.nodeType === 1
      ? (target as HTMLElement & { readonly __edWidgetHooks?: WidgetHoleHooks })
      : null;
  const k = key.key;
  const verticalArrow = k === 'ArrowDown' || k === 'ArrowUp';
  const hooks = el?.__edWidgetHooks;
  const wm =
    el &&
    (verticalArrow || (hooks?.syncStaticWidgetNav && k.startsWith('Arrow')))
      ? el.ownerDocument.defaultView?.getComputedStyle(el).writingMode
      : undefined;
  const verticalText = verticalArrow && Boolean(wm?.startsWith('vertical'));
  const horizontal = verticalText || k === 'ArrowRight' || k === 'ArrowLeft';
  const forward = k === 'ArrowRight' || k === 'ArrowDown' || k === 'End';
  if (el && getBlockEl && k.startsWith('Arrow')) {
    hooks?.syncStaticWidgetNav?.(
      el,
      getBlockEl,
      p.path[0],
      !verticalArrow && wm === 'vertical-rl'
        ? k === 'ArrowLeft'
          ? 1
          : -1
        : forward
          ? 1
          : -1
    );
  }
  const edge = (i: number): Point | null => {
    const node = editor.read.blockAt(i, root);
    return isElementNode(node)
      ? forward
        ? findLastLeafPoint(node, [i])
        : { offset: 0, path: findFirstLeafPath(node.children, [i]) }
      : null;
  };

  if (!horizontal) {
    if (
      (key.metaKey && k.startsWith('Arrow')) ||
      (key.ctrlKey && (k === 'Home' || k === 'End'))
    ) {
      return edge(forward ? editor.read.blockCount(root) - 1 : 0);
    }
    if (key.altKey && key.shiftKey && k.startsWith('Arrow')) {
      return edge(p.path[0]);
    }
    if (!key.metaKey && !key.ctrlKey && !key.altKey && verticalArrow) {
      const next =
        acrossInlineVoid(editor, p, forward, adjacent, root) ??
        (getBlockEl && toDOM && hitPoint && el
          ? verticalDecoratedBlockEntry(
              editor,
              el,
              p,
              forward,
              root,
              getBlockEl,
              toDOM,
              hitPoint
            )
          : null);
      if (next && next.path[0] !== p.path[0]) return next;
      if (navigateVertical && hitPoint && el) {
        return navigateVertical(editor, el, p, forward, root, hitPoint);
      }
    }
    return null;
  }
  if (key.metaKey) return null;
  const leaf = editor.read.node(p.path, root);
  if (!isTextNode(leaf)) return null;
  if (key.ctrlKey || key.altKey) {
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
      const n = next && editor.read.node(next.path, root);
      if (next && isTextNode(n) && next.path[0] === p.path[0]) {
        return { ...next, offset: wordDeleteOffset(n.text, 0, true) };
      }
    }
    return offset === p.offset ? null : { offset, path: p.path };
  }
  if (!/[\u0590-\u08FF]/u.test(leaf.text)) {
    if (
      (key.shiftKey || verticalText || el?.getRootNode().nodeType === 11) &&
      (forward ? p.offset < leaf.text.length : p.offset > 0)
    ) {
      const n = codePointStep(leaf.text, p.offset, forward);
      return { offset: p.offset + (forward ? n : -n), path: p.path };
    }
    if (!forward && p.offset === 1 && (p.path.at(-1) ?? 0) > 0) {
      return { offset: 0, path: p.path };
    }
  }
  const hook = hooks?.canCrossStaticWidget;
  return acrossInlineVoid(
    editor,
    p,
    forward,
    adjacent,
    root,
    leaf,
    canCrossWidget ??
      (hook && getBlockEl && toDOM
        ? (cur, next) => hook(el as HTMLElement, getBlockEl, toDOM, cur, next)
        : undefined)
  );
}

function acrossInlineVoid(
  editor: Editor,
  point: Point,
  forward: boolean,
  adjacent: (p: Point, forward: boolean) => Point | null,
  root?: string,
  leaf = editor.read.node(point.path, root),
  canCrossWidget?: (cur: Point, next: Point) => boolean
): Point | null {
  if (!isTextNode(leaf) || point.offset !== (forward ? leaf.text.length : 0)) {
    return null;
  }
  const next = adjacent(point, forward);
  if (!next) return null;
  const { schema } = editor.kit;
  const parentOf = (p: Point) => editor.read.node(p.path.slice(0, -1), root);
  const nextParent = parentOf(next);
  if (
    isElementNode(nextParent) &&
    !schema.getElementBehavior(nextParent).selectable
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
  const isVoid = (n: Descendant | null) => isElementNode(n) && schema.isVoid(n);
  if (isVoid(parentOf(point)) || isVoid(nextParent)) return next;
  const nextLeaf = editor.read.node(next.path, root);
  return next.path[0] !== point.path[0] &&
    !RTL_RE.test(leaf.text) &&
    !(isTextNode(nextLeaf) && RTL_RE.test(nextLeaf.text)) &&
    canCrossWidget?.(point, next)
    ? next
    : null;
}
