'use client';

import { FileTextIcon, RotateCcwIcon, XIcon } from 'lucide-react';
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
  label: string;
  markdown: string;
  path: string;
}>;

const INITIAL_WORKSPACE_NOTES: readonly WorkspaceNote[] = [
  {
    label: 'Acme Renewal',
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
    label: 'Northstar CPQ',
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
    label: 'Studio Kite',
    markdown: [
      '---',
      'title: Studio Kite Workspace',
      'owner: Lin',
      'status: Discovery',
      'seats: 6',
      'unit_price: 149.00',
      'tags: [pro, design]',
      '---',
      'Evaluating frontmatter query views for client workspaces.',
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
  '  title:',
  '    displayName: Deal',
  '  owner:',
  '    displayName: Owner',
  '  status:',
  '    displayName: Stage',
  '  seats:',
  '    displayName: Seats',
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
    children: [{ text: 'Q4 Deal Ledger' }],
    level: 2,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'Edit any quantity or unit price below to recalculate row subtotals and deal totals live.',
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
                children: [{ text: 'Priority Support SLA' }],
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
            children: [{ children: [{ text: '99.50' }], type: 'paragraph' }],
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
    children: [{ text: 'Active Pipeline' }],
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
  const [showSourceNotes, setShowSourceNotes] = React.useState(false);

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
    <div className="@container w-full" data-slot="records-demo">
      <div className="mx-auto w-full max-w-6xl p-4">
        <div className="overflow-hidden rounded-lg border border-border bg-background">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/30 px-3 py-1.5 text-xs">
            <div className="flex items-center gap-2">
              <span className="font-medium text-foreground">
                Q4 Deal Pipeline
              </span>
              <span className="text-muted-foreground">
                {notes.length} linked notes
              </span>
            </div>
            <Button
              aria-expanded={showSourceNotes}
              className="h-7 gap-1.5 px-2.5 text-xs"
              size="sm"
              type="button"
              variant={showSourceNotes ? 'secondary' : 'ghost'}
              onClick={() => setShowSourceNotes((open) => !open)}
            >
              <FileTextIcon className="size-3.5" />
              Edit source notes
            </Button>
          </div>

          <div
            className={
              showSourceNotes
                ? 'grid @5xl:grid-cols-[minmax(0,1fr)_320px]'
                : 'block'
            }
          >
            <div className="min-w-0">
              <EditorRoot editor={editor}>
                <EditorFrame>
                  <EditorContainer variant="default">
                    <Editor
                      className="px-8 pt-3 pb-8"
                      placeholder="Type a ledger formula like =qty * unit_price..."
                      variant="none"
                    />
                  </EditorContainer>
                </EditorFrame>
              </EditorRoot>
            </div>

            {showSourceNotes && (
              <aside
                aria-label="Source notes"
                className="flex w-full shrink-0 flex-col gap-3 border-t border-border bg-muted/20 p-3 @5xl:border-t-0 @5xl:border-l"
                data-slot="records-source-notes"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-foreground">
                    Source notes
                  </span>
                  <div className="flex items-center gap-1">
                    <Button
                      className="h-7 px-2 text-xs"
                      size="sm"
                      type="button"
                      variant="ghost"
                      onClick={() => setNotes(INITIAL_WORKSPACE_NOTES)}
                    >
                      <RotateCcwIcon className="size-3.5" />
                      Reset
                    </Button>
                    <Button
                      aria-label="Close source notes"
                      className="size-7 p-0"
                      size="sm"
                      type="button"
                      variant="ghost"
                      onClick={() => setShowSourceNotes(false)}
                    >
                      <XIcon className="size-3.5" />
                    </Button>
                  </div>
                </div>

                <div className="flex flex-wrap gap-1">
                  {notes.map((note, idx) => (
                    <Button
                      key={note.path}
                      className="h-7 px-2 text-xs"
                      size="sm"
                      type="button"
                      variant={
                        idx === selectedNoteIdx ? 'secondary' : 'outline'
                      }
                      onClick={() => setSelectedNoteIdx(idx)}
                    >
                      {note.label}
                    </Button>
                  ))}
                </div>

                <Textarea
                  aria-label="Workspace note frontmatter"
                  className="min-h-64 bg-background font-mono text-xs"
                  value={activeNote.markdown}
                  onChange={(e) => updateActiveNote(e.target.value)}
                />
              </aside>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
