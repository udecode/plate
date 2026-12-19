import {
  type CompiledKit,
  type CompiledSchema,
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
  sanitizeHtmlFragment,
  sanitizeSrcset,
  sanitizeStyleString,
  sanitizeTag,
  sanitizeUrl,
  serializeAttrs,
  serializeStyle,
  type TextNode,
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

/** Renders a single text leaf into editor DOM HTML markup. */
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
    wrapStringSpan: true,
  });
}

/** Renders a single document node into editor DOM HTML markup. */
export function renderNodeHtml(
  node: Descendant,
  path: Path,
  domSpec?: DOMSpec,
  widgetHooks?: WidgetHoleHooks,
  resolveKey?: (node: Descendant) => NodeKey,
  schema?: CompiledSchema,
  kit?: CompiledKit,
  readOnly?: boolean,
  insideInline = false,
  editor?: unknown
): string {
  const widgetTypes = widgetHooks?.widgetTypes?.();
  return renderNodeToHtml(
    node,
    path,
    {
      domSpec,
      editor,
      hasWidgetComponent: widgetHooks?.hasWidgetComponent,
      includeEditorAttrs: true,
      isWidgetElement:
        widgetTypes !== undefined ? undefined : widgetHooks?.isWidgetElement,
      kit,
      readOnly,
      renderWidgetStatic: widgetHooks?.renderWidgetStatic,
      resolveKey,
      sanitizeCustomHtml: sanitizeHtmlFragment,
      schema: schema ?? kit?.schema,
      widgetTypes,
      wrapStringSpan: true,
    },
    insideInline,
    false
  );
}

/** Renders a contiguous batch of top-level nodes into a single HTML string. */
export function renderNodesBatchHtml(
  nodes: readonly Descendant[],
  startIdx: number,
  domSpec?: DOMSpec,
  widgetHooks?: WidgetHoleHooks,
  resolveKey?: (node: Descendant) => NodeKey,
  schema?: CompiledSchema,
  kit?: CompiledKit,
  readOnly?: boolean,
  editor?: unknown
): string {
  const widgetTypes = widgetHooks?.widgetTypes?.();
  const renderOpts = {
    domSpec,
    editor,
    hasWidgetComponent: widgetHooks?.hasWidgetComponent,
    includeEditorAttrs: true,
    isWidgetElement:
      widgetTypes !== undefined ? undefined : widgetHooks?.isWidgetElement,
    kit,
    readOnly,
    renderWidgetStatic: widgetHooks?.renderWidgetStatic,
    resolveKey,
    sanitizeCustomHtml: sanitizeHtmlFragment,
    schema: schema ?? kit?.schema,
    widgetTypes,
    wrapStringSpan: true,
  };
  const sharedPath: number[] = [0];
  const hasCustom = Boolean(
    domSpec?.element ||
    domSpec?.leaf ||
    domSpec?.decorateTextLeaf ||
    renderOpts.isWidgetElement ||
    kit?.domElementSpecs.size ||
    kit?.domLeafSpecs.length ||
    kit?.injects.length
  );
  const parts = new Array<string>(nodes.length);
  for (let i = 0; i < nodes.length; i += 1) {
    sharedPath[0] = startIdx + i;
    parts[i] = renderNodeToHtml(
      nodes[i],
      hasCustom ? [startIdx + i] : sharedPath,
      renderOpts,
      false,
      false
    );
  }
  return parts.join('');
}

/** Attaches editor metadata properties onto a newly created block DOM element. */
export function hydrateNewBlockElement(
  el: EditorDomElement,
  node: Descendant,
  blockIndex: number | undefined,
  resolveKey?: (node: Descendant) => NodeKey
): EditorDomElement {
  if (blockIndex !== undefined) {
    el.__edBlockIdx = blockIndex;
  } else {
    el.__edBlockIdx = undefined;
  }
  el.__edNode = node;
  if (resolveKey) el.__edKey = resolveKey(node);
  if (
    isElementNode(node) &&
    node.children.length === 1 &&
    isTextNode(node.children[0]) &&
    el.childNodes.length === 1 &&
    el.firstChild?.nodeType === 3
  ) {
    const tn = el.firstChild as globalThis.Text;
    if (tn.data.length > 0 && !el.hasAttribute('data-editor-void')) {
      const doc = el.ownerDocument;
      const textSpan = doc.createElement('span');
      textSpan.setAttribute('data-editor-node', 'text');
      const leafKey = resolveKey?.(node.children[0]);
      if (leafKey !== undefined && leafKey !== null) {
        textSpan.setAttribute('data-editor-node-key', String(leafKey));
      }
      const stringSpan = doc.createElement('span');
      stringSpan.setAttribute('data-editor-string', 'true');
      textSpan.appendChild(stringSpan);
      el.appendChild(textSpan);
      stringSpan.appendChild(tn);
    }
    el.__edTextNode = tn;
  }
  return el;
}

/** Parses an HTML fragment string into detached HTML elements. */
export function parseHtmlElements(doc: Document, html: string): HTMLElement[] {
  const tpl = doc.createElement('template');
  if ('content' in tpl && tpl.content) {
    tpl.innerHTML = html;
    return Array.from(tpl.content.children) as HTMLElement[];
  }
  const fallback = doc.createElement('div');
  fallback.innerHTML = html;
  return Array.from(fallback.children) as HTMLElement[];
}

/** Renders a node to HTML, parses it into a DOM element, and hydrates its metadata. */
export function createBlockElementFromHtml(
  doc: Document,
  node: Descendant,
  blockIndex: number | undefined,
  domSpec?: DOMSpec,
  widgetHooks?: WidgetHoleHooks,
  resolveKey?: (node: Descendant) => NodeKey,
  schema?: CompiledSchema,
  kit?: CompiledKit,
  path?: Path,
  readOnly?: boolean,
  insideInline = false,
  editor?: unknown
): EditorDomElement {
  const html = renderNodeHtml(
    node,
    path ?? (blockIndex !== undefined ? [blockIndex] : []),
    domSpec,
    widgetHooks,
    resolveKey,
    schema,
    kit,
    readOnly,
    insideInline,
    editor
  );
  const parsed = parseHtmlElements(doc, html);
  const el = (parsed[0] ?? doc.createElement('p')) as EditorDomElement;
  return hydrateNewBlockElement(el, node, blockIndex, resolveKey);
}
