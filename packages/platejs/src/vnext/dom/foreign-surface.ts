import type { ForeignSurfaceEntry, ForeignSurfaceRegistry } from './types';

/**
 * Lane 3: ForeignSurfaceRegistry preserving distinct external-text (CodeMirror),
 * nested-editor, and foreign-widget (Math, Board, Ink) isolation protocols.
 */
export function createForeignSurfaceRegistry(): ForeignSurfaceRegistry {
  const registered = new Set<ForeignSurfaceEntry>();

  return {
    contains: (target) => {
      if (!target || typeof target !== 'object') return null;
      const node = target as Node;
      for (const entry of registered) {
        if (entry.element === node || entry.element.contains(node)) {
          return entry;
        }
      }
      return null;
    },
    entries: () => [...registered],
    register: (entry) => {
      entry.element.setAttribute('data-foreign-surface', entry.kind);
      registered.add(entry);
      return () => {
        registered.delete(entry);
      };
    },
  };
}
