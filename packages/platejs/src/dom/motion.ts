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
import {
  codePointStep,
  comparePoints,
  findFirstLeafPath,
  findLastLeafPoint,
  isCollapsedSelection,
  isInlineTypeName,
  orderedSelectionPoints,
  sameTextLeafMarks,
} from './input-helpers';
import { getCaretViewportRect, modifyDOMSelection } from './selection-writes';

export function textBlockPath(
  path: Path,
  readNode: (path: Path) => Descendant | null | undefined,
  isInline: (type: string) => boolean
): Path {
  let parent = path.slice(0, -1);
  while (parent.length > 1) {
    const node = readNode(parent);
    if (node && isElementNode(node) && !isInlineTypeName(node.type, isInline)) {
      break;
    }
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
  if (
    type.endsWith('LineBackward') &&
    pathEquals(from.path, to.path) &&
    to.offset - from.offset > 1
  ) {
    const leaf = readNode(from.path);
    if (
      leaf &&
      isTextNode(leaf) &&
      leaf.text.slice(from.offset, to.offset).includes('\n')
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
  if (block && isElementNode(block)) {
    const prev = inlineIdx > 0 ? block.children[inlineIdx - 1] : undefined;
    const next = block.children[inlineIdx];
    if (
      prev &&
      next &&
      isTextNode(prev) &&
      isTextNode(next) &&
      sameTextLeafMarks(prev, next) &&
      !tx.tags.has?.('defer-composition-merge')
    ) {
      const off = prev.text.length;
      if (next.text.length) {
        tx.insertText([...enclosingPath, inlineIdx - 1], off, next.text, root);
      }
      tx.removeNodes(enclosingPath, inlineIdx, 1, root);
      return { offset: off, path: [...enclosingPath, inlineIdx - 1] };
    }
    if (prev && isTextNode(prev)) {
      return {
        offset: prev.text.length,
        path: [...enclosingPath, inlineIdx - 1],
      };
    }
    if (next && isTextNode(next)) {
      return { offset: 0, path: [...enclosingPath, inlineIdx] };
    }
    if (fallbackFirstLeaf) {
      return {
        offset: 0,
        path: findFirstLeafPath(block.children, enclosingPath),
      };
    }
  }
  return fallbackPt;
}

export function lineEdge(
  editor: Editor,
  dom: Selection | null,
  active: Point,
  block: HTMLElement | null,
  extend: boolean,
  forward: boolean,
  adjacent: (point: Point, forward: boolean) => Point | null,
  blockPath: (path: Point['path']) => Point['path'],
  root?: string
): Point | null {
  const focus = dom?.focusNode;
  if (
    block &&
    dom &&
    focus &&
    block.contains(focus) &&
    (/[\u0590-\u08FF\uFB1D-\uFDFD\uFE70-\uFEFC]/u.test(
      block.textContent ?? ''
    ) ||
      block.ownerDocument.defaultView?.getComputedStyle(
        focus.parentElement ?? block
      ).direction === 'rtl') &&
    modifyDOMSelection(
      dom,
      extend ? 'extend' : 'move',
      forward ? 'forward' : 'backward',
      'lineboundary'
    )
  ) {
    return null;
  }
  let p = active;
  const path = blockPath(active.path);
  for (;;) {
    const leaf = editor.read.node(p.path, root);
    if (!isTextNode(leaf)) return p;
    const edge = forward
      ? leaf.text.indexOf('\n', p.offset)
      : leaf.text.slice(0, p.offset).lastIndexOf('\n');
    if (edge >= 0) return { offset: forward ? edge : edge + 1, path: p.path };
    const next = adjacent(p, forward);
    if (!next || !pathEquals(blockPath(next.path), path)) {
      return { offset: forward ? leaf.text.length : 0, path: p.path };
    }
    p = next;
  }
}

export function navigationPoint(
  editor: Editor,
  key: KeyboardEvent,
  p: Point,
  adjacent: (p: Point, forward: boolean) => Point | null,
  root?: string,
  isVirtualized = false,
  hitPoint?: (x: number, y: number) => Point | null
): Point | null {
  const el = key.currentTarget instanceof Element ? key.currentTarget : null;
  const win = el?.ownerDocument.defaultView;
  const verticalText =
    (key.key === 'ArrowDown' || key.key === 'ArrowUp') &&
    Boolean(el && win?.getComputedStyle(el).writingMode.startsWith('vertical'));
  const horizontal =
    verticalText || key.key === 'ArrowRight' || key.key === 'ArrowLeft';
  const forward =
    key.key === 'ArrowRight' || key.key === 'ArrowDown' || key.key === 'End';
  const edge = (
    node: ReturnType<Editor['read']['blockAt']>,
    path: number[]
  ): Point | null =>
    node && isElementNode(node)
      ? forward
        ? findLastLeafPoint(node, path)
        : { offset: 0, path: findFirstLeafPath(node.children, path) }
      : null;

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
      if (next && next.path[0] !== p.path[0]) return next;
      if (isVirtualized && el instanceof HTMLElement) {
        const idx = p.path[0] + (forward ? 1 : -1);
        const bk = editor.read.blockAt(idx, root);
        const nextEl =
          bk && el.querySelector<HTMLElement>(`[data-index="${idx}"]`);
        if (nextEl && !/Firefox/i.test(win?.navigator?.userAgent ?? '')) {
          return null;
        }
        const r = hitPoint ? getCaretViewportRect(el) : null;
        const x = r ? r.left + 2 : 0;
        if (r && hitPoint) {
          const dy = Math.max(4, r.height * 0.5);
          const same = hitPoint(x, forward ? r.bottom + dy : r.top - dy);
          if (
            same?.path[0] === p.path[0] &&
            (forward ? comparePoints(same, p) > 0 : comparePoints(same, p) < 0)
          ) {
            return same;
          }
        }
        if (bk && isElementNode(bk)) {
          const br = r && hitPoint && nextEl?.getBoundingClientRect?.();
          const h =
            br && br.height > 0
              ? hitPoint(x, forward ? br.top + 4 : br.bottom - 4)
              : null;
          if (h?.path[0] === idx) return h;
          const lp = forward
            ? findFirstLeafPath(bk.children, [idx])
            : findLastLeafPoint(bk, [idx]).path;
          const lf = editor.read.node(lp, root);
          return {
            offset: isTextNode(lf) ? Math.min(p.offset, lf.text.length) : 0,
            path: lp,
          };
        }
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
  const inShadow = el?.getRootNode().nodeType === 11;
  if (!/[\u0590-\u08FF]/u.test(leaf.text)) {
    if (
      (key.shiftKey || verticalText || inShadow) &&
      (forward ? p.offset < leaf.text.length : p.offset > 0)
    ) {
      const n = codePointStep(leaf.text, p.offset, forward);
      return { offset: p.offset + (forward ? n : -n), path: p.path };
    }
    if (!forward && p.offset === 1 && (p.path.at(-1) ?? 0) > 0) {
      return { offset: 0, path: p.path };
    }
  }
  return acrossInlineVoid(editor, p, forward, adjacent, root);
}

function acrossInlineVoid(
  editor: Editor,
  point: Point,
  forward: boolean,
  adjacent: (p: Point, forward: boolean) => Point | null,
  root?: string
): Point | null {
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
