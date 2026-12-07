import assert from 'node:assert/strict';

import { JSDOM } from 'jsdom';

import { assertCalibration, assertReached } from './oracle-assertions';

const args = process.argv.slice(2);
const isLight = args.includes('--light');
const caseFlag = args.find((arg) => arg.startsWith('--case='));
const selectedCase = caseFlag ? caseFlag.slice('--case='.length) : null;

// Register JSDOM before loading React and Plite DOM/React modules.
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
    requestAnimationFrame: (callback: FrameRequestCallback) =>
      domWindow.setTimeout(() => callback(Date.now()), 0),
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
(globalThis as unknown as { React: typeof React }).React = React;
const { act } = React;
const { createRoot } = await import('react-dom/client');
const { renderToStaticMarkup } = await import('react-dom/server');

const { createEditor, createEditorView } = await import('../src/index');
const { setEditorFocused, setEditorReadOnly } =
  await import('../src/core/public-state');
const {
  claimFocusRequest,
  DOMEditor,
  isFocusRequestedElsewhere,
  registerFocusRetryCancel,
  watchFocusSuperseded,
} = await import('../src/dom/plugin/dom-editor');
const {
  EditorContent,
  EditorRoot,
  useEditorContext,
  useEditorFocused,
  useEditorReadOnly,
} = await import('../src/react/index');
const { InlineVoidShell } =
  await import('../src/react/components/plite-void-shell');
const { focusPliteEditableAfterEventFrame } =
  await import('../src/react/hooks/focus-plite-editable');

const MAX_OWNED_EDITOR_ROOT_PROVIDERS = 5;
const REACT_CONTEXT_TYPEOF = Symbol.for('react.context');
const REACT_PROVIDER_TYPEOF = Symbol.for('react.provider');

type ReactFiberLike = {
  child: ReactFiberLike | null;
  return: ReactFiberLike | null;
  sibling: ReactFiberLike | null;
  type: unknown;
};

const isContextProviderFiber = (fiber: ReactFiberLike) => {
  const type = fiber.type as { $$typeof?: symbol } | null | undefined;

  return (
    typeof type === 'object' &&
    type !== null &&
    (type.$$typeof === REACT_CONTEXT_TYPEOF ||
      type.$$typeof === REACT_PROVIDER_TYPEOF)
  );
};

const findFiberOnPath = (
  root: ReactFiberLike | null,
  predicate: (fiber: ReactFiberLike) => boolean
): ReactFiberLike | null => {
  if (!root) return null;
  if (predicate(root)) return root;

  return (
    findFiberOnPath(root.child, predicate) ??
    findFiberOnPath(root.sibling, predicate)
  );
};

const countProvidersBetween = (
  leaf: ReactFiberLike,
  ancestorType: unknown
): number => {
  let count = 0;
  let current = leaf.return;

  while (current && current.type !== ancestorType) {
    if (isContextProviderFiber(current)) {
      count += 1;
    }
    current = current.return;
  }

  assert.equal(
    current?.type,
    ancestorType,
    'Expected ancestor component on React fiber chain'
  );

  return count;
};

const assertProviderDepthCeiling = (providerCount: number, ceiling: number) => {
  assert.ok(
    providerCount <= ceiling,
    `EditorRoot mounted ${providerCount} context providers, exceeding ceiling ${ceiling}`
  );
};

const assertZeroRootRerenders = (
  beforeCount: number,
  afterCount: number,
  label: string
) => {
  assert.equal(
    afterCount,
    beforeCount,
    `${label}: expected 0 EditorRoot re-renders on focus/blur, got ${afterCount - beforeCount}`
  );
};

const assertInlineVoidNonDraggable = (html: string, mode: string) => {
  assert.ok(
    html.includes('data-editor-void="true"') ||
      html.includes('data-editor-inline="true"'),
    `InlineVoidShell (${mode}) did not render expected void host markup`
  );
  assert.ok(
    !/\bdraggable(?:=|\s|>)/u.test(html),
    `InlineVoidShell (${mode}) rendered unexpected draggable attribute: ${html}`
  );
};

const assertUncontrolledReadOnlySync = (
  expected: boolean,
  observedHook: boolean,
  writeThrew: boolean,
  step: string
) => {
  assert.equal(
    observedHook,
    expected,
    `${step}: useEditorReadOnly() returned ${observedHook}, expected ${expected}`
  );
  assert.equal(
    writeThrew,
    expected,
    `${step}: write threw=${writeThrew}, expected ${expected}`
  );
};

const assertSingleFocusOwner = (
  cancelled: boolean,
  superseded: boolean,
  label: string
) => {
  assert.equal(
    cancelled,
    true,
    `${label}: prior focus retry was not cancelled`
  );
  assert.equal(
    superseded,
    true,
    `${label}: prior focus request was not marked superseded`
  );
};

const mountIntoContainer = (element: React.ReactNode) => {
  const container = document.createElement('div');

  document.body.append(container);
  const root = createRoot(container);

  act(() => {
    root.render(element);
  });

  return {
    container,
    root,
    unmount: () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
};

const witnesses = {
  focusRerenderVerified: false,
  focusRequestOwnerVerified: false,
  inlineVoidCheckedModes: 0,
  providerDepthCount: -1,
  ssrNestedDepthVerified: 0,
  uncontrolledTransitionsVerified: 0,
};

const cases: ReadonlyArray<{ id: string; run: () => Promise<void> | void }> = [
  {
    id: 'editor-root-provider-depth',
    run: () => {
      const depth = isLight ? 16 : 28;
      let node: Record<string, unknown> = {
        children: [{ text: 'deep-leaf-text' }],
        type: 'paragraph',
      };

      for (let i = 0; i < depth; i += 1) {
        node = { children: [node], type: 'blockquote' };
      }

      const editor = createEditor({ initialValue: [node as never] });
      const html = renderToStaticMarkup(
        React.createElement(
          EditorRoot,
          { editor },
          React.createElement(EditorContent, { 'aria-label': 'Deep SSR' })
        )
      );

      assert.ok(
        html.includes('data-editor-node="text"') &&
          html.includes('deep-leaf-text'),
        'Deep nested SSR output dropped text wrapper or leaf content'
      );
      witnesses.ssrNestedDepthVerified = depth;

      const Probe = () => null;
      const mounted = mountIntoContainer(
        React.createElement(
          EditorRoot,
          { editor },
          React.createElement(Probe, null)
        )
      );

      try {
        const internalRoot = (
          mounted.root as unknown as {
            _internalRoot?: { current?: ReactFiberLike };
          }
        )._internalRoot?.current;
        const probeFiber = findFiberOnPath(
          internalRoot ?? null,
          (fiber) => fiber.type === Probe
        );

        assert.ok(probeFiber, 'Could not locate Probe fiber under EditorRoot');
        const providerCount = countProvidersBetween(probeFiber, EditorRoot);

        assertProviderDepthCeiling(
          providerCount,
          MAX_OWNED_EDITOR_ROOT_PROVIDERS
        );
        witnesses.providerDepthCount = providerCount;
      } finally {
        mounted.unmount();
      }
    },
  },
  {
    id: 'focus-zero-root-rerender',
    run: async () => {
      const editor = createEditor({
        initialValue: [{ children: [{ text: 'hello' }], type: 'paragraph' }],
      });
      const state = {
        mountedView: null as ReturnType<typeof useEditorContext> | null,
        observedInnerFocused: [] as boolean[],
        observedOuterFocused: [] as boolean[],
        siblingRenders: 0,
      };

      const Sibling = () => {
        const view = useEditorContext();

        React.useLayoutEffect(() => {
          state.siblingRenders += 1;
          state.mountedView = view;
        });

        return null;
      };
      const OuterFocusReader = () => {
        const focused = useEditorFocused();

        React.useLayoutEffect(() => {
          state.observedOuterFocused.push(focused);
        }, [focused]);

        return React.createElement('span', null, String(focused));
      };
      const InnerFocusReader = () => {
        const focused = useEditorFocused();

        React.useLayoutEffect(() => {
          state.observedInnerFocused.push(focused);
        }, [focused]);

        return React.createElement('span', null, String(focused));
      };
      const mounted = mountIntoContainer(
        React.createElement(
          EditorRoot,
          { editor },
          React.createElement(Sibling, null),
          React.createElement(OuterFocusReader, null),
          React.createElement(EditorContent, {
            'aria-label': 'Focus test',
            renderElement: ({ attributes, children }: any) =>
              React.createElement(
                'p',
                attributes,
                children,
                React.createElement(InnerFocusReader, null)
              ),
          })
        )
      );

      try {
        const view = state.mountedView;

        assert.ok(view, 'Expected mounted view from EditorRoot');
        const editable = DOMEditor.editable(view);

        assert.ok(editable, 'Expected mounted editable element');
        const rendersAfterMount = state.siblingRenders;

        assert.equal(state.observedOuterFocused.at(-1), false);
        assert.equal(state.observedInnerFocused.at(-1), false);

        // DOM focus and blur must update useEditorFocused() synchronously
        // inside the event turn with zero EditorRoot re-renders.
        act(() => {
          editable.focus();
        });
        assert.equal(state.observedOuterFocused.at(-1), true);
        assert.equal(state.observedInnerFocused.at(-1), true);
        assertZeroRootRerenders(
          rendersAfterMount,
          state.siblingRenders,
          'dom-focus'
        );

        act(() => {
          editable.blur();
        });
        assert.equal(state.observedOuterFocused.at(-1), false);
        assert.equal(state.observedInnerFocused.at(-1), false);
        assertZeroRootRerenders(
          rendersAfterMount,
          state.siblingRenders,
          'dom-blur'
        );

        await act(async () => {
          setEditorFocused(view, true);
          await Promise.resolve();
        });
        assert.equal(state.observedOuterFocused.at(-1), true);
        assert.equal(state.observedInnerFocused.at(-1), true);
        assertZeroRootRerenders(
          rendersAfterMount,
          state.siblingRenders,
          'focus'
        );

        await act(async () => {
          setEditorFocused(view, false);
          await Promise.resolve();
        });
        assert.equal(state.observedOuterFocused.at(-1), false);
        assert.equal(state.observedInnerFocused.at(-1), false);
        assertZeroRootRerenders(
          rendersAfterMount,
          state.siblingRenders,
          'blur'
        );
        witnesses.focusRerenderVerified = true;
      } finally {
        mounted.unmount();
      }
    },
  },
  {
    id: 'inline-void-shell-non-draggable',
    run: () => {
      const editor = createEditor({
        initialValue: [{ children: [{ text: '' }], type: 'paragraph' }],
      });

      for (const readOnly of [false, true]) {
        const html = renderToStaticMarkup(
          React.createElement(
            EditorRoot,
            { editor, readOnly },
            React.createElement(
              InlineVoidShell,
              { content: React.createElement('span', null, '@mention') },
              React.createElement('span', null, '')
            )
          )
        );

        assertInlineVoidNonDraggable(html, readOnly ? 'readOnly' : 'writable');
        witnesses.inlineVoidCheckedModes += 1;
      }
    },
  },
  {
    id: 'uncontrolled-readonly-policy',
    run: () => {
      const verifyView = (
        initialReadOnly: boolean,
        steps: ReadonlyArray<{ expected: boolean; setTo?: boolean }>
      ) => {
        const editor = createEditor({
          initialValue: [{ children: [{ text: 'abc' }], type: 'paragraph' }],
        });
        const view = createEditorView(editor, { readOnly: initialReadOnly });
        const probeState = {
          currentReadOnly: initialReadOnly,
          mountedView: null as ReturnType<typeof useEditorContext> | null,
        };

        const Probe = () => {
          const liveView = useEditorContext();
          const readOnly = useEditorReadOnly();

          React.useLayoutEffect(() => {
            probeState.mountedView = liveView;
            probeState.currentReadOnly = readOnly;
          }, [liveView, readOnly]);

          return null;
        };
        const mounted = mountIntoContainer(
          React.createElement(
            EditorRoot,
            { editor: view },
            React.createElement(Probe, null)
          )
        );

        const tryWrite = () => {
          let threw = false;

          act(() => {
            try {
              const liveView = probeState.mountedView;

              assert.ok(liveView, 'Expected mounted view');
              liveView.update((tx) => {
                tx.text.insert('x', { at: { path: [0, 0], offset: 0 } });
              });
            } catch {
              threw = true;
            }
          });

          return threw;
        };

        try {
          for (const [stepIndex, step] of steps.entries()) {
            const { setTo } = step;

            if (setTo !== undefined) {
              act(() => {
                setEditorReadOnly(view, setTo);
              });
            }
            assertUncontrolledReadOnlySync(
              step.expected,
              probeState.currentReadOnly,
              tryWrite(),
              `initial=${initialReadOnly} step=${stepIndex} expected=${step.expected}`
            );
            witnesses.uncontrolledTransitionsVerified += 1;
          }
        } finally {
          mounted.unmount();
        }
      };

      // Initially read-only uncontrolled view unlocks and relocks live.
      verifyView(true, [
        { expected: true },
        { expected: false, setTo: false },
        { expected: true, setTo: true },
      ]);
      // Initially writable uncontrolled view keeps mounted policy independent.
      verifyView(false, [
        { expected: false },
        { expected: false, setTo: true },
        { expected: false, setTo: false },
      ]);
    },
  },
  {
    id: 'single-focus-request-owner',
    run: () => {
      const editorA = createEditor({
        initialValue: [{ children: [{ text: 'a' }], type: 'paragraph' }],
      });
      const editorB = createEditor({
        initialValue: [{ children: [{ text: 'b' }], type: 'paragraph' }],
      });
      const captured = {
        mountedA: null as ReturnType<typeof useEditorContext> | null,
        mountedB: null as ReturnType<typeof useEditorContext> | null,
      };
      const CaptureA = () => {
        const view = useEditorContext();

        React.useLayoutEffect(() => {
          captured.mountedA = view;
        }, [view]);
        return null;
      };
      const CaptureB = () => {
        const view = useEditorContext();

        React.useLayoutEffect(() => {
          captured.mountedB = view;
        }, [view]);
        return null;
      };
      const mounted = mountIntoContainer(
        React.createElement(
          React.Fragment,
          null,
          React.createElement(
            EditorRoot,
            { editor: editorA },
            React.createElement(CaptureA, null),
            React.createElement(EditorContent, { 'aria-label': 'Editor A' })
          ),
          React.createElement(
            EditorRoot,
            { editor: editorB },
            React.createElement(CaptureB, null),
            React.createElement(EditorContent, { 'aria-label': 'Editor B' })
          )
        )
      );

      try {
        const viewA = captured.mountedA;
        const viewB = captured.mountedB;

        assert.ok(viewA && viewB, 'Expected mounted views for A and B');
        const elA = DOMEditor.editable(viewA);
        const elB = DOMEditor.editable(viewB);

        assert.ok(elA && elB, 'Expected mounted DOM elements for A and B');

        claimFocusRequest(viewA, elA);
        const watchA = watchFocusSuperseded(viewA, elA);
        let cancel1Count = 0;
        let cancel2Count = 0;

        registerFocusRetryCancel(viewA, () => {
          cancel1Count += 1;
        });
        // Registering a second retry on the same editor cancels the prior one immediately.
        registerFocusRetryCancel(viewA, () => {
          cancel2Count += 1;
        });
        assert.equal(cancel1Count, 1);
        assert.equal(cancel2Count, 0);

        // DOMEditor.blur must cancel pending retries and release page ownership.
        DOMEditor.blur(viewA);
        assertSingleFocusOwner(cancel2Count === 1, watchA(), 'blur-cancels');
        assert.equal(isFocusRequestedElsewhere(viewB, elB), false);

        // Intervening claim + blur on another editor must still supersede an
        // earlier watcher captured while no editor held page focus (no ABA).
        const watchBIdle = watchFocusSuperseded(viewB, elB);

        claimFocusRequest(viewA, elA);
        DOMEditor.blur(viewA);
        assertSingleFocusOwner(true, watchBIdle(), 'claim-blur-aba');
        assert.equal(isFocusRequestedElsewhere(viewB, elB), false);

        // Claiming on B supersedes A's focus request across the page.
        claimFocusRequest(viewA, elA);
        const watchA2 = watchFocusSuperseded(viewA, elA);

        assert.equal(isFocusRequestedElsewhere(viewB, elB), true);
        claimFocusRequest(viewB, elB);
        assertSingleFocusOwner(true, watchA2(), 'peer-claim-supersedes');
        assert.equal(isFocusRequestedElsewhere(viewA, elA), true);

        // Unmounting cancels retries scheduled via focusPliteEditableAfterEventFrame.
        let scheduledStillLive = true;
        const cancelFrame = focusPliteEditableAfterEventFrame(viewA as never);
        const cleanup = registerFocusRetryCancel(viewA, () => {
          scheduledStillLive = false;
          cancelFrame();
        });

        assert.equal(typeof cleanup, 'function');
        mounted.unmount();
        assert.equal(
          scheduledStillLive,
          false,
          'Expected Editable unmount to supersede and cancel pending focus retry'
        );
        witnesses.focusRequestOwnerVerified = true;
      } finally {
        if (mounted.container.isConnected) {
          mounted.unmount();
        }
      }
    },
  },
];

// Non-vacuous calibration: prove every invariant assertion fails on a violation.
assertCalibration('provider-depth-ceiling', 'exceeding ceiling', () => {
  assertProviderDepthCeiling(
    MAX_OWNED_EDITOR_ROOT_PROVIDERS + 1,
    MAX_OWNED_EDITOR_ROOT_PROVIDERS
  );
});
assertCalibration(
  'focus-zero-root-rerender',
  'expected 0 EditorRoot re-renders',
  () => {
    assertZeroRootRerenders(1, 2, 'calibration');
  }
);
assertCalibration(
  'inline-void-non-draggable',
  'unexpected draggable attribute',
  () => {
    assertInlineVoidNonDraggable(
      '<span data-editor-void="true" draggable="true"></span>',
      'calibration'
    );
  }
);
assertCalibration('uncontrolled-readonly-sync', 'useEditorReadOnly()', () => {
  assertUncontrolledReadOnlySync(true, false, false, 'calibration');
});
assertCalibration(
  'single-focus-owner',
  'prior focus retry was not cancelled',
  () => {
    assertSingleFocusOwner(false, false, 'calibration');
  }
);

let casesRun = 0;

for (const entry of cases) {
  if (selectedCase && entry.id !== selectedCase) continue;
  await entry.run();
  casesRun += 1;
}

if (!selectedCase) {
  assertReached('casesRun', casesRun >= 5, `casesRun=${casesRun}`);
  assertReached(
    'ssrNestedDepthVerified',
    witnesses.ssrNestedDepthVerified >= 16,
    `depth=${witnesses.ssrNestedDepthVerified}`
  );
  assertReached(
    'providerDepthCount',
    witnesses.providerDepthCount >= 1 &&
      witnesses.providerDepthCount <= MAX_OWNED_EDITOR_ROOT_PROVIDERS,
    `providers=${witnesses.providerDepthCount}`
  );
  assertReached('focusRerenderVerified', witnesses.focusRerenderVerified);
  assertReached(
    'inlineVoidCheckedModes',
    witnesses.inlineVoidCheckedModes >= 2,
    `modes=${witnesses.inlineVoidCheckedModes}`
  );
  assertReached(
    'uncontrolledTransitionsVerified',
    witnesses.uncontrolledTransitionsVerified >= 6,
    `transitions=${witnesses.uncontrolledTransitionsVerified}`
  );
  assertReached(
    'focusRequestOwnerVerified',
    witnesses.focusRequestOwnerVerified
  );
}

console.log(
  `react-invariants passed (${casesRun} cases, providers=${witnesses.providerDepthCount}/${MAX_OWNED_EDITOR_ROOT_PROVIDERS}, ssrDepth=${witnesses.ssrNestedDepthVerified}, mode=${isLight ? 'light' : 'full'})`
);
