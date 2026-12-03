import { createEditorView, type Value } from 'platejs';
import { type CommentThread, encodeCommentAnchor } from 'platejs/comments';
import { CommentsPlugin } from 'platejs/comments/react';
import { createEditor } from 'platejs/react';

import { createCommentValue } from '@/registry/components/editor/comment';
import { DiscussionKit } from '@/registry/components/editor/discussion';
import { DocxKit } from '@/registry/components/editor/docx';
import { FixedToolbarPlugin } from '@/registry/components/editor/fixed-toolbar-buttons';
import { EditorKit } from '@/registry/components/editor/plugins';
import type { UserProfile } from '@/registry/components/editor/user-directory';

const docxPluginNames = new Set<string>(DocxKit.map((plugin) => plugin.name));

export const DocxImportKit = [
  ...EditorKit.filter(
    (plugin) =>
      plugin.name !== FixedToolbarPlugin.name &&
      !docxPluginNames.has(plugin.name)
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

export const deserializeDocxValue: Value = [
  h(1, 'Master Services Agreement'),
  p(
    'Northwind Analytics, Inc. and Halcyon Health Group. Counterparty redline, round 2.'
  ),
  h(2, '4. Payment Terms'),
  p(PAYMENT),
  h(2, '9. Limitation of Liability'),
  p(CAP),
  h(2, 'Schedule A. Commercial Terms'),
  {
    type: 'table',
    children: [
      row(['Item', 'Commercial term'], true),
      row(['Subscription fee', '$184,000 per year, invoiced annually']),
      row(['Legacy SLA credit', '10% of monthly fees per missed hour']),
      row(['Support', '24/7, one-hour response on P1 incidents']),
    ],
  },
  h(2, 'Schedule B. Security Obligations'),
  {
    type: 'table',
    children: [
      row(['Control', 'Evidence'], true),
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

export const createDocxDemoEditor = () => {
  const editor = createEditor({
    plugins: DocxImportKit,
    initialValue: deserializeDocxValue,
    userId: 'elena',
  });
  const range = (path: number[], from: number, to: number) => ({
    anchor: { path, offset: from },
    focus: { path, offset: to },
  });
  const upserts = [
    range([3, 0], PAYMENT.indexOf('undisputed'), PAYMENT.indexOf(' within')),
    range([5, 0], CAP.indexOf('aggregate'), CAP.indexOf(' shall')),
  ].map((at, index) => ({
    anchor: encodeCommentAnchor(editor, at) ?? undefined,
    thread: THREADS[index],
  }));

  editor.plugin(CommentsPlugin).api.applyRemote({ upserts });

  // Fixed change ids keep SSR and hydration identical; skip() leaves undo to the reviewer.
  const authored = { intent: 'propose' } as const;
  const elena = createEditorView(editor, { authorId: 'elena', authored });
  const marcus = createEditorView(editor, { authorId: 'marcus', authored });
  const from = PAYMENT.indexOf('forty-five (45)');

  elena.update((tx) => {
    tx.history.skip();
    tx.authored.propose({ changeId: 'msa-net-30' });
    tx.text.delete({
      at: range([3, 0], from, from + 'forty-five (45)'.length),
    });
    tx.text.insert('thirty (30)', { at: { path: [3, 0], offset: from } });
  });
  marcus.update((tx) => {
    tx.history.skip();
    tx.authored.propose({ changeId: 'msa-cap-bold' });
    tx.nodes.set({ bold: true }, { at: [5, 0] });
  });
  elena.update((tx) => {
    tx.history.skip();
    tx.authored.propose({ changeId: 'msa-cap-carveout' });
    tx.text.insert(', excluding breaches of Section 7 (Confidentiality)', {
      at: { path: [5, 0], offset: CAP.length - 1 },
    });
  });
  // A table takes one pending row change at a time, so each schedule carries one.
  marcus.update((tx) => {
    tx.history.skip();
    tx.authored.propose({ changeId: 'msa-sla-credit' });
    tx.table.removeRow({ at: [7, 2, 0] });
  });
  elena.update((tx) => {
    tx.history.skip();
    tx.authored.propose({ changeId: 'msa-audit-row' });
    tx.nodes.insert(
      row([
        'Annual security audit',
        'SOC 2 Type II report, delivered each March',
      ]),
      { at: [9, 2] }
    );
  });

  return editor;
};
