import type { HtmlRenderSpec } from '../core/dom-html-shared';
import {
  domElementSpecFacet,
  domLeafSpecFacet,
  injectFacet,
} from '../core/facets';
import type { CompiledPlugins } from '../core/plugin-core';
import type { CompiledSchema } from '../core/schema';
import type { Descendant, ElementNode, NodeKey, Path } from '../core/types';
import { renderNodeToHtml } from './core-html';
import { sanitizeHtmlFragment } from './static-html';

export interface BatchWidgetHooks {
  readonly externalTextLabels?: Readonly<Record<string, string>>;
  readonly hasWidgetComponent?: (element: ElementNode) => boolean;
  readonly isWidgetElement?: (element: ElementNode, path: Path) => boolean;
  readonly renderWidgetStatic?: (
    element: ElementNode,
    childrenHtml: string
  ) => string | undefined;
  readonly widgetTypes?: () => ReadonlySet<string> | undefined;
}

function makeHtmlRenderOpts(
  domSpec?: HtmlRenderSpec,
  widgetHooks?: BatchWidgetHooks,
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

/** Renders a contiguous batch of top-level nodes into a single HTML string. */
export function renderNodesBatchHtml(
  nodes: readonly Descendant[],
  startIdx: number,
  domSpec?: HtmlRenderSpec,
  widgetHooks?: BatchWidgetHooks,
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
