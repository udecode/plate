import assert from 'node:assert/strict';

import React, { createElement } from 'react';
import { createRoot } from 'react-dom/client';

import {
  domElementSpecFacet,
  draw,
  type NodeKey,
  nodeSchema,
  provide,
  replace,
  setProps,
  span,
} from '../../../packages/platejs/src/core';
import { Plate } from '../../../packages/platejs/src/react/context';
import {
  type EditorElementProps,
  nodeView,
} from '../../../packages/platejs/src/react/elements';
import { PlateView } from '../../../packages/platejs/src/react/plate-view';
import {
  createEditor,
  definePlugin,
  ParagraphPlugin,
} from '../../../packages/platejs/src/subpaths/root';
import { act, cleanupRoot, makeContainer, mustPoint, strProp } from './helpers';

// F-06: Portal slot store notification on combined prop mutation + structural insert.
export function checkF06(): string {
  const slowMetrics = { renders: 0 };
  const BadgeWidget = ({ children, element }: EditorElementProps) => {
    slowMetrics.renders += 1;
    return createElement(
      'div',
      {
        'data-badge-tag': strProp(element.tag),
        'data-badge-widget': 'true',
      },
      children
    );
  };

  const BadgePlugin = definePlugin({
    build: () => [
      ...nodeSchema(
        {
          properties: { tag: { kind: 'string' } },
          type: 'badge',
        },
        'badge'
      ),
      provide(domElementSpecFacet, {
        renderer: (n) =>
          draw({
            attrs: { 'data-badge-spec': strProp(n.tag) },
            tag: 'div',
          }),
        type: 'badge',
      }),
      nodeView({ component: BadgeWidget, type: 'badge' }),
    ],
    key: 'badge',
  });
  const slowEditor = createEditor({
    initialValue: [
      {
        children: [{ text: 'first' }],
        tag: 't1',
        type: 'badge',
      },
    ],
    plugins: [ParagraphPlugin, BadgePlugin],
  });

  const slowContainer = makeContainer();
  const slowRoot = createRoot(slowContainer);
  try {
    act(() => {
      slowRoot.render(
        createElement(Plate, { editor: slowEditor }, createElement(PlateView))
      );
    });
    const badgeEl = slowContainer.querySelector<HTMLElement>(
      '[data-badge-widget="true"]'
    );
    assert.ok(badgeEl);
    assert.equal(badgeEl.getAttribute('data-badge-tag'), 't1');

    // Structural insertion + prop mutation in the same commit must notify
    // existing PortalView slot subscriber so the widget re-renders with tag="t2".
    act(() => {
      slowEditor.update((tx) => {
        const at0 = mustPoint(tx.state.doc, [0], 0);
        let badgeKey: NodeKey | null = null;
        for (const [k, at] of tx.state.doc.nodes(span(at0.pos, at0.pos + 1))) {
          if (at.pos === at0.pos) {
            badgeKey = k;
            break;
          }
        }
        assert.ok(badgeKey);
        setProps(tx, badgeKey, { tag: 't2' });
        const end = tx.state.doc.size();
        replace(tx, end, end, undefined, [
          { children: [{ text: 'added' }], type: 'paragraph' },
        ]);
      });
    });
    const badgeAfter = slowContainer.querySelector<HTMLElement>(
      '[data-badge-widget="true"]'
    );
    assert.ok(badgeAfter);
    assert.equal(
      badgeAfter.getAttribute('data-badge-tag'),
      't2',
      'combined structural + prop commit must notify portal slot listener'
    );
    assert.ok(
      slowMetrics.renders >= 2,
      'updated widget must re-render on combined structural + prop commit'
    );
  } finally {
    cleanupRoot(slowRoot, slowContainer);
  }
  slowEditor.destroy();

  return 'portal slot store notified listeners on combined prop + structural commit';
}
