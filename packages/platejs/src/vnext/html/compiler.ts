import {
  compileHtmlToNodes,
  definePlugin,
  type Descendant,
  type DocumentValue,
  renderNodeToHtml,
} from '../core';

export { compileHtmlToNodes };

export function serializeNodesToHtml(
  source: DocumentValue | readonly Descendant[]
): string {
  const nodes = Array.isArray(source)
    ? source
    : (source as DocumentValue).children;
  let out = '';
  for (let i = 0; i < nodes.length; i += 1) {
    out += renderNodeToHtml(nodes[i], [i], { includeEditorAttrs: false });
  }
  return out;
}

export const HtmlPlugin = definePlugin({
  api: () => ({
    deserialize: (html: string) => compileHtmlToNodes(html),
    serialize: (source: DocumentValue | readonly Descendant[]) =>
      serializeNodesToHtml(source),
  }),
  formats: {
    html: {
      deserialize: (input) =>
        typeof input === 'string' ? compileHtmlToNodes(input) : [],
      serialize: (node) =>
        serializeNodesToHtml(
          Array.isArray(node) ? (node as Descendant[]) : [node as Descendant]
        ),
    },
  },
  key: 'html',
});
