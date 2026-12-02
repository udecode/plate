'use client';

import { cn } from 'cn';
import { CheckIcon, EraserIcon, PlusIcon } from 'lucide-react';
import {
  FontBackgroundColorPlugin,
  FontColorPlugin,
  type Editor,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  useOptionalEditor,
} from 'platejs/react';
import React from 'react';

import { buttonVariants } from '@/components/ui/button';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import {
  ToolbarButton,
  ToolbarMenuGroup,
} from '@/registry/components/editor/toolbar';
import { getOwnerWindow } from '@/registry/components/editor/toolbar-overlay';

const COLOR_GRID_COLUMNS = 5;
const MAX_RECENT_COLORS = 10;
const HEX_COLOR_RE = /^#[\da-f]{6}$/i;
const RGB_PREFIX_RE = /^rgba?\((\d+),\s*(\d+),\s*(\d+)/;

let colorContext: CanvasRenderingContext2D | null | undefined;
const canonicalColors = new Map<string, string | null>();

/**
 * The browser's serialization of a CSS color: `#rrggbb` when opaque and
 * `rgba(r, g, b, a)` otherwise, so `white`, `#FFF` and `rgb(255 255 255)` all
 * compare equal while a translucent tint never equals an opaque hex. Returns
 * `null` for a string that is not a color.
 */
function canonicalColor(color: string): string | null {
  const value = color.trim().toLowerCase();
  const cached = canonicalColors.get(value);

  if (cached !== undefined) return cached;
  if (typeof document === 'undefined' || typeof CSS === 'undefined') {
    return value || null;
  }

  let canonical: string | null = null;

  if (CSS.supports('color', value)) {
    colorContext ??= document.createElement('canvas').getContext('2d');

    if (colorContext) {
      colorContext.fillStyle = '#000000';
      colorContext.fillStyle = value;
      canonical = String(colorContext.fillStyle);
    } else {
      canonical = value;
    }
  }

  if (canonicalColors.size > 256) canonicalColors.clear();
  canonicalColors.set(value, canonical);

  return canonical;
}

function sameColor(left: string, right: string) {
  const canonical = canonicalColor(left);

  return canonical !== null && canonical === canonicalColor(right);
}

function hasAlpha(color: string) {
  return canonicalColor(color)?.startsWith('rgba(') ?? false;
}

/** `<input type="color">` accepts only `#rrggbb`, so alpha and names drop. */
function toInputHex(color?: string) {
  const canonical = color ? canonicalColor(color) : null;

  if (!canonical) return '#000000';
  if (HEX_COLOR_RE.test(canonical)) return canonical;

  const rgb = RGB_PREFIX_RE.exec(canonical);

  return rgb
    ? `#${rgb
        .slice(1, 4)
        .map((channel) => Number(channel).toString(16).padStart(2, '0'))
        .join('')}`
    : '#000000';
}

function computeIsBrightColor(color: string): boolean {
  const hex = toInputHex(color);
  const r = Number.parseInt(hex.slice(1, 3), 16);
  const g = Number.parseInt(hex.slice(3, 5), 16);
  const b = Number.parseInt(hex.slice(5, 7), 16);

  return (r * 299 + g * 587 + b * 114) / 1000 > 130;
}

function normalizeRecentColors(colors: readonly string[]): string[] {
  const result: string[] = [];

  for (const color of colors) {
    const value = color.trim();

    if (result.length >= MAX_RECENT_COLORS) break;
    if (
      canonicalColor(value) !== null &&
      !result.some((recentColor) => sameColor(recentColor, value))
    ) {
      result.push(value);
    }
  }

  return result;
}

type ColorPlugin = typeof FontBackgroundColorPlugin | typeof FontColorPlugin;

function setColor(editor: Editor, plugin: ColorPlugin, value: string) {
  if (plugin.name === FontBackgroundColorPlugin.name) {
    editor.plugin(FontBackgroundColorPlugin).update.set(value);
  } else {
    editor.plugin(FontColorPlugin).update.set(value);
  }
}

function clearColor(editor: Editor, plugin: ColorPlugin) {
  if (plugin.name === FontBackgroundColorPlugin.name) {
    editor.plugin(FontBackgroundColorPlugin).update.clear();
  } else {
    editor.plugin(FontColorPlugin).update.clear();
  }
}

function getColor(editor: Editor, plugin: ColorPlugin) {
  return plugin.name === FontBackgroundColorPlugin.name
    ? editor.plugin(FontBackgroundColorPlugin).read.value()
    : editor.plugin(FontColorPlugin).read.value();
}

export type ColorOption = {
  isBrightColor: boolean;
  name: string;
  value: string;
};

export function FontColorToolbarButton(props: {
  children: React.ReactNode;
  colors?: readonly ColorOption[];
  onRecentColorsChange?: (colors: string[]) => void;
  plugin: ColorPlugin;
  recentColors?: readonly string[];
  tooltip?: string;
}) {
  const editor = useOptionalEditor();

  if (!editor) {
    return (
      <ToolbarButton disabled tooltip={props.tooltip}>
        {props.children}
      </ToolbarButton>
    );
  }

  return <MountedFontColorToolbarButton {...props} />;
}

function MountedFontColorToolbarButton({
  children,
  colors: colorsProp,
  onRecentColorsChange,
  plugin,
  recentColors,
  tooltip,
}: React.ComponentProps<typeof FontColorToolbarButton>) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const { installed } = editor.plugin(plugin);
  const disabled = readOnly || !installed;
  const colors =
    colorsProp ??
    (plugin.name === FontBackgroundColorPlugin.name
      ? DEFAULT_BACKGROUND_COLORS
      : DEFAULT_COLORS);
  const color = useEditorSelector(
    (innerEditor) =>
      innerEditor.plugin(plugin).installed
        ? getColor(innerEditor, plugin)
        : undefined,
    { dependsOn: ['document', 'selection', 'marks'] }
  );
  const [open, setOpen] = React.useState(false);
  const [localRecentColors, setLocalRecentColors] = React.useState<string[]>(
    []
  );

  const normalizedRecentColors = React.useMemo(
    () => normalizeRecentColors(recentColors ?? localRecentColors),
    [localRecentColors, recentColors]
  );

  const recentColorOptions = React.useMemo(
    () =>
      normalizedRecentColors.map(
        (recentColor) =>
          colors.find(({ value }) => sameColor(value, recentColor)) ?? {
            isBrightColor: computeIsBrightColor(recentColor),
            name: recentColor,
            value: recentColor,
          }
      ),
    [colors, normalizedRecentColors]
  );

  const applyColor = (value: string) => {
    const next = value.trim();

    if (
      editor.read.view.isReadOnly() ||
      !editor.plugin(plugin).installed ||
      !editor.read.selection() ||
      canonicalColor(next) === null
    ) {
      return;
    }

    setColor(editor, plugin, next);

    const nextRecentColors = normalizeRecentColors([
      next,
      ...normalizedRecentColors,
    ]);

    if (recentColors === undefined) setLocalRecentColors(nextRecentColors);
    onRecentColorsChange?.(nextRecentColors);
  };

  return (
    <DropdownMenu modal onOpenChange={setOpen} open={open}>
      <DropdownMenuTrigger>
        <ToolbarButton disabled={disabled} pressed={open} tooltip={tooltip}>
          <span className="relative inline-flex">
            {children}
            {color && (
              <span
                aria-hidden="true"
                className={cn(
                  'absolute inset-x-0 -bottom-1 h-[3px] rounded-full',
                  hasAlpha(color) && 'ring-1 ring-foreground/20 ring-inset'
                )}
                data-slot="color-indicator"
                style={{ backgroundColor: color }}
              />
            )}
          </span>
        </ToolbarButton>
      </DropdownMenuTrigger>

      <DropdownMenuContent
        align="start"
        onFinalFocus={(event) => {
          event.preventDefault();
          editor.api.dom.focus();
        }}
      >
        <ColorPicker
          clearColor={() => {
            if (editor.read.view.isReadOnly() || !editor.read.selection()) {
              return;
            }

            clearColor(editor, plugin);
            setOpen(false);
          }}
          color={color}
          colors={colors}
          recentColors={recentColorOptions}
          updateColor={(value) => {
            applyColor(value);
            setOpen(false);
          }}
          updateCustomColor={applyColor}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ColorPicker({
  className,
  clearColor: innerClearColor,
  color,
  colors,
  recentColors,
  updateColor,
  updateCustomColor,
  ...props
}: React.ComponentProps<'div'> & {
  colors: readonly ColorOption[];
  recentColors: readonly ColorOption[];
  clearColor: () => void;
  updateColor: (color: string) => void;
  updateCustomColor: (color: string) => void;
  color?: string;
}) {
  return (
    <div className={cn('flex flex-col', className)} {...props}>
      <ToolbarMenuGroup>
        <DropdownMenuItem className="p-2" onSelect={innerClearColor}>
          <EraserIcon />
          <span>Default</span>
          {!color && <CheckIcon className="ms-auto" />}
        </DropdownMenuItem>
      </ToolbarMenuGroup>
      <ToolbarMenuGroup label="Colors">
        <ColorDropdownMenuItems
          className="px-2"
          color={color}
          colors={colors}
          label="Colors"
          updateColor={updateColor}
        />
      </ToolbarMenuGroup>
      {recentColors.length > 0 && (
        <ToolbarMenuGroup label="Recent colors">
          <ColorDropdownMenuItems
            className="px-2"
            color={color}
            colors={recentColors}
            label="Recent colors"
            updateColor={updateColor}
          />
        </ToolbarMenuGroup>
      )}
      <ToolbarMenuGroup>
        <ColorCustom color={color} updateCustomColor={updateCustomColor} />
      </ToolbarMenuGroup>
    </div>
  );
}

function ColorCustom({
  color,
  updateCustomColor,
}: {
  updateCustomColor: (color: string) => void;
  color?: string;
}) {
  const inputRef = React.useRef<HTMLInputElement>(null);
  const timeoutRef = React.useRef<
    ReturnType<typeof globalThis.setTimeout> | undefined
  >(undefined);
  const hex = toInputHex(color);
  const [draft, setDraft] = React.useState<{
    base: string;
    value: string;
  } | null>(null);
  const value = draft?.base === hex ? draft.value : hex;

  React.useEffect(
    () => () => {
      globalThis.clearTimeout(timeoutRef.current);
    },
    []
  );

  return (
    <div className="relative" role="presentation">
      <DropdownMenuItem
        className="p-2"
        onSelect={(event) => {
          // Keep the menu, and so the input, mounted while the native picker is open.
          event.preventDefault();
          inputRef.current?.click();
        }}
      >
        <PlusIcon />
        <span>Custom color</span>
      </DropdownMenuItem>
      <input
        aria-hidden="true"
        className="pointer-events-none absolute start-2 bottom-0 size-0 overflow-hidden border-0 p-0 opacity-0"
        ref={inputRef}
        tabIndex={-1}
        type="color"
        value={value}
        onChange={(event) => {
          const next = event.target.value;

          setDraft({ base: hex, value: next });
          globalThis.clearTimeout(timeoutRef.current);
          timeoutRef.current = globalThis.setTimeout(() => {
            updateCustomColor(next);
          }, 100);
        }}
      />
    </div>
  );
}

function ColorDropdownMenuItem({
  className,
  isBrightColor,
  isSelected,
  name,
  ref,
  updateColor,
  value,
  ...props
}: {
  isBrightColor: boolean;
  isSelected: boolean;
  name: string;
  value: string;
  updateColor: (color: string) => void;
  ref?: React.Ref<HTMLDivElement>;
} & React.ComponentProps<typeof DropdownMenuItem>) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <DropdownMenuItem
          aria-label={name}
          aria-selected={isSelected}
          className={cn(
            buttonVariants({
              size: 'icon',
              variant: 'outline',
            }),
            'my-0.5 flex size-7 items-center justify-center rounded-full border border-foreground/10 border-solid p-0 shadow-none transition-transform hover:scale-110 data-[highlighted]:scale-110',
            hasAlpha(value)
              ? 'text-foreground'
              : isBrightColor
                ? 'text-neutral-900'
                : 'border-transparent text-white',
            className
          )}
          ref={ref}
          role="gridcell"
          style={{ backgroundColor: value }}
          onSelect={(event) => {
            event.preventDefault();
            updateColor(value);
          }}
          {...props}
        >
          {isSelected ? (
            <CheckIcon className="!size-3.5" strokeWidth={3} />
          ) : null}
        </DropdownMenuItem>
      </TooltipTrigger>
      <TooltipContent className="mb-1 capitalize">{name}</TooltipContent>
    </Tooltip>
  );
}

export function ColorDropdownMenuItems({
  children,
  className,
  color,
  colors,
  label = 'Colors',
  updateColor,
  ...props
}: {
  colors: readonly ColorOption[];
  label?: string;
  updateColor: (color: string) => void;
  color?: string;
} & React.ComponentProps<'div'>) {
  const [activeIndex, setActiveIndex] = React.useState(0);
  const itemRefs = React.useRef<Array<HTMLDivElement | null>>([]);
  const tabStop = Math.max(0, Math.min(activeIndex, colors.length - 1));

  const colorRows = React.useMemo(
    () =>
      Array.from(
        { length: Math.ceil(colors.length / COLOR_GRID_COLUMNS) },
        (_, rowIndex) =>
          colors.slice(
            rowIndex * COLOR_GRID_COLUMNS,
            (rowIndex + 1) * COLOR_GRID_COLUMNS
          )
      ),
    [colors]
  );

  return (
    <div
      aria-colcount={COLOR_GRID_COLUMNS}
      aria-label={label}
      aria-rowcount={colorRows.length + (children ? 1 : 0)}
      className={cn('grid grid-cols-5 place-items-center gap-x-1.5', className)}
      role="grid"
      {...props}
    >
      <TooltipProvider>
        {colorRows.map((row, rowIndex) => (
          <div className="contents" key={`row-${rowIndex}`} role="row">
            {row.map(({ isBrightColor, name, value }, columnIndex) => {
              const index = rowIndex * COLOR_GRID_COLUMNS + columnIndex;

              return (
                <ColorDropdownMenuItem
                  name={name}
                  key={`${index}-${value}`}
                  value={value}
                  isBrightColor={isBrightColor}
                  isSelected={!!color && sameColor(color, value)}
                  onFocus={() => {
                    setActiveIndex(index);
                  }}
                  onKeyDown={(event) => {
                    let nextIndex: number | undefined;
                    const forward =
                      getOwnerWindow(event.currentTarget)?.getComputedStyle(
                        event.currentTarget
                      ).direction === 'rtl'
                        ? -1
                        : 1;

                    switch (event.key) {
                      case 'ArrowDown': {
                        nextIndex = index + COLOR_GRID_COLUMNS;
                        break;
                      }
                      case 'ArrowLeft': {
                        nextIndex = index - forward;
                        break;
                      }
                      case 'ArrowRight': {
                        nextIndex = index + forward;
                        break;
                      }
                      case 'ArrowUp': {
                        nextIndex = index - COLOR_GRID_COLUMNS;
                        break;
                      }
                      case 'End': {
                        nextIndex = colors.length - 1;
                        break;
                      }
                      case 'Home': {
                        nextIndex = 0;
                        break;
                      }
                    }

                    if (nextIndex === undefined) return;
                    if (nextIndex < 0 || nextIndex >= colors.length) {
                      if (
                        event.key === 'ArrowLeft' ||
                        event.key === 'ArrowRight'
                      ) {
                        event.preventDefault();
                        event.stopPropagation();
                      }
                      return;
                    }

                    event.preventDefault();
                    event.stopPropagation();
                    setActiveIndex(nextIndex);
                    itemRefs.current[nextIndex]?.focus();
                  }}
                  ref={(element) => {
                    itemRefs.current[index] = element;
                  }}
                  tabIndex={index === tabStop ? 0 : -1}
                  updateColor={updateColor}
                />
              );
            })}
          </div>
        ))}
        {children ? (
          <div className="contents" role="row">
            {children}
          </div>
        ) : null}
      </TooltipProvider>
    </div>
  );
}

/** Text colors that keep about 4:1 contrast on both light and dark pages. */
export const DEFAULT_COLORS: readonly ColorOption[] = [
  { isBrightColor: false, name: 'gray', value: '#787774' },
  { isBrightColor: false, name: 'red', value: '#d93f45' },
  { isBrightColor: false, name: 'orange', value: '#c65f0c' },
  { isBrightColor: false, name: 'yellow', value: '#a87a1c' },
  { isBrightColor: false, name: 'green', value: '#188a5a' },
  { isBrightColor: false, name: 'teal', value: '#13897f' },
  { isBrightColor: false, name: 'blue', value: '#2f7fe0' },
  { isBrightColor: false, name: 'indigo', value: '#6b6ff0' },
  { isBrightColor: false, name: 'purple', value: '#9b59d6' },
  { isBrightColor: false, name: 'pink', value: '#d6458f' },
];

/**
 * Translucent background tints that read on both light and dark pages. DOCX
 * export composites them over white.
 */
export const DEFAULT_BACKGROUND_COLORS: readonly ColorOption[] = [
  { isBrightColor: true, name: 'gray', value: 'rgba(140, 140, 140, 0.3)' },
  { isBrightColor: true, name: 'red', value: 'rgba(239, 68, 68, 0.3)' },
  { isBrightColor: true, name: 'orange', value: 'rgba(249, 115, 22, 0.3)' },
  { isBrightColor: true, name: 'yellow', value: 'rgba(250, 204, 21, 0.3)' },
  { isBrightColor: true, name: 'green', value: 'rgba(34, 197, 94, 0.3)' },
  { isBrightColor: true, name: 'teal', value: 'rgba(20, 184, 166, 0.3)' },
  { isBrightColor: true, name: 'blue', value: 'rgba(59, 130, 246, 0.3)' },
  { isBrightColor: true, name: 'indigo', value: 'rgba(99, 102, 241, 0.3)' },
  { isBrightColor: true, name: 'purple', value: 'rgba(168, 85, 247, 0.3)' },
  { isBrightColor: true, name: 'pink', value: 'rgba(236, 72, 153, 0.3)' },
];
