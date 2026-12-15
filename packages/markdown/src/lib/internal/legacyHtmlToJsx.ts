const HTML_VOID_ELEMENTS = new Set([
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
  'param',
  'source',
  'track',
  'wbr',
]);

const HTML_BOOLEAN_ATTRIBUTES = new Map([
  ['checked', 'checked'],
  ['disabled', 'disabled'],
  ['readonly', 'readOnly'],
  ['required', 'required'],
  ['multiple', 'multiple'],
  ['hidden', 'hidden'],
]);

const BOOL_ATTR_REGEXES = Array.from(HTML_BOOLEAN_ATTRIBUTES.entries()).map(
  ([htmlAttr, jsxAttr]) => ({
    jsxAttr,
    reg: new RegExp(`(\\s|^)${htmlAttr}(\\s|/?>|$)`, 'gi'),
  })
);

const ATTR_RENAMES: [RegExp, string][] = [
  [/(\s)class=/g, '$1className='],
  [/(\s)for=/g, '$1htmlFor='],
];

const QUOTED_ATTR_VALUE_REGEX = /("[^"]*"|'[^']*')/g;

const normalizeUnquotedAttrs = (attrs: string): string => {
  let result = attrs;

  ATTR_RENAMES.forEach(([pattern, replacement]) => {
    result = result.replace(pattern, replacement);
  });

  result = result.replace(
    /(^|\s)([a-zA-Z0-9_-]+)=([^{ \t\n\r"'>]+?)(?=\s|\/?>|$)/g,
    '$1$2="$3"'
  );

  for (const { reg, jsxAttr } of BOOL_ATTR_REGEXES) {
    result = result.replace(reg, `$1${jsxAttr}="true"$2`);
  }

  return result;
};

// Splitting on a capturing group alternates unquoted text and quoted values,
// so only the even-indexed parts are rewritten.
const normalizeAttrs = (attrs: string): string =>
  attrs
    .split(QUOTED_ATTR_VALUE_REGEX)
    .map((part, index) =>
      index % 2 === 0 ? normalizeUnquotedAttrs(part) : part
    )
    .join('');

export const legacyHtmlToJsx = (
  html: string,
  preserve?: (match: string) => boolean
): string => {
  if (!html || typeof html !== 'string') return html;

  return html
    .replace(/<!--([\s\S]*?)-->/g, '{/*$1*/}')
    .replace(
      /<([a-zA-Z0-9]+)\b([^>]*?)(\/?)>/gi,
      (_match, tagName, attrs, selfClosing) => {
        if (preserve?.(_match)) return _match;
        const a = normalizeAttrs(attrs);

        const isVoid = HTML_VOID_ELEMENTS.has(tagName.toLowerCase());
        const closing = isVoid ? ' /' : selfClosing;

        return `<${tagName}${a.trimEnd()}${closing}>`;
      }
    );
};
