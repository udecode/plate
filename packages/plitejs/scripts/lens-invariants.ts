import assert from 'node:assert/strict';

import {
  composeLenses,
  createBranch,
  createEditor,
  createEditorView,
  defineIndex,
  defineLens,
  definePlugin,
  defineRecordLens,
  defineRecordSet,
  defineStateField,
  EditorLensError,
  getEditorRuntimeOwner,
  isEditor,
  property,
  schema,
  SelectionApi,
  type Descendant,
  type EditorDocumentValue,
} from '../src';
import { editorCommands } from '../src/core/editor-commands';
import { getFragment } from '../src/core/get-fragment';
import {
  translatePathBetweenViews,
  translatePointBetweenViews,
  translateRangeBetweenViews,
} from '../src/core/lens-host';
import { getLiveSelection } from '../src/core/state-live-queries';
import { getActiveEditorTransaction } from '../src/core/transaction-view';
import { history } from '../src/history';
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

      const item = items[(state >>> 0) % items.length];

      if (item === undefined) {
        throw new Error('Cannot pick from empty array');
      }

      return item;
    },
  };
};

const tasksSet = defineRecordSet('tasks', {
  fields: {
    assignee: property.string(),
    internalCost: {
      acl: { scopeTags: ['finance'] },
      property: property.number(),
    },
    secretAudit: property.string({ required: true }),
    status: property.string({ required: true }),
    title: property.string({ required: true }),
  },
  mutable: true,
});

const snapshotsSet = defineRecordSet('snapshots', {
  fields: {
    label: property.string({ required: true }),
    secret: property.string(),
  },
  mutable: false,
});

const sessionDraftsSet = defineRecordSet('session-drafts', {
  fields: {
    body: property.string({ required: true }),
    privateMeta: property.string(),
  },
  mutable: true,
  scope: 'session',
});

const secretField = defineStateField<string>({
  initial: 'initial-state',
  key: 'lensInv.secretField',
  persisted: true,
});

const envPlugin = definePlugin('lensInvariantsEnv', {
  schema: {
    elements: {
      callout: {
        content: schema.content.openBlocks(),
        properties: {
          audience: property.string(),
        },
      },
      p: schema.element.textBlock({
        properties: {
          audience: property.string(),
        },
      }),
    },
    records: {
      [sessionDraftsSet.name]: sessionDraftsSet.spec,
      [snapshotsSet.name]: snapshotsSet.spec,
      [tasksSet.name]: tasksSet.spec,
    },
    root: schema.content.openBlocks({ default: { type: 'p' } }),
    roots: {
      hiddenRoot: schema.content.openBlocks({ default: { type: 'p' } }),
      visibleRoot: schema.content.openBlocks({ default: { type: 'p' } }),
    },
    unknown: 'preserve',
  },
  stateFields: [secretField],
});

const publicLens = defineLens({
  blocks: {
    prepareInsert: (node) => ({ ...node, audience: 'public' }),
    where: (block) => (block as { audience?: string }).audience === 'public',
  },
  name: 'inv-public',
  records: {
    sets: [
      defineRecordLens(tasksSet, {
        allowCreate: true,
        fields: {
          assignee: 'write',
          internalCost: 'read',
          status: 'write',
          title: 'write',
        },
        prepareCreate: (rec) => ({
          ...rec,
          secretAudit: 'lens-created-audit',
          status: rec.status ?? 'open',
          title: rec.title ?? 'New Task',
        }),
        where: (rec) => rec.status !== 'archived',
      }),
      defineRecordLens(snapshotsSet, {
        fields: { label: 'write' },
      }),
      defineRecordLens(sessionDraftsSet, {
        fields: { body: 'write' },
      }),
    ],
  },
  roots: { allow: ['main', 'visibleRoot'] },
  scopeTags: [],
});

const narrowedLens = composeLenses(
  publicLens,
  defineLens({
    blocks: {
      where: (block) => block.id !== 'excluded-by-outer',
    },
    name: 'inv-narrowed',
    roots: { allow: ['main'] },
  })
);

const normalizePairedValue = (doc: EditorDocumentValue) => ({
  ...doc,
  children: doc.children.map((block, idx) => {
    const { id } = block as { id?: unknown };

    if (
      typeof id === 'string' &&
      !id.startsWith('pub-') &&
      !id.startsWith('ins-')
    ) {
      return { ...block, id: `<split-${idx}>` };
    }

    return block;
  }),
});

const snapshotHiddenBlocks = (doc: EditorDocumentValue) =>
  doc.children
    .filter((b) => (b as { audience?: string }).audience !== 'public')
    .map((b) => JSON.stringify(b));

const snapshotHiddenRecords = (doc: EditorDocumentValue) => {
  const tasks = (doc.records?.tasks ?? {}) as Record<
    string,
    Record<string, unknown>
  >;
  const meta = (doc.records?.__v4_record_meta ?? {}) as Record<
    string,
    { fields?: Record<string, string> }
  >;

  return {
    archived: Object.entries(tasks)
      .filter(([, rec]) => rec.status === 'archived')
      .sort(([a], [b]) => a.localeCompare(b)),
    hiddenFields: Object.entries(tasks)
      .filter(([id]) => !id.startsWith('created-'))
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([id, rec]) => [
        id,
        rec.secretAudit,
        rec.internalCost,
        meta[`tasks\u0000${id}`]?.fields?.secretAudit,
        meta[`tasks\u0000${id}`]?.fields?.internalCost,
      ]),
    createdTasksAuditValid: Object.entries(tasks)
      .filter(([id]) => id.startsWith('created-'))
      .every(([, rec]) => rec.secretAudit === 'lens-created-audit'),
    hiddenRoot: doc.roots?.hiddenRoot ?? null,
    snapshotsSecret: Object.entries(
      (doc.records?.snapshots ?? {}) as Record<string, Record<string, unknown>>
    )
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([id, rec]) => [id, rec.secret]),
  };
};

const makeSeededEditor = (seed: number, hiddenVariant: 'A' | 'B' = 'A') => {
  const rng = createRng(seed);
  const children: Descendant[] = [];
  const blockCount = 6 + rng.int(8);

  for (let i = 0; i < blockCount; i += 1) {
    const isPublic = i === 0 || i === blockCount - 1 || rng.int(2) === 0;

    children.push({
      audience: isPublic ? 'public' : 'secret',
      children: [
        {
          text: isPublic
            ? `Public_${seed}_${i}`
            : `Secret_${hiddenVariant}_${seed}_${i}`,
        },
      ],
      id: isPublic ? `pub-${i}` : `sec-${i}`,
      type: 'p',
    });
  }

  const editor = createEditor({
    initialValue: {
      children,
      roots: {
        hiddenRoot: [
          {
            children: [{ text: `HiddenRoot_${hiddenVariant}_${seed}` }],
            id: `hr-${seed}`,
            type: 'p',
          },
        ],
        visibleRoot: [
          {
            audience: 'public',
            children: [{ text: `VisibleRoot_${seed}` }],
            id: `vr-${seed}`,
            type: 'p',
          },
        ],
      },
    } as any,
    plugins: [envPlugin, history()] as any,
  });

  editor.update((tx) => {
    tx.setField(secretField, `secret-state-${hiddenVariant}-${seed}`);
    tx.records.put(tasksSet, 't-vis', {
      assignee: 'alice',
      internalCost: hiddenVariant === 'A' ? 100 : 999,
      secretAudit: `audit-${hiddenVariant}-${seed}`,
      status: 'open',
      title: `Task ${seed}`,
    });
    tx.records.put(tasksSet, 't-hid', {
      assignee: 'bob',
      internalCost: hiddenVariant === 'A' ? 200 : 888,
      secretAudit: `hidden-audit-${hiddenVariant}-${seed}`,
      status: 'archived',
      title: `Hidden Task ${hiddenVariant}`,
    });
    tx.records.put(snapshotsSet, 's-1', {
      label: `snap-${seed}`,
      secret: `snap-secret-${hiddenVariant}`,
    });
    tx.records.put(sessionDraftsSet, 'd-1', {
      body: `draft-${seed}`,
      privateMeta: `meta-${hiddenVariant}`,
    });
  });

  return editor;
};

type FuzzStep =
  | { kind: 'insert-text'; blockSlot: number; text: string }
  | { kind: 'insert-block'; atSlot: number; id: string; text: string }
  | { kind: 'delete-block'; blockSlot: number }
  | { kind: 'split-block'; blockSlot: number; splitId: string }
  | { kind: 'move-block'; fromSlot: number; toSlot: number }
  | { kind: 'mark-across-all' }
  | { kind: 'patch-task'; assignee: string; status: string }
  | { kind: 'put-task-noop' }
  | { kind: 'put-snapshot-noop' }
  | { kind: 'create-task'; id: string; title: string }
  | { kind: 'patch-session'; body: string };

const generateSteps = (seed: number, count: number): readonly FuzzStep[] => {
  const rng = createRng(seed * 7919 + 17);
  const steps: FuzzStep[] = [];

  for (let i = 0; i < count; i += 1) {
    const roll = rng.int(12);

    if (roll === 0 || roll === 1) {
      steps.push({
        blockSlot: rng.int(16),
        kind: 'insert-text',
        text: `_${i}`,
      });
    } else if (roll === 2) {
      steps.push({
        atSlot: rng.int(16),
        id: `ins-${seed}-${i}`,
        kind: 'insert-block',
        text: `Inserted_${i}`,
      });
    } else if (roll === 3) {
      steps.push({ kind: 'mark-across-all' });
    } else if (roll === 4) {
      steps.push({
        assignee: `user-${i}`,
        kind: 'patch-task',
        status: i % 2 === 0 ? 'open' : 'in_progress',
      });
    } else if (roll === 5) {
      steps.push({ kind: 'put-task-noop' });
    } else if (roll === 6) {
      steps.push({ kind: 'put-snapshot-noop' });
    } else if (roll === 7) {
      steps.push({
        id: `created-${seed}-${i}`,
        kind: 'create-task',
        title: `Created ${i}`,
      });
    } else if (roll === 8) {
      steps.push({
        blockSlot: rng.int(16),
        kind: 'delete-block',
      });
    } else if (roll === 9) {
      steps.push({
        blockSlot: rng.int(16),
        kind: 'split-block',
        splitId: `split-${seed}-${i}`,
      });
    } else if (roll === 10) {
      steps.push({
        fromSlot: rng.int(16),
        kind: 'move-block',
        toSlot: rng.int(16),
      });
    } else {
      steps.push({
        body: `draft-body-${i}`,
        kind: 'patch-session',
      });
    }
  }

  return steps;
};

const applyLensStep = (
  view: ReturnType<typeof createEditorView>,
  step: FuzzStep
) => {
  const visible = view.read.children();

  switch (step.kind) {
    case 'insert-text': {
      if (visible.length === 0) return;
      const idx = step.blockSlot % visible.length;

      view.update((tx) => {
        tx.text.insert(step.text, { at: { offset: 0, path: [idx, 0] } });
      });
      return;
    }
    case 'insert-block': {
      const idx = visible.length === 0 ? 0 : step.atSlot % (visible.length + 1);

      view.update((tx) => {
        tx.blocks.insert(
          { children: [{ text: step.text }], id: step.id, type: 'p' },
          { at: [idx] }
        );
      });
      return;
    }
    case 'delete-block': {
      if (visible.length <= 2) return;
      const idx = step.blockSlot % visible.length;

      view.update((tx) => {
        tx.nodes.remove({ at: [idx] });
      });
      return;
    }
    case 'split-block': {
      if (visible.length === 0) return;
      const idx = step.blockSlot % visible.length;

      view.update((tx) => {
        tx.selection.set({
          anchor: { offset: 1, path: [idx, 0] },
          focus: { offset: 1, path: [idx, 0] },
        });
        tx.break.insert();
      });
      return;
    }
    case 'move-block': {
      if (visible.length < 2) return;
      const from = step.fromSlot % visible.length;
      const to = step.toSlot % visible.length;

      if (from === to) return;
      view.update((tx) => {
        tx.nodes.move({ at: [from], to: [to] });
      });
      return;
    }
    case 'mark-across-all': {
      if (visible.length < 2) return;
      view.update((tx) => {
        tx.selection.set({
          anchor: { offset: 0, path: [0, 0] },
          focus: { offset: 1, path: [visible.length - 1, 0] },
        });
        tx.marks.add('bold', true);
      });
      return;
    }
    case 'patch-task': {
      view.update((tx) => {
        tx.records.patch(tasksSet, 't-vis', {
          set: { assignee: step.assignee, status: step.status },
        });
      });
      return;
    }
    case 'put-task-noop': {
      view.update((tx) => {
        const cur = tx.records.get(tasksSet, 't-vis');

        if (cur) tx.records.put(tasksSet, 't-vis', cur);
      });
      return;
    }
    case 'put-snapshot-noop': {
      view.update((tx) => {
        const cur = tx.records.get(snapshotsSet, 's-1');

        if (cur) tx.records.put(snapshotsSet, 's-1', cur);
      });
      return;
    }
    case 'create-task': {
      view.update((tx) => {
        tx.records.put(tasksSet, step.id, {
          status: 'open',
          title: step.title,
        } as any);
      });
      return;
    }
    case 'patch-session': {
      view.update((tx) => {
        tx.records.patch(sessionDraftsSet, 'd-1', {
          set: { body: step.body },
        });
      });
    }
  }
};

const runCase = (name: string, fn: () => void) => {
  if (selectedCase && selectedCase !== name) return;
  fn();
  console.log(`[lens-invariants] PASS ${name}`);
};

// 1. Seeded Paired-Document Non-Interference & Get-Put / Put-Get Oracle
runCase('paired-non-interference-oracle', () => {
  const seedCount = selectedSeed !== null ? 1 : isLight ? 16 : 60;
  const startSeed = selectedSeed ?? 1;
  const stepCount = isLight ? 14 : 24;

  for (let s = 0; s < seedCount; s += 1) {
    const seed = startSeed + s;
    const editorA = makeSeededEditor(seed, 'A');
    const editorB = makeSeededEditor(seed, 'B');
    const viewA = createEditorView(editorA, { lens: narrowedLens });
    const viewB = createEditorView(editorB, { lens: narrowedLens });

    // Initial paired non-interference: differing hidden states produce identical projected views
    assert.deepEqual(viewA.read.value(), viewB.read.value());
    assert.equal(viewA.read.revision(), viewB.read.revision());
    assert.deepEqual(
      viewA.read.records.entries(sessionDraftsSet),
      viewB.read.records.entries(sessionDraftsSet)
    );

    const hiddenBlocksA0 = snapshotHiddenBlocks(editorA.read.value());
    const hiddenBlocksB0 = snapshotHiddenBlocks(editorB.read.value());
    const hiddenRecsA0 = snapshotHiddenRecords(editorA.read.value());
    const hiddenRecsB0 = snapshotHiddenRecords(editorB.read.value());

    const steps = generateSteps(seed, stepCount);
    let visibleMutationCount = 0;
    let hasRandomSplitId = false;

    for (const step of steps) {
      const beforeViewJson = JSON.stringify(viewA.read.value());
      const beforeSessionJson = JSON.stringify(
        viewA.read.records.entries(sessionDraftsSet)
      );
      const beforeMetaA = JSON.stringify(
        editorA.read.value().records?.__v4_record_meta?.['tasks\u0000t-vis']
      );

      applyLensStep(viewA, step);
      applyLensStep(viewB, step);
      if (step.kind === 'split-block') {
        hasRandomSplitId = true;
      }

      if (
        JSON.stringify(viewA.read.value()) !== beforeViewJson ||
        JSON.stringify(viewA.read.records.entries(sessionDraftsSet)) !==
          beforeSessionJson
      ) {
        visibleMutationCount += 1;
      }

      // Paired projected states MUST remain byte-for-byte identical after every step
      assert.deepEqual(
        normalizePairedValue(viewA.read.value()),
        normalizePairedValue(viewB.read.value())
      );
      if (!hasRandomSplitId) {
        assert.equal(viewA.read.revision(), viewB.read.revision());
      }
      assert.deepEqual(
        viewA.read.records.entries(sessionDraftsSet),
        viewB.read.records.entries(sessionDraftsSet)
      );

      // Hidden blocks, hidden roots, hidden records, hidden fields & CRDT clocks untouched!
      assert.deepEqual(
        snapshotHiddenBlocks(editorA.read.value()),
        hiddenBlocksA0
      );
      assert.deepEqual(
        snapshotHiddenBlocks(editorB.read.value()),
        hiddenBlocksB0
      );
      assert.deepEqual(
        snapshotHiddenRecords(editorA.read.value()),
        hiddenRecsA0
      );
      assert.deepEqual(
        snapshotHiddenRecords(editorB.read.value()),
        hiddenRecsB0
      );

      // Get-Put no-op on mutable task MUST NOT bump CRDT metadata at all
      if (step.kind === 'put-task-noop') {
        const afterMetaA = JSON.stringify(
          editorA.read.value().records?.__v4_record_meta?.['tasks\u0000t-vis']
        );

        assert.equal(afterMetaA, beforeMetaA);
      }

      // Session record hidden field untouched
      assert.equal(
        editorA.read.records.get(sessionDraftsSet, 'd-1')?.privateMeta,
        'meta-A'
      );
      assert.equal(
        editorB.read.records.get(sessionDraftsSet, 'd-1')?.privateMeta,
        'meta-B'
      );
    }
    assert.ok(
      visibleMutationCount > 0,
      `Expected seed ${seed} fuzz steps to apply real visible mutations`
    );
  }
});

// 2. Zero-Bypass Confinement & History Non-Interference Oracle
runCase('zero-bypass-confinement', () => {
  const editor = makeSeededEditor(42, 'A');
  const view = createEditorView(editor, { lens: narrowedLens });
  const beforeDoc = editor.read.value();

  assert.throws(() => getEditorRuntimeOwner(view), EditorLensError);
  assert.throws(() => view.destroy(), EditorLensError);
  assert.throws(() => view.install(definePlugin('rogue', {})), EditorLensError);
  assert.throws(() => view.update.value.repair(), EditorLensError);
  assert.throws(
    () =>
      view.update((tx) => {
        tx.plugins.reconfigure([]);
      }),
    EditorLensError
  );
  assert.throws(
    () =>
      view.update((tx) => {
        tx.setField(secretField, 'hacked');
      }),
    EditorLensError
  );

  // Hidden root & hidden record & hidden stateField stay invisible on both read AND tx
  assert.equal(view.read.getField(secretField), 'initial-state');
  assert.equal(view.read.records.get(tasksSet, 't-hid'), undefined);
  assert.equal(view.read.nodes.byId('hr-42'), null);
  view.update((tx) => {
    assert.equal(tx.getField(secretField), 'initial-state');
    assert.ok(!tx.text.string([]).includes('Secret_'));
    assert.ok(
      tx.nodes
        .toArray({ at: [] })
        .every(
          ([node]) =>
            typeof (node as { id?: unknown }).id !== 'string' ||
            !(node as { id: string }).id.startsWith('sec-')
        )
    );
    assert.equal(tx.revision(), view.read.revision());
  });
  assert.deepEqual(editor.read.value(), beforeDoc);

  // Deleting a visible named root that still contains hidden blocks is refused
  const rootWithHidden = createEditor({
    initialValue: {
      children: [
        {
          audience: 'public',
          children: [{ text: 'Main' }],
          id: 'm1',
          type: 'p',
        },
      ],
      roots: {
        visibleRoot: [
          {
            audience: 'public',
            children: [{ text: 'Vis' }],
            id: 'v1',
            type: 'p',
          },
          {
            audience: 'secret',
            children: [{ text: 'Hid' }],
            id: 'h1',
            type: 'p',
          },
        ],
      },
    } as any,
    plugins: [envPlugin],
  });
  const deleteRootLens = defineLens({
    blocks: {
      where: (b) => (b as { audience?: string }).audience === 'public',
    },
    roots: { allow: ['main', 'visibleRoot'], allowDelete: true },
  });
  const deleteRootView = createEditorView(rootWithHidden, {
    lens: deleteRootLens,
  });

  assert.throws(
    () =>
      deleteRootView.update((tx) => {
        tx.roots.delete('visibleRoot');
      }),
    EditorLensError
  );
  assert.equal(rootWithHidden.read.value().roots?.visibleRoot?.length, 2);

  // History non-interference: owner edits hidden block -> lens undo MUST block
  const hiddenIdx = editor.read
    .children()
    .findIndex((b) => (b as { audience?: string }).audience !== 'public');

  assert.ok(hiddenIdx !== -1);
  editor.update((tx) => {
    tx.text.insert(' OWNER_SECRET', {
      at: { offset: 0, path: [hiddenIdx, 0] },
    });
  });
  const afterOwnerSecret = editor.read.children()[hiddenIdx];
  const undoRes = (
    view.api as unknown as { history: { undo: () => { status: string } } }
  ).history.undo();

  assert.equal(undoRes.status, 'blocked');
  assert.deepEqual(editor.read.children()[hiddenIdx], afterOwnerSecret);
});

// 3. Deterministic Work-Count Budget (O(1) keystroke memoization + 0 hidden-commit churn)
runCase('work-count-and-zero-hidden-churn', () => {
  let predicateCalls = 0;
  const blockCount = 200;
  const children = Array.from({ length: blockCount }, (_, i) => ({
    audience: i % 2 === 0 ? 'public' : 'secret',
    children: [{ text: `Line ${i}` }],
    id: `blk-${i}`,
    type: 'p',
  }));
  const editor = createEditor({
    initialValue: children as any,
    plugins: [envPlugin],
  });
  const countingLens = defineLens({
    blocks: {
      where: (block) => {
        predicateCalls += 1;
        return (block as { audience?: string }).audience === 'public';
      },
    },
    name: 'counting-pure-lens',
  });
  const view = createEditorView(editor, { lens: countingLens });

  let indexComputeCount = 0;
  const pubCountIdx = defineIndex('lensInv.pubCount', {
    compute: (ctx) => {
      indexComputeCount += 1;
      return ctx.nodes.byType('p').length;
    },
  });

  assert.equal(view.read.children().length, blockCount / 2);
  assert.equal(predicateCalls, blockCount);
  assert.equal(view.read.index(pubCountIdx), blockCount / 2);
  assert.equal(indexComputeCount, 1);

  // Single-block text edit evaluates O(1) blocks (<= 2), NOT O(N)=200!
  predicateCalls = 0;
  view.update((tx) => {
    tx.text.insert('!', { at: { offset: 0, path: [0, 0] } });
  });
  assert.equal(view.read.children().length, blockCount / 2);
  assert.ok(
    predicateCalls <= 2,
    `Expected O(1) predicate calls (<= 2), got ${predicateCalls}`
  );

  // Sync the index after the visible edit before asserting zero hidden-edit churn.
  assert.equal(view.read.index(pubCountIdx), blockCount / 2);
  const indexAfterVisibleEdit = indexComputeCount;

  // 50 hidden-block edits on owner deliver ZERO commits & ZERO index recomputations on lens view!
  let viewCommits = 0;
  const unsub = view.subscribeCommit(() => {
    viewCommits += 1;
  });

  for (let i = 0; i < 50; i += 1) {
    editor.update((tx) => {
      tx.text.insert('x', { at: { offset: 0, path: [1, 0] } });
    });
  }
  assert.equal(viewCommits, 0);
  assert.equal(view.read.index(pubCountIdx), blockCount / 2);
  assert.equal(indexComputeCount, indexAfterVisibleEdit);
  unsub();
});

// 4. Seeded #3 Branch Confinement & 3-Way Convergence Oracle
runCase('branch-confinement-and-convergence', () => {
  const seedCount = selectedSeed !== null ? 1 : isLight ? 8 : 25;
  const startSeed = selectedSeed ?? 100;

  for (let s = 0; s < seedCount; s += 1) {
    const seed = startSeed + s;
    const parent = makeSeededEditor(seed, 'A');
    const lensView = createEditorView(parent, { lens: publicLens });
    const branch = createBranch(lensView);

    // Branch sees ONLY projected blocks & projected record fields
    assert.deepEqual(
      branch.read.children().map((b) => b.id),
      lensView.read.children().map((b) => b.id)
    );
    assert.equal(branch.read.records.get(tasksSet, 't-hid'), undefined);
    assert.equal(
      (branch.read.records.get(tasksSet, 't-vis') as { secretAudit?: unknown })
        ?.secretAudit,
      undefined
    );

    // Concurrent parent edit on hidden block + first visible block + visible title
    const hiddenIdx = parent.read
      .children()
      .findIndex((b) => (b as { audience?: string }).audience !== 'public');

    parent.update((tx) => {
      if (hiddenIdx !== -1) {
        tx.text.insert(' [parent-hidden]', {
          at: { offset: 0, path: [hiddenIdx, 0] },
        });
      }
      tx.text.insert(' [parent-pub]', { at: { offset: 0, path: [0, 0] } });
      tx.records.patch(tasksSet, 't-vis', {
        set: { title: `ParentTitle-${seed}` },
      });
    });

    const hiddenAfterParent =
      hiddenIdx !== -1 ? parent.read.children()[hiddenIdx] : null;

    // Concurrent branch edit on LAST visible block + visible status
    const branchLastIdx = branch.read.children().length - 1;

    branch.update((tx) => {
      tx.text.insert(' [branch-pub]', {
        at: { offset: 0, path: [branchLastIdx, 0] },
      });
      tx.records.patch(tasksSet, 't-vis', { set: { status: 'done' } });
    });

    // Escaping merge directly onto canonical parent MUST be blocked
    const escapeRes = branch.merge({ target: parent });

    assert.equal(escapeRes.status, 'blocked');
    if (escapeRes.status === 'blocked') {
      assert.equal(escapeRes.reason, 'write-policy');
    }

    // Rebase + Merge through lensView converges cleanly!
    const rebaseRes = branch.rebase();

    assert.equal(rebaseRes.status, 'rebased');
    const mergeRes = branch.merge();

    assert.equal(mergeRes.status, 'merged');

    // Both parent and branch edits present; hidden block & hidden record fields intact!
    if (hiddenIdx !== -1) {
      assert.deepEqual(parent.read.children()[hiddenIdx], hiddenAfterParent);
    }
    assert.deepEqual(parent.read.records.get(tasksSet, 't-vis'), {
      assignee: 'alice',
      internalCost: 100,
      secretAudit: `audit-A-${seed}`,
      status: 'done',
      title: `ParentTitle-${seed}`,
    });
    assert.deepEqual(
      branch.read.children().map((b) => b.id),
      lensView.read.children().map((b) => b.id)
    );
    assert.equal(branch.read.records.get(tasksSet, 't-hid'), undefined);

    branch.destroy();
  }
});

runCase('oracle-gap-boundaries', () => {
  // 1. Composed readOnly lens monotonicity (`lens.ts:508`)
  const edRo = makeSeededEditor(901, 'A');
  const writableOuter = defineLens({
    blocks: {
      where: (n) => (n as { audience?: string }).audience === 'public',
    },
    name: 'writable-outer',
  });
  const readOnlyInner = defineLens({ name: 'ro-inner', readOnly: true });
  const composedRo = composeLenses(writableOuter, readOnlyInner);
  const roView = createEditorView(edRo, { lens: composedRo });
  const assertReadOnlyLensRejected = (
    rejected: boolean,
    beforeSnapshot: string,
    afterSnapshot: string
  ) => {
    if (!rejected || beforeSnapshot !== afterSnapshot) {
      throw new Error(
        `lens-readonly-law: composed readOnly lens accepted write (rejected=${String(rejected)}, mutated=${String(beforeSnapshot !== afterSnapshot)})`
      );
    }
  };
  const roBeforeSnapshot = JSON.stringify(edRo.read.value());
  let roRejected = false;

  try {
    roView.update((tx) => {
      tx.text.insert('blocked', { at: { offset: 0, path: [0, 0] } });
    });
  } catch (error) {
    roRejected = error instanceof Error && error.name === 'EditorReadOnlyError';
  }
  const roAfterSnapshot = JSON.stringify(edRo.read.value());

  assertReadOnlyLensRejected(roRejected, roBeforeSnapshot, roAfterSnapshot);
  assertReached('lens-composed-readonly', roRejected);

  // 2. Root allowCreate enforcement (`lens.ts:358`)
  const edRoot = createEditor({
    initialValue: [{ children: [{ text: 'Main' }], id: 'p-main', type: 'p' }],
    plugins: [envPlugin],
  });
  const noCreateLens = defineLens({
    roots: { allow: ['main', 'visibleRoot'], allowCreate: false },
  });
  const allowCreateLens = defineLens({
    roots: { allow: ['main', 'visibleRoot'], allowCreate: true },
  });
  const noCreateView = createEditorView(edRoot, { lens: noCreateLens });
  let createBlocked = false;

  try {
    noCreateView.update((tx) => {
      tx.roots.create('visibleRoot', [
        { children: [{ text: 'x' }], id: 'vr-1', type: 'p' },
      ]);
    });
  } catch (error) {
    createBlocked =
      error instanceof EditorLensError && error.code === 'create-denied';
  }
  assertReached('lens-root-create-denied', createBlocked);

  const allowCreateView = createEditorView(edRoot, { lens: allowCreateLens });

  allowCreateView.update((tx) => {
    tx.roots.create('visibleRoot', [
      { children: [{ text: 'ok' }], id: 'vr-2', type: 'p' },
    ]);
  });
  assert.equal(
    edRoot.read.roots().some((entry) => entry.root === 'visibleRoot'),
    true
  );

  // 3. Default stateFields policy: records lens -> 'deny', plain block lens -> 'passthrough' (`lens.ts:433`, `lens-change-lift.ts:798`)
  const recOnlyLens = defineLens({ records: { defaultAccess: 'deny' } });
  const recView = createEditorView(edRo, { lens: recOnlyLens });
  let stateFieldDenied = false;

  try {
    recView.update((tx) => {
      tx.setField(secretField, 'mutated-blocked');
    });
  } catch (error) {
    stateFieldDenied =
      error instanceof EditorLensError && error.code === 'write-denied';
  }
  assertReached('lens-default-statefields-deny', stateFieldDenied);

  const passView = createEditorView(edRo, { lens: writableOuter });

  passView.update((tx) => {
    tx.setField(secretField, 'mutated-allowed');
  });
  assert.equal(edRo.read.getField(secretField), 'mutated-allowed');

  // 4. Hidden canonical ID collision guard & property unset lift (`lens-change-lift.ts:166,538,612`)
  const edCol = createEditor({
    initialValue: [
      {
        audience: 'public',
        children: [{ text: 'Pub' }],
        id: 'pub-1',
        type: 'p',
      },
      {
        audience: 'secret',
        children: [{ text: 'Sec' }],
        id: 'hid-1',
        type: 'p',
      },
    ],
    plugins: [envPlugin],
  });
  const colView = createEditorView(edCol, { lens: writableOuter });

  colView.update((tx) => {
    tx.nodes.insert(
      {
        audience: 'public',
        children: [{ text: 'Colliding' }],
        id: 'hid-1',
        type: 'p',
      },
      { at: [1] }
    );
    tx.nodes.unset('audience', { at: [0] });
  });
  const secretStillIntact = edCol.read
    .children()
    .find(
      (b) =>
        b.id === 'hid-1' && (b as { audience?: string }).audience === 'secret'
    );
  assertReached(
    'lens-hidden-id-collision-reminted',
    Boolean(secretStillIntact)
  );

  // 5. Calibration: verify a corrupted read-only lens acceptance fails the named law
  assertCalibration('lens-readonly-bypass', 'lens-readonly-law', () => {
    assertReadOnlyLensRejected(
      false,
      roBeforeSnapshot,
      JSON.stringify(edRo.read.value())
    );
  });

  edRo.destroy();
  edRoot.destroy();
  edCol.destroy();
});

runCase('non-zero-start-offset-lens-parity', () => {
  const ed = createEditor({
    initialValue: {
      children: [
        {
          audience: 'secret',
          children: [{ text: 'SecretZero' }],
          id: 's0',
          type: 'p',
        },
        {
          audience: 'secret',
          children: [{ text: 'SecretOne' }],
          id: 's1',
          type: 'p',
        },
        {
          audience: 'public',
          children: [{ text: 'PublicTwo' }],
          id: 'p2',
          type: 'p',
        },
        {
          audience: 'secret',
          children: [{ text: 'SecretThree' }],
          id: 's3',
          type: 'p',
        },
        {
          audience: 'public',
          children: [{ text: 'PublicFour' }],
          id: 'p4',
          type: 'p',
        },
      ],
      roots: {
        note: [
          {
            audience: 'secret',
            children: [{ text: 'NoteHidden0' }],
            id: 'nh0',
            type: 'p',
          },
          {
            audience: 'public',
            children: [{ text: 'NoteVisible1' }],
            id: 'nv1',
            type: 'p',
          },
        ],
      },
    },
    plugins: [envPlugin],
  });

  const mainLens = defineLens({
    blocks: {
      where: (block) => (block as { audience?: string }).audience === 'public',
    },
    roots: { allow: ['main', 'note'] },
  });
  const view = createEditorView(ed, { lens: mainLens });
  const noteView = createEditorView(ed, { lens: mainLens, root: 'note' });

  // 1. Coordinate bridge bijection on non-zero-start main root and named root (with omitted .root)
  for (const [canonIdx, viewIdx] of [
    [2, 0],
    [4, 1],
  ] as const) {
    const mappedPath = translatePathBetweenViews(ed, view, [canonIdx]);
    const liftedPath = translatePathBetweenViews(view, ed, [viewIdx]);

    assert.deepEqual(mappedPath, [viewIdx]);
    assert.deepEqual(liftedPath, [canonIdx]);

    const mappedPt = translatePointBetweenViews(ed, view, {
      offset: 3,
      path: [canonIdx, 0],
    });
    const liftedPt = mappedPt
      ? translatePointBetweenViews(view, ed, mappedPt)
      : null;

    assert.deepEqual(mappedPt, { offset: 3, path: [viewIdx, 0] });
    assert.deepEqual(liftedPt, { offset: 3, path: [canonIdx, 0] });
  }
  for (const hiddenIdx of [0, 1, 3]) {
    assert.equal(translatePathBetweenViews(ed, view, [hiddenIdx]), null);
    assert.equal(
      translatePointBetweenViews(ed, view, { offset: 0, path: [hiddenIdx, 0] }),
      null
    );
  }

  const mappedRange = translateRangeBetweenViews(ed, view, {
    anchor: { offset: 1, path: [2, 0] },
    focus: { offset: 4, path: [4, 0] },
  });

  assert.ok(mappedRange);
  assert.deepEqual(mappedRange, {
    anchor: { offset: 1, path: [0, 0] },
    focus: { offset: 4, path: [1, 0] },
  });
  assert.deepEqual(translateRangeBetweenViews(view, ed, mappedRange), {
    anchor: { offset: 1, path: [2, 0] },
    focus: { offset: 4, path: [4, 0] },
  });

  // Named-root point/range with omitted `.root` must resolve in `note`, not `main`.
  const noteOwnerView = createEditorView(ed, { root: 'note' });
  const mappedNotePt = translatePointBetweenViews(noteOwnerView, noteView, {
    offset: 4,
    path: [1, 0],
  });
  const liftedNotePt = mappedNotePt
    ? translatePointBetweenViews(noteView, noteOwnerView, mappedNotePt)
    : null;

  assert.deepEqual(mappedNotePt, { offset: 4, path: [0, 0] });
  assert.deepEqual(liftedNotePt, { offset: 4, path: [1, 0] });

  // Cross-root translation between two differently-rooted lenses preserves source implicit root ('note').
  const secondLens = defineLens({
    blocks: {
      where: (block) => (block as { audience?: string }).audience === 'public',
    },
    name: 'second-cross-root-lens',
    roots: { allow: ['main', 'note'] },
  });
  const secondMainView = createEditorView(ed, { lens: secondLens });
  const crossLensNotePt = translatePointBetweenViews(noteView, secondMainView, {
    offset: 4,
    path: [0, 0],
  });

  assert.deepEqual(crossLensNotePt, { offset: 4, path: [0, 0] });

  // Cross-root ranges with mismatched anchor/focus roots must be rejected (null), never rewritten.
  assert.equal(
    translateRangeBetweenViews(ed, noteView, {
      anchor: { offset: 0, path: [1, 0], root: 'note' },
      focus: { offset: 2, path: [1, 0] },
    }),
    null
  );
  assert.equal(
    translateRangeBetweenViews(secondMainView, noteView, {
      anchor: { offset: 0, path: [0, 0], root: 'note' },
      focus: { offset: 2, path: [0, 0] },
    }),
    null
  );
  assert.equal(
    translateRangeBetweenViews(noteView, secondMainView, {
      anchor: { offset: 0, path: [0, 0], root: 'other' },
      focus: { offset: 2, path: [0, 0] },
    }),
    null
  );
  assertReached('lens-named-root-omitted-root-mapping', true);

  // Cross-root selection isolation: canonical selection on 'main' at [1, 0] (hidden in mainLens)
  // must NEVER project onto 'note' (noteView) or fabricate a 'note' fragment.
  ed.update((tx) => {
    tx.selection.set({
      anchor: { offset: 0, path: [1, 0] },
      focus: { offset: 4, path: [1, 0] },
    });
  });
  assert.equal(getLiveSelection(noteView), null);
  assert.equal(noteView.read.selection(), null);
  assert.deepEqual(getFragment(noteView), []);

  // Canonical selection on 'main' at [2, 0] must survive a write in 'noteView' untouched.
  ed.update((tx) => {
    tx.selection.set({
      anchor: { offset: 0, path: [2, 0] },
      focus: { offset: 6, path: [2, 0] },
    });
  });
  assert.equal(noteView.read.selection(), null);
  noteView.update((tx) => {
    tx.text.insert('+', { at: { offset: 0, path: [0, 0] } });
  });
  const mainSelAfterNoteEdit = ed.read.selection();

  assert.ok(mainSelAfterNoteEdit);
  assert.deepEqual(mainSelAfterNoteEdit.anchor, { offset: 0, path: [2, 0] });
  assert.deepEqual(mainSelAfterNoteEdit.focus, { offset: 6, path: [2, 0] });
  assertReached('lens-cross-root-selection-isolation', true);

  // 2. getLiveSelection + getFragment + commands on non-zero-start lens

  const liveSel = getLiveSelection(view);

  assert.ok(liveSel && SelectionApi.isText(liveSel));
  assert.deepEqual(liveSel.anchor.path, [0, 0]);
  assert.equal(liveSel.focus.offset, 6);

  const frag = getFragment(view);
  const apiFrag = view.read.fragment();

  assert.equal(
    (frag[0] as { children?: Array<{ text?: string }> })?.children?.[0]?.text,
    'Public'
  );
  assert.equal(
    (apiFrag[0] as { children?: Array<{ text?: string }> })?.children?.[0]
      ?.text,
    'Public'
  );

  // Run real editing commands through view.update.command on lens-local [0, 0] (canonical [2, 0])
  view.update.command(editorCommands.select, {
    target: {
      anchor: { offset: 6, path: [0, 0] },
      focus: { offset: 6, path: [0, 0] },
    },
  });
  view.update.command(editorCommands.insertText, { text: '!' });
  view.update.command(editorCommands.delete, {
    direction: 'backward',
    unit: 'character',
  });
  view.update.command(editorCommands.insertText, { text: '_OK' });

  // Hidden blocks 0, 1, 3 untouched; canonical block 2 updated cleanly.
  const children = ed.read.children();
  const textOf = (idx: number) =>
    (children[idx] as { children?: Array<{ text?: string }> })?.children?.[0]
      ?.text;

  assert.equal(textOf(0), 'SecretZero');
  assert.equal(textOf(1), 'SecretOne');
  assert.equal(textOf(2), 'Public_OKTwo');
  assert.equal(textOf(3), 'SecretThree');
  assert.equal(textOf(4), 'PublicFour');
  assertReached('lens-past-zero-commands-and-fragment', true);

  ed.destroy();
});

// 8. Lens confinement, named-root active tx, expired tx sealing, passthrough fields, and hoisted subtree replace
runCase('lens-confinement-and-write-hardening', () => {
  // 8a. Root [] node confinement never leaks canonical owner Editor
  const ed = makeSeededEditor(7, 'A');
  const view = createEditorView(ed, { lens: narrowedLens });

  const readRoot = view.read.nodes.get([]);

  assert.ok(readRoot);
  assert.notEqual(readRoot[0], ed);
  assert.equal(isEditor(readRoot[0]), false);

  view.update((tx) => {
    const seen: unknown[] = [];
    const txRoot = tx.nodes.get([]);
    const entries = [
      ...tx.nodes.entries({
        at: [],
        match: (node) => {
          seen.push(node);

          return true;
        },
      }),
    ];
    const parent = tx.nodes.parent([0]);

    for (const candidate of [
      txRoot?.[0],
      entries[0]?.[0],
      parent?.[0],
      ...seen,
    ]) {
      assert.notEqual(candidate, ed);
      assert.equal(isEditor(candidate), false);
    }
  });

  // 8b. Expired lens tx throws on every write method (including early-return/no-op shapes)
  //     and never mutates a subsequent owner update.
  let leakedTx: ReturnType<typeof getActiveEditorTransaction> = null;

  view.update((tx) => {
    leakedTx = tx;
  });
  assert.ok(leakedTx);
  const expired = leakedTx;

  const assertExpired = (fn: () => void) => {
    assert.throws(fn, /editor transaction is no longer active/);
  };

  assertExpired(() => expired.selection.set(null));
  assertExpired(() => expired.selection.collapse());
  assertExpired(() => expired.nodes.move(undefined));
  assertExpired(() => expired.nodes.replaceChildren([], {}));
  assertExpired(() =>
    expired.text.insert('leak', { at: { offset: 0, path: [0, 0] } })
  );

  const beforeSubsequent = ed.read.text.string([]);

  ed.update(() => {
    assertExpired(() => expired.selection.set(null));
    assertExpired(() =>
      expired.text.insert('leak', { at: { offset: 0, path: [0, 0] } })
    );
  });
  assert.equal(ed.read.text.string([]), beforeSubsequent);

  // 8c. Named-root getActiveEditorTransaction(asideLensView) writes to aside (not main)
  const namedEd = createEditor({
    initialValue: {
      children: [
        {
          audience: 'secret',
          children: [{ text: 'MainSecret' }],
          id: 'ms',
          type: 'p',
        },
        {
          audience: 'public',
          children: [{ text: 'MainPub' }],
          id: 'mp',
          type: 'p',
        },
      ],
      roots: {
        aside: [
          {
            audience: 'public',
            children: [{ text: 'AsidePub' }],
            id: 'ap',
            type: 'p',
          },
        ],
      },
    } as any,
    plugins: [envPlugin],
  });
  const asideLensView = createEditorView(namedEd, {
    lens: defineLens({
      blocks: {
        where: (b) => (b as { audience?: string }).audience === 'public',
      },
      roots: { allow: ['main', 'aside'] },
    }),
    root: 'aside',
  });

  namedEd.update(() => {
    const activeAsideTx = getActiveEditorTransaction(asideLensView);

    assert.ok(activeAsideTx);
    activeAsideTx.text.insert('!', { at: { offset: 0, path: [0, 0] } });
  });
  assert.equal(asideLensView.read.text.string([0]), '!AsidePub');
  assert.equal(namedEd.read.text.string([0]), 'MainSecret');
  assert.equal(namedEd.read.text.string([1]), 'MainPub');

  // 8d. Passthrough stateFields lens reads local field values on view.read and tx.getField
  const localField = defineStateField<string>({
    apply: (v) => v,
    create: () => 'base',
    key: 'lensInv.passthroughField',
  });
  const passEd = createEditor({
    initialValue: [{ children: [{ text: 'hi' }], id: 'p0', type: 'p' }] as any,
    plugins: [
      definePlugin('lensInv.passPlugin', { stateFields: [localField] }),
    ],
  });

  passEd.update((tx) => {
    tx.setField(localField, 'updated-local');
  });
  const passView = createEditorView(passEd, {
    lens: defineLens({ stateFields: 'passthrough' }),
  });

  assert.equal(passView.read.getField(localField), 'updated-local');
  passView.update((tx) => {
    assert.equal(tx.getField(localField), 'updated-local');
  });

  // 8e. Hoisted container subtree tx.value.replace replaces container children
  //     when hiddenIndices is empty and still refuses when hidden children exist.
  const boxSchema = definePlugin('lensInv.boxSchema', {
    schema: {
      elements: {
        box: {
          content: schema.content.types(['p'], {
            default: { type: 'p' },
            min: 1,
          }),
        },
        p: { content: schema.content.text() },
      },
      root: schema.content.types(['p', 'box'], {
        default: { type: 'p' },
        min: 1,
      }),
    },
  });
  const hoistEd = createEditor({
    initialValue: [
      { children: [{ text: 'outside' }], id: 'out', type: 'p' },
      {
        children: [
          { children: [{ text: 'in-1' }], id: 'in1', type: 'p' },
          { children: [{ text: 'in-2' }], id: 'in2', type: 'p' },
        ],
        id: 'ctr',
        type: 'box',
      },
    ] as any,
    plugins: [boxSchema],
  });
  const hoistView = createEditorView(hoistEd, {
    lens: defineLens({
      blocks: { hoist: { id: 'ctr', mode: 'container' } },
    }),
  });

  hoistView.update((tx) => {
    tx.value.replace([
      { children: [{ text: 'replaced-in' }], id: 'in3', type: 'p' } as any,
    ]);
  });
  assert.equal(hoistView.read.text.string([]), 'replaced-in');
  assert.equal(hoistEd.read.text.string([0]), 'outside');

  const hiddenHoistEd = createEditor({
    initialValue: [
      {
        children: [
          { children: [{ text: 'vis' }], id: 'v1', type: 'p' },
          { children: [{ text: 'hid' }], id: 'h1', type: 'p' },
        ],
        id: 'ctr',
        type: 'box',
      },
    ] as any,
    plugins: [boxSchema],
  });
  const hiddenHoistView = createEditorView(hiddenHoistEd, {
    lens: defineLens({
      blocks: {
        hoist: { id: 'ctr', mode: 'container' },
        where: (b) => b.id !== 'h1',
      },
    }),
  });

  assert.throws(() => {
    hiddenHoistView.update((tx) => {
      tx.value.replace([
        { children: [{ text: 'x' }], id: 'x', type: 'p' } as any,
      ]);
    });
  }, EditorLensError);

  // 8f. prepareTail unsets undefined properties cleanly in lens nodes.set
  const propEd = createEditor({
    initialValue: [
      {
        audience: 'public',
        children: [{ text: 'styled' }],
        id: 'st1',
        tag: 'draft',
        type: 'p',
      },
    ] as any,
  });
  const propView = createEditorView(propEd, {
    lens: defineLens({
      blocks: {
        where: (b) => (b as { audience?: string }).audience === 'public',
      },
    }),
  });

  propView.update((tx) => {
    tx.nodes.set({ tag: undefined }, { at: [0] });
  });
  assert.equal(
    'tag' in (propEd.read.children()[0] as Record<string, unknown>),
    false
  );

  ed.destroy();
  namedEd.destroy();
  passEd.destroy();
  hoistEd.destroy();
  hiddenHoistEd.destroy();
  propEd.destroy();
  assertReached('lens-confinement-and-write-hardening', true);
});

console.log(
  `[lens-invariants] ALL CHECKS PASSED (${isLight ? 'light' : 'full'})`
);
