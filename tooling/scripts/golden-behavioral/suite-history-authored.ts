import assert from 'node:assert/strict';

import { type AddGoldenCase, allText, getText, p } from './helpers';
import type { GoldenElementNode } from './types';

export function registerHistoryAuthoredGoldenCases(add: AddGoldenCase): void {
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
    ed.setNodeProps([0], { level: 1, type: 'heading' });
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
}
