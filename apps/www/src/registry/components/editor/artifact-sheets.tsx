'use client';

import {
  BracesIcon,
  Loader2Icon,
  QuoteIcon,
  RefreshCwIcon,
  TableIcon,
  Trash2Icon,
  TriangleAlertIcon,
} from 'lucide-react';
import type { EditorApplicationSchema, PluginReference, Value } from 'platejs';
import {
  createMemoryDatabaseStore,
  type DatabaseAutofillAdapter,
  type DatabaseData,
  type DatabaseEdit,
  type DatabaseSummary,
  type MemoryDatabaseStore,
  readCell,
} from 'platejs/database';
import { DatabasePlugin } from 'platejs/database/react';
import {
  EditorContent,
  EditorRoot,
  useCreateEditor,
  useEditor,
  useEditorSelector,
} from 'platejs/react';
import { useSyncApi, useSyncStatus } from 'platejs/sync/react';
import * as React from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';

import {
  BaseSheetDatabasePlugin,
  createInitialSheetDatabaseState,
  createInitialSheetDocument,
  readSheetDatabase,
  readSheetDatabaseFromEditor,
  type SheetRecordsEditor,
  type SheetDatabaseState,
  seedSheetDatabaseRecords,
  sheetDatabaseRecordSet,
  writeSheetDatabaseState,
} from './artifact-sheets-plugin';
import { BasicBlocksKit } from './basic-blocks';
import { BasicMarksKit } from './basic-marks';
import { DatabaseElement } from './database';
import { canAutofill, useDatabaseAutofill } from './database-autofill';
import { DatabaseRowProperties } from './database-row-properties';
import { PlateAiIcon } from './plate-ai-icon';
import { LedgerTableKit } from './records';

const SheetsContext = React.createContext<{
  openPage: (databaseId: string, rowId: string) => void;
  syncEnabled: boolean;
}>({ openPage: () => {}, syncEnabled: false });

const sameState = (
  next: SheetDatabaseState | null,
  previous: SheetDatabaseState | null
) => JSON.stringify(next) === JSON.stringify(previous);

/** Apply one database mutation to the synced records inside a single editor update. */
function mutateSheet<T>(
  editor: SheetRecordsEditor,
  databaseId: string,
  run: (store: MemoryDatabaseStore, state: SheetDatabaseState) => T
): T | null {
  const box: { value: T | null } = { value: null };
  try {
    editor.update((tx) => {
      const state = readSheetDatabase(tx.records, databaseId);
      if (!state) return;
      const store = createMemoryDatabaseStore([state.snapshot]);
      box.value = run(store, state);
      const snapshot = store.getSnapshot(databaseId);
      if (snapshot && snapshot !== state.snapshot) {
        writeSheetDatabaseState(tx, { ...state, snapshot });
      }
    });
  } catch (error) {
    toast.error(error instanceof Error ? error.message : 'Could not save.');
    return null;
  }
  return box.value;
}

/** `DatabaseEdit` whose every mutation writes the synced Sheets records in one editor update. */
export function createSheetDatabaseEdit(
  editor: SheetRecordsEditor,
  id: string
): DatabaseEdit {
  const apply = <T,>(run: (store: MemoryDatabaseStore) => T) =>
    mutateSheet(editor, id, run);

  return {
    archiveRows: (rowIds) =>
      Promise.resolve(apply((s) => s.archiveRows(id, rowIds)) ?? false),
    changeSchema: (change) => apply((s) => s.changeSchema(id, change)) ?? false,
    createRowFromTemplate: (templateId, overrides) =>
      Promise.resolve(
        apply((s) => s.createRowFromTemplate(id, templateId, overrides))
      ),
    createTemplate: (input) =>
      Promise.resolve(apply((s) => s.createTemplate(id, input))),
    createView: (input) =>
      Promise.resolve(apply((s) => s.createView(id, input))),
    deleteTemplate: (templateId) =>
      Promise.resolve(apply((s) => s.deleteTemplate(id, templateId)) ?? false),
    deleteView: (viewId) =>
      Promise.resolve(apply((s) => s.deleteView(id, viewId)) ?? false),
    duplicateRows: (rowIds) =>
      Promise.resolve(apply((s) => s.duplicateRows(id, rowIds)) ?? []),
    duplicateView: (viewId) =>
      Promise.resolve(apply((s) => s.duplicateView(id, viewId))),
    reorderRows: (rowId, afterRowId) => {
      apply((s) => s.reorderRows(id, rowId, afterRowId));
    },
    reorderViews: (viewIds) => {
      apply((s) => s.reorderViews(id, viewIds));
    },
    setView: (viewId, patch) => {
      apply((s) => s.setView(id, viewId, patch));
    },
    updateTemplate: (templateId, patch) =>
      Promise.resolve(apply((s) => s.updateTemplate(id, templateId, patch))),
    write: (rows, additions) =>
      rows.length + (additions?.added?.length ?? 0) > 0 &&
      apply((s) => {
        s.write(id, rows, additions);
        return true;
      }) === true,
  };
}

function useSheetDatabase(databaseId: string): DatabaseData {
  const editor = useEditor();
  const { openPage, syncEnabled } = React.useContext(SheetsContext);
  const state = useEditorSelector(
    (current) => readSheetDatabaseFromEditor(current, databaseId),
    { dependsOn: { recordSet: sheetDatabaseRecordSet }, equalityFn: sameState }
  );
  const edit = React.useMemo(
    () => createSheetDatabaseEdit(editor, databaseId),
    [editor, databaseId]
  );
  const openRow = React.useCallback(
    (rowId: string) => openPage(databaseId, rowId),
    [databaseId, openPage]
  );

  if (!state) return { status: syncEnabled ? 'loading' : 'missing' };

  return {
    database: state.snapshot,
    edit,
    openPage: openRow,
    saving: false,
    status: 'ready',
  };
}

function useSheetDatabaseList(): readonly DatabaseSummary[] {
  return useEditorSelector(
    (current): readonly DatabaseSummary[] => {
      const snapshot = readSheetDatabaseFromEditor(current)?.snapshot;
      return snapshot
        ? [
            {
              icon: null,
              id: snapshot.id,
              title: snapshot.title,
              views: snapshot.views.map(({ id, layout, name }) => ({
                id,
                layout,
                name,
              })),
            },
          ]
        : [];
    },
    {
      dependsOn: { recordSet: sheetDatabaseRecordSet },
      equalityFn: (next, previous) =>
        JSON.stringify(next) === JSON.stringify(previous),
    }
  );
}

/** Client plugins of the Sheets workspace; a synced room server mirrors their schema. */
export const ArtifactSheetsKit = [
  ...BasicBlocksKit,
  ...BasicMarksKit,
  ...LedgerTableKit,
  DatabasePlugin.configure({
    component: DatabaseElement,
    initialState: {
      useDatabase: useSheetDatabase,
      useDatabaseList: useSheetDatabaseList,
    },
  }),
  BaseSheetDatabasePlugin,
];

function updateSheetState(
  editor: SheetRecordsEditor,
  databaseId: string,
  update: (state: SheetDatabaseState) => SheetDatabaseState
) {
  editor.update((tx) => {
    const state = readSheetDatabase(tx.records, databaseId);
    if (state) writeSheetDatabaseState(tx, update(state));
  });
}

type Draft = { rowId: string; value: string };

function RowPeekDrawer({
  databaseId,
  onClose,
  onQuoteToChat,
  rowId,
}: {
  databaseId: string;
  onClose: () => void;
  onQuoteToChat?: (text: string) => void;
  rowId: string | null;
}) {
  const editor = useEditor();
  const state = useEditorSelector(
    (current) => readSheetDatabaseFromEditor(current, databaseId),
    { dependsOn: { recordSet: sheetDatabaseRecordSet }, equalityFn: sameState }
  );
  const data = useSheetDatabase(databaseId);
  const edit = data.status === 'ready' ? data.edit : null;
  const autofill = useDatabaseAutofill(state?.snapshot ?? null, edit);
  const row = state?.snapshot.rows.find((r) => r.id === rowId) ?? null;
  const [titleDraft, setTitleDraft] = React.useState<Draft | null>(null);
  const [notesDraft, setNotesDraft] = React.useState<Draft | null>(null);
  const notesId = React.useId();
  const [formulaDraft, setFormulaDraft] = React.useState<{
    expression: string;
    propertyId: string;
  } | null>(null);
  const storedNotes = (row && state?.notes[row.id]) ?? '';
  const title =
    titleDraft && titleDraft.rowId === row?.id
      ? titleDraft.value
      : (row?.title ?? '');
  const notes =
    notesDraft && notesDraft.rowId === row?.id ? notesDraft.value : storedNotes;

  if (!state) return null;
  const { formulas, snapshot } = state;
  const aiProperties = snapshot.properties.flatMap((prop) =>
    prop.type !== 'title' && prop.ai && canAutofill(prop) ? [prop] : []
  );
  const nameOf = (propertyId: string) =>
    snapshot.properties.find((prop) => prop.id === propertyId)?.name ??
    propertyId;

  const commitTitle = () => {
    if (row && edit && title.trim() !== (row.title ?? '')) {
      edit.write([{ rowId: row.id, title: title.trim() || null }]);
    }
    setTitleDraft(null);
  };
  const commitNotes = () => {
    setNotesDraft(null);
    if (!row || notes === storedNotes) return;
    updateSheetState(editor, databaseId, (current) => ({
      ...current,
      notes: { ...current.notes, [row.id]: notes },
    }));
  };
  const commitFormula = () => {
    if (!formulaDraft) return;
    const expression = formulaDraft.expression.trim();
    updateSheetState(editor, databaseId, (current) => ({
      ...current,
      formulas: { ...current.formulas, [formulaDraft.propertyId]: expression },
    }));
    setFormulaDraft(null);
  };
  const quote = () => {
    if (!row) return;
    const lines = snapshot.properties.flatMap((prop) => {
      if (prop.type === 'title') return [];
      const view = readCell(prop, row.cells[prop.id], row);
      const personName = (id: string) =>
        snapshot.people?.find((person) => person.id === id)?.name ?? id;
      let value = '';
      switch (view.type) {
        case 'checkbox': {
          value = view.value ? 'Yes' : '';
          break;
        }
        case 'files': {
          value = view.value.join(', ');
          break;
        }
        case 'multi-select': {
          value = view.value.map((option) => option.name).join(', ');
          break;
        }
        case 'person': {
          value = view.value.map(personName).join(', ');
          break;
        }
        case 'select':
        case 'status': {
          value = view.value?.name ?? '';
          break;
        }
        default: {
          value = view.value === null ? '' : String(view.value);
        }
      }
      return value ? [`- ${prop.name}: ${value}`] : [];
    });
    onQuoteToChat?.(
      [
        `Row "${row.title ?? 'Untitled'}" in ${snapshot.title ?? 'database'}:`,
        ...lines,
        notes ? `- Notes: ${notes}` : '',
      ]
        .filter(Boolean)
        .join('\n')
    );
  };

  return (
    <Sheet open={row !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        className="w-full gap-0 overflow-y-auto overscroll-contain p-0 pb-[max(1rem,env(safe-area-inset-bottom))] sm:max-w-md"
        data-sheet-row-peek=""
      >
        <SheetHeader className="gap-1 border-b px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-3">
          <SheetDescription className="text-xs">
            {snapshot.title ?? 'Database'} · row
          </SheetDescription>
          <SheetTitle className="sr-only">{row?.title ?? 'Row'}</SheetTitle>
          <Input
            aria-label="Row title"
            className="h-9 border-transparent px-1 text-lg font-semibold shadow-none focus-visible:border-input pointer-coarse:text-base"
            disabled={!edit}
            onBlur={commitTitle}
            onChange={(event) => {
              if (row) {
                setTitleDraft({ rowId: row.id, value: event.target.value });
              }
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.currentTarget.blur();
            }}
            placeholder="Untitled"
            value={title}
          />
        </SheetHeader>

        {row && (
          <div className="flex flex-col gap-5 px-4 py-4">
            <DatabaseRowProperties databaseId={databaseId} rowId={row.id} />

            {Object.keys(formulas).length > 0 && (
              <section className="flex flex-col gap-1.5" data-sheet-formulas="">
                <h3 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                  <BracesIcon className="size-3.5" /> Formulas
                </h3>
                {Object.entries(formulas).map(([propertyId, expression]) =>
                  formulaDraft?.propertyId === propertyId ? (
                    <Input
                      aria-label={`${nameOf(propertyId)} formula`}
                      autoFocus
                      className="h-8 font-mono text-xs pointer-coarse:text-base"
                      key={propertyId}
                      onBlur={commitFormula}
                      onChange={(event) =>
                        setFormulaDraft({
                          expression: event.target.value,
                          propertyId,
                        })
                      }
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') commitFormula();
                        if (event.key === 'Escape') setFormulaDraft(null);
                      }}
                      value={formulaDraft.expression}
                    />
                  ) : (
                    <button
                      className="flex items-center justify-between gap-2 rounded-md border bg-muted/40 px-2.5 py-1.5 text-left font-mono text-xs tabular-nums hover:bg-accent disabled:pointer-events-none"
                      disabled={!edit}
                      key={propertyId}
                      onClick={() =>
                        setFormulaDraft({ expression, propertyId })
                      }
                      type="button"
                    >
                      <span className="truncate">
                        {nameOf(propertyId)} = {expression}
                      </span>
                      <span className="shrink-0 whitespace-nowrap text-muted-foreground">
                        = {String(row.cells[propertyId] ?? '—')}
                      </span>
                    </button>
                  )
                )}
              </section>
            )}

            {edit && aiProperties.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {aiProperties.map((prop) => (
                  <Button
                    disabled={
                      !autofill.available || autofill.isRunning(prop.id, row.id)
                    }
                    key={prop.id}
                    onClick={() => autofill.run(prop, [row])}
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    <PlateAiIcon className="size-3.5" />
                    Run AI Autofill · {prop.name}
                  </Button>
                ))}
              </div>
            )}

            <div className="flex flex-col gap-1.5">
              <label
                className="text-xs font-medium text-muted-foreground"
                htmlFor={notesId}
              >
                Notes
              </label>
              <Textarea
                className="min-h-28 text-sm pointer-coarse:text-base"
                disabled={!edit}
                onBlur={commitNotes}
                id={notesId}
                onChange={(event) => {
                  if (row) {
                    setNotesDraft({ rowId: row.id, value: event.target.value });
                  }
                }}
                placeholder="Add rollout notes…"
                value={notes}
              />
            </div>

            <div className="flex items-center justify-between gap-2 border-t pt-3">
              {onQuoteToChat ? (
                <Button
                  onClick={quote}
                  size="sm"
                  type="button"
                  variant="secondary"
                >
                  <QuoteIcon />
                  Quote to chat
                </Button>
              ) : (
                <span />
              )}
              {edit && (
                <Button
                  className="text-destructive hover:text-destructive"
                  onClick={() => {
                    void edit.archiveRows([row.id]);
                    onClose();
                  }}
                  size="sm"
                  type="button"
                  variant="ghost"
                >
                  <Trash2Icon />
                  Delete row
                </Button>
              )}
            </div>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

function SeedLocalSheet({ enabled }: { enabled: boolean }) {
  const editor = useEditor();

  React.useEffect(() => {
    if (!enabled || readSheetDatabaseFromEditor(editor)) return;
    editor.update((tx) => {
      if (!readSheetDatabase(tx.records)) {
        seedSheetDatabaseRecords(tx, createInitialSheetDatabaseState());
      }
    });
  }, [editor, enabled]);

  return null;
}

// A synced client starts blank and takes the room snapshot, so its local
// value never races or duplicates the server's seeded ledger and database.
const SYNCED_PLACEHOLDER_SHEET_DOC: Value = [
  { children: [{ text: '' }], type: 'paragraph' },
];

const SHEET_STOP_MESSAGES: Readonly<Record<string, string>> = {
  auth: 'Your session expired before this sheet could sync. Recover to reconnect.',
  protocol: 'A newer version is available. Refresh to keep syncing this sheet.',
  room: 'This sheet room is temporarily unavailable. Recover to retry.',
  unservable:
    'This sheet cannot sync with the server right now. Copy or export your content.',
};

function SheetsCanvasViewport({
  syncEnabled,
  title,
}: Readonly<{ syncEnabled: boolean; title: string }>) {
  const editor = useEditor();
  const syncApi = useSyncApi(editor);
  const status = useSyncStatus(syncApi ? editor : null);
  const hasSheetContent = useEditorSelector(
    (current) =>
      current.read
        .value()
        .children.some(
          (node) =>
            'type' in node &&
            (node.type === 'table' || node.type === 'database')
        ),
    { dependsOn: 'document' }
  );
  const [recovering, setRecovering] = React.useState(false);

  const isStopped = Boolean(
    syncEnabled && syncApi && status.connection === 'stopped'
  );
  const isWaitingForSheet = Boolean(
    syncEnabled && syncApi && !isStopped && !hasSheetContent
  );

  const handleRecover = async () => {
    if (!syncApi || recovering) return;
    setRecovering(true);
    try {
      await syncApi.recover();
    } finally {
      setRecovering(false);
    }
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto overscroll-contain">
      {isStopped ? (
        <div
          className="m-4 flex min-h-[360px] flex-1 items-center justify-center rounded-xl border border-dashed bg-muted/15 p-6 sm:m-5"
          data-slot="sheets-recovery-state"
          role="status"
        >
          <div className="flex w-full max-w-sm flex-col items-center gap-3 rounded-xl border bg-card p-6 text-center shadow-xs">
            <div className="flex size-10 items-center justify-center rounded-full border bg-muted text-foreground">
              <TriangleAlertIcon className="size-4" />
            </div>
            <div className="space-y-1">
              <p className="text-sm font-medium text-foreground">
                Sheet sync paused
              </p>
              <p className="text-xs text-pretty text-muted-foreground">
                {SHEET_STOP_MESSAGES[status.stoppedReason ?? ''] ??
                  'Live sync stopped unexpectedly. Recover to reconnect.'}
              </p>
            </div>
            {status.stoppedReason === 'protocol' ? (
              <Button
                className="extend-touch-target gap-1.5"
                data-sync-action="canvas-refresh"
                onClick={() => {
                  if (typeof window !== 'undefined') {
                    window.location.reload();
                  }
                }}
                size="sm"
                type="button"
              >
                <RefreshCwIcon className="size-3.5" />
                Refresh
              </Button>
            ) : status.stoppedReason === 'unservable' ? null : (
              <Button
                className="extend-touch-target gap-1.5"
                data-sync-action="canvas-recover"
                disabled={recovering}
                onClick={() => {
                  void handleRecover();
                }}
                size="sm"
                type="button"
              >
                <RefreshCwIcon className="size-3.5" />
                {recovering ? 'Recovering…' : 'Recover'}
              </Button>
            )}
          </div>
        </div>
      ) : isWaitingForSheet ? (
        <div
          className="m-4 flex min-h-[360px] flex-1 items-center justify-center rounded-xl border bg-muted/15 p-6 text-xs text-muted-foreground sm:m-5"
          data-slot="sheets-connecting-state"
          role="status"
        >
          <div className="inline-flex items-center gap-2">
            <Loader2Icon className="size-4 animate-spin" />
            <span>Connecting sheet…</span>
          </div>
        </div>
      ) : null}
      <EditorContent
        aria-label={title}
        className={cn(
          'mx-auto min-h-full w-full max-w-5xl min-w-0 px-5 py-5 ps-11 text-[15px] leading-7 outline-none sm:px-10 sm:py-8 sm:ps-14 [&>:first-child]:mt-0 [&>:first-child_h1]:mt-0 [&>:first-child_h2]:mt-0 [&>:first-child_h3]:mt-0 [&_h2]:mb-3 [&_h2]:text-2xl [&_h2]:font-semibold [&_h2]:tracking-tight [&_h3]:mt-6 [&_h3]:mb-2 [&_h3]:text-base [&_h3]:font-semibold [&_p]:mb-3 [&_p]:text-sm [&_p]:text-muted-foreground',
          (isStopped || isWaitingForSheet) && 'sr-only'
        )}
      />
    </div>
  );
}

/** Ledger + synced database workspace with formula columns, AI autofill, and a side-peek row drawer. */
export function ArtifactSheetsWorkspace({
  aiAutofill,
  className,
  headerTarget,
  initialDocument,
  onQuoteToChat,
  plugins,
  schema,
  syncEnabled = false,
  syncStatusSlot,
  title = 'Q4 Pricing & Capacity Model',
}: {
  aiAutofill?: DatabaseAutofillAdapter;
  className?: string;
  headerTarget?: HTMLElement | null;
  initialDocument?: Value;
  onQuoteToChat?: (text: string) => void;
  plugins?: readonly PluginReference[];
  schema?: EditorApplicationSchema;
  syncEnabled?: boolean;
  syncStatusSlot?: React.ReactNode;
  title?: string;
}) {
  const [peek, setPeek] = React.useState<{
    databaseId: string;
    rowId: string;
  } | null>(null);
  const editor = useCreateEditor({
    initialValue: syncEnabled
      ? SYNCED_PLACEHOLDER_SHEET_DOC
      : (initialDocument ?? createInitialSheetDocument()),
    plugins: [...ArtifactSheetsKit, ...(plugins ?? [])],
    ...(schema ? { schema } : {}),
  });

  React.useEffect(() => {
    editor.plugin(DatabasePlugin).store.set({ aiAutofill: aiAutofill ?? null });
  }, [aiAutofill, editor]);

  const context = React.useMemo(
    () => ({
      openPage: (databaseId: string, rowId: string) =>
        setPeek({ databaseId, rowId }),
      syncEnabled,
    }),
    [syncEnabled]
  );

  const headerActions = (
    <>
      {syncStatusSlot}
      {onQuoteToChat && (
        <Button
          className="extend-touch-target h-7 gap-1 px-2 text-xs"
          onClick={() =>
            onQuoteToChat(
              'Check the Q4 Pricing Sheet totals and the Pilot Pipeline monthly value, and flag margin risk for 20% annual discounts.'
            )
          }
          size="sm"
          type="button"
          variant="ghost"
        >
          <QuoteIcon className="size-3.5" />
          <span className="hidden sm:inline">Cite sheet</span>
        </Button>
      )}
    </>
  );

  return (
    <SheetsContext value={context}>
      <EditorRoot editor={editor}>
        <div
          className={cn(
            'flex h-full min-h-0 flex-col bg-background',
            className
          )}
          data-slot="artifact-sheets"
        >
          {headerTarget === undefined ? (
            <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b px-3">
              <div className="flex min-w-0 items-center gap-2">
                <TableIcon className="size-4 shrink-0 text-muted-foreground" />
                <span className="truncate text-sm font-medium">{title}</span>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {headerActions}
              </div>
            </div>
          ) : headerTarget ? (
            createPortal(headerActions, headerTarget)
          ) : null}

          <SheetsCanvasViewport syncEnabled={syncEnabled} title={title} />
        </div>
        <SeedLocalSheet enabled={!syncEnabled} />
        <RowPeekDrawer
          databaseId={peek?.databaseId ?? ''}
          onClose={() => setPeek(null)}
          onQuoteToChat={onQuoteToChat}
          rowId={peek?.rowId ?? null}
        />
      </EditorRoot>
    </SheetsContext>
  );
}
