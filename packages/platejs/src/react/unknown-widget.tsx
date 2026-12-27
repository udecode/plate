import type React from 'react';
import { createElement, useContext, useLayoutEffect } from 'react';

import { isElementNode, isTextNode, nodeGet } from '../core';
import {
  ElementProvider,
  PortalContainerContext,
  resolveNodePath,
  syncAttrs,
} from './plate-view-shared';
import type { WidgetComponentProps } from './widgets';

export function adaptUnknownWidget(
  unknownWidget: (props: any) => React.ReactNode,
  root: string | undefined
): React.ComponentType<WidgetComponentProps<any>> {
  return function AdaptedUnknownWidget({ contentDOM, editor, node, nodeKey }) {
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
        contentDOM?.closest<HTMLElement>('[data-widget-key]') ??
        null;
      const saved: Array<() => void> = [];
      const set = (
        el: HTMLElement | null,
        disp: string | null,
        attrs?: ReadonlyArray<readonly [string, string | null]>
      ) => {
        if (!el) return;
        const prevD = disp !== null ? el.style.display : null;
        if (disp !== null) el.style.display = disp;
        const prevA = attrs?.map(([k]) => [k, el.getAttribute(k)] as const);
        if (attrs) syncAttrs(el, attrs);
        saved.push(() => {
          if (prevD !== null) el.style.display = prevD;
          if (prevA) syncAttrs(el, prevA);
        });
      };
      set(contentDOM, 'none', [
        ['contenteditable', 'false'],
        ['aria-hidden', 'true'],
      ]);
      set(host, inline ? 'inline' : null, [
        ['contenteditable', 'false'],
        ['data-editor-void', 'true'],
      ]);
      if (inline) set(portal, 'inline');
      return () => saved.forEach((fn) => fn());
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
        editor,
        element: node,
        inline,
      })
    );
  };
}
