'use client';

import * as React from 'react';

import {
  PLATE_CREATE_EDITORS,
  type PlateCreateConfig,
} from '@/lib/plate-create';
import { cn } from '@/lib/utils';

import type { CreateLockField } from './create-actions';
import {
  type CreatePatch,
  LockButton,
  type PickerRow,
  RowSample,
} from './customizer-rows';
import {
  Picker,
  PickerCheckboxItem,
  PickerContent,
  PickerGroup,
  PickerLabel,
  PickerRadioGroup,
  PickerRadioItem,
  PickerSeparator,
  PickerSub,
  PickerSubContent,
  PickerSubTrigger,
  PickerTrigger,
} from './picker';

function ChoiceGroups({
  isMobile,
  onPick,
  onPreview,
  row,
}: {
  isMobile: boolean;
  onPick: (patch: CreatePatch) => void;
  onPreview: (patch: CreatePatch) => void;
  row: PickerRow;
}) {
  return row.groups.map((group, groupIndex) => (
    <React.Fragment key={group.label ?? groupIndex}>
      {groupIndex > 0 && <PickerSeparator />}
      <PickerGroup>
        {group.label && <PickerLabel>{group.label}</PickerLabel>}
        <PickerRadioGroup
          value={group.value}
          onItemPreview={
            row.previews && !isMobile
              ? (value) => onPreview(group.patch(value))
              : undefined
          }
          onValueChange={(value) => onPick(group.patch(value))}
        >
          {group.choices.map((choice) => (
            <PickerRadioItem
              key={choice.value}
              closeOnSelect={isMobile}
              disabled={choice.disabled}
              label={choice.label}
              sample={choice.sample}
              value={choice.value}
            >
              {choice.label}
            </PickerRadioItem>
          ))}
        </PickerRadioGroup>
      </PickerGroup>
    </React.Fragment>
  ));
}

export function StackRows({
  config,
  isMobile,
  locked,
  more,
  onPick,
  onPreview,
  onPreviewEnd,
  onToggleLock,
  rows,
}: {
  config: PlateCreateConfig;
  isMobile: boolean;
  locked: ReadonlySet<CreateLockField>;
  more: readonly PickerRow[];
  onPick: (patch: CreatePatch) => void;
  onPreview: (patch: CreatePatch) => void;
  onPreviewEnd: () => void;
  onToggleLock: (field: CreateLockField) => void;
  rows: readonly PickerRow[];
}) {
  const handlers = { isMobile, onPick, onPreview };

  return (
    <>
      {rows.map((row) => (
        <div key={row.name} className="group/row relative min-w-0">
          <Picker
            onOpenChange={(open) => {
              if (!open) onPreviewEnd();
            }}
          >
            <PickerTrigger
              className="flex items-center gap-2"
              disabled={row.groups.flatMap((group) => group.choices).length < 2}
            >
              <span
                className={cn(
                  'flex min-w-0 flex-1 flex-col',
                  row.lock && 'pe-8 pointer-coarse:pe-12'
                )}
              >
                <span className="text-xs/4 text-muted-foreground">
                  {row.label}
                </span>
                <span className="truncate text-sm font-medium text-foreground">
                  {row.value}
                </span>
              </span>
              <RowSample sample={row.sample} />
            </PickerTrigger>
            <PickerContent
              align="start"
              side={isMobile ? 'bottom' : 'right'}
              onMouseLeave={row.previews ? onPreviewEnd : undefined}
            >
              <ChoiceGroups row={row} {...handlers} />
            </PickerContent>
          </Picker>
          {row.lock && (
            <LockButton
              label={row.label}
              locked={locked.has(row.lock)}
              onToggle={() => row.lock && onToggleLock(row.lock)}
            />
          )}
        </div>
      ))}
      <Picker
        onOpenChange={(open) => {
          if (!open) onPreviewEnd();
        }}
      >
        <PickerTrigger className="flex h-9 items-center justify-between gap-2 py-0 text-sm font-medium text-foreground">
          More
          <span className="truncate text-xs font-normal text-foreground/80">
            Color, fonts, menu, RTL
          </span>
        </PickerTrigger>
        <PickerContent align="start" side={isMobile ? 'top' : 'right'}>
          {more.map((row) => (
            <PickerSub key={row.name}>
              <PickerSubTrigger>
                <span className="shrink-0">{row.label}</span>
                <span className="ms-auto min-w-0 truncate text-xs text-muted-foreground">
                  {row.value}
                </span>
              </PickerSubTrigger>
              <PickerSubContent
                onMouseLeave={row.previews ? onPreviewEnd : undefined}
              >
                <ChoiceGroups row={row} {...handlers} />
              </PickerSubContent>
            </PickerSub>
          ))}
          <PickerSeparator />
          <PickerCheckboxItem
            checked={config.rtl}
            closeOnSelect={isMobile}
            onCheckedChange={(rtl) => onPick({ rtl })}
            value="rtl"
          >
            <span className="shrink-0">RTL</span>
            <span className="ms-auto text-xs text-muted-foreground">
              {config.rtl ? 'On' : 'Off'}
            </span>
          </PickerCheckboxItem>
        </PickerContent>
      </Picker>
    </>
  );
}

export function EditorGrid({
  config,
  onPick,
}: {
  config: PlateCreateConfig;
  onPick: (patch: CreatePatch) => void;
}) {
  return (
    <div
      aria-label="Editor"
      className="grid grid-cols-2 gap-1 rounded-xl bg-muted/50 p-1 ring-1 ring-border"
      role="group"
    >
      {PLATE_CREATE_EDITORS.map((item) => {
        const active = config.editor === item.name;

        return (
          <button
            key={item.name}
            aria-pressed={active}
            className={cn(
              'h-8 cursor-pointer truncate rounded-lg px-2.5 text-start text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
              active
                ? 'bg-accent font-medium text-accent-foreground shadow-xs ring-1 ring-input'
                : 'text-muted-foreground hover:bg-muted hover:text-foreground'
            )}
            onClick={() => onPick({ editor: item.name })}
            title={item.description}
            type="button"
          >
            {item.shortTitle}
          </button>
        );
      })}
    </div>
  );
}
