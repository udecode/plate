import {
  type Descendant,
  ElementApi,
  sameValue as fastJsonEqual,
  TextApi,
} from '../core';
import {
  domStyle,
  isHtmlBlockElement,
  isHtmlElement,
  isHtmlText,
} from './html-dom.internal';

export { fastJsonEqual };

type WhiteSpaceRule = 'normal' | 'pre' | 'pre-line';
type CollapseState = {
  ifc: { atStart: boolean; trailingWs: boolean } | null;
  rule: WhiteSpaceRule;
};

export const htmlTextNodeToString = (node: ChildNode) => {
  if (!isHtmlText(node)) return undefined;
  const p = node.parentElement;
  if (
    p?.dataset.editorPreventDeserialization ||
    (node.textContent === '\uFEFF' && p?.hasAttribute('data-editor-string'))
  ) {
    return '';
  }
  return node.textContent || '';
};

export const htmlBrToNewLine = (node: ChildNode) =>
  node.nodeName === 'BR' ? '\n' : undefined;

export const inferWhiteSpaceRule = (el: Element): WhiteSpaceRule | null => {
  const ws = domStyle(el)?.whiteSpace ?? '';
  if (ws === 'pre' || ws === 'pre-wrap' || ws === 'break-spaces') return 'pre';
  if (ws === 'normal' || ws === 'nowrap') return 'normal';
  if (ws === 'pre-line') return 'pre-line';
  return el.tagName === 'PRE' ? 'pre' : ws === 'initial' ? 'normal' : null;
};

const isLastNonEmptyText = (initial: Node): boolean => {
  for (let cur: Node | null = initial; ;) {
    if (cur.nextSibling) cur = cur.nextSibling;
    else {
      cur = cur.parentElement;
      if (cur && isHtmlBlockElement(cur)) return true;
      cur = cur?.nextSibling || null;
    }
    if (!cur || isHtmlBlockElement(cur)) return true;
    if (cur.textContent) return false;
  }
};

const collapseWhiteSpaceNode = (node: Node, state: CollapseState) => {
  const walk = (parent: Node) => {
    for (let c = parent.firstChild; c; c = c.nextSibling) {
      collapseWhiteSpaceNode(c, state);
    }
  };
  if (isHtmlElement(node)) {
    if (node.tagName.toLowerCase() === 'math') {
      state.ifc =
        node.getAttribute('display') === 'block'
          ? null
          : { atStart: false, trailingWs: false };
      return;
    }
    const isBlock = isHtmlBlockElement(node);
    const prev = state.rule;
    state.rule = inferWhiteSpaceRule(node) ?? prev;
    if (isBlock) state.ifc = null;
    walk(node);
    if (isBlock) state.ifc = null;
    state.rule = prev;
    return;
  }
  if (!isHtmlText(node)) {
    walk(node);
    return;
  }
  const p = node.parentElement;
  if (node.textContent === '\uFEFF' && p?.hasAttribute('data-editor-string')) {
    if (p.closest('[data-editor-void="true"][data-editor-inline="true"]')) {
      state.ifc = { atStart: false, trailingWs: false };
    }
    return;
  }
  const raw = node.textContent || '';
  if (state.ifc) state.ifc.atStart = false;
  else if (raw.trim()) state.ifc = { atStart: true, trailingWs: false };

  const { rule } = state;
  let out = raw;
  if (
    rule === 'normal' &&
    (!state.ifc || state.ifc.atStart || state.ifc.trailingWs)
  ) {
    out = out.replace(/^\s+/, '');
  }
  if (
    rule !== 'normal' &&
    !p?.hasAttribute('data-editor-string') &&
    isLastNonEmptyText(node)
  ) {
    out = out.replace(/\n$/, '');
  }
  if (rule !== 'pre') {
    out =
      rule !== 'pre-line'
        ? out.replaceAll(/\s+/g, ' ')
        : out
            .replaceAll(/[^\S\n\r]+/g, ' ')
            .replaceAll(/^[^\S\n\r]+/gm, '')
            .replaceAll(/[^\S\n\r]+$/gm, '');
    if (state.ifc) state.ifc.trailingWs = out.endsWith(' ');
  }
  if (out !== raw) node.nodeValue = out;
};

export const collapseWhiteSpace = (element: Element) => {
  collapseWhiteSpaceNode(element, { ifc: null, rule: 'normal' });
  return element;
};

export const sameTextMarks = (
  a: Record<string, unknown>,
  b: Record<string, unknown>
): boolean => {
  let count = 0;
  for (const k in a) {
    if (k === 'text' || !Object.hasOwn(a, k)) continue;
    count += 1;
    if (!Object.hasOwn(b, k) || (a[k] !== b[k] && !fastJsonEqual(a[k], b[k]))) {
      return false;
    }
  }
  for (const k in b) {
    if (k !== 'text' && Object.hasOwn(b, k)) {
      count -= 1;
      if (count < 0) return false;
    }
  }
  return count === 0;
};

/** Merge adjacent text leaves whose non-text properties are equal. @internal */
export const coalesceAdjacentText = <T extends Descendant>(
  descendants: readonly T[]
): readonly T[] => {
  let result: T[] | null = null;
  for (let i = 0; i < descendants.length; i += 1) {
    const node = descendants[i];
    let norm: T = node;
    if (ElementApi.isElement(node)) {
      const kids = coalesceAdjacentText(node.children);
      if (kids !== node.children) norm = { ...node, children: kids };
    }
    const prev = result
      ? result.at(-1)
      : i > 0
        ? descendants[i - 1]
        : undefined;
    if (
      TextApi.isText(prev) &&
      TextApi.isText(norm) &&
      sameTextMarks(prev, norm)
    ) {
      result ??= descendants.slice(0, i);
      result[result.length - 1] = { ...prev, text: prev.text + norm.text };
      continue;
    }
    if (result) result.push(norm);
    else if (norm !== node) {
      result = descendants.slice(0, i);
      result.push(norm);
    }
  }
  return result ?? descendants;
};
