import {
  type CompiledKit,
  type Descendant,
  type DocumentValue,
  type Editor,
  type ElementNode,
  isSafeObjectKey,
  renderNodeToHtml,
  sanitizeHtmlFragment,
} from '../core';

export interface SerializeStaticOptions {
  readonly externalTextFallback?: (element: ElementNode) => string | undefined;
  readonly includeEditorAttrs?: boolean;
  readonly kit?: CompiledKit;
  readonly renderWidgetStatic?: (
    element: ElementNode,
    childrenHtml: string
  ) => string | undefined;
  readonly resolveKey?: (node: Descendant) => import('../core').NodeKey;
  readonly root?: string;
  readonly widgetTypes?: ReadonlySet<string>;
}

/**
 * 100% DOM-free and React-free static HTML serializer sharing the single
 * sanitized HTML renderer in Layer 0 (`core/html.ts`).
 */
export function serializeToHtml(
  source: Editor | DocumentValue | readonly Descendant[],
  options: SerializeStaticOptions = {}
): string {
  let nodes: readonly Descendant[];
  let { kit } = options;
  let { resolveKey } = options;
  if (Array.isArray(source)) {
    nodes = source;
  } else if ('read' in source && 'kit' in source) {
    const ed = source as Editor;
    nodes = ed.read.children(options.root);
    kit ??= ed.kit;
    if (options.includeEditorAttrs && !resolveKey) {
      resolveKey = (n) =>
        ed.read.key(n, options.root) ??
        (0 as unknown as import('../core').NodeKey);
    }
  } else {
    const doc = source as DocumentValue;
    nodes =
      options.root !== undefined
        ? options.root.length > 0 &&
          isSafeObjectKey(options.root) &&
          doc.roots &&
          Object.hasOwn(doc.roots, options.root)
          ? doc.roots[options.root]
          : []
        : doc.children;
  }

  let html = '';
  for (let i = 0; i < nodes.length; i += 1) {
    html += renderNodeToHtml(
      nodes[i],
      [i],
      {
        externalTextFallback: options.externalTextFallback,
        includeEditorAttrs: options.includeEditorAttrs === true,
        kit,
        renderWidgetStatic: options.renderWidgetStatic,
        resolveKey,
        sanitizeCustomHtml: sanitizeHtmlFragment,
        widgetTypes: options.widgetTypes,
      },
      false,
      false
    );
  }
  return html;
}
