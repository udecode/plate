// Writes elements in place: a walk over the children of an element that keeps every node that is already right.
import type { DOMSpec } from '../../model';
import { recall } from '../../model/recall';
import { focused } from './geometry';

export type Cursor = {
  parent: HTMLElement;
  next: ChildNode | null;
  last: Node | null;
  /** The nodes that the view drew, where a component adds nodes of its own. */
  own: WeakSet<Node> | undefined;
  /** The first node after the part being drawn. */
  stop?: Node | undefined;
};
function advance(c: Cursor, next: ChildNode | null) {
  // Portal controls can sit on either side of a nested content hole.
  c.next = next;
  while (
    c.next &&
    c.next !== c.stop &&
    ((c.own && !c.own.has(c.next)) ||
      (c.next.nodeType === 1 &&
        (c.next as Element).getAttribute('aria-hidden') === 'true' &&
        (c.next as Element).getAttribute('contenteditable') === 'false'))
  ) {
    c.next = c.next.nextSibling;
  }
}
/** Goes to what comes after the last node that was put. */
export function resume(c: Cursor) {
  advance(c, c.last ? c.last.nextSibling : c.parent.firstChild);
}
/** Starts behind a node, or at the first one, and ends in front of another. */
export function cursor(
  parent: HTMLElement,
  own?: WeakSet<Node>,
  last: Node | null = null,
  stop?: Node
) {
  const c: Cursor = { parent, next: null, last, own, stop };
  resume(c);
  return c;
}
/** A nested draw can take the next node away, so the cursor finds its place again. */
function settle(c: Cursor) {
  if (c.next && c.next.parentNode !== c.parent) resume(c);
}
export function put(c: Cursor, node: Node) {
  c.own?.add(node);
  settle(c);
  c.last = node;
  if (!node.parentNode) {
    // A node from nowhere holds no focus, and to find the active element the page reads its styles.
    c.parent.insertBefore(node, c.next);
    return;
  }
  if (c.next !== node) {
    const { parent } = c;
    const host = parent as HTMLElement & {
      moveBefore?(node: Node, next: Node | null): void;
    };
    // A plain move reloads the iframes in a node and blurs it.
    if (host.moveBefore && node.isConnected && parent.isConnected) {
      host.moveBefore(node, c.next);
    } else {
      const active = focused(parent) as HTMLElement;
      const isFocused = node.contains(active);
      if (isFocused && node.parentNode === parent) {
        // Here the nodes between the focused node and its new place move instead.
        const after = node.nextSibling;
        if (c.next && node.compareDocumentPosition(c.next) & 2) {
          while (c.next && c.next !== node) {
            const before = c.next;
            advance(c, before.nextSibling);
            // oxlint-disable-next-line unicorn/prefer-modern-dom-apis -- a null sibling puts it last, where there is nothing to call `before` on
            parent.insertBefore(before, after);
          }
        } else {
          for (let n = after; n && n !== c.next; n = node.nextSibling) {
            (node as ChildNode).before(n);
          }
        }
      } else {
        // oxlint-disable-next-line unicorn/prefer-modern-dom-apis -- a null sibling puts it last, where there is nothing to call `before` on
        parent.insertBefore(node, c.next);
        if (isFocused) active.focus({ preventScroll: true });
      }
    }
    if (c.next !== node) return;
  }
  advance(c, node.nextSibling);
}
/** Takes away what is left in front of a node. */
export function finish(c: Cursor, stop = c.stop) {
  settle(c);
  while (c.next && c.next !== stop) {
    const n = c.next;
    advance(c, n.nextSibling);
    n.remove();
  }
}

/** Names that are fine with any text. */
const plain = new Set<string>();
const tags = new Set<string>();
function isSafe(el: Element, name: string, value: string) {
  if (
    !/^[a-z_:][\w:.-]*$/i.test(name) ||
    /^(on|srcdoc|contenteditable|is$)/i.test(name)
  ) {
    return false;
  }
  if (!/^(href|src|xlink:href|action|formaction|poster)$/i.test(name)) {
    plain.add(name);
    return true;
  }
  return (
    !/^(javascript|vbscript|data):/i.test(value.replace(/\s/g, '')) ||
    (name === 'src' &&
      el.localName === 'img' &&
      /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp);base64,[a-z0-9+/]+=*$/i.test(
        value
      ))
  );
}
/** Attributes with those that decorations add. Style and class join, and any other one is replaced. */
export function merged(own: DOMSpec['attrs'], more: DOMSpec['attrs']) {
  const joined = (name: string, glue: string) =>
    own?.[name] && more?.[name] && { [name]: own[name] + glue + more[name] };
  return own && more
    ? { ...own, ...more, ...joined('style', ';'), ...joined('class', ' ') }
    : (own ?? more);
}
const WRITTEN = Symbol('written');
type Written = HTMLElement & { [WRITTEN]?: DOMSpec['attrs'] };
export function attributes(el: Written, attrs: DOMSpec['attrs'] = {}) {
  const last = el[WRITTEN];
  for (const name of last ? Object.keys(last) : el.getAttributeNames()) {
    if (!Object.hasOwn(attrs, name)) el.removeAttribute(name);
  }
  el[WRITTEN] = attrs;
  for (const name of Object.keys(attrs)) {
    const value = attrs[name];
    if (
      !(
        typeof value === 'string' &&
        (plain.has(name) || isSafe(el, name, value))
      )
    ) {
      throw new TypeError('Invalid DOM attribute');
    }
    if (
      !(/^(class|style|draggable)$/.test(name) && last?.[name] === value) &&
      el.getAttribute(name) !== value
    ) {
      el.setAttribute(name, value);
    }
  }
}
/** The element that stands there already when it has the right tag, or a new one. */
export function element(
  doc: Document,
  tag: string,
  prior: Node | null | undefined
) {
  if (
    !tags.has(tag) &&
    (!/^[a-z][a-z0-9-]*$/.test(tag) ||
      /^(script|style|iframe|object|embed|link|base|meta|template|svg|math|noscript)$/.test(
        tag
      ))
  ) {
    throw new TypeError('Invalid DOM tag');
  }
  tags.add(tag);
  return (prior as Element | undefined)?.localName === tag
    ? (prior as HTMLElement)
    : doc.createElement(tag);
}
const models = new WeakMap<DOMSpec, HTMLElement | null>();
/** Names of attributes that an element can load something for as soon as it has one, whatever their value is. */
const LOADS =
  /^(src(set)?|(xlink:)?href|poster|data|ping|(form)?action|background)$/i;
/**
 * What to copy for a spec that is one element in another around the content, or null when copying it could load or run
 * something.
 */
export const modelOf = (doc: Document, spec: DOMSpec): HTMLElement | null =>
  recall(models, spec, () => {
    const { attrs, children = [0], tag } = spec;
    const [child] = children;
    const inner = typeof child === 'object' ? modelOf(doc, child) : undefined;
    if (
      children.length !== 1 ||
      typeof child === 'string' ||
      inner === null ||
      tag.includes('-') ||
      Object.keys(attrs ?? {}).some((name) => LOADS.test(name))
    ) {
      return null;
    }
    const el = element(doc, tag, null);
    attributes(el, attrs);
    // Another spec can have the same one in it.
    if (inner) el.append(inner.cloneNode(true));
    return el;
  });
/** Copies a model. Gives the outer element, and the one that holds the content. */
export function copyOf(model: Written) {
  const el = model.cloneNode(true) as Written;
  el[WRITTEN] = model[WRITTEN];
  let hole: HTMLElement = el;
  while (hole.firstChild) hole = hole.firstChild as HTMLElement;
  return [el, hole] as const;
}
