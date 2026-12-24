'use client';

import { cn } from 'cn';
import {
  CheckCheckIcon,
  FileTextIcon,
  LockIcon,
  RotateCcwIcon,
  TableIcon,
} from 'lucide-react';
import {
  nodeText,
  nodesPath,
  pointsEnd,
  selectionSet,
  getPluginStore,
} from 'platejs';
import type {
  DataSourceDefinition,
  PortalAccessRule,
  PortalDefinition,
} from 'platejs/database/records';
import {
  type EditorElementProps,
  EditorRoot,
  useCreateEditor,
  useEditor,
  useEditorReadOnly,
  useForeignSurface,
} from 'platejs/react';
import { TableCellPlugin } from 'platejs/table/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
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
  DataSourcesProvider,
  LinkedViewKit,
  LinkedViewPlugin,
} from '@/registry/components/editor/records-autofill-views';
import { createLinkedViewNode } from '@/registry/components/editor/records-autofill-views-plugin';
import {
  DatabasePortalView,
  PortalViewAsBar,
} from '@/registry/components/editor/records-portal';
import { TableIoWorkbench } from '@/registry/components/editor/records-tableio';
import { RowAutomationsWorkbench } from '@/registry/components/editor/row-automations';
import { ROW_STATUS_TONE } from '@/registry/components/editor/row-automations-static';
import {
  TableCellElement,
  TableDataToolsContext,
  TableKit,
} from '@/registry/components/editor/table';
import { RecordsLedgerPanel } from '@/registry/examples/records-demo';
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

type RecordsTab = 'automations' | 'io' | 'ledger' | 'portals' | 'views';

const TABS: ReadonlyArray<{ id: RecordsTab; label: string }> = [
  { id: 'ledger', label: 'Ledger' },
  { id: 'views', label: 'AI Views' },
  { id: 'portals', label: 'Portals' },
  { id: 'automations', label: 'Automations' },
  { id: 'io', label: 'Import / Export' },
];

const AI_VIEWS_INITIAL_VALUE = [
  {
    children: [{ text: 'Q4 Revenue & Launch Operations' }],
    level: 2,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'Both linked views below read the same workspace data sources. Run AI Autofill, edit any note cell to trigger staleness, add a new row, or switch to the Multi-Source Feed and Global Map.',
      },
    ],
    type: 'paragraph',
  },
  createLinkedViewNode(PRIMARY_LINKED_VIEW_SPEC),
  createLinkedViewNode(EXECUTIVE_DASHBOARD_VIEW_SPEC),
];

function RecordsAiViewsPanel() {
  const [sources, setSources] = React.useState<readonly DataSourceDefinition[]>(
    INITIAL_AUTOFILL_SOURCES
  );

  const editor = useCreateEditor({
    initialValue: AI_VIEWS_INITIAL_VALUE,
    plugins: [...BasicBlocksKit, ...BasicMarksKit, ...LinkedViewKit],
  });

  React.useEffect(() => {
    getPluginStore(editor, LinkedViewPlugin).set({ sources });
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
              <p className="mt-1 text-xs text-muted-foreground">{rule.memo}</p>
            )}
          </li>
        ))}
      </ol>
    </aside>
  );
}

function RecordsPortalsPanel() {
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
                className={
                  selected
                    ? 'h-7 gap-1.5 px-2.5 text-xs'
                    : 'h-7 gap-1.5 px-2.5 text-xs text-muted-foreground hover:text-foreground'
                }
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

function AutomationStatusPill({
  element,
  label,
  tone,
}: {
  element: EditorElementProps<typeof TableCellPlugin>['element'];
  label: string;
  tone: string;
}) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const { attach, surfaceProps } = useForeignSurface({
    at: element,
    exitOnEscape: false,
  });

  const focusCell = () => {
    if (readOnly) return;
    const path = nodesPath(editor, element);
    const point = path ? pointsEnd(editor, path) : null;
    if (point) {
      editor.update((tx) => {
        selectionSet(tx, point);
      });
    }
  };

  return (
    <div
      {...surfaceProps}
      ref={attach}
      className={cn(
        'inline-flex items-center py-0.5 select-none group-focus-within/status-cell:hidden',
        !readOnly && 'cursor-text'
      )}
      data-automation-status="true"
      role="button"
      tabIndex={readOnly ? -1 : 0}
      onClick={focusCell}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          focusCell();
        }
      }}
    >
      <span
        className={cn(
          'inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap',
          tone
        )}
      >
        {label}
      </span>
    </div>
  );
}

function AutomationTableCellElement(
  props: EditorElementProps<typeof TableCellPlugin>
) {
  const text = !props.element.header ? nodeText(props.element).trim() : '';
  const tone = text ? ROW_STATUS_TONE[text] : undefined;

  if (!tone) {
    return <TableCellElement {...props} />;
  }

  return (
    <TableCellElement
      {...props}
      className="group/status-cell [&:not(:focus-within)>div:not([data-automation-status])]:sr-only"
    >
      {props.children}
      <AutomationStatusPill element={props.element} label={text} tone={tone} />
    </TableCellElement>
  );
}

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
    plugins: [
      ...BasicNodesKit,
      ...TableKit,
      TableCellPlugin.configure({ component: AutomationTableCellElement }),
      ...LockKit,
    ],
  });

  const currencyColumnIdx = preset.columns.findIndex(
    (column) => column.kind === 'currency'
  );
  const ownerColumnIdx = preset.columns.findIndex(
    (column) => column.key === 'owner'
  );

  return (
    <EditorRoot editor={editor}>
      <div
        className="flex min-h-0 flex-1 flex-col"
        data-slot="row-automations-demo"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/20 px-3 py-1.5">
          <div
            aria-label="View as"
            className="flex max-w-full [scrollbar-width:none] flex-nowrap items-center gap-0.5 overflow-x-auto rounded-full border border-border/60 bg-muted/40 p-0.5 [&::-webkit-scrollbar]:hidden"
            role="radiogroup"
          >
            {ROW_AUTOMATIONS_PEOPLE.map((person) => {
              const selected = person.actorId === actorId;

              return (
                <button
                  key={person.actorId}
                  aria-checked={selected}
                  className={cn(
                    'flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors',
                    selected
                      ? 'bg-background text-foreground shadow-xs'
                      : 'text-muted-foreground hover:text-foreground'
                  )}
                  data-actor={person.actorId}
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
            className="max-w-full [scrollbar-width:none] flex-nowrap overflow-x-auto [&::-webkit-scrollbar]:hidden"
            options={ROW_AUTOMATIONS_SECTOR_PRESETS}
            value={preset.id}
            onValueChange={onPresetChange}
          />
        </div>

        <div className="grid min-h-0 flex-1 @5xl:grid-cols-[minmax(0,1fr)_320px]">
          <div className="min-w-0">
            <TableDataToolsContext.Provider value={TABLE_DATA_TOOLS}>
              <EditorFrame>
                <EditorContainer variant="default">
                  <Editor
                    className={cn(
                      'px-4 pt-3 pb-6 sm:px-6 sm:pb-8 [&_table]:table-auto [&_table]:border-separate [&_table]:border-spacing-0 [&_table]:overflow-hidden [&_table]:rounded-lg [&_table]:border [&_table]:border-border [&_:is(td,th)]:px-2.5 [&_:is(td,th)]:py-2 [&_td]:align-top [&_td]:text-xs [&_th]:bg-muted/40 [&_th]:text-xs [&_th]:font-medium [&_th]:whitespace-nowrap [&_th]:text-muted-foreground [&_tr:first-child_:is(th,td)]:before:border-t-0 [&_tr:last-child_:is(th,td)]:before:border-b-0 [&_:is(th,td):first-child]:before:border-s-0 [&_:is(th,td):last-child]:before:border-e-0',
                      currencyColumnIdx === 1 &&
                        '[&_:is(th,td):nth-child(2)]:text-right [&_:is(th,td):nth-child(2)]:whitespace-nowrap [&_td:nth-child(2)]:tabular-nums',
                      currencyColumnIdx === 2 &&
                        '[&_:is(th,td):nth-child(3)]:text-right [&_:is(th,td):nth-child(3)]:whitespace-nowrap [&_td:nth-child(3)]:tabular-nums',
                      ownerColumnIdx === 3 &&
                        '[&_td:nth-child(4)]:whitespace-nowrap'
                    )}
                    variant="none"
                  />
                </EditorContainer>
              </EditorFrame>
            </TableDataToolsContext.Provider>
          </div>

          <RowAutomationsWorkbench
            actor={actor}
            actorNames={ACTOR_NAMES}
            buttons={preset.buttons}
            className="rounded-none border-0 border-t border-border bg-muted/15 lg:w-auto @5xl:border-t-0 @5xl:border-l"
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

function RecordsAutomationsPanel() {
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

function RecordsTableIoPanel() {
  return (
    <div data-slot="table-io-demo">
      <TableIoWorkbench
        baseline={TABLEIO_WORKSPACE}
        className="rounded-none border-0"
        columnFormats={TABLEIO_COLUMN_FORMATS}
        sources={TABLEIO_SOURCES}
        title={TABLEIO_WORKBOOK_NAME}
      />
    </div>
  );
}

export default function RecordsHost({
  defaultTab = 'ledger',
}: {
  defaultTab?: RecordsTab;
} = {}) {
  const [activeTab, setActiveTab] = React.useState<RecordsTab>(defaultTab);

  return (
    <div className="@container w-full" data-slot="records-demo">
      <div className="mx-auto w-full max-w-6xl p-4">
        <div className="overflow-hidden rounded-lg border border-border bg-background">
          <div className="flex [scrollbar-width:none] items-center gap-1 overflow-x-auto border-b bg-muted/40 px-3 py-1.5 [&::-webkit-scrollbar]:hidden">
            <div
              aria-label="Records capabilities"
              className="flex flex-nowrap items-center gap-1"
              role="tablist"
            >
              {TABS.map((tab) => {
                const selected = activeTab === tab.id;
                return (
                  <Button
                    key={tab.id}
                    aria-selected={selected}
                    className={
                      selected
                        ? 'h-7 shrink-0 px-2.5 text-xs whitespace-nowrap'
                        : 'h-7 shrink-0 px-2.5 text-xs whitespace-nowrap text-muted-foreground hover:text-foreground'
                    }
                    role="tab"
                    size="sm"
                    type="button"
                    variant={selected ? 'secondary' : 'ghost'}
                    onClick={() => setActiveTab(tab.id)}
                  >
                    {tab.label}
                  </Button>
                );
              })}
            </div>
          </div>

          {activeTab === 'ledger' && <RecordsLedgerPanel />}
          {activeTab === 'views' && <RecordsAiViewsPanel />}
          {activeTab === 'portals' && <RecordsPortalsPanel />}
          {activeTab === 'automations' && <RecordsAutomationsPanel />}
          {activeTab === 'io' && <RecordsTableIoPanel />}
        </div>
      </div>
    </div>
  );
}
