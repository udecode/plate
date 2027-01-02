// What plugins draw around the component of an element. The view and the page of a server both use it.
import type { ReactNode } from 'react';

import type { Editor } from '../core/editor';
import type { NodeWrapperEntry } from '../core/facets';
import {
  type ElementNode,
  isElementNode,
  type NodeJSON,
  type NodeKey,
} from '../core/types';

/** What draws around an element, the innermost first. */
export const wrappersOf = (
  wrappers: readonly NodeWrapperEntry[],
  editor: Editor,
  element: NodeJSON | null | undefined,
  nodeKey: NodeKey
) =>
  element && isElementNode(element)
    ? wrappers.flatMap(({ targets, wrap }) =>
        !targets || targets.includes(element.type)
          ? (wrap({ editor, element, nodeKey }) ?? [])
          : []
      )
    : [];
export const wrapped = (
  wrappers: readonly NodeWrapperEntry[],
  editor: Editor,
  element: ElementNode,
  nodeKey: NodeKey,
  body: ReactNode
) =>
  wrappersOf(wrappers, editor, element, nodeKey).reduce(
    (children, Wrapper) =>
      Wrapper({ children, editor, element, nodeKey }) as ReactNode,
    body
  );
