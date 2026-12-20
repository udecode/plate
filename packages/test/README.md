# @platejs/test

Plate test utilities for headless, React, and Playwright work.

`@platejs/test` is Plate's test-only distribution. Its root is safe in plain Node. React and Playwright helpers live behind explicit subpaths so one test environment does not load another.

## Install

```text
npm install platejs
npm install -D @platejs/test
```

Install the peers for the subpath you use:

```text
npm install -D react react-dom @testing-library/react
npm install -D @playwright/test
```

Use the matching command for pnpm, Yarn, or Bun when your project uses another package manager.

Import exactly the layer you need:

Runtime labels describe where the exported module executes. Node-hosted tools remain headless even when they drive a browser:

| Entrypoint                 | Runtime  |
| -------------------------- | -------- |
| `@platejs/test`            | headless |
| `@platejs/test/playwright` | headless |
| `@platejs/test/react`      | client   |

## Package Surface

- `@platejs/test`
  - Plate JSX fixtures: `jsx`, `jsxt`, and `hjsx`
  - fixture editor creation: `createEditorFromFixture`
  - selection projection: `projectTestSelectionRange`
  - minimal `DataTransfer` fixtures: `createDataTransfer`
- `@platejs/test/react`
  - `EditorTest` for rendering an existing Plate editor
  - `createTestEditor` for Testing Library interaction tests
- `@platejs/test/playwright`
  - start here for browser proof work
  - `test` and `expect`: Playwright's, plus `editor-state.json` saved in a failed test's results folder
  - editor-first Playwright harness
  - Chromium CDP IME helpers
  - real clipboard write + browser paste helpers
  - real clipboard read helpers
  - readiness contract for mounted examples
  - getter namespace for text/html/selection state
  - selected-text getter
  - displayed-selection getter for native and projected selection proof
  - screenshot attachment helper for visual proof artifacts
  - file-backed JSON attachment helper for replayable proof artifacts
  - native event trace helpers for `selectionchange`, `beforeinput`, `input`, composition, target ranges, DOM deltas, and anomaly labels
  - trusted typing timing and long-task capture through `measureTrustedTyping(...)`
  - block-text getter and assertion helpers
  - snapshot helper for aggregated editor state
  - selection namespace for semantic selection actions and setup
  - DOM namespace for mounted text-path readiness and native caret setup
  - tolerant selection assertions
  - collapsed model/native DOM selection agreement assertions
  - double-highlight selection assertion
  - normalized html equality assertions
  - iframe and scoped-surface support
  - block/text locator helpers: `getBrowserEditable`, `locateBrowserBlock`, `locateBrowserText`
  - replayable scenario steps, including direct DOM text mutation import for contenteditable repair proof
  - replayable selection-contract assertions for model, native selected text, DOM endpoints, visible selection, and double-highlight proof
  - helper types: `ReadyOptions`, `EditorSurfaceOptions`, selection and clipboard snapshot types, native event trace snapshot and anomaly types
  - `withExclusiveClipboardAccess(...)`

## Boundaries

- `@platejs/test` is public test infrastructure, not the editor runtime API.
- The root imports only `platejs` and `platejs/testing`; it does not load React, browser globals, or Playwright.
- `@platejs/test/react` owns React and Testing Library helpers.
- `@platejs/test/playwright` owns browser tests. It may depend on Playwright types and test fixtures.
- A Playwright mobile viewport does not prove raw-device behavior. Native mobile keyboard, clipboard, and IME claims require a local device or simulator runner that drives real soft-keyboard input.

## First Playwright Test

```ts
import { expect, openExample, test } from '@platejs/test/playwright';

test('types through the browser editor', async ({ page }) => {
  const editor = await openExample(page, 'plaintext', {
    ready: { editor: 'visible' },
  });

  await editor.focus();
  await editor.type('Hello from @platejs/test');

  await editor.assert.text('Hello from @platejs/test');
  await editor.assert.noDoubleSelectionHighlight();
  expect(await editor.get.selectedText()).toBe('');
});
```

In a test or development entry, pass the browser handle to each view under test. Without it, `ready: { editor: 'visible' }` fails with "browser handle not installed".

```tsx
import { EditorContent } from 'platejs/react';
import { browserHandle } from 'platejs/testing';

<EditorContent inspect={browserHandle} />;
```

For a test app, wrap the editor subtree with `<EditorInspectorContext.Provider value={browserHandle}>` from `platejs/react`. DOM mounts take `{ inspect: browserHandle }`. The handle is removed when the view unmounts.

Each Playwright project names how `editor.clipboard.pasteText` and `pasteHtml` deliver a paste:

```ts
import type { BrowserTestOptions } from '@platejs/test/playwright';
import { defineConfig, devices } from '@playwright/test';

export default defineConfig<BrowserTestOptions>({
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        clipboardTransport: 'native',
        permissions: ['clipboard-read', 'clipboard-write'],
      },
    },
    {
      name: 'webkit',
      use: { ...devices['Desktop Safari'], clipboardTransport: 'event' },
    },
  ],
});
```

`'native'` writes the clipboard and presses the paste shortcut. `'event'` dispatches `paste`, then `beforeinput` when nothing cancels it. `'handle'` calls the editor directly and is labeled a stand-in. A paste fails when its transport did not apply it or the page threw, and each test records its transport in a `clipboard-transport` annotation.

## Proof Style

Use the `ready` contract for maintained callsites and examples. For editor surfaces, do not use Playwright `locator.fill()` as proof. The editor owns model input through `beforeinput`, selection import, and editor commands; `fill()` can bypass or mis-model that path, especially in Firefox. Use `editor.type(...)` or `page.keyboard.type(...)` when the claim is real keyboard behavior: typing, selected-text replacement, undoable key input, focus/caret routing, Enter follow-up text, or visual caret proof. Use `page.keyboard.insertText(...)` only when the row deliberately bypasses keydown: native `beforeinput` / `targetRange` traces, IME or CDP input, Unicode/layout insertion that Playwright cannot key-dispatch consistently, direct browser DOM mutation import, undo grouping as one text insertion, or model-latency probes. Then assert model text, native selection, and native event trace when the behavior depends on browser input. Use `measureTrustedTyping({ page, root, text })` after explicit editor readiness, selection, focus, and warmup when a route needs exact per-key DOM target/model readiness, a post-readiness paint boundary, trusted input, an unthrottled burst budget, and fail-closed long-task coverage. Pair it with an exact final model assertion for the whole measured text. Model-owned input binds to the runtime's recorded event selection; native input also requires its DOM target range to resolve to that same path and offset. Native event traces are browser contracts, not one-size-fits-all strings: Chromium/WebKit `insertText` may produce only `beforeinput`, while Firefox can report `insertCompositionText` and a trailing `input` event for the same Playwright call. Clipboard helpers prove delivery path and editor ownership, not feature semantics by themselves. `editor.clipboard.pasteHtml(...)` writes a rich clipboard payload and triggers the browser paste path; the route-specific test must still assert the expected parser behavior. Do not treat it as proof that a surface supports every rich HTML mark, element, sanitizer, or table policy. Use replayable scenario steps for generated stress. For direct browser DOM mutation/import proof, use `mutateTextDOM` so the artifact stays replayable; use `editor.scenario.runImperative(...)` for arbitrary browser work. Imperative scenario results are explicitly non-replayable, non-reducible, and ineligible for release proof. Generated stress artifacts carry reduction candidates. Replay the full artifact with `STRESS_REPLAY=<artifact> pnpm --filter plite test:plite-browser:project <project> tests/plite-browser/donor/stress/replay.test.ts`. Replay one candidate with `STRESS_REPLAY=<artifact> STRESS_REDUCTION=<label> pnpm --filter plite test:plite-browser:project <project> tests/plite-browser/donor/stress/replay.test.ts`. Reduced replays write a separate `.reduction-<label>.result.json` trace beside the full replay result. Decode imported JSON with `decodeScenarioReplay(...)`; never cast replay values into scenario steps. The decoder rejects unknown steps, stale metadata, non-JSON payloads, and assertion shapes that cannot prove anything.

Example:

```ts
import {
  attachBrowserJsonArtifact,
  attachPageScreenshot,
  openExample,
  startBrowserNativeEventTrace,
  stopBrowserNativeEventTrace,
  takeBrowserNativeEventTrace,
} from '@platejs/test/playwright';

const editor = await openExample(page, 'placeholder', {
  ready: {
    editor: 'visible',
    placeholder: 'visible',
  },
});

await editor.focus();
await editor.type('Hello Editor Browser');
await editor.selection.select({
  anchor: { path: [0, 0], offset: 0 },
  focus: { path: [0, 0], offset: 5 },
});
await editor.dom.waitForTextPath([0, 0]);
await editor.dom.collapseAtTextPath({ path: [0, 0], offset: 5 });

await editor.assert.text('Hello Editor Browser');
await editor.assert.blockTexts(['Hello Editor Browser']);
expect(await editor.get.selectedText()).toBe('Hello');
expect((await editor.selection.displayed()).source).toBe('native');
await editor.assert.noDoubleSelectionHighlight();
await attachPageScreenshot(page, testInfo, 'selection-proof.png');

await startBrowserNativeEventTrace(editor.root);
await editor.type('!');
const nativeTrace = await takeBrowserNativeEventTrace(editor.root);
expect(nativeTrace.entries.some((entry) => entry.type === 'beforeinput')).toBe(
  true
);
await stopBrowserNativeEventTrace(editor.root);

await editor.assert.htmlContains('data-editor-string="true"');
await editor.assert.selection({
  anchor: { path: [0, 0], offset: [0, 1] },
  focus: { path: [0, 0], offset: [4, 5] },
});
await editor.assert.collapsedModelDOMSelection({
  offset: [4, 5],
  path: [0, 0],
  text: 'Hello Editor Browser',
});
await editor.assert.htmlEquals(
  '<div data-editor-node="element"><span data-editor-node="text"><span data-editor-leaf="true"><span data-editor-string="true">Hello Editor Browser</span></span></span></div>',
  { ignoreClasses: true, ignoreInlineStyles: true, ignoreDir: true }
);

const snapshot = await editor.snapshot();
expect(snapshot.selection).not.toBeNull();
await attachBrowserJsonArtifact(testInfo, 'editor-snapshot-proof', snapshot);

const secondBlock = editor.locator.block([1]);
await secondBlock.click({ clickCount: 3 });
await editor.selection.doubleClickDragTextRange({
  doubleClickOffset: 'This is edit'.length,
  endOffset: 'This is editable plain'.length,
  text: 'This is editable plain text, just like a <textarea>!',
});
await editor.selection.dragTextRange({
  endOffset: 5,
  endText: ' text, ',
  startOffset: 8,
  text: 'This is editable ',
});
await editor.selection.dragTextRange({
  direction: 'backward',
  endOffset: 'hyperlink'.length,
  startOffset: 0,
  text: 'hyperlink',
});
await editor.scenario.run([
  {
    expectation: {
      domSelection: {
        anchorNodeText: 'This is editable ',
        anchorOffset: 8,
        focusNodeText: ' text, ',
        focusOffset: 5,
      },
      noDoubleSelectionHighlight: true,
      selectedText: 'editable rich text',
    },
    kind: 'assertSelectionContract',
  },
]);

await editor.clipboard.pasteText('more');
await editor.clipboard.copy();
expect(await editor.clipboard.readText()).toContain('more');
```

For Tab-away or blur proof, use `editor.assert.noVisibleCaretInRoot()` after focus leaves the editor. It asserts the editor no longer owns a paintable focused caret even if the browser keeps a stale DOM range.

Package commands:

- `pnpm --filter @platejs/test build`
- `pnpm --filter @platejs/test test`
- `pnpm --filter @platejs/test test:node`
- `pnpm --filter @platejs/test test:react`
- `pnpm --filter @platejs/test test:dom`

The package-local `test` script covers:

- `test:node`
- `test:react`
- `test:dom`

## License

[MIT](./LICENSE)
