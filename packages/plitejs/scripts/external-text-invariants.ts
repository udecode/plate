/**
 * Zero-baseline formal invariant checker for the `external-text` scope:
 *   1. Static source guards: shadow-aware containment (`containsShadowAware` /
 *      `closestShadowAware`), single `hasNonWritableAt` read-only authority in
 *      `external-text-binding.ts`, and `isComposingKeyEvent` + single-adapter
 *      wrap in `code-block-codemirror.tsx`.
 *   2. Focus continuity & control blur: moving focus from an external view to
 *      the same editor's root, sibling external view, or intra-host control
 *      never pulses `useEditorFocused()` to `false`, while blurring to an
 *      internal button control, outside target, or teardown clears `focused`.
 *   3. Yielded-key hand-off: explicit blur-then-remove and deferred microtask
 *      blur keep focus blurred, while removal without blur restores root focus.
 *   4. Shadow DOM containment & shadow-host hand-off: external views inside a
 *      ShadowRoot accept actions without stale resets, and inactive shadow-host
 *      fallback restores root focus.
 *   5. Named-root `deleteOut` & `placeOutside`: named child roots accept
 *      same-root `deleteOut`, reject cross-root path collisions, and never
 *      emit mixed-root ranges on `navigateOut({ extend: true })`.
 *   6. Unified read-only authority: schema read-only owner roots (without
 *      dynamic contributors) propagate `readOnly`, dynamic contributors
 *      invalidate on text-only edits in other blocks, and default editors keep
 *      O(1) zero-visit isolation for unrelated edits.
 *   7. Single-owner canonical rollback & callback-failure monotonicity.
 *
 * Run:
 *   pnpm check:external-text-invariants
 *   pnpm check:external-text-invariants --light
 *   pnpm check:external-text-invariants --case='<id>'
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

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
(globalThis as unknown as { React: typeof React }).React = React;
const { act, createElement: h, StrictMode } = React;
const { createRoot } = await import('react-dom/client');
const {
  createEditor,
  createEditorView,
  defineEditorSchema,
  definePlugin,
  property,
  RangeApi,
  schema,
  SelectionApi,
} = await import('../src/index');
const { history } = await import('../src/history/index');
const { nonWritableContent } = await import('../src/core/non-writable');
const { EditorContent, EditorRoot, useEditorFocused } =
  await import('../src/react/index');
const { findMountedEditableDOMRuntime, getMountedEditableDOMRuntime } =
  await import('../src/react/editable/editable-dom-runtime');

type ExternalTextActions =
  import('../src/react/external-text').ExternalTextActions;
type ExternalTextAdapter<T = undefined> =
  import('../src/react/external-text').ExternalTextAdapter<T>;
type ExternalTextChange =
  import('../src/react/external-text').ExternalTextChange;
type ExternalTextState<T = undefined> =
  import('../src/react/external-text').ExternalTextState<T>;
type RenderElementProps = Parameters<
  NonNullable<Parameters<typeof EditorContent>[0]['renderElement']>
>[0];

const REPO_ROOT = resolve(import.meta.dir, '../../..');

const flushMicrotasks = async (rounds = 6) => {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
};

type MountedHarness = {
  actions: ExternalTextActions;
  host: HTMLElement;
  input: HTMLInputElement;
  innerControl: HTMLInputElement;
  state: ExternalTextState;
  updates: Array<{
    changes: readonly ExternalTextChange[] | null;
    state: ExternalTextState;
  }>;
};

const createFakeAdapter = (
  records: MountedHarness[],
  options: {
    throwOnUpdate?: (count: number) => boolean;
    yieldKeys?: boolean;
  } = {}
): ExternalTextAdapter => ({
  mount({ actions, host, state }) {
    const input = host.ownerDocument.createElement('input');
    input.setAttribute('data-fake-ext-input', 'true');
    const innerControl = host.ownerDocument.createElement('input');
    innerControl.setAttribute('data-fake-ext-search', 'true');
    host.append(input, innerControl);
    if (options.yieldKeys) {
      input.addEventListener('keydown', (event) => actions.yieldKey(event));
    }
    let updateCount = 0;
    const record: MountedHarness = {
      actions,
      host,
      innerControl,
      input,
      state,
      updates: [],
    };
    records.push(record);
    return {
      destroy() {
        if (input.ownerDocument.activeElement === input) input.blur();
        input.remove();
        innerControl.remove();
      },
      focus() {
        input.focus();
      },
      update(payload) {
        updateCount += 1;
        if (options.throwOnUpdate?.(updateCount)) {
          throw new Error('injected-update-failure');
        }
        record.state = payload.state;
        record.updates.push(payload);
      },
    };
  },
});

const renderCodeOrParagraph =
  (adapter: ExternalTextAdapter, withButton = false) =>
  (props: RenderElementProps) =>
    props.element.type === 'code'
      ? h(
          'div',
          props.attributes,
          withButton
            ? h(
                'button',
                {
                  contentEditable: false,
                  'data-test-control': 'wrap',
                  type: 'button',
                },
                'Wrap'
              )
            : null,
          props.slots.externalText({ adapter, ariaLabel: 'Code' })
        )
      : props.element.type === 'paragraph'
        ? h('p', props.attributes, props.children)
        : h('div', props.attributes, props.children);

const mountTree = (element: React.ReactNode) => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  let unmounted = false;
  act(() => {
    root.render(element);
  });
  return {
    container,
    unmount: () => {
      if (unmounted) return;
      unmounted = true;
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
};

const assertStaticSourceGuards = (sources: {
  binding: string;
  codeMirrorUi: string;
  runtime: string;
}) => {
  if (/\.contains\s*\(/.test(sources.runtime)) {
    throw new Error(
      'EXT-SHADOW-001: external-text-runtime.ts must use containsShadowAware instead of raw .contains()'
    );
  }
  if (/\.closest(?:<[^>]+>)?\s*\(/.test(sources.runtime)) {
    throw new Error(
      'EXT-SHADOW-002: external-text-runtime.ts must use closestShadowAware instead of raw .closest()'
    );
  }
  if (sources.binding.includes('elementReadOnly')) {
    throw new Error(
      'EXT-READONLY-001: external-text-binding.ts must use unified hasNonWritableAt instead of split elementReadOnly'
    );
  }
  if (sources.codeMirrorUi.includes('event.isComposing')) {
    throw new Error(
      'EXT-IME-001: code-block-codemirror.tsx must use isComposingKeyEvent(event) instead of raw event.isComposing'
    );
  }
  if (sources.codeMirrorUi.includes('codeMirrorWrappedAdapter')) {
    throw new Error(
      'EXT-WRAP-001: code-block-codemirror.tsx must use a single codeMirrorAdapter with config.extensions instead of swapping adapters'
    );
  }
};

const assertFocusTransitions = (
  log: readonly boolean[],
  expected: readonly boolean[],
  lawId: string
) => {
  assert.deepEqual(
    log,
    expected,
    `${lawId}: unexpected focus transition log ${JSON.stringify(log)} (expected ${JSON.stringify(expected)})`
  );
};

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

await runCase('static-source-guards', () => {
  const runtime = readFileSync(
    resolve(
      REPO_ROOT,
      'packages/plitejs/src/react/editable/external-text-runtime.ts'
    ),
    'utf-8'
  );
  const binding = readFileSync(
    resolve(
      REPO_ROOT,
      'packages/plitejs/src/react/editable/external-text-binding.ts'
    ),
    'utf-8'
  );
  const codeMirrorUi = readFileSync(
    resolve(
      REPO_ROOT,
      'apps/www/src/registry/components/editor/code-block-codemirror.tsx'
    ),
    'utf-8'
  );

  assertCalibration('raw-contains-rejected', 'EXT-SHADOW-001', () => {
    assertStaticSourceGuards({
      binding,
      codeMirrorUi,
      runtime: `${runtime}\nroot.contains(host);`,
    });
  });
  assertCalibration('split-readonly-rejected', 'EXT-READONLY-001', () => {
    assertStaticSourceGuards({
      binding: `${binding}\neditor.read.nodes.elementReadOnly({ at });`,
      codeMirrorUi,
      runtime,
    });
  });
  assertCalibration('raw-iscomposing-rejected', 'EXT-IME-001', () => {
    assertStaticSourceGuards({
      binding,
      codeMirrorUi: `${codeMirrorUi}\nif (event.isComposing) return;`,
      runtime,
    });
  });

  assertStaticSourceGuards({ binding, codeMirrorUi, runtime });
  assertReached('static-source-guards', true);
});

await runCase('focus-continuity-and-control-blur', async () => {
  assertCalibration('focus-flicker-rejected', 'EXT-FOCUS-001', () => {
    assertFocusTransitions(
      [false, true, false, true],
      [false, true],
      'EXT-FOCUS-001'
    );
  });

  const extSchema = defineEditorSchema('schema:ext-inv-focus', {
    elements: {
      code: { content: schema.content.text({ max: 1, min: 1 }) },
      paragraph: { content: schema.content.text({ min: 0 }) },
    },
    id: 'ext-inv-focus',
    root: schema.content.not(schema.content.text()),
    version: 1,
  });
  const editor = createEditor({
    initialValue: [
      { children: [{ text: 'before' }], type: 'paragraph' },
      { children: [{ text: 'code-a' }], type: 'code' },
      { children: [{ text: 'code-b' }], type: 'code' },
    ],
    plugins: [extSchema],
  });
  const records: MountedHarness[] = [];
  const adapter = createFakeAdapter(records);
  const focusLog: boolean[] = [];

  const FocusProbe = () => {
    const focused = useEditorFocused();
    if (focusLog.at(-1) !== focused) focusLog.push(focused);
    return null;
  };

  const outsideInput = document.createElement('input');
  document.body.append(outsideInput);

  const mounted = mountTree(
    h(
      EditorRoot,
      { editor },
      h(FocusProbe),
      h(EditorContent, {
        'aria-label': 'Focus continuity',
        renderElement: renderCodeOrParagraph(adapter, true),
      })
    )
  );

  try {
    assert.equal(records.length, 2);
    const rootEl = mounted.container.querySelector(
      '[data-editor="true"]'
    ) as HTMLElement;
    const wrapBtn = mounted.container.querySelector(
      '[data-test-control="wrap"]'
    ) as HTMLButtonElement;
    const [viewA, viewB] = records;

    act(() => {
      viewA.input.focus();
    });
    assertFocusTransitions(focusLog, [false, true], 'EXT-FOCUS-001');

    const updatesBeforeIntra = viewA.updates.length;
    act(() => {
      viewA.innerControl.focus();
    });
    assertFocusTransitions(focusLog, [false, true], 'EXT-FOCUS-002');
    assert.equal(
      viewA.updates.length,
      updatesBeforeIntra,
      'EXT-FOCUS-002: intra-host focus move must not refresh external view'
    );

    act(() => {
      viewB.input.focus();
    });
    assertFocusTransitions(focusLog, [false, true], 'EXT-FOCUS-003');

    act(() => {
      rootEl.focus();
    });
    assertFocusTransitions(focusLog, [false, true], 'EXT-FOCUS-004');

    act(() => {
      viewA.input.focus();
    });
    act(() => {
      wrapBtn.focus();
    });
    assert.equal(
      focusLog.at(-1),
      false,
      'EXT-FOCUS-005: blurring from external view to internal button control must clear editor focused state'
    );
    act(() => {
      outsideInput.focus();
    });
    assert.equal(
      focusLog.at(-1),
      false,
      'EXT-FOCUS-005: tabbing from internal button to outside must leave focused false'
    );

    act(() => {
      viewA.input.focus();
    });
    assert.equal(focusLog.at(-1), true);

    // 7. Programmatic root.focus() with selection inside external view delegates focus to viewA,
    //    whereas Tab-initiated root.focus() holds focus on rootEl (plate-private#337).
    act(() => {
      outsideInput.focus();
      editor.update((tx) => {
        tx.selection.set({
          anchor: { offset: 0, path: [1, 0] },
          focus: { offset: 0, path: [1, 0] },
        });
      });
    });
    act(() => {
      rootEl.focus();
    });
    assert.equal(
      document.activeElement,
      viewA.input,
      'EXT-FOCUS-007: programmatic root.focus() with selection in external view must delegate focus to external input'
    );
    act(() => {
      outsideInput.focus();
      document.dispatchEvent(
        new KeyboardEvent('keydown', {
          bubbles: true,
          cancelable: true,
          key: 'Tab',
        })
      );
      rootEl.focus();
    });
    assert.equal(
      document.activeElement,
      rootEl,
      'EXT-FOCUS-008: Tab-initiated root.focus() with selection in external view must hold focus on root'
    );

    // 8. Window-level Tab handler calling preventDefault() + root.focus() must still delegate to viewA.
    const onWindowTab = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      event.preventDefault();
      rootEl.focus();
    };
    window.addEventListener('keydown', onWindowTab);
    try {
      act(() => {
        outsideInput.focus();
        outsideInput.dispatchEvent(
          new KeyboardEvent('keydown', {
            bubbles: true,
            cancelable: true,
            key: 'Tab',
          })
        );
      });
    } finally {
      window.removeEventListener('keydown', onWindowTab);
    }
    assert.equal(
      document.activeElement,
      viewA.input,
      'EXT-FOCUS-011: window-prevented Tab followed by root.focus() must delegate to external input'
    );

    // 9. stopPropagation() on Tab without preventDefault() must still hold focus on rootEl.
    const stopOnly = (event: KeyboardEvent) => {
      if (event.key === 'Tab') event.stopPropagation();
    };
    outsideInput.addEventListener('keydown', stopOnly);
    try {
      act(() => {
        outsideInput.focus();
        outsideInput.dispatchEvent(
          new KeyboardEvent('keydown', {
            bubbles: true,
            cancelable: true,
            key: 'Tab',
          })
        );
        rootEl.focus();
      });
    } finally {
      outsideInput.removeEventListener('keydown', stopOnly);
    }
    assert.equal(
      document.activeElement,
      rootEl,
      'EXT-FOCUS-012: stopPropagation() without preventDefault() on Tab must still hold focus on root'
    );

    // 10. Blurring external view to a button inside a sibling open ShadowRoot inside EditorContent must clear focused.
    const siblingShadowHost = document.createElement('div');
    const siblingShadow = siblingShadowHost.attachShadow({ mode: 'open' });
    const siblingShadowButton = document.createElement('button');
    siblingShadowButton.type = 'button';
    siblingShadow.append(siblingShadowButton);
    rootEl.append(siblingShadowHost);
    try {
      act(() => {
        viewA.input.focus();
      });
      assert.equal(focusLog.at(-1), true);
      act(() => {
        siblingShadowButton.focus();
        viewA.input.dispatchEvent(
          new FocusEvent('blur', {
            bubbles: false,
            relatedTarget: siblingShadowHost,
          })
        );
      });
      assert.equal(
        focusLog.at(-1),
        false,
        'EXT-FOCUS-010: blurring external view to a sibling shadow-root control inside EditorContent must clear focused'
      );
    } finally {
      siblingShadowHost.remove();
    }

    act(() => {
      viewA.input.focus();
    });
    assert.equal(focusLog.at(-1), true);
    mounted.unmount();
    assert.equal(
      editor.read.view.isFocused(),
      false,
      'EXT-FOCUS-006: destroying runtime with focused external view must clear focused state'
    );

    // 10. StrictMode double-mount must preserve selectionchange import handlers.
    const strictEditor = createEditor({
      initialValue: [
        { children: [{ text: 'strict top' }], type: 'paragraph' },
        { children: [{ text: 'strict code' }], type: 'code' },
      ],
      plugins: [extSchema],
    });
    const strictRecords: MountedHarness[] = [];
    const strictAdapter = createFakeAdapter(strictRecords);
    const strictMounted = mountTree(
      h(
        StrictMode,
        null,
        h(
          EditorRoot,
          { editor: strictEditor },
          h(EditorContent, {
            'aria-label': 'Strict external editor',
            renderElement: renderCodeOrParagraph(strictAdapter),
          })
        )
      )
    );
    try {
      const strictRoot = strictMounted.container.querySelector(
        '[data-editor="true"]'
      ) as HTMLElement | null;
      assert.ok(strictRoot, 'EXT-FOCUS-009: strict root must mount');
      const strictText = strictRoot.querySelector(
        '[data-editor-node="element"] [data-editor-string]'
      )?.firstChild;
      assert.ok(strictText, 'EXT-FOCUS-009: strict paragraph text must mount');
      act(() => {
        strictRoot.focus();
      });
      const domSel = document.getSelection();
      assert.ok(domSel, 'EXT-FOCUS-009: document.getSelection() required');
      const range = document.createRange();
      range.setStart(strictText, 4);
      range.setEnd(strictText, 4);
      domSel.removeAllRanges();
      domSel.addRange(range);
      await act(async () => {
        document.dispatchEvent(new Event('selectionchange'));
        await new Promise<void>((resolveTimer) => {
          setTimeout(resolveTimer, 20);
        });
      });
      const imported = strictEditor.read.selection();
      assert.ok(
        RangeApi.isRange(imported) &&
          imported.anchor.path.join(',') === '0,0' &&
          imported.anchor.offset === 4,
        `EXT-FOCUS-009: StrictMode remount must preserve selectionchange import (got ${JSON.stringify(imported)})`
      );
    } finally {
      strictMounted.unmount();
    }

    assertReached('focus-continuity-and-control-blur', true);
  } finally {
    outsideInput.remove();
    mounted.unmount();
  }
});

await runCase('yielded-key-blur-and-deferred-blur', async () => {
  const extSchema = defineEditorSchema('schema:ext-inv-yield', {
    elements: {
      code: { content: schema.content.text({ max: 1, min: 1 }) },
      paragraph: { content: schema.content.text({ min: 0 }) },
    },
    id: 'ext-inv-yield',
    root: schema.content.not(schema.content.text()),
    version: 1,
  });

  const runYieldScenario = async (
    mode: 'blur-and-remove' | 'deferred-blur' | 'remove-only'
  ) => {
    const editor = createEditor({
      initialValue: [
        { children: [{ text: 'code' }], type: 'code' },
        { children: [{ text: 'after' }], type: 'paragraph' },
      ],
      plugins: [extSchema],
    });
    const records: MountedHarness[] = [];
    const adapter = createFakeAdapter(records, { yieldKeys: true });
    const mounted = mountTree(
      h(
        EditorRoot,
        { editor },
        h(EditorContent, {
          'aria-label': `Yield ${mode}`,
          onKeyDown: (event) => {
            if (event.key !== 'Enter' || !event.ctrlKey) return false;
            const target = event.target as HTMLElement;
            if (mode === 'blur-and-remove') {
              target.blur();
              editor.update((tx) => {
                tx.nodes.remove({ at: [0] });
              });
              return true;
            }
            if (mode === 'deferred-blur') {
              queueMicrotask(() => {
                target.blur();
              });
              return true;
            }
            editor.update((tx) => {
              tx.nodes.remove({ at: [0] });
            });
            return true;
          },
          renderElement: renderCodeOrParagraph(adapter),
        })
      )
    );

    try {
      const rootEl = mounted.container.querySelector(
        '[data-editor="true"]'
      ) as HTMLElement;
      const [view] = records;
      act(() => {
        editor.update((tx) => {
          tx.selection.set({
            anchor: { offset: 0, path: [0, 0] },
            focus: { offset: 0, path: [0, 0] },
          });
        });
        view.input.focus();
      });
      await act(async () => {
        view.input.dispatchEvent(
          new KeyboardEvent('keydown', {
            bubbles: true,
            cancelable: true,
            ctrlKey: true,
            key: 'Enter',
          })
        );
        await flushMicrotasks();
      });
      return { active: document.activeElement, rootEl };
    } finally {
      mounted.unmount();
    }
  };

  const blurAndRemove = await runYieldScenario('blur-and-remove');
  assert.equal(
    blurAndRemove.active,
    document.body,
    'EXT-YIELD-001: handler that blurs and removes external view must keep blur'
  );

  const deferredBlur = await runYieldScenario('deferred-blur');
  assert.equal(
    deferredBlur.active,
    document.body,
    'EXT-YIELD-002: handler that defers blur in a microtask must keep blur'
  );

  const removeOnly = await runYieldScenario('remove-only');
  assert.equal(
    removeOnly.active,
    removeOnly.rootEl,
    'EXT-YIELD-003: handler that removes external view without blurring must restore root focus'
  );

  assertReached('yielded-key-blur-and-deferred-blur', true);
});

await runCase('shadow-dom-containment-and-handoff', async () => {
  const extSchema = defineEditorSchema('schema:ext-inv-shadow', {
    elements: {
      code: { content: schema.content.text({ max: 1, min: 1 }) },
      paragraph: { content: schema.content.text({ min: 0 }) },
    },
    id: 'ext-inv-shadow',
    root: schema.content.not(schema.content.text()),
    version: 1,
  });
  const editor = createEditor({
    initialValue: [
      { children: [{ text: 'hello' }], type: 'code' },
      { children: [{ text: 'after' }], type: 'paragraph' },
    ],
    plugins: [extSchema],
  });

  const shadowHost = document.createElement('div');
  shadowHost.tabIndex = 0;
  document.body.append(shadowHost);
  const shadowRoot = shadowHost.attachShadow({ mode: 'open' });
  const mountNode = document.createElement('div');
  shadowRoot.append(mountNode);

  const records: MountedHarness[] = [];
  const adapter = createFakeAdapter(records);
  const reactRoot = createRoot(mountNode);

  try {
    act(() => {
      reactRoot.render(
        h(
          EditorRoot,
          { editor },
          h(EditorContent, {
            'aria-label': 'Shadow editor',
            renderElement: renderCodeOrParagraph(adapter),
          })
        )
      );
    });

    const [view] = records;
    const rootEl = shadowRoot.querySelector(
      '[data-editor="true"]'
    ) as HTMLElement;
    const runtime = getMountedEditableDOMRuntime(editor, rootEl);
    assert.ok(runtime, 'Shadow DOM EditableDOMRuntime must mount');

    const staleBefore = runtime.externalText.metrics().staleWrites;
    act(() => {
      view.actions.dispatch({
        baseVersion: view.state.version,
        changes: [{ from: 5, insert: '!', to: 5 }],
        intent: 'input',
        selection: { anchor: 6, focus: 6 },
      });
    });
    assert.equal(
      runtime.externalText.metrics().staleWrites,
      staleBefore,
      'EXT-SHADOW-003: external-text dispatch inside ShadowRoot must not be marked stale'
    );
    assert.equal(
      (editor.read.children()[0] as { children: Array<{ text: string }> })
        .children[0].text,
      'hello!'
    );

    act(() => {
      view.input.focus();
    });
    await act(async () => {
      editor.update((tx) => {
        tx.nodes.remove({ at: [0] });
      });
      await flushMicrotasks();
    });
    assert.equal(
      shadowRoot.activeElement,
      rootEl,
      'EXT-SHADOW-004: removing focused external view inside focusable shadow host must restore focus to root'
    );
    assertReached('shadow-dom-containment-and-handoff', true);
  } finally {
    act(() => {
      reactRoot.unmount();
    });
    shadowHost.remove();
  }
});

await runCase('named-root-delete-out-and-place-outside', () => {
  const namedSchema = defineEditorSchema('schema:ext-inv-named-root', {
    elements: {
      card: {
        content: schema.content.text({ min: 0 }),
        contentRoots: {
          body: {
            content: schema.content.types(['paragraph', 'code']),
            ownership: 'exclusive',
          },
        },
      },
      code: { content: schema.content.text({ max: 1, min: 1 }) },
      paragraph: { content: schema.content.text({ min: 0 }) },
    },
    id: 'ext-inv-named-root',
    root: schema.content.not(schema.content.text()),
    version: 1,
  });
  const editor = createEditor({
    initialValue: {
      children: [
        { children: [{ text: 'main-0' }], type: 'paragraph' },
        {
          childRoots: { body: 'notes' },
          children: [{ text: '' }],
          type: 'card',
        },
      ],
      roots: {
        notes: [
          { children: [{ text: 'above' }], type: 'paragraph' },
          { children: [{ text: 'code' }], type: 'code' },
        ],
      },
    } as Parameters<typeof createEditor>[0]['initialValue'],
    plugins: [namedSchema],
  });
  const notesView = createEditorView(editor, { root: 'notes' });
  const records: MountedHarness[] = [];
  const adapter = createFakeAdapter(records);

  const mounted = mountTree(
    h(
      EditorRoot,
      { editor },
      h(EditorContent, { 'aria-label': 'Main' }),
      h(
        EditorRoot,
        { editor: notesView },
        h(EditorContent, {
          'aria-label': 'Notes',
          renderElement: renderCodeOrParagraph(adapter),
        })
      )
    )
  );

  try {
    const [view] = records;
    const notesRootEl = mounted.container.querySelector(
      '[aria-label="Notes"]'
    ) as HTMLElement;
    const notesRuntime = findMountedEditableDOMRuntime(notesRootEl);
    assert.ok(notesRuntime, 'Notes EditableDOMRuntime must mount');

    // Exact same path/offset [1, 0]@0 in main root (card text) vs notes root (code text):
    // only the root check distinguishes them.
    act(() => {
      editor.update((tx) => {
        tx.selection.set({
          anchor: { offset: 0, path: [1, 0] },
          focus: { offset: 0, path: [1, 0] },
        });
      });
    });
    const staleBeforeCross = notesRuntime.externalText.metrics().staleWrites;
    act(() => {
      view.actions.deleteOut({
        baseVersion: view.state.version,
        direction: 'backward',
      });
    });
    assert.equal(
      notesRuntime.externalText.metrics().staleWrites,
      staleBeforeCross + 1,
      'EXT-ROOT-001: deleteOut must reject selection belonging to a different root'
    );

    act(() => {
      view.actions.navigateOut({
        baseVersion: view.state.version,
        direction: 'backward',
        extend: true,
      });
    });
    const navSel = editor.read.selection();
    assert.ok(RangeApi.isRange(navSel), 'navigateOut must set a text range');
    assert.equal(
      SelectionApi.root(navSel),
      'notes',
      'EXT-ROOT-002: navigateOut({ extend: true }) must not reuse anchor from another root'
    );

    act(() => {
      notesView.update((tx) => {
        tx.selection.set({
          anchor: { offset: 0, path: [1, 0] },
          focus: { offset: 0, path: [1, 0] },
        });
      });
    });
    const staleBeforeValid = notesRuntime.externalText.metrics().staleWrites;
    act(() => {
      view.actions.deleteOut({
        baseVersion: view.state.version,
        direction: 'backward',
      });
    });
    assert.equal(
      notesRuntime.externalText.metrics().staleWrites,
      staleBeforeValid,
      'EXT-ROOT-003: deleteOut in named child root must not fail with stale'
    );
    assert.notEqual(
      (notesView.read.children()[0] as { children: Array<{ text: string }> })
        .children[0].text,
      'above',
      `EXT-ROOT-003: deleteOut backward in named child root must mutate previous block (got ${JSON.stringify(notesView.read.children())})`
    );
    assertReached('named-root-delete-out-and-place-outside', true);
  } finally {
    mounted.unmount();
  }
});

await runCase('read-only-owner-root-and-dynamic-contributors', () => {
  const roSchema = defineEditorSchema('schema:ext-inv-ro-owner', {
    elements: {
      card: {
        content: schema.content.text({ min: 0 }),
        contentRoots: {
          body: {
            content: schema.content.types(['paragraph', 'code']),
            ownership: 'exclusive',
          },
        },
      },
      code: { content: schema.content.text({ max: 1, min: 1 }) },
      lockedBox: {
        content: schema.content.types(['card', 'code'], {
          default: { type: 'card' },
          min: 1,
        }),
        readOnly: true,
      },
      paragraph: { content: schema.content.text({ min: 0 }) },
    },
    id: 'ext-inv-ro-owner',
    root: schema.content.not(schema.content.text()),
    version: 1,
  });
  const roEditor = createEditor({
    initialValue: {
      children: [
        {
          children: [
            {
              childRoots: { body: 'locked-notes' },
              children: [{ text: '' }],
              type: 'card',
            },
            { children: [{ text: 'main-secret' }], type: 'code' },
          ],
          type: 'lockedBox',
        },
      ],
      roots: {
        'locked-notes': [{ children: [{ text: 'secret' }], type: 'code' }],
      },
    } as Parameters<typeof createEditor>[0]['initialValue'],
    plugins: [roSchema],
  });
  const roView = createEditorView(roEditor, { root: 'locked-notes' });
  const mainRoRecords: MountedHarness[] = [];
  const mainRoAdapter = createFakeAdapter(mainRoRecords);
  const roRecords: MountedHarness[] = [];
  const roAdapter = createFakeAdapter(roRecords);
  const roMounted = mountTree(
    h(
      EditorRoot,
      { editor: roEditor },
      h(EditorContent, {
        'aria-label': 'RO Main',
        renderElement: renderCodeOrParagraph(mainRoAdapter),
      }),
      h(
        EditorRoot,
        { editor: roView },
        h(EditorContent, {
          'aria-label': 'RO Notes',
          renderElement: renderCodeOrParagraph(roAdapter),
        })
      )
    )
  );

  try {
    assert.equal(
      mainRoRecords[0].state.readOnly,
      true,
      'EXT-READONLY-005: external view inside main-root schema readOnly element must be readOnly'
    );
    assert.equal(
      roRecords[0].state.readOnly,
      true,
      'EXT-READONLY-002: external view inside named root owned by schema readOnly element must be readOnly'
    );
  } finally {
    roMounted.unmount();
  }

  const dynSchema = defineEditorSchema('schema:ext-inv-dyn-ro', {
    elements: {
      code: {
        content: schema.content.text({ max: 1, min: 1 }),
        properties: { locked: property.boolean() },
      },
      paragraph: { content: schema.content.text({ min: 0 }) },
    },
    id: 'ext-inv-dyn-ro',
    root: schema.content.not(schema.content.text()),
    version: 1,
  });
  const lockOnPropPlugin = definePlugin('lock-on-prop', {
    contributions: [
      nonWritableContent.of(
        (element) => (element as { locked?: boolean }).locked === true
      ),
    ],
  });
  const dynEditor = createEditor({
    initialValue: [
      { children: [{ text: 'OPEN' }], type: 'paragraph' },
      { children: [{ text: 'editable' }], type: 'code' },
    ],
    plugins: [dynSchema, lockOnPropPlugin],
  });
  const dynRecords: MountedHarness[] = [];
  const dynAdapter = createFakeAdapter(dynRecords);
  const dynMounted = mountTree(
    h(
      EditorRoot,
      { editor: dynEditor },
      h(EditorContent, {
        'aria-label': 'Dynamic RO',
        renderElement: renderCodeOrParagraph(dynAdapter),
      })
    )
  );

  try {
    const dynRoot = dynMounted.container.querySelector(
      '[data-editor="true"]'
    ) as HTMLElement;
    const dynRuntime = getMountedEditableDOMRuntime(dynEditor, dynRoot);
    assert.ok(dynRuntime, 'Dynamic RO EditableDOMRuntime must mount');
    assert.equal(dynRecords[0].state.readOnly, false);

    // Unrelated text edits must stay O(1) zero-visit even with nonWritableContent installed (e.g. LockPlugin).
    const visitedBeforeText = dynRuntime.externalText.metrics().visitedEntries;
    act(() => {
      dynEditor.update((tx) => {
        tx.text.insert('!', { at: { offset: 4, path: [0, 0] } });
      });
    });
    assert.equal(
      dynRuntime.externalText.metrics().visitedEntries,
      visitedBeforeText,
      'EXT-READONLY-006: unrelated paragraph text edit with nonWritableContent installed must not walk mounted external views'
    );

    // Property commit updating locked flag invalidates and flips readOnly cleanly.
    act(() => {
      dynEditor.update((tx) => {
        tx.nodes.set({ locked: true } as Record<string, unknown>, { at: [1] });
      });
    });
    assert.equal(
      dynRecords[0].state.readOnly,
      true,
      'EXT-READONLY-003: dynamic nonWritableContent contributor must invalidate external view on property commits'
    );
  } finally {
    dynMounted.unmount();
  }

  const plainEditor = createEditor({
    initialValue: [
      { children: [{ text: 'first' }], type: 'paragraph' },
      { children: [{ text: 'code' }], type: 'code' },
    ],
    plugins: [dynSchema],
  });
  const plainRecords: MountedHarness[] = [];
  const plainAdapter = createFakeAdapter(plainRecords);
  const plainMounted = mountTree(
    h(
      EditorRoot,
      { editor: plainEditor },
      h(EditorContent, {
        'aria-label': 'Plain O1',
        renderElement: renderCodeOrParagraph(plainAdapter),
      })
    )
  );
  try {
    const rootEl = plainMounted.container.querySelector(
      '[data-editor="true"]'
    ) as HTMLElement;
    const runtime = getMountedEditableDOMRuntime(plainEditor, rootEl);
    assert.ok(runtime, 'Plain EditableDOMRuntime must mount');
    const visitedBefore = runtime.externalText.metrics().visitedEntries;
    act(() => {
      plainEditor.update((tx) => {
        tx.text.insert('!', { at: { offset: 5, path: [0, 0] } });
      });
    });
    assert.equal(
      runtime.externalText.metrics().visitedEntries,
      visitedBefore,
      'EXT-READONLY-004: unrelated text edit with no read-only authorities must visit zero external entries'
    );
    assertReached('read-only-owner-root-and-dynamic-contributors', true);
  } finally {
    plainMounted.unmount();
  }
});

if (!isLight) {
  await runCase('rollback-and-callback-monotonicity', () => {
    const extSchema = defineEditorSchema('schema:ext-inv-rollback', {
      elements: {
        code: { content: schema.content.text({ max: 1, min: 1 }) },
        paragraph: { content: schema.content.text({ min: 0 }) },
      },
      id: 'ext-inv-rollback',
      root: schema.content.not(schema.content.text()),
      version: 1,
    });
    const errors: unknown[] = [];
    const editor = createEditor({
      initialValue: [{ children: [{ text: 'abc' }], type: 'code' }],
      lifecycleErrorSink: (error) => errors.push(error),
      plugins: [extSchema, history()],
    });
    const records: MountedHarness[] = [];
    const adapter = createFakeAdapter(records, {
      throwOnUpdate: (count) => count === 1,
    });
    const mounted = mountTree(
      h(
        EditorRoot,
        { editor },
        h(EditorContent, {
          'aria-label': 'Rollback',
          renderElement: renderCodeOrParagraph(adapter),
        })
      )
    );

    try {
      const [view] = records;
      act(() => {
        editor.update((tx) => {
          tx.text.insert('d', { at: { offset: 3, path: [0, 0] } });
        });
      });
      assert.equal(
        errors.length,
        1,
        'EXT-ROLLBACK-001: throwing update must report exactly one lifecycle error'
      );
      act(() => {
        editor.update((tx) => {
          tx.text.insert('e', { at: { offset: 4, path: [0, 0] } });
        });
      });
      assert.equal(
        view.updates.at(-1)?.changes,
        null,
        'EXT-ROLLBACK-002: next commit after update failure must recover with a canonical reset (changes: null)'
      );
      assert.equal(view.state.text, 'abcde');

      act(() => {
        view.actions.dispatch({
          baseVersion: 0,
          changes: [{ from: 0, insert: 'BAD', to: 0 }],
          intent: 'input',
          selection: { anchor: 3, focus: 3 },
        });
      });
      assert.equal(
        view.updates.at(-1)?.changes,
        null,
        'EXT-ROLLBACK-003: stale dispatch must synchronously reset view with changes: null'
      );
      assert.equal(
        (editor.read.children()[0] as { children: Array<{ text: string }> })
          .children[0].text,
        'abcde'
      );
      assertReached('rollback-and-callback-monotonicity', true);
    } finally {
      mounted.unmount();
    }
  });
}

if (failures.length > 0) {
  for (const failure of failures) {
    console.error(
      `[external-text-invariants] FAIL ${failure.id}:\n${failure.detail}`
    );
  }
  process.exit(1);
}

console.log(
  `[external-text-invariants] PASS ${passedCases} case(s)${isLight ? ' (--light)' : ''}`
);
