'use client';

import { cn } from 'cn';
import {
  CheckCheckIcon,
  FileTextIcon,
  LockIcon,
  RotateCcwIcon,
  TableIcon,
  XIcon,
} from 'lucide-react';
import {
  type DataSourceDefinition,
  parseFrontmatterRecord,
  type PortalAccessRule,
  type PortalDefinition,
  type WorkspaceRecord,
} from 'platejs/database/records';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { LockKit } from '@/registry/components/editor/lock';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import {
  LedgerTableKit,
  RecordsQueryKit,
  RecordsQueryPlugin,
  RelationalWorkspaceView,
} from '@/registry/components/editor/records';
import {
  DataSourcesProvider,
  LinkedViewKit,
  LinkedViewPlugin,
} from '@/registry/components/editor/records-autofill-views';
import { createLinkedViewNode } from '@/registry/components/editor/records-autofill-views-plugin';
import { createRecordsQueryNode } from '@/registry/components/editor/records-plugin';
import {
  DatabasePortalView,
  PortalViewAsBar,
} from '@/registry/components/editor/records-portal';
import { TableIoWorkbench } from '@/registry/components/editor/records-tableio';
import { RowAutomationsWorkbench } from '@/registry/components/editor/row-automations';
import {
  TableDataToolsContext,
  TableKit,
} from '@/registry/components/editor/table';
import {
  SectorPresetPicker,
  useSectorPreset,
} from '@/registry/examples/sector-preset-picker';
import {
  EXECUTIVE_DASHBOARD_VIEW_SPEC,
  INITIAL_AUTOFILL_SOURCES,
  PRIMARY_LINKED_VIEW_SPEC,
} from '@/registry/examples/values/ai-autofill-views-presets';
import {
  PORTAL_PERSONAS,
  PORTAL_PRESETS,
  PORTAL_WORKSPACE,
} from '@/registry/examples/values/portal-presets';
import {
  INITIAL_RELATIONAL_ACCOUNTS,
  RECORDS_SECTOR_PRESETS,
  type RecordsSectorPreset,
  syncRecordsToNotes,
} from '@/registry/examples/values/records-presets';
import {
  ROW_AUTOMATIONS_PEOPLE,
  ROW_AUTOMATIONS_SECTOR_PRESETS,
  type RowAutomationsSectorPreset,
} from '@/registry/examples/values/row-automations-presets';
import {
  TABLEIO_COLUMN_FORMATS,
  TABLEIO_SOURCES,
  TABLEIO_WORKBOOK_NAME,
  TABLEIO_WORKSPACE,
} from '@/registry/examples/values/tableio-presets';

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
    editor
      .plugin(RecordsQueryPlugin)
      .store.set({ onRecordsChange: handleRecordsChange, records });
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
      <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/20 px-3 py-1.5 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <SectorPresetPicker
            options={RECORDS_SECTOR_PRESETS}
            value={preset.id}
            onValueChange={onPresetChange}
          />
          <span className="hidden text-muted-foreground sm:inline">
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
                  placeholder="Type a ledger formula like =qty * rate..."
                  variant="none"
                />
              </EditorContainer>
            </EditorFrame>
          </EditorRoot>
          <section
            aria-label="Accounts and deals"
            className="px-8 pb-8"
            data-slot="records-relations"
          >
            <h3 className="mb-2 text-sm font-semibold text-foreground">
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

const AI_VIEWS_INITIAL_VALUE = [
  {
    children: [{ text: 'Q4 Revenue & Launch Operations' }],
    level: 2,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'Both linked views below read the same workspace data sources. Run AI Autofill, edit any note cell to trigger staleness, add a monotonic auto-ID row, or switch to the Multi-Source Feed and Global Map.',
      },
    ],
    type: 'paragraph',
  },
  createLinkedViewNode(PRIMARY_LINKED_VIEW_SPEC),
  createLinkedViewNode(EXECUTIVE_DASHBOARD_VIEW_SPEC),
];

export function RecordsAiViewsPanel() {
  const [sources, setSources] = React.useState<readonly DataSourceDefinition[]>(
    INITIAL_AUTOFILL_SOURCES
  );

  const editor = useCreateEditor({
    initialValue: AI_VIEWS_INITIAL_VALUE,
    plugins: [...BasicBlocksKit, ...BasicMarksKit, ...LinkedViewKit],
  });

  React.useEffect(() => {
    editor.plugin(LinkedViewPlugin).store.set({ sources });
  }, [editor, sources]);

  return (
    <div data-slot="ai-autofill-views-demo">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/20 px-3 py-1.5 text-xs">
        <span className="font-medium text-foreground">
          {sources.length} workspace sources ·{' '}
          {sources.reduce((sum, s) => sum + s.rows.length, 0)} linked records
        </span>
        <Button
          className="h-7 gap-1.5 px-2.5 text-xs"
          size="sm"
          type="button"
          variant="ghost"
          onClick={() => setSources(INITIAL_AUTOFILL_SOURCES)}
        >
          <RotateCcwIcon className="size-3.5" />
          Reset workspace
        </Button>
      </div>

      <DataSourcesProvider sources={sources} onSourcesChange={setSources}>
        <EditorRoot editor={editor}>
          <EditorFrame>
            <EditorContainer variant="default">
              <Editor
                className="px-8 pt-4 pb-8"
                placeholder="Write notes alongside live multi-source linked views..."
                variant="none"
              />
            </EditorContainer>
          </EditorFrame>
        </EditorRoot>
      </DataSourcesProvider>
    </div>
  );
}

function PortalKindIcon({ kind }: { kind: PortalDefinition['kind'] }) {
  if (kind === 'approval-dashboard') {
    return <CheckCheckIcon className="size-3.5" />;
  }
  if (kind === 'intake-form') {
    return <FileTextIcon className="size-3.5" />;
  }
  return <TableIcon className="size-3.5" />;
}

const PERMISSION_FLAGS = [
  ['R', 'Read'],
  ['U', 'Update'],
  ['C', 'Create'],
  ['D', 'Delete'],
  ['S', 'Schema'],
] as const;

function RuleScope({
  portal,
  rule,
}: {
  portal: PortalDefinition;
  rule: PortalAccessRule;
}) {
  if (rule.scope === 'structure') return <>Structure</>;
  if (rule.scope === 'table') return <>All columns</>;
  const names = new Map(
    PORTAL_WORKSPACE.tables
      .find((table) => table.schema.id === portal.tableId)
      ?.schema.columns.map((column) => [column.id, column.name])
  );
  return (
    <>{(rule.columns ?? []).map((id) => names.get(id) ?? id).join(', ')}</>
  );
}

function AccessRules({ portal }: { portal: PortalDefinition }) {
  return (
    <aside
      aria-label="Access rules"
      className="flex flex-col gap-2 border-t border-border bg-muted/20 p-4 @5xl:border-t-0 @5xl:border-l"
      data-slot="database-portal-rules"
    >
      <div className="flex items-center gap-1.5 text-xs font-semibold">
        <LockIcon className="size-3.5 text-muted-foreground" />
        Access rules
      </div>
      <ol className="flex flex-col gap-1.5">
        {portal.rules.map((rule) => (
          <li
            key={rule.id}
            className="rounded-md border border-border bg-background px-2.5 py-2 text-xs"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="truncate text-muted-foreground">
                <RuleScope portal={portal} rule={rule} />
              </span>
              <span className="flex shrink-0 gap-0.5">
                {PERMISSION_FLAGS.map(([flag, label]) => {
                  const allowed = rule.permissions[flag];
                  if (allowed === undefined) return null;
                  return (
                    <span
                      key={flag}
                      className={cn(
                        'rounded px-1 py-px font-mono text-[10px] font-semibold',
                        allowed
                          ? 'bg-primary/10 text-primary'
                          : 'bg-destructive/10 text-destructive'
                      )}
                      title={`${allowed ? 'Allow' : 'Deny'} ${label}`}
                    >
                      {flag}
                    </span>
                  );
                })}
              </span>
            </div>
            <code className="mt-1 block font-mono text-[11px] leading-snug break-words text-foreground">
              {rule.condition ?? 'Everyone'}
            </code>
            {rule.memo && (
              <p className="mt-1 text-[11px] text-muted-foreground">
                {rule.memo}
              </p>
            )}
          </li>
        ))}
      </ol>
    </aside>
  );
}

export function RecordsPortalsPanel() {
  const [workspace, setWorkspace] = React.useState(PORTAL_WORKSPACE);
  const [portalId, setPortalId] = React.useState<string>(PORTAL_PRESETS[0].id);
  const [actorId, setActorId] = React.useState(PORTAL_PERSONAS[1].actor.id);
  const [wirePayloadOpen, setWirePayloadOpen] = React.useState(false);

  const portal =
    PORTAL_PRESETS.find((item) => item.id === portalId) ?? PORTAL_PRESETS[0];
  const persona =
    PORTAL_PERSONAS.find((item) => item.actor.id === actorId) ??
    PORTAL_PERSONAS[0];
  const edited = workspace !== PORTAL_WORKSPACE;

  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      data-slot="database-portal-demo"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/20 px-3 py-1.5">
        <div
          aria-label="Portals"
          className="flex flex-wrap items-center gap-1"
          role="tablist"
        >
          {PORTAL_PRESETS.map((item) => {
            const selected = item.id === portal.id;
            return (
              <Button
                key={item.id}
                aria-selected={selected}
                className="h-7 gap-1.5 px-2.5 text-xs"
                role="tab"
                size="sm"
                type="button"
                variant={selected ? 'secondary' : 'ghost'}
                onClick={() => setPortalId(item.id)}
              >
                <PortalKindIcon kind={item.kind} />
                {item.name}
              </Button>
            );
          })}
        </div>
        {edited && (
          <Button
            className="h-7 gap-1.5 px-2 text-xs"
            size="sm"
            type="button"
            variant="ghost"
            onClick={() => setWorkspace(PORTAL_WORKSPACE)}
          >
            <RotateCcwIcon className="size-3.5" />
            Restore requests
          </Button>
        )}
      </div>

      <PortalViewAsBar
        actorId={persona.actor.id}
        personas={PORTAL_PERSONAS}
        portal={portal}
        wirePayloadOpen={wirePayloadOpen}
        workspace={workspace}
        onActorChange={setActorId}
        onWirePayloadOpenChange={setWirePayloadOpen}
      />

      <div className="grid min-h-0 flex-1 @5xl:grid-cols-[minmax(0,1fr)_300px]">
        <div className="min-w-0" role="tabpanel">
          <div className="px-4 pt-4 pb-2">
            <h3 className="text-sm font-semibold text-foreground">
              {portal.name}
            </h3>
            <p className="text-xs text-muted-foreground">
              {portal.description}
            </p>
          </div>
          <DatabasePortalView
            key={`${portal.id}:${persona.actor.id}`}
            actor={persona.actor}
            portal={portal}
            wirePayloadOpen={wirePayloadOpen}
            workspace={workspace}
            onWorkspaceChange={setWorkspace}
          />
        </div>
        <AccessRules portal={portal} />
      </div>
    </div>
  );
}

// The table's generic sort would reorder rows that automations address by id.
const TABLE_DATA_TOOLS = { csv: false, sort: false };

const ACTOR_NAMES = Object.fromEntries(
  ROW_AUTOMATIONS_PEOPLE.map((person) => [person.actorId, person.printedName])
);

function RowAutomationsDemoWorkbench({
  onPresetChange,
  preset,
}: {
  onPresetChange: (id: RowAutomationsSectorPreset['id']) => void;
  preset: RowAutomationsSectorPreset;
}) {
  const [actorId, setActorId] = React.useState(preset.initialActor);
  const actor =
    ROW_AUTOMATIONS_PEOPLE.find((person) => person.actorId === actorId) ??
    ROW_AUTOMATIONS_PEOPLE[0];

  const editor = useCreateEditor({
    initialValue: preset.value,
    plugins: [...BasicNodesKit, ...TableKit, ...LockKit],
  });

  return (
    <EditorRoot editor={editor}>
      <div
        className="flex min-h-0 flex-col gap-3 p-3"
        data-slot="row-automations-demo"
      >
        <div className="flex flex-wrap items-center gap-2">
          <div
            aria-label="View as"
            className="flex flex-wrap items-center gap-0.5 rounded-full border bg-muted/40 p-0.5"
            role="radiogroup"
          >
            {ROW_AUTOMATIONS_PEOPLE.map((person) => {
              const selected = person.actorId === actorId;

              return (
                <button
                  aria-checked={selected}
                  className={cn(
                    'flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition-colors',
                    selected
                      ? 'bg-background text-foreground shadow-xs'
                      : 'text-muted-foreground hover:text-foreground'
                  )}
                  data-actor={person.actorId}
                  key={person.actorId}
                  role="radio"
                  type="button"
                  onClick={() => setActorId(person.actorId)}
                >
                  {person.isAgent ? (
                    <PlateAiIcon className="size-3.5" />
                  ) : (
                    <span
                      aria-hidden
                      className="flex size-4 items-center justify-center rounded-full bg-foreground/10 text-[9px] font-semibold"
                    >
                      {person.printedName[0]}
                    </span>
                  )}
                  {person.printedName}
                  {person.isAgent ? null : (
                    <span className="hidden font-normal text-muted-foreground sm:inline">
                      {person.role}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <SectorPresetPicker
            options={ROW_AUTOMATIONS_SECTOR_PRESETS}
            value={preset.id}
            onValueChange={onPresetChange}
          />
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-3 lg:flex-row lg:items-stretch">
          <TableDataToolsContext.Provider value={TABLE_DATA_TOOLS}>
            <EditorFrame className="min-h-[300px] min-w-0 flex-1 lg:min-h-[480px]">
              <EditorContainer>
                <Editor className="px-6 sm:px-8" variant="demo" />
              </EditorContainer>
            </EditorFrame>
          </TableDataToolsContext.Provider>

          <RowAutomationsWorkbench
            actor={actor}
            actorNames={ACTOR_NAMES}
            buttons={preset.buttons}
            columns={preset.columns}
            initialRows={preset.rows}
            rules={preset.rules}
            tableId={preset.tableId}
            tableTitle={preset.tableTitle}
          />
        </div>
      </div>
    </EditorRoot>
  );
}

export function RecordsAutomationsPanel() {
  const [presetId, setPresetId] = useSectorPreset(
    ROW_AUTOMATIONS_SECTOR_PRESETS,
    'procurement'
  );
  const preset =
    ROW_AUTOMATIONS_SECTOR_PRESETS.find((item) => item.id === presetId) ??
    ROW_AUTOMATIONS_SECTOR_PRESETS[0];

  return (
    <RowAutomationsDemoWorkbench
      key={preset.id}
      preset={preset}
      onPresetChange={setPresetId}
    />
  );
}

export function RecordsTableIoPanel() {
  return (
    <div className="p-3" data-slot="table-io-demo">
      <TableIoWorkbench
        baseline={TABLEIO_WORKSPACE}
        columnFormats={TABLEIO_COLUMN_FORMATS}
        sources={TABLEIO_SOURCES}
        title={TABLEIO_WORKBOOK_NAME}
      />
    </div>
  );
}
