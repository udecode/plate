'use client';

import { BracesIcon, QuoteIcon, TableIcon, Trash2Icon } from 'lucide-react';
import type { Editor, NodeJSON, Plugin } from 'platejs';
import {
  applyOps,
  applySchemaChange,
  applyViewPatch,
  createDatabaseKey,
  type DatabaseEdit,
  type DatabaseHost,
  type DatabaseId,
  type DatabaseModel,
  DatabasePlugin,
  type DatabaseRowTemplate,
  type DatabaseSummary,
  type DatabaseView,
  emptyViewConfig,
  isStorableText,
  isWire,
  MAX_NAME_LENGTH,
  MAX_VIEWS,
  mergeViewConfig,
  parseStoredCells,
  readCell,
  type RecordDelta,
  type RecordMeta,
  recordMetaOf,
  type RecordOp,
  type RecordRow,
  type RecordSource,
  type RowId,
  rowId as parseRowId,
  type SourceStatus,
  textOfNumber,
  type WriteFailure,
  type WriteSettlement,
} from 'platejs/database';
import { DatabaseProvider, useDatabaseSource } from 'platejs/database/react';
import {
  EditorRoot,
  useCreateEditor,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
} from 'platejs/react';
import { syncStatus, syncWhenSynced } from 'platejs/sync';
import * as React from 'react';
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
import { useHasBlock } from '@/registry/hooks/use-has-block';

import type { EditorApplicationSchema } from './agent-workspace-types';
import {
  ARTIFACT_HEADER_BUTTON,
  ARTIFACT_MODALITY_PADDING,
  ARTIFACT_TYPOGRAPHY,
  ArtifactModalityShell,
} from './artifact-modality-shell';
import {
  BaseSheetDatabasePlugin,
  createInitialSheetDatabaseState,
  createInitialSheetDocument,
  readSheetDatabase,
  readSheetDatabaseFromEditor,
  sameJson,
  type SheetDatabase,
  type SheetDatabaseState,
  seedSheetDatabaseRecords,
  SHEET_RECORD_LIMITS,
  writeSheetDatabaseState,
} from './artifact-sheets-plugin';
import { BasicBlocksKit } from './basic-blocks';
import { BasicMarksKit } from './basic-marks';
import { DatabaseKit } from './database';
import { canAutofill, useDatabaseAutofill } from './database-autofill';
import { DatabaseRowProperties } from './database-row-properties';
import { useTableEdit } from './database-views';
import { PlateAiIcon } from './plate-ai-icon';
import { LedgerTableKit } from './records';

const isRecordChange = ({
  change,
  changes,
}: Parameters<Parameters<Editor['subscribe']>[0]>[0]) =>
  change.origin === 'remote' ||
  changes.length === 0 ||
  [change, ...changes].some(({ steps }) =>
    steps.some((step) => step.kind === 'record')
  );

/** Why the document took nothing of a change, for the person who made it. */
function refusalOf(code: string): WriteFailure {
  const isFull = code.startsWith('CAPACITY_EXCEEDED');

  return {
    code: isFull ? 'CAPACITY_EXCEEDED' : 'DENIED',
    message: isFull
      ? 'This sheet cannot take that many cells at once.'
      : `This sheet refused the change (${code}).`,
    ok: false,
  };
}

/** The synced records of one Sheets database as a table. The undo of the document takes its writes back. */
export function createSheetRecordSource(
  editor: Editor,
  id: DatabaseId,
  emptyStatus: SourceStatus = 'missing'
): RecordSource {
  const rows = new Map<RowId, RecordRow>();
  const listeners = new Set<(delta: RecordDelta) => void>();
  const endings = new Set<
    (requestId: string, answer: WriteSettlement) => void
  >();
  let meta: RecordMeta | null = null;
  let status: SourceStatus = emptyStatus;
  let revision = 0;

  const load = () => {
    const from = revision;
    const wasStatus = status;
    const wasMeta = meta;
    const snapshot = readSheetDatabase(editor, id)?.snapshot;
    const changed = new Map<RowId, RecordRow | null>(
      [...rows.keys()].map((key) => [key, null])
    );

    for (const row of snapshot?.rows ?? []) {
      if (sameJson(rows.get(row.id), row)) changed.delete(row.id);
      else changed.set(row.id, row);
    }
    for (const [key, row] of changed) {
      if (row) rows.set(key, row);
      else rows.delete(key);
    }

    status = snapshot ? 'ready' : emptyStatus;
    if (snapshot) {
      const { id: _, rows: __, ...model } = snapshot;

      if (!sameJson(meta?.model, model)) {
        const next = recordMetaOf(id, model);

        // The views of the table start again for another schema, so one that says the same stays.
        meta =
          meta && sameJson(meta.schema, next.schema)
            ? { ...next, schema: meta.schema }
            : next;
      }
    }
    if (status === wasStatus && meta === wasMeta && changed.size === 0) return;

    revision += 1;

    const delta: RecordDelta =
      status === wasStatus
        ? {
            changed,
            from,
            kind: 'rows',
            to: revision,
            ...(meta && meta !== wasMeta && { meta }),
          }
        : { kind: 'reset', reason: 'checkpoint', to: revision };

    for (const listener of [...listeners]) listener(delta);
  };

  load();

  const stop = editor.subscribe((receipt) => {
    if (isRecordChange(receipt)) load();
  });

  const commit = (ops: readonly RecordOp[], requestId: string) => {
    let isDirty = false;
    const sent = editor.updateResult((tx) => {
      const state = readSheetDatabase(tx, id);

      if (!state) {
        return {
          code: 'NOT_LOADED',
          message: 'This sheet is not there yet.',
          ok: false,
        } as const;
      }

      const next = new Map(state.snapshot.rows.map((row) => [row.id, row]));
      const applied = applyOps((row) => next.get(row) ?? null, ops, {
        batchId: requestId,
        // The copy has the position of its row, so the longer id puts it right behind.
        copyId: (row) => `${row}~${createDatabaseKey()}` as RowId,
        hasPages: true,
      });

      if (!applied.ok) return applied;

      const updatedAt = new Date().toISOString();

      for (const [key, row] of applied.after) {
        const createdAt = next.get(key)?.createdAt ?? updatedAt;

        if (row && !row.isArchived) {
          next.set(key, { ...row, createdAt, updatedAt });
        } else {
          next.delete(key);
        }
      }
      writeSheetDatabaseState(tx, {
        ...state,
        snapshot: { ...state.snapshot, rows: [...next.values()] },
      });
      isDirty = tx.state.doc !== editor.doc;

      return applied;
    });

    if (sent.status === 'refused') {
      return { isOpen: false, result: refusalOf(sent.code) };
    }

    return {
      // A larger transaction holds the write, and can still drop it. Nobody has heard an answer until then.
      isOpen: sent.value.ok && isDirty && sent.status === 'unchanged',
      result: sent.value,
    };
  };

  return {
    id,
    hasPages: true,
    undo: 'document',
    get meta() {
      return meta;
    },
    get revision() {
      return revision;
    },
    get status() {
      return status;
    },
    rows: () => (status === 'ready' ? rows : null),
    subscribe: (listener) => {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
    settled: (listener) => {
      endings.add(listener);

      return () => endings.delete(listener);
    },
    write: (ops, options) => {
      const requestId =
        (typeof options === 'string' ? options : options?.requestId) ??
        createDatabaseKey();
      const { isOpen, result } = commit(ops, requestId);
      const answer: WriteSettlement = result.ok
        ? {
            batchId: result.batchId,
            created: result.created,
            generation: 0,
            inverse: result.inverse,
            ok: true,
            requestId,
            revision,
          }
        : result;

      if (!isOpen) {
        for (const listener of [...endings]) listener(requestId, answer);
      }

      return answer;
    },
    flush: async () => {
      try {
        if (syncStatus(editor).pending) await syncWhenSynced(editor);

        return { generation: 0, ok: true, revision };
      } catch {
        return {
          code: 'UNKNOWN',
          message: 'The room did not confirm the edits',
          ok: false,
        };
      }
    },
    dispose: () => {
      stop();
      listeners.clear();
      endings.clear();
    },
  };
}

/** Changes the properties, views and templates of a Sheets database, each in one editor update. */
export function createSheetDatabaseEdit(
  editor: Editor,
  id: DatabaseId
): DatabaseEdit {
  const read = () => readSheetDatabase(editor, id)?.snapshot;
  const apply = (
    change: (database: SheetDatabase) => Partial<DatabaseModel>
  ): boolean => {
    try {
      const sent = editor.updateResult((tx) => {
        const state = readSheetDatabase(tx, id);

        if (!state) return false;

        const snapshot = { ...state.snapshot, ...change(state.snapshot) };

        writeSheetDatabaseState(tx, { ...state, snapshot });

        return true;
      });

      if (sent.status !== 'refused') return sent.value;

      toast.error(refusalOf(sent.code).message);

      return false;
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not save.');

      return false;
    }
  };
  const setViews = (
    change: (
      views: readonly DatabaseView[],
      database: SheetDatabase
    ) => readonly DatabaseView[]
  ) =>
    apply((database) => {
      const [first = database.views[0], ...rest] = change(
        database.views,
        database
      ).map((view, position) => ({ ...view, position }));

      return { views: [first, ...rest] };
    });
  const addView = (
    view: Omit<DatabaseView, 'id' | 'position'> | undefined
  ): DatabaseView | null => {
    const position = read()?.views.length ?? MAX_VIEWS;

    if (!view || position >= MAX_VIEWS) return null;

    const added = { ...view, id: createDatabaseKey(), position };

    return setViews((views) => [...views, added]) ? added : null;
  };
  const saveTemplate = (
    templateId: string,
    values: Partial<DatabaseRowTemplate>
  ): DatabaseRowTemplate | null => {
    const database = read();
    const templates = database?.templates ?? [];
    const before = templates.find((each) => each.id === templateId);
    const name = (values.name ?? before?.name ?? '')
      .trim()
      .slice(0, MAX_NAME_LENGTH);

    if (!database || !name || !isStorableText(name)) return null;

    const template: DatabaseRowTemplate = {
      icon: null,
      ...before,
      ...values,
      cells: parseStoredCells(
        database.properties,
        values.cells ?? before?.cells ?? {}
      ),
      id: templateId,
      name,
    };
    const others = templates.map((each) =>
      template.isDefault ? { ...each, isDefault: false } : each
    );

    return apply(() => ({
      templates: before
        ? others.map((each) => (each.id === templateId ? template : each))
        : [...others, template],
    }))
      ? template
      : null;
  };

  return {
    changeSchema: (change) => {
      apply(({ properties, views: [first, ...rest] }) => {
        const next = applySchemaChange(properties, change);
        const prune = (view: DatabaseView): DatabaseView => ({
          ...view,
          config: mergeViewConfig(view.config, {}, next),
        });

        return { properties: next, views: [prune(first), ...rest.map(prune)] };
      });
    },
    createView: (view) =>
      Promise.resolve(
        addView({
          config: emptyViewConfig(),
          groupBy: null,
          name: null,
          ...view,
        })
      ),
    deleteView: (viewId) => {
      const views = read()?.views ?? [];

      return Promise.resolve(
        views.length > 1 &&
          views.some((view) => view.id === viewId) &&
          setViews((current) => current.filter((view) => view.id !== viewId))
      );
    },
    duplicateView: (viewId) => {
      const view = read()?.views.find((each) => each.id === viewId);

      return Promise.resolve(
        addView(view && { ...view, name: view.name && `${view.name} copy` })
      );
    },
    reorderViews: (viewIds) => {
      const rank = (view: DatabaseView) => {
        const at = viewIds.indexOf(view.id);

        return at === -1 ? viewIds.length : at;
      };

      setViews((views) => [...views].sort((a, b) => rank(a) - rank(b)));
    },
    setView: (viewId, patch) => {
      setViews((views, { properties }) =>
        views.map((view) =>
          view.id === viewId ? applyViewPatch(view, patch, properties) : view
        )
      );
    },
    templates: {
      create: (values) =>
        Promise.resolve(saveTemplate(createDatabaseKey(), values)),
      remove: (templateId) =>
        Promise.resolve(
          apply(({ templates = [] }) => ({
            templates: templates.filter((each) => each.id !== templateId),
          }))
        ),
      update: (templateId, values) =>
        Promise.resolve(
          read()?.templates?.some((each) => each.id === templateId)
            ? saveTemplate(templateId, values)
            : null
        ),
    },
  };
}

type OpenRow = { databaseId: DatabaseId; rowId: RowId };

/** Every table in the records of one editor. */
function createSheetDatabaseHost(
  editor: Editor,
  emptyStatus: SourceStatus,
  onOpenRow: (row: OpenRow) => void
): DatabaseHost {
  const tables = new Map<
    DatabaseId,
    { edit: DatabaseEdit; source: RecordSource }
  >();
  let databases: readonly DatabaseSummary[] = [];
  const reach = (id: DatabaseId) => {
    const known = tables.get(id);

    if (known) return known;

    const table = {
      edit: createSheetDatabaseEdit(editor, id),
      source: createSheetRecordSource(editor, id, emptyStatus),
    };

    table.source.settled((_, answer) => {
      if (!answer.ok) toast.error(answer.message);
    });
    tables.set(id, table);

    return table;
  };

  return {
    databases: () => {
      const snapshot = readSheetDatabaseFromEditor(editor)?.snapshot;
      const next = snapshot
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

      if (!sameJson(databases, next)) databases = next;

      return databases;
    },
    edit: (id) => reach(id).edit,
    openPage: (pageId) => {
      const page = parseRowId(pageId);

      for (const [id, { source }] of tables) {
        if (page && source.rows()?.has(page)) {
          onOpenRow({ databaseId: id, rowId: page });
        }
      }
    },
    source: (id) => reach(id).source,
    subscribe: (listener) =>
      editor.subscribe((receipt) => {
        if (isRecordChange(receipt)) listener();
      }),
  };
}

/** Client plugins of the Sheets workspace; a synced room server mirrors their schema. */
export const ArtifactSheetsKit = [
  ...BasicBlocksKit,
  ...BasicMarksKit,
  ...LedgerTableKit,
  ...DatabaseKit,
  DatabasePlugin.configure({ limits: SHEET_RECORD_LIMITS }),
  BaseSheetDatabasePlugin,
];

function updateSheetState(
  editor: Editor,
  databaseId: string,
  update: (state: SheetDatabaseState) => SheetDatabaseState
) {
  const sent = editor.updateResult((tx) => {
    const state = readSheetDatabase(tx, databaseId);
    if (state) writeSheetDatabaseState(tx, update(state));
  });

  if (sent.status === 'refused') toast.error(refusalOf(sent.code).message);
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
    { dependsOn: 'document', equalityFn: sameJson }
  );
  const source = useDatabaseSource(databaseId);
  const edit = useTableEdit(source);
  const autofill = useDatabaseAutofill(source, edit);
  const row = state?.snapshot.rows.find((r) => r.id === rowId) ?? null;
  const [titleDraft, setTitleDraft] = React.useState<Draft | null>(null);
  const [notesDraft, setNotesDraft] = React.useState<Draft | null>(null);
  const notesId = React.useId();
  const [formulaDraft, setFormulaDraft] = React.useState<{
    expression: string;
    propertyId: string;
  } | null>(null);
  const storedNotes = (row && state?.notes[row.id]) ?? '';
  const resultOf = (propertyId: string) => {
    const value = row?.cells[propertyId];

    return typeof value === 'number' || isWire(value)
      ? textOfNumber(value)
      : '—';
  };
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
    if (row && title.trim() !== (row.title ?? '')) {
      edit?.setRow(row.id, { title: title.trim() || null });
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
        case 'number': {
          value = view.text;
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
                        = {resultOf(propertyId)}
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
                    edit.write([{ kind: 'archive', row: row.id }]);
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
  const readOnly = useEditorReadOnly();

  React.useEffect(() => {
    if (!enabled || readOnly || readSheetDatabaseFromEditor(editor)) return;
    editor.update((tx) => {
      if (!readSheetDatabase(tx)) {
        seedSheetDatabaseRecords(tx, createInitialSheetDatabaseState());
      }
    });
  }, [editor, enabled, readOnly]);

  return null;
}

// A synced client starts blank and takes the room snapshot, so its local
// value never races or duplicates the server's seeded ledger and database.
const isSheet = (node: NodeJSON) =>
  'type' in node && (node.type === 'table' || node.type === 'database');

const SYNCED_PLACEHOLDER_SHEET_DOC: readonly NodeJSON[] = [
  { children: [{ text: '' }], type: 'paragraph' },
];

const SHEET_STOP_MESSAGES: Readonly<Record<string, string>> = {
  auth: 'Your session expired before this sheet could sync. Recover to reconnect.',
  protocol: 'A newer version is available. Refresh to keep syncing this sheet.',
  room: 'This sheet room is temporarily unavailable. Recover to retry.',
  unservable:
    'This sheet cannot sync with the server right now. Copy or export your content.',
};

function SheetsShell({
  className,
  headerActions,
  syncEnabled,
  syncStatusSlot,
  title,
}: Readonly<{
  className?: string;
  headerActions: React.ReactNode;
  syncEnabled: boolean;
  syncStatusSlot?: React.ReactNode;
  title: string;
}>) {
  const hasSheetContent = useHasBlock(isSheet);

  return (
    <ArtifactModalityShell
      className={className}
      containDatabase
      dataSlot="artifact-sheets"
      headerActions={headerActions}
      icon={<TableIcon className="size-4 shrink-0 text-muted-foreground" />}
      status={syncStatusSlot}
      syncCanvas={{
        ariaLabel: title,
        cardClassName: 'm-4 sm:m-5',
        connectingLabel: 'Connecting sheet…',
        connectingSlot: 'sheets-connecting-state',
        contentClassName: cn(
          ARTIFACT_TYPOGRAPHY,
          ARTIFACT_MODALITY_PADDING,
          '[&_h2]:mt-0 [&_h2]:text-2xl [&_h3]:mt-6 [&_p]:text-sm [&_p]:text-muted-foreground'
        ),
        hasContent: hasSheetContent,
        messages: SHEET_STOP_MESSAGES,
        pausedTitle: 'Sheet sync paused',
        recoverySlot: 'sheets-recovery-state',
        syncEnabled,
      }}
      title={title}
    />
  );
}

/** Ledger + synced database workspace with formula columns, AI autofill, and a side-peek row drawer. */
export function ArtifactSheetsWorkspace({
  aiAutofill,
  className,
  initialDocument,
  onQuoteToChat,
  plugins,
  schema,
  syncEnabled = false,
  syncStatusSlot,
  title = 'Q4 Pricing & Capacity Model',
  userId,
}: {
  /** Fills the cells of an AI column. */
  aiAutofill?: DatabaseHost['autofill'];
  className?: string;
  initialDocument?: readonly NodeJSON[];
  onQuoteToChat?: (text: string) => void;
  plugins?: readonly Plugin[];
  schema?: EditorApplicationSchema;
  syncEnabled?: boolean;
  syncStatusSlot?: React.ReactNode;
  title?: string;
  userId?: string;
}) {
  const [peek, setPeek] = React.useState<OpenRow | null>(null);
  const editor = useCreateEditor({
    initialValue: syncEnabled
      ? SYNCED_PLACEHOLDER_SHEET_DOC
      : (initialDocument ?? createInitialSheetDocument()),
    plugins: [...ArtifactSheetsKit, ...(plugins ?? [])],
    ...(schema ? { schema } : {}),
    ...(userId ? { userId } : {}),
  });

  const tables = React.useMemo(
    () =>
      createSheetDatabaseHost(
        editor,
        syncEnabled ? 'loading' : 'missing',
        setPeek
      ),
    [editor, syncEnabled]
  );
  const host = React.useMemo(
    () => ({ ...tables, autofill: aiAutofill }),
    [aiAutofill, tables]
  );

  const headerActions = onQuoteToChat ? (
    <Button
      aria-label="Cite sheet"
      className={ARTIFACT_HEADER_BUTTON}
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
      <span className="hidden @[520px]:inline">Cite sheet</span>
    </Button>
  ) : null;

  return (
    <DatabaseProvider host={host}>
      <EditorRoot editor={editor}>
        <SheetsShell
          className={className}
          headerActions={headerActions}
          syncEnabled={syncEnabled}
          syncStatusSlot={syncStatusSlot}
          title={title}
        />
        <SeedLocalSheet enabled={!syncEnabled} />
        <RowPeekDrawer
          databaseId={peek?.databaseId ?? ''}
          key={peek?.databaseId}
          onClose={() => setPeek(null)}
          onQuoteToChat={onQuoteToChat}
          rowId={peek?.rowId ?? null}
        />
      </EditorRoot>
    </DatabaseProvider>
  );
}
