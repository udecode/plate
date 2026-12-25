import assert from 'node:assert/strict';

import { createElement, StrictMode, useLayoutEffect, useState } from 'react';
import { createRoot, hydrateRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';

import {
  getPluginStore,
  pluginStoreFacet,
  provide,
} from '../../../packages/platejs/src/core';
import { usePluginState } from '../../../packages/platejs/src/react/context';
import { Plate } from '../../../packages/platejs/src/react/plate';
import { useLiveNodePath } from '../../../packages/platejs/src/react/widget-subscriptions';
import {
  childrenGet,
  createEditor,
  definePlugin,
  nodeKey as plateNodeKey,
  nodesInsert,
  ParagraphPlugin,
} from '../../../packages/platejs/src/subpaths/root';
import {
  act,
  cleanupRoot,
  makeContainer,
  recordDrained,
  type StoreTraceRecord,
  type TraceRow,
} from './helpers';

// F-05: usePluginState inline selector stability (0 infinite re-render loops).
export function checkF05(traces: StoreTraceRecord[]): string {
  const CounterPlugin = definePlugin({
    build: () => [
      provide(pluginStoreFacet, {
        initialState: { count: 0, label: 'init' },
        key: 'formalCounter',
      }),
    ],
    key: 'formalCounter',
  });
  const editor = createEditor({
    initialValue: [{ children: [{ text: 'plugin-state' }], type: 'paragraph' }],
    plugins: [ParagraphPlugin, CounterPlugin],
  });

  const rows: TraceRow[] = [];
  const state: {
    bumpParent: (() => void) | null;
    observedRefs: Array<{ readonly doubled: number }>;
    renderCount: number;
  } = { bumpParent: null, observedRefs: [], renderCount: 0 };

  const recordSelectorRender = (slice: { readonly doubled: number }) => {
    state.renderCount += 1;
    if (state.renderCount > 25) {
      throw new Error(
        `F-05 infinite render loop detected (renderCount=${state.renderCount})`
      );
    }
    state.observedRefs.push(slice);
  };

  function InlineSelectorConsumer() {
    // Inline arrow returning a fresh object on every invocation
    const slice = usePluginState(CounterPlugin, (s) => ({
      doubled: s.count * 2,
    }));
    recordSelectorRender(slice);
    return createElement(
      'span',
      { 'data-doubled': String(slice.doubled) },
      String(slice.doubled)
    );
  }

  function Harness({
    onReady,
  }: {
    readonly onReady: (bump: () => void) => void;
  }) {
    const [tick, setTick] = useState(0);
    useLayoutEffect(() => {
      onReady(() => setTick((t) => t + 1));
    }, [onReady]);
    return createElement(
      Plate,
      { editor },
      createElement(
        'div',
        { 'data-tick': String(tick) },
        createElement(InlineSelectorConsumer)
      )
    );
  }

  const readCounterSnapshot = () =>
    getPluginStore<{ count: number; label: string }>(
      editor,
      CounterPlugin
    ).snapshot().count;

  const container = makeContainer();
  const root = createRoot(container);
  try {
    act(() => {
      root.render(
        createElement(Harness, {
          onReady: (bump) => {
            state.bumpParent = bump;
          },
        })
      );
    });
    assert.ok(state.bumpParent, 'Harness must bind bumpParent');
    const { bumpParent } = state;
    const span = container.querySelector<HTMLElement>('[data-doubled]');
    assert.ok(span);
    recordDrained(rows, readCounterSnapshot(), span.textContent ?? '');
    assert.equal(span.textContent, '0');
    const refAfterMount = state.observedRefs.at(-1);
    assert.ok(refAfterMount);

    act(() => {
      bumpParent();
    });
    const refAfterParentRerender = state.observedRefs.at(-1);
    assert.equal(
      Object.is(refAfterMount, refAfterParentRerender),
      true,
      'inline arrow selector in usePluginState must retain Object.is stability across parent re-renders'
    );

    const rendersBeforeLabel = state.renderCount;
    act(() => {
      getPluginStore<{ count: number; label: string }>(
        editor,
        CounterPlugin
      ).set('label', 'changed');
    });
    recordDrained(rows, readCounterSnapshot(), span.textContent ?? '');
    assert.equal(
      state.renderCount,
      rendersBeforeLabel,
      'unrelated plugin state field update must not trigger extra render when selected slice is equal'
    );

    act(() => {
      getPluginStore<{ count: number; label: string }>(
        editor,
        CounterPlugin
      ).set('count', 3);
    });
    recordDrained(rows, readCounterSnapshot(), span.textContent ?? '');
    assert.equal(span.textContent, '6');
    assert.ok(
      state.renderCount <= 6,
      `render count must stay bounded (got ${state.renderCount})`
    );
  } finally {
    if (rows.length > 0) {
      traces.push({
        artifact: 'plate-f05-plugin-state-selector',
        id: 'F-05',
        projection: 'double-string',
        rows,
      });
    }
    cleanupRoot(root, container);
  }

  return `inline selector Object.is stable across parent/unrelated updates (${state.renderCount} total renders, real plugin.state snapshots)`;
}

// F-07: useLiveNodePath SSR getServerSnapshot parity.
export function checkF07(): string {
  const editor = createEditor({
    initialValue: [
      { children: [{ text: 'alpha' }], type: 'paragraph' },
      { children: [{ text: 'beta' }], type: 'paragraph' },
    ],
    plugins: [ParagraphPlugin],
  });
  const node = childrenGet(editor)[1];
  const nodeKey = plateNodeKey(editor, [1]);
  if (!nodeKey) {
    throw new Error('target block must have a live node key');
  }

  const probeState: {
    observedPaths: Array<readonly number[]>;
    triggerRerender: (() => void) | null;
  } = { observedPaths: [], triggerRerender: null };

  function PathProbe({
    onReady,
  }: {
    readonly onReady?: (rerender: () => void) => void;
  }) {
    const [, setTick] = useState(0);
    useLayoutEffect(() => {
      onReady?.(() => setTick((t) => t + 1));
    }, [onReady]);
    // Pass a fresh inline fallback array literal on every render
    const path = useLiveNodePath(editor, null, node, nodeKey, undefined, [1]);
    probeState.observedPaths.push(path);
    return createElement(
      'span',
      { 'data-live-path': path.join('.') },
      path.join('.')
    );
  }

  // 1. SSR renderToString with fresh fallback literal: zero warnings, stable snapshot
  const warnings: string[] = [];
  const origError = console.error;
  const origWarn = console.warn;
  console.error = (...args: unknown[]) =>
    warnings.push(args.map(String).join(' '));
  console.warn = (...args: unknown[]) =>
    warnings.push(args.map(String).join(' '));
  let ssrHtml = '';
  try {
    ssrHtml = renderToString(createElement(PathProbe));
  } finally {
    console.error = origError;
    console.warn = origWarn;
  }
  assert.ok(
    ssrHtml.includes('data-live-path="1"'),
    `SSR must render path [1], got ${ssrHtml}`
  );
  const serverSnapshotWarn = warnings.find((w) =>
    /getServerSnapshot|cached|infinite loop/i.test(w)
  );
  assert.equal(
    serverSnapshotWarn,
    undefined,
    `useLiveNodePath SSR emitted server-snapshot warning: ${serverSnapshotWarn}`
  );

  // 2. Hydrate under <StrictMode>: React invokes getServerSnapshot on both StrictMode
  // hydration renders, so any uncached getServerSnapshot fails Object.is identity.
  const container = makeContainer();
  container.innerHTML = ssrHtml;
  const hydrationErrors: unknown[] = [];
  let root: Root | null = null;
  probeState.observedPaths.length = 0;

  try {
    act(() => {
      root = hydrateRoot(
        container,
        createElement(
          StrictMode,
          null,
          createElement(PathProbe, {
            onReady: (rerender) => {
              probeState.triggerRerender = rerender;
            },
          })
        ),
        {
          onRecoverableError: (err) => hydrationErrors.push(err),
        }
      );
    });
    assert.equal(
      hydrationErrors.length,
      0,
      `useLiveNodePath hydration errors: ${hydrationErrors.map(String).join('; ')}`
    );
    assert.ok(
      probeState.observedPaths.length >= 2,
      `StrictMode hydration must render PathProbe at least twice (observed ${probeState.observedPaths.length})`
    );
    assert.equal(
      Object.is(probeState.observedPaths[0], probeState.observedPaths[1]),
      true,
      'useLiveNodePath getServerSnapshot must return an Object.is-stable cached path across StrictMode hydration renders'
    );
    assert.ok(probeState.triggerRerender, 'PathProbe must bind rerender');
    const { triggerRerender } = probeState;
    const span = container.querySelector<HTMLElement>('[data-live-path]');
    assert.ok(span);
    assert.equal(
      span.textContent,
      '1',
      'client initial path must match SSR path [1]'
    );

    const firstClientRef = probeState.observedPaths.at(-1);
    act(() => {
      triggerRerender();
    });
    const secondClientRef = probeState.observedPaths.at(-1);
    assert.equal(
      Object.is(firstClientRef, secondClientRef),
      true,
      'useLiveNodePath must retain Object.is path identity across unrelated re-renders'
    );

    act(() => {
      editor.tx((tx) => {
        nodesInsert(
          tx,
          [{ children: [{ text: 'prepended' }], type: 'paragraph' }],
          { at: [0] }
        );
      });
    });
    assert.equal(
      span.textContent,
      '2',
      'structural insert before node must update live path to [2]'
    );
  } finally {
    cleanupRoot(root, container);
  }

  return 'SSR path [1] matched client hydration with 0 warnings + Object.is stability + structural shift [1]->[2]';
}
