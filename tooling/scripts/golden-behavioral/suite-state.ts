import assert from 'node:assert/strict';

import { type AddGoldenCase, allText, getText, p } from './helpers';
import type { GoldenElementNode } from './types';

export function registerStateGoldenCases(add: AddGoldenCase): void {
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
}
