import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';

import { GlobalRegistrator } from '@happy-dom/global-registrator';
import React, {
  Activity,
  createElement,
  startTransition,
  StrictMode,
  Suspense,
  use,
  useContext,
  useLayoutEffect,
  useState,
} from 'react';
import { createRoot, hydrateRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';

import {
  type Editor,
  type ElementNode,
  getPluginStore,
  nodeSchema,
  pluginStoreFacet,
  provide,
} from '../../packages/platejs/src/core';
import { EDITOR_INTERNALS } from '../../packages/platejs/src/core/commit-pipeline';
import { getMountedViewsForEditor } from '../../packages/platejs/src/dom';
import { ContentHole } from '../../packages/platejs/src/react/content-hole';
import {
  useEditor,
  usePluginState,
} from '../../packages/platejs/src/react/context';
import { EditorRoot } from '../../packages/platejs/src/react/editor-root';
import {
  buildNativeLeafSpecFn,
  markView,
  markViewFacet,
  ReactMarkPortals,
  type ReactMarkPortalsProps,
} from '../../packages/platejs/src/react/marks';
import { nodeView } from '../../packages/platejs/src/react/node-view';
import { Plate } from '../../packages/platejs/src/react/plate';
import {
  EditorReadOnlyContext,
  PlateView,
} from '../../packages/platejs/src/react/plate-view';
import type { MarkHostStoreLike } from '../../packages/platejs/src/react/plate-view-shared';
import { useLiveNodePath } from '../../packages/platejs/src/react/widget-subscriptions';
import { useEditorReadOnly } from '../../packages/platejs/src/subpaths/react/selectors';
import {
  childrenGet,
  createEditor,
  definePlugin,
  nodeKey as plateNodeKey,
  nodesInsert,
  nodesSet,
  ParagraphPlugin,
  textInsertAt,
} from '../../packages/platejs/src/subpaths/root';

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const { act } = React;

type TraceSnapshot = boolean | number | string;
type TraceProjectionKind =
  | 'boolean-inverted-ce'
  | 'double-string'
  | 'identity-string';

interface TraceRow {
  readonly gap: readonly unknown[];
  readonly kind: 'drained' | 'frame';
  readonly snapshot: TraceSnapshot;
  readonly snapshots: readonly TraceSnapshot[];
  readonly text: string;
}

interface StoreTraceRecord {
  readonly artifact: string;
  readonly id: string;
  readonly projection: TraceProjectionKind;
  readonly rows: readonly TraceRow[];
}

interface InvariantResult {
  readonly detail: string;
  readonly elapsedMs: number;
  readonly id: string;
  readonly name: string;
  readonly pass: boolean;
}

const makeContainer = () => {
  const el = document.createElement('div');
  document.body.appendChild(el);
  return el;
};

const cleanupRoot = (root: Root | null, container: HTMLElement | null) => {
  if (root) {
    act(() => {
      root.unmount();
    });
  }
  container?.remove();
};

const createParagraphEditor = (
  text = 'hello',
  extra?: Parameters<typeof createEditor>[0]
) =>
  createEditor({
    initialValue: [{ children: [{ text }], type: 'paragraph' }],
    plugins: [ParagraphPlugin],
    ...extra,
  });

const recordDrained = (
  rows: TraceRow[],
  snapshot: TraceSnapshot,
  text: string
) => {
  rows.push({
    gap: [],
    kind: 'drained',
    snapshot,
    snapshots: [snapshot],
    text,
  });
};

const strProp = (value: unknown): string =>
  typeof value === 'string' ? value : '';

const waitMicrotasks = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

// F-01: <Activity> hide -> reveal + <EditorRoot> retire -> remount revival
// (never permanently readOnly, zero direct retireView/reviveEditorView calls)
// + <StrictMode> double-mount cleanup (0 leaked views/listeners).
function checkF01(): string {
  const editor = createParagraphEditor('activity-initial');
  const state: {
    capturedScoped: Editor | null;
    commitCount: number;
    setMode: ((mode: 'hidden' | 'visible') => void) | null;
  } = { capturedScoped: null, commitCount: 0, setMode: null };

  const handleCommit = () => {
    state.commitCount += 1;
  };
  const handleEditor = (ed: Editor) => {
    state.capturedScoped = ed;
  };

  function Probe({ onEditor }: { readonly onEditor: (ed: Editor) => void }) {
    const scoped = useEditor();
    useLayoutEffect(() => {
      onEditor(scoped);
    }, [onEditor, scoped]);
    return createElement(PlateView);
  }

  function ActivityHarness({
    onCommit,
    onEditor,
    onReady,
    rootEditor,
  }: {
    readonly onCommit: () => void;
    readonly onEditor: (ed: Editor) => void;
    readonly onReady: (setter: (mode: 'hidden' | 'visible') => void) => void;
    readonly rootEditor: Editor;
  }) {
    const [mode, setModeState] = useState<'hidden' | 'visible'>('visible');
    useLayoutEffect(() => {
      onReady(setModeState);
    }, [onReady]);
    return createElement(
      Activity,
      { mode },
      createElement(
        EditorRoot,
        {
          editor: rootEditor,
          onCommit,
          readOnly: false,
        },
        createElement(Probe, { onEditor })
      )
    );
  }

  let retiredScoped: Editor | null = null;
  const container = makeContainer();
  const root = createRoot(container);
  try {
    act(() => {
      root.render(
        createElement(ActivityHarness, {
          onCommit: handleCommit,
          onEditor: handleEditor,
          onReady: (setter) => {
            state.setMode = setter;
          },
          rootEditor: editor,
        })
      );
    });
    assert.ok(state.capturedScoped, 'EditorRoot must provide a scoped view');
    assert.ok(state.setMode, 'ActivityHarness must bind mode setter');
    const scoped: Editor = state.capturedScoped;
    retiredScoped = scoped;
    const { setMode } = state;
    assert.notEqual(
      scoped,
      editor,
      'EditorRoot with readOnly must create a scoped view'
    );
    const editable1 = container.querySelector<HTMLElement>(
      '[data-editor="true"]'
    );
    assert.ok(editable1, 'visible Activity PlateView must mount editable');
    assert.equal(
      editable1.getAttribute('contenteditable'),
      'true',
      'visible Activity PlateView must be editable'
    );
    assert.equal(
      scoped.state.readOnly,
      false,
      'visible Activity view must be editable'
    );

    act(() => {
      editor.tx((tx) => textInsertAt(tx, { offset: 0, path: [0, 0] }, 'A'));
    });
    assert.equal(
      state.commitCount,
      1,
      'visible Activity EditorRoot must receive commits'
    );

    act(() => {
      setMode('hidden');
    });
    const commitsWhileHidden = state.commitCount;
    act(() => {
      editor.tx((tx) => textInsertAt(tx, { offset: 0, path: [0, 0] }, 'B'));
    });
    assert.equal(
      state.commitCount,
      commitsWhileHidden,
      'hidden Activity EditorRoot must detach commit observers'
    );

    act(() => {
      setMode('visible');
    });
    assert.equal(
      scoped.state.readOnly,
      false,
      'revealed Activity EditorRoot must not stay permanently readOnly'
    );
    assert.equal(
      editable1.getAttribute('contenteditable'),
      'true',
      'revealed Activity PlateView must stay contenteditable="true"'
    );
    const beforeRevealTx = scoped.state.docVersion;
    act(() => {
      scoped.tx((tx) => textInsertAt(tx, { offset: 0, path: [0, 0] }, 'C'));
    });
    assert.ok(
      scoped.state.docVersion > beforeRevealTx,
      'revealed Activity scoped view must still accept edits'
    );
    assert.equal(
      state.commitCount,
      commitsWhileHidden + 1,
      'revealed Activity EditorRoot must re-subscribe to commits'
    );
  } finally {
    // Real React unmount runs EditorRoot's useInsertionEffect cleanup -> retireView()
    cleanupRoot(root, container);
  }

  assert.ok(retiredScoped, 'first EditorRoot must have produced a scoped view');
  assert.equal(
    retiredScoped.state.readOnly,
    true,
    'unmounted EditorRoot must retire its scoped view (readOnly=true)'
  );

  // Mount a fresh <Activity><EditorRoot editor={retiredScoped}><PlateView /></EditorRoot></Activity>:
  // EditorRoot's real useInsertionEffect must revive the retired parent view via VIEW_REVIVERS
  // so PlateView is editable and Activity hide->reveal stays live without any direct retire/revive call.
  const reviveState: {
    capturedScoped: Editor | null;
    commitCount: number;
    setMode: ((mode: 'hidden' | 'visible') => void) | null;
  } = { capturedScoped: null, commitCount: 0, setMode: null };

  const reviveContainer = makeContainer();
  const reviveRoot = createRoot(reviveContainer);
  try {
    act(() => {
      reviveRoot.render(
        createElement(ActivityHarness, {
          onCommit: () => {
            reviveState.commitCount += 1;
          },
          onEditor: (ed) => {
            reviveState.capturedScoped = ed;
          },
          onReady: (setter) => {
            reviveState.setMode = setter;
          },
          rootEditor: retiredScoped,
        })
      );
    });
    assert.ok(
      reviveState.capturedScoped,
      'remounted EditorRoot must provide a scoped view'
    );
    assert.ok(reviveState.setMode, 'remounted ActivityHarness must bind mode');
    const revivedScoped = reviveState.capturedScoped;
    const setReviveMode = reviveState.setMode;
    const revivedEditable = reviveContainer.querySelector<HTMLElement>(
      '[data-editor="true"]'
    );
    assert.ok(
      revivedEditable,
      'remounted Activity PlateView must mount [data-editor="true"]'
    );
    assert.equal(
      retiredScoped.state.readOnly,
      false,
      'EditorRoot remount must revive retired scoped view (not stay permanently readOnly)'
    );
    assert.equal(
      revivedScoped.state.readOnly,
      false,
      'child scoped view over revived parent must be editable'
    );
    assert.equal(
      revivedEditable.getAttribute('contenteditable'),
      'true',
      'PlateView over revived EditorRoot view must render contenteditable="true"'
    );

    act(() => {
      setReviveMode('hidden');
    });
    act(() => {
      setReviveMode('visible');
    });
    assert.equal(
      revivedEditable.getAttribute('contenteditable'),
      'true',
      'revealed Activity PlateView over revived view must stay contenteditable="true"'
    );
    const verBefore = revivedScoped.state.docVersion;
    const commitsBefore = reviveState.commitCount;
    act(() => {
      revivedScoped.tx((tx) =>
        textInsertAt(tx, { offset: 0, path: [0, 0] }, 'D')
      );
    });
    assert.ok(
      revivedScoped.state.docVersion > verBefore,
      'revived EditorRoot view must accept edits after Activity reveal'
    );
    assert.equal(
      reviveState.commitCount,
      commitsBefore + 1,
      'revived EditorRoot must deliver onCommit after Activity reveal'
    );
  } finally {
    cleanupRoot(reviveRoot, reviveContainer);
  }

  const strictEditor = createParagraphEditor('strict-cleanup');
  let strictCommits = 0;
  const strictContainer = makeContainer();
  const strictRoot = createRoot(strictContainer);
  try {
    act(() => {
      strictRoot.render(
        createElement(
          StrictMode,
          null,
          createElement(
            EditorRoot,
            {
              editor: strictEditor,
              onCommit: () => {
                strictCommits += 1;
              },
              readOnly: false,
            },
            createElement(PlateView)
          )
        )
      );
    });
    act(() => {
      strictEditor.tx((tx) =>
        textInsertAt(tx, { offset: 0, path: [0, 0] }, '!')
      );
    });
    assert.equal(
      strictCommits,
      1,
      'StrictMode EditorRoot must attach exactly 1 commit listener'
    );
    assert.equal(
      getMountedViewsForEditor(strictEditor).length,
      1,
      'StrictMode double-mount must leave exactly 1 mounted DOM view'
    );
  } finally {
    cleanupRoot(strictRoot, strictContainer);
  }

  assert.equal(
    getMountedViewsForEditor(strictEditor).length,
    0,
    'unmounted StrictMode EditorRoot must leak 0 mounted views'
  );
  strictEditor.tx((tx) => textInsertAt(tx, { offset: 0, path: [0, 0] }, '?'));
  assert.equal(
    strictCommits,
    1,
    'unmounted StrictMode EditorRoot must leak 0 commit listeners'
  );

  return 'Activity hide->reveal + EditorRoot unmount-retire/remount-revive verified + StrictMode 0 leaked views/listeners';
}

// F-02: NOOP_SUB / readOnly updates never dropped across concurrent transitions.
// Uses real useEditorReadOnly() hook snapshots + PlateView DOM (contentEditable +
// nodeView portal readOnly prop) under a suspended startTransition so NOOP_SUB
// causes genuine React-vs-DOM tearing caught by BOTH observable DOM assertions
// AND @0no-co/react-tla replayStoreTrace.
async function checkF02(traces: StoreTraceRecord[]): Promise<string> {
  const RoCardWidget = ({
    attributes,
    children,
  }: {
    readonly attributes: Readonly<Record<string, unknown>>;
    readonly children: React.ReactNode;
  }) => {
    const readOnly = Boolean(useContext(EditorReadOnlyContext));
    return createElement(
      'div',
      {
        ...attributes,
        'data-ro-widget': 'true',
        'data-widget-ro': String(readOnly),
      },
      createElement(
        'button',
        { 'data-ro-widget-btn': 'true', disabled: readOnly, type: 'button' },
        readOnly ? 'locked' : 'edit'
      ),
      children
    );
  };

  const roCardExt = nodeView({
    component: RoCardWidget,
    hydrate: 'eager',
    spec: () => ({ attrs: { 'data-ro-card-spec': 'true' }, tag: 'div' }),
    type: 'ro-card',
  });
  const RoCardPlugin = definePlugin({
    build: () => [nodeSchema({ type: 'ro-card' }, 'ro-card')],
    key: 'ro-card',
  });
  const editor = createEditor({
    initialValue: [{ children: [{ text: 'readonly-race' }], type: 'ro-card' }],
    plugins: [ParagraphPlugin, RoCardPlugin, roCardExt],
  });
  const internals = EDITOR_INTERNALS.get(editor);
  assert.ok(internals, 'editor must expose EDITOR_INTERNALS');

  const rows: TraceRow[] = [];
  const ctl: {
    setPending: ((promise: Promise<void> | null) => void) | null;
  } = { setPending: null };

  function ReadOnlyHookObserver() {
    const ro = useEditorReadOnly();
    return createElement('span', { 'data-hook-ro': String(ro) }, String(ro));
  }

  function PendingSibling({
    pending,
  }: {
    readonly pending: Promise<void> | null;
  }) {
    if (pending) use(pending);
    return createElement('span', { 'data-transition-ready': 'true' }, 'ready');
  }

  function Harness({
    onReady,
  }: {
    readonly onReady: (setter: (promise: Promise<void> | null) => void) => void;
  }) {
    const [pending, setPendingState] = useState<Promise<void> | null>(null);
    useLayoutEffect(() => {
      onReady(setPendingState);
    }, [onReady]);
    return createElement(
      Plate,
      { editor },
      createElement(ReadOnlyHookObserver),
      createElement(PlateView),
      createElement(
        Suspense,
        { fallback: createElement('span', null, 'loading') },
        createElement(PendingSibling, { pending })
      )
    );
  }

  const readSurfaceState = (rootEl: HTMLElement, editable: HTMLElement) => {
    const hookAttr =
      rootEl
        .querySelector<HTMLElement>('[data-hook-ro]')
        ?.getAttribute('data-hook-ro') ?? '';
    const hookRo = hookAttr === 'true';
    const ce = editable.getAttribute('contenteditable') ?? '';
    const widget = editable.querySelector<HTMLElement>(
      '[data-ro-widget="true"]'
    );
    const widgetRo = widget?.getAttribute('data-widget-ro') ?? '';
    const btn = editable.querySelector<HTMLButtonElement>(
      '[data-ro-widget-btn="true"]'
    );
    return {
      btnDisabled: Boolean(btn?.disabled),
      ce,
      hookRo,
      text: `ce=${ce},widgetRo=${widgetRo}`,
      widgetRo,
    };
  };

  const container = makeContainer();
  const root = createRoot(container);
  let resolve1: (() => void) | null = null;
  let resolve2: (() => void) | null = null;
  try {
    act(() => {
      root.render(
        createElement(Harness, {
          onReady: (setter) => {
            ctl.setPending = setter;
          },
        })
      );
    });
    assert.ok(ctl.setPending, 'Harness must bind pending transition setter');
    const { setPending } = ctl;
    const editable = container.querySelector<HTMLElement>(
      '[data-editor="true"]'
    );
    assert.ok(editable, 'PlateView must mount [data-editor="true"]');
    const initial = readSurfaceState(container, editable);
    recordDrained(rows, initial.hookRo, initial.text);
    assert.equal(initial.hookRo, false, 'initial useEditorReadOnly=false');
    assert.equal(
      initial.ce,
      'true',
      'initial PlateView contenteditable="true"'
    );
    assert.equal(
      initial.widgetRo,
      'false',
      'initial PlateView widget portal readOnly must be "false"'
    );
    assert.equal(initial.btnDisabled, false);

    // Trigger external readOnly=true inside a suspended startTransition:
    // useSyncExternalStore(subViewState, ...) MUST force a SyncLane React render of PlateSurface
    // so both contentEditable AND React widget portals flip synchronously, whereas NOOP_SUB defers
    // PlateSurface's useLayoutEffect bumpRender onto the suspended TransitionLane (tearing DOM vs portals).
    const pending1 = new Promise<void>((resolve) => {
      resolve1 = resolve;
    });
    act(() => {
      startTransition(() => {
        setPending(pending1);
        internals.setViewFlags?.({ readOnly: true });
      });
    });
    const duringRo = readSurfaceState(container, editable);
    recordDrained(rows, duringRo.hookRo, duringRo.text);
    assert.equal(
      duringRo.hookRo,
      true,
      'useEditorReadOnly must reflect readOnly=true synchronously during suspended transition'
    );
    assert.equal(
      duringRo.ce,
      'false',
      'PlateView contenteditable must flip to "false" synchronously during suspended transition'
    );
    assert.equal(
      duringRo.widgetRo,
      'true',
      'PlateView effectiveRo must update widget portal readOnly="true" synchronously via useSyncExternalStore (not NOOP_SUB)'
    );
    assert.equal(
      duringRo.btnDisabled,
      true,
      'widget edit button must disable synchronously when readOnly=true'
    );
    assert.equal(
      editable.getAttribute('aria-readonly'),
      'true',
      'PlateView aria-readonly must flip to "true" synchronously during suspended transition'
    );

    await act(async () => {
      resolve1?.();
      resolve1 = null;
      setPending(null);
      await pending1;
    });

    // Toggle back to editable via viewFlags
    act(() => {
      internals.setViewFlags?.({ readOnly: false });
    });
    const afterRestore = readSurfaceState(container, editable);
    recordDrained(rows, afterRestore.hookRo, afterRestore.text);
    assert.equal(afterRestore.hookRo, false);
    assert.equal(
      afterRestore.ce,
      'true',
      'external readOnly=false must restore contenteditable="true"'
    );
    assert.equal(
      afterRestore.widgetRo,
      'false',
      'external readOnly=false must restore widget portal readOnly="false"'
    );
    assert.equal(editable.getAttribute('aria-readonly'), null);

    // Check viewing flag under a second suspended concurrent transition
    const pending2 = new Promise<void>((resolve) => {
      resolve2 = resolve;
    });
    act(() => {
      startTransition(() => {
        setPending(pending2);
        internals.setViewFlags?.({ viewing: true });
      });
    });
    const duringViewing = readSurfaceState(container, editable);
    recordDrained(rows, duringViewing.hookRo, duringViewing.text);
    assert.equal(duringViewing.hookRo, true);
    assert.equal(
      duringViewing.ce,
      'false',
      'viewing=true under suspended startTransition must flip contenteditable="false" synchronously'
    );
    assert.equal(
      duringViewing.widgetRo,
      'true',
      'viewing=true under suspended startTransition must flip widget portal readOnly="true" synchronously'
    );

    await act(async () => {
      resolve2?.();
      resolve2 = null;
      setPending(null);
      await pending2;
    });
  } finally {
    if (rows.length > 0) {
      traces.push({
        artifact: 'plate-f02-readonly-store',
        id: 'F-02',
        projection: 'boolean-inverted-ce',
        rows,
      });
    }
    resolve1?.();
    resolve2?.();
    cleanupRoot(root, container);
  }

  assert.equal(
    getMountedViewsForEditor(editor).length,
    0,
    'PlateView unmount must clean up mounted view'
  );

  return `readOnly + viewing converged synchronously across ${rows.length} drained frames via real useEditorReadOnly() + widget portal DOM`;
}

// F-03: First-publication store consistency (R-408) + StrictMode SSR hydration
// without dropped subscriptions or wiped SSR markup.
function checkF03(): string {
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

// F-04: ReactMarkPortals flush-pushed sync (0 MutationObserver)
// + valid SSR getServerSnapshot.
function checkF04(traces: StoreTraceRecord[]): string {
  const rows: TraceRow[] = [];
  const HighlightMark = ({
    attributes,
    children,
    value,
  }: {
    readonly attributes: Readonly<Record<string, unknown>>;
    readonly children: React.ReactNode;
    readonly value: unknown;
  }) =>
    createElement(
      'mark',
      {
        ...attributes,
        'data-highlight-val': String(value),
        'data-react-mark-portal': 'true',
      },
      children
    );

  const markExt = markView({
    component: HighlightMark,
    mark: 'highlight',
  });

  let capturedMarkHostStore: MarkHostStoreLike | null = null;
  function ObservingReactMarkPortals(props: ReactMarkPortalsProps) {
    if (props.markHostStore) {
      capturedMarkHostStore = props.markHostStore;
    }
    return createElement(ReactMarkPortals, props);
  }
  const observerExt = provide(markViewFacet, {
    mark: '__formal_mark_store_observer__',
    placement: 'custom-leaf' as const,
    runtime: {
      ReactMarkPortals: ObservingReactMarkPortals,
      buildLeafSpecFn: buildNativeLeafSpecFn,
    },
  });

  const editor = createEditor({
    initialValue: [
      {
        children: [{ highlight: 'yellow', text: 'marked' }, { text: ' plain' }],
        type: 'paragraph',
      },
    ],
    plugins: [ParagraphPlugin, observerExt, markExt],
  });

  // 1. Valid SSR getServerSnapshot: renderToString must NEVER query DOM
  const poisonedEditable = {
    querySelectorAll() {
      throw new Error('F-04 SSR violation: getServerSnapshot queried DOM');
    },
  } as unknown as HTMLElement;
  const ssrMarkHtml = renderToString(
    createElement(ReactMarkPortals, {
      editable: poisonedEditable,
      editor,
      readOnly: false,
    })
  );
  assert.equal(
    ssrMarkHtml,
    '',
    'ReactMarkPortals SSR getServerSnapshot must return empty snapshot'
  );

  const ssrFullHtml = renderToString(
    createElement(Plate, { editor }, createElement(PlateView))
  );
  assert.ok(
    ssrFullHtml.includes('marked'),
    'SSR PlateView with markView must render cleanly'
  );

  // 2. Zero MutationObserver added by ReactMarkPortals + flush-pushed sync across mount,
  //    readOnly flush, and doc mutations
  const OrigMO = globalThis.MutationObserver;
  let moInstantiations = 0;
  const SpyMutationObserver = new Proxy(OrigMO, {
    construct(target, argArray, newTarget) {
      moInstantiations += 1;
      return Reflect.construct(target, argArray, newTarget);
    },
  });
  (globalThis as Record<string, unknown>).MutationObserver =
    SpyMutationObserver;

  // Baseline MutationObserver count for plain PlateView without markView (reconciler DOM observer)
  const baseEditor = createParagraphEditor('plain');
  const baseContainer = makeContainer();
  const baseRoot = createRoot(baseContainer);
  let baselineMo = 0;
  try {
    act(() => {
      baseRoot.render(
        createElement(Plate, { editor: baseEditor }, createElement(PlateView))
      );
    });
    baselineMo = moInstantiations;
  } finally {
    cleanupRoot(baseRoot, baseContainer);
  }

  // Standalone ReactMarkPortals mount must instantiate 0 MutationObservers
  moInstantiations = 0;
  const standaloneHost = makeContainer();
  const standaloneMount = makeContainer();
  const standaloneRoot = createRoot(standaloneMount);
  try {
    act(() => {
      standaloneRoot.render(
        createElement(ReactMarkPortals, {
          editable: standaloneHost,
          editor,
          readOnly: false,
        })
      );
    });
    assert.equal(
      moInstantiations,
      0,
      `standalone ReactMarkPortals must instantiate 0 MutationObservers (got ${moInstantiations})`
    );
  } finally {
    cleanupRoot(standaloneRoot, standaloneMount);
    standaloneHost.remove();
  }

  moInstantiations = 0;
  const container = makeContainer();
  const root = createRoot(container);
  let mountedHandle: { readonly flush: () => void } | null = null;
  try {
    act(() => {
      root.render(
        createElement(
          Plate,
          { editor },
          createElement(PlateView, {
            onMounted: (h) => {
              mountedHandle = h;
            },
          })
        )
      );
    });
    const editable = container.querySelector<HTMLElement>(
      '[data-editor="true"]'
    );
    assert.ok(editable);
    assert.ok(
      capturedMarkHostStore,
      'PlateView must supply real markHostStore to ReactMarkPortals'
    );
    const markHostStore: MarkHostStoreLike = capturedMarkHostStore;
    const readStoreHostCount = () => markHostStore.getSnapshot().hosts.length;

    const portals1 = editable.querySelectorAll(
      '[data-react-mark-portal="true"]'
    );
    recordDrained(rows, readStoreHostCount(), String(portals1.length));
    assert.equal(
      portals1.length,
      1,
      'initial markView portal must mount via flush-pushed markHostStore'
    );
    assert.equal(portals1[0]?.getAttribute('data-highlight-val'), 'yellow');

    // Reconciler flush WITHOUT docChanged (e.g., readOnly toggle + explicit handle.flush())
    act(() => {
      EDITOR_INTERNALS.get(editor)?.setViewFlags?.({ readOnly: true });
      mountedHandle?.flush();
    });
    const portalsAfterRo = editable.querySelectorAll(
      '[data-react-mark-portal="true"]'
    );
    recordDrained(rows, readStoreHostCount(), String(portalsAfterRo.length));
    assert.equal(
      portalsAfterRo.length,
      1,
      'mark portal must stay synced across non-docChanged flush'
    );

    // Restore editable before committing mark removal so DOMHostPort clears readOnly first
    act(() => {
      EDITOR_INTERNALS.get(editor)?.setViewFlags?.({ readOnly: false });
    });
    act(() => {
      editor.tx((tx) => {
        tx.setLeafMarks([0, 0], { highlight: undefined });
      });
    });
    const portalsRemoved = editable.querySelectorAll(
      '[data-react-mark-portal="true"]'
    );
    recordDrained(rows, readStoreHostCount(), String(portalsRemoved.length));
    assert.equal(
      portalsRemoved.length,
      0,
      `removing mark must unmount ReactMarkPortals host (leaf=${JSON.stringify(childrenGet(editor)[0])}, html=${editable.innerHTML})`
    );

    // Re-add mark via doc commit
    act(() => {
      editor.tx((tx) => {
        tx.setLeafMarks([0, 0], { highlight: 'green' });
      });
    });
    const portalsReadded = editable.querySelectorAll(
      '[data-react-mark-portal="true"]'
    );
    recordDrained(rows, readStoreHostCount(), String(portalsReadded.length));
    assert.equal(
      portalsReadded.length,
      1,
      're-adding mark must remount ReactMarkPortals host'
    );
    assert.equal(
      portalsReadded[0]?.getAttribute('data-highlight-val'),
      'green'
    );

    assert.equal(
      moInstantiations - baselineMo,
      0,
      `ReactMarkPortals must add 0 MutationObservers beyond baseline DOM reconciler (baseline=${baselineMo}, observed=${moInstantiations})`
    );
  } finally {
    if (rows.length > 0) {
      traces.push({
        artifact: 'plate-f04-mark-host-store',
        id: 'F-04',
        projection: 'identity-string',
        rows,
      });
    }
    (globalThis as Record<string, unknown>).MutationObserver = OrigMO;
    cleanupRoot(root, container);
  }

  return `0 MutationObservers + flush-pushed sync across ${rows.length} drained frames + real markHostStore snapshots + SSR getServerSnapshot safe`;
}

// F-05: usePluginState inline selector stability (0 infinite re-render loops).
function checkF05(traces: StoreTraceRecord[]): string {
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

// F-06: onSyncHoles notification + pin ref-counting
// (selection | composition | focus | drag | widget)
// + hysteresis without park/hydrate livelock.
function checkF06(): string {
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

// F-07: useLiveNodePath SSR getServerSnapshot parity.
function checkF07(): string {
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

async function main() {
  const expectedReact = process.argv
    .find((a) => a.startsWith('--expected-react='))
    ?.slice('--expected-react='.length);
  if (expectedReact && React.version !== expectedReact) {
    const mismatchMsg = `React version mismatch: expected ${expectedReact}, resolved ${React.version}`;
    if (process.argv.includes('--json')) {
      process.stdout.write(
        `${JSON.stringify({
          elapsedMs: 0,
          error: mismatchMsg,
          pass: false,
          reactVersion: React.version,
          results: [],
          storeTraces: [],
        })}\n`
      );
    } else {
      console.error(`[plate-react-trace-suite] ${mismatchMsg}`);
    }
    process.exitCode = 1;
    return;
  }

  const traces: StoreTraceRecord[] = [];
  const checks: ReadonlyArray<{
    readonly fn: () => Promise<string> | string;
    readonly id: string;
    readonly name: string;
  }> = [
    {
      fn: () => checkF01(),
      id: 'F-01',
      name: 'Activity hide->reveal reviveEditorView + StrictMode double-mount cleanup',
    },
    {
      fn: () => checkF02(traces),
      id: 'F-02',
      name: 'NOOP_SUB / readOnly updates across concurrent transitions',
    },
    {
      fn: () => checkF03(),
      id: 'F-03',
      name: 'First-publication consistency (R-408) + StrictMode SSR hydration',
    },
    {
      fn: () => checkF04(traces),
      id: 'F-04',
      name: 'ReactMarkPortals flush-pushed sync (0 MutationObserver) + SSR getServerSnapshot',
    },
    {
      fn: () => checkF05(traces),
      id: 'F-05',
      name: 'usePluginState inline selector Object.is stability',
    },
    {
      fn: () => checkF06(),
      id: 'F-06',
      name: 'onSyncHoles notification + 5 pin classes + park/hydrate hysteresis',
    },
    {
      fn: () => checkF07(),
      id: 'F-07',
      name: 'useLiveNodePath SSR getServerSnapshot parity',
    },
  ];

  const results: InvariantResult[] = [];
  const suiteStart = performance.now();
  for (const check of checks) {
    const t0 = performance.now();
    try {
      const detail = await check.fn();
      await waitMicrotasks();
      results.push({
        detail,
        elapsedMs: Math.round(performance.now() - t0),
        id: check.id,
        name: check.name,
        pass: true,
      });
    } catch (error) {
      results.push({
        detail: error instanceof Error ? error.message : String(error),
        elapsedMs: Math.round(performance.now() - t0),
        id: check.id,
        name: check.name,
        pass: false,
      });
    }
  }

  const pass = results.every((r) => r.pass);
  const payload = {
    elapsedMs: Math.round(performance.now() - suiteStart),
    pass,
    reactVersion: React.version,
    results,
    storeTraces: traces,
  };

  if (process.argv.includes('--json')) {
    process.stdout.write(`${JSON.stringify(payload)}\n`);
  } else {
    console.log(
      `[plate-react-trace-suite] React ${payload.reactVersion} (${payload.elapsedMs}ms): ${pass ? 'PASS' : 'FAIL'}`
    );
    for (const r of results) {
      console.log(
        `  ${r.pass ? 'PASS' : 'FAIL'} ${r.id} (${r.elapsedMs}ms) ${r.name}: ${r.detail}`
      );
    }
  }

  process.exitCode = pass ? 0 : 1;
}

await main();
