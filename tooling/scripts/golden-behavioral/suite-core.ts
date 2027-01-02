import assert from 'node:assert/strict';

import { type AddGoldenCase, allText, getText, mulberry32, p } from './helpers';
import type { GoldenElementNode, GoldenTextNode } from './types';

export function registerCoreGoldenCases(add: AddGoldenCase): void {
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
    ['script', 'sup'],
    ['script', 'sub'],
    ['color', '#ff0000'],
    ['backgroundColor', '#ffff00'],
    ['highlight', true],
  ] as const;

  for (const [mark, val] of markCases) {
    add('core-text', `apply and remove leaf mark: ${mark} ${val}`, (d) => {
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
    ed.setNodeProps([0], { align: 'center', level: 1, type: 'heading' });
    const el = ed.getValue().children[0] as GoldenElementNode;
    assert.equal(el.type, 'heading');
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
}
