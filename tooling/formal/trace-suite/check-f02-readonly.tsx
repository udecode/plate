import assert from 'node:assert/strict';

import React, {
  createElement,
  startTransition,
  Suspense,
  use,
  useLayoutEffect,
  useState,
} from 'react';
import { createRoot } from 'react-dom/client';

import { nodeSchema } from '../../../packages/platejs/src/core';
import { mountsOf } from '../../../packages/platejs/src/dom/mount';
import { Plate } from '../../../packages/platejs/src/react/context';
import {
  type EditorElementProps,
  nodeView,
} from '../../../packages/platejs/src/react/elements';
import { PlateView } from '../../../packages/platejs/src/react/plate-view';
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

// F-02: editor.readOnly updates never dropped or torn across concurrent transitions.
// Uses real useEditorReadOnly() hook snapshots + PlateView DOM (contentEditable +
// nodeView portal readOnly button) under a suspended startTransition and replays
// the captured store trace through @0no-co/react-tla replayStoreTrace.
export async function checkF02(traces: StoreTraceRecord[]): Promise<string> {
  const RoCardWidget = ({ children }: EditorElementProps) => {
    const readOnly = useEditorReadOnly();
    return createElement(
      'div',
      {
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

  const RoCardPlugin = definePlugin({
    build: () => [
      ...nodeSchema({ type: 'ro-card' }, 'ro-card'),
      nodeView({ component: RoCardWidget, type: 'ro-card' }),
    ],
    key: 'ro-card',
  });
  const editor = createEditor({
    initialValue: [{ children: [{ text: 'readonly-race' }], type: 'ro-card' }],
    plugins: [ParagraphPlugin, RoCardPlugin],
  });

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
      createElement(PlateView, { 'data-formal-editable': 'true' }),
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
      '[data-formal-editable="true"]'
    );
    assert.ok(editable, 'PlateView must mount [data-formal-editable="true"]');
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

    // Trigger external editor.readOnly=true inside a suspended startTransition:
    // useSyncExternalStore MUST force a SyncLane React render so both contentEditable
    // AND React widget portals flip synchronously with zero tearing.
    const pending1 = new Promise<void>((resolve) => {
      resolve1 = resolve;
    });
    act(() => {
      startTransition(() => {
        setPending(pending1);
        editor.readOnly = true;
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
      'PlateView widget portal readOnly must flip to "true" synchronously during suspended transition'
    );
    assert.equal(
      duringRo.btnDisabled,
      true,
      'widget edit button must disable synchronously when readOnly=true'
    );

    await act(async () => {
      resolve1?.();
      resolve1 = null;
      setPending(null);
      await pending1;
    });

    // Toggle back to editable
    act(() => {
      editor.readOnly = false;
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

    // Second suspended transition flipping readOnly=true again
    const pending2 = new Promise<void>((resolve) => {
      resolve2 = resolve;
    });
    act(() => {
      startTransition(() => {
        setPending(pending2);
        editor.readOnly = true;
      });
    });
    const duringRo2 = readSurfaceState(container, editable);
    recordDrained(rows, duringRo2.hookRo, duringRo2.text);
    assert.equal(duringRo2.hookRo, true);
    assert.equal(duringRo2.ce, 'false');
    assert.equal(duringRo2.widgetRo, 'true');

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
    mountsOf(editor).size,
    0,
    'PlateView unmount must clean up mounted view'
  );
  editor.destroy();

  return `readOnly converged synchronously across ${rows.length} drained frames via real useEditorReadOnly() + widget portal DOM`;
}
