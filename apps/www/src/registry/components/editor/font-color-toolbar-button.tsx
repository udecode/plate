'use client';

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
  fontBackgroundColorClear,
  FontBackgroundColorPlugin,
  fontBackgroundColorSet,
  fontBackgroundColorValue,
  fontColorClear,
  FontColorPlugin,
  fontColorSet,
  fontColorValue,
  hasPlugin,
  selectionOf,
} from 'platejs';
import { focusEditor } from 'platejs/dom';
import {
  type Editor,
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
} from '@/registry/components/editor/dropdown-menu';
import {
  ToolbarButton,
  ToolbarMenuGroup,
} from '@/registry/components/editor/toolbar';
import {
  useIsKeyboardToolbar,
  useKeyboardToolbarMenuSide,
} from '@/registry/components/editor/toolbar-overlay';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/registry/components/editor/tooltip';
import {
  formatHsv,
  hasAlpha,
  type HsvColor,
  normalizeRecentColors,
  parseSrgb,
  type RecentEditorColorKind,
  recordRecentEditorColor,
  sameColor,
  srgbToHsv,
  useRecentEditorColors,
} from '@/registry/lib/editor-colors';
import { handleOptionKeyDown } from '@/registry/lib/option-focus';

const MAX_RECENT_TEXT_COLORS = 5;
const SWATCH_COLUMNS = 5;
const CHECKERBOARD_BACKGROUND =
  'repeating-conic-gradient(rgb(128 128 128 / 0.25) 0% 25%, transparent 0% 50%) 50% / 8px 8px';
const BLACK: HsvColor = { alpha: 1, hue: 0, saturation: 0, value: 0 };

const clamp = (value: number) => Math.min(1, Math.max(0, value));
const isRtl = (element: Element) =>
  getComputedStyle(element).direction === 'rtl';

function stopMenuKeyPropagation(event: React.KeyboardEvent) {
  if (event.key !== 'Escape' && event.key !== 'Tab') {
    event.stopPropagation();
  }
}

function computeIsBrightColor(color: string): boolean {
  const srgb = parseSrgb(color);

  if (!srgb) return false;

  const [r, g, b] = srgb.coords;

  return r * 0.299 + g * 0.587 + b * 0.114 > 0.51;
}

type ColorPlugin = typeof FontBackgroundColorPlugin;

function setColor(editor: Editor, plugin: ColorPlugin, value: string) {
  if (plugin.key === FontBackgroundColorPlugin.key) {
    fontBackgroundColorSet(editor, value);
  } else {
    fontColorSet(editor, value);
  }
}

function clearColor(editor: Editor, plugin: ColorPlugin) {
  if (plugin.key === FontBackgroundColorPlugin.key) {
    fontBackgroundColorClear(editor);
  } else {
    fontColorClear(editor);
  }
}

function getColor(editor: Editor, plugin: ColorPlugin) {
  return plugin.key === FontBackgroundColorPlugin.key
    ? fontBackgroundColorValue(editor)
    : fontColorValue(editor);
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
  const modelEditor = useEditor();
  const readOnly = useEditorReadOnly();
  const installed = hasPlugin(editor, plugin);
  const disabled = readOnly || !installed;
  const isBackground = plugin.key === FontBackgroundColorPlugin.key;
  const kind: RecentEditorColorKind = isBackground ? 'background' : 'text';
  const colors =
    colorsProp ?? (isBackground ? DEFAULT_BACKGROUND_COLORS : DEFAULT_COLORS);
  const color = useEditorSelector(
    (innerEditor) =>
      hasPlugin(innerEditor, plugin)
        ? getColor(innerEditor, plugin)
        : undefined,
    { dependsOn: ['document', 'selection', 'marks'] }
  );
  const [open, setOpen] = React.useState(false);
  const sharedRecentColors = useRecentEditorColors(modelEditor);

  const normalizedRecentColors = React.useMemo(
    () =>
      normalizeRecentColors(
        recentColors ??
          sharedRecentColors
            .filter((item) => item.kind === kind)
            .map((item) => item.value)
      ),
    [kind, recentColors, sharedRecentColors]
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
        editor.readOnly ||
        !hasPlugin(editor, plugin) ||
        !selectionOf(editor) ||
        parseSrgb(next) === null
      ) {
        return;
      }

      setColor(editor, plugin, next);

      const matched = colors.find((option) => sameColor(option.value, next));
      const label = matched
        ? `${matched.name.charAt(0).toUpperCase()}${matched.name.slice(1)} ${kind === 'background' ? 'background' : 'text'}`
        : next;

      recordRecentEditorColor(modelEditor, { kind, label, value: next });

      const nextRecentColors = normalizeRecentColors([
        next,
        ...normalizedRecentColors,
      ]);

      onRecentColorsChange?.(nextRecentColors);
    },
    [
      colors,
      editor,
      kind,
      modelEditor,
      normalizedRecentColors,
      onRecentColorsChange,
      plugin,
    ]
  );

  return (
    <DropdownMenu modal={false} onOpenChange={setOpen} open={open}>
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
        className="ignore-click-outside/toolbar"
        data-slot="font-color-menu"
        onFinalFocus={(event) => {
          event.preventDefault();
          focusEditor(editor);
        }}
      >
        <ColorPickerContent
          clearColor={() => {
            if (editor.readOnly || !selectionOf(editor)) {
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
 * Compact 5x2 swatch-grid menu for text and background color with a per-editor
 * Recently used row. Renders nothing when neither color plugin is installed.
 * `swatch` renders a boxed "A" tile showing the current colors and opens the
 * menu without animation.
 */
export function TextColorToolbarButton({
  children,
  className,
  isDropdown = true,
  side,
  tooltip = 'Text color',
  variant = 'default',
}: {
  children?: React.ReactNode;
  className?: string;
  isDropdown?: boolean;
  side?: 'bottom' | 'left' | 'right' | 'top';
  tooltip?: string;
  variant?: 'default' | 'swatch';
}) {
  const editor = useEditor();
  const isKeyboardToolbar = useIsKeyboardToolbar();
  const keyboardMenuSide = useKeyboardToolbarMenuSide();
  const resolvedSide =
    side ?? (isKeyboardToolbar ? keyboardMenuSide : undefined);
  const modelEditor = useEditor();
  const readOnly = useEditorReadOnly();
  const [open, setOpen] = React.useState(false);
  const recentColors = useRecentEditorColors(modelEditor);
  const installed = useEditorSelector(
    (innerEditor) => ({
      background: hasPlugin(innerEditor, FontBackgroundColorPlugin),
      text: hasPlugin(innerEditor, FontColorPlugin),
    }),
    {
      dependsOn: 'configuration',
      equalityFn: (left, right) =>
        left.background === right.background && left.text === right.text,
    }
  );
  const current = useEditorSelector(
    (innerEditor) => ({
      background: hasPlugin(innerEditor, FontBackgroundColorPlugin)
        ? getColor(innerEditor, FontBackgroundColorPlugin)
        : undefined,
      text: hasPlugin(innerEditor, FontColorPlugin)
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

  const visibleRecent = recentColors
    .filter((item) =>
      item.kind === 'text' ? installed.text : installed.background
    )
    .slice(0, MAX_RECENT_TEXT_COLORS);

  const apply = (plugin: ColorPlugin, value: string | null, label?: string) => {
    if (editor.readOnly || !hasPlugin(editor, plugin) || !selectionOf(editor)) {
      return;
    }

    if (value === null) {
      clearColor(editor, plugin);
      return;
    }

    setColor(editor, plugin, value);
    const kind =
      plugin.key === FontBackgroundColorPlugin.key ? 'background' : 'text';
    recordRecentEditorColor(modelEditor, {
      kind,
      label: label ?? value,
      value,
    });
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
              className="flex size-[18px] items-center justify-center rounded-[5px] border border-foreground/20 text-xs leading-none font-semibold"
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
            className={cn(isDropdown ? 'gap-0.5 px-1.5' : 'px-2', className)}
            disabled={readOnly}
            isDropdown={isDropdown}
            pressed={open}
            tooltip={tooltip}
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
          isKeyboardToolbar || resolvedSide === 'top'
            ? 'max-h-[min(var(--available-height,320px),var(--keyboard-toolbar-menu-max-height,50dvh))] overflow-x-hidden overflow-y-auto'
            : 'overflow-hidden',
          'ignore-click-outside/toolbar flex w-[204px] flex-col gap-2.5 rounded-xl border border-border/80 p-2.5 shadow-[0_12px_28px_-6px_rgba(0,0,0,0.12),0_2px_6px_-1px_rgba(0,0,0,0.06)] dark:shadow-[0_12px_28px_-6px_rgba(0,0,0,0.45)]'
        )}
        data-slot="text-color-menu"
        side={resolvedSide}
        onFinalFocus={(event) => {
          event.preventDefault();
          focusEditor(editor);
        }}
      >
        <TooltipProvider>
          {visibleRecent.length > 0 && (
            <div data-slot="text-color-recent">
              <div className="mb-1.5 text-[11px] font-medium text-muted-foreground">
                Recently used
              </div>
              <div className="grid grid-cols-5 gap-1.5">
                {visibleRecent.map((item) => {
                  const isText = item.kind === 'text';
                  const selected = isText
                    ? !!current.text && sameColor(current.text, item.value)
                    : !!current.background &&
                      sameColor(current.background, item.value);

                  return (
                    <ColorSwatchTile
                      key={`recent-${item.kind}-${item.value}`}
                      label={item.label}
                      onSelect={() =>
                        apply(
                          isText ? FontColorPlugin : FontBackgroundColorPlugin,
                          item.value,
                          item.label
                        )
                      }
                      selected={selected}
                      swatch={isText ? undefined : item.value}
                    >
                      {isText ? (
                        <span style={{ color: item.value }}>A</span>
                      ) : null}
                    </ColorSwatchTile>
                  );
                })}
              </div>
            </div>
          )}

          {installed.text && (
            <div data-slot="text-color-grid">
              <div className="mb-1.5 text-[11px] font-medium text-muted-foreground">
                Text color
              </div>
              <div className="grid grid-cols-5 gap-1.5">
                <ColorSwatchTile
                  label="Default text"
                  onSelect={() => apply(FontColorPlugin, null)}
                  selected={!current.text}
                >
                  <span className="text-foreground">A</span>
                </ColorSwatchTile>
                {TEXT_COLORS.map(({ name, value }) => (
                  <ColorSwatchTile
                    key={name}
                    label={`${name} text`}
                    onSelect={() =>
                      apply(FontColorPlugin, value, `${name} text`)
                    }
                    selected={!!current.text && sameColor(current.text, value)}
                  >
                    <span style={{ color: value }}>A</span>
                  </ColorSwatchTile>
                ))}
              </div>
            </div>
          )}

          {installed.background && (
            <div data-slot="background-color-grid">
              <div className="mb-1.5 text-[11px] font-medium text-muted-foreground">
                Background color
              </div>
              <div className="grid grid-cols-5 gap-1.5">
                <ColorSwatchTile
                  label="Default background"
                  onSelect={() => apply(FontBackgroundColorPlugin, null)}
                  selected={!current.background}
                />
                {BACKGROUND_COLORS.map(({ name, value }) => (
                  <ColorSwatchTile
                    key={name}
                    label={`${name} background`}
                    onSelect={() =>
                      apply(
                        FontBackgroundColorPlugin,
                        value,
                        `${name} background`
                      )
                    }
                    selected={
                      !!current.background &&
                      sameColor(current.background, value)
                    }
                    swatch={value}
                  />
                ))}
              </div>
            </div>
          )}
        </TooltipProvider>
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

    if (!element) return undefined;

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
          'min-h-0 scroll-pt-5 scroll-pb-6 overflow-x-hidden overflow-y-auto overscroll-contain [scrollbar-width:thin]',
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

function ColorSwatchTile({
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
    <Tooltip>
      <TooltipTrigger
        render={
          <DropdownMenuItem
            aria-current={selected ? 'true' : undefined}
            aria-label={label}
            className={cn(
              'flex size-7 cursor-pointer items-center justify-center rounded-md border p-0 text-[13px] leading-none font-semibold transition-transform hover:scale-105 focus:bg-transparent focus-visible:ring-2 focus-visible:ring-ring',
              selected
                ? 'border-foreground ring-1 ring-foreground'
                : swatch
                  ? 'border-foreground/10'
                  : 'border-border/80 bg-background'
            )}
            data-selected={selected ? '' : undefined}
            data-slot="text-color-tile"
            onSelect={onSelect}
            style={swatch ? { backgroundColor: swatch } : undefined}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent className="mb-1">{label}</TooltipContent>
    </Tooltip>
  );
}

function ColorPickerContent({
  clearColor: innerClearColor,
  color,
  colors,
  recentColors,
  updateColor,
  updateCustomColor,
}: {
  clearColor: () => void;
  colors: readonly ColorOption[];
  recentColors: readonly ColorOption[];
  updateColor: (color: string) => void;
  updateCustomColor: (color: string) => void;
  color?: string;
}) {
  const [showCustom, setShowCustom] = React.useState(false);

  return (
    <div className="flex flex-col" data-slot="font-color-picker">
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
          <CustomColorControls color={color} onCommit={updateCustomColor} />
        )}
      </ToolbarMenuGroup>
    </div>
  );
}

function CustomColorControls({
  color,
  onCommit,
}: {
  color: string | undefined;
  onCommit: (color: string) => void;
}) {
  // Holds the hue that gray and black cannot carry, until the color changes
  // somewhere else.
  const [draft, setDraft] = React.useState<{
    base: string | undefined;
    hsv: HsvColor;
  } | null>(null);
  const [text, setText] = React.useState<string | null>(null);
  const parsed = color ? parseSrgb(color) : null;
  const active = draft && draft.base === color ? draft.hsv : null;
  const hsv = active ?? (parsed ? srgbToHsv(parsed) : BLACK);
  const css = active ? formatHsv(active) : (color ?? '#000000');
  const opaque = formatHsv({ ...hsv, alpha: 1 });

  const preview = (patch: Partial<HsvColor>) => {
    setDraft({ base: color, hsv: { ...hsv, ...patch } });
  };
  const commit = (patch: Partial<HsvColor>) => {
    const next = { ...hsv, ...patch };
    const value = formatHsv(next);

    setDraft({ base: value, hsv: next });
    onCommit(value);
  };
  const commitText = () => {
    if (text !== null && parseSrgb(text)) onCommit(text);
    setText(null);
  };

  return (
    <div
      aria-label="Custom color"
      className="flex w-[216px] flex-col gap-2.5 px-2 pt-1 pb-2"
      data-slot="custom-color-controls"
      role="group"
    >
      <ColorArea hsv={hsv} onChange={preview} onCommit={commit} />

      <div className="flex flex-col gap-2">
        <ColorSlider
          aria-label="Hue"
          className="bg-[linear-gradient(to_right,#f00,#ff0,#0f0,#0ff,#00f,#f0f,#f00)] [&:dir(rtl)]:bg-[linear-gradient(to_left,#f00,#ff0,#0f0,#0ff,#00f,#f0f,#f00)]"
          max={359}
          value={Math.round(hsv.hue)}
          onChange={(hue) => preview({ hue })}
          onCommit={(hue) => commit({ hue })}
        />
        <ColorSlider
          aria-label="Opacity"
          aria-valuetext={`${Math.round(hsv.alpha * 100)}%`}
          className="[background:linear-gradient(to_right,transparent,var(--slider-color)),var(--slider-checkerboard)] [&:dir(rtl)]:[background:linear-gradient(to_left,transparent,var(--slider-color)),var(--slider-checkerboard)]"
          max={100}
          style={
            {
              '--slider-checkerboard': CHECKERBOARD_BACKGROUND,
              '--slider-color': opaque,
            } as React.CSSProperties
          }
          value={Math.round(hsv.alpha * 100)}
          onChange={(alpha) => preview({ alpha: alpha / 100 })}
          onCommit={(alpha) => commit({ alpha: alpha / 100 })}
        />
      </div>

      <div className="flex items-center gap-1.5">
        <span
          aria-hidden="true"
          className="size-7 shrink-0 rounded-md border border-border/80"
          style={{
            background: `linear-gradient(${css}, ${css}), ${CHECKERBOARD_BACKGROUND}`,
          }}
        />
        <input
          aria-invalid={text !== null && !parseSrgb(text)}
          aria-label="Hex or CSS color"
          className="h-7 min-w-0 flex-1 rounded-md border border-input bg-background px-2 font-mono text-xs text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
          dir="ltr"
          placeholder="#000000"
          spellCheck={false}
          type="text"
          value={text ?? css}
          onBlur={commitText}
          onChange={(event) => setText(event.currentTarget.value)}
          onKeyDown={(event) => {
            stopMenuKeyPropagation(event);
            if (event.key === 'Enter') commitText();
          }}
        />
        <ScreenColorButton onPick={onCommit} />
      </div>
    </div>
  );
}

function areaPoint(event: React.PointerEvent<HTMLElement>) {
  const rect = event.currentTarget.getBoundingClientRect();
  const x = clamp((event.clientX - rect.left) / rect.width);

  return {
    saturation: isRtl(event.currentTarget) ? 1 - x : x,
    value: 1 - clamp((event.clientY - rect.top) / rect.height),
  };
}

/**
 * Saturation runs along the inline axis and brightness up the block axis. The
 * gradients use `:dir()` because a Radix menu sets its own `dir`, which the
 * `rtl:` variant misses under an `rtl` page.
 */
function ColorArea({
  hsv,
  onChange,
  onCommit,
}: {
  hsv: HsvColor;
  onChange: (patch: Partial<HsvColor>) => void;
  onCommit: (patch: Partial<HsvColor>) => void;
}) {
  return (
    <div
      aria-label="Saturation and brightness"
      aria-roledescription="2D slider"
      aria-valuemax={100}
      aria-valuemin={0}
      aria-valuenow={Math.round(hsv.saturation * 100)}
      aria-valuetext={`Saturation ${Math.round(hsv.saturation * 100)}%, brightness ${Math.round(hsv.value * 100)}%`}
      className="group relative h-28 w-full cursor-crosshair touch-none rounded-md border border-border/80 bg-[linear-gradient(to_top,#000,transparent),linear-gradient(to_right,#fff,transparent)] outline-none select-none [&:dir(rtl)]:bg-[linear-gradient(to_top,#000,transparent),linear-gradient(to_left,#fff,transparent)]"
      role="slider"
      style={{ backgroundColor: `hsl(${hsv.hue} 100% 50%)` }}
      tabIndex={0}
      onKeyDown={(event) => {
        stopMenuKeyPropagation(event);

        const step = event.shiftKey ? 0.1 : 0.01;
        const inline = isRtl(event.currentTarget) ? -step : step;
        const moves: Record<string, [saturation: number, value: number]> = {
          ArrowDown: [0, -step],
          ArrowLeft: [-inline, 0],
          ArrowRight: [inline, 0],
          ArrowUp: [0, step],
        };
        const move = moves[event.key];

        if (!move) return;

        event.preventDefault();
        onCommit({
          saturation: clamp(hsv.saturation + move[0]),
          value: clamp(hsv.value + move[1]),
        });
      }}
      onPointerDown={(event) => {
        if (event.button !== 0) return;

        event.currentTarget.setPointerCapture(event.pointerId);
        onChange(areaPoint(event));
      }}
      onPointerMove={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          onChange(areaPoint(event));
        }
      }}
      onPointerUp={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          onCommit(areaPoint(event));
        }
      }}
    >
      <span
        aria-hidden="true"
        className="pointer-events-none absolute -ms-1.75 -mt-1.75 size-3.5 rounded-full border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,0.45)] group-focus-visible:ring-2 group-focus-visible:ring-ring"
        style={{
          backgroundColor: formatHsv({ ...hsv, alpha: 1 }),
          insetInlineStart: `${hsv.saturation * 100}%`,
          top: `${(1 - hsv.value) * 100}%`,
        }}
      />
    </div>
  );
}

function ColorSlider({
  className,
  onChange,
  onCommit,
  ...props
}: Omit<React.ComponentProps<'input'>, 'onChange' | 'ref' | 'type'> & {
  onChange: (value: number) => void;
  onCommit: (value: number) => void;
}) {
  const ref = React.useRef<HTMLInputElement>(null);
  const commit = React.useEffectEvent(onCommit);

  // React maps `onChange` to the native `input` event. The native `change`
  // event is the one that ends a drag, a key press or an assistive step.
  React.useEffect(() => {
    const input = ref.current;
    const onNativeChange = () => {
      if (input) commit(input.valueAsNumber);
    };

    input?.addEventListener('change', onNativeChange);

    return () => input?.removeEventListener('change', onNativeChange);
  }, []);

  return (
    <input
      ref={ref}
      className={cn(
        'h-3 w-full cursor-pointer appearance-none rounded-full border border-border/60 outline-none focus-visible:ring-2 focus-visible:ring-ring',
        '[&::-moz-range-thumb]:box-border [&::-moz-range-thumb]:size-3.5 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-2 [&::-moz-range-thumb]:border-white [&::-moz-range-thumb]:bg-white [&::-moz-range-thumb]:shadow-[0_0_0_1px_rgba(0,0,0,0.4)]',
        '[&::-webkit-slider-thumb]:size-3.5 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-white [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:shadow-[0_0_0_1px_rgba(0,0,0,0.4)]',
        className
      )}
      min={0}
      type="range"
      onChange={(event) => onChange(event.currentTarget.valueAsNumber)}
      onKeyDown={stopMenuKeyPropagation}
      {...props}
    />
  );
}

type EyeDropperConstructor = new () => {
  open: (options: { signal: AbortSignal }) => Promise<{ sRGBHex: string }>;
};

/** Chromium only. Other browsers have no screen picker, so the button hides. */
function ScreenColorButton({ onPick }: { onPick: (color: string) => void }) {
  const { EyeDropper } = window as { EyeDropper?: EyeDropperConstructor };

  if (!EyeDropper) return null;

  return (
    <button
      aria-label="Pick color from screen"
      className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md border border-input bg-background text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      type="button"
      onClick={() => {
        const controller = new AbortController();
        const cancel = () => controller.abort();

        window.addEventListener('blur', cancel, { once: true });
        new EyeDropper()
          .open({ signal: controller.signal })
          .then(
            ({ sRGBHex }) => onPick(sRGBHex),
            // The user cancelled or left the window.
            () => {}
          )
          .finally(() => window.removeEventListener('blur', cancel));
      }}
      onKeyDown={stopMenuKeyPropagation}
    >
      <PipetteIcon className="size-3.5" />
    </button>
  );
}

function ColorSwatchButton({
  isBrightColor,
  isSelected,
  isTabStop,
  name,
  updateColor,
  value,
}: {
  isBrightColor: boolean;
  isSelected: boolean;
  isTabStop: boolean;
  name: string;
  updateColor: (color: string) => void;
  value: string;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            aria-label={name}
            aria-selected={isSelected}
            className={cn(
              'my-0.5 flex size-7 cursor-pointer items-center justify-center rounded-full border border-solid border-foreground/10 p-0 shadow-none transition-transform outline-none hover:scale-110 focus-visible:scale-110 focus-visible:ring-2 focus-visible:ring-ring',
              hasAlpha(value)
                ? 'text-foreground'
                : isBrightColor
                  ? 'text-neutral-900'
                  : 'border-transparent text-white'
            )}
            data-selected={isSelected ? '' : undefined}
            data-slot="color-picker-swatch-item"
            role="option"
            style={{ backgroundColor: value }}
            tabIndex={isTabStop ? 0 : -1}
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              updateColor(value);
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
  const seenKeys = new Map<string, number>();
  const selectedIndex = color
    ? colors.findIndex(({ value }) => sameColor(color, value))
    : -1;

  return (
    <TooltipProvider>
      <div
        aria-label={label}
        className={cn(
          'grid grid-cols-5 place-items-center gap-x-1.5 py-1',
          className
        )}
        data-slot="color-picker-swatches"
        role="listbox"
        tabIndex={-1}
        onKeyDown={(event) => handleOptionKeyDown(event, SWATCH_COLUMNS)}
        {...props}
      >
        {colors.map(({ isBrightColor, name, value }, index) => {
          const baseKey = `${name}-${value}`;
          const count = seenKeys.get(baseKey) ?? 0;
          seenKeys.set(baseKey, count + 1);

          return (
            <ColorSwatchButton
              key={count === 0 ? baseKey : `${baseKey}-${count}`}
              isBrightColor={isBrightColor}
              isSelected={index === selectedIndex}
              isTabStop={index === Math.max(0, selectedIndex)}
              name={name}
              updateColor={updateColor}
              value={value}
            />
          );
        })}
        {children}
      </div>
    </TooltipProvider>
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
