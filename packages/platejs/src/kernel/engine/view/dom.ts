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
        (c.next as Element).matches(
          '[aria-hidden="true"][contenteditable="false"]'
        )))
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
function settle(c: Cursor) {
  if (c.next && c.next.parentNode !== c.parent) {
    advance(c, c.last ? c.last.nextSibling : c.parent.firstChild);
  }
}
export function put(c: Cursor, node: Node) {
  c.own?.add(node);
  settle(c);
  if (c.next !== node) {
    const focused = (c.parent.getRootNode() as Document).activeElement;
    const parent = c.parent as {
      moveBefore?(node: Node, next: Node | null): void;
    };
    const isInside = node.parentNode === c.parent;
    // A plain move reloads the iframes in a node and blurs it.
    if (isInside && parent.moveBefore) parent.moveBefore(node, c.next);
    else if (isInside && node.contains(focused ?? null)) {
      // Here the nodes before the focused node move instead.
      while (c.next && c.next !== node) {
        const before = c.next;
        advance(c, before.nextSibling);
        (node as ChildNode).after(before);
      }
    } else c.parent.insertBefore(node, c.next);
  }
  c.last = node;
  advance(c, node.nextSibling);
}
export function finish(c: Cursor) {
  settle(c);
  while (c.next && c.next !== c.stop) {
    const n = c.next;
    advance(c, n.nextSibling);
    n.remove();
  }
}

const written = new WeakMap<HTMLElement, NonNullable<DOMSpec['attrs']>>();
export function attributes(el: HTMLElement, attrs: DOMSpec['attrs'] = {}) {
  const last = written.get(el);
  for (const name of last ? Object.keys(last) : el.getAttributeNames()) {
    if (!Object.hasOwn(attrs, name)) el.removeAttribute(name);
  }
  written.set(el, attrs);
  for (const [name, value] of Object.entries(attrs)) {
    if (
      !/^[a-z_:][\w:.-]*$/i.test(name) ||
      /^(on|srcdoc|contenteditable|is$)/i.test(name) ||
      typeof value !== 'string' ||
      (/^(href|src|xlink:href|action|formaction|poster)$/i.test(name) &&
        /^(javascript|vbscript|data):/i.test(value.replace(/\s/g, '')) &&
        !(
          name === 'src' &&
          el.localName === 'img' &&
          /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp);base64,[a-z0-9+/]+=*$/i.test(
            value
          )
        ))
    ) {
      throw new TypeError('Invalid DOM attribute');
    }
    // A press can hold `draggable`, and page code can add to the other two.
    if (/^(class|style|draggable)$/.test(name) && last?.[name] === value) {
      continue;
    }
    if (el.getAttribute(name) !== value) el.setAttribute(name, value);
  }
}
/** The element that stands there already when it has the right tag, or a new one. */
export function element(
  doc: Document,
  tag: string,
  prior: Node | null | undefined
) {
  if (
    !/^[a-z][a-z0-9-]*$/.test(tag) ||
    /^(script|style|iframe|object|embed|link|base|meta|template|svg|math|noscript)$/.test(
      tag
    )
  ) {
    throw new TypeError('Invalid DOM tag');
  }
  return prior?.nodeType === 1 && (prior as Element).localName === tag
    ? (prior as HTMLElement)
    : doc.createElement(tag);
}
