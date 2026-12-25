import assert from 'node:assert/strict';

import React, { createElement, StrictMode } from 'react';
import { createRoot, hydrateRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';

import {
  type ElementNode,
  nodeSchema,
} from '../../../packages/platejs/src/core';
import { ContentHole } from '../../../packages/platejs/src/react/content-hole';
import { nodeView } from '../../../packages/platejs/src/react/node-view';
import { Plate } from '../../../packages/platejs/src/react/plate';
import { PlateView } from '../../../packages/platejs/src/react/plate-view';
import {
  createEditor,
  definePlugin,
  nodeKey as plateNodeKey,
  nodesSet,
  ParagraphPlugin,
  textInsertAt,
} from '../../../packages/platejs/src/subpaths/root';
import {
  act,
  cleanupRoot,
  createParagraphEditor,
  makeContainer,
  strProp,
} from './helpers';

// F-03: First-publication store consistency (R-408) + StrictMode SSR hydration
// without dropped subscriptions or wiped SSR markup.
export function checkF03(): string {
  const CardWidget = ({
    attributes,
    children,
    element,
  }: {
    readonly attributes: Readonly<Record<string, unknown>>;
    readonly children: React.ReactNode;
    readonly element: ElementNode;
  }) =>
    createElement(
      'div',
      {
        ...attributes,
        'data-card-label': strProp(element.label),
        'data-card-widget': 'true',
      },
      children
    );

  const cardExt = nodeView({
    component: CardWidget,
    hydrate: 'eager',
    spec: (node) => ({
      attrs: { 'data-card-spec': strProp(node.label) },
      tag: 'div',
    }),
    type: 'card',
  });

  const CardPlugin = definePlugin({
    build: () => [nodeSchema({ type: 'card' }, 'card')],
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
      plugins: [ParagraphPlugin, CardPlugin, cardExt],
    });

  // 1. Real SSR via renderToString
  const ssrEditor = makeCardEditor();
  const ssrHtml = renderToString(
    createElement(Plate, { editor: ssrEditor }, createElement(PlateView))
  );
  assert.ok(
    ssrHtml.includes('data-editor="true"'),
    'SSR must render [data-editor="true"]'
  );
  assert.ok(ssrHtml.includes('intro'), 'SSR must render paragraph text');
  assert.ok(ssrHtml.includes('card-body'), 'SSR must render card content');
  assert.ok(
    ssrHtml.includes('data-editor-node-key='),
    'SSR must emit node keys for hk adoption'
  );

  // 2. Real StrictMode hydrateRoot on the SSR markup
  const container = makeContainer();
  container.innerHTML = ssrHtml;
  const ssrEditableBefore = container.querySelector<HTMLElement>(
    '[data-editor="true"]'
  );
  assert.ok(
    ssrEditableBefore,
    'SSR container must have editable root before hydrate'
  );
  const ssrParaBefore = ssrEditableBefore.querySelector<HTMLElement>(
    '[data-editor-node-key="ssr-0"]'
  );
  assert.ok(
    ssrParaBefore,
    'SSR must emit keyed paragraph node [data-editor-node-key="ssr-0"]'
  );
  const ssrKeyedBefore = ssrEditableBefore.querySelectorAll(
    '[data-editor-node-key]'
  ).length;
  assert.ok(
    ssrKeyedBefore >= 2,
    'SSR must have keyed block nodes before hydrate'
  );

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
            createElement(PlateView)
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
      '[data-editor="true"]'
    );
    assert.ok(
      editable,
      'editable must remain mounted after StrictMode hydration'
    );
    assert.equal(
      editable.getAttribute('data-editor-portals-ready'),
      'true',
      'all widget portals must be ready after StrictMode hydration'
    );

    // Verify SSR DOM identity + hk adoption survived StrictMode Attach 1 -> Cleanup 1 -> Attach 2:
    // the original SSR paragraph node must remain connected (NOT wiped by Cleanup 1) with its
    // key remapped from "ssr-0" to live clientEditor key.
    const liveParaKey = plateNodeKey(clientEditor, [0]);
    assert.ok(liveParaKey, 'paragraph block must have a live node key');
    assert.equal(
      ssrParaBefore.isConnected && editable.contains(ssrParaBefore),
      true,
      'StrictMode SSR hydration must adopt existing SSR DOM nodes instead of wiping via el.replaceChildren()'
    );
    assert.equal(
      ssrParaBefore.getAttribute('data-editor-node-key'),
      liveParaKey,
      'StrictMode SSR hydration must preserve hk-remapped node key across Attach 1 -> Cleanup 1 -> Attach 2'
    );
    const liveCardKey = plateNodeKey(clientEditor, [1]);
    assert.ok(liveCardKey, 'card block must have a live node key');
    const liveCardHost = editable.querySelector<HTMLElement>(
      `[data-editor-node-key="${liveCardKey}"], [data-widget-key="${liveCardKey}"]`
    );
    assert.ok(
      liveCardHost,
      'StrictMode hydration must preserve hk-remapped card host rather than wiping SSR DOM'
    );
    const widgetEl = editable.querySelector<HTMLElement>(
      '[data-card-widget="true"]'
    );
    assert.ok(
      widgetEl,
      'eager nodeView portal must be mounted after StrictMode hydration'
    );
    assert.equal(widgetEl.getAttribute('data-card-label'), 'v1');
    assert.ok(
      widgetEl.textContent?.includes('card-body'),
      'ContentHole must keep card-body inside portal'
    );

    // Verify subscriptions remain alive after StrictMode hydration (no dropped subscriptions)
    act(() => {
      clientEditor.tx((tx) => {
        nodesSet(tx, { label: 'v2' }, { at: [1] });
        textInsertAt(tx, { offset: 9, path: [1, 0] }, '-updated');
      });
    });
    const widgetAfter = editable.querySelector<HTMLElement>(
      '[data-card-widget="true"]'
    );
    assert.ok(
      widgetAfter,
      'widget portal must remain mounted after live commit'
    );
    assert.equal(
      widgetAfter.getAttribute('data-card-label'),
      'v2',
      'StrictMode-hydrated portal must receive post-hydration store updates'
    );
    assert.ok(
      widgetAfter.textContent?.includes('card-body-updated'),
      'ContentHole must reflect post-hydration text commits'
    );
  } finally {
    cleanupRoot(root, container);
  }

  // 3. StrictMode createRoot double-mount ref replay (attach -> cleanup -> attach):
  //    existing DOM block/widget nodes must survive Cleanup 1 -> Attach 2 without
  //    being wiped by el.replaceChildren() or losing portal consistency.
  const strictMountEditor = makeCardEditor();
  const strictMountContainer = makeContainer();
  const strictMountRoot = createRoot(strictMountContainer);
  let mountCalls = 0;
  let firstAttachParaNode: Element | null = null;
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
              onMounted: (h) => {
                if (!h) return;
                mountCalls += 1;
                if (mountCalls === 1) {
                  firstAttachParaNode = strictMountContainer.querySelector(
                    '[data-editor="true"] [data-editor-node="element"]'
                  );
                }
              },
            })
          )
        )
      );
    });
    assert.equal(
      mountCalls,
      2,
      `StrictMode createRoot must replay ref attach twice (observed ${mountCalls})`
    );
    assert.ok(firstAttachParaNode, 'Attach 1 must create block element');
    const strictEditable = strictMountContainer.querySelector<HTMLElement>(
      '[data-editor="true"]'
    );
    assert.ok(strictEditable);
    assert.equal(
      (firstAttachParaNode as Element).isConnected &&
        strictEditable.contains(firstAttachParaNode),
      true,
      'StrictMode Cleanup 1 -> Attach 2 must adopt existing DOM instead of wiping via el.replaceChildren()'
    );
    assert.equal(
      strictEditable.getAttribute('data-editor-portals-ready'),
      'true',
      'StrictMode ref replay must finish with portals ready'
    );
  } finally {
    cleanupRoot(strictMountRoot, strictMountContainer);
  }

  // 4. ContentHole StrictMode mount -> cleanup -> remount restores contentDOM cleanly
  const holeEditor = createParagraphEditor('hole-check');
  const hostParent = document.createElement('div');
  hostParent.setAttribute('data-widget-key', 'k1');
  const contentDOM = document.createElement('span');
  contentDOM.setAttribute('data-widget-content', 'true');
  contentDOM.textContent = 'preserved-hole-text';
  hostParent.appendChild(contentDOM);
  document.body.appendChild(hostParent);

  const holeContainer = makeContainer();
  const holeRoot = createRoot(holeContainer);
  try {
    act(() => {
      holeRoot.render(
        createElement(
          StrictMode,
          null,
          createElement(
            Plate,
            { editor: holeEditor },
            createElement(ContentHole, {
              contentDOM,
              path: [0],
              readOnly: false,
            })
          )
        )
      );
    });
    assert.ok(
      holeContainer.contains(contentDOM),
      'ContentHole must mount contentDOM inside host under StrictMode'
    );
  } finally {
    cleanupRoot(holeRoot, holeContainer);
    assert.equal(
      contentDOM.parentElement,
      hostParent,
      'ContentHole cleanup must restore contentDOM to restoreParent on unmount'
    );
    hostParent.remove();
  }

  return 'StrictMode SSR hydration preserved hk/portals/subscriptions + ContentHole restore verified';
}
