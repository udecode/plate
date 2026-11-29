const VOID_HTML_TAGS = new Set<keyof HTMLElementTagNameMap>([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'source',
  'track',
  'wbr',
]);

export const isHtmlVoidElementTag = (tag: keyof HTMLElementTagNameMap) =>
  VOID_HTML_TAGS.has(tag);

/**
 * `EditorElement` keeps its documented `div` default for the components that
 * render it, so the renderers pick an inline element's `span` here.
 */
export const getDefaultElementTag = (attributes: {
  'data-editor-inline'?: unknown;
}): 'div' | 'span' => (attributes['data-editor-inline'] ? 'span' : 'div');
