import assert from 'node:assert/strict';

import {
  createEditor,
  createEditorView,
  defineIndex,
  definePlugin,
  defineRecordSet,
  defineStateField,
  type Descendant,
  type EditorBranchCheckpoint,
  type EditorDocumentValue,
  isEditorBranch,
  property,
  schema,
} from '../src';
import { createAuthoredPlugin } from '../src/authored/authored';
import { registerEditorDraftGuard } from '../src/core/document-recorder';
import { createMemoryOutboxStore } from '../src/sync/client/browser';
import { sync } from '../src/sync/plugin';
import {
  createSyncServer,
  loopbackTransport,
  memoryStorage,
} from '../src/sync/server/index';
import { createMemoryLocks } from '../src/sync/wire/locks';
import { assertCalibration, assertReached } from './oracle-assertions';

const args = process.argv.slice(2);
const isLight = args.includes('--light');
const seedFlag = args.find((arg) => arg.startsWith('--seed='));
const caseFlag = args.find((arg) => arg.startsWith('--case='));
const selectedSeed = seedFlag ? Number(seedFlag.slice('--seed='.length)) : null;
const selectedCase = caseFlag ? caseFlag.slice('--case='.length) : null;

const createRng = (initialSeed: number) => {
  let state = initialSeed >>> 0 || 1;

  return {
    int: (maxExclusive: number) => {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;

      return (state >>> 0) % maxExclusive;
    },
    pick: <T>(items: readonly T[]): T => {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;

      return items[(state >>> 0) % items.length];
    },
  };
};

const tasksSet = defineRecordSet('tasks', {
  fields: {
    done: property.boolean({ default: false }),
    priority: property.number({ default: 1 }),
    tags: property.set(property.string(), { default: [] }),
    title: property.string({ default: '' }),
  },
  mutable: true,
});

const notesSet = defineRecordSet('notes', {
  fields: {
    body: property.string({ default: '' }),
  },
});

const localCounterField = defineStateField<number>({
  collab: 'local',
  initial: 0,
  key: 'branchInv.localCounter',
  persist: {
    decode: (value) => (typeof value === 'number' ? value : 0),
    encode: (value) => value,
    version: 1,
  },
});

const sharedTitleField = defineStateField<string>({
  collab: 'shared',
  initial: 'Untitled',
  key: 'branchInv.sharedTitle',
  persist: {
    decode: (value) => (typeof value === 'string' ? value : 'Untitled'),
    encode: (value) => value,
    version: 1,
  },
});

const summaryIndex = defineIndex('branchInv.summary', {
  compute: (ctx) => {
    let chars = 0;

    for (const entry of ctx.nodes.byType('p')) {
      chars += ctx.text.content(entry.node).length;
    }

    const taskCount = ctx.records.ids(tasksSet).length;

    return `${chars}:${taskCount}`;
  },
});

const oracleSummary = (doc: EditorDocumentValue): string => {
  let chars = 0;

  for (const node of doc.children) {
    if ('type' in node && node.type === 'p' && 'children' in node) {
      for (const child of node.children) {
        if ('text' in child) chars += child.text.length;
      }
    }
  }

  const tasks = doc.records?.tasks;
  const taskCount = tasks ? Object.keys(tasks).length : 0;

  return `${chars}:${taskCount}`;
};

const textsOf = (doc: EditorDocumentValue): string[] =>
  doc.children.map((node) =>
    'children' in node
      ? node.children
          .map((child) => ('text' in child ? child.text : ''))
          .join('')
      : ''
  );

const createInvEditor = (initialValue?: readonly Descendant[]) => {
  const envPlugin = definePlugin('branchInvEnv', {
    schema: {
      elements: {
        p: schema.element.textBlock({
          properties: {
            align: property.string(),
            indent: property.number(),
          },
        }),
      },
      records: {
        notes: notesSet,
        tasks: tasksSet,
      },
    },
    stateFields: [localCounterField, sharedTitleField],
  });

  return createEditor({
    initialValue: initialValue ?? [
      { children: [{ text: 'Alpha one' }], id: 'p1', type: 'p' },
      { children: [{ text: 'Beta two' }], id: 'p2', type: 'p' },
      { children: [{ text: 'Gamma three' }], id: 'p3', type: 'p' },
    ],
    plugins: [envPlugin],
  });
};

const runCuratedIsolationAndSharing = () => {
  const editor = createInvEditor();
  const baseVal = editor.read.value();
  const branch = editor.branch();

  assert.equal(isEditorBranch(branch), true);
  assert.equal(isEditorBranch(editor), false);
  assert.equal(branch.read.value().children[0], baseVal.children[0]);
  assert.equal(branch.read.value().children[1], baseVal.children[1]);

  branch.update((tx) => {
    tx.text.insert('X ', { at: { offset: 0, path: [0, 0] } });
  });

  assert.deepEqual(textsOf(editor.read.value()), [
    'Alpha one',
    'Beta two',
    'Gamma three',
  ]);
  assert.equal(
    branch.read.value().children[1],
    editor.read.value().children[1]
  );

  const diff = branch.diff();

  assert.equal(diff.empty, false);
  assert.deepEqual(diff.change.apply(diff.base), diff.head);

  branch.destroy();
  editor.destroy();
};

const runCuratedAbaCheckpoints = () => {
  const editor = createInvEditor();
  const branch = editor.branch();

  branch.update((tx) => {
    tx.selection.set({
      anchor: { offset: 3, path: [0, 0] },
      focus: { offset: 3, path: [0, 0] },
    });
  });

  const cpA = branch.checkpoint();

  branch.update((tx) => {
    tx.text.insert(' [B]', { at: { offset: 3, path: [0, 0] } });
    tx.records.put(tasksSet, 't1', {
      done: false,
      priority: 3,
      tags: ['b'],
      title: 'B',
    });
  });

  const cpB = branch.checkpoint();

  branch.restore(cpA);
  assert.equal(branch.read.records.get(tasksSet, 't1'), undefined);
  assert.equal(branch.diff().empty, true);

  branch.update((tx) => {
    tx.text.insert(' [C]', { at: { offset: 0, path: [1, 0] } });
  });

  branch.restore(cpB);
  assert.deepEqual(textsOf(branch.read.value()), [
    'Alp [B]ha one',
    'Beta two',
    'Gamma three',
  ]);
  assert.equal(branch.read.records.get(tasksSet, 't1')?.priority, 3);
  assert.deepEqual(
    branch.diff().change.apply(branch.diff().base),
    branch.diff().head
  );

  const other = editor.branch();

  assert.throws(() => other.restore(cpB), /does not belong/);
  assert.equal(branch.merge().status, 'merged');
  assert.throws(() => branch.restore(cpB), /Stale checkpoint/);

  other.destroy();
  branch.destroy();
  editor.destroy();
};

const runCuratedCrdtAndSharedState = () => {
  const editor = createInvEditor();

  editor.update((tx) => {
    tx.records.put(tasksSet, 't1', {
      done: false,
      priority: 1,
      tags: ['init'],
      title: 'Task',
    });
  });

  const branch = editor.branch();

  editor.update((tx) => {
    tx.text.insert(' [p]', { at: { offset: 9, path: [0, 0] } });
    tx.nodes.set({ align: 'right' }, { at: [0] });
    tx.records.patch(tasksSet, 't1', {
      add: { tags: ['parent'] },
      set: { done: true },
    });
    tx.setField(localCounterField, 11);
  });

  branch.update((tx) => {
    tx.text.insert('[b] ', { at: { offset: 0, path: [0, 0] } });
    tx.nodes.set({ indent: 2 }, { at: [0] });
    tx.records.patch(tasksSet, 't1', {
      add: { tags: ['branch'] },
      set: { priority: 7 },
    });
    tx.setField(localCounterField, 99);
    tx.setField(sharedTitleField, 'Shared');
    tx.records.put(notesSet, 'n1', { body: 'Note' });
  });

  const merged = branch.merge();

  assert.equal(merged.status, 'merged');
  assert.equal(textsOf(editor.read.value())[0], '[b] Alpha one [p]');
  assert.equal(editor.read.records.get(tasksSet, 't1')?.done, true);
  assert.equal(editor.read.records.get(tasksSet, 't1')?.priority, 7);
  assert.deepEqual(
    [...(editor.read.records.get(tasksSet, 't1')?.tags ?? [])].sort(),
    ['branch', 'init', 'parent']
  );
  assert.equal(editor.read.records.get(notesSet, 'n1')?.body, 'Note');
  assert.equal(editor.read.getField(sharedTitleField), 'Shared');
  assert.equal(editor.read.getField(localCounterField), 11);

  branch.destroy();
  editor.destroy();
};

const runCuratedConflictsAndClosure = () => {
  const editor = createInvEditor();

  editor.update((tx) => {
    tx.records.put(tasksSet, 't1', {
      done: false,
      priority: 1,
      tags: [],
      title: 'Init',
    });
  });

  const branch = editor.branch();

  editor.update((tx) => {
    tx.text.insert('P', { at: { offset: 5, path: [0, 0] } });
    tx.nodes.remove({ at: [1] });
    tx.records.drop(tasksSet, 't1');
  });

  branch.update((tx) => {
    tx.text.insert('B', { at: { offset: 5, path: [0, 0] } });
    tx.text.insert('Ed ', { at: { offset: 0, path: [1, 0] } });
    tx.nodes.split({ at: { offset: 3, path: [1, 0] } });
    tx.text.insert('Tail ', { at: { offset: 0, path: [2, 0] } });
    tx.records.patch(tasksSet, 't1', { set: { title: 'Branch' } });
  });

  const parentBefore = editor.read.value();
  const branchBefore = branch.read.value();

  const c1 = branch.merge();
  const c2 = branch.merge();

  assert.equal(c1.status, 'conflict');
  assert.equal(c2.status, 'conflict');
  if (c1.status !== 'conflict' || c2.status !== 'conflict') return;

  assert.deepEqual(editor.read.value(), parentBefore);
  assert.deepEqual(branch.read.value(), branchBefore);
  assert.deepEqual(
    c1.conflicts.map((c) => c.id),
    c2.conflicts.map((c) => c.id)
  );

  const resolutions: Record<string, 'branch' | 'parent'> = {};

  for (const conflict of c1.conflicts) {
    resolutions[conflict.id] =
      conflict.kind === 'text-overlap' ? 'branch' : 'parent';
  }

  const resolved = branch.merge({ resolutions });

  assert.equal(resolved.status, 'merged');
  assert.deepEqual(textsOf(editor.read.value()), ['AlphaB one', 'Gamma three']);
  assert.equal(editor.read.records.get(tasksSet, 't1'), undefined);

  branch.destroy();
  editor.destroy();
};

const runCuratedReentrantObserver = () => {
  const editor = createInvEditor();
  const branch = editor.branch();
  let fired = false;

  editor.subscribeCommit(() => {
    if (fired) return;
    fired = true;
    editor.update((tx) => {
      tx.text.insert(' [obs]', { at: { offset: 11, path: [2, 0] } });
    });
  });

  branch.update((tx) => {
    tx.text.insert('Br ', { at: { offset: 0, path: [0, 0] } });
  });

  const merged = branch.merge();

  assert.equal(merged.status, 'merged');
  if (merged.status !== 'merged') return;

  assert.deepEqual(textsOf(merged.document), [
    'Br Alpha one',
    'Beta two',
    'Gamma three',
  ]);
  assert.equal(textsOf(editor.read.value())[2], 'Gamma three [obs]');

  const rebased = branch.rebase();

  assert.equal(rebased.status, 'rebased');
  assert.equal(textsOf(branch.read.value())[2], 'Gamma three [obs]');

  branch.destroy();
  editor.destroy();
};

const runCuratedNestedAndIndexes = () => {
  const editor = createInvEditor();
  const branch = editor.branch();

  branch.update((tx) => {
    tx.text.insert('1234', { at: { offset: 0, path: [0, 0] } });
  });

  const sub = branch.branch();

  sub.update((tx) => {
    tx.records.put(tasksSet, 't1', {
      done: false,
      priority: 1,
      tags: [],
      title: 'Sub',
    });
  });

  assert.equal(
    editor.read.index(summaryIndex),
    oracleSummary(editor.read.value())
  );
  assert.equal(
    branch.read.index(summaryIndex),
    oracleSummary(branch.read.value())
  );
  assert.equal(sub.read.index(summaryIndex), oracleSummary(sub.read.value()));

  assert.equal(sub.merge().status, 'merged');
  assert.equal(
    branch.read.index(summaryIndex),
    oracleSummary(branch.read.value())
  );
  assert.equal(branch.merge().status, 'merged');
  assert.equal(
    editor.read.index(summaryIndex),
    oracleSummary(editor.read.value())
  );

  sub.destroy();
  branch.destroy();
  editor.destroy();
};

const runCuratedConfinementAndDryRun = () => {
  const editor = createEditor({
    initialValue: [{ children: [{ text: 'Hello' }], id: 'p1', type: 'p' }],
    plugins: [createAuthoredPlugin({})],
  });
  const proposeView = createEditorView(editor, {
    authorId: 'agent',
    authored: { intent: 'propose' },
    writePolicy: 'propose-only',
  });
  const vb = proposeView.branch();

  vb.update((tx) => {
    tx.text.insert('!', { at: { offset: 5, path: [0, 0] } });
  });

  const escapeAttempt = vb.merge({ target: editor });

  assert.equal(escapeAttempt.status, 'blocked');
  if (escapeAttempt.status === 'blocked') {
    assert.equal(escapeAttempt.reason, 'write-policy');
  }
  assert.equal(vb.merge().status, 'merged');

  const guarded = createInvEditor();
  const gb = guarded.branch();
  let blocked = true;

  registerEditorDraftGuard(
    guarded,
    () => {
      if (blocked) throw new Error('blocked');
    },
    'recorded'
  );
  gb.update((tx) => {
    tx.text.insert('X', { at: { offset: 0, path: [0, 0] } });
  });
  assert.equal(gb.merge({ dryRun: true }).status, 'blocked');
  assert.equal(gb.merge().status, 'blocked');
  blocked = false;
  assert.equal(gb.merge({ dryRun: true }).status, 'merged');
  assert.equal(gb.merge().status, 'merged');

  gb.destroy();
  guarded.destroy();
  vb.destroy();
  editor.destroy();
};

const runCuratedLineageAndSync = async () => {
  const editor = createInvEditor();
  const b1 = editor.branch();

  b1.update((tx) => {
    tx.text.insert('X', { at: { offset: 0, path: [0, 0] } });
  });
  editor.update((tx) => {
    tx.value.replace({
      children: [{ children: [{ text: 'Reset' }], id: 'p-reset', type: 'p' }],
    });
  });

  const broken = b1.merge();

  assert.equal(broken.status, 'blocked');
  if (broken.status === 'blocked') {
    assert.equal(broken.reason, 'lineage-broken');
  }
  b1.destroy();
  editor.destroy();

  const server = createSyncServer({
    authorize: ({ token }) => ({
      access: 'edit',
      actor: token ?? 'anon',
      decide: true,
    }),
    editor: () =>
      createEditor({
        initialValue: [{ children: [{ text: 'Synced' }], id: 'p1', type: 'p' }],
      }),
    storage: memoryStorage(),
    unload: 'host',
  });
  const peer = createEditor({
    initialValue: [{ children: [{ text: 'Synced' }], id: 'p1', type: 'p' }],
    plugins: [
      sync({
        locks: createMemoryLocks(),
        outbox: createMemoryOutboxStore(),
        room: 'inv-room',
        transport: loopbackTransport(server, {
          room: 'inv-room',
          token: 'alice',
        }),
      }),
    ],
  });

  try {
    await peer.api.sync.whenSynced();
    const branch = peer.branch();

    assert.equal(branch.api.sync.status().connection, 'offline');
    branch.update((tx) => {
      tx.nodes.insert(
        { children: [{ text: 'Branch block' }], type: 'p' },
        { at: [1] }
      );
    });
    assert.equal(branch.merge().status, 'merged');
    await peer.api.sync.whenSynced();
    assert.deepEqual(textsOf(peer.read.value()), ['Synced', 'Branch block']);
    branch.destroy();
  } finally {
    peer.destroy();
  }
};

const applyRandomMutation = (
  target: ReturnType<typeof createInvEditor>,
  rng: ReturnType<typeof createRng>,
  tag: string
) => {
  const doc = target.read.value();
  const blockCount = doc.children.length;
  const action = rng.int(10);

  if (action < 4) {
    const idx = rng.int(blockCount);
    const text = textsOf(doc)[idx] ?? '';
    const pos = rng.pick([0, Math.floor(text.length / 2), text.length]);

    target.update((tx) => {
      tx.text.insert(tag, { at: { offset: pos, path: [idx, 0] } });
    });
  } else if (action === 4 && blockCount > 0) {
    const idx = rng.int(blockCount);
    const text = textsOf(doc)[idx] ?? '';

    if (text.length >= 2) {
      const start = rng.int(text.length - 1);

      target.update((tx) => {
        tx.text.delete({
          at: {
            anchor: { offset: start, path: [idx, 0] },
            focus: { offset: start + 1, path: [idx, 0] },
          },
        });
      });
    }
  } else if (action === 5) {
    const idx = rng.int(blockCount);

    target.update((tx) => {
      if (rng.int(2) === 0) {
        tx.nodes.set(
          { align: rng.pick(['left', 'center', 'right']) },
          { at: [idx] }
        );
      } else {
        tx.nodes.set({ indent: rng.int(4) }, { at: [idx] });
      }
    });
  } else if (action === 6 && blockCount < 6) {
    const idx = rng.int(blockCount + 1);

    target.update((tx) => {
      tx.nodes.insert(
        { children: [{ text: `New ${tag}` }], type: 'p' },
        { at: [idx] }
      );
    });
  } else if (action === 7 && blockCount > 2) {
    const idx = rng.int(blockCount);

    target.update((tx) => {
      tx.nodes.remove({ at: [idx] });
    });
  } else if (action === 8) {
    const id = rng.pick(['t1', 't2']);
    const existing = target.read.records.get(tasksSet, id);

    target.update((tx) => {
      if (!existing) {
        tx.records.put(tasksSet, id, {
          done: rng.int(2) === 0,
          priority: rng.int(5),
          tags: [tag],
          title: `Task ${tag}`,
        });
      } else if (rng.int(5) === 0) {
        tx.records.drop(tasksSet, id);
      } else {
        const mode = rng.int(3);

        if (mode === 0) {
          tx.records.patch(tasksSet, id, { set: { done: !existing.done } });
        } else if (mode === 1) {
          tx.records.patch(tasksSet, id, { set: { priority: rng.int(10) } });
        } else {
          tx.records.patch(tasksSet, id, { add: { tags: [tag] } });
        }
      }
    });
  } else {
    const id = rng.pick(['n1', 'n2']);
    const existing = target.read.records.get(notesSet, id);

    target.update((tx) => {
      if (existing) {
        tx.records.drop(notesSet, id);
      } else {
        tx.records.put(notesSet, id, { body: `Body ${tag}` });
      }
    });
  }
};

const runSeededTrace = (seed: number, stepCount: number) => {
  const rng = createRng(seed);
  const editor = createInvEditor();
  const b1 = editor.branch();
  const b2 = editor.branch();
  const branches = [b1, b2] as const;
  const checkpoints: Array<EditorBranchCheckpoint | null> = [null, null];

  const assertAllHealthy = () => {
    editor.read.schema.assertDocument(editor.read.value());
    assert.equal(
      editor.read.index(summaryIndex),
      oracleSummary(editor.read.value())
    );
    for (const br of branches) {
      const head = br.read.value();

      br.read.schema.assertDocument(head);
      assert.equal(br.read.index(summaryIndex), oracleSummary(head));
      const diff = br.diff();

      assert.deepEqual(diff.change.apply(diff.base), diff.head);
    }
  };

  for (let step = 0; step < stepCount; step += 1) {
    const op = rng.int(12);

    if (op < 3) {
      applyRandomMutation(editor, rng, `P${step}`);
    } else if (op < 6) {
      applyRandomMutation(b1, rng, `A${step}`);
    } else if (op < 9) {
      applyRandomMutation(b2, rng, `B${step}`);
    } else if (op === 9) {
      const idx = rng.int(2);

      if (checkpoints[idx] && rng.int(2) === 0) {
        branches[idx].restore(checkpoints[idx]);
      } else {
        checkpoints[idx] = branches[idx].checkpoint();
      }
    } else if (op === 10) {
      const idx = rng.int(2);
      const br = branches[idx];
      const before = br.read.value();
      const dry = br.rebase({ dryRun: true });

      assert.deepEqual(br.read.value(), before);
      if (dry.status === 'rebased') {
        const real = br.rebase();

        assert.equal(real.status, 'rebased');
        checkpoints[idx] = null;
      }
    } else {
      const idx = rng.int(2);
      const br = branches[idx];
      const parentBefore = editor.read.value();
      const branchBefore = br.read.value();
      const dry = br.merge({ dryRun: true });

      assert.deepEqual(editor.read.value(), parentBefore);
      assert.deepEqual(br.read.value(), branchBefore);

      if (dry.status === 'conflict') {
        const dry2 = br.merge({ dryRun: true });

        assert.equal(dry2.status, 'conflict');
        if (dry2.status === 'conflict') {
          assert.deepEqual(
            dry.conflicts.map((c) => c.id),
            dry2.conflicts.map((c) => c.id)
          );
        }
        const resolved = br.merge({
          strategy: rng.pick(['branch', 'parent'] as const),
        });

        assert.ok(
          resolved.status === 'merged' || resolved.status === 'unchanged'
        );
        checkpoints[idx] = null;
      } else if (dry.status === 'merged') {
        const real = br.merge();

        assert.equal(real.status, 'merged');
        checkpoints[idx] = null;
      }
    }

    assertAllHealthy();
  }

  b1.destroy();
  b2.destroy();
  editor.destroy();
};

const runCuratedClosePanelRegressions = () => {
  // 1. tx.nodes.replace on branch merges cleanly.
  const edRep = createEditor({
    initialValue: [{ children: [{ text: 'Old' }], id: 'p1', type: 'p' }],
  });
  const brRep = edRep.branch();

  brRep.update((tx) => {
    tx.nodes.replace({ children: [{ text: 'New' }], type: 'p' }, { at: [0] });
  });
  assert.equal(brRep.merge().status, 'merged');
  assert.deepEqual(textsOf(edRep.read.value()), ['New']);
  brRep.destroy();
  edRep.destroy();

  // 2. Surgical text-overlap resolution preserves unrelated edits in same block.
  const edTxt = createEditor({
    initialValue: [{ children: [{ text: 'abcdefgh' }], id: 'p1', type: 'p' }],
  });
  const brTxt = edTxt.branch();

  edTxt.update((tx) => {
    tx.text.insert('P', { at: { offset: 1, path: [0, 0] } });
    tx.text.insert('Q', { at: { offset: 9, path: [0, 0] } });
  });
  brTxt.update((tx) => {
    tx.text.insert('B', { at: { offset: 1, path: [0, 0] } });
    tx.text.insert('Z', { at: { offset: 5, path: [0, 0] } });
  });
  assert.equal(brTxt.merge({ strategy: 'branch' }).status, 'merged');
  assert.deepEqual(textsOf(edTxt.read.value()), ['aBbcdZefghQ']);
  brTxt.destroy();
  edTxt.destroy();

  // 3. Move conflict resolved with 'branch' relocates to branch's index.
  const edMv = createEditor({
    initialValue: [
      { children: [{ text: 'A' }], id: 'p1', type: 'p' },
      { children: [{ text: 'B' }], id: 'p2', type: 'p' },
      { children: [{ text: 'C' }], id: 'p3', type: 'p' },
    ],
  });
  const brMv = edMv.branch();

  edMv.update((tx) => {
    tx.nodes.move({ at: [0], to: [2] });
  });
  brMv.update((tx) => {
    tx.nodes.move({ at: [0], to: [1] });
  });
  assert.equal(brMv.merge({ strategy: 'branch' }).status, 'merged');
  assert.deepEqual(textsOf(edMv.read.value()), ['B', 'A', 'C']);
  brMv.destroy();
  edMv.destroy();

  // 4. Nested sub-branch survives parent branch restore() and rebase().
  const edNest = createInvEditor();
  const pBr = edNest.branch();
  const cp = pBr.checkpoint();

  pBr.update((tx) => {
    tx.text.insert('Temp ', { at: { offset: 0, path: [0, 0] } });
  });
  const sBr = pBr.branch();

  sBr.update((tx) => {
    tx.text.insert('Sub ', { at: { offset: 0, path: [1, 0] } });
  });
  pBr.restore(cp);
  assert.equal(sBr.merge().status, 'merged');
  assert.equal(textsOf(pBr.read.value())[1], 'Sub Beta two');
  sBr.destroy();
  pBr.destroy();
  edNest.destroy();

  // 5. Conflicted branch step does not corrupt later disjoint edits in the same block (Fable C1).
  const edConv = createEditor({
    initialValue: [
      { children: [{ text: 'hello world' }], id: 'p1', type: 'p' },
    ],
  });
  const brConv = edConv.branch();

  edConv.update((tx) => {
    tx.text.insert('A', { at: { offset: 5, path: [0, 0] } });
    tx.text.insert('Q', { at: { offset: 12, path: [0, 0] } });
  });
  brConv.update((tx) => {
    tx.text.insert('BBB', { at: { offset: 5, path: [0, 0] } });
    tx.text.delete({
      at: {
        anchor: { offset: 9, path: [0, 0] },
        focus: { offset: 12, path: [0, 0] },
      },
    });
  });
  const convAbort = brConv.merge();

  assert.equal(convAbort.status, 'conflict');
  if (convAbort.status === 'conflict') {
    assert.equal(convAbort.conflicts.length, 1);
  }
  assert.equal(brConv.merge({ strategy: 'branch' }).status, 'merged');
  assert.deepEqual(textsOf(edConv.read.value()), ['helloBBB ldQ']);
  brConv.destroy();
  edConv.destroy();

  // 6. split_node + join_nodes vs spanning delete keeps colState exact across split curB pieces (Neon #1).
  const edSJ = createEditor({
    initialValue: [{ children: [{ text: '0123456789' }], id: 'p1', type: 'p' }],
  });
  const brSJ = edSJ.branch();

  edSJ.update((tx) => {
    tx.nodes.split({ at: { offset: 5, path: [0, 0] } });
    tx.nodes.merge({ at: [1] });
  });
  brSJ.update((tx) => {
    tx.text.delete({
      at: {
        anchor: { offset: 1, path: [0, 0] },
        focus: { offset: 6, path: [0, 0] },
      },
    });
  });
  assert.equal(brSJ.merge().status, 'merged');
  assert.deepEqual(textsOf(edSJ.read.value()), ['06789']);
  brSJ.destroy();
  edSJ.destroy();
};

const runCuratedOracleGapBoundaries = () => {
  const itemSet = defineRecordSet('items', {
    fields: {
      note: property.string(),
      status: property.string(),
    },
    mutable: true,
  });
  const propPlugin = definePlugin('branchOracleGapPlugin', {
    schema: {
      elements: {
        p: schema.element.textBlock({
          properties: {
            align: property.string(),
            tag: property.string(),
          },
        }),
      },
      records: { [itemSet.name]: itemSet.spec },
      root: schema.content.openBlocks({ default: { type: 'p' } }),
    },
  });

  // 1. Detached branch (`parentRef === null`) performing an unchanged merge re-attaches (`branch.ts:1260`)
  const edReattach = createEditor({
    initialValue: [{ children: [{ text: 'seed' }], id: 'p1', type: 'p' }],
    plugins: [propPlugin],
  });
  const brReattach = edReattach.branch({ at: edReattach.read.value() });

  // Non-empty local edits that cancel back to base hit `mergeOut.kind === 'unchanged'` with `parentRef === null`.
  brReattach.update((tx) => {
    tx.text.insert('x', { at: { offset: 4, path: [0, 0] } });
  });
  brReattach.update((tx) => {
    tx.text.delete({
      at: {
        anchor: { offset: 4, path: [0, 0] },
        focus: { offset: 5, path: [0, 0] },
      },
    });
  });
  const unchangedRes = brReattach.merge({ target: edReattach });

  assert.equal(unchangedRes.status, 'unchanged');
  edReattach.update((tx) => {
    tx.text.insert('!', { at: { offset: 4, path: [0, 0] } });
  });
  const afterReattachRebase = brReattach.rebase();

  assert.equal(afterReattachRebase.status, 'rebased');
  assert.deepEqual(textsOf(brReattach.read.value()), ['seed!']);
  assertReached(
    'branch-detached-unchanged-reattach',
    unchangedRes.status === 'unchanged' &&
      afterReattachRebase.status === 'rebased' &&
      textsOf(brReattach.read.value())[0] === 'seed!'
  );
  brReattach.destroy();
  edReattach.destroy();

  // 2. Strategy 'parent' vs 'branch' insert tie-break & set_props resolution (`branch-merge.ts:1779,1889,2043,2407`)
  const assertBranchStrategyWinner = (
    strategy: 'branch' | 'parent',
    mergedText: string | undefined,
    mergedAlign: string | undefined
  ) => {
    const expectedText = strategy === 'parent' ? 'aPb' : 'aBb';
    const expectedAlign = strategy === 'parent' ? 'right' : 'center';

    if (mergedText !== expectedText || mergedAlign !== expectedAlign) {
      throw new Error(
        `strategy-winner: merge under ${strategy} produced (${String(mergedText)}, ${String(mergedAlign)}), expected (${expectedText}, ${expectedAlign})`
      );
    }
  };
  let observedParentText: string | undefined;
  let observedParentAlign: string | undefined;

  for (const strategy of ['parent', 'branch'] as const) {
    const edStrat = createEditor({
      initialValue: [
        { align: 'left', children: [{ text: 'ab' }], id: 'p1', type: 'p' },
        { children: [{ text: 'tail' }], id: 'p2', type: 'p' },
      ],
      plugins: [propPlugin],
    });
    const brStrat = edStrat.branch();

    edStrat.update((tx) => {
      tx.text.insert('P', { at: { offset: 1, path: [0, 0] } });
      tx.nodes.set({ align: 'right' }, { at: [0] });
    });
    brStrat.update((tx) => {
      tx.text.insert('B', { at: { offset: 1, path: [0, 0] } });
      tx.nodes.set({ align: 'center' }, { at: [0] });
      tx.text.insert('!', { at: { offset: 4, path: [1, 0] } });
    });
    const res = brStrat.merge({ strategy });

    assert.equal(res.status, 'merged');
    const mergedText = textsOf(edStrat.read.value())[0];
    const mergedAlign = (edStrat.read.children()[0] as { align?: string })
      .align;

    assertBranchStrategyWinner(strategy, mergedText, mergedAlign);
    if (strategy === 'parent') {
      observedParentText = mergedText;
      observedParentAlign = mergedAlign;
    }
    assert.equal(textsOf(edStrat.read.value())[1], 'tail!');
    brStrat.destroy();
    edStrat.destroy();
  }

  // 3. Explicit per-property resolution choosing 'branch' vs 'parent' (`branch-merge.ts:1889,2043,2407`)
  for (const choice of ['branch', 'parent'] as const) {
    const edRes = createEditor({
      initialValue: [
        {
          align: 'left',
          children: [{ text: 'hello' }],
          id: 'p1',
          type: 'p',
          tag: 'v0',
        },
      ],
      plugins: [propPlugin],
    });
    const brRes = edRes.branch();

    edRes.update((tx) => {
      tx.nodes.set({ align: 'right', tag: 'vP' }, { at: [0] });
    });
    brRes.update((tx) => {
      tx.nodes.set({ align: 'center' }, { at: [0] });
    });
    const abortRes = brRes.merge({ strategy: 'abort' });

    assert.equal(abortRes.status, 'conflict');
    if (abortRes.status === 'conflict') {
      const propConflict = abortRes.conflicts.find(
        (c) => c.kind === 'property'
      );

      assert.ok(propConflict);
      const resolved = brRes.merge({
        resolutions: { [propConflict.id]: choice },
        strategy: 'abort',
      });

      assert.equal(
        resolved.status,
        choice === 'branch' ? 'merged' : 'unchanged'
      );
      const finalEl = edRes.read.children()[0] as {
        align?: string;
        tag?: string;
      };

      assert.equal(finalEl.align, choice === 'branch' ? 'center' : 'right');
      assert.equal(finalEl.tag, 'vP');
    }
    brRes.destroy();
    edRes.destroy();
  }

  // 4. Single-sided & two-sided record merge + adjacent non-overlapping text deletes (`branch-merge.ts:625,950,1267`)
  const edRec = createEditor({
    initialValue: [{ children: [{ text: 'abcdef' }], id: 'p1', type: 'p' }],
    plugins: [propPlugin],
  });

  edRec.update((tx) => {
    tx.records.put(itemSet, 'r1', { note: 'init', status: 'open' });
    tx.records.put(itemSet, 'r2', { note: 'parent-only', status: 'open' });
  });
  const brRec = edRec.branch();

  edRec.update((tx) => {
    tx.text.delete({
      at: {
        anchor: { offset: 0, path: [0, 0] },
        focus: { offset: 2, path: [0, 0] },
      },
    });
    tx.records.patch(itemSet, 'r1', { set: { note: 'from-parent' } });
    tx.records.patch(itemSet, 'r2', { set: { status: 'closed' } });
  });
  brRec.update((tx) => {
    tx.text.delete({
      at: {
        anchor: { offset: 2, path: [0, 0] },
        focus: { offset: 4, path: [0, 0] },
      },
    });
    tx.records.patch(itemSet, 'r1', { set: { status: 'done' } });
  });
  const recMerge = brRec.merge({ strategy: 'abort' });

  assert.equal(recMerge.status, 'merged');
  assert.deepEqual(textsOf(edRec.read.value()), ['ef']);
  assert.deepEqual(edRec.read.records.get(itemSet, 'r1'), {
    note: 'from-parent',
    status: 'done',
  });
  assert.deepEqual(edRec.read.records.get(itemSet, 'r2'), {
    note: 'parent-only',
    status: 'closed',
  });
  assertReached(
    'branch-adjacent-delete-and-record-merge',
    recMerge.status === 'merged' &&
      textsOf(edRec.read.value())[0] === 'ef' &&
      edRec.read.records.get(itemSet, 'r1')?.status === 'done' &&
      edRec.read.records.get(itemSet, 'r2')?.status === 'closed'
  );

  assertCalibration('branch-strategy-winner', 'strategy-winner', () => {
    assertBranchStrategyWinner(
      'branch',
      observedParentText,
      observedParentAlign
    );
  });

  brRec.destroy();
  edRec.destroy();
};

const curatedCases: ReadonlyArray<
  readonly [string, () => Promise<void> | void]
> = [
  ['isolation-and-structural-sharing', runCuratedIsolationAndSharing],
  ['aba-persistent-checkpoints', runCuratedAbaCheckpoints],
  ['crdt-record-and-shared-state-merge', runCuratedCrdtAndSharedState],
  [
    'conflict-determinism-and-dependency-closure',
    runCuratedConflictsAndClosure,
  ],
  ['reentrant-observer-publication-receipt', runCuratedReentrantObserver],
  ['nested-sub-branches-and-indexes', runCuratedNestedAndIndexes],
  ['view-confinement-and-dryrun-parity', runCuratedConfinementAndDryRun],
  ['lineage-barriers-and-sync-isolation', runCuratedLineageAndSync],
  ['close-panel-regressions', runCuratedClosePanelRegressions],
  ['oracle-gap-boundaries', runCuratedOracleGapBoundaries],
];

const main = async () => {
  const started = performance.now();
  let casesRun = 0;

  if (selectedSeed === null) {
    for (const [name, fn] of curatedCases) {
      if (selectedCase && selectedCase !== name) continue;
      await fn();
      casesRun += 1;
    }
  }

  if (!selectedCase) {
    const seedCount = selectedSeed !== null ? 1 : isLight ? 16 : 64;
    const stepCount = isLight ? 14 : 20;

    for (let i = 0; i < seedCount; i += 1) {
      const seed = selectedSeed ?? 2001 + i;

      runSeededTrace(seed, stepCount);
      casesRun += 1;
    }
  }

  const elapsedMs = Math.round(performance.now() - started);

  console.log(
    `[branch-invariants] ok: ${casesRun} cases (${isLight ? 'light' : 'full'}) in ${elapsedMs}ms`
  );
};

await main();
process.exit(0);
