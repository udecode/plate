import type { DOMSlot } from '../contracts';

function insertIntoSlot(
  element: HTMLElement,
  before: ChildNode | null,
  node: Node,
  ref?: ChildNode | null
): void {
  const r = ref ?? (before?.parentNode === element ? before : null);
  if (node.parentNode === element && element.moveBefore) {
    element.moveBefore(node, r);
  } else if (r) r.before(node);
  else element.append(node);
}

export const createDOMSlot = (
  element: HTMLElement,
  before: ChildNode | null = null,
  after: ChildNode | null = null
): DOMSlot => ({
  after,
  before,
  element,
  getFirstChild() {
    const f =
      after?.parentNode === element ? after.nextSibling : element.firstChild;
    return f === before ? null : f;
  },
  insertChild(node, ref) {
    insertIntoSlot(element, before, node, ref);
  },
  removeChild(node) {
    if (node.parentNode === element && node !== after && node !== before) {
      node.remove();
    }
  },
});
