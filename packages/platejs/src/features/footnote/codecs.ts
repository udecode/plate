import {
  type DataTransferFormat,
  type FacetNode,
  htmlRule,
  isElementNode,
  type NodeJSON,
  sliceOf,
} from '../../core';
import { parseLightHtml } from '../../html/engine/read';
import {
  extractFootnoteRef,
  type FootnoteDefinitionElement,
  type FootnoteElement,
  isFootnoteDefinitionType,
  isNonBlankFootnoteRef,
} from './model';

interface HtmlNodeLike {
  readonly childNodes?: ArrayLike<HtmlNodeLike>;
  readonly nextSibling: HtmlNodeLike | null;
  readonly nodeType: number;
  readonly previousSibling: HtmlNodeLike | null;
  remove(): void;
  textContent: string | null;
}

interface HtmlElementLike extends HtmlNodeLike {
  append(...nodes: HtmlNodeLike[]): void;
  readonly children: ArrayLike<HtmlElementLike>;
  getAttribute(name: string): string | null;
  hasAttribute(name: string): boolean;
  id: string;
  readonly lastChild: HtmlNodeLike | null;
  matches(selector: string): boolean;
  querySelector(selector: string): HtmlElementLike | null;
  querySelectorAll(selector: string): ArrayLike<HtmlElementLike>;
  removeAttribute(name: string): void;
  replaceWith(...nodes: HtmlNodeLike[]): void;
  setAttribute(name: string, value: string): void;
  readonly tagName: string;
}

interface HtmlDocumentLike {
  createElement(tagName: string): HtmlElementLike;
  getElementById(id: string): HtmlElementLike | null;
  querySelectorAll(selector: string): ArrayLike<HtmlElementLike>;
}

const WS_ONLY_HTML_RE = /^[ \t\r\n\u00A0]*$/u;
const all = (root: Pick<HtmlDocumentLike, 'querySelectorAll'>, sel: string) =>
  Array.from(root.querySelectorAll(sel));

const isFnFragment = (fragment: string | undefined): fragment is string =>
  !!fragment &&
  (fragment.startsWith('fn-') || fragment.startsWith('user-content-fn-'));

function getGithubFootnoteElement(
  doc: HtmlDocumentLike,
  href: string | null
): HtmlElementLike | null {
  const hash = href?.indexOf('#') ?? -1;
  if (!href || hash === -1) return null;
  const fragment = href.slice(hash + 1);
  if (!isFnFragment(fragment)) return null;
  const fragments = [fragment];
  try {
    const decoded = decodeURIComponent(fragment);
    if (decoded !== fragment) fragments.push(decoded);
  } catch {
    // Malformed escape can still match literal id.
  }
  for (const id of fragments) {
    const alt = id.startsWith('user-content-')
      ? id.slice('user-content-'.length)
      : `user-content-${id}`;
    const target = doc.getElementById(id) ?? doc.getElementById(alt);
    if (target) return target;
  }
  return null;
}

const isWsHtmlNode = (node: HtmlNodeLike): boolean =>
  node.nodeType === 8 ||
  (node.nodeType === 3 && WS_ONLY_HTML_RE.test(node.textContent ?? '')) ||
  (node.nodeType === 1 &&
    (node as HtmlElementLike).tagName === 'SPAN' &&
    (node as HtmlElementLike).children.length === 0 &&
    WS_ONLY_HTML_RE.test(node.textContent ?? ''));

function trimBackrefWhitespace(
  previous: HtmlNodeLike | null,
  next: HtmlNodeLike | null
): void {
  let trailing: 'chain' | 'final' | false = 'final';
  for (let cur = next; cur; cur = cur.nextSibling) {
    if (isWsHtmlNode(cur)) continue;
    trailing =
      cur.nodeType === 1 &&
      (cur as HtmlElementLike).matches('[data-footnote-backref]')
        ? 'chain'
        : false;
    break;
  }
  if (!trailing) return;

  let cur = previous;
  while (cur && isWsHtmlNode(cur)) {
    const prev = cur.previousSibling;
    if (cur.nodeType !== 8) cur.remove();
    cur = prev;
  }
  if (cur) {
    const last =
      cur.nodeType === 1 && (cur as HtmlElementLike).tagName === 'SPAN'
        ? ((cur as HtmlElementLike).lastChild ??
          Array.from(cur.childNodes ?? []).at(-1) ??
          null)
        : null;
    const textNode =
      cur.nodeType === 3 ? cur : last?.nodeType === 3 ? last : null;
    if (textNode?.textContent) {
      const trimmed = textNode.textContent.replace(/[ \t\u00A0]+$/u, '');
      if (trimmed.length === 0) {
        textNode.remove();
        if (cur !== textNode && (cur.childNodes?.length ?? 0) === 0) {
          cur.remove();
        }
      } else {
        textNode.textContent = trimmed;
      }
    }
  }
  if (trailing === 'final') {
    for (let cursor = next; cursor;) {
      const following = cursor.nextSibling;
      if (cursor.nodeType !== 8 && isWsHtmlNode(cursor)) cursor.remove();
      cursor = following;
    }
  }
}

function prepareFootnotes({
  document: doc,
}: Readonly<{ document: HtmlDocumentLike }>): void {
  const labels = new Map<HtmlElementLike, string>();
  for (const anchor of all(doc, 'a[data-footnote-ref]')) {
    const target = getGithubFootnoteElement(doc, anchor.getAttribute('href'));
    const label = anchor.textContent?.trim();
    if (target && label && !labels.has(target)) labels.set(target, label);
  }
  const used = new Set<string>();
  for (const section of all(doc, 'section[data-footnotes]')) {
    const definitions: HtmlElementLike[] = [];
    for (const list of Array.from(section.children)) {
      if (list.tagName !== 'OL') continue;
      Array.from(list.children).forEach((item, position) => {
        if (item.tagName !== 'LI') return;
        const label = labels.get(item) ?? `${position + 1}`;
        let ref = label;
        for (let suffix = 2; used.has(ref); suffix += 1) {
          ref = `${label}-${suffix}`;
        }
        used.add(ref);
        const def = doc.createElement('div');
        if (item.id) def.id = item.id;
        def.setAttribute('data-editor-html-footnote-definition', ref);
        if (item.childNodes) def.append(...Array.from(item.childNodes));
        definitions.push(def);
      });
    }
    section.replaceWith(...definitions);
  }
  for (const def of all(doc, 'div[data-editor-html-footnote-definition]')) {
    if (
      def.querySelector('[data-editor-footnote-body]') &&
      !def.querySelector('[data-editor-html-footnote-chrome="label"]')
    ) {
      def.removeAttribute('data-editor-html-footnote-definition');
    }
    for (const chrome of all(
      def,
      '[data-footnote-backref], [data-editor-html-footnote-chrome]'
    )) {
      const isBackref = chrome.hasAttribute('data-footnote-backref');
      const { previousSibling: prev, nextSibling: next } = chrome;
      chrome.remove();
      if (isBackref) trimBackrefWhitespace(prev, next);
    }
  }
  for (const anchor of all(doc, 'a[data-footnote-ref]')) {
    const href = anchor.getAttribute('href');
    if (
      !href?.includes('#') ||
      !isFnFragment(href.slice(href.indexOf('#') + 1))
    ) {
      continue;
    }
    const ref =
      getGithubFootnoteElement(doc, href)?.getAttribute(
        'data-editor-html-footnote-definition'
      ) ?? anchor.textContent?.trim();
    if (isNonBlankFootnoteRef(ref)) {
      anchor.setAttribute('data-editor-html-footnote-ref', ref);
    }
  }
  for (const sup of all(doc, 'sup')) {
    const significant = Array.from(sup.childNodes ?? []).filter((child) =>
      child.nodeType === 3
        ? Boolean(child.textContent?.trim())
        : child.nodeType === 1 &&
          !(child as HtmlElementLike).hasAttribute('data-editor-spacer')
    );
    const anchor = significant[0];
    if (
      significant.length === 1 &&
      anchor?.nodeType === 1 &&
      (anchor as HtmlElementLike).matches('a[data-editor-html-footnote-ref]')
    ) {
      sup.replaceWith(anchor);
    }
  }
}

const makeSliceCodec = (
  type: 'footnoteDefinition' | 'footnoteReference',
  tag: 'a' | 'div',
  attr: string
) => ({
  decode: ({ element }: { element: HtmlElementLike }) => {
    const ref = element.getAttribute(attr);
    if (!isNonBlankFootnoteRef(ref)) return undefined;
    return type === 'footnoteReference'
      ? { children: [], ref: ref.trim(), type }
      : { ref: ref.trim(), type };
  },
  match: { attributes: { [attr]: true }, tag },
});

const FOOTNOTE_SLICE_CODECS = new Map<string, unknown>([
  [
    'footnoteReference',
    /*#__PURE__*/
    makeSliceCodec('footnoteReference', 'a', 'data-editor-html-footnote-ref'),
  ],
  [
    'footnoteDefinition',
    /*#__PURE__*/
    makeSliceCodec(
      'footnoteDefinition',
      'div',
      'data-editor-html-footnote-definition'
    ),
  ],
]);

const FOOTNOTE_INLINE_TYPES = new Set(['footnoteReference']);

const hasFootnoteNode = (nodes: readonly NodeJSON[]): boolean =>
  nodes.some(
    (n) =>
      isElementNode(n) &&
      (n.type === 'footnoteReference' ||
        n.type === 'footnote' ||
        isFootnoteDefinitionType(n.type) ||
        hasFootnoteNode(n.children))
  );

export const defaultFootnoteTransferFormat: DataTransferFormat = {
  decode: (data) => {
    if (
      !data.includes('data-footnote-ref') &&
      !data.includes('data-footnotes') &&
      !data.includes('data-editor-html-footnote-')
    ) {
      return null;
    }
    const content = parseLightHtml(data, {
      htmlCodecs: FOOTNOTE_SLICE_CODECS,
      inlineElementTypes: FOOTNOTE_INLINE_TYPES,
      voidElementTypes: FOOTNOTE_INLINE_TYPES,
    }) as readonly NodeJSON[];
    return hasFootnoteNode(content) ? sliceOf(content, 0, 0) : null;
  },
  type: 'text/html',
};

type HtmlDecodeInput = Readonly<{
  element: HtmlElementLike;
  preserve?: (...attrs: string[]) => void;
}>;
type HtmlEncodeInput<T> = Readonly<{
  content?: unknown;
  node: T;
  preserve?: (...keys: string[]) => void;
}>;

export function createFootnoteHtmlRules(
  refType?: string
): readonly FacetNode[] {
  const isRef = refType !== undefined;
  const attr = isRef
    ? 'data-editor-html-footnote-ref'
    : 'data-editor-html-footnote-definition';
  const tag = isRef ? 'a' : 'div';
  return htmlRule(refType ?? 'footnoteDefinition', {
    decode: ({ element, preserve }: HtmlDecodeInput) => {
      const ref = element.getAttribute(attr);
      if (!isNonBlankFootnoteRef(ref)) return undefined;
      preserve?.(attr);
      return isRef ? { children: [], ref: ref.trim() } : { ref: ref.trim() };
    },
    encode: ({
      content,
      node,
      preserve,
    }: HtmlEncodeInput<FootnoteElement | FootnoteDefinitionElement>) => {
      const ref = extractFootnoteRef(node);
      if (!ref) return null;
      preserve?.('ref');
      return isRef
        ? {
            children: [
              {
                attributes: { [attr]: ref },
                children:
                  content !== undefined
                    ? [content, { text: ref }]
                    : [{ text: ref }],
                tag: 'a',
              },
            ],
            tag: 'sup',
          }
        : {
            attributes: { [attr]: ref },
            children: content !== undefined ? [content] : [],
            tag: 'div',
          };
    },
    match: [{ attributes: { [attr]: true }, tag }],
    prepareDocument: prepareFootnotes,
    priority: isRef ? 10 : 70,
  });
}
