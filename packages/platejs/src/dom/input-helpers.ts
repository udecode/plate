import {
  type Descendant,
  type Editor,
  type Transaction,
  type Selection,
  type TextSelection,
  type Path,
  type Point,
  isTextNode,
  isElementNode,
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
  for (const key in out) {
    if (out[key] === undefined || /^authored$|^suggestion(_|$)/.test(key)) {
      delete out[key];
    }
  }
  if (!isTextNode(out)) {
    out.children = out.children.map(stripReviewMarks);
    if (out.id && /^(el_|fill\.)\d+$/.test(out.id)) delete out.id;
  }
  return out;
}

export function moveCaret(
  ctx: {
    readonly editor: Editor;
    readonly commitCollapsedSelection: (tx: Transaction, pt: Point) => void;
  },
  point: Point,
  origin = 'dom:selection'
) {
  ctx.editor.tx(
    (tx) => {
      ctx.commitCollapsedSelection(tx, point);
    },
    { origin, save: false }
  );
}

export { nextSiblingPath };
export const selectionRoot = (selection: Selection | null) =>
  normalizeRoot(explicitRootOf(selection));

export { comparePoints };

export const orderedSelectionPoints = ({
  anchor,
  focus,
}: TextSelection): [Point, Point] =>
  orderRangePoints(anchor, focus) as [Point, Point];

export const isCollapsedSelection = (sel: TextSelection): boolean =>
  !isRangeExpanded(sel.anchor, sel.focus);

export { graphemeStep as codePointStep };

export { hasSameLeafMarks as sameTextLeafMarks };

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
): Point => ({
  offset: 0,
  path: findFirstLeafPath(children, prefix),
});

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
  if (node.children.length === 0) return { offset: 0, path: [...prefix, 0] };
  const lastIdx = node.children.length - 1;
  return findLastLeafPoint(node.children[lastIdx], [...prefix, lastIdx]);
}

export function findEnclosingBlockEl(
  editable: HTMLElement,
  node: Node | null,
  hintIdx?: number
): EditorDomElement | null {
  const isVSlot = (e: Element) => getAttr(e, 'data-virtual-slot') === 'true';
  let cur: Node | null = node;
  let directChild: EditorDomElement | null = null;
  while (cur && cur !== editable) {
    const parent = cur.parentNode;
    if (cur.nodeType === 1) {
      const el = cur as EditorDomElement;
      const idx = el.__edBlockIdx;
      if (parent === editable) {
        directChild = el;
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
  if (!directChild) return null;
  const kids = editable.children;
  const hit = (idx: number) => {
    directChild.__edBlockIdx = idx;
    return directChild;
  };
  if (typeof hintIdx === 'number') {
    for (const c of [hintIdx, hintIdx - 1, hintIdx + 1]) {
      if (kids[c] === directChild) return hit(c);
    }
  }
  for (const dir of [1, -1] as const) {
    const nextSib = (e: Element) =>
      dir === 1 ? e.previousElementSibling : e.nextElementSibling;
    let sib = nextSib(directChild);
    for (let step = 1; step <= 8 && sib; step += 1) {
      const idx: number | undefined = (sib as EditorDomElement).__edBlockIdx;
      const t: number = typeof idx === 'number' ? idx + dir * step : -1;
      if (kids[t] === directChild) return hit(t);
      sib = nextSib(sib);
    }
  }
  // Bidirectional scan from both ends so end-of-10k-block lookups hit in O(1)
  for (let lo = 0, hi = kids.length - 1; lo <= hi; lo += 1, hi -= 1) {
    if (kids[lo] === directChild) return hit(lo);
    if (kids[hi] === directChild) return hit(hi);
  }
  return null;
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

export function isInsideNestedEditorRoot(
  editable: HTMLElement,
  target: EventTarget | null
): HTMLElement | null {
  for (
    let cur: Node | null = isNode(target) ? target : null;
    cur && cur !== editable;
    cur = cur.parentNode
  ) {
    if (
      cur.nodeType === 1 &&
      (hasAttr(cur as Element, 'data-editor-root') ||
        getAttr(cur as Element, 'data-editor') === 'true')
    ) {
      return cur as HTMLElement;
    }
  }
  return null;
}

export function isInteractiveExternalTarget(
  target: EventTarget | null
): boolean {
  let cur: Node | null = target instanceof Node ? target : null;
  while (cur) {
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
    cur =
      cur.parentNode ??
      (typeof ShadowRoot !== 'undefined' && cur instanceof ShadowRoot
        ? cur.host
        : null);
  }
  return false;
}
