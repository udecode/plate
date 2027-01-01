// Draws some rows of a document into an element that nobody sees, the way a view does, so that they can be read.
import type { EditorState, NodeKey, Point, Span } from '../../model';
import type { Decoration, ViewHooks } from '../../view/types';
import { Renderer } from './render';
import { Viewport } from './viewport';

/** It hears no events and follows no edits. What a framework draws in a portal is missing. */
export function sketch(
  host: HTMLElement,
  root: string | undefined,
  spec: ViewHooks['spec'],
  state: EditorState
) {
  const owners = new WeakMap<Node, NodeKey>();
  const renderer = new Renderer(
    host,
    {
      spec,
      portal({ host: el, key }) {
        if (typeof key === 'string') owners.set(el, key);
        return null;
      },
      decorations: () => [],
      intent: () => false,
      readOnly: () => true,
      foreign: { register: () => () => {}, owns: () => false },
    },
    new Viewport(host, root),
    state.doc
  );
  return {
    draw(
      now: EditorState,
      spans: readonly Span[],
      looks: readonly Decoration[]
    ) {
      renderer.draw(now, spans, looks, true);
      return renderer.viewport.rows;
    },
    toDOM: (at: Point) => renderer.toDOM(at),
    elementOf: (key: NodeKey) =>
      renderer.rows.get(key)?.host ??
      renderer.slots.get(key)?.slot.host ??
      null,
    /** The innermost element of the document around something in it, with its key. */
    closest: (
      target: EventTarget | null
    ): readonly [NodeKey, HTMLElement] | null => {
      let el = target as HTMLElement | null;
      for (; el && el !== host; el = el.parentElement) {
        const key = owners.get(el);
        if (key) return [key, el];
      }
      return null;
    },
    clear() {
      renderer.destroy();
      host.replaceChildren();
    },
  };
}
export type Sketch = ReturnType<typeof sketch>;
export type SketchSpec = ViewHooks['spec'];
