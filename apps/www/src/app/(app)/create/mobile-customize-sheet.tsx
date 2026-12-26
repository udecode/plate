'use client';

import {
  DialogClose as SheetClose,
  DialogTitle as SheetTitle,
} from '@ui-sdk/react/dialog';
import { CheckIcon, ChevronLeftIcon, ChevronRightIcon } from 'lucide-react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import type { PlateCreateConfig } from '@/lib/plate-create';
import { cn } from '@/lib/utils';

import type { CreateLockField } from './create-actions';
import {
  type CreatePatch,
  LockButton,
  type PickerRow,
  ProBridge,
  RowSample,
} from './customizer-rows';

export function MobileCustomizeSheet({
  config,
  locked,
  more,
  onGetCode,
  onOpenPreset,
  onPick,
  onRandomize,
  onToggleLock,
  rows,
}: {
  config: PlateCreateConfig;
  locked: ReadonlySet<CreateLockField>;
  more: readonly PickerRow[];
  onGetCode: () => void;
  onOpenPreset: () => void;
  onPick: (patch: CreatePatch) => void;
  onRandomize: () => void;
  onToggleLock: (field: CreateLockField) => void;
  rows: readonly PickerRow[];
}) {
  const [drill, setDrill] = React.useState<string | null>(null);
  const allRows = React.useMemo(() => [...rows, ...more], [more, rows]);
  const activeRow =
    drill && drill !== 'more'
      ? (allRows.find((row) => row.name === drill) ?? null)
      : null;
  const fromMore = activeRow
    ? more.some((row) => row.name === activeRow.name)
    : false;

  if (activeRow) {
    return (
      <>
        <div className="flex items-center justify-between gap-2">
          <button
            className="inline-flex min-h-11 cursor-pointer items-center gap-1 rounded-md px-1 text-sm font-medium text-neutral-300 outline-none hover:text-white focus-visible:ring-2 focus-visible:ring-white/80"
            onClick={() => setDrill(fromMore ? 'more' : null)}
            type="button"
          >
            <ChevronLeftIcon aria-hidden="true" className="size-4" />
            <span>{fromMore ? 'More' : 'Customize'}</span>
          </button>
          <SheetTitle className="text-base font-semibold">
            {activeRow.label}
          </SheetTitle>
          <SheetClose
            render={
              <Button
                className="pointer-coarse:min-h-11"
                size="sm"
                type="button"
                variant="ghost"
              />
            }
          >
            Done
          </SheetClose>
        </div>
        <div
          className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto overscroll-contain"
          role="listbox"
        >
          {activeRow.groups.map((group, groupIndex) => (
            <React.Fragment key={group.label ?? groupIndex}>
              {groupIndex > 0 && (
                <div className="my-1 h-px shrink-0 bg-white/10" />
              )}
              {group.label && (
                <div className="px-2 pt-1.5 pb-1 text-xs font-medium text-neutral-400">
                  {group.label}
                </div>
              )}
              {group.choices.map((choice) => {
                const selected = group.value === choice.value;

                return (
                  <button
                    key={choice.value}
                    aria-selected={selected}
                    className={cn(
                      'flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-left text-sm font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-white/80 disabled:pointer-events-none disabled:opacity-40',
                      selected
                        ? 'bg-white/12 text-white'
                        : 'text-neutral-200 hover:bg-white/8 hover:text-white'
                    )}
                    disabled={choice.disabled}
                    onClick={() => {
                      onPick(group.patch(choice.value));
                      setDrill(fromMore ? 'more' : null);
                    }}
                    role="option"
                    type="button"
                  >
                    {choice.sample && (
                      <span
                        aria-hidden="true"
                        className="flex size-4 shrink-0 items-center justify-center text-neutral-200 *:[svg]:size-4"
                      >
                        {choice.sample}
                      </span>
                    )}
                    <span className="min-w-0 flex-1 truncate">
                      {choice.label}
                    </span>
                    {selected && (
                      <CheckIcon
                        aria-hidden="true"
                        className="size-4 shrink-0"
                      />
                    )}
                  </button>
                );
              })}
            </React.Fragment>
          ))}
        </div>
      </>
    );
  }

  if (drill === 'more') {
    return (
      <>
        <div className="flex items-center justify-between gap-2">
          <button
            className="inline-flex min-h-11 cursor-pointer items-center gap-1 rounded-md px-1 text-sm font-medium text-neutral-300 outline-none hover:text-white focus-visible:ring-2 focus-visible:ring-white/80"
            onClick={() => setDrill(null)}
            type="button"
          >
            <ChevronLeftIcon aria-hidden="true" className="size-4" />
            <span>Customize</span>
          </button>
          <SheetTitle className="text-base font-semibold">More</SheetTitle>
          <SheetClose
            render={
              <Button
                className="pointer-coarse:min-h-11"
                size="sm"
                type="button"
                variant="ghost"
              />
            }
          >
            Done
          </SheetClose>
        </div>
        <div className="flex flex-col gap-1.5">
          {more.map((row) => (
            <button
              key={row.name}
              className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-2 rounded-lg bg-white/[0.03] px-2.5 py-1.5 text-left ring-1 ring-white/10 transition-[background-color,box-shadow] outline-none hover:bg-white/[0.07] focus-visible:ring-2 focus-visible:ring-white/80"
              onClick={() => setDrill(row.name)}
              type="button"
            >
              <span className="text-sm font-medium text-neutral-100">
                {row.label}
              </span>
              <span className="flex min-w-0 items-center gap-1.5 text-xs text-neutral-400">
                <span className="truncate">{row.value}</span>
                <ChevronRightIcon
                  aria-hidden="true"
                  className="size-4 shrink-0"
                />
              </span>
            </button>
          ))}
          <button
            aria-pressed={config.rtl}
            className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-2 rounded-lg bg-white/[0.03] px-2.5 py-1.5 text-left ring-1 ring-white/10 transition-[background-color,box-shadow] outline-none hover:bg-white/[0.07] focus-visible:ring-2 focus-visible:ring-white/80"
            onClick={() => onPick({ rtl: !config.rtl })}
            type="button"
          >
            <span className="text-sm font-medium text-neutral-100">RTL</span>
            <span className="text-xs text-neutral-400">
              {config.rtl ? 'On' : 'Off'}
            </span>
          </button>
        </div>
      </>
    );
  }

  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <SheetTitle className="text-base font-semibold">Customize</SheetTitle>
        <SheetClose
          render={
            <Button
              className="pointer-coarse:min-h-11"
              size="sm"
              type="button"
              variant="ghost"
            />
          }
        >
          Done
        </SheetClose>
      </div>
      <div className="flex flex-col gap-1.5">
        {rows.map((row) => {
          const isLocked = row.lock ? locked.has(row.lock) : false;

          return (
            <div key={row.name} className="relative min-w-0">
              <button
                className="relative flex min-h-11 w-full min-w-0 cursor-pointer items-center gap-2 rounded-lg bg-white/[0.03] px-2.5 py-1.5 text-left ring-1 ring-white/10 transition-[background-color,box-shadow] outline-none hover:bg-white/[0.07] focus-visible:ring-2 focus-visible:ring-white/80 disabled:cursor-default disabled:opacity-50"
                disabled={
                  row.groups.flatMap((group) => group.choices).length < 2
                }
                onClick={() => setDrill(row.name)}
                type="button"
              >
                <span
                  className={cn(
                    'flex min-w-0 flex-1 flex-col',
                    row.lock && 'pe-12'
                  )}
                >
                  <span className="text-xs/4 text-neutral-400">
                    {row.label}
                  </span>
                  <span className="truncate text-sm font-medium text-neutral-50">
                    {row.value}
                  </span>
                </span>
                <RowSample sample={row.sample} />
              </button>
              {row.lock && (
                <LockButton
                  label={row.label}
                  locked={isLocked}
                  onToggle={() => row.lock && onToggleLock(row.lock)}
                />
              )}
            </div>
          );
        })}
        <button
          className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-2 rounded-lg bg-white/[0.03] px-2.5 py-0 text-sm font-medium text-neutral-50 ring-1 ring-white/10 transition-[background-color,box-shadow] outline-none hover:bg-white/[0.07] focus-visible:ring-2 focus-visible:ring-white/80"
          onClick={() => setDrill('more')}
          type="button"
        >
          <span>More</span>
          <span className="flex min-w-0 items-center gap-1 text-xs font-normal text-neutral-300">
            <span className="truncate">Color, fonts, menu, RTL</span>
            <ChevronRightIcon
              aria-hidden="true"
              className="size-3.5 shrink-0"
            />
          </span>
        </button>
      </div>
      <ProBridge />
      <div className="-mx-4 flex flex-col gap-2 border-t border-white/10 px-4 pt-3">
        <div className="grid grid-cols-2 gap-2">
          <Button
            className="h-11 border-0 bg-white/[0.04] text-neutral-200 shadow-none ring-1 ring-white/12 hover:bg-white/10 hover:text-white dark:hover:bg-white/10"
            onClick={onOpenPreset}
            type="button"
            variant="ghost"
          >
            Open Preset
          </Button>
          <Button
            className="h-11 border-0 bg-white/[0.04] text-neutral-200 shadow-none ring-1 ring-white/12 hover:bg-white/10 hover:text-white dark:hover:bg-white/10"
            onClick={onRandomize}
            type="button"
            variant="ghost"
          >
            Shuffle
          </Button>
        </div>
        <Button
          className="h-11 w-full bg-neutral-50 font-medium text-neutral-950 shadow-xs hover:bg-neutral-200"
          onClick={onGetCode}
          type="button"
        >
          Get Code
        </Button>
      </div>
    </>
  );
}
