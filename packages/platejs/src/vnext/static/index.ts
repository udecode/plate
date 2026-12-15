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
  readonly kit?: CompiledKit;
  readonly root?: string;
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
  if (Array.isArray(source)) {
    nodes = source;
  } else if ('read' in source && 'kit' in source) {
    const ed = source;
    nodes = ed.read.children(options.root);
    kit ??= ed.kit;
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
        includeEditorAttrs: false,
        kit,
        sanitizeCustomHtml: sanitizeHtmlFragment,
      },
      false,
      false
    );
  }
  return html;
}
