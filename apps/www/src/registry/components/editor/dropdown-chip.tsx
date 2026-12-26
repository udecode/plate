'use client';

import { cn } from 'cn';
import { ChevronDownIcon, LockIcon } from 'lucide-react';
import { IS_APPLE } from 'platejs';
import {
  type DropdownPreset,
  BUILTIN_DROPDOWN_PRESETS,
} from 'platejs/labs/format-blocks';
import {
  type EditorElementProps,
  EditorElement,
  useEditor,
  useEditorReadOnly,
  usePath,
  nodeView,
} from 'platejs/react';
import * as React from 'react';

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import { useMounted } from '@/registry/hooks/use-mounted';

import {
  BaseDropdownChipPlugin,
  formatDropdownChipText,
  resolveDropdownChip,
  setDropdownChipValue,
} from './dropdown-chip-plugin';
import {
  DROPDOWN_DOT_CLASSES,
  DROPDOWN_TONE_CLASSES,
  dropdownPillClassName,
} from './dropdown-chip-shell';

export const DropdownChipPlugin = BaseDropdownChipPlugin;

/**
 * Live preset list for preset-bound chips. Provide your org's approved
 * presets; chips whose preset is missing show their raw value read-only.
 */
export const DropdownChipPresetContext = React.createContext<
  readonly DropdownPreset[]
>(BUILTIN_DROPDOWN_PRESETS);

export function DropdownChipElement(
  props: EditorElementProps<typeof DropdownChipPlugin>
) {
  const { element } = props;
  const editor = useEditor();
  const path = usePath();
  const readOnly = useEditorReadOnly();
  const mounted = useMounted();
  const presets = React.useContext(DropdownChipPresetContext);
  const chip = resolveDropdownChip(element, presets);
  const tone = chip.selected?.tone ?? 'slate';
  const canPick = !readOnly && chip.options.length > 0;

  const select = (value: string) => {
    editor.update((tx) => {
      setDropdownChipValue(tx, value, {
        at: path,
      });
    });
  };

  return (
    <EditorElement
      {...props}
      as="span"
      attributes={{
        ...props.attributes,
        contentEditable: false,
        'data-slot': 'dropdown-chip',
        'data-tone': tone,
      }}
      className="group/selected inline-block align-baseline select-none"
    >
      {mounted && IS_APPLE ? props.children : null}
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger disabled={!canPick}>
          <button
            aria-label={`${chip.label ?? 'Status'}: ${chip.selected?.label ?? chip.selectedValue}`}
            className={cn(
              dropdownPillClassName,
              DROPDOWN_TONE_CLASSES[tone],
              'cursor-pointer transition-[filter] outline-none hover:brightness-95 focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default in-data-[editor-focused=true]:group-data-[editor-selected=true]/selected:ring-2 in-data-[editor-focused=true]:group-data-[editor-selected=true]/selected:ring-ring'
            )}
            data-slot="dropdown-chip-pill"
            disabled={!canPick}
            type="button"
          >
            <span
              aria-hidden
              className={cn(
                'size-1.5 rounded-full',
                DROPDOWN_DOT_CLASSES[tone]
              )}
            />
            {chip.selected?.label ?? formatDropdownChipText(chip)}
            {chip.locked && (
              <LockIcon
                aria-label="Locked org preset"
                className="size-2.5 opacity-70"
                data-slot="dropdown-chip-lock"
              />
            )}
            {canPick && (
              <ChevronDownIcon aria-hidden className="size-3 opacity-60" />
            )}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-52">
          <DropdownMenuLabel className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            {chip.label ?? 'Status'}
            {chip.preset && (
              <span className="inline-flex items-center gap-1 font-normal">
                {chip.locked && <LockIcon className="size-3" />}
                {chip.locked ? 'Org preset' : 'Preset'}
              </span>
            )}
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuRadioGroup
            onValueChange={select}
            value={chip.selectedValue}
          >
            {chip.options.map((option) => (
              <DropdownMenuRadioItem key={option.value} value={option.value}>
                <span
                  className={cn(
                    dropdownPillClassName,
                    DROPDOWN_TONE_CLASSES[option.tone]
                  )}
                >
                  <span
                    aria-hidden
                    className={cn(
                      'size-1.5 rounded-full',
                      DROPDOWN_DOT_CLASSES[option.tone]
                    )}
                  />
                  {option.label}
                </span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      {mounted && IS_APPLE ? null : props.children}
    </EditorElement>
  );
}

export const DropdownChipKit = [
  DropdownChipPlugin,
  nodeView({
    component: DropdownChipElement,
    hydrate: 'eager',
    type: DropdownChipPlugin.key,
  }),
] as const;
