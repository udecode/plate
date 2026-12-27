import assert from 'node:assert/strict';

import React, { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';

import { provide } from '../../../packages/platejs/src/core';
import { EDITOR_INTERNALS } from '../../../packages/platejs/src/core/commit-pipeline';
import {
  buildNativeLeafSpecFn,
  markView,
  markViewFacet,
  ReactMarkPortals,
  type ReactMarkPortalsProps,
} from '../../../packages/platejs/src/react/marks';
import { Plate } from '../../../packages/platejs/src/react/plate';
import { PlateView } from '../../../packages/platejs/src/react/plate-view';
import type { MarkHostStoreLike } from '../../../packages/platejs/src/react/plate-view-shared';
import {
  childrenGet,
  createEditor,
  ParagraphPlugin,
} from '../../../packages/platejs/src/subpaths/root';
import {
  act,
  cleanupRoot,
  createParagraphEditor,
  makeContainer,
  recordDrained,
  type StoreTraceRecord,
  type TraceRow,
} from './helpers';

// F-04: ReactMarkPortals flush-pushed sync (0 MutationObserver)
// + valid SSR getServerSnapshot.
export function checkF04(traces: StoreTraceRecord[]): string {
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
