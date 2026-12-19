import assert from 'node:assert/strict';

import {
  applyStepsToValue,
  definePlugin,
  type DocumentValue,
} from '../../../packages/platejs/src/core/index';
import { ParagraphPlugin } from '../../../packages/platejs/src/features/basic/index';
import {
  applyV4StepsToDocument,
  defineDocumentMigrations,
  extractLegacyCommentRanges,
  migrateDocument,
  migrateSyncLogV54ToVNext,
  migrateV54,
  migrateV54ToVNext,
  type V4Step,
} from '../../../packages/platejs/src/migrations/index';
import { must, p, type SuiteCases, textOf } from './helpers';

export const migrationsTests: SuiteCases = [
  [
    'Single v4 lowering engine lowers ALL 14 real v4 ops accurately (applyStepsToValue === applyV4StepsToDocument)',
    () => {
      const baseDoc: DocumentValue = {
        children: [
          {
            children: [{ text: 'Hello ' }, { bold: true, text: 'World' }],
            id: 'p1',
            tags: ['a', 'b'],
            type: 'paragraph',
          },
          { children: [{ text: 'Second block' }], id: 'p2', type: 'paragraph' },
          { children: [{ text: 'Third block' }], id: 'p3', type: 'paragraph' },
        ],
      };
      const v4Steps: V4Step[] = [
        { length: 4, offset: 4, op: 'delete_text', target: 'p1' },
        { offset: 4, op: 'insert_text', target: 'p1', text: 'o ' },
        {
          marks: { italic: true },
          offset: 0,
          op: 'insert_text',
          target: 'p2',
          text: '>>',
        },
        {
          length: 4,
          offset: 0,
          op: 'format_text',
          set: { underline: true },
          target: 'p1',
        },
        {
          add: { tags: ['c'] },
          id: 'p1',
          op: 'set_props',
          remove: { tags: ['a'] },
          set: { align: 'right' },
        },
        {
          node: { children: [{ text: '@alice' }], id: 'm1', type: 'mention' },
          op: 'insert_node',
          to: { id: 'p2', offset: 2 },
        },
        {
          length: 6,
          node: {
            children: [],
            id: 'lnk1',
            type: 'link',
            url: 'https://platejs.org',
          },
          offset: 3,
          op: 'wrap_inline',
          target: 'p2',
        },
        { id: 'lnk1', op: 'unwrap_inline', parent: 'p2' },
        { at: 5, id: 'p3', newId: 'p3b', op: 'split_node' },
        { op: 'join_nodes', source: 'p3b', target: 'p3' },
        { id: 'p3', op: 'move_node', to: { index: 0, root: 'main' } },
        {
          node: { children: [{ text: 'Temp' }], id: 'tmp1', type: 'paragraph' },
          op: 'insert_node',
          to: { index: 3, root: 'main' },
        },
        { id: 'tmp1', op: 'remove_node' },
        { op: 'create_root', root: 'footnotes' },
        { op: 'delete_root', root: 'footnotes' },
        {
          action: 'put',
          id: 'c1',
          op: 'patch_record',
          record: { body: 'ok', count: 1, tags: ['x'] },
          recordSet: 'comments',
          writeId: 'w1',
        },
        {
          action: 'patch',
          delta: { increment: { count: 2 }, remove: { tags: ['x'] } },
          id: 'c1',
          op: 'patch_record',
          recordSet: 'comments',
          writeId: 'w2',
        },
      ];

      const lowered = migrateSyncLogV54ToVNext(v4Steps, baseDoc);
      const viaSteps = applyStepsToValue(baseDoc, lowered);
      const viaDirect = applyV4StepsToDocument(baseDoc, v4Steps);
      assert.deepEqual(viaSteps, viaDirect);
      assert.equal(textOf({ children: [viaSteps.children[1]] }), 'Hello rld');
      const c1 = must(viaSteps.records?.comments?.c1, 'c1 record') as Record<
        string,
        unknown
      >;
      assert.deepEqual(c1.tags, []);
      assert.equal(c1.count, 3);

      assert.throws(() =>
        migrateSyncLogV54ToVNext([{ op: 'bogus_v4_op' }], baseDoc)
      );
    },
  ],
  [
    'Third-eye Repro: blocks global Object.prototype.toString pollution, __proto__ record id, absent-record zombie patch, and plain insert_text marks',
    () => {
      const doc: DocumentValue = {
        children: [
          { children: [{ bold: true, text: 'Hi' }], id: 'p1', type: 'p' },
        ],
      };

      // 1. Global Object.prototype.toString pollution must throw and leave Object.prototype clean
      assert.throws(() =>
        applyV4StepsToDocument(doc, [
          {
            action: 'put',
            id: 'pwned',
            op: 'patch_record',
            record: { evil: 1 },
            recordSet: 'toString',
            writeId: 'w1',
          },
        ])
      );
      assert.equal(
        (Object.prototype.toString as unknown as Record<string, unknown>).pwned,
        undefined
      );

      // 2. id: '__proto__' must throw and not pollute Object.prototype
      assert.throws(() =>
        applyV4StepsToDocument(doc, [
          {
            action: 'put',
            id: '__proto__',
            op: 'patch_record',
            record: { isAdmin: true },
            recordSet: 'comments',
            writeId: 'w1',
          },
        ])
      );
      assert.equal(({} as Record<string, unknown>).isAdmin, undefined);

      // 3. Patching absent/deleted record is a strict no-op (no zombie resurrection)
      const afterAbsentPatch = applyV4StepsToDocument(doc, [
        {
          action: 'patch',
          delta: { set: { x: 1 } },
          id: 'ghost',
          op: 'patch_record',
          recordSet: 'comments',
          writeId: 'w1',
        },
      ]);
      assert.equal(afterAbsentPatch.records?.comments?.ghost, undefined);

      // 4. Plain insert_text uses {} marks instead of inheriting bold from offset - 1
      const afterInsert = applyV4StepsToDocument(doc, [
        { offset: 2, op: 'insert_text', target: 'p1', text: '!' },
      ]);
      assert.deepEqual(
        (afterInsert.children[0] as { children: unknown[] }).children,
        [{ bold: true, text: 'Hi' }, { text: '!' }]
      );

      // 5. Reserved recordSets, NUL writeId, invalid increment, duplicate delta keys rejected
      for (const badStep of [
        {
          action: 'put',
          id: 'r1',
          op: 'patch_record',
          record: { a: 1 },
          recordSet: 'record-meta',
          writeId: 'w1',
        },
        {
          action: 'put',
          id: 'r1',
          op: 'patch_record',
          record: { a: 1 },
          recordSet: 'authored-alice',
          writeId: 'w1',
        },
        {
          action: 'patch',
          delta: { set: { value: 1 } },
          id: 'r1',
          op: 'patch_record',
          recordSet: 'shared-state',
          writeId: 'w1',
        },
        {
          action: 'put',
          id: 'r1',
          op: 'patch_record',
          record: { a: 1 },
          recordSet: 'comments',
          writeId: 'bad\u0000id',
        },
        {
          action: 'patch',
          delta: { set: { x: 1 }, unset: ['x'] },
          id: 'r1',
          op: 'patch_record',
          recordSet: 'comments',
          writeId: 'w1',
        },
      ] as unknown as V4Step[]) {
        assert.throws(() => applyV4StepsToDocument(doc, [badStep]));
      }
    },
  ],
  [
    'Third-eye Repro: migrateV54 sanitizes XSS URLs/CSS, maps hr -> horizontalRule and flattens code_block -> codeBlock by default, respects target plugins',
    () => {
      const jsScheme = ['java', 'script:'].join('');
      const xssInput = {
        document: {
          children: [
            {
              children: [
                { text: 'Click ' },
                {
                  children: [{ text: 'here' }],
                  type: 'a',
                  url: `${jsScheme}alert(1)`,
                },
                {
                  color: 'expression(alert(1))',
                  text: ' safe',
                },
              ],
              id: 'p1',
              type: 'p',
            },
            {
              alt: 'diagram',
              children: [{ text: '' }],
              id: 'img1',
              type: 'img',
              url: `${jsScheme}evil()`,
            },
            { children: [{ text: '' }], id: 'hr1', type: 'hr' },
            {
              children: [
                { children: [{ text: 'line1' }], type: 'code_line' },
                { children: [{ text: 'line2' }], type: 'code_line' },
              ],
              id: 'cb1',
              type: 'code_block',
            },
          ],
        },
      };

      const res = migrateV54(xssInput);
      const kids = res.document.children as Array<Record<string, unknown>>;

      // Link with javascript: URL unwrapped to plain text preserving label
      assert.equal(
        textOf({ children: [res.document.children[0]] }),
        'Click here safe'
      );
      const p1Leaves = kids[0].children as Array<Record<string, unknown>>;
      assert.equal(
        p1Leaves.some((n) => n.type === 'link'),
        false
      );
      assert.equal(
        p1Leaves.some((n) => n.color !== undefined),
        false
      );

      // Unsafe media downgraded to paragraph with alt text
      assert.equal(kids[1].type, 'paragraph');
      assert.equal(textOf({ children: [res.document.children[1]] }), 'diagram');

      // hr maps to canonical 'horizontalRule' by default
      assert.equal(kids[2].type, 'horizontalRule');

      // code_block flattens code_line children to canonical 'codeBlock'
      assert.equal(kids[3].type, 'codeBlock');
      assert.deepEqual(kids[3].children, [{ text: 'line1\nline2' }]);

      // When target plugins explicitly declare custom node types, migrateV54 maps to them
      const resCustom = migrateV54({
        ...xssInput,
        plugins: [
          ParagraphPlugin,
          definePlugin({ key: 'codeBlock', node: { type: 'code-block' } }),
          definePlugin({ key: 'horizontalRule', node: { type: 'hr' } }),
        ],
      });
      const customKids = resCustom.document.children as Array<
        Record<string, unknown>
      >;
      assert.equal(customKids[2].type, 'hr');
      assert.equal(customKids[3].type, 'code-block');
    },
  ],
  [
    'Space historical SPACE_MIGRATION_STEPS (54..65), extractLegacyCommentRanges, mention/roots, and schema.fingerprint',
    () => {
      const identity = ({ document }: { document: DocumentValue }) => ({
        document,
      });
      const dropInkAndFootnotes = ({
        document,
      }: {
        document: DocumentValue;
      }) => {
        const keptRecords = document.records
          ? Object.fromEntries(
              Object.entries(document.records).filter(
                ([k]) => !k.startsWith('ink-')
              )
            )
          : undefined;
        return {
          document: {
            ...document,
            children: document.children.filter(
              (n) => !('type' in n && n.type === 'footnoteDefinition')
            ),
            ...(keptRecords && Object.keys(keptRecords).length > 0
              ? { records: keptRecords }
              : {}),
          },
        };
      };
      const migrateImageWrap = ({ document }: { document: DocumentValue }) => ({
        document: {
          ...document,
          children: document.children.map((n) => {
            if ('type' in n && n.type === 'image' && 'wrapMode' in n) {
              const { wrapMode: _, ...rest } = n as Record<string, unknown>;
              return {
                ...rest,
                wrap: 'left',
              } as unknown as DocumentValue['children'][number];
            }
            return n;
          }),
        },
      });

      const spaceMigrations = defineDocumentMigrations({
        plugins: [
          ParagraphPlugin,
          definePlugin({ key: 'codeBlock' }),
          definePlugin({ key: 'mention' }),
          definePlugin({ key: 'image' }),
          definePlugin({ key: 'footnote' }),
          definePlugin({ key: 'footnoteDefinition' }),
        ],
        schema: { id: 'space', version: 65 },
        steps: {
          54: migrateV54,
          55: identity,
          56: dropInkAndFootnotes,
          57: identity,
          58: identity,
          59: identity,
          60: migrateImageWrap,
          61: identity,
          62: identity,
          63: identity,
          64: identity,
          65: identity,
        },
      });

      const stored = {
        document: {
          children: [
            {
              children: [
                { text: 'Hi ' },
                {
                  children: [{ text: '' }],
                  key: 'u:1',
                  type: 'mention',
                  value: 'Alice',
                },
                { comment: true, comment_c1: true, text: ' noted' },
              ],
              id: 'b1',
              type: 'p',
            },
            {
              children: [{ text: 'fn' }],
              id: 'fn1',
              type: 'footnoteDefinition',
            },
            {
              children: [{ text: '' }],
              id: 'img1',
              type: 'img',
              url: 'https://cdn.example/a.png',
              wrapMode: 'wrap',
            },
          ],
          records: {
            comments: { c1: { body: 'keep' } },
            'ink-marks': { m1: { stroke: [] } },
          },
          roots: {
            footnotes: [
              {
                children: [
                  { children: [{ text: '1' }], type: 'footnoteReference' },
                ],
                id: 'rfn1',
                type: 'p',
              },
            ],
          },
        },
        schema: { id: 'space', version: 53 },
      };

      const res = migrateDocument(stored, { migrations: spaceMigrations });
      assert.deepEqual(
        res.applied,
        [54, 55, 56, 57, 58, 59, 60, 61, 62, 63, 64, 65]
      );
      assert.equal(res.output.schema?.kind, 'named');
      assert.equal(res.output.schema?.id, 'space');
      assert.equal(res.output.schema?.version, 65);
      assert.ok(
        typeof res.output.schema?.fingerprint === 'string' &&
          /^fnv1a64:[0-9a-f]{16}$/.test(res.output.schema.fingerprint)
      );

      const kids = res.output.document.children as Array<
        Record<string, unknown>
      >;
      assert.equal(kids.length, 2);
      const p1Children = kids[0].children as Array<Record<string, unknown>>;
      assert.equal(p1Children[1].label, 'Alice');
      assert.equal(p1Children[1].ref, 'u:1');
      assert.equal(kids[1].wrap, 'left');
      assert.equal(res.output.document.records?.['ink-marks'], undefined);
      assert.equal(
        (
          must(res.output.document.roots?.footnotes, 'footnotes')[0] as {
            type: string;
          }
        ).type,
        'paragraph'
      );

      const extracted = extractLegacyCommentRanges(
        res.output.document.children
      );
      assert.ok(extracted.ranges.c1);
      assert.equal(extracted.report.length, 0);
    },
  ],
  [
    'Third-eye Repro: Paper loader contract, fail-closed on null/corrupt docs and unlifted legacy fields, target.schema methods, and ranges mapping',
    () => {
      const paperMigrations = defineDocumentMigrations({
        plugins: [ParagraphPlugin, definePlugin({ key: 'link' })],
        schema: { id: 'paper', version: 12 },
        steps: {
          2: ({ document, legacy }) => ({
            document: {
              ...document,
              meta: { ...document.meta, lifted: legacy.oldFlag },
            },
            legacy: {},
          }),
          3: ({ document }) => ({ document }),
          4: ({ document }) => ({ document }),
          5: ({ document }) => ({ document }),
          6: ({ document }) => ({ document }),
          7: ({ document }) => ({ document }),
          8: ({ document }) => ({ document }),
          9: ({ document }) => ({ document }),
          10: ({ document }) => ({ document }),
          11: ({ document }) => ({ document }),
          12: ({ document }) => ({ document }),
        },
      });

      // target.schema exposes expected methods
      assert.ok(paperMigrations.target.schema.element('paragraph'));
      assert.equal(paperMigrations.target.schema.isInline('link'), true);
      assert.equal(paperMigrations.target.schema.identity().kind, 'named');

      // Fail closed on null/corrupt document
      assert.throws(() =>
        migrateDocument(null, { migrations: paperMigrations })
      );
      assert.throws(() =>
        migrateDocument(
          { children: 'not-an-array' },
          { migrations: paperMigrations, source: 'current' }
        )
      );

      // Fail closed on unlifted legacy top-level field
      assert.throws(
        () =>
          migrateDocument(
            { children: [p('hi')], strayLegacyField: 123 },
            { migrations: paperMigrations, source: 'current' }
          ),
        /legacy/i
      );

      // Lifted legacy field succeeds
      const lifted = migrateDocument(
        {
          document: { children: [p('ok')], oldFlag: true },
          schema: { id: 'paper', version: 1 },
        },
        {
          migrations: paperMigrations,
          ranges: {
            t1: {
              anchor: { offset: 0, path: [0, 0] },
              focus: { offset: 2, path: [0, 0] },
            },
          },
        }
      );
      assert.equal(lifted.output.document.meta?.lifted, true);
      assert.ok(lifted.anchors?.t1);
      assert.equal(
        lifted.output.schema?.fingerprint,
        paperMigrations.fingerprint
      );

      // migrateV54ToVNext stamps schemaFormat
      const vnext = migrateV54ToVNext({
        children: [{ children: [{ text: 'hi' }], type: 'p' }],
      });
      assert.equal(vnext.meta?.schemaFormat, 'platejs-vnext');
    },
  ],
];
