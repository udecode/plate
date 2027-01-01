import { type ComponentType, createElement, type ReactNode } from 'react';

import { drawNode, toHTML } from '../core/draw';
import type { Editor } from '../core/editor';
import { componentFacet, nodeWrapperFacet } from '../core/facets';
import { span } from '../core/read';
import { isElementNode, type NodeJSON, type NodeKey } from '../core/types';
import { NodeContext, type NodeScope } from './context';
import type { NodeViewProps } from './plate-view';
import { wrapped } from './wrappers';

const contentOf = ({ doc }: Editor, root?: string) =>
  doc.slice(span(0, doc.size(root), root)).value.children;
/** The content of a root as HTML, so that a page from a server shows it before its scripts run. */
export const markupOf = (editor: Editor, root?: string): string =>
  toHTML(editor, contentOf(editor, root));

/**
 * The host of a view with its content as React nodes, which HTML has no place for. Nothing where a page is, or without
 * anything that draws them.
 */
export function drawnOf(
  editor: Editor,
  root: string | undefined,
  props: Readonly<Record<string, unknown>>
): ReactNode {
  const components = editor.plugins.getFacet(componentFacet);
  const wrappers = editor.plugins.getFacet(nodeWrapperFacet);
  if (
    typeof document !== 'undefined' ||
    !(components.size || wrappers.length)
  ) {
    return undefined;
  }
  const draw = (nodes: readonly NodeJSON[], path: string): ReactNode[] =>
    nodes.map((node, i) => {
      if (!isElementNode(node)) return node.text;
      const { id, type } = node;
      const key = typeof id === 'string' && id ? id : `${path}.${i + 1}`;
      const nodeKey = key as NodeKey;
      const children = draw(node.children, key);
      const scope: NodeScope = {
        content: null,
        key: nodeKey,
        slices: new Set(),
      };
      const Component = components.get(type) as
        | ComponentType<NodeViewProps>
        | undefined;
      const body = Component
        ? createElement(
            NodeContext,
            { key, value: scope },
            createElement(
              Component,
              { editor, element: node, nodeKey } as unknown as NodeViewProps,
              children
            )
          )
        : createElement(
            drawNode(editor, node).tag,
            { key },
            editor.state.schema.nodes[type]?.void ? undefined : children
          );
      return wrapped(wrappers, editor, node, nodeKey, body);
    });
  return createElement(
    'div',
    props,
    draw(contentOf(editor, root), root ?? 'main')
  );
}
