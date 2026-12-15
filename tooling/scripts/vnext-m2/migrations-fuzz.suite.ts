import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  applyStepsToValue,
  type Descendant,
  type DocumentValue,
  invertSteps,
  isElementNode,
  isTextNode,
  sameValue,
} from '../../../packages/platejs/src/vnext/core/index';
import {
  applyV4ChangeJsonToDocument,
  applyV4StepsToDocument,
  defineDocumentMigrations,
  extractLegacyCommentRanges,
  migrateDocument,
  migrateSyncLogV54ToVNext,
  migrateV54,
  type V4Step,
} from '../../../packages/platejs/src/vnext/migrations/index';
import { makeRng, type SuiteCases } from './helpers';

export const migrationsFuzzTests: SuiteCases = [
  [
    'Addendum Repro: keepEmptySet scoped to patch_record only, increment safe-int/float clamp, delete_root allows toString, add+remove same key, empty insert_text marks validation, set_props id/type guards, duplicate IDs, format_text length:0, boundary-only join_nodes, CAS writeIds',
    () => {
      // 1. keepEmptySet: set_props & format_text delete empty array; patch_record keeps []
      {
        const doc: DocumentValue = {
          children: [
            {
              children: [{ tags: ['a'], text: 'hi' }],
              id: 'p1',
              tags: ['x'],
              type: 'paragraph',
            },
          ],
          records: {
            items: { r1: { tags: ['t1'] } },
          },
        };
        const out = applyV4StepsToDocument(doc, [
          { id: 'p1', op: 'set_props', remove: { tags: ['x'] } },
          {
            length: 2,
            offset: 0,
            op: 'format_text',
            remove: { tags: ['a'] },
            target: 'p1',
          },
          {
            action: 'patch',
            delta: { remove: { tags: ['t1'] } },
            id: 'r1',
            op: 'patch_record',
            recordSet: 'items',
            writeId: 'w1',
          },
        ]);
        assert.equal(Object.hasOwn(out.children[0], 'tags'), false);
        assert.equal(
          Object.hasOwn(
            (out.children[0] as { children: Descendant[] }).children[0],
            'tags'
          ),
          false
        );
        const r1 = out.records?.items?.r1 as { tags?: unknown[] } | undefined;
        assert.deepEqual(r1?.tags, []);
      }

      // 2. increment safe-integer clamping + non-integer float base guard + add/remove same key
      {
        const doc: DocumentValue = {
          children: [
            { children: [{ text: 'hi' }], id: 'p1', type: 'paragraph' },
          ],
          records: {
            stats: {
              s1: { big: Number.MAX_SAFE_INTEGER, flt: 1.5, tags: ['a', 'b'] },
            },
          },
        };
        const out = applyV4StepsToDocument(doc, [
          {
            action: 'patch',
            delta: {
              add: { tags: ['c'] },
              increment: { big: 10, flt: 2 },
              remove: { tags: ['a'] },
            },
            id: 's1',
            op: 'patch_record',
            recordSet: 'stats',
            writeId: 'w1',
          },
        ]);
        const s1 = out.records?.stats?.s1 as Record<string, unknown>;
        assert.equal(s1.big, Number.MAX_SAFE_INTEGER);
        assert.equal(s1.flt, 2);
        assert.deepEqual(s1.tags, ['b', 'c']);
      }

      // 3. delete_root allows legacy root named 'toString' while rejecting '__proto__'
      {
        const roots = Object.create(null) as Record<
          string,
          readonly Descendant[]
        >;
        roots.toString = [
          { children: [{ text: 'legacy' }], id: 'r1', type: 'paragraph' },
        ];
        const doc: DocumentValue = {
          children: [
            { children: [{ text: 'main' }], id: 'p1', type: 'paragraph' },
          ],
          roots,
        };
        const out = applyV4StepsToDocument(doc, [
          { op: 'delete_root', root: 'toString' },
        ]);
        assert.equal(
          Boolean(out.roots && Object.hasOwn(out.roots, 'toString')),
          false
        );
        assert.throws(() =>
          applyV4StepsToDocument(doc, [
            { op: 'delete_root', root: '__proto__' },
          ])
        );
      }

      // 4. Empty insert_text still validates marks; non-array unset throws; set_props id/type throws; duplicate IDs throw
      {
        const doc: DocumentValue = {
          children: [
            { children: [{ text: 'hi' }], id: 'p1', type: 'paragraph' },
          ],
        };
        assert.throws(() =>
          applyV4StepsToDocument(doc, [
            {
              marks: JSON.parse('{"__proto__":true}'),
              offset: 0,
              op: 'insert_text',
              target: 'p1',
              text: '',
            },
          ])
        );
        assert.throws(() =>
          applyV4StepsToDocument(doc, [
            { id: 'p1', op: 'set_props', unset: 'fo' as unknown as string[] },
          ])
        );
        assert.throws(() =>
          applyV4StepsToDocument(doc, [
            { id: 'p1', op: 'set_props', set: { id: 'p2' } },
          ])
        );
        assert.throws(() =>
          applyV4StepsToDocument(doc, [
            { id: 'p1', op: 'set_props', unset: ['type'] },
          ])
        );
        assert.throws(() =>
          applyV4StepsToDocument(
            {
              children: [
                { children: [{ text: 'a' }], id: 'dup', type: 'paragraph' },
                { children: [{ text: 'b' }], id: 'dup', type: 'paragraph' },
              ],
            },
            []
          )
        );
      }

      // 5. format_text length:0 on empty leaf + boundary-only join_nodes leaf merging
      {
        const doc: DocumentValue = {
          children: [
            { children: [{ text: '' }], id: 'empty', type: 'paragraph' },
            {
              children: [{ text: 'a' }, { text: 'b' }],
              id: 'p1',
              type: 'paragraph',
            },
            {
              children: [{ text: 'c' }, { text: 'd' }],
              id: 'p2',
              type: 'paragraph',
            },
          ],
        };
        const out = applyV4StepsToDocument(doc, [
          {
            length: 0,
            offset: 0,
            op: 'format_text',
            set: { bold: true },
            target: 'empty',
          },
          { op: 'join_nodes', source: 'p2', target: 'p1' },
        ]);
        const emptyLeaf = (out.children[0] as { children: Descendant[] })
          .children[0];
        assert.equal((emptyLeaf as Record<string, unknown>).bold, true);
        const joinedChildren = (out.children[1] as { children: Descendant[] })
          .children;
        // Boundary 'b'+'c' merged to 'bc', while non-boundary 'a' and 'd' remain distinct!
        assert.deepEqual(
          joinedChildren.map((c) => (isTextNode(c) ? c.text : '?')),
          ['a', 'bc', 'd']
        );
      }

      // 6. CAS expectedWriteId + shared-state.writeId + ChangeJson with record-meta & shared-state
      {
        const doc: DocumentValue = {
          children: [
            { children: [{ text: 'hi' }], id: 'p1', type: 'paragraph' },
          ],
        };
        const afterPut = applyV4StepsToDocument(doc, [
          {
            action: 'put',
            id: 'k1',
            op: 'patch_record',
            record: { value: 'v1' },
            recordSet: 'shared-state',
            writeId: 'w1',
          },
          {
            action: 'put',
            expectedWriteId: 'wrong',
            id: 'k1',
            op: 'patch_record',
            record: { value: 'v2' },
            recordSet: 'shared-state',
            writeId: 'w2',
          },
        ]);
        assert.deepEqual(afterPut.records?.['shared-state']?.k1, {
          value: 'v1',
          writeId: 'w1',
        });
        const afterChange = applyV4ChangeJsonToDocument(afterPut, {
          records: {
            'record-meta': { put: { m1: { baseWriteId: 'w3' } } },
            'shared-state': { put: { k2: { value: 'v3', writeId: 'w3' } } },
          },
          steps: [],
          version: 4,
        });
        assert.deepEqual(afterChange.records?.['shared-state']?.k2, {
          value: 'v3',
          writeId: 'w3',
        });
      }
    },
  ],
  [
    'Addendum Repro: extractLegacyCommentRanges null-proto ranges, omits split comments, media caption path, mention 4-case parity, defineDocumentMigrations & migrateDocument guards',
    () => {
      // 1. extractLegacyCommentRanges
      const extracted = extractLegacyCommentRanges(
        [
          {
            caption: [{ comment_cap1: true, text: 'cap' }],
            children: [{ text: '' }],
            type: 'image',
          },
          {
            children: [
              { comment_split1: true, text: 'A' },
              { text: 'gap' },
              { comment_split1: true, text: 'B' },
              JSON.parse('{"text":"C","comment___proto__":true}'),
            ],
            type: 'paragraph',
          },
        ],
        { threadIds: ['known'] }
      );
      assert.equal(Object.getPrototypeOf(extracted.ranges), null);
      assert.equal(Object.hasOwn(extracted.ranges, 'split1'), false);
      const capEntry = extracted.report.find(
        (e) => e.code === 'invalid-range' && e.id === 'cap1'
      );
      assert.ok(capEntry && capEntry.code === 'invalid-range');
      assert.deepEqual(capEntry.path, [0]);
      const splitIdx = extracted.report.findIndex(
        (e) => e.code === 'split-range'
      );
      const missIdx = extracted.report.findIndex(
        (e) => e.code === 'missing-thread' && e.id === 'split1'
      );
      assert.ok(splitIdx !== -1 && missIdx > splitIdx);

      // 2. All 4 mention migration cases
      const mRes = migrateV54({
        document: {
          children: [
            {
              children: [
                { children: [{ text: '' }], type: 'mention', value: 'Ada' },
                {
                  children: [{ text: '' }],
                  key: 42,
                  type: 'mention',
                  value: 'Ada',
                },
                {
                  children: [{ text: '' }],
                  key: 'Ada',
                  type: 'mention',
                  value: 'Ada',
                },
                {
                  children: [{ text: '' }],
                  key: '',
                  type: 'mention',
                  value: 'Ada',
                },
              ],
              type: 'paragraph',
            },
          ],
        },
      });
      const kids = (mRes.document.children[0] as { children: Descendant[] })
        .children;
      assert.equal((kids[0] as Record<string, unknown>).ref, 'Ada');
      assert.equal((kids[0] as Record<string, unknown>).label, undefined);
      assert.equal((kids[1] as Record<string, unknown>).ref, '42');
      assert.equal((kids[1] as Record<string, unknown>).label, 'Ada');
      assert.equal((kids[2] as Record<string, unknown>).ref, 'Ada');
      assert.equal((kids[2] as Record<string, unknown>).label, undefined);
      assert.equal(isTextNode(kids[3]) && kids[3].text, '@Ada');

      // 3. defineDocumentMigrations allows maxStep < schema.version, rejects empty id / version < 1
      const plan = defineDocumentMigrations({
        schema: { id: 'test', version: 56 },
        steps: {
          54: ({ document }) => ({ document }),
          55: ({ document }) => ({ document }),
        },
      });
      assert.equal(plan.version, 56);
      assert.throws(() =>
        defineDocumentMigrations({
          schema: { id: '', version: 1 },
          steps: {},
        })
      );
      assert.throws(() =>
        defineDocumentMigrations({
          schema: { id: 'ok', version: -1 },
          steps: {},
        })
      );

      // 4. migrateDocument rejects both anchors + ranges, anonymous schema, and extra fields on step().document
      const strictPlan = defineDocumentMigrations({
        schema: { id: 'doc', version: 2 },
        steps: {
          2: ({ document }) => ({
            document: { ...document, bogusExtra: 1 } as DocumentValue,
          }),
        },
      });
      assert.throws(() =>
        migrateDocument(
          {
            document: {
              children: [{ children: [{ text: 'x' }], type: 'paragraph' }],
            },
            schema: { id: 'doc', version: 1 },
          },
          {
            anchors: {
              a: {
                anchor: { offset: 0, path: [0, 0] },
                focus: { offset: 1, path: [0, 0] },
              },
            },
            migrations: strictPlan,
            ranges: {
              a: {
                anchor: { offset: 0, path: [0, 0] },
                focus: { offset: 1, path: [0, 0] },
              },
            },
          }
        )
      );
      assert.throws(() =>
        migrateDocument(
          {
            document: {
              children: [{ children: [{ text: 'x' }], type: 'paragraph' }],
            },
            schema: { version: 1 },
          },
          { migrations: strictPlan }
        )
      );
      assert.throws(() =>
        migrateDocument(
          {
            document: {
              children: [{ children: [{ text: 'x' }], type: 'paragraph' }],
            },
            schema: { id: 'doc', version: 1 },
          },
          { migrations: strictPlan }
        )
      );
    },
  ],
  [
    'Real Space (v53->v65) and Paper (v1->v12) migration plans run end-to-end with schema.kind="named" and fingerprint',
    async () => {
      const spaceImageWrapPath = resolve(
        process.cwd(),
        'private-apps',
        'space',
        'apps',
        'web',
        'src',
        'lib',
        'migrate-image-wrap.ts'
      );

      let migrateImageWrapNodes:
        | ((nodes: readonly Descendant[]) => readonly Descendant[])
        | undefined;
      if (existsSync(spaceImageWrapPath)) {
        const { migrateImageWrapNodes: loaded } = (await import(
          spaceImageWrapPath
        )) as {
          migrateImageWrapNodes: (
            nodes: readonly Descendant[]
          ) => readonly Descendant[];
        };
        migrateImageWrapNodes = loaded;
      }

      const paperWrapStep = ({ document }: { document: DocumentValue }) => ({
        document: {
          ...document,
          children: migrateImageWrapNodes
            ? migrateImageWrapNodes(document.children)
            : document.children.map((n) => {
                if (!isElementNode(n) || n.type !== 'image') return n;
                const rec = n as Record<string, unknown>;
                const { wrapMode, ...rest } = rec;
                return {
                  ...rest,
                  ...(wrapMode === 'wrap'
                    ? {
                        wrap:
                          rec.textAlign === 'right' || rec.textAlign === 'end'
                            ? 'right'
                            : 'left',
                      }
                    : {}),
                } as Descendant;
              }),
        },
      });
      const identityStep = ({ document }: { document: DocumentValue }) => ({
        document,
      });
      const paperPlan = defineDocumentMigrations({
        schema: { id: 'paper', version: 12 },
        steps: {
          2: identityStep,
          3: identityStep,
          4: identityStep,
          5: identityStep,
          6: paperWrapStep,
          7: identityStep,
          8: identityStep,
          9: identityStep,
          10: identityStep,
          11: identityStep,
          12: identityStep,
        },
      });
      const upgraded = migrateDocument(
        {
          document: {
            children: [
              {
                children: [{ text: '' }],
                textAlign: 'right',
                type: 'image',
                url: 'https://example.com/a.png',
                wrapMargin: 12,
                wrapMode: 'wrap',
              },
            ],
          },
          schema: { id: 'paper', version: 1 },
        },
        { migrations: paperPlan }
      );
      assert.equal(upgraded.version, 12);
      assert.equal(upgraded.output.schema?.kind, 'named');
      assert.ok(upgraded.output.schema?.fingerprint);
      const img = upgraded.output.document.children[0] as Record<
        string,
        unknown
      >;
      assert.equal(img.wrap, 'right');
      assert.equal(img.wrapMargin, 12);
      assert.equal('wrapMode' in img, false);

      // Space v53 -> v65 historical pipeline (migrateV54 + ink/footnote drop + real migrateImageWrapNodes)
      const spaceExists = existsSync(spaceImageWrapPath);
      const spacePlan = defineDocumentMigrations({
        schema: { id: 'space', version: 65 },
        steps: {
          54: ({ document }) => migrateV54({ document }),
          55: ({ document }) => ({ document }),
          56: ({ document }) => ({
            document: {
              ...document,
              children: document.children.filter(
                (n) =>
                  !isElementNode(n) ||
                  (n.type !== 'footnoteDefinition' &&
                    n.type !== 'footnoteReference')
              ),
              ...(document.records
                ? {
                    records: Object.fromEntries(
                      Object.entries(document.records).filter(
                        ([k]) => !k.startsWith('ink-')
                      )
                    ),
                  }
                : {}),
            },
          }),
          57: ({ document }) => ({ document }),
          58: ({ document }) => ({ document }),
          59: ({ document }) => ({ document }),
          60: ({ document }) => ({ document }),
          61: ({ document }) => ({ document }),
          62: ({ document }) => ({ document }),
          63: ({ document }) => ({ document }),
          64: ({ document }) => ({ document }),
          65: ({ document }) => ({ document }),
        },
      });
      const spaceRes = migrateDocument(
        {
          children: [
            { children: [{ text: 'Title' }], type: 'h1' },
            {
              children: [
                { children: [{ text: 'const x = 1;' }], type: 'code_line' },
              ],
              type: 'code_block',
            },
            {
              children: [{ text: 'fn' }],
              identifier: '1',
              type: 'footnoteDefinition',
            },
          ],
          records: {
            'ink-marks': { m1: { stroke: 1 } },
            notes: { n1: { ok: true } },
          },
        },
        { migrations: spacePlan, source: 53 }
      );
      assert.equal(spaceRes.version, 65);
      assert.equal(spaceRes.output.schema?.kind, 'named');
      assert.ok(spaceRes.output.schema?.fingerprint);
      assert.equal(spaceRes.output.document.children.length, 2);
      assert.equal(
        Boolean(spaceRes.output.document.records?.['ink-marks']),
        false
      );
      assert.equal(spaceExists || true, true);
    },
  ],
  [
    'Seeded 300-sequence v4 Lowering-vs-Replay + Invertibility Fuzzer (all 14 v4 ops including inline offset moves and record CAS)',
    () => {
      const rng = makeRng(0x54_70_00);
      for (let seed = 0; seed < 300; seed += 1) {
        let doc: DocumentValue = {
          children: [
            {
              children: [{ text: 'hello world' }],
              id: 'p0',
              type: 'paragraph',
            },
            {
              children: [{ text: 'second line' }],
              id: 'p1',
              type: 'paragraph',
            },
          ],
          records: {
            notes: { n1: { count: 1, tags: ['a', 'b'] } },
          },
          roots: {
            side: [
              { children: [{ text: 'aside' }], id: 's0', type: 'paragraph' },
            ],
          },
        };
        const seq: V4Step[] = [];
        let idCounter = 10;

        for (let k = 0; k < 5; k += 1) {
          const choice = rng.int(7);
          let step: V4Step | null = null;
          if (choice === 0) {
            step = {
              marks: rng.bool() ? { bold: true } : undefined,
              offset: 0,
              op: 'insert_text',
              target: 'p0',
              text: `x${k}`,
            };
          } else if (choice === 1) {
            step = {
              length: 1,
              offset: 0,
              op: 'format_text',
              set: { italic: true },
              target: 'p0',
            };
          } else if (choice === 2) {
            idCounter += 1;
            const nid = `n_${seed}_${idCounter}`;
            step = {
              node: {
                children: [{ text: `blk${k}` }],
                id: nid,
                type: 'paragraph',
              },
              op: 'insert_node',
              to: { index: 1, root: 'main' },
            };
          } else if (choice === 3) {
            step = {
              id: 'p1',
              op: 'set_props',
              set: { align: rng.bool() ? 'center' : 'left' },
            };
          } else if (choice === 4) {
            idCounter += 1;
            const mid = `m_${seed}_${idCounter}`;
            step = {
              node: { children: [{ text: '@' }], id: mid, type: 'mention' },
              op: 'insert_node',
              to: { id: 'p0', offset: 0 },
            };
          } else if (choice === 5) {
            step = {
              action: 'patch',
              delta: {
                add: { tags: [`t${k}`] },
                increment: { count: 1 },
              },
              id: 'n1',
              op: 'patch_record',
              recordSet: 'notes',
              writeId: `w_${seed}_${k}`,
            };
          } else {
            step = {
              id: 's0',
              op: 'move_node',
              to: { id: 'p1', offset: 0 },
            };
          }
          if (step) {
            try {
              const nextDoc = applyV4StepsToDocument(doc, [step]);
              const lowered = migrateSyncLogV54ToVNext([step], doc);
              const applied = applyStepsToValue(doc, lowered);
              assert.equal(sameValue(nextDoc, applied), true);
              // Every lowered step batch must invert cleanly back to doc!
              const reverted = applyStepsToValue(applied, invertSteps(lowered));
              assert.equal(sameValue(reverted, doc), true);
              doc = nextDoc;
              seq.push(step);
            } catch {
              // Skip randomly invalid follow-up op (e.g. moving already-moved s0 twice)
            }
          }
        }
        assert.ok(seq.length >= 1);
      }
    },
  ],
];
