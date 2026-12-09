/**
 * Zero-baseline formal invariant checker for Substrate #49
 * (`foreign-surface-bridge-and-nested-editor-protocol`):
 *   1. Trusted registration & unforgeable `external-text` boundary.
 *   2. `DOMIntegrityObserver` `shouldIgnoreMutation`, tombstone unmount,
 *      bounded `nonEditableOwnerOf`, and `onDOMChange` isolation.
 *   3. Shadow DOM ref-counted `registerClosedShadowRoot`, `getActiveElement`,
 *      and W3C `Selection.getComposedRanges()` (including light-DOM hosts and
 *      cross-tree live-Range fail-closed safety).
 *   4. `createSyncEpoch()` canonical-revision + local-token pipelining,
 *      concurrent revision preservation, middleware mismatch reconciliation,
 *      and exception safety.
 *   5. `#14` `ForeignSurfaceUndo` (`local` / `host` with `validateHostBatch`,
 *      `focusPolicy: 'preserve'`, native `<input>` priority, and `#14` replay
 *      invariance).
 *   6. `#26` foreign `compositionState` separation from host DOM integrity
 *      repair, portal filtering, and blur/disconnect/readOnly/unmount clear.
 *   7. `#33` headless `ForeignSearchSource` & `createNestedEditorSearchSource`
 *      unified `totalCount`/`activeEntry`/`move`, live `subscribe`, late
 *      registration, error isolation, `clearHighlights`, and atomic `replaceAll`.
 *   8. Physical-DOM nested-`Editor` protocol, `EditableDOMRuntimeContext` reset,
 *      portal exclusion, child IME propagation, and live-target Escape/Tab/Edge
 *      exit.
 *   9. Two-phase `nodeKey`-indexed `resolveForeignSurfaceScrollTarget` ordering.
 *
 * Run:
 *   pnpm check:foreign-surface-invariants
 *   pnpm check:foreign-surface-invariants --light
 *   pnpm check:foreign-surface-invariants --case='<id>'
 */
import assert from 'node:assert/strict';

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
    FocusEvent: domWindow.FocusEvent,
    HTMLElement: domWindow.HTMLElement,
    HTMLInputElement: domWindow.HTMLInputElement,
    HTMLTextAreaElement: domWindow.HTMLTextAreaElement,
    InputEvent: domWindow.InputEvent,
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
      domWindow.setTimeout(() => cb(Date.now()), 0),
    cancelAnimationFrame: (id: number) => domWindow.clearTimeout(id),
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
  (
    globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
};

installDOMGlobals();

const React = await import('react');
(globalThis as unknown as { React?: unknown }).React = React;
const { act } = React;
const { createPortal } = await import('react-dom');
const { createRoot } = await import('react-dom/client');

const { canonicalDocumentDigest, defineEditorSchema, schema } =
  await import('../src/index');
const { history } = await import('../src/history/index');
const {
  createSyncEpoch,
  getActiveElement,
  readShadowAwareSelectionPoints,
  registerClosedShadowRoot,
  registerForeignSurface,
} = await import('../src/dom/index');
const {
  findExternalTextSurface,
  findForeignSurfaceRecord,
  hasComposingForeignSurfaceForRoot,
  registerExternalTextSurface,
} = await import('../src/dom/internal/index');
const { isForeignSurfaceHostForRoot, resolveForeignSurfaceScrollTarget } =
  await import('../src/dom/foreign-surface');
const { DOMIntegrityObserver } =
  await import('../src/dom/plugin/dom-integrity-observer');
const { readShadowAwareDOMSelectionRange } =
  await import('../src/dom/utils/selection-writes');
const { observeClosedShadowRoot } = await import('../src/internal/shadow-dom');
const { createNestedEditorSearchSource, createSearchController } =
  await import('../src/search/index');
const { createEditor, EditorContent, EditorRoot, useForeignSurface } =
  await import('../src/react/index');
const { EditableDOMRuntimeContext } =
  await import('../src/react/hooks/use-claim-editable-dom-commit');
const { isNativeTextControlTarget } =
  await import('../src/react/editable/input-controller');
const { classifyEditableTarget } =
  await import('../src/react/editable/interaction-owner');

const flushMicrotasks = async (rounds = 4) => {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
};

const must = <T>(value: T | null | undefined, label: string): T => {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be present.`);
  }

  return value;
};

const flushTimers = async () => {
  await new Promise<void>((resolve) => {
    domWindow.setTimeout(resolve, 0);
  });
  await flushMicrotasks();
};

const testSchema = defineEditorSchema('schema:foreign-surface-invariants', {
  elements: {
    island: { void: 'block' },
    p: { content: schema.content.text({ min: 0 }) },
  },
  id: 'foreign-surface-invariants',
  root: schema.content.not(schema.content.text()),
  version: 1,
});

const makeEditor = (
  initialValue: Array<Record<string, unknown>> = [
    { children: [{ text: 'alpha' }], type: 'p' },
    { children: [{ text: '' }], type: 'island' },
    { children: [{ text: 'omega' }], type: 'p' },
  ]
) =>
  createEditor({
    initialValue: initialValue as never,
    plugins: [testSchema, history()],
  });

type InvariantCase = Readonly<{
  id: string;
  light: boolean;
  run: () => Promise<void> | void;
}>;

const cases: InvariantCase[] = [
  {
    id: 'INV-1-trusted-registration-and-unforgeable-external-text',
    light: true,
    run: () => {
      let witnesses = 0;
      const root = domWindow.document.createElement('div');
      root.setAttribute('data-editor', 'true');
      const outerWrapper = domWindow.document.createElement('div');
      outerWrapper.append(root);

      const widgetHost = domWindow.document.createElement('div');
      widgetHost.setAttribute('contenteditable', 'false');
      const widgetInput = domWindow.document.createElement('input');
      widgetHost.append(widgetInput);

      const ownedTextHost = domWindow.document.createElement('div');
      const ownedChild = domWindow.document.createElement('span');
      ownedChild.setAttribute('data-editor-node', 'text');
      ownedTextHost.append(ownedChild);

      const extHost = domWindow.document.createElement('div');
      const extTextarea = domWindow.document.createElement('textarea');
      extHost.append(extTextarea);

      root.append(widgetHost, ownedTextHost, extHost);
      domWindow.document.body.append(outerWrapper);

      try {
        assert.throws(
          () => registerForeignSurface({ host: root, ownerRoot: root }),
          /editable root itself/
        );
        assert.throws(
          () => registerForeignSurface({ host: outerWrapper, ownerRoot: root }),
          /ancestor of the editable root/
        );
        assert.throws(
          () =>
            registerForeignSurface({ host: ownedTextHost, ownerRoot: root }),
          /owned editable document nodes/
        );

        const disposeWidget = registerForeignSurface({
          host: widgetHost,
          ownerRoot: root,
        });
        assert.throws(
          () => registerForeignSurface({ host: widgetHost, ownerRoot: root }),
          /already has an owner/
        );

        const disposeExt = registerExternalTextSurface({
          callbacks: { blur: () => {}, focus: () => {}, keyDown: () => {} },
          host: extHost,
          ownerRoot: root,
        });

        // Public widget registration is never spoofable as external-text.
        assert.equal(findExternalTextSurface(widgetInput), null);
        assert.equal(findForeignSurfaceRecord(widgetInput)?.kind, 'widget');
        assert.equal(
          classifyEditableTarget(root, widgetInput).kind,
          'foreign-surface'
        );
        // Native inputs inside widget keep native undo authority; external-text exempts it.
        assert.equal(isNativeTextControlTarget(widgetInput), true);
        assert.equal(isNativeTextControlTarget(extTextarea), false);
        assert.equal(
          classifyEditableTarget(root, extTextarea).kind,
          'external-text'
        );

        witnesses += 1;

        assertCalibration(
          'forging external-text from public widget fails',
          'FSB-AUTH-001',
          () => {
            assert.equal(
              findForeignSurfaceRecord(widgetInput)?.kind,
              'external-text',
              'FSB-AUTH-001'
            );
          }
        );

        disposeWidget();
        disposeExt();
      } finally {
        outerWrapper.remove();
      }

      assertReached('INV-1', witnesses >= 1, `witnesses=${witnesses}`);
    },
  },

  {
    id: 'INV-2-dom-integrity-should-ignore-tombstone-and-bounded-noneditable',
    light: true,
    run: () => {
      let witnesses = 0;
      const outerNonEditable = domWindow.document.createElement('div');
      outerNonEditable.setAttribute('contenteditable', 'false');
      const root = domWindow.document.createElement('div');
      root.setAttribute('contenteditable', 'true');
      root.setAttribute('data-editor', 'true');

      const editableP = domWindow.document.createElement('p');
      const editableText = domWindow.document.createTextNode('hello');
      editableP.append(editableText);

      const widgetHost = domWindow.document.createElement('div');
      widgetHost.setAttribute('contenteditable', 'false');
      widgetHost.setAttribute('data-editor-foreign-surface', '');
      const widgetInner = domWindow.document.createElement('span');
      widgetInner.textContent = 'before';
      widgetHost.append(widgetInner);

      const guardedHost = domWindow.document.createElement('div');
      guardedHost.setAttribute('contenteditable', 'false');
      const guardedInner = domWindow.document.createElement('span');
      guardedInner.textContent = 'protected';
      guardedHost.append(guardedInner);

      root.append(editableP, widgetHost, guardedHost);
      outerNonEditable.append(root);
      domWindow.document.body.append(outerNonEditable);

      let domChanges = 0;
      let repairs = 0;
      const scheduled: Array<() => void> = [];

      const observer = new DOMIntegrityObserver({
        consumeOwnedMutation: () => false,
        getAndroidMutationHandler: () => null,
        isAndroidMutationOwned: () => false,
        isCanonicalTextMutation: () => false,
        isComposing: () => false,
        onDOMChange: () => {
          domChanges += 1;
        },
        onRepair: () => {
          repairs += 1;
        },
        resolvePath: () => null,
        schedule: (cb) => {
          scheduled.push(cb);
          return () => {};
        },
      });

      const disposeWidget = registerForeignSurface({
        host: widgetHost,
        ownerRoot: root,
      });
      const disposeGuarded = registerForeignSurface({
        host: guardedHost,
        ownerRoot: root,
        shouldIgnoreMutation: () => false,
      });

      try {
        observer.connect(root);

        // 1. Descendant mutation inside registered widget is ignored AND does not thrash onDOMChange.
        widgetInner.textContent = 'after';
        observer.flushRecords();
        while (scheduled.length > 0) scheduled.shift()?.();
        assert.equal(widgetInner.textContent, 'after');
        assert.equal(domChanges, 0);
        assert.equal(repairs, 0);
        witnesses += 1;

        // 2. Explicit shouldIgnoreMutation: () => false overrides contenteditable=false and repairs!
        guardedInner.textContent = 'tampered';
        observer.flushRecords();
        while (scheduled.length > 0) scheduled.shift()?.();
        assert.equal(guardedInner.textContent, 'protected');
        assert.equal(repairs, 1);
        witnesses += 1;

        // 3. EDITOR_DOM_ATTRIBUTES directly on host itself are NEVER ignored!
        widgetHost.removeAttribute('data-editor-foreign-surface');
        observer.flushRecords();
        while (scheduled.length > 0) scheduled.shift()?.();
        assert.equal(
          widgetHost.hasAttribute('data-editor-foreign-surface'),
          true
        );
        assert.equal(repairs, 2);
        witnesses += 1;

        // 4. Child editable inside outer contenteditable="false" wrapper STILL repairs its own text!
        editableText.nodeValue = 'corrupted';
        observer.flushRecords();
        while (scheduled.length > 0) scheduled.shift()?.();
        assert.equal(editableText.nodeValue, 'hello');
        assert.equal(repairs, 3);
        witnesses += 1;

        // 5. Unregistering then removing host (React unmount tombstone) does NOT re-insert it!
        disposeWidget();
        assert.equal(isForeignSurfaceHostForRoot(root, widgetHost), true);
        widgetHost.remove();
        observer.flushRecords();
        while (scheduled.length > 0) scheduled.shift()?.();
        assert.equal(widgetHost.parentNode, null);
        assert.equal(repairs, 3);
        witnesses += 1;

        assertCalibration(
          'unbounded nonEditableOwner would skip repair',
          'FSB-OBS-001',
          () => {
            assert.equal(repairs, 0, 'FSB-OBS-001');
          }
        );
      } finally {
        disposeGuarded();
        observer.destroy();
        outerNonEditable.remove();
      }

      assertReached('INV-2', witnesses >= 5, `witnesses=${witnesses}`);
    },
  },

  {
    id: 'INV-3-shadow-dom-closed-root-and-composed-ranges',
    light: true,
    run: () => {
      let witnesses = 0;
      const lightEditor = domWindow.document.createElement('div');
      const shadowHost = domWindow.document.createElement('div');
      lightEditor.append(shadowHost);
      domWindow.document.body.append(lightEditor);

      // Simulate a closed ShadowRoot (host.shadowRoot === null, shadowRoot.host === shadowHost).
      const innerText = domWindow.document.createTextNode('shadow-val');
      const innerInput = domWindow.document.createElement('input');
      const fakeClosedShadow =
        domWindow.document.createDocumentFragment() as unknown as ShadowRoot;
      fakeClosedShadow.append(innerInput, innerText);
      Object.defineProperty(fakeClosedShadow, 'host', { value: shadowHost });
      Object.defineProperty(fakeClosedShadow, 'activeElement', {
        configurable: true,
        get: () => innerInput,
      });

      const wrongHost = domWindow.document.createElement('div');
      assert.throws(
        () => registerClosedShadowRoot(wrongHost, fakeClosedShadow),
        /host does not match/
      );

      // Ref-counting + observed preservation:
      observeClosedShadowRoot(shadowHost, fakeClosedShadow);
      const disposeA = registerClosedShadowRoot(shadowHost, fakeClosedShadow);
      const disposeB = registerClosedShadowRoot(shadowHost, fakeClosedShadow);

      const originalActiveDescriptor = Object.getOwnPropertyDescriptor(
        domWindow.Document.prototype,
        'activeElement'
      );
      Object.defineProperty(domWindow.document, 'activeElement', {
        configurable: true,
        get: () => shadowHost,
      });

      try {
        assert.equal(getActiveElement(domWindow.document), innerInput);
        disposeA();
        assert.equal(getActiveElement(domWindow.document), innerInput);
        disposeB();
        // Still reachable because observeClosedShadowRoot observed it.
        assert.equal(getActiveElement(domWindow.document), innerInput);
        witnesses += 1;

        // Registering a foreign surface with `root: fakeClosedShadow` registers
        // the closed shadow root and lets findForeignSurfaceRecord traverse out
        // of the shadow tree via shadowRoot.host.
        const disposeShadowSurface = registerForeignSurface({
          host: shadowHost,
          ownerRoot: lightEditor,
          root: fakeClosedShadow,
        });
        try {
          assert.equal(
            findForeignSurfaceRecord(innerInput, lightEditor)?.host,
            shadowHost
          );
          assert.equal(getActiveElement(domWindow.document), innerInput);
        } finally {
          disposeShadowSurface();
        }
        witnesses += 1;

        // Light-DOM editor hosting a Shadow DOM island still calls getComposedRanges({ shadowRoots }).
        let observedShadowRoots: readonly ShadowRoot[] = [];
        const fakeSelection = {
          anchorNode: shadowHost,
          anchorOffset: 0,
          direction: 'forward',
          focusNode: shadowHost,
          focusOffset: 0,
          getComposedRanges: (opts: {
            shadowRoots?: readonly ShadowRoot[];
          }) => {
            observedShadowRoots = opts.shadowRoots ?? [];
            return [
              {
                collapsed: false,
                endContainer: innerText,
                endOffset: 6,
                startContainer: innerText,
                startOffset: 0,
              },
            ];
          },
          rangeCount: 1,
        } as unknown as Selection;

        const points = readShadowAwareSelectionPoints(
          lightEditor,
          fakeSelection,
          [fakeClosedShadow]
        );
        assert.deepEqual(points, {
          anchor: [innerText, 0],
          focus: [innerText, 6],
        });
        assert.equal(observedShadowRoots.includes(fakeClosedShadow), true);
        witnesses += 1;

        // Cross-tree composed range fails closed on live Range conversion (never silently collapses).
        const lightText = domWindow.document.createTextNode('outside');
        lightEditor.append(lightText);
        const crossTreeSelection = {
          anchorNode: lightText,
          anchorOffset: 0,
          direction: 'forward',
          focusNode: shadowHost,
          focusOffset: 0,
          getComposedRanges: () => [
            {
              collapsed: false,
              endContainer: innerText,
              endOffset: 3,
              startContainer: lightText,
              startOffset: 1,
            },
          ],
          rangeCount: 1,
        } as unknown as Selection;

        assert.equal(
          readShadowAwareDOMSelectionRange(lightEditor, crossTreeSelection, [
            fakeClosedShadow,
          ]),
          null
        );
        // Static points still preserve both endpoints cleanly.
        assert.deepEqual(
          readShadowAwareSelectionPoints(lightEditor, crossTreeSelection, [
            fakeClosedShadow,
          ]),
          { anchor: [lightText, 1], focus: [innerText, 3] }
        );
        witnesses += 1;

        assertCalibration(
          'wrong host registration must fail',
          'host does not match',
          () => {
            registerClosedShadowRoot(wrongHost, fakeClosedShadow);
          }
        );
      } finally {
        if (originalActiveDescriptor) {
          Object.defineProperty(
            domWindow.document,
            'activeElement',
            originalActiveDescriptor
          );
        } else {
          delete (domWindow.document as { activeElement?: Element | null })
            .activeElement;
        }
        lightEditor.remove();
      }

      assertReached('INV-3', witnesses >= 3, `witnesses=${witnesses}`);
    },
  },

  {
    id: 'INV-4-sync-epoch-pipelining-middleware-and-exception-safety',
    light: true,
    run: () => {
      let witnesses = 0;
      const epoch = createSyncEpoch(5);
      const applied: number[] = [];

      // Stale revisions skipped.
      assert.equal(
        epoch.reconcile({ apply: () => applied.push(4), revision: 4 }),
        false
      );
      assert.equal(
        epoch.reconcile({ apply: () => applied.push(5), revision: 5 }),
        false
      );

      // Pipelined local writes L1 + L2: L1's echo stays suppressed even after L2 starts!
      const endL1 = epoch.beginLocal('L1');
      const endL2 = epoch.beginLocal('L2');

      assert.equal(
        epoch.reconcile({
          apply: () => applied.push(6),
          originToken: 'L1',
          revision: 6,
        }),
        false
      );
      assert.equal(epoch.appliedRevision(), 6);

      // Concurrent external revision 7 during active local write L2 MUST NOT be dropped!
      assert.equal(
        epoch.reconcile({
          apply: () => applied.push(7),
          originToken: 'remote-peer',
          revision: 7,
        }),
        true
      );
      assert.deepEqual(applied, [7]);

      // Middleware rewrite on L2 (`matchesLocal: false`) MUST reconcile!
      assert.equal(
        epoch.reconcile({
          apply: () => applied.push(8),
          matchesLocal: false,
          originToken: 'L2',
          revision: 8,
        }),
        true
      );
      assert.deepEqual(applied, [7, 8]);

      // Throwing inside apply() must NOT advance appliedRevision().
      assert.throws(() =>
        epoch.reconcile({
          apply: () => {
            throw new Error('view-failed');
          },
          revision: 9,
        })
      );
      assert.equal(epoch.appliedRevision(), 8);

      // Retrying revision 9 succeeds once apply() stops throwing.
      assert.equal(
        epoch.reconcile({ apply: () => applied.push(9), revision: 9 }),
        true
      );
      assert.equal(epoch.appliedRevision(), 9);

      // Idempotent double release does not underflow another active write with same token.
      endL1();
      endL1();
      const endL2Dup = epoch.beginLocal('L2');
      endL2();
      assert.equal(epoch.isLocalToken('L2'), true);
      endL2Dup();
      assert.equal(epoch.isLocalToken('L2'), false);
      witnesses += 1;

      assertCalibration(
        'negative initialRevision throws',
        'non-negative',
        () => {
          createSyncEpoch(-1);
        }
      );

      assertReached('INV-4', witnesses >= 1, `witnesses=${witnesses}`);
    },
  },

  {
    id: 'INV-5-foreign-undo-and-composition-and-escape-in-react',
    light: true,
    run: async () => {
      let witnesses = 0;
      const editor = makeEditor();
      const container = domWindow.document.createElement('div');
      domWindow.document.body.append(container);
      const reactRoot = createRoot(container);

      const blockedReasons: string[] = [];
      let localUndoCount = 0;
      let allowHostScope = true;
      const latestSurfaceBox: {
        current: ReturnType<typeof useForeignSurface> | null;
      } = { current: null };

      const Island = ({ mode }: { mode: 'host' | 'local' }) => {
        const surface = useForeignSurface({
          exitOnEscape: 'block',
          undo:
            mode === 'local'
              ? {
                  mode: 'local',
                  redo: () => true,
                  undo: () => {
                    localUndoCount += 1;
                    return true;
                  },
                }
              : {
                  focusPolicy: 'preserve',
                  mode: 'host',
                  onBlocked: (dir, reason) =>
                    blockedReasons.push(`${dir}:${reason}`),
                  validateHostBatch: () =>
                    allowHostScope ? 'allow' : 'outside-scope',
                },
        });
        React.useEffect(() => {
          latestSurfaceBox.current = surface;
        });

        return React.createElement(
          'div',
          {
            ...surface.surfaceProps,
            'data-testid': 'island',
            ref: surface.attach,
          },
          React.createElement('input', { 'data-testid': 'island-input' }),
          React.createElement('button', {
            'data-testid': 'island-btn',
            type: 'button',
          })
        );
      };

      const renderMode = (mode: 'host' | 'local') => {
        act(() => {
          reactRoot.render(
            React.createElement(
              EditorRoot,
              { editor },
              React.createElement(EditorContent, {
                renderElement: (props) =>
                  props.element.type === 'island'
                    ? React.createElement(
                        'div',
                        props.attributes,
                        React.createElement(Island, { mode }),
                        props.children
                      )
                    : React.createElement(
                        'p',
                        props.attributes,
                        props.children
                      ),
              })
            )
          );
        });
      };

      try {
        renderMode('host');

        const editable = must(
          container.querySelector<HTMLElement>('[data-editor="true"]'),
          'editable'
        );
        const islandInput = must(
          container.querySelector<HTMLInputElement>(
            '[data-testid="island-input"]'
          ),
          'islandInput'
        );
        const islandBtn = must(
          container.querySelector<HTMLButtonElement>(
            '[data-testid="island-btn"]'
          ),
          'islandBtn'
        );

        // Make a host edit to record a #14 history batch.
        const digestBefore = canonicalDocumentDigest(editor.read.value());
        editor.update((tx) => {
          tx.text.insert('!', { at: { offset: 5, path: [0, 0] } });
        });
        assert.notEqual(
          canonicalDocumentDigest(editor.read.value()),
          digestBefore
        );

        // 1. Native <input> inside widget keeps native undo (host undo NOT triggered).
        islandInput.focus();
        act(() => {
          islandInput.dispatchEvent(
            new domWindow.KeyboardEvent('keydown', {
              bubbles: true,
              cancelable: true,
              ctrlKey: true,
              key: 'z',
            })
          );
        });
        await flushTimers();
        assert.equal(
          (editor.read.children()[0] as { children: Array<{ text: string }> })
            .children[0].text,
          'alpha!'
        );
        witnesses += 1;

        // 2. Host undo blocked by validateHostBatch reports outside-scope cleanly.
        allowHostScope = false;
        islandBtn.focus();
        act(() => {
          islandBtn.dispatchEvent(
            new domWindow.KeyboardEvent('keydown', {
              bubbles: true,
              cancelable: true,
              ctrlKey: true,
              key: 'z',
            })
          );
        });
        await flushTimers();
        assert.deepEqual(blockedReasons, ['undo:outside-scope']);
        witnesses += 1;

        // 3. Host undo allowed replays #14 batch cleanly and restores exact canonical digest!
        allowHostScope = true;
        act(() => {
          islandBtn.dispatchEvent(
            new domWindow.KeyboardEvent('keydown', {
              bubbles: true,
              cancelable: true,
              ctrlKey: true,
              key: 'z',
            })
          );
        });
        await flushTimers();
        assert.equal(
          canonicalDocumentDigest(editor.read.value()),
          digestBefore
        );
        witnesses += 1;

        // 4. Foreign composition propagates to hasComposingForeignSurfaceForRoot,
        // gates host history replay, and clears on blur!
        editor.update((tx) => {
          tx.text.insert('?', { at: { offset: 5, path: [0, 0] } });
        });
        const digestWhileComposing = canonicalDocumentDigest(
          editor.read.value()
        );
        assert.equal(hasComposingForeignSurfaceForRoot(editable), false);
        act(() => {
          latestSurfaceBox.current?.setComposing(true);
        });
        assert.equal(hasComposingForeignSurfaceForRoot(editable), true);
        // Host Mod+Z on editable MUST be gated while foreign surface is composing!
        act(() => {
          editable.dispatchEvent(
            new domWindow.KeyboardEvent('keydown', {
              bubbles: true,
              cancelable: true,
              ctrlKey: true,
              key: 'z',
            })
          );
        });
        await flushTimers();
        assert.equal(
          canonicalDocumentDigest(editor.read.value()),
          digestWhileComposing
        );
        // Escape during foreign composition MUST NOT exit!
        act(() => {
          islandBtn.dispatchEvent(
            new domWindow.KeyboardEvent('keydown', {
              bubbles: true,
              cancelable: true,
              key: 'Escape',
            })
          );
        });
        assert.equal(hasComposingForeignSurfaceForRoot(editable), true);

        // Blur leaving host auto-clears foreign composing!
        const outsideBtn = domWindow.document.createElement('button');
        domWindow.document.body.append(outsideBtn);
        act(() => {
          outsideBtn.focus();
        });
        assert.equal(hasComposingForeignSurfaceForRoot(editable), false);
        outsideBtn.remove();
        witnesses += 1;

        // 5. Escape when NOT composing selects the host island block cleanly.
        islandBtn.focus();
        act(() => {
          islandBtn.dispatchEvent(
            new domWindow.KeyboardEvent('keydown', {
              bubbles: true,
              cancelable: true,
              key: 'Escape',
            })
          );
        });
        await flushTimers();
        const sel = editor.read.selection.value();
        assert.equal(sel?.kind, 'node');
        witnesses += 1;

        // 6. Local undo mode delegates without mutating host #14 history.
        renderMode('local');
        const btnLocal = must(
          container.querySelector<HTMLButtonElement>(
            '[data-testid="island-btn"]'
          ),
          'btnLocal'
        );
        btnLocal.focus();
        act(() => {
          btnLocal.dispatchEvent(
            new domWindow.KeyboardEvent('keydown', {
              bubbles: true,
              cancelable: true,
              ctrlKey: true,
              key: 'z',
            })
          );
        });
        assert.equal(localUndoCount, 1);
        witnesses += 1;
      } finally {
        act(() => {
          reactRoot.unmount();
        });
        container.remove();
      }

      assertReached('INV-5', witnesses >= 6, `witnesses=${witnesses}`);
    },
  },

  {
    id: 'INV-6-headless-foreign-search-and-nested-editor-source',
    light: true,
    run: () => {
      let witnesses = 0;
      const parentEditor = makeEditor([
        { children: [{ text: 'hello parent' }], type: 'p' },
        { children: [{ text: '' }], type: 'island' },
        { children: [{ text: '' }], type: 'island' },
      ]);
      const childEditor = makeEditor([
        { children: [{ text: 'hello nested child' }], type: 'p' },
      ]);

      const firstIslandNode = parentEditor.read.nodes.get([1])?.[0];
      const secondIslandNode = parentEditor.read.nodes.get([2])?.[0];
      const firstIslandKey = firstIslandNode
        ? parentEditor.key(firstIslandNode)
        : undefined;
      const secondIslandKey = secondIslandNode
        ? parentEditor.key(secondIslandNode)
        : undefined;

      const controller = createSearchController(parentEditor);
      let clearCalls = 0;
      let notifyCount = 0;
      const unsubNotify = controller.subscribe(() => {
        notifyCount += 1;
      });
      const revealed: string[] = [];

      const nestedSource = createNestedEditorSearchSource(childEditor, {
        anchorNodeKey: secondIslandKey,
        id: 'nested-1',
        onReveal: (match) => {
          revealed.push(match.text);
          return true;
        },
      });
      const wrappedSource = {
        ...nestedSource,
        clearHighlights: () => {
          clearCalls += 1;
          nestedSource.clearHighlights?.();
        },
      };

      const unregisterNested = controller.registerForeignSource(wrappedSource);

      // Register an earlier-anchored read-only source AFTER nested-1 to verify
      // anchor-path ordering (path [1] sorts before [2]) and no-replace behavior.
      const unregisterEarlier = controller.registerForeignSource({
        anchorNodeKey: firstIslandKey,
        id: 'earlier-ro',
        query: (q) =>
          q === 'hello' ? [{ from: 0, id: 'ro-0', text: 'hello', to: 5 }] : [],
      });

      // Register a throwing source to verify per-source isolation.
      const unregisterFaulty = controller.registerForeignSource({
        id: 'faulty',
        query: () => {
          throw new Error('boom');
        },
      });

      try {
        controller.search('hello');
        const snap1 = controller.snapshot();

        assert.equal(snap1.count, 1);
        assert.equal(snap1.foreignCount, 2);
        assert.equal(snap1.totalCount, 3);
        assert.equal(snap1.activeEntry?.kind, 'document');
        // Earlier-anchored source [1] must sort ahead of [2] regardless of registration order.
        const initialForeign = controller.foreignMatches();
        assert.equal(initialForeign[0]?.sourceId, 'earlier-ro');
        assert.equal(initialForeign[0]?.from, 0);
        assert.equal(initialForeign[0]?.to, 5);
        assert.equal(initialForeign[1]?.sourceId, 'nested-1');
        assert.equal(initialForeign[1]?.from, 0);
        assert.equal(initialForeign[1]?.to, 5);
        // Read-only foreign source returns false on replaceForeignMatch.
        assert.equal(
          controller.replaceForeignMatch(
            must(initialForeign[0], 'roMatch').id,
            'nope'
          ),
          false
        );
        witnesses += 1;

        // move(+1) steps to earlier-ro, move(+1) steps to nested-1!
        controller.move(1);
        assert.equal(
          controller.snapshot().activeForeignMatch?.sourceId,
          'earlier-ro'
        );
        controller.move(1);
        const snap2 = controller.snapshot();

        assert.equal(snap2.activeEntry?.kind, 'foreign');
        assert.equal(snap2.activeForeignMatch?.sourceId, 'nested-1');
        assert.equal(snap2.activeMatch, null);

        // Reveal & replace single foreign match.
        const foreignId = must(
          snap2.activeForeignMatch,
          'activeForeignMatch'
        ).id;
        assert.equal(controller.revealForeignMatch(foreignId), true);
        assert.deepEqual(revealed, ['hello']);

        // Single-doc replaceAll replaces ONLY document match, preserving atomic single-doc tx!
        assert.equal(controller.replaceAll('hi'), 1);
        assert.equal(
          (
            parentEditor.read.children()[0] as {
              children: Array<{ text: string }>;
            }
          ).children[0].text,
          'hi parent'
        );
        // Active foreign match stays preserved on nested-1!
        const snap3 = controller.snapshot();

        assert.equal(snap3.count, 0);
        assert.equal(snap3.foreignCount, 2);
        assert.equal(snap3.totalCount, 2);
        assert.equal(snap3.activeEntry?.kind, 'foreign');
        assert.equal(snap3.activeForeignMatch?.id, foreignId);
        witnesses += 1;

        // Live subscribe: editing childEditor updates parent controller immediately
        // and preserves the previously active foreign match id!
        childEditor.update((tx) => {
          tx.text.insert(' hello', { at: { offset: 18, path: [0, 0] } });
        });
        assert.equal(controller.snapshot().foreignCount, 3);
        assert.equal(controller.snapshot().activeForeignMatch?.id, foreignId);
        witnesses += 1;

        // Move to the last foreign match, then replace it so active index clamps to length - 1!
        controller.move(1);
        const lastForeignId = must(
          controller.snapshot().activeForeignMatch,
          'lastForeignMatch'
        ).id;
        assert.notEqual(lastForeignId, foreignId);
        assert.equal(controller.replaceForeignMatch(lastForeignId, 'yo'), true);
        assert.equal(controller.snapshot().foreignCount, 2);
        assert.equal(controller.snapshot().activeForeignMatch?.id, foreignId);
        witnesses += 1;

        // Clear calls clearHighlights on all sources and notifies subscribers exactly once.
        const notifiesBeforeClear = notifyCount;
        controller.clear();
        assert.equal(clearCalls >= 1, true);
        assert.equal(controller.snapshot().totalCount, 0);
        assert.equal(notifyCount - notifiesBeforeClear, 1);

        // Unregistering while cleared (no active query) should not spuriously notify.
        const notifiesBeforeUnreg = notifyCount;
        unregisterEarlier();
        assert.equal(notifyCount, notifiesBeforeUnreg);

        // Duplicate source id throws.
        assert.throws(
          () =>
            controller.registerForeignSource({
              id: 'nested-1',
              query: () => [],
            }),
          /already registered/
        );
        witnesses += 1;
      } finally {
        unsubNotify();
        unregisterEarlier();
        unregisterFaulty();
        unregisterNested();
        controller.destroy();
      }

      assertReached('INV-6', witnesses >= 5, `witnesses=${witnesses}`);
    },
  },

  {
    id: 'INV-7-nested-editor-physical-dom-portal-and-context-reset',
    light: true,
    run: async () => {
      let witnesses = 0;
      const parentEditor = makeEditor();
      const childEditor = makeEditor([
        { children: [{ text: 'nested text' }], type: 'p' },
      ]);
      const portalEditor = makeEditor([
        { children: [{ text: 'portal text' }], type: 'p' },
      ]);
      const container = domWindow.document.createElement('div');
      const portalHost = domWindow.document.createElement('div');
      domWindow.document.body.append(container, portalHost);
      const reactRoot = createRoot(container);

      const observedChildChromeBox: { current: unknown } = {
        current: 'unset',
      };

      const ChildChromeProbe = () => {
        const value = React.useContext(EditableDOMRuntimeContext);
        React.useEffect(() => {
          observedChildChromeBox.current = value;
        }, [value]);
        return null;
      };

      try {
        act(() => {
          reactRoot.render(
            React.createElement(
              EditorRoot,
              { editor: parentEditor },
              React.createElement(EditorContent, {
                renderElement: (props) =>
                  props.element.type === 'island'
                    ? React.createElement(
                        'div',
                        props.attributes,
                        React.createElement(
                          'div',
                          { contentEditable: false },
                          React.createElement(
                            EditorRoot,
                            {
                              editor: childEditor,
                              nested: {
                                exitOnEscape: 'block',
                                exitOnTab: true,
                                undo: 'local',
                              },
                            },
                            React.createElement(ChildChromeProbe),
                            React.createElement(EditorContent, {
                              'data-testid': 'child-editable',
                            } as never)
                          ),
                          createPortal(
                            React.createElement(
                              EditorRoot,
                              {
                                editor: portalEditor,
                                nested: { exitOnEscape: 'block' },
                              },
                              React.createElement(EditorContent, {
                                'data-testid': 'portal-editable',
                              } as never)
                            ),
                            portalHost
                          )
                        ),
                        props.children
                      )
                    : React.createElement(
                        'p',
                        props.attributes,
                        props.children
                      ),
              })
            )
          );
        });

        const parentRoot = must(
          container.querySelector<HTMLElement>('[data-editor="true"]'),
          'parentRoot'
        );
        const childRoot = must(
          container.querySelector<HTMLElement>(
            '[data-testid="child-editable"]'
          ),
          'childRoot'
        );
        const portalRoot = must(
          portalHost.querySelector<HTMLElement>(
            '[data-testid="portal-editable"]'
          ),
          'portalRoot'
        );

        // 1. OwnedEditorRootContent resets EditableDOMRuntimeContext to null for child chrome!
        assert.equal(observedChildChromeBox.current, null);
        witnesses += 1;

        // 2. Physically-contained child registers as nested-editor on parent; portal does NOT!
        assert.equal(
          findForeignSurfaceRecord(childRoot, parentRoot)?.kind,
          'nested-editor'
        );
        assert.equal(findForeignSurfaceRecord(portalRoot, parentRoot), null);
        witnesses += 1;

        // 3. Pressing Escape in portaled editor NEVER hijacks parent selection!
        parentEditor.update((tx) => {
          tx.selection.set({
            anchor: { offset: 2, path: [0, 0] },
            focus: { offset: 2, path: [0, 0] },
          });
        });
        act(() => {
          portalRoot.dispatchEvent(
            new domWindow.KeyboardEvent('keydown', {
              bubbles: true,
              cancelable: true,
              key: 'Escape',
            })
          );
        });
        assert.equal(parentEditor.read.selection.value()?.kind, 'text');
        witnesses += 1;

        // 4. Pressing Escape in physically-contained child exits to parent host block!
        act(() => {
          childRoot.dispatchEvent(
            new domWindow.KeyboardEvent('keydown', {
              bubbles: true,
              cancelable: true,
              key: 'Escape',
            })
          );
        });
        await flushTimers();
        assert.equal(parentEditor.read.selection.value()?.kind, 'node');
        witnesses += 1;
      } finally {
        act(() => {
          reactRoot.unmount();
        });
        container.remove();
        portalHost.remove();
      }

      assertReached('INV-7', witnesses >= 4, `witnesses=${witnesses}`);
    },
  },

  {
    id: 'INV-8-two-phase-nodekey-scroll-resolution',
    light: true,
    run: () => {
      let witnesses = 0;
      const root = domWindow.document.createElement('div');
      const host = domWindow.document.createElement('div');
      root.append(host);
      domWindow.document.body.append(root);

      const events: string[] = [];
      const fakeRect = {
        bottom: 120,
        height: 40,
        left: 10,
        right: 210,
        toJSON: () => ({}),
        top: 80,
        width: 200,
        x: 10,
        y: 80,
      } as DOMRect;

      const dispose = registerForeignSurface({
        host,
        nodeKey: 'k-island' as never,
        ownerRoot: root,
        resolveScrollTarget: (target) => {
          events.push('resolve');
          return Array.isArray(target) && target[0] === 1
            ? {
                path: [1],
                scroll: () => {
                  events.push('scroll');
                  return fakeRect;
                },
              }
            : null;
        },
      });

      try {
        const resolved = resolveForeignSurfaceScrollTarget(
          root,
          [1],
          ['k-island' as never]
        );
        assert.ok(resolved);
        assert.deepEqual(resolved.path, [1]);
        // Two-phase: scroll() has NOT run during resolution!
        assert.deepEqual(events, ['resolve']);
        // Caller runs reveal first, THEN scroll():
        events.push('reveal');
        assert.equal(resolved.scroll(), fakeRect);
        assert.deepEqual(events, ['resolve', 'reveal', 'scroll']);
        witnesses += 1;
      } finally {
        dispose();
        root.remove();
      }

      assertReached('INV-8', witnesses >= 1, `witnesses=${witnesses}`);
    },
  },
];

const main = async () => {
  const runnable = cases.filter((entry) => {
    if (selectedCase) return entry.id === selectedCase;
    return isLight ? entry.light : true;
  });

  if (runnable.length === 0) {
    throw new Error(
      `No foreign-surface invariant cases matched: ${selectedCase}`
    );
  }

  for (const entry of runnable) {
    await entry.run();
  }

  console.log(
    `[foreign-surface-invariants] PASS ${runnable.length} case(s)${isLight ? ' (--light)' : ''}`
  );
};

main().catch((error: unknown) => {
  console.error('[foreign-surface-invariants] FAIL:', error);
  process.exit(1);
});
