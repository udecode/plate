import { cn } from 'cn';
import type { DropdownChipTone } from 'platejs/format-blocks';
import { type EditorElementProps, EditorElement } from 'platejs/static';
import * as React from 'react';

import {
  BaseDropdownChipPlugin,
  formatDropdownChipText,
  resolveDropdownChip,
} from './dropdown-chip-plugin';

export const DROPDOWN_TONE_CLASSES: Readonly<Record<DropdownChipTone, string>> =
  {
    amber: 'bg-amber-500/15 text-amber-800 dark:text-amber-300',
    blue: 'bg-blue-500/15 text-blue-800 dark:text-blue-300',
    green: 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300',
    pink: 'bg-pink-500/15 text-pink-800 dark:text-pink-300',
    purple: 'bg-violet-500/15 text-violet-800 dark:text-violet-300',
    red: 'bg-red-500/15 text-red-800 dark:text-red-300',
    slate: 'bg-slate-500/15 text-slate-700 dark:text-slate-300',
    teal: 'bg-teal-500/15 text-teal-800 dark:text-teal-300',
  };

export const DROPDOWN_DOT_CLASSES: Readonly<Record<DropdownChipTone, string>> =
  {
    amber: 'bg-amber-500',
    blue: 'bg-blue-500',
    green: 'bg-emerald-500',
    pink: 'bg-pink-500',
    purple: 'bg-violet-500',
    red: 'bg-red-500',
    slate: 'bg-slate-400',
    teal: 'bg-teal-500',
  };

export const dropdownPillClassName =
  'inline-flex max-w-full items-center gap-1 rounded-full px-2 py-0.5 align-baseline text-xs leading-tight font-medium whitespace-nowrap';

export function DropdownChipStatic(
  props: EditorElementProps<typeof BaseDropdownChipPlugin>
) {
  const chip = resolveDropdownChip(props.element);
  const tone = chip.selected?.tone ?? 'slate';

  return (
    <EditorElement
      {...props}
      as="span"
      attributes={{
        ...props.attributes,
        'data-slot': 'dropdown-chip-static',
        'data-tone': tone,
      }}
      className="inline-block align-baseline"
    >
      {props.children}
      <span
        className={cn(dropdownPillClassName, DROPDOWN_TONE_CLASSES[tone])}
        title={chip.label}
      >
        <span
          aria-hidden
          className={cn('size-1.5 rounded-full', DROPDOWN_DOT_CLASSES[tone])}
        />
        {chip.selected?.label ?? formatDropdownChipText(chip)}
        {chip.locked && (
          <span
            aria-label="Org preset"
            className="inline-flex flex-col items-center opacity-70"
            role="img"
          >
            <span className="h-1 w-1.5 rounded-t-full border border-b-0 border-current" />
            <span className="h-1.5 w-2.5 rounded-xs border border-current" />
          </span>
        )}
      </span>
    </EditorElement>
  );
}

export const DropdownChipStaticKit = [
  BaseDropdownChipPlugin.configure({ component: DropdownChipStatic }),
] as const;
