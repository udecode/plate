'use client';

import { type Color, convertColor, parseColor } from '@ui-sdk/react/color';
import {
  ColorPickerArea,
  ColorPickerAreaThumb,
  ColorPickerEyeDropper,
  ColorPickerInput,
  ColorPickerSlider,
  ColorPickerSliderThumb,
  ColorPickerSwatch,
  ColorPickerSwatches,
  ColorPickerSwatchItem,
  ColorPicker as UiSdkColorPicker,
} from '@ui-sdk/react/color-picker';
import { cn } from 'cn';
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  EraserIcon,
  PipetteIcon,
  SlidersHorizontalIcon,
} from 'lucide-react';
import {
  type Editor,
  FontBackgroundColorPlugin,
  FontColorPlugin,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  useOptionalEditor,
} from 'platejs/react';
import * as React from 'react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/editor/dropdown-menu';
import { ToolbarButton, ToolbarMenuGroup } from '@/components/editor/toolbar';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/editor/tooltip';

const MAX_RECENT_COLORS = 10;
const CHANNEL_EPSILON = 0.004;
const ALPHA_EPSILON = 0.005;
const SWATCH_NAV_KEYS = new Set([
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'End',
  'Home',
]);
const CHECKERBOARD_BACKGROUND =
  'repeating-conic-gradient(rgb(128 128 128 / 0.25) 0% 25%, transparent 0% 50%) 50% / 8px 8px';

const InColorPickerContext = React.createContext(false);

function stopMenuKeyPropagation(event: React.KeyboardEvent) {
  if (event.key !== 'Escape' && event.key !== 'Tab') {
    event.stopPropagation();
  }
}

function parseSrgb(color: string): Color | null {
  const parsed = parseColor(color.trim());

  return parsed ? convertColor(parsed, 'srgb') : null;
}

function sameColor(left: string, right: string) {
  const a = parseSrgb(left);
  const b = parseSrgb(right);

  if (!a || !b) return false;

  return (
    Math.abs((a.coords[0] ?? 0) - (b.coords[0] ?? 0)) <= CHANNEL_EPSILON &&
    Math.abs((a.coords[1] ?? 0) - (b.coords[1] ?? 0)) <= CHANNEL_EPSILON &&
    Math.abs((a.coords[2] ?? 0) - (b.coords[2] ?? 0)) <= CHANNEL_EPSILON &&
    Math.abs(a.alpha - b.alpha) <= ALPHA_EPSILON
  );
}

function hasAlpha(color: string) {
  const parsed = parseColor(color.trim());

  return parsed ? parsed.alpha < 1 - ALPHA_EPSILON : false;
}

function computeIsBrightColor(color: string): boolean {
  const srgb = parseSrgb(color);

  if (!srgb) return false;

  const [r, g, b] = srgb.coords;

  return (r ?? 0) * 0.299 + (g ?? 0) * 0.587 + (b ?? 0) * 0.114 > 0.51;
}

function normalizeRecentColors(colors: readonly string[]): string[] {
  const result: string[] = [];

  for (const color of colors) {
    const value = color.trim();

    if (result.length >= MAX_RECENT_COLORS) break;
    if (
      parseColor(value) !== null &&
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

  const applyColor = React.useCallback(
    (value: string) => {
      const next = value.trim();

      if (
        editor.read.view.isReadOnly() ||
        !editor.plugin(plugin).installed ||
        !editor.read.selection() ||
        parseColor(next) === null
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
    },
    [editor, normalizedRecentColors, onRecentColorsChange, plugin, recentColors]
  );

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
        <ColorPickerContent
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

/**
 * One menu for text and background color, with named swatches instead of a
 * custom picker. Renders nothing when neither color plugin is installed.
 * `swatch` renders a boxed "A" tile showing the current colors and opens the
 * menu without animation.
 */
export function TextColorToolbarButton({
  children,
  className,
  tooltip = 'Text color',
  variant = 'default',
}: {
  children?: React.ReactNode;
  className?: string;
  tooltip?: string;
  variant?: 'default' | 'swatch';
}) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const [open, setOpen] = React.useState(false);
  const installed = useEditorSelector(
    (innerEditor) => ({
      background: innerEditor.plugin(FontBackgroundColorPlugin).installed,
      text: innerEditor.plugin(FontColorPlugin).installed,
    }),
    {
      dependsOn: 'configuration',
      equalityFn: (left, right) =>
        left.background === right.background && left.text === right.text,
    }
  );
  const current = useEditorSelector(
    (innerEditor) => ({
      background: innerEditor.plugin(FontBackgroundColorPlugin).installed
        ? getColor(innerEditor, FontBackgroundColorPlugin)
        : undefined,
      text: innerEditor.plugin(FontColorPlugin).installed
        ? getColor(innerEditor, FontColorPlugin)
        : undefined,
    }),
    {
      dependsOn: ['document', 'selection', 'marks'],
      equalityFn: (left, right) =>
        left.background === right.background && left.text === right.text,
    }
  );

  if (!installed.background && !installed.text) return null;

  const apply = (plugin: ColorPlugin, value: string | null) => {
    if (
      editor.read.view.isReadOnly() ||
      !editor.plugin(plugin).installed ||
      !editor.read.selection()
    ) {
      return;
    }

    if (value === null) clearColor(editor, plugin);
    else setColor(editor, plugin, value);
  };

  return (
    <DropdownMenu modal={false} onOpenChange={setOpen} open={open}>
      <DropdownMenuTrigger>
        {variant === 'swatch' ? (
          <ToolbarButton
            className={className}
            data-slot="text-color-swatch"
            disabled={readOnly}
            pressed={open}
            tooltip={tooltip}
          >
            <span
              aria-hidden="true"
              className="flex size-[18px] items-center justify-center rounded-[5px] border border-foreground/20 font-semibold text-xs leading-none"
              style={{
                backgroundColor: current.background,
                color: current.text,
              }}
            >
              A
            </span>
          </ToolbarButton>
        ) : (
          <ToolbarButton
            className={cn('gap-0.5 px-1.5', className)}
            disabled={readOnly}
            pressed={open}
            tooltip={tooltip}
            isDropdown
          >
            <span className="relative inline-flex">
              {children}
              {(current.text || current.background) && (
                <span
                  aria-hidden="true"
                  className="absolute inset-x-0 -bottom-1 h-[3px] rounded-full"
                  data-slot="color-indicator"
                  style={{
                    backgroundColor: current.text ?? current.background,
                  }}
                />
              )}
            </span>
          </ToolbarButton>
        )}
      </DropdownMenuTrigger>

      <DropdownMenuContent
        align="start"
        className={cn(
          variant === 'swatch' && 'animate-none! transition-none!',
          'ignore-click-outside/toolbar flex w-[228px] flex-col overflow-hidden rounded-xl border border-border/80 p-1 shadow-[0_12px_28px_-6px_rgba(0,0,0,0.12),0_2px_6px_-1px_rgba(0,0,0,0.06)] dark:shadow-[0_12px_28px_-6px_rgba(0,0,0,0.45)]'
        )}
        data-editor-keep-selection-visible=""
        data-slot="text-color-menu"
        onFinalFocus={(event) => {
          event.preventDefault();
          editor.api.dom.focus();
        }}
      >
        <ScrollableMenuArea>
          {installed.text && (
            <ToolbarMenuGroup className="my-0" label="Text color">
              <ColorMenuItem
                label="Default"
                onSelect={() => apply(FontColorPlugin, null)}
                selected={!current.text}
              >
                <span className="text-foreground">A</span>
              </ColorMenuItem>
              {TEXT_COLORS.map(({ name, value }) => (
                <ColorMenuItem
                  key={name}
                  label={name}
                  onSelect={() => apply(FontColorPlugin, value)}
                  selected={!!current.text && sameColor(current.text, value)}
                >
                  <span style={{ color: value }}>A</span>
                </ColorMenuItem>
              ))}
            </ToolbarMenuGroup>
          )}

          {installed.background && (
            <ToolbarMenuGroup className="my-0 mt-1" label="Background color">
              <ColorMenuItem
                label="Default background"
                onSelect={() => apply(FontBackgroundColorPlugin, null)}
                selected={!current.background}
              />
              {BACKGROUND_COLORS.map(({ name, value }) => (
                <ColorMenuItem
                  key={name}
                  label={name}
                  onSelect={() => apply(FontBackgroundColorPlugin, value)}
                  selected={
                    !!current.background && sameColor(current.background, value)
                  }
                  swatch={value}
                />
              ))}
            </ToolbarMenuGroup>
          )}
        </ScrollableMenuArea>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * Scrollable menu list that stays natural height when content fits and shows
 * subtle top/bottom fade chevrons only when viewport clamping causes overflow.
 */
export function ScrollableMenuArea({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  const scrollRef = React.useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = React.useState({
    bottom: false,
    top: false,
  });

  const syncOverflow = React.useCallback(() => {
    const element = scrollRef.current;

    if (!element) return;

    const top = element.scrollTop > 1;
    const bottom =
      element.scrollTop + element.clientHeight < element.scrollHeight - 1;

    setOverflow((prev) =>
      prev.top === top && prev.bottom === bottom ? prev : { bottom, top }
    );
  }, []);

  React.useLayoutEffect(() => {
    const element = scrollRef.current;

    if (!element) return;

    syncOverflow();

    const view = element.ownerDocument.defaultView ?? globalThis;
    const frame = view.requestAnimationFrame(syncOverflow);
    const ResizeObserverCtor = view.ResizeObserver;
    const observer =
      ResizeObserverCtor === undefined
        ? null
        : new ResizeObserverCtor(syncOverflow);

    observer?.observe(element);

    if (element.firstElementChild) {
      observer?.observe(element.firstElementChild);
    }

    return () => {
      view.cancelAnimationFrame(frame);
      observer?.disconnect();
    };
  }, [syncOverflow]);

  return (
    <div className="relative flex min-h-0 flex-col overflow-hidden">
      <div
        ref={scrollRef}
        className={cn(
          'min-h-0 scroll-pt-5 scroll-pb-6 overflow-y-auto overflow-x-hidden overscroll-contain [scrollbar-width:thin]',
          className
        )}
        data-slot="menu-scroll-viewport"
        onScroll={syncOverflow}
      >
        <div>{children}</div>
      </div>
      {overflow.top && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 flex h-5 items-start justify-center bg-linear-to-b from-popover via-popover/90 to-transparent pt-0.5 text-muted-foreground"
          data-slot="menu-scroll-fade-top"
        >
          <ChevronUpIcon className="size-3" />
        </div>
      )}
      {overflow.bottom && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 flex h-6 items-end justify-center bg-linear-to-t from-popover via-popover/90 to-transparent pb-0.5 text-muted-foreground"
          data-slot="menu-scroll-fade-bottom"
        >
          <ChevronDownIcon className="size-3" />
        </div>
      )}
    </div>
  );
}

function ColorMenuItem({
  children,
  label,
  onSelect,
  selected,
  swatch,
}: {
  label: string;
  onSelect: () => void;
  selected: boolean;
  children?: React.ReactNode;
  swatch?: string;
}) {
  return (
    <DropdownMenuItem
      aria-current={selected ? 'true' : undefined}
      className="h-7 gap-2 rounded-md px-1.5 py-0 text-sm"
      onSelect={onSelect}
    >
      <span
        aria-hidden="true"
        className="flex size-[22px] shrink-0 items-center justify-center rounded-md border border-border/80 font-medium text-[13px] leading-none"
        style={swatch ? { backgroundColor: swatch } : undefined}
      >
        {children}
      </span>
      <span className="flex-1 truncate">{label}</span>
      {selected && <CheckIcon className="size-4 text-foreground/80" />}
    </DropdownMenuItem>
  );
}

function ColorPickerContent({
  className,
  clearColor: innerClearColor,
  color,
  colors,
  recentColors,
  updateColor,
  updateCustomColor,
  ...props
}: Omit<React.ComponentProps<'div'>, 'defaultValue'> & {
  colors: readonly ColorOption[];
  recentColors: readonly ColorOption[];
  clearColor: () => void;
  updateColor: (color: string) => void;
  updateCustomColor: (color: string) => void;
  color?: string;
}) {
  const [showCustom, setShowCustom] = React.useState(false);
  const [draft, setDraft] = React.useState<{
    base: string | undefined;
    value: string;
  } | null>(null);
  const pickerValue =
    draft && draft.base === color ? draft.value : (color ?? '#000000');

  return (
    <InColorPickerContext.Provider value={true}>
      <UiSdkColorPicker
        className={cn('flex flex-col', className)}
        data-slot="font-color-picker"
        value={pickerValue}
        onValueChange={(nextValue, details) => {
          setDraft({ base: color, value: nextValue });

          if (details.reason === 'imperative') {
            updateCustomColor(nextValue);
          }
        }}
        onValueCommit={(nextValue, details) => {
          if (details.reason === 'item-press') return;

          setDraft(null);
          updateCustomColor(nextValue);
        }}
        {...props}
      >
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
          <DropdownMenuItem
            aria-expanded={showCustom}
            className="p-2"
            onSelect={(event) => {
              event.preventDefault();
              setShowCustom((prev) => !prev);
            }}
          >
            <SlidersHorizontalIcon />
            <span>Custom color</span>
          </DropdownMenuItem>

          {showCustom && (
            <div
              aria-label="Custom color"
              className="flex w-[216px] flex-col gap-2.5 px-2 pt-1 pb-2"
              data-slot="custom-color-controls"
              role="group"
            >
              <ColorPickerArea
                className="relative h-28 w-full cursor-crosshair select-none rounded-md border border-border/80"
                style={{ background: 'var(--color-area-background)' }}
                onKeyDown={stopMenuKeyPropagation}
              >
                <ColorPickerAreaThumb
                  className="size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,0.45)] outline-none focus-visible:ring-2 focus-visible:ring-ring rtl:translate-x-1/2"
                  style={{ backgroundColor: 'var(--color-picker-color)' }}
                  onKeyDown={stopMenuKeyPropagation}
                />
              </ColorPickerArea>

              <div className="flex flex-col gap-2">
                <ColorPickerSlider
                  aria-label="Hue"
                  channel="hue"
                  className="relative h-3 w-full cursor-pointer select-none rounded-full border border-border/60 bg-[linear-gradient(to_right,#ff0000_0%,#ffff00_17%,#00ff00_33%,#00ffff_50%,#0000ff_67%,#ff00ff_83%,#ff0000_100%)] rtl:bg-[linear-gradient(to_left,#ff0000_0%,#ffff00_17%,#00ff00_33%,#00ffff_50%,#0000ff_67%,#ff00ff_83%,#ff0000_100%)]"
                  onKeyDown={stopMenuKeyPropagation}
                >
                  <ColorPickerSliderThumb
                    className="absolute top-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-white shadow-[0_0_0_1px_rgba(0,0,0,0.4)] outline-none focus-visible:ring-2 focus-visible:ring-ring rtl:translate-x-1/2"
                    style={{
                      insetInlineStart: 'var(--color-slider-thumb-position)',
                    }}
                    onKeyDown={stopMenuKeyPropagation}
                  />
                </ColorPickerSlider>

                <ColorPickerSlider
                  aria-label="Opacity"
                  channel="alpha"
                  className="relative h-3 w-full cursor-pointer select-none rounded-full border border-border/60"
                  style={{
                    background: `var(--color-slider-background), ${CHECKERBOARD_BACKGROUND}`,
                  }}
                  onKeyDown={stopMenuKeyPropagation}
                >
                  <ColorPickerSliderThumb
                    className="absolute top-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-white shadow-[0_0_0_1px_rgba(0,0,0,0.4)] outline-none focus-visible:ring-2 focus-visible:ring-ring rtl:translate-x-1/2"
                    style={{
                      insetInlineStart: 'var(--color-slider-thumb-position)',
                    }}
                    onKeyDown={stopMenuKeyPropagation}
                  />
                </ColorPickerSlider>
              </div>

              <div className="flex items-center gap-1.5">
                <ColorPickerSwatch
                  aria-hidden="true"
                  className="size-7 shrink-0 rounded-md border border-border/80"
                  style={{
                    background: `linear-gradient(var(--color-picker-color), var(--color-picker-color)), ${CHECKERBOARD_BACKGROUND}`,
                  }}
                />
                <ColorPickerInput
                  aria-label="Hex or CSS color"
                  className="h-7 min-w-0 flex-1 rounded-md border border-input bg-background px-2 font-mono text-foreground text-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
                  placeholder="#000000"
                  onKeyDown={stopMenuKeyPropagation}
                />
                <ColorPickerEyeDropper
                  aria-label="Pick color from screen"
                  className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md border border-input bg-background text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring data-unsupported:hidden"
                  onKeyDown={stopMenuKeyPropagation}
                >
                  <PipetteIcon className="size-3.5" />
                </ColorPickerEyeDropper>
              </div>
            </div>
          )}
        </ToolbarMenuGroup>
      </UiSdkColorPicker>
    </InColorPickerContext.Provider>
  );
}

function ColorSwatchButton({
  className,
  isBrightColor,
  isSelected,
  name,
  updateColor,
  value,
}: {
  className?: string;
  isBrightColor: boolean;
  isSelected: boolean;
  name: string;
  updateColor: (color: string) => void;
  value: string;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <ColorPickerSwatchItem
            aria-label={name}
            aria-selected={isSelected}
            className={cn(
              'my-0.5 flex size-7 cursor-pointer items-center justify-center rounded-full border border-foreground/10 border-solid p-0 shadow-none outline-none transition-transform hover:scale-110 focus-visible:scale-110 focus-visible:ring-2 focus-visible:ring-ring',
              hasAlpha(value)
                ? 'text-foreground'
                : isBrightColor
                  ? 'text-neutral-900'
                  : 'border-transparent text-white',
              className
            )}
            data-selected={isSelected ? '' : undefined}
            data-slot="color-picker-swatch-item"
            style={{ backgroundColor: value }}
            value={value}
            onClick={(event) => {
              event.stopPropagation();
              updateColor(value);
            }}
            onKeyDown={(event) => {
              if (SWATCH_NAV_KEYS.has(event.key)) {
                event.stopPropagation();
              } else if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                event.stopPropagation();
                updateColor(value);
              }
            }}
          />
        }
      >
        {isSelected ? (
          <CheckIcon className="size-3.5!" strokeWidth={3} />
        ) : null}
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
  const inPicker = React.useContext(InColorPickerContext);

  const seenKeys = new Map<string, number>();

  const swatches = (
    <TooltipProvider>
      <ColorPickerSwatches
        aria-label={label}
        className={cn(
          'grid grid-cols-5 place-items-center gap-x-1.5 py-1',
          className
        )}
        data-slot="color-picker-swatches"
        {...props}
      >
        {colors.map(({ isBrightColor, name, value }) => {
          const baseKey = `${name}-${value}`;
          const count = seenKeys.get(baseKey) ?? 0;
          seenKeys.set(baseKey, count + 1);

          return (
            <ColorSwatchButton
              key={count === 0 ? baseKey : `${baseKey}-${count}`}
              isBrightColor={isBrightColor}
              isSelected={!!color && sameColor(color, value)}
              name={name}
              updateColor={updateColor}
              value={value}
            />
          );
        })}
        {children}
      </ColorPickerSwatches>
    </TooltipProvider>
  );

  if (inPicker) return swatches;

  return (
    <InColorPickerContext.Provider value={true}>
      <UiSdkColorPicker value={color ?? '#000000'}>{swatches}</UiSdkColorPicker>
    </InColorPickerContext.Provider>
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

/** Named text colors for `TextColorToolbarButton`, readable on light and dark pages. */
export const TEXT_COLORS: readonly ColorOption[] = [
  { isBrightColor: false, name: 'Gray', value: '#787774' },
  { isBrightColor: false, name: 'Brown', value: '#9f6b53' },
  { isBrightColor: false, name: 'Orange', value: '#d9730d' },
  { isBrightColor: false, name: 'Yellow', value: '#cb912f' },
  { isBrightColor: false, name: 'Green', value: '#448361' },
  { isBrightColor: false, name: 'Blue', value: '#337ea9' },
  { isBrightColor: false, name: 'Purple', value: '#9065b0' },
  { isBrightColor: false, name: 'Pink', value: '#c14c8a' },
  { isBrightColor: false, name: 'Red', value: '#d44c47' },
];

/** Translucent background tints for `TextColorToolbarButton`. */
export const BACKGROUND_COLORS: readonly ColorOption[] = [
  { isBrightColor: true, name: 'Gray', value: 'rgba(140, 140, 140, 0.2)' },
  { isBrightColor: true, name: 'Brown', value: 'rgba(159, 107, 83, 0.2)' },
  { isBrightColor: true, name: 'Orange', value: 'rgba(217, 115, 13, 0.2)' },
  { isBrightColor: true, name: 'Yellow', value: 'rgba(223, 171, 1, 0.2)' },
  { isBrightColor: true, name: 'Green', value: 'rgba(68, 131, 97, 0.2)' },
  { isBrightColor: true, name: 'Blue', value: 'rgba(51, 126, 169, 0.2)' },
  { isBrightColor: true, name: 'Purple', value: 'rgba(144, 101, 176, 0.2)' },
  { isBrightColor: true, name: 'Pink', value: 'rgba(193, 76, 138, 0.2)' },
  { isBrightColor: true, name: 'Red', value: 'rgba(212, 76, 71, 0.2)' },
];
