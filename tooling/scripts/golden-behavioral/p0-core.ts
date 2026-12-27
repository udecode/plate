import assert from 'node:assert/strict';

import {
  capabilityFacet,
  childrenGet,
  keymap,
  keymapFacet,
  nodeKey,
  nodesMove,
  nodesRemove,
  pluginOptions,
  provide,
  rootGet,
  textInsertAt,
} from 'platejs';

import {
  cloneValue,
  createDocumentSession,
  createEditor,
  definePlugin,
  extractSlice,
  HistoryPlugin,
  HistoryReplayPort,
  HOOK_BEFORE_COMMIT,
  LockPlugin,
  p,
  type RegisterP0Case,
  transformTextSplice,
} from './p0-shared';

// Section 2: Core Substrate Invariants, Step Algebra & History
export function registerP0CoreCases(test: RegisterP0Case): void {
  test('NodeKey preserved on edited leaf and all ancestor spine nodes across keystrokes', () => {
    const ed = createEditor({
      plugins: [],
      initialValue: [{ children: [p('hi')], type: 'callout' }],
    });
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
    const ed = createEditor({
      plugins: [],
      initialValue: [
        { children: [p('a0'), p('a1')], type: 'group' },
        { children: [p('b0')], type: 'group' },
      ],
    });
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
    const ed = createEditor({
      plugins: [HistoryPlugin],
      initialValue: [
        {
          children: [{ bold: true, text: 'Title' }],
          level: 1,
          type: 'heading',
        },
        { children: [{ bold: true, text: 'Body' }], type: 'paragraph' },
      ],
    });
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
    const ed = createEditor({
      plugins: [HistoryPlugin],
      initialValue: {
        children: [p('main')],
        roots: { header: [p('old-header')] },
      },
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
    const plugins = [HistoryPlugin];
    const s1 = createDocumentSession([p('doc1')]);
    const s2 = createDocumentSession([p('doc2')]);
    const editorA = createEditor({ plugins });
    editorA.swapSession(s1);
    const editorB = createEditor({ initialValue: [p('initB')], plugins });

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
    const ed = createEditor({
      plugins: [
        definePlugin({
          key: 're',
          build() {
            return [provide(capabilityFacet, ReentrantCap)];
          },
        }),
      ],
      initialValue: [p('A')],
    });
    edRef = ed;
    assert.throws(() => {
      ed.tx((tx) => textInsertAt(tx, { offset: 1, path: [0, 0] }, 'OUTER'));
    }, /Nested editor\.tx/);
    assert.equal(childrenGet(ed)[0].children[0].text, 'A');
    ed.destroy();
  });

  test('compilePlugins preserves prior .configure(), attach refreshes cache, requires composes cleanly', () => {
    const Base = definePlugin({
      build: () => [keymap('cfg-test', { 'Mod+1': () => true })],
      key: 'cfg-test',
      options: { a: 1, b: 2 },
    });
    const ed = createEditor({
      plugins: [Base.configure({ a: 10 }), Base.configure({ b: 20 })],
      initialValue: [p('x')],
    });
    assert.deepEqual(pluginOptions(ed, Base), { a: 10, b: 20 });

    ed.attach([Base.configure({ a: 99 })]);
    assert.deepEqual(pluginOptions(ed, Base), { a: 99, b: 20 });

    const Ext = definePlugin({
      build: () => [keymap('cfg-ext', { 'Mod+2': () => true })],
      key: 'cfg-ext',
      options: { c: 3 },
      requires: [Base],
    });
    const ed2 = createEditor({ plugins: [Ext], initialValue: [p('y')] });
    const shortcuts = ed2.state.plugins.getFacet(keymapFacet);
    assert.equal(shortcuts.has('Mod+1'), true);
    assert.equal(shortcuts.has('Mod+2'), true);
    ed.destroy();
    ed2.destroy();
  });

  test('HistoryPlugin.configure respected, merge guard blocks structural+text merge, pendingEffects cleared on veto', () => {
    const ed = createEditor({
      plugins: [
        HistoryPlugin.configure({ maxDepth: 2, mergeWindowMs: 500 }),
        LockPlugin.configure({ initialLockedPaths: [[1]] }),
      ],
      initialValue: [p('one'), p('locked'), p('three')],
    });
    const hist = () => {
      const port = ed.getPort(HistoryReplayPort);
      assert.ok(port, 'HistoryReplayPort should be registered');
      return port;
    };
    ed.tx((tx) => nodesRemove(tx, { at: [2] }));
    ed.tx((tx) => textInsertAt(tx, { offset: 3, path: [0, 0] }, '!'), {
      merge: true,
    });
    // Must undo in 2 distinct steps, NOT merged into 1!
    assert.equal(hist().undo(), true);
    assert.equal(childrenGet(ed)[0].children[0].text, 'one');
    assert.equal(childrenGet(ed).length, 2);
    assert.equal(hist().undo(), true);
    assert.equal(childrenGet(ed).length, 3);

    // pendingEffects cleared on veto
    let effUndoCount = 0;
    hist().recordEffect?.(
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
    hist().undo();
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
    assert.equal(hist().undo(), true);
    assert.equal(hist().undo(), true);
    assert.equal(hist().undo(), false);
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

    const ed = createEditor({ plugins: [], initialValue: [p('abc')] });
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
}
