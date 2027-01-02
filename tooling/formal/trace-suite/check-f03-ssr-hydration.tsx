import assert from 'node:assert/strict';

import React, { createElement, StrictMode } from 'react';
import { createRoot, hydrateRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';

import {
  domElementSpecFacet,
  draw,
  nodeSchema,
  provide,
  replace,
  setProps,
  span,
} from '../../../packages/platejs/src/core';
import { mountsOf } from '../../../packages/platejs/src/dom/mount';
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

// F-03: StrictMode SSR hydration via PlateView + nodeView portals without
// hydration mismatch errors or dropped post-hydration store subscriptions.
export function checkF03(): string {
  const CardWidget = ({ children, element }: EditorElementProps) =>
    createElement(
      'div',
      {
        'data-card-label': strProp(element.label),
        'data-card-widget': 'true',
      },
      children
    );

  const CardPlugin = definePlugin({
    build: () => [
      ...nodeSchema(
        {
          properties: { label: { kind: 'string' } },
          type: 'card',
        },
        'card'
      ),
      provide(domElementSpecFacet, {
        renderer: (node) =>
          draw({
            attrs: { 'data-card-spec': strProp(node.label) },
            tag: 'div',
          }),
        type: 'card',
      }),
      nodeView({ component: CardWidget, type: 'card' }),
    ],
    key: 'card',
  });

  const makeCardEditor = () =>
    createEditor({
      initialValue: [
        { children: [{ text: 'intro' }], type: 'paragraph' },
        {
          children: [{ text: 'card-body' }],
          label: 'v1',
          type: 'card',
        },
      ],
      plugins: [ParagraphPlugin, CardPlugin],
    });

  // 1. Real SSR via renderToString
  const ssrEditor = makeCardEditor();
  const ssrHtml = renderToString(
    createElement(
      Plate,
      { editor: ssrEditor },
      createElement(PlateView, { 'data-formal-editable': 'true' })
    )
  );
  assert.ok(
    ssrHtml.includes('data-formal-editable="true"'),
    'SSR must render PlateView container'
  );
  assert.ok(ssrHtml.includes('intro'), 'SSR must render paragraph text');
  assert.ok(ssrHtml.includes('card-body'), 'SSR must render card content');
  assert.ok(
    ssrHtml.includes('data-card-spec="v1"'),
    'SSR must render domElementSpecFacet attrs'
  );
  ssrEditor.destroy();

  // 2. Real StrictMode hydrateRoot on SSR markup
  const container = makeContainer();
  container.innerHTML = ssrHtml;

  const clientEditor = makeCardEditor();
  const hydrationErrors: unknown[] = [];
  let root: Root | null = null;
  try {
    act(() => {
      root = hydrateRoot(
        container,
        createElement(
          StrictMode,
          null,
          createElement(
            Plate,
            { editor: clientEditor },
            createElement(PlateView, { 'data-formal-editable': 'true' })
          )
        ),
        {
          onRecoverableError: (err) => hydrationErrors.push(err),
        }
      );
    });
    assert.equal(
      hydrationErrors.length,
      0,
      `StrictMode SSR hydration produced recoverable errors: ${hydrationErrors.map(String).join('; ')}`
    );

    const editable = container.querySelector<HTMLElement>(
      '[data-formal-editable="true"]'
    );
    assert.ok(
      editable,
      'editable must remain mounted after StrictMode hydration'
    );
    assert.equal(
      mountsOf(clientEditor).size,
      1,
      'StrictMode hydration must leave exactly 1 mounted view'
    );
    const widgetEl = editable.querySelector<HTMLElement>(
      '[data-card-widget="true"]'
    );
    assert.ok(
      widgetEl,
      'nodeView portal must be mounted after StrictMode hydration'
    );
    assert.equal(widgetEl.getAttribute('data-card-label'), 'v1');
    assert.ok(
      widgetEl.textContent?.includes('card-body'),
      'portal must keep card-body inside adopted contentDOM'
    );

    // Verify subscriptions remain alive after StrictMode hydration
    act(() => {
      clientEditor.update((tx) => {
        const cardAt = mustPoint(tx.state.doc, [1], 0);
        let cardKey:
          | (typeof tx.state.doc extends { node: (k: infer K) => unknown }
              ? K
              : never)
          | null = null;
        for (const [k, at] of tx.state.doc.nodes(
          span(cardAt.pos, cardAt.pos + 1)
        )) {
          if (at.pos === cardAt.pos) {
            cardKey = k;
            break;
          }
        }
        assert.ok(cardKey);
        setProps(tx, cardKey, { label: 'v2' });
        const textEnd = mustPoint(tx.state.doc, [1, 0], 9);
        replace(tx, textEnd.pos, textEnd.pos, undefined, [
          { text: '-updated' },
        ]);
      });
    });
    const widgetAfter = editable.querySelector<HTMLElement>(
      '[data-card-widget="true"]'
    );
    assert.ok(widgetAfter, 'widget portal must remain mounted after commit');
    assert.equal(
      widgetAfter.getAttribute('data-card-label'),
      'v2',
      'StrictMode-hydrated portal must receive post-hydration store updates'
    );
    assert.ok(
      widgetAfter.textContent?.includes('card-body-updated'),
      'portal contentDOM must reflect post-hydration text commits'
    );
  } finally {
    cleanupRoot(root, container);
  }
  assert.equal(mountsOf(clientEditor).size, 0);
  clientEditor.destroy();

  // 3. StrictMode createRoot double-mount ref replay leaves clean mounted view + portal
  const strictMountEditor = makeCardEditor();
  const strictMountContainer = makeContainer();
  const strictMountRoot = createRoot(strictMountContainer);
  let mountCalls = 0;
  try {
    act(() => {
      strictMountRoot.render(
        createElement(
          StrictMode,
          null,
          createElement(
            Plate,
            { editor: strictMountEditor },
            createElement(PlateView, {
              'data-formal-editable': 'true',
              onMount: (h) => {
                if (h) mountCalls += 1;
              },
            })
          )
        )
      );
    });
    assert.equal(
      mountCalls,
      2,
      `StrictMode createRoot must replay layout mount twice (observed ${mountCalls})`
    );
    assert.equal(mountsOf(strictMountEditor).size, 1);
    const widget = strictMountContainer.querySelector<HTMLElement>(
      '[data-card-widget="true"]'
    );
    assert.ok(widget, 'StrictMode double-mount must finish with live portal');
    assert.ok(widget.textContent?.includes('card-body'));
  } finally {
    cleanupRoot(strictMountRoot, strictMountContainer);
  }
  assert.equal(mountsOf(strictMountEditor).size, 0);
  strictMountEditor.destroy();

  return 'StrictMode SSR hydration + portals + post-hydration subscriptions verified';
}
