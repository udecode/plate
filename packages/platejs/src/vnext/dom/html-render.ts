import {
  defaultElementSpec,
  type Descendant,
  escapeHtmlAttr,
  escapeHtmlText,
  isElementNode,
  isTextNode,
  isUnsafeCssValue,
  type NodeKey,
  type Path,
  renderLeafToHtml,
  renderNodeToHtml,
  sanitizeSrcset,
  sanitizeStyleString,
  sanitizeTag,
  sanitizeUrl,
  serializeAttrs,
  serializeStyle,
  type TextNode,
  type CompiledSchema,
} from '../core';
import type { DOMSpec, EditorDomElement, WidgetHoleHooks } from './types';

export {
  defaultElementSpec,
  escapeHtmlAttr,
  escapeHtmlText,
  isUnsafeCssValue,
  sanitizeSrcset,
  sanitizeStyleString,
  sanitizeTag,
  sanitizeUrl,
  serializeAttrs,
  serializeStyle,
};

export function renderLeafHtml(
  leaf: TextNode,
  path: Path,
  domSpec?: DOMSpec,
  emitEmptyBr = true
): string {
  return renderLeafToHtml(leaf, path, {
    domSpec,
    emitEmptyBr,
    includeEditorAttrs: true,
  });
}

export function renderNodeHtml(
  node: Descendant,
  path: Path,
  domSpec?: DOMSpec,
  widgetHooks?: WidgetHoleHooks,
  resolveKey?: (node: Descendant) => NodeKey,
  schema?: CompiledSchema
): string {
  return renderNodeToHtml(
    node,
    path,
    {
      domSpec,
      includeEditorAttrs: true,
      isWidgetElement: widgetHooks?.isWidgetElement,
      resolveKey,
      schema,
    },
    false,
    false
  );
}

export function createBlockElementFromHtml(
  doc: Document,
  node: Descendant,
  blockIndex: number,
  domSpec?: DOMSpec,
  widgetHooks?: WidgetHoleHooks,
  resolveKey?: (node: Descendant) => NodeKey,
  schema?: CompiledSchema
): EditorDomElement {
  const tpl = doc.createElement('div');
  tpl.innerHTML = renderNodeHtml(
    node,
    [blockIndex],
    domSpec,
    widgetHooks,
    resolveKey,
    schema
  );
  const el = (tpl.firstElementChild ??
    doc.createElement('p')) as EditorDomElement;
  el.__edBlockIdx = blockIndex;
  el.__edNode = node;
  if (resolveKey) el.__edKey = resolveKey(node);
  if (
    isElementNode(node) &&
    node.children.length === 1 &&
    isTextNode(node.children[0]) &&
    el.childNodes.length === 1 &&
    el.firstChild?.nodeType === 3
  ) {
    el.__edTextNode = el.firstChild as globalThis.Text;
  }
  return el;
}
