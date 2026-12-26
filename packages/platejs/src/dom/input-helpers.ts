import {
  type Descendant,
  type Editor,
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  type Path,
  type Point,
  type Selection,
  type TextSelection,
  type Transaction,
} from '../core';
import { comparePoints, hasSameLeafMarks } from '../core/clone';
import { nextSiblingPath } from '../core/commit-pipeline';
import { isFunction, isObj, isString } from '../core/plugin-utils';
import { graphemeStep } from '../core/render-values';
import { explicitRootOf } from '../core/selection-root';
import { normalizeRoot } from '../core/step-validate';
import { isRangeExpanded, orderRangePoints } from '../core/tx-delete';
import { getAttr, hasAttr, isNode } from './dom-tree';
import { FORM_CONTROL_TAGS as FORM_TAGS } from './editing-host';
import type { EditorDomElement } from './types';

export {
  comparePoints,
  graphemeStep as codePointStep,
  hasSameLeafMarks as sameTextLeafMarks,
  nextSiblingPath,
};
export const selectionRoot = (selection: Selection | null) =>
  normalizeRoot(explicitRootOf(selection));
export const orderedSelectionPoints = ({
  anchor,
  focus,
}: TextSelection): [Point, Point] =>
  orderRangePoints(anchor, focus) as [Point, Point];
export const isCollapsedSelection = (sel: TextSelection): boolean =>
  !isRangeExpanded(sel.anchor, sel.focus);

export function nodeFocusTarget(editable: HTMLElement, target: unknown) {
  const node = isFunction(target)
    ? target()
    : isObj(target) && 'current' in target
      ? target.current
      : target;
  if (isString(node)) {
    return editable.parentElement?.querySelector<HTMLElement>(node) ?? null;
  }
  const view = editable.ownerDocument.defaultView;
  return view && node instanceof view.HTMLElement ? node : null;
}

export function stripReviewMarks(node: Descendant): Descendant {
  const out = { ...node };
  for (const k in out) {
    if (out[k] === undefined || /^authored$|^suggestion(_|$)/.test(k)) {
      delete out[k];
    }
  }
  if (!isTextNode(out)) {
    out.children = out.children.map(stripReviewMarks);
    if (out.id && /^(el_|fill\.)\d+$/.test(out.id)) delete out.id;
  }
  return out;
}

export const moveCaret = (
  ctx: {
    readonly editor: Editor;
    readonly commitCollapsedSelection: (tx: Transaction, pt: Point) => void;
  },
  point: Point,
  origin = 'dom:selection'
) =>
  ctx.editor.tx((tx) => ctx.commitCollapsedSelection(tx, point), {
    origin,
    save: false,
  });

export function findFirstLeafPath(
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

export const firstLeafPoint = (
  children: readonly Descendant[],
  prefix: Path = []
): Point => ({ offset: 0, path: findFirstLeafPath(children, prefix) });

export const lineBounds = (
  text: string,
  off: number
): readonly [number, number] => {
  const end = text.indexOf('\n', off);
  return [
    off ? text.lastIndexOf('\n', off - 1) + 1 : 0,
    end === -1 ? text.length : end,
  ];
};

export function findLastLeafPoint(node: Descendant, prefix: Path): Point {
  if (isTextNode(node)) return { offset: node.text.length, path: prefix };
  if (!node.children.length) return { offset: 0, path: [...prefix, 0] };
  const last = node.children.length - 1;
  return findLastLeafPoint(node.children[last], [...prefix, last]);
}

const isVSlot = (e: Element) => getAttr(e, 'data-virtual-slot') === 'true';

export function findEnclosingBlockEl(
  editable: HTMLElement,
  node: Node | null,
  hintIdx?: number
): EditorDomElement | null {
  let cur: Node | null = node;
  let direct: EditorDomElement | null = null;
  while (cur && cur !== editable) {
    const parent = cur.parentNode;
    if (cur.nodeType === 1) {
      const el = cur as EditorDomElement;
      const idx = el.__edBlockIdx;
      if (parent === editable) {
        direct = el;
        if (
          typeof idx === 'number' &&
          (editable.children[idx] === el || isVSlot(el))
        ) {
          return el;
        }
      } else if (
        typeof idx === 'number' &&
        parent?.parentNode === editable &&
        parent.nodeType === 1 &&
        isVSlot(parent as Element)
      ) {
        return el;
      }
    }
    cur = parent;
  }
  if (!direct) return null;
  const kids = editable.children;
  const hit = (i: number) => {
    direct.__edBlockIdx = i;
    return direct;
  };
  if (hintIdx != null) {
    for (let d = -1; d <= 1; d += 1) {
      if (kids[hintIdx + d] === direct) return hit(hintIdx + d);
    }
  }
  const prevIdx = (direct.previousElementSibling as EditorDomElement | null)
    ?.__edBlockIdx;
  if (prevIdx != null && kids[prevIdx + 1] === direct) return hit(prevIdx + 1);
  const idx = Array.prototype.indexOf.call(kids, direct);
  return idx >= 0 ? hit(idx) : null;
}

export const isInlineTypeName = (
  type: string,
  isInline?: (t: string) => boolean
): boolean =>
  type === 'link' ||
  type === 'a' ||
  type === 'inlineEquation' ||
  type === 'inline_equation' ||
  isInline?.(type) === true;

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
      hasSameLeafMarks(prev, next) &&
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

export function isInsideNestedEditorRoot(
  editable: HTMLElement,
  target: EventTarget | null
): HTMLElement | null {
  for (
    let c: Node | null = isNode(target) ? target : null;
    c && c !== editable;
    c = c.parentNode
  ) {
    if (
      c.nodeType === 1 &&
      (hasAttr(c as Element, 'data-editor-root') ||
        getAttr(c as Element, 'data-editor') === 'true')
    ) {
      return c as HTMLElement;
    }
  }
  return null;
}

export function isInteractiveExternalTarget(
  target: EventTarget | null
): boolean {
  for (
    let cur: Node | null = target instanceof Node ? target : null;
    cur;
    cur =
      cur.parentNode ??
      (typeof ShadowRoot !== 'undefined' && cur instanceof ShadowRoot
        ? cur.host
        : null)
  ) {
    if (cur.nodeType === 1) {
      const el = cur as HTMLElement;
      const tag = el.tagName;
      const ce = getAttr(el, 'contenteditable')?.toLowerCase();
      const ti = getAttr(el, 'tabindex');
      if (
        FORM_TAGS.has(tag) ||
        tag === 'A' ||
        tag === 'BUTTON' ||
        el.isContentEditable ||
        ce === '' ||
        ce === 'true' ||
        ce === 'plaintext-only' ||
        hasAttr(el, 'data-editor-root') ||
        (ti !== null && Number.parseInt(ti, 10) >= 0)
      ) {
        return true;
      }
    }
  }
  return false;
}
