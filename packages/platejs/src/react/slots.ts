import { createSignal } from '../core/signal';
import type { EditorState, NodeJSON } from '../core/types';
import type { NodeView } from '../kernel/view/types';

/** A place that the view opened for a component. */
export interface Slot {
  readonly id: string;
  readonly view: NodeView;
  /** The element as it is now. Null for a widget. */
  readonly read: () => NodeJSON | null;
  readonly subscribe: (listener: () => void) => () => void;
}

/** The open slots of one view, as a store for React. */
export function createSlots() {
  const open = new Set<Slot>();
  const { tell, subscribe } = createSignal();
  /** Undefined from the first change until someone reads it. */
  let list: readonly Slot[] | undefined;
  let isTold = true;
  let count = 0;
  const change = () => {
    list = undefined;
    isTold = false;
  };
  return {
    read: () => (list ??= [...open]),
    subscribe: (listener: () => void) => {
      // An <Activity> that shows again mounts the view before React listens to it.
      if (!list) listener();
      return subscribe(listener);
    },
    /** Tells React of the slots that a draw opened and closed. One draw can open a hundred. */
    publish: () => {
      if (isTold) return;
      isTold = true;
      tell();
    },
    open(view: NodeView, initial: NodeJSON | null) {
      let node = initial;
      const watchers = createSignal();
      count += 1;
      const slot: Slot = {
        id: `${count}`,
        view,
        read: () => node,
        subscribe: watchers.subscribe,
      };
      open.add(slot);
      change();
      return {
        update({ doc }: EditorState) {
          const next =
            typeof view.key === 'string' && doc.node(view.key)?.value;
          if (!next || next === node) return;
          if (next.type !== node?.type) change();
          node = next;
          watchers.tell();
        },
        destroy() {
          open.delete(slot);
          change();
        },
      };
    },
  };
}
