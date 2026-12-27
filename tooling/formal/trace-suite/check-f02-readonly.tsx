import assert from 'node:assert/strict';

import React, {
  createElement,
  startTransition,
  Suspense,
  use,
  useContext,
  useLayoutEffect,
  useState,
} from 'react';
import { createRoot } from 'react-dom/client';

import { nodeSchema } from '../../../packages/platejs/src/core';
import { EDITOR_INTERNALS } from '../../../packages/platejs/src/core/commit-pipeline';
import { getMountedViewsForEditor } from '../../../packages/platejs/src/dom/drag-registry';
import { Plate } from '../../../packages/platejs/src/react/plate';
import { PlateView } from '../../../packages/platejs/src/react/plate-view';
import { nodeView } from '../../../packages/platejs/src/react/plate-view-nodes';
import { EditorReadOnlyContext } from '../../../packages/platejs/src/react/plate-view-shared';
import { useEditorReadOnly } from '../../../packages/platejs/src/react/selectors';
import {
  createEditor,
  definePlugin,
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

// F-02: NOOP_SUB / readOnly updates never dropped across concurrent transitions.
// Uses real useEditorReadOnly() hook snapshots + PlateView DOM (contentEditable +
// nodeView portal readOnly prop) under a suspended startTransition so NOOP_SUB
// causes genuine React-vs-DOM tearing caught by BOTH observable DOM assertions
// AND @0no-co/react-tla replayStoreTrace.
export async function checkF02(traces: StoreTraceRecord[]): Promise<string> {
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
