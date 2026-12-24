import {
  type Range,
  type Transaction,
  createView,
  nodesInsert,
  nodesSet,
  textDelete,
  textInsert,
  valueGet,
} from 'platejs';
import { authoredPropose } from 'platejs/authored';
import { createEditor } from 'platejs/react';

import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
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
  edit: (tx: Transaction, find: (phrase: string) => Range) => void;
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

const findPhrase = (blocks: readonly Block[], phrase: string): Range => {
  for (const [index, block] of blocks.entries()) {
    const offset =
      block.type === 'table' ? -1 : block.children[0].text.indexOf(phrase);

    if (offset !== -1) {
      return {
        anchor: { offset, path: [index, 0] },
        focus: { offset: offset + phrase.length, path: [index, 0] },
      };
    }
  }

  throw new Error(`No block contains “${phrase}”.`);
};

function createProposedDocument(
  blocks: Block[],
  proposals: readonly Proposal[]
) {
  const editor = createEditor({
    initialValue: blocks,
    plugins: [
      ...BasicBlocksKit,
      ...BasicMarksKit,
      ...TableKit,
      ...SuggestionKit,
    ],
    userId: suggestionUserId,
  });

  for (const { authorId, changeId, edit, reason } of proposals) {
    createView(editor, { authorId }).update((tx) => {
      authoredPropose(tx, { changeId, data: { reason } });
      edit(tx, (phrase) => findPhrase(blocks, phrase));
    });
  }

  return valueGet(editor);
}

const proposeReadinessRow = (table: number): Proposal => ({
  authorId: 'user-maya',
  changeId: 'support-row',
  edit: (tx) => {
    nodesInsert(tx, tableRow(['Support playbook', 'Maya Chen', 'On track']), {
      at: [table, 3],
    });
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

          // Inserting after the removed words first keeps their offsets valid.
          textInsert(tx, 'on every workspace plan', { at: removed.focus });
          textDelete(tx, { at: removed });
        },
        reason: 'Sales confirmed all plans.',
      },
      {
        authorId: 'user-elena',
        changeId: 'teammate-invites',
        edit: (tx, find) => {
          textInsert(tx, ' and invites their teammates', {
            at: find('imports their templates').focus,
          });
        },
        reason: 'Now part of the same setup.',
      },
      {
        authorId: 'user-david',
        changeId: 'review-caveat',
        edit: (tx, find) => {
          textDelete(tx, { at: find('pending one more review ') });
        },
        reason: 'Both leads approved Monday.',
      },
      {
        authorId: 'user-elena',
        changeId: 'uptime-emphasis',
        edit: (tx, find) => {
          nodesSet(
            tx,
            { bold: true },
            { at: find('99.9% uptime'), split: true }
          );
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
          nodesSet(
            tx,
            { bold: true },
            { at: find('version history'), split: true }
          );
        },
        reason: 'This is the headline feature.',
      },
      {
        authorId: 'user-david',
        changeId: 'plan-availability',
        edit: (tx) => {
          nodesInsert(
            tx,
            paragraph(
              'Enterprise admins can extend the window to a full year in workspace settings.'
            ),
            { at: [2] }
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
        'Owners update their status before Thursday’s go/no-go review.'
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

  // Fixed IDs render the same on the server and the client. Each insertion
  // lands before the deletion in its block so the offsets stay in one leaf.
  editor.update((tx) => {
    authoredPropose(tx, { changeId: 'added-words' });
    textInsert(tx, 'for all workspace plans ', {
      at: { path: [1, 0], offset: 40 },
    });
  });
  editor.update((tx) => {
    authoredPropose(tx, { changeId: 'removed-word' });
    textDelete(tx, {
      at: {
        anchor: { path: [1, 0], offset: 13 },
        focus: { path: [1, 0], offset: 19 },
      },
    });
  });
  editor.update((tx) => {
    authoredPropose(tx, { changeId: 'added-rollout' });
    textInsert(tx, 'guided two-step setup ', {
      at: { path: [2, 0], offset: 44 },
    });
  });
  editor.update((tx) => {
    authoredPropose(tx, { changeId: 'removed-caveat' });
    textDelete(tx, {
      at: {
        anchor: { path: [2, 0], offset: 27 },
        focus: { path: [2, 0], offset: 44 },
      },
    });
  });

  return valueGet(editor);
}
