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
  SparklesIcon,
  Trash2Icon,
  Undo2,
  WandSparkles,
  X,
} from 'lucide-react';
import type { BasePluginInput, Descendant, Editor } from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import { InkPlugin } from 'platejs/ink/react';
import { useEditorSelector, useOptionalEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  checkSlideDensityWarnings,
  decideAllPendingDeckProposals,
} from '@/registry/components/editor/deck';
import {
  DECK_FONT_PRESETS,
  type DeckDesignRecord,
  applyDeckDesignUpdate,
  loadDeckGoogleFont,
  readDeckDesignRecord,
  resetDeckDesign,
  resolveDeckDesignTokens,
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
} from '@/registry/components/editor/deck-presenter';
import {
  DECK_THEME_NAMES,
  type DeckJsonNode,
  type DeckSlide,
  type DeckThemeName,
  type DeckThemeTokens,
  type ProjectDeckOptions,
  projectDeck,
  selectDeckSlideRootIndices,
} from '@/registry/components/editor/deck-projection';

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
      context: DeckSlideAiContext & Readonly<{ prompt?: string }>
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

function DeckDesignPanel({
  design,
  onClose,
  onReset,
  onShuffle,
  onUpdate,
  tokens,
}: Readonly<{
  design: DeckDesignRecord;
  onClose: () => void;
  onReset: () => void;
  onShuffle: () => void;
  onUpdate: (patch: DeckDesignRecord) => void;
  tokens: DeckThemeTokens;
}>) {
  return (
    <div
      className="flex h-full flex-col gap-4 overflow-y-auto p-3.5 text-xs"
      data-slot="deck-design-panel"
    >
      <div className="flex items-center justify-between border-b pb-2.5">
        <div className="flex items-center gap-1.5 font-semibold">
          <PaletteIcon className="size-3.5 text-muted-foreground" />
          <span>Design tokens</span>
        </div>
        <div className="flex items-center gap-1">
          <Button
            aria-label="Shuffle deck theme"
            className="h-7 gap-1 px-2 text-xs"
            data-slot="deck-design-shuffle"
            onClick={onShuffle}
            size="sm"
            type="button"
            variant="ghost"
          >
            <WandSparkles className="size-3.5" />
            Shuffle
          </Button>
          <Button
            aria-label="Close design panel"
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
        <span className="text-xs font-medium text-muted-foreground uppercase">
          Preset
        </span>
        <div className="grid grid-cols-2 gap-1.5">
          {DECK_THEME_NAMES.map((name) => (
            <button
              aria-pressed={(design.theme ?? 'minimal') === name}
              className={cn(
                'rounded-md border px-2.5 py-1.5 text-left font-medium capitalize transition-colors',
                (design.theme ?? 'minimal') === name
                  ? 'border-primary bg-primary/10 text-foreground'
                  : 'border-border text-muted-foreground hover:bg-muted'
              )}
              key={name}
              onClick={() => onUpdate({ theme: name })}
              type="button"
            >
              {name}
            </button>
          ))}
        </div>
      </div>

      <div className="space-y-2">
        <span className="text-xs font-medium text-muted-foreground uppercase">
          Colors
        </span>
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
            <span className="text-muted-foreground">{label}</span>
            <span className="flex items-center gap-2">
              <span className="font-mono text-xs text-muted-foreground">
                {value}
              </span>
              <input
                aria-label={`${label} color`}
                className="size-5 cursor-pointer rounded border-0 bg-transparent p-0"
                onChange={(event) => onUpdate({ [key]: event.target.value })}
                type="color"
                value={value}
              />
            </span>
          </label>
        ))}
      </div>

      <div className="space-y-2">
        <span className="text-xs font-medium text-muted-foreground uppercase">
          Typography
        </span>
        <label className="flex flex-col gap-1">
          <span className="text-muted-foreground">Display font</span>
          <select
            aria-label="Display font"
            className="h-8 rounded-md border bg-background px-2 text-xs"
            onChange={(event) => {
              loadDeckGoogleFont(event.target.value);
              onUpdate({ displayFont: event.target.value });
            }}
            value={tokens.headingFontFamily}
          >
            {DECK_FONT_PRESETS.map((preset) => (
              <option key={preset.label} value={preset.value}>
                {preset.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-muted-foreground">Body font</span>
          <select
            aria-label="Body font"
            className="h-8 rounded-md border bg-background px-2 text-xs"
            onChange={(event) => {
              loadDeckGoogleFont(event.target.value);
              onUpdate({ bodyFont: event.target.value });
            }}
            value={tokens.fontFamily}
          >
            {DECK_FONT_PRESETS.map((preset) => (
              <option key={preset.label} value={preset.value}>
                {preset.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="flex items-center justify-between text-muted-foreground">
            <span>Hero size</span>
            <span className="font-mono tabular-nums">
              {tokens.heroSizePx ?? 56}px
            </span>
          </span>
          <input
            aria-label="Hero size"
            max={96}
            min={36}
            onChange={(event) =>
              onUpdate({ heroSizePx: Number(event.target.value) })
            }
            step={2}
            type="range"
            value={tokens.heroSizePx ?? 56}
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="flex items-center justify-between text-muted-foreground">
            <span>Body size</span>
            <span className="font-mono tabular-nums">
              {tokens.bodySizePx ?? 24}px
            </span>
          </span>
          <input
            aria-label="Body size"
            max={36}
            min={16}
            onChange={(event) =>
              onUpdate({ bodySizePx: Number(event.target.value) })
            }
            step={1}
            type="range"
            value={tokens.bodySizePx ?? 24}
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="flex items-center justify-between text-muted-foreground">
            <span>Corner radius</span>
            <span className="font-mono tabular-nums">
              {tokens.radiusPx ?? 14}px
            </span>
          </span>
          <input
            aria-label="Corner radius"
            max={28}
            min={0}
            onChange={(event) =>
              onUpdate({ radiusPx: Number(event.target.value) })
            }
            step={2}
            type="range"
            value={tokens.radiusPx ?? 14}
          />
        </label>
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
  return (
    <div
      className={cn(
        'absolute inset-0 z-20',
        active ? 'pointer-events-auto' : 'pointer-events-none'
      )}
      data-slot="deck-pin-overlay"
      data-state={active ? 'active' : 'idle'}
    >
      {active && (
        <button
          aria-label="Click anywhere on slide to drop a review pin"
          className="absolute inset-0 cursor-crosshair border-0 bg-transparent"
          data-slot="deck-pin-capture"
          onClick={(event) => {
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
            key={pin.id}
            style={{ left: `${pin.xPct}%`, top: `${pin.yPct}%` }}
          >
            <button
              aria-label={`Slide comment pin ${idx + 1}`}
              className={cn(
                'flex size-6 items-center justify-center rounded-full border-2 border-white font-mono text-xs font-semibold text-white shadow-md transition-transform hover:scale-110',
                pin.sent ? 'bg-emerald-600' : 'bg-rose-600',
                isSelected && 'scale-110 ring-2 ring-rose-500/40'
              )}
              onClick={() => onSelectPin(isSelected ? null : pin.id)}
              type="button"
            >
              {idx + 1}
            </button>

            {isSelected && (
              <div
                className="absolute top-7 left-1/2 z-40 w-60 -translate-x-1/2 rounded-lg border bg-popover p-2.5 text-xs text-popover-foreground shadow-xl"
                data-slot="deck-pin-popover"
              >
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <span className="font-medium">
                    Pin #{idx + 1}
                    {pin.targetId ? ` · ${pin.targetId}` : ''}
                  </span>
                  <div className="flex items-center gap-0.5">
                    <button
                      aria-label="Delete pin"
                      className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-destructive"
                      onClick={() => onRemove(pin.id)}
                      type="button"
                    >
                      <Trash2Icon className="size-3" />
                    </button>
                    <button
                      aria-label="Close pin note"
                      className="rounded p-1 text-muted-foreground hover:bg-muted"
                      onClick={onCloseDraft}
                      type="button"
                    >
                      <X className="size-3" />
                    </button>
                  </div>
                </div>
                <textarea
                  aria-label="Pin review note"
                  className="min-h-14 w-full resize-none rounded border bg-background p-1.5 text-xs outline-none focus:border-primary"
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
  const [agentBusy, setAgentBusy] = React.useState(false);
  const [agentStatus, setAgentStatus] = React.useState<string | null>(null);

  const editorValue = useEditorSelector(editor, (current) =>
    current.read.value()
  );
  const hasPendingAuthored = useEditorSelector(editor, (current) => {
    const authored = current.plugin(AuthoredPlugin);

    return (
      authored.installed && authored.read.changes({ limit: 1 }).items.length > 0
    );
  });
  const hasInkPlugin = editor.plugin(InkPlugin).installed;

  const storedDesign = React.useMemo(
    () => readDeckDesignRecord(editorValue),
    [editorValue]
  );
  const effectiveDesign = React.useMemo<DeckDesignRecord>(
    () => ({ ...localDesign, ...storedDesign }),
    [localDesign, storedDesign]
  );
  const resolvedTokens = React.useMemo(
    () =>
      resolveDeckDesignTokens(editorValue, theme ?? 'minimal', effectiveDesign),
    [editorValue, effectiveDesign, theme]
  );

  React.useEffect(() => {
    loadDeckGoogleFont(resolvedTokens.headingFontFamily);
    loadDeckGoogleFont(resolvedTokens.fontFamily);
  }, [resolvedTokens.fontFamily, resolvedTokens.headingFontFamily]);

  const deck = React.useMemo(
    () =>
      projectDeck(
        editorValue as unknown as Parameters<typeof projectDeck>[0],
        options
      ),
    [editorValue, options]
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
  const unsentPins = React.useMemo(
    () => pins.filter((pin) => !pin.sent && pin.body.trim().length > 0),
    [pins]
  );
  const densityWarnings = React.useMemo(() => {
    if (!activeSlide || activeSlide.kind !== 'document') return [];

    const bullets = activeSlide.document.children
      .map((node) => {
        const text = (node.children ?? [])
          .map((child) => (typeof child.text === 'string' ? child.text : ''))
          .join('')
          .trim();

        return text;
      })
      .filter((line) => line.length > 0 && line !== activeSlide.title);

    return checkSlideDensityWarnings([
      {
        bullets,
        layout: 'bullets',
        title: activeSlide.title,
      },
    ]);
  }, [activeSlide]);

  const handleDesignUpdate = React.useCallback(
    (patch: DeckDesignRecord) => {
      if (!applyDeckDesignUpdate(editor, patch)) {
        setLocalDesign((prev) => ({ ...prev, ...patch }));
      }
    },
    [editor]
  );

  const handleDesignReset = React.useCallback(() => {
    resetDeckDesign(editor);
    setLocalDesign({});
  }, [editor]);

  const handleDesignShuffle = React.useCallback(() => {
    const next = shuffleDeckDesign(editor, effectiveDesign);

    setLocalDesign(next);
  }, [editor, effectiveDesign]);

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
      setStageMode(next);
      setInkToolActive(next === 'ink');
      if (next === 'comment') setDrawer('comments');
    },
    [setInkToolActive]
  );

  const runSlideAgent = React.useCallback(
    async (promptText: string) => {
      if (!activeSlide || !promptText.trim()) return;
      setAgentBusy(true);
      setAgentStatus(`Editing slide ${activeSlide.slideNumber}...`);

      try {
        if (onRequestSlideAi) {
          await onRequestSlideAi({
            overflowPx,
            prompt: promptText.trim(),
            slide: activeSlide,
            slideIndex: activeIndex,
            theme: resolvedTokens,
            totalSlides: deck.slides.length,
          });
          setAgentStatus(`Updated slide ${activeSlide.slideNumber}`);
        } else if (/speaker note/i.test(promptText)) {
          const range = getDocumentSlideBlockRange(
            editor,
            activeSlide,
            options
          );

          if (range) {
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
                            text: `Walk through "${activeSlide.title}" in 60 seconds and pause for questions.`,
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
            setAgentStatus(
              `Added speaker notes to slide ${activeSlide.slideNumber}`
            );
          }
        } else {
          setAgentStatus('Connect onRequestSlideAi to run custom AI prompts.');
        }
      } finally {
        setAgentBusy(false);
      }
    },
    [
      activeIndex,
      activeSlide,
      deck.slides.length,
      editor,
      onRequestSlideAi,
      options,
      overflowPx,
      resolvedTokens,
    ]
  );

  const applyAllComments = React.useCallback(async () => {
    if (unsentPins.length === 0) return;

    const prompt = formatDeckSlideCommentsPrompt(unsentPins);

    setAgentBusy(true);
    setAgentStatus(`Applying ${unsentPins.length} pinned comments...`);

    try {
      if (onApplySlideComments) {
        await onApplySlideComments({
          pins: unsentPins,
          prompt,
          slide: activeSlide,
        });
      } else if (onRequestSlideAi && activeSlide) {
        await onRequestSlideAi({
          overflowPx,
          prompt,
          slide: activeSlide,
          slideIndex: activeIndex,
          theme: resolvedTokens,
          totalSlides: deck.slides.length,
        });
      }
      const sentIds = new Set(unsentPins.map((pin) => pin.id));

      setPins((prev) =>
        prev.map((pin) => (sentIds.has(pin.id) ? { ...pin, sent: true } : pin))
      );
      setAgentStatus(`Applied ${unsentPins.length} pinned comments`);
    } finally {
      setAgentBusy(false);
    }
  }, [
    activeIndex,
    activeSlide,
    deck.slides.length,
    onApplySlideComments,
    onRequestSlideAi,
    overflowPx,
    resolvedTokens,
    unsentPins,
  ]);

  const slideClassNames: DeckSlideClassNames = {
    contentClassName,
    slideClassName,
    staticClassName,
  };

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
        className="flex flex-wrap items-center justify-between gap-2 border-b bg-background/95 px-3 py-1.5"
        data-slot="deck-workbench-header"
      >
        <div className="flex items-center gap-2">
          {leadingControls}
          {children && (
            <div
              className="inline-flex rounded-md border bg-muted/50 p-0.5 text-xs"
              data-slot="deck-view-switcher"
              role="tablist"
            >
              <button
                aria-selected={view === 'document'}
                className={cn(
                  'inline-flex items-center gap-1 rounded-sm px-2.5 py-1 font-medium transition-colors',
                  view === 'document'
                    ? 'bg-background text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground'
                )}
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
                  'inline-flex items-center gap-1 rounded-sm px-2.5 py-1 font-medium transition-colors',
                  view === 'slides'
                    ? 'bg-background text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground'
                )}
                onClick={() => setView('slides')}
                role="tab"
                type="button"
              >
                <Columns2 className="size-3.5" />
                Slides
                <span className="font-mono text-xs text-muted-foreground tabular-nums">
                  {deck.slides.length}
                </span>
              </button>
            </div>
          )}

          {view === 'slides' && (
            <div className="inline-flex rounded-md border bg-muted/50 p-0.5 text-xs">
              <button
                aria-pressed={stageMode === 'edit'}
                className={cn(
                  'inline-flex items-center gap-1 rounded-sm px-2 py-1 font-medium transition-colors',
                  stageMode === 'edit'
                    ? 'bg-background text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground'
                )}
                data-slot="deck-mode-edit"
                onClick={() => switchStageMode('edit')}
                type="button"
              >
                <PencilIcon className="size-3.5" />
                Edit
              </button>
              <button
                aria-pressed={stageMode === 'comment'}
                className={cn(
                  'inline-flex items-center gap-1 rounded-sm px-2 py-1 font-medium transition-colors',
                  stageMode === 'comment'
                    ? 'bg-background text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground'
                )}
                data-slot="deck-mode-comment"
                onClick={() => switchStageMode('comment')}
                type="button"
              >
                <MessageSquare className="size-3.5" />
                Comment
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
                    'inline-flex items-center gap-1 rounded-sm px-2 py-1 font-medium transition-colors',
                    stageMode === 'ink'
                      ? 'bg-background text-foreground shadow-xs'
                      : 'text-muted-foreground hover:text-foreground'
                  )}
                  data-slot="deck-mode-ink"
                  onClick={() => switchStageMode('ink')}
                  type="button"
                >
                  <PenTool className="size-3.5" />
                  Ink
                </button>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center gap-1">
          {view === 'slides' && (
            <>
              <Button
                aria-pressed={drawer === 'design'}
                className="h-7 gap-1 px-2 text-xs"
                data-slot="deck-drawer-design-trigger"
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
                className="h-7 gap-1 px-2 text-xs"
                data-slot="deck-drawer-agent-trigger"
                onClick={() =>
                  setDrawer((prev) => (prev === 'agent' ? null : 'agent'))
                }
                size="sm"
                type="button"
                variant={drawer === 'agent' ? 'secondary' : 'ghost'}
              >
                <SparklesIcon className="size-3.5" />
                Agent
              </Button>
            </>
          )}
          <Button
            aria-label="Open presenter console"
            className="hidden h-7 gap-1 px-2 text-xs sm:inline-flex"
            data-slot="deck-presenter-console-trigger"
            onClick={() => setPresentState({ open: true, showNotes: true })}
            size="sm"
            type="button"
            variant="ghost"
          >
            Notes
          </Button>
          <Button
            className="h-7 gap-1 px-2.5 text-xs"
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
        <div className="flex min-h-0 flex-1 overflow-hidden bg-muted/25">
          <aside
            aria-label="Slide thumbnails"
            className="flex w-44 shrink-0 flex-col border-r bg-background/80 lg:w-52"
            data-slot="deck-thumbnail-rail"
          >
            <div className="flex-1 space-y-2 overflow-y-auto p-2.5">
              {deck.slides.map((slide, idx) => {
                const isActive = idx === activeIndex;
                const slidePinCount = pins.filter(
                  (pin) => pin.slideId === slide.id && !pin.sent
                ).length;

                return (
                  <div
                    className={cn(
                      'group relative rounded-lg border bg-background p-1.5 transition-colors',
                      isActive
                        ? 'border-primary ring-2 ring-primary/20'
                        : 'border-border hover:border-foreground/30'
                    )}
                    data-active={isActive ? 'true' : 'false'}
                    data-slot="deck-thumbnail-item"
                    key={slide.id}
                  >
                    <button
                      aria-current={isActive ? 'true' : undefined}
                      className="block w-full text-left"
                      onClick={() => setSelectedSlideId(slide.id)}
                      type="button"
                    >
                      <div className="aspect-video w-full overflow-hidden rounded border bg-muted/40">
                        <DeckSlideCanvas
                          editor={editor}
                          mode="static"
                          presentation={presentation}
                          slide={slide}
                          theme={resolvedTokens}
                          {...slideClassNames}
                        />
                      </div>
                      <div className="mt-1.5 flex items-center justify-between gap-1 overflow-hidden text-xs">
                        <span className="min-w-0 flex-1 overflow-hidden">
                          <span className="block truncate font-medium">
                            {slide.title}
                          </span>
                        </span>
                        <span className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
                          {slide.slideNumber}
                        </span>
                      </div>
                    </button>

                    {slidePinCount > 0 && (
                      <span className="absolute top-2.5 right-2.5 flex size-5 items-center justify-center rounded-full bg-rose-600 font-mono text-xs font-semibold text-white">
                        {slidePinCount}
                      </span>
                    )}

                    {slide.kind === 'document' && (
                      <div className="mt-1 flex items-center justify-end gap-0.5 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
                        <button
                          aria-label={`Move slide ${slide.slideNumber} up`}
                          className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-30"
                          disabled={idx === 0}
                          onClick={() =>
                            moveDeckSlide(
                              editor,
                              deck.slides,
                              idx,
                              idx - 1,
                              options
                            )
                          }
                          type="button"
                        >
                          <ArrowUpIcon className="size-3" />
                        </button>
                        <button
                          aria-label={`Move slide ${slide.slideNumber} down`}
                          className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-30"
                          disabled={idx >= deck.slides.length - 1}
                          onClick={() =>
                            moveDeckSlide(
                              editor,
                              deck.slides,
                              idx,
                              idx + 1,
                              options
                            )
                          }
                          type="button"
                        >
                          <ArrowDownIcon className="size-3" />
                        </button>
                        <button
                          aria-label={`Duplicate slide ${slide.slideNumber}`}
                          className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                          onClick={() =>
                            duplicateDeckSlide(editor, slide, options)
                          }
                          type="button"
                        >
                          <Copy className="size-3" />
                        </button>
                        <button
                          aria-label={`Delete slide ${slide.slideNumber}`}
                          className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-destructive disabled:opacity-30"
                          disabled={deck.slides.length <= 1}
                          onClick={() =>
                            deleteDeckSlide(
                              editor,
                              slide,
                              deck.slides.length,
                              options
                            )
                          }
                          type="button"
                        >
                          <Trash2Icon className="size-3" />
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="border-t p-2">
              <Button
                className="h-7 w-full gap-1 text-xs"
                data-slot="deck-add-slide"
                onClick={() =>
                  insertDeckSlideAfter(editor, activeSlide, options)
                }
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
            className="relative flex min-w-0 flex-1 flex-col items-center justify-center overflow-hidden p-4 md:p-6"
            data-agent-active={agentBusy ? 'true' : 'false'}
            data-slot="deck-workbench-stage"
          >
            {(agentBusy || agentStatus) && (
              <div
                className={cn(
                  'mb-3 inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs shadow-xs',
                  agentBusy
                    ? 'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-200'
                    : 'border-border bg-background text-muted-foreground'
                )}
                data-slot="deck-agent-presence"
              >
                <SparklesIcon className="size-3.5" />
                <span>{agentStatus}</span>
                {!agentBusy && (
                  <button
                    aria-label="Dismiss status"
                    className="rounded-full p-0.5 hover:bg-muted"
                    onClick={() => setAgentStatus(null)}
                    type="button"
                  >
                    <X className="size-3" />
                  </button>
                )}
              </div>
            )}

            {hasPendingAuthored && (
              <div
                className="mb-3 flex w-full max-w-4xl items-center justify-between rounded-lg border border-blue-500/30 bg-blue-500/10 px-3 py-1.5 text-xs"
                data-slot="deck-workbench-authored-bar"
              >
                <span className="font-medium">Pending AI slide edits</span>
                <div className="flex items-center gap-1.5">
                  <Button
                    className="h-6 gap-1 px-2 text-xs"
                    onClick={() =>
                      decideAllPendingDeckProposals(editor, 'reject')
                    }
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    <Undo2 className="size-3" />
                    Reject
                  </Button>
                  <Button
                    className="h-6 gap-1 px-2 text-xs"
                    onClick={() =>
                      decideAllPendingDeckProposals(editor, 'accept')
                    }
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
                  'ring-2 ring-amber-500/50 shadow-[0_0_32px_rgba(245,158,11,0.18)]'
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
                  onCloseDraft={() => setActivePinId(null)}
                  onPlace={({ targetId, xPct, yPct }) => {
                    const id = `pin-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

                    setPins((prev) => [
                      ...prev,
                      {
                        body: '',
                        id,
                        slideId: activeSlide.id,
                        slideNumber: activeSlide.slideNumber,
                        slideTitle: activeSlide.title,
                        targetId,
                        xPct,
                        yPct,
                      },
                    ]);
                    setActivePinId(id);
                    setDrawer('comments');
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

            <div className="mt-3 flex items-center gap-2 text-xs text-muted-foreground">
              <Button
                aria-label="Previous slide"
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
              <span className="font-mono tabular-nums">
                {activeIndex >= 0
                  ? `${activeIndex + 1} / ${deck.slides.length}`
                  : '0 / 0'}
              </span>
              <Button
                aria-label="Next slide"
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
                className="h-7 gap-1 px-2 text-xs"
                onClick={() => {
                  void printDeck(editor, {
                    ...options,
                    presentation,
                    projection,
                    theme: resolvedTokens,
                  }).catch(() => {});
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
            <aside
              aria-label="Slide inspector"
              className="w-72 shrink-0 border-l bg-background"
              data-drawer={drawer}
              data-slot="deck-workbench-drawer"
            >
              {drawer === 'design' && (
                <DeckDesignPanel
                  design={effectiveDesign}
                  onClose={() => setDrawer(null)}
                  onReset={handleDesignReset}
                  onShuffle={handleDesignShuffle}
                  onUpdate={handleDesignUpdate}
                  tokens={resolvedTokens}
                />
              )}

              {drawer === 'comments' && (
                <div
                  className="flex h-full flex-col gap-3 p-3.5 text-xs"
                  data-slot="deck-comments-panel"
                >
                  <div className="flex items-center justify-between border-b pb-2.5">
                    <div className="flex items-center gap-1.5 font-semibold">
                      <MapPinIcon className="size-3.5 text-rose-600" />
                      <span>Pinned comments ({pins.length})</span>
                    </div>
                    <Button
                      aria-label="Close comments panel"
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
                      Switch to Comment mode and click anywhere on a slide to
                      drop a pin, then apply the whole batch in one pass.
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
                            </button>
                            <button
                              aria-label={`Remove comment ${idx + 1}`}
                              className="rounded p-0.5 text-muted-foreground hover:text-destructive"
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
                              'Click pin on slide to add note.'}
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
                    Apply {unsentPins.length} comment
                    {unsentPins.length === 1 ? '' : 's'}
                  </Button>
                </div>
              )}

              {drawer === 'agent' && (
                <div
                  className="flex h-full flex-col gap-3 p-3.5 text-xs"
                  data-slot="deck-agent-panel"
                >
                  <div className="flex items-center justify-between border-b pb-2.5">
                    <div className="flex items-center gap-1.5 font-semibold">
                      <SparklesIcon className="size-3.5 text-muted-foreground" />
                      <span>
                        Slide Agent
                        {activeSlide ? ` · #${activeSlide.slideNumber}` : ''}
                      </span>
                    </div>
                    <Button
                      aria-label="Close agent panel"
                      onClick={() => setDrawer(null)}
                      size="icon-sm"
                      type="button"
                      variant="ghost"
                    >
                      <X className="size-3.5" />
                    </Button>
                  </div>

                  {(overflowPx > 0 || densityWarnings.length > 0) && (
                    <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-xs text-amber-800 dark:text-amber-200">
                      {overflowPx > 0 && (
                        <div>Overflow +{overflowPx}px past 16:9 stage.</div>
                      )}
                      {densityWarnings.map((warning) => (
                        <div key={warning}>{warning}</div>
                      ))}
                    </div>
                  )}

                  <div className="flex flex-wrap gap-1.5">
                    {[
                      'Tighten to 3 short bullets',
                      'Convert to KPI metrics',
                      'Add speaker notes',
                      ...(overflowPx > 0 ? ['Fix vertical overflow'] : []),
                    ].map((quickPrompt) => (
                      <button
                        className="rounded-full border px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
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
                    <textarea
                      aria-label="Ask Slide Agent"
                      className="min-h-20 w-full resize-none rounded-md border bg-background p-2 text-xs outline-none focus:border-primary"
                      onChange={(event) => setAgentPrompt(event.target.value)}
                      placeholder="Make this headline punchier or split into two columns..."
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
          )}
        </div>
      )}

      <DeckPresenter
        channelId={channelId}
        defaultShowNotes={presentState.showNotes}
        editor={editor}
        initialSlideId={activeSlide?.id}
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
