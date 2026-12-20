import {
  type Descendant,
  type Editor,
  type Transaction,
  type Selection,
  type TextNode,
  type TextSelection,
  type Path,
  type Point,
  isTextNode,
  isElementNode,
  pathCompare,
  pathEquals,
} from '../core';
import { explicitRootOf } from '../core/selection-root';
import { normalizeRoot } from '../core/step-validate';
import { getAttr, hasAttr } from './dom-tree';
import { FORM_CONTROL_TAGS as FORM_TAGS } from './selection-writes';
import type { EditorDomElement } from './types';

export function nodeFocusTarget(editable: HTMLElement, target: unknown) {
  const node =
    typeof target === 'function'
      ? target()
      : target && typeof target === 'object' && 'current' in target
        ? target.current
        : target;
  if (typeof node === 'string') {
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

export const selectionRoot = (selection: Selection | null) =>
  normalizeRoot(explicitRootOf(selection));

export function readPointRoot(point: {
  readonly root?: string;
}): string | undefined {
  return point.root;
}

export const nextSiblingPath = (p: Path): Path => [
  ...p.slice(0, -1),
  (p.at(-1) ?? 0) + 1,
];

export function comparePoints(a: Point, b: Point): -1 | 0 | 1 {
  const cmp = pathCompare(a.path, b.path);
  if (cmp !== 0) return cmp;
  return a.offset < b.offset ? -1 : a.offset > b.offset ? 1 : 0;
}

export function orderedSelectionPoints({
  anchor,
  focus,
}: TextSelection): [Point, Point] {
  return comparePoints(anchor, focus) <= 0 ? [anchor, focus] : [focus, anchor];
}

export const isCollapsedSelection = (sel: TextSelection): boolean =>
  sel.anchor.offset === sel.focus.offset &&
  pathEquals(sel.anchor.path, sel.focus.path);

const GRAPHEME_SEGMENTER =
  typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null;

// Grapheme-cluster safe backward/forward deletion step (ZWJ emoji, surrogate pairs, combining marks).
export function codePointStep(
  text: string,
  offset: number,
  forward: boolean
): number {
  if (forward ? offset >= text.length : offset <= 0) return 0;
  if (GRAPHEME_SEGMENTER) {
    const seg = forward
      ? GRAPHEME_SEGMENTER.segment(text.slice(offset)).containing(0)
      : GRAPHEME_SEGMENTER.segment(text.slice(0, offset)).containing(
          offset - 1
        );
    if (seg) {
      return Math.min(
        forward ? text.length - offset : offset,
        seg.segment.length
      );
    }
  }
  const pairIdx = forward ? offset : offset - 2;
  return (text.codePointAt(pairIdx) ?? 0) > 0xff_ff ? 2 : 1;
}

export function sameTextLeafMarks(a: TextNode, b: TextNode): boolean {
  const markKeys = (node: TextNode) =>
    Object.keys(node).filter(
      (k) => k !== 'text' && node[k] !== undefined && node[k] !== false
    );
  const aKeys = markKeys(a);
  const bKeys = markKeys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const k of aKeys) {
    if (!Object.is(a[k], b[k])) return false;
  }
  return true;
}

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
  let cur: Node | null = node;
  let directChild: EditorDomElement | null = null;
  while (cur && cur !== editable) {
    const parent = cur.parentNode;
    if (cur.nodeType === 1) {
      const el = cur as EditorDomElement;
      if (parent === editable) {
        directChild = el;
        if (
          typeof el.__edBlockIdx === 'number' &&
          (editable.children[el.__edBlockIdx] === el ||
            getAttr(el, 'data-virtual-slot') === 'true')
        ) {
          return el;
        }
      } else if (
        typeof el.__edBlockIdx === 'number' &&
        parent !== null &&
        parent.parentNode === editable &&
        parent.nodeType === 1 &&
        getAttr(parent as Element, 'data-virtual-slot') === 'true'
      ) {
        return el;
      }
    }
    cur = parent;
  }
  if (!directChild) return null;
  const kids = editable.children;
  const len = kids.length;
  const hit = (idx: number) => {
    directChild.__edBlockIdx = idx;
    return directChild;
  };
  if (typeof hintIdx === 'number' && hintIdx >= 0 && hintIdx < len) {
    for (const cand of [hintIdx, hintIdx - 1, hintIdx + 1]) {
      if (cand >= 0 && cand < len && kids[cand] === directChild) {
        return hit(cand);
      }
    }
  }
  for (const dir of [1, -1] as const) {
    let sib: Element | null =
      dir === 1
        ? directChild.previousElementSibling
        : directChild.nextElementSibling;
    for (let step = 1; step <= 8 && sib; step += 1) {
      const idx: number | undefined = (sib as EditorDomElement).__edBlockIdx;
      const targetIdx: number = typeof idx === 'number' ? idx + dir * step : -1;
      if (targetIdx >= 0 && kids[targetIdx] === directChild) {
        return hit(targetIdx);
      }
      sib = dir === 1 ? sib.previousElementSibling : sib.nextElementSibling;
    }
  }
  // Bidirectional scan from both ends so end-of-10k-block lookups hit in O(1)
  for (let lo = 0, hi = len - 1; lo <= hi; lo += 1, hi -= 1) {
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
  let cur: Node | null = target instanceof Node ? target : null;
  while (cur && cur !== editable) {
    if (
      cur.nodeType === 1 &&
      (hasAttr(cur as Element, 'data-editor-root') ||
        (cur as Element).getAttribute('data-editor') === 'true')
    ) {
      return cur as HTMLElement;
    }
    cur = cur.parentNode;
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
      const ce = getAttr(el, 'contenteditable')?.toLowerCase();
      const tabIndexAttr = getAttr(el, 'tabindex');
      if (
        FORM_TAGS.has(el.tagName) ||
        el.tagName === 'A' ||
        el.tagName === 'BUTTON' ||
        el.isContentEditable ||
        ce === '' ||
        ce === 'true' ||
        ce === 'plaintext-only' ||
        hasAttr(el, 'data-editor-root') ||
        (tabIndexAttr !== null && Number.parseInt(tabIndexAttr, 10) >= 0)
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
