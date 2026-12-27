import assert from 'node:assert/strict';

import React, { createElement } from 'react';
import { createRoot } from 'react-dom/client';

import {
  type ElementNode,
  nodeSchema,
} from '../../../packages/platejs/src/core';
import { Plate } from '../../../packages/platejs/src/react/plate';
import { PlateView } from '../../../packages/platejs/src/react/plate-view';
import { nodeView } from '../../../packages/platejs/src/react/plate-view-nodes';
import {
  createEditor,
  definePlugin,
  nodesInsert,
  nodesSet,
  ParagraphPlugin,
} from '../../../packages/platejs/src/subpaths/root';
import { act, cleanupRoot, makeContainer, strProp } from './helpers';

// F-06: onSyncHoles slow-path holeStore notification for updated widget holes.
export function checkF06(): string {
  const slowMetrics = { renders: 0 };
  const BadgeWidget = ({
    attributes,
    children,
    element,
  }: {
    readonly attributes: Readonly<Record<string, unknown>>;
    readonly children: React.ReactNode;
    readonly element: ElementNode;
  }) => {
    slowMetrics.renders += 1;
    return createElement(
      'div',
      {
        ...attributes,
        'data-badge-tag': strProp(element.tag),
        'data-badge-widget': 'true',
      },
      children
    );
  };

  const badgeExt = nodeView({
    component: BadgeWidget,
    hydrate: 'eager',
    spec: (n) => ({
      attrs: { 'data-badge-spec': strProp(n.tag) },
      tag: 'div',
    }),
    type: 'badge',
  });

  const BadgePlugin = definePlugin({
    build: () => [nodeSchema({ type: 'badge' }, 'badge')],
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
    plugins: [ParagraphPlugin, BadgePlugin, badgeExt],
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

    // Structural insertion + prop mutation in the same commit forces onSyncHoles slow path
    // (dirtyStruct=true + changed key) and must notify existing PortalSlot via holeStore[1](k).
    act(() => {
      slowEditor.tx((tx) => {
        nodesSet(tx, { tag: 't2' }, { at: [0] });
        nodesInsert(
          tx,
          [{ children: [{ text: 'added' }], type: 'paragraph' }],
          { at: [1] }
        );
      });
    });
    const badgeAfter = slowContainer.querySelector<HTMLElement>(
      '[data-badge-widget="true"]'
    );
    assert.ok(badgeAfter);
    assert.equal(
      badgeAfter.getAttribute('data-badge-tag'),
      't2',
      'onSyncHoles slow path must notify holeStore listeners for updated widget holes'
    );
    assert.ok(
      slowMetrics.renders >= 2,
      'updated widget must re-render on slow path'
    );
  } finally {
    cleanupRoot(slowRoot, slowContainer);
  }

  return 'onSyncHoles slow-path notified holeStore listeners';
}
