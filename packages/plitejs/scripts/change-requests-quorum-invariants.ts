import assert from 'node:assert/strict';

import { authored, authoredRecords } from '../src/authored';
import { grantCovers } from '../src/authored/facts/grant';
import type { JsonEditorValue } from '../src/core/change/tokens';
import { getCompiledEditorSchema } from '../src/core/plugin-registry';
import {
  conflictHunksOf,
  merge,
  mergeRegionText,
  rebaseChangeRequestBranch,
} from '../src/diff';
import { history } from '../src/history';
import { createEditor, definePlugin, property, schema } from '../src/index';
import { assertCalibration, assertReached } from './oracle-assertions';

/**
 * Zero-baseline formal invariant check for Wave 6 Substrate #39 (Plite scope):
 * - Multi-author conflict algebra (Laws 1-3: either-or pairs, A-B-C chains,
 *   non-conflict exclusions, dual-accept blocking, verified options, rewind,
 *   and concurrent two-peer contested convergence)
 * - Standing Editing moves (Law 4: additive Editing-owned MovedMember across
 *   block & inline moves, undo, card metadata, grant admission, and #254)
 * - 3-way semantic ConflictHunk projection & branch CR rebase over plitejs/diff.
 */

const light = process.argv.includes('--light');

const TestSchema = definePlugin('cr-quorum-schema', {
  schema: {
    elements: {
      blockquote: {
        content: schema.content.type('paragraph', { min: 1 }),
      },
      paragraph: schema.element.textBlock(),
    },
    properties: [
      schema.textProperty('bold', property.boolean()),
      schema.textProperty('color', property.string()),
      schema.textProperty('italic', property.boolean()),
    ],
    root: schema.content.types(['blockquote', 'paragraph'], {
      default: { type: 'paragraph' },
    }),
  },
});

const p = (text: string, id?: string) => ({
  children: [{ text }],
  ...(id ? { id } : {}),
  type: 'paragraph' as const,
});

const makeEditor = (
  initialValue: ReadonlyArray<Record<string, unknown>>,
  authorRef: { current: string },
  options?: { id?: string }
) =>
  createEditor({
    ...(options?.id ? { id: options.id } : {}),
    initialValue: { children: initialValue as never },
    plugins: [
      TestSchema,
      authoredRecords,
      history(),
      authored({ authorId: () => authorRef.current }),
    ],
  });

const textOf = (editor: ReturnType<typeof makeEditor>): string[] =>
  (editor.read.children() as Array<{ children: Array<{ text?: string }> }>).map(
    (block) => block.children.map((leaf) => leaf.text ?? '').join('')
  );

const counts = {
  calibration: 0,
  conflictAlgebra: 0,
  conflictHunks: 0,
  standingMoves: 0,
};

// 1. Multi-Author Conflict Algebra (Laws 1, 2, 3)
const verifyConflictAlgebra = () => {
  // 1a. Competing cross-author replacements on the same base text (either-or pair)
  const actor = { current: 'alice' };
  const editor = makeEditor(
    [
      {
        children: [
          {
            authored: [
              { at: 10, author: 'alice', change: 'alice:1', kind: 'delete' },
              { at: 20, author: 'bob', change: 'bob:1', kind: 'delete' },
            ],
            text: 'cat',
          },
          {
            authored: [
              { at: 10, author: 'alice', change: 'alice:1', kind: 'insert' },
            ],
            text: 'dog',
          },
          {
            authored: [
              { at: 20, author: 'bob', change: 'bob:1', kind: 'insert' },
            ],
            text: 'fox',
          },
        ],
        id: 'p1',
        type: 'paragraph',
      },
    ],
    actor
  );

  const conflicts = editor.read.authored.conflicts();
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].kind, 'content-overlap');
  assert.deepEqual(conflicts[0].changeIds, ['alice:1', 'bob:1']);
  assert.deepEqual(conflicts[0].authorIds, ['alice', 'bob']);
  counts.conflictAlgebra += 1;

  // Explicit dual-accept must block with verified pick-one options (never silently drop explicit accept)
  const aliceChange = editor.read.authored.change('alice:1');
  const bobChange = editor.read.authored.change('bob:1');
  assert.ok(aliceChange && bobChange);
  const dualResult = editor.update.authored.decide({
    action: 'accept',
    changes: [aliceChange, bobChange],
  });
  assert.equal(dualResult.status, 'blocked');
  assert.deepEqual(dualResult.with, ['alice:1', 'bob:1']);
  assert.ok(
    dualResult.options?.some(
      (opt) => opt.kind === 'pick-one' && opt.winnerId === 'alice:1'
    )
  );
  assert.ok(
    dualResult.options?.some(
      (opt) => opt.kind === 'pick-one' && opt.winnerId === 'bob:1'
    )
  );
  counts.conflictAlgebra += 1;

  // Opt-in onConflict: 'block' blocks single-side accept with pick-one options
  const blockedSingle = editor.update.authored.decide({
    action: 'accept',
    changes: [aliceChange],
    onConflict: 'block',
  });
  assert.equal(blockedSingle.status, 'blocked');
  assert.deepEqual(blockedSingle.with, ['bob:1']);
  assert.equal(blockedSingle.options?.length, 2);
  counts.conflictAlgebra += 1;

  // Default Law 1 either-or: accepting alice atomically rejects bob and reports dropped
  const applied = editor.update.authored.decide({
    action: 'accept',
    changes: [aliceChange],
  });
  assert.equal(applied.status, 'applied');
  assert.deepEqual(applied.dropped, [
    { by: 'alice:1', id: 'bob:1', kind: 'content-overlap' },
  ]);
  assert.deepEqual(textOf(editor), ['dog']);
  assert.equal(editor.read.authored.outcome('alice:1'), 'accepted');
  assert.equal(editor.read.authored.outcome('bob:1'), 'rejected');
  counts.conflictAlgebra += 1;

  // Rewind undoes both the accept AND the dropped rejection in one step
  assert.equal(editor.read.authored.canRewind({ changeId: 'alice:1' }), true);
  const rewound = editor.api.authored.rewind({ changeId: 'alice:1' });
  assert.equal(rewound.status, 'applied');
  assert.equal(editor.read.authored.outcome('alice:1'), 'pending');
  assert.equal(editor.read.authored.outcome('bob:1'), 'pending');
  assert.equal(editor.read.authored.conflicts().length, 1);
  counts.conflictAlgebra += 1;

  // Law 2: Accept all on A ~ B ~ C chain resolves greedily in doc order (accept A, drop B, accept C)
  const chainEditor = makeEditor(
    [
      {
        children: [
          {
            authored: [
              { at: 10, author: 'alice', change: 'a:1', kind: 'delete' },
              { at: 20, author: 'bob', change: 'b:1', kind: 'delete' },
            ],
            text: 'x',
          },
          {
            authored: [
              { at: 10, author: 'alice', change: 'a:1', kind: 'insert' },
            ],
            text: 'A',
          },
          {
            authored: [
              { at: 20, author: 'bob', change: 'b:1', kind: 'insert' },
            ],
            text: 'B',
          },
          {
            authored: [
              { at: 20, author: 'bob', change: 'b:1', kind: 'delete' },
              { at: 30, author: 'carol', change: 'c:1', kind: 'delete' },
            ],
            text: 'y',
          },
          {
            authored: [
              { at: 30, author: 'carol', change: 'c:1', kind: 'insert' },
            ],
            text: 'C',
          },
        ],
        id: 'p-chain',
        type: 'paragraph',
      },
    ],
    actor
  );

  const chainConflicts = chainEditor.read.authored.conflicts();
  assert.equal(chainConflicts.length, 2);
  const acceptAllRes = chainEditor.update.authored.decide({
    action: 'accept',
    all: true,
  });
  assert.equal(acceptAllRes.status, 'applied');
  assert.deepEqual(acceptAllRes.dropped, [
    { by: 'a:1', id: 'b:1', kind: 'content-overlap' },
  ]);
  assert.equal(chainEditor.read.authored.outcome('a:1'), 'accepted');
  assert.equal(chainEditor.read.authored.outcome('b:1'), 'rejected');
  assert.equal(chainEditor.read.authored.outcome('c:1'), 'accepted');
  assert.deepEqual(textOf(chainEditor), ['AC']);
  counts.conflictAlgebra += 1;

  // Reject all rejects everything cleanly with zero dropped
  const rejectAllEditor = makeEditor(
    [
      {
        children: [
          {
            authored: [
              { at: 10, author: 'alice', change: 'a:1', kind: 'delete' },
              { at: 20, author: 'bob', change: 'b:1', kind: 'delete' },
            ],
            text: 'orig',
          },
          {
            authored: [
              { at: 10, author: 'alice', change: 'a:1', kind: 'insert' },
            ],
            text: 'A',
          },
          {
            authored: [
              { at: 20, author: 'bob', change: 'b:1', kind: 'insert' },
            ],
            text: 'B',
          },
        ],
        id: 'p-rej',
        type: 'paragraph',
      },
    ],
    actor
  );
  const rejRes = rejectAllEditor.update.authored.decide({
    action: 'reject',
    all: true,
  });
  assert.equal(rejRes.status, 'applied');
  assert.equal(rejRes.dropped, undefined);
  assert.deepEqual(textOf(rejectAllEditor), ['orig']);
  counts.conflictAlgebra += 1;

  // Non-conflict exclusions: plain delete+delete, different format keys, equal formats, adjacent inserts
  const nonConflictEditor = makeEditor(
    [
      {
        children: [
          {
            authored: [
              { at: 10, author: 'alice', change: 'a:del', kind: 'delete' },
              { at: 20, author: 'bob', change: 'b:del', kind: 'delete' },
            ],
            text: 'same-delete',
          },
          {
            authored: [
              {
                at: 10,
                author: 'alice',
                change: 'a:fmt',
                id: 'f1',
                key: 'bold',
                kind: 'format',
                write: { kind: 'set', value: true },
              },
              {
                at: 20,
                author: 'bob',
                change: 'b:fmt',
                id: 'f2',
                key: 'italic',
                kind: 'format',
                write: { kind: 'set', value: true },
              },
            ],
            bold: true,
            italic: true,
            text: 'fmt-commute',
          },
          {
            authored: [
              { at: 10, author: 'alice', change: 'a:ins', kind: 'insert' },
            ],
            text: 'left',
          },
          {
            authored: [
              { at: 20, author: 'bob', change: 'b:ins', kind: 'insert' },
            ],
            text: 'right',
          },
        ],
        id: 'p-nonconf',
        type: 'paragraph',
      },
    ],
    actor
  );
  assert.equal(nonConflictEditor.read.authored.conflicts().length, 0);
  counts.conflictAlgebra += 1;

  // Concurrent unstacked format overlap (neither stacks `over` the other) IS a conflict
  const unstackedFmtEditor = makeEditor(
    [
      {
        children: [
          {
            authored: [
              {
                at: 10,
                author: 'alice',
                change: 'a:col',
                id: 'fc1',
                key: 'color',
                kind: 'format',
                write: { kind: 'set', value: 'red' },
              },
              {
                at: 20,
                author: 'bob',
                change: 'b:col',
                id: 'fc2',
                key: 'color',
                kind: 'format',
                write: { kind: 'set', value: 'blue' },
              },
            ],
            color: 'blue',
            text: 'word',
          },
        ],
        id: 'p-fmtconf',
        type: 'paragraph',
      },
    ],
    actor
  );
  const fmtConflicts = unstackedFmtEditor.read.authored.conflicts();
  assert.equal(fmtConflicts.length, 1);
  assert.equal(fmtConflicts[0].kind, 'format-overlap');
  assert.equal(fmtConflicts[0].propertyKey, 'color');
  counts.conflictAlgebra += 1;

  // Concurrent two-peer either-or convergence (`contested` verdict determinism)
  const basePair = [
    {
      children: [
        {
          authored: [
            { at: 10, author: 'alice', change: 'alice:1', kind: 'delete' },
            { at: 20, author: 'bob', change: 'bob:1', kind: 'delete' },
          ],
          text: 'base',
        },
        {
          authored: [
            { at: 10, author: 'alice', change: 'alice:1', kind: 'insert' },
          ],
          text: 'alpha',
        },
        {
          authored: [
            { at: 20, author: 'bob', change: 'bob:1', kind: 'insert' },
          ],
          text: 'beta',
        },
      ],
      id: 'p-peer',
      type: 'paragraph',
    },
  ];
  const peer1 = makeEditor(basePair, { current: 'reviewer1' });
  const peer2 = makeEditor(basePair, { current: 'reviewer2' });

  const p1Change = peer1.read.authored.change('alice:1');
  const p2Change = peer2.read.authored.change('bob:1');
  assert.ok(p1Change && p2Change);
  const p1Res = peer1.update.authored.decide({
    action: 'accept',
    changes: [p1Change],
  });
  const p2Res = peer2.update.authored.decide({
    action: 'accept',
    changes: [p2Change],
  });
  assert.equal(p1Res.status, 'applied');
  assert.equal(p2Res.status, 'applied');

  // Merge verdicts sets from both peers (simulating concurrent CRDT set union)
  const v1 = peer1.read.value() as unknown as JsonEditorValue;
  const v2 = peer2.read.value() as unknown as JsonEditorValue;
  const mergedVerdicts = {
    ...v1.records?.['authored-verdicts'],
    ...v2.records?.['authored-verdicts'],
  };
  const converged = createEditor({
    initialValue: {
      children: v1.children as never,
      records: { 'authored-verdicts': mergedVerdicts } as never,
    },
    plugins: [TestSchema, authoredRecords, authored({ authorId: 'reviewer1' })],
  });
  assert.equal(converged.read.authored.outcome('alice:1'), 'contested');
  assert.equal(converged.read.authored.outcome('bob:1'), 'contested');
  counts.conflictAlgebra += 1;
};

// 2. Standing Editing Moves (Law 4: MovedMember + grant admission + #254)
const verifyStandingEditingMoves = () => {
  const actor = { current: 'alice' };
  const editor = makeEditor([p('first', 'b1'), p('second', 'b2')], actor);

  // Alice proposes inserting a new paragraph at index 1
  editor.api.authored.setView({ intent: 'propose' });
  editor.update((tx) => {
    tx.nodes.insert(p('alice-line', 'b3'), { at: [1] });
  });

  const aliceChanges = editor.read.authored.changes({
    authorId: 'alice',
  }).items;
  assert.equal(aliceChanges.length, 1);
  const aliceId = aliceChanges[0].id;

  // Bob switches to Editing and moves Alice's pending paragraph to the end [2]
  actor.current = 'bob';
  editor.api.authored.setView({ intent: 'edit' });
  const beforeMove = editor.read.value() as unknown as JsonEditorValue;
  let moveChange: unknown;
  const unsub = editor.subscribeCommit((commit) => {
    moveChange = commit.changes;
  });
  editor.update((tx) => {
    tx.nodes.move({ at: [1], to: [2] });
  });
  unsub();
  const afterMove = editor.read.value() as unknown as JsonEditorValue;

  // Card details report that Bob moved Alice's pending suggestion in Editing
  const details = editor.read.authored.details(aliceId);
  assert.ok(details);
  assert.deepEqual(details.movedInEditing, ['bob']);
  const groupDetails = editor.read.authored.groupDetails(aliceId);
  assert.ok(groupDetails);
  assert.deepEqual(groupDetails.movedInEditing, ['bob']);
  counts.standingMoves += 1;

  // Sync admission: Bob's Editing grant admits MovedMember; Suggesting grant or wrong actor refuses it
  const compiled = getCompiledEditorSchema(editor);
  const editAdmit = grantCovers(
    { after: afterMove, before: beforeMove, change: moveChange as never },
    { access: 'edit', actor: 'bob' },
    { schema: compiled }
  );
  assert.equal(editAdmit.kind, 'covered');

  const suggestRefused = grantCovers(
    { after: afterMove, before: beforeMove, change: moveChange as never },
    { access: 'suggest', actor: 'bob' },
    { schema: compiled }
  );
  assert.equal(suggestRefused.kind, 'refused');

  const wrongActorRefused = grantCovers(
    { after: afterMove, before: beforeMove, change: moveChange as never },
    { access: 'edit', actor: 'carol' },
    { schema: compiled }
  );
  assert.equal(wrongActorRefused.kind, 'refused');
  counts.standingMoves += 1;

  // Law 4: Rejecting Alice's suggestion leaves 'alice-line' standing where Bob moved it!
  const aliceMovedChange = editor.read.authored.change(aliceId);
  assert.ok(aliceMovedChange);
  const rej = editor.update.authored.decide({
    action: 'reject',
    changes: [aliceMovedChange],
  });
  assert.equal(rej.status, 'applied');
  assert.equal(editor.read.authored.outcome(aliceId), 'rejected');
  assert.deepEqual(textOf(editor), ['first', 'second', 'alice-line']);
  counts.standingMoves += 1;

  // Undo the reject + undo Bob's Editing move -> rejecting Alice now removes 'alice-line'
  editor.api.history.undo();
  editor.api.history.undo();
  assert.equal(
    editor.read.authored.details(aliceId)?.movedInEditing,
    undefined
  );
  const aliceRestoredChange = editor.read.authored.change(aliceId);
  assert.ok(aliceRestoredChange);
  const rejAfterUndo = editor.update.authored.decide({
    action: 'reject',
    changes: [aliceRestoredChange],
  });
  assert.equal(rejAfterUndo.status, 'applied');
  assert.deepEqual(textOf(editor), ['first', 'second']);
  counts.standingMoves += 1;
};

// 3. 3-Way Semantic ConflictHunk Resolution (plitejs/diff)
const verifyConflictHunks = async () => {
  const actor = { current: 'alice' };
  const baseEditor = makeEditor(
    [p('hello world', 'b1'), p('footer', 'b2')],
    actor
  );
  const baseDoc = {
    children: [p('hello world', 'b1'), p('footer', 'b2')],
  };

  const currentDoc = {
    children: [p('hello planet', 'b1'), p('footer', 'b2')],
  };
  const incomingDoc = {
    children: [p('hello galaxy', 'b1'), p('footer', 'b2')],
  };

  const merged = await merge({
    base: baseDoc,
    current: currentDoc,
    incoming: incomingDoc,
    schema: baseEditor.read.schema,
  });
  assert.equal(merged.kind, 'conflicts');
  const hunks = conflictHunksOf(merged);
  assert.equal(hunks.length, 1);
  assert.equal(hunks[0].reason, 'text-overlap');
  assert.ok(hunks[0].blockIds.includes('b1'));
  assert.equal(hunks[0].baseText, mergeRegionText(hunks[0].base));
  assert.ok(hunks[0].currentText.includes('planet'));
  assert.ok(hunks[0].incomingText.includes('galaxy'));
  counts.conflictHunks += 1;

  // Rebase branch CR: conflicted preserves preview & hunks, then resolves cleanly
  const conflictedRebase = await rebaseChangeRequestBranch({
    base: baseDoc,
    branch: incomingDoc,
    current: currentDoc,
    schema: baseEditor.read.schema,
  });
  assert.equal(conflictedRebase.status, 'conflicted');
  assert.equal(conflictedRebase.hunks.length, 1);
  assert.ok(conflictedRebase.preview);

  const resolvedRebase = await rebaseChangeRequestBranch({
    base: baseDoc,
    branch: incomingDoc,
    current: currentDoc,
    resolutions: [{ choice: 'incoming', conflictId: hunks[0].id }],
    schema: baseEditor.read.schema,
  });
  assert.equal(resolvedRebase.status, 'rebased');
  assert.equal(resolvedRebase.hunks.length, 0);
  counts.conflictHunks += 1;

  // Missing element IDs return explicit blocked arm
  const blockedRebase = await rebaseChangeRequestBranch({
    base: { children: [p('no-id')] },
    branch: { children: [p('branch')] },
    current: { children: [p('current')] },
    schema: baseEditor.read.schema,
  });
  assert.equal(blockedRebase.status, 'blocked');
  assert.equal(blockedRebase.reason, 'identity');
  counts.conflictHunks += 1;
};

// 4. Calibration & Reachability Witnesses
const verifyCalibrationsAndReach = () => {
  assertCalibration('dual-accept-blocks-conflict', 'CR-CONFLICT-LAW', () => {
    const editor = makeEditor(
      [
        {
          children: [
            {
              authored: [
                { at: 1, author: 'alice', change: 'alice:1', kind: 'delete' },
                { at: 2, author: 'bob', change: 'bob:1', kind: 'delete' },
              ],
              text: 'old',
            },
            {
              authored: [
                { at: 1, author: 'alice', change: 'alice:1', kind: 'insert' },
              ],
              text: 'A',
            },
            {
              authored: [
                { at: 2, author: 'bob', change: 'bob:1', kind: 'insert' },
              ],
              text: 'B',
            },
          ],
          id: 'p1',
          type: 'paragraph',
        },
      ],
      { current: 'reviewer' }
    );
    const alice = editor.read.authored.change('alice:1');
    const bob = editor.read.authored.change('bob:1');
    assert.ok(alice && bob);
    const res = editor.update.authored.decide({
      action: 'accept',
      changes: [alice, bob],
    });
    if (res?.status === 'blocked') {
      throw new Error('CR-CONFLICT-LAW: dual-accept blocked verified');
    }
  });
  counts.calibration += 1;

  assertReached('conflict-algebra-reached', counts.conflictAlgebra >= 7);
  assertReached('standing-moves-reached', counts.standingMoves >= 4);
  assertReached('conflict-hunks-reached', counts.conflictHunks >= 3);
};

const started = performance.now();
verifyConflictAlgebra();
verifyStandingEditingMoves();
await verifyConflictHunks();
verifyCalibrationsAndReach();

const seconds = Number(((performance.now() - started) / 1000).toFixed(2));
const totalChecks = Object.values(counts).reduce((a, b) => a + b, 0);

console.log(
  JSON.stringify({
    bound: light ? 'light' : 'gate',
    checks: totalChecks,
    counts,
    seconds,
  })
);
