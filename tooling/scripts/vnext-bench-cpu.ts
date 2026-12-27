import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { nodesSplit, textInsertAt } from 'platejs';

GlobalRegistrator.register();

const CWD = process.cwd();
const isFinal =
  !existsSync(resolve(CWD, 'packages/plitejs/package.json')) &&
  !existsSync(resolve(CWD, 'packages/platejs/src/vnext/core/index.ts'));
const vnextBase = isFinal
  ? resolve(CWD, 'packages/platejs/src')
  : resolve(CWD, 'packages/platejs/src/vnext');

const { createDocumentSession, createEditor, setWorkCounterHook } =
  await import(resolve(vnextBase, 'core/index.ts'));
const { HistoryPlugin } = await import(resolve(vnextBase, 'history/index.ts'));
const { mountEditor } = await import(resolve(vnextBase, 'dom/index.ts'));

const makeBlocks = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    children: [{ text: `Paragraph block ${i} with sample editing content.` }],
    type: 'paragraph',
  }));

function measureMedian(fn: () => void, runs = 5): number {
  fn();
  const times: number[] = [];
  for (let i = 0; i < runs; i += 1) {
    const t0 = performance.now();
    fn();
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  return Number(times[Math.floor(times.length / 2)].toFixed(3));
}

const plugins = [HistoryPlugin];

// 1. Mount 500 blocks (linear)
const mount500Ms = measureMedian(() => {
  const host = document.createElement('div');
  const ed = createEditor({ initialValue: makeBlocks(500), plugins });
  const m = mountEditor(host, ed);
  m.destroy();
  ed.destroy();
});

// 2. Virtualized mount 2500 blocks
const mount2500VirtMs = measureMedian(() => {
  const host = document.createElement('div');
  const ed = createEditor({ initialValue: makeBlocks(2500), plugins });
  const m = mountEditor(host, ed, { virtualize: true });
  m.destroy();
  ed.destroy();
});

// 3. Surgical typing 200 chars in pre-mounted 500-block doc + deterministic work count
let typeWorkCommits = 0;
let typeTextNodePreserved = true;
const type200Ms = measureMedian(() => {
  const host = document.createElement('div');
  const ed = createEditor({ initialValue: makeBlocks(500), plugins });
  const m = mountEditor(host, ed);
  const blockEl = m.getBlockElement(250);
  const textNodeBefore = blockEl?.firstChild ?? null;
  typeWorkCommits = 0;
  const unhook = setWorkCounterHook((counter, delta = 1) => {
    if (counter === 'commit.publish') typeWorkCommits += delta;
  });
  const t0 = performance.now();
  for (let i = 0; i < 200; i += 1) {
    ed.tx((tx) => textInsertAt(tx, { offset: 10 + i, path: [250, 0] }, 'a'), {
      merge: true,
    });
  }
  const elapsed = performance.now() - t0;
  unhook();
  if (textNodeBefore && blockEl?.firstChild !== textNodeBefore) {
    typeTextNodePreserved = false;
  }
  m.destroy();
  ed.destroy();
  void elapsed;
});

// Measure isolated 200-keystroke loop cleanly (excluding mount setup)
const isolatedType200Ms = (() => {
  const host = document.createElement('div');
  const ed = createEditor({ initialValue: makeBlocks(500), plugins });
  const m = mountEditor(host, ed);
  let cursor = 10;
  const median = measureMedian(() => {
    for (let i = 0; i < 200; i += 1) {
      ed.tx((tx) => textInsertAt(tx, { offset: cursor, path: [250, 0] }, 'a'), {
        merge: true,
      });
      cursor += 1;
    }
  });
  m.destroy();
  ed.destroy();
  return median;
})();

// 4. Split + Join 100 cycles
const splitJoin100Ms = measureMedian(() => {
  const ed = createEditor({ initialValue: makeBlocks(50), plugins });
  for (let i = 0; i < 100; i += 1) {
    ed.tx((tx) => nodesSplit(tx, { at: [10, 0], position: 8 }));
    ed.tx((tx) => tx.joinNodes([11]));
  }
  ed.destroy();
});

// 5. doc-switch-2500 (instant DocumentSession swap between two 2500-block sessions)
const docSwitch2500Ms = (() => {
  const host = document.createElement('div');
  const s1 = createDocumentSession(makeBlocks(2500));
  const s2 = createDocumentSession(makeBlocks(2500));
  const ed = createEditor({ plugins });
  ed.swapSession(s1);
  const m = mountEditor(host, ed, { virtualize: true });
  const median = measureMedian(() => {
    ed.swapSession(s2);
    m.flush();
    ed.swapSession(s1);
    m.flush();
  });
  m.destroy();
  ed.destroy();
  s2.destroy();
  return median;
})();

// 6. multi-300 (instantiate + destroy 300 lightweight editors sharing 1 plugin list)
const multi300Ms = measureMedian(() => {
  const editors = [];
  for (let i = 0; i < 300; i += 1) {
    editors.push(
      createEditor({
        initialValue: [
          { children: [{ text: `Cell ${i}` }], type: 'paragraph' },
        ],
        plugins,
      })
    );
  }
  for (const e of editors) e.destroy();
});

console.log(
  JSON.stringify({
    docSwitch2500Ms,
    mount2500VirtMs,
    mount500Ms,
    multi300Ms,
    splitJoin100Ms,
    type200Ms: isolatedType200Ms,
    type200WithMountMs: type200Ms,
    typeTextNodePreserved,
    typeWorkCommits,
  })
);
