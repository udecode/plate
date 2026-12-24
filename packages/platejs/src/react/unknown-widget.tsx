import React, { createElement, useContext, useLayoutEffect } from 'react';

import { isElementNode, isTextNode, nodeGet } from '../core';
import {
  ElementProvider,
  PortalContainerContext,
  resolveNodePath,
  syncAttr,
  syncAttrs,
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
      path.length > 1 ? nodeGet(editor, path.slice(0, -1), root) : null;
    const inline = Boolean(
      parent && isElementNode(parent) && parent.children.some(isTextNode)
    );
    useLayoutEffect(() => {
      const host =
        portal?.parentElement ??
        (contentDOM?.closest?.('[data-widget-key]') as HTMLElement | null) ??
        null;
      const prevContent = contentDOM?.style.display;
      const prevContentCe = contentDOM?.getAttribute('contenteditable') ?? null;
      const prevHost = host?.style.display;
      const prevPortal = portal?.style.display;
      if (contentDOM) {
        contentDOM.style.display = 'none';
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
        if (inline) host.style.display = 'inline';
      }
      if (inline && portal) portal.style.display = 'inline';
      return () => {
        if (contentDOM) {
          syncAttrs(contentDOM, [
            ['aria-hidden', null],
            ['contenteditable', prevContentCe],
          ]);
          contentDOM.style.display = prevContent ?? '';
        }
        if (host) {
          syncAttr(host, 'contenteditable', null);
          syncAttr(host, 'data-editor-void', null);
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
