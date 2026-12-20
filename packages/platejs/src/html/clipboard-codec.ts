import {
  type Editor,
  type Descendant,
  type ElementNode,
  isTextNode,
  HtmlCodecPort,
} from '../core';
import { isString, isNumber, isFunction, isObj } from '../core/plugin-utils';
import { decideInterchangeUrl } from '../core/url-policy';
import {
  escapeHtmlAttr,
  escapeHtmlText,
  renderNodeToHtml,
  sanitizeTag,
  VOID_TAGS,
  isUnsafeCssValue,
  sanitizeUrl,
  URL_ATTRS,
} from './core-html';
import { compileHtmlToNodes, type HtmlCodecDescriptor } from './html-parse';

const SAFE_ATTR_KEY_RE = /^[a-zA-Z_][a-zA-Z0-9_:-]*$/;
const STANDARD_MARK_TAGS: ReadonlyArray<readonly [string, string]> = [
  ['bold', 'strong'],
  ['italic', 'em'],
  ['underline', 'u'],
  ['strikethrough', 's'],
  ['code', 'code'],
  ['kbd', 'kbd'],
  ['subscript', 'sub'],
  ['superscript', 'sup'],
  ['highlight', 'mark'],
];

const formatEncodedAttrs = (encoded: Record<string, unknown>): string => {
  let out = '';
  const attrs = encoded.attributes ?? encoded.attrs;
  if (isObj(attrs) && !Array.isArray(attrs)) {
    for (const [k, v] of Object.entries(attrs)) {
      if (
        v === undefined ||
        v === null ||
        v === false ||
        !SAFE_ATTR_KEY_RE.test(k) ||
        /^on|^(?:srcdoc|data-authored|data-editor|data-slate-.*)$/i.test(k)
      ) {
        continue;
      }
      const strVal =
        v === true
          ? ''
          : isString(v) || isNumber(v) || typeof v === 'bigint'
            ? String(v)
            : '';
      if (URL_ATTRS.has(k.toLowerCase()) && !sanitizeUrl(strVal)) continue;
      if (k.toLowerCase() === 'style' && isUnsafeCssValue(strVal)) continue;
      out += ` ${k}="${escapeHtmlAttr(strVal)}"`;
    }
  }
  if (isString(encoded.className) && encoded.className.length > 0) {
    out += ` class="${escapeHtmlAttr(encoded.className)}"`;
  }
  if (isObj(encoded.style) && !Array.isArray(encoded.style)) {
    const parts: string[] = [];
    for (const [k, v] of Object.entries(encoded.style)) {
      if (!isString(v) && !isNumber(v)) continue;
      const cssProp = k
        .replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)
        .toLowerCase();
      if (isUnsafeCssValue(String(v))) continue;
      parts.push(`${cssProp}: ${String(v)}`);
    }
    if (parts.length > 0) {
      out += ` style="${escapeHtmlAttr(parts.join('; '))}"`;
    }
  }
  return out;
};

export function clipboardCodec(editor: Editor) {
  const serializeNodesToHtml = (nodes: readonly Descendant[]): string => {
    const port = editor.getPort(HtmlCodecPort);
    if (port) return port.serialize(nodes);
    const { kit } = editor;
    const htmlCodecs = kit.codecs.get('html');

    const encodeProperties = (
      node: Descendant,
      apply: (key: string, encoded: unknown) => void
    ) => {
      if (!htmlCodecs) return;
      const source = isTextNode(node)
        ? { leaf: node, marks: node }
        : { element: node, node };
      for (const [key, raw] of htmlCodecs) {
        const codec = raw as HtmlCodecDescriptor;
        if (!codec?.__isMark || !isFunction(codec.encode)) continue;
        const prop = codec.__key ?? key;
        const value = node[prop];
        if (value == null || value === false) continue;
        try {
          apply(prop, codec.encode({ ...source, preserve: () => {}, value }));
        } catch {
          // A failing property encoder leaves the default rendering intact.
        }
      }
    };
    const serializeLeaf = (
      leaf: Descendant & { readonly text: string }
    ): string => {
      let inner = escapeHtmlText(leaf.text);
      const handledMarks = new Set<string>();
      encodeProperties(leaf, (key, encoded) => {
        if (isString(encoded)) inner = encoded;
        else if (isObj(encoded)) {
          const tag = sanitizeTag(
            isString(encoded.tag) ? encoded.tag : '',
            'span'
          );
          inner = `<${tag}${formatEncodedAttrs(encoded)}>${inner}</${tag}>`;
        } else return;
        handledMarks.add(key);
      });
      for (const [markKey, tag] of STANDARD_MARK_TAGS) {
        if (
          !handledMarks.has(markKey) &&
          (leaf as Record<string, unknown>)[markKey]
        ) {
          inner = `<${tag}>${inner}</${tag}>`;
          handledMarks.add(markKey);
        }
      }
      if (
        !handledMarks.has('script') &&
        (leaf.script === 'sub' || leaf.script === 'sup')
      ) {
        const tag = leaf.script === 'sub' ? 'sub' : 'sup';
        inner = `<${tag}>${inner}</${tag}>`;
      }
      const styleParts: string[] = [];
      const styleMarkMap: ReadonlyArray<readonly [string, string]> = [
        ['fontSize', 'font-size'],
        ['color', 'color'],
        ['backgroundColor', 'background-color'],
        ['fontFamily', 'font-family'],
      ];
      for (const [markKey, cssProp] of styleMarkMap) {
        const val = (leaf as Record<string, unknown>)[markKey];
        if (
          !handledMarks.has(markKey) &&
          isString(val) &&
          val.length > 0 &&
          !isUnsafeCssValue(val)
        ) {
          styleParts.push(`${cssProp}: ${val}`);
        }
      }
      if (styleParts.length > 0) {
        inner = `<span style="${escapeHtmlAttr(styleParts.join('; '))}">${inner}</span>`;
      }
      return inner;
    };

    const applyElementPropertyCodecs = (
      n: ElementNode,
      html: string
    ): string => {
      if (!htmlCodecs || html.length === 0) return html;
      let extraAttrs = '';
      encodeProperties(n, (_key, encoded) => {
        if (isObj(encoded)) extraAttrs += formatEncodedAttrs(encoded);
      });
      if (!extraAttrs) return html;
      const closeIdx = html.indexOf('>');
      if (closeIdx <= 0) return html;
      return `${html.slice(0, closeIdx)}${extraAttrs}${html.slice(closeIdx)}`;
    };

    const serializeNode = (n: Descendant, index: number): string => {
      if (isTextNode(n)) return serializeLeaf(n);
      const childrenHtml = n.children.map(serializeNode).join('');
      const elCodec = htmlCodecs?.get(n.type);
      if (elCodec && !elCodec.__isMark) {
        if (isFunction(elCodec.serialize)) {
          try {
            const res = elCodec.serialize(n, { childrenHtml });
            if (isString(res)) {
              return applyElementPropertyCodecs(n, res);
            }
          } catch {
            // Fall through to generic serialization
          }
        }
        if (isFunction(elCodec.encode)) {
          try {
            const encoded = elCodec.encode({
              childrenHtml,
              content: childrenHtml,
              element: n,
              node: n,
              preserve: () => {},
            });
            if (isString(encoded)) {
              return applyElementPropertyCodecs(n, encoded);
            }
            if (isObj(encoded)) {
              const rec = encoded;
              const tag = sanitizeTag(isString(rec.tag) ? rec.tag : '');
              const attrsStr = formatEncodedAttrs(rec);
              let innerHtml = childrenHtml;
              if (isString(rec.children)) {
                innerHtml = rec.children;
              } else if (Array.isArray(rec.children)) {
                innerHtml = (rec.children as readonly unknown[])
                  .map((part) => {
                    if (isString(part)) return part;
                    if (
                      isObj(part) &&
                      typeof (part as { readonly text?: unknown }).text ===
                        'string'
                    ) {
                      return escapeHtmlText(
                        (part as { readonly text: string }).text
                      );
                    }
                    return '';
                  })
                  .join('');
              }
              const base = VOID_TAGS.has(tag)
                ? `<${tag}${attrsStr}>`
                : `<${tag}${attrsStr}>${innerHtml}</${tag}>`;
              return applyElementPropertyCodecs(n, base);
            }
          } catch {
            // Fall through to generic serialization
          }
        }
      }
      if (n.type === 'link' || n.type === 'a') {
        const destination = isString(n.url)
          ? decideInterchangeUrl('navigation', n.url)
          : null;
        const safeHref = destination?.ok ? destination.url : null;
        const targetAttr =
          isString(n.target) && n.target.length > 0
            ? ` target="${escapeHtmlAttr(n.target)}"`
            : '';
        const hrefAttr = safeHref ? ` href="${escapeHtmlAttr(safeHref)}"` : '';
        return applyElementPropertyCodecs(
          n,
          `<a${hrefAttr}${targetAttr}>${childrenHtml}</a>`
        );
      }
      if (n.type === 'codeBlock') {
        const text = n.children
          .map((c) => (isTextNode(c) ? c.text : ''))
          .join('');
        const attrs: Record<string, string> = {
          'data-editor-html-code-trailing-newlines': String(
            text.match(/\n+$/)?.[0].length ?? 0
          ),
        };
        if (isString(n.language)) {
          attrs['data-editor-html-language'] = n.language;
        }
        if (isString(n.meta)) {
          attrs['data-editor-html-code-meta'] = n.meta;
        }
        return `<pre${formatEncodedAttrs({
          attributes: attrs,
        })}><code>${escapeHtmlText(text)}</code></pre>`;
      }
      if (n.type === 'paragraph' || n.type === 'p') {
        return applyElementPropertyCodecs(n, `<p>${childrenHtml}</p>`);
      }
      if (n.type === 'table') {
        return `<table>${childrenHtml}</table>`;
      }
      if (n.type === 'tr' || n.type === 'tableRow' || n.type === 'table-row') {
        return `<tr>${childrenHtml}</tr>`;
      }
      if (
        n.type === 'td' ||
        n.type === 'th' ||
        n.type === 'tableCell' ||
        n.type === 'tableHeader' ||
        n.type === 'table-cell' ||
        n.type === 'table-header'
      ) {
        const tag =
          n.type === 'th' ||
          n.type === 'tableHeader' ||
          n.type === 'table-header' ||
          n.header === true
            ? 'th'
            : 'td';
        return `<${tag}>${childrenHtml}</${tag}>`;
      }
      return renderNodeToHtml(n, [index], {
        includeEditorAttrs: false,
        kit,
      });
    };

    return nodes.map(serializeNode).join('');
  };
  const parseHtmlFallback = (html: string): readonly Descendant[] => {
    const codec = editor.getPort(HtmlCodecPort);
    const { kit } = editor;
    const htmlCodecs = kit.codecs.get('html');
    const knownMarkKeys = new Set<string>(kit.pluginsByKey.keys());
    if (htmlCodecs) {
      for (const k of htmlCodecs.keys()) knownMarkKeys.add(k);
    }
    const allowImages =
      kit.schema.nodes.has('img') ||
      kit.schema.nodes.has('image') ||
      kit.pluginsByKey.has('img') ||
      kit.pluginsByKey.has('image');
    const rawNodes = codec
      ? codec.parse(html)
      : compileHtmlToNodes(html, {
          allowImages,
          htmlCodecs,
          knownMarkKeys,
          schema: kit.schema,
        });
    return rawNodes;
  };
  return { serialize: serializeNodesToHtml, parse: parseHtmlFallback };
}
