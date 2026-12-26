import { isSafeObjectKey } from '../core/clone';
import { isObj, isString } from '../core/plugin-utils';
import type { CompiledSchema } from '../core/schema';
import { type Descendant, isElementNode, isTextNode } from '../core/types';
import { isUnsafeStyleAttr } from './core-html';
import { LEAF_MARK_TAGS, RAW_SKIP_HTML_TAGS, tagMap, words } from './html-scan';

export const MARK_TAGS: Record<string, string> = { b: 'bold', i: 'italic' };
for (const [key, tag] of LEAF_MARK_TAGS) MARK_TAGS[tag] = key;

export const BLOCK_TAG_TO_TYPE = tagMap(
  'blockquote h1 h2 h3 h4 h5 h6 li table td th tr',
  {
    aside: 'callout',
    div: 'paragraph',
    ol: 'numbered-list',
    p: 'paragraph',
    pre: 'codeBlock',
    ul: 'bulleted-list',
  }
);

export const STRUCTURAL_CONTAINER_TAGS = words(
  'ol table tbody tfoot thead tr ul'
);
export const SAFE_LINK_TARGETS = words('_blank _parent _self _top');
export const PARSE_SKIP_RAW_TAGS: ReadonlySet<string> = new Set(
  [...RAW_SKIP_HTML_TAGS].filter((t) => t !== 'iframe')
);
export const MAX_NESTING_DEPTH = 256;
export const MAX_TABLE_SPAN = 1000;

/** Descriptor for matching and decoding/encoding an HTML element or mark codec. */
export interface HtmlCodecDescriptor {
  readonly __isMark?: boolean;
  readonly __key?: string;
  readonly decode?: (ctx: Record<string, unknown>) => unknown;
  readonly deserialize?: (input: unknown, ctx?: unknown) => unknown;
  readonly encode?: (ctx: Record<string, unknown>) => unknown;
  readonly match?:
    | ReadonlyArray<Record<string, unknown>>
    | Record<string, unknown>;
  readonly serialize?: (node: unknown, ctx?: unknown) => unknown;
  readonly tag?: string;
}

/** Options controlling HTML-to-editor-node compilation. */
export interface CompileHtmlOptions {
  readonly allowImages?: boolean;
  readonly htmlCodecs?: ReadonlyMap<string, unknown>;
  readonly inlineElementTypes?: ReadonlySet<string>;
  readonly knownMarkKeys?: ReadonlySet<string>;
  readonly schema?: CompiledSchema;
  readonly voidElementTypes?: ReadonlySet<string>;
}

/** Parses a sanitized CSS inline style attribute into a lowercase property map. */
export function parseStyleDeclarations(
  style: string | undefined
): Record<string, string> {
  const map: Record<string, string> = {};
  if (!style) return map;
  for (const decl of style.split(';')) {
    const colon = decl.indexOf(':');
    if (colon <= 0) continue;
    const prop = decl.slice(0, colon).trim().toLowerCase();
    const val = decl.slice(colon + 1).trim();
    if (
      prop &&
      val &&
      isSafeObjectKey(prop) &&
      !isUnsafeStyleAttr(`${prop}: ${val}`)
    ) {
      map[prop] = val.replace(/\s*!important$/i, '');
    }
  }
  return map;
}

function createSyntheticElement(
  tag: string,
  attrs: Readonly<Record<string, string>>,
  styleMap: Readonly<Record<string, string>>
): Record<string, unknown> {
  const style: Record<string, unknown> = {
    getPropertyValue: (prop: string) => styleMap[prop.toLowerCase()] ?? '',
  };
  for (const [k, v] of Object.entries(styleMap)) {
    style[k] = v;
    style[k.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase())] = v;
  }
  const upper = tag.toUpperCase();
  return {
    attributes: attrs,
    getAttribute: (name: string) => {
      const k = name.toLowerCase();
      return Object.hasOwn(attrs, k) ? attrs[k] : null;
    },
    hasAttribute: (name: string) => Object.hasOwn(attrs, name.toLowerCase()),
    nodeName: upper,
    style,
    tagName: upper,
  };
}

/** Returns whether an HTML element matches a single codec rule's tags, classes, attributes, and styles. */
export function matchesSingleHtmlRule(
  rule: Record<string, unknown>,
  tag: string,
  attrs: Readonly<Record<string, string>>,
  styleMap: Readonly<Record<string, string>>
): boolean {
  if (isString(rule.tag) && rule.tag.toLowerCase() !== tag) return false;
  for (const names of [rule.tag, rule.tags, rule.nodeNames]) {
    if (
      Array.isArray(names) &&
      !names.some((n) => isString(n) && n.toLowerCase() === tag)
    ) {
      return false;
    }
  }
  for (const isStyle of [false, true]) {
    const props = isStyle ? (rule.styles ?? rule.style) : rule.attributes;
    if (!isObj(props) || Array.isArray(props)) continue;
    for (const [key, expected] of Object.entries(props)) {
      const prop = (
        isStyle ? key.replace(/[A-Z]/g, (c) => `-${c}`) : key
      ).toLowerCase();
      const val = isStyle ? styleMap[prop] : attrs[prop];
      const has = Object.hasOwn(isStyle ? styleMap : attrs, prop);
      if (
        (typeof expected === 'boolean' && expected !== has) ||
        (isString(expected) &&
          (isStyle && expected === '*'
            ? !has
            : (!isStyle && !has) || val !== expected)) ||
        (expected instanceof RegExp && (!has || !expected.test(val))) ||
        (!isStyle &&
          Array.isArray(expected) &&
          (!has || !expected.includes(val)))
      ) {
        return false;
      }
    }
  }
  if (Array.isArray(rule.classes) && rule.classes.length) {
    const classSet = new Set((attrs.class ?? '').split(/\s+/).filter(Boolean));
    if (rule.classes.some((c) => isString(c) && !classSet.has(c))) return false;
  }
  return true;
}

export function decodeHtmlCodecs(
  codecs: ReadonlyArray<readonly [string, HtmlCodecDescriptor]>,
  html: string,
  tag: string,
  attrs: Record<string, string>,
  accept: (key: string, decoded: unknown) => boolean | void
): boolean {
  const styleMap = parseStyleDeclarations(attrs.style);
  let synthEl: Record<string, unknown> | null = null;
  for (const [key, codec] of codecs) {
    const { match } = codec;
    const matched = isObj(match)
      ? (Array.isArray(match) ? match : [match]).some(
          (r) => isObj(r) && matchesSingleHtmlRule(r, tag, attrs, styleMap)
        )
      : isString(codec.tag) && codec.tag.toLowerCase() === tag;
    if (!matched) continue;
    synthEl ??= createSyntheticElement(tag, attrs, styleMap);
    let decoded: unknown;
    try {
      decoded = codec.decode
        ? codec.decode({
            attributes: attrs,
            attrs,
            element: synthEl,
            html,
            preserve: () => {},
            tag,
          })
        : codec.deserialize?.(synthEl, { html, tag });
    } catch {
      decoded = undefined;
    }
    if (accept(key, decoded)) return true;
  }
  return false;
}

export type InlineCheck = (node: Descendant) => boolean;

const isWhitespaceOnlyText = (node: Descendant) =>
  isTextNode(node) && /^\s+$/.test(node.text);

export function flattenWrapperParagraphs(
  nodes: Descendant[],
  isInlineContentNode: InlineCheck
): Descendant[] {
  const out: Descendant[] = [];
  for (const node of nodes) {
    if (!isElementNode(node)) {
      out.push(node);
      continue;
    }
    const kids = flattenWrapperParagraphs(
      node.children as Descendant[],
      isInlineContentNode
    );
    if (node.type === 'callout' && kids.length && isTextNode(kids[0])) {
      const first = kids[0];
      const icon = first.text.match(/^(\p{Extended_Pictographic}\uFE0F?)\s+/u);
      if (icon) kids[0] = { ...first, text: first.text.slice(icon[0].length) };
      out.push({
        ...node,
        ...(icon ? { icon: icon[1] } : {}),
        children: [{ children: kids, type: 'paragraph' }],
      });
      continue;
    }
    if (
      (node.type === 'paragraph' || node.type === '__div__') &&
      kids.some((c) => !isInlineContentNode(c))
    ) {
      groupBlocks(kids, out, isInlineContentNode, false);
    } else {
      out.push({
        ...node,
        children: kids,
        ...(node.type === '__div__' ? { type: 'paragraph' } : {}),
      });
    }
  }
  return out;
}

export function groupBlocks(
  nodes: Descendant[],
  out: Descendant[],
  isInlineContentNode: InlineCheck,
  top = true
) {
  let type = '';
  let run: Descendant[] = [];
  let cells: Descendant[] | undefined;
  const flush = () => {
    if (type && (type !== 'paragraph' || !run.every(isWhitespaceOnlyText))) {
      out.push({ children: run, type });
    }
    run = [];
  };
  for (const node of nodes) {
    const inline = (top && !isElementNode(node)) || isInlineContentNode(node);
    if (inline && type && type !== 'paragraph' && isWhitespaceOnlyText(node)) {
      continue;
    }
    const cell = top && !inline && (node.type === 'td' || node.type === 'th');
    const next = inline
      ? 'paragraph'
      : !top
        ? ''
        : cell || node.type === 'tr'
          ? 'table'
          : node.type === 'li'
            ? 'bulleted-list'
            : '';
    if (type !== next) {
      flush();
      type = next;
    }
    if (cell) {
      if (!cells) {
        cells = [];
        run.push({ children: cells, type: 'tr' });
      }
      cells.push(node);
    } else {
      cells = undefined;
      (type ? run : out).push(node);
    }
  }
  flush();
}

export function finalizeCompiledNodes(
  nodes: Descendant[],
  isInlineType: (t: string) => boolean,
  isVoidType: (t: string) => boolean,
  checkBoundaries: boolean
): Descendant[] {
  const finish = (node: Descendant, boundaries: boolean): void => {
    if (!isElementNode(node)) return;
    const children = node.children as Descendant[];
    const check = boundaries && !isVoidType(node.type);
    for (const child of children) {
      if (isElementNode(child)) finish(child, check);
    }
    if (!children.length) children.push({ text: '' });
    else if (check) {
      let rebuilt: Descendant[] | undefined;
      for (let i = 0; i < children.length; i += 1) {
        const child = children[i];
        if (isElementNode(child) && isInlineType(child.type)) {
          rebuilt ??= children.slice(0, i);
          if (!isTextNode(rebuilt.at(-1))) rebuilt.push({ text: '' });
          rebuilt.push(child);
          if (!isTextNode(children[i + 1])) rebuilt.push({ text: '' });
        } else {
          rebuilt?.push(child);
        }
      }
      if (rebuilt) children.splice(0, children.length, ...rebuilt);
    }
  };
  for (const node of nodes) finish(node, checkBoundaries);
  return nodes.length
    ? nodes
    : [{ children: [{ text: '' }], type: 'paragraph' }];
}
