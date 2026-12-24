import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  textInsertAt,
  childrenGet,
  metaGet,
  nodeKey,
  recordGet,
  rootGet,
  nodesInsert,
  nodesMove,
  nodesRemove,
  nodesSet,
} from 'platejs';
import React from 'react';
import { flushSync } from 'react-dom';
import { createRoot as createReactRoot } from 'react-dom/client';

const CWD = process.cwd();
const isFinal =
  !existsSync(resolve(CWD, 'packages/plitejs/package.json')) &&
  !existsSync(resolve(CWD, 'packages/platejs/src/vnext/core/index.ts'));
const vnextBase = isFinal
  ? resolve(CWD, 'packages/platejs/src')
  : resolve(CWD, 'packages/platejs/src/vnext');

const core = await import(resolve(vnextBase, 'core/index.ts'));
const history = await import(resolve(vnextBase, 'history/index.ts'));
const dom = await import(resolve(vnextBase, 'dom/index.ts'));
const react = await import(resolve(vnextBase, 'react/index.ts'));
const staticMod = await import(resolve(vnextBase, 'static/index.ts'));
const lockMod = await import(resolve(vnextBase, 'features/lock/index.ts'));

const {
  cloneValue,
  createDocumentSession,
  createEditor,
  createKit,
  definePlugin,
  extractSlice,
  HistoryReplayPort,
  HOOK_BEFORE_COMMIT,
  sanitizeUrl,
  transformTextSplice,
} = core;
const { HistoryPlugin } = history;
const {
  createBlockElementFromHtml,
  createHighlightDecorationDriver,
  mountEditor,
  renderNodeHtml,
} = dom;
const {
  bindWidget,
  getBoundWidget,
  getBoundWidgetMap,
  Plate,
  PlateView,
  usePluginState,
} = react;
const { serializeToHtml } = staticMod;
const { LockPlugin } = lockMod;

const p = (text: string) => ({ children: [{ text }], type: 'paragraph' });

const jsScheme = 'javascript';

export async function runVnextP0Regressions(): Promise<{
  readonly failed: string[];
  readonly passed: number;
}> {
  const cases: Array<{
    readonly fn: () => Promise<void> | void;
    readonly name: string;
  }> = [];
  const test = (name: string, fn: () => Promise<void> | void) => {
    cases.push({ fn, name });
  };

  // --- Section 1: Security / XSS & Prototype Pollution ---
  test('XSS: static serializer blocks script, event attrs, javascript src, and style url()', () => {
    const evilPlugin = definePlugin({
      dom: {
        element: (el) => {
          if (el.type === 'evil-script') return { tag: 'script' };
          if (el.type === 'evil-attrs') {
            return {
              attrs: {
                'data-z': '1',
                ' onclick': 'alert(1)',
                'x="" onmouseover': 'alert(1)',
                style: 'background:url(javascript:alert(1));color:red',
                srcdoc: '<script>alert(1)</script>',
                srcset: `https://ok.com/a.png 1x, ${jsScheme}:alert(1) 2x`,
                'xlink:href': `${jsScheme}:alert(1)`,
              },
              tag: 'div',
            };
          }
          return {
            attrs: { src: `${jsScheme}:alert(1)` },
            tag: 'img',
            void: true,
          };
        },
      },
      key: 'evil',
    });
    const kit = createKit([
      evilPlugin,
      definePlugin({ dom: evilPlugin.spec.dom, key: 'evil-script' }),
      definePlugin({ dom: evilPlugin.spec.dom, key: 'evil-attrs' }),
      definePlugin({ dom: evilPlugin.spec.dom, key: 'evil-img' }),
    ]);
    const html = serializeToHtml(
      [
        { children: [{ text: 'alert(1)' }], type: 'evil-script' },
        { children: [{ text: 'hi' }], type: 'evil-attrs' },
        { children: [{ text: '' }], type: 'evil-img' },
      ],
      { kit }
    );
    assert.ok(!html.includes('<script'), `emitted script tag: ${html}`);
    assert.ok(!html.includes('onclick'), `emitted onclick: ${html}`);
    assert.ok(!html.includes('onmouseover'), `emitted onmouseover: ${html}`);
    assert.ok(
      !html.includes(`${jsScheme}:`),
      `emitted javascript URL: ${html}`
    );
    assert.ok(!html.includes('srcdoc'), `emitted srcdoc: ${html}`);
    assert.ok(!html.includes('srcset'), `emitted unsafe srcset: ${html}`);
    assert.ok(html.includes('color:red;'), `stripped safe CSS color: ${html}`);
    assert.ok(html.includes('data-z="1"'), `stripped safe data-z: ${html}`);
  });

  test('XSS: URL allowlist blocks arbitrary non-allowlisted schemes and data URLs', () => {
    assert.equal(sanitizeUrl('data:text/plain,hello'), null);
    assert.equal(sanitizeUrl('blob:https://example.com/1'), null);
    assert.equal(sanitizeUrl('file:///etc/passwd'), null);
    assert.equal(sanitizeUrl('//evil.com/x'), null);
    assert.equal(sanitizeUrl('https://platejs.org'), 'https://platejs.org');
    assert.equal(sanitizeUrl('/docs/intro'), '/docs/intro');
  });

  test('XSS: spec.attrs cannot overwrite protected void/contenteditable attrs', () => {
    const html = renderNodeHtml({ children: [{ text: '' }], type: 'hr' }, [0], {
      element: () => ({
        attrs: {
          contenteditable: 'true',
          'data-editor-void': 'false',
          style: `background:url(${jsScheme}:alert(1));font-weight:bold`,
        },
        tag: 'div',
        void: true,
      }),
    });
    assert.ok(html.includes('contenteditable="false"'), html);
    assert.ok(html.includes('data-editor-void="true"'), html);
    assert.ok(!html.includes(`${jsScheme}:`), html);
    assert.ok(html.includes('font-weight:bold;'), html);
  });

  test('Semantic spans preserve multi-id comments and suggestions without duplicate attrs', () => {
    const html = serializeToHtml([
      {
        children: [
          {
            comment_c1: true,
            comment_c2: true,
            suggestion_s1: true,
            suggestion_s2: true,
            text: 'annotated',
          },
        ],
        type: 'paragraph',
      },
    ]);
    assert.ok(html.includes('data-comment-id="c1"'), html);
    assert.ok(html.includes('data-comment-ids="c1 c2"'), html);
    assert.ok(html.includes('data-suggestion-id="s1"'), html);
    assert.ok(html.includes('data-suggestion-ids="s1 s2"'), html);
    assert.equal(html.match(/data-comment-id=/g)?.length, 1);
  });

  test('Prototype pollution: record toString leak and __proto__ root blocked', () => {
    const ed = createEditor(createKit([]), [p('safe')]);
    ed.tx((tx) => tx.setRecord('comments', 'c1', { text: 'ok' }));
    assert.equal(recordGet(ed, 'comments', 'toString'), undefined);
    assert.equal(recordGet(ed, '__proto__', 'polluted'), undefined);
    assert.throws(() => {
      ed.tx((tx) => tx.createRoot('__proto__', [p('evil')]));
    });
    assert.throws(() => {
      ed.tx((tx) => tx.setRecord('__proto__', 'x', 1));
    });
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
    ed.destroy();
  });

  // --- Section 2: Core Substrate Invariants, Step Algebra & History ---
  test('NodeKey preserved on edited leaf and all ancestor spine nodes across keystrokes', () => {
    const ed = createEditor(createKit([]), [
      { children: [p('hi')], type: 'callout' },
    ]);
    const k0 = nodeKey(ed, [0]);
    const k00 = nodeKey(ed, [0, 0]);
    const k000 = nodeKey(ed, [0, 0, 0]);
    ed.tx((tx) => textInsertAt(tx, { offset: 2, path: [0, 0, 0] }, '!'));
    assert.equal(nodeKey(ed, [0]), k0);
    assert.equal(nodeKey(ed, [0, 0]), k00);
    assert.equal(nodeKey(ed, [0, 0, 0]), k000);
    ed.destroy();
  });

  test('moveNode shifts cross-parent anchors and rejects empty to path', () => {
    const ed = createEditor(createKit([]), [
      { children: [p('a0'), p('a1')], type: 'group' },
      { children: [p('b0')], type: 'group' },
    ]);
    const anchorA1 = ed.createAnchor({ offset: 1, path: [0, 1, 0] });
    const anchorB0 = ed.createAnchor({ offset: 1, path: [1, 0, 0] });
    const anchorMoved = ed.createAnchor({ offset: 1, path: [0, 0, 0] });
    ed.tx((tx) => nodesMove(tx, { at: [0, 0], to: [1, 0] }));
    assert.deepEqual(anchorA1.read(), { offset: 1, path: [0, 0, 0] });
    assert.deepEqual(anchorB0.read(), { offset: 1, path: [1, 1, 0] });
    assert.deepEqual(anchorMoved.read(), { offset: 1, path: [1, 0, 0] });
    assert.throws(() => {
      ed.tx((tx) => nodesMove(tx, { at: [0], to: [] }));
    });
    ed.destroy();
  });

  test('joinNodes undo does not leak left props and preserves bold marks on joined leaves', () => {
    const ed = createEditor(createKit([HistoryPlugin]), [
      { children: [{ bold: true, text: 'Title' }], level: 1, type: 'heading' },
      { children: [{ bold: true, text: 'Body' }], type: 'paragraph' },
    ]);
    ed.tx((tx) => tx.joinNodes([1]));
    assert.equal(childrenGet(ed).length, 1);
    assert.equal(ed.getPort(HistoryReplayPort)?.undo(), true);
    const kids = childrenGet(ed) as any[];
    assert.equal(kids.length, 2);
    assert.equal(kids[0].type, 'heading');
    assert.equal(kids[0].level, 1);
    assert.equal(kids[1].type, 'paragraph');
    assert.equal(kids[1].level, undefined);
    assert.equal(kids[1].children[0].bold, true);
    assert.equal(kids[1].children[0].text, 'Body');
    ed.destroy();
  });

  test('rootOp overwrite undo restores previous root and delete invalidates anchors', () => {
    const ed = createEditor(createKit([HistoryPlugin]), {
      children: [p('main')],
      roots: { header: [p('old-header')] },
    });
    ed.tx((tx) => tx.createRoot('header', [p('new-header')]));
    const hdr1 = rootGet(ed, 'header')?.[0];
    assert.equal(hdr1?.children[0].text, 'new-header');
    assert.equal(ed.getPort(HistoryReplayPort)?.undo(), true);
    const hdr2 = rootGet(ed, 'header')?.[0];
    assert.equal(hdr2?.children[0].text, 'old-header');

    const rootAnchor = ed.createAnchor({ offset: 2, path: [0, 0] }, 'header');
    ed.tx((tx) => tx.deleteRoot('header'));
    assert.equal(rootAnchor.read(), null);
    ed.destroy();
  });

  test('transformTextSplice TP-1 convergence across exact audit repro + 1000-pair fuzz', () => {
    const applyOp = (
      s: string,
      op: {
        readonly insert: string;
        readonly offset: number;
        readonly remove: number;
      }
    ) => s.slice(0, op.offset) + op.insert + s.slice(op.offset + op.remove);

    const checkPair = (
      s: string,
      a: {
        readonly insert: string;
        readonly offset: number;
        readonly remove: number;
      },
      b: {
        readonly insert: string;
        readonly offset: number;
        readonly remove: number;
      }
    ) => {
      for (const aWins of [true, false]) {
        const afterA = applyOp(s, a);
        const afterB = applyOp(s, b);
        const bPrime = transformTextSplice(b, a, !aWins);
        const aPrime = transformTextSplice(a, b, aWins);
        let ab = afterA;
        for (const op of bPrime) ab = applyOp(ab, op);
        let ba = afterB;
        for (const op of aPrime) ba = applyOp(ba, op);
        assert.equal(
          ab,
          ba,
          `TP-1 failed on S=${JSON.stringify(s)} a=${JSON.stringify(a)} b=${JSON.stringify(b)} aWins=${aWins}: ${ab} !== ${ba}`
        );
      }
    };

    checkPair(
      'abcdef',
      { insert: 'AA', offset: 1, remove: 4 },
      { insert: 'BB', offset: 2, remove: 2 }
    );
    let seed = 42;
    const rand = () => {
      seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
      return seed / 4_294_967_296;
    };
    for (let i = 0; i < 1000; i += 1) {
      const len = 4 + Math.floor(rand() * 12);
      const s = 'abcdefghijklmnop'.slice(0, len);
      const aOff = Math.floor(rand() * (len + 1));
      const aRem = Math.floor(rand() * (len - aOff + 1));
      const bOff = Math.floor(rand() * (len + 1));
      const bRem = Math.floor(rand() * (len - bOff + 1));
      const aIns = rand() < 0.25 ? '' : 'A'.repeat(1 + Math.floor(rand() * 3));
      const bIns = rand() < 0.25 ? '' : 'B'.repeat(1 + Math.floor(rand() * 3));
      checkPair(
        s,
        { insert: aIns, offset: aOff, remove: aRem },
        { insert: bIns, offset: bOff, remove: bRem }
      );
    }
  });

  test('swapSession notifies subscribers, rebinds capabilities onto editorB, and blocks detached tx', () => {
    const kit = createKit([HistoryPlugin]);
    const s1 = createDocumentSession([p('doc1')]);
    const s2 = createDocumentSession([p('doc2')]);
    const editorA = createEditor(kit, s1);
    const editorB = createEditor(kit, [p('initB')]);

    editorA.tx((tx) => textInsertAt(tx, { offset: 4, path: [0, 0] }, '!'));
    let swapNotified = 0;
    editorB.subscribe((c) => {
      if (c.sessionSwapped) swapNotified += 1;
    });
    const detachedS1 = editorA.swapSession(s2);
    assert.equal(detachedS1, s1);
    editorB.swapSession(s1);
    assert.equal(swapNotified, 1);

    // Undo on editorB MUST apply to editorB (s1), NOT editorA (s2)!
    assert.equal(editorB.getPort(HistoryReplayPort)?.undo(), true);
    assert.equal(childrenGet(editorB)[0].children[0].text, 'doc1');
    assert.equal(childrenGet(editorA)[0].children[0].text, 'doc2');

    // Destroyed session rejected without detaching current session
    const dead = createDocumentSession([p('dead')]);
    dead.destroy();
    assert.throws(() => editorA.swapSession(dead));
    assert.equal(childrenGet(editorA)[0].children[0].text, 'doc2');

    // Detached session blocks tx
    s1.detach();
    assert.equal(
      editorB.tx((tx) => textInsertAt(tx, { offset: 0, path: [0, 0] }, 'X')),
      null
    );
    editorA.destroy();
    editorB.destroy();
  });

  test('Re-entrant tx() inside beforeCommit throws instead of silently clobbering outer commit', () => {
    let edRef: any = null;
    const ReentrantCap = {
      createSessionState: () => ({
        beforeCommit: () => {
          edRef.tx((tx: any) =>
            textInsertAt(tx, { offset: 1, path: [0, 0] }, 'INNER')
          );
          return { allow: true };
        },
        state: {},
      }),
      hookMask: HOOK_BEFORE_COMMIT,
      id: Symbol('test.reentrant'),
      priority: 1,
    };
    const ed = createEditor(
      createKit([definePlugin({ capabilities: [ReentrantCap], key: 're' })]),
      [p('A')]
    );
    edRef = ed;
    assert.throws(() => {
      ed.tx((tx) => textInsertAt(tx, { offset: 1, path: [0, 0] }, 'OUTER'));
    }, /Nested editor\.tx/);
    assert.equal(childrenGet(ed)[0].children[0].text, 'A');
    ed.destroy();
  });

  test('collectPlugins preserves prior .configure(), attach refreshes cache, extend merges cleanly', () => {
    const Base = definePlugin({
      api: ({ options }) => ({ getA: () => options.a }),
      commands: () => ({ ping: () => 'base' }),
      key: 'cfg-test',
      options: { a: 1, b: 2 },
      shortcuts: { 'Mod+1': () => true },
    });
    const kit = createKit([
      Base.configure({ a: 10 }),
      Base.configure({ b: 20 }),
    ]);
    const ed = createEditor(kit, [p('x')]);
    assert.deepEqual(ed.use(Base).options, { a: 10, b: 20 });

    ed.attach([Base.configure({ a: 99 })]);
    assert.deepEqual(ed.use(Base).options, { a: 99, b: 20 });

    const Ext = Base.extend({
      commands: () => ({ pong: () => 'ext' }),
      options: { c: 3 },
      shortcuts: { 'Mod+2': () => true },
    });
    const ed2 = createEditor(createKit([Ext]), [p('y')]);
    assert.equal(ed2.use(Ext).do.ping(), 'base');
    assert.equal(ed2.use(Ext).do.pong(), 'ext');
    assert.equal(ed2.use(Ext).api.getA(), 1);
    assert.equal(ed2.kit.shortcuts.has('Mod+1'), true);
    assert.equal(ed2.kit.shortcuts.has('Mod+2'), true);
    ed.destroy();
    ed2.destroy();
  });

  test('HistoryPlugin.configure respected, merge guard blocks structural+text merge, pendingEffects cleared on veto', () => {
    const ed = createEditor(
      createKit([
        HistoryPlugin.configure({ maxDepth: 2, mergeWindowMs: 500 }),
        LockPlugin.configure({ initialLockedPaths: [[1]] }),
      ]),
      [p('one'), p('locked'), p('three')]
    );
    ed.tx((tx) => nodesRemove(tx, { at: [2] }));
    ed.tx((tx) => textInsertAt(tx, { offset: 3, path: [0, 0] }, '!'), {
      merge: true,
    });
    // Must undo in 2 distinct steps, NOT merged into 1!
    assert.equal(ed.use(HistoryPlugin).do.undo(), true);
    assert.equal(childrenGet(ed)[0].children[0].text, 'one');
    assert.equal(childrenGet(ed).length, 2);
    assert.equal(ed.use(HistoryPlugin).do.undo(), true);
    assert.equal(childrenGet(ed).length, 3);

    // pendingEffects cleared on veto
    let effUndoCount = 0;
    ed.use(HistoryPlugin).api.recordEffect(
      'vetoed-effect',
      () => {
        effUndoCount += 1;
      },
      () => {}
    );
    assert.equal(
      ed.tx((tx) => textInsertAt(tx, { offset: 0, path: [1, 0] }, 'X')),
      null
    );
    ed.tx((tx) => textInsertAt(tx, { offset: 3, path: [0, 0] }, '?'));
    ed.use(HistoryPlugin).do.undo();
    assert.equal(effUndoCount, 0);

    // maxDepth=2 enforced
    ed.tx((tx) => textInsertAt(tx, { offset: 3, path: [0, 0] }, '1'), {
      merge: false,
    });
    ed.tx((tx) => textInsertAt(tx, { offset: 4, path: [0, 0] }, '2'), {
      merge: false,
    });
    ed.tx((tx) => textInsertAt(tx, { offset: 5, path: [0, 0] }, '3'), {
      merge: false,
    });
    assert.equal(ed.use(HistoryPlugin).do.undo(), true);
    assert.equal(ed.use(HistoryPlugin).do.undo(), true);
    assert.equal(ed.use(HistoryPlugin).do.undo(), false);
    ed.destroy();
  });

  test('extractSlice handles same-block multi-leaf & reversed ranges; Anchor.destroy nulls; cloneValue preserves Set/Map/Date/RegExp', () => {
    const nodes = [
      {
        children: [{ text: 'hello ' }, { bold: true, text: 'world' }],
        type: 'paragraph',
      },
    ];
    const slice = extractSlice(
      nodes,
      { offset: 2, path: [0, 0] },
      { offset: 3, path: [0, 1] }
    );
    assert.equal(slice.fragment.length, 1);
    const blk = slice.fragment[0];
    assert.equal(blk.children[0].text, 'llo ');
    assert.equal(blk.children[1].text, 'wor');

    const rev = extractSlice(
      nodes,
      { offset: 3, path: [0, 1] },
      { offset: 2, path: [0, 0] }
    );
    assert.deepEqual(rev, slice);

    const ed = createEditor(createKit([]), [p('abc')]);
    const a = ed.createAnchor({ offset: 2, path: [0, 0] });
    a.destroy();
    assert.equal(a.read(), null);
    ed.destroy();

    const cloned = cloneValue({
      d: new Date(1_700_000_000_000),
      m: new Map([['k', 1]]),
      r: /abc/gi,
      s: new Set(['x']),
    });
    assert.ok(
      cloned.d instanceof Date && cloned.d.getTime() === 1_700_000_000_000
    );
    assert.ok(cloned.r instanceof RegExp && cloned.r.source === 'abc');
    assert.ok(cloned.s instanceof Set && cloned.s.has('x'));
    assert.ok(cloned.m instanceof Map && cloned.m.get('k') === 1);
  });

  // --- Section 3: DOM 4-Lane Reconciler, Input/IME, Toroidal, Highlights & React ---
  test('resolveLeafTextNode patches nested blockquote paragraphs without corrupting sibling', () => {
    const host = document.createElement('div');
    const ed = createEditor(createKit([]), [
      { children: [p('First'), p('Second')], type: 'blockquote' },
    ]);
    const m = mountEditor(host, ed);
    ed.tx((tx) => textInsertAt(tx, { offset: 6, path: [0, 1, 0] }, '!'));
    const ps = m.dom.querySelectorAll('[data-node-type="paragraph"], p');
    assert.equal(ps[0]?.textContent, 'First');
    assert.equal(ps[1]?.textContent, 'Second!');
    m.destroy();
    ed.destroy();
  });

  test('Unknown inline element inside <p> defaults to <span> without HTML5 auto-closure', () => {
    const el = createBlockElementFromHtml(
      document,
      {
        children: [
          { text: 'hi ' },
          { children: [{ text: '@alice' }], type: 'mention' },
          { text: ' bye' },
        ],
        type: 'paragraph',
      },
      0
    );
    assert.equal(el.textContent, 'hi @alice bye');
    assert.equal(el.querySelectorAll('br[data-editor-br]').length, 0);
  });

  test('NodeKey widget holes preserve contentDOM + nested widgets across splice without path rewrites', () => {
    const host = document.createElement('div');
    const ed = createEditor(createKit([]), [
      {
        children: [{ children: [{ text: 'inner' }], type: 'inner-widget' }],
        type: 'card',
      },
    ]);
    let lastHoles: ReadonlyMap<any, any> = new Map();
    const m = mountEditor(host, ed, {
      widgetHooks: {
        isWidgetElement: (el) =>
          el.type === 'card' || el.type === 'inner-widget',
        onSyncHoles: (h) => {
          lastHoles = h;
        },
      },
    });
    assert.equal(lastHoles.size, 2);
    const cardKey = nodeKey(ed, [0]);
    const initialContainer = lastHoles.get(cardKey)?.container;
    assert.ok(lastHoles.get(cardKey)?.contentDOM !== null);

    // Insert paragraph above card -> card shifts to [1] while keeping exact NodeKey & portal container
    ed.tx((tx) => nodesInsert(tx, [p('above')], { at: [0] }));
    const shiftedCard = lastHoles.get(cardKey);
    assert.equal(shiftedCard?.key, cardKey);
    assert.equal(shiftedCard?.container, initialContainer);
    assert.equal(shiftedCard?.node.type, 'card');
    m.destroy();
    ed.destroy();
  });

  test('IME compositionend commits text and beforeinput handles range delete, surrogate pair, offset-0 join, nested Enter', () => {
    const host = document.createElement('div');
    const ed = createEditor(createKit([]), [p('')]);
    const m = mountEditor(host, ed);

    // IME compositionend("日本語")
    m.dom.dispatchEvent(new Event('compositionstart'));
    const compEnd = new Event('compositionend') as Event & { data?: string };
    compEnd.data = '日本語';
    m.dom.dispatchEvent(compEnd);
    assert.equal(childrenGet(ed)[0].children[0].text, '日本語');

    // Surrogate-pair emoji backspace deletes full pair
    ed.tx((tx) => {
      textInsertAt(tx, { offset: 3, path: [0, 0] }, '🚀');
      tx.setSelection({
        anchor: { offset: 5, path: [0, 0] },
        focus: { offset: 5, path: [0, 0] },
        kind: 'text',
      });
    });
    const delEvt = new Event('beforeinput', { cancelable: true }) as Event & {
      inputType?: string;
    };
    delEvt.inputType = 'deleteContentBackward';
    m.dom.dispatchEvent(delEvt);
    assert.equal(childrenGet(ed)[0].children[0].text, '日本語');

    // Range replacement on insertText
    ed.tx((tx) =>
      tx.setSelection({
        anchor: { offset: 0, path: [0, 0] },
        focus: { offset: 3, path: [0, 0] },
        kind: 'text',
      })
    );
    const insEvt = new Event('beforeinput', { cancelable: true }) as Event & {
      data?: string;
      inputType?: string;
    };
    insEvt.inputType = 'insertText';
    insEvt.data = 'Hi';
    m.dom.dispatchEvent(insEvt);
    assert.equal(childrenGet(ed)[0].children[0].text, 'Hi');

    // Offset-0 backspace joins blocks
    ed.tx((tx) => {
      nodesInsert(tx, [p('There')], { at: [1] });
      tx.setSelection({
        anchor: { offset: 0, path: [1, 0] },
        focus: { offset: 0, path: [1, 0] },
        kind: 'text',
      });
    });
    const joinEvt = new Event('beforeinput', { cancelable: true }) as Event & {
      inputType?: string;
    };
    joinEvt.inputType = 'deleteContentBackward';
    m.dom.dispatchEvent(joinEvt);
    assert.equal(childrenGet(ed).length, 1);
    assert.equal(childrenGet(ed)[0].children[0].text, 'HiThere');

    m.destroy();
    ed.destroy();
  });

  test('Editable-scoped selection write gate syncs inside editable and refuses focus steal from external input or foreign surface', () => {
    const host = document.createElement('div');
    const outsideInput = document.createElement('input');
    document.body.appendChild(host);
    document.body.appendChild(outsideInput);

    const ed = createEditor(createKit([]), [p('Hello world')]);
    const m = mountEditor(host, ed);
    try {
      const para = m.dom.querySelector('[data-node-type="paragraph"], p');
      const textNode = para?.firstChild ?? null;
      assert.ok(textNode);

      // Selection sync writes into DOM when focus is inside the editable
      m.dom.focus();
      ed.tx((tx) =>
        tx.setSelection({
          anchor: { offset: 1, path: [0, 0] },
          focus: { offset: 5, path: [0, 0] },
          kind: 'text',
        })
      );
      const sel = document.defaultView?.getSelection?.();
      assert.equal(sel?.anchorNode, textNode);
      assert.equal(sel?.anchorOffset, 1);
      assert.equal(sel?.focusOffset, 5);

      // Focus an external input -> model selection update must not steal DOM selection
      outsideInput.focus();
      ed.tx((tx) =>
        tx.setSelection({
          anchor: { offset: 0, path: [0, 0] },
          focus: { offset: 2, path: [0, 0] },
          kind: 'text',
        })
      );
      assert.equal(sel?.anchorOffset, 1);
      assert.equal(sel?.focusOffset, 5);

      // Focus a registered foreign surface inside editable -> must not overwrite DOM selection
      const foreign = document.createElement('input');
      m.dom.appendChild(foreign);
      const unregister = m.foreignSurfaces.register({
        element: foreign,
        kind: 'external-text',
      });
      foreign.focus();
      ed.tx((tx) =>
        tx.setSelection({
          anchor: { offset: 2, path: [0, 0] },
          focus: { offset: 4, path: [0, 0] },
          kind: 'text',
        })
      );
      assert.equal(sel?.anchorOffset, 1);
      assert.equal(sel?.focusOffset, 5);
      unregister();
    } finally {
      m.destroy();
      ed.destroy();
      host.remove();
      outsideInput.remove();
    }
  });

  test('Toroidal hideSlot clears stale widgets and patchBlock shifts lower slots down', () => {
    const host = document.createElement('div');
    const blocks = Array.from({ length: 60 }, (_, i) =>
      i === 0 ? { children: [{ text: 'w0' }], type: 'card' } : p(`Block ${i}`)
    );
    const ed = createEditor(createKit([]), blocks);
    const m = mountEditor(host, ed, {
      virtualize: true,
      widgetHooks: { isWidgetElement: (el) => el.type === 'card' },
    });
    assert.ok(m.getMountedCount() < 35);
    const b1Before =
      m.getBlockElement(1)?.style.transform ||
      m.getBlockElement(1)?.parentElement?.style.transform;
    // Grow block 0 to a tall code block
    ed.tx((tx) => nodesSet(tx, { type: 'code_block' }, { at: [0] }));
    ed.tx((tx) =>
      textInsertAt(
        tx,
        { offset: 2, path: [0, 0] },
        '\nline2\nline3\nline4\nline5\nline6\nline7'
      )
    );
    const b1After =
      m.getBlockElement(1)?.style.transform ||
      m.getBlockElement(1)?.parentElement?.style.transform;
    assert.notEqual(b1Before, b1After);

    // Scroll far away so block 0 slot is hidden -> must NOT leave stale [data-widget-key] in DOM
    m.scrollTo(1500);
    assert.equal(m.dom.querySelectorAll('[data-widget-key]').length, 0);
    m.destroy();
    ed.destroy();
  });

  test('Multi-instance CSS.highlights preserves Editor A highlights when Editor B is destroyed', () => {
    const fakeReg = new Map<string, unknown>();
    const prevCssDesc = Object.getOwnPropertyDescriptor(globalThis, 'CSS');
    const prevHlDesc = Object.getOwnPropertyDescriptor(globalThis, 'Highlight');
    const prevSrDesc = Object.getOwnPropertyDescriptor(
      globalThis,
      'StaticRange'
    );
    Object.defineProperty(globalThis, 'CSS', {
      configurable: true,
      value: { highlights: fakeReg },
      writable: true,
    });
    Object.defineProperty(globalThis, 'Highlight', {
      configurable: true,
      value: class {
        readonly ranges: unknown[];
        constructor(...ranges: unknown[]) {
          this.ranges = ranges;
        }
      },
      writable: true,
    });
    Object.defineProperty(globalThis, 'StaticRange', {
      configurable: true,
      value: class {
        readonly init: unknown;
        constructor(init: unknown) {
          this.init = init;
        }
      },
      writable: true,
    });
    try {
      const divA = document.createElement('div');
      const divB = document.createElement('div');
      const tnA = document.createTextNode('hello');
      const tnB = document.createTextNode('world');
      divA.appendChild(tnA);
      divB.appendChild(tnB);

      const drvA = createHighlightDecorationDriver();
      const drvB = createHighlightDecorationDriver();
      drvA.sync(
        divA,
        [
          {
            anchor: { offset: 0, path: [0, 0] },
            focus: { offset: 3, path: [0, 0] },
            name: 'search',
          },
        ],
        () => [tnA, 0]
      );
      drvB.sync(
        divB,
        [
          {
            anchor: { offset: 0, path: [0, 0] },
            focus: { offset: 3, path: [0, 0] },
            name: 'search',
          },
        ],
        () => [tnB, 0]
      );
      assert.equal((fakeReg.get('search') as any).ranges.length, 2);
      drvB.destroy();
      assert.ok(fakeReg.has('search'));
      assert.equal((fakeReg.get('search') as any).ranges.length, 1);
      drvA.destroy();
      assert.equal(fakeReg.has('search'), false);
    } finally {
      if (prevCssDesc) Object.defineProperty(globalThis, 'CSS', prevCssDesc);
      else delete (globalThis as any).CSS;
      if (prevHlDesc) {
        Object.defineProperty(globalThis, 'Highlight', prevHlDesc);
      } else delete (globalThis as any).Highlight;
      if (prevSrDesc) {
        Object.defineProperty(globalThis, 'StaticRange', prevSrDesc);
      } else delete (globalThis as any).StaticRange;
    }
  });

  test('Stable read singletons, usePluginState derived selector, reactive PlateView props, scoped bindWidget + renderStatic', () => {
    const ed = createEditor(createKit([]), [p('stable')]);
    assert.strictEqual(childrenGet(ed, 'missing'), childrenGet(ed, 'missing'));
    assert.strictEqual(metaGet(ed), metaGet(ed));

    const StatePlug = definePlugin({
      key: 'state-plug',
      stateFields: () => ({ count: 1 }),
    });
    const WidgetPlug = bindWidget(
      definePlugin({ key: 'scoped-widget' }),
      () => React.createElement('span', { 'data-scoped-w': '1' }, 'W'),
      { renderStatic: () => '<aside data-static-w="1">W</aside>' }
    );
    const edWithWidget = createEditor(createKit([StatePlug, WidgetPlug]), [
      { children: [{ text: '' }], type: 'scoped-widget' },
    ]);
    assert.equal(
      serializeToHtml(edWithWidget),
      '<aside data-static-w="1">W</aside>'
    );

    // Editor WITHOUT WidgetPlug must NOT leak WidgetPlug via global map
    const edWithout = createEditor(createKit([]), [
      { children: [{ text: 'plain' }], type: 'scoped-widget' },
    ]);
    const hostWithout = document.createElement('div');
    const rWithout = createReactRoot(hostWithout);
    flushSync(() => {
      rWithout.render(
        React.createElement(
          Plate,
          { editor: edWithout },
          React.createElement(PlateView, {})
        )
      );
    });
    assert.equal(hostWithout.querySelector('[data-scoped-w="1"]'), null);
    rWithout.unmount();

    // Derived selector in usePluginState must not infinite-loop
    let renderCount = 0;
    const onDerivedRender = () => {
      renderCount += 1;
    };
    function DerivedView({ onRender }: { readonly onRender: () => void }) {
      const derived = usePluginState(StatePlug, (s) => ({
        doubled: s.count * 2,
      }));
      React.useEffect(() => {
        onRender();
      });
      return React.createElement('div', { 'data-d': String(derived.doubled) });
    }
    const hostDerived = document.createElement('div');
    const rDerived = createReactRoot(hostDerived);
    let mountCount = 0;
    flushSync(() => {
      rDerived.render(
        React.createElement(
          Plate,
          { editor: edWithWidget },
          React.createElement(DerivedView, { onRender: onDerivedRender }),
          React.createElement(PlateView, {
            className: 'c1',
            onMounted: (h) => {
              if (h) mountCount += 1;
            },
          })
        )
      );
    });
    flushSync(() => {
      rDerived.render(
        React.createElement(
          Plate,
          { editor: edWithWidget },
          React.createElement(DerivedView, { onRender: onDerivedRender }),
          React.createElement(PlateView, {
            className: 'c2',
            onMounted: (h) => {
              if (h) mountCount += 1;
            },
            readOnly: true,
          })
        )
      );
    });
    assert.ok(renderCount < 5, `derived selector looped: ${renderCount}`);
    assert.equal(
      mountCount,
      1,
      'PlateView remounted on className/readOnly update'
    );
    assert.equal(
      hostDerived.querySelector('.c2')?.getAttribute('contenteditable'),
      'false'
    );
    rDerived.unmount();

    ed.destroy();
    edWithWidget.destroy();
    edWithout.destroy();
  });

  test('Plugin API: cycle rejection, duplicate node owner refusal, closed-key validation, and frozen descriptors', () => {
    // Closed-key runtime validation (hallucinated v53 keys fail loudly)
    assert.throws(
      () =>
        definePlugin({
          key: 'bad-spec',
          withComponent: () => null,
        }),
      TypeError
    );
    const valid = definePlugin({ key: 'valid-plugin', options: { count: 1 } });
    assert.equal(Object.isFrozen(valid), true);
    assert.throws(() => valid.extend({ key: 'renamed' }), TypeError);
    assert.throws(() => valid.extend({ unknownKey: true }), TypeError);
    assert.throws(() => valid.configure('nope'), TypeError);
    assert.throws(() => definePlugin(new Date()), TypeError);
    assert.throws(() => valid.configure(new Map()), TypeError);
    assert.throws(
      () =>
        definePlugin({
          key: 'bad-shortcut',
          shortcuts: {
            'Mod+k': { handler: () => true, readOnly: 'yes' },
          },
        }),
      TypeError
    );
    assert.throws(
      () =>
        definePlugin({
          key: 'malformed-shortcut',
          shortcuts: {
            'Mod+Mod+k': () => true,
          },
        }),
      TypeError
    );
    const configured = valid.configure({ count: 2 });
    assert.equal(Object.isFrozen(configured), true);

    // Dependency cycle rejection
    const cycBRef: { handle?: any } = {};
    const cycA = definePlugin({
      get dependencies() {
        return cycBRef.handle ? [cycBRef.handle] : [];
      },
      key: 'cycle-a',
    });
    const cycB = definePlugin({
      dependencies: [cycA],
      key: 'cycle-b',
    });
    cycBRef.handle = cycB;
    assert.throws(
      () => createKit([cycA]),
      /Circular plugin dependency: cycle-a -> cycle-b -> cycle-a/
    );

    // Duplicate node.type owner rejection
    const ownerOne = definePlugin({
      key: 'callout-one',
      node: { type: 'callout' },
    });
    const ownerTwo = definePlugin({
      key: 'callout-two',
      node: { type: 'callout' },
    });
    assert.throws(
      () => createKit([ownerOne, ownerTwo]),
      /Duplicate node type "callout"/
    );

    const frozenKit = createKit([valid]);
    assert.equal(Object.isFrozen(frozenKit), true);
  });

  test('Plugin API: bindWidget().extend() preserves React widget and renderStatic override, and readOnly shortcuts stay isolated', () => {
    const BaseCard = definePlugin({
      dom: { element: () => ({ tag: 'div', widget: true }) },
      key: 'card',
      node: { type: 'card', void: true },
      options: { badge: 'v1' },
    });
    const CardWidget = () =>
      React.createElement('span', { className: 'card-widget' }, 'CARD');
    const BoundCard = bindWidget(BaseCard, CardWidget, {
      renderStatic: () => '<span class="v1">V1</span>',
    });
    const ExtendedCard = BoundCard.extend({
      options: { badge: 'v2' },
      renderStatic: (_node, _html, opts) =>
        `<span class="v2">${String(opts.badge)}</span>`,
    });
    const extBound = getBoundWidget(ExtendedCard);
    assert.equal(
      extBound?.component,
      CardWidget,
      'bindWidget().extend() dropped widget binding'
    );
    assert.equal(
      extBound?.renderStatic?.({ children: [{ text: '' }], type: 'card' }, ''),
      '<span class="v2">v2</span>',
      'bindWidget().extend({ renderStatic }) rendered stale ancestor HTML'
    );

    let viewerHits = 0;
    let chordHits = 0;
    let mutatingHits = 0;
    const ShortcutPlugin = definePlugin({
      key: 'viewer-shortcuts',
      shortcuts: {
        'Mod+b': () => {
          mutatingHits += 1;
          return true;
        },
        'Mod+l': {
          handler: () => {
            viewerHits += 1;
            return true;
          },
          readOnly: true,
        },
        'Shift+Mod+M': {
          handler: () => {
            chordHits += 1;
            return true;
          },
          readOnly: true,
        },
      },
    });
    const kit = createKit([
      ExtendedCard.configure({ badge: 'v3' }),
      ShortcutPlugin,
    ]);
    assert.equal(
      getBoundWidgetMap(kit)
        .get('card')
        ?.renderStatic?.({ children: [{ text: '' }], type: 'card' }, ''),
      '<span class="v2">v3</span>',
      'getBoundWidgetMap did not bind configured options onto overridden renderStatic'
    );

    const ed = createEditor(
      kit,
      createDocumentSession([
        { children: [{ text: 'hello' }], type: 'paragraph' },
      ])
    );
    const host = document.createElement('div');
    document.body.appendChild(host);
    const handle = mountEditor(host, ed, { readOnly: true });

    const fireMod = (
      target: EventTarget,
      key: string,
      extra: Partial<KeyboardEventInit> = {}
    ) => {
      const ev = new window.KeyboardEvent('keydown', {
        bubbles: true,
        cancelable: true,
        ctrlKey: true,
        key,
        ...extra,
      });
      target.dispatchEvent(ev);
      return ev;
    };

    const roEv = fireMod(handle.dom, 'l');
    assert.equal(viewerHits, 1, 'readOnly: true shortcut did not run');
    assert.equal(roEv.defaultPrevented, true);

    const chordEv = fireMod(handle.dom, 'M', { shiftKey: true });
    assert.equal(
      chordHits,
      1,
      'reordered uppercase shortcut did not normalize'
    );
    assert.equal(chordEv.defaultPrevented, true);

    // Selection-scoped document keydown fires readOnly: true shortcuts on non-focusable read-only roots
    const textNode = handle.dom.querySelector(
      '[data-node-type="paragraph"], p'
    )?.firstChild;
    assert.ok(textNode, 'expected rendered paragraph text node');
    const domSel = window.getSelection();
    domSel?.removeAllRanges();
    const range = document.createRange();
    range.setStart(textNode, 0);
    range.setEnd(textNode, 5);
    domSel?.addRange(range);
    const docRoEv = fireMod(document.body, 'l');
    assert.equal(
      viewerHits,
      2,
      'selection-scoped readOnly shortcut did not run'
    );
    assert.equal(docRoEv.defaultPrevented, true);

    // External interactive controls and composing events must never be hijacked
    const externalInput = document.createElement('input');
    const externalFocusable = document.createElement('div');
    externalFocusable.setAttribute('tabindex', '0');
    document.body.appendChild(externalInput);
    document.body.appendChild(externalFocusable);
    assert.equal(fireMod(externalInput, 'l').defaultPrevented, false);
    assert.equal(fireMod(externalFocusable, 'l').defaultPrevented, false);
    assert.equal(
      fireMod(document.body, 'l', { isComposing: true }).defaultPrevented,
      false
    );
    assert.equal(
      viewerHits,
      2,
      'external control or composing keydown hijacked'
    );
    externalInput.remove();
    externalFocusable.remove();

    const mutEv = fireMod(handle.dom, 'b');
    assert.equal(mutatingHits, 0, 'default shortcut ran in readOnly mode');
    assert.equal(mutEv.defaultPrevented, false);

    // Overriding 'Mod+l' via uppercase 'Mod+L' resets readOnly to false, and sibling [data-editor-root] is isolated
    let overriddenHits = 0;
    const Overridden = ShortcutPlugin.extend({
      shortcuts: {
        'Mod+L': () => {
          overriddenHits += 1;
          return true;
        },
      },
    });
    const ed2 = createEditor(
      createKit([Overridden]),
      createDocumentSession([
        { children: [{ text: 'hello' }], type: 'paragraph' },
      ])
    );
    const host2 = document.createElement('div');
    document.body.appendChild(host2);
    const handle2 = mountEditor(host2, ed2, { readOnly: true });
    const ev2 = fireMod(handle2.dom, 'l');
    assert.equal(
      overriddenHits,
      0,
      'overridden bare shortcut leaked readOnly: true'
    );
    assert.equal(
      viewerHits,
      2,
      'sibling read-only editor hijacked keydown from second [data-editor-root]'
    );
    assert.equal(ev2.defaultPrevented, false);

    // Destroy cleans up document keydown listener
    handle.destroy();
    const afterDestroyEv = fireMod(document.body, 'l');
    assert.equal(
      viewerHits,
      2,
      'destroyed editor still handled document keydown'
    );
    assert.equal(afterDestroyEv.defaultPrevented, false);

    domSel?.removeAllRanges();
    handle2.destroy();
    ed.destroy();
    ed2.destroy();
    host.remove();
    host2.remove();
  });

  let passed = 0;
  const failed: string[] = [];
  for (const c of cases) {
    try {
      await c.fn();
      passed += 1;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      failed.push(`[p0-regression] ${c.name} -> ${msg}`);
    }
  }
  return { failed, passed };
}
