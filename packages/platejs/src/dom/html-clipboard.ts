import {
  type Descendant,
  type Editor,
  escapeHtmlAttr,
  isElementNode,
  isTextNode,
  renderLeafToHtml,
  renderNodeToHtml,
  sanitizeHtmlFragment,
} from '../core';
import { getDomRichModule } from './input-rich-registry';
import { getDomTableModule } from './input-table-registry';

export function encodeEditorFragment(payload: unknown): string {
  const encoded = encodeURIComponent(JSON.stringify(payload));
  return typeof globalThis.btoa === 'function' ? globalThis.btoa(encoded) : '';
}

/**
 * Serializes clipboard slice nodes into standalone HTML using registered plugin HTML encoders
 * (when loaded) or core HTML serialization without escaping custom/table HTML.
 */
export function serializeClipboardSliceHtml(
  editor: Editor,
  nodes: readonly Descendant[],
  options?: { readonly inlineOnly?: boolean }
): string {
  const richMod = getDomRichModule();
  if (richMod) {
    const richHtml = richMod.serializeRichClipboardSliceHtml(
      editor,
      nodes,
      options
    );
    if (richHtml !== null) return richHtml;
  }
  const renderList = (
    list: readonly Descendant[],
    basePath: readonly number[]
  ): string =>
    list
      .map((node, i) => {
        const path = [...basePath, i];
        if (isTextNode(node)) {
          return renderLeafToHtml(node, path, {
            includeEditorAttrs: false,
            kit: editor.kit,
          }).replaceAll('\uFEFF', '');
        }
        const tableHtml = getDomTableModule()?.serializeTableClipboardHtml(
          node,
          path,
          renderList
        );
        if (tableHtml !== null && tableHtml !== undefined) return tableHtml;
        return renderNodeToHtml(node, path, {
          includeEditorAttrs: false,
          kit: editor.kit,
          sanitizeCustomHtml: sanitizeHtmlFragment,
          schema: editor.kit.schema,
        }).replaceAll('\uFEFF', '');
      })
      .join('');
  if (
    options?.inlineOnly &&
    nodes.length === 1 &&
    isElementNode(nodes[0]) &&
    (nodes[0].type === 'paragraph' || nodes[0].type === 'p') &&
    typeof nodes[0].listType !== 'string' &&
    typeof nodes[0].listStyleType !== 'string'
  ) {
    return renderList(nodes[0].children, [0]);
  }
  return renderList(nodes, []);
}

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
