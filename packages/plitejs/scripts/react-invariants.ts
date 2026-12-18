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

const {
  createEditor,
  createEditorView,
  defineLens,
  definePlugin,
  schema,
  TextApi,
} = await import('../src/index');
const { setEditorFocused, setEditorReadOnly } =
  await import('../src/core/view-state');
const { IS_NODE_MAP_DIRTY, isDOMSyncMutation } =
  await import('../src/dom/internal');
const { onDOMNodeMapClean } =
  await import('../src/dom/plugin/dom-root-runtime');
const { dom } = await import('../src/dom/index');
const {
  claimFocusRequest,
  DOMEditor,
  isFocusRequestedElsewhere,
  registerFocusRetryCancel,
  watchFocusSuperseded,
} = await import('../src/dom/plugin/dom-editor');
const {
  createEditor: createReactEditor,
  EditorContent,
  EditorRoot,
  useEditorContext,
  useEditorFocused,
  useEditorReadOnly,
} = await import('../src/react/index');
const { EditableBlockFlow } =
  await import('../src/react/components/editable-block-flow');
const { InlineVoidShell } =
  await import('../src/react/components/plite-void-shell');
const { getMountedEditableDOMRuntime } =
  await import('../src/react/editable/mounted-dom-runtimes');
const { focusPliteEditableAfterEventFrame } =
  await import('../src/react/hooks/focus-plite-editable');
const { useRequiredEditorSelectorContext } =
  await import('../src/react/hooks/use-editor-selector');
const {
  bumpDOMTextRenderRevision,
  createNativeNodeBinder,
  findDirectRootChildForNodeKey,
  getPliteNodeElementByKey,
} = await import('../src/react/hooks/use-plite-node-ref');
const { createEditableViewportPlan } =
  await import('../src/react/viewport-plan');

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

const assertBlockFlowRowOrder = (
  observedIndexes: readonly string[],
  expectedIndexes: readonly string[],
  label: string
) => {
  assert.deepEqual(
    observedIndexes,
    expectedIndexes,
    `${label}: virtualized block-flow DOM order drifted (${observedIndexes.join(',')} !== ${expectedIndexes.join(',')})`
  );
};

const assertBlockFlowSelectionExport = (
  exportCount: number,
  expectedMin: number,
  nodeMapDirty: boolean,
  label: string
) => {
  assert.ok(
    exportCount >= expectedMin,
    `${label}: expected selection export count >= ${expectedMin}, got ${exportCount}`
  );
  assert.equal(
    nodeMapDirty,
    false,
    `${label}: IS_NODE_MAP_DIRTY remained true after block-flow commit`
  );
};

const assertBlockFlowPendingIslandMount = (
  dirtyInParentLayoutEffect: boolean,
  cleanCallbackSawIsland: boolean,
  cleanAfterMount: boolean,
  label: string
) => {
  assert.equal(
    dirtyInParentLayoutEffect,
    true,
    `${label}: IS_NODE_MAP_DIRTY was false while initial islands were still pending`
  );
  assert.equal(
    cleanCallbackSawIsland,
    true,
    `${label}: onDOMNodeMapClean did not observe mounted island DOM`
  );
  assert.equal(
    cleanAfterMount,
    true,
    `${label}: IS_NODE_MAP_DIRTY stayed true after initial island alignment`
  );
};

const assertStrictModePendingIslandFocus = (
  autoFocusFocused: boolean,
  viewEffectFocused: boolean,
  ownerEffectFocused: boolean,
  supersededPreserved: boolean,
  label: string
) => {
  assert.equal(
    autoFocusFocused,
    true,
    `${label}: autoFocus dropped focus under StrictMode with placeholder island`
  );
  assert.equal(
    viewEffectFocused,
    true,
    `${label}: one-shot view effect focus dropped focus under StrictMode with placeholder island`
  );
  assert.equal(
    ownerEffectFocused,
    true,
    `${label}: one-shot owner effect focus dropped focus under StrictMode with placeholder island`
  );
  assert.equal(
    supersededPreserved,
    true,
    `${label}: pending StrictMode focus stole focus after another element claimed it`
  );
};

const assertBlockFlowCompositionPin = (
  pinnedDuringComposition: boolean,
  replayedAfterComposition: boolean,
  label: string
) => {
  assert.equal(
    pinnedDuringComposition,
    true,
    `${label}: composition failed to pin block-flow host`
  );
  assert.equal(
    replayedAfterComposition,
    true,
    `${label}: deferred block-flow reconciliation failed to replay after composition end`
  );
};

const assertNodeMapDirtyViewSync = (
  viewDirtyDuringUpdate: boolean,
  untouchedDirtyDuringUpdate: boolean,
  ownerCleanAfterCommit: boolean,
  viewCleanAfterCommit: boolean,
  label: string
) => {
  assert.equal(
    viewDirtyDuringUpdate,
    true,
    `${label}: changed mounted view was not marked IS_NODE_MAP_DIRTY during transaction`
  );
  assert.equal(
    untouchedDirtyDuringUpdate,
    false,
    `${label}: untouched sibling view was spuriously marked IS_NODE_MAP_DIRTY`
  );
  assert.equal(
    ownerCleanAfterCommit,
    true,
    `${label}: owner IS_NODE_MAP_DIRTY stayed true after mounted view committed`
  );
  assert.equal(
    viewCleanAfterCommit,
    true,
    `${label}: changed view IS_NODE_MAP_DIRTY stayed true after commit`
  );
};

const assertNativeBinderOwnership = (
  markedOnBind: boolean,
  clearedKeyOnUnbind: boolean,
  detachedLookupResult: unknown,
  label: string
) => {
  assert.equal(
    markedOnBind,
    true,
    `${label}: createNativeNodeBinder.bind did not mark data-editor-node-key for DOMIntegrityObserver`
  );
  assert.equal(
    clearedKeyOnUnbind,
    true,
    `${label}: createNativeNodeBinder.unbind left stale data-editor-node-key attribute`
  );
  assert.equal(
    detachedLookupResult,
    null,
    `${label}: node-key lookup returned a detached DOM element`
  );
};

const assertMultiCopyBlur = (stillFocused: boolean, label: string) => {
  assert.equal(
    stillFocused,
    false,
    `${label}: DOMEditor.blur(editor) left focus on a second mounted copy's focus element`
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
  blockFlowCompositionVerified: false,
  blockFlowIslandUnmountClaimVerified: false,
  blockFlowMarkedLeafInPlaceVerified: false,
  blockFlowNestedIslandTransitionsVerified: false,
  blockFlowPendingIslandMountVerified: false,
  blockFlowSelectionExportVerified: false,
  focusRerenderVerified: false,
  focusRequestOwnerVerified: false,
  inlineVoidCheckedModes: 0,
  multiCopyBlurVerified: false,
  nativeBinderOwnershipVerified: false,
  nodeMapDirtyViewSyncVerified: false,
  providerDepthCount: -1,
  ssrNestedDepthVerified: 0,
  strictModePendingIslandFocusVerified: false,
  uncontrolledTransitionsVerified: 0,
  virtualizedBlockFlowVerified: false,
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
  {
    id: 'block-flow-selection-export-and-owned-writes',
    run: () => {
      const editor = createEditor({
        initialValue: [
          { children: [{ text: 'one' }], type: 'paragraph' },
          { children: [{ text: 'two' }], type: 'paragraph' },
          { children: [{ text: 'three' }], type: 'paragraph' },
        ],
      });
      const state = {
        mountedView: null as ReturnType<typeof useEditorContext> | null,
      };
      const Capture = () => {
        const view = useEditorContext();

        React.useLayoutEffect(() => {
          state.mountedView = view;
        }, [view]);

        return null;
      };
      const mounted = mountIntoContainer(
        React.createElement(
          EditorRoot,
          { editor },
          React.createElement(Capture, null),
          React.createElement(EditorContent, {
            'aria-label': 'Block flow selection export',
          })
        )
      );

      try {
        const view = state.mountedView;
        const runtime = view ? getMountedEditableDOMRuntime(view) : null;

        assert.ok(
          view && runtime,
          'Expected mounted view and editable runtime'
        );
        const editable = DOMEditor.editable(view);

        assert.ok(editable, 'Expected mounted editable element');
        assert.ok(
          editable.querySelector('[data-editor-text-flow="true"]'),
          'Expected native EditableBlockFlow text-flow host to mount'
        );

        let selectionExportCalls = 0;
        const originalExport =
          runtime.requestSelectionExportAfterDOMCommit.bind(runtime);

        runtime.requestSelectionExportAfterDOMCommit = () => {
          selectionExportCalls += 1;
          originalExport();
        };

        // Block removal must trigger selection export and clear IS_NODE_MAP_DIRTY.
        act(() => {
          editor.update((tx) => {
            tx.nodes.remove({ at: [1] });
          });
        });
        assertBlockFlowSelectionExport(
          selectionExportCalls,
          1,
          Boolean(IS_NODE_MAP_DIRTY.get(view)),
          'remove-block'
        );
        const textsAfterRemove = Array.from(
          editable.querySelectorAll('[data-editor-node="element"]')
        ).map((el) => el.textContent);

        assert.deepEqual(textsAfterRemove, ['one', 'three']);

        // Block reorder must also trigger selection export and align DOM order.
        const beforeMoveCount = selectionExportCalls;

        act(() => {
          editor.update((tx) => {
            tx.nodes.move({ at: [1], to: [0] });
          });
        });
        assertBlockFlowSelectionExport(
          selectionExportCalls - beforeMoveCount,
          1,
          Boolean(IS_NODE_MAP_DIRTY.get(view)),
          'move-block'
        );
        const textsAfterMove = Array.from(
          editable.querySelectorAll('[data-editor-node="element"]')
        ).map((el) => el.textContent);

        assert.deepEqual(textsAfterMove, ['three', 'one']);
        witnesses.blockFlowSelectionExportVerified = true;
      } finally {
        mounted.unmount();
      }
    },
  },
  {
    id: 'block-flow-marked-leaf-in-place-and-export',
    run: () => {
      const islandPlugin = definePlugin('island', {
        schema: {
          elements: {
            island: { void: 'block' },
          },
        },
      });
      const editor = createEditor({
        initialValue: [
          { children: [{ text: 'anchor' }], type: 'island' },
          { children: [{ italic: true, text: 'R' }], type: 'paragraph' },
          { children: [{ italic: true, text: '' }], type: 'paragraph' },
        ],
        plugins: [islandPlugin],
      });
      const state = {
        mountedView: null as ReturnType<typeof useEditorContext> | null,
      };
      const Capture = () => {
        const view = useEditorContext();

        React.useLayoutEffect(() => {
          state.mountedView = view;
        }, [view]);

        return null;
      };
      const domSpec = {
        element: (el: { type?: string }) =>
          el.type === 'island' ? null : { tag: 'p' },
        leaf: (marks: Record<string, unknown>) => {
          const tags: string[] = [];

          if (marks.bold) tags.push('strong');
          if (marks.italic) tags.push('em');

          return { tags };
        },
      };
      const mounted = mountIntoContainer(
        React.createElement(
          EditorRoot,
          { editor },
          React.createElement(Capture, null),
          React.createElement(EditorContent, {
            'aria-label': 'Block flow marked leaf in-place [plate-private#549]',
            domSpec,
            renderElement: ({ attributes, children }: RenderElementProps) =>
              React.createElement('div', attributes, children),
          })
        )
      );

      try {
        const view = state.mountedView;
        const runtime = view ? getMountedEditableDOMRuntime(view) : null;

        assert.ok(
          view && runtime,
          'Expected mounted view and editable runtime'
        );
        const editable = DOMEditor.editable(view);

        assert.ok(editable, 'Expected mounted editable element');
        const initialStringSpan = editable.querySelector(
          'em [data-editor-string="true"]'
        );
        const initialTextNode = initialStringSpan?.firstChild;

        assert.ok(
          initialTextNode && initialTextNode.nodeType === 3,
          'Expected live DOM Text node inside italic leaf'
        );

        let selectionExportCalls = 0;
        const originalExport =
          runtime.requestSelectionExportAfterDOMCommit.bind(runtime);

        runtime.requestSelectionExportAfterDOMCommit = () => {
          selectionExportCalls += 1;
          originalExport();
        };

        // 1. Native-matching text update on a marked leaf must keep the live
        //    DOM Text node connected without teardown or selection collapse.
        (initialTextNode as globalThis.Text).data = 'Re';
        act(() => {
          editor.update((tx) => {
            tx.text.insert('e', { at: { offset: 1, path: [1, 0] } });
          });
        });
        const afterNativeTextNode = editable.querySelector(
          'em [data-editor-string="true"]'
        )?.firstChild;

        assert.equal(
          initialTextNode.isConnected,
          true,
          'Expected marked text leaf update to preserve connected live Text node'
        );
        assert.equal(
          afterNativeTextNode,
          initialTextNode,
          'Expected marked text leaf update to reuse live Text node in place'
        );
        assert.equal(afterNativeTextNode?.textContent, 'Re');

        // 2. Programmatic text edit on a marked leaf preserves the live Text node in place.
        act(() => {
          editor.update((tx) => {
            tx.text.insert('a', { at: { offset: 2, path: [1, 0] } });
          });
        });
        assert.equal(
          initialTextNode.isConnected,
          true,
          'Expected programmatic marked text patch to keep live Text node'
        );
        assert.equal(initialTextNode.textContent, 'Rea');

        // 3. Mark change rebuilds the leaf subtree and must request selection
        //    export even when a React island forces async reconciliation.
        const beforeMarkChange = selectionExportCalls;

        act(() => {
          editor.update((tx) => {
            tx.nodes.set({ bold: true }, { at: [1, 0] });
          });
        });
        assert.equal(
          editable.querySelector('strong em [data-editor-string="true"]')
            ?.textContent,
          'Rea',
          'Expected mark change to rebuild nested mark elements'
        );
        assertBlockFlowSelectionExport(
          selectionExportCalls - beforeMarkChange,
          1,
          Boolean(IS_NODE_MAP_DIRTY.get(view)),
          'marked-leaf-spec-rebuild'
        );

        // 4. Empty -> non-empty rebuild of a marked leaf must request selection export.
        const beforeEmptyFill = selectionExportCalls;

        act(() => {
          editor.update((tx) => {
            tx.text.insert('x', { at: { offset: 0, path: [2, 0] } });
          });
        });
        assertBlockFlowSelectionExport(
          selectionExportCalls - beforeEmptyFill,
          1,
          Boolean(IS_NODE_MAP_DIRTY.get(view)),
          'marked-leaf-empty-to-non-empty'
        );
        witnesses.blockFlowMarkedLeafInPlaceVerified = true;
      } finally {
        mounted.unmount();
      }
    },
  },
  {
    id: 'block-flow-composition-pin-and-deferred-fallback',
    run: async () => {
      const editor = createEditor({
        initialValue: [
          { children: [{ text: 'alpha' }], type: 'paragraph' },
          { children: [{ text: 'beta' }], type: 'paragraph' },
          { children: [{ text: '' }], type: 'paragraph' },
        ],
      });
      let showInlineWidget = false;
      let showBlockingFold = false;
      let refreshDecorations:
        | ((input?: { full?: boolean; paths?: readonly number[][] }) => void)
        | null = null;

      const source = {
        id: 'block-flow-invariants-dec',
        observe: ({ refresh }: { refresh: typeof refreshDecorations }) => {
          refreshDecorations = refresh;

          return () => {
            refreshDecorations = null;
          };
        },
        read: ({ entry: [node, path] }: { entry: [unknown, number[]] }) => {
          if (showBlockingFold && path.length === 1 && path[0] === 1) {
            return [
              {
                block: true as const,
                from: [1],
                key: 'fold-block-1',
                kind: 'replace' as const,
                render: () => React.createElement('div', null, 'folded'),
                to: [1],
              },
            ];
          }
          if (
            showInlineWidget &&
            path.length === 2 &&
            path[0] === 0 &&
            path[1] === 0 &&
            TextApi.isText(node)
          ) {
            return [
              {
                at: { offset: 2, path },
                key: 'inline-widget-0',
                kind: 'widget' as const,
                render: () =>
                  React.createElement(
                    'span',
                    { 'data-testid': 'inline-widget-marker' },
                    '*'
                  ),
              },
            ];
          }

          return [];
        },
      };

      const state = {
        mountedView: null as ReturnType<typeof useEditorContext> | null,
        rebuildLine: null as ((lineKey: NodeKey) => void) | null,
      };
      const Capture = () => {
        const view = useEditorContext();
        const selectorContext = useRequiredEditorSelectorContext();
        const rebuildLine = React.useCallback(
          (lineKey: NodeKey) => {
            bumpDOMTextRenderRevision(view, lineKey);
            selectorContext.invalidate([lineKey]);
          },
          [selectorContext, view]
        );

        React.useLayoutEffect(() => {
          state.mountedView = view;
          state.rebuildLine = rebuildLine;
        }, [rebuildLine, view]);

        return null;
      };
      const mounted = mountIntoContainer(
        React.createElement(
          EditorRoot,
          { decorations: [source as never], editor },
          React.createElement(Capture, null),
          React.createElement(EditorContent, {
            'aria-label': 'Block flow composition',
          })
        )
      );

      try {
        const view = state.mountedView;
        const runtime = view ? getMountedEditableDOMRuntime(view) : null;

        assert.ok(
          view && runtime,
          'Expected mounted view and editable runtime'
        );
        const editable = DOMEditor.editable(view);

        assert.ok(editable, 'Expected mounted editable element');
        const p0Before = editable.querySelectorAll(
          '[data-editor-node="element"]'
        )[0];

        assert.ok(p0Before, 'Expected paragraph 0 DOM element');
        assert.ok(
          p0Before.querySelector('[data-editor-text-flow="true"]'),
          'Expected paragraph 0 to start on retained text-flow host'
        );

        // 1. Composition must pin retained text-flow against inline structural portal
        //    and replay portal mounting once composition ends while preserving p0 DOM.
        const flushTimers = () =>
          new Promise<void>((resolve) => {
            domWindow.setTimeout(resolve, 10);
          });

        act(() => {
          editable.dispatchEvent(
            new domWindow.Event('compositionstart', { bubbles: true })
          );
        });
        assert.equal(
          runtime.state.isComposing,
          true,
          'Expected compositionstart to enter composing state'
        );
        await act(async () => {
          showInlineWidget = true;
          refreshDecorations?.({ nodeKeys: 'all' });
          await flushTimers();
        });
        const pinnedDuringComposition =
          Boolean(p0Before.querySelector('[data-editor-text-flow="true"]')) &&
          !p0Before.querySelector('[data-editor-structural-portal="true"]');

        await act(async () => {
          editable.dispatchEvent(
            new domWindow.Event('compositionend', { bubbles: true })
          );
          await flushTimers();
        });
        const p0After = editable.querySelectorAll(
          '[data-editor-node="element"]'
        )[0];
        const replayedAfterComposition =
          p0After === p0Before &&
          Boolean(
            p0After?.querySelector('[data-editor-structural-portal="true"]')
          );

        assertBlockFlowCompositionPin(
          pinnedDuringComposition,
          replayedAfterComposition,
          'inline-structural-portal'
        );

        // Clear inline widget before testing deferred blocking fallback replay.
        await act(async () => {
          showInlineWidget = false;
          refreshDecorations?.({ nodeKeys: 'all' });
          await flushTimers();
        });

        // 2. Blocking structural decoration during active compositionLease must
        //    defer fallback without stacking listeners, and if the blocking
        //    decoration clears before compositionend, skipped edits must replay.
        const snapshot = editor.read((s) => s.runtime.snapshot());
        const p0Key = snapshot.index.keyAt([0]);
        const p2Key = snapshot.index.keyAt([2]);
        const emptyTextKey = snapshot.index.keyAt([2, 0]);
        const p2Node = snapshot.children[2];

        assert.ok(
          p0Key && p2Key && emptyTextKey && p2Node,
          'Expected node keys for p0, p2, and empty leaf'
        );

        let addListenerCalls = 0;
        const originalAddEventListener =
          editable.addEventListener.bind(editable);

        editable.addEventListener = ((
          type: string,
          listener: EventListenerOrEventListenerObject,
          options?: boolean | AddEventListenerOptions
        ) => {
          if (type === 'compositionend') addListenerCalls += 1;
          originalAddEventListener(type, listener, options);
        }) as typeof editable.addEventListener;

        try {
          await act(async () => {
            runtime.compositionLease.grant({
              host: p0Before,
              hostBlockKey: p0Key,
              leafKey: null,
            });
            showBlockingFold = true;
            refreshDecorations?.({ nodeKeys: 'all' });
            await flushTimers();
            // Trigger a structural edit (cannot take pure-text fast path) while
            // blocking decoration defers reconcile, and refresh decorations again
            // to verify compositionend listener deduplication.
            editor.update((tx) => {
              tx.nodes.insert(
                { children: [{ text: 'deferred-insert' }], type: 'paragraph' },
                { at: [2] }
              );
            });
            refreshDecorations?.({ nodeKeys: 'all' });
            await flushTimers();
          });

          assert.equal(
            addListenerCalls,
            1,
            `Expected deduplicated compositionend listener (1), got ${addListenerCalls}`
          );
          const blocksWhileDeferred = Array.from(
            editable.querySelectorAll('[data-editor-node="element"]')
          ).map((el) => el.textContent);

          assert.equal(
            blocksWhileDeferred.includes('deferred-insert'),
            false,
            'Expected structural edit to stay deferred while blocking fold and compositionLease are held'
          );

          // Simulate real desktop compositionend order: compositionend fires
          // BEFORE compositionLease releases, then finish-composition-end
          // emits composing=false and releases the lease.
          await act(async () => {
            showBlockingFold = false;
            refreshDecorations?.({ nodeKeys: 'all' });
            await flushTimers();
            editable.dispatchEvent(
              new domWindow.Event('compositionend', { bubbles: true })
            );
            await Promise.resolve();
          });

          // While lease is still held, deferred fallback must NOT have cleared early;
          // releasing the lease and running a second composition must re-arm a fresh listener.
          await act(async () => {
            runtime.compositionLease.release({ flushDeferred: false });
            editable.dispatchEvent(
              new domWindow.Event('compositionstart', { bubbles: true })
            );
            editable.dispatchEvent(
              new domWindow.Event('compositionend', { bubbles: true })
            );
            await flushTimers();
          });

          const blocksAfterReplay = Array.from(
            editable.querySelectorAll('[data-editor-node="element"]')
          ).map((el) => el.textContent);

          assert.equal(
            blocksAfterReplay.includes('deferred-insert'),
            true,
            'Expected skipped structural edit during deferred blocking fallback to replay after compositionend'
          );

          // Verify a second composition cycle can re-arm a fresh compositionend listener
          // (proving deferredBlockingFallback did not leak).
          const listenersBeforeSecondCycle = addListenerCalls;

          await act(async () => {
            runtime.compositionLease.grant({
              host: p0Before,
              hostBlockKey: p0Key,
              leafKey: null,
            });
            showBlockingFold = true;
            refreshDecorations?.({ nodeKeys: 'all' });
            await flushTimers();
          });
          assert.equal(
            addListenerCalls,
            listenersBeforeSecondCycle + 1,
            'Expected a second composition cycle to arm a fresh compositionend listener'
          );
          await act(async () => {
            showBlockingFold = false;
            refreshDecorations?.({ nodeKeys: 'all' });
            await flushTimers();
            runtime.compositionLease.release({ flushDeferred: false });
            editable.dispatchEvent(
              new domWindow.Event('compositionend', { bubbles: true })
            );
            await flushTimers();
          });

          // 3. Forced text-leaf ownRenderRevision bump while lease.keepsDrawn holds
          //    must survive until lease release instead of being clobbered.
          const emptyLeafDom = editable.querySelector(
            `[data-editor-node-key="${emptyTextKey}"]`
          );

          assert.ok(emptyLeafDom, 'Expected empty text-leaf DOM span');

          act(() => {
            runtime.compositionLease.grant({
              host: emptyLeafDom,
              hostBlockKey: p2Key,
              leafKey: emptyTextKey,
              line: {
                editor: view as never,
                hosts: new Set([emptyLeafDom]),
                key: p2Key,
                node: p2Node,
                nodes: new Map([
                  [emptyTextKey, { childKeys: [], children: [] }],
                ]),
                refresh: () => {},
              },
            });
            // Mutate leaf DOM out-of-band so a forced re-populate is observable.
            emptyLeafDom.setAttribute('data-stale-sentinel', 'true');
            emptyLeafDom.textContent = 'corrupted';
            state.rebuildLine?.(emptyTextKey);
          });
          assert.equal(
            emptyLeafDom.textContent,
            'corrupted',
            'Expected lease.keepsDrawn to hold text-leaf DOM untouched while held'
          );

          act(() => {
            runtime.compositionLease.release({ flushDeferred: false });
            editor.update((tx) => {
              tx.nodes.set({ align: 'right' } as never, { at: [3] });
            });
          });
          assert.notEqual(
            emptyLeafDom.textContent,
            'corrupted',
            'Expected bumped ownRenderRevision on text-leaf to re-populate after lease release'
          );
        } finally {
          editable.addEventListener = originalAddEventListener;
        }

        witnesses.blockFlowCompositionVerified = true;
      } finally {
        mounted.unmount();
      }
    },
  },
  {
    id: 'virtualized-block-flow-ordering-and-coalesced-commits',
    run: async () => {
      const editor = createEditor({
        initialValue: [
          { children: [{ text: 'b0' }], type: 'paragraph' },
          { children: [{ text: 'b1' }], type: 'paragraph' },
          { children: [{ text: 'b2' }], type: 'paragraph' },
          { children: [{ text: 'b3' }], type: 'paragraph' },
        ],
      });
      const initialKeys = [0, 1, 2, 3].map((idx) => {
        const key = editor.read((s) => s.runtime.snapshot().index.keyAt([idx]));

        assert.ok(key, `Expected node key for block ${idx}`);

        return key;
      });
      let showWidgetOnB1 = false;
      let highlightNestedParagraph = false;
      let refreshDecorations:
        | ((input?: { full?: boolean; paths?: readonly number[][] }) => void)
        | null = null;
      const source = {
        id: 'virtualized-invariants-dec',
        observe: ({ refresh }: { refresh: typeof refreshDecorations }) => {
          refreshDecorations = refresh;

          return () => {
            refreshDecorations = null;
          };
        },
        read: ({ entry: [node, path] }: { entry: [unknown, number[]] }) => {
          if (
            highlightNestedParagraph &&
            path.length === 2 &&
            path[0] === 0 &&
            path[1] === 0 &&
            !TextApi.isText(node)
          ) {
            return [
              {
                at: path,
                attributes: { 'data-nested-node-dec': 'true' },
                key: 'nested-node-dec-0',
                kind: 'node' as const,
              },
            ];
          }
          if (
            showWidgetOnB1 &&
            path.length === 2 &&
            path[0] === 1 &&
            path[1] === 0 &&
            TextApi.isText(node)
          ) {
            return [
              {
                at: { offset: 1, path },
                key: 'virt-inline-widget-1',
                kind: 'widget' as const,
                render: () =>
                  React.createElement(
                    'span',
                    { 'data-testid': 'virt-widget' },
                    '*'
                  ),
              },
            ];
          }

          return [];
        },
      };

      const harnessState = {
        fellBackCount: 0,
        selectorContext: null as ReturnType<
          typeof useRequiredEditorSelectorContext
        > | null,
        setVisibleIndexes: null as React.Dispatch<
          React.SetStateAction<readonly number[]>
        > | null,
      };
      const recordFallback = () => {
        harnessState.fellBackCount += 1;
      };
      const virtualizedDomSpec = {
        element: (element: { type?: string }) => ({
          tag: element.type === 'blockquote' ? 'blockquote' : 'div',
        }),
      };

      const rootRef: React.RefObject<HTMLDivElement | null> = { current: null };
      let rootChangeHandler: ((node: HTMLDivElement | null) => void) | null =
        null;
      const registerRootChange = (
        handler: ((node: HTMLDivElement | null) => void) | null
      ) => {
        rootChangeHandler = handler;
      };
      const setRootEl = (node: HTMLDivElement | null) => {
        rootRef.current = node;
        rootChangeHandler?.(node);
      };

      const Harness = () => {
        const [visibleIndexes, setIndexes] = React.useState<readonly number[]>(
          () => [1, 2]
        );
        const selectorContext = useRequiredEditorSelectorContext();

        React.useLayoutEffect(() => {
          harnessState.setVisibleIndexes = setIndexes;
          harnessState.selectorContext = selectorContext;
        }, [selectorContext]);

        const topLevelNodeKeys = editor.read((s) => {
          const snap = s.runtime.snapshot();
          const keys: typeof initialKeys = [];

          for (let idx = 0; idx < snap.children.length; idx += 1) {
            const key = snap.index.keyAt([idx]);

            if (key) keys.push(key);
          }

          return keys;
        });
        const plan = createEditableViewportPlan({
          coordinateSpace: 'flow',
          indexes: visibleIndexes,
          sizeAtIndex: () => 24,
          spacerHeightForRange: (start, end) => (end - start + 1) * 24,
          startAtIndex: (idx) => idx * 24,
          topLevelNodeKeys,
          totalSize: topLevelNodeKeys.length * 24,
        });

        return React.createElement(
          'div',
          { 'data-editor-virtualized': 'true', ref: setRootEl },
          React.createElement(EditableBlockFlow, {
            domSpec: virtualizedDomSpec,
            editableRootRef: rootRef,
            foldedContinuationKeys: new Set(),
            onFallbackToReact: recordFallback,
            registerRootChange,
            renderReactBlock: (nodeKey) =>
              React.createElement(
                'span',
                { 'data-react-portal-key': nodeKey, key: nodeKey },
                nodeKey
              ),
            viewportPlan: plan,
          })
        );
      };

      const mounted = mountIntoContainer(
        React.createElement(
          EditorRoot,
          { decorations: [source as never], editor },
          React.createElement(Harness, null)
        )
      );

      try {
        assert.ok(
          harnessState.setVisibleIndexes && harnessState.selectorContext,
          'Expected virtualized harness state'
        );
        const rowsHost = mounted.container.querySelector(
          '[data-editor-virtualized="true"]'
        );

        assert.ok(rowsHost, 'Expected virtualized root host');

        // 1. Expanding viewport simultaneously at top (0) and bottom (3) must
        //    keep exact DOM order ['0', '1', '2', '3'] instead of ['0', '3', '1', '2'].
        act(() => {
          harnessState.setVisibleIndexes?.([0, 1, 2, 3]);
        });
        const rowIndexes = Array.from(
          rowsHost.querySelectorAll<HTMLElement>(
            ':scope > [data-editor-node="element"]'
          )
        ).map((el) => el.getAttribute('data-index') ?? '');

        assertBlockFlowRowOrder(
          rowIndexes,
          ['0', '1', '2', '3'],
          'simultaneous-top-bottom-entry'
        );

        // 1b. Pure reorder of already-mounted rows, reorder + append, and
        //     reorder + prepend must keep DOM order aligned with viewportPlan.
        const readRowTexts = () =>
          Array.from(
            rowsHost.querySelectorAll<HTMLElement>(
              ':scope > [data-editor-node="element"]'
            )
          ).map((el) => el.textContent ?? '');

        act(() => {
          editor.update((tx) => {
            tx.nodes.move({ at: [2], to: [0] });
          });
        });
        act(() => {
          harnessState.setVisibleIndexes?.([0, 1, 2, 3]);
        });
        assertBlockFlowRowOrder(
          readRowTexts(),
          ['b2', 'b0', 'b1', 'b3'],
          'pure-reorder'
        );

        // Move b2 back to index 2 and verify reorder + prepend ([1,2] -> [0,2,1] via move).
        act(() => {
          editor.update((tx) => {
            tx.nodes.move({ at: [0], to: [2] });
          });
        });
        act(() => {
          harnessState.setVisibleIndexes?.([1, 2]);
        });
        act(() => {
          editor.update((tx) => {
            tx.nodes.move({ at: [2], to: [1] });
          });
        });
        act(() => {
          harnessState.setVisibleIndexes?.([0, 1, 2]);
        });
        assertBlockFlowRowOrder(
          readRowTexts(),
          ['b0', 'b2', 'b1'],
          'reorder-plus-prepend'
        );

        // Restore original order [b0, b1, b2, b3] and show all 4 rows.
        act(() => {
          editor.update((tx) => {
            tx.nodes.move({ at: [2], to: [1] });
          });
        });
        act(() => {
          harnessState.setVisibleIndexes?.([0, 1, 2, 3]);
        });
        assertBlockFlowRowOrder(
          readRowTexts(),
          ['b0', 'b1', 'b2', 'b3'],
          'reorder-plus-append-restore'
        );

        // 2. Structural text decoration via subscribeStructuralPresence must mount
        //    a structural text portal without requiring a document commit.
        await act(async () => {
          showWidgetOnB1 = true;
          refreshDecorations?.({ nodeKeys: 'all' });
          await new Promise<void>((resolve) => {
            domWindow.setTimeout(resolve, 10);
          });
        });
        const row1 = rowsHost.querySelector(
          ':scope > [data-editor-node="element"][data-index="1"]'
        );

        assert.ok(
          row1?.querySelector('[data-editor-structural-portal="true"]'),
          'Expected EditableBlockFlow to mount structural text portal via subscribeStructuralPresence'
        );

        // 3. Coalescing a targeted invalidation (for b0) with a document commit
        //    editing b2 and removing b3 must update b2 and remove b3 (not skip them).
        act(() => {
          harnessState.selectorContext?.invalidate([initialKeys[0]]);
          editor.update((tx) => {
            tx.text.insert('-updated', { at: { offset: 2, path: [2, 0] } });
            tx.nodes.remove({ at: [3] });
          });
        });
        const row2AfterCoalesce = rowsHost.querySelector(
          ':scope > [data-editor-node="element"][data-index="2"]'
        );
        const row3AfterCoalesce = rowsHost.querySelector(
          ':scope > [data-editor-node="element"][data-index="3"]'
        );

        assert.equal(
          row2AfterCoalesce?.textContent,
          'b2-updated',
          'Expected coalesced document commit to update non-forced row b2'
        );
        assert.equal(
          row3AfterCoalesce,
          null,
          'Expected coalesced document commit to remove deleted row b3'
        );

        // 4. Pure-text commit with RTL content must update ancestor dir="rtl".
        act(() => {
          editor.update((tx) => {
            tx.text.delete({ at: { offset: 0, path: [0, 0] }, distance: 2 });
            tx.text.insert('שלום', { at: { offset: 0, path: [0, 0] } });
          });
        });
        const b0Element = rowsHost.querySelector(
          ':scope > [data-editor-node="element"][data-index="0"]'
        );

        assert.equal(
          b0Element?.getAttribute('dir'),
          'rtl',
          'Expected pure-text RTL edit in EditableBlockFlow to update ancestor dir'
        );

        // 5. Spec-change rebuild of a container block must not delete newly
        //    built descendant entries from elementRecordsByKey.
        act(() => {
          editor.update((tx) => {
            tx.nodes.wrap({ children: [], type: 'wrapper' }, { at: [0] });
          });
        });
        act(() => {
          harnessState.setVisibleIndexes?.([0, 1, 2]);
        });
        act(() => {
          editor.update((tx) => {
            tx.nodes.set({ type: 'blockquote' }, { at: [0] });
          });
        });
        await act(async () => {
          highlightNestedParagraph = true;
          refreshDecorations?.({ nodeKeys: 'all' });
          await new Promise<void>((resolve) => {
            domWindow.setTimeout(resolve, 10);
          });
        });
        assert.ok(
          rowsHost.querySelector(
            ':scope > [data-editor-node="element"][data-index="0"] [data-nested-node-dec="true"]'
          ),
          'Expected descendant elementRecordsByKey entry to survive parent spec-change rebuild'
        );
        assert.equal(
          harnessState.fellBackCount,
          0,
          'Expected EditableBlockFlow to stay active without fallback'
        );
        witnesses.virtualizedBlockFlowVerified = true;
      } finally {
        mounted.unmount();
      }
    },
  },
  {
    id: 'block-flow-nested-island-transitions',
    run: async () => {
      const chipPlugin = definePlugin('chip', {
        schema: {
          elements: {
            card: {
              void: 'block',
            },
            chip: {
              void: 'inline',
            },
          },
        },
      });
      const editor = createEditor({
        initialValue: [
          {
            children: [
              { text: 'Read ' },
              { children: [{ text: '' }], type: 'chip' },
              { text: ' ' },
            ],
            type: 'paragraph',
          },
          {
            children: [{ text: '' }],
            type: 'card',
          },
          {
            children: [{ text: 'Tail' }],
            type: 'paragraph',
          },
        ],
        plugins: [chipPlugin],
      });

      let showGhostWidget = false;
      let refreshDecorations:
        | ((input?: { full?: boolean; nodeKeys?: 'all' }) => void)
        | null = null;
      const source = {
        id: 'nested-island-ghost-source',
        observe: ({ refresh }: { refresh: typeof refreshDecorations }) => {
          refreshDecorations = refresh;

          return () => {
            refreshDecorations = null;
          };
        },
        read: ({ entry: [node, path] }: { entry: [unknown, number[]] }) => {
          if (
            showGhostWidget &&
            path.length === 2 &&
            path[0] === 0 &&
            path[1] === 2 &&
            TextApi.isText(node)
          ) {
            return [
              {
                at: { offset: node.text.length, path },
                key: 'nested-island-ghost',
                kind: 'widget' as const,
                render: () =>
                  React.createElement(
                    'span',
                    { 'data-testid': 'nested-island-ghost' },
                    'next'
                  ),
              },
            ];
          }

          return [];
        },
      };

      const flushTimers = () =>
        new Promise<void>((resolve) => {
          domWindow.setTimeout(resolve, 10);
        });

      const mounted = mountIntoContainer(
        React.createElement(
          EditorRoot,
          { decorations: [source as never], editor },
          React.createElement(EditorContent, {
            'aria-label': 'Nested island transitions',
          })
        )
      );

      try {
        const editable = mounted.container.querySelector('[contenteditable]');

        assert.ok(editable, 'Expected mounted editable root');
        const p0 = editable.querySelector('[data-editor-node="element"]');

        assert.ok(p0, 'Expected paragraph 0 element');
        assert.ok(
          p0.querySelector('[data-editor-void="true"]'),
          'Expected nested inline island chip to mount inside paragraph 0'
        );

        const assertIslandDOMOrder = (phase: string) => {
          const p0Children = [...p0.children].map((el) => ({
            node: el.getAttribute('data-editor-node'),
            text: el.textContent,
            void: el.getAttribute('data-editor-void'),
          }));

          assert.equal(
            p0Children.length,
            3,
            `Expected 3 DOM children in paragraph 0 (${phase})`
          );
          assert.equal(
            p0Children[0].node,
            'text',
            `Expected leading text before nested island (${phase})`
          );
          assert.equal(
            p0Children[1].void,
            'true',
            `Expected nested inline island at index 1 (${phase})`
          );
          assert.equal(
            p0Children[2].node,
            'text',
            `Expected trailing text after nested island (${phase})`
          );

          const rootBlocks = [...editable.children].filter(
            (el) => el.getAttribute('data-editor-node') === 'element'
          );

          assert.equal(
            rootBlocks.length,
            3,
            `Expected 3 root blocks (${phase})`
          );
          assert.equal(
            rootBlocks[0],
            p0,
            `Expected paragraph 0 to stay before root island (${phase})`
          );
          assert.equal(
            rootBlocks[1].getAttribute('data-editor-void'),
            'true',
            `Expected root block island to stay at index 1 (${phase})`
          );
          assert.equal(
            rootBlocks[2].textContent,
            'Tail',
            `Expected tail paragraph to stay after root island (${phase})`
          );
        };

        assertIslandDOMOrder('initial mount');

        // 0. Schema recheck (readOnly toggle) must preserve nested & root island DOM order.
        await act(async () => {
          setEditorReadOnly(editor, true);
          await Promise.resolve();
        });
        assertIslandDOMOrder('after readOnly=true');

        await act(async () => {
          setEditorReadOnly(editor, false);
          await Promise.resolve();
        });
        assertIslandDOMOrder('after readOnly=false');

        // 1. Nested inline island -> text structural portal -> nested inline island.
        await act(async () => {
          showGhostWidget = true;
          refreshDecorations?.({ nodeKeys: 'all' });
          await flushTimers();
        });
        assert.ok(
          p0.querySelector('[data-editor-structural-portal="true"]'),
          'Expected structural portal to mount over paragraph with nested island'
        );
        assert.ok(
          p0.querySelector('[data-testid="nested-island-ghost"]'),
          'Expected inline ghost widget to render inside structural portal'
        );
        assert.ok(
          p0.querySelector('[data-editor-void="true"]'),
          'Expected nested chip to remain rendered inside structural portal'
        );

        await act(async () => {
          showGhostWidget = false;
          refreshDecorations?.({ nodeKeys: 'all' });
          await flushTimers();
        });
        assert.equal(
          p0.querySelector('[data-editor-structural-portal="true"]'),
          null,
          'Expected structural portal to unmount when inline widget clears'
        );
        assert.ok(
          p0.querySelector('[data-editor-void="true"]'),
          'Expected nested inline island chip to remount after structural portal clears'
        );

        // 2. Nested inline island -> pure retained text-flow (remove inline void chip).
        await act(async () => {
          editor.update((tx) => {
            tx.nodes.remove({ at: [0, 1] });
          });
          await Promise.resolve();
        });
        assert.equal(
          p0.querySelector('[data-editor-void="true"]'),
          null,
          'Expected nested island chip to unmount cleanly when transitioning to text-flow'
        );
        assert.ok(
          p0.querySelector('[data-editor-text-flow="true"]'),
          'Expected paragraph 0 to transition cleanly to retained text-flow'
        );

        witnesses.blockFlowNestedIslandTransitionsVerified = true;
      } finally {
        mounted.unmount();
      }
    },
  },
  {
    id: 'block-flow-pending-island-mount-dirty',
    run: () => {
      const chipPlugin = definePlugin('pendingIslandChip', {
        schema: {
          elements: {
            chip: {
              void: 'inline',
            },
          },
        },
      });
      const editor = createEditor({
        initialValue: [
          {
            children: [
              { text: 'Page 2 of ' },
              { children: [{ text: '' }], type: 'chip' },
              { text: '' },
            ],
            type: 'paragraph',
          },
        ],
        plugins: [chipPlugin],
      });

      let dirtyInParentLayoutEffect = false;
      let cleanCallbackSawIsland = false;
      let capturedView: typeof editor | null = null;
      let unsubscribeClean: (() => void) | null = null;

      const ProbeParent = () => {
        const view = useEditorContext();

        React.useLayoutEffect(() => {
          capturedView = view;
          dirtyInParentLayoutEffect = Boolean(IS_NODE_MAP_DIRTY.get(view));
          if (dirtyInParentLayoutEffect) {
            unsubscribeClean = onDOMNodeMapClean(view, () => {
              const editable = DOMEditor.editable(view);

              cleanCallbackSawIsland = Boolean(
                editable?.querySelector('[data-editor-void="true"]')
              );
            });
          }

          return () => {
            unsubscribeClean?.();
            unsubscribeClean = null;
          };
        }, [view]);

        return React.createElement(EditorContent, {
          'aria-label': 'Pending nested island mount',
        });
      };

      const mounted = mountIntoContainer(
        React.createElement(
          EditorRoot,
          { editor },
          React.createElement(ProbeParent)
        )
      );

      try {
        assert.ok(capturedView, 'Expected captured editor view');
        assertBlockFlowPendingIslandMount(
          dirtyInParentLayoutEffect,
          cleanCallbackSawIsland,
          !IS_NODE_MAP_DIRTY.get(capturedView),
          'nested-inline-void-initial-mount'
        );
        witnesses.blockFlowPendingIslandMountVerified = true;
      } finally {
        mounted.unmount();
      }
    },
  },
  {
    id: 'strict-mode-pending-island-focus',
    run: async () => {
      const mountStrict = (element: React.ReactNode) =>
        mountIntoContainer(
          React.createElement(React.StrictMode, null, element)
        );

      const waitTick = () =>
        new Promise<void>((resolve) => {
          domWindow.setTimeout(resolve, 25);
        });

      const autoEditor = createReactEditor({
        initialValue: [{ children: [{ text: '' }], type: 'paragraph' }],
      });
      const autoMounted = mountStrict(
        React.createElement(
          EditorRoot,
          { editor: autoEditor },
          React.createElement(EditorContent, {
            'aria-label': 'StrictMode autoFocus reply',
            autoFocus: true,
            placeholder: 'Write a reply...',
          })
        )
      );
      let autoFocusFocused = false;

      try {
        await waitTick();
        const editable = autoMounted.container.querySelector(
          '[contenteditable="true"]'
        );

        autoFocusFocused =
          editable !== null && document.activeElement === editable;
      } finally {
        autoMounted.unmount();
      }

      const viewEditor = createReactEditor({
        initialValue: [{ children: [{ text: '' }], type: 'paragraph' }],
      });
      const ViewEffectFocus = () => {
        const view = useEditorContext();
        const handledRef = React.useRef(false);

        React.useEffect(() => {
          if (handledRef.current) return;
          handledRef.current = true;
          view.api.dom.focus();
        }, [view]);

        return React.createElement(EditorContent, {
          'aria-label': 'StrictMode view effect reply',
          placeholder: 'Write a reply...',
        });
      };
      const viewMounted = mountStrict(
        React.createElement(
          EditorRoot,
          { editor: viewEditor },
          React.createElement(ViewEffectFocus)
        )
      );
      let viewEffectFocused = false;

      try {
        await waitTick();
        const editable = viewMounted.container.querySelector(
          '[contenteditable="true"]'
        );

        viewEffectFocused =
          editable !== null && document.activeElement === editable;
      } finally {
        viewMounted.unmount();
      }

      const ownerEditor = createReactEditor({
        initialValue: [{ children: [{ text: '' }], type: 'paragraph' }],
      });
      const OwnerEffectFocus = () => {
        const handledRef = React.useRef(false);

        React.useEffect(() => {
          if (handledRef.current) return;
          handledRef.current = true;
          ownerEditor.api.dom.focus();
        }, []);

        return React.createElement(
          EditorRoot,
          { editor: ownerEditor },
          React.createElement(EditorContent, {
            'aria-label': 'StrictMode owner effect reply',
            placeholder: 'Write a reply...',
          })
        );
      };
      const ownerMounted = mountStrict(React.createElement(OwnerEffectFocus));
      let ownerEffectFocused = false;

      try {
        await waitTick();
        const editable = ownerMounted.container.querySelector(
          '[contenteditable="true"]'
        );

        ownerEffectFocused =
          editable !== null && document.activeElement === editable;
      } finally {
        ownerMounted.unmount();
      }

      const stolenEditor = createReactEditor({
        initialValue: [{ children: [{ text: '' }], type: 'paragraph' }],
      });
      const externalInput = document.createElement('input');

      document.body.append(externalInput);
      const StealGuard = () => {
        React.useEffect(() => {
          externalInput.focus();
        }, []);

        return React.createElement(
          EditorRoot,
          { editor: stolenEditor },
          React.createElement(EditorContent, {
            'aria-label': 'StrictMode superseded reply',
            autoFocus: true,
            placeholder: 'Write a reply...',
          })
        );
      };
      const stolenMounted = mountStrict(React.createElement(StealGuard));
      let supersededPreserved = false;

      try {
        await waitTick();
        supersededPreserved = document.activeElement === externalInput;
      } finally {
        stolenMounted.unmount();
        externalInput.remove();
      }

      assertStrictModePendingIslandFocus(
        autoFocusFocused,
        viewEffectFocused,
        ownerEffectFocused,
        supersededPreserved,
        'strict-mode-placeholder-island'
      );
      witnesses.strictModePendingIslandFocusVerified = true;
    },
  },
  {
    id: 'block-flow-island-unmount-claim',
    run: async () => {
      const editor = createEditor({
        initialValue: [{ children: [{ text: '' }], type: 'paragraph' }],
      });
      const renderComposer = (readOnly: boolean) =>
        React.createElement(
          EditorRoot,
          { editor, readOnly },
          React.createElement(EditorContent, {
            placeholder: 'Write a reply...',
          })
        );
      const mounted = mountIntoContainer(renderComposer(false));

      try {
        await act(async () => {
          await Promise.resolve();
        });
        const editable = mounted.container.querySelector(
          '[data-editor="true"]'
        );

        assert.ok(editable, 'Expected editable root to mount');
        assert.equal(editable.children.length, 1);

        await act(async () => {
          editor.update((tx) => {
            tx.selection.set({
              anchor: { offset: 0, path: [0, 0] },
              focus: { offset: 0, path: [0, 0] },
            });
            tx.text.insert('F10 focus check');
          });
          await Promise.resolve();
        });
        assert.equal(editable.children.length, 1);
        assert.equal(editable.textContent, 'F10 focus check');

        // Schema recheck promotes the placeholder-backed root island to a native
        // block and unmounts the island via EditableBlockFlow local state; the
        // commit must be claimed so DOMIntegrityObserver does not re-insert it.
        await act(async () => {
          mounted.root.render(renderComposer(true));
          await Promise.resolve();
        });
        assert.equal(
          editable.children.length,
          1,
          `Expected 1 root block after promoting root island on readOnly=true, got ${editable.children.length}`
        );
        assert.equal(editable.textContent, 'F10 focus check');

        await act(async () => {
          editor.update((tx) => {
            tx.value.replace({
              children: [{ children: [{ text: '' }], type: 'paragraph' }],
              selection: null,
            });
          });
          mounted.root.render(renderComposer(false));
          await Promise.resolve();
        });
        assert.equal(
          editable.children.length,
          1,
          `Expected 1 root block after reset and readOnly=false, got ${editable.children.length}`
        );
        assert.equal(editable.textContent, 'Write a reply...');

        witnesses.blockFlowIslandUnmountClaimVerified = true;
      } finally {
        mounted.unmount();
      }
    },
  },
  {
    id: 'node-map-dirty-view-propagation-and-focus-retry',
    run: async () => {
      const observed = {
        boardDirtyDuringTx: false,
        focusDeferredWhileDirty: false,
        mainDirtyDuringTx: false,
      };
      const views = {
        board: null as ReturnType<typeof useEditorContext> | null,
        main: null as ReturnType<typeof useEditorContext> | null,
      };
      const probePlugin = definePlugin('dirty-probe', {
        dependencies: [dom()],
        on: {
          transactionChange() {
            if (!views.board || !views.main) return;
            observed.boardDirtyDuringTx = Boolean(
              IS_NODE_MAP_DIRTY.get(views.board)
            );
            observed.mainDirtyDuringTx = Boolean(
              IS_NODE_MAP_DIRTY.get(views.main)
            );
            const boardEl = DOMEditor.editable(views.board);

            if (boardEl) {
              DOMEditor.focus(views.board);
              observed.focusDeferredWhileDirty =
                document.activeElement !== boardEl;
            }
          },
        },
      });
      const editor = createReactEditor({
        initialValue: {
          children: [{ children: [{ text: 'main' }], type: 'paragraph' }],
          roots: {
            board: [{ children: [{ text: 'card-1' }], type: 'paragraph' }],
          },
        },
        plugins: [probePlugin],
      });
      const CaptureView = ({ slot }: { slot: 'board' | 'main' }) => {
        const view = useEditorContext();

        React.useLayoutEffect(() => {
          views[slot] = view;
        }, [slot, view]);

        return null;
      };
      const mounted = mountIntoContainer(
        React.createElement(
          EditorRoot,
          { editor },
          React.createElement(CaptureView, { slot: 'main' }),
          React.createElement(EditorContent, { 'aria-label': 'Main root' }),
          React.createElement(
            EditorRoot,
            { editor, root: 'board' },
            React.createElement(CaptureView, { slot: 'board' }),
            React.createElement(EditorContent, { 'aria-label': 'Board root' })
          )
        )
      );

      try {
        const boardView = views.board;

        assert.ok(views.main && boardView, 'Expected main and board views');
        const boardEl = DOMEditor.editable(boardView);

        assert.ok(boardEl, 'Expected mounted board editable');
        const outsideBtn = document.createElement('button');

        document.body.append(outsideBtn);
        outsideBtn.focus();

        try {
          await act(async () => {
            boardView.update((tx) => {
              tx.nodes.insert(
                { children: [{ text: 'card-2' }], type: 'paragraph' },
                { at: [1] }
              );
            });
            await new Promise<void>((resolve) => {
              domWindow.setTimeout(resolve, 40);
            });
          });

          assertNodeMapDirtyViewSync(
            observed.boardDirtyDuringTx,
            observed.mainDirtyDuringTx,
            !IS_NODE_MAP_DIRTY.get(editor),
            !IS_NODE_MAP_DIRTY.get(boardView),
            'real-board-insert'
          );
          assert.equal(
            observed.focusDeferredWhileDirty,
            true,
            'Expected DOMEditor.focus(boardView) during dirty transaction to defer instead of focusing synchronously'
          );
          assert.equal(
            document.activeElement,
            boardEl,
            'Expected deferred dirty-view focus retry to focus board editable after commit'
          );

          // Frozen snapshot document views and lens-filtered views must never
          // stay stuck IS_NODE_MAP_DIRTY or poison the owner after live edits.
          const frozenView = createEditorView(editor, {
            document: {
              children: [{ children: [{ text: 'frozen' }], type: 'paragraph' }],
            },
          });
          const lensView = createEditorView(editor, {
            lens: defineLens({
              blocks: {
                where: (block) => block.type !== 'secret',
              },
              name: 'react-inv-non-secret',
            }),
          });
          const auxViews = {
            frozen: null as ReturnType<typeof useEditorContext> | null,
            lens: null as ReturnType<typeof useEditorContext> | null,
          };
          const CaptureAux = ({ slot }: { slot: 'frozen' | 'lens' }) => {
            const view = useEditorContext();

            React.useLayoutEffect(() => {
              auxViews[slot] = view;
            }, [slot, view]);

            return null;
          };
          const auxMounted = mountIntoContainer(
            React.createElement(
              React.Fragment,
              null,
              React.createElement(
                EditorRoot,
                { editor: frozenView },
                React.createElement(CaptureAux, { slot: 'frozen' }),
                React.createElement(EditorContent, {
                  'aria-label': 'Frozen view',
                })
              ),
              React.createElement(
                EditorRoot,
                { editor: lensView },
                React.createElement(CaptureAux, { slot: 'lens' }),
                React.createElement(EditorContent, {
                  'aria-label': 'Lens view',
                })
              )
            )
          );

          try {
            assert.ok(
              auxViews.frozen && auxViews.lens,
              'Expected mounted frozen and lens views'
            );
            await act(async () => {
              editor.update((tx) => {
                tx.nodes.insert(
                  { children: [{ text: 'hidden-secret' }], type: 'secret' },
                  { at: [1] }
                );
              });
              await new Promise<void>((resolve) => {
                domWindow.setTimeout(resolve, 40);
              });
            });
            assert.equal(
              Boolean(IS_NODE_MAP_DIRTY.get(auxViews.frozen)),
              false,
              'Expected frozen snapshot view not to stick IS_NODE_MAP_DIRTY after live edit'
            );
            assert.equal(
              Boolean(IS_NODE_MAP_DIRTY.get(auxViews.lens)),
              false,
              'Expected lens view not to stick IS_NODE_MAP_DIRTY after lens-hidden edit'
            );
            assert.equal(
              Boolean(IS_NODE_MAP_DIRTY.get(editor)),
              false,
              'Expected owner IS_NODE_MAP_DIRTY to clear with frozen and lens views mounted'
            );
          } finally {
            auxMounted.unmount();
          }
          witnesses.nodeMapDirtyViewSyncVerified = true;
        } finally {
          outsideBtn.remove();
        }
      } finally {
        mounted.unmount();
      }
    },
  },
  {
    id: 'native-node-binder-sync-ownership-and-connected-lookup',
    run: () => {
      const editor = createEditor({
        initialValue: [{ children: [{ text: 'hello' }], type: 'paragraph' }],
      });
      const state = {
        mountedView: null as ReturnType<typeof useEditorContext> | null,
      };
      const Capture = () => {
        const view = useEditorContext();

        React.useLayoutEffect(() => {
          state.mountedView = view;
        }, [view]);

        return null;
      };
      const mounted = mountIntoContainer(
        React.createElement(
          EditorRoot,
          { editor },
          React.createElement(Capture, null),
          React.createElement(EditorContent, { 'aria-label': 'Binder probe' })
        )
      );

      try {
        const view = state.mountedView;

        assert.ok(view, 'Expected mounted view');
        const editable = DOMEditor.editable(view);

        assert.ok(editable, 'Expected mounted editable');
        // Focus wakes the cold editable runtime and connects DOMSyncMutationOwnership.
        act(() => {
          editable.focus();
        });

        const snapshot = editor.read((s) => s.runtime.snapshot());
        const node = snapshot.children[0];
        const syntheticKey = 'synthetic-binder-probe-key' as NodeKey;
        const binder = createNativeNodeBinder(view);
        const probeEl = document.createElement('div');

        editable.append(probeEl);
        binder.bind(probeEl, node, syntheticKey);
        const markedOnBind = isDOMSyncMutation({
          attributeName: 'data-editor-node-key',
          target: probeEl,
          type: 'attributes',
        } as MutationRecord);

        // Detaching without unbinding must not let getPliteNodeElementByKey or
        // findDirectRootChildForNodeKey return the disconnected node.
        probeEl.remove();
        const detachedByKey = getPliteNodeElementByKey(
          view,
          syntheticKey,
          editable
        );
        const detachedDirectChild = findDirectRootChildForNodeKey(
          view,
          editable,
          syntheticKey
        );

        binder.unbind(probeEl, node, syntheticKey);
        const clearedKeyOnUnbind = !probeEl.hasAttribute(
          'data-editor-node-key'
        );

        assertNativeBinderOwnership(
          markedOnBind,
          clearedKeyOnUnbind,
          detachedByKey ?? detachedDirectChild,
          'native-node-binder'
        );
        witnesses.nativeBinderOwnershipVerified = true;
      } finally {
        mounted.unmount();
      }
    },
  },
  {
    id: 'multi-copy-board-dom-blur',
    run: () => {
      const boardSchema = definePlugin('schema:react-invariants-board-blur', {
        schema: {
          elements: {
            board: {
              content: schema.content.text({ default: 'text', min: 1 }),
              contentRoots: {
                shapes: {
                  content: schema.content.openBlocks(),
                  ownership: 'shared',
                },
              },
            },
          },
          root: schema.content.not(schema.content.text()),
          unknown: 'preserve',
        },
      });
      const editor = createReactEditor({
        initialValue: {
          children: [
            { children: [{ text: 'above' }], type: 'paragraph' },
            {
              childRoots: { shapes: 'board:shapes' },
              children: [{ text: '' }],
              type: 'board',
            },
          ],
          roots: {
            'board:shapes': [
              { children: [{ text: 'shape 0' }], type: 'paragraph' },
            ],
          },
        },
        plugins: [boardSchema],
      });
      const focusRefs = [
        React.createRef<HTMLDivElement>(),
        React.createRef<HTMLDivElement>(),
      ];
      const renderBoardPane = (paneIndex: 0 | 1) =>
        React.createElement(
          EditorRoot,
          { editor },
          React.createElement(EditorContent, {
            'aria-label': `Board pane ${paneIndex}`,
            renderElement: (props: any) => {
              if (props.element.type === 'board') {
                return React.createElement(
                  'section',
                  props.attributes,
                  props.slots.contentRoot('shapes', {
                    ariaLabel: `shapes-${paneIndex}`,
                    nodeSelectionFocus: focusRefs[paneIndex],
                  }),
                  props.children
                );
              }

              return React.createElement('p', props.attributes, props.children);
            },
          }),
          React.createElement('div', {
            'aria-label': `Board focus host ${paneIndex}`,
            ref: focusRefs[paneIndex],
            tabIndex: -1,
          })
        );

      const mounted = mountIntoContainer(
        React.createElement(
          React.Fragment,
          null,
          renderBoardPane(0),
          renderBoardPane(1)
        )
      );

      try {
        const copy1 = focusRefs[0].current;
        const copy2 = focusRefs[1].current;

        assert.ok(copy1 && copy2, 'Expected both board copy focus elements');
        act(() => {
          copy2.focus();
        });
        assert.equal(
          document.activeElement,
          copy2,
          'Expected second board copy focus element to hold focus before blur'
        );

        act(() => {
          editor.api.dom.blur();
        });
        assertMultiCopyBlur(
          document.activeElement === copy2,
          'double-mounted-board'
        );
        witnesses.multiCopyBlurVerified = true;
      } finally {
        mounted.unmount();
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
assertCalibration('virtualized-row-order', 'DOM order drifted', () => {
  assertBlockFlowRowOrder(
    ['0', '3', '1', '2'],
    ['0', '1', '2', '3'],
    'calibration'
  );
});
assertCalibration(
  'block-flow-selection-export',
  'expected selection export count',
  () => {
    assertBlockFlowSelectionExport(0, 1, false, 'calibration');
  }
);
assertCalibration(
  'block-flow-pending-island-mount',
  'IS_NODE_MAP_DIRTY was false while initial islands were still pending',
  () => {
    assertBlockFlowPendingIslandMount(false, true, true, 'calibration');
  }
);
assertCalibration(
  'strict-mode-pending-island-focus',
  'autoFocus dropped focus under StrictMode with placeholder island',
  () => {
    assertStrictModePendingIslandFocus(false, true, true, true, 'calibration');
  }
);
assertCalibration(
  'block-flow-composition-pin',
  'failed to replay after composition end',
  () => {
    assertBlockFlowCompositionPin(true, false, 'calibration');
  }
);
assertCalibration(
  'node-map-dirty-view-sync',
  'was not marked IS_NODE_MAP_DIRTY',
  () => {
    assertNodeMapDirtyViewSync(false, false, true, true, 'calibration');
  }
);
assertCalibration(
  'native-node-binder-ownership',
  'left stale data-editor-node-key attribute',
  () => {
    assertNativeBinderOwnership(true, false, null, 'calibration');
  }
);
assertCalibration(
  'multi-copy-board-blur',
  'left focus on a second mounted copy',
  () => {
    assertMultiCopyBlur(true, 'calibration');
  }
);

let casesRun = 0;

for (const entry of cases) {
  if (selectedCase && entry.id !== selectedCase) continue;
  await entry.run();
  casesRun += 1;
}

if (!selectedCase) {
  assertReached('casesRun', casesRun >= 13, `casesRun=${casesRun}`);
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
  assertReached(
    'blockFlowSelectionExportVerified',
    witnesses.blockFlowSelectionExportVerified
  );
  assertReached(
    'blockFlowMarkedLeafInPlaceVerified',
    witnesses.blockFlowMarkedLeafInPlaceVerified
  );
  assertReached(
    'blockFlowCompositionVerified',
    witnesses.blockFlowCompositionVerified
  );
  assertReached(
    'blockFlowNestedIslandTransitionsVerified',
    witnesses.blockFlowNestedIslandTransitionsVerified
  );
  assertReached(
    'blockFlowPendingIslandMountVerified',
    witnesses.blockFlowPendingIslandMountVerified
  );
  assertReached(
    'strictModePendingIslandFocusVerified',
    witnesses.strictModePendingIslandFocusVerified
  );
  assertReached(
    'blockFlowIslandUnmountClaimVerified',
    witnesses.blockFlowIslandUnmountClaimVerified
  );
  assertReached(
    'virtualizedBlockFlowVerified',
    witnesses.virtualizedBlockFlowVerified
  );
  assertReached(
    'nodeMapDirtyViewSyncVerified',
    witnesses.nodeMapDirtyViewSyncVerified
  );
  assertReached(
    'nativeBinderOwnershipVerified',
    witnesses.nativeBinderOwnershipVerified
  );
  assertReached('multiCopyBlurVerified', witnesses.multiCopyBlurVerified);
}

console.log(
  `react-invariants passed (${casesRun} cases, providers=${witnesses.providerDepthCount}/${MAX_OWNED_EDITOR_ROOT_PROVIDERS}, ssrDepth=${witnesses.ssrNestedDepthVerified}, mode=${isLight ? 'light' : 'full'})`
);
