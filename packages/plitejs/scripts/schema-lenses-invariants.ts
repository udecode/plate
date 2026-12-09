/**
 * Zero-baseline formal invariant checker for live schema evolution lenses
 * (Substrate #18: Cambria composable reversible `SchemaLens` combinators,
 * cycle-free `SchemaLensGraph`, V4 Cambria square, `#1` `RecordCrdtState`
 * parity, O(1) `SyncServer` schema boundaries + `#13` grant lens composition,
 * `#15` projection cursor fencing, `#7` `LocalOplog` causal translation, and
 * O(touched) delta-step scaling).
 *
 * Run:
 *   pnpm check:schema-lenses-invariants           (full bound)
 *   pnpm check:schema-lenses-invariants --light   (fast pre-panel / pre-land bound)
 */
import assert from 'node:assert/strict';

import fc from 'fast-check';

import {
  createV4DocumentChange,
  DocumentChange,
  getV4Steps,
} from '../src/core/change/document-change';
import type { JsonEditorValue } from '../src/core/change/tokens';
import { V4_RECORD_META_SET } from '../src/core/change/v4/types';
import {
  applyRecordCrdtOp,
  createRecordCrdtState,
  createRecordStamp,
  materializeRecordCrdtState,
} from '../src/core/record-crdt';
import { translateRecordCrdtStateWithSchemaLens } from '../src/core/schema-lens';
import {
  canonicalJsonString,
  composeSchemaLenses,
  convertValue,
  createEditor,
  defaultField,
  defineEditorSchema,
  defineLens,
  definePlugin,
  defineRecordSet,
  defineSchemaLensGraph,
  invertSchemaLens,
  property,
  renameElement,
  renameField,
  renameRecordSet,
  schema,
  SchemaLensError,
  translateDocumentChangeWithSchemaLens,
  translateDocumentWithSchemaLens,
  wrapNode,
} from '../src/index';
import { createMemoryOutboxStore } from '../src/sync/client/browser';
import { openSyncClient } from '../src/sync/client/client';
import { createLocalOplog } from '../src/sync/local/index';
import {
  createSyncServer,
  loopbackTransport,
  memoryStorage,
  type SyncGrant,
} from '../src/sync/server/index';
import { createMemoryLocks } from '../src/sync/wire/locks';
import { assertCalibration, assertReached } from './oracle-assertions';

const deriveSchemaLensWrapperId = (wrapper: string, innerId: string): string =>
  `slw_${wrapper.length}_${wrapper}_${innerId}`;

const isLight = process.argv.includes('--light');
const seedArg = process.argv.find((arg) => arg.startsWith('--seed='));
const seed = seedArg
  ? Number.parseInt(seedArg.slice('--seed='.length), 10)
  : 20_261_205;

// Independent Reference Model (never reuses production lens internals)

type RefV1Block = Readonly<
  | {
      children: readonly [{ text: string }];
      id: string;
      scope: string;
      tone: string;
      type: 'callout';
    }
  | {
      children: readonly [{ text: string }];
      id: string;
      scope: string;
      type: 'paragraph';
    }
>;

type RefV1Doc = Readonly<{
  children: readonly RefV1Block[];
  records?: Readonly<{
    comments?: Readonly<
      Record<string, Readonly<{ body: string; status: string }>>
    >;
  }>;
}>;

const referenceToneForward = (tone: string): string =>
  tone === 'warning' ? 'warn' : tone === 'danger' ? 'critical' : tone;

const referenceStatusForward = (status: string): string =>
  status === 'resolved' ? 'closed' : status;

const referenceTransformDoc = (doc: RefV1Doc): JsonEditorValue => {
  const children = doc.children.map((block) => {
    if (block.type !== 'callout') {
      return {
        children: [{ text: block.children[0].text }],
        id: block.id,
        scope: block.scope,
        type: 'paragraph',
      };
    }
    const innerWrapperId = deriveSchemaLensWrapperId(
      'admonition_inner',
      block.id
    );
    const outerWrapperId = deriveSchemaLensWrapperId(
      'admonition_outer',
      innerWrapperId
    );

    return {
      children: [
        {
          children: [
            {
              children: [{ text: block.children[0].text }],
              id: block.id,
              priority: 1,
              scope: block.scope,
              severity: referenceToneForward(block.tone),
              type: 'admonition',
            },
          ],
          framed: true,
          id: innerWrapperId,
          type: 'admonition_inner',
        },
      ],
      id: outerWrapperId,
      outer: true,
      type: 'admonition_outer',
    };
  });

  if (!doc.records?.comments) {
    return { children };
  }

  const threads: Record<string, Readonly<Record<string, unknown>>> = {};

  for (const [id, rec] of Object.entries(doc.records.comments)) {
    threads[id] = {
      content: rec.body,
      pinned: false,
      status: referenceStatusForward(rec.status),
    };
  }

  return {
    children,
    records: { threads },
  };
};

// Production Lenses & Schemas Under Test

const NESTED_V1_TO_V2_LENS = composeSchemaLenses(
  renameElement({ from: 'callout', to: 'admonition' }),
  renameField({ element: 'admonition', from: 'tone', to: 'severity' }),
  convertValue({
    backward: (v) =>
      v === 'warn' ? 'warning' : v === 'critical' ? 'danger' : v,
    element: 'admonition',
    field: 'severity',
    forward: (v) =>
      v === 'warning' ? 'warn' : v === 'danger' ? 'critical' : v,
  }),
  defaultField({
    backward: 'strip',
    element: 'admonition',
    field: 'priority',
    value: 1,
  }),
  wrapNode({
    element: 'admonition',
    wrapper: 'admonition_inner',
    wrapperProps: { framed: true },
  }),
  wrapNode({
    element: 'admonition_inner',
    wrapper: 'admonition_outer',
    wrapperProps: { outer: true },
  }),
  renameRecordSet({ from: 'comments', to: 'threads' }),
  renameField({ from: 'body', recordSet: 'threads', to: 'content' }),
  convertValue({
    backward: (v) => (v === 'closed' ? 'resolved' : v),
    field: 'status',
    forward: (v) => (v === 'resolved' ? 'closed' : v),
    recordSet: 'threads',
  }),
  defaultField({
    backward: 'strip',
    field: 'pinned',
    recordSet: 'threads',
    value: false,
  })
);

const NESTED_V2_TO_V1_LENS = invertSchemaLens(NESTED_V1_TO_V2_LENS);

const checkCambriaLaw = (
  lawId: string,
  actual: JsonEditorValue,
  expected: JsonEditorValue
): void => {
  if (canonicalJsonString(actual) !== canonicalJsonString(expected)) {
    throw new Error(
      `[${lawId}] Translated document mismatch: actual=${canonicalJsonString(actual).slice(0, 180)} expected=${canonicalJsonString(expected).slice(0, 180)}`
    );
  }
};

// Reach Witnesses

const reached = {
  grantSchemaCompose: false,
  localOplogOutOfOrder: false,
  multiVersionSync: false,
  nestedWrap: false,
  recordCrdt: false,
  splitAndJoin: false,
  targetBasePreserved: false,
  workCountO1: false,
};

// 1. Calibration (must reject corrupted observations with exact law ID)

const runCalibrations = (): void => {
  const sampleV1: RefV1Doc = {
    children: [
      {
        children: [{ text: 'hello' }],
        id: 'c1',
        scope: 'public',
        tone: 'warning',
        type: 'callout',
      },
    ],
  };
  const goodV2 = translateDocumentWithSchemaLens(
    sampleV1,
    NESTED_V1_TO_V2_LENS
  );
  const expectedV2 = referenceTransformDoc(sampleV1);

  assertCalibration('corrupted-doc-parity', 'REF_DOC_PARITY', () => {
    const corrupted: JsonEditorValue = {
      ...goodV2,
      children: [
        { children: [{ text: 'corrupt' }], id: 'x', type: 'paragraph' },
      ],
    };

    checkCambriaLaw('REF_DOC_PARITY', corrupted, expectedV2);
  });

  assertCalibration(
    'corrupted-cambria-square',
    'CAMBRIA_SQUARE_FORWARD',
    () => {
      const mutatedV1: RefV1Doc = {
        children: [
          {
            children: [{ text: 'hello!' }],
            id: 'c1',
            scope: 'public',
            tone: 'danger',
            type: 'callout',
          },
        ],
      };
      const changeV1 = DocumentChange.between(sampleV1, mutatedV1);
      const changeV2 = translateDocumentChangeWithSchemaLens({
        base: sampleV1,
        change: changeV1,
        lens: NESTED_V1_TO_V2_LENS,
        targetBase: goodV2,
      });
      const wrongApplied = { ...changeV2.apply(goodV2), children: [] };

      checkCambriaLaw(
        'CAMBRIA_SQUARE_FORWARD',
        wrongApplied,
        referenceTransformDoc(mutatedV1)
      );
    }
  );
};

// 2. Randomized Cambria Square, Nested Wrap, Record CRDT, and TargetBase

const arbText = fc.string({
  maxLength: 10,
  minLength: 1,
  unit: fc.constantFrom('a', 'b', 'c', ' ', '1', '!'),
});
const arbTone = fc.constantFrom('info', 'warning', 'danger');
const arbStatus = fc.constantFrom('open', 'resolved');

const arbBlock = (id: string): fc.Arbitrary<RefV1Block> =>
  fc.oneof(
    fc.record({
      children: arbText.map((text) => [{ text }] as const),
      id: fc.constant(id),
      scope: fc.constant('public'),
      tone: arbTone,
      type: fc.constant('callout' as const),
    }),
    fc.record({
      children: arbText.map((text) => [{ text }] as const),
      id: fc.constant(id),
      scope: fc.constant('public'),
      type: fc.constant('paragraph' as const),
    })
  );

const runCambriaProperties = (): void => {
  const numRuns = isLight ? 35 : 150;

  fc.assert(
    fc.property(
      fc
        .integer({ max: 5, min: 2 })
        .chain((count) =>
          fc.tuple(
            fc.tuple(
              ...Array.from({ length: count }, (_, i) => arbBlock(`b${i}`))
            ),
            fc.boolean(),
            arbText,
            arbTone,
            arbStatus,
            fc.constantFrom('edit', 'split', 'move', 'remove', 'record')
          )
        ),
      ([blocks, withRecord, extraText, nextTone, nextStatus, mutation]) => {
        const v1Base: RefV1Doc = {
          children: blocks,
          ...(withRecord
            ? {
                records: {
                  comments: {
                    r1: { body: 'init', status: 'resolved' },
                  },
                },
              }
            : {}),
        };
        const v1BaseJson = v1Base as unknown as JsonEditorValue;
        const v2Base = translateDocumentWithSchemaLens(
          v1BaseJson,
          NESTED_V1_TO_V2_LENS
        );
        const refV2Base = referenceTransformDoc(v1Base);

        checkCambriaLaw('REF_DOC_PARITY', v2Base, refV2Base);
        checkCambriaLaw(
          'REF_DOC_ROUNDTRIP',
          translateDocumentWithSchemaLens(v2Base, NESTED_V2_TO_V1_LENS),
          v1BaseJson
        );

        const calloutIdx = blocks.findIndex((b) => b.type === 'callout');

        if (calloutIdx !== -1) {
          reached.nestedWrap = true;
        }

        const nextBlocks = [...blocks];
        let nextRecords = v1Base.records;

        if (mutation === 'edit' && calloutIdx !== -1) {
          const target = nextBlocks[calloutIdx];

          if (target.type === 'callout') {
            nextBlocks[calloutIdx] = {
              ...target,
              children: [{ text: `${target.children[0].text}${extraText}` }],
              tone: nextTone,
            };
          }
        } else if (mutation === 'split' && calloutIdx !== -1) {
          const target = nextBlocks[calloutIdx];

          if (
            target.type === 'callout' &&
            target.children[0].text.length >= 2
          ) {
            const { text } = target.children[0];
            const mid = Math.floor(text.length / 2);

            nextBlocks.splice(
              calloutIdx,
              1,
              { ...target, children: [{ text: text.slice(0, mid) }] },
              {
                ...target,
                children: [{ text: text.slice(mid) }],
                id: `${target.id}_split`,
              }
            );
            reached.splitAndJoin = true;
          }
        } else if (mutation === 'move' && nextBlocks.length >= 2) {
          const [first] = nextBlocks.splice(0, 1);

          nextBlocks.push(first);
        } else if (mutation === 'remove' && nextBlocks.length >= 2) {
          nextBlocks.splice(Math.max(calloutIdx, 0), 1);
        } else if (mutation === 'record') {
          nextRecords = {
            comments: {
              ...v1Base.records?.comments,
              r1: { body: extraText, status: nextStatus },
              r2: { body: 'second', status: 'open' },
            },
          };
          reached.recordCrdt = true;
        }

        const v1Next: RefV1Doc = {
          children: nextBlocks,
          ...(nextRecords ? { records: nextRecords } : {}),
        };
        const v1NextJson = v1Next as unknown as JsonEditorValue;
        const changeV1 = DocumentChange.between(v1BaseJson, v1NextJson);
        const changeV2 = translateDocumentChangeWithSchemaLens({
          base: v1BaseJson,
          change: changeV1,
          lens: NESTED_V1_TO_V2_LENS,
          targetBase: v2Base,
        });
        const actualV2 = changeV2.apply(v2Base);
        const expectedV2 = referenceTransformDoc(v1Next);

        checkCambriaLaw('CAMBRIA_SQUARE_FORWARD', actualV2, expectedV2);

        const changeBackV1 = translateDocumentChangeWithSchemaLens({
          base: v2Base,
          change: changeV2,
          lens: NESTED_V2_TO_V1_LENS,
          targetBase: v1BaseJson,
        });

        checkCambriaLaw(
          'CAMBRIA_SQUARE_REVERSE',
          changeBackV1.apply(v1BaseJson),
          v1NextJson
        );
      }
    ),
    { numRuns, seed }
  );

  // Explicit join + targetBase preservation witness.
  const joinBaseV1: RefV1Doc = {
    children: [
      {
        children: [{ text: 'ab' }],
        id: 'c1',
        scope: 'public',
        tone: 'warning',
        type: 'callout',
      },
      {
        children: [{ text: 'cd' }],
        id: 'c2',
        scope: 'public',
        tone: 'warning',
        type: 'callout',
      },
    ],
  };
  const joinNextV1: RefV1Doc = {
    children: [
      {
        children: [{ text: 'abcd' }],
        id: 'c1',
        scope: 'public',
        tone: 'warning',
        type: 'callout',
      },
    ],
  };
  const joinV2Base = translateDocumentWithSchemaLens(
    joinBaseV1,
    NESTED_V1_TO_V2_LENS
  );
  const joinChangeV1 = DocumentChange.between(joinBaseV1, joinNextV1);
  const joinChangeV2 = translateDocumentChangeWithSchemaLens({
    base: joinBaseV1,
    change: joinChangeV1,
    lens: NESTED_V1_TO_V2_LENS,
    targetBase: joinV2Base,
  });

  checkCambriaLaw(
    'CAMBRIA_SQUARE_JOIN',
    joinChangeV2.apply(joinV2Base),
    referenceTransformDoc(joinNextV1)
  );

  // TargetBase preserves v2-only non-default priority across v1 text edits.
  const customV2Base = structuredClone(joinV2Base) as {
    children: Array<{
      children: Array<{ children: Array<{ priority: number }> }>;
    }>;
  };

  customV2Base.children[0].children[0].children[0].priority = 7;
  const textEditV1: RefV1Doc = {
    children: [
      {
        children: [{ text: 'ab!' }],
        id: 'c1',
        scope: 'public',
        tone: 'warning',
        type: 'callout',
      },
      {
        children: [{ text: 'cd' }],
        id: 'c2',
        scope: 'public',
        tone: 'warning',
        type: 'callout',
      },
    ],
  };
  const textChangeV1 = DocumentChange.between(joinBaseV1, textEditV1);
  const textChangeV2 = translateDocumentChangeWithSchemaLens({
    base: joinBaseV1,
    change: textChangeV1,
    lens: NESTED_V1_TO_V2_LENS,
    targetBase: customV2Base as unknown as JsonEditorValue,
  });
  const appliedCustom = textChangeV2.apply(
    customV2Base as unknown as JsonEditorValue
  ) as typeof customV2Base;

  assert.equal(appliedCustom.children[0].children[0].children[0].priority, 7);
  reached.targetBasePreserved = true;

  // #1 RecordCrdtState parity check (including put, patch, set members, and drop).
  const setRecordLens = composeSchemaLenses(
    renameRecordSet({ from: 'comments', to: 'threads' }),
    renameField({ from: 'body', recordSet: 'threads', to: 'content' }),
    renameField({ from: 'labels', recordSet: 'threads', to: 'tags' }),
    convertValue({
      backward: (v) => (v === 'closed' ? 'resolved' : v),
      field: 'status',
      forward: (v) => (v === 'resolved' ? 'closed' : v),
      recordSet: 'threads',
    }),
    defaultField({
      backward: 'elide-default',
      field: 'pinned',
      recordSet: 'threads',
      value: false,
    })
  );
  let crdt = createRecordCrdtState();

  crdt = applyRecordCrdtOp(crdt, {
    action: 'put',
    id: 'r1',
    record: { body: 'alpha', labels: ['bug'], status: 'resolved' },
    recordSet: 'comments',
    setFields: ['labels'],
    stamp: createRecordStamp(1, 'p1', 1),
  });
  crdt = applyRecordCrdtOp(crdt, {
    action: 'patch',
    delta: { add: { labels: ['urgent'] }, set: { body: 'beta' } },
    id: 'r1',
    recordSet: 'comments',
    stamp: createRecordStamp(2, 'p1', 2),
  });
  const translatedCrdt = translateRecordCrdtStateWithSchemaLens(
    crdt,
    setRecordLens
  );

  assert.deepEqual(materializeRecordCrdtState(translatedCrdt), {
    threads: {
      r1: {
        content: 'beta',
        pinned: false,
        status: 'closed',
        tags: ['bug', 'urgent'],
      },
    },
  });
  const invertedCrdt = translateRecordCrdtStateWithSchemaLens(
    translatedCrdt,
    invertSchemaLens(setRecordLens)
  );
  assert.deepEqual(materializeRecordCrdtState(invertedCrdt), {
    comments: {
      r1: { body: 'beta', labels: ['bug', 'urgent'], status: 'resolved' },
    },
  });

  // Explicit V4 patch_record + record-meta + defaultField backward modes + hidden wrapper siblings + explicit V4 join_nodes.
  const preserveLens = defaultField({
    backward: 'preserve',
    element: 'paragraph',
    field: 'tag',
    value: 'std',
  });
  assert.deepEqual(
    translateDocumentWithSchemaLens(
      {
        children: [
          {
            children: [{ text: 'x' }],
            id: 'p1',
            tag: 'custom',
            type: 'paragraph',
          },
        ],
      },
      invertSchemaLens(preserveLens)
    ),
    {
      children: [
        {
          children: [{ text: 'x' }],
          id: 'p1',
          tag: 'custom',
          type: 'paragraph',
        },
      ],
    }
  );

  // V4 patch_record step translation (forward + backward strip + record-meta).
  const v4RecordBase: JsonEditorValue = {
    children: [{ children: [{ text: 'r' }], id: 'p1', type: 'paragraph' }],
    records: {
      comments: { r1: { body: 'hello', labels: ['a'], status: 'open' } },
      [V4_RECORD_META_SET]: {
        [JSON.stringify(['comments', 'r1'])]: {
          baseWriteId: 'w1',
          fields: { body: 'w1', labels: 'w1', status: 'w1' },
        },
      },
    },
  };
  const v4RecordTarget = translateDocumentWithSchemaLens(
    v4RecordBase,
    setRecordLens
  );
  const v4RecordStepChange = createV4DocumentChange([
    {
      action: 'patch',
      delta: {
        add: { labels: ['b'] },
        set: { body: 'world', status: 'resolved' },
      },
      expectedWriteIds: { body: 'w1', labels: 'w1', status: 'w1' },
      id: 'r1',
      op: 'patch_record',
      recordSet: 'comments',
      writeId: 'w2',
    },
  ]);
  const v4RecordFwd = translateDocumentChangeWithSchemaLens({
    base: v4RecordBase,
    change: v4RecordStepChange,
    lens: setRecordLens,
    targetBase: v4RecordTarget,
  });
  const v4RecordSteps = getV4Steps(v4RecordFwd);
  assert.equal(v4RecordSteps?.length, 1);
  assert.equal(
    v4RecordSteps?.[0]?.op === 'patch_record' && v4RecordSteps[0].recordSet,
    'threads'
  );

  // Backward strip of defaultField in V4 set_props (v2 sets priority -> stripped for v1).
  const stripBackChange = translateDocumentChangeWithSchemaLens({
    base: joinV2Base,
    change: createV4DocumentChange([
      { id: 'c1', op: 'set_props', set: { priority: 5 } },
    ]),
    lens: NESTED_V2_TO_V1_LENS,
    targetBase: joinBaseV1,
  });
  assert.equal(stripBackChange.empty, true);

  // Explicit V4 join_nodes across wrapped siblings (forward wrap + reverse unwrap).
  const directJoinV1 = createV4DocumentChange([
    { op: 'join_nodes', source: 'c2', target: 'c1' },
  ]);
  const directJoinV2 = translateDocumentChangeWithSchemaLens({
    base: joinBaseV1,
    change: directJoinV1,
    lens: NESTED_V1_TO_V2_LENS,
    targetBase: joinV2Base,
  });
  checkCambriaLaw(
    'CAMBRIA_SQUARE_DIRECT_JOIN',
    directJoinV2.apply(joinV2Base),
    referenceTransformDoc(joinNextV1)
  );
  const directJoinBackV1 = translateDocumentChangeWithSchemaLens({
    base: joinV2Base,
    change: directJoinV2,
    lens: NESTED_V2_TO_V1_LENS,
    targetBase: joinBaseV1,
  });
  checkCambriaLaw(
    'CAMBRIA_SQUARE_DIRECT_JOIN_REV',
    directJoinBackV1.apply(joinBaseV1),
    joinNextV1
  );

  // Hidden wrapper sibling (caption inside admonition_inner) ignored cleanly on unwrap.
  const withCaptionV2: JsonEditorValue = {
    children: [
      {
        children: [
          {
            children: [
              {
                children: [{ text: 'ab' }],
                id: 'c1',
                priority: 1,
                scope: 'public',
                severity: 'warn',
                type: 'admonition',
              },
              {
                children: [{ text: 'cap' }],
                id: 'cap1',
                type: 'caption',
              },
            ],
            framed: true,
            id: deriveSchemaLensWrapperId('admonition_inner', 'c1'),
            type: 'admonition_inner',
          },
        ],
        id: deriveSchemaLensWrapperId(
          'admonition_outer',
          deriveSchemaLensWrapperId('admonition_inner', 'c1')
        ),
        outer: true,
        type: 'admonition_outer',
      },
    ],
  };
  const captionEditChange = createV4DocumentChange([
    { offset: 3, op: 'insert_text', target: 'cap1', text: '!' },
  ]);
  const captionUnwrapped = translateDocumentChangeWithSchemaLens({
    base: withCaptionV2,
    change: captionEditChange,
    lens: NESTED_V2_TO_V1_LENS,
  });
  assert.equal(captionUnwrapped.empty, true);

  // Stage-0 targetBase propagation check (defaultField at stage 0, wrap at stage 1).
  const stage0Lens = composeSchemaLenses(
    defaultField({
      backward: 'strip',
      element: 'callout',
      field: 'rank',
      value: 1,
    }),
    wrapNode({ element: 'callout', wrapper: 'box' })
  );
  const stage0V1: JsonEditorValue = {
    children: [{ children: [{ text: 'hi' }], id: 's1', type: 'callout' }],
  };
  const stage0V2Custom: JsonEditorValue = {
    children: [
      {
        children: [
          { children: [{ text: 'hi' }], id: 's1', rank: 42, type: 'callout' },
        ],
        id: 'custom_box',
        type: 'box',
      },
    ],
  };
  const stage0Edit = translateDocumentChangeWithSchemaLens({
    base: stage0V1,
    change: createV4DocumentChange([
      { offset: 2, op: 'insert_text', target: 's1', text: '!' },
    ]),
    lens: stage0Lens,
    targetBase: stage0V2Custom,
  });
  const stage0Applied = stage0Edit.apply(stage0V2Custom) as {
    children: Array<{ children: Array<{ rank: number }>; id: string }>;
  };
  assert.equal(stage0Applied.children[0].id, 'custom_box');
  assert.equal(stage0Applied.children[0].children[0].rank, 42);

  // Explicit { id, schema, identity } graph registration check.
  const manualGraph = defineSchemaLensGraph({
    edges: [{ from: 'a', lens: preserveLens, to: 'b' }],
    versions: [
      {
        id: 'a',
        identity: {
          fingerprint: 'id-fp-a',
          id: 'manual',
          kind: 'named',
          version: 1,
        },
        schema: 'wire-a',
      },
      {
        id: 'b',
        identity: {
          fingerprint: 'id-fp-b',
          id: 'manual',
          kind: 'named',
          version: 2,
        },
        schema: 'wire-b',
      },
    ],
  });
  assert.equal(
    manualGraph.version({
      fingerprint: 'id-fp-a',
      id: 'manual',
      kind: 'named',
      version: 1,
    })?.schema,
    'wire-a'
  );
};

// 3. Multi-Version SyncServer + #13 Composition + #7 LocalOplog + Work Count

const runSyncAndLocalInvariants = async (): Promise<void> => {
  const commentsV1 = definePlugin('inv:comments-v1', {
    schema: {
      records: {
        comments: defineRecordSet('comments', {
          fields: {
            body: property.string(),
            status: property.string({ default: 'open' }),
          },
          mutable: true,
        }),
      },
    },
  });
  const threadsV2 = definePlugin('inv:threads-v2', {
    schema: {
      records: {
        threads: defineRecordSet('threads', {
          fields: {
            content: property.string(),
            pinned: property.boolean({ default: false }),
            status: property.string({ default: 'open' }),
          },
          mutable: true,
        }),
      },
    },
  });
  const schemaV1 = defineEditorSchema('inv:v1', {
    elements: {
      callout: {
        content: schema.content.text({ default: 'text', min: 1 }),
        properties: {
          scope: property.string({ default: 'public' }),
          tone: property.string({ default: 'info' }),
        },
      },
      paragraph: {
        content: schema.content.text({ default: 'text', min: 1 }),
        properties: { scope: property.string({ default: 'public' }) },
      },
    },
    id: 'inv-evo',
    root: schema.content.types(['paragraph', 'callout'], {
      default: { type: 'paragraph' },
      min: 1,
    }),
    unknown: 'reject',
    version: 1,
  });
  const schemaV2 = defineEditorSchema('inv:v2', {
    elements: {
      admonition: {
        content: schema.content.text({ default: 'text', min: 1 }),
        properties: {
          priority: property.number({ default: 1 }),
          scope: property.string({ default: 'public' }),
          severity: property.string({ default: 'info' }),
        },
      },
      admonition_inner: {
        content: schema.content.type('admonition', {
          default: { type: 'admonition' },
          min: 1,
        }),
        properties: { framed: property.boolean({ default: true }) },
      },
      admonition_outer: {
        content: schema.content.type('admonition_inner', {
          default: { type: 'admonition_inner' },
          min: 1,
        }),
        properties: { outer: property.boolean({ default: true }) },
      },
      paragraph: {
        content: schema.content.text({ default: 'text', min: 1 }),
        properties: { scope: property.string({ default: 'public' }) },
      },
    },
    id: 'inv-evo',
    root: schema.content.types(['paragraph', 'admonition_outer'], {
      default: { type: 'paragraph' },
      min: 1,
    }),
    unknown: 'reject',
    version: 2,
  });

  const makeEdV1 = () =>
    createEditor({
      initialValue: [
        {
          children: [{ text: 'seed' }],
          id: 'p1',
          scope: 'public',
          type: 'paragraph',
        },
      ],
      plugins: [schemaV1, commentsV1],
    });
  const makeEdV2 = (initialValue?: ReadonlyArray<Record<string, unknown>>) =>
    createEditor({
      initialValue: (initialValue ?? [
        {
          children: [{ text: 'seed' }],
          id: 'p1',
          scope: 'public',
          type: 'paragraph',
        },
      ]) as never,
      plugins: [schemaV2, threadsV2],
    });

  const graph = defineSchemaLensGraph({
    edges: [{ from: 'v1', lens: NESTED_V1_TO_V2_LENS, to: 'v2' }],
    versions: [
      { createEditor: makeEdV1, id: 'v1' },
      { createEditor: () => makeEdV2(), id: 'v2' },
    ],
  });

  // Cycle rejection check.
  assert.throws(
    () =>
      defineSchemaLensGraph({
        edges: [
          {
            from: 'a',
            lens: renameField({ element: 'paragraph', from: 'x', to: 'y' }),
            to: 'b',
          },
          {
            from: 'b',
            lens: renameField({ element: 'paragraph', from: 'x', to: 'y' }),
            to: 'a',
          },
        ],
        versions: [
          { id: 'a', schema: 'fp-a' },
          { id: 'b', schema: 'fp-b' },
        ],
      }),
    SchemaLensError
  );

  // Live O(1) SyncServer upgrade + v1/v2 co-editing + #15 cursor fallback.
  const storage = memoryStorage();
  const auth = ({ token }: Readonly<{ token: string }>): SyncGrant => ({
    access: 'edit',
    actor: token || 'alice',
    decide: true,
  });
  const s1 = createSyncServer({
    authorize: auth,
    editor: makeEdV1,
    schemaLenses: graph,
    storage,
    unload: 'host',
  });
  await s1.update('r1', auth({ token: 'alice' }), (tx) => {
    tx.nodes.insert(
      {
        children: [{ text: 'alert' }],
        scope: 'public',
        tone: 'warning',
        type: 'callout',
      } as never,
      { at: [1] }
    );
  });
  const preHeader = await storage.peek('r1');
  const d1 = await s1.readProjectionDelta('r1', 'c1');
  if (!preHeader || !d1) throw new Error('Expected preHeader and d1');
  await storage.commitProjectionCursor('r1', 'c1', {
    epoch: d1.epoch,
    expectedSchema: preHeader.schema,
    expectedVersion: null,
    schema: preHeader.schema,
    version: d1.version,
  });

  const s2 = createSyncServer({
    authorize: auth,
    editor: () => makeEdV2(),
    schemaLenses: graph,
    storage,
    unload: 'host',
  });
  const edV2 = makeEdV2();
  const cV2 = await openSyncClient({
    actor: 'bob',
    editor: edV2,
    locks: createMemoryLocks(),
    room: 'r1',
    store: createMemoryOutboxStore(),
    transport: loopbackTransport(s2, { room: 'r1', token: 'bob' }),
  });
  await cV2.whenSynced();

  const postHeader = await storage.peek('r1');
  if (!postHeader) throw new Error('Expected postHeader');
  assert.equal(postHeader.epoch, preHeader.epoch);
  assert.equal(postHeader.schemaBoundaries?.length, 1);

  const d2 = await s2.readProjectionDelta('r1', 'c1');
  if (!d2) throw new Error('Expected d2');
  assert.equal(d2.kind, 'snapshot');

  const edV1 = makeEdV1();
  const cV1 = await openSyncClient({
    actor: 'alice',
    editor: edV1,
    locks: createMemoryLocks(),
    room: 'r1',
    store: createMemoryOutboxStore(),
    transport: loopbackTransport(s2, { room: 'r1', token: 'alice' }),
  });
  await cV1.whenSynced();
  edV1.update((tx) => {
    tx.text.insert('!', { at: { offset: 5, path: [1, 0] } });
  });
  await cV1.whenSynced();
  await cV2.whenSynced();
  const v2NestedText = (
    edV2.read.value().children[1] as {
      children: Array<{
        children: Array<{ children: Array<{ text: string }> }>;
      }>;
    }
  ).children[0].children[0].children[0].text;
  assert.equal(v2NestedText, 'alert!');
  cV1.destroy();
  cV2.destroy();
  reached.multiVersionSync = true;

  // #13 -> #18 security order check.
  const pubLens = defineLens({
    blocks: {
      prepareInsert: (b) => ({ ...b, scope: 'public' }),
      where: (b) => (b as { scope?: unknown }).scope !== 'internal',
    },
  });
  const sCompose = createSyncServer({
    authorize: ({ token }): SyncGrant => ({
      access: 'edit',
      actor: token,
      decide: token === 'host',
    }),
    editor: () =>
      makeEdV2([
        {
          children: [{ text: 'pub' }],
          id: 'p1',
          scope: 'public',
          type: 'paragraph',
        },
        {
          children: [{ text: 'TOP-SECRET' }],
          id: 'p2',
          scope: 'internal',
          type: 'paragraph',
        },
      ]),
    lens: (grant) => (grant.actor === 'host' ? null : pubLens),
    schemaLenses: graph,
    storage: memoryStorage(),
    unload: 'host',
  });
  const guestEd = makeEdV1();
  const guestClient = await openSyncClient({
    actor: 'guest',
    editor: guestEd,
    locks: createMemoryLocks(),
    room: 'r-sec',
    store: createMemoryOutboxStore(),
    transport: loopbackTransport(sCompose, { room: 'r-sec', token: 'guest' }),
  });
  await guestClient.whenSynced();
  assert.ok(!JSON.stringify(guestEd.read.value()).includes('TOP-SECRET'));
  guestClient.destroy();
  reached.grantSchemaCompose = true;

  // #7 LocalOplog out-of-order causal drain across schema versions.
  const baseDoc = {
    children: [
      {
        children: [{ text: 'seed' }],
        id: 'p1',
        scope: 'public',
        type: 'paragraph',
      },
    ],
  };
  const opV1 = createLocalOplog({
    docId: 'inv-local',
    editor: makeEdV1(),
    initialValue: baseDoc,
    schemaLenses: graph,
  });
  const opV2 = createLocalOplog({
    docId: 'inv-local',
    editor: makeEdV2(),
    initialValue: baseDoc,
    schemaLenses: graph,
  });
  const d1Next: JsonEditorValue = {
    children: [
      ...baseDoc.children,
      {
        children: [{ text: 'ab' }],
        id: 'c1',
        scope: 'public',
        tone: 'warning',
        type: 'callout',
      },
    ],
  };
  const d2Next: JsonEditorValue = {
    children: [
      ...baseDoc.children,
      {
        children: [{ text: 'ab!' }],
        id: 'c1',
        scope: 'public',
        tone: 'danger',
        type: 'callout',
      },
    ],
  };
  const e1 = opV1.commit(DocumentChange.between(baseDoc, d1Next));
  const e2 = opV1.commit(DocumentChange.between(d1Next, d2Next));
  const c1Bytes = await opV1.export({
    mode: 'updates-in-range',
    spans: [{ counter: e1.id.counter, len: 1, peer: e1.id.peer }],
  });
  const c2Bytes = await opV1.export({
    mode: 'updates-in-range',
    spans: [{ counter: e2.id.counter, len: 1, peer: e2.id.peer }],
  });
  const rPending = await opV2.importBatch([c2Bytes]);
  assert.equal(rPending.status, 'pending');
  const rDrained = await opV2.importBatch([c1Bytes]);
  assert.equal(rDrained.status, 'imported');
  assert.equal(
    (
      rDrained.document.children[1] as {
        children: Array<{
          children: Array<{
            children: Array<{ text: string }>;
            severity: string;
          }>;
        }>;
      }
    ).children[0].children[0].severity,
    'critical'
  );
  reached.localOplogOutOfOrder = true;
};

// 4. Deterministic Work-Count Scaling Check (O(touched), not O(N))

const runWorkCountScalingCheck = (): void => {
  const buildDoc = (count: number, editedText?: string): JsonEditorValue => ({
    children: Array.from({ length: count }, (_, i) => ({
      children: [
        {
          text: i === 0 && editedText !== undefined ? editedText : `block ${i}`,
        },
      ],
      id: `b${i}`,
      scope: 'public',
      tone: 'warning',
      type: 'callout',
    })),
  });

  const smallBase = buildDoc(10);
  const smallNext = buildDoc(10, 'block 0 edited');
  const largeBase = buildDoc(120);
  const largeNext = buildDoc(120, 'block 0 edited');

  const smallTranslated = translateDocumentChangeWithSchemaLens({
    base: smallBase,
    change: DocumentChange.between(smallBase, smallNext),
    lens: NESTED_V1_TO_V2_LENS,
  });
  const largeTranslated = translateDocumentChangeWithSchemaLens({
    base: largeBase,
    change: DocumentChange.between(largeBase, largeNext),
    lens: NESTED_V1_TO_V2_LENS,
  });

  const smallSteps = getV4Steps(smallTranslated)?.length ?? 0;
  const largeSteps = getV4Steps(largeTranslated)?.length ?? 0;

  assert.equal(smallSteps, 1);
  assert.equal(largeSteps, smallSteps);
  reached.workCountO1 = true;
};

const main = async (): Promise<void> => {
  runCalibrations();
  runCambriaProperties();
  await runSyncAndLocalInvariants();
  runWorkCountScalingCheck();

  for (const [key, value] of Object.entries(reached)) {
    assertReached(key, value);
  }

  console.log(
    JSON.stringify({
      light: isLight,
      ok: true,
      reached,
      seed,
    })
  );
};

await main();
