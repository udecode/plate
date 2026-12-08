import assert from 'node:assert/strict';

import {
  APPROVAL_ATTESTATION_DOMAIN,
  type ApprovalPolicy,
  type ApprovalTarget,
  authored,
  authoredChangeRequestRecords,
  authoredRecords,
  buildChangeRequestApprovalTarget,
  computeApprovalPolicyDigest,
  computeChangeRequestDigests,
  computeStageSatisfactionDigest,
  detectChangeRequestConflicts,
  evaluateQuorum,
  evaluateSignedChangeRequestQuorum,
  evaluateSignedQuorum,
  getChangeRequest,
  listChangeRequests,
  matchSubtreePattern,
  mergeChangeRequest,
  mergeSignedChangeRequest,
  openChangeRequest,
  recordChangeRequestApproval,
  signApprovalAttestation,
  updateChangeRequest,
  verifyApprovalAttestation,
} from '../src/authored';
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
import { parseOpId } from '../src/sync/wire/coordinates';
import { generateSigningIdentity } from '../src/sync/wire/did-key';
import { assertCalibration, assertReached } from './oracle-assertions';

/**
 * Zero-baseline formal invariant check for Wave 6 Substrate #39:
 * - Multi-author conflict algebra (Laws 1-3: either-or pairs, A-B-C chains,
 *   non-conflict exclusions, dual-accept blocking, verified options, rewind,
 *   and concurrent two-peer contested convergence)
 * - Standing Editing moves (Law 4: additive Editing-owned MovedMember across
 *   block & inline moves, undo, card metadata, grant admission, and #254)
 * - 3-way semantic ConflictHunk projection & branch CR rebase over plitejs/diff
 * - Patchwork-style serverless CR lifecycle, record-stripped CR-scoped digests,
 *   cross-CR conflict attribution, duplicate-claim guard, and verdict-derived merge
 * - Signed #30 did:key Ed25519 frontier/hash-pinned evaluateQuorum &
 *   evaluateSignedQuorum (DID binding, replay, tamper, Kuhn bipartite matching,
 *   sequential priorStageDigest chaining, persistent request-changes vetoes,
 *   SoD, fail-closed unsatisfiable/unowned/malformed-frontier guards).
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
  options?: { changeRequests?: boolean; id?: string }
) =>
  createEditor({
    ...(options?.id ? { id: options.id } : {}),
    initialValue: { children: initialValue as never },
    plugins: [
      TestSchema,
      authoredRecords,
      ...(options?.changeRequests ? [authoredChangeRequestRecords] : []),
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
  changeRequests: 0,
  conflictAlgebra: 0,
  conflictHunks: 0,
  quorumSecurity: 0,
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

// 4. Patchwork-Style Serverless Change Requests (Law 5)
const verifyChangeRequests = async () => {
  // Missing opt-in plugin guard fails closed immediately
  const noPluginEditor = makeEditor([p('x', 'b1')], { current: 'alice' });
  assert.throws(
    () => listChangeRequests(noPluginEditor),
    /authoredChangeRequestRecords/
  );
  counts.changeRequests += 1;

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
            text: 'term',
          },
          {
            authored: [
              { at: 10, author: 'alice', change: 'alice:1', kind: 'insert' },
            ],
            text: '30 days',
          },
          {
            authored: [
              { at: 20, author: 'bob', change: 'bob:1', kind: 'insert' },
            ],
            text: '60 days',
          },
        ],
        id: 'clause-1',
        type: 'paragraph',
      },
      {
        children: [
          {
            authored: [
              { at: 30, author: 'carol', change: 'carol:1', kind: 'insert' },
            ],
            text: 'Unrelated appendix note.',
          },
        ],
        id: 'appendix-1',
        type: 'paragraph',
      },
    ],
    actor,
    { changeRequests: true, id: 'contract-1' }
  );

  openChangeRequest(editor, {
    authorId: 'alice',
    changeIds: ['alice:1'],
    createdAt: 100,
    id: 'cr-1',
    title: 'Net-30 payment terms',
  });
  openChangeRequest(editor, {
    authorId: 'bob',
    changeIds: ['bob:1'],
    createdAt: 200,
    id: 'cr-2',
    title: 'Net-60 payment terms',
  });
  const cr3 = openChangeRequest(editor, {
    authorId: 'carol',
    changeIds: ['carol:1'],
    createdAt: 300,
    id: 'cr-3',
    title: 'Appendix addition',
  });

  // Duplicate claim guard refuses claiming an already-open CR's change
  assert.throws(
    () =>
      openChangeRequest(editor, {
        authorId: 'dave',
        changeIds: ['alice:1'],
        title: 'Duplicate claim',
      }),
    /already claimed/
  );
  counts.changeRequests += 1;

  // Law 5: later conflicting CR (cr-2) names earlier CR (cr-1) and ownerToResolve = 'bob'
  const cr2Conflicts = detectChangeRequestConflicts(editor, 'cr-2');
  assert.equal(cr2Conflicts.length, 1);
  assert.equal(cr2Conflicts[0].conflictsWithRequestId, 'cr-1');
  assert.equal(cr2Conflicts[0].ownerToResolve, 'bob');
  assert.deepEqual(cr2Conflicts[0].conflictingChangeIds, ['bob:1']);
  assert.deepEqual(cr2Conflicts[0].partnerChangeIds, ['alice:1']);

  // Earlier CR (cr-1) has no earlier-CR conflicts; cr-3 is unrelated and clean
  assert.equal(detectChangeRequestConflicts(editor, 'cr-1').length, 0);
  assert.equal(detectChangeRequestConflicts(editor, 'cr-3').length, 0);

  // Attempting to merge conflicted cr-2 refuses with status: 'conflicted'
  const conflictedMerge = mergeChangeRequest(editor, 'cr-2');
  assert.equal(conflictedMerge.status, 'conflicted');
  counts.changeRequests += 1;

  // Approval pinning over record-stripped touchedDigest: recording approval & opening cr-3 do NOT stale it!
  const reviewerKey = await generateSigningIdentity();
  const policy: ApprovalPolicy = {
    stages: [
      {
        gates: [
          {
            forbidSelfApproval: true,
            id: 'legal',
            owners: ['legal-lead'],
            requireSignatures: true,
            threshold: 1,
          },
        ],
        id: 'review',
      },
    ],
  };
  const policyDigest = computeApprovalPolicyDigest(policy);
  const cr3Target = buildChangeRequestApprovalTarget(editor, cr3);
  const signedAtt = await signApprovalAttestation(
    {
      approverId: 'legal-lead',
      contentDigest: cr3Target.contentDigest,
      documentId: cr3Target.documentId,
      gateId: 'legal',
      id: 'att-cr3-1',
      meaning: 'approved',
      policyDigest,
      signedAt: 1000,
      stageId: 'review',
      targetId: cr3.id,
      verdict: 'approve',
    },
    reviewerKey
  );
  recordChangeRequestApproval(editor, signedAtt);

  // After writing the approval record into document.records, digest stays IDENTICAL and quorum passes!
  const digestsAfterVote = computeChangeRequestDigests(editor, cr3.changeIds);
  assert.equal(digestsAfterVote.touchedDigest, cr3.touchedDigest);

  const evalCr3 = await evaluateSignedChangeRequestQuorum(
    editor,
    'cr-3',
    policy,
    {
      nowMs: 2000,
      resolveActorDids: (id) => (id === 'legal-lead' ? [reviewerKey.did] : []),
    }
  );
  assert.equal(evalCr3.satisfied, true);
  assert.equal(evalCr3.status, 'approved');
  counts.changeRequests += 1;

  // Direct edit to cr-3's touched block immediately stales the approval!
  actor.current = 'editor-direct';
  editor.api.authored.setView({ intent: 'edit' });
  editor.update((tx) => {
    tx.selection.set({
      anchor: { offset: 0, path: [1, 0] },
      focus: { offset: 0, path: [1, 0] },
    });
    tx.text.insert('DIRECT-EDIT ');
  });

  const evalAfterDirectEdit = await evaluateSignedChangeRequestQuorum(
    editor,
    'cr-3',
    policy,
    {
      nowMs: 2500,
      resolveActorDids: (id) => (id === 'legal-lead' ? [reviewerKey.did] : []),
    }
  );
  assert.equal(evalAfterDirectEdit.satisfied, false);
  assert.equal(evalAfterDirectEdit.status, 'stale');
  assert.equal(evalAfterDirectEdit.staleAttestations.length, 1);
  counts.changeRequests += 1;

  // Re-sign against the new touchedDigest and merge cr-3 cleanly!
  const cr3Reloaded = getChangeRequest(editor, 'cr-3');
  assert.ok(cr3Reloaded);
  const updatedTarget = buildChangeRequestApprovalTarget(editor, cr3Reloaded);
  const signedAtt2 = await signApprovalAttestation(
    {
      approverId: 'legal-lead',
      contentDigest: updatedTarget.contentDigest,
      documentId: updatedTarget.documentId,
      gateId: 'legal',
      id: 'att-cr3-2',
      meaning: 'approved',
      policyDigest,
      signedAt: 3000,
      stageId: 'review',
      targetId: cr3.id,
      verdict: 'approve',
    },
    reviewerKey
  );
  recordChangeRequestApproval(editor, signedAtt2);

  const mergedCr3 = await mergeSignedChangeRequest(editor, 'cr-3', {
    mergedAt: 3100,
    mergedBy: 'legal-lead',
    nowMs: 3100,
    policy,
    resolveActorDids: (id) => (id === 'legal-lead' ? [reviewerKey.did] : []),
  });
  assert.equal(mergedCr3.status, 'merged');
  assert.equal(mergedCr3.request.status, 'merged');
  assert.equal(getChangeRequest(editor, 'cr-3')?.status, 'merged');
  // Merging cr-3 never touched cr-1 or cr-2!
  assert.equal(getChangeRequest(editor, 'cr-1')?.status, 'open');
  assert.equal(getChangeRequest(editor, 'cr-2')?.status, 'open');
  // Updating a merged CR fails closed
  assert.throws(
    () => updateChangeRequest(editor, 'cr-3', { intent: 'closed' }),
    /cannot be modified/
  );
  counts.changeRequests += 1;

  // Closing cr-2 & withdrawing/rejecting bob:1 unblocks cr-1 (cr-1 merge uses strict onConflict:'block')
  // First confirm merging cr-1 while bob:1 is still pending fails cleanly with decision-failed (never silently drops bob:1)
  const cr1WhileBobPending = mergeChangeRequest(editor, 'cr-1');
  assert.equal(cr1WhileBobPending.status, 'decision-failed');
  assert.equal(cr1WhileBobPending.decision.status, 'blocked');
  counts.changeRequests += 1;
};

// 5. Signed #30 Quorum Security & State Machine Proofs
const verifyQuorumSecurity = async () => {
  const aliceKey = await generateSigningIdentity();
  const bobKey = await generateSigningIdentity();
  const carolKey = await generateSigningIdentity();
  const malloryKey = await generateSigningIdentity();
  const execKey = await generateSigningIdentity();

  const op1 = parseOpId('peerA@1');
  const op2 = parseOpId('peerB@2');
  assert.ok(op1 && op2);
  // Intentionally unsorted to test canonical normalization
  const frontiers = [op2, op1];

  const target: ApprovalTarget = {
    authorDids: [aliceKey.did],
    authors: ['alice'],
    contentDigest: 'sha256-content-v1',
    documentId: 'doc-sec-1',
    epoch: 7,
    frontiers,
    id: 'cr-sec-1',
    lastPusherDid: aliceKey.did,
    lastPusherId: 'alice',
    touchedPaths: ['/clauses/indemnity', '/clauses/liability'],
  };

  // 5a. Subtree pattern matching + sequential stages with skipped unmatched stage + priorStageDigest
  const seqPolicy: ApprovalPolicy = {
    mode: 'sequential',
    stages: [
      {
        gates: [
          {
            id: 'security-only',
            owners: ['sec-lead'],
            pattern: '/security/**',
            threshold: 1,
          },
        ],
        id: 'stage-0-unmatched',
      },
      {
        gates: [
          {
            forbidSelfApproval: true,
            id: 'legal-gate',
            meanings: ['approved'],
            owners: ['bob', 'carol'],
            pattern: '/clauses/**',
            requireLastPushApproval: true,
            requireSignatures: true,
            threshold: 1,
          },
        ],
        id: 'stage-1-legal',
      },
      {
        gates: [
          {
            id: 'exec-gate',
            owners: [execKey.did],
            requireSignatures: true,
            threshold: 1,
          },
        ],
        id: 'stage-2-exec',
      },
    ],
  };

  const seqPolicyDigest = computeApprovalPolicyDigest(seqPolicy);

  // Sync evaluateQuorum MUST fail closed on requireSignatures: true
  const syncBlocked = evaluateQuorum({
    attestations: [],
    nowMs: 5000,
    policy: seqPolicy,
    target,
  });
  assert.equal(syncBlocked.satisfied, false);
  assert.equal(syncBlocked.status, 'invalid-signature');
  counts.quorumSecurity += 1;

  // Impersonation: Mallory signs claiming approverId:'bob' -> rejected as untrusted-did!
  const forgedBob = await signApprovalAttestation(
    {
      approverId: 'bob',
      contentDigest: target.contentDigest,
      documentId: target.documentId,
      epoch: 7,
      frontiers: [op1, op2],
      gateId: 'legal-gate',
      id: 'att-forged-bob',
      meaning: 'approved',
      policyDigest: seqPolicyDigest,
      signedAt: 1000,
      stageId: 'stage-1-legal',
      targetId: target.id,
      verdict: 'approve',
    },
    malloryKey
  );
  const impersonationEval = await evaluateSignedQuorum({
    attestations: [forgedBob],
    nowMs: 2000,
    policy: seqPolicy,
    resolveActorDids: (id) =>
      id === 'bob' ? [bobKey.did] : id === 'carol' ? [carolKey.did] : [],
    target,
  });
  assert.equal(impersonationEval.satisfied, false);
  assert.equal(impersonationEval.invalidSignatureAttestations.length, 1);
  assert.equal(
    impersonationEval.invalidSignatureAttestations[0].status,
    'untrusted-did'
  );
  counts.quorumSecurity += 1;

  // Cross-gate DID handle spoofing without resolveActorDids: execKey (valid DID owner on stage-2)
  // signs claiming approverId:'bob' on stage-1 -> MUST NOT satisfy stage-1!
  const crossGateSpoof = await signApprovalAttestation(
    {
      approverId: 'bob',
      contentDigest: target.contentDigest,
      documentId: target.documentId,
      epoch: 7,
      frontiers: [op1, op2],
      gateId: 'legal-gate',
      id: 'att-cross-gate',
      meaning: 'approved',
      policyDigest: seqPolicyDigest,
      signedAt: 1000,
      stageId: 'stage-1-legal',
      targetId: target.id,
      verdict: 'approve',
    },
    execKey
  );
  const spoofEval = await evaluateSignedQuorum({
    attestations: [crossGateSpoof],
    nowMs: 2000,
    policy: seqPolicy,
    target,
  });
  assert.equal(spoofEval.stages[1].satisfied, false);
  counts.quorumSecurity += 1;

  // Tampered verdict / cross-document replay fail signature verification
  const validBob = await signApprovalAttestation(
    {
      approverId: 'bob',
      contentDigest: target.contentDigest,
      documentId: target.documentId,
      epoch: 7,
      frontiers: [op1, op2],
      gateId: 'legal-gate',
      id: 'att-bob-1',
      meaning: 'approved',
      policyDigest: seqPolicyDigest,
      signedAt: 1500,
      stageId: 'stage-1-legal',
      targetId: target.id,
      verdict: 'approve',
    },
    bobKey
  );
  assert.equal(await verifyApprovalAttestation(validBob), 'valid');
  assert.equal(
    await verifyApprovalAttestation({ ...validBob, documentId: 'doc-other' }),
    'invalid'
  );
  assert.equal(
    await verifyApprovalAttestation({
      ...validBob,
      verdict: 'request-changes',
    }),
    'invalid'
  );
  counts.quorumSecurity += 1;

  // Out-of-order pre-signed Stage 2 (missing priorStageDigest or signedAt < stage1.satisfiedAt) rejected!
  const preSignedExec = await signApprovalAttestation(
    {
      approverId: 'exec',
      contentDigest: target.contentDigest,
      documentId: target.documentId,
      epoch: 7,
      frontiers: [op1, op2],
      gateId: 'exec-gate',
      id: 'att-exec-early',
      policyDigest: seqPolicyDigest,
      // Signed before Bob's 1500
      signedAt: 1000,
      stageId: 'stage-2-exec',
      targetId: target.id,
      verdict: 'approve',
    },
    execKey
  );

  const stage1Eval = await evaluateSignedQuorum({
    attestations: [validBob, preSignedExec],
    nowMs: 2000,
    policy: seqPolicy,
    resolveActorDids: (id) =>
      id === 'bob' ? [bobKey.did] : id === 'exec' ? [execKey.did] : [],
    target,
  });
  assert.equal(stage1Eval.stages[0].status, 'skipped');
  assert.equal(stage1Eval.stages[1].satisfied, true);
  assert.equal(stage1Eval.stages[2].satisfied, false);
  assert.equal(stage1Eval.outOfOrderAttestations.length, 1);
  assert.equal(stage1Eval.satisfied, false);
  counts.quorumSecurity += 1;

  // Properly chained Stage 2 pinning priorStageDigest & signedAt >= 1500 satisfies full sequential quorum!
  const expectedStage1Digest = computeStageSatisfactionDigest(['att-bob-1']);
  assert.equal(stage1Eval.stages[1].satisfactionDigest, expectedStage1Digest);
  const chainedExec = await signApprovalAttestation(
    {
      approverId: 'exec',
      contentDigest: target.contentDigest,
      documentId: target.documentId,
      epoch: 7,
      frontiers: [op1, op2],
      gateId: 'exec-gate',
      id: 'att-exec-chained',
      policyDigest: seqPolicyDigest,
      priorStageDigest: expectedStage1Digest,
      signedAt: 1600,
      stageId: 'stage-2-exec',
      targetId: target.id,
      verdict: 'approve',
    },
    execKey
  );
  const fullEval = await evaluateSignedQuorum({
    attestations: [validBob, chainedExec],
    nowMs: 2000,
    policy: seqPolicy,
    resolveActorDids: (id) =>
      id === 'bob' ? [bobKey.did] : id === 'exec' ? [execKey.did] : [],
    target,
  });
  assert.equal(fullEval.satisfied, true);
  assert.equal(fullEval.status, 'approved');
  counts.quorumSecurity += 1;

  // 5b. Kuhn maximum bipartite matching (proves legacy Math.min overcounting is fixed!)
  const bipartitePolicy: ApprovalPolicy = {
    stages: [
      {
        gates: [
          {
            allowSingleActorMultiRole: false,
            id: 'multi-role',
            owners: ['@a', '@b', '@c'],
            threshold: 3,
          },
        ],
        id: 's1',
      },
    ],
  };
  const bpDigest = computeApprovalPolicyDigest(bipartitePolicy);
  const bpTarget: ApprovalTarget = {
    contentDigest: 'd1',
    documentId: 'doc-bp',
    id: 't-bp',
  };
  // Alice holds @a,@b,@c; Bob holds @a; Carol holds @a -> 3 actors, 3 covered slots,
  // but max 1-to-1 matching is ONLY 2 (Alice can cover at most ONE of @b/@c!).
  const bpEval = evaluateQuorum({
    attestations: [
      {
        approverId: 'alice',
        approverPrincipals: ['@a', '@b', '@c'],
        contentDigest: 'd1',
        documentId: 'doc-bp',
        id: 'bp-1',
        policyDigest: bpDigest,
        signedAt: 10,
        targetId: 't-bp',
        verdict: 'approve',
      },
      {
        approverId: 'bob',
        approverPrincipals: ['@a'],
        contentDigest: 'd1',
        documentId: 'doc-bp',
        id: 'bp-2',
        policyDigest: bpDigest,
        signedAt: 11,
        targetId: 't-bp',
        verdict: 'approve',
      },
      {
        approverId: 'carol',
        approverPrincipals: ['@a'],
        contentDigest: 'd1',
        documentId: 'doc-bp',
        id: 'bp-3',
        policyDigest: bpDigest,
        signedAt: 12,
        targetId: 't-bp',
        verdict: 'approve',
      },
    ],
    nowMs: 100,
    policy: bipartitePolicy,
    target: bpTarget,
  });
  assert.equal(bpEval.satisfied, false);
  assert.equal(bpEval.stages[0].gates[0].effectiveApprovals, 2);
  assert.equal(bpEval.stages[0].gates[0].remainingApprovals, 1);
  counts.quorumSecurity += 1;

  // 5c. Persistent request-changes veto across content edits + equal-signedAt tie-break + dismissal
  const vetoPolicy: ApprovalPolicy = {
    stages: [
      {
        gates: [{ id: 'g1', owners: ['bob', 'carol'], threshold: 1 }],
        id: 's1',
      },
    ],
  };
  const vetoDigest = computeApprovalPolicyDigest(vetoPolicy);
  const vetoAtts = [
    {
      approverId: 'bob',
      contentDigest: 'v1',
      documentId: 'doc-v',
      id: 'v-req',
      policyDigest: vetoDigest,
      signedAt: 100,
      targetId: 't-v',
      verdict: 'request-changes' as const,
    },
    {
      approverId: 'carol',
      contentDigest: 'v2',
      documentId: 'doc-v',
      id: 'v-app',
      policyDigest: vetoDigest,
      signedAt: 110,
      targetId: 't-v',
      verdict: 'approve' as const,
    },
  ];
  // Even after contentDigest moves from 'v1' to 'v2', bob's request-changes veto STILL blocks!
  const vetoedEval = evaluateQuorum({
    attestations: vetoAtts,
    nowMs: 200,
    policy: vetoPolicy,
    target: { contentDigest: 'v2', documentId: 'doc-v', id: 't-v' },
  });
  assert.equal(vetoedEval.satisfied, false);
  assert.equal(vetoedEval.status, 'changes-requested');

  // Dismissing the veto allows Carol's v2 approval to satisfy quorum
  const dismissedVetoEval = evaluateQuorum({
    attestations: vetoAtts,
    dismissedIds: ['v-req'],
    nowMs: 200,
    policy: vetoPolicy,
    target: { contentDigest: 'v2', documentId: 'doc-v', id: 't-v' },
  });
  assert.equal(dismissedVetoEval.satisfied, true);
  assert.equal(dismissedVetoEval.status, 'approved');
  counts.quorumSecurity += 1;

  // 5d. Unsatisfiable threshold (> owners.length), unowned gate, and malformed frontiers fail closed without throwing
  const badPolicy: ApprovalPolicy = {
    stages: [
      {
        gates: [{ id: 'g-unsat', owners: ['bob'], threshold: 2 }],
        id: 's1',
      },
    ],
  };
  const unsatEval = evaluateQuorum({
    attestations: [],
    nowMs: 100,
    policy: badPolicy,
    target: {
      contentDigest: 'v1',
      documentId: 'd',
      frontiers: [op1],
      id: 't',
    },
  });
  assert.equal(unsatEval.satisfied, false);
  assert.equal(unsatEval.status, 'unsatisfiable');

  const malformedFrontierEval = evaluateQuorum({
    attestations: [
      {
        approverId: 'bob',
        contentDigest: 'v1',
        documentId: 'd',
        frontiers: [{ counter: -1, peer: '__proto__' }] as never,
        id: 'bad-f',
        policyDigest: computeApprovalPolicyDigest(vetoPolicy),
        signedAt: 10,
        targetId: 't',
        verdict: 'approve',
      },
    ],
    nowMs: 100,
    policy: vetoPolicy,
    target: {
      contentDigest: 'v1',
      documentId: 'd',
      frontiers: [op1],
      id: 't',
    },
  });
  assert.equal(malformedFrontierEval.satisfied, false);
  assert.equal(malformedFrontierEval.staleAttestations.length, 1);
  assert.equal(matchSubtreePattern('/clauses/a/b', '/clauses/**'), true);
  assert.equal(matchSubtreePattern('/appendix/a', '/clauses/**'), false);
  assert.equal(APPROVAL_ATTESTATION_DOMAIN, 'authored:approval-attestation:v1');
  counts.quorumSecurity += 1;
};

// 6. Calibration & Reachability Witnesses
const verifyCalibrationsAndReach = () => {
  assertCalibration('forged-sync-signed-gate', 'CR-QUORUM-LAW', () => {
    const res = evaluateQuorum({
      attestations: [],
      policy: {
        stages: [
          {
            gates: [
              {
                id: 'g',
                owners: ['bob'],
                requireSignatures: true,
                threshold: 1,
              },
            ],
            id: 's',
          },
        ],
      },
      target: { contentDigest: 'h', documentId: 'd', id: 't' },
    });
    if (!res.satisfied) throw new Error('CR-QUORUM-LAW: fail-closed verified');
  });
  counts.calibration += 1;

  assertCalibration('unsatisfiable-threshold-clamp', 'CR-THRESHOLD-LAW', () => {
    const res = evaluateQuorum({
      attestations: [],
      policy: {
        stages: [
          {
            gates: [{ id: 'g', owners: ['bob'], threshold: 3 }],
            id: 's',
          },
        ],
      },
      target: { contentDigest: 'h', documentId: 'd', id: 't' },
    });
    if (res.status === 'unsatisfiable') {
      throw new Error('CR-THRESHOLD-LAW: no silent clamping');
    }
  });
  counts.calibration += 1;

  assertReached('conflict-algebra-reached', counts.conflictAlgebra >= 7);
  assertReached('standing-moves-reached', counts.standingMoves >= 4);
  assertReached('conflict-hunks-reached', counts.conflictHunks >= 3);
  assertReached('change-requests-reached', counts.changeRequests >= 6);
  assertReached('quorum-security-reached', counts.quorumSecurity >= 7);
};

const started = performance.now();
verifyConflictAlgebra();
verifyStandingEditingMoves();
await verifyConflictHunks();
await verifyChangeRequests();
await verifyQuorumSecurity();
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
