import {
  deleteRange,
  type Editor,
  insertBlocks,
  insertText,
  type NodeJSON,
  type Plugin,
  point,
  setMark,
  span,
  type Transaction,
} from 'platejs';
import { authoredPropose } from 'platejs/authored';
import {
  type CommentThread,
  encodeCommentAnchor,
  type SavedComments,
} from 'platejs/comments';
import { CommentsPlugin } from 'platejs/comments/react';
import { createEditor } from 'platejs/react';
import { tableCommands } from 'platejs/table';

import { createCommentValue } from '@/registry/components/editor/comment';
import { DiscussionKit } from '@/registry/components/editor/discussion';
import { DocxKit } from '@/registry/components/editor/docx';
import { FixedToolbarPlugin } from '@/registry/components/editor/fixed-toolbar-buttons';
import { EditorKit } from '@/registry/components/editor/plugins';
import type { UserProfile } from '@/registry/components/editor/user-directory';

const docxPluginKeys = new Set<string>(DocxKit.map((plugin) => plugin.key));

export const DocxImportKit = [
  ...EditorKit.filter(
    (plugin) =>
      !('key' in plugin) ||
      (plugin.key !== FixedToolbarPlugin.key &&
        !(plugin.key && docxPluginKeys.has(plugin.key)))
  ),
  ...DiscussionKit,
  ...DocxKit,
] as const;

export const docxDemoUsers: Readonly<Record<string, UserProfile>> = {
  elena: { id: 'elena', name: 'Elena Park' },
  marcus: { id: 'marcus', name: 'Marcus Chen' },
};

const PAYMENT =
  'Customer shall pay each undisputed invoice within forty-five (45) days of receipt.';
const CAP =
  "Neither party's aggregate liability shall exceed the fees paid in the twelve (12) months preceding the claim.";

const p = (text: string) => ({ type: 'paragraph', children: [{ text }] });
const h = (level: number, text: string) => ({
  type: 'heading',
  level,
  children: [{ text }],
});
const row = (cells: readonly string[], header = false) => ({
  type: 'tableRow',
  children: cells.map((text) => ({
    type: 'tableCell',
    ...(header ? { header: true } : {}),
    children: [p(text)],
  })),
});

export const deserializeDocxValue: readonly NodeJSON[] = [
  h(1, 'Master Services Agreement'),
  p(
    'Northwind Analytics, Inc. and Halcyon Health Group. Counterparty redline, round 2.'
  ),
  h(2, '4. Payment Terms'),
  p(PAYMENT),
  h(2, '9. Limitation of Liability'),
  p(CAP),
  h(2, 'Schedule A. Commercial and Security Terms'),
  {
    type: 'table',
    children: [
      row(['Item', 'Term'], true),
      row(['Subscription fee', '$184,000 per year, invoiced annually']),
      row(['Legacy SLA credit', '10% of monthly fees per missed hour']),
      row(['Support', '24/7, one-hour response on P1 incidents']),
      row(['Data encryption', 'AES-256 at rest, TLS 1.3 in transit']),
    ],
  },
  p(
    'Drop a Word .docx file anywhere on this editor or paste from Word to inspect tracked changes and comments.'
  ),
];

const reply = (id: string, userId: string, at: string, text: string) => ({
  id,
  userId,
  createdAt: at,
  body: createCommentValue(text),
});

const THREADS: readonly CommentThread[] = [
  {
    id: 'msa-po-numbers',
    createdAt: '2026-11-18T14:05:00.000Z',
    excerpt: 'undisputed invoice',
    resolution: null,
    target: { type: 'range' },
    userId: 'marcus',
    messages: [
      reply(
        'msa-po-1',
        'marcus',
        '2026-11-18T14:05:00.000Z',
        'Finance can only hit net 30 if every invoice carries our PO number. Can we require that?'
      ),
      reply(
        'msa-po-2',
        'elena',
        '2026-11-18T14:21:00.000Z',
        'Agreed. I will add PO references to Schedule A before this goes back to Northwind.'
      ),
    ],
  },
  {
    id: 'msa-cap-emphasis',
    createdAt: '2026-11-18T15:02:00.000Z',
    excerpt: 'aggregate liability',
    resolution: { resolvedAt: '2026-11-18T16:40:00.000Z', userId: 'elena' },
    target: { type: 'range' },
    userId: 'marcus',
    messages: [
      reply(
        'msa-cap-1',
        'marcus',
        '2026-11-18T15:02:00.000Z',
        'Bolding the cap so their counsel cannot miss it on signature.'
      ),
    ],
  },
];

const rangeOfPath = (
  doc: Editor['doc'],
  path: number[],
  from: number,
  to: number
) => {
  const start = doc.point(path, from);
  const end = doc.point(path, to);
  if (!start || !end) {
    throw new Error(`Invalid docx demo path: ${path.join(',')}`);
  }
  return span(start.pos, end.pos);
};

const createDocxDemoComments = (editor: Editor): SavedComments => {
  const ranges = [
    rangeOfPath(
      editor.doc,
      [3, 0],
      PAYMENT.indexOf('undisputed'),
      PAYMENT.indexOf(' within')
    ),
    rangeOfPath(
      editor.doc,
      [5, 0],
      CAP.indexOf('aggregate'),
      CAP.indexOf(' shall')
    ),
  ];

  return {
    anchors: Object.fromEntries(
      THREADS.flatMap(({ id }, index) => {
        const anchor = encodeCommentAnchor(editor, ranges[index]);
        return anchor ? [[id, anchor]] : [];
      })
    ),
    threads: THREADS,
  };
};

export const createDocxDemoEditor = (extraPlugins: readonly Plugin[] = []) => {
  const editor = createEditor({
    plugins: [
      ...DocxImportKit,
      CommentsPlugin.configure({ initialComments: createDocxDemoComments }),
      ...extraPlugins,
    ],
    initialValue: deserializeDocxValue,
    userId: 'elena',
  });

  // Fixed change ids keep SSR and hydration identical; save: false leaves undo to the reviewer.
  const from = PAYMENT.indexOf('forty-five (45)');

  authoredPropose(
    editor,
    (tx: Transaction) => {
      deleteRange(
        tx,
        rangeOfPath(tx.state.doc, [3, 0], from, from + 'forty-five (45)'.length)
      );
      const insertAt = tx.state.doc.point([3, 0], from);
      if (insertAt) {
        insertText(tx, 'thirty (30)', span(insertAt.pos, insertAt.pos));
      }
    },
    { id: 'msa-net-30', save: false }
  );
  authoredPropose(
    editor,
    (tx: Transaction) => {
      setMark(
        tx,
        'bold',
        true,
        rangeOfPath(tx.state.doc, [5, 0], 0, CAP.length)
      );
    },
    { data: { author: 'marcus' }, id: 'msa-cap-bold', save: false }
  );
  authoredPropose(
    editor,
    (tx: Transaction) => {
      const insertAt = tx.state.doc.point([5, 0], CAP.length - 1);
      if (insertAt) {
        insertText(
          tx,
          ', excluding breaches of Section 7 (Confidentiality)',
          span(insertAt.pos, insertAt.pos)
        );
      }
    },
    { id: 'msa-cap-carveout', save: false }
  );
  authoredPropose(
    editor,
    (tx: Transaction) => {
      const rowCell = tx.state.doc.point([7, 2, 0], 0);
      if (rowCell) {
        tableCommands(tx).removeRow({ at: span(rowCell.pos, rowCell.pos) });
      }
    },
    { data: { author: 'marcus' }, id: 'msa-sla-credit', save: false }
  );
  authoredPropose(
    editor,
    (tx: Transaction) => {
      const lastRowPt = tx.state.doc.point([7, 4, 0], 0);
      const lastRowKey = lastRowPt
        ? tx.state.doc.resolve(point(lastRowPt.pos))[1]?.key
        : undefined;
      if (lastRowKey) {
        insertBlocks(
          tx,
          [
            row([
              'Annual security audit',
              'SOC 2 Type II report, delivered each March',
            ]),
          ],
          lastRowKey,
          'after'
        );
      }
    },
    { id: 'msa-audit-row', save: false }
  );

  return editor;
};
