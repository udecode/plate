'use client';

import { cn } from 'cn';
import { List, ListOrdered, ListTodoIcon } from 'lucide-react';
import {
  LIST_PRESETS,
  type ListLevels,
  type ListPreset,
  type ListPresetId,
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
  ToolbarButton,
  ToolbarSplitButton,
  ToolbarSplitButtonPrimary,
  ToolbarSplitButtonSecondary,
} from '@/registry/components/editor/toolbar';

const PREVIEW_TIERS = ['level-1', 'level-2', 'level-3'] as const;
const BULLETED_PRESETS: readonly ListPreset[] = [
  LIST_PRESETS.bulletDefault,
  LIST_PRESETS.bulletHollow,
  LIST_PRESETS.bulletSquare,
  LIST_PRESETS.bulletDiamond,
  LIST_PRESETS.bulletArrow,
  LIST_PRESETS.bulletDash,
];

const NUMBERED_PRESETS: readonly ListPreset[] = [
  LIST_PRESETS.decimalAlphaRoman,
  LIST_PRESETS.parenAlphaRoman,
  LIST_PRESETS.decimalOutline,
  LIST_PRESETS.upperAlpha,
  LIST_PRESETS.romanAlphaDecimal,
  LIST_PRESETS.zeroAlphaRoman,
];

const PRESET_LABELS: Readonly<Record<ListPresetId, string>> = {
  bulletArrow: 'Arrow, circle, square bullets',
  bulletDash: 'Dash, circle, square bullets',
  bulletDefault: 'Disc, circle, square bullets',
  bulletDiamond: 'Diamond, arrow, square bullets',
  bulletHollow: 'Circle, square, disc bullets',
  bulletSquare: 'Square, circle, disc bullets',
  decimalAlphaRoman: '1. a. i. numbered list',
  decimalOutline: '1. 1.1. 1.1.1. decimal outline',
  parenAlphaRoman: '1) a) i) numbered list',
  romanAlphaDecimal: 'I. A. 1. numbered list',
  upperAlpha: 'A. a. i. numbered list',
  zeroAlphaRoman: '01. a. i. numbered list',
};

const readSharedListStyle = (editor: Editor, type: ListType) => {
  if (!editor.read.selection()) return '';

  const list = editor.plugin(ListPlugin);
  const styles = new Set(
    editor.read.nodes.blocks({ mode: 'lowest' }).map(([node]) => {
      if (node.listType !== type) return '';

      return (
        list.read.marker(node)?.style ??
        (type === 'numbered' ? 'decimal' : 'disc')
      );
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

  const [entry] = editor.read.nodes.blocks({ mode: 'lowest' });
  const node = entry?.[0];

  if (!node || node.listType !== type || !node.listLevels) return undefined;

  const serialized = JSON.stringify(node.listLevels);

  return presets.find((preset) => JSON.stringify(preset.levels) === serialized)
    ?.id;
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

  const [entry] = editor.read.nodes.blocks({ mode: 'lowest' });
  const node = entry?.[0];

  if (!node || node.listType !== 'numbered') {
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
              aria-label={PRESET_LABELS[preset.id]}
              aria-pressed={active}
              className={cn(
                'flex flex-col gap-1 rounded-md border px-1.5 py-1.5 text-left text-[10px] leading-none transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50',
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
                    'flex items-center gap-1',
                    rowIndex === 1 && 'ps-1.5',
                    rowIndex === 2 && 'ps-3'
                  )}
                >
                  <span className="shrink-0 font-mono tabular-nums">
                    {marker}
                  </span>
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
    <ToolbarSplitButton pressed={open}>
      <ToolbarSplitButtonPrimary
        aria-label="Bulleted list"
        className="data-[state=on]:bg-accent data-[state=on]:text-accent-foreground"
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
            <DropdownMenuRadioItem value="disc">
              <div className="flex items-center gap-2">
                <div className="size-2 rounded-full border border-current bg-current" />
                Default
              </div>
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="circle">
              <div className="flex items-center gap-2">
                <div className="size-2 rounded-full border border-current" />
                Circle
              </div>
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="square">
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

  if (!installed) return null;

  return (
    <ToolbarSplitButton pressed={open}>
      <ToolbarSplitButtonPrimary
        aria-label="Numbered list"
        className="data-[state=on]:bg-accent data-[state=on]:text-accent-foreground"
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
          className="w-72"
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
            <DropdownMenuRadioItem value="decimal">
              Decimal (1, 2, 3)
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="decimal-leading-zero">
              Decimal Leading Zero (01, 02, 03)
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="lower-alpha">
              Lower Alpha (a, b, c)
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="upper-alpha">
              Upper Alpha (A, B, C)
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="lower-roman">
              Lower Roman (i, ii, iii)
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="upper-roman">
              Upper Roman (I, II, III)
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuItem
              disabled={numberingDisabled}
              onSelect={() => {
                if (editor.read.view.isReadOnly()) return;

                editor.plugin(ListPlugin).update.restart();
              }}
            >
              Restart numbering
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={numberingDisabled}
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

              const value = Number(start);

              if (
                editor.read.view.isReadOnly() ||
                numberingDisabled ||
                start.trim() === '' ||
                !Number.isSafeInteger(value)
              ) {
                return;
              }

              editor.plugin(ListPlugin).update.restart({ start: value });
              setOpen(false);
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
              disabled={numberingDisabled}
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

              if (editor.read.view.isReadOnly() || numberingDisabled) return;

              const [entry] = editor.read.nodes.blocks({ mode: 'lowest' });
              const node = entry?.[0];

              if (!node || node.listType !== 'numbered') return;

              const { core, depth } = readActiveNumberedAffixes(editor);
              const existing =
                (node.listLevels as ListLevels | undefined) ?? {};
              const depthKey = String(depth);
              const nextLabel = `${prefix}${core}${suffix}`;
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
                disabled={numberingDisabled}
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
