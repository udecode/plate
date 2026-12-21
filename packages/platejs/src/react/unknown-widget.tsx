import React, { createElement, useContext, useLayoutEffect } from 'react';

import { isElementNode, isTextNode } from '../core';
import {
  ElementProvider,
  PortalContainerContext,
  resolveNodePath,
} from './plate-view-shared';
import type { WidgetComponentProps } from './widgets';

export function adaptUnknownWidget(
  unknownWidget: (props: any) => React.ReactNode,
  root: string | undefined
): React.ComponentType<WidgetComponentProps<any>> {
  return ({ contentDOM, editor, node, nodeKey }) => {
    const portal = useContext(PortalContainerContext);
    const path = resolveNodePath(editor, node, nodeKey, root) ?? [0];
    const parent =
      path.length > 1 ? editor.read.node(path.slice(0, -1), root) : null;
    const inline = Boolean(
      parent && isElementNode(parent) && parent.children.some(isTextNode)
    );
    useLayoutEffect(() => {
      const host =
        portal?.parentElement ??
        (contentDOM?.closest?.('[data-widget-key]') as HTMLElement | null) ??
        null;
      const prevContent = contentDOM?.style.display;
      const prevContentCe = contentDOM?.getAttribute('contenteditable');
      const prevHost = host?.style.display;
      const prevPortal = portal?.style.display;
      if (contentDOM) {
        contentDOM.style.display = 'none';
        contentDOM.setAttribute('contenteditable', 'false');
        contentDOM.setAttribute('aria-hidden', 'true');
      }
      if (host) {
        host.setAttribute('contenteditable', 'false');
        host.setAttribute('data-editor-void', 'true');
        if (inline) host.style.display = 'inline';
      }
      if (inline && portal) portal.style.display = 'inline';
      return () => {
        if (contentDOM) {
          contentDOM.removeAttribute('aria-hidden');
          if (prevContentCe === null || prevContentCe === undefined) {
            contentDOM.removeAttribute('contenteditable');
          } else {
            contentDOM.setAttribute('contenteditable', prevContentCe);
          }
          contentDOM.style.display = prevContent ?? '';
        }
        if (host) {
          host.removeAttribute('contenteditable');
          host.removeAttribute('data-editor-void');
          if (inline) host.style.display = prevHost ?? '';
        }
        if (inline && portal) portal.style.display = prevPortal ?? '';
      };
    }, [contentDOM, inline, portal]);
    const keyStr = String(nodeKey);
    return createElement(
      ElementProvider,
      { value: { element: node, nodeKey, path, root } },
      unknownWidget({
        attributes: {
          contentEditable: false,
          ...(inline && { 'data-editor-inline': true }),
          'data-editor-node': 'element',
          'data-editor-node-key': keyStr,
          'data-editor-void': 'true',
          'data-node-key': keyStr,
          'data-node-type': node.type,
          'data-unknown-element': node.type,
        },
        children: null,
        element: node,
        inline,
      })
    );
  };
}
