'use client';

import { FileTextIcon, RotateCcwIcon, XIcon } from 'lucide-react';
import { getPluginStore } from 'platejs';
import {
  parseFrontmatterRecord,
  type WorkspaceRecord,
} from 'platejs/database/records';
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
import { LedgerTableKit } from '@/registry/components/editor/records';
import { createRecordsQueryNode } from '@/registry/components/editor/records-plugin';
import {
  RecordsQueryKit,
  RecordsQueryPlugin,
  RelationalWorkspaceView,
} from '@/registry/components/editor/records-query';

import { SectorPresetPicker, useSectorPreset } from './sector-preset-picker';
import {
  INITIAL_RELATIONAL_ACCOUNTS,
  RECORDS_SECTOR_PRESETS,
  type RecordsSectorPreset,
  syncRecordsToNotes,
} from './values/records-presets';

function RecordsWorkbench({
  onPresetChange,
  preset,
}: {
  onPresetChange: (id: RecordsSectorPreset['id']) => void;
  preset: RecordsSectorPreset;
}) {
  const [notes, setNotes] = React.useState(preset.notes);
  const [selectedNoteIdx, setSelectedNoteIdx] = React.useState(0);
  const [showSourceNotes, setShowSourceNotes] = React.useState(false);
  const [workspace, setWorkspace] = React.useState(INITIAL_RELATIONAL_ACCOUNTS);

  const records = React.useMemo(
    () =>
      notes.map(
        (note) =>
          parseFrontmatterRecord({
            file: { path: note.path },
            // Short ids keep timeline links readable: depends_on: "positioning:FS".
            id: note.path.replace(/^.*\//, '').replace(/\.md$/, ''),
            markdown: note.markdown,
          }).record
      ),
    [notes]
  );

  const editor = useCreateEditor({
    initialValue: [...preset.document, createRecordsQueryNode(preset.query)],
    plugins: [
      ...BasicBlocksKit,
      ...BasicMarksKit,
      ...LedgerTableKit,
      ...RecordsQueryKit,
    ],
  });

  const handleRecordsChange = React.useCallback(
    (nextRecords: readonly WorkspaceRecord[]) => {
      setNotes((prev) => syncRecordsToNotes(prev, nextRecords));
    },
    []
  );

  React.useEffect(() => {
    getPluginStore(editor, RecordsQueryPlugin).set({
      onRecordsChange: handleRecordsChange,
      records,
    });
  }, [editor, handleRecordsChange, records]);

  const activeNote = notes[selectedNoteIdx] ?? notes[0] ?? preset.notes[0];

  const updateActiveNote = (nextMarkdown: string) => {
    setNotes((prev) =>
      prev.map((item, idx) =>
        idx === selectedNoteIdx ? { ...item, markdown: nextMarkdown } : item
      )
    );
  };

  return (
    <>
      <div className="flex min-h-11 flex-nowrap items-center justify-between gap-2 border-b bg-muted/20 px-3 py-1.5 text-xs">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <SectorPresetPicker
            className="max-w-full [scrollbar-width:none] flex-nowrap overflow-x-auto [mask-image:linear-gradient(to_right,black_calc(100%-24px),transparent)] sm:[mask-image:none] [&::-webkit-scrollbar]:hidden"
            options={RECORDS_SECTOR_PRESETS}
            value={preset.id}
            onValueChange={onPresetChange}
          />
          <span className="hidden shrink-0 text-muted-foreground sm:inline">
            {notes.length} linked notes
          </span>
        </div>
        <Button
          aria-expanded={showSourceNotes}
          aria-label="Edit source notes"
          className="h-7 shrink-0 gap-1.5 px-2 text-xs sm:px-2.5"
          size="sm"
          title="Edit source notes"
          type="button"
          variant={showSourceNotes ? 'secondary' : 'ghost'}
          onClick={() => setShowSourceNotes((open) => !open)}
        >
          <FileTextIcon className="size-3.5" />
          <span className="hidden sm:inline">Edit source notes</span>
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
                  className={
                    showSourceNotes
                      ? 'px-4 pt-3 pb-4 sm:px-5 sm:pb-4'
                      : 'px-4 pt-3 pb-4 sm:px-8 sm:pb-4'
                  }
                  placeholder="Type a ledger formula like =qty * rate..."
                  variant="none"
                />
              </EditorContainer>
            </EditorFrame>
          </EditorRoot>
          <section
            aria-label="Accounts and deals"
            className="px-4 pb-6 sm:px-8 sm:pb-8"
            data-slot="records-relations"
          >
            <h3 className="mb-3 font-heading text-xl font-semibold tracking-tight text-foreground">
              Accounts &amp; Deals
            </h3>
            <RelationalWorkspaceView
              workspace={workspace}
              onWorkspaceChange={setWorkspace}
            />
          </section>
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
                  onClick={() => setNotes(preset.notes)}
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
                  variant={idx === selectedNoteIdx ? 'secondary' : 'outline'}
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
    </>
  );
}

export function RecordsLedgerPanel() {
  const [presetId, setPresetId] = useSectorPreset(
    RECORDS_SECTOR_PRESETS,
    'product-launch'
  );
  const preset =
    RECORDS_SECTOR_PRESETS.find((item) => item.id === presetId) ??
    RECORDS_SECTOR_PRESETS[0];

  return (
    <RecordsWorkbench
      key={preset.id}
      preset={preset}
      onPresetChange={setPresetId}
    />
  );
}

export default function RecordsDemo() {
  return (
    <div className="@container w-full" data-slot="records-demo">
      <div className="mx-auto w-full max-w-6xl p-4">
        <div className="overflow-hidden rounded-lg border border-border bg-background">
          <RecordsLedgerPanel />
        </div>
      </div>
    </div>
  );
}
