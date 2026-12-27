'use client';

import { FileTextIcon, RotateCcwIcon, XIcon } from 'lucide-react';
import { getPluginStore } from 'platejs';
import {
  formatFormulaScalar,
  isDecimalValue,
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
import {
  getRecordsStatusTone,
  RECORDS_STATUS_COLUMN_RE,
} from '@/registry/components/editor/records-dataviz';
import { createRecordsQueryNode } from '@/registry/components/editor/records-plugin';
import {
  RecordsQueryKit,
  RecordsQueryPlugin,
  RelationalWorkspaceView,
} from '@/registry/components/editor/records-query';
import {
  formatLedgerDisplayValue,
  formatShortIsoDate,
  isCurrencyLedgerColumn,
} from '@/registry/components/editor/records-workbook';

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
  const workbenchRef = React.useRef<HTMLDivElement | null>(null);
  const sourceNotesRef = React.useRef<HTMLElement | null>(null);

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

  const activeNote = notes[selectedNoteIdx] ?? notes[0] ?? preset.notes[0];
  const activeRecord = records[selectedNoteIdx] ?? records[0];
  const activeNoteId = activeNote.path
    .replace(/^.*\//, '')
    .replace(/\.md$/, '');
  const activeRecordPreview = React.useMemo(() => {
    const props = activeRecord?.properties ?? {};
    const formatProp = (
      key: string,
      val: WorkspaceRecord['properties'][string] | undefined
    ): string => {
      if (val === null || val === undefined) return '';
      if (Array.isArray(val)) return val.map(String).filter(Boolean).join(', ');
      if (isDecimalValue(val)) {
        return formatLedgerDisplayValue(
          formatFormulaScalar(val),
          isCurrencyLedgerColumn(key)
        );
      }
      const raw = formatFormulaScalar(val);
      return formatShortIsoDate(raw) ?? raw;
    };

    const title = formatProp('title', props.title) || activeNote.label;
    let statusKey: string | null = null;
    let status: string | null = null;
    for (const [key, val] of Object.entries(props)) {
      if (RECORDS_STATUS_COLUMN_RE.test(key)) {
        const formatted = formatProp(key, val);
        if (formatted) {
          statusKey = key;
          status = formatted;
          break;
        }
      }
    }

    const startText = formatProp('start', props.start);
    const endText = formatProp('end', props.end);
    const details: string[] = [];
    let addedDateRange = false;

    for (const [key, val] of Object.entries(props)) {
      if (key === 'title' || key === statusKey || key === 'depends_on') {
        continue;
      }
      if (key === 'start' || key === 'end') {
        if (!addedDateRange && (startText || endText)) {
          details.push(
            startText && endText
              ? `${startText}–${endText}`
              : startText || endText
          );
          addedDateRange = true;
        }
        continue;
      }
      const formatted = formatProp(key, val);
      if (formatted) details.push(formatted);
    }

    return { details, status, title };
  }, [activeNote.label, activeRecord]);
  const linkedHeading = React.useMemo(() => {
    for (let i = preset.document.length - 1; i >= 0; i -= 1) {
      const block = preset.document[i] as {
        children?: Array<{ text?: string }>;
        type?: string;
      };
      if (block.type === 'heading') {
        const text = block.children
          ?.map((child) => child.text ?? '')
          .join('')
          .trim();
        if (text) return text;
      }
    }
    return 'Linked table';
  }, [preset.document]);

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
      highlightedRecordId: showSourceNotes ? activeNoteId : null,
      onRecordsChange: handleRecordsChange,
      records,
    });
  }, [activeNoteId, editor, handleRecordsChange, records, showSourceNotes]);

  React.useEffect(() => {
    if (!showSourceNotes) return undefined;
    const frame = requestAnimationFrame(() => {
      const reducedMotion = window.matchMedia(
        '(prefers-reduced-motion: reduce)'
      ).matches;
      const behavior: ScrollBehavior = reducedMotion ? 'auto' : 'smooth';
      const root = workbenchRef.current;
      const queryEl = root?.querySelector<HTMLElement>(
        '[data-records-query-view]'
      );
      if (window.innerWidth >= 1024 && queryEl) {
        queryEl.scrollIntoView({ behavior, block: 'center' });
      } else {
        sourceNotesRef.current?.scrollIntoView({ behavior, block: 'nearest' });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [showSourceNotes]);

  const scrollToLinkedTable = React.useCallback(() => {
    const reducedMotion = window.matchMedia(
      '(prefers-reduced-motion: reduce)'
    ).matches;
    const behavior: ScrollBehavior = reducedMotion ? 'auto' : 'smooth';
    const queryEl = workbenchRef.current?.querySelector<HTMLElement>(
      '[data-records-query-view]'
    );
    queryEl?.scrollIntoView({ behavior, block: 'center' });
  }, []);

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
        ref={workbenchRef}
        className={
          showSourceNotes
            ? 'grid @5xl:grid-cols-[minmax(0,1fr)_320px]'
            : 'block'
        }
      >
        <div className="min-w-0">
          <EditorRoot editor={editor}>
            <EditorFrame className="h-auto max-h-none">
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
            className={
              showSourceNotes
                ? 'px-4 pb-6 sm:px-5 sm:pb-8'
                : 'px-4 pb-6 sm:px-8 sm:pb-8'
            }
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
            ref={sourceNotesRef}
            aria-label="Source notes"
            className="order-first w-full shrink-0 border-b border-border bg-muted/20 p-3 @5xl:order-none @5xl:border-b-0 @5xl:border-l"
            data-slot="records-source-notes"
          >
            <div className="flex flex-col gap-3 @5xl:sticky @5xl:top-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-foreground">
                    Source notes
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    Updates {linkedHeading} live
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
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
                {notes.map((note, idx) => {
                  const selected = idx === selectedNoteIdx;
                  return (
                    <Button
                      key={note.path}
                      aria-pressed={selected}
                      className={
                        selected
                          ? 'h-7 px-2 text-xs'
                          : 'h-7 bg-background px-2 text-xs text-muted-foreground hover:border-foreground/30 hover:bg-background hover:text-foreground'
                      }
                      size="sm"
                      type="button"
                      variant={selected ? 'secondary' : 'outline'}
                      onClick={() => setSelectedNoteIdx(idx)}
                    >
                      {note.label}
                    </Button>
                  );
                })}
              </div>

              <div
                className="flex flex-col gap-1 rounded-md border border-border bg-background px-2.5 py-2 @5xl:hidden"
                data-slot="records-source-note-preview"
              >
                <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                  <span className="truncate font-medium">
                    Live in {linkedHeading}
                  </span>
                  <button
                    className="shrink-0 font-medium text-foreground underline-offset-2 hover:underline"
                    type="button"
                    onClick={scrollToLinkedTable}
                  >
                    Jump to table
                  </button>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-xs font-medium text-foreground">
                    {activeRecordPreview.title}
                  </span>
                  {activeRecordPreview.status && (
                    <span
                      className={`inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[11px] font-medium whitespace-nowrap ${getRecordsStatusTone(activeRecordPreview.status)}`}
                    >
                      {activeRecordPreview.status}
                    </span>
                  )}
                </div>
                {activeRecordPreview.details.length > 0 && (
                  <div className="text-[11px] text-muted-foreground tabular-nums">
                    {activeRecordPreview.details.join(' · ')}
                  </div>
                )}
              </div>

              <Textarea
                aria-label="Workspace note frontmatter"
                className="min-h-48 bg-background font-mono text-xs @5xl:min-h-64"
                value={activeNote.markdown}
                onChange={(e) => updateActiveNote(e.target.value)}
              />
            </div>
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
        <div className="overflow-clip rounded-lg border border-border bg-background">
          <RecordsLedgerPanel />
        </div>
      </div>
    </div>
  );
}
