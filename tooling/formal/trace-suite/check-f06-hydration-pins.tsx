import assert from 'node:assert/strict';

import React, { createElement } from 'react';
import { createRoot } from 'react-dom/client';

import {
  type ElementNode,
  nodeSchema,
} from '../../../packages/platejs/src/core';
import { nodeView } from '../../../packages/platejs/src/react/node-view';
import { Plate } from '../../../packages/platejs/src/react/plate';
import { PlateView } from '../../../packages/platejs/src/react/plate-view';
import {
  createEditor,
  definePlugin,
  nodeKey as plateNodeKey,
  nodesInsert,
  nodesSet,
  ParagraphPlugin,
} from '../../../packages/platejs/src/subpaths/root';
import { act, cleanupRoot, makeContainer, strProp } from './helpers';

// F-06: onSyncHoles notification + pin ref-counting
// (selection | composition | focus | drag | widget)
// + hysteresis without park/hydrate livelock.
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

  // Part B: ProgressiveHydrationController pin classes + resize/park hysteresis
  type MockIOInstance = {
    readonly callback: IntersectionObserverCallback;
    readonly targets: Set<Element>;
  };
  const ioInstances: MockIOInstance[] = [];
  const OrigIO = window.IntersectionObserver;

  class MockIntersectionObserver {
    readonly callback: IntersectionObserverCallback;
    readonly targets = new Set<Element>();
    constructor(cb: IntersectionObserverCallback) {
      this.callback = cb;
      ioInstances.push(this);
    }
    disconnect() {
      this.targets.clear();
    }
    observe(target: Element) {
      this.targets.add(target);
    }
    takeRecords(): IntersectionObserverEntry[] {
      return [];
    }
    unobserve(target: Element) {
      this.targets.delete(target);
    }
  }

  const fireIntersection = (target: Element, isIntersecting: boolean) => {
    for (const inst of ioInstances) {
      if (!inst.targets.has(target)) continue;
      inst.callback(
        [{ isIntersecting, target } as IntersectionObserverEntry],
        inst as unknown as IntersectionObserver
      );
    }
  };

  let widgetDirty = false;
  const LazyCard = ({
    attributes,
    children,
  }: {
    readonly attributes: Readonly<Record<string, unknown>>;
    readonly children: React.ReactNode;
  }) =>
    createElement(
      'div',
      { ...attributes, 'data-lazy-hydrated': 'true' },
      createElement(
        'button',
        { 'data-lazy-btn': 'true', type: 'button' },
        'focus-me'
      ),
      children
    );

  const lazyCardExt = nodeView({
    component: LazyCard,
    hydrate: 'viewport',
    isDirty: () => widgetDirty,
    renderStatic: (_n, html) => `<div data-lazy-static="true">${html}</div>`,
    spec: () => ({ attrs: { 'data-lazy-spec': 'true' }, tag: 'div' }),
    type: 'lazy-card',
    viewport: { parkOffscreen: true, rootMargin: '100px 0px' },
  });

  const LazyCardPlugin = definePlugin({
    build: () => [nodeSchema({ type: 'lazy-card' }, 'lazy-card')],
    key: 'lazy-card',
  });
  const progEditor = createEditor({
    initialValue: [
      { children: [{ text: 'top' }], type: 'paragraph' },
      { children: [{ text: 'lazy-body' }], type: 'lazy-card' },
      { children: [{ text: 'bottom' }], type: 'paragraph' },
    ],
    plugins: [ParagraphPlugin, LazyCardPlugin, lazyCardExt],
  });

  (window as unknown as Record<string, unknown>).IntersectionObserver =
    MockIntersectionObserver;
  (globalThis as unknown as Record<string, unknown>).IntersectionObserver =
    MockIntersectionObserver;

  const scrollBox = makeContainer();
  const mountBox = document.createElement('div');
  scrollBox.appendChild(mountBox);
  const progRoot = createRoot(mountBox);

  try {
    act(() => {
      progRoot.render(
        createElement(
          Plate,
          { editor: progEditor },
          createElement(PlateView, { scrollContainer: scrollBox })
        )
      );
    });
    const editable = mountBox.querySelector<HTMLElement>(
      '[data-editor="true"]'
    );
    assert.ok(editable);
    const cardKey = plateNodeKey(progEditor, [1]);
    assert.ok(cardKey);
    const cardHost = editable.querySelector<HTMLElement>(
      `[data-widget-key="${cardKey}"]`
    );
    assert.ok(cardHost, 'lazy-card widget host must exist in DOM');
    // Mock non-zero height so parked minHeight save/restore triggers hysteresis tracking
    cardHost.getBoundingClientRect = () => ({
      bottom: 120,
      height: 120,
      left: 0,
      right: 300,
      toJSON: () => ({}),
      top: 0,
      width: 300,
      x: 0,
      y: 0,
    });

    const isHydrated = () =>
      Boolean(editable.querySelector('[data-lazy-hydrated="true"]'));

    // Initially offscreen -> static shell only
    assert.equal(
      isHydrated(),
      false,
      'viewport tier must boot unhydrated until intersecting'
    );

    // Enter viewport -> hydrates
    act(() => {
      fireIntersection(cardHost, true);
    });
    assert.equal(isHydrated(), true, 'entering viewport must hydrate card');

    // Pin 1: selection pin
    act(() => {
      progEditor.tx((tx) => {
        tx.setSelection({
          anchor: { offset: 0, path: [1, 0] },
          focus: { offset: 4, path: [1, 0] },
          kind: 'text',
        });
      });
    });
    act(() => {
      fireIntersection(cardHost, false);
    });
    assert.equal(
      isHydrated(),
      true,
      'selection pin must block offscreen parking'
    );
    // Clear selection pin -> parks
    act(() => {
      progEditor.tx((tx) => {
        tx.setSelection({
          anchor: { offset: 0, path: [0, 0] },
          focus: { offset: 0, path: [0, 0] },
          kind: 'text',
        });
      });
    });
    assert.equal(
      isHydrated(),
      false,
      'releasing selection pin offscreen must allow parking'
    );

    // Reset hysteresis before next pin check via scroll event
    scrollBox.scrollTop = 10;
    scrollBox.dispatchEvent(new Event('scroll'));

    // Pin 2: composition pin
    act(() => {
      fireIntersection(cardHost, true);
    });
    assert.equal(isHydrated(), true);
    act(() => {
      editable.dispatchEvent(new Event('compositionstart', { bubbles: true }));
      fireIntersection(cardHost, false);
    });
    assert.equal(
      isHydrated(),
      true,
      'composition pin must block offscreen parking'
    );
    act(() => {
      editable.dispatchEvent(new Event('compositionend', { bubbles: true }));
      fireIntersection(cardHost, false);
    });
    assert.equal(
      isHydrated(),
      false,
      'ending composition offscreen must allow parking'
    );

    scrollBox.scrollTop = 20;
    scrollBox.dispatchEvent(new Event('scroll'));

    // Pin 3: focus pin
    act(() => {
      fireIntersection(cardHost, true);
    });
    const btn = editable.querySelector<HTMLButtonElement>(
      '[data-lazy-btn="true"]'
    );
    assert.ok(btn);
    act(() => {
      btn.focus();
      fireIntersection(cardHost, false);
    });
    assert.equal(isHydrated(), true, 'focus pin must block offscreen parking');
    act(() => {
      btn.blur();
      editable.dispatchEvent(new Event('focusout', { bubbles: true }));
    });
    assert.equal(
      isHydrated(),
      false,
      'blurring offscreen host must allow parking'
    );

    scrollBox.scrollTop = 30;
    scrollBox.dispatchEvent(new Event('scroll'));

    // Pin 4: drag pin
    act(() => {
      fireIntersection(cardHost, true);
    });
    assert.equal(isHydrated(), true);
    act(() => {
      editable.dispatchEvent(new Event('dragstart', { bubbles: true }));
      fireIntersection(cardHost, false);
    });
    assert.equal(isHydrated(), true, 'drag pin must block offscreen parking');
    act(() => {
      window.dispatchEvent(new Event('dragend'));
    });
    assert.equal(isHydrated(), false, 'dragend offscreen must allow parking');

    scrollBox.scrollTop = 40;
    scrollBox.dispatchEvent(new Event('scroll'));

    // Pin 5: widget/isDirty pin
    act(() => {
      fireIntersection(cardHost, true);
    });
    widgetDirty = true;
    act(() => {
      fireIntersection(cardHost, false);
    });
    assert.equal(
      isHydrated(),
      true,
      'widget isDirty pin must block offscreen parking'
    );
    widgetDirty = false;
    act(() => {
      fireIntersection(cardHost, false);
    });
    assert.equal(
      isHydrated(),
      false,
      'clearing widget isDirty pin must allow parking'
    );

    // Part C: Hysteresis without park/hydrate livelock at fixed scrollTop
    // Use a deterministic fake clock so the 250ms oscillation window never flakes on host load,
    // and also advance past 250ms on Cycle 3 to prove heightLockedKeys.has(key) in canPark().
    const origDateNow = Date.now;
    let fakeNow = 10_000;
    Date.now = () => fakeNow;
    try {
      scrollBox.scrollTop = 50;
      scrollBox.dispatchEvent(new Event('scroll'));

      // Cycle 1 at fixed scrollTop=50: re-enter (restores prior parked minHeight) -> leave (oscillation count=1, parks)
      act(() => {
        fireIntersection(cardHost, true);
      });
      assert.equal(isHydrated(), true, 'cycle 1 enter must hydrate');
      fakeNow += 50;
      act(() => {
        fireIntersection(cardHost, false);
      });
      assert.equal(
        isHydrated(),
        false,
        'cycle 1 leave (oscillation count=1) must still park'
      );
      assert.equal(
        cardHost.style.minHeight,
        '120px',
        'parked host must preserve measured minHeight'
      );

      // Cycle 2 at same scrollTop=50: re-enter (restores minHeight) -> leave (oscillation count=2 -> LATCHED!)
      fakeNow += 50;
      act(() => {
        fireIntersection(cardHost, true);
      });
      assert.equal(isHydrated(), true, 'cycle 2 enter must hydrate');
      fakeNow += 50;
      act(() => {
        fireIntersection(cardHost, false);
      });
      assert.equal(
        isHydrated(),
        true,
        'height-lock hysteresis must latch on repeated same-scrollTop oscillation to break park/hydrate livelock'
      );

      // Cycle 3 at same scrollTop=50 AFTER the 250ms restore window has expired:
      // parkKey()'s <250ms branch no longer runs, so ONLY heightLockedKeys.has(key) in canPark() keeps it hydrated.
      fakeNow += 300;
      act(() => {
        fireIntersection(cardHost, false);
      });
      assert.equal(
        isHydrated(),
        true,
        'heightLockedKeys.has(key) in canPark() must keep height-locked card hydrated after 250ms window'
      );

      // Real scroll clears height-lock latch so genuine offscreen parking resumes
      scrollBox.scrollTop = 500;
      scrollBox.dispatchEvent(new Event('scroll'));
      act(() => {
        fireIntersection(cardHost, false);
      });
      assert.equal(
        isHydrated(),
        false,
        'real scroll must clear height-lock latch so card can park offscreen again'
      );
    } finally {
      Date.now = origDateNow;
    }
  } finally {
    (window as unknown as Record<string, unknown>).IntersectionObserver =
      OrigIO;
    (globalThis as unknown as Record<string, unknown>).IntersectionObserver =
      OrigIO;
    cleanupRoot(progRoot, scrollBox);
  }

  return 'onSyncHoles slow-path notified + all 5 pins (selection|composition|focus|drag|widget) held + hysteresis latched & released';
}
