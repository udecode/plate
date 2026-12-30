'use client';

import { cn } from 'cn';
import { isElementNode, type NodeJSON } from 'platejs';
import {
  type EditorElementProps,
  EditorRoot,
  useCreateEditor,
  nodeView,
} from 'platejs/react';
import type { TableCellElement as TableCellElementNode } from 'platejs/table';
import { TableCellPlugin } from 'platejs/table/react';
import * as React from 'react';

import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { LockKit } from '@/registry/components/editor/lock';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { RowAutomationsWorkbench } from '@/registry/components/editor/row-automations';
import {
  TableCellElement,
  TableDataToolsContext,
  TableKit,
} from '@/registry/components/editor/table';
import {
  SectorPresetPicker,
  useSectorPreset,
} from '@/registry/examples/sector-preset-picker';
import {
  ROW_AUTOMATIONS_PEOPLE,
  ROW_AUTOMATIONS_SECTOR_PRESETS,
  type RowAutomationsSectorPreset,
} from '@/registry/examples/values/row-automations-presets';

// The table's generic sort would reorder rows that automations address by id.
const TABLE_DATA_TOOLS = { csv: false, sort: false };

const ACTOR_NAMES = Object.fromEntries(
  ROW_AUTOMATIONS_PEOPLE.map((person) => [person.actorId, person.printedName])
);

const CELL_STATUS_PILL_BASE =
  '[&>[data-editor-node="element"]]:inline-flex [&>[data-editor-node="element"]]:items-center [&>[data-editor-node="element"]]:rounded-full [&>[data-editor-node="element"]]:px-2 [&>[data-editor-node="element"]]:py-0.5 [&>[data-editor-node="element"]]:text-xs [&>[data-editor-node="element"]]:font-medium [&>[data-editor-node="element"]]:whitespace-nowrap';

const CELL_STATUS_TONE: Readonly<Record<string, string>> = {
  Approved:
    '[&>[data-editor-node="element"]]:bg-emerald-500/15 [&>[data-editor-node="element"]]:text-emerald-700 dark:[&>[data-editor-node="element"]]:text-emerald-300',
  Declined:
    '[&>[data-editor-node="element"]]:bg-rose-500/15 [&>[data-editor-node="element"]]:text-rose-700 dark:[&>[data-editor-node="element"]]:text-rose-300',
  'Docs Requested':
    '[&>[data-editor-node="element"]]:bg-sky-500/15 [&>[data-editor-node="element"]]:text-sky-700 dark:[&>[data-editor-node="element"]]:text-sky-300',
  Draft:
    '[&>[data-editor-node="element"]]:bg-muted [&>[data-editor-node="element"]]:text-muted-foreground',
  Escalated:
    '[&>[data-editor-node="element"]]:bg-rose-500/15 [&>[data-editor-node="element"]]:text-rose-700 dark:[&>[data-editor-node="element"]]:text-rose-300',
  Intake:
    '[&>[data-editor-node="element"]]:bg-muted [&>[data-editor-node="element"]]:text-muted-foreground',
  'Pending Review':
    '[&>[data-editor-node="element"]]:bg-amber-500/15 [&>[data-editor-node="element"]]:text-amber-700 dark:[&>[data-editor-node="element"]]:text-amber-300',
};

function readNodeText(node: NodeJSON): string {
  if (!isElementNode(node)) return node.text;
  return node.children.map(readNodeText).join('');
}

function getAutomationCellStatusClass(element: EditorElementProps['element']) {
  if (element.header) return undefined;
  const text = readNodeText(element).trim();
  const tone = text ? CELL_STATUS_TONE[text] : undefined;

  return tone ? cn(CELL_STATUS_PILL_BASE, tone) : undefined;
}

function AutomationTableCellElement(
  props: EditorElementProps<TableCellElementNode>
) {
  return (
    <TableCellElement
      {...props}
      className={getAutomationCellStatusClass(props.element)}
    />
  );
}

AutomationTableCellElement.domSpec = ({
  element,
}: {
  element: TableCellElementNode;
}) => {
  const base = TableCellElement.domSpec({ element });
  const statusClass = getAutomationCellStatusClass(element);

  if (!statusClass) return base;

  return {
    ...base,
    className: cn(base.className, statusClass),
  };
};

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
      TableCellPlugin,
      nodeView({
        component: AutomationTableCellElement,
        type: TableCellPlugin.key,
      }),
      ...LockKit,
    ],
  });

  const currencyColumnIdx = preset.columns.findIndex(
    (column) => column.kind === 'currency'
  );
  const ownerColumnIdx = preset.columns.findIndex(
    (column) => column.key === 'owner'
  );
  const statusColumnIdx = preset.columns.findIndex(
    (column) => column.kind === 'status'
  );

  return (
    <EditorRoot editor={editor}>
      <div
        className="flex min-h-0 flex-1 flex-col"
        data-slot="row-automations-demo"
      >
        <div className="flex min-h-11 flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/20 px-3 py-1.5">
          <div
            aria-label="View as"
            className="flex max-w-full [scrollbar-width:none] flex-nowrap items-center gap-0.5 overflow-x-auto rounded-full border border-border/60 bg-muted/40 [mask-image:linear-gradient(to_right,black_calc(100%-24px),transparent)] p-0.5 pr-4 sm:[mask-image:none] sm:pr-0.5 [&::-webkit-scrollbar]:hidden"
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
                      'px-4 pt-3 pb-6 sm:px-6 sm:pb-8 [&_table]:w-full [&_table]:min-w-[46rem] [&_table]:table-fixed [&_table]:border-separate [&_table]:border-spacing-0 [&_table]:overflow-hidden [&_table]:rounded-lg [&_table]:border [&_table]:border-border [&_:is(td,th)]:px-2.5 [&_:is(td,th)]:py-2 [&_td]:align-top [&_td]:text-xs [&_th]:bg-muted/40 [&_th]:text-xs [&_th]:font-medium [&_th]:whitespace-nowrap [&_th]:text-muted-foreground [&_tr:first-child_:is(th,td)]:before:border-t-0 [&_tr:last-child_:is(th,td)]:before:border-b-0 [&_:is(th,td):first-child]:w-[9.5rem] [&_:is(th,td):first-child]:before:border-s-0 [&_:is(th,td):nth-child(5)]:w-24 [&_:is(th,td):last-child]:before:border-e-0',
                      currencyColumnIdx === 1 &&
                        '[&_:is(th,td):nth-child(2)]:w-24 [&_:is(th,td):nth-child(2)]:text-right [&_:is(th,td):nth-child(2)]:whitespace-nowrap [&_td:nth-child(2)]:tabular-nums',
                      currencyColumnIdx === 2 &&
                        '[&_:is(th,td):first-child]:w-[7.5rem] [&_:is(th,td):nth-child(2)]:w-44 [&_td:nth-child(2)]:whitespace-nowrap [&_:is(th,td):nth-child(3)]:w-28 [&_:is(th,td):nth-child(3)]:text-right [&_:is(th,td):nth-child(3)]:whitespace-nowrap [&_td:nth-child(3)]:tabular-nums',
                      statusColumnIdx === 2 &&
                        '[&_:is(th,td):nth-child(3)]:w-32',
                      statusColumnIdx === 3 &&
                        '[&_:is(th,td):nth-child(4)]:w-32',
                      ownerColumnIdx === 3 &&
                        '[&_:is(th,td):nth-child(4)]:w-24 [&_td:nth-child(4)]:whitespace-nowrap'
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
