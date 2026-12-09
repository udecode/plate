import assert from 'node:assert/strict';

import {
  createBranch,
  createEditor,
  createEditorView,
  defineIndex,
  definePlugin,
  defineRecordSet,
  defineStateField,
  DocumentChange,
  type DocumentChangeJson,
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
  const branch = createBranch(editor);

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
  const branch = createBranch(editor);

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

  const other = createBranch(editor);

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

  const branch = createBranch(editor);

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

  const branch = createBranch(editor);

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
  const branch = createBranch(editor);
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
  const branch = createBranch(editor);

  branch.update((tx) => {
    tx.text.insert('1234', { at: { offset: 0, path: [0, 0] } });
  });

  const sub = createBranch(branch);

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
  const vb = createBranch(proposeView);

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
  const gb = createBranch(guarded);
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
  const b1 = createBranch(editor);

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
    const branch = createBranch(peer);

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
  const b1 = createBranch(editor);
  const b2 = createBranch(editor);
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
  const brRep = createBranch(edRep);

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
  const brTxt = createBranch(edTxt);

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
  const brMv = createBranch(edMv);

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
  const pBr = createBranch(edNest);
  const cp = pBr.checkpoint();

  pBr.update((tx) => {
    tx.text.insert('Temp ', { at: { offset: 0, path: [0, 0] } });
  });
  const sBr = createBranch(pBr);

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
  const brConv = createBranch(edConv);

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
  const brSJ = createBranch(edSJ);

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
  const brReattach = createBranch(edReattach, { at: edReattach.read.value() });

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
    const brStrat = createBranch(edStrat);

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
    const brRes = createBranch(edRes);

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
  const brRec = createBranch(edRec);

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

const runCuratedChangeAlgebraRelapseGuards = () => {
  // 1. Net-zero branch counter (+1, -1) vs parent +5 auto-merges cleanly without false conflict or overwrite.
  const counterSet = defineRecordSet('counters', {
    fields: {
      count: property.counter(),
      title: property.string(),
    },
    mutable: true,
  });
  const counterPlugin = definePlugin('counterRelapse', {
    schema: {
      elements: { p: schema.element.textBlock() },
      records: { counters: counterSet },
    },
  });
  const edCounter = createEditor({
    initialValue: [{ children: [{ text: 'doc' }], id: 'p1', type: 'p' }],
    plugins: [counterPlugin],
  });

  edCounter.update((tx) => {
    tx.records.put(counterSet, 'c1', { count: 10, title: 'seed' });
  });
  const brNetZero = createBranch(edCounter);

  edCounter.update((tx) => {
    tx.records.patch(counterSet, 'c1', { increment: { count: 5 } });
  });
  brNetZero.update((tx) => {
    tx.records.patch(counterSet, 'c1', { increment: { count: 1 } });
  });
  brNetZero.update((tx) => {
    tx.records.patch(counterSet, 'c1', { increment: { count: -1 } });
  });
  assert.equal(brNetZero.merge({ strategy: 'abort' }).status, 'unchanged');
  assert.equal(edCounter.read.records.get(counterSet, 'c1')?.count, 15);
  brNetZero.destroy();

  // 2. MAX_SAFE_INTEGER saturation on branch (+2, -2 from MAX_SAFE_INTEGER - 1) must conflict, not silently drop.
  edCounter.update((tx) => {
    tx.records.put(counterSet, 'c2', { count: Number.MAX_SAFE_INTEGER - 1 });
  });
  const brSat = createBranch(edCounter);

  edCounter.update((tx) => {
    tx.records.patch(counterSet, 'c2', { increment: { count: 1 } });
  });
  brSat.update((tx) => {
    tx.records.patch(counterSet, 'c2', { increment: { count: 2 } });
  });
  brSat.update((tx) => {
    tx.records.patch(counterSet, 'c2', { increment: { count: -2 } });
  });
  assert.equal(brSat.merge({ strategy: 'abort' }).status, 'conflict');
  brSat.destroy();

  // 3. Branch `increment +5 -> drop -> put` must not leak phantom `increment: 5` into parent's record.
  edCounter.update((tx) => {
    tx.records.put(counterSet, 'c3', { title: 'a' });
  });
  const brDropPut = createBranch(edCounter);

  edCounter.update((tx) => {
    tx.records.patch(counterSet, 'c3', { increment: { count: 2 } });
  });
  brDropPut.update((tx) => {
    tx.records.patch(counterSet, 'c3', { increment: { count: 5 } });
    tx.records.drop(counterSet, 'c3');
    tx.records.put(counterSet, 'c3', { title: 'a' });
  });
  const dropPutMerge = brDropPut.merge({ strategy: 'branch' });

  assert.equal(dropPutMerge.status, 'merged');
  assert.equal(
    edCounter.read.records.get(counterSet, 'c3')?.count,
    0,
    'drop+put on branch must not leak pre-drop increment'
  );
  brDropPut.destroy();
  edCounter.destroy();

  // 4. delete_root vs multiple edits inside deleted named root classifies as kind:'root' and resolves cleanly.
  const edRoot = createEditor({
    initialValue: {
      children: [{ children: [{ text: 'main' }], id: 'm1', type: 'p' }],
      roots: {
        side: [
          { children: [{ text: 'a' }], id: 's1', type: 'p' },
          { children: [{ text: 'b' }], id: 's2', type: 'p' },
        ],
      },
    },
  });
  const brRoot = createBranch(edRoot);

  edRoot.update((tx) => {
    tx.roots.delete('side');
  });
  brRoot.update((tx) => {
    tx.changes.apply(
      DocumentChange.fromJSON({
        steps: [
          { offset: 1, op: 'insert_text', target: 's1', text: 'X' },
          { offset: 1, op: 'insert_text', target: 's2', text: 'Y' },
        ],
        version: 4,
      })
    );
  });
  const rootDry = brRoot.merge({ dryRun: true, strategy: 'abort' });

  assert.equal(rootDry.status, 'conflict');
  if (rootDry.status === 'conflict') {
    assert.equal(rootDry.conflicts[0]?.kind, 'root');
    assert.deepEqual(rootDry.conflicts[0]?.target, {
      kind: 'root',
      root: 'side',
    });
  }
  const rootResolved = brRoot.merge({ strategy: 'parent' });

  assert.ok(
    rootResolved.status === 'merged' || rootResolved.status === 'unchanged',
    `delete_root conflict must resolve cleanly under strategy:parent, got ${rootResolved.status}`
  );
  brRoot.destroy();
  edRoot.destroy();

  // 5. Detached branch.rebase() aligns meta comparison with detached branch.merge().
  const edDet = createEditor({
    initialValue: {
      children: [{ children: [{ text: 'hello' }], id: 'p1', type: 'p' }],
      meta: { tag: 'v1' },
    },
  });
  const brDet = createBranch(edDet);

  brDet.update((tx) => {
    tx.text.insert('!', { at: { offset: 5, path: [0, 0] } });
  });
  const detRebase = brDet.rebase();

  assert.equal(detRebase.status, 'unchanged');
  brDet.destroy();
  edDet.destroy();

  // 6. Re-entrant parent commit observer writing to a block deleted by parent during branch.merge()
  //    preserves the observer edit on branchEditor without duplicating already-published edits on retry.
  for (const retryStrategy of ['parent', 'branch'] as const) {
    const edRe = createEditor({
      initialValue: [
        { children: [{ text: 'first' }], id: 'p1', type: 'p' },
        { children: [{ text: 'second' }], id: 'p2', type: 'p' },
      ],
    });
    const brRe = createBranch(edRe);

    edRe.update((tx) => {
      tx.nodes.remove({ at: [0] });
    });
    brRe.update((tx) => {
      tx.text.insert('!', { at: { offset: 6, path: [1, 0] } });
    });
    let fired = false;
    const unsub = edRe.subscribeCommit((commit) => {
      if (fired || commit.changes.empty) return;
      fired = true;
      brRe.update((tx) => {
        tx.text.insert(' OBS', { at: { offset: 5, path: [0, 0] } });
      });
    });

    const reMerge = brRe.merge();

    unsub();
    assert.equal(reMerge.status, 'merged');
    assert.deepEqual(textsOf(edRe.read.value()), ['second!']);
    assert.ok(
      textsOf(brRe.read.value()).some((t) => t.includes('OBS')),
      'conflicting re-entrant observer write must survive on branchEditor'
    );
    const diffAfterReentrant = brRe.diff();

    assert.equal(diffAfterReentrant.empty, false);
    assert.equal(diffAfterReentrant.parentChanged, true);
    assert.equal(
      JSON.stringify(diffAfterReentrant.change.toJSON()).includes('!'),
      false,
      'already-published edit must not remain in branch.diff() after failed observer rebase'
    );
    assert.equal(
      brRe.merge({ dryRun: true, strategy: 'abort' }).status,
      'conflict'
    );

    const retry = brRe.merge({ strategy: retryStrategy });

    if (retryStrategy === 'parent') {
      assert.equal(retry.status, 'unchanged');
      assert.deepEqual(textsOf(edRe.read.value()), ['second!']);
      assert.deepEqual(textsOf(brRe.read.value()), ['second!']);
    } else {
      assert.equal(retry.status, 'merged');
      assert.deepEqual(textsOf(edRe.read.value()), ['first OBS', 'second!']);
      assert.deepEqual(textsOf(brRe.read.value()), ['first OBS', 'second!']);
    }
    brRe.destroy();
    edRe.destroy();
  }

  // 7. Re-entrant parent commit observer writing to a surviving block during non-fast-forward merge
  //    rebases cleanly onto landedDoc.
  const edReOk = createEditor({
    initialValue: [
      { children: [{ text: 'alpha' }], id: 'p1', type: 'p' },
      { children: [{ text: 'beta' }], id: 'p2', type: 'p' },
    ],
  });
  const brReOk = createBranch(edReOk);

  edReOk.update((tx) => {
    tx.text.insert('P', { at: { offset: 0, path: [0, 0] } });
  });
  brReOk.update((tx) => {
    tx.text.insert('B', { at: { offset: 4, path: [1, 0] } });
  });
  let firedOk = false;
  const unsubOk = edReOk.subscribeCommit((commit) => {
    if (firedOk || commit.changes.empty) return;
    firedOk = true;
    brReOk.update((tx) => {
      tx.text.insert('!', { at: { offset: 5, path: [1, 0] } });
    });
  });

  const reOkMerge = brReOk.merge();

  unsubOk();
  assert.equal(reOkMerge.status, 'merged');
  assert.deepEqual(textsOf(brReOk.read.value()), ['Palpha', 'betaB!']);
  brReOk.destroy();
  edReOk.destroy();

  // 8. Concurrent scalar-vs-set format_text under strategy:'branch' merges cleanly without throwing.
  const edFmt = createEditor({
    initialValue: [
      { children: [{ tags: ['a'], text: 'hello' }], id: 'p1', type: 'p' },
    ],
  });
  const brFmt = createBranch(edFmt);

  const parentFormatJson: DocumentChangeJson = {
    steps: [
      {
        length: 5,
        offset: 0,
        op: 'format_text',
        set: { tags: 'scalar' },
        target: 'p1',
      },
    ],
    version: 4,
  };

  edFmt.update((tx) => {
    tx.changes.apply(DocumentChange.fromJSON(parentFormatJson));
  });
  brFmt.update((tx) => {
    tx.changes.apply(
      DocumentChange.fromJSON({
        steps: [
          {
            add: { tags: ['x'] },
            length: 5,
            offset: 0,
            op: 'format_text',
            target: 'p1',
          },
        ],
        version: 4,
      })
    );
  });
  const fmtMerge = brFmt.merge({ strategy: 'branch' });

  assert.equal(fmtMerge.status, 'merged');
  assert.deepEqual(
    (edFmt.read.value().children[0] as { children: Array<{ tags?: unknown }> })
      .children[0]?.tags,
    ['a', 'x']
  );
  brFmt.destroy();
  edFmt.destroy();

  // 9. Real disjoint-ID 2x2 grid overlap conflict runs canonicalizeRebasedGrids,
  //    conflicts on 'abort', resolves cleanly under strategy:'branch' without throwing,
  //    and preserves unrelated edits in a second grid `g1`.
  const gridPlugin = definePlugin('gridRelapse', {
    schema: {
      elements: {
        cell: {
          content: schema.content.types(['p'], {
            default: { type: 'p' },
            min: 1,
          }),
          properties: {
            columnSpan: property.number(),
            rowSpan: property.number(),
          },
          structure: {
            columnSpan: 'columnSpan',
            kind: 'grid',
            role: 'cell',
            rowSpan: 'rowSpan',
          },
        },
        grid: {
          content: schema.content.type('row', { min: 1 }),
          structure: { kind: 'grid', role: 'grid' },
        },
        p: schema.element.textBlock(),
        row: {
          content: schema.content.type('cell', { min: 1 }),
          structure: { kind: 'grid', role: 'row' },
        },
      },
      root: schema.content.types(['grid', 'p'], { default: { type: 'p' } }),
      roots: {
        sidebar: schema.content.types(['grid', 'p'], {
          default: { type: 'p' },
        }),
      },
    },
  });
  const edGrid = createEditor({
    initialValue: [
      {
        children: [
          {
            children: [
              {
                children: [
                  { children: [{ text: '00' }], id: 'p00', type: 'p' },
                ],
                id: 'c00',
                type: 'cell',
              },
              {
                children: [
                  { children: [{ text: '01' }], id: 'p01', type: 'p' },
                ],
                id: 'c01',
                type: 'cell',
              },
            ],
            id: 'r0',
            type: 'row',
          },
          {
            children: [
              {
                children: [
                  { children: [{ text: '10' }], id: 'p10', type: 'p' },
                ],
                id: 'c10',
                type: 'cell',
              },
              {
                children: [
                  { children: [{ text: '11' }], id: 'p11', type: 'p' },
                ],
                id: 'c11',
                type: 'cell',
              },
            ],
            id: 'r1',
            type: 'row',
          },
        ],
        id: 'g0',
        type: 'grid',
      },
      {
        children: [
          {
            children: [
              {
                children: [
                  { children: [{ text: 'keep' }], id: 'gp0', type: 'p' },
                ],
                id: 'gc0',
                type: 'cell',
              },
            ],
            id: 'gr0',
            type: 'row',
          },
        ],
        id: 'g1',
        type: 'grid',
      },
    ],
    plugins: [gridPlugin],
  });
  const brGrid = createBranch(edGrid);

  // Parent merges top row (c00.columnSpan=2, remove c01), edits text in surviving cell p11, and edits unrelated grid g1.
  // Branch merges left column (c00.rowSpan=2, remove c10). Disjoint IDs/keys hit canonicalizeRebasedGrids!
  edGrid.update((tx) => {
    tx.changes.apply(
      DocumentChange.fromJSON({
        steps: [
          { id: 'c00', op: 'set_props', set: { columnSpan: 2 } },
          { id: 'c01', op: 'remove_node' },
          { offset: 2, op: 'insert_text', target: 'p11', text: '!' },
          { offset: 4, op: 'insert_text', target: 'gp0', text: '!' },
        ],
        version: 4,
      })
    );
  });
  brGrid.update((tx) => {
    tx.changes.apply(
      DocumentChange.fromJSON({
        steps: [
          { id: 'c00', op: 'set_props', set: { rowSpan: 2 } },
          { id: 'c10', op: 'remove_node' },
        ],
        version: 4,
      })
    );
  });
  const gridAbort = brGrid.merge({ dryRun: true, strategy: 'abort' });

  assert.equal(gridAbort.status, 'conflict');
  const gridResolved = brGrid.merge({ strategy: 'branch' });

  assert.equal(gridResolved.status, 'merged');
  const resolvedG0 = edGrid.read.value().children[0] as {
    children: Array<{ children: Array<{ id?: string; rowSpan?: number }> }>;
  };

  assert.deepEqual(
    resolvedG0.children.map((row) => row.children.length),
    [2, 1],
    `resolved g0 must preserve exact 2-column row lengths [2, 1] without phantom repair cells, got ${JSON.stringify(resolvedG0.children.map((r) => r.children.map((c) => c.id)))}`
  );
  assert.equal(resolvedG0.children[0]?.children[0]?.rowSpan, 2);
  assert.ok(
    JSON.stringify(resolvedG0).includes('11!'),
    `independent text edit in surviving cell p11 must survive grid overlap resolution, got ${JSON.stringify(resolvedG0)}`
  );
  const gridTextAfter = JSON.stringify(edGrid.read.value().children[1]);

  assert.ok(
    gridTextAfter.includes('keep!'),
    `unrelated edit in g1 must survive g0 grid-conflict resolution, got ${gridTextAfter}`
  );
  brGrid.destroy();
  edGrid.destroy();

  // 9b. Two-grid structural merge + named-root grid conflict target.root accuracy.
  const edGrid2 = createEditor({
    initialValue: {
      children: [
        {
          children: [
            {
              children: [
                {
                  children: [
                    { children: [{ text: 'a' }], id: 'pa0', type: 'p' },
                  ],
                  id: 'ga0',
                  type: 'cell',
                },
                {
                  children: [
                    { children: [{ text: 'b' }], id: 'pa1', type: 'p' },
                  ],
                  id: 'ga1',
                  type: 'cell',
                },
              ],
              id: 'ra0',
              type: 'row',
            },
            {
              children: [
                {
                  children: [
                    { children: [{ text: 'c' }], id: 'pa2', type: 'p' },
                  ],
                  id: 'ga2',
                  type: 'cell',
                },
                {
                  children: [
                    { children: [{ text: 'd' }], id: 'pa3', type: 'p' },
                  ],
                  id: 'ga3',
                  type: 'cell',
                },
              ],
              id: 'ra1',
              type: 'row',
            },
          ],
          id: 'gridA',
          type: 'grid',
        },
        {
          children: [
            {
              children: [
                {
                  children: [
                    { children: [{ text: 'e' }], id: 'pb0', type: 'p' },
                  ],
                  id: 'gb0',
                  type: 'cell',
                },
                {
                  children: [
                    { children: [{ text: 'f' }], id: 'pb1', type: 'p' },
                  ],
                  id: 'gb1',
                  type: 'cell',
                },
              ],
              id: 'rb0',
              type: 'row',
            },
            {
              children: [
                {
                  children: [
                    { children: [{ text: 'g' }], id: 'pb2', type: 'p' },
                  ],
                  id: 'gb2',
                  type: 'cell',
                },
                {
                  children: [
                    { children: [{ text: 'h' }], id: 'pb3', type: 'p' },
                  ],
                  id: 'gb3',
                  type: 'cell',
                },
              ],
              id: 'rb1',
              type: 'row',
            },
          ],
          id: 'gridB',
          type: 'grid',
        },
      ],
      roots: {
        sidebar: [
          {
            children: [
              {
                children: [
                  {
                    children: [
                      { children: [{ text: 's0' }], id: 'ps0', type: 'p' },
                    ],
                    id: 'sc0',
                    type: 'cell',
                  },
                  {
                    children: [
                      { children: [{ text: 's1' }], id: 'ps1', type: 'p' },
                    ],
                    id: 'sc1',
                    type: 'cell',
                  },
                ],
                id: 'sr0',
                type: 'row',
              },
              {
                children: [
                  {
                    children: [
                      { children: [{ text: 's2' }], id: 'ps2', type: 'p' },
                    ],
                    id: 'sc2',
                    type: 'cell',
                  },
                  {
                    children: [
                      { children: [{ text: 's3' }], id: 'ps3', type: 'p' },
                    ],
                    id: 'sc3',
                    type: 'cell',
                  },
                ],
                id: 'sr1',
                type: 'row',
              },
            ],
            id: 'sideGrid',
            type: 'grid',
          },
        ],
      },
    },
    plugins: [gridPlugin],
  });
  const brGrid2 = createBranch(edGrid2);

  edGrid2.update((tx) => {
    tx.changes.apply(
      DocumentChange.fromJSON({
        steps: [
          { id: 'ga0', op: 'set_props', set: { columnSpan: 2 } },
          { id: 'ga1', op: 'remove_node' },
        ],
        version: 4,
      })
    );
  });
  brGrid2.update((tx) => {
    tx.changes.apply(
      DocumentChange.fromJSON({
        steps: [
          { id: 'ga0', op: 'set_props', set: { rowSpan: 2 } },
          { id: 'ga2', op: 'remove_node' },
          { id: 'gb0', op: 'set_props', set: { rowSpan: 2 } },
          { id: 'gb2', op: 'remove_node' },
        ],
        version: 4,
      })
    );
  });
  const twoGridParentRes = brGrid2.merge({ strategy: 'parent' });

  assert.equal(
    twoGridParentRes.status,
    'merged',
    `2-grid strategy:parent must resolve cleanly, got ${twoGridParentRes.status}`
  );
  const brSide = createBranch(edGrid2);

  edGrid2.update((tx) => {
    tx.changes.apply(
      DocumentChange.fromJSON({
        steps: [
          { id: 'sc0', op: 'set_props', set: { columnSpan: 2 } },
          { id: 'sc1', op: 'remove_node' },
        ],
        version: 4,
      })
    );
  });
  brSide.update((tx) => {
    tx.changes.apply(
      DocumentChange.fromJSON({
        steps: [
          { id: 'sc0', op: 'set_props', set: { rowSpan: 2 } },
          { id: 'sc2', op: 'remove_node' },
        ],
        version: 4,
      })
    );
  });
  const sideAbort = brSide.merge({ dryRun: true, strategy: 'abort' });

  assert.equal(sideAbort.status, 'conflict');
  if (sideAbort.status === 'conflict') {
    assert.deepEqual(sideAbort.conflicts[0]?.target, {
      id: 'sideGrid',
      kind: 'element',
      root: 'sidebar',
    });
  }
  brSide.destroy();
  brGrid2.destroy();
  edGrid2.destroy();

  // 10. Symmetric counter saturation: parent-side saturation conflicts under concurrent
  //     increments, and disjoint branch-side saturation preserves the saturated value.
  const edSat = createEditor({
    initialValue: [{ children: [{ text: 'sat' }], id: 'p1', type: 'p' }],
    plugins: [counterPlugin],
  });

  edSat.update((tx) => {
    tx.records.put(counterSet, 'sat-both', {
      count: Number.MAX_SAFE_INTEGER - 1,
    });
    tx.records.put(counterSet, 'sat-branch', {
      count: Number.MAX_SAFE_INTEGER - 1,
    });
  });
  const brSat2 = createBranch(edSat);

  edSat.update((tx) => {
    tx.records.patch(counterSet, 'sat-both', { increment: { count: 2 } });
    tx.records.patch(counterSet, 'sat-both', { increment: { count: -1 } });
  });
  brSat2.update((tx) => {
    tx.records.patch(counterSet, 'sat-both', { increment: { count: 1 } });
    tx.records.patch(counterSet, 'sat-branch', { increment: { count: 2 } });
    tx.records.patch(counterSet, 'sat-branch', { increment: { count: -1 } });
  });
  const satAbort = brSat2.merge({ dryRun: true, strategy: 'abort' });

  assert.equal(
    satAbort.status,
    'conflict',
    'parent-saturated concurrent counter stream must conflict'
  );
  const satBranchOnly = createBranch(edSat);

  satBranchOnly.update((tx) => {
    tx.records.patch(counterSet, 'sat-branch', { increment: { count: 2 } });
    tx.records.patch(counterSet, 'sat-branch', { increment: { count: -1 } });
  });
  const satBranchMerge = satBranchOnly.merge();

  assert.equal(satBranchMerge.status, 'merged');
  assert.equal(
    edSat.read.records.get(counterSet, 'sat-branch')?.count,
    Number.MAX_SAFE_INTEGER - 1,
    'disjoint saturated branch increment must preserve exact saturated final value'
  );
  satBranchOnly.destroy();
  brSat2.destroy();
  edSat.destroy();

  // 11. Nested merge() inside parent merge observer is blocked (never duplicates edits),
  //     and checkpoint/restore inside a merge observer discards rolled-back edits.
  const edNest = createEditor({
    initialValue: [
      { children: [{ text: 'first' }], id: 'p1', type: 'p' },
      { children: [{ text: 'second' }], id: 'p2', type: 'p' },
    ],
  });
  const brNest = createBranch(edNest);

  edNest.update((tx) => {
    tx.text.insert('P', { at: { offset: 0, path: [0, 0] } });
  });
  brNest.update((tx) => {
    tx.text.insert('!', { at: { offset: 6, path: [1, 0] } });
  });
  let nestedResultStatus = '';
  let nestFired = false;
  const unsubNest = edNest.subscribeCommit((commit) => {
    if (nestFired || commit.changes.empty) return;
    nestFired = true;
    const cp = brNest.checkpoint();

    brNest.update((tx) => {
      tx.text.insert(' DISCARD', { at: { offset: 5, path: [0, 0] } });
    });
    brNest.restore(cp);
    nestedResultStatus = brNest.merge().status;
  });

  const outerNestMerge = brNest.merge();

  unsubNest();
  assert.equal(outerNestMerge.status, 'merged');
  assert.equal(nestedResultStatus, 'blocked');
  assert.deepEqual(textsOf(edNest.read.value()), ['Pfirst', 'second!']);
  assert.deepEqual(textsOf(brNest.read.value()), ['Pfirst', 'second!']);
  assert.equal(brNest.diff().empty, true);
  brNest.destroy();
  edNest.destroy();

  // 12. Valid 2*MAX_SAFE_INTEGER counter delta merges cleanly without throwing,
  //     and explicitly created empty sets survive branch merge.
  const extSet = defineRecordSet('extRecs', {
    fields: {
      count: property.counter(),
      label: property.string(),
      tags: property.set(property.string()),
    },
    mutable: true,
  });
  const extPlugin = definePlugin('extRecRelapse', {
    schema: {
      elements: { p: schema.element.textBlock() },
      records: { [extSet.name]: extSet.spec },
      root: schema.content.types(['p'], { default: { type: 'p' } }),
    },
  });
  const edExt = createEditor({
    initialValue: [
      { children: [{ text: 'first' }], id: 'p1', type: 'p' },
      { children: [{ text: 'second' }], id: 'p2', type: 'p' },
    ],
    plugins: [extPlugin],
  });

  edExt.update((tx) => {
    tx.records.put(extSet, 'big', {
      count: -Number.MAX_SAFE_INTEGER,
      label: 'base',
    });
    tx.records.put(extSet, 'emptySet', { count: 0, label: 'base' });
    tx.records.put(extSet, 'reent', { count: 10, label: 'base' });
  });
  const brExt = createBranch(edExt);

  edExt.update((tx) => {
    tx.records.patch(extSet, 'big', { set: { label: 'parent' } });
    tx.records.patch(extSet, 'emptySet', { set: { label: 'parent' } });
  });
  brExt.update((tx) => {
    tx.records.patch(extSet, 'big', {
      increment: { count: Number.MAX_SAFE_INTEGER },
    });
    tx.records.patch(extSet, 'big', {
      increment: { count: Number.MAX_SAFE_INTEGER },
    });
    tx.records.patch(extSet, 'emptySet', { add: { tags: ['x'] } });
    tx.records.patch(extSet, 'emptySet', { remove: { tags: ['x'] } });
  });
  const extMerge = brExt.merge();

  assert.equal(extMerge.status, 'merged');
  assert.equal(
    edExt.read.records.get(extSet, 'big')?.count,
    Number.MAX_SAFE_INTEGER
  );
  assert.deepEqual(edExt.read.records.get(extSet, 'emptySet')?.tags, []);
  brExt.destroy();

  // 13. Re-entrant observer rebase + pendingBaseChange preserves mutable record field intent
  //     (no false counter conflict on retry, and same-field scalar conflict is never silently bypassed).
  for (const retryStrategy of ['parent', 'branch'] as const) {
    const edRecRe = createEditor({
      initialValue: [
        { children: [{ text: 'first' }], id: 'p1', type: 'p' },
        { children: [{ text: 'second' }], id: 'p2', type: 'p' },
      ],
      plugins: [extPlugin],
    });

    edRecRe.update((tx) => {
      tx.records.put(extSet, 'c1', { count: 10, label: 'base' });
    });
    const brRecRe = createBranch(edRecRe);

    edRecRe.update((tx) => {
      tx.nodes.remove({ at: [0] });
      tx.records.patch(extSet, 'c1', { increment: { count: 5 } });
    });
    brRecRe.update((tx) => {
      tx.text.insert('!', { at: { offset: 6, path: [1, 0] } });
      tx.records.patch(extSet, 'c1', { increment: { count: 1 } });
    });
    let recReFired = false;
    const unsubRecRe = edRecRe.subscribeCommit((commit) => {
      if (recReFired || commit.changes.empty) return;
      recReFired = true;
      brRecRe.update((tx) => {
        tx.text.insert(' OBS', { at: { offset: 5, path: [0, 0] } });
        tx.records.patch(extSet, 'c1', { increment: { count: 2 } });
      });
    });

    assert.equal(brRecRe.merge().status, 'merged');
    unsubRecRe();
    assert.equal(edRecRe.read.records.get(extSet, 'c1')?.count, 16);

    const recAbort = brRecRe.merge({ dryRun: true, strategy: 'abort' });

    assert.equal(recAbort.status, 'conflict');
    if (recAbort.status === 'conflict') {
      assert.equal(
        recAbort.conflicts.some((c) => c.kind === 'record'),
        false,
        `additive counter increment must not report a false record conflict, got ${JSON.stringify(recAbort.conflicts)}`
      );
    }

    const recRetry = brRecRe.merge({ strategy: retryStrategy });

    assert.equal(recRetry.status, 'merged');
    assert.equal(
      edRecRe.read.records.get(extSet, 'c1')?.count,
      18,
      `retry (${retryStrategy}) must preserve parent +5 and observer +2 -> 18`
    );
    brRecRe.destroy();
    edRecRe.destroy();
  }

  // Same-field scalar conflict during observer write must surface a conflict instead of overwriting parent.
  const edRecConf = createEditor({
    initialValue: [{ children: [{ text: 'a' }], id: 'p1', type: 'p' }],
    plugins: [extPlugin],
  });

  edRecConf.update((tx) => {
    tx.records.put(extSet, 't1', { count: 0, label: 'init' });
  });
  const brRecConf = createBranch(edRecConf);

  edRecConf.update((tx) => {
    tx.records.patch(extSet, 't1', { set: { label: 'parent-title' } });
  });
  brRecConf.update((tx) => {
    tx.text.insert('!', { at: { offset: 1, path: [0, 0] } });
  });
  let confFired = false;
  const unsubConf = edRecConf.subscribeCommit((commit) => {
    if (confFired || commit.changes.empty) return;
    confFired = true;
    brRecConf.update((tx) => {
      tx.records.patch(extSet, 't1', { set: { label: 'observer-title' } });
    });
  });

  assert.equal(brRecConf.merge().status, 'merged');
  unsubConf();
  assert.equal(
    brRecConf.merge({ dryRun: true, strategy: 'abort' }).status,
    'conflict',
    'observer scalar overwrite on parent-modified mutable record field must conflict'
  );
  brRecConf.destroy();
  edRecConf.destroy();

  // 14. Round 3 guards:
  // (a) pre-merge checkpoint restore inside merge observer throws;
  // (b) in-merge checkpoint A -> edit -> B -> restore(A) -> restore(B) preserves edit;
  // (c) scalar conflict resolution + unrelated counter increment in observer merges to 17;
  // (d) explicit empty set add:[] survives concurrent parent no-op remove:['ghost'].
  const edCp = createEditor({
    initialValue: [
      { children: [{ text: 'first' }], id: 'p1', type: 'p' },
      { children: [{ text: 'second' }], id: 'p2', type: 'p' },
    ],
    plugins: [extPlugin],
  });

  edCp.update((tx) => {
    tx.records.put(extSet, 's1', { count: 10, label: 'base' });
    tx.records.put(extSet, 'empty2', { count: 0, label: 'base' });
  });
  const brCp = createBranch(edCp);
  const preMergeCp = brCp.checkpoint();

  edCp.update((tx) => {
    tx.text.insert('P', { at: { offset: 0, path: [0, 0] } });
    tx.records.patch(extSet, 's1', {
      increment: { count: 5 },
      set: { label: 'parent' },
    });
    tx.records.patch(extSet, 'empty2', {
      remove: { tags: ['ghost'] },
      set: { label: 'parent' },
    });
  });
  brCp.update((tx) => {
    tx.text.insert('!', { at: { offset: 6, path: [1, 0] } });
    tx.records.patch(extSet, 's1', { set: { label: 'branch' } });
    tx.records.patch(extSet, 'empty2', { add: { tags: [] } });
  });
  let preMergeRestoreThrew = false;
  let cpFired = false;
  const unsubCp = edCp.subscribeCommit((commit) => {
    if (cpFired || commit.changes.empty) return;
    cpFired = true;
    try {
      brCp.restore(preMergeCp);
    } catch {
      preMergeRestoreThrew = true;
    }
    const cpA = brCp.checkpoint();

    brCp.update((tx) => {
      tx.text.insert(' OBS', { at: { offset: 5, path: [0, 0] } });
      tx.records.patch(extSet, 's1', { increment: { count: 2 } });
    });
    const cpB = brCp.checkpoint();

    brCp.restore(cpA);
    brCp.restore(cpB);
  });

  assert.equal(brCp.merge({ strategy: 'branch' }).status, 'merged');
  unsubCp();
  assert.equal(
    preMergeRestoreThrew,
    true,
    'restoring a pre-merge checkpoint inside a merge observer must throw'
  );
  assert.deepEqual(edCp.read.records.get(extSet, 'empty2')?.tags, []);
  const cpRetry = brCp.merge({ strategy: 'abort' });

  assert.equal(
    cpRetry.status,
    'merged',
    `in-merge restore(A)->restore(B) + additive observer counter must merge cleanly, got ${cpRetry.status}`
  );
  assert.equal(edCp.read.records.get(extSet, 's1')?.count, 17);
  assert.ok(textsOf(edCp.read.value())[0]?.includes('OBS'));
  brCp.destroy();
  edCp.destroy();
  edExt.destroy();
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
  ['change-algebra-relapse-guards', runCuratedChangeAlgebraRelapseGuards],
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
