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
import { recall } from './recall';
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
/** The data of an image that holds no code. */
export const IMAGE = /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp);base64,/i;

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
const INJECT_META =
  /*#__PURE__*/
  new WeakMap<
    (node: ElementNode, spec: DOMSpec) => DOMSpec,
    Readonly<{ reads?: readonly string[]; targets?: readonly string[] }>
  >();
/** Adds attributes and styles to elements of other plugins, such as an indent. All types when `targets` is omitted. */
export const inject = (
  props: (node: ElementNode) => DrawProps | null | undefined,
  targets?: readonly string[],
  reads?: readonly string[]
): FacetNode => {
  const fn = (node: ElementNode, spec: DOMSpec) => {
    const more = targets?.includes(node.type) === false ? null : props(node);
    return more ? adorn(spec, more) : spec;
  };
  if (targets || reads) INJECT_META.set(fn, { reads, targets });
  return provide(injectFacet, fn);
};
/** Wraps rendered elements across plugin types when a condition matches. */
export const wrapNode = (
  wrap: NodeWrapperEntry['wrap'],
  options?:
    | readonly string[]
    | Readonly<{ key?: string; targets?: readonly string[] }>
): FacetNode => {
  const opts = Array.isArray(options)
    ? { targets: options as readonly string[] }
    : (options as Readonly<{ key?: string; targets?: readonly string[] }>);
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
    if (/^[^a-zA-Z\u0080-\uFFFF]*[a-zA-Z]/.test(text)) return 'ltr';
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
/** What the plugins draw for a node, without its direction. */
function specOf(reader: Reader, node: NodeJSON): DOMSpec {
  const { getFacet } = compiledOf(reader);
  if (isElementNode(node)) {
    const { inline, void: isVoid } =
      stateOf(reader).schema.nodes[node.type] ?? {};
    const own = getFacet(domElementSpecFacet).get(node.type);
    let drawn: DOMSpec = own?.renderer(node) ?? {
      tag: inline ? 'span' : node.type === PARAGRAPH ? 'p' : 'div',
      children: isVoid ? [] : [0],
    };
    for (const change of getFacet(injectFacet)) drawn = change(node, drawn);
    return drawn;
  }
  let spec = TEXT;
  for (const [name, { renderer }] of getFacet(domLeafSpecFacet)) {
    const value = node[name] ?? null;
    const around = value === null ? null : renderer(value, node);
    if (around) spec = spec === TEXT ? around : nest(around, spec);
  }
  return spec;
}
const directed = (
  drawn: DOMSpec,
  dir: ReturnType<typeof directionOf>
): DOMSpec => (dir ? { ...drawn, attrs: { dir, ...drawn.attrs } } : drawn);
/** How a node draws with what the plugins say. Each block of text reads in its own direction. */
export const drawNode = (reader: Reader, node: NodeJSON): DOMSpec =>
  directed(
    specOf(reader, node),
    isElementNode(node) && isTextblock(stateOf(reader), node.type)
      ? directionOf(node)
      : undefined
  );

/** Names a value so that two that a plugin can tell apart never share a name. JSON forgets undefined and the sign of zero. */
const nameOf = (value: unknown): string =>
  JSON.stringify(value, (_, each: unknown) =>
    typeof each === 'string'
      ? `"${each}`
      : each && typeof each === 'object'
        ? each
        : Object.is(each, -0)
          ? '-0'
          : String(each)
  );
/** Draws nodes for a view. Drawings that list the properties they read are shared across matching nodes. */
export function drawer(reader: Reader) {
  const { getFacet } = compiledOf(reader);
  const elements = getFacet(domElementSpecFacet);
  const leaves = [...getFacet(domLeafSpecFacet)];
  /** What the drawings of a type read, and those that were made. The texts have no type. */
  const types = new Map<
    string | undefined,
    Readonly<{
      isText: boolean;
      keys: ReadonlySet<string> | null;
      shared: Map<string | undefined, DOMSpec>;
    }>
  >();
  const typeOf = (type: string | undefined) => {
    const own = type === undefined ? undefined : elements.get(type);
    const reads =
      type === undefined
        ? leaves.map(([name, each]) => [name, ...(each.reads ?? [])])
        : [
            own ? own.reads : [],
            ...getFacet(injectFacet).map((fn) => {
              const meta = INJECT_META.get(fn);
              return meta?.targets?.includes(type) === false ? [] : meta?.reads;
            }),
          ];
    return {
      isText: type !== undefined && isTextblock(stateOf(reader), type),
      keys: reads.every((each) => !!each) ? new Set(reads.flat()) : null,
      shared: new Map(),
    };
  };
  return (node: NodeJSON): DOMSpec => {
    const isElement = isElementNode(node);
    if (!isElement && Object.keys(node).length === 1) return TEXT;
    const { isText, keys, shared } = recall(types, node.type, () =>
      typeOf(node.type)
    );
    const dir = isText ? directionOf(node) : undefined;
    const build = () => {
      const spec = directed(specOf(reader, node), dir);
      return isElement
        ? { ...spec, attrs: { 'data-editor-node': 'element', ...spec.attrs } }
        : spec;
    };
    if (
      !keys ||
      (!isElement &&
        leaves.some(
          ([name, { reads }]) => !reads && (node[name] ?? null) !== null
        ))
    ) {
      return build();
    }
    const rest = [...keys].flatMap((key) =>
      Object.hasOwn(node, key) ? [[key, node[key]]] : []
    );
    if (shared.size > 500) shared.clear();
    return recall(shared, rest.length ? nameOf([dir, rest]) : dir, build);
  };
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
        .map((c) =>
          c === 0 ? inner() : typeof c === 'string' ? escape(c) : open(c)
        )
        .join('');
      if (tag === '#text') return body;
      const head = Object.entries(attrs ?? {})
        .map(([k, v]) => ` ${k}="${escape(v)}"`)
        .join('');
      return CLOSED.test(tag)
        ? `<${tag}${head}>`
        : `<${tag}${head}>${body}</${tag}>`;
    };
    return open(drawNode(reader, node));
  };
  return nodes.map(write).join('');
}
