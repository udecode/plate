'use client';

import { cn } from 'cn';
import {
  List,
  ListOrdered,
  ListTodoIcon,
  RefreshCwIcon,
  RotateCcwIcon,
} from 'lucide-react';
import {
  ElementApi,
  type ListLevel,
  type ListLevels,
  type ListStyle,
  type ListType,
} from 'platejs';
import {
  type Editor,
  ListPlugin,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import {
  FloatingPopover,
  FloatingPopoverAnchor,
  FloatingPopoverContent,
} from '@/registry/components/editor/floating-popover';
import {
  ToolbarSplitButton,
  ToolbarSplitButtonPrimary,
  ToolbarSplitButtonSecondary,
} from '@/registry/components/editor/toolbar';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/registry/components/editor/tooltip';

export type ListPresetId =
  | 'bulletArrow'
  | 'bulletBox'
  | 'bulletDefault'
  | 'bulletDiamond'
  | 'bulletRightArrow'
  | 'bulletStar'
  | 'decimalAlphaRoman'
  | 'decimalOutline'
  | 'parenAlphaRoman'
  | 'romanAlphaDecimal'
  | 'upperAlpha'
  | 'zeroAlphaRoman';

export type ChecklistPresetId = 'checklistPlain' | 'checklistStrikethrough';

export type ChecklistPreset = Readonly<{
  id: ChecklistPresetId;
  label: string;
  strikethrough: boolean;
  style: 'no-strikethrough' | 'strikethrough';
}>;

export type ListPreset = Readonly<{
  id: ListPresetId;
  label: string;
  levels: ListLevels;
  preview: readonly [string, string, string];
  type: Exclude<ListType, 'task'>;
}>;

const BULLET_PREVIEW_ROWS = [
  { depth: 0, key: 'r1' },
  { depth: 1, key: 'r2' },
  { depth: 1, key: 'r3' },
  { depth: 2, key: 'r4' },
  { depth: 0, key: 'r5' },
] as const;
const NUMBERED_PREVIEW_ROWS = [
  { depth: 0, key: 'r1' },
  { depth: 1, key: 'r2' },
  { depth: 2, key: 'r3' },
] as const;
const PAREN_CYCLE: readonly ListStyle[] = [
  'decimal',
  'lower-alpha',
  'lower-roman',
];

const createPresetLevels = (
  levels: readonly ListLevel[] | ((depth: number) => ListLevel)
): ListLevels => {
  const result: Record<string, ListLevel> = {};

  for (let depth = 1; depth <= 9; depth += 1) {
    const entry =
      typeof levels === 'function'
        ? levels(depth)
        : levels[(depth - 1) % levels.length];

    if (entry && Object.keys(entry).length > 0) {
      result[String(depth)] = entry;
    }
  }

  return result;
};

export const BULLETED_PRESETS: readonly ListPreset[] = [
  {
    id: 'bulletDefault',
    label: 'Disc, circle, square bullets',
    levels: createPresetLevels([
      { style: 'disc' },
      { style: 'circle' },
      { style: 'square' },
    ]),
    preview: ['•', '◦', '▪'],
    type: 'bulleted',
  },
  {
    id: 'bulletDiamond',
    label: 'Diamond, arrow, square bullets',
    levels: createPresetLevels([
      { label: '❖', style: 'disc' },
      { label: '➢', style: 'circle' },
      { style: 'square' },
    ]),
    preview: ['❖', '➢', '▪'],
    type: 'bulleted',
  },
  {
    id: 'bulletBox',
    label: 'Hollow box bullets',
    levels: createPresetLevels([
      { label: '❏', style: 'square' },
      { label: '❏', style: 'square' },
      { label: '❏', style: 'square' },
    ]),
    preview: ['❏', '❏', '❏'],
    type: 'bulleted',
  },
  {
    id: 'bulletRightArrow',
    label: 'Right arrow, diamond, disc bullets',
    levels: createPresetLevels([
      { label: '➔', style: 'disc' },
      { label: '◆', style: 'circle' },
      { style: 'disc' },
    ]),
    preview: ['➔', '◆', '•'],
    type: 'bulleted',
  },
  {
    id: 'bulletStar',
    label: 'Star, circle, square bullets',
    levels: createPresetLevels([
      { label: '★', style: 'disc' },
      { style: 'circle' },
      { style: 'square' },
    ]),
    preview: ['★', '◦', '▪'],
    type: 'bulleted',
  },
  {
    id: 'bulletArrow',
    label: 'Arrow, circle, square bullets',
    levels: createPresetLevels([
      { label: '➢', style: 'disc' },
      { style: 'circle' },
      { style: 'square' },
    ]),
    preview: ['➢', '◦', '▪'],
    type: 'bulleted',
  },
];

export const CHECKLIST_PRESETS: readonly ChecklistPreset[] = [
  {
    id: 'checklistStrikethrough',
    label: 'Strikethrough text when checked',
    strikethrough: true,
    style: 'strikethrough',
  },
  {
    id: 'checklistPlain',
    label: 'No strikethrough when checked',
    strikethrough: false,
    style: 'no-strikethrough',
  },
];

export const NUMBERED_PRESETS: readonly ListPreset[] = [
  {
    id: 'decimalAlphaRoman',
    label: '1. a. i. numbered list',
    levels: createPresetLevels([
      { style: 'decimal' },
      { style: 'lower-alpha' },
      { style: 'lower-roman' },
    ]),
    preview: ['1.', 'a.', 'i.'],
    type: 'numbered',
  },
  {
    id: 'parenAlphaRoman',
    label: '1) a) i) numbered list',
    levels: createPresetLevels((depth) => ({
      label: `%${depth})`,
      style: PAREN_CYCLE[(depth - 1) % PAREN_CYCLE.length],
    })),
    preview: ['1)', 'a)', 'i)'],
    type: 'numbered',
  },
  {
    id: 'decimalOutline',
    label: '1. 1.1. 1.1.1. decimal outline',
    levels: createPresetLevels((depth) => {
      const tokens = Array.from({ length: depth }, (_, i) => `%${i + 1}`).join(
        '.'
      );

      return depth === 1
        ? { style: 'decimal' }
        : { label: `${tokens}.`, style: 'decimal' };
    }),
    preview: ['1.', '1.1.', '1.1.1.'],
    type: 'numbered',
  },
  {
    id: 'upperAlpha',
    label: 'A. a. i. numbered list',
    levels: createPresetLevels([
      { style: 'upper-alpha' },
      { style: 'lower-alpha' },
      { style: 'lower-roman' },
    ]),
    preview: ['A.', 'a.', 'i.'],
    type: 'numbered',
  },
  {
    id: 'romanAlphaDecimal',
    label: 'I. A. 1. numbered list',
    levels: createPresetLevels([
      { style: 'upper-roman' },
      { style: 'upper-alpha' },
      { style: 'decimal' },
    ]),
    preview: ['I.', 'A.', '1.'],
    type: 'numbered',
  },
  {
    id: 'zeroAlphaRoman',
    label: '01. a. i. numbered list',
    levels: createPresetLevels([
      { style: 'decimal-leading-zero' },
      { style: 'lower-alpha' },
      { style: 'lower-roman' },
    ]),
    preview: ['01.', 'a.', 'i.'],
    type: 'numbered',
  },
];

const BULLET_STYLE_ITEMS = [
  { glyph: '•', label: 'Default', value: 'disc' },
  { glyph: '◦', label: 'Circle', value: 'circle' },
  { glyph: '▪', label: 'Square', value: 'square' },
] as const;

const NUMBERED_STYLE_ITEMS = [
  { label: 'Decimal (1, 2, 3)', short: '1.', value: 'decimal' },
  {
    label: 'Decimal Leading Zero (01, 02, 03)',
    short: '01.',
    value: 'decimal-leading-zero',
  },
  { label: 'Lower Alpha (a, b, c)', short: 'a.', value: 'lower-alpha' },
  { label: 'Upper Alpha (A, B, C)', short: 'A.', value: 'upper-alpha' },
  { label: 'Lower Roman (i, ii, iii)', short: 'i.', value: 'lower-roman' },
  { label: 'Upper Roman (I, II, III)', short: 'I.', value: 'upper-roman' },
] as const;

const matchesPresetLevels = (
  levels: ListLevels | undefined,
  presetLevels: ListLevels
): boolean => {
  if (!levels) return false;

  for (let depth = 1; depth <= 3; depth += 1) {
    const key = String(depth);
    const actual = levels[key];
    const expected = presetLevels[key];

    if (
      (actual?.style ?? undefined) !== (expected?.style ?? undefined) ||
      (actual?.label ?? undefined) !== (expected?.label ?? undefined)
    ) {
      return false;
    }
  }

  return true;
};

export const readSharedListStyle = (editor: Editor, type: ListType) => {
  if (!editor.read.selection()) return '';

  const list = editor.plugin(ListPlugin);
  const styles = new Set(
    editor.read.nodes.blocks({ mode: 'lowest' }).map(([node]) => {
      if (node.listType !== type) return '';

      const marker = list.read.marker(node);

      if (type === 'bulleted' && marker?.label !== undefined) return '';

      return marker?.style ?? (type === 'numbered' ? 'decimal' : 'disc');
    })
  );
  const [style = ''] = styles;

  return styles.size === 1 ? style : '';
};

export const readActivePresetId = (
  editor: Editor,
  type: Exclude<ListType, 'task'>,
  presets: readonly ListPreset[]
): ListPresetId | undefined => {
  if (!editor.read.selection()) return undefined;

  const blocks = editor.read.nodes.blocks({ mode: 'lowest' });

  if (blocks.length === 0) return undefined;

  const presetIds = new Set<ListPresetId | undefined>();

  for (const [node] of blocks) {
    if (
      node.listType !== type ||
      !node.listLevels ||
      (typeof node.listStyle === 'string' && node.listStyle.length > 0)
    ) {
      return undefined;
    }

    const matched = presets.find((preset) =>
      matchesPresetLevels(node.listLevels as ListLevels, preset.levels)
    )?.id;

    presetIds.add(matched);
    if (presetIds.size > 1) return undefined;
  }

  const [only] = presetIds;

  return only;
};

export const readActiveChecklistPresetId = (
  editor: Editor
): ChecklistPresetId | undefined => {
  if (!editor.read.selection()) return undefined;

  const blocks = editor.read.nodes.blocks({ mode: 'lowest' });

  if (blocks.length === 0) return undefined;

  const presetIds = new Set<ChecklistPresetId>();

  for (const [node] of blocks) {
    if (node.listType !== 'task') return undefined;

    presetIds.add(
      node.listStyle === 'no-strikethrough'
        ? 'checklistPlain'
        : 'checklistStrikethrough'
    );
    if (presetIds.size > 1) return undefined;
  }

  const [only] = presetIds;

  return only;
};

const parseLabelAffixes = (
  template: string | undefined,
  depth: number
): Readonly<{ core: string; prefix: string; suffix: string }> => {
  const fallbackCore = `%${depth}`;

  if (!template) return { core: fallbackCore, prefix: '', suffix: '.' };

  const match = /^(.*?)(%[1-9]\d*(?:[^%]*%[1-9]\d*)*)(.*)$/.exec(template);

  if (!match) return { core: fallbackCore, prefix: '', suffix: '.' };

  return { core: match[2], prefix: match[1], suffix: match[3] };
};

export const readActiveNumberedAffixes = (editor: Editor) => {
  if (!editor.read.selection()) {
    return { core: '%1', depth: 1, prefix: '', suffix: '.' };
  }

  const entry = editor.read.nodes
    .blocks({ mode: 'lowest' })
    .find(([block]) => block.listType === 'numbered');
  const node = entry?.[0];

  if (!node) {
    return { core: '%1', depth: 1, prefix: '', suffix: '.' };
  }

  const depth =
    typeof node.indent === 'number' && node.indent >= 1 ? node.indent : 1;
  const levels = node.listLevels as ListLevels | undefined;

  return {
    ...parseLabelAffixes(levels?.[String(depth)]?.label, depth),
    depth,
  };
};

const sanitizeAffix = (value: string) => value.replaceAll(/%(?=[1-9]\d*)/g, '');

export const applyNumberedListAffixes = (
  editor: Editor,
  { prefix, suffix }: { prefix: string; suffix: string }
): boolean => {
  if (editor.read.view.isReadOnly()) return false;

  const entry = editor.read.nodes
    .blocks({ mode: 'lowest' })
    .find(([block]) => block.listType === 'numbered');
  const node = entry?.[0];

  if (!node) return false;

  const { core, depth } = readActiveNumberedAffixes(editor);
  const existing = (node.listLevels as ListLevels | undefined) ?? {};
  const depthKey = String(depth);
  const nextLabel = `${sanitizeAffix(prefix)}${core}${sanitizeAffix(suffix)}`;
  const currentLevel = existing[depthKey] ?? {};
  const { label: _previousLabel, ...restLevel } = currentLevel;
  const nextLevel =
    nextLabel === `%${depth}.` ? restLevel : { ...restLevel, label: nextLabel };
  const nextLevels: Record<string, (typeof existing)[string]> = {
    ...existing,
  };

  if (Object.keys(nextLevel).length > 0) {
    nextLevels[depthKey] = nextLevel;
  } else {
    delete nextLevels[depthKey];
  }

  editor.plugin(ListPlugin).update.set({
    levels: Object.keys(nextLevels).length > 0 ? nextLevels : null,
    type: 'numbered',
  });

  return true;
};

function BulletPresetGlyph({ marker }: { marker: string }) {
  switch (marker) {
    case '•': {
      return <span aria-hidden className="size-1.5 rounded-full bg-current" />;
    }
    case '◦': {
      return (
        <svg aria-hidden className="size-2" viewBox="0 0 8 8">
          <circle
            cx="4"
            cy="4"
            fill="none"
            r="2.6"
            stroke="currentColor"
            strokeWidth="1.4"
          />
        </svg>
      );
    }
    case '▪': {
      return <span aria-hidden className="size-1.5 rounded-[1px] bg-current" />;
    }
    case '❏': {
      return (
        <svg aria-hidden className="size-2.5" viewBox="0 0 10 10">
          <rect
            fill="none"
            height="6.5"
            stroke="currentColor"
            strokeWidth="1.1"
            width="6.5"
            x="1.2"
            y="1.2"
          />
          <path
            d="M2.5 8.8H8.8V2.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.2"
          />
        </svg>
      );
    }
    case '➔': {
      return (
        <svg aria-hidden className="size-2.5 fill-current" viewBox="0 0 10 10">
          <path d="M1 4.1H5.6V2.2L9.2 5L5.6 7.8V5.9H1Z" />
        </svg>
      );
    }
    case '◆': {
      return (
        <svg aria-hidden className="size-2 fill-current" viewBox="0 0 8 8">
          <path d="M4 0.8L7.2 4L4 7.2L0.8 4Z" />
        </svg>
      );
    }
    case '★': {
      return (
        <svg aria-hidden className="size-2.5 fill-current" viewBox="0 0 10 10">
          <path d="M5 0.8L6.25 3.45L9.15 3.85L7.05 5.85L7.55 8.75L5 7.35L2.45 8.75L2.95 5.85L0.85 3.85L3.75 3.45Z" />
        </svg>
      );
    }
    case '❖': {
      return (
        <svg aria-hidden className="size-2.5 fill-current" viewBox="0 0 10 10">
          <path d="M5 0.5L7 2.5L5 4.5L3 2.5ZM5 5.5L7 7.5L5 9.5L3 7.5ZM0.5 5L2.5 3L4.5 5L2.5 7ZM5.5 5L7.5 3L9.5 5L7.5 7Z" />
        </svg>
      );
    }
    case '➢': {
      return (
        <svg aria-hidden className="size-2 fill-current" viewBox="0 0 10 10">
          <path d="M1 1.5L9 5L1 8.5L3 5Z" />
        </svg>
      );
    }
    default: {
      return (
        <span aria-hidden className="text-[10px] leading-none">
          {marker}
        </span>
      );
    }
  }
}

export function ListPresetGrid({
  activePresetId,
  disabled,
  label,
  presets,
  showLabel = true,
  onSelect,
}: {
  activePresetId: ListPresetId | undefined;
  disabled: boolean;
  label: string;
  presets: readonly ListPreset[];
  showLabel?: boolean;
  onSelect: (preset: ListPreset) => void;
}) {
  return (
    <TooltipProvider>
      <div className="px-2 py-1.5">
        {showLabel && (
          <div className="mb-1.5 text-xs font-medium text-muted-foreground">
            {label}
          </div>
        )}
        <div
          className="grid grid-cols-3 gap-1.5"
          role="group"
          aria-label={label}
        >
          {presets.map((preset) => {
            const active = activePresetId === preset.id;
            const rows =
              preset.type === 'bulleted'
                ? BULLET_PREVIEW_ROWS
                : NUMBERED_PREVIEW_ROWS;

            return (
              <Tooltip key={preset.id}>
                <TooltipTrigger
                  aria-label={preset.label}
                  aria-pressed={active}
                  className={cn(
                    'flex cursor-pointer flex-col rounded-md border px-1.5 py-1.5 text-left text-[11px] leading-none transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50',
                    preset.type === 'bulleted' ? 'gap-1' : 'gap-1.5',
                    active
                      ? 'border-foreground/30 bg-accent text-accent-foreground ring-1 ring-ring/25'
                      : 'border-border/70 bg-background text-foreground hover:bg-accent/60'
                  )}
                  data-slot="list-preset-option"
                  data-state={active ? 'on' : 'off'}
                  disabled={disabled}
                  type="button"
                  onClick={() => onSelect(preset)}
                >
                  {rows.map(({ depth, key }) => {
                    const marker = preset.preview[depth];

                    return (
                      <span
                        key={key}
                        className={cn(
                          'flex items-center gap-1.5',
                          depth === 1 && 'ps-1.5',
                          depth === 2 && 'ps-3'
                        )}
                      >
                        {preset.type === 'bulleted' ? (
                          <span className="flex h-2.5 w-2.5 shrink-0 items-center justify-center">
                            <BulletPresetGlyph marker={marker} />
                          </span>
                        ) : (
                          <span className="shrink-0 font-sans font-medium tabular-nums">
                            {marker}
                          </span>
                        )}
                        <span className="h-1 flex-1 rounded-full bg-current/25" />
                      </span>
                    );
                  })}
                </TooltipTrigger>
                <TooltipContent className="z-60" side="bottom">
                  {preset.label}
                </TooltipContent>
              </Tooltip>
            );
          })}
        </div>
      </div>
    </TooltipProvider>
  );
}

export function ChecklistPresetGrid({
  activePresetId,
  disabled,
  label = 'Checklist styles',
  showLabel = true,
  onSelect,
}: {
  activePresetId: ChecklistPresetId | undefined;
  disabled: boolean;
  label?: string;
  showLabel?: boolean;
  onSelect: (preset: ChecklistPreset) => void;
}) {
  return (
    <TooltipProvider>
      <div className="px-2 py-1.5">
        {showLabel && (
          <div className="mb-1.5 text-xs font-medium text-muted-foreground">
            {label}
          </div>
        )}
        <div className="grid grid-cols-2 gap-2" role="group" aria-label={label}>
          {CHECKLIST_PRESETS.map((preset) => {
            const active = activePresetId === preset.id;

            return (
              <Tooltip key={preset.id}>
                <TooltipTrigger
                  aria-label={preset.label}
                  aria-pressed={active}
                  className={cn(
                    'flex cursor-pointer flex-col gap-2.5 rounded-md border px-3 py-2.5 text-left transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50',
                    active
                      ? 'border-foreground/40 bg-accent text-accent-foreground ring-1 ring-ring/25'
                      : 'border-border/80 bg-background text-foreground hover:border-foreground/30 hover:bg-accent/60'
                  )}
                  data-slot="checklist-preset-option"
                  data-state={active ? 'on' : 'off'}
                  disabled={disabled}
                  type="button"
                  onClick={() => onSelect(preset)}
                >
                  <span className="flex items-center gap-2">
                    <span
                      aria-hidden
                      className="size-3.5 shrink-0 rounded-[2px] border-[1.5px] border-foreground/75"
                    />
                    <span className="h-2 flex-1 rounded-[1px] bg-muted-foreground/25" />
                  </span>
                  <span className="flex items-center gap-2">
                    <svg
                      aria-hidden
                      className="size-3.5 shrink-0 text-foreground/80"
                      viewBox="0 0 14 14"
                    >
                      <rect
                        fill="none"
                        height="11.5"
                        rx="1.5"
                        stroke="currentColor"
                        strokeWidth="1.5"
                        width="11.5"
                        x="1.25"
                        y="1.25"
                      />
                      <path
                        d="M3.7 7.3L5.9 9.5L10.3 4.6"
                        fill="none"
                        stroke="currentColor"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth="1.5"
                      />
                    </svg>
                    <span className="relative h-2 flex-1 rounded-[1px] bg-muted-foreground/25">
                      {preset.strikethrough && (
                        <span
                          aria-hidden
                          className="absolute -inset-x-0.5 top-1/2 h-[1.5px] -translate-y-1/2 bg-foreground"
                          data-slot="checklist-strikethrough-line"
                        />
                      )}
                    </span>
                  </span>
                </TooltipTrigger>
                <TooltipContent className="z-60" side="bottom">
                  {preset.label}
                </TooltipContent>
              </Tooltip>
            );
          })}
        </div>
      </div>
    </TooltipProvider>
  );
}

export function ListStartAtForm({
  disabled,
  editor,
  onApplied,
}: {
  disabled: boolean;
  editor: Editor;
  onApplied?: () => void;
}) {
  const [start, setStart] = React.useState('');
  const startId = React.useId();
  const parsedStart = start.trim() === '' ? Number.NaN : Number(start);
  const canApplyStart = !disabled && Number.isSafeInteger(parsedStart);

  return (
    <form
      className="flex items-center gap-2 px-2 py-1.5 text-sm"
      onSubmit={(event) => {
        event.preventDefault();

        if (editor.read.view.isReadOnly() || !canApplyStart) return;

        editor.plugin(ListPlugin).update.restart({ start: parsedStart });
        setStart('');
        onApplied?.();
      }}
    >
      <label htmlFor={startId}>Start at</label>
      <Input
        id={startId}
        className="h-7 w-16"
        disabled={disabled}
        inputMode="numeric"
        placeholder="1"
        step={1}
        type="number"
        value={start}
        onChange={(event) => {
          setStart(event.target.value);
        }}
        // The menu reads typed characters and arrows as item navigation.
        onKeyDown={(event) => {
          if (event.key !== 'Escape') event.stopPropagation();
        }}
      />
      <Button
        disabled={!canApplyStart}
        size="xs"
        type="submit"
        variant="secondary"
      >
        Apply
      </Button>
    </form>
  );
}

export function ListAffixForm({
  disabled,
  editor,
  onSaved,
}: {
  disabled: boolean;
  editor: Editor;
  onSaved?: () => void;
}) {
  const [initial] = React.useState(() => readActiveNumberedAffixes(editor));
  const [prefix, setPrefix] = React.useState(initial.prefix);
  const [suffix, setSuffix] = React.useState(initial.suffix);
  const prefixId = React.useId();
  const suffixId = React.useId();
  const canSaveAffixes =
    !disabled && (prefix !== initial.prefix || suffix !== initial.suffix);

  return (
    <form
      className="flex flex-col gap-1.5 px-2 py-1.5 text-xs"
      onSubmit={(event) => {
        event.preventDefault();

        if (!canSaveAffixes) return;
        if (!applyNumberedListAffixes(editor, { prefix, suffix })) return;

        onSaved?.();
      }}
    >
      <div className="font-medium text-muted-foreground">
        Edit prefix/suffix
      </div>
      <div className="flex items-center gap-1.5">
        <label className="sr-only" htmlFor={prefixId}>
          Prefix
        </label>
        <Input
          id={prefixId}
          aria-label="Prefix"
          className="h-7 flex-1 text-xs"
          disabled={disabled}
          placeholder="Prefix"
          value={prefix}
          onChange={(event) => {
            setPrefix(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Escape') event.stopPropagation();
          }}
        />
        <label className="sr-only" htmlFor={suffixId}>
          Suffix
        </label>
        <Input
          id={suffixId}
          aria-label="Suffix"
          className="h-7 w-16 text-xs"
          disabled={disabled}
          placeholder="."
          value={suffix}
          onChange={(event) => {
            setSuffix(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Escape') event.stopPropagation();
          }}
        />
        <Button
          disabled={!canSaveAffixes}
          size="xs"
          type="submit"
          variant="secondary"
        >
          Save
        </Button>
      </div>
    </form>
  );
}

type MarkerHit = Readonly<{
  listType: Exclude<ListType, 'task'>;
  node: ReturnType<Editor['api']['dom']['resolveNode']>;
}>;

const isPointInListMarker = (
  blockEl: HTMLElement,
  listType: Exclude<ListType, 'task'>,
  indentValue: unknown,
  clientX: number,
  clientY: number
): boolean => {
  const olEl =
    listType === 'numbered'
      ? blockEl.querySelector<HTMLElement>(':scope > ol')
      : null;
  const contentBox =
    (listType === 'numbered'
      ? blockEl.querySelector<HTMLElement>(':scope > ol > li')
      : null) ?? blockEl;
  const rect = contentBox.getBoundingClientRect();

  if (rect.height <= 0) return false;

  const view = blockEl.ownerDocument.defaultView;
  const computed = view?.getComputedStyle(contentBox);
  const parsedLineHeight = computed
    ? Number.parseFloat(computed.lineHeight)
    : Number.NaN;
  const parsedFontSize = computed
    ? Number.parseFloat(computed.fontSize)
    : Number.NaN;
  const lineHeight = Number.isFinite(parsedLineHeight)
    ? parsedLineHeight
    : (Number.isFinite(parsedFontSize) ? parsedFontSize : 16) * 1.5;
  const paddingTop = computed ? Number.parseFloat(computed.paddingTop) || 0 : 0;
  const bandTop = rect.top - 2;
  const bandBottom = Math.min(
    rect.bottom + 2,
    rect.top + paddingTop + lineHeight + 6
  );

  if (clientY < bandTop || clientY > bandBottom) return false;

  const indent =
    typeof indentValue === 'number' && indentValue > 0 ? indentValue : 1;
  const olPadding =
    olEl && view
      ? Number.parseFloat(view.getComputedStyle(olEl).paddingInlineStart) || 0
      : 0;
  const gutterWidth = Math.max(40, Math.min(indent * 24, 96) + olPadding + 12);
  const isRtl = computed?.direction === 'rtl';

  return isRtl
    ? clientX >= rect.right - 2 && clientX <= rect.right + gutterWidth
    : clientX >= rect.left - gutterWidth && clientX <= rect.left + 2;
};

const resolveListMarkerHit = (
  editor: Editor,
  editable: HTMLElement,
  event: MouseEvent
): MarkerHit | null => {
  const target =
    event.target instanceof Element
      ? event.target
      : event.target instanceof Node
        ? event.target.parentElement
        : null;

  if (!target || !editable.contains(target)) return null;
  if (target.closest('[data-editor="true"]') !== editable) return null;

  const tryBlock = (blockEl: HTMLElement): MarkerHit | null => {
    const node = editor.api.dom.resolveNode(blockEl);

    if (
      !ElementApi.isElement(node) ||
      (node.listType !== 'bulleted' && node.listType !== 'numbered')
    ) {
      return null;
    }

    if (
      !isPointInListMarker(
        blockEl,
        node.listType,
        node.indent,
        event.clientX,
        event.clientY
      )
    ) {
      return null;
    }

    return { listType: node.listType, node };
  };

  const direct = target.closest<HTMLElement>('[data-editor-node="element"]');

  if (direct && editable.contains(direct)) {
    const hit = tryBlock(direct);

    if (hit) return hit;
  }

  for (const blockEl of editable.querySelectorAll<HTMLElement>(
    '[data-editor-node="element"]'
  )) {
    if (blockEl === direct) continue;
    if (blockEl.closest('[data-editor="true"]') !== editable) continue;

    const hit = tryBlock(blockEl);

    if (hit) return hit;
  }

  return null;
};

type MarkerMenuState = Readonly<{
  listType: Exclude<ListType, 'task'>;
  x: number;
  y: number;
}>;

function ListMarkerContextMenuBody({
  listType,
  onClose,
}: {
  listType: Exclude<ListType, 'task'>;
  onClose: (refocus?: boolean) => void;
}) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const activeStyle = useEditorSelector(
    (current) =>
      current.plugin(ListPlugin).installed
        ? readSharedListStyle(current, listType)
        : '',
    { dependsOn: ['document', 'selection'] }
  );
  const activePresetId = useEditorSelector(
    (current) =>
      current.plugin(ListPlugin).installed
        ? readActivePresetId(
            current,
            listType,
            listType === 'bulleted' ? BULLETED_PRESETS : NUMBERED_PRESETS
          )
        : undefined,
    { dependsOn: ['document', 'selection'] }
  );
  const canRestart = useEditorSelector(
    (current) =>
      listType === 'numbered' &&
      !readOnly &&
      current.can((tx) => {
        tx.plugin(ListPlugin).restart();
      }),
    { dependsOn: ['document', 'selection'] }
  );
  const canContinue = useEditorSelector(
    (current) =>
      listType === 'numbered' &&
      !readOnly &&
      current.can((tx) => {
        tx.plugin(ListPlugin).continue();
      }),
    { dependsOn: ['document', 'selection'] }
  );
  const styleOptions =
    listType === 'bulleted' ? BULLET_STYLE_ITEMS : NUMBERED_STYLE_ITEMS;

  return (
    <div aria-label="List marker options" className="flex flex-col" role="menu">
      <div className="px-2 py-1.5">
        <div className="mb-1.5 text-xs font-medium text-muted-foreground">
          Marker style
        </div>
        <TooltipProvider>
          <div
            aria-label="Quick marker styles"
            className={cn(
              'grid gap-1',
              listType === 'bulleted' ? 'grid-cols-3' : 'grid-cols-6'
            )}
            role="group"
          >
            {styleOptions.map((item) => {
              const active = activeStyle === item.value;

              return (
                <Tooltip key={item.value}>
                  <TooltipTrigger
                    aria-label={item.label}
                    aria-pressed={active}
                    className={cn(
                      'flex h-7 cursor-pointer items-center justify-center rounded-md border text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50',
                      active
                        ? 'border-foreground/30 bg-accent text-accent-foreground ring-1 ring-ring/25'
                        : 'border-border/70 bg-background text-foreground hover:bg-accent/60'
                    )}
                    data-slot="list-marker-style-option"
                    data-state={active ? 'on' : 'off'}
                    disabled={readOnly}
                    type="button"
                    onClick={() => {
                      if (editor.read.view.isReadOnly()) return;

                      editor.plugin(ListPlugin).update.set({
                        style: item.value,
                        type: listType,
                      });
                      onClose(true);
                    }}
                  >
                    {'glyph' in item ? (
                      <BulletPresetGlyph marker={item.glyph} />
                    ) : (
                      <span className="tabular-nums">{item.short}</span>
                    )}
                  </TooltipTrigger>
                  <TooltipContent className="z-60" side="bottom">
                    {item.label}
                  </TooltipContent>
                </Tooltip>
              );
            })}
          </div>
        </TooltipProvider>
      </div>

      <hr className="my-1 border-0 border-t border-border" />

      <ListPresetGrid
        activePresetId={activePresetId}
        disabled={readOnly}
        label={listType === 'bulleted' ? 'Bullet presets' : 'Numbering presets'}
        presets={listType === 'bulleted' ? BULLETED_PRESETS : NUMBERED_PRESETS}
        onSelect={(preset) => {
          if (editor.read.view.isReadOnly()) return;

          editor.plugin(ListPlugin).update.set({
            levels: preset.levels,
            style: null,
            type: listType,
          });
          onClose(true);
        }}
      />

      {listType === 'numbered' && (
        <>
          <hr className="my-1 border-0 border-t border-border" />
          <div className="flex flex-col gap-0.5 px-1">
            <button
              className="flex h-7 w-full cursor-pointer items-center gap-2 rounded-sm px-2 text-left text-sm text-popover-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50"
              disabled={!canRestart}
              role="menuitem"
              type="button"
              onClick={() => {
                if (editor.read.view.isReadOnly()) return;

                editor.plugin(ListPlugin).update.restart();
                onClose(true);
              }}
            >
              <RotateCcwIcon className="size-3.5 shrink-0 text-muted-foreground" />
              Restart numbering
            </button>
            <button
              className="flex h-7 w-full cursor-pointer items-center gap-2 rounded-sm px-2 text-left text-sm text-popover-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50"
              disabled={!canContinue}
              role="menuitem"
              type="button"
              onClick={() => {
                if (editor.read.view.isReadOnly()) return;

                editor.plugin(ListPlugin).update.continue();
                onClose(true);
              }}
            >
              <RefreshCwIcon className="size-3.5 shrink-0 text-muted-foreground" />
              Continue previous numbering
            </button>
          </div>
          <hr className="my-1 border-0 border-t border-border" />
          <ListStartAtForm
            disabled={readOnly}
            editor={editor}
            onApplied={() => onClose(true)}
          />
          <hr className="my-1 border-0 border-t border-border" />
          <ListAffixForm
            disabled={readOnly}
            editor={editor}
            onSaved={() => onClose(true)}
          />
        </>
      )}
    </div>
  );
}

export function ListMarkerContextMenu() {
  const editor = useEditor();
  const [menuState, setMenuState] = React.useState<MarkerMenuState | null>(
    null
  );

  React.useEffect(() => {
    const doc =
      editor.api.dom.resolveWindow()?.document ??
      editor.api.dom.editable()?.ownerDocument ??
      (typeof document === 'undefined' ? null : document);

    if (!doc) return undefined;

    const resolveHit = (event: MouseEvent) => {
      if (
        editor.read.view.isReadOnly() ||
        !editor.plugin(ListPlugin).installed
      ) {
        return null;
      }

      const editable = editor.api.dom.editable();

      if (!editable) return null;

      return resolveListMarkerHit(editor, editable, event);
    };

    const handleSecondaryDown = (event: MouseEvent) => {
      if (event.button !== 2 && !(event.button === 0 && event.ctrlKey)) return;

      const hit = resolveHit(event);

      if (!hit || !ElementApi.isElement(hit.node)) return;

      event.preventDefault();
      event.stopPropagation();
    };

    const handleContextMenu = (event: MouseEvent) => {
      const hit = resolveHit(event);

      if (!hit || !ElementApi.isElement(hit.node)) return;

      event.preventDefault();
      event.stopPropagation();

      if (
        editor.read.selection.nodeMode() !== null ||
        !editor.read.selection.intersects(hit.node)
      ) {
        const point = editor.read.points.start(hit.node);

        if (point) {
          editor.update.selection.set(point);
        }
      }

      setMenuState({
        listType: hit.listType,
        x: event.clientX,
        y: event.clientY,
      });
    };

    doc.addEventListener('pointerdown', handleSecondaryDown, true);
    doc.addEventListener('mousedown', handleSecondaryDown, true);
    doc.addEventListener('contextmenu', handleContextMenu, true);

    return () => {
      doc.removeEventListener('pointerdown', handleSecondaryDown, true);
      doc.removeEventListener('mousedown', handleSecondaryDown, true);
      doc.removeEventListener('contextmenu', handleContextMenu, true);
    };
  }, [editor]);

  const virtualAnchor = React.useMemo(() => {
    if (!menuState) return null;

    const { x, y } = menuState;
    const contextElement = editor.api.dom.editable() ?? undefined;

    return {
      ...(contextElement && { contextElement }),
      getBoundingClientRect: () => ({
        bottom: y,
        height: 0,
        left: x,
        right: x,
        toJSON: () => ({}),
        top: y,
        width: 0,
        x,
        y,
      }),
    };
  }, [editor, menuState]);

  if (!menuState || !virtualAnchor) return null;

  const closeMenu = (refocus = false) => {
    setMenuState(null);
    if (refocus) editor.api.dom.focus();
  };

  return (
    <FloatingPopover
      open
      onOpenChange={(next) => {
        if (!next) closeMenu(false);
      }}
    >
      <FloatingPopoverAnchor element={virtualAnchor} />
      <FloatingPopoverContent
        align="start"
        className="z-50 max-h-[min(var(--floating-popover-available-height,78dvh),78dvh)] w-72 animate-none! overflow-y-auto rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-md transition-none! outline-none data-[state=closed]:animate-none! data-[state=open]:animate-none! data-open:animate-none! data-closed:animate-none!"
        data-editor-keep-selection-visible=""
        data-slot="list-marker-context-menu"
        side="bottom"
        sideOffset={4}
      >
        <ListMarkerContextMenuBody
          key={`${menuState.listType}:${menuState.x}:${menuState.y}`}
          listType={menuState.listType}
          onClose={closeMenu}
        />
      </FloatingPopoverContent>
    </FloatingPopover>
  );
}

export function BulletedListToolbarButton() {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const [open, setOpen] = React.useState(false);
  const { installed } = editor.plugin(ListPlugin);

  const pressed = useEditorSelector(
    (current) => {
      const list = current.plugin(ListPlugin);

      return list.installed && list.read.isActive({ type: 'bulleted' });
    },
    { dependsOn: ['document', 'selection'] }
  );
  const activeStyle = useEditorSelector(
    (current) =>
      current.plugin(ListPlugin).installed
        ? readSharedListStyle(current, 'bulleted')
        : '',
    { dependsOn: ['document', 'selection'] }
  );
  const activePresetId = useEditorSelector(
    (current) =>
      current.plugin(ListPlugin).installed
        ? readActivePresetId(current, 'bulleted', BULLETED_PRESETS)
        : undefined,
    { dependsOn: ['document', 'selection'] }
  );

  if (!installed) return null;

  return (
    <ToolbarSplitButton className="mx-px" pressed={open || pressed}>
      <ToolbarSplitButtonPrimary
        aria-label="Bulleted list"
        disabled={readOnly}
        onClick={() => {
          if (editor.read.view.isReadOnly()) return;

          editor.plugin(ListPlugin).update.toggle({
            type: 'bulleted',
          });
          editor.api.dom.focus();
        }}
        data-state={pressed ? 'on' : 'off'}
      >
        <List className="size-4 [&:dir(rtl)]:-scale-x-100" />
      </ToolbarSplitButtonPrimary>

      <DropdownMenu open={open} onOpenChange={setOpen} modal={false}>
        <DropdownMenuTrigger disabled={readOnly}>
          <ToolbarSplitButtonSecondary
            aria-label="Bulleted list styles"
            disabled={readOnly}
          />
        </DropdownMenuTrigger>

        <DropdownMenuContent
          className="w-60"
          onFinalFocus={(event) => {
            event.preventDefault();
            editor.api.dom.focus();
          }}
          align="start"
          alignOffset={-32}
        >
          <ListPresetGrid
            activePresetId={activePresetId}
            disabled={readOnly}
            label="Bullet presets"
            presets={BULLETED_PRESETS}
            onSelect={(preset) => {
              if (editor.read.view.isReadOnly()) return;

              editor.plugin(ListPlugin).update.set({
                levels: preset.levels,
                style: null,
                type: 'bulleted',
              });
              setOpen(false);
              editor.api.dom.focus();
            }}
          />
          <DropdownMenuSeparator />
          <DropdownMenuRadioGroup
            value={activeStyle}
            onValueChange={(value) => {
              if (editor.read.view.isReadOnly()) return;

              editor.plugin(ListPlugin).update.set({
                style: value,
                type: 'bulleted',
              });
            }}
          >
            <DropdownMenuRadioItem disabled={readOnly} value="disc">
              <div className="flex items-center gap-2">
                <div className="size-2 rounded-full border border-current bg-current" />
                Default
              </div>
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem disabled={readOnly} value="circle">
              <div className="flex items-center gap-2">
                <div className="size-2 rounded-full border border-current" />
                Circle
              </div>
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem disabled={readOnly} value="square">
              <div className="flex items-center gap-2">
                <div className="size-2 border border-current bg-current" />
                Square
              </div>
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </ToolbarSplitButton>
  );
}

export function NumberedListToolbarButton() {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const [open, setOpen] = React.useState(false);
  const [openCount, setOpenCount] = React.useState(0);
  const { installed } = editor.plugin(ListPlugin);

  const pressed = useEditorSelector(
    (current) => {
      const list = current.plugin(ListPlugin);

      return list.installed && list.read.isActive({ type: 'numbered' });
    },
    { dependsOn: ['document', 'selection'] }
  );
  const activeStyle = useEditorSelector(
    (current) =>
      current.plugin(ListPlugin).installed
        ? readSharedListStyle(current, 'numbered')
        : '',
    { dependsOn: ['document', 'selection'] }
  );
  const activePresetId = useEditorSelector(
    (current) =>
      current.plugin(ListPlugin).installed
        ? readActivePresetId(current, 'numbered', NUMBERED_PRESETS)
        : undefined,
    { dependsOn: ['document', 'selection'] }
  );
  const numberingDisabled = !pressed || readOnly;
  const canRestart = useEditorSelector(
    (current) =>
      open &&
      !readOnly &&
      pressed &&
      current.can((tx) => {
        tx.plugin(ListPlugin).restart();
      }),
    { dependsOn: ['document', 'selection'] }
  );
  const canContinue = useEditorSelector(
    (current) =>
      open &&
      !readOnly &&
      pressed &&
      current.can((tx) => {
        tx.plugin(ListPlugin).continue();
      }),
    { dependsOn: ['document', 'selection'] }
  );

  if (!installed) return null;

  const closeAndFocus = () => {
    setOpen(false);
    editor.api.dom.focus();
  };

  return (
    <ToolbarSplitButton className="mx-px" pressed={open || pressed}>
      <ToolbarSplitButtonPrimary
        aria-label="Numbered list"
        disabled={readOnly}
        onClick={() => {
          if (editor.read.view.isReadOnly()) return;

          editor.plugin(ListPlugin).update.toggle({
            type: 'numbered',
          });
          editor.api.dom.focus();
        }}
        data-state={pressed ? 'on' : 'off'}
      >
        <ListOrdered className="size-4" />
      </ToolbarSplitButtonPrimary>

      <DropdownMenu
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (next) setOpenCount((count) => count + 1);
        }}
        modal={false}
      >
        <DropdownMenuTrigger disabled={readOnly}>
          <ToolbarSplitButtonSecondary
            aria-label="Numbered list styles"
            disabled={readOnly}
          />
        </DropdownMenuTrigger>

        <DropdownMenuContent
          className="w-76"
          onFinalFocus={(event) => {
            event.preventDefault();
            editor.api.dom.focus();
          }}
          align="start"
          alignOffset={-32}
        >
          <ListPresetGrid
            activePresetId={activePresetId}
            disabled={readOnly}
            label="Numbering presets"
            presets={NUMBERED_PRESETS}
            onSelect={(preset) => {
              if (editor.read.view.isReadOnly()) return;

              editor.plugin(ListPlugin).update.set({
                levels: preset.levels,
                style: null,
                type: 'numbered',
              });
              closeAndFocus();
            }}
          />
          <DropdownMenuSeparator />
          <DropdownMenuRadioGroup
            value={activeStyle}
            onValueChange={(value) => {
              if (editor.read.view.isReadOnly()) return;

              editor.plugin(ListPlugin).update.set({
                style: value,
                type: 'numbered',
              });
            }}
          >
            <DropdownMenuRadioItem disabled={readOnly} value="decimal">
              Decimal (1, 2, 3)
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem
              disabled={readOnly}
              value="decimal-leading-zero"
            >
              Decimal Leading Zero (01, 02, 03)
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem disabled={readOnly} value="lower-alpha">
              Lower Alpha (a, b, c)
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem disabled={readOnly} value="upper-alpha">
              Upper Alpha (A, B, C)
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem disabled={readOnly} value="lower-roman">
              Lower Roman (i, ii, iii)
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem disabled={readOnly} value="upper-roman">
              Upper Roman (I, II, III)
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuItem
              disabled={!canRestart}
              onSelect={() => {
                if (editor.read.view.isReadOnly()) return;

                editor.plugin(ListPlugin).update.restart();
              }}
            >
              Restart numbering
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!canContinue}
              onSelect={() => {
                if (editor.read.view.isReadOnly()) return;

                editor.plugin(ListPlugin).update.continue();
              }}
            >
              Continue previous numbering
            </DropdownMenuItem>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <ListStartAtForm
            key={`start-${openCount}`}
            disabled={numberingDisabled}
            editor={editor}
            onApplied={closeAndFocus}
          />
          <DropdownMenuSeparator />
          <ListAffixForm
            key={`affix-${openCount}`}
            disabled={numberingDisabled}
            editor={editor}
            onSaved={closeAndFocus}
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </ToolbarSplitButton>
  );
}

export function TodoListToolbarButton({
  className,
  disabled,
}: {
  className?: string;
  disabled?: boolean;
} = {}) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const [open, setOpen] = React.useState(false);
  const { installed } = editor.plugin(ListPlugin);
  const pressed = useEditorSelector(
    (current) => {
      const list = current.plugin(ListPlugin);

      return list.installed && list.read.isActive({ type: 'task' });
    },
    { dependsOn: ['document', 'selection'] }
  );
  const activePresetId = useEditorSelector(
    (current) =>
      current.plugin(ListPlugin).installed
        ? readActiveChecklistPresetId(current)
        : undefined,
    { dependsOn: ['document', 'selection'] }
  );

  if (!installed) return null;

  const isDisabled = disabled || readOnly;

  return (
    <ToolbarSplitButton
      className={cn('mx-px', className)}
      pressed={open || pressed}
    >
      <ToolbarSplitButtonPrimary
        aria-label="Todo"
        data-state={pressed ? 'on' : 'off'}
        disabled={isDisabled}
        onClick={() => {
          if (editor.read.view.isReadOnly()) return;

          editor.plugin(ListPlugin).update.toggle({ type: 'task' });
          editor.api.dom.focus();
        }}
      >
        <ListTodoIcon className="size-4" />
      </ToolbarSplitButtonPrimary>

      <DropdownMenu modal={false} open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger disabled={isDisabled}>
          <ToolbarSplitButtonSecondary
            aria-label="Checklist styles"
            disabled={isDisabled}
          />
        </DropdownMenuTrigger>

        <DropdownMenuContent
          align="start"
          alignOffset={-32}
          className="w-64"
          onFinalFocus={(event) => {
            event.preventDefault();
            editor.api.dom.focus();
          }}
        >
          <ChecklistPresetGrid
            activePresetId={activePresetId}
            disabled={isDisabled}
            onSelect={(preset) => {
              if (editor.read.view.isReadOnly()) return;

              editor.plugin(ListPlugin).update.set({
                style: preset.style,
                type: 'task',
              });
              setOpen(false);
              editor.api.dom.focus();
            }}
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </ToolbarSplitButton>
  );
}
