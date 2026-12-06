'use client';

import { cn } from 'cn';
import {
  ArrowDownIcon,
  ArrowUpIcon,
  Check,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Copy,
  FileTextIcon,
  MapPinIcon,
  MessageSquare,
  PaletteIcon,
  PenTool,
  PencilIcon,
  Play,
  Plus,
  RotateCcw,
  SendIcon,
  StickyNote,
  Trash2Icon,
  TriangleAlert,
  Undo2,
  X,
} from 'lucide-react';
import type { BasePluginInput, Descendant, Editor } from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import { InkPlugin } from 'platejs/ink/react';
import { useEditorSelector, useOptionalEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import {
  checkSlideDensityWarnings,
  decideAllPendingDeckProposals,
} from '@/registry/components/editor/deck';
import {
  DECK_FONT_PRESETS,
  type DeckDesignRecord,
  DeckDesignPlugin,
  applyDeckDesignUpdate,
  applyDeckThemePreset,
  loadDeckGoogleFont,
  resetDeckDesign,
  resolveDeckDesignTokensFromRecord,
  shuffleDeckDesign,
} from '@/registry/components/editor/deck-design';
import {
  DEFAULT_DECK_PRESENTATION,
  DeckPresenter,
  type DeckSlideAiContext,
  DeckSlideCanvas,
  type DeckSlideClassNames,
  type DeckSlideTransition,
  type DeckStepRevealMode,
  printDeck,
  useDeckDesignRecord,
  useProjectedDeck,
} from '@/registry/components/editor/deck-presenter';
import {
  DECK_THEME_NAMES,
  DECK_THEMES,
  type DeckJsonNode,
  type DeckSlide,
  type DeckThemeName,
  type DeckThemeTokens,
  type ProjectDeckOptions,
  extractDeckNodeText,
  projectDeck,
  selectDeckSlideRootIndices,
} from '@/registry/components/editor/deck-projection';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';

export type DeckWorkbenchView = 'document' | 'slides';
export type DeckWorkbenchStageMode = 'comment' | 'edit' | 'ink';
export type DeckWorkbenchDrawer = 'agent' | 'comments' | 'design' | null;

export type DeckSlidePin = Readonly<{
  body: string;
  id: string;
  sent?: boolean;
  slideId: string;
  slideNumber: number;
  slideTitle: string;
  targetId?: string;
  xPct: number;
  yPct: number;
}>;

export type DeckSlideCommentsBatch = Readonly<{
  pins: readonly DeckSlidePin[];
  prompt: string;
  slide: DeckSlide | null;
}>;

export type DeckWorkbenchProps = DeckSlideClassNames &
  Readonly<{
    channelId?: string;
    /** Document editor view shown when `view === 'document'`. */
    children?: React.ReactNode;
    className?: string;
    defaultDrawer?: DeckWorkbenchDrawer;
    defaultView?: DeckWorkbenchView;
    editor?: Editor;
    /** Extra controls placed on the left side of the top studio bar. */
    leadingControls?: React.ReactNode;
    onApplySlideComments?: (
      batch: DeckSlideCommentsBatch
    ) => Promise<void> | void;
    onRequestSlideAi?: (
      context: DeckSlideAiContext &
        Readonly<{ prompt?: string; signal?: AbortSignal }>
    ) => Promise<void> | void;
    onViewChange?: (view: DeckWorkbenchView) => void;
    options?: ProjectDeckOptions;
    presentation?: readonly BasePluginInput[];
    presenterUrl?: string;
    projection?: 'accepted' | 'proposed';
    stepReveal?: DeckStepRevealMode;
    theme?: DeckThemeName | DeckThemeTokens;
    transition?: DeckSlideTransition;
    view?: DeckWorkbenchView;
  }>;

function stripIdsDeep(node: unknown): unknown {
  if (Array.isArray(node)) {
    return node.map(stripIdsDeep);
  }
  if (typeof node !== 'object' || node === null) return node;

  const out: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(node)) {
    if (key === 'id') continue;
    out[key] = stripIdsDeep(value);
  }

  return out;
}

function getDocumentSlideBlockRange(
  editor: Editor,
  slide: DeckSlide,
  options?: ProjectDeckOptions
): Readonly<{ end: number; start: number }> | null {
  if (slide.kind !== 'document') return null;

  const children = editor.read.value().children as unknown as DeckJsonNode[];
  const indices = selectDeckSlideRootIndices(children, 'main', slide, {
    ...options,
    includeHidden: true,
  });

  if (indices.length === 0) return null;

  const start = indices[0];
  let end = (indices.at(-1) ?? start) + 1;

  // Include immediately trailing speaker-note details/callout blocks that
  // belong to this slide so duplicate/move/delete keep notes aligned.
  while (end < children.length) {
    const next = children[end];
    const isDetails = next?.type === (options?.types?.details ?? 'details');
    const isSpeakerCallout =
      next?.type === (options?.types?.callout ?? 'callout') &&
      typeof next.variant === 'string' &&
      next.variant.toLowerCase() === 'speaker-notes';

    if (!isDetails && !isSpeakerCallout) break;
    end += 1;
  }

  return { end, start };
}

/** Insert a new blank heading + paragraph slide after `slide` in one undo step. */
export function insertDeckSlideAfter(
  editor: Editor,
  slide?: DeckSlide | null,
  options?: ProjectDeckOptions
): boolean {
  const { children } = editor.read.value();
  const range = slide
    ? getDocumentSlideBlockRange(editor, slide, options)
    : null;
  const insertAt = range ? range.end : children.length;
  const headingType = options?.types?.heading ?? 'heading';
  const blocks: Descendant[] = [
    {
      children: [{ text: 'New Slide' }],
      level: 2,
      type: headingType,
    },
    {
      children: [{ text: 'Add one clear takeaway for this slide.' }],
      type: 'paragraph',
    },
  ];

  editor.update((tx) => {
    tx.history.newBatch();
    tx.nodes.insert(blocks, { at: [insertAt] });
  });

  return true;
}

/** Duplicate a document slide's canonical blocks right after it in one undo step. */
export function duplicateDeckSlide(
  editor: Editor,
  slide: DeckSlide,
  options?: ProjectDeckOptions
): boolean {
  const range = getDocumentSlideBlockRange(editor, slide, options);

  if (!range) return false;

  const { children } = editor.read.value();
  const cloned = children
    .slice(range.start, range.end)
    .map((block) => stripIdsDeep(structuredClone(block)) as Descendant);

  if (cloned.length === 0) return false;

  editor.update((tx) => {
    tx.history.newBatch();
    tx.nodes.insert(cloned, { at: [range.end] });
  });

  return true;
}

/** Remove a document slide's canonical blocks in one undo step (keeps at least 1 slide). */
export function deleteDeckSlide(
  editor: Editor,
  slide: DeckSlide,
  totalSlides: number,
  options?: ProjectDeckOptions
): boolean {
  if (totalSlides <= 1) return false;

  const range = getDocumentSlideBlockRange(editor, slide, options);

  if (!range) return false;

  editor.update((tx) => {
    tx.history.newBatch();
    for (let idx = range.end - 1; idx >= range.start; idx--) {
      tx.nodes.remove({ at: [idx] });
    }
  });

  return true;
}

/** Reorder two document slides by moving the canonical block range in one undo step. */
export function moveDeckSlide(
  editor: Editor,
  slides: readonly DeckSlide[],
  fromIndex: number,
  toIndex: number,
  options?: ProjectDeckOptions
): boolean {
  if (
    fromIndex === toIndex ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= slides.length ||
    toIndex >= slides.length
  ) {
    return false;
  }

  const fromSlide = slides[fromIndex];
  const toSlide = slides[toIndex];

  if (
    !fromSlide ||
    !toSlide ||
    fromSlide.kind !== 'document' ||
    toSlide.kind !== 'document'
  ) {
    return false;
  }

  const fromRange = getDocumentSlideBlockRange(editor, fromSlide, options);
  const toRange = getDocumentSlideBlockRange(editor, toSlide, options);

  if (!fromRange || !toRange) return false;

  const { children } = editor.read.value();
  const moving = children
    .slice(fromRange.start, fromRange.end)
    .map((block) => structuredClone(block) as Descendant);

  if (moving.length === 0) return false;

  const movingDown = toIndex > fromIndex;
  const insertAt = movingDown
    ? toRange.end - (fromRange.end - fromRange.start)
    : toRange.start;

  editor.update((tx) => {
    tx.history.newBatch();
    for (let idx = fromRange.end - 1; idx >= fromRange.start; idx--) {
      tx.nodes.remove({ at: [idx] });
    }
    tx.nodes.insert(moving, { at: [Math.max(0, insertAt)] });
  });

  return true;
}

/** Format a batch of spatial slide comment pins into a concise agent prompt. */
export function formatDeckSlideCommentsPrompt(
  pins: readonly DeckSlidePin[]
): string {
  return [
    'Apply these pinned slide review comments:',
    ...pins.map((pin, idx) => {
      const target = pin.targetId ? ` [block ${pin.targetId}]` : '';

      return `${idx + 1}. Slide ${pin.slideNumber} ("${pin.slideTitle}")${target} at (${Math.round(pin.xPct)}%, ${Math.round(pin.yPct)}%): ${pin.body}`;
    }),
  ].join('\n');
}

const DECK_TIGHT_LINE_CHARS = 72;
const DECK_TRAILING_FILLER_RE =
  /\s+(?:a|an|and|as|at|by|for|in|of|on|or|the|to|with)$/i;

/** Shorten one slide line to a single clause under `DECK_TIGHT_LINE_CHARS`. */
function tightenSlideLine(text: string): string {
  const firstSentence = text.split(/(?<=[.!?])\s+/)[0] ?? text;

  if (firstSentence.length <= DECK_TIGHT_LINE_CHARS) return firstSentence;

  const head = firstSentence.slice(0, DECK_TIGHT_LINE_CHARS);
  const lastComma = head.lastIndexOf(',');
  let out =
    lastComma > DECK_TIGHT_LINE_CHARS / 2
      ? head.slice(0, lastComma)
      : head.replace(/\s+\S*$/, '');

  while (DECK_TRAILING_FILLER_RE.test(out)) {
    out = out.replace(DECK_TRAILING_FILLER_RE, '');
  }

  return `${out.replace(/[\s,;:]+$/, '')}.`;
}

/**
 * Local Slide Agent pass used when no AI handler is wired: shortens every
 * plain-text line on a document slide that runs past `DECK_TIGHT_LINE_CHARS`,
 * in one undo step. Returns how many lines changed.
 */
function tightenDeckSlide(
  editor: Editor,
  slide: DeckSlide,
  options?: ProjectDeckOptions
): number {
  const range = getDocumentSlideBlockRange(editor, slide, options);

  if (!range) return 0;

  const children = editor.read.value().children as unknown as DeckJsonNode[];
  const headingType = options?.types?.heading ?? 'heading';
  const edits: Array<{ index: number; text: string }> = [];

  for (let index = range.start; index < range.end; index++) {
    const block = children[index];
    const leaves = block?.children ?? [];
    const isPlainText =
      block?.type !== headingType &&
      leaves.length > 0 &&
      leaves.every(
        (leaf) =>
          typeof leaf.text === 'string' && Object.keys(leaf).length === 1
      );

    if (!isPlainText) continue;

    const text = leaves.map((leaf) => leaf.text).join('');

    if (text.length <= DECK_TIGHT_LINE_CHARS) continue;
    edits.push({ index, text: tightenSlideLine(text) });
  }

  if (edits.length === 0) return 0;

  editor.update((tx) => {
    tx.history.newBatch();
    for (const edit of edits) {
      tx.nodes.replaceChildren([{ text: edit.text }], { at: [edit.index] });
    }
  });

  return edits.length;
}

function isWideViewport(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return true;

  return window.matchMedia('(min-width: 768px)').matches;
}

function DeckRangeField({
  label,
  max,
  min,
  onChange,
  step,
  value,
}: Readonly<{
  label: string;
  max: number;
  min: number;
  onChange: (value: number) => void;
  step: number;
  value: number;
}>) {
  const fill = ((value - min) / (max - min)) * 100;

  return (
    <label className="flex flex-col gap-2">
      <span className="flex items-center justify-between">
        <span className="text-muted-foreground">{label}</span>
        <span className="font-mono text-foreground tabular-nums">
          {value}px
        </span>
      </span>
      <input
        aria-label={label}
        className="h-1.5 w-full cursor-pointer appearance-none rounded-full outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 [&::-moz-range-thumb]:size-4 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border [&::-moz-range-thumb]:border-foreground/30 [&::-moz-range-thumb]:bg-background [&::-webkit-slider-thumb]:size-4 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border [&::-webkit-slider-thumb]:border-foreground/30 [&::-webkit-slider-thumb]:bg-background [&::-webkit-slider-thumb]:shadow-sm"
        max={max}
        min={min}
        onChange={(event) => onChange(Number(event.target.value))}
        step={step}
        style={{
          background: `linear-gradient(to right, var(--foreground) ${fill}%, var(--border) ${fill}%)`,
        }}
        type="range"
        value={value}
      />
    </label>
  );
}

function DeckFontSelect({
  label,
  onChange,
  value,
}: Readonly<{
  label: string;
  onChange: (value: string) => void;
  value: string;
}>) {
  const id = React.useId();
  const selected =
    DECK_FONT_PRESETS.find((preset) => preset.value === value)?.value ?? '';

  return (
    <div className="flex flex-col gap-1">
      <label className="text-muted-foreground" htmlFor={id}>
        {label}
      </label>
      <Select
        onValueChange={(next) => {
          loadDeckGoogleFont(next);
          onChange(next);
        }}
        value={selected}
      >
        <SelectTrigger
          aria-label={label}
          className="w-full text-xs shadow-none"
          id={id}
          size="sm"
        >
          <SelectValue placeholder="Theme default" />
        </SelectTrigger>
        <SelectContent>
          {DECK_FONT_PRESETS.map((preset) => (
            <SelectItem
              className="text-xs"
              key={preset.label}
              value={preset.value}
            >
              {preset.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function DeckDesignPanel({
  design,
  onClose,
  onPreset,
  onReset,
  onShuffle,
  onUpdate,
  tokens,
}: Readonly<{
  design: DeckDesignRecord;
  onClose: () => void;
  onPreset: (theme: DeckThemeName) => void;
  onReset: () => void;
  onShuffle: () => void;
  onUpdate: (patch: DeckDesignRecord) => void;
  tokens: DeckThemeTokens;
}>) {
  const hasColorOverrides = Boolean(design.bg || design.text || design.accent);

  return (
    <div
      className="flex h-full flex-col gap-4 overflow-y-auto overscroll-contain p-3.5 text-xs"
      data-slot="deck-design-panel"
    >
      <div className="flex items-center justify-between border-b pb-2.5">
        <div className="flex items-center gap-1.5 font-semibold">
          <PaletteIcon className="size-3.5" />
          <span>Design</span>
        </div>
        <div className="flex items-center gap-1">
          <Button
            aria-label="Shuffle deck theme"
            className="extend-touch-target h-7 gap-1 px-2 text-xs"
            data-slot="deck-design-shuffle"
            onClick={onShuffle}
            size="sm"
            type="button"
            variant="outline"
          >
            <PlateAiIcon className="size-3.5" />
            Shuffle
          </Button>
          <Button
            aria-label="Close design panel"
            className="extend-touch-target"
            onClick={onClose}
            size="icon-sm"
            type="button"
            variant="ghost"
          >
            <X className="size-3.5" />
          </Button>
        </div>
      </div>

      <div className="space-y-1.5">
        <span className="font-medium text-muted-foreground">Theme</span>
        <div className="grid grid-cols-2 gap-1.5">
          {DECK_THEME_NAMES.map((name) => {
            const preset = DECK_THEMES[name];
            const selected =
              (design.theme ?? 'minimal') === name && !hasColorOverrides;

            return (
              <button
                aria-pressed={selected}
                className={cn(
                  'flex items-center justify-between gap-2 rounded-md border px-2.5 py-2 text-left font-medium capitalize transition-colors',
                  selected
                    ? 'border-foreground bg-muted text-foreground'
                    : 'border-border text-foreground/80 hover:border-foreground/40 hover:text-foreground'
                )}
                data-state={selected ? 'on' : 'off'}
                key={name}
                onClick={() => onPreset(name)}
                type="button"
              >
                {name}
                <span aria-hidden className="flex -space-x-1">
                  {[preset.background, preset.foreground, preset.accent].map(
                    (color) => (
                      <span
                        className="size-3 rounded-full ring-1 ring-foreground/20"
                        key={color}
                        style={{ backgroundColor: color }}
                      />
                    )
                  )}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="space-y-1.5">
        <span className="font-medium text-muted-foreground">Colors</span>
        {(
          [
            ['Background', 'bg', tokens.background],
            ['Text', 'text', tokens.foreground],
            ['Accent', 'accent', tokens.accent],
          ] as const
        ).map(([label, key, value]) => (
          <label
            className="flex items-center justify-between gap-2 rounded-md border px-2.5 py-1.5"
            key={key}
          >
            <span className="text-foreground">{label}</span>
            <span className="flex items-center gap-2">
              <span className="font-mono text-muted-foreground uppercase">
                {value}
              </span>
              <input
                aria-label={`${label} color`}
                className="size-6 cursor-pointer appearance-none overflow-hidden rounded-full border bg-transparent p-0 [&::-moz-color-swatch]:rounded-full [&::-moz-color-swatch]:border-0 [&::-webkit-color-swatch]:rounded-full [&::-webkit-color-swatch]:border-0 [&::-webkit-color-swatch-wrapper]:p-0"
                onChange={(event) => onUpdate({ [key]: event.target.value })}
                type="color"
                value={value}
              />
            </span>
          </label>
        ))}
      </div>

      <div className="space-y-3">
        <span className="font-medium text-muted-foreground">Typography</span>
        <DeckFontSelect
          label="Display font"
          onChange={(displayFont) => onUpdate({ displayFont })}
          value={tokens.headingFontFamily}
        />
        <DeckFontSelect
          label="Body font"
          onChange={(bodyFont) => onUpdate({ bodyFont })}
          value={tokens.fontFamily}
        />
        <DeckRangeField
          label="Hero size"
          max={96}
          min={36}
          onChange={(heroSizePx) => onUpdate({ heroSizePx })}
          step={2}
          value={tokens.heroSizePx ?? 56}
        />
        <DeckRangeField
          label="Body size"
          max={36}
          min={16}
          onChange={(bodySizePx) => onUpdate({ bodySizePx })}
          step={1}
          value={tokens.bodySizePx ?? 24}
        />
        <DeckRangeField
          label="Corner radius"
          max={28}
          min={0}
          onChange={(radiusPx) => onUpdate({ radiusPx })}
          step={2}
          value={tokens.radiusPx ?? 14}
        />
      </div>

      <div className="mt-auto border-t pt-3">
        <Button
          className="w-full gap-1.5 text-xs"
          onClick={onReset}
          size="sm"
          type="button"
          variant="outline"
        >
          <RotateCcw className="size-3.5" />
          Reset to Minimal
        </Button>
      </div>
    </div>
  );
}

function DeckSlidePinOverlay({
  active,
  activePinId,
  onBodyChange,
  onCloseDraft,
  onPlace,
  onRemove,
  onSelectPin,
  pins,
}: Readonly<{
  active: boolean;
  activePinId: string | null;
  onBodyChange: (id: string, body: string) => void;
  onCloseDraft: () => void;
  onPlace: (
    pin: Readonly<{ targetId?: string; xPct: number; yPct: number }>
  ) => void;
  onRemove: (id: string) => void;
  onSelectPin: (id: string | null) => void;
  pins: readonly DeckSlidePin[];
}>) {
  const overlayRef = React.useRef<HTMLDivElement>(null);
  const hasOpenPin = activePinId !== null;
  const onKeyDown = React.useEffectEvent((event: KeyboardEvent) => {
    if (event.key === 'Escape') onCloseDraft();
  });
  const onPointerDown = React.useEffectEvent((event: PointerEvent) => {
    const target = event.target as Node | null;

    if (target && overlayRef.current?.contains(target)) return;
    onCloseDraft();
  });

  React.useEffect(() => {
    if (!hasOpenPin) return undefined;

    const handleKeyDown = (event: KeyboardEvent) => onKeyDown(event);
    const handlePointerDown = (event: PointerEvent) => onPointerDown(event);

    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('pointerdown', handlePointerDown);

    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('pointerdown', handlePointerDown);
    };
  }, [hasOpenPin]);

  return (
    <div
      className={cn(
        'absolute inset-0 z-20',
        active ? 'pointer-events-auto' : 'pointer-events-none'
      )}
      data-slot="deck-pin-overlay"
      data-state={active ? 'active' : 'idle'}
      ref={overlayRef}
    >
      {active && (
        <button
          aria-label="Click anywhere on slide to drop a review pin"
          className="absolute inset-0 cursor-crosshair border-0 bg-transparent"
          data-slot="deck-pin-capture"
          onClick={(event) => {
            // A click outside the open pin note closes it before placing more.
            if (activePinId) {
              onCloseDraft();
              return;
            }

            const rect = event.currentTarget.getBoundingClientRect();
            const hasBox = rect.width > 0 && rect.height > 0;
            const xPct = hasBox
              ? Math.max(
                  4,
                  Math.min(96, ((event.clientX - rect.left) / rect.width) * 100)
                )
              : 50;
            const yPct = hasBox
              ? Math.max(
                  4,
                  Math.min(96, ((event.clientY - rect.top) / rect.height) * 100)
                )
              : 50;
            const parent = event.currentTarget.parentElement?.parentElement;
            let targetId: string | undefined;

            if (parent) {
              const candidates = [
                ...parent.querySelectorAll<HTMLElement>(
                  '[data-block-id], [data-inspect-id], [data-artifact-node]'
                ),
              ];

              for (const el of candidates) {
                const box = el.getBoundingClientRect();

                if (
                  event.clientX >= box.left &&
                  event.clientX <= box.right &&
                  event.clientY >= box.top &&
                  event.clientY <= box.bottom
                ) {
                  targetId =
                    el.dataset.blockId ??
                    el.dataset.inspectId ??
                    el.dataset.artifactNode;
                  break;
                }
              }
            }

            onPlace({ targetId, xPct, yPct });
          }}
          type="button"
        />
      )}

      {pins.map((pin, idx) => {
        const isSelected = pin.id === activePinId;

        return (
          <div
            className="pointer-events-auto absolute z-30 -translate-x-1/2 -translate-y-1/2"
            data-slot="deck-slide-pin"
            data-state={isSelected ? 'open' : 'closed'}
            key={pin.id}
            style={{ left: `${pin.xPct}%`, top: `${pin.yPct}%` }}
          >
            <button
              aria-expanded={isSelected}
              aria-label={`Slide comment pin ${idx + 1}`}
              className={cn(
                'extend-touch-target flex size-6 items-center justify-center rounded-full border-2 border-white font-mono text-xs font-semibold text-white shadow-md transition-transform hover:scale-110',
                pin.sent ? 'bg-emerald-700' : 'bg-rose-600',
                isSelected && 'scale-110 ring-2 ring-rose-500/40'
              )}
              onClick={() => onSelectPin(isSelected ? null : pin.id)}
              type="button"
            >
              {idx + 1}
            </button>

            {isSelected && (
              <div
                className={cn(
                  'absolute z-40 w-60 rounded-lg border bg-popover p-2.5 text-xs text-popover-foreground shadow-xl',
                  pin.yPct > 62 ? 'bottom-8' : 'top-8',
                  pin.xPct < 24
                    ? 'left-0'
                    : pin.xPct > 76
                      ? 'right-0'
                      : 'left-1/2 -translate-x-1/2'
                )}
                data-slot="deck-pin-popover"
              >
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <span className="truncate font-medium">
                    Pin #{idx + 1}
                    {pin.targetId ? ` · ${pin.targetId}` : ''}
                  </span>
                  <div className="flex items-center gap-0.5">
                    <button
                      aria-label="Delete pin"
                      className="extend-touch-target rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-destructive"
                      onClick={() => onRemove(pin.id)}
                      type="button"
                    >
                      <Trash2Icon className="size-3" />
                    </button>
                    <button
                      aria-label="Close pin note"
                      className="extend-touch-target rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                      onClick={onCloseDraft}
                      type="button"
                    >
                      <X className="size-3" />
                    </button>
                  </div>
                </div>
                <Textarea
                  aria-label="Pin review note"
                  autoFocus
                  className="min-h-14 resize-none px-2 py-1.5 text-base shadow-none md:text-xs"
                  onChange={(event) => onBodyChange(pin.id, event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.shiftKey) {
                      event.preventDefault();
                      onCloseDraft();
                    }
                  }}
                  placeholder="Describe the change for this spot..."
                  value={pin.body}
                />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

function DeckActiveThumbnailTitle({
  editor,
  slide,
}: Readonly<{ editor: Editor; slide: DeckSlide }>) {
  const firstIndex = slide.source.blockIndices?.[0];
  const liveTitle = useEditorSelector(
    editor,
    (current) => {
      if (slide.kind !== 'document' || firstIndex === undefined) {
        return slide.title;
      }

      const block = current.read.children()[firstIndex] as
        | DeckJsonNode
        | undefined;

      if (!block) return slide.title;

      const blockType = typeof block.type === 'string' ? block.type : '';

      if (blockType === 'heading' || /^h[1-6]$/i.test(blockType)) {
        const cleaned = extractDeckNodeText(block)
          .trim()
          .replace(/^\[(?:draft|hidden)\](?:\s+|$)/i, '')
          .replace(
            /\s*\[(?:\d{1,3}m(?:\s*\d{1,2}s)?|\d{1,4}s|\d{1,2}:\d{2})\]\s*$/i,
            ''
          )
          .trim();

        return cleaned || slide.title;
      }

      return slide.title;
    },
    { dependsOn: 'document' }
  );

  return <span className="block truncate font-medium">{liveTitle}</span>;
}

const DeckThumbnailItem = React.memo(
  ({
    editor,
    index,
    isActive,
    onDelete,
    onDuplicate,
    onMove,
    onSelect,
    options,
    pinCount,
    presentation,
    slide,
    slideClassNames,
    theme,
    totalSlides,
  }: Readonly<{
    editor: Editor;
    index: number;
    isActive: boolean;
    onDelete: (slide: DeckSlide, total: number) => void;
    onDuplicate: (slide: DeckSlide) => void;
    onMove: (fromIndex: number, toIndex: number) => void;
    onSelect: (slideId: string) => void;
    options?: ProjectDeckOptions;
    pinCount: number;
    presentation: readonly BasePluginInput[];
    slide: DeckSlide;
    slideClassNames: DeckSlideClassNames;
    theme: DeckThemeTokens;
    totalSlides: number;
  }>) => (
    <div
      className={cn(
        'group relative w-28 shrink-0 rounded-lg border bg-background p-1.5 transition-colors md:w-auto',
        isActive
          ? 'border-primary ring-2 ring-primary/20'
          : 'border-border hover:border-foreground/30'
      )}
      data-active={isActive ? 'true' : 'false'}
      data-slot="deck-thumbnail-item"
    >
      <button
        aria-current={isActive ? 'true' : undefined}
        className="block w-full text-left"
        onClick={() => onSelect(slide.id)}
        type="button"
      >
        <div className="aspect-video w-full overflow-hidden rounded border bg-muted/40">
          <DeckSlideCanvas
            editor={editor}
            liveThumbnail={isActive}
            mode="static"
            options={options}
            presentation={presentation}
            slide={slide}
            theme={theme}
            {...slideClassNames}
          />
        </div>
        <div className="mt-1.5 flex items-center justify-between gap-1 overflow-hidden text-xs">
          <span className="min-w-0 flex-1 overflow-hidden">
            {isActive && slide.kind === 'document' ? (
              <DeckActiveThumbnailTitle editor={editor} slide={slide} />
            ) : (
              <span className="block truncate font-medium">{slide.title}</span>
            )}
          </span>
          <span className="shrink-0 font-mono text-muted-foreground tabular-nums">
            {slide.slideNumber}
          </span>
        </div>
      </button>

      {pinCount > 0 && (
        <span className="absolute top-2.5 right-2.5 flex size-5 items-center justify-center rounded-full bg-rose-600 font-mono text-xs font-semibold text-white">
          {pinCount}
        </span>
      )}

      {slide.kind === 'document' && (
        <div
          className={cn(
            'mt-1 flex items-center justify-end gap-0.5 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 [@media(pointer:coarse)]:opacity-100',
            isActive ? 'opacity-100' : 'opacity-0'
          )}
        >
          <button
            aria-label={`Move slide ${slide.slideNumber} up`}
            className="extend-touch-target rounded p-0.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40"
            disabled={index === 0}
            onClick={() => onMove(index, index - 1)}
            type="button"
          >
            <ArrowUpIcon className="size-3" />
          </button>
          <button
            aria-label={`Move slide ${slide.slideNumber} down`}
            className="extend-touch-target rounded p-0.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40"
            disabled={index >= totalSlides - 1}
            onClick={() => onMove(index, index + 1)}
            type="button"
          >
            <ArrowDownIcon className="size-3" />
          </button>
          <button
            aria-label={`Duplicate slide ${slide.slideNumber}`}
            className="extend-touch-target rounded p-0.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            onClick={() => onDuplicate(slide)}
            type="button"
          >
            <Copy className="size-3" />
          </button>
          <button
            aria-label={`Delete slide ${slide.slideNumber}`}
            className="extend-touch-target rounded p-0.5 text-muted-foreground transition-colors hover:bg-muted hover:text-destructive disabled:opacity-40"
            disabled={totalSlides <= 1}
            onClick={() => onDelete(slide, totalSlides)}
            type="button"
          >
            <Trash2Icon className="size-3" />
          </button>
        </div>
      )}
    </div>
  )
);

DeckThumbnailItem.displayName = 'DeckThumbnailItem';

function DeckSlideCountBadge({
  editor,
  options,
}: Readonly<{ editor: Editor; options?: ProjectDeckOptions }>) {
  const slideCount = useEditorSelector(
    editor,
    (current) =>
      projectDeck(
        current.read.value() as unknown as Parameters<typeof projectDeck>[0],
        options
      ).slides.length,
    { dependsOn: 'structure' }
  );

  return <span className="font-mono tabular-nums">{slideCount}</span>;
}

/**
 * Slide Studio authoring workbench for Plate Deck. Pairs a live 16:9 thumbnail
 * rail, bidirectional live slide stage, persisted CRDT `DeckDesignPanel`,
 * spatial comment pins (`C`), Ink annotation toggle (`I`), slide Agent panel
 * (`A`), and `Document | Slides` mode switcher over one canonical Plate doc.
 */
export function DeckWorkbench(props: DeckWorkbenchProps) {
  const contextEditor = useOptionalEditor();
  const editor = props.editor ?? contextEditor;

  if (!editor) return null;

  return <DeckWorkbenchInner {...props} editor={editor} />;
}

type DeckStageStatus = Readonly<{
  message: string;
  tone: 'busy' | 'error' | 'info';
}>;

const DECK_TOGGLE_CLASS =
  'extend-touch-target inline-flex items-center gap-1 rounded-sm px-2 py-1 font-medium transition-colors';
const DECK_TOGGLE_ON_CLASS = 'bg-background text-foreground shadow-xs';
const DECK_TOGGLE_OFF_CLASS = 'text-foreground/70 hover:text-foreground';

function readSlideLines(slide: DeckSlide): string[] {
  if (slide.kind !== 'document') return [];

  return slide.document.children
    .map((node) =>
      (node.children ?? [])
        .map((child) => (typeof child.text === 'string' ? child.text : ''))
        .join('')
        .trim()
    )
    .filter((line) => line.length > 0 && line !== slide.title);
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message
    ? error.message
    : 'Unknown error';
}

function DeckWorkbenchInner({
  channelId,
  children,
  className,
  contentClassName,
  defaultDrawer = null,
  defaultView = 'slides',
  editor,
  leadingControls,
  onApplySlideComments,
  onRequestSlideAi,
  onViewChange,
  options,
  presentation = DEFAULT_DECK_PRESENTATION,
  presenterUrl,
  projection = 'accepted',
  slideClassName,
  staticClassName,
  stepReveal = 'none',
  theme,
  transition = 'fade',
  view: viewProp,
}: Omit<DeckWorkbenchProps, 'editor'> & Readonly<{ editor: Editor }>) {
  const [viewState, setViewState] =
    React.useState<DeckWorkbenchView>(defaultView);
  const view = viewProp ?? viewState;
  const setView = React.useCallback(
    (next: DeckWorkbenchView) => {
      setViewState(next);
      onViewChange?.(next);
    },
    [onViewChange]
  );

  const [stageMode, setStageMode] =
    React.useState<DeckWorkbenchStageMode>('edit');
  const [drawer, setDrawer] =
    React.useState<DeckWorkbenchDrawer>(defaultDrawer);
  const [selectedSlideId, setSelectedSlideId] = React.useState<string | null>(
    null
  );
  const [presentState, setPresentState] = React.useState<{
    open: boolean;
    showNotes: boolean;
  }>({ open: false, showNotes: false });
  const [localDesign, setLocalDesign] = React.useState<DeckDesignRecord>({});
  const [pins, setPins] = React.useState<readonly DeckSlidePin[]>([]);
  const [activePinId, setActivePinId] = React.useState<string | null>(null);
  const [overflowPx, setOverflowPx] = React.useState(0);
  const [agentPrompt, setAgentPrompt] = React.useState('');
  const [status, setStatus] = React.useState<DeckStageStatus | null>(null);
  const agentAbortRef = React.useRef<AbortController | null>(null);
  const agentBusy = status?.tone === 'busy';

  React.useEffect(() => () => agentAbortRef.current?.abort(), []);

  const hasInkPlugin = editor.plugin(InkPlugin).installed;
  const hasDesignPlugin = editor.plugin(DeckDesignPlugin).installed;
  const storedDesign = useDeckDesignRecord(editor);
  const effectiveDesign = React.useMemo<DeckDesignRecord>(
    () => ({ ...localDesign, ...storedDesign }),
    [localDesign, storedDesign]
  );
  const resolvedTokens = React.useMemo(
    () =>
      resolveDeckDesignTokensFromRecord(
        storedDesign,
        theme ?? 'minimal',
        effectiveDesign
      ),
    [effectiveDesign, storedDesign, theme]
  );

  React.useEffect(() => {
    loadDeckGoogleFont(resolvedTokens.headingFontFamily);
    loadDeckGoogleFont(resolvedTokens.fontFamily);
  }, [resolvedTokens.fontFamily, resolvedTokens.headingFontFamily]);

  const unsentPins = React.useMemo(
    () => pins.filter((pin) => !pin.sent && pin.body.trim().length > 0),
    [pins]
  );

  const handleDesignUpdate = React.useCallback(
    (patch: DeckDesignRecord) => {
      if (!applyDeckDesignUpdate(editor, patch)) {
        setLocalDesign((prev) => ({ ...prev, ...patch }));
      }
    },
    [editor]
  );

  const handleDesignPreset = React.useCallback(
    (name: DeckThemeName) => {
      const next = applyDeckThemePreset(editor, name);

      setLocalDesign(hasDesignPlugin ? {} : next);
    },
    [editor, hasDesignPlugin]
  );

  const handleDesignReset = React.useCallback(() => {
    resetDeckDesign(editor);
    setLocalDesign({});
  }, [editor]);

  const handleDesignShuffle = React.useCallback(() => {
    const next = shuffleDeckDesign(editor, effectiveDesign);

    setLocalDesign(hasDesignPlugin ? {} : next);
  }, [editor, effectiveDesign, hasDesignPlugin]);

  const setInkToolActive = React.useCallback(
    (enabled: boolean) => {
      if (!hasInkPlugin) return;
      const ink = editor.plugin(InkPlugin).api;

      if (enabled) {
        ink.setHidden(false);
        ink.setTool({
          brush: { color: '#ef4444', opacity: 1, size: 3 },
          type: 'draw',
        });
      } else {
        ink.setTool(null);
      }
    },
    [editor, hasInkPlugin]
  );

  const switchStageMode = React.useCallback(
    (next: DeckWorkbenchStageMode) => {
      if (next === 'comment' && stageMode === 'comment') {
        setDrawer((prev) => (prev === 'comments' ? null : 'comments'));
        return;
      }

      setStageMode(next);
      setInkToolActive(next === 'ink');
      // On narrow screens the drawer covers the stage, so pins come first.
      if (next === 'comment' && isWideViewport()) setDrawer('comments');
    },
    [setInkToolActive, stageMode]
  );

  const closePinDraft = React.useCallback(() => setActivePinId(null), []);

  /** Abort any in-flight agent run and start a new one. */
  const beginAgentRun = React.useCallback((message: string) => {
    agentAbortRef.current?.abort();
    const controller = new AbortController();

    agentAbortRef.current = controller;
    setStatus({ message, tone: 'busy' });

    return controller;
  }, []);

  const runLocalSlideAgent = React.useCallback(
    (slide: DeckSlide, slideNumber: number, promptText: string) => {
      if (slide.kind !== 'document') {
        return `Slide ${slideNumber} is a whiteboard frame. Edit its stickies directly on the stage.`;
      }
      if (/kpi|metric|chart/i.test(promptText)) {
        return 'KPI conversion needs a connected AI model. Try "Tighten to 3 short bullets" or "Add speaker notes".';
      }
      if (/note/i.test(promptText)) {
        if (slide.notesText.trim()) {
          return `Slide ${slideNumber} already has speaker notes. Edit them in Document view.`;
        }

        const range = getDocumentSlideBlockRange(editor, slide, options);

        if (!range) return `Slide ${slideNumber} has no editable blocks.`;

        editor.update((tx) => {
          tx.history.newBatch();
          tx.nodes.insert(
            [
              {
                children: [
                  {
                    children: [{ text: 'Speaker notes' }],
                    type: 'summary',
                  },
                  {
                    children: [
                      {
                        text: `Walk through "${slide.title}" in 60 seconds and pause for questions.`,
                      },
                    ],
                    type: 'paragraph',
                  },
                ],
                type: 'details',
              },
            ],
            { at: [range.end] }
          );
        });

        return `Added speaker notes to slide ${slideNumber}. Press Cmd+Z to undo.`;
      }

      const changed = tightenDeckSlide(editor, slide, options);

      if (changed === 0) {
        return `Slide ${slideNumber} is already tight: every line is under ${DECK_TIGHT_LINE_CHARS} characters.`;
      }

      return `Tightened ${changed} line${changed === 1 ? '' : 's'} on slide ${slideNumber}. Press Cmd+Z to undo.`;
    },
    [editor, options]
  );

  const handlePrint = React.useCallback(async () => {
    try {
      const printed = await printDeck(editor, {
        ...options,
        presentation,
        projection,
        theme: resolvedTokens,
      });

      if (!printed) {
        setStatus({
          message: 'Nothing to print yet. Add a slide first.',
          tone: 'error',
        });
      }
    } catch (error) {
      setStatus({
        message: `Couldn't open the print dialog: ${errorMessage(error)}`,
        tone: 'error',
      });
    }
  }, [editor, options, presentation, projection, resolvedTokens]);

  const slideClassNames = React.useMemo<DeckSlideClassNames>(
    () => ({
      contentClassName,
      slideClassName,
      staticClassName,
    }),
    [contentClassName, slideClassName, staticClassName]
  );
  const hasAiHandler = Boolean(onRequestSlideAi);
  return (
    <div
      className={cn(
        'flex h-full min-h-0 flex-col overflow-hidden rounded-lg border bg-background text-foreground',
        className
      )}
      data-slot="deck-workbench"
      data-view={view}
    >
      <div
        className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5 border-b bg-background px-3 py-1.5 md:flex-nowrap"
        data-slot="deck-workbench-header"
      >
        <div className="flex min-w-0 items-center gap-2">
          {leadingControls}
          {children && (
            <div
              className="inline-flex shrink-0 rounded-md border bg-muted/50 p-0.5 text-xs"
              data-slot="deck-view-switcher"
              role="tablist"
            >
              <button
                aria-selected={view === 'document'}
                className={cn(
                  DECK_TOGGLE_CLASS,
                  'px-2.5',
                  view === 'document'
                    ? DECK_TOGGLE_ON_CLASS
                    : DECK_TOGGLE_OFF_CLASS
                )}
                data-state={view === 'document' ? 'active' : 'inactive'}
                onClick={() => setView('document')}
                role="tab"
                type="button"
              >
                <FileTextIcon className="size-3.5" />
                Document
              </button>
              <button
                aria-selected={view === 'slides'}
                className={cn(
                  DECK_TOGGLE_CLASS,
                  'px-2.5',
                  view === 'slides'
                    ? DECK_TOGGLE_ON_CLASS
                    : DECK_TOGGLE_OFF_CLASS
                )}
                data-state={view === 'slides' ? 'active' : 'inactive'}
                onClick={() => setView('slides')}
                role="tab"
                type="button"
              >
                <Columns2 className="size-3.5" />
                Slides
                <DeckSlideCountBadge editor={editor} options={options} />
              </button>
            </div>
          )}

          {view === 'slides' && (
            <div className="inline-flex shrink-0 rounded-md border bg-muted/50 p-0.5 text-xs">
              <button
                aria-pressed={stageMode === 'edit'}
                className={cn(
                  DECK_TOGGLE_CLASS,
                  stageMode === 'edit'
                    ? DECK_TOGGLE_ON_CLASS
                    : DECK_TOGGLE_OFF_CLASS
                )}
                data-slot="deck-mode-edit"
                data-state={stageMode === 'edit' ? 'on' : 'off'}
                onClick={() => switchStageMode('edit')}
                type="button"
              >
                <PencilIcon className="size-3.5" />
                <span className="max-sm:sr-only">Edit</span>
              </button>
              <button
                aria-pressed={stageMode === 'comment'}
                className={cn(
                  DECK_TOGGLE_CLASS,
                  stageMode === 'comment'
                    ? DECK_TOGGLE_ON_CLASS
                    : DECK_TOGGLE_OFF_CLASS
                )}
                data-slot="deck-mode-comment"
                data-state={stageMode === 'comment' ? 'on' : 'off'}
                onClick={() => switchStageMode('comment')}
                type="button"
              >
                <MessageSquare className="size-3.5" />
                <span className="max-sm:sr-only">Comment</span>
                {unsentPins.length > 0 && (
                  <span className="rounded-full bg-rose-600 px-1.5 font-mono text-xs text-white tabular-nums">
                    {unsentPins.length}
                  </span>
                )}
              </button>
              {hasInkPlugin && (
                <button
                  aria-pressed={stageMode === 'ink'}
                  className={cn(
                    DECK_TOGGLE_CLASS,
                    stageMode === 'ink'
                      ? DECK_TOGGLE_ON_CLASS
                      : DECK_TOGGLE_OFF_CLASS
                  )}
                  data-slot="deck-mode-ink"
                  data-state={stageMode === 'ink' ? 'on' : 'off'}
                  onClick={() => switchStageMode('ink')}
                  type="button"
                >
                  <PenTool className="size-3.5" />
                  <span className="max-sm:sr-only">Ink</span>
                </button>
              )}
            </div>
          )}
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-1">
          {view === 'slides' && (
            <>
              <Button
                aria-pressed={drawer === 'design'}
                className="extend-touch-target h-7 gap-1 px-2 text-xs"
                data-slot="deck-drawer-design-trigger"
                data-state={drawer === 'design' ? 'on' : 'off'}
                onClick={() =>
                  setDrawer((prev) => (prev === 'design' ? null : 'design'))
                }
                size="sm"
                type="button"
                variant={drawer === 'design' ? 'secondary' : 'ghost'}
              >
                <PaletteIcon className="size-3.5" />
                Design
              </Button>
              <Button
                aria-pressed={drawer === 'agent'}
                className="extend-touch-target h-7 gap-1 px-2 text-xs"
                data-slot="deck-drawer-agent-trigger"
                data-state={drawer === 'agent' ? 'on' : 'off'}
                onClick={() =>
                  setDrawer((prev) => (prev === 'agent' ? null : 'agent'))
                }
                size="sm"
                type="button"
                variant={drawer === 'agent' ? 'secondary' : 'ghost'}
              >
                <PlateAiIcon className="size-3.5" />
                Agent
              </Button>
            </>
          )}
          <Button
            className="extend-touch-target h-7 gap-1 px-2 text-xs"
            data-slot="deck-presenter-console-trigger"
            onClick={() => setPresentState({ open: true, showNotes: true })}
            size="sm"
            title="Present with speaker notes and timer"
            type="button"
            variant="ghost"
          >
            <StickyNote className="size-3.5" />
            Notes
          </Button>
          <Button
            className="extend-touch-target h-7 gap-1 px-2.5 text-xs"
            data-slot="deck-workbench-present"
            onClick={() => setPresentState({ open: true, showNotes: false })}
            size="sm"
            type="button"
          >
            <Play className="size-3.5" />
            Present
          </Button>
        </div>
      </div>

      {view === 'document' && children ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {children}
        </div>
      ) : (
        <DeckSlidesWorkspace
          activePinId={activePinId}
          agentAbortRef={agentAbortRef}
          agentBusy={agentBusy}
          agentPrompt={agentPrompt}
          beginAgentRun={beginAgentRun}
          closePinDraft={closePinDraft}
          drawer={drawer}
          editor={editor}
          effectiveDesign={effectiveDesign}
          hasAiHandler={hasAiHandler}
          onApplySlideComments={onApplySlideComments}
          onDesignPreset={handleDesignPreset}
          onDesignReset={handleDesignReset}
          onDesignShuffle={handleDesignShuffle}
          onDesignUpdate={handleDesignUpdate}
          onPrint={handlePrint}
          onRequestSlideAi={onRequestSlideAi}
          options={options}
          overflowPx={overflowPx}
          pins={pins}
          presentation={presentation}
          projection={projection}
          resolvedTokens={resolvedTokens}
          runLocalSlideAgent={runLocalSlideAgent}
          selectedSlideId={selectedSlideId}
          setActivePinId={setActivePinId}
          setAgentPrompt={setAgentPrompt}
          setDrawer={setDrawer}
          setOverflowPx={setOverflowPx}
          setPins={setPins}
          setSelectedSlideId={setSelectedSlideId}
          setStatus={setStatus}
          slideClassName={slideClassName}
          slideClassNames={slideClassNames}
          stageMode={stageMode}
          status={status}
          unsentPins={unsentPins}
        />
      )}

      <DeckPresenter
        channelId={channelId}
        defaultShowNotes={presentState.showNotes}
        editor={editor}
        initialSlideId={selectedSlideId ?? undefined}
        onOpenChange={(nextOpen) =>
          setPresentState((prev) => ({ ...prev, open: nextOpen }))
        }
        onRequestSlideAi={onRequestSlideAi}
        open={presentState.open}
        options={options}
        presentation={presentation}
        presenterUrl={presenterUrl}
        projection={projection}
        stepReveal={stepReveal}
        theme={resolvedTokens}
        transition={transition}
        {...slideClassNames}
      />
    </div>
  );
}

function DeckSlidesWorkspace({
  activePinId,
  agentAbortRef,
  agentBusy,
  agentPrompt,
  beginAgentRun,
  closePinDraft,
  drawer,
  editor,
  effectiveDesign,
  hasAiHandler,
  onApplySlideComments,
  onDesignPreset,
  onDesignReset,
  onDesignShuffle,
  onDesignUpdate,
  onPrint,
  onRequestSlideAi,
  options,
  overflowPx,
  pins,
  presentation,
  projection,
  resolvedTokens,
  runLocalSlideAgent,
  selectedSlideId,
  setActivePinId,
  setAgentPrompt,
  setDrawer,
  setOverflowPx,
  setPins,
  setSelectedSlideId,
  setStatus,
  slideClassName,
  slideClassNames,
  stageMode,
  status,
  unsentPins,
}: Readonly<{
  activePinId: string | null;
  agentAbortRef: React.RefObject<AbortController | null>;
  agentBusy: boolean;
  agentPrompt: string;
  beginAgentRun: (message: string) => AbortController;
  closePinDraft: () => void;
  drawer: DeckWorkbenchDrawer;
  editor: Editor;
  effectiveDesign: DeckDesignRecord;
  hasAiHandler: boolean;
  onApplySlideComments?: DeckWorkbenchProps['onApplySlideComments'];
  onDesignPreset: (name: DeckThemeName) => void;
  onDesignReset: () => void;
  onDesignShuffle: () => void;
  onDesignUpdate: (patch: DeckDesignRecord) => void;
  onPrint: () => Promise<void>;
  onRequestSlideAi?: DeckWorkbenchProps['onRequestSlideAi'];
  options?: ProjectDeckOptions;
  overflowPx: number;
  pins: readonly DeckSlidePin[];
  presentation: readonly BasePluginInput[];
  projection: 'accepted' | 'proposed';
  resolvedTokens: DeckThemeTokens;
  runLocalSlideAgent: (
    slide: DeckSlide,
    slideNumber: number,
    promptText: string
  ) => string;
  selectedSlideId: string | null;
  setActivePinId: React.Dispatch<React.SetStateAction<string | null>>;
  setAgentPrompt: React.Dispatch<React.SetStateAction<string>>;
  setDrawer: React.Dispatch<React.SetStateAction<DeckWorkbenchDrawer>>;
  setOverflowPx: React.Dispatch<React.SetStateAction<number>>;
  setPins: React.Dispatch<React.SetStateAction<readonly DeckSlidePin[]>>;
  setSelectedSlideId: React.Dispatch<React.SetStateAction<string | null>>;
  setStatus: React.Dispatch<React.SetStateAction<DeckStageStatus | null>>;
  slideClassName?: string;
  slideClassNames: DeckSlideClassNames;
  stageMode: DeckWorkbenchStageMode;
  status: DeckStageStatus | null;
  unsentPins: readonly DeckSlidePin[];
}>) {
  const { deck } = useProjectedDeck(
    editor,
    options,
    projection,
    drawer === 'agent' ? null : (selectedSlideId ?? 'slide-1')
  );
  const hasPendingAuthored = useEditorSelector(
    editor,
    (current) => {
      const authored = current.plugin(AuthoredPlugin);

      return (
        authored.installed &&
        authored.read.changes({ limit: 1 }).items.length > 0
      );
    },
    { dependsOn: 'authored' }
  );

  const activeIndex = React.useMemo(() => {
    if (deck.slides.length === 0) return -1;
    const found = selectedSlideId
      ? deck.slides.findIndex((slide) => slide.id === selectedSlideId)
      : -1;

    return found === -1 ? 0 : found;
  }, [deck.slides, selectedSlideId]);

  const activeSlide =
    activeIndex >= 0 ? (deck.slides[activeIndex] ?? null) : null;
  const activeSlidePins = React.useMemo(
    () =>
      activeSlide ? pins.filter((pin) => pin.slideId === activeSlide.id) : [],
    [activeSlide, pins]
  );
  const pinCountBySlideId = React.useMemo(() => {
    const counts = new Map<string, number>();

    for (const pin of pins) {
      if (!pin.sent) {
        counts.set(pin.slideId, (counts.get(pin.slideId) ?? 0) + 1);
      }
    }

    return counts;
  }, [pins]);

  const liveStageSlideClassName = React.useMemo(
    () =>
      cn('shadow-lg ring-1 ring-border/70 dark:ring-white/12', slideClassName),
    [slideClassName]
  );

  const densityWarnings = React.useMemo(() => {
    if (drawer !== 'agent' || !activeSlide || activeSlide.kind !== 'document') {
      return [];
    }

    // Lint the whole deck so each warning carries the real slide number.
    const label = `Slide ${activeIndex + 1} (`;

    return checkSlideDensityWarnings(
      deck.slides.map((slide) => ({
        bullets: readSlideLines(slide),
        layout: 'bullets' as const,
        title: slide.title,
      }))
    ).filter((warning) => warning.startsWith(label));
  }, [activeIndex, activeSlide, deck.slides, drawer]);

  const handleMoveSlide = React.useCallback(
    (fromIndex: number, toIndex: number) => {
      const latest = projectDeck(editor.read.value(), options);

      moveDeckSlide(editor, latest.slides, fromIndex, toIndex, options);
    },
    [editor, options]
  );

  const handleDuplicateSlide = React.useCallback(
    (slide: DeckSlide) => {
      duplicateDeckSlide(editor, slide, options);
    },
    [editor, options]
  );

  const handleDeleteSlide = React.useCallback(
    (slide: DeckSlide, total: number) => {
      deleteDeckSlide(editor, slide, total, options);
    },
    [editor, options]
  );

  const runSlideAgent = React.useCallback(
    async (promptText: string) => {
      const prompt = promptText.trim();

      if (!activeSlide || !prompt) return;

      const slideNumber = activeIndex + 1;
      const controller = beginAgentRun(`Editing slide ${slideNumber}...`);

      try {
        if (onRequestSlideAi) {
          await onRequestSlideAi({
            overflowPx,
            prompt,
            signal: controller.signal,
            slide: activeSlide,
            slideIndex: activeIndex,
            theme: resolvedTokens,
            totalSlides: deck.slides.length,
          });
          if (controller.signal.aborted) return;
          setStatus({ message: `Updated slide ${slideNumber}`, tone: 'info' });
        } else {
          setStatus({
            message: runLocalSlideAgent(activeSlide, slideNumber, prompt),
            tone: 'info',
          });
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        setStatus({
          message: `Slide Agent failed on slide ${slideNumber}: ${errorMessage(error)}`,
          tone: 'error',
        });
      } finally {
        if (agentAbortRef.current === controller) agentAbortRef.current = null;
      }
    },
    [
      activeIndex,
      activeSlide,
      agentAbortRef,
      beginAgentRun,
      deck.slides.length,
      onRequestSlideAi,
      overflowPx,
      resolvedTokens,
      runLocalSlideAgent,
      setStatus,
    ]
  );

  const applyAllComments = React.useCallback(async () => {
    if (unsentPins.length === 0) return;

    const batch = unsentPins;
    const count = batch.length;
    const noun = count === 1 ? 'comment' : 'comments';
    const hasHandler = Boolean(
      onApplySlideComments || (onRequestSlideAi && activeSlide)
    );
    const controller = beginAgentRun(
      hasHandler ? `Applying ${count} pinned ${noun}...` : 'Resolving...'
    );

    try {
      const prompt = formatDeckSlideCommentsPrompt(batch);

      if (onApplySlideComments) {
        await onApplySlideComments({ pins: batch, prompt, slide: activeSlide });
      } else if (onRequestSlideAi && activeSlide) {
        await onRequestSlideAi({
          overflowPx,
          prompt,
          signal: controller.signal,
          slide: activeSlide,
          slideIndex: activeIndex,
          theme: resolvedTokens,
          totalSlides: deck.slides.length,
        });
      }
      if (controller.signal.aborted) return;

      const sentIds = new Set(batch.map((pin) => pin.id));

      setPins((prev) =>
        prev.map((pin) => (sentIds.has(pin.id) ? { ...pin, sent: true } : pin))
      );
      setStatus({
        message: hasHandler
          ? `Applied ${count} pinned ${noun}`
          : `Marked ${count} ${noun} resolved`,
        tone: 'info',
      });
    } catch (error) {
      if (controller.signal.aborted) return;
      setStatus({
        message: `Couldn't apply ${count} ${noun}: ${errorMessage(error)}`,
        tone: 'error',
      });
    } finally {
      if (agentAbortRef.current === controller) agentAbortRef.current = null;
    }
  }, [
    activeIndex,
    activeSlide,
    agentAbortRef,
    beginAgentRun,
    deck.slides.length,
    onApplySlideComments,
    onRequestSlideAi,
    overflowPx,
    resolvedTokens,
    setPins,
    setStatus,
    unsentPins,
  ]);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-muted/40 md:flex-row dark:bg-zinc-950/90">
      <aside
        aria-label="Slide thumbnails"
        className="order-2 flex shrink-0 items-stretch border-t bg-background md:order-none md:w-48 md:flex-col md:border-t-0 md:border-r lg:w-52"
        data-slot="deck-thumbnail-rail"
      >
        <div className="flex min-w-0 flex-1 gap-2 overflow-x-auto overscroll-contain px-3 py-2 md:flex-col md:overflow-x-hidden md:overflow-y-auto md:p-2.5">
          {deck.slides.map((slide, idx) => (
            <DeckThumbnailItem
              editor={editor}
              index={idx}
              isActive={idx === activeIndex}
              key={slide.id}
              onDelete={handleDeleteSlide}
              onDuplicate={handleDuplicateSlide}
              onMove={handleMoveSlide}
              onSelect={setSelectedSlideId}
              options={options}
              pinCount={pinCountBySlideId.get(slide.id) ?? 0}
              presentation={presentation}
              slide={slide}
              slideClassNames={slideClassNames}
              theme={resolvedTokens}
              totalSlides={deck.slides.length}
            />
          ))}
        </div>

        <div className="flex shrink-0 items-center border-l p-2 md:border-t md:border-l-0">
          <Button
            className="extend-touch-target h-7 gap-1 text-xs md:w-full"
            data-slot="deck-add-slide"
            onClick={() => insertDeckSlideAfter(editor, activeSlide, options)}
            size="sm"
            type="button"
            variant="outline"
          >
            <Plus className="size-3.5" />
            New slide
          </Button>
        </div>
      </aside>

      <main
        className="relative order-1 flex min-h-0 min-w-0 flex-1 flex-col items-center justify-center overflow-hidden p-3 md:order-none md:p-6"
        data-agent-active={agentBusy ? 'true' : 'false'}
        data-slot="deck-workbench-stage"
      >
        {status && (
          <div
            className={cn(
              'mb-3 inline-flex max-w-full items-center gap-2 rounded-full border px-3 py-1 text-xs shadow-xs',
              status.tone === 'busy' &&
                'border-amber-500/40 bg-amber-50 text-amber-900 dark:bg-amber-950/60 dark:text-amber-200',
              status.tone === 'error' &&
                'border-rose-500/40 bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300',
              status.tone === 'info' &&
                'border-border bg-background text-foreground'
            )}
            data-slot="deck-agent-presence"
            data-state={status.tone}
            role={status.tone === 'error' ? 'alert' : 'status'}
          >
            {status.tone === 'error' ? (
              <TriangleAlert className="size-3.5 shrink-0" />
            ) : (
              <PlateAiIcon className="size-3.5 shrink-0" />
            )}
            <span className="min-w-0">{status.message}</span>
            {status.tone !== 'busy' && (
              <button
                aria-label="Dismiss status"
                className="extend-touch-target shrink-0 rounded-full p-0.5 transition-colors hover:bg-muted"
                onClick={() => setStatus(null)}
                type="button"
              >
                <X className="size-3" />
              </button>
            )}
          </div>
        )}

        {hasPendingAuthored && (
          <div
            className="mb-3 flex w-full max-w-4xl items-center justify-between gap-2 rounded-lg border border-blue-500/30 bg-blue-50 px-3 py-1.5 text-xs text-blue-900 dark:bg-blue-950/60 dark:text-blue-200"
            data-slot="deck-workbench-authored-bar"
          >
            <span className="font-medium">Pending AI slide edits</span>
            <div className="flex items-center gap-1.5">
              <Button
                className="extend-touch-target h-6 gap-1 px-2 text-xs"
                onClick={() => decideAllPendingDeckProposals(editor, 'reject')}
                size="sm"
                type="button"
                variant="outline"
              >
                <Undo2 className="size-3" />
                Reject
              </Button>
              <Button
                className="extend-touch-target h-6 gap-1 px-2 text-xs"
                onClick={() => decideAllPendingDeckProposals(editor, 'accept')}
                size="sm"
                type="button"
              >
                <Check className="size-3" />
                Accept
              </Button>
            </div>
          </div>
        )}

        <div
          className={cn(
            'relative min-h-0 w-full flex-1 rounded-xl transition-shadow',
            agentBusy &&
              'shadow-[0_0_32px_rgba(245,158,11,0.18)] ring-2 ring-amber-500/50'
          )}
        >
          {activeSlide ? (
            <DeckSlideCanvas
              editable={stageMode !== 'comment'}
              editor={editor}
              mode="live"
              onOverflowChange={setOverflowPx}
              options={options}
              presentation={presentation}
              projection={projection}
              slide={activeSlide}
              theme={resolvedTokens}
              {...slideClassNames}
              slideClassName={liveStageSlideClassName}
            />
          ) : (
            <div className="flex size-full items-center justify-center text-sm text-muted-foreground">
              Add a heading or slide to begin.
            </div>
          )}

          {activeSlide && (
            <DeckSlidePinOverlay
              active={stageMode === 'comment'}
              activePinId={activePinId}
              onBodyChange={(id, body) =>
                setPins((prev) =>
                  prev.map((pin) =>
                    pin.id === id ? { ...pin, body, sent: false } : pin
                  )
                )
              }
              onCloseDraft={closePinDraft}
              onPlace={({ targetId, xPct, yPct }) => {
                const id = `pin-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

                setPins((prev) => [
                  ...prev,
                  {
                    body: '',
                    id,
                    slideId: activeSlide.id,
                    slideNumber: activeIndex + 1,
                    slideTitle: activeSlide.title,
                    targetId,
                    xPct,
                    yPct,
                  },
                ]);
                setActivePinId(id);
                if (isWideViewport()) setDrawer('comments');
              }}
              onRemove={(id) => {
                setPins((prev) => prev.filter((pin) => pin.id !== id));
                setActivePinId((prev) => (prev === id ? null : prev));
              }}
              onSelectPin={setActivePinId}
              pins={activeSlidePins}
            />
          )}
        </div>

        <div className="mt-3 flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
          <Button
            aria-label="Previous slide"
            className="extend-touch-target"
            disabled={activeIndex <= 0}
            onClick={() => {
              const prev = deck.slides[activeIndex - 1];

              if (prev) setSelectedSlideId(prev.id);
            }}
            size="icon-sm"
            type="button"
            variant="ghost"
          >
            <ChevronLeft className="size-4" />
          </Button>
          <span className="font-mono whitespace-nowrap text-foreground tabular-nums">
            {activeIndex >= 0
              ? `${activeIndex + 1} / ${deck.slides.length}`
              : '0 / 0'}
          </span>
          <Button
            aria-label="Next slide"
            className="extend-touch-target"
            disabled={activeIndex >= deck.slides.length - 1}
            onClick={() => {
              const next = deck.slides[activeIndex + 1];

              if (next) setSelectedSlideId(next.id);
            }}
            size="icon-sm"
            type="button"
            variant="ghost"
          >
            <ChevronRight className="size-4" />
          </Button>
          <Button
            aria-label="Print slides as PDF"
            className="extend-touch-target h-7 gap-1 px-2 text-xs"
            onClick={() => {
              void onPrint();
            }}
            size="sm"
            type="button"
            variant="ghost"
          >
            <FileTextIcon className="size-3.5" />
            PDF
          </Button>
        </div>
      </main>

      {drawer && (
        <>
          <button
            aria-label="Close slide inspector"
            className="absolute inset-0 z-20 bg-black/30 md:hidden"
            onClick={() => setDrawer(null)}
            tabIndex={-1}
            type="button"
          />
          <aside
            aria-label="Slide inspector"
            className="overflow-hidden overscroll-contain bg-background max-md:absolute max-md:inset-y-0 max-md:right-0 max-md:z-30 max-md:w-[min(20rem,92vw)] max-md:border-l max-md:shadow-2xl md:w-72 md:shrink-0 md:border-l"
            data-drawer={drawer}
            data-slot="deck-workbench-drawer"
          >
            {drawer === 'design' && (
              <DeckDesignPanel
                design={effectiveDesign}
                onClose={() => setDrawer(null)}
                onPreset={onDesignPreset}
                onReset={onDesignReset}
                onShuffle={onDesignShuffle}
                onUpdate={onDesignUpdate}
                tokens={resolvedTokens}
              />
            )}

            {drawer === 'comments' && (
              <div
                className="flex h-full flex-col gap-3 overflow-y-auto overscroll-contain p-3.5 text-xs"
                data-slot="deck-comments-panel"
              >
                <div className="flex items-center justify-between border-b pb-2.5">
                  <div className="flex items-center gap-1.5 font-semibold">
                    <MapPinIcon className="size-3.5 text-rose-600 dark:text-rose-400" />
                    <span>Pinned comments ({pins.length})</span>
                  </div>
                  <Button
                    aria-label="Close comments panel"
                    className="extend-touch-target"
                    onClick={() => setDrawer(null)}
                    size="icon-sm"
                    type="button"
                    variant="ghost"
                  >
                    <X className="size-3.5" />
                  </Button>
                </div>

                {pins.length === 0 ? (
                  <p className="text-muted-foreground">
                    Click anywhere on the slide to drop a pin, write what should
                    change, then apply the whole batch at once.
                  </p>
                ) : (
                  <div className="min-h-0 flex-1 space-y-2 overflow-y-auto">
                    {pins.map((pin, idx) => (
                      <div className="rounded-md border p-2" key={pin.id}>
                        <div className="mb-1 flex items-center justify-between gap-1">
                          <button
                            className="truncate font-medium hover:underline"
                            onClick={() => {
                              setSelectedSlideId(pin.slideId);
                              setActivePinId(pin.id);
                            }}
                            type="button"
                          >
                            #{idx + 1} · Slide {pin.slideNumber}
                            {pin.sent ? ' · resolved' : ''}
                          </button>
                          <button
                            aria-label={`Remove comment ${idx + 1}`}
                            className="extend-touch-target rounded p-0.5 text-muted-foreground transition-colors hover:text-destructive"
                            onClick={() =>
                              setPins((prev) =>
                                prev.filter((item) => item.id !== pin.id)
                              )
                            }
                            type="button"
                          >
                            <Trash2Icon className="size-3" />
                          </button>
                        </div>
                        <p className="text-muted-foreground">
                          {pin.body.trim() ||
                            'Click the pin on the slide to add a note.'}
                        </p>
                      </div>
                    ))}
                  </div>
                )}

                <Button
                  className="mt-auto w-full gap-1.5 text-xs"
                  data-slot="deck-apply-comments"
                  disabled={unsentPins.length === 0 || agentBusy}
                  onClick={() => {
                    void applyAllComments();
                  }}
                  size="sm"
                  type="button"
                >
                  <SendIcon className="size-3.5" />
                  {onApplySlideComments || hasAiHandler
                    ? 'Apply'
                    : 'Resolve'}{' '}
                  {unsentPins.length} comment
                  {unsentPins.length === 1 ? '' : 's'}
                </Button>
              </div>
            )}

            {drawer === 'agent' && (
              <div
                className="flex h-full flex-col gap-3 overflow-y-auto overscroll-contain p-3.5 text-xs"
                data-slot="deck-agent-panel"
              >
                <div className="flex items-center justify-between border-b pb-2.5">
                  <div className="flex items-center gap-1.5 font-semibold">
                    <PlateAiIcon className="size-3.5" />
                    <span>
                      Slide Agent
                      {activeSlide ? ` · Slide ${activeIndex + 1}` : ''}
                    </span>
                  </div>
                  <Button
                    aria-label="Close agent panel"
                    className="extend-touch-target"
                    onClick={() => setDrawer(null)}
                    size="icon-sm"
                    type="button"
                    variant="ghost"
                  >
                    <X className="size-3.5" />
                  </Button>
                </div>

                {overflowPx > 0 || densityWarnings.length > 0 ? (
                  <div className="space-y-1 rounded-md border border-amber-500/40 bg-amber-50 p-2 text-amber-900 dark:bg-amber-950/60 dark:text-amber-200">
                    {overflowPx > 0 && (
                      <div>
                        Content runs {overflowPx}px past the 16:9 frame.
                      </div>
                    )}
                    {densityWarnings.map((warning) => (
                      <div key={warning}>{warning}</div>
                    ))}
                  </div>
                ) : (
                  <p className="text-muted-foreground">
                    Slide {activeIndex + 1} fits the frame. Pick a quick action
                    or describe the change you want.
                  </p>
                )}

                <div className="flex flex-wrap gap-1.5">
                  {[
                    'Tighten to 3 short bullets',
                    ...(hasAiHandler ? ['Convert to KPI metrics'] : []),
                    'Add speaker notes',
                    ...(overflowPx > 0 ? ['Fix vertical overflow'] : []),
                  ].map((quickPrompt) => (
                    <button
                      className="rounded-full border px-2.5 py-1 text-xs text-foreground/80 transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
                      disabled={agentBusy}
                      key={quickPrompt}
                      onClick={() => {
                        void runSlideAgent(quickPrompt);
                      }}
                      type="button"
                    >
                      {quickPrompt}
                    </button>
                  ))}
                </div>

                <form
                  className="mt-auto flex flex-col gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const text = agentPrompt.trim();

                    if (!text) return;
                    setAgentPrompt('');
                    void runSlideAgent(text);
                  }}
                >
                  <Textarea
                    aria-label="Ask Slide Agent"
                    className="min-h-20 resize-none px-2 py-1.5 text-base shadow-none md:text-xs"
                    onChange={(event) => setAgentPrompt(event.target.value)}
                    placeholder={
                      hasAiHandler
                        ? 'Make this headline punchier or split into two columns...'
                        : 'Try "tighten" or "add speaker notes"...'
                    }
                    value={agentPrompt}
                  />
                  <Button
                    className="w-full gap-1.5 text-xs"
                    disabled={!agentPrompt.trim() || agentBusy}
                    size="sm"
                    type="submit"
                  >
                    <SendIcon className="size-3.5" />
                    Run on slide
                  </Button>
                </form>
              </div>
            )}
          </aside>
        </>
      )}
    </div>
  );
}
