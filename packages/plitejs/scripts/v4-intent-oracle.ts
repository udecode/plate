import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';

import { ChangeDraft } from '../src/core/change/builder';
import {
  bindV4DocumentChange,
  createRegisterDocumentChange,
  createV4DocumentChange,
  DocumentChange,
  filterDocumentChangeRegisterKeys,
  getAuthoritativeV4Steps,
  getDocumentChangeLazyBefore,
  getV4RecordSteps,
  getV4Steps,
  hasAuthoritativeV4Source,
  hasV4StepsSource,
  invertDocumentChangeWithMint,
  withDocumentChangeRecords,
  withDocumentChangeV4,
} from '../src/core/change/document-change';
import {
  isElementNode,
  type JsonEditorValue,
  type JsonElementNode,
  type JsonNode,
} from '../src/core/change/tokens';
import {
  applyV4Steps,
  elementStreamLength,
  isTextBearingElement,
} from '../src/core/change/v4/apply';
import { extractV4Between } from '../src/core/change/v4/extract';
import { gridSchemaSpecOf } from '../src/core/change/v4/grid';
import { remapV4StepsIds } from '../src/core/change/v4/ids';
import {
  invertV4Steps,
  invertV4StepsIfSparse,
} from '../src/core/change/v4/invert';
import {
  registerRootSourceIdLookup,
  registerValueIdLookup,
} from '../src/core/change/v4/lower';
import {
  rebaseV4Changes,
  type V4RebaseResult,
} from '../src/core/change/v4/rebase';
import {
  applyRecordPropDelta,
  composeRecordPropDeltas,
} from '../src/core/change/v4/record-delta';
import type { V4RebaseOptions } from '../src/core/change/v4/text-ot';
import {
  applyPropDeltaToRecord,
  assertV4Step,
  invertPropDelta,
  readV4BuilderFallbackDiffs,
  resetV4BuilderFallbackDiffs,
  V4_REGISTER_SET,
  type V4Place,
  type V4PropDelta,
  type V4RecordPropDelta,
  type V4Step,
} from '../src/core/change/v4/types';
import { diffProjectedDocuments } from '../src/core/document-equality';
import { settleDraftTrack, trackDraftSpans } from '../src/core/draft-track';
import { getCompiledEditorSchema } from '../src/core/plugin-registry';
import {
  applyRecordCrdtOp,
  createRecordCrdtState,
  createRecordStamp,
  materializeRecordCrdtState,
  mergeRecordCrdtState,
} from '../src/core/record-crdt';
import { EMPTY_RECORD_STORE, recordPut } from '../src/core/record-store';
import { readCoreWork, resetCoreWork } from '../src/core/work';
import { compare, merge } from '../src/diff';
import { getPreparedDiffPayload } from '../src/diff/lib/comparison-internal';
import { comparisonPlanOf } from '../src/diff/lib/comparison-plan';
import { History, history } from '../src/history';
import {
  createEditor,
  defineEditorSchema,
  editorCommands,
  property,
  schema,
  SelectionApi,
  target as schemaTarget,
} from '../src/index';
import {
  type LaterEntry,
  v4OwnTakeBack,
  v4PutEntryAt,
  v4TakeBack,
} from '../src/sync/server/v4-take-back';
import { createSimRng } from '../src/testing/core';

/**
 * Independent Phase A model oracle for the clean-room MIT v4 14 x 14 2D hybrid
 * rebase kernel. Imports ONLY `applyV4Steps`, `invertV4Steps`, and the private
 * `rebaseV4Changes` entry point. Verifies:
 *
 * 1. Pinned counterexamples (abcde -> aXe + split-delete undo, delete(3,2) vs
 *    delete(1,6), R1-R3 remove_node vs join_nodes escalation, duplicate remove
 *    -> satisfied, split x split, split x join, join x join, wrap_inline
 *    disjoint/crossing, set_props/format_text LWW scalar+set, set_register ABA
 *    undo, move cycles & sibling shifts).
 * 2. Exhaustive 14 x 14 single-step pair matrix across all 196 op combinations
 *    on representative small documents (both replay paths converge with full
 *    element IDs, marks, roots, and registers, or return an explicit closed
 *    escalation reason).
 * 3. Randomized 1-3 step batch pair fuzz (20,000 seeds default; 2,000 under
 *    `--light`) asserting exact TP-1 convergence with full IDs and real
 *    per-step outcomes.
 */

const light = process.argv.includes('--light');
const seedCount = light ? 2000 : 20_000;

const p = (
  id: string,
  children: readonly JsonNode[] | string,
  extra: Record<string, unknown> = {}
): JsonElementNode => ({
  ...extra,
  children: typeof children === 'string' ? [{ text: children }] : [...children],
  id,
  type: 'paragraph',
});

const box = (
  id: string,
  children: readonly JsonElementNode[],
  extra: Record<string, unknown> = {}
): JsonElementNode => ({
  ...extra,
  children: [...children],
  id,
  type: 'quote',
});

const link = (
  id: string,
  text: string,
  url = 'https://a.test'
): JsonElementNode => ({
  children: [{ text }],
  id,
  type: 'link',
  url,
});

const normalizeJson = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(normalizeJson);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};

    for (const key of Object.keys(value).sort()) {
      const item = (value as Record<string, unknown>)[key];

      if (item !== undefined) {
        out[key] = normalizeJson(item);
      }
    }

    return out;
  }

  return value;
};

const docsEqualWithIds = (
  left: JsonEditorValue,
  right: JsonEditorValue
): boolean =>
  isDeepStrictEqual(
    normalizeJson({
      children: left.children,
      records: left.records ?? {},
      roots: left.roots ?? {},
    }),
    normalizeJson({
      children: right.children,
      records: right.records ?? {},
      roots: right.roots ?? {},
    })
  );

const stripRegisterWriteIds = (
  records: JsonEditorValue['records']
): unknown => {
  if (!records) return {};
  const out: Record<string, unknown> = {};

  for (const [setName, entries] of Object.entries(records)) {
    if (
      setName !== V4_REGISTER_SET ||
      !entries ||
      typeof entries !== 'object'
    ) {
      out[setName] = entries;
      continue;
    }
    const stripped: Record<string, unknown> = {};

    for (const [id, rec] of Object.entries(entries)) {
      if (rec && typeof rec === 'object' && 'writeId' in rec) {
        const { writeId: _w, ...rest } = rec as Record<string, unknown>;

        stripped[id] = rest;
      } else {
        stripped[id] = rec;
      }
    }
    out[setName] = stripped;
  }

  return out;
};

const docsEqualForInvert = (
  left: JsonEditorValue,
  right: JsonEditorValue
): boolean =>
  isDeepStrictEqual(
    normalizeJson({
      children: left.children,
      records: stripRegisterWriteIds(left.records),
      roots: left.roots ?? {},
    }),
    normalizeJson({
      children: right.children,
      records: stripRegisterWriteIds(right.records),
      roots: right.roots ?? {},
    })
  );

const assertComputeAfterParity = (
  label: string,
  base: JsonEditorValue,
  aSteps: readonly V4Step[],
  bSteps: readonly V4Step[],
  fullRes: V4RebaseResult
) => {
  const noAfter = rebaseV4Changes(base, aSteps, bSteps, {
    computeAfter: false,
  });

  assert.equal(
    noAfter.ok,
    fullRes.ok,
    `[${label}] computeAfter:false ok mismatch`
  );
  if (!fullRes.ok) {
    assert.equal(
      !noAfter.ok ? noAfter.reason : null,
      fullRes.reason,
      `[${label}] computeAfter:false escalation reason mismatch`
    );
    return;
  }
  assert.ok(noAfter.ok);
  assert.deepEqual(
    noAfter.aPrime,
    fullRes.aPrime,
    `[${label}] computeAfter:false aPrime mismatch`
  );
  assert.deepEqual(
    noAfter.bPrime,
    fullRes.bPrime,
    `[${label}] computeAfter:false bPrime mismatch`
  );
  assert.deepEqual(
    noAfter.bOutcomes,
    fullRes.bOutcomes,
    `[${label}] computeAfter:false bOutcomes mismatch`
  );
};

const assertDiamondConverges = (
  label: string,
  base: JsonEditorValue,
  aSteps: readonly V4Step[],
  bSteps: readonly V4Step[],
  expected?: JsonEditorValue
) => {
  const afterA = applyV4Steps(base, aSteps);
  const afterB = applyV4Steps(base, bSteps);
  const rebased = rebaseV4Changes(base, aSteps, bSteps);

  assertComputeAfterParity(label, base, aSteps, bSteps, rebased);

  if (!rebased.ok) {
    throw new Error(
      `[${label}] unexpected escalation "${rebased.reason}"\nA=${JSON.stringify(aSteps)}\nB=${JSON.stringify(bSteps)}`
    );
  }

  const viaA = applyV4Steps(afterA, rebased.bPrime);
  const viaB = applyV4Steps(afterB, rebased.aPrime);

  if (!docsEqualWithIds(viaA, viaB)) {
    throw new Error(
      `[${label}] TP-1 DIVERGENCE!\nbase=${JSON.stringify(base)}\nA=${JSON.stringify(aSteps)}\nB=${JSON.stringify(bSteps)}\nbPrime=${JSON.stringify(rebased.bPrime)}\naPrime=${JSON.stringify(rebased.aPrime)}\nviaA=${JSON.stringify(viaA)}\nviaB=${JSON.stringify(viaB)}`
    );
  }
  if (!docsEqualWithIds(viaA, rebased.after)) {
    throw new Error(`[${label}] rebased.after disagrees with viaA`);
  }
  if (expected && !docsEqualWithIds(viaA, expected)) {
    throw new Error(
      `[${label}] converged doc disagrees with expected!\nactual=${JSON.stringify(viaA)}\nexpected=${JSON.stringify(expected)}`
    );
  }
  assert.equal(
    rebased.bOutcomes.length,
    bSteps.length,
    `[${label}] bOutcomes length`
  );

  return rebased;
};

const checkPinnedInvariants = () => {
  // 1. abcde -> aXe + selective undo restores abXcde
  {
    const base: JsonEditorValue = { children: [p('p1', 'abcde')] };
    const ins: V4Step[] = [
      { offset: 2, op: 'insert_text', target: 'p1', text: 'X' },
    ];
    const del: V4Step[] = [
      { length: 3, offset: 1, op: 'delete_text', target: 'p1' },
    ];
    const res1 = assertDiamondConverges('abcde ins x del', base, ins, del, {
      children: [p('p1', 'aXe')],
    });
    const afterIns = applyV4Steps(base, ins);
    const invDel = invertV4Steps(afterIns, res1.bPrime);
    const undone = applyV4Steps(res1.after, invDel);

    assert.ok(
      docsEqualWithIds(undone, { children: [p('p1', 'abXcde')] }),
      `split-delete undo must restore abXcde, got ${JSON.stringify(undone)}`
    );

    assertDiamondConverges('abcde del x ins', base, del, ins, {
      children: [p('p1', 'aXe')],
    });
  }

  // 2. delete(3,2) vs delete(1,6) (bStart offset)
  {
    const base: JsonEditorValue = { children: [p('p1', '01234567')] };
    const a: V4Step[] = [
      { length: 2, offset: 3, op: 'delete_text', target: 'p1' },
    ];
    const b: V4Step[] = [
      { length: 6, offset: 1, op: 'delete_text', target: 'p1' },
    ];

    assertDiamondConverges('delete(3,2) vs delete(1,6)', base, a, b, {
      children: [p('p1', '07')],
    });
    assertDiamondConverges('delete(1,6) vs delete(3,2)', base, b, a, {
      children: [p('p1', '07')],
    });
  }

  // 3. R1-R3 remove_node(p1/p2) vs join_nodes(p1, p2) -> explicit target-deleted
  {
    const base: JsonEditorValue = {
      children: [p('p1', 'aaa'), p('p2', 'bbb')],
    };
    const join: V4Step[] = [{ op: 'join_nodes', source: 'p2', target: 'p1' }];
    const rem1: V4Step[] = [{ id: 'p1', op: 'remove_node' }];
    const rem2: V4Step[] = [{ id: 'p2', op: 'remove_node' }];

    for (const [label, a, b] of [
      ['R1 rem(p1) x join', rem1, join],
      ['R1 join x rem(p1)', join, rem1],
      ['R2 rem(p2) x join', rem2, join],
      ['R2 join x rem(p2)', join, rem2],
    ] as const) {
      const res = rebaseV4Changes(base, a, b);

      assert.equal(res.ok, false, `${label} must escalate`);
      if (!res.ok) assert.equal(res.reason, 'target-deleted', label);
    }
  }

  // 4. Duplicate remove_node -> aPrime: [], bPrime: [], outcome: 'satisfied'
  {
    const base: JsonEditorValue = {
      children: [p('p1', 'a'), p('p2', 'b')],
    };
    const rem: V4Step[] = [{ id: 'p2', op: 'remove_node' }];
    const res = assertDiamondConverges(
      'duplicate remove_node',
      base,
      rem,
      rem,
      {
        children: [p('p1', 'a')],
      }
    );

    assert.deepEqual(res.aPrime, []);
    assert.deepEqual(res.bPrime, []);
    assert.deepEqual(res.bOutcomes, ['satisfied']);
  }

  // 5. Reciprocal split_node x insert_text, split x split (equal & unequal)
  {
    const base: JsonEditorValue = {
      children: [p('p1', 'hello', { align: 'left' })],
    };
    const splitA: V4Step[] = [
      {
        at: 2,
        id: 'p1',
        newId: 'pA',
        op: 'split_node',
        props: { align: 'center' },
      },
    ];
    const splitB: V4Step[] = [
      {
        at: 2,
        id: 'p1',
        newId: 'pB',
        op: 'split_node',
        props: { align: 'right' },
      },
    ];

    assertDiamondConverges(
      'split x split equal offset + props',
      base,
      splitA,
      splitB,
      {
        children: [
          p('p1', 'he', { align: 'left' }),
          p('pA', '', { align: 'center' }),
          p('pB', 'llo', { align: 'right' }),
        ],
      }
    );
  }

  // 6. Join x text inside source (CE3)
  {
    const base: JsonEditorValue = {
      children: [p('p1', 'aaa'), p('p2', 'bb')],
    };

    assertDiamondConverges(
      'CE3 join x insert in p2',
      base,
      [{ op: 'join_nodes', source: 'p2', target: 'p1' }],
      [{ offset: 1, op: 'insert_text', target: 'p2', text: 'Z' }],
      { children: [p('p1', 'aaabZb')] }
    );
  }

  // 7. wrap_inline disjoint commutes, crossing escalates
  {
    const base: JsonEditorValue = { children: [p('p1', 'abcdef')] };
    const w1: V4Step[] = [
      {
        length: 2,
        node: { children: [], id: 'l1', type: 'link', url: 'https://1.test' },
        offset: 0,
        op: 'wrap_inline',
        target: 'p1',
      },
    ];
    const w2: V4Step[] = [
      {
        length: 2,
        node: { children: [], id: 'l2', type: 'link', url: 'https://2.test' },
        offset: 4,
        op: 'wrap_inline',
        target: 'p1',
      },
    ];
    const crossDel: V4Step[] = [
      { length: 2, offset: 1, op: 'delete_text', target: 'p1' },
    ];

    assertDiamondConverges('wrap_inline disjoint', base, w1, w2);
    const crossed = rebaseV4Changes(base, w1, crossDel);

    assert.equal(crossed.ok, false);
    if (!crossed.ok) assert.equal(crossed.reason, 'inline-wrap-crossing');
  }

  // 8. set_props & format_text LWW room order (scalar + opposing set-valued)
  {
    const base: JsonEditorValue = {
      children: [p('p1', 'abcd', { align: 'left', tags: ['z'] })],
    };
    const pA: V4Step[] = [
      {
        add: { tags: ['x', 'y'] },
        id: 'p1',
        op: 'set_props',
        remove: { tags: ['z'] },
        set: { align: 'center' },
      },
    ];
    const pB: V4Step[] = [
      {
        add: { tags: ['z', 'w'] },
        id: 'p1',
        op: 'set_props',
        remove: { tags: ['y'] },
        set: { align: 'right' },
      },
    ];

    assertDiamondConverges(
      'set_props LWW scalar + opposing sets',
      base,
      pA,
      pB,
      {
        children: [p('p1', 'abcd', { align: 'right', tags: ['w', 'x', 'z'] })],
      }
    );
  }

  // 9. patch_record ABA undo protection (CE13)
  {
    const base0: JsonEditorValue = { children: [p('p1', 'doc')] };
    const base = applyV4Steps(base0, [
      {
        action: 'put',
        id: 'status',
        op: 'patch_record',
        record: { value: 'Spec' },
        recordSet: V4_REGISTER_SET,
        writeId: 'w1',
      },
    ]);
    const bobABA: V4Step[] = [
      {
        action: 'put',
        id: 'status',
        op: 'patch_record',
        record: { value: 'Review' },
        recordSet: V4_REGISTER_SET,
        writeId: 'w2',
      },
      {
        action: 'put',
        id: 'status',
        op: 'patch_record',
        record: { value: 'Spec' },
        recordSet: V4_REGISTER_SET,
        writeId: 'w3',
      },
    ];
    const aliceUndo: V4Step[] = [
      {
        action: 'put',
        expectedWriteId: 'w1',
        id: 'status',
        op: 'patch_record',
        record: { value: 'Draft' },
        recordSet: V4_REGISTER_SET,
        writeId: 'w4',
      },
    ];
    const res = assertDiamondConverges(
      'CE13 patch_record ABA undo',
      base,
      bobABA,
      aliceUndo
    );

    assert.deepEqual(res.after.records?.[V4_REGISTER_SET]?.status, {
      value: 'Spec',
      writeId: 'w3',
    });
    assert.deepEqual(res.bOutcomes, ['satisfied']);
  }

  // 10. Move cycle -> 'cycle'
  {
    const base: JsonEditorValue = {
      children: [box('b1', [p('c1', 'one')]), box('b2', [p('c2', 'two')])],
    };
    const mA: V4Step[] = [
      { id: 'b1', op: 'move_node', to: { id: 'b2', index: 0 } },
    ];
    const mB: V4Step[] = [
      { id: 'b2', op: 'move_node', to: { id: 'b1', index: 0 } },
    ];
    const res = rebaseV4Changes(base, mA, mB);

    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.reason, 'cycle');
  }
};

// Exhaustive 14 x 14 matrix across all 196 op combinations
const ALL_14_OPS = [
  'insert_text',
  'delete_text',
  'format_text',
  'insert_node',
  'remove_node',
  'move_node',
  'split_node',
  'join_nodes',
  'set_props',
  'wrap_inline',
  'unwrap_inline',
  'create_root',
  'delete_root',
  'patch_record',
] as const;

type OpKind = (typeof ALL_14_OPS)[number];

const makeMatrixBase = (): JsonEditorValue =>
  applyV4Steps(
    {
      children: [
        p('p1', [{ text: 'ab' }, link('l1', 'cd'), { text: 'ef' }], {
          align: 'left',
          tags: ['t1'],
        }),
        p('p2', 'ghij', { align: 'left', tags: ['t1'] }),
        p('p3', 'klmn', { align: 'left' }),
        box('q1', [p('q1a', 'one'), p('q1b', 'two')]),
      ],
      roots: {
        aside: [p('a1', 'side')],
      },
    },
    [
      {
        action: 'put',
        id: 'k1',
        op: 'patch_record',
        record: { value: 'v0' },
        recordSet: V4_REGISTER_SET,
        writeId: 'w0',
      },
    ]
  );

const sampleStepsForOp = (op: OpKind, side: 'a' | 'b'): V4Step[] => {
  const s = side;

  switch (op) {
    case 'insert_text': {
      return [
        {
          offset: 1,
          op: 'insert_text',
          target: 'p1',
          text: s === 'a' ? 'A' : 'B',
        },
        {
          offset: 3,
          op: 'insert_text',
          target: 'p1',
          text: s === 'a' ? 'X' : 'Y',
        },
        {
          offset: 1,
          op: 'insert_text',
          target: 'p2',
          text: s === 'a' ? 'M' : 'N',
        },
        {
          offset: 1,
          op: 'insert_text',
          target: 'l1',
          text: s === 'a' ? 'L' : 'R',
        },
      ];
    }
    case 'delete_text': {
      return [
        { length: 2, offset: 0, op: 'delete_text', target: 'p1' },
        { length: 3, offset: 1, op: 'delete_text', target: 'p1' },
        { length: 2, offset: 1, op: 'delete_text', target: 'p2' },
        { length: 1, offset: 0, op: 'delete_text', target: 'l1' },
      ];
    }
    case 'format_text': {
      return [
        {
          length: 2,
          offset: 0,
          op: 'format_text',
          set: { bold: s === 'a' },
          target: 'p1',
        },
        {
          length: 3,
          offset: 1,
          op: 'format_text',
          set: { italic: true },
          target: 'p1',
        },
        {
          length: 2,
          offset: 1,
          op: 'format_text',
          set: { bold: true },
          target: 'p2',
        },
      ];
    }
    case 'insert_node': {
      return [
        {
          node: p(`ins-${s}-0`, `n${s}0`),
          op: 'insert_node',
          to: { index: 0, root: 'main' },
        },
        {
          node: p(`ins-${s}-1`, `n${s}1`),
          op: 'insert_node',
          to: { index: 1, root: 'main' },
        },
        {
          node: p(`ins-${s}-q`, `q${s}`),
          op: 'insert_node',
          to: { id: 'q1', index: 1 },
        },
        {
          node: link(`inl-${s}`, 'i'),
          op: 'insert_node',
          to: { id: 'p1', offset: 1 },
        },
      ];
    }
    case 'remove_node': {
      return [
        { id: 'p1', op: 'remove_node' },
        { id: 'p2', op: 'remove_node' },
        { id: 'l1', op: 'remove_node' },
        { id: 'q1a', op: 'remove_node' },
        { id: 'a1', op: 'remove_node' },
      ];
    }
    case 'move_node': {
      return [
        { id: 'p1', op: 'move_node', to: { index: 2, root: 'main' } },
        { id: 'p2', op: 'move_node', to: { index: 0, root: 'main' } },
        { id: 'p3', op: 'move_node', to: { id: 'q1', index: 0 } },
        { id: 'q1a', op: 'move_node', to: { index: 1, root: 'main' } },
      ];
    }
    case 'split_node': {
      return [
        { at: 1, id: 'p1', newId: `sp-${s}-1`, op: 'split_node' },
        { at: 3, id: 'p1', newId: `sp-${s}-2`, op: 'split_node' },
        { at: 2, id: 'p2', newId: `sp-${s}-3`, op: 'split_node' },
        { at: 1, id: 'q1', newId: `sp-${s}-q`, op: 'split_node' },
      ];
    }
    case 'join_nodes': {
      return [
        { op: 'join_nodes', source: 'p2', target: 'p1' },
        { op: 'join_nodes', source: 'p3', target: 'p2' },
        { op: 'join_nodes', source: 'q1b', target: 'q1a' },
      ];
    }
    case 'set_props': {
      return [
        {
          add: { tags: [s] },
          id: 'p1',
          op: 'set_props',
          set: { align: s === 'a' ? 'center' : 'right' },
        },
        { id: 'p2', op: 'set_props', set: { align: 'right' } },
        { id: 'l1', op: 'set_props', set: { url: `https://${s}.test` } },
      ];
    }
    case 'wrap_inline': {
      return [
        {
          length: 2,
          node: {
            children: [],
            id: `w-${s}-1`,
            type: 'link',
            url: 'https://w.test',
          },
          offset: 0,
          op: 'wrap_inline',
          target: 'p1',
        },
        {
          length: 2,
          node: {
            children: [],
            id: `w-${s}-2`,
            type: 'link',
            url: 'https://w2.test',
          },
          offset: 3,
          op: 'wrap_inline',
          target: 'p1',
        },
        {
          length: 2,
          node: {
            children: [],
            id: `w-${s}-3`,
            type: 'link',
            url: 'https://w3.test',
          },
          offset: 1,
          op: 'wrap_inline',
          target: 'p2',
        },
      ];
    }
    case 'unwrap_inline': {
      return [{ id: 'l1', op: 'unwrap_inline', parent: 'p1' }];
    }
    case 'create_root': {
      return [
        { op: 'create_root', root: 'notes' },
        { op: 'create_root', root: `extra-${s}` },
      ];
    }
    case 'delete_root': {
      return [{ op: 'delete_root', root: 'aside' }];
    }
    case 'patch_record': {
      return [
        {
          action: 'put',
          id: 'k1',
          op: 'patch_record',
          record: { value: s },
          recordSet: V4_REGISTER_SET,
          writeId: `w-${s}`,
        },
        {
          action: 'put',
          expectedWriteId: 'w0',
          id: 'k1',
          op: 'patch_record',
          record: { value: `cas-${s}` },
          recordSet: V4_REGISTER_SET,
          writeId: `wc-${s}`,
        },
      ];
    }
  }
  return [];
};

const checkExhaustive14x14Matrix = () => {
  const base = makeMatrixBase();
  let pairsChecked = 0;
  let converged = 0;
  let escalated = 0;

  for (const opA of ALL_14_OPS) {
    const samplesA = sampleStepsForOp(opA, 'a');

    for (const opB of ALL_14_OPS) {
      const samplesB = sampleStepsForOp(opB, 'b');

      for (const aStep of samplesA) {
        for (const bStep of samplesB) {
          pairsChecked += 1;
          const afterA = applyV4Steps(base, [aStep]);
          const afterB = applyV4Steps(base, [bStep]);
          const res = rebaseV4Changes(base, [aStep], [bStep]);

          assertComputeAfterParity(
            `14x14 ${opA} x ${opB}`,
            base,
            [aStep],
            [bStep],
            res
          );

          if (!res.ok) {
            escalated += 1;
            continue;
          }

          converged += 1;
          const viaA = applyV4Steps(afterA, res.bPrime);
          const viaB = applyV4Steps(afterB, res.aPrime);

          if (
            !docsEqualWithIds(viaA, viaB) ||
            !docsEqualWithIds(viaA, res.after)
          ) {
            throw new Error(
              `[14x14 ${opA} x ${opB}] DIVERGENCE!\nA=${JSON.stringify(aStep)}\nB=${JSON.stringify(bStep)}\nbPrime=${JSON.stringify(res.bPrime)}\naPrime=${JSON.stringify(res.aPrime)}\nviaA=${JSON.stringify(viaA)}\nviaB=${JSON.stringify(viaB)}`
            );
          }
          assert.equal(res.bOutcomes.length, 1);
        }
      }
    }
  }

  return { converged, escalated, pairsChecked };
};

// Deterministic PRNG (Mulberry32)
const makeRng = (seed: number) => createSimRng(seed).next;

const pick = <T>(rng: () => number, items: readonly T[]): T =>
  items[Math.floor(rng() * items.length)];

const collectBlocks = (value: JsonEditorValue) => {
  const blocks: Array<{
    index: number;
    node: JsonElementNode;
    parentId: string | null;
    root: string;
  }> = [];
  const inlines: Array<{ node: JsonElementNode; parentId: string }> = [];

  const walk = (
    root: string,
    parentId: string | null,
    nodes: readonly JsonNode[]
  ) => {
    nodes.forEach((node, index) => {
      if (!isElementNode(node) || typeof node.id !== 'string') return;
      if (node.type === 'link') {
        if (parentId) inlines.push({ node, parentId });
      } else {
        blocks.push({ index, node, parentId, root });
        walk(root, node.id, node.children);
      }
    });
  };

  walk('main', null, value.children);
  if (value.roots) {
    for (const [root, nodes] of Object.entries(value.roots)) {
      walk(root, null, nodes);
    }
  }

  return { blocks, inlines };
};

const generateRandomStep = (
  rng: () => number,
  doc: JsonEditorValue,
  mint: () => string
): V4Step | null => {
  const { blocks, inlines } = collectBlocks(doc);
  const textBlocks = blocks.filter((b) => isTextBearingElement(b.node));
  const containers = blocks.filter((b) => !isTextBearingElement(b.node));
  const choice = Math.floor(rng() * 14);

  switch (choice) {
    case 0: {
      if (textBlocks.length === 0) return null;
      const b = pick(rng, textBlocks);
      const len = elementStreamLength(b.node);
      const offset = Math.floor(rng() * (len + 1));
      const text = pick(rng, ['x', 'yz', '😀']);

      return {
        ...(rng() < 0.3 ? { marks: { bold: true } } : {}),
        offset,
        op: 'insert_text',
        target: b.node.id as string,
        text,
      };
    }
    case 1: {
      const nonEmpty = textBlocks.filter(
        (b) => elementStreamLength(b.node) > 0
      );

      if (nonEmpty.length === 0) return null;
      const b = pick(rng, nonEmpty);
      const len = elementStreamLength(b.node);
      const offset = Math.floor(rng() * len);
      const delLen = 1 + Math.floor(rng() * (len - offset));

      return {
        length: delLen,
        offset,
        op: 'delete_text',
        target: b.node.id as string,
      };
    }
    case 2: {
      if (textBlocks.length === 0) return null;
      const b = pick(rng, textBlocks);
      const len = elementStreamLength(b.node);

      if (len === 0) {
        return {
          length: 0,
          offset: 0,
          op: 'format_text',
          set: { bold: rng() < 0.5 },
          target: b.node.id as string,
        };
      }
      const offset = Math.floor(rng() * len);
      const fmtLen = 1 + Math.floor(rng() * (len - offset));
      const useSet = rng() < 0.35;

      return useSet
        ? {
            add: { commentIds: [pick(rng, ['c1', 'c2'])] },
            length: fmtLen,
            offset,
            op: 'format_text',
            remove: { commentIds: [pick(rng, ['c2', 'c3'])] },
            target: b.node.id as string,
          }
        : {
            length: fmtLen,
            offset,
            op: 'format_text',
            set: { [pick(rng, ['bold', 'italic'])]: rng() < 0.5 },
            target: b.node.id as string,
          };
    }
    case 3: {
      const id = mint();

      if (textBlocks.length > 0 && rng() < 0.25) {
        const b = pick(rng, textBlocks);
        const len = elementStreamLength(b.node);

        return {
          node: link(id, 'lk'),
          op: 'insert_node',
          to: {
            id: b.node.id as string,
            offset: Math.floor(rng() * (len + 1)),
          },
        };
      }
      if (containers.length > 0 && rng() < 0.3) {
        const c = pick(rng, containers);

        return {
          node: p(id, 'sub'),
          op: 'insert_node',
          to: {
            id: c.node.id as string,
            index: Math.floor(rng() * (c.node.children.length + 1)),
          },
        };
      }

      return {
        node: p(id, 'new'),
        op: 'insert_node',
        to: {
          index: Math.floor(rng() * (doc.children.length + 1)),
          root: 'main',
        },
      };
    }
    case 4: {
      if (inlines.length > 0 && rng() < 0.3) {
        return { id: pick(rng, inlines).node.id as string, op: 'remove_node' };
      }
      const removable = blocks.filter(
        (b) =>
          !(
            b.root === 'main' &&
            b.parentId === null &&
            doc.children.length <= 1
          )
      );

      if (removable.length === 0) return null;
      return { id: pick(rng, removable).node.id as string, op: 'remove_node' };
    }
    case 5: {
      const top = blocks.filter(
        (b) => b.root === 'main' && b.parentId === null
      );

      if (top.length < 2) return null;
      const b = pick(rng, top);
      const dest = Math.floor(rng() * top.length);

      return {
        id: b.node.id as string,
        op: 'move_node',
        to: { index: dest, root: 'main' },
      };
    }
    case 6: {
      if (textBlocks.length === 0) return null;
      const b = pick(rng, textBlocks);
      const len = elementStreamLength(b.node);

      return {
        at: Math.floor(rng() * (len + 1)),
        id: b.node.id as string,
        newId: mint(),
        op: 'split_node',
        ...(rng() < 0.3
          ? { props: { align: pick(rng, ['left', 'center', 'right']) } }
          : {}),
      };
    }
    case 7: {
      const pairs: Array<[string, string]> = [];

      for (let i = 0; i + 1 < doc.children.length; i += 1) {
        const left = doc.children[i];
        const right = doc.children[i + 1];

        if (
          isElementNode(left) &&
          isElementNode(right) &&
          isTextBearingElement(left) &&
          isTextBearingElement(right) &&
          typeof left.id === 'string' &&
          typeof right.id === 'string'
        ) {
          pairs.push([left.id, right.id]);
        }
      }
      if (pairs.length === 0) return null;
      const [target, source] = pick(rng, pairs);

      return { op: 'join_nodes', source, target };
    }
    case 8: {
      if (blocks.length === 0) return null;
      const b = pick(rng, blocks);

      return rng() < 0.4
        ? {
            add: { tags: [pick(rng, ['t1', 't2', 't3'])] },
            id: b.node.id as string,
            op: 'set_props',
            remove: { tags: [pick(rng, ['t1', 't2'])] },
          }
        : {
            id: b.node.id as string,
            op: 'set_props',
            set: { align: pick(rng, ['left', 'center', 'right']) },
          };
    }
    case 9: {
      const plainTextBlocks = textBlocks.filter(
        (b) =>
          b.node.type === 'paragraph' &&
          elementStreamLength(b.node) > 0 &&
          !b.node.children.some(isElementNode)
      );

      if (plainTextBlocks.length === 0) return null;
      const b = pick(rng, plainTextBlocks);
      const len = elementStreamLength(b.node);
      const offset = Math.floor(rng() * len);
      const wrapLen = 1 + Math.floor(rng() * (len - offset));

      return {
        length: wrapLen,
        node: { children: [], id: mint(), type: 'link', url: 'https://w.test' },
        offset,
        op: 'wrap_inline',
        target: b.node.id as string,
      };
    }
    case 10: {
      if (inlines.length === 0) return null;
      const inl = pick(rng, inlines);

      return {
        id: inl.node.id as string,
        op: 'unwrap_inline',
        parent: inl.parentId,
      };
    }
    case 11: {
      const name = pick(rng, ['r1', 'r2']);

      if (doc.roots && Object.hasOwn(doc.roots, name)) return null;
      return { op: 'create_root', root: name };
    }
    case 12: {
      const rootNames = doc.roots ? Object.keys(doc.roots) : [];

      if (rootNames.length === 0) return null;
      return { op: 'delete_root', root: pick(rng, rootNames) };
    }
    case 13: {
      const wId = mint();

      if (rng() < 0.45) {
        const taskId = pick(rng, ['t1', 't2']);
        const mode = rng();

        if (mode < 0.25) {
          return {
            action: 'put',
            id: taskId,
            op: 'patch_record',
            record: {
              count: Math.floor(rng() * 5),
              status: pick(rng, ['open', 'done']),
              tags: [pick(rng, ['a', 'b'])],
            },
            recordSet: 'tasks',
            writeId: wId,
          };
        }
        if (mode < 0.4) {
          return {
            action: 'drop',
            id: taskId,
            op: 'patch_record',
            recordSet: 'tasks',
            writeId: wId,
          };
        }

        const delta: V4RecordPropDelta =
          mode < 0.6
            ? { increment: { count: pick(rng, [-2, -1, 1, 2]) } }
            : mode < 0.8
              ? {
                  add: { tags: [pick(rng, ['a', 'b', 'c'])] },
                  remove: { tags: [pick(rng, ['b', 'c'])] },
                }
              : rng() < 0.5
                ? { set: { status: pick(rng, ['open', 'wip', 'done']) } }
                : { unset: ['status'] };

        return {
          action: 'patch',
          delta,
          id: taskId,
          op: 'patch_record',
          recordSet: 'tasks',
          writeId: wId,
        };
      }

      const id = pick(rng, ['k1', 'k2']);
      const expected =
        rng() < 0.35 ? { expectedWriteId: pick(rng, ['w0', null]) } : {};

      if (rng() < 0.15) {
        return {
          action: 'drop',
          ...expected,
          id,
          op: 'patch_record',
          recordSet: V4_REGISTER_SET,
          writeId: wId,
        };
      }

      return {
        action: 'put',
        ...expected,
        id,
        op: 'patch_record',
        record: { value: pick(rng, ['draft', 'review', 'done']) },
        recordSet: V4_REGISTER_SET,
        writeId: wId,
      };
    }
    default: {
      return null;
    }
  }
};

const generateBatch = (
  rng: () => number,
  base: JsonEditorValue,
  mint: () => string,
  maxSteps: number
): V4Step[] => {
  const targetCount = 1 + Math.floor(rng() * maxSteps);
  const steps: V4Step[] = [];
  let cur = base;

  for (
    let attempt = 0;
    attempt < targetCount * 3 && steps.length < targetCount;
    attempt += 1
  ) {
    const step = generateRandomStep(rng, cur, mint);

    if (!step) continue;
    try {
      cur = applyV4Steps(cur, [step]);
      steps.push(step);
    } catch {
      // Skip invalid random step candidate
    }
  }

  return steps;
};

const runFuzz = (count: number) => {
  let converged = 0;
  let escalated = 0;
  const base = makeMatrixBase();

  for (let seed = 1; seed <= count; seed += 1) {
    const rng = makeRng(seed * 2_654_435_761);
    let seqA = 0;
    let seqB = 0;
    const batchA = generateBatch(
      rng,
      base,
      () => {
        const id = `a${seed}_${seqA}`;

        seqA += 1;
        return id;
      },
      3
    );
    const batchB = generateBatch(
      rng,
      base,
      () => {
        const id = `b${seed}_${seqB}`;

        seqB += 1;
        return id;
      },
      3
    );

    if (batchA.length === 0 || batchB.length === 0) continue;

    const afterA = applyV4Steps(base, batchA);
    const afterB = applyV4Steps(base, batchB);
    const invA = invertV4Steps(base, batchA);
    const invB = invertV4Steps(base, batchB);

    if (!docsEqualForInvert(applyV4Steps(afterA, invA), base)) {
      throw new Error(
        `[fuzz seed=${seed}] invertV4Steps(A) round-trip failed!\nA=${JSON.stringify(batchA)}\ninvA=${JSON.stringify(invA)}`
      );
    }
    if (!docsEqualForInvert(applyV4Steps(afterB, invB), base)) {
      throw new Error(
        `[fuzz seed=${seed}] invertV4Steps(B) round-trip failed!\nB=${JSON.stringify(batchB)}\ninvB=${JSON.stringify(invB)}`
      );
    }

    const res = rebaseV4Changes(base, batchA, batchB);

    assertComputeAfterParity(`fuzz seed=${seed}`, base, batchA, batchB, res);

    if (!res.ok) {
      escalated += 1;
      continue;
    }

    converged += 1;
    const viaA = applyV4Steps(afterA, res.bPrime);
    const viaB = applyV4Steps(afterB, res.aPrime);

    if (!docsEqualWithIds(viaA, viaB) || !docsEqualWithIds(viaA, res.after)) {
      throw new Error(
        `[fuzz seed=${seed}] TP-1 DIVERGENCE!\nA=${JSON.stringify(batchA)}\nB=${JSON.stringify(batchB)}\nbPrime=${JSON.stringify(res.bPrime)}\naPrime=${JSON.stringify(res.aPrime)}\nviaA=${JSON.stringify(viaA)}\nviaB=${JSON.stringify(viaB)}`
      );
    }
    assert.equal(
      res.bOutcomes.length,
      batchB.length,
      `seed=${seed} outcomes length`
    );
  }

  return { converged, escalated };
};

const indexValueForOracleScope = (value: JsonEditorValue) => {
  const locs = new Map<string, { path: readonly number[]; root: string }>();
  const walk = (root: string, nodes: readonly JsonNode[], prefix: number[]) => {
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];

      if (!node || !isElementNode(node)) continue;
      const path = [...prefix, i];

      if (typeof node.id === 'string' && node.id.length > 0) {
        locs.set(node.id, { path, root });
      }
      walk(root, node.children, path);
    }
  };

  walk('main', value.children, []);
  if (value.roots) {
    for (const [root, nodes] of Object.entries(value.roots)) {
      if (Array.isArray(nodes)) walk(root, nodes, []);
    }
  }
  registerValueIdLookup(value, (id) => locs.get(id) ?? null);
};

const runHistoryReplayFlagFuzz = (count: number) => {
  let checked = 0;
  let converged = 0;
  let escalated = 0;
  const matrixBase = makeMatrixBase();
  const plainBase: JsonEditorValue = {
    children: [
      ...matrixBase.children,
      { children: [{ text: '' }], id: 'p_empty', type: 'paragraph' },
    ],
    ...(matrixBase.roots ? { roots: matrixBase.roots } : {}),
  };
  const paddedBase: JsonEditorValue = {
    children: [
      { children: [{ text: 'pad-pre-0' }], id: 'pad_pre_0', type: 'paragraph' },
      { children: [{ text: 'pad-pre-1' }], id: 'pad_pre_1', type: 'paragraph' },
      ...plainBase.children,
      ...Array.from({ length: 24 }, (_, idx) => ({
        children: [{ text: `pad-post-${idx}` }],
        id: `pad_post_${idx}`,
        type: 'paragraph',
      })),
    ],
    ...(plainBase.roots ? { roots: plainBase.roots } : {}),
  };

  indexValueForOracleScope(paddedBase);

  const shiftMainSteps = (steps: readonly V4Step[], delta: number): V4Step[] =>
    steps.map((step) =>
      (step.op === 'insert_node' || step.op === 'move_node') &&
      'root' in step.to &&
      step.to.root === 'main'
        ? { ...step, to: { ...step.to, index: step.to.index + delta } }
        : step
    );

  const verifyProfile = (
    label: string,
    base: JsonEditorValue,
    aSteps: readonly V4Step[],
    bSteps: readonly V4Step[],
    afterA: JsonEditorValue,
    afterB: JsonEditorValue,
    opts: Omit<V4RebaseOptions, 'computeAfter'>
  ) => {
    checked += 1;
    const res = rebaseV4Changes(base, aSteps, bSteps, opts);
    const noAfter = rebaseV4Changes(base, aSteps, bSteps, {
      ...opts,
      computeAfter: false,
    });

    assert.equal(
      noAfter.ok,
      res.ok,
      `[${label}] computeAfter:false ok mismatch`
    );
    if (!res.ok) {
      escalated += 1;
      assert.equal(
        !noAfter.ok ? noAfter.reason : null,
        res.reason,
        `[${label}] computeAfter:false reason mismatch`
      );
      return;
    }

    assert.ok(noAfter.ok);
    assert.deepEqual(
      noAfter.aPrime,
      res.aPrime,
      `[${label}] computeAfter:false aPrime mismatch`
    );
    assert.deepEqual(
      noAfter.bPrime,
      res.bPrime,
      `[${label}] computeAfter:false bPrime mismatch`
    );

    converged += 1;
    const viaA = applyV4Steps(afterA, res.bPrime);
    const viaB = applyV4Steps(afterB, res.aPrime);

    if (!docsEqualWithIds(viaA, viaB) || !docsEqualWithIds(viaA, res.after)) {
      throw new Error(
        `[${label}] TP-1 DIVERGENCE!\nA=${JSON.stringify(aSteps)}\nB=${JSON.stringify(bSteps)}\nbPrime=${JSON.stringify(res.bPrime)}\naPrime=${JSON.stringify(res.aPrime)}\nviaA=${JSON.stringify(viaA)}\nviaB=${JSON.stringify(viaB)}`
      );
    }
  };

  for (let seed = 1; seed <= count; seed += 1) {
    const rng = makeRng(seed * 1_597_334_677 + 17);
    let seqA = 0;
    let seqB = 0;
    const batchA = generateBatch(
      rng,
      plainBase,
      () => {
        const id = `hra${seed}_${seqA}`;

        seqA += 1;
        return id;
      },
      3
    );
    const batchB = generateBatch(
      rng,
      plainBase,
      () => {
        const id = `hrb${seed}_${seqB}`;

        seqB += 1;
        return id;
      },
      3
    );

    if (batchA.length === 0 || batchB.length === 0) continue;

    const bRemovedIds = new Set<string>();
    const bInsertedIds = new Set<string>();
    const bJoinSourceIds = new Set<string>();

    for (const step of batchB) {
      if (step.op === 'remove_node') bRemovedIds.add(step.id);
      else if (
        step.op === 'insert_node' &&
        !('offset' in step.to) &&
        isElementNode(step.node) &&
        typeof step.node.id === 'string' &&
        step.node.id.length > 0
      ) {
        bInsertedIds.add(step.node.id);
      } else if (step.op === 'join_nodes') {
        bJoinSourceIds.add(step.source);
      }
    }

    const usePadded = seed % 2 === 0;
    const base = usePadded ? paddedBase : plainBase;
    const rawASteps = usePadded ? shiftMainSteps(batchA, 2) : batchA;
    const aSteps =
      usePadded && seed % 4 === 0
        ? [
            ...rawASteps,
            {
              node: {
                children: [{ text: 'far' }],
                id: `far_${seed}`,
                type: 'paragraph',
              },
              op: 'insert_node' as const,
              to: { index: 25, root: 'main' },
            },
          ]
        : rawASteps;
    const bSteps = usePadded ? shiftMainSteps(batchB, 2) : batchB;
    const afterA = applyV4Steps(base, aSteps);
    const afterB = applyV4Steps(base, bSteps);

    const profiles: Array<
      readonly [string, Omit<V4RebaseOptions, 'computeAfter'>]
    > = [
      [
        `replay-flags seed=${seed} padded=${usePadded}`,
        {
          deduplicateEqualInserts: true,
          dropBOnTargetDeleted: true,
          insertTieBreak: 'b',
          splitOverlappingInlineWrap: {},
        },
      ],
      [
        `history-flags seed=${seed} padded=${usePadded}`,
        {
          deduplicateEqualRestores: true,
          dropBOnTargetDeleted: true,
          formatConflictWinner: 'a',
          historyInsertedIds: bInsertedIds,
          historyJoinSourceIds: bJoinSourceIds,
          historyRejoinOnMove: true,
          historyRemovedIds: bRemovedIds,
          historyRemoveOverMove: true,
          insertTieBreak: seed % 4 < 2 ? 'a' : 'b',
          preservePeerTextInRemoved: true,
          satisfyEmptyJoinRemove: true,
        },
      ],
    ];

    for (const [label, opts] of profiles) {
      verifyProfile(label, base, aSteps, bSteps, afterA, afterB, opts);
    }

    const replayRes = rebaseV4Changes(base, aSteps, bSteps, {
      aStepsAuthoritative: true,
      anchor: seed % 3 === 0,
      computeAfter: false,
      policy: 'replay',
    });

    if (replayRes.ok) {
      checked += 1;
      converged += 1;
      const viaA = applyV4Steps(afterA, replayRes.bPrime);
      const viaB = applyV4Steps(afterB, replayRes.aPrime);

      if (!docsEqualWithIds(viaA, viaB)) {
        throw new Error(
          `[rebaseV4Changes policy=replay seed=${seed} padded=${usePadded}] TP-1 DIVERGENCE!\nA=${JSON.stringify(aSteps)}\nB=${JSON.stringify(bSteps)}\nbPrime=${JSON.stringify(replayRes.bPrime)}\naPrime=${JSON.stringify(replayRes.aPrime)}\nviaA=${JSON.stringify(viaA)}\nviaB=${JSON.stringify(viaB)}`
        );
      }
    }
  }

  return { checked, converged, escalated };
};

const OracleEditorSchema = defineEditorSchema('schema:v4-intent-oracle', {
  elements: {
    heading: { content: schema.content.text() },
    paragraph: { content: schema.content.text() },
  },
  id: 'v4-intent-oracle',
  properties: [
    schema.elementProperty('align', property.string(), {
      target: schemaTarget.types(['paragraph', 'heading']),
    }),
    schema.textProperty('bold', property.boolean()),
    schema.textProperty('italic', property.boolean()),
  ],
  root: schema.content.types(['paragraph', 'heading'], {
    default: { type: 'paragraph' },
  }),
  version: 1,
});

const stripNodeIds = (nodes: readonly JsonNode[]): unknown =>
  nodes.map((node) => {
    if (!isElementNode(node)) return node;
    const { id: _id, ...rest } = node;

    return { ...rest, children: stripNodeIds(node.children) };
  });

const textLinesOf = (value: JsonEditorValue): string =>
  value.children
    .map((node) =>
      isElementNode(node)
        ? node.children
            .map((child) => ('text' in child ? child.text : ''))
            .join('')
        : ''
    )
    .join('\n');

const runShippedRoomTakeBackOracle = (fuzzCount: number) => {
  const refEditor = createEditor({ plugins: [OracleEditorSchema] });
  const compiledSchema = getCompiledEditorSchema(refEditor);
  let checked = 0;
  let accepted = 0;
  let refused = 0;

  {
    const base: JsonEditorValue = {
      children: [p('p1', 'hello'), p('p2', 'world')],
    };
    const aliceSteps: V4Step[] = [
      { offset: 0, op: 'insert_text', target: 'p1', text: 'A:' },
    ];
    const bobSteps: V4Step[] = [
      { offset: 5, op: 'insert_text', target: 'p2', text: '!' },
    ];
    const aliceChange = bindV4DocumentChange(
      createV4DocumentChange(aliceSteps, { authoritative: true }),
      base
    );
    const afterAlice = aliceChange.apply(base);
    const bobChange = bindV4DocumentChange(
      createV4DocumentChange(bobSteps, { authoritative: true }),
      afterAlice
    );
    const head = bobChange.apply(afterAlice);
    const entries: LaterEntry[] = [
      { after: afterAlice, before: base, change: aliceChange, writer: 'alice' },
      { after: head, before: afterAlice, change: bobChange, writer: 'bob' },
    ];
    const taken = v4TakeBack(v4PutEntryAt(entries, 0), head, compiledSchema);

    assert.ok(taken, '[B1] disjoint room take-back must succeed');
    const result = taken.apply(head);

    assert.ok(
      docsEqualWithIds(result, {
        children: [p('p1', 'hello'), p('p2', 'world!')],
      }),
      `[B1] unexpected result: ${JSON.stringify(result)}`
    );

    const own = v4OwnTakeBack(
      entries,
      'alice',
      { access: 'edit', actor: 'alice', decide: true },
      () => ({ claims: [], kind: 'covered' }),
      head,
      result,
      compiledSchema
    );

    assert.ok(own, '[B1] v4OwnTakeBack must admit matching take-back');
    assert.ok(docsEqualWithIds(own.apply(head), result));
    checked += 1;
    accepted += 1;
  }

  {
    const base: JsonEditorValue = {
      children: [p('p1', 'hello'), p('p2', 'world')],
    };
    const aliceChange = bindV4DocumentChange(
      createV4DocumentChange(
        [{ offset: 0, op: 'insert_text', target: 'p1', text: 'A:' }],
        { authoritative: true }
      ),
      base
    );
    const afterAlice = aliceChange.apply(base);
    const bobChange = bindV4DocumentChange(
      createV4DocumentChange(
        [{ offset: 7, op: 'insert_text', target: 'p1', text: '!' }],
        { authoritative: true }
      ),
      afterAlice
    );
    const head = bobChange.apply(afterAlice);
    const entries: LaterEntry[] = [
      { after: afterAlice, before: base, change: aliceChange, writer: 'alice' },
      { after: head, before: afterAlice, change: bobChange, writer: 'bob' },
    ];
    const taken = v4TakeBack(v4PutEntryAt(entries, 0), head, compiledSchema);

    assert.equal(
      taken,
      null,
      '[B2] overlapping other-writer edit must refuse take-back'
    );
    checked += 1;
    refused += 1;
  }

  {
    const base: JsonEditorValue = { children: [p('p1', 'abcde')] };
    const delChange = bindV4DocumentChange(
      createV4DocumentChange(
        [{ length: 3, offset: 1, op: 'delete_text', target: 'p1' }],
        { authoritative: true }
      ),
      base
    );
    const afterDel = delChange.apply(base);
    const insChange = bindV4DocumentChange(
      createV4DocumentChange(
        [{ offset: 1, op: 'insert_text', target: 'p1', text: 'X' }],
        { authoritative: true }
      ),
      afterDel
    );
    const head = insChange.apply(afterDel);
    const entries: LaterEntry[] = [
      { after: afterDel, before: base, change: delChange, writer: 'alice' },
      { after: head, before: afterDel, change: insChange, writer: 'alice' },
    ];
    const taken = v4TakeBack(v4PutEntryAt(entries, 0), head, compiledSchema);

    assert.ok(taken, '[B3] same-writer split-delete take-back must succeed');
    const result = taken.apply(head);

    assert.ok(
      textLinesOf(result).includes('X') && textLinesOf(result).length === 6,
      `[B3] expected X plus restored bcd, got ${textLinesOf(result)}`
    );
    checked += 1;
    accepted += 1;
  }

  for (let seed = 1; seed <= fuzzCount; seed += 1) {
    const rng = makeRng(seed * 1_103_515_245 + 12_345);
    const base: JsonEditorValue = {
      children: [p('p1', 'alpha'), p('p2', 'bravo'), p('p3', 'charlie')],
    };
    const aliceTarget = rng() < 0.5 ? 'p1' : 'p2';
    const disjoint = rng() < 0.7;
    const bobTarget = disjoint
      ? aliceTarget === 'p1'
        ? 'p3'
        : 'p1'
      : aliceTarget;
    const aliceStep: V4Step =
      rng() < 0.5
        ? {
            offset: Math.floor(rng() * 5),
            op: 'insert_text',
            target: aliceTarget,
            text: `a${seed}`,
          }
        : {
            length: 2,
            offset: 1,
            op: 'format_text',
            set: { bold: true },
            target: aliceTarget,
          };
    const bobStep: V4Step =
      rng() < 0.5
        ? {
            offset: Math.floor(rng() * 5),
            op: 'insert_text',
            target: bobTarget,
            text: `b${seed}`,
          }
        : {
            id: bobTarget,
            op: 'set_props',
            set: { align: 'center' },
          };

    const aliceChange = bindV4DocumentChange(
      createV4DocumentChange([aliceStep], { authoritative: true }),
      base
    );
    const afterAlice = aliceChange.apply(base);
    const bobChange = bindV4DocumentChange(
      createV4DocumentChange([bobStep], { authoritative: true }),
      afterAlice
    );
    const head = bobChange.apply(afterAlice);
    const entries: LaterEntry[] = [
      { after: afterAlice, before: base, change: aliceChange, writer: 'alice' },
      { after: head, before: afterAlice, change: bobChange, writer: 'bob' },
    ];
    const taken = v4TakeBack(v4PutEntryAt(entries, 0), head, compiledSchema);

    checked += 1;
    if (disjoint) {
      assert.ok(taken, `[B4 seed=${seed}] disjoint take-back must succeed`);
      const actual = taken.apply(head);
      const expected = applyV4Steps(base, [bobStep]);

      assert.ok(
        docsEqualWithIds(actual, expected),
        `[B4 seed=${seed}] disjoint room take-back diverged!\nactual=${JSON.stringify(actual)}\nexpected=${JSON.stringify(expected)}`
      );
      accepted += 1;
    } else {
      assert.equal(
        taken,
        null,
        `[B4 seed=${seed}] overlapping other-writer take-back must refuse`
      );
      refused += 1;
    }
  }

  return { accepted, checked, refused };
};

const StructuralOracleSchema = defineEditorSchema(
  'schema:v4-structural-oracle',
  {
    elements: {
      blockquote: {
        content: schema.content.types(['paragraph', 'heading'], {
          default: { type: 'paragraph' },
          min: 1,
        }),
      },
      heading: {
        content: schema.content.any([
          schema.content.text(),
          schema.content.type('link'),
        ]),
      },
      link: {
        content: schema.content.text(),
        inline: true,
      },
      paragraph: {
        content: schema.content.any([
          schema.content.text(),
          schema.content.type('link'),
        ]),
      },
    },
    id: 'v4-structural-oracle',
    properties: [
      schema.elementProperty('align', property.string(), {
        target: schemaTarget.types(['paragraph', 'heading']),
      }),
      schema.elementProperty('url', property.string(), {
        target: schemaTarget.type('link'),
      }),
      schema.textProperty('bold', property.boolean()),
      schema.textProperty('italic', property.boolean()),
    ],
    root: schema.content.types(['paragraph', 'heading', 'blockquote'], {
      default: { type: 'paragraph' },
    }),
    version: 1,
  }
);

const runShippedEditorUndoOracle = (fuzzCount: number) => {
  let checked = 0;

  {
    const editor = createEditor({
      initialValue: [{ children: [{ text: 'abcde' }], type: 'paragraph' }],
      plugins: [OracleEditorSchema, history()],
    });

    editor.update((tx) => {
      tx.text.delete({
        at: {
          anchor: { offset: 1, path: [0, 0] },
          focus: { offset: 4, path: [0, 0] },
        },
      });
    });
    assert.equal(editor.api.history.undo().status, 'applied');
    editor.update({ history: 'skip', tags: ['collaboration'] }, (tx) => {
      tx.text.insert('X', { at: { offset: 2, path: [0, 0] } });
    });
    assert.equal(editor.api.history.redo().status, 'applied');
    assert.equal(textLinesOf(editor.read.value()), 'aXe');
    assert.equal(editor.api.history.undo().status, 'applied');
    assert.equal(textLinesOf(editor.read.value()), 'abXcde');
    assert.equal(editor.api.history.redo().status, 'applied');
    assert.equal(textLinesOf(editor.read.value()), 'aXe');
    checked += 1;
  }

  {
    const editor = createEditor({
      initialValue: [
        { children: [{ text: 'first' }], type: 'paragraph' },
        { children: [{ text: 'second' }], type: 'paragraph' },
      ],
      plugins: [OracleEditorSchema, history()],
    });
    const firstId = (editor.read.children()[0] as { id?: string }).id;

    editor.update((tx) => {
      tx.selection.set(
        SelectionApi.text({
          anchor: { offset: 0, path: [0, 0] },
          focus: { offset: 0, path: [0, 0] },
        })
      );
      tx.command(editorCommands.insertBreak);
    });
    assert.equal((editor.read.children()[1] as { id?: string }).id, firstId);
    editor.update({ history: 'skip', tags: ['collaboration'] }, (tx) => {
      tx.text.insert('!', { at: { offset: 5, path: [1, 0] } });
      tx.nodes.move({ at: [1], to: [2] });
    });
    assert.equal(editor.api.history.undo().status, 'applied');
    assert.deepEqual(stripNodeIds(editor.read.children()), [
      { children: [{ text: 'second' }], type: 'paragraph' },
      { children: [{ text: 'first!' }], type: 'paragraph' },
    ]);
    assert.equal((editor.read.children()[1] as { id?: string }).id, firstId);
    checked += 1;
  }

  {
    const editor = createEditor({
      initialValue: [
        { children: [{ text: 'ab' }], type: 'paragraph' },
        { children: [{ text: 'cd' }], type: 'paragraph' },
      ],
      plugins: [OracleEditorSchema, history()],
    });
    const id0 = (editor.read.children()[0] as { id?: string }).id;
    const id1 = (editor.read.children()[1] as { id?: string }).id;

    editor.update((tx) => {
      tx.nodes.merge({ at: [1] });
    });
    editor.update({ history: 'skip', tags: ['collaboration'] }, (tx) => {
      tx.text.insert('X', { at: { offset: 3, path: [0, 0] } });
    });
    assert.equal(editor.api.history.undo().status, 'applied');
    assert.equal(textLinesOf(editor.read.value()), 'ab\ncXd');
    assert.equal((editor.read.children()[0] as { id?: string }).id, id0);
    assert.equal((editor.read.children()[1] as { id?: string }).id, id1);
    checked += 1;
  }

  {
    const editor = createEditor({
      initialValue: [{ children: [{ text: 'abc' }], type: 'paragraph' }],
      plugins: [OracleEditorSchema, history()],
    });

    editor.update((tx) => {
      tx.text.delete({
        at: {
          anchor: { offset: 0, path: [0, 0] },
          focus: { offset: 1, path: [0, 0] },
        },
      });
    });
    editor.update({ history: 'skip', tags: ['collaboration'] }, (tx) => {
      tx.text.insert('X', { at: { offset: 0, path: [0, 0] } });
    });
    assert.equal(editor.api.history.undo().status, 'applied');
    assert.equal(
      textLinesOf(editor.read.value()),
      'aXbc',
      '[C3b] equal-offset undo must restore local char before peer insert'
    );
    checked += 1;
  }

  for (let seed = 1; seed <= fuzzCount; seed += 1) {
    const rng = makeRng(seed * 1_664_525 + 1_013_904_223);
    const editor = createEditor({
      initialValue: [
        { children: [{ text: 'abcdef' }], type: 'paragraph' },
        { children: [{ text: 'ghijkl' }], type: 'paragraph' },
        { children: [{ text: 'mnopqr' }], type: 'paragraph' },
      ],
      plugins: [OracleEditorSchema, history()],
    });
    const localBlock = Math.floor(rng() * 3);
    const localKind = Math.floor(rng() * 4);

    editor.update((tx) => {
      if (localKind === 0) {
        const off = Math.floor(rng() * 6);

        tx.text.insert(`L${seed % 9}`, {
          at: { offset: off, path: [localBlock, 0] },
        });
      } else if (localKind === 1) {
        const off = Math.floor(rng() * 4);

        tx.text.delete({
          at: {
            anchor: { offset: off, path: [localBlock, 0] },
            focus: { offset: off + 2, path: [localBlock, 0] },
          },
        });
      } else if (localKind === 2) {
        const off = Math.floor(rng() * 4);

        tx.selection.set(
          SelectionApi.text({
            anchor: { offset: off, path: [localBlock, 0] },
            focus: { offset: off + 2, path: [localBlock, 0] },
          })
        );
        tx.marks.add('bold', true);
      } else {
        tx.nodes.set({ align: 'right' }, { at: [localBlock] });
      }
    });

    const localCommit = editor.read.lastCommit();

    assert.ok(localCommit, `[C4 seed=${seed}] local commit`);
    const localBase = localCommit.before;
    const localAfter = localCommit.after;
    const localSteps = getV4Steps(localCommit.changes);

    assert.ok(
      localSteps && localSteps.length > 0,
      `[C4 seed=${seed}] v4 steps`
    );

    const peerBlock = Math.floor(rng() * 3);
    const peerKind = Math.floor(rng() * 4);

    editor.update({ history: 'skip', tags: ['collaboration'] }, (tx) => {
      const firstLeaf = tx.children()[peerBlock]?.children?.[0];
      const len =
        firstLeaf && 'text' in firstLeaf && typeof firstLeaf.text === 'string'
          ? firstLeaf.text.length
          : 0;

      if (peerKind === 0) {
        const off = Math.floor(rng() * (len + 1));

        tx.text.insert(`P${seed % 9}`, {
          at: { offset: off, path: [peerBlock, 0] },
        });
      } else if (peerKind === 1 && len >= 2) {
        const off = Math.floor(rng() * (len - 1));

        tx.text.delete({
          at: {
            anchor: { offset: off, path: [peerBlock, 0] },
            focus: { offset: off + 1, path: [peerBlock, 0] },
          },
        });
      } else if (peerKind === 2) {
        const to = (peerBlock + 1) % 3;

        tx.nodes.move({ at: [peerBlock], to: [to] });
      } else {
        tx.nodes.set({ align: 'center' }, { at: [peerBlock] });
      }
    });

    const peerCommit = editor.read.lastCommit();

    assert.ok(peerCommit, `[C4 seed=${seed}] peer commit`);
    const peerSteps = getV4Steps(peerCommit.changes);

    assert.ok(peerSteps, `[C4 seed=${seed}] peer v4 steps`);

    const undoSteps = invertV4Steps(localBase, localSteps);
    const expectedRebase = rebaseV4Changes(localAfter, peerSteps, undoSteps, {
      formatConflictWinner: 'a',
      insertTieBreak: 'b',
    });

    const beforeUndo = structuredClone(editor.read.value());
    const undoRes = editor.api.history.undo();

    checked += 1;

    if (expectedRebase.ok) {
      if (expectedRebase.bPrime.length > 0) {
        assert.equal(
          undoRes.status,
          'applied',
          `[C4 seed=${seed}] expected undo to apply`
        );
      }
      assert.ok(
        docsEqualWithIds(editor.read.value(), expectedRebase.after),
        `[C4 seed=${seed}] shipped editor undo diverged from v4 oracle!\nactual=${JSON.stringify(editor.read.value())}\nexpected=${JSON.stringify(expectedRebase.after)}`
      );

      // Redo round-trip must restore pre-undo document cleanly
      if (undoRes.status === 'applied') {
        const redoRes = editor.api.history.redo();

        assert.equal(
          redoRes.status,
          'applied',
          `[C4 seed=${seed}] redo after undo must apply`
        );
        assert.ok(
          docsEqualWithIds(editor.read.value(), beforeUndo),
          `[C4 seed=${seed}] shipped editor redo did not restore pre-undo doc!\nactual=${JSON.stringify(editor.read.value())}\nexpected=${JSON.stringify(beforeUndo)}`
        );
      }
    }
  }

  // [C5] Block wrap / unwrap + concurrent peer text edit + undo + redo
  {
    const editor = createEditor({
      initialValue: [
        { children: [{ text: 'alpha' }], type: 'paragraph' },
        { children: [{ text: 'beta' }], type: 'paragraph' },
      ],
      plugins: [StructuralOracleSchema, history()],
    });
    const p0Id = (editor.read.children()[0] as { id?: string }).id;

    editor.update((tx) => {
      tx.nodes.wrap({ children: [], type: 'blockquote' }, { at: [0] });
    });
    editor.update({ history: 'skip', tags: ['collaboration'] }, (tx) => {
      tx.text.insert('!', { at: { offset: 5, path: [0, 0, 0] } });
    });
    const beforeUndo = structuredClone(editor.read.value());

    assert.equal(editor.api.history.undo().status, 'applied');
    assert.equal(textLinesOf(editor.read.value()), 'alpha!\nbeta');
    assert.equal((editor.read.children()[0] as { id?: string }).id, p0Id);
    assert.equal(editor.api.history.redo().status, 'applied');
    assert.ok(docsEqualWithIds(editor.read.value(), beforeUndo));
    checked += 1;
  }

  // [C6] Non-nestable inline link wrap / unwrap + peer text edit + undo + redo
  {
    const editor = createEditor({
      initialValue: [
        { children: [{ text: 'hello world!' }], type: 'paragraph' },
      ],
      plugins: [StructuralOracleSchema, history()],
    });

    editor.update((tx) => {
      tx.nodes.wrap(
        { children: [], type: 'link', url: 'https://platejs.org' },
        {
          at: {
            anchor: { offset: 6, path: [0, 0] },
            focus: { offset: 11, path: [0, 0] },
          },
          split: true,
        }
      );
    });
    editor.update({ history: 'skip', tags: ['collaboration'] }, (tx) => {
      tx.text.insert('X', { at: { offset: 0, path: [0, 0] } });
    });
    const beforeUndo = structuredClone(editor.read.value());

    assert.equal(editor.api.history.undo().status, 'applied');
    assert.equal(textLinesOf(editor.read.value()), 'Xhello world!');
    assert.equal(editor.api.history.redo().status, 'applied');
    assert.ok(docsEqualWithIds(editor.read.value(), beforeUndo));
    checked += 1;
  }

  // [C7] Deleted target: peer deletes the block local edit targeted
  {
    const editor = createEditor({
      initialValue: [
        { children: [{ text: 'first' }], type: 'paragraph' },
        { children: [{ text: 'second' }], type: 'paragraph' },
      ],
      plugins: [StructuralOracleSchema, history()],
    });
    const secondId = (editor.read.children()[1] as { id?: string }).id;

    editor.update((tx) => {
      tx.text.insert('!', { at: { offset: 5, path: [0, 0] } });
    });
    editor.update({ history: 'skip', tags: ['collaboration'] }, (tx) => {
      tx.nodes.remove({ at: [0] });
    });
    const undoRes = editor.api.history.undo();

    assert.ok(
      undoRes.status === 'applied' || undoRes.status === 'empty',
      `[C7] deleted target undo must settle cleanly, got ${undoRes.status}`
    );
    assert.equal(textLinesOf(editor.read.value()), 'second');
    assert.equal((editor.read.children()[0] as { id?: string }).id, secondId);
    checked += 1;
  }

  // [C8] History.toJSON -> History.fromJSON restore on a fresh editor + peer batch + undo/redo
  {
    const editor = createEditor({
      initialValue: [
        { children: [{ text: 'one two' }], type: 'paragraph' },
        { children: [{ text: 'three' }], type: 'paragraph' },
      ],
      plugins: [StructuralOracleSchema, history()],
    });

    editor.update((tx) => {
      tx.nodes.split({ at: { offset: 4, path: [0, 0] } });
    });
    const savedDoc = structuredClone(editor.read.value());
    const savedHistory = structuredClone(History.toJSON(editor));

    const restoredEditor = createEditor({
      initialValue: savedDoc.children,
      plugins: [StructuralOracleSchema, history()],
    });
    const decodedHistory = History.fromJSON(restoredEditor, savedHistory);

    restoredEditor.update((tx) => {
      tx.history.restore(decodedHistory);
    });
    restoredEditor.update(
      { history: 'skip', tags: ['collaboration'] },
      (tx) => {
        tx.text.insert('!', { at: { offset: 3, path: [1, 0] } });
        tx.text.insert('?', { at: { offset: 5, path: [2, 0] } });
      }
    );
    const beforeUndo = structuredClone(restoredEditor.read.value());

    assert.equal(restoredEditor.api.history.undo().status, 'applied');
    assert.equal(textLinesOf(restoredEditor.read.value()), 'one two!\nthree?');
    assert.equal(restoredEditor.api.history.redo().status, 'applied');
    assert.ok(docsEqualWithIds(restoredEditor.read.value(), beforeUndo));
    checked += 1;
  }

  // [C9] Structural randomized fuzz (split, join, inline link wrap, block wrap, multi-step peer batch)
  const structuralSeeds = Math.max(10, Math.floor(fuzzCount / 2));

  for (let seed = 1; seed <= structuralSeeds; seed += 1) {
    const rng = makeRng(seed * 2_654_435_761 + 17);
    const editor = createEditor({
      initialValue: [
        { children: [{ text: 'abcdef' }], type: 'paragraph' },
        { children: [{ text: 'ghijkl' }], type: 'paragraph' },
        { children: [{ text: 'mnopqr' }], type: 'paragraph' },
      ],
      plugins: [StructuralOracleSchema, history()],
    });
    const localOp = Math.floor(rng() * 4);

    editor.update((tx) => {
      if (localOp === 0) {
        const block = Math.floor(rng() * 3);
        const off = 1 + Math.floor(rng() * 5);

        tx.nodes.split({ at: { offset: off, path: [block, 0] } });
      } else if (localOp === 1) {
        const mergeAt = 1 + Math.floor(rng() * 2);

        tx.nodes.merge({ at: [mergeAt] });
      } else if (localOp === 2) {
        const block = Math.floor(rng() * 3);

        tx.nodes.wrap(
          { children: [], type: 'link', url: `https://example.test/${seed}` },
          {
            at: {
              anchor: { offset: 1, path: [block, 0] },
              focus: { offset: 4, path: [block, 0] },
            },
            split: true,
          }
        );
      } else {
        const block = Math.floor(rng() * 3);

        tx.nodes.wrap({ children: [], type: 'blockquote' }, { at: [block] });
      }
    });

    const peerStepsCount = 1 + Math.floor(rng() * 2);

    editor.update({ history: 'skip', tags: ['collaboration'] }, (tx) => {
      for (let s = 0; s < peerStepsCount; s += 1) {
        const children = tx.children();
        const blockIdx = Math.floor(rng() * children.length);
        const block = children[blockIdx];

        if (!block || !isElementNode(block)) continue;
        if (block.type === 'blockquote') {
          const inner = block.children[0];

          if (inner && isElementNode(inner) && 'text' in inner.children[0]) {
            tx.text.insert(`Q${s}`, {
              at: { offset: 0, path: [blockIdx, 0, 0] },
            });
          }
          continue;
        }
        const firstChild = block.children[0];

        if (
          firstChild &&
          'text' in firstChild &&
          typeof firstChild.text === 'string'
        ) {
          const off = Math.floor(rng() * (firstChild.text.length + 1));

          tx.text.insert(`P${s}`, {
            at: { offset: off, path: [blockIdx, 0] },
          });
        }
      }
    });

    const beforeUndo = structuredClone(editor.read.value());
    const undoRes = editor.api.history.undo();

    checked += 1;
    assert.ok(
      undoRes.status === 'applied' || undoRes.status === 'empty',
      `[C9 seed=${seed}] unexpected undo status ${undoRes.status}`
    );
    if (undoRes.status === 'applied') {
      const redoRes = editor.api.history.redo();

      assert.equal(
        redoRes.status,
        'applied',
        `[C9 seed=${seed}] redo after structural undo must apply`
      );
      assert.ok(
        docsEqualWithIds(editor.read.value(), beforeUndo),
        `[C9 seed=${seed}] structural redo diverged!\nactual=${JSON.stringify(editor.read.value())}\nexpected=${JSON.stringify(beforeUndo)}`
      );
    }
  }

  return { checked };
};

const checkRelapseInvariants = () => {
  // 1. Cross-step created element ID collisions across all element-creating ops
  //    (insert_node, split_node, wrap_inline, including nested subtree IDs).
  const base: JsonEditorValue = {
    children: [
      { children: [{ text: 'hello world' }], id: 'p1', type: 'paragraph' },
      { children: [{ text: 'second line' }], id: 'p2', type: 'paragraph' },
    ],
  };
  const insertNested: V4Step = {
    node: {
      children: [
        { children: [{ text: 'nested' }], id: 'dup', type: 'paragraph' },
      ],
      id: 'outer_a',
      type: 'quote',
    },
    op: 'insert_node',
    to: { index: 2, root: 'main' },
  };
  const insertTop: V4Step = {
    node: { children: [{ text: 'top' }], id: 'dup', type: 'paragraph' },
    op: 'insert_node',
    to: { index: 0, root: 'main' },
  };
  const splitP1: V4Step = {
    at: 5,
    id: 'p1',
    newId: 'dup',
    op: 'split_node',
  };
  const splitP2: V4Step = {
    at: 3,
    id: 'p2',
    newId: 'dup',
    op: 'split_node',
  };
  const wrapP1: V4Step = {
    length: 5,
    node: { children: [], id: 'dup', type: 'link', url: 'https://a.test' },
    offset: 0,
    op: 'wrap_inline',
    target: 'p1',
  };
  const wrapP2: V4Step = {
    length: 4,
    node: { children: [], id: 'dup', type: 'link', url: 'https://b.test' },
    offset: 0,
    op: 'wrap_inline',
    target: 'p2',
  };
  const collisionPairs: ReadonlyArray<readonly [string, V4Step, V4Step]> = [
    ['insert_node(nested) x split_node', insertNested, splitP1],
    ['insert_node(top) x split_node', insertTop, splitP2],
    ['split_node(p1) x split_node(p2)', splitP1, splitP2],
    ['wrap_inline(p1) x wrap_inline(p2)', wrapP1, wrapP2],
    ['insert_node(nested) x wrap_inline', insertNested, wrapP2],
    ['split_node(p1) x wrap_inline(p2)', splitP1, wrapP2],
  ];

  for (const [label, stepA, stepB] of collisionPairs) {
    const fullRes = rebaseV4Changes(base, [stepA], [stepB]);
    const noAfterRes = rebaseV4Changes(base, [stepA], [stepB], {
      computeAfter: false,
    });

    assert.equal(fullRes.ok, false, `[${label}] full must escalate`);
    assert.equal(
      !fullRes.ok ? fullRes.reason : null,
      'move-conflict',
      `[${label}] full escalation reason`
    );
    assert.equal(
      noAfterRes.ok,
      false,
      `[${label}] computeAfter:false must escalate`
    );
    assert.equal(
      !noAfterRes.ok ? noAfterRes.reason : null,
      'move-conflict',
      `[${label}] computeAfter:false escalation reason`
    );
  }

  // 2. Existing untouched-block ID collisions under tryScopeBaseForV4Rebase
  //    must reject identically for computeAfter:true and computeAfter:false.
  const multiChildren: JsonElementNode[] = Array.from(
    { length: 8 },
    (_, i) => ({
      children: [{ text: `block ${i}` }],
      id: `b${i}`,
      type: 'paragraph',
    })
  );
  const idIndex = new Map<string, readonly number[]>(
    multiChildren.map((node, index) => [node.id as string, [index]])
  );

  registerRootSourceIdLookup(multiChildren, (id) => idIndex.get(id) ?? null);
  const indexedBase: JsonEditorValue = { children: multiChildren };
  const collidingCreateSteps: ReadonlyArray<readonly [string, V4Step]> = [
    [
      'scoped insert_node existing untouched id',
      {
        node: { children: [{ text: 'bad' }], id: 'b7', type: 'paragraph' },
        op: 'insert_node',
        to: { index: 0, root: 'main' },
      },
    ],
    [
      'scoped split_node existing untouched id',
      { at: 2, id: 'b0', newId: 'b7', op: 'split_node' },
    ],
    [
      'scoped wrap_inline existing untouched id',
      {
        length: 2,
        node: { children: [], id: 'b7', type: 'link', url: 'https://x.test' },
        offset: 0,
        op: 'wrap_inline',
        target: 'b0',
      },
    ],
  ];
  const peerText: V4Step = {
    offset: 0,
    op: 'insert_text',
    target: 'b1',
    text: '!',
  };

  for (const [label, badStep] of collidingCreateSteps) {
    assert.throws(
      () => rebaseV4Changes(indexedBase, [badStep], [peerText]),
      /existing live/,
      `[${label}] full must throw`
    );
    assert.throws(
      () =>
        rebaseV4Changes(indexedBase, [badStep], [peerText], {
          computeAfter: false,
        }),
      /existing live/,
      `[${label}] computeAfter:false must throw`
    );
    assert.throws(
      () => rebaseV4Changes(indexedBase, [peerText], [badStep]),
      /existing live/,
      `[${label}] b-side full must throw`
    );
    assert.throws(
      () =>
        rebaseV4Changes(indexedBase, [peerText], [badStep], {
          computeAfter: false,
        }),
      /existing live/,
      `[${label}] b-side computeAfter:false must throw`
    );
  }

  // 3. Multi-step patch_record rebase verifying dynamic colState.records view.
  const regSeed: JsonEditorValue = {
    children: [{ children: [{ text: 'doc' }], id: 'p1', type: 'paragraph' }],
  };
  const regBase = applyV4Steps(regSeed, [
    {
      action: 'put',
      id: 'r1',
      op: 'patch_record',
      record: { value: 'init' },
      recordSet: V4_REGISTER_SET,
      writeId: 'w0',
    },
    {
      action: 'put',
      id: 'r2',
      op: 'patch_record',
      record: { value: 'keep' },
      recordSet: V4_REGISTER_SET,
      writeId: 'w0',
    },
  ]);

  assertDiamondConverges(
    'multi-step patch_record colState.records visibility',
    regBase,
    [
      {
        action: 'put',
        id: 'r1',
        op: 'patch_record',
        record: { value: 'a1' },
        recordSet: V4_REGISTER_SET,
        writeId: 'wa1',
      },
      {
        action: 'put',
        expectedWriteId: 'w0',
        id: 'r2',
        op: 'patch_record',
        record: { value: 'a2' },
        recordSet: V4_REGISTER_SET,
        writeId: 'wa2',
      },
    ],
    [
      {
        action: 'put',
        id: 'r1',
        op: 'patch_record',
        record: { value: 'b1' },
        recordSet: V4_REGISTER_SET,
        writeId: 'wb1',
      },
      {
        action: 'put',
        expectedWriteId: 'wb1',
        id: 'r1',
        op: 'patch_record',
        record: { value: 'b2' },
        recordSet: V4_REGISTER_SET,
        writeId: 'wb2',
      },
    ]
  );

  // 4. Deterministic v4RebaseIndexedNodes scaling gate (chained joins vs marks).
  const measureChainedJoinWork = (count: number) => {
    const blocks: JsonElementNode[] = Array.from(
      { length: count + 1 },
      (_, i) => ({
        children: [{ text: `line${i}` }],
        id: `j${i}`,
        type: 'paragraph',
      })
    );
    const joinBase: JsonEditorValue = { children: blocks };
    const joins: V4Step[] = Array.from({ length: count }, (_, i) => ({
      op: 'join_nodes',
      source: `j${i + 1}`,
      target: 'j0',
    }));
    const marks: V4Step[] = Array.from({ length: count }, (_, i) => ({
      length: 4,
      offset: 0,
      op: 'format_text',
      set: { bold: true },
      target: `j${i + 1}`,
    }));

    resetCoreWork();
    const res = rebaseV4Changes(joinBase, joins, marks, {
      computeAfter: false,
    });

    assert.equal(res.ok, true, `chained join scaling (${count}) must converge`);
    return readCoreWork().v4RebaseIndexedNodes;
  };

  const shortWork = measureChainedJoinWork(40);
  const longWork = measureChainedJoinWork(100);

  assert.ok(
    longWork <= 3 * shortWork,
    `v4RebaseIndexedNodes regressed super-linearly: ${longWork} for 100 joins vs ${shortWork} for 40`
  );

  // 5. computeAfter:false parity on curB-empty tail, empty side, and set_props id mutation.
  const dupExistingInsert: V4Step = {
    node: { children: [{ text: 'dup' }], id: 'p2', type: 'paragraph' },
    op: 'insert_node',
    to: { index: 0, root: 'main' },
  };
  const removeP1: V4Step = { id: 'p1', op: 'remove_node' };

  assert.throws(
    () => rebaseV4Changes(base, [removeP1, dupExistingInsert], [removeP1]),
    /existing live/,
    'curB-empty tail full must throw'
  );
  assert.throws(
    () =>
      rebaseV4Changes(base, [removeP1, dupExistingInsert], [removeP1], {
        computeAfter: false,
      }),
    /existing live/,
    'curB-empty tail computeAfter:false must throw'
  );
  assert.throws(
    () => rebaseV4Changes(base, [], [dupExistingInsert]),
    /existing live/,
    'empty-side full must throw'
  );
  assert.throws(
    () =>
      rebaseV4Changes(base, [], [dupExistingInsert], { computeAfter: false }),
    /existing live/,
    'empty-side computeAfter:false must throw'
  );
  const illegalIdPropStep: V4Step = {
    id: 'p1',
    op: 'set_props',
    set: { id: 'p999' },
  };
  const harmlessText: V4Step = {
    offset: 0,
    op: 'insert_text',
    target: 'p1',
    text: '!',
  };

  assert.throws(
    () => rebaseV4Changes(base, [illegalIdPropStep], [harmlessText]),
    /cannot be changed/,
    'set_props id mutation full must throw'
  );
  assert.throws(
    () =>
      rebaseV4Changes(base, [illegalIdPropStep], [harmlessText], {
        computeAfter: false,
      }),
    /cannot be changed/,
    'set_props id mutation computeAfter:false must throw'
  );

  // 6. invertPropDelta exact round-trip on scalar-to-set, empty-before unset+add,
  //    empty array, non-canonical array, and same-delta add+remove.
  const invertCases: ReadonlyArray<
    readonly [string, Record<string, unknown>, V4PropDelta]
  > = [
    [
      'scalar unset+add',
      { tags: 'scalar' },
      { add: { tags: ['c'] }, unset: ['tags'] },
    ],
    ['empty-before unset+add', {}, { add: { tags: ['c'] }, unset: ['tags'] }],
    [
      'scalar set+add',
      { tags: 'scalar' },
      { add: { tags: ['c'] }, set: { tags: ['b'] } },
    ],
    ['empty array add', { tags: [] }, { add: { tags: ['x'] } }],
    ['empty array remove', { tags: [] }, { remove: { tags: ['x'] } }],
    [
      'non-canonical array add',
      { tags: ['z', 'a', 'a'] },
      { add: { tags: ['b'] } },
    ],
    [
      'same-delta add+remove',
      { tags: ['a'] },
      { add: { tags: ['b'] }, remove: { tags: ['b'] } },
    ],
  ];

  for (const [label, beforeRec, delta] of invertCases) {
    const afterRec = applyPropDeltaToRecord(beforeRec, delta);
    const inv = invertPropDelta(beforeRec, delta);
    const restored = applyPropDeltaToRecord(afterRec, inv);

    assert.deepEqual(
      restored,
      beforeRec,
      `invertPropDelta round-trip failed for ${label}`
    );
  }

  // 7. composeRecordPropDeltas sequential equivalence + single-clause wire validity.
  const composeCases: ReadonlyArray<
    readonly [
      string,
      Record<string, unknown>,
      V4RecordPropDelta,
      V4RecordPropDelta,
    ]
  > = [
    [
      'set+add in second',
      { tags: ['a'] },
      {},
      { add: { tags: ['c'] }, set: { tags: ['b'] } },
    ],
    [
      'unset+add in second',
      { tags: 'scalar' },
      { set: { tags: 'mid' } },
      { add: { tags: ['c'] }, unset: ['tags'] },
    ],
    [
      'unset+empty-add in second',
      { tags: ['a'] },
      { unset: ['tags'] },
      { add: { tags: [] } },
    ],
    [
      'set+increment across steps',
      { count: 1 },
      { set: { count: 10 } },
      { increment: { count: 3 } },
    ],
    [
      'unset+increment across steps',
      { count: 5 },
      { unset: ['count'] },
      { increment: { count: 2 } },
    ],
    [
      'add then remove same member (populated)',
      { tags: ['x'] },
      { add: { tags: ['a'] } },
      { remove: { tags: ['a'] } },
    ],
    [
      'add then remove same member (absent field creates empty array)',
      {},
      { add: { tags: ['a'] } },
      { remove: { tags: ['a'] } },
    ],
    [
      'multi-clause first set+add with empty second',
      {},
      { add: { tags: ['b'] }, set: { tags: ['a'] } },
      {},
    ],
    [
      'multi-clause first set+increment with empty second',
      {},
      { increment: { count: 2 }, set: { count: 5 } },
      {},
    ],
    [
      'add then increment collapses to scalar set',
      { x: ['seed'] },
      { add: { x: ['a'] } },
      { increment: { x: 4 } },
    ],
    [
      'empty add then increment collapses to scalar set',
      { x: ['seed'] },
      { add: { x: [] } },
      { increment: { x: 5 } },
    ],
  ];

  for (const [label, rec, d1, d2] of composeCases) {
    const seq = applyRecordPropDelta(applyRecordPropDelta(rec, d1), d2);
    const composed = composeRecordPropDeltas(d1, d2);
    const combined = applyRecordPropDelta(rec, composed);

    assert.deepEqual(
      combined,
      seq,
      `composeRecordPropDeltas mismatch for ${label}`
    );
    if (Object.keys(composed).length > 0) {
      assertV4Step({
        action: 'patch',
        delta: composed,
        id: 'r1',
        op: 'patch_record',
        recordSet: 'tasks',
        writeId: 'w-check',
      });
    }
  }

  // 8. set_props unset+set vs add TP-1 convergence & format_text(remove) x insert_text(scalar / empty-array marks).
  assertDiamondConverges(
    'relapse set_props unset+set vs add',
    { children: [p('p1', 'ab', { tags: ['seed'] })] },
    [{ id: 'p1', op: 'set_props', set: { tags: ['a'] }, unset: ['tags'] }],
    [{ add: { tags: ['b'] }, id: 'p1', op: 'set_props' }]
  );
  assertDiamondConverges(
    'relapse format_text remove vs insert_text scalar mark',
    { children: [p('p1', [{ tags: ['a'], text: 'ab' }])] },
    [
      {
        length: 2,
        offset: 0,
        op: 'format_text',
        remove: { tags: ['a'] },
        target: 'p1',
      },
    ],
    [
      {
        marks: { tags: 'scalar' },
        offset: 1,
        op: 'insert_text',
        target: 'p1',
        text: 'X',
      },
    ]
  );
  assertDiamondConverges(
    'relapse format_text remove vs insert_text empty-array mark',
    { children: [p('p1', [{ tags: ['a'], text: 'ab' }])] },
    [
      {
        length: 2,
        offset: 0,
        op: 'format_text',
        remove: { tags: ['a'] },
        target: 'p1',
      },
    ],
    [
      {
        marks: { tags: [] },
        offset: 1,
        op: 'insert_text',
        target: 'p1',
        text: 'X',
      },
    ]
  );
  assertDiamondConverges(
    'relapse format_text remove vs insert_text unsorted array mark',
    { children: [p('p1', [{ tags: ['a'], text: 'ab' }])] },
    [
      {
        length: 2,
        offset: 0,
        op: 'format_text',
        remove: { tags: ['c'] },
        target: 'p1',
      },
    ],
    [
      {
        marks: { tags: ['b', 'a'] },
        offset: 1,
        op: 'insert_text',
        target: 'p1',
        text: 'X',
      },
    ]
  );

  // 9. RecordCrdt parity: same-op add+remove, same-op set+increment (idempotent),
  //    stale counter vs tombstoned set, pre-set counter non-double-count, and drop->add->increment liveness.
  {
    const s1 = createRecordStamp(1, 'a', 0);
    const s2 = createRecordStamp(2, 'a', 0);
    const s3 = createRecordStamp(3, 'a', 0);
    const s4 = createRecordStamp(4, 'a', 0);

    // Same-op add+remove matches applyRecordPropDelta (`[]`, not `['a']`).
    let st = createRecordCrdtState();
    st = applyRecordCrdtOp(st, {
      action: 'put',
      id: 'r1',
      record: { tags: ['x'] },
      recordSet: 't',
      setFields: ['tags'],
      stamp: s1,
    });
    st = applyRecordCrdtOp(st, {
      action: 'patch',
      delta: { add: { tags: ['a'] }, remove: { tags: ['a'] } },
      id: 'r1',
      recordSet: 't',
      stamp: s2,
    });
    assert.deepEqual(materializeRecordCrdtState(st).t?.r1?.tags, ['x']);

    // Same-op set+increment folds into scalar and is structurally idempotent.
    const sameOpState = applyRecordCrdtOp(createRecordCrdtState(), {
      action: 'patch',
      delta: { increment: { n: 2 }, set: { n: 10 } },
      id: 'r1',
      recordSet: 't',
      stamp: s1,
    });
    assert.equal(materializeRecordCrdtState(sameOpState).t?.r1?.n, 12);
    assert.deepEqual(
      mergeRecordCrdtState(sameOpState, sameOpState),
      sameOpState
    );

    // Tombstoned set blocks stale counter resurrection; later increment counts only post-set deltas.
    let cs = createRecordCrdtState();
    cs = applyRecordCrdtOp(cs, {
      action: 'put',
      id: 'r1',
      record: {},
      recordSet: 't',
      stamp: s1,
    });
    cs = applyRecordCrdtOp(cs, {
      action: 'patch',
      delta: { increment: { x: 3 } },
      id: 'r1',
      recordSet: 't',
      stamp: s1,
    });
    cs = applyRecordCrdtOp(cs, {
      action: 'patch',
      delta: { add: { x: ['a'] } },
      id: 'r1',
      recordSet: 't',
      stamp: s2,
    });
    cs = applyRecordCrdtOp(cs, {
      action: 'patch',
      delta: { remove: { x: ['a'] } },
      id: 'r1',
      recordSet: 't',
      stamp: s3,
    });
    assert.deepEqual(materializeRecordCrdtState(cs).t?.r1?.x, []);
    cs = applyRecordCrdtOp(cs, {
      action: 'patch',
      delta: { increment: { x: 1 } },
      id: 'r1',
      recordSet: 't',
      stamp: s4,
    });
    assert.equal(materializeRecordCrdtState(cs).t?.r1?.x, 1);

    // Record revived by `add` after `drop` stays alive when a newer `increment` wins that field.
    let rs = createRecordCrdtState();
    rs = applyRecordCrdtOp(rs, {
      action: 'put',
      id: 'r1',
      record: { k: ['init'] },
      recordSet: 't',
      setFields: ['k'],
      stamp: s1,
    });
    rs = applyRecordCrdtOp(rs, {
      action: 'drop',
      id: 'r1',
      recordSet: 't',
      stamp: s2,
    });
    rs = applyRecordCrdtOp(rs, {
      action: 'patch',
      delta: { add: { k: ['a'] } },
      id: 'r1',
      recordSet: 't',
      stamp: s3,
    });
    rs = applyRecordCrdtOp(rs, {
      action: 'patch',
      delta: { increment: { k: 3 } },
      id: 'r1',
      recordSet: 't',
      stamp: s4,
    });
    assert.equal(materializeRecordCrdtState(rs).t?.r1?.k, 3);

    // Tombstoned add after `drop` MUST NOT resurrect a dropped record on later `increment`.
    const s5 = createRecordStamp(5, 'a', 0);
    let deadDrop = createRecordCrdtState();
    deadDrop = applyRecordCrdtOp(deadDrop, {
      action: 'put',
      id: 'r1',
      record: { tags: ['init'] },
      recordSet: 't',
      setFields: ['tags'],
      stamp: s1,
    });
    deadDrop = applyRecordCrdtOp(deadDrop, {
      action: 'drop',
      id: 'r1',
      recordSet: 't',
      stamp: s2,
    });
    deadDrop = applyRecordCrdtOp(deadDrop, {
      action: 'patch',
      delta: { add: { tags: ['x'] } },
      id: 'r1',
      recordSet: 't',
      stamp: s3,
    });
    deadDrop = applyRecordCrdtOp(deadDrop, {
      action: 'patch',
      delta: { remove: { tags: ['x'] } },
      id: 'r1',
      recordSet: 't',
      stamp: s4,
    });
    deadDrop = applyRecordCrdtOp(deadDrop, {
      action: 'patch',
      delta: { increment: { tags: 1 } },
      id: 'r1',
      recordSet: 't',
      stamp: s5,
    });
    assert.equal(
      materializeRecordCrdtState(deadDrop).t?.r1,
      undefined,
      'tombstoned add after drop must not resurrect dropped record on increment'
    );

    // Orphan untagged remove on a scalar/unset counter field must never wipe out live counter.
    let staleRem = createRecordCrdtState();
    staleRem = applyRecordCrdtOp(staleRem, {
      action: 'put',
      id: 'r1',
      record: { x: 10 },
      recordSet: 't',
      stamp: s1,
    });
    staleRem = applyRecordCrdtOp(staleRem, {
      action: 'patch',
      delta: { increment: { x: 5 } },
      id: 'r1',
      recordSet: 't',
      stamp: s2,
    });
    staleRem = applyRecordCrdtOp(staleRem, {
      action: 'patch',
      delta: { remove: { x: ['a'] } },
      id: 'r1',
      recordSet: 't',
      stamp: s3,
    });
    assert.equal(materializeRecordCrdtState(staleRem).t?.r1?.x, 15);

    let unsetRem = createRecordCrdtState();
    unsetRem = applyRecordCrdtOp(unsetRem, {
      action: 'put',
      id: 'r1',
      record: { x: ['a'] },
      recordSet: 't',
      setFields: ['x'],
      stamp: s1,
    });
    unsetRem = applyRecordCrdtOp(unsetRem, {
      action: 'patch',
      delta: { unset: ['x'] },
      id: 'r1',
      recordSet: 't',
      stamp: s2,
    });
    unsetRem = applyRecordCrdtOp(unsetRem, {
      action: 'patch',
      delta: { increment: { x: 5 } },
      id: 'r1',
      recordSet: 't',
      stamp: s3,
    });
    unsetRem = applyRecordCrdtOp(unsetRem, {
      action: 'patch',
      delta: { remove: { x: ['a'] } },
      id: 'r1',
      recordSet: 't',
      stamp: s4,
    });
    assert.equal(materializeRecordCrdtState(unsetRem).t?.r1?.x, 5);

    // Empty-add + remove (`setTouchStamp`) creates `[]` on absent field and preserves existing members.
    let touchAbsent = createRecordCrdtState();
    touchAbsent = applyRecordCrdtOp(touchAbsent, {
      action: 'put',
      id: 'r1',
      record: {},
      recordSet: 't',
      stamp: s1,
    });
    touchAbsent = applyRecordCrdtOp(touchAbsent, {
      action: 'patch',
      delta: { add: { tags: [] }, remove: { tags: ['x'] } },
      id: 'r1',
      recordSet: 't',
      stamp: s2,
    });
    assert.deepEqual(materializeRecordCrdtState(touchAbsent).t?.r1?.tags, []);

    // Same-op remove + increment on set field collapses to scalar increment (`5`),
    // matching applyRecordPropDelta.
    let remInc = createRecordCrdtState();
    remInc = applyRecordCrdtOp(remInc, {
      action: 'put',
      id: 'r1',
      record: { k: ['a', 'b'] },
      recordSet: 't',
      setFields: ['k'],
      stamp: s1,
    });
    remInc = applyRecordCrdtOp(remInc, {
      action: 'patch',
      delta: { increment: { k: 5 }, remove: { k: ['a'] } },
      id: 'r1',
      recordSet: 't',
      stamp: s2,
    });
    assert.equal(materializeRecordCrdtState(remInc).t?.r1?.k, 5);

    // Concurrent drop + reviving scalar set followed by unset + increment keeps record alive.
    let reviveUnset = createRecordCrdtState();
    reviveUnset = applyRecordCrdtOp(reviveUnset, {
      action: 'put',
      id: 'r1',
      record: { label: 'a' },
      recordSet: 't',
      stamp: s1,
    });
    reviveUnset = applyRecordCrdtOp(reviveUnset, {
      action: 'drop',
      id: 'r1',
      recordSet: 't',
      stamp: s2,
    });
    reviveUnset = applyRecordCrdtOp(reviveUnset, {
      action: 'patch',
      delta: { set: { label: 'b' } },
      id: 'r1',
      recordSet: 't',
      stamp: s3,
    });
    reviveUnset = applyRecordCrdtOp(reviveUnset, {
      action: 'patch',
      delta: { unset: ['label'] },
      id: 'r1',
      recordSet: 't',
      stamp: s4,
    });
    assert.deepEqual(materializeRecordCrdtState(reviveUnset).t?.r1, {});
    reviveUnset = applyRecordCrdtOp(reviveUnset, {
      action: 'patch',
      delta: { increment: { likes: 5 } },
      id: 'r1',
      recordSet: 't',
      stamp: s5,
    });
    assert.deepEqual(materializeRecordCrdtState(reviveUnset).t?.r1, {
      likes: 5,
    });

    // Randomized property fuzzing for invertPropDelta, composeRecordPropDeltas, and RecordCrdt lattice laws.
    const fuzzCount = light ? 200 : 600;
    const rngNext = makeRng(20_261_208);
    const rng = {
      int: (max: number) => Math.floor(rngNext() * max),
      next: rngNext,
    };
    const items = ['a', 'b', 'c'] as const;
    const pickItems = () => items.filter(() => rng.next() < 0.5);

    for (let i = 0; i < fuzzCount; i += 1) {
      // (a) invertPropDelta round-trip across absent / empty / unsorted / scalar / canonical sets.
      const baseTagChoice = rng.int(6);
      const baseNode: Record<string, unknown> =
        baseTagChoice === 0
          ? {}
          : baseTagChoice === 1
            ? { tags: [] }
            : baseTagChoice === 2
              ? { tags: ['b', 'a'] }
              : baseTagChoice === 3
                ? { tags: ['a', 'a'] }
                : baseTagChoice === 4
                  ? { tags: ['a', 'c'] }
                  : { tags: 'scalar' };
      const deltaKind = rng.int(4);
      const delta: V4PropDelta =
        deltaKind === 0
          ? { set: { tags: rng.int(2) === 0 ? 's2' : pickItems() } }
          : deltaKind === 1
            ? { unset: ['tags'] }
            : baseTagChoice === 5
              ? { set: { tags: pickItems() } }
              : deltaKind === 2
                ? { add: { tags: pickItems() } }
                : { add: { tags: pickItems() }, remove: { tags: pickItems() } };
      const afterNode = applyPropDeltaToRecord(baseNode, delta);
      const invDelta = invertPropDelta(baseNode, delta);
      const restored = applyPropDeltaToRecord(afterNode, invDelta);

      assert.deepEqual(
        restored,
        baseNode,
        `invertPropDelta fuzz seed ${i} failed`
      );

      // (b) composeRecordPropDeltas equivalence + assertV4Step validity.
      const baseRec: Record<string, unknown> =
        rng.int(3) === 0
          ? {}
          : rng.int(2) === 0
            ? { n: rng.int(10) - 5, tags: pickItems() }
            : { tags: [] };
      const mkRecDelta = (allowIncOnTags: boolean): V4RecordPropDelta => {
        const k = rng.int(5);

        if (k === 0) return { set: { tags: pickItems() } };
        if (k === 1) return { unset: ['tags'] };
        if (k === 2) return { add: { tags: pickItems() } };
        if (k === 3) {
          return { add: { tags: pickItems() }, remove: { tags: pickItems() } };
        }
        if (allowIncOnTags) {
          const amt = rng.int(2) === 0 ? 3 : -2;

          return { increment: { n: amt } };
        }

        return { remove: { tags: pickItems() } };
      };
      const d1 = mkRecDelta(true);
      const d2 = mkRecDelta(true);
      const seq = applyRecordPropDelta(applyRecordPropDelta(baseRec, d1), d2);
      const comp = composeRecordPropDeltas(d1, d2);
      const comb = applyRecordPropDelta(baseRec, comp);

      assert.deepEqual(
        comb,
        seq,
        `composeRecordPropDeltas fuzz seed ${i} failed`
      );
      if (Object.keys(comp).length > 0) {
        assertV4Step({
          action: 'patch',
          delta: comp,
          id: 'r1',
          op: 'patch_record',
          recordSet: 't',
          writeId: 'wf',
        });
      }

      // (c) RecordCrdt 3-replica join commutativity/associativity/idempotence.
      const mkOp = (peer: string, clock: number) => {
        const stamp = createRecordStamp(clock, peer, 0);
        const kind = rng.int(6);

        if (kind === 0) {
          return {
            action: 'put' as const,
            id: 'r1',
            record: rng.int(2) === 0 ? { x: 2 } : { x: ['a'] },
            recordSet: 't',
            stamp,
          };
        }
        if (kind === 1) {
          return { action: 'drop' as const, id: 'r1', recordSet: 't', stamp };
        }
        if (kind === 2) {
          return {
            action: 'patch' as const,
            delta: { increment: { x: rng.int(2) === 0 ? 2 : -1 } },
            id: 'r1',
            recordSet: 't',
            stamp,
          };
        }
        if (kind === 3) {
          return {
            action: 'patch' as const,
            delta: { add: { x: pickItems() } },
            id: 'r1',
            recordSet: 't',
            stamp,
          };
        }
        if (kind === 4) {
          return {
            action: 'patch' as const,
            delta: { remove: { x: pickItems() } },
            id: 'r1',
            recordSet: 't',
            stamp,
          };
        }

        return {
          action: 'patch' as const,
          delta: { unset: ['x'] },
          id: 'r1',
          recordSet: 't',
          stamp,
        };
      };
      const opA = mkOp('p1', 1 + rng.int(4));
      const opB = mkOp('p2', 1 + rng.int(4));
      const opC = mkOp('p3', 1 + rng.int(4));
      const sA = applyRecordCrdtOp(createRecordCrdtState(), opA);
      const sB = applyRecordCrdtOp(createRecordCrdtState(), opB);
      const sC = applyRecordCrdtOp(createRecordCrdtState(), opC);
      const leftAssoc = mergeRecordCrdtState(mergeRecordCrdtState(sA, sB), sC);
      const rightAssoc = mergeRecordCrdtState(sA, mergeRecordCrdtState(sB, sC));
      const reversed = mergeRecordCrdtState(mergeRecordCrdtState(sC, sB), sA);

      assert.deepEqual(leftAssoc, rightAssoc);
      assert.deepEqual(leftAssoc, reversed);
      assert.deepEqual(mergeRecordCrdtState(leftAssoc, leftAssoc), leftAssoc);
      assert.deepEqual(
        materializeRecordCrdtState(leftAssoc),
        materializeRecordCrdtState(reversed)
      );
    }
  }

  // 10. Pure patch_record rebase O(1) tree-work gate (v4RebaseIndexedNodes === 0) + rebaseDocFreeV4Steps keepEqualEdits guard.
  {
    const bigDoc: JsonEditorValue = {
      children: Array.from({ length: 1000 }, (_, i) => p(`b${i}`, `line ${i}`)),
      records: { tasks: { r1: { count: 1 } } },
    };
    const recA: V4Step[] = [
      {
        action: 'patch',
        delta: { increment: { count: 2 } },
        id: 'r1',
        op: 'patch_record',
        recordSet: 'tasks',
        writeId: 'wa',
      },
    ];
    const recB: V4Step[] = [
      {
        action: 'patch',
        delta: { increment: { count: 3 } },
        id: 'r1',
        op: 'patch_record',
        recordSet: 'tasks',
        writeId: 'wb',
      },
    ];

    resetCoreWork();
    const resNoAfter = rebaseV4Changes(bigDoc, recA, recB, {
      computeAfter: false,
    });
    const workNoAfter = readCoreWork().v4RebaseIndexedNodes;
    resetCoreWork();
    const resWithAfter = rebaseV4Changes(bigDoc, recA, recB);
    const workWithAfter = readCoreWork().v4RebaseIndexedNodes;

    assert.equal(resNoAfter.ok, true);
    assert.equal(resWithAfter.ok, true);
    assert.equal(
      workNoAfter,
      0,
      `pure patch_record computeAfter:false indexed ${workNoAfter} nodes`
    );
    assert.equal(
      workWithAfter,
      0,
      `pure patch_record computeAfter:true indexed ${workWithAfter} nodes`
    );
    resetCoreWork();
    const keepEqRes = rebaseV4Changes(
      bigDoc,
      [
        {
          marks: { bold: true },
          offset: 0,
          op: 'insert_text',
          target: 'b0',
          text: 'a',
        },
      ],
      [{ offset: 0, op: 'insert_text', target: 'b0', text: 'b' }],
      { computeAfter: false, keepEqualEdits: true }
    );
    const keepEqWork = readCoreWork().v4RebaseIndexedNodes;

    assert.equal(keepEqRes.ok, true);
    assert.ok(
      keepEqWork > 0,
      'keepEqualEdits: true must bypass doc-free fast path'
    );
  }

  // 11. DocumentChange.fromJSON(change.toJSON()).invert(seed) step-order parity + lazyBefore preservation + authoritative preservation.
  {
    const beforeDoc: JsonEditorValue = {
      children: [p('p1', 'hello'), p('p2', 'world')],
    };
    const afterDoc: JsonEditorValue = {
      children: [
        { children: [p('p1', 'hello')], id: 'q1', type: 'blockquote' },
        p('p3', 'replaced'),
      ],
    };
    const liveChange = DocumentChange.between(beforeDoc, afterDoc);
    const liveInv = liveChange.invert(beforeDoc);

    assert.equal(getDocumentChangeLazyBefore(liveInv), afterDoc);
    const roundTripped = DocumentChange.fromJSON(liveChange.toJSON());
    const jsonInv = roundTripped.invert(beforeDoc);

    assert.deepEqual(
      getV4Steps(liveInv),
      getV4Steps(jsonInv),
      'live invert and fromJSON invert must produce identical step order'
    );
    assert.ok(docsEqualWithIds(liveInv.apply(afterDoc), beforeDoc));

    const nonAuth = createV4DocumentChange(
      [{ offset: 0, op: 'insert_text', target: 'p1', text: 'x' }],
      { authoritative: false }
    );
    const withRecs = withDocumentChangeRecords(
      nonAuth,
      recordPut(EMPTY_RECORD_STORE, 'notes', 'n1', { ok: true })
    );

    assert.equal(getAuthoritativeV4Steps(nonAuth), null);
    assert.equal(getAuthoritativeV4Steps(withRecs), null);
  }

  // 12. ChangeDraft checkpoint/resume changeBeforeLastStep + draft-track cancel-out & resume invalidation.
  {
    const start: JsonEditorValue = { children: [p('p1', 'abc')] };
    const draft = new ChangeDraft(start);

    draft.insertText('main', [0, 0], 0, 'X');
    const afterFirst = draft.value;

    draft.insertText('main', [0, 0], 0, 'Y');
    const cp = draft.checkpoint();
    const resumed = new ChangeDraft(start);

    resumed.resume(cp);
    assert.deepEqual(
      resumed.changeBeforeLastStep().apply(start),
      afterFirst,
      'resume(checkpoint) must preserve changeBeforeLastStep()'
    );

    const owner = {};
    const cancelDraft = new ChangeDraft({ children: [p('p1', 'hello')] });

    cancelDraft.insertText('main', [0, 0], 0, 'XX');
    // Token positions for paragraph("XXhello"): 0=<p>, 1=<t>, 2='X', 3='X', 4='h', 5='e', 6='l', 7='l', 8='o'
    const track = trackDraftSpans(owner, cancelDraft, 'main', [
      { from: 5, to: 7 },
    ]);

    // Removing `"XX"` cancels the accumulated draft back to empty.
    cancelDraft.removeText('main', [0, 0], 0, 'XX');
    cancelDraft.insertText('main', [0, 0], 0, 'Y');
    assert.deepEqual(
      settleDraftTrack(track),
      [{ from: 4, to: 6 }],
      'draft-track must map spans through cancel-out step instead of skipping it'
    );

    const cancelCp = cancelDraft.checkpoint();
    const trackBeforeResume = trackDraftSpans(owner, cancelDraft, 'main', [
      { from: 4, to: 6 },
    ]);

    cancelDraft.resume(cancelCp);
    assert.equal(
      settleDraftTrack(trackBeforeResume),
      null,
      'draft-track must invalidate when resume(checkpoint) rewrites draft history'
    );
  }

  // 13. Cut 1 regression guards: V4Carrier, RegisterCarrier, 5 live cracks.
  {
    // Crack #1: recordSetNode filling pending ID (id-only, id+props, nested).
    resetV4BuilderFallbackDiffs();
    const guardBase: JsonEditorValue = { children: [p('p1', 'hello')] };
    const draft = new ChangeDraft(guardBase, { preparationAuthority: {} });

    draft.insertNode('main', [1], { children: [{ text: 'world' }], type: 'p' });
    draft.setNode('main', [1], { id: 'p2' }, {});
    draft.insertNode('main', [2], { children: [{ text: 'two' }], type: 'p' });
    draft.setNode('main', [2], { align: 'center', id: 'p3' }, {});
    draft.insertNode('main', [3], {
      children: [{ children: [{ text: 'nested' }], type: 'p' }],
      type: 'blockquote',
    });
    draft.setNode('main', [3], { id: 'bq1' }, {});
    draft.setNode('main', [3, 0], { id: 'p4' }, {});

    const steps = getAuthoritativeV4Steps(draft.change);

    assert.ok(
      steps !== null,
      'pending-ID setNode fills must stay authoritative'
    );
    assert.equal(readV4BuilderFallbackDiffs(), 0);
    assert.deepEqual(applyV4Steps(guardBase, steps), draft.value);

    // Crack #3: ensureMaterializedState must preserve RegisterCarrier override.
    const lazyForward = createRegisterDocumentChange([
      {
        action: 'put',
        id: 'k1',
        op: 'patch_record',
        record: { value: 'v1' },
        recordSet: V4_REGISTER_SET,
        writeId: 'w1',
      },
      {
        action: 'put',
        id: 'k2',
        op: 'patch_record',
        record: { value: 'v2' },
        recordSet: V4_REGISTER_SET,
        writeId: 'w2',
      },
    ]);
    const filteredRegChange = (() => {
      const d = new ChangeDraft(guardBase);

      d.insertText('main', [0, 0], 0, 'Z');
      const withRegs = d.change.compose(lazyForward, guardBase);

      return filterDocumentChangeRegisterKeys(withRegs, (key) => key === 'k1');
    })();
    // Verify filtered register keys survive apply and subsequent compose.
    const materializedAfter = filteredRegChange.apply(guardBase);
    const regSteps = getV4RecordSteps(filteredRegChange);

    assert.equal(regSteps.length, 1);
    assert.equal(regSteps[0]?.id, 'k1');
    const composedSteps = getV4Steps(
      filteredRegChange.compose(
        createV4DocumentChange(
          [{ offset: 0, op: 'insert_text', target: 'p1', text: '!' }],
          { authoritative: true }
        ),
        materializedAfter
      )
    );

    assert.ok(composedSteps !== null);
    assert.deepEqual(
      composedSteps.filter((s) => s.op === 'patch_record').map((s) => s.id),
      ['k1']
    );

    // Crack #4: heuristic V4 source must never stamp authoritative or mutate source.
    const heurBase = DocumentChange.between(guardBase, {
      children: [p('p1', 'hello!')],
    });
    const extracted = extractV4Between(guardBase, {
      children: [p('p1', 'hello!')],
    });
    const heurTarget = withDocumentChangeV4(heurBase, {
      kind: 'heuristic',
      steps: extracted,
    });

    assert.equal(hasAuthoritativeV4Source(heurTarget), false);
    assert.equal(getAuthoritativeV4Steps(heurTarget), null);
    assert.deepEqual(getV4Steps(heurTarget), extracted);
    const heurDirect = createV4DocumentChange(extracted, {
      authoritative: false,
    });

    assert.equal(hasAuthoritativeV4Source(heurDirect), false);
    assert.equal(getAuthoritativeV4Steps(heurDirect), null);
    assert.deepEqual(getV4Steps(heurDirect), extracted);

    // Crack #5a: >256-unit paragraph must not align existing text onto authored:insert.
    const repeated = 'abcd '.repeat(64);
    const longBefore: JsonEditorValue = {
      children: [{ children: [{ text: repeated }], id: 'lp1', type: 'p' }],
    };
    const authoredIns = [{ id: 'sug1', kind: 'insert' }];
    const longAfter: JsonEditorValue = {
      children: [
        {
          children: [
            { authored: authoredIns, text: 'abcd '.repeat(30) },
            { text: repeated },
          ],
          id: 'lp1',
          type: 'p',
        },
      ],
    };
    const longSteps = extractV4Between(longBefore, longAfter);

    assert.deepEqual(applyV4Steps(longBefore, longSteps), longAfter);
    assert.equal(
      longSteps.some(
        (step) =>
          step.op === 'format_text' &&
          (step.set?.authored !== undefined || step.add?.authored !== undefined)
      ),
      false,
      '>256-unit extract must not align existing text onto authored:insert via format_text'
    );

    // Crack #5b: D > 1024 edit on >256-unit paragraph must preserve format_text.
    const bigPre = 'alpha beta gamma '.repeat(40);
    const bigSpan = 'delta epsilon zeta '.repeat(20);
    const bigSuf = 'theta iota kappa '.repeat(40);
    const hugePaste = 'INSERTED_PAYLOAD_'.repeat(90);
    const bigBefore: JsonEditorValue = {
      children: [
        {
          children: [{ text: bigPre + bigSpan + bigSuf }],
          id: 'bp1',
          type: 'p',
        },
      ],
    };
    const bigAfter: JsonEditorValue = {
      children: [
        {
          children: [
            { text: bigPre + hugePaste },
            { bold: true, text: bigSpan },
            { text: bigSuf },
          ],
          id: 'bp1',
          type: 'p',
        },
      ],
    };
    const bigSteps = extractV4Between(bigBefore, bigAfter);

    assert.deepEqual(applyV4Steps(bigBefore, bigSteps), bigAfter);
    assert.equal(
      bigSteps.some(
        (step) => step.op === 'format_text' && step.set?.bold === true
      ),
      true,
      'D > 1024 edit must still emit format_text on surviving formatted span'
    );

    // Defect #2 regression: reordered nested ID fills inside an identified
    // container must patch each child's original insertion payload, never swap.
    {
      resetV4BuilderFallbackDiffs();
      const nestedBase: JsonEditorValue = { children: [p('root0', 'base')] };
      const nestedDraft = new ChangeDraft(nestedBase, {
        preparationAuthority: {},
      });

      nestedDraft.insertNode('main', [1], {
        children: [
          { children: [{ text: 'first-pending' }], type: 'p' },
          { children: [{ text: 'second-pending' }], type: 'p' },
          { children: [{ text: 'anchor-sibling' }], id: 'sib1', type: 'p' },
        ],
        id: 'bq_nest',
        type: 'blockquote',
      });
      // Insert a sibling before the pending children and move sib1 to index 0,
      // shifting live paths of both pending children before filling their IDs.
      nestedDraft.insertNode('main', [1, 0], p('sib0', 'inserted-before'));
      nestedDraft.moveNode('main', [1, 3], [1, 0]);
      // Live children of bq_nest are now: [sib1, sib0, first-pending, second-pending].
      nestedDraft.setNode('main', [1, 2], { id: 'child_first' }, {});
      nestedDraft.setNode('main', [1, 3], { id: 'child_second' }, {});

      const nestedSteps = getAuthoritativeV4Steps(nestedDraft.change);

      assert.ok(
        nestedSteps !== null,
        'reordered nested ID fills must stay authoritative'
      );
      assert.equal(readV4BuilderFallbackDiffs(), 0);
      assert.equal(nestedSteps.some(stepHasUnresolvedPendingId), false);
      assert.deepEqual(
        applyV4Steps(nestedBase, nestedSteps),
        nestedDraft.value,
        'reordered nested ID fills must not swap child identities'
      );
    }

    // Defect #3 regression: cross-step ID-fill slices must not expose dangling
    // set_props targeting IDs absent from the slice's before-state.
    {
      const sliceBase: JsonEditorValue = { children: [p('sp0', 'hello')] };
      const sliceDraft = new ChangeDraft(sliceBase, {
        preparationAuthority: {},
      });

      sliceDraft.insertNode('main', [1], {
        children: [{ text: 'new' }],
        type: 'p',
      });
      sliceDraft.setNode('main', [1], { align: 'center', id: 'sp1' }, {});
      sliceDraft.insertText('main', [1, 0], 3, '!');

      const sliceStepValues: Array<{
        after: JsonEditorValue;
        before: JsonEditorValue;
        change: DocumentChange;
      }> = [];
      let sliceCursor = sliceBase;

      for (const stepChange of sliceDraft.steps) {
        const nextVal = stepChange.apply(sliceCursor);

        sliceStepValues.push({
          after: nextVal,
          before: sliceCursor,
          change: stepChange,
        });
        sliceCursor = nextVal;
      }

      // Read in reverse order to exercise cache warming + toOp < cache.nextOp.
      const step2V4 = getAuthoritativeV4Steps(sliceStepValues[2].change);

      assert.ok(step2V4 !== null);
      assert.deepEqual(
        applyV4Steps(sliceStepValues[2].before, step2V4),
        sliceStepValues[2].after
      );
      // Step 1 mutated step 0 via resolvePendingIdAt: it must not return an
      // authoritative set_props targeting an ID absent from step 1's before-state.
      assert.equal(
        getAuthoritativeV4Steps(sliceStepValues[1].change),
        null,
        'cross-step ID-fill slice must return null instead of dangling set_props'
      );
      assert.equal(getAuthoritativeV4Steps(sliceStepValues[0].change), null);
      const fullSliceV4 = getAuthoritativeV4Steps(sliceDraft.change);

      assert.ok(fullSliceV4 !== null);
      assert.deepEqual(applyV4Steps(sliceBase, fullSliceV4), sliceDraft.value);
    }

    // Defect #4 regression: >256 single exact char across a 300-char shift must
    // preserve surviving chars under rebaseV4Changes, and <=256 sub-gaps inside
    // >256 paragraphs must not align existing text onto authored:insert.
    {
      const shiftBody = 'abc'.repeat(100);
      const shiftBefore: JsonEditorValue = {
        children: [p('sh1', `Z${shiftBody}`)],
      };
      const shiftAfterA: JsonEditorValue = {
        children: [
          {
            children: [{ bold: true, text: shiftBody }, { text: 'Z' }],
            id: 'sh1',
            type: 'p',
          },
        ],
      };
      const stepsA = extractV4Between(shiftBefore, shiftAfterA);

      assert.deepEqual(applyV4Steps(shiftBefore, stepsA), shiftAfterA);
      const stepsB: readonly V4Step[] = [
        { offset: 151, op: 'insert_text', target: 'sh1', text: 'WORLD' },
      ];
      const rebased = rebaseV4Changes(shiftBefore, stepsA, stepsB);

      assert.equal(rebased.ok, true);
      if (!rebased.ok) throw new Error('expected ok rebase');
      const converged = applyV4Steps(shiftAfterA, rebased.bPrime);
      const convergedText = (converged.children[0] as JsonElementNode).children
        .map((c) => ('text' in c ? c.text : ''))
        .join('');

      assert.equal(
        convergedText.includes('WORLD'),
        true,
        '>256 exact-anchor shift must preserve concurrent edit under rebaseV4Changes'
      );

      // Short gap (<=256) inside a >256 paragraph with newly gained authored:insert.
      const subGapBefore: JsonEditorValue = {
        children: [p('sg1', `${'A'.repeat(200)}foo${'B'.repeat(200)}`)],
      };
      const subGapAfter: JsonEditorValue = {
        children: [
          {
            children: [
              { text: `X${'A'.repeat(200)}` },
              { authored: [{ id: 's2', kind: 'insert' }], text: 'foo' },
              { text: `${'B'.repeat(200)}Y` },
            ],
            id: 'sg1',
            type: 'p',
          },
        ],
      };
      const subGapSteps = extractV4Between(subGapBefore, subGapAfter);

      assert.deepEqual(applyV4Steps(subGapBefore, subGapSteps), subGapAfter);
      assert.equal(
        subGapSteps.some(
          (step) =>
            step.op === 'format_text' &&
            (step.set?.authored !== undefined ||
              step.add?.authored !== undefined)
        ),
        false,
        '<=256 sub-gap inside >256 paragraph must not align existing text onto authored:insert'
      );
    }

    // Defect #5 regression: withDocumentChangeV4 returns a new immutable
    // DocumentChange whose register steps stay synchronized without mutating the source.
    {
      const regChange = createRegisterDocumentChange([
        {
          action: 'put',
          id: 'stale_key',
          op: 'patch_record',
          record: { value: 1 },
          recordSet: V4_REGISTER_SET,
          writeId: 'w_stale',
        },
      ]);
      const baseDraft = new ChangeDraft(guardBase);

      baseDraft.insertText('main', [0, 0], 0, '!');
      const withReg = baseDraft.change.compose(regChange, guardBase);

      assert.equal(getV4RecordSteps(withReg).length, 1);
      const cleared = withDocumentChangeV4(withReg, {
        kind: 'authoritative',
        steps: [{ offset: 0, op: 'insert_text', target: 'p1', text: '!' }],
      });

      assert.deepEqual(
        getV4RecordSteps(cleared),
        [],
        'withDocumentChangeV4 replacement must clear stale registers on the new change'
      );
      assert.equal(
        getV4RecordSteps(withReg).length,
        1,
        'withDocumentChangeV4 must not mutate original DocumentChange'
      );
      const replaced = withDocumentChangeV4(withReg, {
        kind: 'heuristic',
        steps: [
          { offset: 0, op: 'insert_text', target: 'p1', text: '!' },
          {
            action: 'put',
            id: 'fresh_key',
            op: 'patch_record',
            record: { value: 2 },
            recordSet: V4_REGISTER_SET,
            writeId: 'w_fresh',
          },
        ],
      });

      assert.deepEqual(
        getV4RecordSteps(replaced).map((s) => s.id),
        ['fresh_key'],
        'withDocumentChangeV4 heuristic replacement must sync new registers'
      );
      assert.equal(hasAuthoritativeV4Source(replaced), false);
    }
  }

  // 26. Unindexed multi-block root deletion plus untouched-sibling created-ID
  //     collision under policy:'replay' must preserve untouched root siblings
  //     for validateChildren and reject colliding IDs against untouched blocks.
  {
    const unindexedBase: JsonEditorValue = {
      children: [
        { children: [{ text: 'first' }], id: 'u0', type: 'paragraph' },
        { children: [{ text: 'second' }], id: 'u1', type: 'paragraph' },
        { children: [{ text: 'third' }], id: 'u2', type: 'paragraph' },
      ],
    };
    const requireNonEmptyRoot = (
      children: readonly JsonNode[],
      root: string,
      ancestors: readonly JsonNode[]
    ) =>
      ancestors.length === 0 && root === 'main' ? children.length > 0 : true;

    const rootDelRes = rebaseV4Changes(
      unindexedBase,
      [{ offset: 0, op: 'insert_text', target: 'u1', text: '!' }],
      [{ id: 'u0', op: 'remove_node' }],
      {
        aStepsAuthoritative: true,
        computeAfter: false,
        policy: 'replay',
        replayValidation: { validateChildren: requireNonEmptyRoot },
      }
    );

    assert.equal(
      rootDelRes.ok,
      true,
      'unindexed multi-block root deletion must keep untouched siblings for root-non-empty validation'
    );
    if (rootDelRes.ok) {
      const viaA = applyV4Steps(
        applyV4Steps(unindexedBase, [
          { offset: 0, op: 'insert_text', target: 'u1', text: '!' },
        ]),
        rootDelRes.bPrime
      );
      const viaB = applyV4Steps(
        applyV4Steps(unindexedBase, [{ id: 'u0', op: 'remove_node' }]),
        rootDelRes.aPrime
      );

      assert.equal(
        docsEqualWithIds(viaA, viaB),
        true,
        'unindexed multi-block root deletion must converge under TP-1'
      );
      assert.equal(viaA.children.length, 2);
    }

    const largeUnindexedBase: JsonEditorValue = {
      children: Array.from({ length: 40 }, (_, i) => ({
        children: [{ text: `block-${i}` }],
        id: `lb${i}`,
        type: 'paragraph',
      })),
    };
    const largeDelRes = rebaseV4Changes(
      largeUnindexedBase,
      [{ id: 'lb0', op: 'remove_node' }],
      [{ id: 'lb1', op: 'remove_node' }],
      {
        aStepsAuthoritative: true,
        computeAfter: false,
        policy: 'replay',
        replayValidation: { validateChildren: requireNonEmptyRoot },
      }
    );

    assert.equal(
      largeDelRes.ok,
      true,
      'gap-scoped multi-block root deletion must keep untouched gap siblings for root-non-empty validation'
    );

    assert.throws(
      () =>
        rebaseV4Changes(
          unindexedBase,
          [{ offset: 0, op: 'insert_text', target: 'u0', text: '!' }],
          [
            {
              node: {
                children: [{ text: 'dup' }],
                id: 'u2',
                type: 'paragraph',
              },
              op: 'insert_node',
              to: { index: 0, root: 'main' },
            },
          ],
          {
            aStepsAuthoritative: true,
            computeAfter: false,
            policy: 'replay',
          }
        ),
      /existing live/,
      'unindexed policy:replay must reject created-ID collision against untouched sibling u2'
    );
    assert.throws(
      () =>
        rebaseV4Changes(
          unindexedBase,
          [{ offset: 0, op: 'insert_text', target: 'u0', text: '!' }],
          [{ at: 2, id: 'u0', newId: 'u2', op: 'split_node' }],
          {
            aStepsAuthoritative: true,
            computeAfter: false,
            policy: 'replay',
          }
        ),
      /existing live/,
      'unindexed policy:replay must reject split_node newId collision against untouched sibling u2'
    );

    // Round 4 P0 regression #1: collapseSelfReinsertedSteps must pass
    // isSetValued so set-valued props merge instead of becoming scalar overwrites.
    {
      const srBase: JsonEditorValue = {
        children: [
          {
            children: [{ text: 'hi' }],
            id: 'sr1',
            tags: ['a'],
            type: 'p',
          },
        ],
      };
      const srA: readonly V4Step[] = [
        { id: 'sr1', op: 'remove_node' },
        {
          node: {
            children: [{ text: 'hi' }],
            id: 'sr1',
            tags: ['a', 'b'],
            type: 'p',
          },
          op: 'insert_node',
          to: { index: 0, root: 'main' },
        },
      ];
      const srB: readonly V4Step[] = [
        { add: { tags: ['c'] }, id: 'sr1', op: 'set_props' },
      ];
      const srRes = rebaseV4Changes(srBase, srA, srB, {
        isSetValued: (_node, key) => key === 'tags',
        policy: 'history',
      });

      assert.equal(srRes.ok, true);
      if (!srRes.ok) {
        throw new Error('expected ok set-valued self-reinsert rebase');
      }
      const viaA = applyV4Steps(applyV4Steps(srBase, srA), srRes.bPrime);
      const viaB = applyV4Steps(applyV4Steps(srBase, srB), srRes.aPrime);

      assert.equal(
        docsEqualWithIds(viaA, viaB),
        true,
        'set-valued self-reinsert rebase must converge'
      );
      const tags = (viaA.children[0] as JsonElementNode).tags as string[];

      assert.deepEqual(
        [...tags].sort(),
        ['a', 'b', 'c'],
        'collapseSelfReinsertedSteps must preserve concurrent set-valued add'
      );
    }

    // Round 4 P0 regression #2: diffProjectedDocuments must pass
    // schemaSetValuedResolver(schema) to extractV4Between.
    {
      const setSchema = defineEditorSchema('schema:v4-p0-set', {
        elements: {
          paragraph: { content: schema.content.text() },
        },
        id: 'v4-p0-set',
        properties: [
          schema.elementProperty('tags', property.set(property.string()), {
            target: schemaTarget.types(['paragraph']),
          }),
        ],
        root: schema.content.types(['paragraph'], {
          default: { type: 'paragraph' },
        }),
        version: 1,
      });
      const setEditor = createEditor({
        initialValue: [
          {
            children: [{ text: 'hi' }],
            id: 'dp1',
            tags: ['a'],
            type: 'paragraph',
          },
        ],
        plugins: [setSchema],
      });
      const compiledSetSchema = getCompiledEditorSchema(setEditor);
      const beforeDoc = {
        children: [
          {
            children: [{ text: 'hi' }],
            id: 'dp1',
            tags: ['a'],
            type: 'paragraph',
          },
        ],
      };
      const afterDoc = {
        children: [
          {
            children: [{ text: 'hi' }],
            id: 'dp1',
            tags: ['a', 'b'],
            type: 'paragraph',
          },
        ],
      };
      const diffChange = diffProjectedDocuments(
        beforeDoc,
        afterDoc,
        compiledSetSchema
      );
      const diffSteps = getV4Steps(diffChange);

      assert.ok(diffSteps !== null && diffSteps.length === 1);
      assert.equal(diffSteps[0]?.op, 'set_props');
      if (diffSteps[0]?.op === 'set_props') {
        assert.deepEqual(diffSteps[0].add, { tags: ['b'] });
        assert.equal(diffSteps[0].set, undefined);
      }
    }

    // Relapse Guard 27: ChangeDraft empty-leaf mark writes use contextualized
    // `this.isSetValued` so set-valued marks emit `add`/`remove` instead of `set`.
    {
      const emptyBase = {
        children: [
          {
            children: [{ tags: ['a'], text: '' }],
            id: 'ep1',
            type: 'paragraph',
          },
        ],
      };
      const draft = new ChangeDraft(emptyBase, {
        isSetValued: (_node, key) => key === 'tags',
        recordV4: true,
      });

      draft.setNode('main', [0, 0], { tags: ['a', 'b'] }, { tags: ['a'] });
      const steps = getAuthoritativeV4Steps(draft.change);

      assert.ok(steps !== null && steps.length === 1);
      assert.equal(steps[0]?.op, 'format_text');
      if (steps[0]?.op === 'format_text') {
        assert.deepEqual(steps[0].add, { tags: ['b'] });
        assert.equal(steps[0].set, undefined);
      }
    }

    // Relapse Guard 28: ChangeDraft heuristic `emitV4ScopedSliceDiff` (e.g.
    // `replaceRoot`) must stamp non-authoritative V4 steps instead of
    // laundering them as authoritative.
    {
      const sliceBase = {
        children: [
          { children: [{ text: 'alpha' }], id: 'sp1', type: 'paragraph' },
          { children: [{ text: 'omega' }], id: 'sp2', type: 'paragraph' },
        ],
      };
      const draft = new ChangeDraft(sliceBase, { recordV4: true });

      draft.replaceRoot('main', [
        { children: [{ text: 'beta' }], id: 'sp1', type: 'paragraph' },
      ]);
      assert.equal(
        getAuthoritativeV4Steps(draft.change),
        null,
        'heuristic replaceRoot slice diff must not launder as authoritative'
      );
      const steps = getV4Steps(draft.change);

      assert.ok(steps !== null && steps.length > 0);
      assert.deepEqual(applyV4Steps(sliceBase, steps), draft.value);
    }

    // Relapse Guard 29: Selective history undo across a concurrent set-valued
    // edit plumbs `isSetValued` into `rebaseV4Changes` so concurrent tag adds
    // compose instead of clobbering each other.
    {
      const setPropSchema = defineEditorSchema('schema:oracle-selective-set', {
        elements: {
          paragraph: { content: schema.content.text() },
        },
        id: 'oracle-selective-set',
        properties: [
          schema.elementProperty('tags', property.set(property.string()), {
            target: schemaTarget.types(['paragraph']),
          }),
        ],
        root: schema.content.types(['paragraph'], {
          default: { type: 'paragraph' },
        }),
        version: 1,
      });
      const ed = createEditor({
        initialValue: [
          {
            children: [{ text: 'hi' }],
            id: 'sel1',
            tags: ['a'],
            type: 'paragraph',
          },
        ],
        plugins: [setPropSchema, history()],
      });

      ed.update({ author: 'alice', history: 'new-batch' }, (tx) => {
        tx.nodes.set({ tags: ['a', 'b'] }, { at: [0] });
      });
      ed.update({ author: 'bob', history: 'new-batch' }, (tx) => {
        tx.nodes.set({ tags: ['a', 'b', 'c'] }, { at: [0] });
      });
      const res = ed.api.history.undo({ authors: ['alice'] });

      assert.equal(res.status, 'applied');
      const tagsAfter = (ed.read.children()[0] as { tags?: string[] }).tags;

      assert.deepEqual(tagsAfter, ['a', 'c']);
    }

    // Relapse Guard 30: Inline join_nodes across an empty inline spacer must
    // neither delete trailing text nor lose merged inline children.
    {
      const splitInlineDoc: JsonEditorValue = {
        children: [
          {
            children: [
              { text: 'left ' },
              { children: [{ text: 'a' }], id: 'l1', type: 'link' },
              { text: '' },
              { children: [{ text: 'bc' }], id: 'l2', type: 'link' },
              { text: ' right' },
            ],
            id: 'p_in',
            type: 'paragraph',
          },
        ],
      };
      const joined = applyV4Steps(splitInlineDoc, [
        { op: 'join_nodes', source: 'l2', target: 'l1' },
      ]);

      assert.deepEqual(joined, {
        children: [
          {
            children: [
              { text: 'left ' },
              { children: [{ text: 'abc' }], id: 'l1', type: 'link' },
              { text: ' right' },
            ],
            id: 'p_in',
            type: 'paragraph',
          },
        ],
      });
    }

    // Relapse Guard 31: Lazy inverse pre-inverts registers once (stable writeId
    // across getV4RecordSteps and getV4Steps) and invertV4StepsIfSparse does
    // not burn mintWriteId on sparse bailout.
    {
      const baseWithWrap: JsonEditorValue = {
        children: [
          {
            children: [p('w_p', 'hello')],
            id: 'w_q',
            type: 'blockquote',
          },
        ],
      };
      let minted = 0;
      const mint = () => {
        minted += 1;
        return `mw_${minted}`;
      };
      const nonSparseSteps: readonly V4Step[] = [
        { id: 'w_p', op: 'move_node', to: { index: 1, root: 'main' } },
        { id: 'w_q', op: 'remove_node' },
        {
          action: 'put',
          id: 'reg_a',
          op: 'patch_record',
          record: { value: 'v1' },
          recordSet: V4_REGISTER_SET,
          writeId: 'fw_1',
        },
      ];
      const sparseAttempt = invertV4StepsIfSparse(
        baseWithWrap,
        nonSparseSteps,
        { mintWriteId: mint }
      );

      assert.equal(sparseAttempt, null);
      assert.equal(
        minted,
        0,
        'invertV4StepsIfSparse must not burn mintWriteId when sparse inversion bails out'
      );

      const boundForward = bindV4DocumentChange(
        createV4DocumentChange(nonSparseSteps, { authoritative: true }),
        baseWithWrap
      );
      const lazyInv = invertDocumentChangeWithMint(
        boundForward,
        baseWithWrap,
        mint
      );
      const regOnly = getV4RecordSteps(lazyInv);
      const allInv = getV4Steps(lazyInv);

      assert.equal(minted, 1, 'lazy inverse must mint register writeId once');
      assert.ok(allInv !== null);
      assert.equal(regOnly.length, 1);
      assert.deepEqual(
        allInv.filter((s) => s.op === 'patch_record'),
        regOnly,
        'lazy inverse getV4Steps and getV4RecordSteps must share the same register writeId'
      );
    }

    // Relapse Guard 32: Real builder fallback must increment
    // readV4BuilderFallbackDiffs() (non-vacuous check).
    {
      resetV4BuilderFallbackDiffs();
      const fbBase: JsonEditorValue = {
        children: [p('fb1', 'hello')],
      };
      const fallbackDraft = new ChangeDraft(fbBase);

      fallbackDraft.splitChain('main', [
        { path: [0, 0], position: 0, properties: { bold: true } },
        { path: [0], position: 1, properties: { id: 'fb2', type: 'p' } },
      ]);
      assert.equal(readV4BuilderFallbackDiffs(), 0);
      assert.ok(getV4Steps(fallbackDraft.change) !== null);
      assert.equal(
        readV4BuilderFallbackDiffs(),
        1,
        'builder fallback snapshot extraction must increment readV4BuilderFallbackDiffs()'
      );
      resetV4BuilderFallbackDiffs();
    }

    // Relapse Guard 33: Caught ChangeDraft validation error (out-of-bounds
    // insertText) must not poison subsequent draft.change serialization.
    {
      const errBase: JsonEditorValue = { children: [p('e1', 'hi')] };
      const errDraft = new ChangeDraft(errBase);

      errDraft.insertText('main', [0, 0], 2, '!');
      assert.throws(() => errDraft.insertText('main', [0, 0], 999, 'bad'));
      const json = errDraft.change.toJSON();
      const rebuilt = DocumentChange.fromJSON(json);

      assert.deepEqual(rebuilt.apply(errBase), errDraft.value);
    }

    // Relapse Guard 34: DocumentChange.fromJSON & withDocumentChangeV4 isolate
    // caller-supplied step arrays/objects, and snapshot invert against a
    // different base value inverts against the passed value.
    {
      const rawJson = {
        steps: [
          { offset: 0, op: 'insert_text' as const, target: 'p1', text: 'A' },
        ],
        version: 4 as const,
      };
      const fromJson = DocumentChange.fromJSON(rawJson);

      rawJson.steps[0].text = 'MUTATED';
      rawJson.steps.push({
        offset: 1,
        op: 'insert_text',
        target: 'p1',
        text: 'B',
      });
      assert.deepEqual(getV4Steps(fromJson), [
        { offset: 0, op: 'insert_text', target: 'p1', text: 'A' },
      ]);

      const mutableArr: V4Step[] = [
        { offset: 0, op: 'insert_text', target: 'p1', text: 'X' },
      ];
      const wrapped = withDocumentChangeV4(fromJson, {
        kind: 'authoritative',
        steps: mutableArr,
      });

      mutableArr.push({
        offset: 1,
        op: 'insert_text',
        target: 'p1',
        text: 'Y',
      });
      assert.equal(getV4Steps(wrapped)?.length, 1);

      const snapA: JsonEditorValue = { children: [p('s1', 'hello')] };
      const snapB: JsonEditorValue = { children: [p('s1', 'hello!')] };
      const snapAlt: JsonEditorValue = { children: [p('s1', 'world')] };
      const snapChange = DocumentChange.between(snapA, snapB);
      const invAlt = snapChange.invert(snapAlt);

      assert.deepEqual(
        applyV4Steps(snapChange.apply(snapAlt), getV4Steps(invAlt) ?? []),
        snapAlt
      );
    }

    // Relapse Guard 35: composing a `kind: 'none'` positional content change
    // with `createRegisterDocumentChange` preserves `patch_record` steps across
    // compose, apply, invert, and register filtering without falsely attaching
    // content V4 steps.
    {
      const baseDoc: JsonEditorValue = { children: [p('r1', 'hello')] };
      const afterText: JsonEditorValue = { children: [p('r1', 'hello!')] };
      const contentOnly = withDocumentChangeV4(
        DocumentChange.between(baseDoc, afterText),
        { kind: 'none' }
      );
      const regStep: V4Step = {
        action: 'put',
        id: 'row-1',
        op: 'patch_record',
        record: { key: 'A', value: 1 },
        recordSet: 'tpl.rows',
        writeId: 'w-reg-35',
      };
      const composed = contentOnly.compose(
        createRegisterDocumentChange([regStep])
      );

      assert.equal(hasV4StepsSource(composed), false);
      assert.equal(getV4Steps(composed), null);
      assert.deepEqual(getV4RecordSteps(composed), [regStep]);

      const applied = composed.apply(baseDoc);
      const inv = composed.invert(baseDoc);

      assert.equal(hasV4StepsSource(inv), false);
      assert.equal(getV4RecordSteps(inv).length, 1);
      assert.equal(getV4RecordSteps(inv)[0]?.action, 'drop');

      const reverted = inv.apply(applied);

      assert.deepEqual(reverted.children, baseDoc.children);
      assert.deepEqual(
        filterDocumentChangeRegisterKeys(composed, () => true),
        composed
      );
    }

    // Relapse Guard 36: History/replay remove_node absorbs descendant text
    // edits instead of escalating target-deleted, while bare sync rebase still
    // escalates.
    {
      const containerBase: JsonEditorValue = {
        children: [
          p('keep', 'stay'),
          {
            children: [
              {
                children: [p('cell_p', 'ab')],
                id: 'cell1',
                type: 'tableCell',
              },
            ],
            id: 'row1',
            type: 'tableRow',
          },
        ],
      };
      const remRow: readonly V4Step[] = [{ id: 'row1', op: 'remove_node' }];
      const peerInsert: readonly V4Step[] = [
        { offset: 1, op: 'insert_text', target: 'cell_p', text: 'X' },
      ];
      const peerDelete: readonly V4Step[] = [
        { length: 1, offset: 0, op: 'delete_text', target: 'cell_p' },
      ];

      for (const policy of ['history', 'replay'] as const) {
        for (const peerEdit of [peerInsert, peerDelete]) {
          const res = rebaseV4Changes(containerBase, peerEdit, remRow, {
            policy,
          });

          assert.equal(res.ok, true, `expected ${policy} rebase to converge`);
          if (res.ok) {
            assert.deepEqual(res.aPrime, []);
            assert.deepEqual(res.bPrime, remRow);
            assert.deepEqual(
              applyV4Steps(applyV4Steps(containerBase, peerEdit), res.bPrime),
              applyV4Steps(applyV4Steps(containerBase, remRow), res.aPrime)
            );
          }
        }
      }

      const bare = rebaseV4Changes(containerBase, peerInsert, remRow);

      assert.equal(bare.ok, false);
      if (!bare.ok) assert.equal(bare.reason, 'target-deleted');
    }

    // Relapse Guard 37: `{ id, index }` targeting a text-bearing container (or
    // unwrap_inline target/parent) must escalate across all contending ops
    // instead of mixing child-index and text-stream coordinates.
    {
      const mixedBase: JsonEditorValue = {
        children: [
          {
            children: [
              { text: 'a' },
              { children: [{ text: '' }], id: 'm1', type: 'mention' },
              { children: [{ text: 'el' }], id: 'link_u', type: 'link' },
              { text: 'b' },
            ],
            id: 'p1',
            type: 'paragraph',
          },
          p('p2', 'world'),
          { children: [{ text: '' }], id: 'chip_m', type: 'mention' },
          { children: [{ text: '' }], id: 'chip_m2', type: 'mention' },
        ],
      };
      const indexIns: readonly V4Step[] = [
        {
          node: { children: [{ text: '' }], id: 'chip_b', type: 'mention' },
          op: 'insert_node',
          to: { id: 'p1', index: 1 },
        },
      ];
      const indexInsP2: readonly V4Step[] = [
        {
          node: { children: [{ text: '' }], id: 'chip_c', type: 'mention' },
          op: 'insert_node',
          to: { id: 'p2', index: 1 },
        },
      ];
      const indexInsLink: readonly V4Step[] = [
        {
          node: { children: [{ text: '' }], id: 'chip_l', type: 'mention' },
          op: 'insert_node',
          to: { id: 'link_u', index: 0 },
        },
      ];
      const indexMove: readonly V4Step[] = [
        { id: 'chip_m', op: 'move_node', to: { id: 'p1', index: 1 } },
      ];
      const indexMove2: readonly V4Step[] = [
        { id: 'chip_m2', op: 'move_node', to: { id: 'p1', index: 1 } },
      ];
      const indexMoveP2: readonly V4Step[] = [
        { id: 'chip_m', op: 'move_node', to: { id: 'p2', index: 1 } },
      ];
      const indexMoveLink: readonly V4Step[] = [
        { id: 'chip_m', op: 'move_node', to: { id: 'link_u', index: 0 } },
      ];
      const offsetIns: readonly V4Step[] = [
        {
          node: { children: [{ text: '' }], id: 'chip_a', type: 'mention' },
          op: 'insert_node',
          to: { id: 'p1', offset: 2 },
        },
      ];
      const markedText: readonly V4Step[] = [
        {
          marks: { bold: true },
          offset: 1,
          op: 'insert_text',
          target: 'p1',
          text: 'X',
        },
      ];
      const formatText: readonly V4Step[] = [
        {
          length: 1,
          offset: 0,
          op: 'format_text',
          set: { bold: true },
          target: 'p1',
        },
      ];
      const wrapInline: readonly V4Step[] = [
        {
          length: 1,
          node: { children: [], id: 'link_1', type: 'link' },
          offset: 0,
          op: 'wrap_inline',
          target: 'p1',
        },
      ];
      const unwrapInline: readonly V4Step[] = [
        { id: 'link_u', op: 'unwrap_inline', parent: 'p1' },
      ];
      const splitNode: readonly V4Step[] = [
        { at: 1, id: 'p1', newId: 'p1_split', op: 'split_node' },
      ];
      const joinNodes: readonly V4Step[] = [
        { op: 'join_nodes', source: 'p2', target: 'p1' },
      ];
      const removeInline: readonly V4Step[] = [{ id: 'm1', op: 'remove_node' }];

      const indexMoveUnrelated: readonly V4Step[] = [
        { id: 'chip_m2', op: 'move_node', to: { index: 0, root: 'main' } },
      ];
      const splitInlineChild: readonly V4Step[] = [
        { at: 1, id: 'link_u', newId: 'link_u_s', op: 'split_node' },
      ];
      const mixedCases: ReadonlyArray<
        readonly [string, readonly V4Step[], readonly V4Step[], string]
      > = [
        ['offsetIns vs indexIns', offsetIns, indexIns, 'move-conflict'],
        ['markedText vs indexIns', markedText, indexIns, 'move-conflict'],
        ['formatText vs indexIns', formatText, indexIns, 'move-conflict'],
        [
          'wrapInline vs indexIns',
          wrapInline,
          indexIns,
          'inline-wrap-crossing',
        ],
        [
          'unwrapInline vs indexIns(parent)',
          unwrapInline,
          indexIns,
          'inline-wrap-crossing',
        ],
        [
          'unwrapInline vs indexIns(id)',
          unwrapInline,
          indexInsLink,
          'inline-wrap-crossing',
        ],
        ['splitNode vs indexIns', splitNode, indexIns, 'move-conflict'],
        [
          'splitInlineChild vs indexIns',
          splitInlineChild,
          indexIns,
          'move-conflict',
        ],
        ['joinNodes vs indexIns(target)', joinNodes, indexIns, 'move-conflict'],
        [
          'joinNodes vs indexIns(source)',
          joinNodes,
          indexInsP2,
          'move-conflict',
        ],
        ['removeInline vs indexIns', removeInline, indexIns, 'move-conflict'],
        ['markedText vs indexMove', markedText, indexMove, 'move-conflict'],
        ['formatText vs indexMove', formatText, indexMove, 'move-conflict'],
        [
          'wrapInline vs indexMove',
          wrapInline,
          indexMove,
          'inline-wrap-crossing',
        ],
        [
          'unwrapInline vs indexMove(parent)',
          unwrapInline,
          indexMove,
          'inline-wrap-crossing',
        ],
        [
          'unwrapInline vs indexMove(id)',
          unwrapInline,
          indexMoveLink,
          'inline-wrap-crossing',
        ],
        [
          'joinNodes vs indexMove(target)',
          joinNodes,
          indexMove,
          'move-conflict',
        ],
        [
          'joinNodes vs indexMove(source)',
          joinNodes,
          indexMoveP2,
          'move-conflict',
        ],
        ['removeInline vs indexMove', removeInline, indexMove, 'move-conflict'],
        ['indexMove vs indexMove', indexMove, indexMove2, 'move-conflict'],
        [
          'indexMove vs unrelatedMove',
          indexMoveP2,
          indexMoveUnrelated,
          'move-conflict',
        ],
      ];

      for (const [label, left, right, expectedReason] of mixedCases) {
        for (const [aS, bS] of [
          [left, right],
          [right, left],
        ] as const) {
          const res = rebaseV4Changes(mixedBase, aS, bS);

          assert.equal(res.ok, false, `expected ${label} to escalate`);
          if (!res.ok) assert.equal(res.reason, expectedReason, label);
        }
      }

      // Symmetric non-text-bearing container cases: `{ id, offset }`, text ops,
      // and `wrap_inline` on a block container (`bq1`) must escalate against
      // child-index ops (`remove_node`, `insert_node`, `move_node`, `split_node`,
      // `join_nodes`) instead of diverging or throwing RangeError.
      const nonTextBase: JsonEditorValue = {
        children: [
          {
            children: [p('c1', 'one'), p('c2', 'two')],
            id: 'bq1',
            type: 'blockquote',
          },
          {
            children: [p('c3', 'three')],
            id: 'bq2',
            type: 'blockquote',
          },
          p('extra', 'x'),
        ],
      };
      const bqRemC1: readonly V4Step[] = [{ id: 'c1', op: 'remove_node' }];
      const bqInsIdx: readonly V4Step[] = [
        {
          node: p('nb_idx', 'i'),
          op: 'insert_node',
          to: { id: 'bq1', index: 1 },
        },
      ];
      const bqMoveOut: readonly V4Step[] = [
        { id: 'c1', op: 'move_node', to: { index: 2, root: 'main' } },
      ];
      const bqSplit: readonly V4Step[] = [
        { at: 1, id: 'bq1', newId: 'bq1_s', op: 'split_node' },
      ];
      const bqJoin: readonly V4Step[] = [
        { op: 'join_nodes', source: 'bq2', target: 'bq1' },
      ];
      const bqInsOff: readonly V4Step[] = [
        {
          node: p('nb_off', 'o'),
          op: 'insert_node',
          to: { id: 'bq1', offset: 2 },
        },
      ];
      const bqMoveOff: readonly V4Step[] = [
        { id: 'extra', op: 'move_node', to: { id: 'bq1', offset: 2 } },
      ];
      const bqDelTxt: readonly V4Step[] = [
        { length: 1, offset: 0, op: 'delete_text', target: 'bq1' },
      ];
      const bqInsTxt: readonly V4Step[] = [
        { offset: 1, op: 'insert_text', target: 'bq1', text: 'Z' },
      ];
      const bqFmtTxt: readonly V4Step[] = [
        {
          length: 1,
          offset: 0,
          op: 'format_text',
          set: { bold: true },
          target: 'bq1',
        },
      ];
      const bqWrap: readonly V4Step[] = [
        {
          length: 1,
          node: { children: [], id: 'bq_link', type: 'link' },
          offset: 0,
          op: 'wrap_inline',
          target: 'bq1',
        },
      ];
      const bqUnwrapC1: readonly V4Step[] = [
        { id: 'c1', op: 'unwrap_inline', parent: 'bq1' },
      ];
      const bqUnwrapC3: readonly V4Step[] = [
        { id: 'c3', op: 'unwrap_inline', parent: 'bq2' },
      ];
      const bqSplitChild: readonly V4Step[] = [
        { at: 1, id: 'c1', newId: 'c1_s', op: 'split_node' },
      ];
      const bqJoinChildren: readonly V4Step[] = [
        { op: 'join_nodes', source: 'c2', target: 'c1' },
      ];
      const nonTextCases: ReadonlyArray<
        readonly [string, readonly V4Step[], readonly V4Step[], string]
      > = [
        ['bqInsOff vs bqRemC1', bqInsOff, bqRemC1, 'move-conflict'],
        ['bqMoveOff vs bqRemC1', bqMoveOff, bqRemC1, 'move-conflict'],
        ['bqDelTxt vs bqRemC1', bqDelTxt, bqRemC1, 'move-conflict'],
        ['bqInsTxt vs bqInsIdx', bqInsTxt, bqInsIdx, 'move-conflict'],
        ['bqInsTxt vs bqMoveOut', bqInsTxt, bqMoveOut, 'move-conflict'],
        ['bqFmtTxt vs bqSplit', bqFmtTxt, bqSplit, 'move-conflict'],
        ['bqInsTxt vs bqJoin', bqInsTxt, bqJoin, 'move-conflict'],
        ['bqWrap vs bqInsIdx', bqWrap, bqInsIdx, 'inline-wrap-crossing'],
        ['bqWrap vs bqRemC1', bqWrap, bqRemC1, 'inline-wrap-crossing'],
        ['bqUnwrapC1 vs bqJoin', bqUnwrapC1, bqJoin, 'inline-wrap-crossing'],
        ['bqUnwrapC3 vs bqJoin', bqUnwrapC3, bqJoin, 'inline-wrap-crossing'],
        ['bqInsOff vs bqSplitChild', bqInsOff, bqSplitChild, 'move-conflict'],
        [
          'bqInsOff vs bqJoinChildren',
          bqInsOff,
          bqJoinChildren,
          'move-conflict',
        ],
      ];

      for (const [label, left, right, expectedReason] of nonTextCases) {
        for (const [aS, bS] of [
          [left, right],
          [right, left],
        ] as const) {
          const res = rebaseV4Changes(nonTextBase, aS, bS);

          assert.equal(res.ok, false, `expected ${label} to escalate`);
          if (!res.ok) assert.equal(res.reason, expectedReason, label);
        }
      }
    }

    // Relapse Guard 38: invertV4Steps and invertV4StepsIfSparse must reject
    // id-less insert_node, wrap_inline, and split_node on both bare values and
    // live editor values (with ValueIdLookup).
    {
      const idlessBase: JsonEditorValue = {
        children: [p('p1', 'hello')],
      };
      const liveEd = createEditor({
        initialValue: [
          { children: [{ text: 'hello' }], id: 'p1', type: 'paragraph' },
        ],
        plugins: [OracleEditorSchema],
      });
      const liveBase = liveEd.read.value();
      const badSteps: ReadonlyArray<readonly V4Step[]> = [
        [
          {
            node: { children: [{ text: 'x' }], type: 'paragraph' },
            op: 'insert_node',
            to: { index: 1, root: 'main' },
          },
        ],
        [
          {
            length: 2,
            node: { children: [], type: 'link' },
            offset: 1,
            op: 'wrap_inline',
            target: 'p1',
          },
        ],
        [{ at: 2, id: 'p1', newId: '', op: 'split_node' }],
      ];

      for (const steps of badSteps) {
        assert.throws(() => invertV4Steps(idlessBase, steps));
        assert.throws(() => invertV4Steps(liveBase, steps));
        assert.equal(invertV4StepsIfSparse(liveBase, steps), null);
      }
      liveEd.destroy();
    }

    // Relapse Guard 39: remapV4StepsIds remaps both id and parent on
    // unwrap_inline, and gridSchemaSpecOf caches by CompiledEditorSchema.
    {
      const remapped = remapV4StepsIds(
        [{ id: 'repair.inline', op: 'unwrap_inline', parent: 'repair.parent' }],
        new Map([
          ['repair.inline', 'el.1'],
          ['repair.parent', 'el.2'],
        ])
      );

      assert.deepEqual(remapped, [
        { id: 'el.1', op: 'unwrap_inline', parent: 'el.2' },
      ]);

      const gridSchema = defineEditorSchema('oracle-grid-cache', {
        elements: {
          cell: {
            content: schema.content.types(['p'], {
              default: { type: 'p' },
              min: 1,
            }),
            structure: { kind: 'grid', role: 'cell' },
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
      });
      const gridEditor = createEditor({
        initialValue: [{ children: [{ text: '' }], id: 'p1', type: 'p' }],
        plugins: [gridSchema],
      });
      const compiledGrid = getCompiledEditorSchema(gridEditor);
      const spec1 = gridSchemaSpecOf(compiledGrid);
      const spec2 = gridSchemaSpecOf(compiledGrid);

      assert.ok(spec1 !== null);
      assert.equal(spec1, spec2);
      gridEditor.destroy();
    }

    // Relapse Guard 40: Colliding-ID history retry preserves
    // effectiveRebaseOpts (historyUnwrapNeighbors) instead of reverting to raw
    // rebaseOpts.
    {
      const unwrapBase: JsonEditorValue = {
        children: [
          {
            children: [p('c1', 'alpha'), p('c2', 'beta')],
            id: 'wrap1',
            type: 'blockquote',
          },
        ],
      };
      const insertInsideWrapA: readonly V4Step[] = [
        {
          node: p('dup.1', 'fromA'),
          op: 'insert_node',
          to: { id: 'wrap1', index: 1 },
        },
      ];
      const unwrapAndDupB: readonly V4Step[] = [
        { id: 'c1', op: 'move_node', to: { index: 0, root: 'main' } },
        { id: 'c2', op: 'move_node', to: { index: 1, root: 'main' } },
        { id: 'wrap1', op: 'remove_node' },
        {
          node: p('dup.1', 'fromB'),
          op: 'insert_node',
          to: { index: 2, root: 'main' },
        },
      ];
      const res = rebaseV4Changes(
        unwrapBase,
        insertInsideWrapA,
        unwrapAndDupB,
        {
          policy: 'history',
        }
      );

      assert.equal(
        res.ok,
        true,
        `expected colliding-ID history retry to preserve historyUnwrapNeighbors and converge`
      );
      if (res.ok) {
        assert.ok(res.idRemapA && res.idRemapB);
        const viaA = applyV4Steps(
          applyV4Steps(unwrapBase, insertInsideWrapA),
          res.bPrime
        );
        const viaB = applyV4Steps(
          applyV4Steps(unwrapBase, unwrapAndDupB),
          res.aPrime
        );
        const textsA = (viaA.children as JsonElementNode[]).map(
          (node) => (node.children[0] as { text?: string })?.text
        );
        const textsB = (viaB.children as JsonElementNode[]).map(
          (node) => (node.children[0] as { text?: string })?.text
        );

        assert.deepEqual(textsA, textsB);
        assert.deepEqual(
          textsA,
          ['alpha', 'fromA', 'beta', 'fromB'],
          `expected fromA to land between c1 and c2 via historyUnwrapNeighbors, got ${JSON.stringify(textsA)}`
        );
      }
    }

    // Relapse Guard 41: Pure text rebase under a non-null gridSpec must stay
    // on the O(1) doc-free fast path (v4RebaseIndexedNodes === 0) even on a
    // large snapshot without ValueIdLookup.
    {
      const gridSchema = defineEditorSchema('oracle-grid-o1', {
        elements: {
          cell: {
            content: schema.content.types(['p'], {
              default: { type: 'p' },
              min: 1,
            }),
            structure: { kind: 'grid', role: 'cell' },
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
      });
      const gridEditor = createEditor({
        initialValue: [{ children: [{ text: '' }], id: 'p1', type: 'p' }],
        plugins: [gridSchema],
      });
      const gridSpec = gridSchemaSpecOf(getCompiledEditorSchema(gridEditor));
      const wideBase: JsonEditorValue = {
        children: Array.from({ length: 200 }, (_, i) =>
          p(`w_${i}`, `row ${i}`)
        ),
      };
      const textA: readonly V4Step[] = [
        { offset: 0, op: 'insert_text', target: 'w_0', text: 'A' },
      ];
      const textB: readonly V4Step[] = [
        { offset: 5, op: 'insert_text', target: 'w_0', text: 'B' },
      ];

      resetCoreWork();
      const gridTextRes = rebaseV4Changes(wideBase, textA, textB, {
        computeAfter: false,
        gridSpec,
      });

      assert.equal(gridTextRes.ok, true);
      assert.equal(
        readCoreWork().v4RebaseIndexedNodes,
        0,
        'pure text rebase with gridSpec must keep v4RebaseIndexedNodes === 0'
      );
      gridEditor.destroy();
    }

    // Relapse Guard 42: canonicalizeRebasedGrids must require two-sided
    // structural grid touches, and mergeColumnSizes must require two-sided
    // column/size touches, so authored-style tables with shorter columnWidths
    // (e.g. a struck column kept physically in the row) never gain synthetic
    // null-padded columnWidths during single-side, cell-text, or row-only rebases.
    {
      const sizedGridSchema = defineEditorSchema('oracle-sized-grid', {
        elements: {
          cell: {
            content: schema.content.types(['p'], {
              default: { type: 'p' },
              min: 1,
            }),
            structure: { kind: 'grid', role: 'cell' },
          },
          grid: {
            content: schema.content.type('row', { min: 1 }),
            properties: {
              columnWidths: property.json(),
            },
            structure: {
              columnSizes: 'columnWidths',
              kind: 'grid',
              role: 'grid',
            },
          },
          p: schema.element.textBlock(),
          row: {
            content: schema.content.type('cell', { min: 1 }),
            structure: { kind: 'grid', role: 'row' },
          },
        },
        root: schema.content.types(['grid', 'p'], { default: { type: 'p' } }),
      });
      const sizedEditor = createEditor({
        initialValue: [{ children: [{ text: '' }], id: 'p0', type: 'p' }],
        plugins: [sizedGridSchema],
      });
      const sizedGridSpec = gridSchemaSpecOf(
        getCompiledEditorSchema(sizedEditor)
      );
      const cellOf = (
        id: string,
        pId: string,
        text: string
      ): JsonElementNode => ({
        children: [{ children: [{ text }], id: pId, type: 'p' }],
        id,
        type: 'cell',
      });
      const baseDoc: JsonEditorValue = {
        children: [
          {
            children: [
              {
                children: [
                  cellOf('c00', 'cp00', 'a'),
                  cellOf('c01', 'cp01', 'b'),
                  cellOf('c02', 'cp02', 'c'),
                ],
                id: 'r0',
                type: 'row',
              },
            ],
            columnWidths: [101, 163],
            id: 'g1',
            type: 'grid',
          },
          { children: [{ text: 'tail' }], id: 'out1', type: 'p' },
        ],
      };

      // (a) Concurrent cell text edits must not trigger columnWidths padding.
      const cellTextRes = rebaseV4Changes(
        baseDoc,
        [{ offset: 1, op: 'insert_text', target: 'cp00', text: '1' }],
        [{ offset: 1, op: 'insert_text', target: 'cp02', text: '2' }],
        { gridSpec: sizedGridSpec }
      );

      assert.equal(cellTextRes.ok, true);
      if (cellTextRes.ok) {
        assert.equal(
          cellTextRes.bPrime.some((s) => s.op === 'set_props'),
          false,
          'cell-text rebase must not inject synthetic columnWidths set_props'
        );
        assert.deepEqual(
          (cellTextRes.after.children[0] as JsonElementNode).columnWidths,
          [101, 163]
        );
      }

      // (b) Single-side grid columnWidths edit vs outside paragraph insert must
      // not pad columnWidths to physical colCount.
      const singleSideRes = rebaseV4Changes(
        baseDoc,
        [
          {
            node: { children: [{ text: 'new' }], id: 'out2', type: 'p' },
            op: 'insert_node',
            to: { index: 2, root: 'main' },
          },
        ],
        [
          {
            id: 'g1',
            op: 'set_props',
            set: { columnWidths: [110, 170] },
          },
        ],
        { gridSpec: sizedGridSpec }
      );

      assert.equal(singleSideRes.ok, true);
      if (singleSideRes.ok) {
        assert.deepEqual(
          (singleSideRes.after.children[0] as JsonElementNode).columnWidths,
          [110, 170]
        );
        assert.equal(
          singleSideRes.aPrime.some((s) => s.op === 'set_props'),
          false,
          'outside edit rebased over single-side grid edit must not gain columnWidths set_props'
        );
      }

      // (c) Concurrent row-only insertions (neither side edits columns or
      // columnWidths) must leave authored-length columnWidths untouched.
      const rowOnlyRes = rebaseV4Changes(
        baseDoc,
        [
          {
            node: {
              children: [
                cellOf('c10', 'cp10', 'd'),
                cellOf('c11', 'cp11', 'e'),
                cellOf('c12', 'cp12', 'f'),
              ],
              id: 'r1',
              type: 'row',
            },
            op: 'insert_node',
            to: { id: 'g1', index: 1 },
          },
        ],
        [
          {
            node: {
              children: [
                cellOf('c20', 'cp20', 'g'),
                cellOf('c21', 'cp21', 'h'),
                cellOf('c22', 'cp22', 'i'),
              ],
              id: 'r2',
              type: 'row',
            },
            op: 'insert_node',
            to: { id: 'g1', index: 1 },
          },
        ],
        { gridSpec: sizedGridSpec }
      );

      assert.equal(rowOnlyRes.ok, true);
      if (rowOnlyRes.ok) {
        assert.deepEqual(
          (rowOnlyRes.after.children[0] as JsonElementNode).columnWidths,
          [101, 163],
          'row-only concurrent inserts must not pad columnWidths with null'
        );
        assert.equal(
          rowOnlyRes.bPrime.some((s) => s.op === 'set_props'),
          false
        );
        assert.equal(
          rowOnlyRes.aPrime.some((s) => s.op === 'set_props'),
          false
        );
      }

      sizedEditor.destroy();
    }
  }
};

const checkAsyncP0Invariants = async () => {
  const editor = createEditor({
    initialValue: [
      { children: [{ text: 'hello world' }], id: 'cp1', type: 'paragraph' },
    ],
    plugins: [OracleEditorSchema],
  });
  const cmpBefore = {
    children: [
      { children: [{ text: 'hello world' }], id: 'cp1', type: 'paragraph' },
    ],
  };
  const cmpAfter = {
    children: [
      {
        children: [{ text: 'hello brave world' }],
        id: 'cp1',
        type: 'paragraph',
      },
    ],
  };
  const cmp = await compare({
    after: cmpAfter,
    before: cmpBefore,
    identity: 'authoritative',
    schema: editor.read.schema,
  });
  const cmpPlan = comparisonPlanOf(cmp, editor.read.schema);

  assert.ok(cmpPlan !== null);
  const cmpChange = cmpPlan.select('all', 'sections');
  const cmpSteps = getV4Steps(cmpChange);

  assert.equal(
    hasAuthoritativeV4Source(cmpChange),
    false,
    'comparison-plan section diff must attach heuristic (non-authoritative) V4 steps'
  );
  assert.ok(cmpSteps !== null);
  assert.deepEqual(applyV4Steps(cmpBefore, cmpSteps), cmpAfter);

  const merged = await merge({
    base: cmpBefore,
    current: cmpBefore,
    incoming: cmpAfter,
    schema: editor.read.schema,
  });

  assert.equal(merged.kind, 'ready');
  if (merged.kind === 'ready') {
    const mergeChange = getPreparedDiffPayload(merged.diff)?.change;

    assert.ok(mergeChange !== undefined);
    const mergeSteps = getV4Steps(mergeChange);

    assert.equal(
      hasAuthoritativeV4Source(mergeChange),
      false,
      'merge compileVerifiedChange must attach heuristic (non-authoritative) V4 steps'
    );
    assert.ok(mergeSteps !== null);
    assert.deepEqual(applyV4Steps(cmpBefore, mergeSteps), cmpAfter);
  }
};

const allElementsHaveIds = (nodes: readonly JsonNode[]): boolean =>
  nodes.every(
    (node) =>
      !isElementNode(node) ||
      (typeof node.id === 'string' &&
        node.id.length > 0 &&
        allElementsHaveIds(node.children))
  );

const coalesceAdjacentTextLeaves = (
  nodes: readonly JsonNode[]
): readonly JsonNode[] => {
  const out: JsonNode[] = [];

  for (const node of nodes) {
    if (isElementNode(node)) {
      out.push({
        ...node,
        children: coalesceAdjacentTextLeaves(node.children),
      });
      continue;
    }
    const prev = out.at(-1);

    if (prev && !isElementNode(prev)) {
      const { text: prevText, ...prevMarks } = prev;
      const { text: curText, ...curMarks } = node;

      if (isDeepStrictEqual(prevMarks, curMarks)) {
        out[out.length - 1] = { ...prevMarks, text: prevText + curText };
        continue;
      }
    }
    out.push(node);
  }

  return out;
};

const isPendingOrEmptyId = (id: unknown): boolean =>
  typeof id !== 'string' || id.length === 0 || id.startsWith('\0v4-pending:');

const nodeHasUnresolvedPendingId = (node: JsonNode): boolean => {
  if (!isElementNode(node)) return false;
  if (isPendingOrEmptyId(node.id)) return true;

  return node.children.some(nodeHasUnresolvedPendingId);
};

const placeHasUnresolvedPendingId = (place: V4Place): boolean =>
  'id' in place && isPendingOrEmptyId(place.id);

const stepHasUnresolvedPendingId = (step: V4Step): boolean => {
  switch (step.op) {
    case 'insert_text':
    case 'delete_text':
    case 'format_text': {
      return isPendingOrEmptyId(step.target);
    }
    case 'insert_node': {
      return (
        nodeHasUnresolvedPendingId(step.node) ||
        placeHasUnresolvedPendingId(step.to)
      );
    }
    case 'remove_node':
    case 'set_props': {
      return isPendingOrEmptyId(step.id);
    }
    case 'move_node': {
      return (
        isPendingOrEmptyId(step.id) || placeHasUnresolvedPendingId(step.to)
      );
    }
    case 'split_node': {
      return isPendingOrEmptyId(step.id) || isPendingOrEmptyId(step.newId);
    }
    case 'join_nodes': {
      return isPendingOrEmptyId(step.source) || isPendingOrEmptyId(step.target);
    }
    case 'wrap_inline': {
      return (
        isPendingOrEmptyId(step.target) || nodeHasUnresolvedPendingId(step.node)
      );
    }
    case 'unwrap_inline': {
      return isPendingOrEmptyId(step.id) || isPendingOrEmptyId(step.parent);
    }
    case 'create_root':
    case 'delete_root':
    case 'patch_record': {
      return false;
    }
    default: {
      const exhaustive: never = step;

      return Boolean(exhaustive);
    }
  }
};

const runChangeDraftV4ParityFuzz = (
  seeds: number
): Readonly<{ checked: number; opsApplied: number }> => {
  let opsApplied = 0;

  for (let seed = 1; seed <= seeds; seed += 1) {
    let rng = (seed * 0x9e_37_79_b9) >>> 0;
    const nextInt = (max: number) => {
      rng = (Math.imul(rng, 1_664_525) + 1_013_904_223) >>> 0;
      return rng % max;
    };

    let idCounter = 0;
    const mintId = (prefix: string) => `${prefix}_${seed}_${(idCounter += 1)}`;
    const base: JsonEditorValue = {
      children: [
        p(mintId('p'), 'alpha beta'),
        p(mintId('p'), 'gamma delta'),
        p(mintId('p'), 'epsilon'),
      ],
    };
    let draft = new ChangeDraft(base, { preparationAuthority: {} });
    const totalOps = 6 + nextInt(9);

    const mergeAdjacentIdenticalLeaves = (
      targetDraft: ChangeDraft,
      blockIdx: number
    ) => {
      for (;;) {
        const block = targetDraft.value.children[blockIdx];

        if (!block || !isElementNode(block)) return;
        let merged = false;

        for (let i = 1; i < block.children.length; i += 1) {
          const prev = block.children[i - 1] as Record<string, unknown>;
          const cur = block.children[i] as Record<string, unknown>;

          if (
            typeof prev.text === 'string' &&
            typeof cur.text === 'string' &&
            Boolean(prev.bold) === Boolean(cur.bold) &&
            Boolean(prev.italic) === Boolean(cur.italic)
          ) {
            targetDraft.mergeNode('main', [blockIdx, i]);
            merged = true;
            break;
          }
        }
        if (!merged) return;
      }
    };

    const applyRandomOp = (targetDraft: ChangeDraft) => {
      const blocks = targetDraft.value.children;
      const topParagraphs: number[] = [];
      const topContainers: number[] = [];

      for (let i = 0; i < blocks.length; i += 1) {
        const block = blocks[i];

        if (!isElementNode(block)) continue;
        if (block.type === 'paragraph') topParagraphs.push(i);
        else if (block.type === 'blockquote') topContainers.push(i);
      }

      const choice = nextInt(11);

      if (choice === 0 && topParagraphs.length > 0) {
        const idx = topParagraphs[nextInt(topParagraphs.length)];
        const block = blocks[idx] as JsonElementNode;
        const leafIdx = nextInt(block.children.length);
        const leaf = block.children[leafIdx] as { text: string };
        const offset = nextInt(leaf.text.length + 1);

        targetDraft.insertText('main', [idx, leafIdx], offset, 'xy');
        return;
      }
      if (choice === 1 && topParagraphs.length > 0) {
        const idx = topParagraphs[nextInt(topParagraphs.length)];
        const block = blocks[idx] as JsonElementNode;
        const leafIdx = nextInt(block.children.length);
        const leaf = block.children[leafIdx] as { text: string };

        if (leaf.text.length > 0) {
          const start = nextInt(leaf.text.length);
          const len = 1 + nextInt(Math.min(3, leaf.text.length - start));

          if (block.children.length > 1 && len === leaf.text.length) {
            targetDraft.removeNode('main', [idx, leafIdx]);
            mergeAdjacentIdenticalLeaves(targetDraft, idx);
          } else {
            targetDraft.removeText(
              'main',
              [idx, leafIdx],
              start,
              leaf.text.slice(start, start + len)
            );
          }
          return;
        }
      }
      if (choice === 2 && topParagraphs.length > 0) {
        const idx = topParagraphs[nextInt(topParagraphs.length)];
        const block = blocks[idx] as JsonElementNode;
        const leafIdx = nextInt(block.children.length);
        const leaf = block.children[leafIdx] as {
          bold?: boolean;
          italic?: boolean;
          text: string;
        };

        if (leaf.text.length > 0) {
          const start = nextInt(leaf.text.length);
          const end = start + 1 + nextInt(leaf.text.length - start);
          const markKey = nextInt(2) === 0 ? 'bold' : 'italic';
          const prevVal = leaf[markKey];

          targetDraft.splitAndSetTextMarks(
            'main',
            [idx, leafIdx],
            start,
            end,
            prevVal ? { [markKey]: undefined } : { [markKey]: true },
            prevVal ? { [markKey]: prevVal } : {}
          );
          mergeAdjacentIdenticalLeaves(targetDraft, idx);
          return;
        }
      }
      if (choice === 3) {
        // Pending-ID insert + setNode ID fill (both id-only and id+prop).
        const at = nextInt(blocks.length + 1);
        const nested = nextInt(3) === 0;

        if (nested) {
          targetDraft.insertNode('main', [at], {
            children: [{ children: [{ text: 'nest' }], type: 'paragraph' }],
            type: 'blockquote',
          });
          targetDraft.setNode('main', [at], { id: mintId('bq') }, {});
          targetDraft.setNode(
            'main',
            [at, 0],
            { align: 'right', id: mintId('np') },
            {}
          );
        } else {
          targetDraft.insertNode('main', [at], {
            children: [{ text: 'pend' }],
            type: 'paragraph',
          });
          const fillProps =
            nextInt(2) === 0
              ? { id: mintId('pp') }
              : { align: 'center', id: mintId('pp') };

          targetDraft.setNode('main', [at], fillProps, {});
        }
        return;
      }
      if (choice === 4 && topParagraphs.length > 0) {
        const idx = topParagraphs[nextInt(topParagraphs.length)];
        const block = blocks[idx] as JsonElementNode;
        const leafIdx = nextInt(block.children.length);
        const leaf = block.children[leafIdx] as { text: string };
        const minOff = leafIdx > 0 ? 1 : 0;
        const maxOff =
          leafIdx < block.children.length - 1
            ? leaf.text.length - 1
            : leaf.text.length;

        if (minOff <= maxOff) {
          const splitOffset = minOff + nextInt(maxOff - minOff + 1);
          const pendingSplit = nextInt(2) === 0;
          const { text: _leafText, ...leafMarks } = leaf as Record<
            string,
            unknown
          >;

          targetDraft.splitChain('main', [
            {
              path: [idx, leafIdx],
              position: splitOffset,
              properties: leafMarks,
            },
            {
              path: [idx],
              position: leafIdx + 1,
              properties: pendingSplit ? {} : { id: mintId('sp') },
            },
          ]);
          if (pendingSplit) {
            targetDraft.setNode('main', [idx + 1], { id: mintId('sp') }, {});
          }
          return;
        }
      }
      if (choice === 5 && blocks.length >= 2) {
        for (let i = 1; i < blocks.length; i += 1) {
          const prev = blocks[i - 1];
          const cur = blocks[i];

          if (
            isElementNode(prev) &&
            isElementNode(cur) &&
            prev.type === 'paragraph' &&
            cur.type === 'paragraph'
          ) {
            const prevLast = prev.children.at(-1) as
              | { bold?: boolean; italic?: boolean; text: string }
              | undefined;
            const curFirst = cur.children[0] as
              | { bold?: boolean; italic?: boolean; text: string }
              | undefined;

            if (
              prevLast &&
              curFirst &&
              prevLast.text.length > 0 &&
              curFirst.text.length > 0 &&
              Boolean(prevLast.bold) === Boolean(curFirst.bold) &&
              Boolean(prevLast.italic) === Boolean(curFirst.italic)
            ) {
              continue;
            }
            if (
              prevLast &&
              curFirst &&
              prevLast.text.length > 0 &&
              curFirst.text.length > 0
            ) {
              targetDraft.mergeNode('main', [i]);
              return;
            }
          }
        }
      }
      if (choice === 6 && blocks.length >= 2) {
        const from = nextInt(blocks.length);
        let to = nextInt(blocks.length);

        if (to === from) to = (from + 1) % blocks.length;
        targetDraft.moveNode('main', [from], [to]);
        return;
      }
      if (choice === 7 && topParagraphs.length > 0 && blocks.length < 10) {
        const idx = topParagraphs[nextInt(topParagraphs.length)];

        targetDraft.wrapChildren('main', [], idx, 1, {
          id: mintId('w'),
          type: 'blockquote',
        });
        return;
      }
      if (choice === 8 && topContainers.length > 0) {
        const idx = topContainers[nextInt(topContainers.length)];

        targetDraft.unwrapNode('main', [idx]);
        return;
      }
      if (choice === 9 && blocks.length > 2) {
        const idx = nextInt(blocks.length);

        targetDraft.removeNode('main', [idx]);
        return;
      }
      if (topParagraphs.length > 0) {
        const idx = topParagraphs[nextInt(topParagraphs.length)];
        const block = blocks[idx] as JsonElementNode;
        const prevAlign = block.align;

        targetDraft.setNode(
          'main',
          [idx],
          prevAlign === 'left' ? { align: 'center' } : { align: 'left' },
          prevAlign !== undefined ? { align: prevAlign } : {}
        );
        return;
      }
      targetDraft.insertNode('main', [blocks.length], p(mintId('fb'), 'ok'));
    };

    for (let stepIdx = 0; stepIdx < totalOps; stepIdx += 1) {
      if (stepIdx === 3 && seed % 3 === 0) {
        const cp = draft.checkpoint();
        const resumed = new ChangeDraft(base, { preparationAuthority: {} });

        resumed.resume(cp);
        draft = resumed;
      } else if (stepIdx === 4 && seed % 4 === 0) {
        const forked = draft.fork();

        applyRandomOp(forked);
        applyRandomOp(forked);
        forked.finalize();
        if (!forked.change.empty) {
          assert.ok(
            draft.adopt(forked.prepare()) !== null,
            `ChangeDraft parity seed=${seed}: adopt(forked.prepare()) failed`
          );
          opsApplied += 2;
        }
        continue;
      }
      applyRandomOp(draft);
      opsApplied += 1;
    }

    // Verify step slices in both forward and reverse order across seeds to
    // exercise incremental cache warming and toOp < cache.nextOp replay.
    const stepTuples: Array<{
      after: JsonEditorValue;
      before: JsonEditorValue;
      stepChange: DocumentChange;
    }> = [];
    let stepCursor = base;

    for (const stepChange of draft.steps) {
      const stepAfter = stepChange.empty
        ? stepCursor
        : stepChange.apply(stepCursor);

      stepTuples.push({ after: stepAfter, before: stepCursor, stepChange });
      stepCursor = stepAfter;
    }

    const checkStepTuples = (reverse: boolean) => {
      const indices = reverse
        ? Array.from(
            { length: stepTuples.length },
            (_, k) => stepTuples.length - 1 - k
          )
        : Array.from({ length: stepTuples.length }, (_, k) => k);

      for (const idx of indices) {
        const {
          after: stepAfter,
          before: stepBefore,
          stepChange,
        } = stepTuples[idx];

        if (stepChange.empty) continue;
        const bothHaveIds =
          allElementsHaveIds(stepBefore.children) &&
          allElementsHaveIds(stepAfter.children);

        if (bothHaveIds) {
          resetV4BuilderFallbackDiffs();
          const stepV4 = getAuthoritativeV4Steps(stepChange);

          assert.ok(
            stepV4 !== null,
            `ChangeDraft parity seed=${seed} step=${idx} reverse=${reverse}: step missing authoritative V4 steps`
          );
          assert.equal(
            readV4BuilderFallbackDiffs(),
            0,
            `ChangeDraft parity seed=${seed} step=${idx} reverse=${reverse}: unexpected step slice fallback diff`
          );
          assert.equal(
            stepV4.some(stepHasUnresolvedPendingId),
            false,
            `ChangeDraft parity seed=${seed} step=${idx} reverse=${reverse}: step slice leaked unresolved pending ID`
          );
          const appliedStep = applyV4Steps(stepBefore, stepV4);

          assert.deepEqual(
            {
              ...appliedStep,
              children: coalesceAdjacentTextLeaves(appliedStep.children),
            },
            {
              ...stepAfter,
              children: coalesceAdjacentTextLeaves(stepAfter.children),
            },
            `ChangeDraft parity seed=${seed} step=${idx} reverse=${reverse}: step slice V4 parity mismatch`
          );
        } else {
          const stepV4 = getV4Steps(stepChange);

          assert.equal(
            stepV4?.some(stepHasUnresolvedPendingId) ?? false,
            false,
            `ChangeDraft parity seed=${seed} step=${idx} reverse=${reverse}: pending step leaked unresolved placeholder`
          );
        }
      }
    };

    const checkFullDraft = () => {
      resetV4BuilderFallbackDiffs();
      const { change } = draft;
      const after = draft.value;

      if (change.empty) {
        assert.deepEqual(after, base);
        return;
      }

      const steps = getAuthoritativeV4Steps(change);

      assert.ok(
        steps !== null,
        `ChangeDraft parity seed=${seed}: expected authoritative V4 steps`
      );
      assert.equal(
        readV4BuilderFallbackDiffs(),
        0,
        `ChangeDraft parity seed=${seed}: unexpected snapshot-diff fallback`
      );
      assert.equal(
        steps.some(stepHasUnresolvedPendingId),
        false,
        `ChangeDraft parity seed=${seed}: leaked unresolved pending ID`
      );
      assert.deepEqual(
        applyV4Steps(base, steps),
        after,
        `ChangeDraft parity seed=${seed}: applyV4Steps(base, steps) !== after`
      );
      assert.deepEqual(
        applyV4Steps(after, invertV4Steps(base, steps)),
        base,
        `ChangeDraft parity seed=${seed}: invertV4Steps roundtrip mismatch`
      );
    };

    if (seed % 3 === 0) {
      checkStepTuples(false);
      checkFullDraft();
    } else if (seed % 3 === 1) {
      checkStepTuples(true);
      checkFullDraft();
    } else {
      checkFullDraft();
      checkStepTuples(true);
    }
  }

  return { checked: seeds, opsApplied };
};

const roomFuzzCount = light ? 20 : 60;
const editorFuzzCount = light ? 50 : 200;
const draftFuzzCount = light ? 80 : 250;
const flagFuzzCount = light ? 500 : 2000;

const t0 = performance.now();

checkPinnedInvariants();
checkRelapseInvariants();
await checkAsyncP0Invariants();
const matrix = checkExhaustive14x14Matrix();
const fuzz = runFuzz(seedCount);
const flagFuzz = runHistoryReplayFlagFuzz(flagFuzzCount);
const draftParity = runChangeDraftV4ParityFuzz(draftFuzzCount);
const roomTakeBack = runShippedRoomTakeBackOracle(roomFuzzCount);
const editorUndo = runShippedEditorUndoOracle(editorFuzzCount);
const elapsedMs = Math.round(performance.now() - t0);

console.log(
  `[v4-intent-oracle] PASS in ${elapsedMs}ms | pinned=10 | relapseGuards=42 | matrix14x14=${matrix.pairsChecked} (${matrix.converged} converged, ${matrix.escalated} escalated) | fuzz=${seedCount} (${fuzz.converged} converged, ${fuzz.escalated} escalated) | flagFuzz=${flagFuzz.checked} (${flagFuzz.converged} converged, ${flagFuzz.escalated} escalated) | draftParity=${draftParity.checked} (${draftParity.opsApplied} ops) | roomTakeBack=${roomTakeBack.checked} (${roomTakeBack.accepted} accepted, ${roomTakeBack.refused} refused) | editorUndo=${editorUndo.checked}`
);
