'use client';

import { FileTextIcon, RotateCcwIcon } from 'lucide-react';
import type { Value } from 'platejs';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import {
  LedgerTableKit,
  RecordsQueryKit,
  RecordsQueryPlugin,
} from '@/registry/components/editor/records';
import { parseFrontmatterRecord } from '@/registry/components/editor/records-engine';
import { createRecordsQueryNode } from '@/registry/components/editor/records-plugin';

type WorkspaceNote = Readonly<{
  markdown: string;
  path: string;
}>;

const INITIAL_WORKSPACE_NOTES: readonly WorkspaceNote[] = [
  {
    markdown: [
      '---',
      'title: Acme Enterprise Renewal',
      'owner: Ada',
      'status: Won',
      'seats: 25',
      'unit_price: 149.00',
      'tags: [enterprise, q4]',
      '---',
      'Annual renewal signed with self-hosted Cloudflare sync.',
    ].join('\n'),
    path: 'deals/acme-renewal.md',
  },
  {
    markdown: [
      '---',
      'title: Northstar Legal CPQ',
      'owner: Grace',
      'status: Proposal',
      'seats: 12',
      'unit_price: 499.00',
      'tags: [legal, business]',
      '---',
      'Requires field-level ACLs and verified contract totals.',
    ].join('\n'),
    path: 'deals/northstar-cpq.md',
  },
  {
    markdown: [
      '---',
      'title: Studio Kite Workspace',
      'owner: Lin',
      'status: Discovery',
      'seats: 6',
      'unit_price: 149.00',
      'tags: [pro, design]',
      '---',
      'Evaluating Obsidian Bases frontmatter query views.',
    ].join('\n'),
    path: 'deals/studio-kite.md',
  },
];

const INITIAL_BASE_QUERY = [
  'filters:',
  '  and:',
  '    - file.inFolder("deals")',
  '    - seats >= 5',
  'formulas:',
  '  arr: "seats * unit_price"',
  "  formatted_arr: \"if(seats, '$' + (seats * unit_price).toFixed(2), '$0.00')\"",
  'properties:',
  '  file.name:',
  '    displayName: Deal Note',
  '  formula.arr:',
  '    displayName: Monthly Value ($)',
  '  formula.formatted_arr:',
  '    displayName: Monthly Value',
  'views:',
  '  - type: table',
  '    name: Pipeline Table',
  '    order: [title, owner, status, seats, formula.arr]',
  '    sort:',
  '      - property: formula.arr',
  '        direction: DESC',
  '    summaries:',
  '      seats: Sum',
  '      formula.arr: Sum',
  '  - type: board',
  '    name: Stage Board',
  '    order: [title, owner, seats, formula.formatted_arr]',
  '    groupBy:',
  '      property: status',
  '      direction: ASC',
  '  - type: cards',
  '    name: Deal Cards',
  '    order: [title, owner, status, seats, formula.formatted_arr]',
].join('\n');

const INITIAL_DOCUMENT: Value = [
  {
    children: [{ text: 'Q4 Deal Ledger & Live Workspace Query' }],
    level: 2,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'Edit any quantity, unit price, or formula cell below. Formulas use exact fixed-point decimals (0.1 + 0.2 = 0.3) and row-safe column names so totals stay accurate when rows change.',
      },
    ],
    type: 'paragraph',
  },
  {
    children: [
      {
        children: [
          {
            children: [
              { children: [{ text: 'Line Item' }], type: 'paragraph' },
            ],
            header: true,
            type: 'tableCell',
          },
          {
            children: [{ children: [{ text: 'Qty' }], type: 'paragraph' }],
            header: true,
            type: 'tableCell',
          },
          {
            children: [
              { children: [{ text: 'Unit Price' }], type: 'paragraph' },
            ],
            header: true,
            type: 'tableCell',
          },
          {
            children: [{ children: [{ text: 'Subtotal' }], type: 'paragraph' }],
            header: true,
            type: 'tableCell',
          },
        ],
        type: 'tableRow',
      },
      {
        children: [
          {
            children: [
              { children: [{ text: 'Plate Pro Seats' }], type: 'paragraph' },
            ],
            type: 'tableCell',
          },
          {
            children: [{ children: [{ text: '3' }], type: 'paragraph' }],
            type: 'tableCell',
          },
          {
            children: [{ children: [{ text: '149.00' }], type: 'paragraph' }],
            type: 'tableCell',
          },
          {
            children: [
              { children: [{ text: '=qty * unit_price' }], type: 'paragraph' },
            ],
            type: 'tableCell',
          },
        ],
        type: 'tableRow',
      },
      {
        children: [
          {
            children: [
              {
                children: [{ text: 'Exact Decimal Check' }],
                type: 'paragraph',
              },
            ],
            type: 'tableCell',
          },
          {
            children: [{ children: [{ text: '1' }], type: 'paragraph' }],
            type: 'tableCell',
          },
          {
            children: [
              { children: [{ text: '=0.1 + 0.2' }], type: 'paragraph' },
            ],
            type: 'tableCell',
          },
          {
            children: [
              { children: [{ text: '=qty * unit_price' }], type: 'paragraph' },
            ],
            type: 'tableCell',
          },
        ],
        type: 'tableRow',
      },
      {
        children: [
          {
            children: [
              { children: [{ text: 'Launch Discount' }], type: 'paragraph' },
            ],
            type: 'tableCell',
          },
          {
            children: [{ children: [{ text: '1' }], type: 'paragraph' }],
            type: 'tableCell',
          },
          {
            children: [{ children: [{ text: '-50.00' }], type: 'paragraph' }],
            type: 'tableCell',
          },
          {
            children: [
              { children: [{ text: '=qty * unit_price' }], type: 'paragraph' },
            ],
            type: 'tableCell',
          },
        ],
        type: 'tableRow',
      },
      {
        children: [
          {
            children: [
              { children: [{ text: 'Ledger Total' }], type: 'paragraph' },
            ],
            type: 'tableCell',
          },
          {
            children: [{ children: [{ text: '' }], type: 'paragraph' }],
            type: 'tableCell',
          },
          {
            children: [{ children: [{ text: '' }], type: 'paragraph' }],
            type: 'tableCell',
          },
          {
            children: [
              { children: [{ text: '=SUM(subtotal)' }], type: 'paragraph' },
            ],
            type: 'tableCell',
          },
        ],
        type: 'tableRow',
      },
    ],
    type: 'table',
  },
  {
    children: [{ text: 'Live Workspace Frontmatter Query (.base)' }],
    level: 3,
    type: 'heading',
  },
  createRecordsQueryNode(INITIAL_BASE_QUERY),
];

export default function RecordsDemo() {
  const [notes, setNotes] = React.useState<readonly WorkspaceNote[]>(
    INITIAL_WORKSPACE_NOTES
  );
  const [selectedNoteIdx, setSelectedNoteIdx] = React.useState(0);

  const records = React.useMemo(
    () =>
      notes.map(
        (note) =>
          parseFrontmatterRecord({
            file: { path: note.path },
            markdown: note.markdown,
          }).record
      ),
    [notes]
  );

  const editor = useCreateEditor({
    initialValue: INITIAL_DOCUMENT,
    plugins: [
      ...BasicBlocksKit,
      ...BasicMarksKit,
      ...LedgerTableKit,
      ...RecordsQueryKit,
    ],
  });

  React.useEffect(() => {
    editor.plugin(RecordsQueryPlugin).store.set({ records });
  }, [editor, records]);

  const activeNote =
    notes[selectedNoteIdx] ?? notes[0] ?? INITIAL_WORKSPACE_NOTES[0];

  const updateActiveNote = (nextMarkdown: string) => {
    setNotes((prev) =>
      prev.map((item, idx) =>
        idx === selectedNoteIdx ? { ...item, markdown: nextMarkdown } : item
      )
    );
  };

  return (
    <div className="@container w-full">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 p-4 @5xl:flex-row">
        <div className="min-w-0 flex-1 rounded-lg border border-border bg-background">
          <EditorRoot editor={editor}>
            <EditorFrame>
              <EditorContainer variant="default">
                <Editor placeholder="Type a ledger formula like =qty * unit_price..." />
              </EditorContainer>
            </EditorFrame>
          </EditorRoot>
        </div>

        <aside className="flex w-full shrink-0 flex-col gap-3 rounded-lg border border-border bg-card p-3 @5xl:w-80">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-sm font-semibold">
              <FileTextIcon className="size-4" />
              Workspace Frontmatter
            </div>
            <Button
              size="sm"
              type="button"
              variant="ghost"
              onClick={() => setNotes(INITIAL_WORKSPACE_NOTES)}
            >
              <RotateCcwIcon className="size-3.5" />
              Reset
            </Button>
          </div>

          <p className="text-xs text-muted-foreground">
            Edit YAML frontmatter below to watch the embedded query block update
            live across Table, Board, and Cards views.
          </p>

          <div className="flex flex-wrap gap-1">
            {notes.map((note, idx) => (
              <Button
                key={note.path}
                className="h-7 px-2 text-xs"
                size="sm"
                type="button"
                variant={idx === selectedNoteIdx ? 'secondary' : 'outline'}
                onClick={() => setSelectedNoteIdx(idx)}
              >
                {note.path.replace(/^deals\//, '')}
              </Button>
            ))}
          </div>

          <Textarea
            aria-label="Workspace note frontmatter"
            className="min-h-64 font-mono text-xs"
            value={activeNote.markdown}
            onChange={(e) => updateActiveNote(e.target.value)}
          />
        </aside>
      </div>
    </div>
  );
}
