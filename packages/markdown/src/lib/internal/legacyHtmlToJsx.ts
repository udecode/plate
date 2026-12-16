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

const UNQUOTED_ATTR_REGEX =
  /(^|\s)([a-zA-Z0-9_-]+)=([^{ \t\n\r"'>]+?)(?=\s|\/?>|$)/g;

const REGEX_PRECEDING_KEYWORDS = new Set([
  'await',
  'case',
  'delete',
  'in',
  'instanceof',
  'new',
  'of',
  'return',
  'throw',
  'typeof',
  'void',
  'yield',
]);

const REGEX_PRECEDING_PUNCT = '([,;:!&=|?+-*%^~<>{';

const isJsIdentChar = (ch: string): boolean =>
  (ch >= 'a' && ch <= 'z') ||
  (ch >= 'A' && ch <= 'Z') ||
  (ch >= '0' && ch <= '9') ||
  ch === '_' ||
  ch === '$';

const isSpace = (ch: string): boolean =>
  ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';

const prevNonSpaceChar = (input: string, index: number): string => {
  for (let i = index - 1; i >= 0; i -= 1) {
    if (!isSpace(input[i])) return input[i];
  }
  return '';
};

const skipJsString = (input: string, start: number, quote: string): number => {
  let i = start + 1;

  while (i < input.length) {
    if (input[i] === '\\') {
      i += 2;
      continue;
    }
    if (input[i] === quote) return i + 1;
    i += 1;
  }

  return -1;
};

const skipJsRegex = (input: string, start: number): number => {
  let i = start + 1;
  let inClass = false;

  while (i < input.length) {
    const ch = input[i];

    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '\n' || ch === '\r') return -1;
    if (ch === '[') {
      inClass = true;
    } else if (ch === ']') {
      inClass = false;
    } else if (ch === '/' && !inClass) {
      return i + 1;
    }
    i += 1;
  }

  return -1;
};

const skipJsTemplate = (input: string, start: number): number => {
  let i = start + 1;

  while (i < input.length) {
    const ch = input[i];

    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '`') return i + 1;
    if (ch === '$' && input[i + 1] === '{') {
      const next = skipJsxExpression(input, i + 1);
      if (next === -1) return -1;
      i = next;
      continue;
    }
    i += 1;
  }

  return -1;
};

const skipJsxExpression = (input: string, start: number): number => {
  let i = start + 1;
  let depth = 1;
  let canStartRegex = true;

  while (i < input.length && depth > 0) {
    const ch = input[i];

    if (ch === '"' || ch === "'") {
      const next = skipJsString(input, i, ch);
      if (next === -1) return -1;
      i = next;
      canStartRegex = false;
      continue;
    }

    if (ch === '`') {
      const next = skipJsTemplate(input, i);
      if (next === -1) return -1;
      i = next;
      canStartRegex = false;
      continue;
    }

    if (ch === '/' && input[i + 1] === '/') {
      const nl = input.indexOf('\n', i + 2);
      i = nl === -1 ? input.length : nl + 1;
      continue;
    }

    if (ch === '/' && input[i + 1] === '*') {
      const close = input.indexOf('*/', i + 2);
      if (close === -1) return -1;
      i = close + 2;
      continue;
    }

    if (ch === '/' && canStartRegex) {
      const next = skipJsRegex(input, i);
      if (next !== -1) {
        i = next;
        canStartRegex = false;
        continue;
      }
    }

    if (ch === '{') {
      depth += 1;
      canStartRegex = true;
      i += 1;
      continue;
    }

    if (ch === '}') {
      depth -= 1;
      canStartRegex = false;
      i += 1;
      continue;
    }

    if (isSpace(ch)) {
      i += 1;
      continue;
    }

    if (REGEX_PRECEDING_PUNCT.includes(ch)) {
      canStartRegex = true;
      i += 1;
      continue;
    }

    if (isJsIdentChar(ch)) {
      let end = i + 1;
      while (end < input.length && isJsIdentChar(input[end])) end += 1;
      canStartRegex = REGEX_PRECEDING_KEYWORDS.has(input.slice(i, end));
      i = end;
      continue;
    }

    canStartRegex = false;
    i += 1;
  }

  return depth === 0 ? i : -1;
};

// HTML/JSX quoted attribute values treat backslashes as literal characters,
// whereas `{...}` expressions follow JS lexical rules (escapes, templates,
// comments, regexes).
const skipProtectedAttrValue = (input: string, index: number): number => {
  const ch = input[index];

  if (ch === '"' || ch === "'") {
    if (prevNonSpaceChar(input, index) !== '=') return -1;
    const close = input.indexOf(ch, index + 1);
    return close === -1 ? -1 : close + 1;
  }

  if (ch === '{') {
    const prev = index > 0 ? input[index - 1] : '';
    if (prevNonSpaceChar(input, index) !== '=' && !isSpace(prev)) {
      return -1;
    }
    const next = skipJsxExpression(input, index);
    return next === -1 ? input.length : next;
  }

  return -1;
};

const normalizeUnquotedAttrs = (
  attrs: string,
  hasPrev: boolean,
  hasNext: boolean
): string => {
  let result = attrs;

  ATTR_RENAMES.forEach(([pattern, replacement]) => {
    result = result.replace(pattern, replacement);
  });

  result = result.replace(
    UNQUOTED_ATTR_REGEX,
    (
      match,
      lead: string,
      name: string,
      val: string,
      offset: number,
      str: string
    ) => {
      if (lead === '' && hasPrev && offset === 0) return match;
      if (hasNext && offset + match.length === str.length) return match;
      return `${lead}${name}="${val}"`;
    }
  );

  for (const { reg, jsxAttr } of BOOL_ATTR_REGEXES) {
    result = result.replace(
      reg,
      (match, lead: string, trail: string, offset: number, str: string) => {
        if (lead === '' && hasPrev && offset === 0) return match;
        if (trail === '' && hasNext && offset + match.length === str.length) {
          return match;
        }
        return `${lead}${jsxAttr}="true"${trail}`;
      }
    );
  }

  return result;
};

const normalizeAttrs = (attrs: string): string => {
  let out = '';
  let plainStart = 0;
  let i = 0;

  while (i < attrs.length) {
    const next = skipProtectedAttrValue(attrs, i);

    if (next !== -1) {
      if (i > plainStart) {
        out += normalizeUnquotedAttrs(
          attrs.slice(plainStart, i),
          plainStart > 0,
          true
        );
      }
      out += attrs.slice(i, next);
      i = next;
      plainStart = next;
      continue;
    }

    i += 1;
  }

  if (plainStart < attrs.length) {
    out += normalizeUnquotedAttrs(
      attrs.slice(plainStart),
      plainStart > 0,
      false
    );
  }

  return out;
};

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
