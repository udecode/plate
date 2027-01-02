import type { NodeKey } from '../core/types';
import { getActiveElement } from './active';

/** Elements that take their own input, such as a field or a code editor inside a block, or a menu that belongs to one. */
export function createForeignSurfaces(host: HTMLElement) {
  const surfaces = new Map<EventTarget, NodeKey>();
  return {
    register(element: Element, owner: NodeKey) {
      surfaces.set(element, owner);
      return () => {
        surfaces.delete(element);
      };
    },
    /** A surface around the host belongs to the view that it stands in, and takes nothing from this one. */
    owns(path: readonly EventTarget[]) {
      const end = path.indexOf(host);
      return path.some(
        (target, i) =>
          surfaces.has(target) ||
          ((end === -1 || i < end) &&
            !!(target as Partial<Element>).hasAttribute?.(
              'data-foreign-surface'
            ))
      );
    },
    /** Blocks whose surface has the focus, here or in a popover elsewhere. */
    *active(this: void) {
      const focused = getActiveElement(host.ownerDocument);
      if (!focused) return;
      for (const [element, owner] of surfaces) {
        if ((element as Element).contains(focused)) yield owner;
      }
    },
  };
}
