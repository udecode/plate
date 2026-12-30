import assert from 'node:assert/strict';

import {
  compileProgram,
  historyOf,
  isElementNode,
  keymap,
  keymapFacet,
  lifecycleFacet,
  type NodeKey,
  pluginOptions,
  point,
  provide,
  replace,
  rootsDelete,
  rootsReplace,
  sliceOf,
  span,
  valueOf,
} from 'platejs';
import { lockKey } from 'platejs/lock';

import {
  type Ack,
  connectReplica,
  openAuthority,
  openSession,
} from '../../../packages/platejs/src/kernel/model';
import {
  createEditor,
  definePlugin,
  LockPlugin,
  mustPoint,
  p,
  type RegisterP0Case,
} from './p0-shared';
import { GoldenSchemaPlugin } from './vnext-driver';

function keyAt(
  ed: ReturnType<typeof createEditor>,
  path: readonly number[],
  root?: string
): NodeKey {
  const pt = ed.doc.point(path, 0, root);
  assert.ok(pt, `missing point for [${path.join(',')}]`);
  for (const [key, nodeAt] of ed.doc.nodes(span(pt.pos, pt.pos + 1, root))) {
    if (nodeAt.pos === pt.pos) return key;
  }
  throw new Error(`missing key at [${path.join(',')}]`);
}

// Section 2: Core Substrate Invariants, Step Algebra & History
export function registerP0CoreCases(test: RegisterP0Case): void {
  test('NodeKey preserved on edited block and ancestor spine nodes across keystrokes', () => {
    const ed = createEditor({
      plugins: [GoldenSchemaPlugin],
      initialValue: [{ children: [p('hi')], type: 'callout' }],
    });
    const k0 = keyAt(ed, [0]);
    const k00 = keyAt(ed, [0, 0]);
    ed.update((tx) => {
      const pt = tx.state.doc.point([0, 0, 0], 2);
      assert.ok(pt);
      replace(tx, pt.pos, pt.pos, undefined, [{ text: '!' }]);
    });
    assert.equal(keyAt(ed, [0]), k0);
    assert.equal(keyAt(ed, [0, 0]), k00);
    ed.destroy();
  });

  test('move shifts cross-parent anchors accurately', () => {
    const ed = createEditor({
      plugins: [GoldenSchemaPlugin],
      initialValue: [
        { children: [p('a0'), p('a1')], type: 'group' },
        { children: [p('b0')], type: 'group' },
      ],
    });
    const ptA1 = mustPoint(ed.doc, [0, 1, 0], 1);
    const ptB0 = mustPoint(ed.doc, [1, 0, 0], 1);
    const ptMoved = mustPoint(ed.doc, [0, 0, 0], 1);
    const anchorA1 = ed.doc.anchor(ptA1);
    const anchorB0 = ed.doc.anchor(ptB0);
    const anchorMoved = ed.doc.anchor(ptMoved);
    ed.update((tx) => {
      const a0Start = mustPoint(tx.state.doc, [0, 0], 0).pos;
      const a1Start = mustPoint(tx.state.doc, [0, 1], 0).pos;
      const b0Start = mustPoint(tx.state.doc, [1, 0], 0).pos;
      tx.step({
        kind: 'move',
        range: span(a0Start, a1Start),
        to: point(b0Start),
      });
    });
    const readPath = (a: typeof anchorA1) => {
      const first = ed.doc.locate(a).pieces[0];
      assert.ok(first);
      return ed.doc.path(first.anchor);
    };
    assert.deepEqual(readPath(anchorA1), { offset: 1, path: [0, 0, 0] });
    assert.deepEqual(readPath(anchorB0), { offset: 1, path: [1, 1, 0] });
    assert.deepEqual(readPath(anchorMoved), { offset: 1, path: [1, 0, 0] });
    ed.destroy();
  });

  test('join undo does not leak left props and preserves bold marks on joined leaves', () => {
    const ed = createEditor({
      plugins: [GoldenSchemaPlugin],
      initialValue: [
        {
          children: [{ bold: true, text: 'Title' }],
          level: 1,
          type: 'heading',
        },
        { children: [{ bold: true, text: 'Body' }], type: 'paragraph' },
      ],
    });
    ed.update((tx) => {
      const secondAt = mustPoint(tx.state.doc, [1], 0);
      tx.step({ kind: 'join', at: secondAt, depth: 1, props: {} });
    });
    assert.equal(valueOf(ed).children.length, 1);
    assert.equal(historyOf(ed)?.undo().ok, true);
    const kids = valueOf(ed).children;
    assert.equal(kids.length, 2);
    assert.ok(isElementNode(kids[0]) && isElementNode(kids[1]));
    assert.equal(kids[0].type, 'heading');
    assert.equal(kids[0].level, 1);
    assert.equal(kids[1].type, 'paragraph');
    assert.equal(kids[1].level, undefined);
    assert.equal(kids[1].children[0]?.bold, true);
    assert.equal(
      'text' in kids[1].children[0] ? kids[1].children[0].text : '',
      'Body'
    );
    ed.destroy();
  });

  test('root overwrite undo restores previous root and delete invalidates anchors', () => {
    const ed = createEditor({
      plugins: [GoldenSchemaPlugin],
      initialValue: {
        children: [p('main')],
        roots: { header: [p('old-header')] },
      },
    });
    ed.update((tx) => rootsReplace(tx, 'header', [p('new-header')]));
    const hdr1 = valueOf(ed).roots?.header?.[0];
    assert.ok(hdr1 && isElementNode(hdr1));
    assert.equal(
      'text' in hdr1.children[0] ? hdr1.children[0].text : '',
      'new-header'
    );
    assert.equal(historyOf(ed)?.undo().ok, true);
    const hdr2 = valueOf(ed).roots?.header?.[0];
    assert.ok(hdr2 && isElementNode(hdr2));
    assert.equal(
      'text' in hdr2.children[0] ? hdr2.children[0].text : '',
      'old-header'
    );

    const pt = mustPoint(ed.doc, [0, 0], 2, 'header');
    const rootAnchor = ed.doc.anchor(pt);
    ed.update((tx) => rootsDelete(tx, 'header'));
    assert.equal(ed.doc.locate(rootAnchor).pieces.length, 0);
    ed.destroy();
  });

  test('Kernel collab convergence across exact audit repro + 50-pair deterministic fuzz', () => {
    const program = compileProgram([GoldenSchemaPlugin]);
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
      const initDoc = {
        children: [{ type: 'paragraph', children: [{ text: s }] }],
      };
      let auth = openAuthority(program, 'fuzz', initDoc);
      const sessA = openSession(program, initDoc, 'a', null);
      const sessB = openSession(program, initDoc, 'b', null);
      const repA = connectReplica(sessA, 'fuzz', 'a');
      const repB = connectReplica(sessB, 'fuzz', 'b');

      sessA.update((tx) => {
        tx.step({
          kind: 'replace',
          range: span(1 + a.offset, 1 + a.offset + a.remove),
          insert: sliceOf(a.insert ? [{ text: a.insert }] : []),
          fit: 'fit',
        });
      });
      sessB.update((tx) => {
        tx.step({
          kind: 'replace',
          range: span(1 + b.offset, 1 + b.offset + b.remove),
          insert: sliceOf(b.insert ? [{ text: b.insert }] : []),
          fit: 'fit',
        });
      });
      const acksA: Array<readonly [number, Ack]> = [];
      for (const u of repA.pending()) {
        const { next, ack } = auth.submit(u, () => true);
        auth = next;
        acksA.push([u.sequence, ack]);
      }
      const acksB: Array<readonly [number, Ack]> = [];
      for (const u of repB.pending()) {
        const { next, ack } = auth.submit(u, () => true);
        auth = next;
        acksB.push([u.sequence, ack]);
      }
      const log = auth.since(0) ?? [];
      repA.receive(log, acksA);
      repB.receive(log, acksB);
      assert.deepEqual(sessA.state.doc.toJSON(), sessB.state.doc.toJSON());
      repA.detach();
      repB.detach();
      sessA.destroy();
      sessB.destroy();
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
    for (let i = 0; i < 50; i += 1) {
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

  test('Nested editor.update() inside lifecycle.before joins outer tx atomically and rolls back on refusal', () => {
    let edRef: ReturnType<typeof createEditor> | null = null;
    const ed = createEditor({
      plugins: [
        definePlugin({
          key: 'reentrant',
          build: () => [
            provide(lifecycleFacet, {
              key: 'reentrant',
              before: () => {
                edRef?.update((tx) => {
                  const pt = mustPoint(tx.state.doc, [0, 0], 1);
                  replace(tx, pt.pos, pt.pos, undefined, [{ text: 'INNER' }]);
                });
              },
            }),
          ],
        }),
      ],
      initialValue: [p('A')],
    });
    edRef = ed;
    const res = ed.updateResult((tx) => {
      const pt = mustPoint(tx.state.doc, [0, 0], 1);
      replace(tx, pt.pos, pt.pos, undefined, [{ text: 'OUTER' }]);
      tx.refuse('abort-outer');
    });
    assert.equal(res.status, 'refused');
    const first = valueOf(ed).children[0];
    assert.ok(first && isElementNode(first));
    assert.equal(
      'text' in first.children[0] ? first.children[0].text : '',
      'A'
    );
    ed.destroy();
  });

  test('compilePlugins preserves prior .configure(), configure() refreshes, requires composes cleanly', () => {
    const Base = definePlugin({
      build: () => [...keymap('cfg-test', { 'mod+1': () => true })],
      key: 'cfg-test',
      options: { a: 1, b: 2 },
    });
    const ed = createEditor({
      plugins: [Base.configure({ a: 10 }), Base.configure({ b: 20 })],
      initialValue: [p('x')],
    });
    assert.deepEqual(pluginOptions(ed, Base), { a: 10, b: 20 });

    ed.configure([Base.configure({ a: 99 }), Base.configure({ b: 20 })]);
    assert.deepEqual(pluginOptions(ed, Base), { a: 99, b: 20 });

    const Ext = definePlugin({
      build: () => [...keymap('cfg-ext', { 'mod+2': () => true })],
      key: 'cfg-ext',
      options: { c: 3 },
      requires: [Base],
    });
    const ed2 = createEditor({ plugins: [Ext], initialValue: [p('y')] });
    const shortcuts = ed2.plugins.getFacet(keymapFacet);
    assert.equal(shortcuts.has('mod+1'), true);
    assert.equal(shortcuts.has('mod+2'), true);
    ed.destroy();
    ed2.destroy();
  });

  test('History limit respected, merge: false separates steps, and lock veto leaves history clean', () => {
    const ed = createEditor({
      history: { limit: 2 },
      plugins: [GoldenSchemaPlugin, LockPlugin],
      initialValue: [p('one'), p('locked'), p('three')],
    });
    lockKey(ed, keyAt(ed, [1]));
    historyOf(ed)?.clear();

    const hist = historyOf(ed);
    assert.ok(hist);
    // Refused edit on locked block does not commit or push history
    const refused = ed.update((tx) => {
      const pt = mustPoint(tx.state.doc, [1, 0], 0);
      replace(tx, pt.pos, pt.pos, undefined, [{ text: 'X' }]);
    });
    assert.equal(refused, null);
    assert.equal(hist.canUndo, false);

    // limit=2 enforced across 3 distinct unmerged commits
    ed.update(
      (tx) => {
        const pt = mustPoint(tx.state.doc, [0, 0], 3);
        replace(tx, pt.pos, pt.pos, undefined, [{ text: '1' }]);
      },
      { merge: false }
    );
    ed.update(
      (tx) => {
        const pt = mustPoint(tx.state.doc, [0, 0], 4);
        replace(tx, pt.pos, pt.pos, undefined, [{ text: '2' }]);
      },
      { merge: false }
    );
    ed.update(
      (tx) => {
        const pt = mustPoint(tx.state.doc, [0, 0], 5);
        replace(tx, pt.pos, pt.pos, undefined, [{ text: '3' }]);
      },
      { merge: false }
    );
    assert.equal(hist.undo().ok, true);
    assert.equal(hist.undo().ok, true);
    assert.equal(hist.undo().ok, false);
    ed.destroy();
  });

  test('doc.slice handles same-block multi-leaf ranges accurately', () => {
    const ed = createEditor({
      plugins: [GoldenSchemaPlugin],
      initialValue: [
        {
          children: [{ text: 'hello ' }, { bold: true, text: 'world' }],
          type: 'paragraph',
        },
      ],
    });
    const from = mustPoint(ed.doc, [0, 0], 2);
    const to = mustPoint(ed.doc, [0, 1], 3);
    const sliced = ed.doc.slice({ anchor: from, focus: to });
    assert.equal(sliced.value.children.length, 2);
    assert.equal(
      'text' in sliced.value.children[0] ? sliced.value.children[0].text : '',
      'llo '
    );
    assert.equal(
      'text' in sliced.value.children[1] ? sliced.value.children[1].text : '',
      'wor'
    );
    assert.equal(sliced.value.children[1]?.bold, true);
    ed.destroy();
  });
}
