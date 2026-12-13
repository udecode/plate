/**
 * Zero-baseline formal invariant checker for the `runtime` scope:
 *   1. Single `selectionchange` transport in `packages/plitejs/src/react/editable/`
 *      (only `selection-change-listener.ts` may register raw `selectionchange`,
 *      and `attachEditableVisualViewportResizeListener` routes solely through
 *      `subscribeSelectionChange`).
 *   2. Global lifecycle listeners (`attachEditableGlobalDragLifecycleListeners`,
 *      `attachEditableOutsideFocusBoundaryListener`, and
 *      `attachEditableVisualViewportResizeListener`) rebind cleanly across
 *      `subscribeRootChange` document/iframe swaps and leave zero leaked listeners.
 *   3. Unified `visualViewport` shrink baseline (listener and `isVisualViewportShrunk`
 *      agree on `clientHeight` when `innerHeight !== clientHeight`).
 *   4. No module-level mutable `pendingProjectedDrag` singleton in
 *      `packages/plitejs/src/react/editable/` (per-`Document` WeakMap isolation).
 *   5. Mounted-DOM cross-view Lens <-> Canonical coordinate parity when a writable
 *      lens starts past canonical block `[0]` (`getLiveSelection`, `getFragment`,
 *      `DOMEditor.resolveDOMNode`, `DOMEditor.resolveNode`, `resolveRawDOMPoint`,
 *      `resolveRawDOMRange`, `resolvePoint`, `resolveRange`, and `editor.api.dom`).
 *
 * Run:
 *   pnpm check:runtime-invariants
 *   pnpm check:runtime-invariants --light
 *   pnpm check:runtime-invariants --case='<id>'
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { JSDOM } from 'jsdom';

import { assertCalibration, assertReached } from './oracle-assertions';

const args = process.argv.slice(2);
const isLight = args.includes('--light');
const caseArg = args.find((arg) => arg.startsWith('--case='));
const selectedCase = caseArg ? caseArg.slice('--case='.length) : null;

const jsdom = new JSDOM('<!doctype html><html><body></body></html>', {
  url: 'https://platejs.test/',
});
const { window: domWindow } = jsdom;

const installDOMGlobals = () => {
  const bindings: Record<string, unknown> = {
    CustomEvent: domWindow.CustomEvent,
    Document: domWindow.Document,
    DocumentFragment: domWindow.DocumentFragment,
    Element: domWindow.Element,
    Event: domWindow.Event,
    HTMLElement: domWindow.HTMLElement,
    HTMLInputElement: domWindow.HTMLInputElement,
    HTMLTableRowElement: domWindow.HTMLTableRowElement,
    HTMLTextAreaElement: domWindow.HTMLTextAreaElement,
    KeyboardEvent: domWindow.KeyboardEvent,
    MouseEvent: domWindow.MouseEvent,
    MutationObserver: domWindow.MutationObserver,
    Node: domWindow.Node,
    NodeFilter: domWindow.NodeFilter,
    Range: domWindow.Range,
    Selection: domWindow.Selection,
    ShadowRoot: domWindow.ShadowRoot,
    Text: domWindow.Text,
    document: domWindow.document,
    navigator: domWindow.navigator,
    requestAnimationFrame: (cb: FrameRequestCallback) =>
      setTimeout(() => cb(Date.now()), 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    window: domWindow,
  };

  for (const [key, value] of Object.entries(bindings)) {
    if (value !== undefined) {
      Object.defineProperty(globalThis, key, {
        configurable: true,
        value,
        writable: true,
      });
    }
  }
};

installDOMGlobals();

const React = await import('react');
const { flushSync } = await import('react-dom');
const { createRoot } = await import('react-dom/client');
const {
  createEditorView,
  defineLens,
  definePlugin,
  defineRecordLens,
  defineRecordSet,
  EditorLensError,
  property,
  schema,
  SelectionApi,
} = await import('../src/index');
const { authored } = await import('../src/authored/index');
const { createEditor, EditorContent, EditorRoot, useEditor } =
  await import('../src/react/index');
const { getFragment } = await import('../src/core/get-fragment');
const {
  getLensRuntimeHost,
  getViewLensSession,
  translateSelectionBetweenViews,
} = await import('../src/core/lens-host');
const { verifyLensWritableBlock } =
  await import('../src/sync/server/lens-reservation');
const { setEditorLifecycleErrorSink } =
  await import('../src/core/lifecycle-error');
const { getOwnerStore } = await import('../src/core/owner-store');
const { getLiveSelection } = await import('../src/core/state-live-queries');
const { DOMEditor } = await import('../src/dom/internal');
const { beginDragSession, readDragSession } =
  await import('../src/dom/utils/drag-session');
const { publishDropIndicator, readDropIndicator } =
  await import('../src/dom/utils/drop-indicator');
const { EditableDOMRuntime } =
  await import('../src/react/editable/editable-dom-runtime');
const { getMountedEditableDOMRuntime } =
  await import('../src/react/editable/mounted-dom-runtimes');
const { attachEditableVisualViewportResizeListener, isVisualViewportShrunk } =
  await import('../src/react/editable/visual-viewport-scroll');
const { connectEditableRootGlobalLifecycle } =
  await import('../src/react/editable/runtime-root-lifecycle');

const EDITABLE_SRC_DIR = resolve(import.meta.dir, '../src/react/editable');

const failures: Array<{ detail: string; id: string }> = [];
let passedCases = 0;

const runCase = async (id: string, fn: () => Promise<void> | void) => {
  if (selectedCase && id !== selectedCase) return;
  try {
    await fn();
    passedCases += 1;
  } catch (error) {
    failures.push({
      detail:
        error instanceof Error ? (error.stack ?? error.message) : String(error),
      id,
    });
  }
};

const flushTimers = (ms = 25) =>
  new Promise<void>((resolveTimer) => {
    setTimeout(resolveTimer, ms);
  });

const assertCanonicalPointParity = (
  resolved: { offset: number; path: readonly number[] } | null,
  expectedPath: readonly number[],
  expectedOffset: number
) => {
  assert.ok(resolved, 'canonical-point-parity: expected resolved point');
  assert.deepEqual(
    resolved.path,
    expectedPath,
    'canonical-point-parity: path mismatch'
  );
  assert.equal(
    resolved.offset,
    expectedOffset,
    'canonical-point-parity: offset mismatch'
  );
};

// 1. Single selectionchange transport + zero raw selectionchange listeners outside selection-change-listener.ts
await runCase('single-selectionchange-transport', () => {
  const sourceFiles = readdirSync(EDITABLE_SRC_DIR).filter(
    (name) =>
      (name.endsWith('.ts') || name.endsWith('.tsx')) &&
      !name.includes('.spec.') &&
      !name.includes('.test.')
  );
  const offenders: string[] = [];

  // Only `selection-change-listener.ts` (the single per-document mount transport)
  // and `android-composition.ts` (transient capture-phase guard active only
  // during an open Android IME composition) may register `selectionchange`.
  const ALLOWED_SELECTIONCHANGE_FILES = new Set([
    'android-composition.ts',
    'selection-change-listener.ts',
  ]);

  for (const name of sourceFiles) {
    if (ALLOWED_SELECTIONCHANGE_FILES.has(name)) continue;
    const content = readFileSync(join(EDITABLE_SRC_DIR, name), 'utf-8');

    if (/addEventListener\(\s*['"]selectionchange['"]/.test(content)) {
      offenders.push(name);
    }
  }

  assert.deepEqual(
    offenders,
    [],
    `Raw addEventListener('selectionchange') found outside selection-change-listener.ts: ${offenders.join(', ')}`
  );
  assertReached('single-selectionchange-source-scan', sourceFiles.length > 10);

  // Runtime proof: attachEditableVisualViewportResizeListener registers 0 raw document selectionchange listeners.
  const vvListeners = new Map<string, Set<EventListener>>();
  const fakeVV = {
    addEventListener: (type: string, fn: EventListener) => {
      const set = vvListeners.get(type) ?? new Set<EventListener>();

      set.add(fn);
      vvListeners.set(type, set);
    },
    height: 800,
    offsetLeft: 0,
    offsetTop: 0,
    pageLeft: 0,
    pageTop: 0,
    removeEventListener: (type: string, fn: EventListener) => {
      vvListeners.get(type)?.delete(fn);
    },
    scale: 1,
    width: 390,
  };
  const prevVV = Object.getOwnPropertyDescriptor(domWindow, 'visualViewport');

  Object.defineProperty(domWindow, 'visualViewport', {
    configurable: true,
    value: fakeVV,
  });

  let rawSelectionChangeAdds = 0;
  const origDocAdd = domWindow.document.addEventListener.bind(
    domWindow.document
  );

  domWindow.document.addEventListener = ((
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions
  ) => {
    if (type === 'selectionchange') rawSelectionChangeAdds += 1;
    origDocAdd(type, listener, options);
  }) as typeof domWindow.document.addEventListener;

  let subscribedNotify: (() => void) | null = null;
  const editor = createEditor({
    initialValue: [{ children: [{ text: 'hello' }], type: 'p' }],
  });
  const root = domWindow.document.createElement('div');

  domWindow.document.body.append(root);
  const detach = attachEditableVisualViewportResizeListener({
    editor: editor as never,
    readOnly: false,
    rootRef: { current: root },
    scrollSelectionIntoView: () => {},
    subscribeSelectionChange: (listener) => {
      subscribedNotify = listener;
      return () => {
        subscribedNotify = null;
      };
    },
    targetDocument: domWindow.document,
  });

  try {
    assert.equal(rawSelectionChangeAdds, 0);
    assertReached(
      'visual-viewport-subscribed-shared-selectionchange',
      subscribedNotify !== null
    );
  } finally {
    detach();
    domWindow.document.addEventListener = origDocAdd;
    root.remove();
    editor.destroy();
    if (prevVV) {
      Object.defineProperty(domWindow, 'visualViewport', prevVV);
    } else {
      delete (domWindow as unknown as Record<string, unknown>).visualViewport;
    }
  }
});

// 2. Root-swap / iframe global lifecycle rebinding (drag, outside-focus, and visualViewport)
await runCase('root-swap-global-drag-rebind', async () => {
  const editor = createEditor({
    initialValue: [{ children: [{ text: 'iframe drag' }], type: 'p' }],
  });
  const runtime = new EditableDOMRuntime({ editor: editor as never });
  const disconnect = runtime.connect();
  const docA = domWindow.document;
  const iframeDom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'https://iframe.platejs.test/',
  });
  const docB = iframeDom.window.document;
  const rootA = docA.createElement('div');
  const rootB = docB.createElement('div');

  docA.body.append(rootA);
  docB.body.append(rootB);

  const makeMockVV = () => {
    const resizeListeners = new Set<EventListener>();

    return {
      addEventListener: (type: string, fn: EventListener) => {
        if (type === 'resize') resizeListeners.add(fn);
      },
      count: () => resizeListeners.size,
      height: 800,
      offsetLeft: 0,
      offsetTop: 0,
      pageLeft: 0,
      pageTop: 0,
      removeEventListener: (type: string, fn: EventListener) => {
        if (type === 'resize') resizeListeners.delete(fn);
      },
      scale: 1,
      width: 390,
    };
  };
  const vvA = makeMockVV();
  const vvB = makeMockVV();
  const prevVVA = Object.getOwnPropertyDescriptor(domWindow, 'visualViewport');

  Object.defineProperty(domWindow, 'visualViewport', {
    configurable: true,
    value: vvA,
  });
  Object.defineProperty(iframeDom.window, 'visualViewport', {
    configurable: true,
    value: vvB,
  });

  const host = docA.createElement('div');

  docA.body.append(host);
  const reactRoot = createRoot(host);

  const Harness = () => {
    React.useEffect(
      () =>
        connectEditableRootGlobalLifecycle({
          getReadOnly: () => false,
          runtime,
          scrollSelectionIntoView: () => {},
        }),
      []
    );
    return null;
  };

  try {
    runtime.setRoot(rootA);
    runtime.ensureInteractive();
    flushSync(() => {
      reactRoot.render(React.createElement(Harness));
    });
    await flushTimers(15);

    // Drag, outside-focus, and visualViewport listeners bound on docA.
    runtime.state.isDraggingInternally = true;
    docA.dispatchEvent(new domWindow.Event('dragend'));
    assert.equal(runtime.state.isDraggingInternally, false);
    assert.equal(vvA.count(), 1);
    assert.equal(vvB.count(), 0);
    runtime.state.outsideFocusBoundarySettleUntil = 0;
    docA.body.dispatchEvent(
      new domWindow.MouseEvent('mousedown', { bubbles: true })
    );
    assert.ok(runtime.state.outsideFocusBoundarySettleUntil > 0);
    assertReached('global-drag-bound-docA', true);

    // Swap root into docB (iframe) -> subscribeRootChange rebinds all 3 lifecycle listeners from docA to docB.
    runtime.setRoot(rootB);
    await flushTimers(15);

    runtime.state.isDraggingInternally = true;
    docA.dispatchEvent(new domWindow.Event('dragend'));
    assert.equal(
      runtime.state.isDraggingInternally,
      true,
      'stale docA dragend must not fire after root moved to docB'
    );

    docB.dispatchEvent(new iframeDom.window.Event('dragend'));
    assert.equal(
      runtime.state.isDraggingInternally,
      false,
      'docB dragend must reset isDraggingInternally after root swap'
    );
    assert.equal(
      vvA.count(),
      0,
      'docA visualViewport listener must detach on root swap'
    );
    assert.equal(
      vvB.count(),
      1,
      'docB visualViewport listener must attach on root swap'
    );
    runtime.state.outsideFocusBoundarySettleUntil = 0;
    docA.body.dispatchEvent(
      new domWindow.MouseEvent('mousedown', { bubbles: true })
    );
    assert.equal(
      runtime.state.outsideFocusBoundarySettleUntil,
      0,
      'stale docA outside mousedown must not arm settle window after root swap'
    );
    docB.body.dispatchEvent(
      new iframeDom.window.MouseEvent('mousedown', { bubbles: true })
    );
    assert.ok(
      runtime.state.outsideFocusBoundarySettleUntil > 0,
      'docB outside mousedown must arm settle window after root swap'
    );
    assertReached('global-drag-rebound-docB', true);

    // Unmount detaches all docB listeners completely.
    reactRoot.unmount();
    await flushTimers(15);
    runtime.state.isDraggingInternally = true;
    docB.dispatchEvent(new iframeDom.window.Event('dragend'));
    assert.equal(runtime.state.isDraggingInternally, true);
    assert.equal(vvB.count(), 0);
    assertReached('global-drag-detached-on-unmount', true);
  } finally {
    disconnect();
    rootA.remove();
    host.remove();
    editor.destroy();
    if (prevVVA) {
      Object.defineProperty(domWindow, 'visualViewport', prevVVA);
    } else {
      delete (domWindow as unknown as Record<string, unknown>).visualViewport;
    }
  }
});

// 2b. Cold root drag teardown & cold dragenter wake
await runCase('cold-drag-teardown-and-dragenter-wake', async () => {
  const doc = domWindow.document;
  const editor = createEditor({
    initialValue: [{ children: [{ text: 'cold drag' }], type: 'p' }],
  });
  const runtime = new EditableDOMRuntime({ editor: editor as never });
  const disconnect = runtime.connect();
  const rootEl = doc.createElement('div');
  const host = doc.createElement('div');

  doc.body.append(rootEl, host);
  const reactRoot = createRoot(host);

  const Harness = () => {
    React.useEffect(
      () =>
        connectEditableRootGlobalLifecycle({
          getReadOnly: () => true,
          runtime,
          scrollSelectionIntoView: () => {},
        }),
      []
    );
    return null;
  };

  try {
    runtime.setRoot(rootEl);
    flushSync(() => {
      reactRoot.render(React.createElement(Harness));
    });
    await flushTimers(15);

    const store = new Map<string, string>();
    const fakeTransfer = {
      clearData: () => store.clear(),
      getData: (type: string) => store.get(type) ?? '',
      setData: (type: string, value: string) => {
        store.set(type, value);
      },
      get types() {
        return [...store.keys()];
      },
    };

    const started = beginDragSession({
      copyOnly: true,
      dataTransfer: fakeTransfer as never,
      document: doc,
      draggedBlock: true,
      source: { keys: ['k0' as never], kind: 'nodes' },
      sourceEditor: editor as never,
    });

    assert.ok(started, 'cold root drag session must start');
    assert.ok(
      readDragSession(doc, fakeTransfer),
      'cold root drag session must be readable before teardown'
    );
    publishDropIndicator(editor, {
      axis: 'y',
      edge: 'before',
      key: 'k0' as never,
      line: { height: 0, width: 100, x: 0, y: 10 },
    });
    assert.ok(readDropIndicator(editor));

    // Unmount while still cold -> must clear source-owned drag session and drop indicator.
    reactRoot.unmount();
    await flushTimers(15);
    assert.equal(
      readDragSession(doc, fakeTransfer),
      null,
      'cold root teardown must clear source-owned drag session'
    );
    assert.equal(
      readDropIndicator(editor),
      null,
      'cold root teardown must clear drop indicator'
    );
    assertReached('cold-drag-teardown-cleared', true);

    // Cold dragenter wakes the root and attaches global dragend listener.
    const host2 = doc.createElement('div');

    doc.body.append(host2);
    const reactRoot2 = createRoot(host2);

    try {
      flushSync(() => {
        reactRoot2.render(React.createElement(Harness));
      });
      await flushTimers(15);

      rootEl.dispatchEvent(new domWindow.Event('dragenter', { bubbles: true }));
      runtime.state.isDraggingInternally = true;
      doc.dispatchEvent(new domWindow.Event('dragend'));
      assert.equal(
        runtime.state.isDraggingInternally,
        false,
        'cold dragenter must wake interactive global drag lifecycle listeners'
      );
      assertReached('cold-dragenter-woke-lifecycle', true);
    } finally {
      reactRoot2.unmount();
      host2.remove();
    }
  } finally {
    disconnect();
    rootEl.remove();
    host.remove();
    editor.destroy();
  }
});

// 3. Unified visualViewport shrink baseline agreement when innerHeight !== clientHeight
await runCase('visual-viewport-unified-baseline', () => {
  const prevVV = Object.getOwnPropertyDescriptor(domWindow, 'visualViewport');
  const prevClientHeight = Object.getOwnPropertyDescriptor(
    domWindow.document.documentElement,
    'clientHeight'
  );
  const prevInnerHeight = Object.getOwnPropertyDescriptor(
    domWindow,
    'innerHeight'
  );

  const fakeVV = {
    addEventListener: () => {},
    height: 760,
    offsetLeft: 0,
    offsetTop: 0,
    pageLeft: 0,
    pageTop: 0,
    removeEventListener: () => {},
    scale: 1,
    width: 390,
  };

  Object.defineProperty(domWindow, 'visualViewport', {
    configurable: true,
    value: fakeVV,
  });
  Object.defineProperty(domWindow, 'innerHeight', {
    configurable: true,
    value: 844,
  });
  Object.defineProperty(domWindow.document.documentElement, 'clientHeight', {
    configurable: true,
    value: 760,
  });

  const el = domWindow.document.createElement('div');

  domWindow.document.body.append(el);

  try {
    // vv.height (760) === clientHeight (760) < innerHeight (844): NOT shrunk!
    assert.equal(isVisualViewportShrunk(el), false);
    fakeVV.height = 420;
    assert.equal(isVisualViewportShrunk(el), true);

    const vvSource = readFileSync(
      join(EDITABLE_SRC_DIR, 'visual-viewport-scroll.ts'),
      'utf-8'
    );
    const baselineCalls =
      vvSource.match(/getVisualViewportBaselineHeight\(/g)?.length ?? 0;

    assert.equal(
      baselineCalls >= 2,
      true,
      `visual-viewport-scroll.ts must share getVisualViewportBaselineHeight across both shrink check and resize listener (found ${baselineCalls} calls)`
    );
    assertReached('visual-viewport-baseline-agreed', true);
  } finally {
    el.remove();
    if (prevVV) Object.defineProperty(domWindow, 'visualViewport', prevVV);
    else {
      delete (domWindow as unknown as Record<string, unknown>).visualViewport;
    }
    if (prevClientHeight) {
      Object.defineProperty(
        domWindow.document.documentElement,
        'clientHeight',
        prevClientHeight
      );
    } else {
      delete (
        domWindow.document.documentElement as unknown as Record<string, unknown>
      ).clientHeight;
    }
    if (prevInnerHeight) {
      Object.defineProperty(domWindow, 'innerHeight', prevInnerHeight);
    }
  }
});

// 4. No module-level mutable projected-drag singletons across react/editable
await runCase('no-module-global-projected-drag', () => {
  const sourceFiles = readdirSync(EDITABLE_SRC_DIR).filter(
    (name) =>
      (name.endsWith('.ts') || name.endsWith('.tsx')) &&
      !name.includes('.spec.') &&
      !name.includes('.test.')
  );
  const offenders: string[] = [];

  for (const name of sourceFiles) {
    const content = readFileSync(join(EDITABLE_SRC_DIR, name), 'utf-8');

    if (/^let\s+\w*projectedDrag\w*\b/im.test(content)) {
      offenders.push(name);
    }
  }

  assert.deepEqual(
    offenders,
    [],
    `Top-level mutable projected drag state found in: ${offenders.join(', ')}`
  );
  const controller = readFileSync(
    join(EDITABLE_SRC_DIR, 'root-interaction-controller.ts'),
    'utf-8'
  );

  assert.equal(
    /new WeakMap<Document,\s*PendingProjectedDrag>/.test(controller),
    true,
    'root-interaction-controller.ts must hold projected drag state in WeakMap<Document, PendingProjectedDrag>'
  );
  assertReached('per-document-projected-drag-verified', true);
});

// 5. Mounted-DOM Cross-View Lens <-> Canonical DOMEditor & getFragment parity (lens starts past canonical [0])
await runCase('mounted-lens-past-zero-dom-and-fragment-parity', async () => {
  const audiencePlugin = definePlugin('test-audience-runtime', {
    schema: {
      elements: {
        p: schema.element.textBlock({
          properties: {
            audience: property.string(),
          },
        }),
      },
      root: schema.content.type('p', { default: { type: 'p' }, min: 1 }),
    },
  });

  const publicLens = defineLens({
    blocks: {
      where: (block) => (block as { audience?: string }).audience === 'public',
    },
  });

  const owner = createEditor({
    initialValue: [
      {
        audience: 'secret',
        children: [{ text: 'HiddenZero' }],
        id: 'h0',
        type: 'p',
      },
      {
        audience: 'secret',
        children: [{ text: 'HiddenOne' }],
        id: 'h1',
        type: 'p',
      },
      {
        audience: 'public',
        children: [{ text: 'SlideTwo' }],
        id: 'p2',
        type: 'p',
      },
      {
        audience: 'secret',
        children: [{ text: 'HiddenThree' }],
        id: 'h3',
        type: 'p',
      },
      {
        audience: 'public',
        children: [{ text: 'SlideFour' }],
        id: 'p4',
        type: 'p',
      },
    ],
    plugins: [audiencePlugin],
  });

  const lensView = createEditorView(owner, { lens: publicLens });
  let mountedLensView: typeof lensView | null = null;
  const CaptureView = ({
    onView,
  }: {
    onView: (view: typeof lensView) => void;
  }) => {
    const view = useEditor() as typeof lensView;

    React.useLayoutEffect(() => {
      onView(view);
    }, [onView, view]);

    return null;
  };
  const container = domWindow.document.createElement('div');

  domWindow.document.body.append(container);
  const reactRoot = createRoot(container);

  try {
    flushSync(() => {
      reactRoot.render(
        React.createElement(
          EditorRoot,
          { editor: owner as never, lens: publicLens },
          React.createElement(CaptureView, {
            onView: (view: typeof lensView) => {
              mountedLensView = view;
            },
          }),
          React.createElement(EditorContent, {})
        )
      );
    });
    await flushTimers(30);

    // Verify the mounted Editable is reachable from both mountedLensView and owner.
    assert.ok(mountedLensView, 'expected mounted lens view from useEditor()');
    const editableEl = DOMEditor.editable(mountedLensView);

    assert.ok(editableEl, 'expected mounted Editable for mountedLensView');
    assert.equal(DOMEditor.editable(owner), editableEl);

    // Place selection on canonical block [2] ("SlideTwo", offsets 0..5) -> lens-local [0, 0] 0..5.
    owner.update((tx) => {
      tx.selection.set({
        anchor: { offset: 0, path: [2, 0] },
        focus: { offset: 5, path: [2, 0] },
      });
    });

    // A. getLiveSelection & getFragment outside lensView.read(...)
    const liveLensSel = getLiveSelection(lensView);
    const liveOwnerSel = getLiveSelection(owner);

    assert.ok(liveLensSel && SelectionApi.isText(liveLensSel));
    assert.deepEqual(liveLensSel.anchor.path, [0, 0]);
    assert.equal(liveLensSel.focus.offset, 5);
    assert.ok(liveOwnerSel && SelectionApi.isText(liveOwnerSel));
    assert.deepEqual(liveOwnerSel.anchor.path, [2, 0]);

    const directFrag = getFragment(lensView);
    const apiFrag = lensView.read.fragment();

    assert.equal(
      (directFrag[0] as { children?: Array<{ text?: string }> })?.children?.[0]
        ?.text,
      'Slide'
    );
    assert.equal(
      (apiFrag[0] as { children?: Array<{ text?: string }> })?.children?.[0]
        ?.text,
      'Slide'
    );
    assertReached('lens-past-zero-get-fragment', true);

    // B. DOMEditor outbound canonical -> lens DOM resolution
    const canonicalBlock0 = owner.read.nodes.get([0])?.[0];
    const canonicalBlock2 = owner.read.nodes.get([2])?.[0];
    const canonicalBlock4 = owner.read.nodes.get([4])?.[0];

    assert.ok(canonicalBlock0 && canonicalBlock2 && canonicalBlock4);
    assert.equal(
      DOMEditor.resolveDOMNode(owner, canonicalBlock0),
      null,
      'hidden canonical block [0] must fail closed to null on mounted lens view'
    );
    const domBlock2 = DOMEditor.resolveDOMNode(owner, canonicalBlock2);
    const domBlock4 = DOMEditor.resolveDOMNode(owner, canonicalBlock4);

    assert.ok(
      domBlock2,
      'visible canonical block [2] must resolve DOM node via lens view'
    );
    assert.ok(
      domBlock4,
      'visible canonical block [4] must resolve DOM node via lens view'
    );
    assert.ok(domBlock2.textContent?.includes('SlideTwo'));
    assert.ok(domBlock4.textContent?.includes('SlideFour'));

    // C. DOMEditor.resolveNode returns canonical node reference on owner
    const resolvedOwnerNode2 = DOMEditor.resolveNode(owner, domBlock2);

    assert.ok(resolvedOwnerNode2);
    assert.equal(
      resolvedOwnerNode2,
      canonicalBlock2,
      'DOMEditor.resolveNode(owner, domNodeInLens) must return canonical node recognized by owner'
    );
    assert.deepEqual(owner.read.nodes.path(resolvedOwnerNode2), [2]);

    // D. Outbound resolveRawDOMPoint / resolveRawDOMRange & editor.api.dom.resolveDOMPoint / resolveDOMRange
    const hiddenDomPoint = DOMEditor.resolveRawDOMPoint(owner, {
      offset: 2,
      path: [0, 0],
    });

    assert.equal(
      hiddenDomPoint,
      null,
      'hidden canonical point must fail closed'
    );

    const domPoint2 = DOMEditor.resolveRawDOMPoint(owner, {
      offset: 3,
      path: [2, 0],
    });
    const domPoint4 = DOMEditor.resolveRawDOMPoint(owner, {
      offset: 4,
      path: [4, 0],
    });

    assert.ok(domPoint2 && domPoint4);
    assert.ok(domPoint2[0].textContent?.includes('SlideTwo'));
    assert.ok(domPoint4[0].textContent?.includes('SlideFour'));

    const domRange2to4 = DOMEditor.resolveRawDOMRange(owner, {
      anchor: { offset: 1, path: [2, 0] },
      focus: { offset: 4, path: [4, 0] },
    });

    assert.ok(domRange2to4);
    assert.ok(
      owner.api.dom.resolveDOMPoint({ offset: 3, path: [2, 0] }) !== null
    );
    assert.equal(
      owner.api.dom.resolveDOMPoint({ offset: 1, path: [0, 0] }),
      null
    );
    assert.ok(
      owner.api.dom.resolveDOMRange({
        anchor: { offset: 0, path: [2, 0] },
        focus: { offset: 5, path: [2, 0] },
      }) !== null
    );
    assertReached('lens-past-zero-outbound-dom', true);

    // E. Inbound resolvePoint / resolveRange lift lens DOM back to canonical on owner, keep lens-local on mountedLensView
    const ownerPoint2 = DOMEditor.resolvePoint(owner, domPoint2, {
      exactMatch: true,
    });
    const lensPoint2 = DOMEditor.resolvePoint(mountedLensView, domPoint2, {
      exactMatch: true,
    });
    const ownerPoint4 = DOMEditor.resolvePoint(owner, domPoint4, {
      exactMatch: true,
    });
    const lensPoint4 = DOMEditor.resolvePoint(mountedLensView, domPoint4, {
      exactMatch: true,
    });

    assertCanonicalPointParity(ownerPoint2, [2, 0], 3);
    assertCanonicalPointParity(lensPoint2, [0, 0], 3);
    assertCanonicalPointParity(ownerPoint4, [4, 0], 4);
    assertCanonicalPointParity(lensPoint4, [1, 0], 4);

    const ownerRange = DOMEditor.resolveRange(owner, domRange2to4, {
      exactMatch: true,
    });
    const lensRange = DOMEditor.resolveRange(mountedLensView, domRange2to4, {
      exactMatch: true,
    });

    assert.ok(ownerRange && lensRange);
    assertCanonicalPointParity(ownerRange.anchor, [2, 0], 1);
    assertCanonicalPointParity(ownerRange.focus, [4, 0], 4);
    assertCanonicalPointParity(lensRange.anchor, [0, 0], 1);
    assertCanonicalPointParity(lensRange.focus, [1, 0], 4);
    assertReached('lens-past-zero-inbound-dom', true);

    // E2. Fail-closed clipboard.cut when canonical range targets a hidden block
    const cutHiddenResult = await owner.api.dom.clipboard.cut({
      at: {
        anchor: { offset: 0, path: [0, 0] },
        focus: { offset: 5, path: [0, 0] },
      },
    });

    assert.equal(
      cutHiddenResult,
      false,
      'cutting hidden canonical range on mounted lens must fail closed'
    );
    assert.equal(
      (owner.read.children()[0] as { children?: Array<{ text?: string }> })
        ?.children?.[0]?.text,
      'HiddenZero'
    );

    // F. Calibration: prove the canonical-point oracle fails if unlifted lens-local [0, 0] leaks onto owner
    assertCalibration(
      'unlifted-lens-point-rejected',
      'canonical-point-parity',
      () => {
        assertCanonicalPointParity(lensPoint2, [2, 0], 3);
      }
    );
  } finally {
    reactRoot.unmount();
    await flushTimers(10);
    container.remove();
    owner.destroy();
  }
});

// 6. Fail-closed lens -> wider mounted owner lookups (resolveNode & resolveDOMNode must never leak hidden blocks)
await runCase('lens-to-mounted-owner-fail-closed', async () => {
  const audiencePlugin = definePlugin('test-audience-fail-closed', {
    schema: {
      elements: {
        p: schema.element.textBlock({
          properties: {
            audience: property.string(),
          },
        }),
      },
      root: schema.content.type('p', { default: { type: 'p' }, min: 1 }),
    },
  });
  const publicLens = defineLens({
    blocks: {
      where: (block) => (block as { audience?: string }).audience === 'public',
    },
  });
  const owner = createEditor({
    initialValue: [
      {
        audience: 'secret',
        children: [{ text: 'SecretZero' }],
        id: 's0',
        type: 'p',
      },
      {
        audience: 'public',
        children: [{ text: 'PublicOne' }],
        id: 'p1',
        type: 'p',
      },
    ],
    plugins: [audiencePlugin],
  });
  let mountedOwnerView: typeof owner | null = null;
  const CaptureOwnerView = ({
    onView,
  }: {
    onView: (view: typeof owner) => void;
  }) => {
    const view = useEditor() as typeof owner;

    React.useLayoutEffect(() => {
      onView(view);
    }, [onView, view]);

    return null;
  };
  const container = domWindow.document.createElement('div');

  domWindow.document.body.append(container);
  const reactRoot = createRoot(container);

  try {
    flushSync(() => {
      reactRoot.render(
        React.createElement(
          EditorRoot,
          { editor: owner as never },
          React.createElement(CaptureOwnerView, {
            onView: (view: typeof owner) => {
              mountedOwnerView = view;
            },
          }),
          React.createElement(EditorContent, {})
        )
      );
    });
    await flushTimers(30);

    assert.ok(mountedOwnerView, 'expected mounted owner view from useEditor()');
    const lensView = createEditorView(mountedOwnerView, { lens: publicLens });

    const hiddenNode0 = owner.read.nodes.get([0])?.[0];
    const visibleNode1 = owner.read.nodes.get([1])?.[0];

    assert.ok(hiddenNode0 && visibleNode1);
    const hiddenKey0 = owner.read.key(hiddenNode0);
    const visibleKey1 = owner.read.key(visibleNode1);

    assert.ok(hiddenKey0 && visibleKey1);
    const hiddenDom0 = DOMEditor.resolveDOMNode(owner, hiddenNode0);
    const visibleDom1 = DOMEditor.resolveDOMNode(owner, visibleNode1);

    assert.ok(hiddenDom0 && visibleDom1);

    // lensView querying mounted wider owner MUST fail closed on hidden block 0 for node, key, and DOM element.
    assert.equal(
      DOMEditor.resolveNode(lensView, hiddenDom0),
      null,
      'DOMEditor.resolveNode(lensView, hiddenDom) must return null, never leak canonical node'
    );
    assert.equal(
      DOMEditor.resolveDOMNode(lensView, hiddenNode0),
      null,
      'DOMEditor.resolveDOMNode(lensView, hiddenNode) must fail closed'
    );
    assert.equal(
      DOMEditor.resolveDOMNode(lensView, hiddenKey0),
      null,
      'DOMEditor.resolveDOMNode(lensView, hiddenKey) must fail closed'
    );

    // Visible block 1 resolves cleanly through lensView.
    assert.equal(DOMEditor.resolveDOMNode(lensView, visibleKey1), visibleDom1);
    const resolvedVisibleNode = DOMEditor.resolveNode(lensView, visibleDom1);

    assert.ok(resolvedVisibleNode);
    assert.equal(lensView.read.key(resolvedVisibleNode), visibleKey1);

    // Derived lensView -> wider mounted owner must fail closed on clipboard.cut(), writeSelection(), drag.start() for hidden targets.
    owner.update((tx) => {
      tx.selection.set({
        anchor: { offset: 0, path: [0, 0] },
        focus: { offset: 6, path: [0, 0] },
      });
    });
    assert.equal(lensView.read.selection(), null);
    assert.equal(await lensView.api.dom.clipboard.cut(), false);
    assert.equal(
      (owner.read.children()[0] as { children?: Array<{ text?: string }> })
        ?.children?.[0]?.text,
      'SecretZero'
    );

    const writtenClipboard = new Map<string, string>();
    const fakeDataTransfer = {
      getData: (type: string) => writtenClipboard.get(type) ?? '',
      setData: (type: string, value: string) => {
        writtenClipboard.set(type, value);
      },
    };

    lensView.api.dom.clipboard.writeSelection(fakeDataTransfer);
    assert.equal(writtenClipboard.size, 0);

    const hiddenDragSession = lensView.api.dom.drag.start(
      { clientX: 0, clientY: 0, dataTransfer: null },
      { node: hiddenNode0 as never }
    );

    assert.equal(hiddenDragSession, null);
    assertReached('lens-to-owner-fail-closed', true);
  } finally {
    reactRoot.unmount();
    await flushTimers(10);
    container.remove();
    owner.destroy();
  }
});

// 7. Mounted named-root lens view resolves Descendant nodes from owner (not only NodeKey strings)
await runCase('mounted-named-root-lens-descendant-dom-lookup', async () => {
  const audiencePlugin = definePlugin('test-audience-named-root', {
    schema: {
      elements: {
        p: schema.element.textBlock({
          properties: {
            audience: property.string(),
          },
        }),
      },
      root: schema.content.type('p', { default: { type: 'p' }, min: 1 }),
      roots: {
        note: schema.content.type('p', { default: { type: 'p' }, min: 1 }),
      },
    },
  });
  const noteLens = defineLens({
    blocks: {
      where: (block) => (block as { audience?: string }).audience === 'public',
    },
    roots: { allow: ['main', 'note'] },
  });
  const owner = createEditor({
    initialValue: {
      children: [
        {
          audience: 'public',
          children: [{ text: 'Main0' }],
          id: 'm0',
          type: 'p',
        },
      ],
      roots: {
        note: [
          {
            audience: 'secret',
            children: [{ text: 'NoteHidden0' }],
            id: 'nh0',
            type: 'p',
          },
          {
            audience: 'public',
            children: [{ text: 'NoteVisible1' }],
            id: 'nv1',
            type: 'p',
          },
        ],
      },
    },
    plugins: [audiencePlugin],
  });
  const container = domWindow.document.createElement('div');

  domWindow.document.body.append(container);
  const reactRoot = createRoot(container);

  try {
    flushSync(() => {
      reactRoot.render(
        React.createElement(
          EditorRoot,
          { editor: owner as never, lens: noteLens, root: 'note' },
          React.createElement(EditorContent, {})
        )
      );
    });
    await flushTimers(30);

    const noteView = createEditorView(owner, { root: 'note' });
    const nv1Node = noteView.read.nodes.get([1])?.[0];
    const nh0Node = noteView.read.nodes.get([0])?.[0];

    assert.ok(nv1Node && nh0Node);
    const nv1Key = noteView.read.key(nv1Node);
    const domByKey = DOMEditor.resolveDOMNode(owner, nv1Key);
    const domByNode = DOMEditor.resolveDOMNode(owner, nv1Node);

    assert.ok(domByKey, 'named-root visible NodeKey must resolve');
    assert.equal(
      domByNode,
      domByKey,
      'DOMEditor.resolveDOMNode(owner, namedRootDescendant) must match NodeKey lookup'
    );
    assert.equal(DOMEditor.resolveDOMNode(owner, nh0Node), null);
    assertReached('named-root-lens-descendant-dom-lookup', true);
  } finally {
    reactRoot.unmount();
    await flushTimers(10);
    container.remove();
    owner.destroy();
  }
});

// 8. Lens dry-run (`can()`) draft isolation & correction `tx.value.replace` sealing
await runCase('lens-dry-run-draft-isolation-and-correction-sealing', () => {
  let correctionSawReplace: boolean | null = null;
  const recordSet = defineRecordSet('notes', {
    fields: {
      secret: property.string({ required: true }),
      title: property.string({ required: true }),
    },
    mutable: true,
  });
  const plugin = definePlugin('test-lens-dry-run-correction', {
    corrections: [
      {
        correct: ({ tx }) => {
          correctionSawReplace = Object.hasOwn(tx.value, 'replace');
        },
        event: 'content',
        query: { type: 'p' },
      },
    ],
    schema: {
      elements: {
        p: schema.element.textBlock(),
      },
      records: {
        [recordSet.name]: recordSet.spec,
      },
      root: schema.content.type('p', { default: { type: 'p' }, min: 1 }),
    },
  });
  const lensA = defineLens({
    records: {
      sets: [
        defineRecordLens(recordSet, {
          allowCreate: true,
          allowDelete: true,
          fields: { title: 'write' },
          prepareCreate: (record) => ({
            secret: 'created-by-a',
            title: record.title ?? '',
          }),
        }),
      ],
    },
  });
  const lensB = defineLens({
    records: {
      sets: [
        defineRecordLens(recordSet, {
          allowCreate: true,
          allowDelete: true,
          fields: { title: 'write' },
          prepareCreate: (record) => ({
            secret: 'created-by-b',
            title: record.title ?? '',
          }),
        }),
      ],
    },
  });
  const owner = createEditor({
    initialValue: {
      children: [{ children: [{ text: 'hello' }], type: 'p' }],
      records: {
        notes: {
          n1: { secret: 'keep', title: 'one' },
        },
      },
    },
    plugins: [plugin],
  });
  const viewA = createEditorView(owner, { lens: lensA });
  const viewB = createEditorView(owner, { lens: lensB });
  const ownerStore = getOwnerStore(owner);

  let sameSessionDropsAfterCan = -1;
  let crossSessionCreatesAfterCan = -1;

  viewA.update((tx) => {
    // Same-session dry-run must NOT mutate enclosing activeLensDraft maps.
    assert.equal(
      viewA.can((dryTx) => {
        dryTx.records.drop(recordSet, 'n1');
      }),
      true
    );
    sameSessionDropsAfterCan =
      ownerStore.draft.activeLensDraft?.authorizedRecordDrops.get('notes')
        ?.size ?? 0;

    // Cross-session dry-run must NOT merge authorizations back into prevDraft.
    assert.equal(
      viewB.can((dryTx) => {
        dryTx.records.put(recordSet, 'n2', { title: 'two' });
      }),
      true
    );
    crossSessionCreatesAfterCan =
      ownerStore.draft.activeLensDraft?.authorizedRecordCreates.get('notes')
        ?.size ?? 0;

    tx.text.insert('!', { at: { offset: 5, path: [0, 0] } });
  });

  assert.equal(
    sameSessionDropsAfterCan,
    0,
    'Same-session lensView.can() must not leak record-drop authorizations into enclosing update draft'
  );
  assert.equal(
    crossSessionCreatesAfterCan,
    0,
    'Cross-session lensView.can() must not merge record-create authorizations into enclosing update draft'
  );
  assert.equal(
    correctionSawReplace,
    false,
    'Lens correction transaction must not re-expose tx.value.replace'
  );
  assertReached('lens-dry-run-draft-and-correction-sealing', true);
  owner.destroy();
});

// 9. LensSession.subscribeDirty isolates throwing listeners via runEditorObserver
await runCase('lens-subscribe-dirty-observer-isolation', () => {
  const observerErrors: unknown[] = [];
  const owner = createEditor({
    initialValue: [{ children: [{ text: 'hello' }], type: 'p' }],
  });

  setEditorLifecycleErrorSink(owner, (error) => {
    observerErrors.push(error.cause);
  });

  const lens = defineLens({
    blocks: { where: () => true },
  });
  const lensView = createEditorView(owner, { lens });
  const session = getViewLensSession(lensView);

  assert.ok(session, 'Expected active LensSession');

  let secondListenerCalls = 0;
  const unsub1 = session.subscribeDirty(() => {
    throw new Error('intentional-dirty-listener-failure');
  });
  const unsub2 = session.subscribeDirty(() => {
    secondListenerCalls += 1;
  });

  try {
    owner.update((tx) => {
      tx.text.insert('!', { at: { offset: 5, path: [0, 0] } });
    });

    assert.equal(
      secondListenerCalls,
      1,
      'Second subscribeDirty listener must still run when first listener throws'
    );
    assert.equal(
      observerErrors.length,
      1,
      'Throwing subscribeDirty listener must report through lifecycle error sink'
    );
    assertReached('lens-subscribe-dirty-observer-isolation', true);
  } finally {
    unsub1();
    unsub2();
    owner.destroy();
  }
});

// 10. Authored + Lens readLensSnap preview parity & persisted({ selection: true }) root isolation
await runCase('authored-lens-read-snap-and-persisted-root-isolation', () => {
  const notePlugin = definePlugin('test-authored-lens-named-root', {
    schema: {
      elements: {
        p: schema.element.textBlock(),
      },
      root: schema.content.type('p', { default: { type: 'p' }, min: 1 }),
      roots: {
        note: schema.content.type('p', { default: { type: 'p' }, min: 1 }),
      },
    },
  });
  const authoredPlugin = authored({
    authorId: 'alice',
  });
  const owner = createEditor({
    initialValue: {
      children: [{ children: [{ text: 'BaseTail' }], type: 'p' }],
      roots: {
        note: [{ children: [{ text: 'NoteBody' }], type: 'p' }],
      },
    },
    plugins: [authoredPlugin, notePlugin],
  });
  const proposeView = createEditorView(owner, {
    authored: { intent: 'propose' },
  });

  proposeView.update((tx) => {
    tx.text.delete({
      at: {
        anchor: { offset: 0, path: [0, 0] },
        focus: { offset: 4, path: [0, 0] },
      },
    });
  });

  const lens = defineLens({
    blocks: { where: () => true },
    roots: { allow: ['main', 'note'] },
  });
  const acceptedLensView = createEditorView(owner, {
    authored: { preview: 'accepted' },
    lens,
  });
  const proposedLensView = createEditorView(owner, {
    authored: { preview: 'proposed' },
    lens,
  });

  const readPreviewText = proposedLensView.read((state) => {
    const valText = (
      state.value().children[0] as { children?: Array<{ text?: string }> }
    )?.children
      ?.map((c) => c.text ?? '')
      .join('');
    const persistedText = (
      state.persisted().document.children[0] as {
        children?: Array<{ text?: string }>;
      }
    )?.children
      ?.map((c) => c.text ?? '')
      .join('');

    return { persistedText, valText };
  });

  assert.equal(
    readPreviewText.valText,
    'Tail',
    'state.value() on proposed authored+lens view must reflect proposed deletion'
  );
  assert.equal(
    readPreviewText.persistedText,
    'Tail',
    'state.persisted() on proposed authored+lens view must reflect proposed deletion'
  );

  // Set stored selection at offset 2 of 'Tail' leaf ([0, 1] after marked deletion leaf [0, 0] 'Base').
  // Proposed preview deletes [0, 0] so persisted({ selection: true }) MUST map [0, 1] -> [0, 0] offset 2!
  owner.update((tx) => {
    tx.selection.set({
      anchor: { offset: 2, path: [0, 1] },
      focus: { offset: 2, path: [0, 1] },
    });
  });

  const persistedProposed = proposedLensView.read((state) =>
    state.persisted({ selection: true })
  );
  const persistedProposedDirect = proposedLensView.read.persisted({
    selection: true,
  });

  assert.deepEqual(
    persistedProposedDirect.selection,
    persistedProposed.selection,
    'Direct and nested persisted({ selection: true }) on authored+lens view must agree'
  );
  assert.ok(
    persistedProposed.selection &&
      SelectionApi.isText(persistedProposed.selection),
    'persisted({ selection: true }) on authored+lens preview must project live main-root selection'
  );
  assert.deepEqual(
    persistedProposed.selection.anchor.path,
    [0, 0],
    'persisted({ selection: true }) on proposed authored+lens view must map stored [0, 1] to preview [0, 0]'
  );
  assert.equal(
    persistedProposed.selection.anchor.offset,
    2,
    'persisted({ selection: true }) on proposed authored+lens view must preserve offset 2 inside Tail'
  );

  const acceptedText = (
    acceptedLensView.read.persisted().document.children[0] as {
      children?: Array<{ text?: string }>;
    }
  )?.children
    ?.map((c) => c.text ?? '')
    .join('');

  assert.equal(
    acceptedText,
    'BaseTail',
    'persisted() on accepted authored+lens view must keep unaccepted baseline text'
  );

  // Nested read inside a non-zero-start-offset lens must not double-project persisted({ selection: true }).
  const offsetPlugin = definePlugin('test-persisted-no-double-project', {
    schema: {
      elements: {
        p: schema.element.textBlock({
          properties: { audience: property.string() },
        }),
      },
      root: schema.content.type('p', { default: { type: 'p' }, min: 1 }),
    },
  });
  const offsetOwner = createEditor({
    initialValue: [
      { audience: 'secret', children: [{ text: 'Hidden0' }], type: 'p' },
      { audience: 'public', children: [{ text: 'Visible1' }], type: 'p' },
      { audience: 'public', children: [{ text: 'Visible2' }], type: 'p' },
    ],
    plugins: [offsetPlugin],
  });
  const offsetLens = defineLens({
    blocks: {
      where: (block) => (block as { audience?: string }).audience === 'public',
    },
  });
  const offsetLensView = createEditorView(offsetOwner, { lens: offsetLens });

  offsetOwner.update((tx) => {
    tx.selection.set({
      anchor: { offset: 2, path: [2, 0] },
      focus: { offset: 5, path: [2, 0] },
    });
  });

  const nestedPersistedSel = offsetLensView.read(
    (state) => state.persisted({ selection: true }).selection
  );

  assert.ok(
    nestedPersistedSel && SelectionApi.isText(nestedPersistedSel),
    'Nested lensView.read(() => state.persisted({ selection: true })) must project once'
  );
  assert.deepEqual(nestedPersistedSel.anchor.path, [1, 0]);
  assert.deepEqual(nestedPersistedSel.focus.path, [1, 0]);
  offsetOwner.destroy();

  // Place canonical selection in named root `note` and verify main-root lens persisted({ selection: true }) returns null.
  owner.update((tx) => {
    tx.selection.set({
      anchor: { offset: 0, path: [0, 0], root: 'note' },
      focus: { offset: 4, path: [0, 0], root: 'note' },
    });
  });

  const persistedWithSelection = acceptedLensView.read((state) =>
    state.persisted({ selection: true })
  );

  assert.equal(
    persistedWithSelection.selection,
    null,
    'persisted({ selection: true }) on main-root lens view must not leak named-root selection'
  );
  assertReached('authored-lens-read-snap-and-persisted-root-isolation', true);
  owner.destroy();
});

// 11. 4-arm selection carry in tx.roots.fork (MultiRange + Grid) & lens hidden-target guard
await runCase('tx-roots-fork-four-arm-selection-carry-and-lens-guard', () => {
  const hostPlugin = definePlugin('test-fork-4arm', {
    schema: {
      elements: {
        card: {
          contentRoots: {
            body: {
              content: schema.content.types(['p', 'table'], {
                default: { type: 'p' },
                min: 1,
              }),
              ownership: 'shared',
            },
          },
          void: 'block',
        },
        p: schema.element.textBlock(),
        table: {
          content: schema.content.type('tr', { min: 1 }),
          structure: { kind: 'grid', role: 'grid' },
        },
        td: {
          content: schema.content.type('p', {
            default: { type: 'p' },
            min: 1,
          }),
          structure: { kind: 'grid', role: 'cell' },
        },
        tr: {
          content: schema.content.type('td', { min: 1 }),
          structure: { kind: 'grid', role: 'row' },
        },
      },
      root: schema.content.types(['p', 'card'], {
        default: { type: 'p' },
        min: 1,
      }),
    },
  });

  // (a) MultiRangeSelection carry across tx.roots.fork
  const multiEditor = createEditor({
    initialValue: {
      children: [
        {
          childRoots: { body: 'cardBody:1' },
          children: [{ text: '' }],
          type: 'card',
        },
      ],
      roots: {
        'cardBody:1': [
          { children: [{ text: 'Alpha' }], type: 'p' },
          { children: [{ text: 'Beta' }], type: 'p' },
        ],
      },
    },
    plugins: [hostPlugin],
  });

  multiEditor.update((tx) => {
    tx.selection.set(
      SelectionApi.multiRange(
        [
          {
            anchor: { offset: 0, path: [0, 0], root: 'cardBody:1' },
            focus: { offset: 3, path: [0, 0], root: 'cardBody:1' },
          },
          {
            anchor: { offset: 1, path: [1, 0], root: 'cardBody:1' },
            focus: { offset: 4, path: [1, 0], root: 'cardBody:1' },
          },
        ],
        { primaryIndex: 1 }
      )
    );
    tx.roots.fork('cardBody:2', { at: [0], slot: 'body' });
  });

  const carriedMulti = getLiveSelection(multiEditor);

  assert.ok(
    carriedMulti && SelectionApi.isMultiRange(carriedMulti),
    `tx.roots.fork must carry MultiRangeSelection into forked root, got: ${JSON.stringify(carriedMulti)}`
  );
  assert.equal(carriedMulti.primaryIndex, 1);
  assert.equal(carriedMulti.ranges[0].anchor.root, 'cardBody:2');
  assert.equal(carriedMulti.ranges[1].focus.root, 'cardBody:2');
  multiEditor.destroy();

  // (b) GridCellSelection carry across tx.roots.fork
  const gridEditor = createEditor({
    initialValue: {
      children: [
        {
          childRoots: { body: 'cardBody:1' },
          children: [{ text: '' }],
          type: 'card',
        },
      ],
      roots: {
        'cardBody:1': [
          {
            children: [
              {
                children: [
                  {
                    children: [{ children: [{ text: 'A1' }], type: 'p' }],
                    type: 'td',
                  },
                  {
                    children: [{ children: [{ text: 'B1' }], type: 'p' }],
                    type: 'td',
                  },
                ],
                type: 'tr',
              },
            ],
            type: 'table',
          },
        ],
      },
    },
    plugins: [hostPlugin],
  });

  gridEditor.update((tx) => {
    tx.selection.set(
      SelectionApi.grid({
        anchorCellPath: [0, 0, 0],
        focusCellPath: [0, 0, 1],
        root: 'cardBody:1',
      })
    );
    tx.roots.fork('cardBody:2', { at: [0], slot: 'body' });
  });

  const carriedGrid = getLiveSelection(gridEditor);

  assert.ok(
    carriedGrid && SelectionApi.isGrid(carriedGrid),
    'tx.roots.fork must carry GridCellSelection into forked root'
  );
  assert.equal(carriedGrid.root, 'cardBody:2');
  assert.deepEqual(carriedGrid.anchorCellPath, [0, 0, 0]);
  assert.deepEqual(carriedGrid.focusCellPath, [0, 0, 1]);
  gridEditor.destroy();

  // (c) Lens tx.roots.fork with omitted `at` under NodeSelection refuses hidden owned root
  const lensEditor = createEditor({
    initialValue: {
      children: [
        {
          childRoots: { body: 'cardBody:secret' },
          children: [{ text: '' }],
          type: 'card',
        },
      ],
      roots: {
        'cardBody:secret': [{ children: [{ text: 'Hidden' }], type: 'p' }],
      },
    },
    plugins: [hostPlugin],
  });
  const hideCardRootLens = defineLens({
    roots: { allow: ['main', 'cardBody:copied'], allowCreate: true },
  });
  const lensView = createEditorView(lensEditor, { lens: hideCardRootLens });

  // Elements directly owning denied childRoots are hidden from the lens view,
  // so both selecting the hidden host and forking its owned root fail closed.
  assert.throws(
    () => {
      lensView.update((tx) => {
        tx.selection.set(SelectionApi.nodes([[0]], { mode: 'block' }));
      });
    },
    (error: unknown) =>
      error instanceof EditorLensError && error.code === 'hidden-target',
    'Lens must hide elements directly owning a denied childRoot'
  );

  lensEditor.update((tx) => {
    tx.selection.set(SelectionApi.nodes([[0]], { mode: 'block' }));
  });

  assert.throws(
    () => {
      lensView.update((tx) => {
        tx.roots.fork('cardBody:copied', { slot: 'body' });
      });
    },
    (error: unknown) =>
      error instanceof EditorLensError && error.code === 'hidden-target',
    'Lens tx.roots.fork with omitted `at` under canonical NodeSelection must reject hidden owned root'
  );
  assertReached('tx-roots-fork-four-arm-selection-carry-and-lens-guard', true);
  lensEditor.destroy();
});

// 12. Lens text-mask coordinate parity: tx.selection.setPoint & mapCanonicalPathToView inline elements
await runCase('lens-text-mask-setpoint-and-canonical-inline-path', () => {
  const inlinePlugin = definePlugin('test-mask-inline', {
    schema: {
      elements: {
        badge: {
          content: schema.content.text(),
          inline: true,
        },
        p: schema.element.textBlock(),
      },
      root: schema.content.type('p', { default: { type: 'p' }, min: 1 }),
    },
  });
  const owner = createEditor({
    initialValue: [
      {
        children: [
          { text: 'SECRET:' },
          { children: [{ text: 'X' }], id: 'masked-badge', type: 'badge' },
          { text: 'Hello' },
          { children: [{ text: 'OK' }], id: 'visible-badge', type: 'badge' },
          { text: '' },
        ],
        id: 'p1',
        type: 'p',
      },
    ],
    plugins: [inlinePlugin],
  });
  // Mask out 'SECRET:' (0..7) + masked-badge (7..8) -> span [0, 8) replaced with ''.
  const maskLens = defineLens({
    text: {
      mask: (_text, element) =>
        element.type === 'p' ? [{ end: 8, replacement: '', start: 0 }] : [],
    },
  });
  const lensView = createEditorView(owner, { lens: maskLens });
  const session = getViewLensSession(lensView);

  assert.ok(session);
  const snap = session.projectCurrent('stored');

  // Masked inline element [0, 1] must fail closed to null.
  assert.equal(
    session.mapCanonicalPathToView([0, 1], 'main', snap),
    null,
    'mapCanonicalPathToView must return null for a masked inline element'
  );
  // Visible inline element [0, 3] must remap to its projected inline child index [0, 1].
  assert.deepEqual(
    session.mapCanonicalPathToView([0, 3], 'main', snap),
    [0, 1],
    'mapCanonicalPathToView must remap visible inline element paths past masked siblings'
  );

  // tx.selection.setPoint({ path: [0, 0], offset: 3 }) AND offset-only setPoint({ offset: 4 }) must lift across the text mask!
  lensView.update((tx) => {
    tx.selection.set({
      anchor: { offset: 1, path: [0, 0] },
      focus: { offset: 1, path: [0, 0] },
    });
    tx.selection.setPoint({ offset: 3, path: [0, 0] });
    tx.selection.setPoint({ offset: 4 }, { edge: 'focus' });
  });

  const canonicalSelection = getLiveSelection(owner);

  assert.ok(canonicalSelection && SelectionApi.isText(canonicalSelection));
  assert.deepEqual(canonicalSelection.anchor.path, [0, 2]);
  assert.equal(canonicalSelection.anchor.offset, 3);
  assert.deepEqual(canonicalSelection.focus.path, [0, 2]);
  assert.equal(
    canonicalSelection.focus.offset,
    4,
    'Offset-only tx.selection.setPoint({ offset: 4 }) must lift masked offset past masked prefix'
  );

  // Single-edge setPoint must preserve an untouched canonical edge sitting on a zero-width mask boundary.
  const zeroMaskOwner = createEditor({
    initialValue: [
      { children: [{ text: 'SECRET_hello' }], id: 'p1', type: 'p' },
    ],
  });
  const zeroMaskLens = defineLens({
    text: {
      mask: (text) => {
        const index = text.indexOf('SECRET_');

        return index === -1
          ? []
          : [{ end: index + 7, replacement: '', start: index }];
      },
    },
  });
  const zeroMaskView = createEditorView(zeroMaskOwner, { lens: zeroMaskLens });

  zeroMaskOwner.update((tx) => {
    tx.selection.set({
      anchor: { offset: 7, path: [0, 0] },
      focus: { offset: 12, path: [0, 0] },
    });
  });
  zeroMaskView.update((tx) => {
    tx.selection.setPoint({ offset: 3 }, { edge: 'focus' });
  });

  const shrunkSel = getLiveSelection(zeroMaskOwner);

  assert.ok(shrunkSel && SelectionApi.isText(shrunkSel));
  assert.equal(
    shrunkSel.anchor.offset,
    7,
    'Single-edge setPoint({ edge: "focus" }) must keep untouched canonical anchor at zero-width mask boundary'
  );
  assert.equal(
    shrunkSel.focus.offset,
    10,
    'Single-edge setPoint({ edge: "focus" }) must lift updated focus offset past zero-width mask'
  );
  zeroMaskOwner.destroy();

  // Root-only setPoint({ root: 'hidden-root' }) must fail closed with EditorLensError('hidden-target').
  assert.throws(
    () => {
      lensView.update((tx) => {
        tx.selection.setPoint({ root: 'hidden-root' });
      });
    },
    (error: unknown) =>
      error instanceof EditorLensError && error.code === 'hidden-target',
    'Root-only tx.selection.setPoint targeting a hidden root must throw EditorLensError(hidden-target)'
  );

  // ID-less masked paragraph AND ID-less masked inline element at span.cStart with empty replacement must fail closed to null (not alias adjacent visible badge).
  const idlessOwner = createEditor({
    initialValue: [
      {
        children: [
          { text: 'a' },
          { children: [{ text: 'SECRET' }], type: 'badge' },
          { text: '' },
          { children: [{ text: 'PUB' }], type: 'badge' },
          { text: 'b' },
        ],
        type: 'p',
      },
    ],
    plugins: [inlinePlugin],
  });
  const idlessMaskLens = defineLens({
    text: {
      mask: (_text, element) =>
        element.type === 'p' ? [{ end: 2, replacement: '', start: 1 }] : [],
    },
  });
  const idlessLensView = createEditorView(idlessOwner, {
    lens: idlessMaskLens,
  });
  const idlessSession = getViewLensSession(idlessLensView);

  assert.ok(idlessSession);
  const idlessSnap = idlessSession.projectCurrent('stored');

  assert.equal(
    idlessSession.mapCanonicalPathToView([0, 1], 'main', idlessSnap),
    null,
    'ID-less masked inline element at span.cStart with empty replacement must return null instead of aliasing adjacent visible badge'
  );
  assert.deepEqual(
    idlessSession.mapCanonicalPathToView([0, 3], 'main', idlessSnap),
    [0, 1],
    'ID-less masked paragraph must remap visible ID-less inline element path past masked sibling'
  );
  idlessOwner.destroy();
  assertReached('lens-text-mask-setpoint-and-canonical-inline-path', true);
  owner.destroy();
});

// 13. Single cross-view 4-arm selection translator in core/lens-host.ts & cached reservation session
await runCase(
  'single-cross-view-selection-translator-and-cached-reservation',
  () => {
    const domEditorSrc = readFileSync(
      resolve(import.meta.dir, '../src/dom/plugin/dom-editor.ts'),
      'utf-8'
    );

    assert.equal(
      /const\s+translateSelectionBetweenViews\b/.test(domEditorSrc),
      false,
      'dom-editor.ts must reuse translateSelectionBetweenViews from core/lens-host.ts'
    );
    assert.equal(
      /const\s+translateNodeSelectionBetweenViews\b/.test(domEditorSrc),
      false,
      'dom-editor.ts must not duplicate translateNodeSelectionBetweenViews'
    );

    const reservationSrc = readFileSync(
      resolve(import.meta.dir, '../src/sync/server/lens-reservation.ts'),
      'utf-8'
    );

    assert.equal(
      /new\s+LensSession\(/.test(reservationSrc),
      false,
      'lens-reservation.ts must reuse getLensRuntimeHost().lensSessionOf(...) instead of allocating new LensSession'
    );

    // Runtime proof: 4-arm translateSelectionBetweenViews across non-zero-start-offset lens + cached verifyLensWritableBlock.
    const audiencePlugin = definePlugin('test-4arm-translate', {
      schema: {
        elements: {
          p: schema.element.textBlock({
            properties: {
              audience: property.string(),
            },
          }),
        },
        root: schema.content.type('p', { default: { type: 'p' }, min: 1 }),
      },
    });
    const owner = createEditor({
      initialValue: [
        {
          audience: 'secret',
          children: [{ text: 'Zero' }],
          id: 'b0',
          type: 'p',
        },
        {
          audience: 'public',
          children: [{ text: 'One' }],
          id: 'b1',
          type: 'p',
        },
        {
          audience: 'public',
          children: [{ text: 'Two' }],
          id: 'b2',
          type: 'p',
        },
      ],
      plugins: [audiencePlugin],
    });
    const lens = defineLens({
      blocks: {
        where: (block) =>
          (block as { audience?: string }).audience === 'public',
      },
    });
    const lensView = createEditorView(owner, { lens });

    const translatedNode = translateSelectionBetweenViews(
      owner,
      lensView,
      SelectionApi.nodes([[1], [2]], { mode: 'block' })
    );

    assert.ok(translatedNode && SelectionApi.isNode(translatedNode));
    assert.deepEqual(translatedNode.paths, [[0], [1]]);

    assert.equal(
      translateSelectionBetweenViews(
        owner,
        lensView,
        SelectionApi.nodes([[0]], { mode: 'block' })
      ),
      null,
      'Hidden NodeSelection must fail closed in translateSelectionBetweenViews'
    );

    const translatedMulti = translateSelectionBetweenViews(
      owner,
      lensView,
      SelectionApi.multiRange([
        {
          anchor: { offset: 0, path: [1, 0] },
          focus: { offset: 2, path: [1, 0] },
        },
        {
          anchor: { offset: 0, path: [2, 0] },
          focus: { offset: 2, path: [2, 0] },
        },
      ])
    );

    assert.ok(translatedMulti && SelectionApi.isMultiRange(translatedMulti));
    assert.deepEqual(translatedMulti.ranges[0].anchor.path, [0, 0]);
    assert.deepEqual(translatedMulti.ranges[1].focus.path, [1, 0]);

    const cachedSession = getLensRuntimeHost().lensSessionOf(owner, lens);
    const snap = cachedSession.projectCurrent('stored');

    assert.ok(verifyLensWritableBlock(owner, lens, snap, 'b1'));
    assert.equal(verifyLensWritableBlock(owner, lens, snap, 'b0'), null);
    assertReached(
      'single-cross-view-selection-translator-and-cached-reservation',
      true
    );
    owner.destroy();
  }
);

// 14. Shadow DOM traversal ownership in root-interaction-controller & single isNonSelectableClassifiedTarget
await runCase('shadow-dom-root-interaction-and-classifier-ownership', () => {
  const controllerSrc = readFileSync(
    resolve(EDITABLE_SRC_DIR, 'root-interaction-controller.ts'),
    'utf-8'
  );

  assert.equal(
    controllerSrc.includes('editableRoot.contains('),
    false,
    'root-interaction-controller.ts must use containsShadowAware instead of editableRoot.contains'
  );
  assert.equal(
    /\.closest\s*(?:<[^>]+>)?\s*\(/.test(controllerSrc),
    false,
    'root-interaction-controller.ts must use closestShadowAware / closestFlatTree instead of raw .closest()'
  );
  assert.equal(
    /\.querySelectorAll\s*(?:<[^>]+>)?\s*\(/.test(controllerSrc),
    false,
    'root-interaction-controller.ts must use findElementsInFlatSubtree instead of raw .querySelectorAll()'
  );

  const resolverSrc = readFileSync(
    resolve(EDITABLE_SRC_DIR, 'root-interaction-resolver.ts'),
    'utf-8'
  );
  const voidTargetSrc = readFileSync(
    resolve(EDITABLE_SRC_DIR, 'selection-void-target.ts'),
    'utf-8'
  );
  const interactionOwnerSrc = readFileSync(
    resolve(EDITABLE_SRC_DIR, 'interaction-owner.ts'),
    'utf-8'
  );

  assert.ok(
    /export const isNonSelectableClassifiedTarget\b/.test(interactionOwnerSrc),
    'interaction-owner.ts must own isNonSelectableClassifiedTarget'
  );
  assert.equal(
    /const isNonSelectableClassifiedTarget\b/.test(voidTargetSrc),
    false,
    'selection-void-target.ts must import isNonSelectableClassifiedTarget from interaction-owner.ts'
  );
  assert.ok(
    resolverSrc.includes('isNonSelectableClassifiedTarget('),
    'root-interaction-resolver.ts must reuse isNonSelectableClassifiedTarget from interaction-owner.ts'
  );

  // Runtime proof: EditableDOMRuntime mounted inside an isolated ShadowRoot is resolvable via getMountedEditableDOMRuntime(editor).
  const host = domWindow.document.createElement('div');
  const shadow = host.attachShadow({ mode: 'open' });
  const editableEl = domWindow.document.createElement('div');

  editableEl.setAttribute('data-editor', 'true');
  shadow.append(editableEl);
  domWindow.document.body.append(host);

  const editor = createEditor({
    initialValue: [{ children: [{ text: 'shadow' }], type: 'p' }],
  });
  const runtime = new EditableDOMRuntime({ editor: editor as never });
  const disconnect = runtime.connect();

  try {
    runtime.setRoot(editableEl);
    assert.equal(
      getMountedEditableDOMRuntime(editor as never)?.rootRef.current,
      editableEl,
      'getMountedEditableDOMRuntime(editor) must resolve rootRef inside an isolated ShadowRoot'
    );
    assertReached('shadow-dom-root-interaction-and-classifier-ownership', true);
  } finally {
    runtime.setRoot(null);
    disconnect();
    host.remove();
    editor.destroy();
  }
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error(`[runtime-invariants] FAIL ${failure.id}: ${failure.detail}`);
  }
  process.exit(1);
}

console.log(
  `[runtime-invariants] ALL ${passedCases} CHECKS PASSED (${isLight ? 'light' : 'full'})`
);
