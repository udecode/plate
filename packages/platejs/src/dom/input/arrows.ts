import { type Editor, type Point, isTextNode, isElementNode } from '../../core';
import {
  codePointStep,
  findFirstLeafPath,
  findLastLeafPoint,
} from '../input-helpers';
import { wordDeleteOffset } from './delete';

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
  if (!captionEl || !captionEl.isConnected) return false;
  const win = doc.defaultView;
  let cur: HTMLElement | null = captionEl;
  while (cur && cur !== stopAt && cur !== editable) {
    if (cur.hidden || cur.hasAttribute('hidden')) return false;
    if (typeof win?.getComputedStyle === 'function') {
      const cs = win.getComputedStyle(cur);
      if (
        cs.display === 'none' ||
        cs.visibility === 'hidden' ||
        cs.contentVisibility === 'hidden'
      ) {
        return false;
      }
    }
    cur = cur.parentElement;
  }
  if (typeof win?.getComputedStyle === 'function') {
    const cs = win.getComputedStyle(captionEl);
    if (cs.position !== 'fixed') {
      const rect = captionEl.getBoundingClientRect?.();
      if (rect && rect.width === 0 && rect.height === 0) {
        const hostRect = (stopAt ?? editable).getBoundingClientRect?.();
        if (hostRect && (hostRect.width > 0 || hostRect.height > 0)) {
          return false;
        }
      }
    }
  }
  return true;
}
