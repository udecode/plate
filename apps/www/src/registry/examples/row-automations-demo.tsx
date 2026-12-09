'use client';

import { cn } from 'cn';
import { EditorRoot, useCreateEditor } from 'platejs/react';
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

export default function RowAutomationsDemo() {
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
