'use client';

import { cn } from 'cn';
import { List, ListOrdered, ListTodoIcon } from 'lucide-react';
import type { ListLevel, ListLevels, ListStyle, ListType } from 'platejs';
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
  ToolbarButton,
  ToolbarSplitButton,
  ToolbarSplitButtonPrimary,
  ToolbarSplitButtonSecondary,
} from '@/registry/components/editor/toolbar';

type ListPresetId =
  | 'bulletArrow'
  | 'bulletDash'
  | 'bulletDefault'
  | 'bulletDiamond'
  | 'bulletHollow'
  | 'bulletSquare'
  | 'decimalAlphaRoman'
  | 'decimalOutline'
  | 'parenAlphaRoman'
  | 'romanAlphaDecimal'
  | 'upperAlpha'
  | 'zeroAlphaRoman';

type ListPreset = Readonly<{
  id: ListPresetId;
  label: string;
  levels: ListLevels;
  preview: readonly [string, string, string];
  type: Exclude<ListType, 'task'>;
}>;

const PREVIEW_TIERS = ['level-1', 'level-2', 'level-3'] as const;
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

const BULLETED_PRESETS: readonly ListPreset[] = [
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
    id: 'bulletHollow',
    label: 'Circle, square, disc bullets',
    levels: createPresetLevels([
      { style: 'circle' },
      { style: 'square' },
      { style: 'disc' },
    ]),
    preview: ['◦', '▪', '•'],
    type: 'bulleted',
  },
  {
    id: 'bulletSquare',
    label: 'Square, circle, disc bullets',
    levels: createPresetLevels([
      { style: 'square' },
      { style: 'circle' },
      { style: 'disc' },
    ]),
    preview: ['▪', '◦', '•'],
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
    id: 'bulletArrow',
    label: 'Arrow, circle, square bullets',
    levels: createPresetLevels([
      { label: '▸', style: 'disc' },
      { style: 'circle' },
      { style: 'square' },
    ]),
    preview: ['▸', '◦', '▪'],
    type: 'bulleted',
  },
  {
    id: 'bulletDash',
    label: 'Dash, circle, square bullets',
    levels: createPresetLevels([
      { label: '–', style: 'disc' },
      { style: 'circle' },
      { style: 'square' },
    ]),
    preview: ['–', '◦', '▪'],
    type: 'bulleted',
  },
];

const NUMBERED_PRESETS: readonly ListPreset[] = [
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

const readSharedListStyle = (editor: Editor, type: ListType) => {
  if (!editor.read.selection()) return '';

  const list = editor.plugin(ListPlugin);
  const styles = new Set(
    editor.read.nodes.blocks({ mode: 'lowest' }).map(([node]) => {
      if (node.listType !== type) return '';

      const marker = list.read.marker(node);

      // Custom bullet glyphs (such as ❖ or ▸) leave the standard disc/circle/square
      // radio group unselected so clicking Default resets back to disc.
      if (type === 'bulleted' && marker?.label !== undefined) return '';

      return marker?.style ?? (type === 'numbered' ? 'decimal' : 'disc');
    })
  );
  const [style = ''] = styles;

  return styles.size === 1 ? style : '';
};

const readActivePresetId = (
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

const readActiveNumberedAffixes = (editor: Editor) => {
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
    case '–': {
      return (
        <span aria-hidden className="h-[1.5px] w-2 rounded-full bg-current" />
      );
    }
    case '▸': {
      return (
        <svg aria-hidden className="size-2 fill-current" viewBox="0 0 8 8">
          <path d="M1.5 1L7 4L1.5 7Z" />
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

function ListPresetGrid({
  activePresetId,
  disabled,
  label,
  presets,
  onSelect,
}: {
  activePresetId: ListPresetId | undefined;
  disabled: boolean;
  label: string;
  presets: readonly ListPreset[];
  onSelect: (preset: ListPreset) => void;
}) {
  return (
    <div className="px-2 py-1.5">
      <div className="mb-1.5 text-xs font-medium text-muted-foreground">
        {label}
      </div>
      <div className="grid grid-cols-3 gap-1.5" role="group" aria-label={label}>
        {presets.map((preset) => {
          const active = activePresetId === preset.id;

          return (
            <button
              key={preset.id}
              aria-label={preset.label}
              aria-pressed={active}
              className={cn(
                'flex flex-col gap-1.5 rounded-md border px-1.5 py-1.5 text-left text-[11px] leading-none transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50',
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
              {preset.preview.map((marker, rowIndex) => (
                <span
                  key={PREVIEW_TIERS[rowIndex]}
                  className={cn(
                    'flex items-center gap-1.5',
                    rowIndex === 1 && 'ps-1.5',
                    rowIndex === 2 && 'ps-3'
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
              ))}
            </button>
          );
        })}
      </div>
    </div>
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
  const [start, setStart] = React.useState('');
  const [prefix, setPrefix] = React.useState('');
  const [suffix, setSuffix] = React.useState('.');
  const [initialAffixes, setInitialAffixes] = React.useState({
    prefix: '',
    suffix: '.',
  });
  const startId = React.useId();
  const prefixId = React.useId();
  const suffixId = React.useId();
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

  const parsedStart = start.trim() === '' ? Number.NaN : Number(start);
  const canApplyStart = !numberingDisabled && Number.isSafeInteger(parsedStart);
  const canSaveAffixes =
    !numberingDisabled &&
    (prefix !== initialAffixes.prefix || suffix !== initialAffixes.suffix);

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
          if (next) {
            setStart('');
            const affixes = readActiveNumberedAffixes(editor);

            setPrefix(affixes.prefix);
            setSuffix(affixes.suffix);
            setInitialAffixes({
              prefix: affixes.prefix,
              suffix: affixes.suffix,
            });
          }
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
          <form
            className="flex items-center gap-2 px-2 py-1.5 text-sm"
            onSubmit={(event) => {
              event.preventDefault();

              if (editor.read.view.isReadOnly() || !canApplyStart) return;

              editor.plugin(ListPlugin).update.restart({ start: parsedStart });
              setOpen(false);
              editor.api.dom.focus();
            }}
          >
            <label htmlFor={startId}>Start at</label>
            <Input
              id={startId}
              className="h-7 w-16"
              disabled={numberingDisabled}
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
          <DropdownMenuSeparator />
          <form
            className="flex flex-col gap-1.5 px-2 py-1.5 text-xs"
            onSubmit={(event) => {
              event.preventDefault();

              if (editor.read.view.isReadOnly() || !canSaveAffixes) return;

              const entry = editor.read.nodes
                .blocks({ mode: 'lowest' })
                .find(([block]) => block.listType === 'numbered');
              const node = entry?.[0];

              if (!node) return;

              const { core, depth } = readActiveNumberedAffixes(editor);
              const existing =
                (node.listLevels as ListLevels | undefined) ?? {};
              const depthKey = String(depth);
              const nextLabel = `${sanitizeAffix(prefix)}${core}${sanitizeAffix(suffix)}`;
              const currentLevel = existing[depthKey] ?? {};
              const { label: _previousLabel, ...restLevel } = currentLevel;
              const nextLevel =
                nextLabel === `%${depth}.`
                  ? restLevel
                  : { ...restLevel, label: nextLabel };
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
              setOpen(false);
              editor.api.dom.focus();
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
                disabled={numberingDisabled}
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
                disabled={numberingDisabled}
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
        </DropdownMenuContent>
      </DropdownMenu>
    </ToolbarSplitButton>
  );
}

export function TodoListToolbarButton(
  props: React.ComponentProps<typeof ToolbarButton>
) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const { installed } = editor.plugin(ListPlugin);
  const pressed = useEditorSelector(
    (current) => {
      const list = current.plugin(ListPlugin);

      return list.installed && list.read.isActive({ type: 'task' });
    },
    { dependsOn: ['document', 'selection'] }
  );

  if (!installed) return null;

  return (
    <ToolbarButton
      {...props}
      disabled={props.disabled || readOnly}
      pressed={pressed}
      onClick={() => {
        if (editor.read.view.isReadOnly()) return;

        editor.plugin(ListPlugin).update.toggle({ type: 'task' });
        editor.api.dom.focus();
      }}
      tooltip="Todo"
    >
      <ListTodoIcon />
    </ToolbarButton>
  );
}
