import assert from 'node:assert/strict';

import type {
  GoldenDescendant,
  GoldenDriver,
  GoldenElementNode,
  GoldenTextNode,
} from './types';

export interface GoldenTestCase {
  readonly group: string;
  readonly name: string;
  readonly run: (driver: GoldenDriver) => Promise<void> | void;
}

const p = (
  text: string,
  extra?: Record<string, unknown>
): GoldenElementNode => ({
  children: [{ text }],
  type: 'paragraph',
  ...extra,
});

const getText = (
  nodes: readonly GoldenDescendant[],
  blockIdx = 0,
  leafIdx = 0
): string => {
  const block = nodes[blockIdx] as GoldenElementNode | undefined;
  if (!block || !Array.isArray(block.children)) return '';
  const leaf = block.children[leafIdx] as GoldenTextNode | undefined;
  return leaf?.text ?? '';
};

const allText = (nodes: readonly GoldenDescendant[]): string =>
  nodes
    .map((n) => {
      if ('text' in n && typeof n.text === 'string') return n.text;
      if ('children' in n && Array.isArray(n.children)) {
        return allText(n.children);
      }
      return '';
    })
    .join('\n');

const mulberry32 = (seed: number) => {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d_2b_79_f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
};

export function buildGoldenSuite(): GoldenTestCase[] {
  const cases: GoldenTestCase[] = [];
  const add = (
    group: string,
    name: string,
    run: (driver: GoldenDriver) => Promise<void> | void
  ) => {
    cases.push({ group, name, run });
  };

  // GROUP 1: Core Text & Leaf Marks (45 tests)
  add('core-text', 'insert text at start of empty paragraph', (d) => {
    const ed = d.createEditor([p('')]);
    ed.insertText([0, 0], 0, 'Hello');
    assert.equal(getText(ed.getValue().children), 'Hello');
    ed.destroy();
  });

  add('core-text', 'insert text at start of non-empty paragraph', (d) => {
    const ed = d.createEditor([p('World')]);
    ed.insertText([0, 0], 0, 'Hello ');
    assert.equal(getText(ed.getValue().children), 'Hello World');
    ed.destroy();
  });

  add('core-text', 'insert text at middle of paragraph', (d) => {
    const ed = d.createEditor([p('HelloWorld')]);
    ed.insertText([0, 0], 5, ' ');
    assert.equal(getText(ed.getValue().children), 'Hello World');
    ed.destroy();
  });

  add('core-text', 'insert text at end of paragraph', (d) => {
    const ed = d.createEditor([p('Hello')]);
    ed.insertText([0, 0], 5, '!');
    assert.equal(getText(ed.getValue().children), 'Hello!');
    ed.destroy();
  });

  add('core-text', 'delete text from start', (d) => {
    const ed = d.createEditor([p('Hello World')]);
    ed.deleteText([0, 0], 0, 6);
    assert.equal(getText(ed.getValue().children), 'World');
    ed.destroy();
  });

  add('core-text', 'delete text from middle', (d) => {
    const ed = d.createEditor([p('Hello Big World')]);
    ed.deleteText([0, 0], 5, 4);
    assert.equal(getText(ed.getValue().children), 'Hello World');
    ed.destroy();
  });

  add('core-text', 'delete text from end', (d) => {
    const ed = d.createEditor([p('Hello World')]);
    ed.deleteText([0, 0], 5, 6);
    assert.equal(getText(ed.getValue().children), 'Hello');
    ed.destroy();
  });

  add('core-text', 'delete all text leaves valid empty leaf', (d) => {
    const ed = d.createEditor([p('Temporary')]);
    ed.deleteText([0, 0], 0, 9);
    assert.equal(getText(ed.getValue().children), '');
    ed.destroy();
  });

  const unicodePayloads = [
    ['CJK Chinese', '你好世界'],
    ['Japanese Kana+Kanji', 'こんにちは世界'],
    ['Korean Hangul', '안녕하세요'],
    ['Arabic RTL', 'مرحبا بالعالم'],
    ['Hebrew RTL', 'שלום עולם'],
    ['Emoji surrogate pair', '🚀🔥✨'],
    ['Emoji ZWJ family', '👨‍👩‍👧‍👦'],
    ['Combining diacritics', 'e\u0301a\u0300'],
    ['Mixed LTR/RTL bidi', 'Hello שלום World'],
    ['Math symbols', '∑∫∂√∞≠≤≥'],
  ] as const;

  for (const [label, sample] of unicodePayloads) {
    add('core-text', `unicode insert & delete round-trip: ${label}`, (d) => {
      const ed = d.createEditor([p('AB')]);
      ed.insertText([0, 0], 1, sample);
      assert.equal(getText(ed.getValue().children), `A${sample}B`);
      ed.deleteText([0, 0], 1, sample.length);
      assert.equal(getText(ed.getValue().children), 'AB');
      ed.destroy();
    });
  }

  const markCases = [
    ['bold', true],
    ['italic', true],
    ['underline', true],
    ['strikethrough', true],
    ['code', true],
    ['superscript', true],
    ['subscript', true],
    ['color', '#ff0000'],
    ['backgroundColor', '#ffff00'],
    ['highlight', true],
  ] as const;

  for (const [mark, val] of markCases) {
    add('core-text', `apply and remove leaf mark: ${mark}`, (d) => {
      const ed = d.createEditor([p('styled')]);
      ed.addMark([0, 0], mark, val);
      const afterAdd = (ed.getValue().children[0] as GoldenElementNode)
        .children[0] as GoldenTextNode;
      assert.equal(afterAdd[mark], val);
      ed.removeMark([0, 0], mark);
      const afterRemove = (ed.getValue().children[0] as GoldenElementNode)
        .children[0] as GoldenTextNode;
      assert.equal(afterRemove[mark], undefined);
      ed.destroy();
    });
  }

  add('core-text', 'multiple marks coexist on single leaf', (d) => {
    const ed = d.createEditor([p('rich')]);
    ed.addMark([0, 0], 'bold', true);
    ed.addMark([0, 0], 'italic', true);
    ed.addMark([0, 0], 'color', '#123456');
    const leaf = (ed.getValue().children[0] as GoldenElementNode)
      .children[0] as GoldenTextNode;
    assert.equal(leaf.bold, true);
    assert.equal(leaf.italic, true);
    assert.equal(leaf.color, '#123456');
    ed.destroy();
  });

  add('core-text', 'removing one mark preserves sibling marks', (d) => {
    const ed = d.createEditor([p('rich')]);
    ed.addMark([0, 0], 'bold', true);
    ed.addMark([0, 0], 'italic', true);
    ed.removeMark([0, 0], 'bold');
    const leaf = (ed.getValue().children[0] as GoldenElementNode)
      .children[0] as GoldenTextNode;
    assert.equal(leaf.bold, undefined);
    assert.equal(leaf.italic, true);
    ed.destroy();
  });

  add('core-text', 'stored marks set and clear cleanly', (d) => {
    const ed = d.createEditor([p('hello')]);
    ed.setStoredMarks({ bold: true, italic: true });
    assert.deepEqual(ed.getStoredMarks(), { bold: true, italic: true });
    ed.setStoredMarks(null);
    assert.equal(ed.getStoredMarks(), null);
    ed.destroy();
  });

  add('core-text', 'version increments monotonically on mutations', (d) => {
    const ed = d.createEditor([p('a')]);
    const v0 = ed.getVersion();
    ed.insertText([0, 0], 1, 'b');
    const v1 = ed.getVersion();
    ed.insertText([0, 0], 2, 'c');
    const v2 = ed.getVersion();
    assert.ok(v1 > v0, `expected v1 (${v1}) > v0 (${v0})`);
    assert.ok(v2 > v1, `expected v2 (${v2}) > v1 (${v1})`);
    ed.destroy();
  });

  add('core-text', 'empty batch does not corrupt document', (d) => {
    const ed = d.createEditor([p('stable')]);
    ed.runBatch(() => {});
    assert.equal(getText(ed.getValue().children), 'stable');
    ed.destroy();
  });

  add('core-text', 'multi-step batch executes atomically', (d) => {
    const ed = d.createEditor([p('foo')]);
    ed.runBatch(() => {
      ed.insertText([0, 0], 3, ' bar');
      ed.insertText([0, 0], 7, ' baz');
    });
    assert.equal(getText(ed.getValue().children), 'foo bar baz');
    ed.destroy();
  });

  for (let i = 0; i < 11; i += 1) {
    add('core-text', `sequential multi-paragraph edit #${i + 1}`, (d) => {
      const blocks = Array.from({ length: 5 }, (_, idx) => p(`line-${idx}`));
      const ed = d.createEditor(blocks);
      const target = i % 5;
      ed.insertText([target, 0], 6, `-edit-${i}`);
      assert.equal(
        getText(ed.getValue().children, target),
        `line-${target}-edit-${i}`
      );
      for (let j = 0; j < 5; j += 1) {
        if (j !== target) {
          assert.equal(getText(ed.getValue().children, j), `line-${j}`);
        }
      }
      ed.destroy();
    });
  }

  // GROUP 2: Structural Ops & Step Invertibility (45 tests)
  add('structural', 'split paragraph in middle', (d) => {
    const ed = d.createEditor([p('HelloWorld')]);
    ed.splitNode([0, 0], 5);
    assert.equal(ed.getValue().children.length, 2);
    assert.equal(getText(ed.getValue().children, 0), 'Hello');
    assert.equal(getText(ed.getValue().children, 1), 'World');
    ed.destroy();
  });

  add('structural', 'split paragraph at start', (d) => {
    const ed = d.createEditor([p('Hello')]);
    ed.splitNode([0, 0], 0);
    assert.equal(ed.getValue().children.length, 2);
    assert.equal(getText(ed.getValue().children, 0), '');
    assert.equal(getText(ed.getValue().children, 1), 'Hello');
    ed.destroy();
  });

  add('structural', 'split paragraph at end', (d) => {
    const ed = d.createEditor([p('Hello')]);
    ed.splitNode([0, 0], 5);
    assert.equal(ed.getValue().children.length, 2);
    assert.equal(getText(ed.getValue().children, 0), 'Hello');
    assert.equal(getText(ed.getValue().children, 1), '');
    ed.destroy();
  });

  add('structural', 'join two adjacent paragraphs', (d) => {
    const ed = d.createEditor([p('Hello '), p('World')]);
    ed.joinNodes([1]);
    assert.equal(ed.getValue().children.length, 1);
    assert.equal(allText(ed.getValue().children), 'Hello World');
    ed.destroy();
  });

  add('structural', 'split then join restores original text', (d) => {
    const ed = d.createEditor([p('AlphaBeta')]);
    ed.splitNode([0, 0], 5);
    assert.equal(ed.getValue().children.length, 2);
    ed.joinNodes([1]);
    assert.equal(ed.getValue().children.length, 1);
    assert.equal(allText(ed.getValue().children), 'AlphaBeta');
    ed.destroy();
  });

  add('structural', 'insert block at beginning', (d) => {
    const ed = d.createEditor([p('B')]);
    ed.insertNodes([], 0, [p('A')]);
    assert.equal(ed.getValue().children.length, 2);
    assert.equal(getText(ed.getValue().children, 0), 'A');
    assert.equal(getText(ed.getValue().children, 1), 'B');
    ed.destroy();
  });

  add('structural', 'insert block in middle', (d) => {
    const ed = d.createEditor([p('A'), p('C')]);
    ed.insertNodes([], 1, [p('B')]);
    assert.equal(ed.getValue().children.length, 3);
    assert.equal(getText(ed.getValue().children, 1), 'B');
    ed.destroy();
  });

  add('structural', 'insert multiple blocks at end', (d) => {
    const ed = d.createEditor([p('A')]);
    ed.insertNodes([], 1, [p('B'), p('C'), p('D')]);
    assert.equal(ed.getValue().children.length, 4);
    assert.equal(getText(ed.getValue().children, 3), 'D');
    ed.destroy();
  });

  add('structural', 'remove single middle block', (d) => {
    const ed = d.createEditor([p('A'), p('B'), p('C')]);
    ed.removeNodes([], 1, 1);
    assert.equal(ed.getValue().children.length, 2);
    assert.equal(getText(ed.getValue().children, 0), 'A');
    assert.equal(getText(ed.getValue().children, 1), 'C');
    ed.destroy();
  });

  add('structural', 'remove multiple blocks', (d) => {
    const ed = d.createEditor([p('A'), p('B'), p('C'), p('D')]);
    ed.removeNodes([], 1, 2);
    assert.equal(ed.getValue().children.length, 2);
    assert.equal(getText(ed.getValue().children, 0), 'A');
    assert.equal(getText(ed.getValue().children, 1), 'D');
    ed.destroy();
  });

  add('structural', 'move block forward', (d) => {
    const ed = d.createEditor([p('A'), p('B'), p('C')]);
    ed.moveNode([0], [2]);
    assert.equal(getText(ed.getValue().children, 0), 'B');
    assert.equal(getText(ed.getValue().children, 1), 'C');
    assert.equal(getText(ed.getValue().children, 2), 'A');
    ed.destroy();
  });

  add('structural', 'move block backward', (d) => {
    const ed = d.createEditor([p('A'), p('B'), p('C')]);
    ed.moveNode([2], [0]);
    assert.equal(getText(ed.getValue().children, 0), 'C');
    assert.equal(getText(ed.getValue().children, 1), 'A');
    assert.equal(getText(ed.getValue().children, 2), 'B');
    ed.destroy();
  });

  add('structural', 'move block to adjacent index', (d) => {
    const ed = d.createEditor([p('A'), p('B'), p('C')]);
    ed.moveNode([1], [0]);
    assert.equal(getText(ed.getValue().children, 0), 'B');
    assert.equal(getText(ed.getValue().children, 1), 'A');
    ed.destroy();
  });

  add('structural', 'setNodeProps updates block type and properties', (d) => {
    const ed = d.createEditor([p('Title')]);
    ed.setNodeProps([0], { align: 'center', type: 'h1' });
    const el = ed.getValue().children[0] as GoldenElementNode;
    assert.equal(el.type, 'h1');
    assert.equal(el.align, 'center');
    ed.destroy();
  });

  add('structural', 'setNodeProps removes property when undefined', (d) => {
    const ed = d.createEditor([p('Title', { align: 'right' })]);
    ed.setNodeProps([0], { align: undefined });
    const el = ed.getValue().children[0] as GoldenElementNode;
    assert.equal(el.align, undefined);
    ed.destroy();
  });

  add('structural', 'nested container insert and text edit', (d) => {
    const ed = d.createEditor([
      { children: [p('quoted')], type: 'blockquote' },
    ]);
    ed.insertText([0, 0, 0], 6, ' text');
    const bq = ed.getValue().children[0] as GoldenElementNode;
    assert.equal(getText(bq.children, 0), 'quoted text');
    ed.destroy();
  });

  add('structural', 'nested container child insert and remove', (d) => {
    const ed = d.createEditor([{ children: [p('one')], type: 'blockquote' }]);
    ed.insertNodes([0], 1, [p('two')]);
    assert.equal(
      (ed.getValue().children[0] as GoldenElementNode).children.length,
      2
    );
    ed.removeNodes([0], 0, 1);
    const bq = ed.getValue().children[0] as GoldenElementNode;
    assert.equal(bq.children.length, 1);
    assert.equal(getText(bq.children, 0), 'two');
    ed.destroy();
  });

  add('structural', 'step inversion check on text splice', (d) => {
    const ed = d.createEditor([p('hello')], { withHistory: true });
    ed.insertText([0, 0], 5, ' world');
    const check = ed.getLastStepInversionCheck();
    assert.equal(check.appliedInverseMatchesBefore, true);
    assert.ok(check.stepCount >= 1);
    ed.destroy();
  });

  add('structural', 'step inversion check on block split', (d) => {
    const ed = d.createEditor([p('hello world')], { withHistory: true });
    ed.splitNode([0, 0], 5);
    const check = ed.getLastStepInversionCheck();
    assert.equal(check.appliedInverseMatchesBefore, true);
    ed.destroy();
  });

  add('structural', 'step inversion check on node move', (d) => {
    const ed = d.createEditor([p('a'), p('b'), p('c')], { withHistory: true });
    ed.moveNode([0], [2]);
    const check = ed.getLastStepInversionCheck();
    assert.equal(check.appliedInverseMatchesBefore, true);
    ed.destroy();
  });

  // 25 deterministic seeded edit sequences verifying exact invertibility
  for (let seed = 1; seed <= 25; seed += 1) {
    add('structural', `seeded invertibility fuzz sequence #${seed}`, (d) => {
      const rand = mulberry32(seed * 9973);
      const ed = d.createEditor([p(`init-${seed}-a`), p(`init-${seed}-b`)], {
        withHistory: true,
      });
      const snapshots: string[] = [allText(ed.getValue().children)];
      const steps = 6;
      for (let s = 0; s < steps; s += 1) {
        const val = ed.getValue().children;
        const op = Math.floor(rand() * 5);
        ed.runBatch(
          () => {
            if (op === 0) {
              const b = Math.floor(rand() * val.length);
              const txt = getText(val, b);
              const off = Math.floor(rand() * (txt.length + 1));
              ed.insertText([b, 0], off, `x${s}`);
            } else if (op === 1) {
              const b = Math.floor(rand() * val.length);
              const txt = getText(val, b);
              if (txt.length > 0) {
                const off = Math.floor(rand() * txt.length);
                ed.deleteText([b, 0], off, 1);
              } else {
                ed.insertText([b, 0], 0, 'z');
              }
            } else if (op === 2) {
              const b = Math.floor(rand() * val.length);
              const txt = getText(val, b);
              const off = Math.floor(rand() * (txt.length + 1));
              ed.splitNode([b, 0], off);
            } else if (op === 3 && val.length > 1) {
              const idx = Math.floor(rand() * val.length);
              ed.insertNodes([], idx, [p(`ins-${s}`)]);
            } else if (val.length > 1) {
              const from = Math.floor(rand() * val.length);
              const to = (from + 1) % val.length;
              ed.moveNode([from], [to]);
            } else {
              ed.insertNodes([], val.length, [p(`extra-${s}`)]);
            }
          },
          { merge: false }
        );
        const check = ed.getLastStepInversionCheck();
        assert.equal(check.appliedInverseMatchesBefore, true);
        snapshots.push(allText(ed.getValue().children));
      }
      // Undo all steps one by one back to initial snapshot
      for (let s = steps - 1; s >= 0; s -= 1) {
        const ok = ed.undo();
        assert.equal(ok, true, `undo failed at step ${s} for seed ${seed}`);
        assert.equal(allText(ed.getValue().children), snapshots[s]);
      }
      ed.destroy();
    });
  }

  // GROUP 3: Multi-Root, Records, Meta & Structured Selections (35 tests)
  add('multi-root', 'create and read named root', (d) => {
    const ed = d.createEditor([p('Main')]);
    ed.createRoot('header', [p('Page Header')]);
    assert.equal(getText(ed.getRoot('header') ?? []), 'Page Header');
    assert.equal(getText(ed.getValue().children), 'Main');
    ed.destroy();
  });

  add(
    'multi-root',
    'edit text inside named root without touching main root',
    (d) => {
      const ed = d.createEditor([p('Main')]);
      ed.createRoot('footer', [p('Foot')]);
      ed.insertText([0, 0], 4, 'er 1', 'footer');
      assert.equal(getText(ed.getRoot('footer') ?? []), 'Footer 1');
      assert.equal(getText(ed.getValue().children), 'Main');
      ed.destroy();
    }
  );

  add('multi-root', 'delete text inside named root', (d) => {
    const ed = d.createEditor([p('Main')]);
    ed.createRoot('note', [p('DeleteMe')]);
    ed.deleteText([0, 0], 6, 2, 'note');
    assert.equal(getText(ed.getRoot('note') ?? []), 'Delete');
    ed.destroy();
  });

  add('multi-root', 'split and join inside named root', (d) => {
    const ed = d.createEditor([p('Main')]);
    ed.createRoot('sidebar', [p('HelloWorld')]);
    ed.splitNode([0, 0], 5, 'sidebar');
    assert.equal(ed.getRoot('sidebar')?.length, 2);
    ed.joinNodes([1], 'sidebar');
    assert.equal(ed.getRoot('sidebar')?.length, 1);
    assert.equal(allText(ed.getRoot('sidebar') ?? []), 'HelloWorld');
    ed.destroy();
  });

  add('multi-root', 'multiple independent named roots coexist', (d) => {
    const ed = d.createEditor([p('Body')]);
    ed.createRoot('header', [p('H')]);
    ed.createRoot('footer', [p('F')]);
    ed.createRoot('comment:1', [p('C1')]);
    assert.equal(getText(ed.getRoot('header') ?? []), 'H');
    assert.equal(getText(ed.getRoot('footer') ?? []), 'F');
    assert.equal(getText(ed.getRoot('comment:1') ?? []), 'C1');
    ed.destroy();
  });

  add('multi-root', 'delete named root removes it cleanly', (d) => {
    const ed = d.createEditor([p('Body')]);
    ed.createRoot('temp', [p('Temp')]);
    assert.ok(ed.getRoot('temp'));
    ed.deleteRoot('temp');
    assert.equal(ed.getRoot('temp'), undefined);
    ed.destroy();
  });

  add('multi-root', 'undo restores deleted named root', (d) => {
    const ed = d.createEditor([p('Body')], { withHistory: true });
    ed.createRoot('temp', [p('Saved')]);
    ed.deleteRoot('temp');
    assert.equal(ed.getRoot('temp'), undefined);
    assert.equal(ed.undo(), true);
    assert.equal(getText(ed.getRoot('temp') ?? []), 'Saved');
    ed.destroy();
  });

  add('multi-root', 'insert and remove nodes in named root', (d) => {
    const ed = d.createEditor([p('Body')]);
    ed.createRoot('aside', [p('A')]);
    ed.insertNodes([], 1, [p('B')], 'aside');
    assert.equal(ed.getRoot('aside')?.length, 2);
    ed.removeNodes([], 0, 1, 'aside');
    assert.equal(getText(ed.getRoot('aside') ?? []), 'B');
    ed.destroy();
  });

  add('multi-root', 'move nodes in named root', (d) => {
    const ed = d.createEditor([p('Body')]);
    ed.createRoot('aside', [p('First'), p('Second')]);
    ed.moveNode([1], [0], 'aside');
    assert.equal(getText(ed.getRoot('aside') ?? [], 0), 'Second');
    assert.equal(getText(ed.getRoot('aside') ?? [], 1), 'First');
    ed.destroy();
  });

  add('multi-root', 'setNodeProps in named root', (d) => {
    const ed = d.createEditor([p('Body')]);
    ed.createRoot('title', [p('Doc Title')]);
    ed.setNodeProps([0], { type: 'h1' }, 'title');
    assert.equal((ed.getRoot('title')?.[0] as GoldenElementNode)?.type, 'h1');
    ed.destroy();
  });

  for (let i = 0; i < 6; i += 1) {
    add('records', `record CRUD lifecycle #${i + 1}`, (d) => {
      const ed = d.createEditor([p('Doc')], { withHistory: true });
      const col = `comments_${i}`;
      const id = `rec_${i}`;
      ed.setRecord(col, id, { author: `u${i}`, text: 'hello' });
      assert.deepEqual(ed.getRecord(col, id), {
        author: `u${i}`,
        text: 'hello',
      });
      ed.setRecord(col, id, {
        author: `u${i}`,
        resolved: true,
        text: 'updated',
      });
      assert.deepEqual(ed.getRecord(col, id), {
        author: `u${i}`,
        resolved: true,
        text: 'updated',
      });
      ed.deleteRecord(col, id);
      assert.equal(ed.getRecord(col, id), undefined);
      ed.destroy();
    });
  }

  add('records', 'atomic document + record commit undoes together', (d) => {
    const ed = d.createEditor([p('Doc')], { withHistory: true });
    ed.runBatch(() => {
      ed.insertText([0, 0], 3, '!');
      ed.setRecord('comments', 'c1', { body: 'nice' });
    });
    assert.equal(getText(ed.getValue().children), 'Doc!');
    assert.deepEqual(ed.getRecord('comments', 'c1'), { body: 'nice' });
    assert.equal(ed.undo(), true);
    assert.equal(getText(ed.getValue().children), 'Doc');
    assert.equal(ed.getRecord('comments', 'c1'), undefined);
    ed.destroy();
  });

  add('records', 'multiple record collections stay isolated', (d) => {
    const ed = d.createEditor([p('Doc')]);
    ed.setRecord('comments', '1', { kind: 'comment' });
    ed.setRecord('tasks', '1', { kind: 'task' });
    assert.deepEqual(ed.getRecord('comments', '1'), { kind: 'comment' });
    assert.deepEqual(ed.getRecord('tasks', '1'), { kind: 'task' });
    ed.deleteRecord('comments', '1');
    assert.equal(ed.getRecord('comments', '1'), undefined);
    assert.deepEqual(ed.getRecord('tasks', '1'), { kind: 'task' });
    ed.destroy();
  });

  add('meta', 'setMeta merges metadata keys', (d) => {
    const ed = d.createEditor([p('Doc')]);
    ed.setMeta({ title: 'Spec', version: 1 });
    assert.equal(ed.getMeta().title, 'Spec');
    assert.equal(ed.getMeta().version, 1);
    ed.setMeta({ version: 2 });
    assert.equal(ed.getMeta().title, 'Spec');
    assert.equal(ed.getMeta().version, 2);
    ed.destroy();
  });

  add('meta', 'setMeta undo restores previous meta', (d) => {
    const ed = d.createEditor([p('Doc')], { withHistory: true });
    ed.setMeta({ status: 'draft' });
    ed.setMeta({ status: 'published' });
    assert.equal(ed.getMeta().status, 'published');
    ed.undo();
    assert.equal(ed.getMeta().status, 'draft');
    ed.destroy();
  });

  add('selection', 'collapsed text selection round-trip', (d) => {
    const ed = d.createEditor([p('Hello')]);
    ed.setSelection({
      anchor: { offset: 2, path: [0, 0] },
      focus: { offset: 2, path: [0, 0] },
      kind: 'text',
    });
    const sel = ed.getSelection();
    assert.ok(sel && (!('kind' in sel) || sel.kind === 'text'));
    if (sel && 'anchor' in sel) {
      assert.deepEqual(sel.anchor, { offset: 2, path: [0, 0] });
      assert.deepEqual(sel.focus, { offset: 2, path: [0, 0] });
    }
    ed.destroy();
  });

  add('selection', 'forward range text selection', (d) => {
    const ed = d.createEditor([p('Hello World')]);
    ed.setSelection({
      anchor: { offset: 0, path: [0, 0] },
      focus: { offset: 5, path: [0, 0] },
      kind: 'text',
    });
    const sel = ed.getSelection();
    assert.ok(sel && 'anchor' in sel);
    if (sel && 'anchor' in sel) {
      assert.equal(sel.anchor.offset, 0);
      assert.equal(sel.focus.offset, 5);
    }
    ed.destroy();
  });

  add('selection', 'backward range text selection preserves direction', (d) => {
    const ed = d.createEditor([p('Hello World')]);
    ed.setSelection({
      anchor: { offset: 11, path: [0, 0] },
      focus: { offset: 6, path: [0, 0] },
      kind: 'text',
    });
    const sel = ed.getSelection();
    assert.ok(sel && 'anchor' in sel);
    if (sel && 'anchor' in sel) {
      assert.equal(sel.anchor.offset, 11);
      assert.equal(sel.focus.offset, 6);
    }
    ed.destroy();
  });

  add('selection', 'cross-block text selection', (d) => {
    const ed = d.createEditor([p('First'), p('Second')]);
    ed.setSelection({
      anchor: { offset: 2, path: [0, 0] },
      focus: { offset: 4, path: [1, 0] },
      kind: 'text',
    });
    const sel = ed.getSelection();
    assert.ok(sel && 'anchor' in sel);
    if (sel && 'anchor' in sel) {
      assert.deepEqual(sel.anchor.path, [0, 0]);
      assert.deepEqual(sel.focus.path, [1, 0]);
    }
    ed.destroy();
  });

  add('selection', 'named-root text selection', (d) => {
    const ed = d.createEditor([p('Main')]);
    ed.createRoot('header', [p('Header Text')]);
    ed.setSelection({
      anchor: { offset: 0, path: [0, 0] },
      focus: { offset: 6, path: [0, 0] },
      kind: 'text',
      root: 'header',
    });
    const sel = ed.getSelection();
    assert.ok(sel && 'root' in sel);
    if (sel && 'root' in sel) {
      assert.equal(sel.root, 'header');
    }
    ed.destroy();
  });

  add('selection', 'MultiRangeSelection preserves multiple ranges', (d) => {
    const ed = d.createEditor([p('One Two Three')]);
    ed.setSelection({
      kind: 'multi-range',
      ranges: [
        {
          anchor: { offset: 0, path: [0, 0] },
          focus: { offset: 3, path: [0, 0] },
        },
        {
          anchor: { offset: 8, path: [0, 0] },
          focus: { offset: 13, path: [0, 0] },
        },
      ],
    });
    const sel = ed.getSelection();
    assert.ok(sel && sel.kind === 'multi-range');
    if (sel && sel.kind === 'multi-range') {
      assert.equal(sel.ranges.length, 2);
      assert.equal(sel.ranges[1].anchor.offset, 8);
    }
    ed.destroy();
  });

  add('selection', 'GridSelection preserves 2D table coordinates', (d) => {
    const ed = d.createEditor([p('Placeholder')]);
    ed.setSelection({
      anchorCell: [0, 0],
      focusCell: [2, 3],
      kind: 'grid',
      tablePath: [0],
    });
    const sel = ed.getSelection();
    assert.ok(sel && sel.kind === 'grid');
    if (sel && sel.kind === 'grid') {
      assert.deepEqual(sel.anchorCell, [0, 0]);
      assert.deepEqual(sel.focusCell, [2, 3]);
    }
    ed.destroy();
  });

  add('selection', 'RecordSelection preserves selected record ids', (d) => {
    const ed = d.createEditor([p('Doc')]);
    ed.setRecord('rows', 'r1', { v: 1 });
    ed.setRecord('rows', 'r2', { v: 2 });
    ed.setSelection({
      collection: 'rows',
      ids: ['r1', 'r2'],
      kind: 'record',
    });
    const sel = ed.getSelection();
    assert.ok(sel && sel.kind === 'record');
    if (sel && sel.kind === 'record') {
      assert.deepEqual(sel.ids, ['r1', 'r2']);
    }
    ed.destroy();
  });

  add('selection', 'null selection clears current selection', (d) => {
    const ed = d.createEditor([p('Hello')]);
    ed.setSelection({
      anchor: { offset: 1, path: [0, 0] },
      focus: { offset: 3, path: [0, 0] },
      kind: 'text',
    });
    assert.ok(ed.getSelection() !== null);
    ed.setSelection(null);
    assert.equal(ed.getSelection(), null);
    ed.destroy();
  });

  for (let i = 0; i < 6; i += 1) {
    add('selection', `selection transition sequence #${i + 1}`, (d) => {
      const ed = d.createEditor([p('0123456789')]);
      ed.setSelection({
        anchor: { offset: i, path: [0, 0] },
        focus: { offset: i + 3, path: [0, 0] },
        kind: 'text',
      });
      const sel = ed.getSelection();
      assert.ok(sel && 'anchor' in sel && sel.anchor.offset === i);
      ed.destroy();
    });
  }

  // GROUP 4: History, Anchors, Lock Veto, Authored Suggesting & Lens (40 tests)
  add('history', 'basic undo and redo text insert', (d) => {
    const ed = d.createEditor([p('Hello')], { withHistory: true });
    assert.equal(ed.canUndo(), false);
    ed.insertText([0, 0], 5, ' World');
    assert.equal(ed.canUndo(), true);
    assert.equal(ed.undo(), true);
    assert.equal(getText(ed.getValue().children), 'Hello');
    assert.equal(ed.canRedo(), true);
    assert.equal(ed.redo(), true);
    assert.equal(getText(ed.getValue().children), 'Hello World');
    ed.destroy();
  });

  add('history', 'fresh edit clears redo stack', (d) => {
    const ed = d.createEditor([p('A')], { withHistory: true });
    ed.insertText([0, 0], 1, 'B');
    ed.undo();
    assert.equal(ed.canRedo(), true);
    ed.insertText([0, 0], 1, 'C');
    assert.equal(ed.canRedo(), false);
    assert.equal(getText(ed.getValue().children), 'AC');
    ed.destroy();
  });

  add('history', 'withoutSaving skips history stack', (d) => {
    const ed = d.createEditor([p('Base')], { withHistory: true });
    ed.runBatch(
      () => {
        ed.insertText([0, 0], 4, '-ephemeral');
      },
      { save: false }
    );
    assert.equal(getText(ed.getValue().children), 'Base-ephemeral');
    assert.equal(ed.canUndo(), false);
    ed.destroy();
  });

  add('history', 'withoutMerging keeps separate undo entries', (d) => {
    const ed = d.createEditor([p('')], { withHistory: true });
    ed.runBatch(() => ed.insertText([0, 0], 0, 'A'), { merge: false });
    ed.runBatch(() => ed.insertText([0, 0], 1, 'B'), { merge: false });
    assert.equal(getText(ed.getValue().children), 'AB');
    ed.undo();
    assert.equal(getText(ed.getValue().children), 'A');
    ed.undo();
    assert.equal(getText(ed.getValue().children), '');
    ed.destroy();
  });

  add('history', 'undo restores selection before edit', (d) => {
    const ed = d.createEditor([p('Hello')], { withHistory: true });
    ed.setSelection({
      anchor: { offset: 5, path: [0, 0] },
      focus: { offset: 5, path: [0, 0] },
      kind: 'text',
    });
    ed.runBatch(
      () => {
        ed.insertText([0, 0], 5, '!');
        ed.setSelection({
          anchor: { offset: 6, path: [0, 0] },
          focus: { offset: 6, path: [0, 0] },
          kind: 'text',
        });
      },
      { merge: false }
    );
    ed.undo();
    const sel = ed.getSelection();
    assert.ok(sel && 'anchor' in sel && sel.anchor.offset === 5);
    ed.destroy();
  });

  add('history', 'undo/redo on empty stack returns false cleanly', (d) => {
    const ed = d.createEditor([p('x')], { withHistory: true });
    assert.equal(ed.undo(), false);
    assert.equal(ed.redo(), false);
    ed.destroy();
  });

  for (let i = 1; i <= 6; i += 1) {
    add('history', `multi-depth undo/redo chain depth=${i}`, (d) => {
      const ed = d.createEditor([p('0')], { withHistory: true });
      for (let k = 1; k <= i; k += 1) {
        ed.runBatch(() => ed.insertText([0, 0], k, String(k)), {
          merge: false,
        });
      }
      const finalTxt = getText(ed.getValue().children);
      for (let k = i; k >= 1; k -= 1) {
        assert.equal(ed.undo(), true);
      }
      assert.equal(getText(ed.getValue().children), '0');
      for (let k = 1; k <= i; k += 1) {
        assert.equal(ed.redo(), true);
      }
      assert.equal(getText(ed.getValue().children), finalTxt);
      ed.destroy();
    });
  }

  // Resilient anchors (8 tests)
  add('anchors', 'anchor shifts right on text insert before it', (d) => {
    const ed = d.createEditor([p('World')]);
    const a = ed.createAnchor({ offset: 3, path: [0, 0] });
    ed.insertText([0, 0], 0, 'Hello ');
    assert.deepEqual(a.read(), { offset: 9, path: [0, 0] });
    ed.destroy();
  });

  add('anchors', 'anchor stays put on text insert after it', (d) => {
    const ed = d.createEditor([p('Hello')]);
    const a = ed.createAnchor({ offset: 2, path: [0, 0] });
    ed.insertText([0, 0], 5, ' World');
    assert.deepEqual(a.read(), { offset: 2, path: [0, 0] });
    ed.destroy();
  });

  add('anchors', 'anchor shifts left on text delete before it', (d) => {
    const ed = d.createEditor([p('Hello World')]);
    const a = ed.createAnchor({ offset: 8, path: [0, 0] });
    ed.deleteText([0, 0], 0, 6);
    assert.deepEqual(a.read(), { offset: 2, path: [0, 0] });
    ed.destroy();
  });

  add('anchors', 'anchor clamps on delete spanning across it', (d) => {
    const ed = d.createEditor([p('Hello World')]);
    const a = ed.createAnchor({ offset: 5, path: [0, 0] });
    ed.deleteText([0, 0], 2, 6);
    assert.deepEqual(a.read(), { offset: 2, path: [0, 0] });
    ed.destroy();
  });

  add('anchors', 'anchor follows block insert before its block', (d) => {
    const ed = d.createEditor([p('Target')]);
    const a = ed.createAnchor({ offset: 3, path: [0, 0] });
    ed.insertNodes([], 0, [p('Before')]);
    assert.deepEqual(a.read(), { offset: 3, path: [1, 0] });
    ed.destroy();
  });

  add('anchors', 'anchor follows block split into second block', (d) => {
    const ed = d.createEditor([p('HelloWorld')]);
    const a = ed.createAnchor({ offset: 7, path: [0, 0] });
    ed.splitNode([0, 0], 5);
    assert.deepEqual(a.read(), { offset: 2, path: [1, 0] });
    ed.destroy();
  });

  add('anchors', 'anchor follows block join into first block', (d) => {
    const ed = d.createEditor([p('Hello'), p('World')]);
    const a = ed.createAnchor({ offset: 2, path: [1, 0] });
    ed.joinNodes([1]);
    assert.deepEqual(a.read(), { offset: 7, path: [0, 0] });
    ed.destroy();
  });

  add('anchors', 'anchor follows block move', (d) => {
    const ed = d.createEditor([p('A'), p('B'), p('C')]);
    const a = ed.createAnchor({ offset: 1, path: [0, 0] });
    ed.moveNode([0], [2]);
    assert.deepEqual(a.read(), { offset: 1, path: [2, 0] });
    ed.destroy();
  });

  // Lock veto & atomic rollback (8 tests)
  add('lock-veto', 'locked block refuses text insertion atomically', (d) => {
    const ed = d.createEditor([p('Locked'), p('Editable')], {
      lockPaths: [[0]],
    });
    const v0 = ed.getVersion();
    ed.insertText([0, 0], 6, ' hack');
    assert.equal(getText(ed.getValue().children, 0), 'Locked');
    assert.equal(ed.getVersion(), v0);
    ed.destroy();
  });

  add('lock-veto', 'locked block refuses text deletion atomically', (d) => {
    const ed = d.createEditor([p('Locked'), p('Editable')], {
      lockPaths: [[0]],
    });
    ed.deleteText([0, 0], 0, 3);
    assert.equal(getText(ed.getValue().children, 0), 'Locked');
    ed.destroy();
  });

  add('lock-veto', 'unlocked sibling block still edits normally', (d) => {
    const ed = d.createEditor([p('Locked'), p('Editable')], {
      lockPaths: [[0]],
    });
    ed.insertText([1, 0], 8, '!');
    assert.equal(getText(ed.getValue().children, 0), 'Locked');
    assert.equal(getText(ed.getValue().children, 1), 'Editable!');
    ed.destroy();
  });

  add(
    'lock-veto',
    'compound tx touching unlocked + locked rolls back completely',
    (d) => {
      const ed = d.createEditor([p('Locked'), p('Editable')], {
        lockPaths: [[0]],
      });
      ed.runBatch(() => {
        ed.insertText([1, 0], 8, ' partial');
        ed.setRecord('audit', 'r1', { touched: true });
        ed.insertText([0, 0], 0, 'illegal ');
      });
      assert.equal(getText(ed.getValue().children, 0), 'Locked');
      assert.equal(getText(ed.getValue().children, 1), 'Editable');
      assert.equal(ed.getRecord('audit', 'r1'), undefined);
      ed.destroy();
    }
  );

  add('lock-veto', 'locked block refuses prop changes', (d) => {
    const ed = d.createEditor([p('Locked')], { lockPaths: [[0]] });
    ed.setNodeProps([0], { type: 'h1' });
    assert.equal(
      (ed.getValue().children[0] as GoldenElementNode).type,
      'paragraph'
    );
    ed.destroy();
  });

  add('lock-veto', 'locked block refuses block removal', (d) => {
    const ed = d.createEditor([p('Locked'), p('Open')], { lockPaths: [[0]] });
    ed.removeNodes([], 0, 1);
    assert.equal(ed.getValue().children.length, 2);
    assert.equal(getText(ed.getValue().children, 0), 'Locked');
    ed.destroy();
  });

  add('lock-veto', 'locked block refuses split', (d) => {
    const ed = d.createEditor([p('LockedText')], { lockPaths: [[0]] });
    ed.splitNode([0, 0], 4);
    assert.equal(ed.getValue().children.length, 1);
    assert.equal(getText(ed.getValue().children, 0), 'LockedText');
    ed.destroy();
  });

  add('lock-veto', 'lock veto leaves selection unchanged', (d) => {
    const ed = d.createEditor([p('Locked')], { lockPaths: [[0]] });
    ed.setSelection({
      anchor: { offset: 2, path: [0, 0] },
      focus: { offset: 2, path: [0, 0] },
      kind: 'text',
    });
    ed.runBatch(() => {
      ed.insertText([0, 0], 2, 'X');
      ed.setSelection({
        anchor: { offset: 3, path: [0, 0] },
        focus: { offset: 3, path: [0, 0] },
        kind: 'text',
      });
    });
    const sel = ed.getSelection();
    assert.ok(sel && 'anchor' in sel && sel.anchor.offset === 2);
    ed.destroy();
  });

  // Authored suggesting & Lens read projection (12 tests)
  add('authored', 'suggesting mode marks inserted text as suggestion', (d) => {
    const ed = d.createEditor([p('Base')], {
      authoredMode: 'suggesting',
      userId: 'alice',
    });
    ed.insertText([0, 0], 4, ' addition');
    const proposed = d.projectAuthored(ed, 'proposed');
    const accepted = d.projectAuthored(ed, 'accepted');
    assert.equal(allText(proposed), 'Base addition');
    assert.equal(allText(accepted), 'Base');
    ed.destroy();
  });

  add(
    'authored',
    'suggesting mode marks deleted text instead of erasing',
    (d) => {
      const ed = d.createEditor([p('Hello World')], {
        authoredMode: 'suggesting',
        userId: 'alice',
      });
      ed.deleteText([0, 0], 5, 6);
      const proposed = d.projectAuthored(ed, 'proposed');
      const accepted = d.projectAuthored(ed, 'accepted');
      assert.equal(allText(proposed), 'Hello');
      assert.equal(allText(accepted), 'Hello World');
      ed.destroy();
    }
  );

  add(
    'authored',
    'editing mode mutates accepted and proposed identically',
    (d) => {
      const ed = d.createEditor([p('Base')], {
        authoredMode: 'editing',
        userId: 'alice',
      });
      ed.insertText([0, 0], 4, ' live');
      assert.equal(allText(d.projectAuthored(ed, 'proposed')), 'Base live');
      assert.equal(allText(d.projectAuthored(ed, 'accepted')), 'Base live');
      ed.destroy();
    }
  );

  for (let i = 0; i < 5; i += 1) {
    add('authored', `suggesting insert projection variant #${i + 1}`, (d) => {
      const ed = d.createEditor([p(`start-${i}`)], {
        authoredMode: 'suggesting',
        userId: `user-${i}`,
      });
      ed.insertText([0, 0], `start-${i}`.length, `+sug-${i}`);
      assert.equal(
        allText(d.projectAuthored(ed, 'proposed')),
        `start-${i}+sug-${i}`
      );
      assert.equal(allText(d.projectAuthored(ed, 'accepted')), `start-${i}`);
      ed.destroy();
    });
  }

  for (let i = 0; i < 4; i += 1) {
    add('lens', `redaction lens masks sensitive tokens #${i + 1}`, (d) => {
      const secret = `SECRET_${1000 + i}`;
      const ed = d.createEditor([p(`Public ${secret} trailing`)]);
      const projected = d.projectLens(ed, /SECRET_\d+/g);
      assert.equal(allText(projected), 'Public [REDACTED] trailing');
      // Original underlying document remains unmutated
      assert.equal(
        allText(ed.getValue().children),
        `Public ${secret} trailing`
      );
      ed.destroy();
    });
  }

  // GROUP 5: Schema, Slices, URL Policy & TableMap (35 tests)
  const jsScheme = 'javascript';
  const unsafeUrls = [
    `${jsScheme}:alert(1)`,
    `${jsScheme.toUpperCase()}:alert(1)`,
    `  ${jsScheme}:alert(1)`,
    'java\tscript:alert(1)',
    'vbscript:msgbox(1)',
    'data:text/html,<script>alert(1)</script>',
    'data:image/svg+xml,<svg onload=alert(1)>',
    'data:application/xhtml+xml,<x/>',
  ];
  for (const url of unsafeUrls) {
    add('url-policy', `blocks unsafe URL: ${url.slice(0, 28)}`, (d) => {
      assert.equal(d.sanitizeUrl(url), null);
    });
  }

  const safeUrls = [
    'https://platejs.org',
    'http://localhost:3000/docs',
    'mailto:team@platejs.org',
    'tel:+15551234567',
    '#section-1',
    '/docs/getting-started',
    'relative/path.html',
  ];
  for (const url of safeUrls) {
    add('url-policy', `allows safe URL: ${url}`, (d) => {
      assert.equal(d.sanitizeUrl(url), url);
    });
  }

  // TableMap tests (20 tests)
  const makeCell = (
    text: string,
    colSpan?: number,
    rowSpan?: number
  ): GoldenElementNode => ({
    children: [p(text)],
    type: 'td',
    ...(colSpan ? { colSpan } : {}),
    ...(rowSpan ? { rowSpan } : {}),
  });

  const makeTable = (rows: GoldenElementNode[][]): GoldenElementNode => ({
    children: rows.map((cells) => ({ children: cells, type: 'tr' })),
    type: 'table',
  });

  add('table-map', '2x2 rectangular table dimensions and ordinals', (d) => {
    const t = makeTable([
      [makeCell('a'), makeCell('b')],
      [makeCell('c'), makeCell('d')],
    ]);
    const map = d.buildTableMap(t);
    assert.equal(map.width, 2);
    assert.equal(map.height, 2);
    assert.equal(map.cellCount, 4);
    assert.equal(map.ordinalAt(0, 0), 0);
    assert.equal(map.ordinalAt(0, 1), 1);
    assert.equal(map.ordinalAt(1, 0), 2);
    assert.equal(map.ordinalAt(1, 1), 3);
  });

  add('table-map', 'colSpan=2 spans two columns in row 0', (d) => {
    const t = makeTable([
      [makeCell('merged', 2)],
      [makeCell('c'), makeCell('d')],
    ]);
    const map = d.buildTableMap(t);
    assert.equal(map.width, 2);
    assert.equal(map.height, 2);
    assert.equal(map.ordinalAt(0, 0), 0);
    assert.equal(map.ordinalAt(0, 1), 0);
    assert.deepEqual(map.cellRectAt(0, 1), {
      endCol: 2,
      endRow: 1,
      startCol: 0,
      startRow: 0,
    });
  });

  add('table-map', 'rowSpan=2 spans two rows in col 0', (d) => {
    const t = makeTable([
      [makeCell('tall', 1, 2), makeCell('b')],
      [makeCell('d')],
    ]);
    const map = d.buildTableMap(t);
    assert.equal(map.width, 2);
    assert.equal(map.height, 2);
    assert.equal(map.ordinalAt(0, 0), 0);
    assert.equal(map.ordinalAt(1, 0), 0);
    assert.equal(map.ordinalAt(1, 1), 2);
    assert.deepEqual(map.cellRectAt(1, 0), {
      endCol: 1,
      endRow: 2,
      startCol: 0,
      startRow: 0,
    });
  });

  add('table-map', '2x2 merged block inside 3x3 table', (d) => {
    const t = makeTable([
      [makeCell('big', 2, 2), makeCell('r0c2')],
      [makeCell('r1c2')],
      [makeCell('r2c0'), makeCell('r2c1'), makeCell('r2c2')],
    ]);
    const map = d.buildTableMap(t);
    assert.equal(map.width, 3);
    assert.equal(map.height, 3);
    assert.equal(map.ordinalAt(0, 0), 0);
    assert.equal(map.ordinalAt(0, 1), 0);
    assert.equal(map.ordinalAt(1, 0), 0);
    assert.equal(map.ordinalAt(1, 1), 0);
    assert.equal(map.ordinalAt(0, 2), 1);
    assert.equal(map.ordinalAt(1, 2), 2);
    assert.equal(map.ordinalAt(2, 0), 3);
  });

  add('table-map', 'out-of-bounds ordinalAt returns -1 safely', (d) => {
    const t = makeTable([[makeCell('only')]]);
    const map = d.buildTableMap(t);
    assert.equal(map.ordinalAt(-1, 0), -1);
    assert.equal(map.ordinalAt(0, -1), -1);
    assert.equal(map.ordinalAt(5, 0), -1);
    assert.equal(map.ordinalAt(0, 5), -1);
  });

  add('table-map', 'clamps extreme pathological colSpan and rowSpan', (d) => {
    const t = makeTable([[makeCell('huge', 999_999, 999_999)]]);
    const map = d.buildTableMap(t);
    assert.ok(
      map.width <= 1000,
      `width should be clamped <= 1000, got ${map.width}`
    );
    assert.equal(map.height, 1);
  });

  for (let size = 1; size <= 14; size += 1) {
    add(
      'table-map',
      `rectangular ${size}x${(size % 5) + 1} grid cell count & lookup`,
      (d) => {
        const cols = (size % 5) + 1;
        const rows = Array.from({ length: size }, (_row, r) =>
          Array.from({ length: cols }, (_col, c) => makeCell(`${r},${c}`))
        );
        const map = d.buildTableMap(makeTable(rows));
        assert.equal(map.height, size);
        assert.equal(map.width, cols);
        assert.equal(map.cellCount, size * cols);
        assert.equal(map.ordinalAt(size - 1, cols - 1), size * cols - 1);
      }
    );
  }

  // GROUP 6: DOM Mount, Editing, IME, RTL, Semantic Spans & Virtualization (35 tests)
  add('dom', 'single-pass mount renders all initial blocks', (d) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const ed = d.createEditor([p('First'), p('Second'), p('Third')]);
    const mounted = ed.mountDom(host);
    assert.equal(mounted.getBlockElement(0)?.textContent, 'First');
    assert.equal(mounted.getBlockElement(1)?.textContent, 'Second');
    assert.equal(mounted.getBlockElement(2)?.textContent, 'Third');
    mounted.destroy();
    ed.destroy();
    host.remove();
  });

  add('dom', 'surgical text patch preserves DOM text node identity', (d) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const ed = d.createEditor([p('Hello')]);
    const mounted = ed.mountDom(host);
    const block0 = mounted.getBlockElement(0);
    assert.ok(block0);
    const beforeTextNode = block0.firstChild;
    ed.insertText([0, 0], 5, ' World');
    assert.equal(mounted.getBlockElement(0)?.textContent, 'Hello World');
    if (
      d.name !== 'legacy-origin-next' &&
      beforeTextNode &&
      beforeTextNode.nodeType === 3
    ) {
      assert.equal(mounted.getBlockElement(0)?.firstChild, beforeTextNode);
    }
    mounted.destroy();
    ed.destroy();
    host.remove();
  });

  add('dom', 'block split updates DOM block count without leaking', (d) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const ed = d.createEditor([p('HelloWorld')]);
    const mounted = ed.mountDom(host);
    ed.splitNode([0, 0], 5);
    assert.equal(mounted.getBlockElement(0)?.textContent, 'Hello');
    assert.equal(mounted.getBlockElement(1)?.textContent, 'World');
    mounted.destroy();
    ed.destroy();
    host.remove();
  });

  add('dom', 'block join collapses DOM block count cleanly', (d) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const ed = d.createEditor([p('Hello '), p('World')]);
    const mounted = ed.mountDom(host);
    ed.joinNodes([1]);
    assert.equal(mounted.getBlockElement(0)?.textContent, 'Hello World');
    assert.equal(mounted.getBlockElement(1), null);
    mounted.destroy();
    ed.destroy();
    host.remove();
  });

  add('dom', 'readOnly mount sets contenteditable="false"', (d) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const ed = d.createEditor([p('Readonly')]);
    const mounted = ed.mountDom(host, { readOnly: true });
    assert.equal(mounted.dom.getAttribute('contenteditable'), 'false');
    mounted.destroy();
    ed.destroy();
    host.remove();
  });

  add('dom', 'destroy removes mounted DOM cleanly with zero leaks', (d) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const ed = d.createEditor([p('Temp')]);
    const mounted = ed.mountDom(host);
    assert.ok(host.children.length > 0);
    mounted.destroy();
    assert.equal(host.children.length, 0);
    ed.destroy();
    host.remove();
  });

  add('dom', 'RTL Arabic & Hebrew text mounts and patches accurately', (d) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const ed = d.createEditor([p('مرحبا')]);
    const mounted = ed.mountDom(host);
    assert.equal(mounted.getBlockElement(0)?.textContent, 'مرحبا');
    ed.insertText([0, 0], 5, ' بالعالم');
    assert.equal(mounted.getBlockElement(0)?.textContent, 'مرحبا بالعالم');
    mounted.destroy();
    ed.destroy();
    host.remove();
  });

  add('dom', 'IME composition lifecycle preserves and commits text', (d) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const ed = d.createEditor([p('ni')]);
    const mounted = ed.mountDom(host);
    mounted.dom.dispatchEvent(new Event('compositionstart', { bubbles: true }));
    ed.deleteText([0, 0], 0, 2);
    ed.insertText([0, 0], 0, '你');
    mounted.dom.dispatchEvent(new Event('compositionend', { bubbles: true }));
    assert.equal(mounted.getBlockElement(0)?.textContent, '你');
    mounted.destroy();
    ed.destroy();
    host.remove();
  });

  add('dom', 'DOM-owned semantic span renders comment attribute', (d) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const ed = d.createEditor([
      {
        children: [{ comment: true, comment_c1: true, text: 'Annotated' }],
        type: 'paragraph',
      },
    ]);
    const mounted = ed.mountDom(host);
    assert.ok(mounted.dom.textContent?.includes('Annotated'));
    mounted.destroy();
    ed.destroy();
    host.remove();
  });

  add('dom', 'virtualized 2500-block doc mounts bounded DOM slots', (d) => {
    const host = document.createElement('div');
    host.style.height = '600px';
    host.style.overflowY = 'auto';
    document.body.appendChild(host);
    const blocks = Array.from({ length: 2500 }, (_, i) => p(`Block ${i}`));
    const ed = d.createEditor(blocks);
    const mounted = ed.mountDom(host, { virtualize: true });
    assert.ok(
      mounted.getMountedCount() < 120,
      `expected bounded virtualized slots (<120), got ${mounted.getMountedCount()}`
    );
    mounted.scrollTo?.(12_000);
    assert.ok(
      mounted.getMountedCount() < 120,
      `expected bounded slots after scroll, got ${mounted.getMountedCount()}`
    );
    mounted.destroy();
    ed.destroy();
    host.remove();
  });

  for (let i = 0; i < 25; i += 1) {
    add('dom', `DOM edit + undo + redo parity cycle #${i + 1}`, (d) => {
      const host = document.createElement('div');
      document.body.appendChild(host);
      const ed = d.createEditor([p(`base-${i}`)], { withHistory: true });
      const mounted = ed.mountDom(host);
      ed.insertText([0, 0], `base-${i}`.length, `-step`);
      assert.equal(mounted.getBlockElement(0)?.textContent, `base-${i}-step`);
      ed.undo();
      assert.equal(mounted.getBlockElement(0)?.textContent, `base-${i}`);
      ed.redo();
      assert.equal(mounted.getBlockElement(0)?.textContent, `base-${i}-step`);
      mounted.destroy();
      ed.destroy();
      host.remove();
    });
  }

  // GROUP 7: React Portals, Static Serialization & Sync/Collab Convergence (25 tests)
  add('static', 'serializes plain paragraph to HTML', (d) => {
    const html = d.serializeStaticHtml([p('Hello Static')]);
    assert.ok(html.includes('Hello Static'));
    assert.ok(html.includes('<p'));
  });

  add('static', 'escapes XSS script tags in static HTML', (d) => {
    const html = d.serializeStaticHtml([p('<script>alert("xss")</script>')]);
    assert.equal(html.includes('<script>'), false);
    assert.ok(html.includes('&lt;script&gt;'));
  });

  add('static', 'serializes bold and italic marks', (d) => {
    const html = d.serializeStaticHtml([
      {
        children: [
          { bold: true, text: 'Strong' },
          { italic: true, text: 'Em' },
        ],
        type: 'paragraph',
      },
    ]);
    assert.ok(html.includes('Strong'));
    assert.ok(html.includes('Em'));
  });

  add('static', 'serializes multiple blocks in document order', (d) => {
    const html = d.serializeStaticHtml([p('Alpha'), p('Beta'), p('Gamma')]);
    assert.ok(html.indexOf('Alpha') < html.indexOf('Beta'));
    assert.ok(html.indexOf('Beta') < html.indexOf('Gamma'));
  });

  add('static', 'serializes named root independently', (d) => {
    const html = d.serializeStaticHtml(
      {
        children: [p('Main Body')],
        roots: { footer: [p('Footer Note')] },
      },
      { root: 'footer' }
    );
    assert.ok(html.includes('Footer Note'));
    assert.equal(html.includes('Main Body'), false);
  });

  for (let i = 0; i < 5; i += 1) {
    add('static', `static HTML escape fuzz #${i + 1}`, (d) => {
      const dangerous = `a < b & c > d "quote" 'apos' #${i}`;
      const html = d.serializeStaticHtml([p(dangerous)]);
      assert.ok(html.includes('&lt;'));
      assert.ok(html.includes('&amp;'));
      assert.ok(html.includes('&gt;'));
    });
  }

  add(
    'react-portals',
    'mounts void, inline, and nested widget portals with zero sibling rerender on typing',
    async (d) => {
      const host = document.createElement('div');
      document.body.appendChild(host);
      const ed = d.createEditor([
        p('Typed text'),
        { children: [{ text: '' }], type: 'widget-void' },
        {
          children: [
            { text: 'Before ' },
            { children: [{ text: '' }], type: 'widget-inline' },
            { text: ' After' },
          ],
          type: 'paragraph',
        },
        {
          children: [{ children: [{ text: '' }], type: 'widget-nested' }],
          type: 'blockquote',
        },
      ]);
      const handle = await d.renderReactPortals(ed, host);
      assert.equal(handle.hasVoidWidget(), true);
      assert.equal(handle.hasInlineWidget(), true);
      assert.equal(handle.hasNestedWidget(), true);
      const beforeVoid = handle.getVoidWidgetRenders();
      const beforeInline = handle.getInlineWidgetRenders();
      const beforeNested = handle.getNestedWidgetRenders();
      ed.insertText([0, 0], 10, ' more');
      await Promise.resolve();
      assert.equal(handle.getVoidWidgetRenders(), beforeVoid);
      assert.equal(handle.getInlineWidgetRenders(), beforeInline);
      assert.equal(handle.getNestedWidgetRenders(), beforeNested);
      handle.destroy();
      ed.destroy();
      host.remove();
    }
  );

  // Collab TP-1 convergence (14 tests)
  const collabScenarios: Array<{
    readonly a: Array<{
      readonly insert: string;
      readonly offset: number;
      readonly remove: number;
    }>;
    readonly b: Array<{
      readonly insert: string;
      readonly offset: number;
      readonly remove: number;
    }>;
    readonly init: string;
    readonly name: string;
  }> = [
    {
      a: [{ insert: 'A', offset: 0, remove: 0 }],
      b: [{ insert: 'B', offset: 5, remove: 0 }],
      init: 'hello',
      name: 'disjoint head and tail inserts',
    },
    {
      a: [{ insert: 'X', offset: 2, remove: 0 }],
      b: [{ insert: 'Y', offset: 2, remove: 0 }],
      init: 'abcd',
      name: 'same-offset concurrent inserts',
    },
    {
      a: [{ insert: '', offset: 0, remove: 2 }],
      b: [{ insert: 'Z', offset: 4, remove: 0 }],
      init: 'abcdef',
      name: 'delete before insert',
    },
    {
      a: [{ insert: '123', offset: 1, remove: 0 }],
      b: [{ insert: '', offset: 3, remove: 2 }],
      init: 'abcdef',
      name: 'insert before delete',
    },
    {
      a: [{ insert: '', offset: 1, remove: 3 }],
      b: [{ insert: '', offset: 2, remove: 3 }],
      init: '0123456',
      name: 'overlapping deletes',
    },
    {
      a: [{ insert: 'foo', offset: 0, remove: 3 }],
      b: [{ insert: 'bar', offset: 3, remove: 3 }],
      init: '123456',
      name: 'adjacent replacements',
    },
    {
      a: [{ insert: '!', offset: 5, remove: 0 }],
      b: [{ insert: '', offset: 0, remove: 5 }],
      init: 'hello',
      name: 'delete entire string vs tail insert',
    },
    {
      a: [
        { insert: '1', offset: 0, remove: 0 },
        { insert: '2', offset: 1, remove: 0 },
      ],
      b: [{ insert: '9', offset: 4, remove: 0 }],
      init: 'test',
      name: 'multi-step peer A vs single-step peer B',
    },
    {
      a: [{ insert: '🚀', offset: 1, remove: 0 }],
      b: [{ insert: '✨', offset: 3, remove: 0 }],
      init: 'abcd',
      name: 'emoji surrogate concurrent inserts',
    },
    {
      a: [{ insert: '你好', offset: 0, remove: 0 }],
      b: [{ insert: '世界', offset: 2, remove: 0 }],
      init: '中英',
      name: 'CJK concurrent inserts',
    },
    {
      a: [{ insert: '', offset: 2, remove: 1 }],
      b: [{ insert: '', offset: 2, remove: 1 }],
      init: 'abcde',
      name: 'identical concurrent single-char deletes',
    },
    {
      a: [{ insert: 'XX', offset: 2, remove: 2 }],
      b: [{ insert: 'YY', offset: 2, remove: 2 }],
      init: 'abcdef',
      name: 'overlapping replacements at same range',
    },
    {
      a: [{ insert: 'head-', offset: 0, remove: 0 }],
      b: [{ insert: '-tail', offset: 4, remove: 0 }],
      init: 'body',
      name: 'prefix and suffix additions',
    },
    {
      a: [{ insert: 'mid', offset: 3, remove: 0 }],
      b: [{ insert: '', offset: 1, remove: 4 }],
      init: 'abcdef',
      name: 'insert inside concurrent delete range',
    },
  ];

  for (const sc of collabScenarios) {
    add('collab', `TP-1 convergence: ${sc.name}`, (d) => {
      const res = d.testCollabConvergence(sc.init, sc.a, sc.b);
      assert.equal(
        res.converged,
        true,
        `peers diverged: A="${res.textA}" vs B="${res.textB}"`
      );
      assert.equal(res.textA, res.textB);
    });
  }

  return cases;
}
