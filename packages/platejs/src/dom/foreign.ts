import type { NodeKey } from '../core/types';
import { getActiveElement } from './active';

/** Elements that take their own input, such as a field or a code editor inside a block, or a menu that belongs to one. */
export function createForeignSurfaces(doc: Document) {
  const surfaces = new Map<EventTarget, NodeKey>();
  return {
    register(element: Element, owner: NodeKey) {
      surfaces.set(element, owner);
      return () => {
        surfaces.delete(element);
      };
    },
    owns: (path: readonly EventTarget[]) =>
      path.some(
        (target) =>
          surfaces.has(target) ||
          !!(target as Partial<Element>).hasAttribute?.('data-foreign-surface')
      ),
    /** Blocks whose surface has the focus, here or in a popover elsewhere. */
    *active(this: void) {
      const focused = getActiveElement(doc);
      if (!focused) return;
      for (const [element, owner] of surfaces) {
        if ((element as Element).contains(focused)) yield owner;
      }
    },
  };
}
