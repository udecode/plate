// Writes elements in place: a walk over the children of an element that keeps every node that is already right.
import type { DOMSpec } from '../../model';

export type Cursor = {
  parent: HTMLElement;
  next: ChildNode | null;
  last: Node | null;
  /** The nodes that the view drew, where a component adds nodes of its own. */
  own: WeakSet<Node> | undefined;
  /** The first node after the part being drawn. */
  stop?: Node | undefined;
};
export function advance(c: Cursor, next: ChildNode | null) {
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
export function cursor(parent: HTMLElement, own?: WeakSet<Node>): Cursor {
  const c: Cursor = { parent, next: null, last: null, own };
  advance(c, parent.firstChild);
  return c;
}
/** A nested draw can take the next node away, so the cursor finds its place again. */
export function settle(c: Cursor) {
  if (c.next && c.next.parentNode !== c.parent) {
    advance(c, c.last ? c.last.nextSibling : c.parent.firstChild);
  }
}
export function put(c: Cursor, node: Node) {
  c.own?.add(node);
  settle(c);
  c.last = node;
  if (c.next !== node) {
    const { parent } = c;
    const host = parent as HTMLElement & {
      moveBefore?(node: Node, next: Node | null): void;
    };
    // A plain move reloads the iframes in a node and blurs it.
    if (host.moveBefore && node.isConnected && parent.isConnected) {
      host.moveBefore(node, c.next);
    } else {
      // A node from nowhere holds no focus, and to find the active element the page reads its styles.
      const active =
        node.parentNode &&
        ((parent.getRootNode() as Document)
          .activeElement as HTMLElement | null);
      const isFocused = !!active && node.contains(active);
      if (isFocused && node.parentNode === parent) {
        // Here the nodes before the focused node move instead.
        while (c.next && c.next !== node) {
          const before = c.next;
          advance(c, before.nextSibling);
          (node as ChildNode).after(before);
        }
      } else {
        if (c.next) c.next.before(node);
        else parent.append(node);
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
const written = new WeakMap<HTMLElement, NonNullable<DOMSpec['attrs']>>();
/** The element that `element` made last, while nothing wrote its attributes. */
let made: HTMLElement | undefined;
export function attributes(el: HTMLElement, attrs: DOMSpec['attrs'] = {}) {
  const isNew = el === made;
  const last = isNew ? {} : written.get(el);
  made = undefined;
  for (const name of last ? Object.keys(last) : el.getAttributeNames()) {
    if (!Object.hasOwn(attrs, name)) el.removeAttribute(name);
  }
  written.set(el, attrs);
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
      isNew ||
      (!(/^(class|style|draggable)$/.test(name) && last?.[name] === value) &&
        el.getAttribute(name) !== value)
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
    : (made = doc.createElement(tag));
}
