import {
  type CompiledPlugins,
  type CompiledSchema,
  defaultElementSpec,
  type Descendant,
  domElementSpecFacet,
  domLeafSpecFacet,
  escapeHtmlAttr,
  escapeHtmlText,
  injectFacet,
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
} from '../core';
import { sanitizeHtmlFragment } from '../html/static-html';
import { toTrustedHtml } from './trusted-html';
import type { DOMSpec, WidgetHoleHooks } from './types';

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

function makeHtmlRenderOpts(
  domSpec?: DOMSpec,
  widgetHooks?: WidgetHoleHooks,
  resolveKey?: (node: Descendant) => NodeKey,
  schema?: CompiledSchema,
  plugins?: CompiledPlugins,
  readOnly?: boolean,
  editor?: unknown
) {
  const widgetTypes = widgetHooks?.widgetTypes?.();
  return {
    domSpec,
    editor,
    externalTextLabels: widgetHooks?.externalTextLabels,
    hasWidgetComponent: widgetHooks?.hasWidgetComponent,
    includeEditorAttrs: true,
    isWidgetElement:
      widgetTypes !== undefined ? undefined : widgetHooks?.isWidgetElement,
    plugins,
    readOnly,
    renderWidgetStatic: widgetHooks?.renderWidgetStatic,
    resolveKey,
    sanitizeCustomHtml: sanitizeHtmlFragment,
    schema,
    widgetTypes,
    wrapStringSpan: true,
  };
}

/** Renders a single document node into editor DOM HTML markup. */
export function renderNodeHtml(
  node: Descendant,
  path: Path,
  domSpec?: DOMSpec,
  widgetHooks?: WidgetHoleHooks,
  resolveKey?: (node: Descendant) => NodeKey,
  schema?: CompiledSchema,
  plugins?: CompiledPlugins,
  readOnly?: boolean,
  insideInline = false,
  editor?: unknown
): string {
  return renderNodeToHtml(
    node,
    path,
    makeHtmlRenderOpts(
      domSpec,
      widgetHooks,
      resolveKey,
      schema,
      plugins,
      readOnly,
      editor
    ),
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
  plugins?: CompiledPlugins,
  readOnly?: boolean,
  editor?: unknown
): string {
  const renderOpts = makeHtmlRenderOpts(
    domSpec,
    widgetHooks,
    resolveKey,
    schema,
    plugins,
    readOnly,
    editor
  );
  const sharedPath: number[] = [0];
  const hasCustom = Boolean(
    domSpec?.element ||
    domSpec?.leaf ||
    domSpec?.decorateTextLeaf ||
    renderOpts.isWidgetElement ||
    plugins?.getFacet(domElementSpecFacet).size ||
    plugins?.getFacet(domLeafSpecFacet).length ||
    plugins?.getFacet(injectFacet).length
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

export {
  createBlockElement as createBlockElementFromHtml,
  hydrateNewBlockElement,
} from './create-dom';

/** Parses and sanitizes an HTML fragment string into detached HTML elements. */
export function parseHtmlElements(doc: Document, html: string): HTMLElement[] {
  const scratch = doc.implementation?.createHTMLDocument?.('') ?? doc;
  const tpl = scratch.createElement('template');
  const box =
    'content' in tpl && tpl.content ? tpl : scratch.createElement('div');
  box.innerHTML = toTrustedHtml(sanitizeHtmlFragment(html), doc.defaultView);
  const host = 'content' in box && box.content ? box.content : box;
  const els = Array.from(host.children) as HTMLElement[];
  return scratch !== doc && typeof doc.importNode === 'function'
    ? els.map((el) => doc.importNode(el, true))
    : els;
}
