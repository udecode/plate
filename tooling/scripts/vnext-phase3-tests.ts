import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

import { GlobalRegistrator } from '@happy-dom/global-registrator';
import React from 'react';
import { flushSync } from 'react-dom';
import { createRoot as createReactRoot } from 'react-dom/client';

GlobalRegistrator.register();

const CWD = process.cwd();
const isFinal =
  !existsSync(resolve(CWD, 'packages/plitejs/package.json')) &&
  !existsSync(resolve(CWD, 'packages/platejs/src/vnext/core/index.ts'));
const base = isFinal
  ? resolve(CWD, 'packages/platejs/src')
  : resolve(CWD, 'packages/platejs/src/vnext');

const { createDocumentSession, createEditor, createKit, HistoryReplayPort } =
  await import(resolve(base, 'core/index.ts'));
const { HistoryPlugin } = await import(resolve(base, 'history/index.ts'));
const {
  BlockquotePlugin,
  BoldPlugin,
  CodeBlockPlugin,
  CodePlugin,
  HeadingPlugin,
  HighlightPlugin,
  HorizontalRulePlugin,
  ItalicPlugin,
  LinkPlugin,
  ParagraphPlugin,
  StrikethroughPlugin,
  UnderlinePlugin,
} = await import(resolve(base, 'features/basic/index.ts'));
const BasicRichTextPlugins = [
  ParagraphPlugin,
  HeadingPlugin,
  BlockquotePlugin,
  CodeBlockPlugin,
  LinkPlugin,
  HorizontalRulePlugin,
  BoldPlugin,
  ItalicPlugin,
  UnderlinePlugin,
  StrikethroughPlugin,
  CodePlugin,
  HighlightPlugin,
] as const;
const { Plate, PlateView } = await import(resolve(base, 'react/index.ts'));
const { createLazyChromeDelegator } = await import('./vnext-lazy-chrome.ts');

const loadLazyChrome = async () => {
  const [
    tableMod,
    mdMod,
    htmlMod,
    commentsMod,
    aiMod,
    mathMod,
    lockMod,
    dndMod,
  ] = await Promise.all([
    import(resolve(base, 'features/table/index.ts')),
    import(resolve(base, 'markdown/index.ts')),
    import(resolve(base, 'html/index.ts')),
    import(resolve(base, 'features/comments/index.ts')),
    import(resolve(base, 'features/ai/index.ts')),
    import(resolve(base, 'features/math/index.ts')),
    import(resolve(base, 'features/lock/index.ts')),
    import(resolve(base, 'features/dnd/index.ts')),
  ]);
  return [
    tableMod.TablePlugin,
    mdMod.MarkdownPlugin,
    htmlMod.HtmlPlugin,
    commentsMod.CommentsPlugin,
    aiMod.AIPlugin,
    mathMod.MathPlugin,
    lockMod.LockPlugin,
    dndMod.DndPlugin,
  ];
};

// Warm module cache once (matches warm `--suite=chrome` wake measurement)
await loadLazyChrome();

const kit = createKit([HistoryPlugin, ...BasicRichTextPlugins]);

// Measure median warm wake latency across 5 fresh editors
const wakeSamples: number[] = [];
for (let i = 0; i < 5; i += 1) {
  const ed = createEditor(
    kit,
    createDocumentSession([
      { children: [{ text: 'Hello' }], type: 'paragraph' },
    ])
  );
  const delegator = createLazyChromeDelegator({
    editor: ed,
    load: loadLazyChrome,
  });
  const ms = await delegator.wake();
  assert.equal(delegator.isLoaded(), true);
  assert.equal(ed.kit.pluginsByKey.has('table'), true);
  assert.equal(ed.kit.pluginsByKey.has('markdown'), true);
  assert.equal(ed.kit.pluginsByKey.has('comments'), true);
  assert.equal(ed.kit.pluginsByKey.has('ai'), true);
  wakeSamples.push(ms);
  ed.destroy();
}
wakeSamples.sort((a, b) => a - b);
const medianWakeMs = wakeSamples[Math.floor(wakeSamples.length / 2)];
assert.ok(
  medianWakeMs < 10,
  `Warm lazy chrome wake exceeded 10ms budget: ${medianWakeMs}ms`
);

// End-to-end React <PlateView> + pointerdown lazy chrome attach + TablePlugin insert + undo/redo
const host = document.createElement('div');
document.body.appendChild(host);
const editor = createEditor(
  kit,
  createDocumentSession([{ children: [{ text: 'Intro' }], type: 'paragraph' }])
);
let mountedHandle: any = null;
const delegator = createLazyChromeDelegator({
  editor,
  load: loadLazyChrome,
});
const reactRoot = createReactRoot(host);
flushSync(() => {
  reactRoot.render(
    React.createElement(
      Plate,
      { editor },
      React.createElement(PlateView, {
        onMounted: (h) => {
          mountedHandle = h;
        },
      })
    )
  );
});
assert.ok(mountedHandle?.dom);
const detachHost = delegator.attachToHost(mountedHandle.dom);
await delegator.wake();

const { TablePlugin } = await import(resolve(base, 'features/table/index.ts'));
editor.use(TablePlugin).do.insertTable(1, 2, 2);
assert.equal(editor.read.children().length, 2);
assert.ok(mountedHandle.dom.querySelector('table'));
assert.equal(editor.getPort(HistoryReplayPort)?.undo(), true);
assert.equal(editor.read.children().length, 1);
assert.equal(mountedHandle.dom.querySelector('table'), null);
assert.equal(editor.getPort(HistoryReplayPort)?.redo(), true);
assert.ok(mountedHandle.dom.querySelector('table'));

detachHost();
reactRoot.unmount();
editor.destroy();
host.remove();

console.log(
  `[phase3] lazy-chrome warm wake median=${medianWakeMs}ms (< 10ms) + React PlateView table/undo E2E green`
);
