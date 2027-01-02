import { topBlockAt } from '@/registry/lib/editor-document';
import {
  deleteRange,
  HistoryPlugin,
  insertBlocks,
  insertText,
  type Plugin,
  point,
  setMark,
  span,
  type Span,
  type Transaction,
} from 'platejs';
import {
  authoredPropose,
  type SavedAuthored,
  saveAuthored,
} from 'platejs/authored';
import { createEditor, type Editor } from 'platejs/react';

import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { FloatingDiscussionKit } from '@/registry/components/editor/floating-discussion';
import { SuggestionKit } from '@/registry/components/editor/suggestion';
import { TableKit } from '@/registry/components/editor/table';

/** The signed-in reviewer. */
export const suggestionUserId = 'user-maya';

export const suggestionUsers = {
  'user-david': { id: 'user-david', name: 'David Park' },
  'user-elena': { id: 'user-elena', name: 'Elena Ross' },
  'user-maya': { id: 'user-maya', name: 'Maya Chen' },
};

type Proposal = {
  authorId: keyof typeof suggestionUsers;
  /** Fixed IDs render the same on the server and the client. */
  changeId: string;
  edit: (
    tx: Transaction,
    find: (phrase: string) => Span,
    editor: Editor
  ) => void;
  reason: string;
};

const heading = (level: 1 | 3, text: string) => ({
  type: 'heading' as const,
  level,
  children: [{ text }],
});

const paragraph = (text: string) => ({
  type: 'paragraph' as const,
  children: [{ text }],
});

const tableRow = (cells: readonly string[], header = false) => ({
  type: 'tableRow' as const,
  children: cells.map((text) => ({
    type: 'tableCell' as const,
    ...(header ? { header } : {}),
    children: [paragraph(text)],
  })),
});

const readinessTable = {
  type: 'table' as const,
  children: [
    tableRow(['Area', 'Owner', 'Status'], true),
    tableRow(['Billing migration', 'David Park', 'Ready']),
    tableRow(['Status page alerts', 'Elena Ross', 'In review']),
  ],
};

type Block =
  | ReturnType<typeof heading>
  | ReturnType<typeof paragraph>
  | typeof readinessTable;

const findPhrase = (
  editor: Editor,
  blocks: readonly Block[],
  phrase: string
): Span => {
  for (const [index, block] of blocks.entries()) {
    const offset =
      block.type === 'table' ? -1 : block.children[0].text.indexOf(phrase);

    if (offset !== -1) {
      const a = editor.doc.point([index, 0], offset);
      const f = editor.doc.point([index, 0], offset + phrase.length);
      if (a && f) return { anchor: a, focus: f };
    }
  }

  throw new Error(`No block contains "${phrase}".`);
};

const DEFAULT_PROPOSAL_PLUGINS: readonly Plugin[] = [
  HistoryPlugin,
  ...BasicBlocksKit,
  ...BasicMarksKit,
  ...TableKit,
  ...SuggestionKit,
  ...FloatingDiscussionKit,
];

function createProposedDocument(
  blocks: Block[],
  proposals: readonly Proposal[],
  plugins: readonly Plugin[] = DEFAULT_PROPOSAL_PLUGINS
): SavedAuthored {
  const editor = createEditor({
    initialValue: blocks,
    plugins,
    userId: suggestionUserId,
  });

  for (const { authorId, changeId, edit, reason } of proposals) {
    authoredPropose(
      editor,
      (tx) => {
        edit(tx, (phrase) => findPhrase(editor, blocks, phrase), editor);
      },
      { data: { authorId, reason }, id: changeId }
    );
  }

  return saveAuthored(editor);
}

const proposeReadinessRow = (tableIndex: number): Proposal => ({
  authorId: 'user-maya',
  changeId: 'support-row',
  edit: (tx, _find, editor) => {
    const pt = editor.doc.point([tableIndex, 2], 0);
    if (!pt) return;
    insertBlocks(
      tx,
      [tableRow(['Support playbook', 'Maya Chen', 'On track'])],
      pt
    );
  },
  reason: 'Support needs an owner.',
});

export function createSuggestionDocument() {
  return createProposedDocument(
    [
      heading(1, 'Q3 Launch Brief'),
      paragraph(
        'General availability opens on Tuesday, September 15 for new signups. Existing teams keep their current pricing through the end of the year.'
      ),
      heading(3, 'Onboarding'),
      paragraph(
        'New teams start with a guided setup that imports their templates in under a minute.'
      ),
      heading(3, 'Support'),
      paragraph(
        'Support and billing leads signed off on the rollout schedule pending one more review ahead of Tuesday.'
      ),
      paragraph(
        'Business and Enterprise workspaces get a 99.9% uptime commitment from day one.'
      ),
      heading(3, 'Launch readiness'),
      readinessTable,
      paragraph(
        'The go/no-go review is Thursday, September 10 at 10:00 AM PT. Maya posts the decision in #launch by the end of the day.'
      ),
    ],
    [
      {
        authorId: 'user-david',
        changeId: 'launch-scope',
        edit: (tx, find) => {
          const removed = find('for new signups');

          insertText(tx, 'on every workspace plan', span(removed.focus.pos));
          deleteRange(tx, removed);
        },
        reason: 'Sales confirmed all plans.',
      },
      {
        authorId: 'user-elena',
        changeId: 'teammate-invites',
        edit: (tx, find) => {
          insertText(
            tx,
            ' and invites their teammates',
            span(find('imports their templates').focus.pos)
          );
        },
        reason: 'Now part of the same setup.',
      },
      {
        authorId: 'user-david',
        changeId: 'review-caveat',
        edit: (tx, find) => {
          deleteRange(tx, find('pending one more review '));
        },
        reason: 'Both leads approved Monday.',
      },
      {
        authorId: 'user-elena',
        changeId: 'uptime-emphasis',
        edit: (tx, find) => {
          setMark(tx, 'bold', true, find('99.9% uptime'));
        },
        reason: 'Procurement asks for this.',
      },
      proposeReadinessRow(8),
    ]
  );
}

export function createFormattingDocument() {
  return createProposedDocument(
    [
      heading(3, 'Launch announcement'),
      paragraph(
        'Every workspace now includes version history, so teams can restore any draft from the past 90 days.'
      ),
      paragraph(
        'The post goes live on the blog at 9:00 AM PT, and the changelog links to it an hour later.'
      ),
    ],
    [
      {
        authorId: 'user-elena',
        changeId: 'history-emphasis',
        edit: (tx, find) => {
          setMark(tx, 'bold', true, find('version history'));
        },
        reason: 'This is the headline feature.',
      },
      {
        authorId: 'user-david',
        changeId: 'plan-availability',
        edit: (tx) => {
          const target = topBlockAt(tx, 1);
          if (!target) return;
          insertBlocks(
            tx,
            [
              paragraph(
                'Enterprise admins can extend the window to a full year in workspace settings.'
              ),
            ],
            target.key,
            'after'
          );
        },
        reason: 'Enterprise asks about this.',
      },
    ]
  );
}

export function createTableDocument() {
  return createProposedDocument(
    [
      heading(3, 'Launch readiness'),
      readinessTable,
      paragraph(
        "Owners update their status before Thursday's go/no-go review."
      ),
    ],
    [proposeReadinessRow(1)]
  );
}

export function createProjectionDocument() {
  const editor = createEditor({
    plugins: [...BasicBlocksKit, ...SuggestionKit],
    userId: 'alice',
    initialValue: [
      {
        type: 'heading',
        level: 2,
        children: [{ text: 'Q3 Launch Brief' }],
      },
      {
        type: 'paragraph',
        children: [
          {
            text: 'We will open early general availability on Tuesday, October 13.',
          },
        ],
      },
      {
        type: 'paragraph',
        children: [
          {
            text: 'New teams now start with a manual checklist that imports existing templates in under a minute.',
          },
        ],
      },
      {
        type: 'paragraph',
        children: [
          {
            text: 'Support and billing leads have signed off on the rollout schedule and status page alerts.',
          },
        ],
      },
    ],
  });

  const pt = (block: number, offset: number) =>
    editor.doc.point([block, 0], offset);

  authoredPropose(
    editor,
    (tx) => {
      const p1 = pt(1, 40);
      if (p1) insertText(tx, 'for all workspace plans ', span(p1.pos));
    },
    { id: 'added-words' }
  );
  authoredPropose(
    editor,
    (tx) => {
      const a = pt(1, 13);
      const f = pt(1, 19);
      if (a && f) deleteRange(tx, span(a.pos, f.pos));
    },
    { id: 'removed-word' }
  );
  authoredPropose(
    editor,
    (tx) => {
      const p2 = pt(2, 44);
      if (p2) insertText(tx, 'guided two-step setup ', span(p2.pos));
    },
    { id: 'added-rollout' }
  );
  authoredPropose(
    editor,
    (tx) => {
      const a = pt(2, 27);
      const f = pt(2, 44);
      if (a && f) deleteRange(tx, span(a.pos, f.pos));
    },
    { id: 'removed-caveat' }
  );

  // Keep point helper referenced for type parity
  void point;

  return saveAuthored(editor);
}
