import {
  type CompiledKit,
  type Descendant,
  type DocumentValue,
  type Editor,
  type ElementNode,
  isTextNode,
  type Path,
  type TextNode,
} from '../core';

const HTML_TEXT_ESCAPE_RE = /[&<>]/;
const HTML_ATTR_ESCAPE_RE = /[&<>"']/;
const SAFE_TAG_RE = /^[a-z][a-z0-9-]*$/i;
const UNSAFE_URL_SCHEME_RE =
  /^(?:javascript:|vbscript:|data:(?:text\/html|image\/svg\+xml|application\/xhtml\+xml|text\/xml|application\/xml)(?:[;,]|$))/i;

function stripAsciiControl(raw: string, maxCode: number): string {
  let out = '';
  let last = 0;
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code <= maxCode || code === 127) {
      if (i > last) out += raw.slice(last, i);
      last = i + 1;
    }
  }
  return last === 0 ? raw : out + raw.slice(last);
}

function sanitizeStaticUrl(raw: string): string | null {
  return UNSAFE_URL_SCHEME_RE.test(stripAsciiControl(raw, 32)) ? null : raw;
}

function escapeText(value: string): string {
  if (!HTML_TEXT_ESCAPE_RE.test(value)) return value;
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function escapeAttr(value: string): string {
  if (!HTML_ATTR_ESCAPE_RE.test(value)) return value;
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function renderStaticLeaf(leaf: TextNode): string {
  let out = escapeText(leaf.text);
  if (leaf.code) out = `<code>${out}</code>`;
  if (leaf.bold) out = `<strong>${out}</strong>`;
  if (leaf.italic) out = `<em>${out}</em>`;
  if (leaf.underline) out = `<u>${out}</u>`;
  if (leaf.strikethrough) out = `<s>${out}</s>`;
  if (leaf.superscript) out = `<sup>${out}</sup>`;
  if (leaf.subscript) out = `<sub>${out}</sub>`;
  if (leaf.highlight) out = `<mark>${out}</mark>`;

  let attrs = '';
  for (const key of Object.keys(leaf)) {
    if (key.startsWith('comment_') && leaf[key] === true) {
      attrs += ` data-comment-id="${escapeAttr(key.slice('comment_'.length))}"`;
    } else if (key.startsWith('suggestion_') && leaf[key]) {
      attrs += ` data-suggestion-id="${escapeAttr(key.slice('suggestion_'.length))}"`;
    }
  }
  return attrs ? `<span${attrs}>${out}</span>` : out;
}

function resolveDefaultTag(el: ElementNode): string {
  switch (el.type) {
    case 'paragraph':
    case 'p': {
      return 'p';
    }
    case 'h1':
    case 'h2':
    case 'h3':
    case 'h4':
    case 'h5':
    case 'h6': {
      return el.type;
    }
    case 'heading': {
      const lvl = Math.min(6, Math.max(1, Number(el.level) || 1));
      return `h${lvl}`;
    }
    case 'blockquote': {
      return 'blockquote';
    }
    case 'ul':
    case 'bulleted-list': {
      return 'ul';
    }
    case 'ol':
    case 'numbered-list': {
      return 'ol';
    }
    case 'li':
    case 'list-item': {
      return 'li';
    }
    case 'code_block':
    case 'code-block': {
      return 'pre';
    }
    case 'table': {
      return 'table';
    }
    case 'tr': {
      return 'tr';
    }
    case 'td': {
      return 'td';
    }
    case 'th': {
      return 'th';
    }
    case 'a':
    case 'link': {
      return 'a';
    }
    case 'hr': {
      return 'hr';
    }
    default: {
      return 'div';
    }
  }
}

export interface SerializeStaticOptions {
  readonly externalTextFallback?: (element: ElementNode) => string | undefined;
  readonly kit?: CompiledKit;
  readonly root?: string;
}

function serializeNode(
  node: Descendant,
  path: Path,
  options: SerializeStaticOptions
): string {
  if (isTextNode(node)) {
    return renderStaticLeaf(node);
  }
  const el = node;
  const externalFallback = options.externalTextFallback?.(el);
  if (externalFallback !== undefined) {
    return `<pre data-external-text="true">${escapeText(externalFallback)}</pre>`;
  }

  let childrenHtml = '';
  for (let i = 0; i < el.children.length; i += 1) {
    childrenHtml += serializeNode(el.children[i], [...path, i], options);
  }

  const customStatic = options.kit?.renderStaticByType.get(el.type);
  if (customStatic) {
    return customStatic.render(el, childrenHtml, customStatic.options);
  }

  const domHint = options.kit?.domElementSpecs.get(el.type)?.(el, path);
  const rawTag = domHint?.tag ?? resolveDefaultTag(el);
  const tag = SAFE_TAG_RE.test(rawTag) ? rawTag.toLowerCase() : 'div';
  let attrs = '';
  if ((el.type === 'a' || el.type === 'link') && typeof el.url === 'string') {
    const safeUrl = sanitizeStaticUrl(el.url);
    if (safeUrl) attrs += ` href="${escapeAttr(safeUrl)}"`;
  }
  if (domHint?.attrs) {
    for (const [k, v] of Object.entries(domHint.attrs)) {
      if (v === undefined || k.toLowerCase().startsWith('on')) continue;
      if (k.toLowerCase() === 'href' && sanitizeStaticUrl(v) === null) continue;
      attrs += ` ${k}="${escapeAttr(v)}"`;
    }
  }
  if (tag === 'hr' || tag === 'br' || tag === 'img') {
    return `<${tag}${attrs}>`;
  }
  return `<${tag}${attrs}>${childrenHtml}</${tag}>`;
}

/**
 * 100% DOM-free and React-free static HTML serializer over domSpec + widget.renderStatic
 * + named roots + external-text fallback + semantic attribute spans.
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
      options.root && doc.roots && Object.hasOwn(doc.roots, options.root)
        ? doc.roots[options.root]
        : options.root
          ? []
          : doc.children;
  }

  const opts: SerializeStaticOptions = { ...options, kit };
  let html = '';
  for (let i = 0; i < nodes.length; i += 1) {
    html += serializeNode(nodes[i], [i], opts);
  }
  return html;
}
