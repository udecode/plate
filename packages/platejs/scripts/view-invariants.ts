import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Window } from 'happy-dom';

import {
  type BlockTileSpecEntry,
  contributionFacet,
  createEditor,
  definePlugin,
  type Descendant,
  nodesSet,
  provide,
  textInsertAt,
} from '../src/core';
import { getRawSession } from '../src/core/commit-pipeline';
import { bidiLineBoundaryOffset } from '../src/dom/bidi';
import { mountEditor } from '../src/dom/mount';
import { createDOMSlot } from '../src/dom/render/dom-slot';
import { HeadingPlugin, ParagraphPlugin } from '../src/features/basic';
import { HistoryPlugin } from '../src/history';
import { createDomScheduler } from '../src/subpaths/virtualized/react/scheduler';
import { createCompiledTileTable } from './tile-table';

const args = process.argv.slice(2);
const isLight = args.includes('--light');
const skipBrowsers = isLight || args.includes('--no-browsers');
const browsersArg = args.find((a) => a.startsWith('--browsers='));
const browserNames = browsersArg
  ? browsersArg.slice('--browsers='.length).split(',').filter(Boolean)
  : ['chromium', 'firefox', 'webkit'];

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');

const p = (text: string, extra?: Record<string, unknown>): Descendant => ({
  children: [{ text }],
  type: 'p',
  ...extra,
});

function createHappyDomEnv() {
  const win = new Window({ url: 'http://localhost/' });
  const prevHtmlEl = globalThis.HTMLElement;
  const prevEl = globalThis.Element;
  const prevNode = globalThis.Node;
  (globalThis as Record<string, unknown>).HTMLElement = win.HTMLElement;
  (globalThis as Record<string, unknown>).Element = win.Element;
  (globalThis as Record<string, unknown>).Node = win.Node;
  const doc = win.document as unknown as Document;
  const host = doc.createElement('div');
  doc.body.appendChild(host);
  return {
    cleanup: () => {
      win.happyDOM?.close?.();
      (globalThis as Record<string, unknown>).HTMLElement = prevHtmlEl;
      (globalThis as Record<string, unknown>).Element = prevEl;
      (globalThis as Record<string, unknown>).Node = prevNode;
    },
    doc,
    host,
    win,
  };
}

let casesRun = 0;

function runUnit(name: string, fn: () => void) {
  casesRun += 1;
  try {
    fn();
  } catch (error) {
    throw new Error(
      `[view-invariants:${name}] ${error instanceof Error ? error.message : String(error)}`,
      { cause: error }
    );
  }
}

runUnit('compiled-tile-table-and-contribution-facet', () => {
  const { cleanup, doc } = createHappyDomEnv();
  try {
    const customSpec: BlockTileSpecEntry = {
      block: () => ({
        attrs: { 'data-tile-kind': 'callout' },
        className: 'tile-callout',
        plainTextEligible: true,
        tag: 'aside',
      }),
      type: 'callout',
    };
    const CalloutPlugin = definePlugin({
      build: () => [
        provide(contributionFacet, {
          id: 'view.block-spec',
          value: customSpec,
        }),
      ],
      key: 'callout',
    });
    const ed = createEditor({
      plugins: [ParagraphPlugin, HeadingPlugin, CalloutPlugin],
      initialValue: [p('hello')],
    });
    const table = createCompiledTileTable(
      doc,
      undefined,
      ed.state.plugins,
      ed.state.schema
    );

    const pTile = table.resolve({ type: 'p' });
    assert.equal(pTile.tag, 'p');
    assert.equal(pTile.plainTextEligible, true);
    assert.equal(pTile.proto.getAttribute('data-editor-node'), 'element');
    assert.equal(pTile.proto.getAttribute('data-node-type'), 'p');
    const cloned = pTile.clone(doc);
    assert.notEqual(cloned, pTile.proto);
    assert.equal(cloned.getAttribute('data-node-type'), 'p');
    assert.equal(
      pTile.patch(cloned, { type: 'p' }, { align: 'center', type: 'p' }),
      true
    );
    assert.equal(cloned.getAttribute('data-align'), 'center');

    const calloutTile = table.resolve({ type: 'callout' });
    assert.equal(calloutTile.tag, 'aside');
    assert.equal(calloutTile.proto.getAttribute('data-tile-kind'), 'callout');
    assert.equal(calloutTile.proto.getAttribute('data-node-type'), 'callout');

    assert.ok(table.resolvePlain({ children: [{ text: 'ok' }], type: 'p' }));
    assert.equal(
      table.resolvePlain({
        children: [{ text: 'ok' }],
        customProp: 1,
        type: 'p',
      }),
      null
    );
  } finally {
    cleanup();
  }
});

runUnit('dir-omission-and-rtl-root-override', () => {
  const { cleanup, doc, host } = createHappyDomEnv();
  try {
    const ed = createEditor({
      plugins: [ParagraphPlugin],
      initialValue: [p('Hello Latin'), p('שלום עולם'), p('مرحبا ١٢٣')],
    });
    const m = mountEditor(host, ed);
    assert.equal(m.getBlockElement(0)?.getAttribute('dir'), null);
    assert.equal(m.getBlockElement(1)?.getAttribute('dir'), 'rtl');
    assert.equal(m.getBlockElement(2)?.getAttribute('dir'), 'rtl');
    m.destroy();

    const rtlHost = doc.createElement('div');
    rtlHost.setAttribute('dir', 'rtl');
    doc.body.appendChild(rtlHost);
    const mRtl = mountEditor(rtlHost, ed);
    assert.equal(mRtl.getBlockElement(0)?.getAttribute('dir'), 'ltr');
    assert.equal(mRtl.getBlockElement(1)?.getAttribute('dir'), 'rtl');
    mRtl.destroy();
  } finally {
    cleanup();
  }
});

runUnit('deferred-keys-and-identity-safe-editing', () => {
  const { cleanup, doc, host } = createHappyDomEnv();
  try {
    const docs = Array.from({ length: 500 }, (_, i) => p(`Paragraph ${i}`));
    const ed = createEditor({
      plugins: [ParagraphPlugin, HistoryPlugin],
      initialValue: docs,
    });
    const m = mountEditor(host, ed);
    const session = getRawSession(ed);
    const keyMints = docs.filter((n) => session.hasNodeKey(n)).length;
    assert.equal(keyMints, 0, 'cold mount of plain blocks must mint 0 keys');
    assert.equal(m.getMountedCount(), 500);
    assert.equal(
      m.dom.querySelectorAll('[data-editor-node-key]').length,
      0,
      'cold mount must not stamp data-editor-node-key on deferred plain blocks'
    );

    const targetEl = m.getBlockElement(250);
    assert.ok(targetEl);
    const targetText = targetEl.firstChild;
    assert.ok(targetText && targetText.nodeType === 3);

    ed.tx((tx) => textInsertAt(tx, { offset: 9, path: [250, 0] }, ' edited'));
    assert.equal(
      m.getBlockElement(250),
      targetEl,
      '<p> identity must survive text edit'
    );
    assert.equal(
      m.getBlockElement(250)?.firstChild,
      targetText,
      'Text node identity must survive text edit on deferred-key paragraph'
    );
    assert.equal(targetText.nodeValue, 'Paragraph edited 250');

    const docObj = doc as unknown as Record<
      string,
      (...args: unknown[]) => unknown
    >;
    const origCreateEl = docObj.createElement.bind(doc);
    let createdElements = 0;
    docObj.createElement = (...createArgs: unknown[]) => {
      createdElements += 1;
      return origCreateEl(...createArgs);
    };
    try {
      ed.tx((tx) => nodesSet(tx, { align: 'center' }, { at: [250] }));
    } finally {
      docObj.createElement = origCreateEl;
    }
    assert.equal(
      createdElements,
      0,
      'in-place plain block prop update must allocate 0 throwaway shell elements'
    );
    assert.equal(
      m.getBlockElement(250),
      targetEl,
      '<p> identity must survive prop patch'
    );
    assert.equal(
      m.getBlockElement(250)?.firstChild,
      targetText,
      'Text node identity must survive prop patch'
    );
    assert.equal(targetEl.getAttribute('data-align'), 'center');

    m.destroy();
  } finally {
    cleanup();
  }
});

runUnit('dom-slot-chrome-isolation', () => {
  const { cleanup, doc } = createHappyDomEnv();
  try {
    const parent = doc.createElement('div');
    const after = doc.createElement('span');
    after.setAttribute('data-chrome', 'start');
    const before = doc.createElement('span');
    before.setAttribute('data-chrome', 'end');
    parent.append(after, before);

    const slot = createDOMSlot(parent, before, after);
    assert.equal(slot.getFirstChild(), null);

    const a = doc.createElement('p');
    const b = doc.createElement('p');
    slot.insertChild(a);
    slot.insertChild(b, a);
    assert.equal(slot.getFirstChild(), b);
    assert.deepEqual([...parent.children], [after, b, a, before]);

    const { removeChild: removeSlotChild } = slot;
    removeSlotChild(after);
    removeSlotChild(before);
    assert.equal(after.parentNode, parent);
    assert.equal(before.parentNode, parent);

    removeSlotChild(b);
    assert.equal(slot.getFirstChild(), a);
    assert.deepEqual([...parent.children], [after, a, before]);
  } finally {
    cleanup();
  }
});

runUnit('commit-phases-and-zero-sync-mount-layout', () => {
  const { cleanup, doc, host } = createHappyDomEnv();
  try {
    const { destroy, flushNow: flush, phases } = createDomScheduler(doc);
    assert.equal(phases.getPhase(), 'idle');
    const log: string[] = [];
    phases.write(() => {
      log.push(`w:${phases.getPhase()}`);
    });
    assert.equal(phases.getPhase(), 'idle');
    phases.measure({
      key: 'a',
      read: () => {
        log.push(`r1:${phases.getPhase()}`);
        return 1;
      },
      write: (v) => log.push(`mw1:${v}:${phases.getPhase()}`),
    });
    phases.measure({
      key: 'b',
      read: () => {
        log.push(`r2:${phases.getPhase()}`);
        return 2;
      },
      write: (v) => log.push(`mw2:${v}:${phases.getPhase()}`),
    });
    flush();
    assert.deepEqual(log, [
      'w:updating',
      'r1:measuring',
      'r2:measuring',
      'mw1:1:updating',
      'mw2:2:updating',
    ]);
    assert.equal(phases.getPhase(), 'idle');
    destroy();

    const sched = createDomScheduler(doc);
    sched.beginUpdate();
    assert.equal(sched.getState(), 'updating');
    sched.endUpdate();
    assert.equal(sched.getState(), 'idle');
    sched.destroy();

    let layoutReads = 0;
    const origRect = host.getBoundingClientRect.bind(host);
    host.getBoundingClientRect = () => {
      layoutReads += 1;
      return origRect();
    };
    const ed = createEditor({
      plugins: [ParagraphPlugin],
      initialValue: Array.from({ length: 100 }, (_, i) => p(`Block ${i}`)),
    });
    const m = mountEditor(host, ed);
    assert.equal(
      layoutReads,
      0,
      'mountEditor must perform 0 sync layout reads on host'
    );
    assert.equal(
      m.dom.children.length,
      100,
      'blocks must be direct children of editable for FragmentPort parity'
    );
    m.destroy();
  } finally {
    cleanup();
  }
});

runUnit('bidi-line-boundary-invariants', () => {
  assert.deepEqual(bidiLineBoundaryOffset('hello', true, false), {
    assoc: 1,
    offset: 0,
  });
  assert.deepEqual(bidiLineBoundaryOffset('hello', true, true), {
    assoc: -1,
    offset: 5,
  });
  assert.deepEqual(bidiLineBoundaryOffset('سلام ۱۲۳', false, false), {
    assoc: 1,
    offset: 0,
  });
  assert.deepEqual(bidiLineBoundaryOffset('سلام ۱۲۳', false, true), {
    assoc: 1,
    offset: 5,
  });
  assert.deepEqual(bidiLineBoundaryOffset('مرحبا ١٢٣', false, true), {
    assoc: 1,
    offset: 6,
  });
  assert.deepEqual(bidiLineBoundaryOffset('שלום 12.34', false, true), {
    assoc: 1,
    offset: 5,
  });
  assert.deepEqual(bidiLineBoundaryOffset('hello שלום', true, true), {
    assoc: 1,
    offset: 6,
  });
  assert.deepEqual(bidiLineBoundaryOffset('שלום hello', false, true), {
    assoc: 1,
    offset: 5,
  });
});

async function runBrowserSuite() {
  const { chromium, firefox, webkit } = await import('@playwright/test');
  const { resolveEsbuildStrict } = await import(
    path.join(REPO_ROOT, 'tooling/scripts/vnext-esbuild.mjs')
  );
  const esbuild = resolveEsbuildStrict(REPO_ROOT);

  const built = esbuild.buildSync({
    absWorkingDir: REPO_ROOT,
    bundle: true,
    conditions: ['browser', 'module', 'import', 'default'],
    format: 'iife',
    globalName: 'ViewTest',
    minify: false,
    platform: 'browser',
    stdin: {
      contents: `
        export { createEditor, nodesSet, textInsertAt } from './packages/platejs/src/core/index.ts';
        export { getRawSession } from './packages/platejs/src/core/commit-pipeline.ts';
        export { mountEditor } from './packages/platejs/src/dom/index.ts';
        export { ParagraphPlugin, HeadingPlugin } from './packages/platejs/src/features/basic/index.ts';
        export { HistoryPlugin } from './packages/platejs/src/history/index.ts';
      `,
      loader: 'ts',
      resolveDir: REPO_ROOT,
    },
    target: 'es2022',
    write: false,
  });
  const bundleCode = Buffer.from(built.outputFiles[0].contents).toString(
    'utf-8'
  );

  const engines = { chromium, firefox, webkit } as const;

  for (const name of browserNames) {
    const launcher = engines[name as keyof typeof engines];
    assert.ok(launcher, `Unknown browser: ${name}`);
    casesRun += 1;
    const browser = await launcher.launch({ headless: true });
    try {
      const page = await browser.newPage();
      const pageErrors: string[] = [];
      page.on('pageerror', (e) => pageErrors.push(String(e)));
      await page.setContent(
        '<!doctype html><html><body><div id="host" style="width:600px;height:400px;overflow:auto"></div></body></html>'
      );
      await page.addScriptTag({ content: bundleCode });

      const init = await page.evaluate(() => {
        const vt = (
          globalThis as unknown as {
            ViewTest: {
              HeadingPlugin: unknown;
              HistoryPlugin: unknown;
              ParagraphPlugin: unknown;
              createEditor: typeof createEditor;
              getRawSession: typeof getRawSession;
              mountEditor: typeof mountEditor;
              nodesSet: typeof nodesSet;
            };
          }
        ).ViewTest;
        const docs = Array.from({ length: 1000 }, (_, i) => ({
          children: [{ text: `Paragraph ${i} content` }],
          type: i % 10 === 0 ? 'heading' : 'p',
          ...(i % 10 === 0 ? { level: 2 } : {}),
        }));
        const ed = vt.createEditor({
          initialValue: docs,
          plugins: [
            vt.ParagraphPlugin,
            vt.HeadingPlugin,
            vt.HistoryPlugin,
          ] as never,
        });
        const host = document.getElementById('host');
        if (!host) throw new Error('missing host');
        const m = vt.mountEditor(host, ed);
        const session = vt.getRawSession(ed);
        const minted = docs.filter((n) => session.hasNodeKey(n)).length;
        const targetIdx = 5;
        const el = m.getBlockElement(targetIdx);
        if (!el) throw new Error('missing block');
        const tn = el.firstChild as Text;
        const keyedOnMount = m.dom.querySelectorAll(
          '[data-editor-node-key]'
        ).length;
        const ltrDirsOnMount = m.dom.querySelectorAll('[dir="ltr"]').length;

        const docObj = document as unknown as Record<
          string,
          (...createArgs: unknown[]) => unknown
        >;
        const origCreate = docObj.createElement.bind(document);
        let shellCount = 0;
        docObj.createElement = (...createArgs: unknown[]) => {
          shellCount += 1;
          return origCreate(...createArgs);
        };
        try {
          ed.tx((tx) =>
            vt.nodesSet(tx, { align: 'right' }, { at: [targetIdx] })
          );
        } finally {
          docObj.createElement = origCreate;
        }
        const sameElAfterAlign = m.getBlockElement(targetIdx) === el;
        const sameTnAfterAlign =
          m.getBlockElement(targetIdx)?.firstChild === tn;

        m.dom.focus();
        const sel = window.getSelection();
        if (!sel) throw new Error('missing selection');
        sel.collapse(tn, 9);

        (globalThis as Record<string, unknown>).__viewState = {
          ed,
          el,
          m,
          targetIdx,
          tn,
        };
        return {
          blockCount: m.dom.children.length,
          keyedOnMount,
          ltrDirsOnMount,
          minted,
          sameElAfterAlign,
          sameTnAfterAlign,
          shellCount,
        };
      });

      assert.equal(
        init.blockCount,
        1000,
        `${name}: expected 1000 mounted direct blocks`
      );
      assert.equal(init.minted, 0, `${name}: cold mount must mint 0 keys`);
      assert.equal(
        init.keyedOnMount,
        0,
        `${name}: 0 keyed attrs on cold mount`
      );
      assert.equal(
        init.ltrDirsOnMount,
        0,
        `${name}: 0 dir="ltr" attrs under LTR root`
      );
      assert.equal(
        init.shellCount,
        0,
        `${name}: 0 throwaway shells on in-place prop patch`
      );
      assert.equal(
        init.sameElAfterAlign,
        true,
        `${name}: <p> identity lost on align patch`
      );
      assert.equal(
        init.sameTnAfterAlign,
        true,
        `${name}: Text identity lost on align patch`
      );

      await page.keyboard.type('XYZ');
      const afterType = await page.evaluate(() => {
        const s = (globalThis as Record<string, unknown>).__viewState as {
          el: HTMLElement;
          m: ReturnType<typeof mountEditor>;
          targetIdx: number;
          tn: Text;
        };
        const sel = window.getSelection();
        const curEl = s.m.getBlockElement(s.targetIdx);
        return {
          anchorOffset: sel?.anchorOffset ?? -1,
          anchorSameText: sel?.anchorNode === s.tn,
          sameEl: curEl === s.el,
          sameTn: curEl?.firstChild === s.tn,
          text: curEl?.textContent,
        };
      });
      assert.equal(
        afterType.text,
        'ParagraphXYZ 5 content',
        `${name}: typed text mismatch`
      );
      assert.equal(
        afterType.sameEl,
        true,
        `${name}: <p> element identity lost on typing!`
      );
      assert.equal(
        afterType.sameTn,
        true,
        `${name}: Text node identity lost on typing!`
      );
      assert.equal(
        afterType.anchorSameText,
        true,
        `${name}: caret left original Text node!`
      );
      assert.equal(
        afterType.anchorOffset,
        12,
        `${name}: caret offset mismatch after typing`
      );

      await page.keyboard.press('Enter');
      const afterSplit = await page.evaluate(() => {
        const s = (globalThis as Record<string, unknown>).__viewState as {
          m: ReturnType<typeof mountEditor>;
          targetIdx: number;
        };
        return {
          b0: s.m.getBlockElement(s.targetIdx)?.textContent,
          b1: s.m.getBlockElement(s.targetIdx + 1)?.textContent,
          count: s.m.dom.children.length,
        };
      });
      assert.equal(afterSplit.count, 1001, `${name}: split block count`);
      assert.equal(afterSplit.b0, 'ParagraphXYZ', `${name}: split first half`);
      assert.equal(afterSplit.b1, ' 5 content', `${name}: split second half`);

      await page.keyboard.press('Backspace');
      const afterMerge = await page.evaluate(() => {
        const s = (globalThis as Record<string, unknown>).__viewState as {
          m: ReturnType<typeof mountEditor>;
          targetIdx: number;
        };
        return {
          b0: s.m.getBlockElement(s.targetIdx)?.textContent,
          count: s.m.dom.children.length,
        };
      });
      assert.equal(afterMerge.count, 1000, `${name}: merge block count`);
      assert.equal(
        afterMerge.b0,
        'ParagraphXYZ 5 content',
        `${name}: merged text`
      );

      await page.keyboard.down('Shift');
      await page.keyboard.press('ArrowLeft');
      await page.keyboard.press('ArrowLeft');
      await page.keyboard.press('ArrowLeft');
      await page.keyboard.up('Shift');
      await page.keyboard.press('Backspace');
      const afterDelete = await page.evaluate(() => {
        const s = (globalThis as Record<string, unknown>).__viewState as {
          m: ReturnType<typeof mountEditor>;
          targetIdx: number;
        };
        return s.m.getBlockElement(s.targetIdx)?.textContent;
      });
      assert.equal(
        afterDelete,
        'Paragraph 5 content',
        `${name}: range delete text`
      );

      const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
      await page.keyboard.press(`${mod}+z`);
      const afterUndo = await page.evaluate(() => {
        const s = (globalThis as Record<string, unknown>).__viewState as {
          m: ReturnType<typeof mountEditor>;
          targetIdx: number;
        };
        return s.m.getBlockElement(s.targetIdx)?.textContent;
      });
      assert.equal(
        afterUndo,
        'ParagraphXYZ 5 content',
        `${name}: undo restore text`
      );
      assert.deepEqual(
        pageErrors,
        [],
        `${name}: unexpected browser page errors`
      );
    } finally {
      await browser.close();
    }
  }
}

if (!skipBrowsers) {
  await runBrowserSuite();
}

console.log(
  `view-invariants: ok (${casesRun} cases, mode=${skipBrowsers ? 'light' : `full:${browserNames.join(',')}`})`
);
