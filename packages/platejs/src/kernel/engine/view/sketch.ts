// Draws some rows of a document into an element that nobody sees, the way a view does, so that they can be read.
import type { DOMPart, EditorState, NodeKey, Point, Span } from '../../model';
import type { ViewHooks } from '../../view/types';
import { required } from './edit';
import { Renderer } from './render';
import { blockAt, shownBy } from './rows';
import { Viewport } from './viewport';

const NONE: readonly DOMPart[] = [];

/** It hears no events and follows no edits. What a framework draws in a portal is missing. */
export function sketch(
  host: HTMLElement,
  root: string | undefined,
  spec: ViewHooks['spec'],
  state: EditorState
) {
  let current: ReadonlyMap<NodeKey, readonly DOMPart[]> | undefined;
  const viewport = new Viewport(host, root);
  const renderer = new Renderer(
    host,
    {
      spec,
      drawn: new Set(),
      portal: () => null,
      parts: (_node, key) => current?.get(key) ?? NONE,
      beforeInput() {},
      intent: () => false,
      readOnly: () => true,
      foreign: { register: () => () => {}, owns: () => false },
    },
    viewport,
    state.doc
  );
  return {
    draw(
      now: EditorState,
      spans: readonly Span[],
      looks?: ReadonlyMap<NodeKey, readonly DOMPart[]>
    ) {
      current = looks;
      renderer.draw(now, spans, true);
      // A view without a policy counts them from the first one on the page, and here the document can start earlier.
      for (const row of viewport.rows) {
        row.index = required(
          blockAt(now.doc, required(now.doc.node(row.key)).at)
        );
      }
      return viewport.rows;
    },
    toDOM: (at: Point) => renderer.toDOM(at),
    elementOf: (key: NodeKey) => renderer.elementOf(key),
    /** The innermost element of the document around something in it, with its key. */
    closest: (
      target: EventTarget | null
    ): readonly [NodeKey, HTMLElement] | null => {
      const el = renderer.closest(target as Node | null);
      const shown = el && shownBy(el);
      return shown ? [shown.key, el as HTMLElement] : null;
    },
    clear() {
      renderer.destroy();
      host.replaceChildren();
    },
  };
}
export type Sketch = ReturnType<typeof sketch>;
