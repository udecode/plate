'use client';

import {
  ChevronLeftIcon,
  ChevronRightIcon,
  Maximize2Icon,
  PlusIcon,
  PresentationIcon,
  QuoteIcon,
  XIcon,
} from 'lucide-react';
import type { EditorDocumentValue } from 'platejs';
import { EditorContent, EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';
import { createPortal } from 'react-dom';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';

import { BasicNodesKit } from './basic-nodes';

export type AgentSlide = Readonly<{
  document: EditorDocumentValue;
  id: string;
  notes: string;
  subtitle: string;
  title: string;
}>;

export type ArtifactSlidesState = Readonly<{
  activeId: string;
  slides: readonly AgentSlide[];
}>;

const p = (id: string, text: string) => ({
  children: [{ text }],
  id,
  type: 'paragraph',
});

const h = (id: string, text: string) => ({
  children: [{ text }],
  id,
  level: 2,
  type: 'heading',
});

export const INITIAL_AGENT_SLIDES: readonly AgentSlide[] = [
  {
    document: {
      children: [
        h('s1-h', 'Q4 Workspace Sync Launch'),
        p(
          's1-p1',
          'Replacing nightly batch exports with two-way real-time workspace sync for every Business team.'
        ),
        p(
          's1-p2',
          'Target ship date: December 12 · 42 pilot accounts · <4s p95 hydration on 50k+ row workspaces.'
        ),
      ],
    },
    id: 'slide-1',
    notes:
      'Open with the customer pain: stale nightly exports broke finance & ops reviews.',
    subtitle: 'Executive summary',
    title: 'Q4 Workspace Sync Launch',
  },
  {
    document: {
      children: [
        h('s2-h', 'Live Two-Way Architecture'),
        p(
          's2-p1',
          'Plate SyncPlugin connects over WebSockets to per-document Cloudflare Durable Objects with SQLite WORM audit.'
        ),
        p(
          's2-p2',
          'Agents act through scoped MCP tools in propose-only mode so every edit stays reviewable and rewindable.'
        ),
      ],
    },
    id: 'slide-2',
    notes: 'Highlight fail-closed auth and private cross-tenant share links.',
    subtitle: 'Architecture',
    title: 'Live Two-Way Architecture',
  },
  {
    document: {
      children: [
        h('s3-h', 'Pricing & Rollout Guardrails'),
        p(
          's3-p1',
          'Team: $18/seat annual · Growth: $29/seat · Business: $59/seat with Managed Policy & WORM audit.'
        ),
        p(
          's3-p2',
          'Wave 3 unlocks self-serve Business teams only after five consecutive days under 4s p95 hydration.'
        ),
      ],
    },
    id: 'slide-3',
    notes:
      'Tie directly back to the live pricing calculator block and sheets model.',
    subtitle: 'Go-to-market',
    title: 'Pricing & Rollout Guardrails',
  },
];

export function createInitialArtifactSlidesState(): ArtifactSlidesState {
  return {
    activeId: INITIAL_AGENT_SLIDES[0].id,
    slides: structuredClone(INITIAL_AGENT_SLIDES),
  };
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const textOf = (node: unknown): string => {
  if (!isRecord(node)) return '';
  if (typeof node.text === 'string') return node.text;
  return Array.isArray(node.children) ? node.children.map(textOf).join('') : '';
};

/** Text of the first heading in a slide document, or `null` without one. */
const firstHeadingText = (document: EditorDocumentValue): string | null => {
  const heading = document.children.find(
    (node) => isRecord(node) && node.type === 'heading'
  );
  return heading === undefined ? null : textOf(heading).trim();
};

const normalizeSlide = (raw: unknown): AgentSlide | null => {
  if (!isRecord(raw) || typeof raw.id !== 'string' || !raw.id) return null;
  const { document } = raw;
  if (!isRecord(document) || !Array.isArray(document.children)) return null;
  if (document.children.length === 0) return null;
  const str = (value: unknown) => (typeof value === 'string' ? value : '');

  return {
    document: structuredClone(document) as EditorDocumentValue,
    id: raw.id,
    notes: str(raw.notes),
    subtitle: str(raw.subtitle),
    title: str(raw.title),
  };
};

/**
 * Validates a persisted `{ slides, activeId? }` payload. Returns `null` when
 * no slide survives, so callers fall back to the starter deck.
 */
export function normalizeArtifactSlidesState(
  raw: unknown
): ArtifactSlidesState | null {
  if (!isRecord(raw) || !Array.isArray(raw.slides)) return null;
  const seen = new Set<string>();
  const slides: AgentSlide[] = [];

  for (const item of raw.slides) {
    const slide = normalizeSlide(item);
    if (!slide || seen.has(slide.id)) continue;
    seen.add(slide.id);
    slides.push(slide);
  }
  if (slides.length === 0) return null;

  const activeId =
    typeof raw.activeId === 'string' && seen.has(raw.activeId)
      ? raw.activeId
      : slides[0].id;

  return { activeId, slides };
}

type SlidePreviewBlock = Readonly<{
  heading: boolean;
  key: string;
  text: string;
}>;

/** Text blocks a filmstrip thumbnail can draw; the frame clips the rest. */
const previewBlocks = (
  slideId: string,
  document: EditorDocumentValue
): SlidePreviewBlock[] =>
  document.children.slice(0, 6).flatMap((node, index) => {
    const text = textOf(node).trim();
    if (!text) return [];
    return [
      {
        heading: isRecord(node) && node.type === 'heading',
        key:
          isRecord(node) && typeof node.id === 'string'
            ? node.id
            : `${slideId}-${index}`,
        text,
      },
    ];
  });

/**
 * Fixed 16:9 slide. All type and spacing inside is in `cqw` of this frame, so
 * the editor, the filmstrip and Present mode lay a slide out identically at
 * any width, and content can never stretch the frame off its ratio.
 */
function SlideFrame({
  children,
  className,
  counter,
  subtitle,
}: {
  readonly children: React.ReactNode;
  readonly className?: string;
  readonly counter: string;
  readonly subtitle: string;
}) {
  return (
    <div
      className={cn(
        'relative aspect-video w-full min-w-0 shrink-0 overflow-hidden rounded-xl border bg-card @container',
        className
      )}
      data-slot="slide-frame"
    >
      <div className="absolute inset-0 flex flex-col p-[5.5cqw]">
        <div className="mb-[2.4cqw] flex shrink-0 items-center justify-between gap-[2cqw] text-[length:max(0.5625rem,1.8cqw)] leading-[1.25] text-muted-foreground">
          <span className="min-w-0 truncate font-medium tracking-wider uppercase">
            {subtitle}
          </span>
          <span className="shrink-0 font-mono tabular-nums">{counter}</span>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          {children}
        </div>
      </div>
    </div>
  );
}

function SlideThumbnail({
  number,
  selected,
  slide,
  total,
}: {
  readonly number: number;
  readonly selected: boolean;
  readonly slide: AgentSlide;
  readonly total: number;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        'relative block aspect-video w-full min-w-0 overflow-hidden rounded-md border bg-card shadow-xs transition-colors @container',
        selected
          ? 'border-primary/70 ring-2 ring-primary/40'
          : 'group-hover:border-foreground/25'
      )}
    >
      <span className="absolute inset-0 flex flex-col p-[5.5cqw]">
        <span className="mb-[2.4cqw] flex shrink-0 items-center justify-between gap-[2cqw] text-[1.8cqw] leading-[1.25] text-muted-foreground">
          <span className="min-w-0 truncate font-medium tracking-wider uppercase">
            {slide.subtitle}
          </span>
          <span className="shrink-0 font-mono tabular-nums">
            {number} / {total}
          </span>
        </span>
        {previewBlocks(slide.id, slide.document).map((block) => (
          <span
            className={cn(
              'block py-[0.5cqw] break-words',
              block.heading
                ? 'mb-[1.6cqw] text-[5cqw] leading-[1.15] font-semibold tracking-tight text-foreground'
                : 'text-[2.6cqw] leading-[1.45] text-foreground/90'
            )}
            key={block.key}
          >
            {block.text}
          </span>
        ))}
      </span>
    </span>
  );
}

function SlideEditorStage({
  document,
  onChange,
  readOnly = false,
  title,
}: {
  readonly document: EditorDocumentValue;
  readonly onChange?: (next: EditorDocumentValue) => void;
  readonly readOnly?: boolean;
  readonly title: string;
}) {
  const editor = useCreateEditor({
    initialValue: document,
    plugins: [...BasicNodesKit],
  });

  return (
    <EditorRoot
      editor={editor}
      onValueChange={
        onChange ? ({ value }) => onChange(structuredClone(value)) : undefined
      }
    >
      <EditorContent
        aria-label={`Slide: ${title}`}
        className="min-h-full min-w-0 text-[2.6cqw] leading-[1.45] text-foreground/90 outline-none [&_[data-editor-node=element]]:py-[0.5cqw] [&_h1]:mt-0 [&_h1]:mb-[1.6cqw] [&_h1]:text-[6cqw] [&_h1]:leading-[1.1] [&_h1]:text-foreground [&_h2]:mt-0 [&_h2]:mb-[1.6cqw] [&_h2]:text-[5cqw] [&_h2]:leading-[1.15] [&_h2]:text-foreground [&_h3]:mt-[1cqw] [&_h3]:mb-[1cqw] [&_h3]:text-[3.4cqw] [&_h3]:leading-[1.2] [&_h3]:text-foreground"
        readOnly={readOnly}
      />
    </EditorRoot>
  );
}

function SlidePresenter({
  activeIndex,
  deckTitle,
  onClose,
  onStep,
  slide,
  total,
}: {
  readonly activeIndex: number;
  readonly deckTitle: string;
  readonly onClose: () => void;
  readonly onStep: (delta: -1 | 1) => void;
  readonly slide: AgentSlide;
  readonly total: number;
}) {
  return (
    <Dialog onOpenChange={(open) => !open && onClose()} open>
      <DialogContent
        aria-describedby={undefined}
        className="inset-0 top-0 left-0 flex h-dvh max-w-none translate-x-0 translate-y-0 flex-col gap-4 rounded-none border-0 p-4 shadow-none data-[state=closed]:zoom-out-100 data-[state=open]:zoom-in-100 sm:max-w-none sm:p-10"
        onKeyDown={(event) => {
          if (event.key === 'ArrowRight' || event.key === ' ') {
            event.preventDefault();
            onStep(1);
          } else if (event.key === 'ArrowLeft') {
            event.preventDefault();
            onStep(-1);
          }
        }}
        showCloseButton={false}
      >
        <DialogTitle className="sr-only">{deckTitle} presenter</DialogTitle>
        <div className="flex min-w-0 items-center justify-between gap-3">
          <span className="min-w-0 truncate text-xs font-medium text-muted-foreground tabular-nums">
            {deckTitle} · Slide {activeIndex + 1} of {total}
          </span>
          <Button onClick={onClose} size="sm" type="button" variant="outline">
            <XIcon className="size-3.5" />
            Exit
          </Button>
        </div>
        <div className="[container-type:size] flex min-h-0 flex-1 items-center justify-center">
          <SlideFrame
            className="w-[min(100cqw,calc(100cqh*16/9))] max-w-5xl rounded-2xl shadow-lg"
            counter={`${activeIndex + 1} / ${total}`}
            subtitle={slide.subtitle}
          >
            <SlideEditorStage
              document={slide.document}
              key={slide.id}
              readOnly
              title={slide.title}
            />
          </SlideFrame>
        </div>
        <div className="flex items-center justify-center gap-2">
          <Button
            disabled={activeIndex === 0}
            onClick={() => onStep(-1)}
            size="sm"
            type="button"
            variant="outline"
          >
            <ChevronLeftIcon className="size-4" />
            Previous
          </Button>
          <Button
            disabled={activeIndex >= total - 1}
            onClick={() => onStep(1)}
            size="sm"
            type="button"
            variant="outline"
          >
            Next
            <ChevronRightIcon className="size-4" />
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Slide deck workspace: filmstrip rail, one live Plate stage per slide,
 * speaker notes and a full-screen presenter. Emits every edit through
 * `onChange` so a host can persist the deck.
 */
export function ArtifactSlidesWorkspace({
  className,
  headerTarget,
  initialState,
  onChange,
  onQuoteToChat,
  syncStatusSlot,
  title = 'Q4 Launch Deck',
}: Readonly<{
  className?: string;
  headerTarget?: HTMLElement | null;
  initialState?: ArtifactSlidesState;
  onChange?: (next: ArtifactSlidesState) => void;
  onQuoteToChat?: (text: string) => void;
  syncStatusSlot?: React.ReactNode;
  title?: string;
}>) {
  const [state, setState] = React.useState<ArtifactSlidesState>(
    () => initialState ?? createInitialArtifactSlidesState()
  );
  const [presenting, setPresenting] = React.useState(false);
  const notesId = React.useId();
  const emitted = React.useRef(state);
  const emit = React.useEffectEvent((next: ArtifactSlidesState) =>
    onChange?.(next)
  );

  React.useEffect(() => {
    if (emitted.current === state) return;
    emitted.current = state;
    emit(state);
  }, [state]);

  const { slides } = state;
  const activeIndex = Math.max(
    0,
    slides.findIndex((slide) => slide.id === state.activeId)
  );
  const activeSlide = slides[activeIndex];

  const setActiveId = (activeId: string) =>
    setState((current) =>
      current.activeId === activeId ? current : { ...current, activeId }
    );

  const step = (delta: -1 | 1) =>
    setState((current) => {
      const index = current.slides.findIndex((s) => s.id === current.activeId);
      const next = current.slides[index + delta];
      return next ? { ...current, activeId: next.id } : current;
    });

  const patchSlide = (id: string, patch: Partial<AgentSlide>) =>
    setState((current) => ({
      ...current,
      slides: current.slides.map((slide) =>
        slide.id === id ? { ...slide, ...patch } : slide
      ),
    }));

  const updateDocument = (id: string, document: EditorDocumentValue) => {
    const heading = firstHeadingText(document);
    patchSlide(id, heading ? { document, title: heading } : { document });
  };

  const addSlide = () => {
    const number = slides.length + 1;
    const id = `slide-${crypto.randomUUID()}`;
    const slide: AgentSlide = {
      document: {
        children: [
          h(`${id}-h`, `Slide ${number}`),
          p(`${id}-p`, 'Add key points or ask the agent to draft this slide.'),
        ],
      },
      id,
      notes: '',
      subtitle: `Section ${number}`,
      title: `Slide ${number}`,
    };
    setState((current) => ({
      activeId: id,
      slides: [...current.slides, slide],
    }));
  };

  if (!activeSlide) return null;

  const headerActions = (
    <>
      {syncStatusSlot}
      {onQuoteToChat ? (
        <Button
          aria-label="Cite slide"
          className="extend-touch-target h-7 gap-1 px-2 text-xs"
          onClick={() =>
            onQuoteToChat(
              `Tighten slide ${activeIndex + 1} ("${
                activeSlide.title
              }") into three crisp executive bullets.`
            )
          }
          size="sm"
          type="button"
          variant="ghost"
        >
          <QuoteIcon className="size-3.5" />
          <span className="hidden sm:inline">Cite slide</span>
        </Button>
      ) : null}
      <Button
        aria-label="Add slide"
        className="extend-touch-target h-7 gap-1 px-2 text-xs"
        onClick={addSlide}
        size="sm"
        type="button"
        variant="ghost"
      >
        <PlusIcon className="size-3.5" />
        <span className="hidden sm:inline">Add slide</span>
      </Button>
      <Button
        className="extend-touch-target h-7 gap-1 px-2.5 text-xs"
        onClick={() => setPresenting(true)}
        size="sm"
        type="button"
        variant="outline"
      >
        <Maximize2Icon className="size-3.5" />
        Present
      </Button>
    </>
  );

  return (
    <div
      className={cn('flex h-full min-h-0 flex-col bg-background', className)}
      data-slot="artifact-slides-pane"
    >
      {headerTarget === undefined ? (
        <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b px-3">
          <div className="flex min-w-0 items-center gap-2">
            <PresentationIcon className="size-4 shrink-0 text-muted-foreground" />
            <span className="truncate text-sm font-medium">{title}</span>
            <span className="hidden shrink-0 rounded-full border bg-muted/50 px-2 py-0.5 text-[11px] text-muted-foreground tabular-nums sm:inline-flex">
              {activeIndex + 1} / {slides.length}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {headerActions}
          </div>
        </div>
      ) : headerTarget ? (
        createPortal(headerActions, headerTarget)
      ) : null}

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden lg:flex-row">
        <nav
          aria-label="Slides"
          className="flex shrink-0 gap-1 overflow-x-auto overscroll-contain border-b bg-muted/20 p-2 sm:p-3 lg:w-44 lg:flex-col lg:overflow-x-hidden lg:overflow-y-auto lg:border-e lg:border-b-0"
        >
          {slides.map((slide, index) => {
            const selected = slide.id === activeSlide.id;
            return (
              <button
                aria-current={selected ? 'true' : undefined}
                aria-label={`Slide ${index + 1}: ${
                  slide.title || 'Untitled slide'
                }`}
                className="group flex w-32 shrink-0 items-start gap-1.5 rounded-lg p-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring lg:w-full"
                key={slide.id}
                onClick={() => setActiveId(slide.id)}
                type="button"
              >
                <span
                  className={cn(
                    'w-4 shrink-0 text-right font-mono text-[11px] leading-4 tabular-nums',
                    selected
                      ? 'font-semibold text-foreground'
                      : 'text-muted-foreground'
                  )}
                >
                  {index + 1}
                </span>
                <SlideThumbnail
                  number={index + 1}
                  selected={selected}
                  slide={slide}
                  total={slides.length}
                />
              </button>
            );
          })}
        </nav>

        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto overscroll-contain p-3 sm:p-4">
          <div className="mx-auto flex w-full max-w-3xl min-w-0 flex-col justify-start gap-3">
            <SlideFrame
              className="shadow-sm"
              counter={`${activeIndex + 1} / ${slides.length}`}
              subtitle={activeSlide.subtitle}
            >
              <SlideEditorStage
                document={activeSlide.document}
                key={activeSlide.id}
                onChange={(next) => updateDocument(activeSlide.id, next)}
                title={activeSlide.title}
              />
            </SlideFrame>

            <div className="flex flex-col gap-1.5 rounded-lg border bg-muted/20 p-2.5">
              <label
                className="text-xs font-medium text-muted-foreground"
                htmlFor={notesId}
              >
                Speaker notes
              </label>
              <textarea
                className="w-full resize-none rounded-md border bg-background px-2.5 py-1.5 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:text-base"
                id={notesId}
                onChange={(event) =>
                  patchSlide(activeSlide.id, { notes: event.target.value })
                }
                placeholder="Add presenter talking points…"
                rows={2}
                value={activeSlide.notes}
              />
            </div>
          </div>
        </div>
      </div>

      {presenting ? (
        <SlidePresenter
          activeIndex={activeIndex}
          deckTitle={title}
          onClose={() => setPresenting(false)}
          onStep={step}
          slide={activeSlide}
          total={slides.length}
        />
      ) : null}
    </div>
  );
}
