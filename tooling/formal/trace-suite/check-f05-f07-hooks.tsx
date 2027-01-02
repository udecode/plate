import assert from 'node:assert/strict';

import { createElement, StrictMode, useLayoutEffect, useState } from 'react';
import { createRoot, hydrateRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';

import {
  getPluginStore,
  type NodeKey,
  pluginStoreFacet,
  provide,
  replace,
  span,
} from '../../../packages/platejs/src/core';
import { Plate } from '../../../packages/platejs/src/react/context';
import {
  useEditorSelector,
  usePluginStore,
} from '../../../packages/platejs/src/react/selectors';
import {
  createEditor,
  definePlugin,
  ParagraphPlugin,
} from '../../../packages/platejs/src/subpaths/root';
import {
  act,
  cleanupRoot,
  makeContainer,
  mustPoint,
  recordDrained,
  type StoreTraceRecord,
  type TraceRow,
} from './helpers';

// F-05: usePluginStore inline selector stability (0 infinite re-render loops)
// with custom equalityFn + primitive selector stability + replayStoreTrace proof.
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

  const eqDoubled = (
    a: { readonly doubled: number },
    b: { readonly doubled: number }
  ) => a.doubled === b.doubled;

  function InlineSelectorConsumer() {
    // Inline arrow returning a fresh object on every invocation with structural equalityFn
    const slice = usePluginStore(
      CounterPlugin,
      (s) => ({ doubled: s.count * 2 }),
      eqDoubled
    );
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
    getPluginStore(editor, CounterPlugin).get('count');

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
    const spanEl = container.querySelector<HTMLElement>('[data-doubled]');
    assert.ok(spanEl);
    recordDrained(rows, readCounterSnapshot(), spanEl.textContent ?? '');
    assert.equal(spanEl.textContent, '0');
    const refAfterMount = state.observedRefs.at(-1);
    assert.ok(refAfterMount);

    act(() => {
      bumpParent();
    });
    const refAfterParentRerender = state.observedRefs.at(-1);
    assert.equal(
      Object.is(refAfterMount, refAfterParentRerender),
      true,
      'inline arrow selector in usePluginStore must retain Object.is stability across parent re-renders'
    );

    const rendersBeforeLabel = state.renderCount;
    act(() => {
      getPluginStore(editor, CounterPlugin).set('label', 'changed');
    });
    recordDrained(rows, readCounterSnapshot(), spanEl.textContent ?? '');
    assert.equal(
      state.renderCount,
      rendersBeforeLabel,
      'unrelated plugin state field update must not trigger extra render when selected slice is equal'
    );

    act(() => {
      getPluginStore(editor, CounterPlugin).set('count', 3);
    });
    recordDrained(rows, readCounterSnapshot(), spanEl.textContent ?? '');
    assert.equal(spanEl.textContent, '6');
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
  editor.destroy();

  return `inline selector Object.is stable across parent/unrelated updates (${state.renderCount} total renders, real plugin store snapshots)`;
}

const samePath = (a: readonly number[], b: readonly number[]) =>
  a.length === b.length && a.every((v, i) => v === b[i]);

// F-07: useEditorSelector SSR getServerSnapshot parity + StrictMode hydration
// stability + live path shift [1] -> [2].
export function checkF07(): string {
  const editor = createEditor({
    initialValue: [
      { children: [{ text: 'alpha' }], type: 'paragraph' },
      { children: [{ text: 'beta' }], type: 'paragraph' },
    ],
    plugins: [ParagraphPlugin],
  });
  const targetAt = mustPoint(editor.doc, [1], 0);
  let targetKey: NodeKey | null = null;
  for (const [k, at] of editor.doc.nodes(
    span(targetAt.pos, targetAt.pos + 1)
  )) {
    if (at.pos === targetAt.pos) {
      targetKey = k;
      break;
    }
  }
  if (!targetKey) {
    throw new Error('target block must have a live node key');
  }
  const key = targetKey;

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
    const path = useEditorSelector(
      (ed) => {
        const entry = ed.doc.node(key);
        return entry ? (ed.doc.path(entry.at)?.path ?? []) : [];
      },
      { dependsOn: 'document', editor, equalityFn: samePath }
    );
    probeState.observedPaths.push(path);
    return createElement(
      'span',
      { 'data-live-path': path.join('.') },
      path.join('.')
    );
  }

  // 1. SSR renderToString: zero warnings, stable snapshot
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
    `useEditorSelector SSR emitted server-snapshot warning: ${serverSnapshotWarn}`
  );

  // 2. Hydrate under <StrictMode>: getServerSnapshot must stay Object.is stable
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
      `useEditorSelector hydration errors: ${hydrationErrors.map(String).join('; ')}`
    );
    assert.ok(
      probeState.observedPaths.length >= 2,
      `StrictMode hydration must render PathProbe at least twice (observed ${probeState.observedPaths.length})`
    );
    assert.equal(
      Object.is(probeState.observedPaths[0], probeState.observedPaths[1]),
      true,
      'useEditorSelector getServerSnapshot must return an Object.is-stable cached path across StrictMode hydration renders'
    );
    assert.ok(probeState.triggerRerender, 'PathProbe must bind rerender');
    const { triggerRerender } = probeState;
    const spanEl = container.querySelector<HTMLElement>('[data-live-path]');
    assert.ok(spanEl);
    assert.equal(
      spanEl.textContent,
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
      'useEditorSelector must retain Object.is path identity across unrelated re-renders'
    );

    act(() => {
      editor.update((tx) => {
        replace(tx, 0, 0, undefined, [
          { children: [{ text: 'prepended' }], type: 'paragraph' },
        ]);
      });
    });
    assert.equal(
      spanEl.textContent,
      '2',
      'structural insert before node must update live path to [2]'
    );
  } finally {
    cleanupRoot(root, container);
  }
  editor.destroy();

  return 'SSR path [1] matched client hydration with 0 warnings + Object.is stability + structural shift [1]->[2]';
}
