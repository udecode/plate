import { createContext, useContext } from 'react';

import type { Element, NodeKey, Path } from '../..';

export const ElementNodeKeyContext = createContext<NodeKey | null>(null);

export const ElementContext = createContext<{
  element: Element;
  nodeKey: NodeKey;
  path: Path;
} | null>(null);

/**
 * Get the current element.
 */

export const useElement = (): Element => {
  const context = useContext(ElementContext);

  if (!context) {
    throw new Error(
      'The `useElement` hook must be used inside `renderElement`.'
    );
  }

  return context.element;
};

/**
 * Get the current element, or return null if not inside `renderElement`.
 */
export const useOptionalElement = (): Element | null =>
  useContext(ElementContext)?.element ?? null;
