import { type FacetNode, provide } from './facet';
import {
  domElementSpecFacet,
  domLeafSpecFacet,
  type Drawn,
  type DrawProps,
  type DrawSpec,
  injectFacet,
  type NodeWrapperEntry,
  nodeWrapperFacet,
} from './facets';
import { isTextblock } from './read';
import { compiledOf, type Reader, stateOf } from './reader';
import { PARAGRAPH } from './schema';
import {
  type DOMSpec,
  type ElementNode,
  isElementNode,
  type NodeJSON,
} from './types';

const TEXT: DOMSpec = { tag: '#text', children: [0] };
/** Names of attributes that can run code or change who edits the content. */
const BAD_NAME = /^(?:on.*|srcdoc|contenteditable|is)$/i;
const URL_NAME = /^(?:href|src|action|formaction|poster|xlink:href)$/i;
const BAD_TAG =
  /^(?:script|style|iframe|object|embed|link|base|meta|template|svg|math|noscript)$/i;
const IMAGE = /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp);base64,/i;

/** An address that a link may have, or null when it could run code. */
export function safeUrl(url: unknown): string | null {
  if (typeof url !== 'string') return null;
  // Browsers ignore control characters and spaces in a scheme.
  let plain = '';
  for (const char of url) if (char > ' ') plain += char;
  return /^(?:https?:|mailto:|tel:|sms:|ftp:|blob:|[/#?.]|[^:]*$)/i.test(plain)
    ? url.trim()
    : null;
}
const isSafe = (name: string, value: string): boolean =>
  !BAD_NAME.test(name) &&
  /^[a-z_][\w:.-]*$/i.test(name) &&
  (!URL_NAME.test(name) || safeUrl(value) !== null || IMAGE.test(value));

/** Adds attributes, classes and styles to a drawing. It leaves out what could run code. */
function adorn(
  spec: DOMSpec,
  { attrs = {}, className, style = {} }: DrawProps
): Drawn {
  const all: Record<string, string> = { ...spec.attrs };
  const join = (name: 'class' | 'style', value: string | undefined) => {
    if (value) all[name] = all[name] ? `${all[name]} ${value}` : value;
  };
  for (const [name, value] of Object.entries(attrs)) {
    if (value === undefined || !isSafe(name, value)) continue;
    if (name === 'class' || name === 'style') join(name, value);
    else all[name] = value;
  }
  join('class', className);
  for (const [name, value] of Object.entries(style)) {
    if (value === undefined || value === '') continue;
    const property = name.startsWith('--')
      ? name
      : name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
    join('style', `${property}: ${value};`);
  }
  return { ...spec, attrs: all } as Drawn;
}
/** Makes a drawing from a tag with attributes, classes and styles. */
export function draw({ tag, children, ...props }: DrawSpec): Drawn {
  return adorn(
    {
      tag: BAD_TAG.test(tag) ? 'div' : tag,
      ...(children && {
        children: children.map((child) =>
          typeof child === 'object' ? draw(child) : child
        ),
      }),
    },
    props
  );
}
/** Adds attributes and styles to elements of other plugins, such as an indent. All types when `targets` is omitted. */
export const inject = (
  props: (node: ElementNode) => DrawProps | null | undefined,
  targets?: readonly string[]
): FacetNode =>
  provide(injectFacet, (node, spec) => {
    const more = targets?.includes(node.type) === false ? null : props(node);
    return more ? adorn(spec, more) : spec;
  });
/** Wraps rendered elements across plugin types when a condition matches. */
export const wrapNode = (
  wrap: NodeWrapperEntry['wrap'],
  options?:
    | readonly string[]
    | Readonly<{ readonly key?: string; readonly targets?: readonly string[] }>
): FacetNode => {
  const opts = Array.isArray(options)
    ? { targets: options as readonly string[] }
    : (options as
        | Readonly<{
            readonly key?: string;
            readonly targets?: readonly string[];
          }>
        | undefined);
  return provide(nodeWrapperFacet, {
    ...(opts?.key !== undefined && { key: opts.key }),
    ...(opts?.targets !== undefined && { targets: opts.targets }),
    wrap,
  });
};
const nest = (outer: DOMSpec, inner: DOMSpec): DOMSpec => ({
  ...outer,
  children: (outer.children ?? [0]).map((child) =>
    child === 0 ? inner : typeof child === 'string' ? child : nest(child, inner)
  ),
});

const RTL = /[\u0590-\u08FF\u200F\uFB1D-\uFDFF\uFE70-\uFEFC]/;
/** The direction of a text by its first letter. Without one it is that of the page. */
function directionOf(node: NodeJSON): 'ltr' | 'rtl' | undefined {
  if (!isElementNode(node)) {
    const { text } = node;
    // Most text starts with a letter that takes no table of Unicode to know.
    if (/^[^a-z\u0080-\uFFFF]*[a-z]/i.test(text)) return 'ltr';
    const letter = /[\p{L}\u061C\u200E\u200F]/u.exec(text)?.[0];
    if (!letter) return undefined;
    return RTL.test(letter) ? 'rtl' : 'ltr';
  }
  for (const child of node.children) {
    const direction = directionOf(child);
    if (direction) return direction;
  }
  return undefined;
}
/** How a node draws with what the plugins say. Each block of text reads in its own direction. */
export function drawNode(reader: Reader, node: NodeJSON): DOMSpec {
  const { getFacet } = compiledOf(reader);
  if (isElementNode(node)) {
    const state = stateOf(reader);
    const { inline, void: isVoid } = state.schema.nodes[node.type] ?? {};
    const own = getFacet(domElementSpecFacet).get(node.type);
    let drawn: DOMSpec = own?.renderer(node) ?? {
      tag: inline ? 'span' : node.type === PARAGRAPH ? 'p' : 'div',
      children: isVoid ? [] : [0],
    };
    for (const change of getFacet(injectFacet)) drawn = change(node, drawn);
    const dir = isTextblock(state, node.type) && directionOf(node);
    return dir ? { ...drawn, attrs: { dir, ...drawn.attrs } } : drawn;
  }
  let spec = TEXT;
  for (const [name, { renderer }] of getFacet(domLeafSpecFacet)) {
    const value = node[name] ?? null;
    const around = value === null ? null : renderer(value, node);
    if (around) spec = spec === TEXT ? around : nest(around, spec);
  }
  return spec;
}

const escape = (text: string) =>
  text.replace(/[&<>"]/g, (char) => `&#${char.charCodeAt(0)};`);
const CLOSED = /^(?:hr|img|br|input|wbr)$/;
/** Writes nodes as HTML text, the way a view draws them. */
export function toHTML(reader: Reader, nodes: readonly NodeJSON[]): string {
  const write = (node: NodeJSON): string => {
    const inner = () =>
      isElementNode(node)
        ? node.children.map(write).join('')
        : escape(node.text);
    const open = ({ tag, attrs, children }: DOMSpec): string => {
      const body = (children ?? [0])
        .map((child) =>
          child === 0
            ? inner()
            : typeof child === 'string'
              ? escape(child)
              : open(child)
        )
        .join('');
      if (tag === '#text') return body;
      const head = Object.entries(attrs ?? {})
        .map(([name, value]) => ` ${name}="${escape(value)}"`)
        .join('');
      return CLOSED.test(tag)
        ? `<${tag}${head}>`
        : `<${tag}${head}>${body}</${tag}>`;
    };
    return open(drawNode(reader, node));
  };
  return nodes.map(write).join('');
}
