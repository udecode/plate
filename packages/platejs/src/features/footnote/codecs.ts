import {
  type CodecEntry,
  type Descendant,
  type Editor,
  EditorHtmlApiPort,
  getPlainText,
  htmlRule,
  isElementNode,
  markdownRule,
  type Plugin,
  type PluginDataTransferFormatDeclaration,
} from '../../core';
import { compileHtmlToNodes } from '../../html/html-parse';
import {
  extractFootnoteRef,
  type FootnoteDefinitionElement,
  type FootnoteElement,
  isFootnoteDefinitionType,
  isNonBlankFootnoteRef,
} from './model';

// GitHub & Plate HTML footnote codec (headless-safe via structural DOM types)

interface HtmlChildNodeLike {
  readonly childNodes?: ArrayLike<HtmlChildNodeLike>;
  readonly nextSibling: HtmlChildNodeLike | null;
  readonly nodeType: number;
  readonly previousSibling: HtmlChildNodeLike | null;
  remove: () => void;
  textContent: string | null;
}

interface HtmlElementLike extends HtmlChildNodeLike {
  append: (...nodes: HtmlChildNodeLike[]) => void;
  readonly children: ArrayLike<HtmlElementLike>;
  getAttribute: (name: string) => string | null;
  hasAttribute: (name: string) => boolean;
  id: string;
  readonly lastChild: HtmlChildNodeLike | null;
  matches: (selector: string) => boolean;
  querySelector: (selector: string) => HtmlElementLike | null;
  querySelectorAll: (selector: string) => ArrayLike<HtmlElementLike>;
  removeAttribute: (name: string) => void;
  replaceWith: (...nodes: HtmlChildNodeLike[]) => void;
  setAttribute: (name: string, value: string) => void;
  readonly tagName: string;
}

interface HtmlDocumentLike {
  readonly body: HtmlElementLike | null;
  createElement: (tagName: string) => HtmlElementLike;
  getElementById: (id: string) => HtmlElementLike | null;
  querySelectorAll: (selector: string) => ArrayLike<HtmlElementLike>;
}

function getGithubFootnoteElement(
  doc: HtmlDocumentLike,
  href: string | null
): HtmlElementLike | null {
  if (!href) return null;
  const hash = href.indexOf('#');
  if (hash === -1) return null;
  const fragment = href.slice(hash + 1);
  if (!fragment.startsWith('fn-') && !fragment.startsWith('user-content-fn-')) {
    return null;
  }
  const fragments = [fragment];
  try {
    const decoded = decodeURIComponent(fragment);
    if (decoded !== fragment) fragments.push(decoded);
  } catch {
    // Malformed escape can still name an item by its literal id.
  }
  for (const id of fragments) {
    const target =
      doc.getElementById(id) ??
      doc.getElementById(
        id.startsWith('user-content-')
          ? id.slice('user-content-'.length)
          : `user-content-${id}`
      );
    if (target) return target;
  }
  return null;
}

const WS_ONLY_HTML_RE = /^[ \t\r\n\u00A0]*$/u;

const isWhitespaceOnlyHtmlNode = (node: HtmlChildNodeLike): boolean =>
  node.nodeType === 8 ||
  (node.nodeType === 3 && WS_ONLY_HTML_RE.test(node.textContent ?? '')) ||
  (node.nodeType === 1 &&
    (node as HtmlElementLike).tagName === 'SPAN' &&
    (node as HtmlElementLike).children.length === 0 &&
    WS_ONLY_HTML_RE.test(node.textContent ?? ''));

function trimBackrefWhitespace(
  previous: HtmlChildNodeLike | null,
  next: HtmlChildNodeLike | null
): void {
  let trailing: 'chain' | 'final' | false = 'final';
  for (let cur = next; cur; cur = cur.nextSibling) {
    if (isWhitespaceOnlyHtmlNode(cur)) continue;
    trailing =
      cur.nodeType === 1 &&
      (cur as HtmlElementLike).matches('[data-footnote-backref]')
        ? 'chain'
        : false;
    break;
  }
  if (!trailing) return;

  let cur = previous;
  while (cur && isWhitespaceOnlyHtmlNode(cur)) {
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
      if (cursor.nodeType !== 8 && isWhitespaceOnlyHtmlNode(cursor)) {
        cursor.remove();
      }
      cursor = following;
    }
  }
}

function prepareGithubFootnoteHtmlDocument(doc: HtmlDocumentLike): void {
  const labels = new Map<HtmlElementLike, string>();
  for (const anchor of Array.from(
    doc.querySelectorAll('a[data-footnote-ref]')
  )) {
    const target = getGithubFootnoteElement(doc, anchor.getAttribute('href'));
    const label = anchor.textContent?.trim();
    if (target && label && !labels.has(target)) labels.set(target, label);
  }
  const used = new Set<string>();
  for (const section of Array.from(
    doc.querySelectorAll('section[data-footnotes]')
  )) {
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
  for (const def of Array.from(
    doc.querySelectorAll('div[data-editor-html-footnote-definition]')
  )) {
    if (
      def.querySelector('[data-editor-footnote-body]') &&
      !def.querySelector('[data-editor-html-footnote-chrome="label"]')
    ) {
      def.removeAttribute('data-editor-html-footnote-definition');
    }
    for (const chrome of Array.from(
      def.querySelectorAll(
        '[data-footnote-backref], [data-editor-html-footnote-chrome]'
      )
    )) {
      const isBackref = chrome.hasAttribute('data-footnote-backref');
      const { previousSibling: prev, nextSibling: next } = chrome;
      chrome.remove();
      if (isBackref) trimBackrefWhitespace(prev, next);
    }
  }
  for (const anchor of Array.from(
    doc.querySelectorAll('a[data-footnote-ref]')
  )) {
    const href = anchor.getAttribute('href');
    const fragment = href?.slice(href.indexOf('#') + 1);
    if (
      !href?.includes('#') ||
      (!fragment?.startsWith('fn-') &&
        !fragment?.startsWith('user-content-fn-'))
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
  for (const sup of Array.from(doc.querySelectorAll('sup'))) {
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

const FOOTNOTE_SLICE_CODECS = new Map<string, unknown>([
  [
    'footnoteReference',
    {
      decode: ({ element }: { element: HtmlElementLike }) => {
        const ref = element.getAttribute('data-editor-html-footnote-ref');
        return isNonBlankFootnoteRef(ref)
          ? {
              children: [{ text: '' }],
              ref: ref.trim(),
              type: 'footnoteReference',
            }
          : undefined;
      },
      match: {
        attributes: { 'data-editor-html-footnote-ref': true },
        tag: 'a',
      },
    },
  ],
  [
    'footnoteDefinition',
    {
      decode: ({ element }: { element: HtmlElementLike }) => {
        const ref = element.getAttribute(
          'data-editor-html-footnote-definition'
        );
        return isNonBlankFootnoteRef(ref)
          ? { ref: ref.trim(), type: 'footnoteDefinition' }
          : undefined;
      },
      match: {
        attributes: { 'data-editor-html-footnote-definition': true },
        tag: 'div',
      },
    },
  ],
]);

const FOOTNOTE_INLINE_TYPES = new Set(['footnoteReference']);

const hasFootnoteNode = (nodes: readonly Descendant[]): boolean =>
  nodes.some(
    (n) =>
      isElementNode(n) &&
      (n.type === 'footnoteReference' ||
        n.type === 'footnote' ||
        isFootnoteDefinitionType(n.type) ||
        hasFootnoteNode(n.children))
  );

function decodeGithubFootnoteHtmlToSlice(
  html: string,
  editor?: Editor
): {
  readonly content: readonly Descendant[];
  readonly openEnd: number;
  readonly openStart: number;
} | null {
  const parsed = editor
    ?.getPort(EditorHtmlApiPort)
    ?.parseSlice?.(html, { lossPolicy: 'allow' });
  const slice =
    parsed?.ok && parsed.slice && typeof parsed.slice === 'object'
      ? (parsed.slice as {
          readonly content?: readonly Descendant[];
          readonly openEnd?: number;
          readonly openStart?: number;
        })
      : undefined;
  if (Array.isArray(slice?.content) && hasFootnoteNode(slice.content)) {
    return {
      content: slice.content,
      openEnd: slice.openEnd ?? 0,
      openStart: slice.openStart ?? 0,
    };
  }
  const content = compileHtmlToNodes(html, {
    htmlCodecs: FOOTNOTE_SLICE_CODECS,
    inlineElementTypes: FOOTNOTE_INLINE_TYPES,
    voidElementTypes: FOOTNOTE_INLINE_TYPES,
  });
  return hasFootnoteNode(content)
    ? { content, openEnd: 0, openStart: 0 }
    : null;
}

export const defaultFootnoteTransferFormat: PluginDataTransferFormatDeclaration =
  {
    accept: ({ data }) =>
      typeof data === 'string' &&
      (data.includes('data-footnote-ref') ||
        data.includes('data-footnotes') ||
        data.includes('data-editor-html-footnote-')),
    decode: ({ data, editor }) =>
      typeof data === 'string'
        ? decodeGithubFootnoteHtmlToSlice(data, editor)
        : null,
    mimeType: 'text/html',
    priority: 70,
  };

export function createFootnoteReferenceHtmlRule(refType: string): Plugin {
  return htmlRule(refType, {
    decode: ({
      element,
      preserve,
    }: Readonly<{
      element: HtmlElementLike;
      preserve?: (...attrs: string[]) => void;
    }>) => {
      const ref = element.getAttribute('data-editor-html-footnote-ref');
      if (!isNonBlankFootnoteRef(ref)) return undefined;
      preserve?.('data-editor-html-footnote-ref');
      return { children: [{ text: '' }], ref: ref.trim() };
    },
    encode: ({
      content,
      node,
      preserve,
    }: Readonly<{
      content?: unknown;
      node: FootnoteElement;
      preserve?: (...keys: string[]) => void;
    }>) => {
      const ref = extractFootnoteRef(node);
      if (!ref) return null;
      preserve?.('ref');
      return {
        children: [
          {
            attributes: {
              'data-editor-html-footnote-ref': ref,
            },
            children:
              content !== undefined
                ? [content, { text: ref }]
                : [{ text: ref }],
            tag: 'a',
          },
        ],
        tag: 'sup',
      };
    },
    match: [
      { attributes: { 'data-editor-html-footnote-ref': true }, tag: 'a' },
    ],
    prepareDocument: ({
      document: doc,
    }: Readonly<{ document: HtmlDocumentLike }>) => {
      prepareGithubFootnoteHtmlDocument(doc);
    },
    priority: 10,
  } as unknown as CodecEntry);
}

export function createFootnoteReferenceMarkdownRule(): Plugin {
  return markdownRule('footnote', {
    encode: ({ node }: Readonly<{ node: FootnoteElement }>) => {
      const ref = extractFootnoteRef(node);
      return ref ? `[^${ref}]` : '';
    },
  } as unknown as CodecEntry);
}

export function createFootnoteDefinitionHtmlRule(): Plugin {
  return htmlRule('footnoteDefinition', {
    decode: ({
      element,
      preserve,
    }: Readonly<{
      element: HtmlElementLike;
      preserve?: (...attrs: string[]) => void;
    }>) => {
      const ref = element.getAttribute('data-editor-html-footnote-definition');
      if (!isNonBlankFootnoteRef(ref)) return undefined;
      preserve?.('data-editor-html-footnote-definition');
      return { ref: ref.trim() };
    },
    encode: ({
      content,
      node,
      preserve,
    }: Readonly<{
      content?: unknown;
      node: FootnoteDefinitionElement;
      preserve?: (...keys: string[]) => void;
    }>) => {
      const ref = extractFootnoteRef(node);
      if (!ref) return null;
      preserve?.('ref');
      return {
        attributes: {
          'data-editor-html-footnote-definition': ref,
        },
        children: content !== undefined ? [content] : [],
        tag: 'div',
      };
    },
    match: [
      {
        attributes: { 'data-editor-html-footnote-definition': true },
        tag: 'div',
      },
    ],
    prepareDocument: ({
      document: doc,
    }: Readonly<{ document: HtmlDocumentLike }>) => {
      prepareGithubFootnoteHtmlDocument(doc);
    },
    priority: 70,
  } as unknown as CodecEntry);
}

export function createFootnoteDefinitionMarkdownRule(): Plugin {
  return markdownRule('footnoteDefinition', {
    encode: ({ node }: Readonly<{ node: FootnoteDefinitionElement }>) => {
      const ref = extractFootnoteRef(node);
      if (!ref) return '';
      const text = getPlainText(node.children).trim();
      return text.length > 0 ? `[^${ref}]: ${text}` : `[^${ref}]:`;
    },
  } as unknown as CodecEntry);
}
