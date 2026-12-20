import React, {
  createElement,
  Fragment,
  useContext,
  useLayoutEffect,
} from 'react';

import {
  type ElementNode,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
} from '../core';
import {
  PortalContainerContext,
  resolveNodePath,
  setElementDisplay,
  syncAttrs,
  clearAttrs,
} from './plate-view-shared';
import { wrapElementContext, resolveWidgetHostEl } from './widget-host';
import type { WidgetComponentProps } from './widgets';

function unknownWidgetBody(
  unknownWidget: (props: any) => React.ReactNode,
  node: ElementNode,
  nodeKey: NodeKey,
  path: Path,
  root: string | undefined,
  inline: boolean
): React.ReactElement {
  return wrapElementContext(
    node,
    nodeKey,
    path,
    root,
    createElement(
      Fragment,
      null,
      unknownWidget({
        attributes: {
          contentEditable: false,
          ...(inline ? { 'data-editor-inline': true } : {}),
          'data-editor-node': 'element',
          'data-editor-node-key': String(nodeKey),
          'data-editor-void': 'true',
          'data-node-key': String(nodeKey),
          'data-node-type': node.type,
          'data-unknown-element': node.type,
        },
        children: null,
        element: node,
        inline,
      })
    )
  );
}

export function adaptUnknownWidget(
  unknownWidget: (props: any) => React.ReactNode,
  root: string | undefined
): React.ComponentType<WidgetComponentProps<any>> {
  return ({ contentDOM, editor, node, nodeKey }) => {
    const portalContainer = useContext(PortalContainerContext);
    const path = resolveNodePath(editor, node, nodeKey, root) ?? [0];
    const parent =
      path.length > 1 ? editor.read.node(path.slice(0, -1), root) : null;
    const inline = Boolean(
      parent && isElementNode(parent) && parent.children.some(isTextNode)
    );
    useLayoutEffect(() => {
      const host = resolveWidgetHostEl(portalContainer, contentDOM);
      const oldContent = contentDOM?.style.display ?? '';
      const oldHost = host?.style.display ?? '';
      const oldPortal = portalContainer?.style.display ?? '';
      if (contentDOM) {
        setElementDisplay(contentDOM, 'none');
        syncAttrs(contentDOM, [
          ['contenteditable', 'false'],
          ['aria-hidden', 'true'],
        ]);
      }
      if (host) {
        syncAttrs(host, [
          ['contenteditable', 'false'],
          ['data-editor-void', 'true'],
        ]);
        if (inline) setElementDisplay(host, 'inline');
      }
      if (inline && portalContainer) {
        setElementDisplay(portalContainer, 'inline');
      }
      return () => {
        if (contentDOM) {
          setElementDisplay(contentDOM, oldContent);
          contentDOM.removeAttribute('aria-hidden');
        }
        if (host) {
          clearAttrs(host, ['contenteditable', 'data-editor-void']);
          if (inline) setElementDisplay(host, oldHost);
        }
        if (inline && portalContainer) {
          setElementDisplay(portalContainer, oldPortal);
        }
      };
    }, [contentDOM, inline, portalContainer]);
    return unknownWidgetBody(unknownWidget, node, nodeKey, path, root, inline);
  };
}
