import {
  type Descendant,
  type Editor,
  type ElementNode,
  type Path,
  HtmlCodecPort,
  isElementNode,
  isTextNode,
} from '../core';
import { escapeHtmlAttr } from '../core/render-values';
import { renderBasicNodeToHtml } from '../html/core-html';
import { sanitizeHtmlFragment } from '../html/static-html';
import { toTrustedHtml } from './trusted-html';

export { encodeEditorFragment } from '../core/transfer-formats';

export function isClipboardNode(
  doc: Document,
  target: EventTarget | null
): target is Node {
  return !!doc.defaultView && target instanceof doc.defaultView.Node;
}

export function parseClipboardHtmlDoc(
  doc: Document,
  html: string
): Document | null {
  const docCtor = doc.defaultView?.Document;
  if (typeof docCtor?.parseHTMLUnsafe === 'function') {
    return docCtor.parseHTMLUnsafe(toTrustedHtml(html, doc.defaultView));
  }
  const inertDoc = doc.implementation?.createHTMLDocument?.('');
  if (!inertDoc) return null;
  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(html);
  inertDoc.body.innerHTML = toTrustedHtml(
    bodyMatch ? bodyMatch[1] : html.replace(/<meta\b[^>]*>/gi, ''),
    doc.defaultView
  );
  return inertDoc;
}

export function renderClipboardElement(
  editor: Editor,
  el: ElementNode,
  path: Path
): string {
  return renderBasicNodeToHtml(
    el,
    path,
    false,
    editor.state.plugins,
    sanitizeHtmlFragment,
    false,
    editor.state.schema
  ).replaceAll('\uFEFF', '');
}

/**
 * Serializes clipboard slice nodes into standalone HTML using registered plugin HTML encoders
 * (when loaded) or core HTML serialization without escaping custom/table HTML.
 */
export function serializeClipboardSliceHtml(
  editor: Editor,
  nodes: readonly Descendant[],
  basePath: Path = []
): string {
  const codec = !basePath.length && editor.getPort(HtmlCodecPort);
  if (codec && nodes.some(hasClipboardIndent)) return codec.serialize(nodes);
  const renderList = (list: readonly Descendant[], parentPath: Path): string =>
    list
      .map((node, i) => {
        const path = [...parentPath, i];
        if (isTextNode(node)) {
          return renderBasicNodeToHtml(
            node,
            path,
            false,
            editor.state.plugins,
            undefined,
            false,
            editor.state.schema
          ).replaceAll('\uFEFF', '');
        }
        return renderClipboardElement(editor, node, path);
      })
      .join('');
  return renderList(nodes, basePath);
}

const hasClipboardIndent = (node: Descendant) =>
  isElementNode(node) &&
  (node.indent !== undefined ||
    node.indentStart !== undefined ||
    node.indentEnd !== undefined ||
    node.firstLineIndent !== undefined ||
    node.listType !== undefined);

const OPENING_HTML_TAG_RE = /<([a-z][a-z0-9-]*)(\s[^>]*?)?(\s*\/?)>/i;

/**
 * Attaches `data-editor-fragment` metadata to clipboard HTML so browsers preserve it across
 * OS clipboard round-trips (using an inner `<span>` for inline fragments and first element for blocks).
 */
export function attachFragmentMetadataToHtml(
  html: string,
  encoded: string,
  formatKey = 'x-editor-fragment',
  inlineFragment = false
): string {
  const escapedEncoded = escapeHtmlAttr(encoded);
  const escapedFormat = escapeHtmlAttr(formatKey);
  const attrs = ` data-editor-fragment="${escapedEncoded}" data-editor-fragment-format="${escapedFormat}"`;
  if (inlineFragment) {
    return `<span${attrs}>${html}</span>`;
  }
  const match = OPENING_HTML_TAG_RE.exec(html);
  if (!match) {
    return `<span${attrs}>${html}</span>`;
  }
  const fullTag = match[0];
  const insertAt = fullTag.endsWith('/>')
    ? fullTag.length - 2
    : fullTag.length - 1;
  const marked = `${fullTag.slice(0, insertAt)}${attrs}${fullTag.slice(insertAt)}`;
  return `${html.slice(0, match.index)}${marked}${html.slice(match.index + fullTag.length)}`;
}
