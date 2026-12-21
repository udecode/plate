import { type Editor, type Point, isTextNode, pathEquals } from '../../core';
import { modifyDOMSelection } from '../selection-writes';

/** RTL visual edges belong to the browser. Logical lines end at a soft break or block boundary. */
export function lineEdge(
  editor: Editor,
  dom: Selection | null,
  active: Point,
  block: HTMLElement | null,
  extend: boolean,
  forward: boolean,
  adjacent: (point: Point, forward: boolean) => Point | null,
  blockPath: (path: Point['path']) => Point['path'],
  root?: string
): Point | null {
  const focus = dom?.focusNode;
  if (
    block &&
    dom &&
    focus &&
    block.contains(focus) &&
    (/[\u0590-\u08FF\uFB1D-\uFDFD\uFE70-\uFEFC]/u.test(
      block.textContent ?? ''
    ) ||
      block.ownerDocument.defaultView?.getComputedStyle(
        focus.parentElement ?? block
      ).direction === 'rtl') &&
    modifyDOMSelection(
      dom,
      extend ? 'extend' : 'move',
      forward ? 'forward' : 'backward',
      'lineboundary'
    )
  ) {
    return null;
  }
  let p = active;
  const path = blockPath(active.path);
  for (;;) {
    const leaf = editor.read.node(p.path, root);
    if (!isTextNode(leaf)) return p;
    const edge = forward
      ? leaf.text.indexOf('\n', p.offset)
      : leaf.text.slice(0, p.offset).lastIndexOf('\n');
    if (edge >= 0) return { path: p.path, offset: forward ? edge : edge + 1 };
    const next = adjacent(p, forward);
    if (!next || !pathEquals(blockPath(next.path), path)) {
      return { path: p.path, offset: forward ? leaf.text.length : 0 };
    }
    p = next;
  }
}
