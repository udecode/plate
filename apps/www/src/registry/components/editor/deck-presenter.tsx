'use client';

import { cn } from 'cn';
import {
  ChevronLeft,
  ChevronRight,
  EyeOff,
  FileText,
  Grid2X2,
  Pause,
  Pencil,
  Play,
  RotateCcw,
  Scan,
  StickyNote,
  X,
} from 'lucide-react';
import {
  type BasePluginInput,
  type Editor,
  type EditorDocumentValue,
  type EditorLens,
  type EditorViewOptions,
  createEditorView,
} from 'platejs';
import { AuthoredPlugin, projectAuthoredDocument } from 'platejs/authored';
import {
  EditorContent,
  EditorRoot,
  useEditorSelector,
  useOptionalEditor,
} from 'platejs/react';
import { EditorStatic, renderStaticHtml } from 'platejs/static';
import * as React from 'react';
import { createPortal } from 'react-dom';

import { Button } from '@/components/ui/button';
import {
  BoardImageStaticKit,
  BoardStaticKit,
} from '@/registry/components/editor/board-static';
import {
  type DeckSlideLensOptions,
  type DeckSlideLensTarget,
  createDeckSlideLens,
  getDeckSlideKey,
} from '@/registry/components/editor/deck-lenses';
import {
  type DeckProjection,
  type DeckSlide,
  type ProjectDeckOptions,
  projectDeck,
} from '@/registry/components/editor/deck-projection';
import {
  escapeHtml,
  printHtmlDocument,
  readAppStyles,
  stripDarkClass,
} from '@/registry/components/editor/export-document-shell';
import { BaseEditorKit } from '@/registry/components/editor/plugins-static';

export const DEFAULT_DECK_PRESENTATION: readonly BasePluginInput[] = [
  ...BaseEditorKit,
  ...BoardStaticKit,
  ...BoardImageStaticKit,
];

export type DeckSyncMessage = Readonly<{
  blackout: boolean;
  senderId: string;
  seq?: number;
  slideId: string;
  ts: number;
}>;

export type DeckSyncChannel = Readonly<{
  close: () => void;
  publish: (state: Readonly<{ blackout: boolean; slideId: string }>) => void;
  subscribe: (
    listener: (state: Readonly<{ blackout: boolean; slideId: string }>) => void
  ) => () => void;
}>;

export type PrintDeckOptions = ProjectDeckOptions &
  Readonly<{
    includeNotes?: boolean;
    presentation?: readonly BasePluginInput[];
    projection?: 'accepted' | 'proposed';
  }>;

/**
 * Class overrides for a projected slide: the slide box, its padded content
 * box, and the static document root. A `staticClassName` replaces the default
 * document typography, so a custom presentation owns its own type scale.
 */
export type DeckSlideClassNames = Readonly<{
  contentClassName?: string;
  slideClassName?: string;
  staticClassName?: string;
}>;

export type DeckSlideRenderMode = 'live' | 'static';

export type DeckSlideViewOptions = DeckSlideLensOptions &
  Readonly<{
    authored?: EditorViewOptions['authored'];
    projection?: 'accepted' | 'proposed';
  }>;

export type DeckLiveSlideProps = DeckSlideClassNames &
  Readonly<{
    authored?: EditorViewOptions['authored'];
    className?: string;
    editable?: boolean;
    editor: Editor;
    options?: ProjectDeckOptions;
    presentation?: readonly BasePluginInput[];
    projection?: 'accepted' | 'proposed';
    slide: DeckSlide;
  }>;

export type DeckPresenterProps = DeckSlideClassNames &
  Readonly<{
    channelId?: string;
    className?: string;
    editable?: boolean;
    editor?: Editor;
    initialSlideId?: string;
    mode?: DeckSlideRenderMode;
    onOpenChange: (open: boolean) => void;
    open: boolean;
    options?: ProjectDeckOptions;
    presentation?: readonly BasePluginInput[];
    projection?: 'accepted' | 'proposed';
  }>;

const PRINT_STAGE_WIDTH = 1280;
const PRINT_STAGE_HEIGHT = 720;

const DEFAULT_SLIDE_TYPOGRAPHY_CLASS_NAME =
  'prose max-w-none text-2xl leading-relaxed [&_h1]:text-5xl [&_h1]:font-bold [&_h2]:text-4xl [&_h2]:font-semibold [&_p]:text-2xl [&_li]:text-2xl';
const DEFAULT_LIVE_SLIDE_CARD_CLASS_NAME =
  '[&_table]:my-4 [&_table]:w-full [&_table]:overflow-hidden [&_table]:rounded-xl [&_table]:border [&_table]:bg-card/80 [&_table]:text-lg [&_pre]:my-4 [&_pre]:rounded-xl [&_pre]:border [&_pre]:bg-muted/60 [&_pre]:text-base [&_.katex-display]:my-4 [&_.katex-display]:rounded-xl [&_.katex-display]:border [&_.katex-display]:bg-card/70 [&_.katex-display]:p-4';

function isValidSyncMessage(value: unknown): value is DeckSyncMessage {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }

  const record = value as Record<string, unknown>;

  return (
    typeof record.blackout === 'boolean' &&
    typeof record.senderId === 'string' &&
    record.senderId.length > 0 &&
    typeof record.slideId === 'string' &&
    typeof record.ts === 'number' &&
    Number.isFinite(record.ts)
  );
}

/**
 * Create a same-origin presenter/audience sync channel using `BroadcastChannel`
 * with `localStorage` fallback and loop prevention. Never throws in SSR or
 * restricted browser storage environments.
 */
export function createDeckSyncChannel(channelId: string): DeckSyncChannel {
  const senderId = `${Date.now().toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 10)}`;
  const channelName = `deck:${channelId}`;
  const storageKey = `deck-sync:${channelId}`;
  const listeners = new Set<
    (state: Readonly<{ blackout: boolean; slideId: string }>) => void
  >();
  let closed = false;
  let lastAppliedTs = 0;
  let nextSeq = 0;
  const lastSeqBySender = new Map<string, number>();

  const emitIfFresh = (raw: unknown) => {
    if (closed || !isValidSyncMessage(raw)) return;
    if (raw.senderId === senderId || raw.ts < lastAppliedTs) return;
    if (typeof raw.seq === 'number' && Number.isFinite(raw.seq)) {
      const seenSeq = lastSeqBySender.get(raw.senderId);

      if (seenSeq !== undefined && raw.seq <= seenSeq) return;
      lastSeqBySender.set(raw.senderId, raw.seq);
    }

    lastAppliedTs = raw.ts;

    const payload = { blackout: raw.blackout, slideId: raw.slideId };

    for (const listener of listeners) {
      listener(payload);
    }
  };

  let bc: BroadcastChannel | null = null;

  if (typeof BroadcastChannel !== 'undefined') {
    try {
      bc = new BroadcastChannel(channelName);
      bc.addEventListener('message', (event) => {
        emitIfFresh(event.data);
      });
    } catch {
      bc = null;
    }
  }

  const onStorage = (event: StorageEvent) => {
    if (event.key !== storageKey || !event.newValue) return;

    try {
      emitIfFresh(JSON.parse(event.newValue));
    } catch {
      // Ignore malformed cross-tab payloads.
    }
  };

  if (typeof window !== 'undefined') {
    try {
      window.addEventListener('storage', onStorage);
    } catch {
      // Ignore environments without storage events.
    }
  }

  return {
    close: () => {
      if (closed) return;
      closed = true;
      listeners.clear();
      try {
        bc?.close();
      } catch {
        // Ignore close errors.
      }
      if (typeof window !== 'undefined') {
        try {
          window.removeEventListener('storage', onStorage);
        } catch {
          // Ignore cleanup errors.
        }
      }
    },
    publish: (state) => {
      if (closed) return;

      nextSeq += 1;
      const message: DeckSyncMessage = {
        blackout: state.blackout,
        senderId,
        seq: nextSeq,
        slideId: state.slideId,
        ts: Date.now(),
      };

      try {
        // BroadcastChannel.postMessage takes one argument (not Window.postMessage).
        // oxlint-disable-next-line unicorn/require-post-message-target-origin
        bc?.postMessage(message);
      } catch {
        // Ignore channel post errors.
      }
      if (typeof window !== 'undefined') {
        try {
          window.localStorage.setItem(storageKey, JSON.stringify(message));
        } catch {
          // Ignore quota or private-browsing storage errors.
        }
      }
    },
    subscribe: (listener) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
  };
}

function projectDocumentForDeck(
  raw: EditorDocumentValue,
  hasPendingAuthored: boolean,
  editor: Editor,
  projection: 'accepted' | 'proposed'
): EditorDocumentValue {
  if (!hasPendingAuthored) {
    return raw;
  }

  const result = projectAuthoredDocument(raw, { editor, projection });

  if (!result.ok) {
    const detail = result.diagnostics.map((d) => d.message).join('; ');

    throw new Error(
      `Cannot project deck with pending authored changes (${
        detail || 'refused'
      }).`
    );
  }

  return result.document;
}

function resolveProjectedEditorDocument(
  editor: Editor,
  projection: 'accepted' | 'proposed'
): EditorDocumentValue {
  const raw = editor.read.value();
  const authored = editor.plugin(AuthoredPlugin);
  const hasPendingAuthored =
    authored.installed && authored.read.changes({ limit: 1 }).items.length > 0;

  return projectDocumentForDeck(raw, hasPendingAuthored, editor, projection);
}

/**
 * Project the editor's live document into deck slides, resolving pending
 * authored changes first, so embedded and full-screen decks share one
 * projection.
 */
export function projectEditorDeck(
  editor: Editor,
  options?: ProjectDeckOptions,
  projection: 'accepted' | 'proposed' = 'accepted'
): DeckProjection {
  return projectDeck(
    resolveProjectedEditorDocument(editor, projection),
    options
  );
}

function hasAuthoredRead(
  editor: Editor
): editor is Editor &
  Readonly<{ read: Editor['read'] & { authored: unknown } }> {
  return editor.plugin(AuthoredPlugin).installed;
}

/**
 * Create a live bidirectional Plite `#4` lens view for one projected slide
 * directly over `editor`, without cloning slide blocks. When `editor` has
 * pending `AuthoredPlugin` changes and no explicit `authored` option is passed,
 * defaults to an audience-safe `preview` view so unapproved suggestions never
 * leak into the slide.
 */
export function createDeckSlideView(
  editor: Editor,
  slide: DeckSlide | DeckSlideLensTarget,
  options: DeckSlideViewOptions = {}
): Editor {
  const {
    authored: authoredOption,
    projection = 'accepted',
    ...lensOptions
  } = options;
  const authoredPlugin = editor.plugin(AuthoredPlugin);
  const hasPendingAuthored =
    authoredPlugin.installed &&
    authoredPlugin.read.changes({ limit: 1 }).items.length > 0;
  const authored =
    authoredOption ??
    (hasPendingAuthored ? { preview: projection } : undefined);
  const lens = createDeckSlideLens(slide, lensOptions);

  if (authored && hasAuthoredRead(editor)) {
    return createEditorView(editor, {
      authored,
      lens,
      ...(lensOptions.readOnly ? { readOnly: true } : {}),
    });
  }

  return createEditorView(editor, {
    lens,
    ...(lensOptions.readOnly ? { readOnly: true } : {}),
  });
}

/**
 * Memoize a slide's Plite `#4` `EditorLens` keyed by its stable slide identity
 * (`getDeckSlideKey`) so typing or inserting blocks inside the slide preserves
 * the mounted `<EditorRoot>` view, focus, and caret.
 */
export function useDeckSlideLens(
  slide: DeckSlide | DeckSlideLensTarget | null,
  options?: DeckSlideLensOptions
): EditorLens | null {
  const slideKey = slide ? getDeckSlideKey(slide) : null;
  const kind = slide?.kind;
  const isFullSlide = Boolean(slide && 'source' in slide);
  const anchorBlockId = slide
    ? isFullSlide
      ? (slide as DeckSlide).source.anchorBlockId
      : (slide as DeckSlideLensTarget).anchorBlockId
    : undefined;
  const boardRootKey = slide
    ? isFullSlide
      ? (slide as DeckSlide).source.boardRootKey
      : (slide as DeckSlideLensTarget).boardRootKey
    : undefined;
  const documentSlideIndex = slide
    ? isFullSlide
      ? (slide as DeckSlide).source.documentSlideIndex
      : (slide as DeckSlideLensTarget).documentSlideIndex
    : undefined;
  const frameId = slide
    ? isFullSlide
      ? (slide as DeckSlide).source.frameId
      : (slide as DeckSlideLensTarget).frameId
    : undefined;
  const slideIndex = slide
    ? isFullSlide
      ? (slide as DeckSlide).index
      : (slide as DeckSlideLensTarget).slideIndex
    : undefined;
  const excludedBoardsKey = slide
    ? ((isFullSlide
        ? (slide as DeckSlide).source.excludedBoardRootKeys
        : (slide as DeckSlideLensTarget).excludedBoardRootKeys
      )?.join('\u0000') ?? '')
    : '';
  const fallbackBlockIdsKey =
    slide && !anchorBlockId
      ? ((isFullSlide
          ? (slide as DeckSlide).source.blockIds
          : (slide as DeckSlideLensTarget).blockIds
        )?.join('\u0000') ?? '')
      : '';

  return React.useMemo(() => {
    if (!slideKey || !kind) return null;
    const excludedBoardRootKeys = excludedBoardsKey
      ? excludedBoardsKey.split('\u0000')
      : undefined;
    const blockIds = fallbackBlockIdsKey
      ? fallbackBlockIdsKey.split('\u0000')
      : undefined;

    return createDeckSlideLens(
      {
        ...(anchorBlockId ? { anchorBlockId } : {}),
        ...(blockIds ? { blockIds } : {}),
        ...(boardRootKey ? { boardRootKey } : {}),
        ...(documentSlideIndex !== undefined ? { documentSlideIndex } : {}),
        ...(excludedBoardRootKeys ? { excludedBoardRootKeys } : {}),
        ...(frameId ? { frameId } : {}),
        kind,
        ...(slideIndex !== undefined ? { slideIndex } : {}),
      },
      options
    );
  }, [
    anchorBlockId,
    boardRootKey,
    documentSlideIndex,
    excludedBoardsKey,
    fallbackBlockIdsKey,
    frameId,
    kind,
    options,
    slideIndex,
    slideKey,
  ]);
}

function formatSlideFramePrintStyles(slide: DeckSlide): Readonly<{
  boxStyle: string;
  stageStyle: string;
}> {
  const scale = Math.min(
    PRINT_STAGE_WIDTH / slide.stageSize.width,
    PRINT_STAGE_HEIGHT / slide.stageSize.height
  );
  const scaledWidth = Math.round(slide.stageSize.width * scale);
  const scaledHeight = Math.round(slide.stageSize.height * scale);

  return {
    boxStyle: `width:${scaledWidth}px;height:${scaledHeight}px;position:relative;overflow:hidden;flex:none;`,
    stageStyle: `width:${slide.stageSize.width}px;height:${
      slide.stageSize.height
    }px;transform:scale(${scale.toFixed(6)});transform-origin:top left;`,
  };
}

/**
 * Render each audience slide via `renderStaticHtml` into a hidden iframe using
 * `@page { size: 1280px 720px; margin: 0; }` and invoke the browser print dialog.
 */
export async function printDeck(
  editor: Editor,
  options: PrintDeckOptions = {}
): Promise<boolean> {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return false;
  }

  const projectionMode = options.projection ?? 'accepted';
  const presentation = options.presentation ?? DEFAULT_DECK_PRESENTATION;
  const includeNotes = options.includeNotes ?? false;
  const doc = resolveProjectedEditorDocument(editor, projectionMode);
  const deck = projectDeck(doc, options);

  if (deck.slides.length === 0) return false;

  const renderedSlides: string[] = [];

  for (const slide of deck.slides) {
    const html = await renderStaticHtml(editor, {
      document: slide.document as unknown as EditorDocumentValue,
      presentation,
      projection: projectionMode,
    });
    const noteMarkup =
      includeNotes && slide.notesText.trim().length > 0
        ? `<aside class="deck-print-notes">${escapeHtml(
            slide.notesText
          )}</aside>`
        : '';
    const inner = (() => {
      if (slide.kind !== 'frame') {
        return `<div class="deck-doc-stage">${html.data}</div>`;
      }

      const { boxStyle, stageStyle } = formatSlideFramePrintStyles(slide);

      return `<div class="deck-frame-viewport"><div class="deck-frame-box" style="${boxStyle}"><div class="deck-frame-stage" style="${stageStyle}">${html.data}</div></div></div>`;
    })();

    renderedSlides.push(
      `<section class="deck-print-slide" data-slide-id="${escapeHtml(
        slide.id
      )}">${inner}${noteMarkup}</section>`
    );
  }

  const ownerDoc = editor.api.dom.resolveWindow()?.document ?? document;
  const printBodyClass = escapeHtml(stripDarkClass(ownerDoc.body.className));
  const styles = readAppStyles(ownerDoc);
  const printHtml = [
    '<!DOCTYPE html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8" />',
    `<title>${escapeHtml(deck.title)}</title>`,
    styles,
    '<style>',
    `@page { size: ${PRINT_STAGE_WIDTH}px ${PRINT_STAGE_HEIGHT}px; margin: 0; }`,
    'html, body { margin: 0; padding: 0; background: #ffffff; color: #111827; color-scheme: light; }',
    `.deck-print-slide { position: relative; width: ${PRINT_STAGE_WIDTH}px; height: ${PRINT_STAGE_HEIGHT}px; box-sizing: border-box; overflow: hidden; break-after: page; page-break-after: always; display: flex; flex-direction: column; justify-content: center; background: #ffffff; }`,
    '.deck-print-slide:last-child { break-after: auto; page-break-after: auto; }',
    '.deck-doc-stage { padding: 56px 72px; width: 100%; height: 100%; box-sizing: border-box; overflow: hidden; }',
    '.deck-frame-viewport { position: relative; width: 100%; height: 100%; overflow: hidden; display: flex; align-items: center; justify-content: center; }',
    '.deck-frame-stage { position: relative; overflow: hidden; flex: none; }',
    '.deck-print-notes { position: absolute; left: 32px; right: 32px; bottom: 16px; border-top: 1px solid #d1d5db; padding-top: 8px; font-size: 12px; color: #4b5563; white-space: pre-wrap; background: rgba(255,255,255,0.92); }',
    '</style>',
    '</head>',
    `<body${printBodyClass ? ` class="${printBodyClass}"` : ''}>`,
    ...renderedSlides,
    '</body>',
    '</html>',
  ].join('\n');

  return await printHtmlDocument(printHtml, {
    ownerDocument: ownerDoc,
    readyTimeoutMs: 1500,
  });
}

function formatElapsed(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;

  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function isInteractiveTarget(target: EventTarget | null, key: string): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;

  const tag = target.tagName;

  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;

  if (
    (key === ' ' || key === 'Enter') &&
    (tag === 'BUTTON' ||
      tag === 'A' ||
      target.getAttribute('role') === 'button')
  ) {
    return true;
  }

  return false;
}

/**
 * Live bidirectional slide surface backed by a Plite `#4` `EditorLens`. Renders
 * the host editor's real live Plate plugins (tables, code blocks, ink, math,
 * columns, callouts, boards) directly from canonical document blocks so edits
 * sync both ways in real time without cloning.
 */
export function DeckLiveSlide({
  authored,
  className,
  editable = true,
  editor,
  options,
  presentation = DEFAULT_DECK_PRESENTATION,
  projection = 'accepted',
  slide,
  staticClassName,
}: DeckLiveSlideProps) {
  const editorReadOnly = useEditorSelector(
    editor,
    (current) => current.read.view.isReadOnly(),
    { dependsOn: 'readOnly' }
  );
  const hasPendingAuthored = useEditorSelector(editor, (current) => {
    if (authored) return false;

    const plugin = current.plugin(AuthoredPlugin);

    return (
      plugin.installed && plugin.read.changes({ limit: 1 }).items.length > 0
    );
  });

  const effectiveAuthored = React.useMemo<
    EditorViewOptions['authored'] | undefined
  >(
    () =>
      authored ?? (hasPendingAuthored ? { preview: projection } : undefined),
    [authored, hasPendingAuthored, projection]
  );

  const isPreviewOnly = Boolean(
    effectiveAuthored &&
    'preview' in effectiveAuthored &&
    effectiveAuthored.preview
  );
  const effectiveReadOnly = !editable || editorReadOnly || isPreviewOnly;
  const requiresStaticFallback =
    slide.kind === 'frame' ||
    Boolean(slide.source.hasNestedRedactions && !editable);

  const lensOptions = React.useMemo<DeckSlideLensOptions>(
    () => ({
      ...options,
      ...(effectiveReadOnly ? { readOnly: true } : {}),
    }),
    [effectiveReadOnly, options]
  );
  const slideLens = useDeckSlideLens(
    requiresStaticFallback ? null : slide,
    lensOptions
  );

  const slideEditor = React.useMemo(() => {
    if (!slideLens) return null;
    if (!effectiveAuthored || !hasAuthoredRead(editor)) return editor;

    return createEditorView(editor, {
      authored: effectiveAuthored,
      lens: slideLens,
      ...(effectiveReadOnly ? { readOnly: true } : {}),
    });
  }, [editor, effectiveAuthored, effectiveReadOnly, slideLens]);

  if (requiresStaticFallback || !slideLens || !slideEditor) {
    return (
      <EditorStatic
        className={cn(
          staticClassName === undefined &&
            slide.kind === 'document' &&
            DEFAULT_SLIDE_TYPOGRAPHY_CLASS_NAME,
          staticClassName,
          className
        )}
        document={slide.document as unknown as EditorDocumentValue}
        editor={editor}
        presentation={presentation}
      />
    );
  }

  return (
    <DeckLiveSlideEditor
      className={cn(
        'size-full outline-none',
        staticClassName === undefined &&
          slide.kind === 'document' &&
          cn(
            DEFAULT_SLIDE_TYPOGRAPHY_CLASS_NAME,
            DEFAULT_LIVE_SLIDE_CARD_CLASS_NAME
          ),
        staticClassName,
        className
      )}
      editor={slideEditor}
      lens={effectiveAuthored ? undefined : slideLens}
      readOnly={effectiveReadOnly}
      slideId={slide.id}
      slideNumber={slide.slideNumber}
    />
  );
}

/**
 * Parents re-project the deck on every commit, so each keystroke hands
 * `DeckLiveSlide` a new `slide` object. This editor reads its blocks through
 * the lens and is memoized on primitives, so it skips those renders. The label
 * uses the slide number because a title label changes with every keystroke in
 * the heading.
 */
function DeckLiveSlideEditorContent({
  className,
  editor,
  lens,
  readOnly,
  slideId,
  slideNumber,
}: {
  className: string;
  editor: Editor;
  lens: EditorLens | undefined;
  readOnly: boolean;
  slideId: string;
  slideNumber: number;
}) {
  return (
    <EditorRoot
      editor={editor}
      lens={lens}
      primary={false}
      readOnly={readOnly}
      suppressInstanceWarning
    >
      <EditorContent
        aria-label={`Slide ${slideNumber}`}
        className={className}
        data-deck-live-slide={slideId}
        data-deck-slide-mode="live"
        data-deck-slide-writable={readOnly ? 'false' : 'true'}
        disableDefaultStyles
        readOnly={readOnly}
      />
    </EditorRoot>
  );
}

const DeckLiveSlideEditor = React.memo(DeckLiveSlideEditorContent);

/**
 * One projected slide scaled to fit its viewport. Defaults to `mode="live"`
 * using a bidirectional Plite `#4` `EditorLens` over live Plate plugins; pass
 * `mode="static"` for non-interactive thumbnails (overview grid, next preview).
 */
export function DeckSlideCanvas({
  className,
  contentClassName,
  editable = true,
  editor,
  mode = 'live',
  options,
  presentation,
  projection = 'accepted',
  slide,
  slideClassName,
  staticClassName,
}: DeckSlideClassNames &
  Readonly<{
    className?: string;
    editable?: boolean;
    editor: Editor;
    mode?: DeckSlideRenderMode;
    options?: ProjectDeckOptions;
    presentation: readonly BasePluginInput[];
    projection?: 'accepted' | 'proposed';
    slide: DeckSlide;
  }>) {
  const viewportRef = React.useRef<HTMLDivElement>(null);
  const [scale, setScale] = React.useState(1);

  React.useLayoutEffect(() => {
    const el = viewportRef.current;

    if (!el) return undefined;

    const update = () => {
      const rect = el.getBoundingClientRect();

      if (rect.width <= 0 || rect.height <= 0) return;
      const next = Math.min(
        rect.width / slide.stageSize.width,
        rect.height / slide.stageSize.height
      );

      setScale(Number.isFinite(next) && next > 0 ? next : 1);
    };

    update();

    if (typeof ResizeObserver === 'undefined') return undefined;

    const observer = new ResizeObserver(update);

    observer.observe(el);

    return () => observer.disconnect();
  }, [slide.stageSize.height, slide.stageSize.width]);

  return (
    <div
      className={cn(
        'relative flex size-full items-center justify-center overflow-hidden',
        className
      )}
      ref={viewportRef}
    >
      <div
        className={cn(
          'relative overflow-hidden rounded-lg border bg-background text-foreground shadow-2xl',
          slideClassName
        )}
        data-deck-slide-kind={slide.kind}
        data-deck-slide-mode={mode}
        data-slide-id={slide.id}
        style={{
          height: slide.stageSize.height * scale,
          width: slide.stageSize.width * scale,
        }}
      >
        <div
          className={cn(
            'relative overflow-hidden',
            slide.kind === 'document' && 'box-border p-14',
            contentClassName
          )}
          style={{
            height: slide.stageSize.height,
            transform: `scale(${scale})`,
            transformOrigin: 'top left',
            width: slide.stageSize.width,
          }}
        >
          {mode === 'live' ? (
            <DeckLiveSlide
              editable={editable}
              editor={editor}
              options={options}
              presentation={presentation}
              projection={projection}
              slide={slide}
              staticClassName={staticClassName}
            />
          ) : (
            <EditorStatic
              className={cn(
                staticClassName === undefined &&
                  slide.kind === 'document' &&
                  DEFAULT_SLIDE_TYPOGRAPHY_CLASS_NAME,
                staticClassName
              )}
              document={slide.document as unknown as EditorDocumentValue}
              editor={editor}
              presentation={presentation}
            />
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Full-screen live presentation overlay over headings, `horizontalRule`,
 * columns, and isolated `boardFrame` slides backed by Plite `#4` bidirectional
 * lenses with live editing, speaker notes, overview grid, blackout curtain,
 * timer, BroadcastChannel sync, and 16:9 slide print.
 */
export function DeckPresenter({
  channelId,
  className,
  contentClassName,
  editable = true,
  editor: editorProp,
  initialSlideId,
  mode = 'live',
  onOpenChange,
  open,
  options,
  presentation = DEFAULT_DECK_PRESENTATION,
  projection = 'accepted',
  slideClassName,
  staticClassName,
}: DeckPresenterProps) {
  const contextEditor = useOptionalEditor();
  const editor = editorProp ?? contextEditor;

  if (!open || !editor || typeof document === 'undefined') return null;

  return (
    <DeckPresenterModal
      channelId={channelId}
      className={className}
      editable={editable}
      editor={editor}
      initialSlideId={initialSlideId}
      mode={mode}
      slideClassNames={{ contentClassName, slideClassName, staticClassName }}
      onOpenChange={onOpenChange}
      options={options}
      presentation={presentation}
      projection={projection}
    />
  );
}

function DeckPresenterModal({
  channelId,
  className,
  editable,
  editor,
  initialSlideId,
  mode,
  onOpenChange,
  options,
  presentation,
  projection,
  slideClassNames,
}: Readonly<{
  channelId?: string;
  className?: string;
  editable: boolean;
  editor: Editor;
  initialSlideId?: string;
  mode: DeckSlideRenderMode;
  onOpenChange: (open: boolean) => void;
  options?: ProjectDeckOptions;
  presentation: readonly BasePluginInput[];
  projection: 'accepted' | 'proposed';
  slideClassNames: DeckSlideClassNames;
}>) {
  const editorValue = useEditorSelector(editor, (current) =>
    current.read.value()
  );
  const editorReadOnly = useEditorSelector(
    editor,
    (current) => current.read.view.isReadOnly(),
    { dependsOn: 'readOnly' }
  );
  const hasPendingAuthored = useEditorSelector(editor, (current) => {
    const authored = current.plugin(AuthoredPlugin);

    return (
      authored.installed && authored.read.changes({ limit: 1 }).items.length > 0
    );
  });
  const [liveEditingEnabled, setLiveEditingEnabled] = React.useState(editable);
  const canEditLive = mode === 'live' && !editorReadOnly && !hasPendingAuthored;
  const isStageEditable = canEditLive && liveEditingEnabled;

  const { deck, projectionError } = React.useMemo(() => {
    try {
      const projected = projectDocumentForDeck(
        editorValue,
        hasPendingAuthored,
        editor,
        projection
      );

      return {
        deck: projectDeck(projected, options),
        projectionError: null as string | null,
      };
    } catch (error) {
      return {
        deck: {
          slides: [],
          stats: {
            extractedNoteCount: 0,
            hiddenSlideCount: 0,
            strippedOffFrameShapeCount: 0,
            totalSourceSlides: 0,
          },
          title: options?.title ?? 'Presentation',
        },
        projectionError:
          error instanceof Error
            ? error.message
            : 'Unable to project slides for this document.',
      };
    }
  }, [editor, editorValue, hasPendingAuthored, options, projection]);

  const [selectedSlideId, setSelectedSlideId] = React.useState<string | null>(
    null
  );
  const [showNotes, setShowNotes] = React.useState(false);
  const [showOverview, setShowOverview] = React.useState(false);
  const [blackout, setBlackout] = React.useState(false);
  const [isFullscreen, setIsFullscreen] = React.useState(false);
  const [timerRunning, setTimerRunning] = React.useState(true);
  const [elapsedSeconds, setElapsedSeconds] = React.useState(0);
  const [printError, setPrintError] = React.useState<string | null>(null);

  const dialogRef = React.useRef<HTMLDialogElement>(null);
  const fullscreenRef = React.useRef<HTMLDivElement>(null);
  const previousFocusRef = React.useRef<HTMLElement | null>(null);
  const syncRef = React.useRef<DeckSyncChannel | null>(null);

  const activeIndex = React.useMemo(() => {
    if (deck.slides.length === 0) return -1;

    const targetId = selectedSlideId ?? initialSlideId ?? deck.slides[0]?.id;
    const found = deck.slides.findIndex((slide) => slide.id === targetId);

    return found === -1 ? 0 : found;
  }, [deck.slides, initialSlideId, selectedSlideId]);

  const activeSlide =
    activeIndex >= 0 ? (deck.slides[activeIndex] ?? null) : null;
  const nextSlide =
    activeIndex >= 0 && activeIndex + 1 < deck.slides.length
      ? (deck.slides[activeIndex + 1] ?? null)
      : null;

  React.useEffect(() => {
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;

    const dialog = dialogRef.current;

    if (dialog) {
      if (typeof dialog.showModal === 'function') {
        if (!dialog.open) {
          try {
            dialog.showModal();
          } catch {
            dialog.setAttribute('open', '');
          }
        }
      } else {
        dialog.setAttribute('open', '');
      }
      dialog.focus();
    }

    return () => {
      if (dialog?.open && typeof dialog.close === 'function') {
        dialog.close();
      }
      previousFocusRef.current?.focus();
    };
  }, []);

  React.useEffect(() => {
    if (!timerRunning) return undefined;

    const handle = window.setInterval(() => {
      setElapsedSeconds((prev) => prev + 1);
    }, 1000);

    return () => window.clearInterval(handle);
  }, [timerRunning]);

  React.useEffect(() => {
    if (!channelId) return undefined;

    const channel = createDeckSyncChannel(channelId);

    syncRef.current = channel;
    const unsubscribe = channel.subscribe((state) => {
      setBlackout(state.blackout);
      if (state.slideId) setSelectedSlideId(state.slideId);
    });

    return () => {
      unsubscribe();
      channel.close();
      syncRef.current = null;
    };
  }, [channelId]);

  React.useEffect(() => {
    const fullscreenNode = fullscreenRef.current;
    const onFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };

    document.addEventListener('fullscreenchange', onFullscreenChange);

    return () => {
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      if (fullscreenNode && document.fullscreenElement === fullscreenNode) {
        void document.exitFullscreen?.().catch(() => {});
      }
    };
  }, []);

  const navigateTo = React.useCallback(
    (nextIndex: number, nextBlackout = blackout) => {
      if (deck.slides.length === 0) return;
      const clamped = Math.max(0, Math.min(deck.slides.length - 1, nextIndex));
      const slide = deck.slides[clamped];

      if (!slide) return;

      if (nextBlackout !== blackout) {
        setBlackout(nextBlackout);
      }
      setSelectedSlideId(slide.id);
      syncRef.current?.publish({ blackout: nextBlackout, slideId: slide.id });
    },
    [blackout, deck.slides]
  );

  const toggleBlackout = React.useCallback(() => {
    const next = !blackout;

    setBlackout(next);
    if (activeSlide) {
      syncRef.current?.publish({ blackout: next, slideId: activeSlide.id });
    }
  }, [activeSlide, blackout]);

  const toggleFullscreen = React.useCallback(() => {
    if (typeof document === 'undefined') return;

    if (document.fullscreenElement) {
      void document.exitFullscreen?.().catch(() => {});
    } else {
      void fullscreenRef.current?.requestFullscreen?.().catch(() => {});
    }
  }, []);

  const handleEscape = React.useCallback(() => {
    if (typeof document !== 'undefined' && document.fullscreenElement) {
      void document.exitFullscreen?.().catch(() => {});
    } else if (showOverview) {
      setShowOverview(false);
    } else if (blackout) {
      toggleBlackout();
    } else {
      onOpenChange(false);
    }
  }, [blackout, onOpenChange, showOverview, toggleBlackout]);

  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === 'Escape' &&
        !event.isComposing &&
        event.target instanceof HTMLElement &&
        event.target.isContentEditable
      ) {
        event.preventDefault();
        event.target.blur();
        dialogRef.current?.focus();

        return;
      }

      if (
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.isComposing ||
        isInteractiveTarget(event.target, event.key)
      ) {
        return;
      }

      switch (event.key) {
        case 'ArrowDown':
        case 'ArrowRight':
        case 'PageDown':
        case ' ':
        case 'n':
        case 'N': {
          event.preventDefault();
          setBlackout(false);
          navigateTo(activeIndex + 1, false);
          break;
        }
        case 'ArrowLeft':
        case 'ArrowUp':
        case 'PageUp':
        case 'p':
        case 'P': {
          event.preventDefault();
          setBlackout(false);
          navigateTo(activeIndex - 1, false);
          break;
        }
        case 'Home': {
          event.preventDefault();
          setBlackout(false);
          navigateTo(0, false);
          break;
        }
        case 'End': {
          event.preventDefault();
          setBlackout(false);
          navigateTo(deck.slides.length - 1, false);
          break;
        }
        case 's':
        case 'S': {
          event.preventDefault();
          setShowNotes((prev) => !prev);
          break;
        }
        case 'o':
        case 'O':
        case 'g':
        case 'G': {
          event.preventDefault();
          setShowOverview((prev) => !prev);
          break;
        }
        case 'b':
        case 'B':
        case '.': {
          event.preventDefault();
          toggleBlackout();
          break;
        }
        case 'f':
        case 'F': {
          event.preventDefault();
          toggleFullscreen();
          break;
        }
        case 'Escape': {
          event.preventDefault();
          handleEscape();
          break;
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);

    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activeIndex,
    deck.slides.length,
    handleEscape,
    navigateTo,
    toggleBlackout,
    toggleFullscreen,
  ]);

  const progressPct =
    deck.slides.length > 0 ? ((activeIndex + 1) / deck.slides.length) * 100 : 0;

  return createPortal(
    <dialog
      aria-label={deck.title}
      aria-modal="true"
      className={cn(
        'fixed inset-0 z-50 m-0 size-full max-h-none max-w-none border-0 bg-zinc-950 p-0 text-zinc-100 outline-none backdrop:bg-black/80',
        className
      )}
      data-slot="deck-presenter"
      onCancel={(event) => {
        event.preventDefault();
        handleEscape();
      }}
      ref={dialogRef}
      tabIndex={-1}
    >
      <div
        className="flex size-full flex-col bg-zinc-950 text-zinc-100"
        ref={fullscreenRef}
      >
        <div className="flex h-12 shrink-0 items-center justify-between border-b border-zinc-800 px-4">
          <div className="flex items-center gap-3">
            <span className="max-w-[28ch] truncate text-sm font-medium text-zinc-200">
              {activeSlide?.title ?? deck.title}
            </span>
            {activeSlide && (
              <span className="rounded bg-zinc-800 px-2 py-0.5 text-xs text-zinc-300 tabular-nums">
                {activeIndex + 1} / {deck.slides.length}
              </span>
            )}
            {activeSlide?.kind === 'frame' && (
              <span className="rounded bg-blue-500/20 px-2 py-0.5 text-xs text-blue-300">
                Board frame
              </span>
            )}
          </div>

          <div className="flex items-center gap-1">
            {mode === 'live' && activeSlide?.kind !== 'frame' && (
              <Button
                aria-label="Toggle live slide editing"
                aria-pressed={isStageEditable}
                className="text-zinc-200 hover:bg-zinc-800 hover:text-white"
                data-slot="deck-live-edit-toggle"
                disabled={!canEditLive}
                onClick={() => setLiveEditingEnabled((prev) => !prev)}
                size="sm"
                type="button"
                variant="ghost"
              >
                <Pencil className="mr-1.5 size-4" />
                {isStageEditable ? 'Live edit' : 'Locked'}
              </Button>
            )}
            <Button
              aria-label="Toggle speaker notes"
              aria-pressed={showNotes}
              className="text-zinc-200 hover:bg-zinc-800 hover:text-white"
              onClick={() => setShowNotes((prev) => !prev)}
              size="sm"
              type="button"
              variant="ghost"
            >
              <StickyNote className="mr-1.5 size-4" />
              Notes
            </Button>
            <Button
              aria-label="Toggle slide overview"
              aria-pressed={showOverview}
              className="text-zinc-200 hover:bg-zinc-800 hover:text-white"
              onClick={() => setShowOverview((prev) => !prev)}
              size="sm"
              type="button"
              variant="ghost"
            >
              <Grid2X2 className="mr-1.5 size-4" />
              Overview
            </Button>
            <Button
              aria-label="Toggle blackout"
              aria-pressed={blackout}
              className="text-zinc-200 hover:bg-zinc-800 hover:text-white"
              onClick={toggleBlackout}
              size="sm"
              type="button"
              variant="ghost"
            >
              <EyeOff className="size-4" />
            </Button>
            <Button
              aria-label="Print slides"
              className="text-zinc-200 hover:bg-zinc-800 hover:text-white"
              onClick={() => {
                setPrintError(null);
                void printDeck(editor, {
                  ...options,
                  presentation,
                  projection,
                }).catch((error: unknown) => {
                  setPrintError(
                    error instanceof Error
                      ? error.message
                      : 'Unable to print slides.'
                  );
                });
              }}
              size="sm"
              type="button"
              variant="ghost"
            >
              <FileText className="size-4" />
            </Button>
            <Button
              aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
              aria-pressed={isFullscreen}
              className="text-zinc-200 hover:bg-zinc-800 hover:text-white"
              onClick={toggleFullscreen}
              size="sm"
              type="button"
              variant="ghost"
            >
              <Scan className="size-4" />
            </Button>
            <Button
              aria-label="Exit presentation"
              className="text-zinc-200 hover:bg-zinc-800 hover:text-white"
              onClick={() => onOpenChange(false)}
              size="sm"
              type="button"
              variant="ghost"
            >
              <X className="size-4" />
            </Button>
          </div>
        </div>

        <div className="h-0.5 w-full bg-zinc-900">
          <div
            className="h-full bg-blue-500 transition-[width] duration-200"
            style={{ width: `${progressPct}%` }}
          />
        </div>

        {printError && (
          <div
            className="flex items-center justify-between border-b border-red-900/60 bg-red-950/70 px-4 py-1.5 text-xs text-red-200"
            role="alert"
          >
            <span>{printError}</span>
            <button
              className="ml-4 underline hover:text-white"
              onClick={() => setPrintError(null)}
              type="button"
            >
              Dismiss
            </button>
          </div>
        )}

        <div className="relative flex min-h-0 flex-1 overflow-hidden">
          {showOverview ? (
            <div
              className="grid size-full auto-rows-max grid-cols-1 gap-4 overflow-y-auto p-6 sm:grid-cols-2 lg:grid-cols-3"
              data-slot="deck-overview"
            >
              {deck.slides.map((slide, idx) => (
                <button
                  className={cn(
                    'group flex flex-col overflow-hidden rounded-lg border text-left transition-colors',
                    idx === activeIndex
                      ? 'border-blue-500 ring-2 ring-blue-500/40'
                      : 'border-zinc-800 hover:border-zinc-600'
                  )}
                  key={slide.id}
                  onClick={() => {
                    navigateTo(idx);
                    setShowOverview(false);
                  }}
                  type="button"
                >
                  <div className="aspect-video w-full bg-zinc-900 p-2">
                    <DeckSlideCanvas
                      editor={editor}
                      mode="static"
                      presentation={presentation}
                      slide={slide}
                      {...slideClassNames}
                    />
                  </div>
                  <div className="flex items-center justify-between bg-zinc-900/90 px-3 py-2 text-xs text-zinc-300">
                    <span className="truncate font-medium">{slide.title}</span>
                    <span className="ml-2 shrink-0 text-zinc-500 tabular-nums">
                      {slide.slideNumber}
                    </span>
                  </div>
                </button>
              ))}
            </div>
          ) : (
            <>
              <div className="relative flex min-w-0 flex-1 flex-col p-6">
                {activeSlide ? (
                  <DeckSlideCanvas
                    editable={isStageEditable}
                    editor={editor}
                    mode={mode}
                    options={options}
                    presentation={presentation}
                    projection={projection}
                    slide={activeSlide}
                    {...slideClassNames}
                  />
                ) : (
                  <div
                    className="flex size-full items-center justify-center px-6 text-center text-sm text-zinc-400"
                    role={projectionError ? 'alert' : undefined}
                  >
                    {projectionError ?? 'No visible slides in this document.'}
                  </div>
                )}

                {blackout && (
                  <button
                    className="absolute inset-0 z-10 flex size-full items-center justify-center border-0 bg-black text-xs text-zinc-500"
                    data-slot="deck-blackout"
                    onClick={toggleBlackout}
                    type="button"
                  >
                    Screen blacked out. Press B or click to resume.
                  </button>
                )}
              </div>

              {showNotes && (
                <aside
                  aria-label="Speaker notes"
                  className="flex w-80 shrink-0 flex-col border-l border-zinc-800 bg-zinc-900/95 p-4 lg:w-96"
                  data-slot="deck-speaker-notes"
                >
                  <div className="mb-3 flex items-center justify-between border-b border-zinc-800 pb-3">
                    <span className="font-mono text-lg text-zinc-100 tabular-nums">
                      {formatElapsed(elapsedSeconds)}
                    </span>
                    <div className="flex items-center gap-1">
                      <Button
                        aria-label={
                          timerRunning ? 'Pause timer' : 'Resume timer'
                        }
                        className="text-zinc-300 hover:bg-zinc-800"
                        onClick={() => setTimerRunning((prev) => !prev)}
                        size="icon-sm"
                        type="button"
                        variant="ghost"
                      >
                        {timerRunning ? (
                          <Pause className="size-3.5" />
                        ) : (
                          <Play className="size-3.5" />
                        )}
                      </Button>
                      <Button
                        aria-label="Reset timer"
                        className="text-zinc-300 hover:bg-zinc-800"
                        onClick={() => setElapsedSeconds(0)}
                        size="icon-sm"
                        type="button"
                        variant="ghost"
                      >
                        <RotateCcw className="size-3.5" />
                      </Button>
                    </div>
                  </div>

                  <div className="min-h-0 flex-1 overflow-y-auto">
                    <div className="mb-1.5 text-xs font-semibold tracking-wide text-zinc-400 uppercase">
                      Speaker notes
                    </div>
                    {activeSlide?.notesText ? (
                      <p className="text-sm leading-relaxed whitespace-pre-wrap text-zinc-100">
                        {activeSlide.notesText}
                      </p>
                    ) : (
                      <p className="text-sm text-zinc-500 italic">
                        No speaker notes for this slide.
                      </p>
                    )}
                  </div>

                  {nextSlide && (
                    <div className="mt-4 border-t border-zinc-800 pt-3">
                      <div className="mb-1.5 text-xs font-semibold tracking-wide text-zinc-400 uppercase">
                        Next: {nextSlide.title}
                      </div>
                      <div className="aspect-video w-full overflow-hidden rounded border border-zinc-800 bg-zinc-950 p-1">
                        <DeckSlideCanvas
                          editor={editor}
                          mode="static"
                          presentation={presentation}
                          slide={nextSlide}
                          {...slideClassNames}
                        />
                      </div>
                    </div>
                  )}
                </aside>
              )}
            </>
          )}
        </div>

        <div className="flex h-12 shrink-0 items-center justify-between border-t border-zinc-800 px-4 text-xs text-zinc-400">
          <div className="hidden items-center gap-3 sm:flex">
            <span>← / → navigate</span>
            <span>S notes</span>
            <span>O overview</span>
            <span>B blackout</span>
            <span>F fullscreen</span>
            <span>Esc exit</span>
          </div>
          <div className="flex items-center gap-2">
            <Button
              aria-label="Previous slide"
              className="text-zinc-200 hover:bg-zinc-800"
              disabled={activeIndex <= 0}
              onClick={() => navigateTo(activeIndex - 1, false)}
              size="sm"
              type="button"
              variant="ghost"
            >
              <ChevronLeft className="mr-1 size-4" />
              Prev
            </Button>
            <Button
              aria-label="Next slide"
              className="text-zinc-200 hover:bg-zinc-800"
              disabled={
                activeIndex < 0 || activeIndex >= deck.slides.length - 1
              }
              onClick={() => navigateTo(activeIndex + 1, false)}
              size="sm"
              type="button"
              variant="ghost"
            >
              Next
              <ChevronRight className="ml-1 size-4" />
            </Button>
          </div>
        </div>
      </div>
    </dialog>,
    document.body
  );
}
