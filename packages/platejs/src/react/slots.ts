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
  let list: readonly Slot[] | undefined;
  let count = 0;
  const publish = () => {
    list = undefined;
    tell();
  };
  return {
    read: () => (list ??= [...open]),
    subscribe: (listener: () => void) => {
      // An <Activity> that shows again mounts the view before React listens to it.
      listener();
      return subscribe(listener);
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
      publish();
      return {
        update({ doc }: EditorState) {
          const next =
            typeof view.key === 'string' && doc.node(view.key)?.value;
          if (!next || next === node) return;
          const prevType = node && 'type' in node ? node.type : undefined;
          const nextType = 'type' in next ? next.type : undefined;
          node = next;
          if (prevType !== nextType) publish();
          watchers.tell();
        },
        destroy() {
          open.delete(slot);
          publish();
        },
      };
    },
  };
}
