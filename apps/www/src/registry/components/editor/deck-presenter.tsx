'use client';

import { cn } from 'cn';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  Grid2X2,
  Keyboard,
  Layers,
  Lightbulb,
  MousePointer2,
  Palette,
  Pause,
  Pencil,
  Play,
  RotateCcw,
  Scan,
  Sparkles,
  StickyNote,
  TriangleAlert,
  Undo2,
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
  DECK_THEMES,
  type DeckProjection,
  type DeckSlide,
  type DeckThemeName,
  type DeckThemeTokens,
  type ProjectDeckOptions,
  deckThemeToCssVars,
  getNextDeckTheme,
  isDeckThemeName,
  projectDeck,
  resolveDeckTheme,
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

export type DeckCurtainMode = 'black' | 'none' | 'white';

export type DeckSlideTransition = 'fade' | 'none' | 'slide';

export type DeckStepRevealMode = 'auto' | 'none';

export type DeckSlideAiContext = Readonly<{
  overflowPx: number;
  slide: DeckSlide;
  slideIndex: number;
  theme: DeckThemeName | DeckThemeTokens;
  totalSlides: number;
}>;

export type DeckSyncState = Readonly<{
  blackout: boolean;
  curtain?: DeckCurtainMode;
  slideId: string;
  step?: number;
}>;

export type DeckSyncMessage = Readonly<{
  blackout: boolean;
  curtain?: DeckCurtainMode;
  kind?: 'request-state' | 'state';
  senderId: string;
  seq?: number;
  slideId: string;
  step?: number;
  ts: number;
}>;

export type DeckSyncChannel = Readonly<{
  close: () => void;
  onRequestState?: (listener: () => void) => () => void;
  publish: (state: DeckSyncState) => void;
  requestState?: () => void;
  subscribe: (listener: (state: DeckSyncState) => void) => () => void;
}>;

export type PrintDeckOptions = ProjectDeckOptions &
  Readonly<{
    includeNotes?: boolean;
    presentation?: readonly BasePluginInput[];
    projection?: 'accepted' | 'proposed';
    theme?: DeckThemeName | DeckThemeTokens;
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
    onRequestSlideAi?: (context: DeckSlideAiContext) => Promise<void> | void;
    open: boolean;
    options?: ProjectDeckOptions;
    presentation?: readonly BasePluginInput[];
    presenterUrl?: string;
    projection?: 'accepted' | 'proposed';
    stepReveal?: DeckStepRevealMode;
    theme?: DeckThemeName | DeckThemeTokens;
    transition?: DeckSlideTransition;
  }>;

const PRINT_STAGE_WIDTH = 1280;
const PRINT_STAGE_HEIGHT = 720;

const DEFAULT_SLIDE_TYPOGRAPHY_CLASS_NAME =
  'prose max-w-none [font-family:var(--deck-font-body,inherit)] text-[length:var(--deck-body-size,1.5rem)] leading-relaxed [&_h1]:[font-family:var(--deck-font-heading,inherit)] [&_h1]:text-[length:var(--deck-hero-size,3.25rem)] [&_h1]:font-bold [&_h1]:tracking-tight [&_h2]:[font-family:var(--deck-font-heading,inherit)] [&_h2]:text-4xl [&_h2]:font-semibold [&_p]:text-[length:var(--deck-body-size,1.5rem)] [&_li]:text-[length:var(--deck-body-size,1.5rem)] [&_a]:text-[color:var(--deck-accent,inherit)]';
const DEFAULT_LIVE_SLIDE_CARD_CLASS_NAME =
  '[&_table]:my-4 [&_table]:w-full [&_table]:overflow-hidden [&_table]:rounded-[var(--deck-radius,0.75rem)] [&_table]:border [&_table]:border-[color:var(--deck-border,var(--border))] [&_table]:bg-[color:var(--deck-surface,var(--card))] [&_table]:text-lg [&_pre]:my-4 [&_pre]:rounded-[var(--deck-radius,0.75rem)] [&_pre]:border [&_pre]:border-[color:var(--deck-border,var(--border))] [&_pre]:bg-[color:var(--deck-code-bg,var(--muted))] [&_pre]:text-base [&_.katex-display]:my-4 [&_.katex-display]:rounded-[var(--deck-radius,0.75rem)] [&_.katex-display]:border [&_.katex-display]:bg-[color:var(--deck-surface,var(--card))] [&_.katex-display]:p-4';

function isValidCurtain(value: unknown): value is DeckCurtainMode {
  return value === 'black' || value === 'none' || value === 'white';
}

function isValidSyncMessage(value: unknown): value is DeckSyncMessage {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }

  const record = value as Record<string, unknown>;

  if (record.kind === 'request-state') {
    return (
      typeof record.senderId === 'string' &&
      record.senderId.length > 0 &&
      typeof record.ts === 'number' &&
      Number.isFinite(record.ts)
    );
  }

  return (
    typeof record.blackout === 'boolean' &&
    (record.curtain === undefined || isValidCurtain(record.curtain)) &&
    (record.step === undefined ||
      (typeof record.step === 'number' && Number.isFinite(record.step))) &&
    typeof record.senderId === 'string' &&
    record.senderId.length > 0 &&
    typeof record.slideId === 'string' &&
    typeof record.ts === 'number' &&
    Number.isFinite(record.ts)
  );
}

/**
 * Create a same-origin presenter/audience sync channel using `BroadcastChannel`
 * with `localStorage` fallback, late-join `request-state` handshake, and loop
 * prevention. Never throws in SSR or restricted browser storage environments.
 */
export function createDeckSyncChannel(channelId: string): DeckSyncChannel {
  const senderId = `${Date.now().toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 10)}`;
  const channelName = `deck:${channelId}`;
  const storageKey = `deck-sync:${channelId}`;
  const listeners = new Set<(state: DeckSyncState) => void>();
  const requestListeners = new Set<() => void>();
  let closed = false;
  let lastAppliedTs = 0;
  let nextSeq = 0;
  const lastSeqBySender = new Map<string, number>();

  const emitIfFresh = (raw: unknown) => {
    if (closed || !isValidSyncMessage(raw)) return;
    if (raw.senderId === senderId) return;

    if (raw.kind === 'request-state') {
      for (const listener of requestListeners) {
        listener();
      }

      return;
    }

    if (raw.ts < lastAppliedTs) return;
    if (typeof raw.seq === 'number' && Number.isFinite(raw.seq)) {
      const seenSeq = lastSeqBySender.get(raw.senderId);

      if (seenSeq !== undefined && raw.seq <= seenSeq) return;
      lastSeqBySender.set(raw.senderId, raw.seq);
    }

    lastAppliedTs = raw.ts;

    const payload: DeckSyncState = {
      blackout: raw.blackout,
      ...(raw.curtain !== undefined ? { curtain: raw.curtain } : {}),
      slideId: raw.slideId,
      ...(raw.step !== undefined ? { step: raw.step } : {}),
    };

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

  const post = (message: DeckSyncMessage) => {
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
  };

  return {
    close: () => {
      if (closed) return;
      closed = true;
      listeners.clear();
      requestListeners.clear();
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
    onRequestState: (listener) => {
      requestListeners.add(listener);

      return () => {
        requestListeners.delete(listener);
      };
    },
    publish: (state) => {
      if (closed) return;

      nextSeq += 1;
      post({
        blackout: state.blackout,
        ...(state.curtain !== undefined ? { curtain: state.curtain } : {}),
        kind: 'state',
        senderId,
        seq: nextSeq,
        slideId: state.slideId,
        ...(state.step !== undefined ? { step: state.step } : {}),
        ts: Date.now(),
      });
    },
    requestState: () => {
      if (closed) return;

      post({
        blackout: false,
        kind: 'request-state',
        senderId,
        slideId: '',
        ts: Date.now(),
      });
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
  const resolvedTheme = options.theme ? resolveDeckTheme(options.theme) : null;
  const isDarkTheme = options.theme === 'dark';
  const printBodyClass = escapeHtml(
    isDarkTheme
      ? `${stripDarkClass(ownerDoc.body.className)} dark`.trim()
      : stripDarkClass(ownerDoc.body.className)
  );
  const styles = readAppStyles(ownerDoc);
  const themeVarsCss = resolvedTheme
    ? `:root { ${Object.entries(deckThemeToCssVars(resolvedTheme))
        .map(([k, v]) => `${k}: ${v};`)
        .join(' ')} }`
    : '';
  const pageBg = resolvedTheme?.background ?? '#ffffff';
  const pageFg = resolvedTheme?.foreground ?? '#111827';
  const printHtml = [
    '<!DOCTYPE html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8" />',
    `<title>${escapeHtml(deck.title)}</title>`,
    styles,
    '<style>',
    themeVarsCss,
    `@page { size: ${PRINT_STAGE_WIDTH}px ${PRINT_STAGE_HEIGHT}px; margin: 0; }`,
    `html, body { margin: 0; padding: 0; background: ${pageBg}; color: ${pageFg}; color-scheme: ${isDarkTheme ? 'dark' : 'light'}; -webkit-print-color-adjust: exact; print-color-adjust: exact; }`,
    '*, *::before, *::after { animation-delay: -1s !important; animation-duration: 1ms !important; animation-iteration-count: 1 !important; animation-fill-mode: forwards !important; transition: none !important; }',
    `.deck-print-slide { position: relative; width: ${PRINT_STAGE_WIDTH}px; height: ${PRINT_STAGE_HEIGHT}px; box-sizing: border-box; overflow: hidden; break-after: page; page-break-after: always; display: flex; flex-direction: column; justify-content: center; background: ${pageBg}; color: ${pageFg}; font-family: ${resolvedTheme?.fontFamily ?? 'inherit'}; -webkit-print-color-adjust: exact; print-color-adjust: exact; }`,
    '.deck-print-slide:last-child { break-after: auto; page-break-after: auto; }',
    '.deck-doc-stage { padding: 56px 72px; width: 100%; height: 100%; box-sizing: border-box; overflow: hidden; }',
    '.deck-frame-viewport { position: relative; width: 100%; height: 100%; overflow: hidden; display: flex; align-items: center; justify-content: center; }',
    '.deck-frame-stage { position: relative; overflow: hidden; flex: none; }',
    `.deck-print-notes { position: absolute; left: 32px; right: 32px; bottom: 16px; border-top: 1px solid ${resolvedTheme?.border ?? '#d1d5db'}; padding-top: 8px; font-size: 12px; color: ${resolvedTheme?.mutedForeground ?? '#4b5563'}; white-space: pre-wrap; background: ${isDarkTheme ? 'rgba(9,9,11,0.92)' : 'rgba(255,255,255,0.92)'}; }`,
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

function prefersReducedMotion(): boolean {
  if (
    typeof window === 'undefined' ||
    typeof window.matchMedia !== 'function'
  ) {
    return false;
  }

  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function saveDataEnabled(): boolean {
  if (typeof navigator === 'undefined') return false;

  const conn = (
    navigator as Navigator & { connection?: { saveData?: boolean } }
  ).connection;

  return conn?.saveData === true;
}

const NON_STEPPABLE_SINGLE_TYPES = new Set([
  'board',
  'codeBlock',
  'code_block',
  'equation',
  'liveBlock',
  'table',
]);

/**
 * Count progressive step reveals for a document slide. Returns `0` for board
 * frames, title-only slides, or slides whose body is a single dense visual
 * block (code, table, equation, liveBlock) so stepping stays natural.
 */
export function countDeckSlideSteps(slide: DeckSlide): number {
  if (slide.kind !== 'document') return 0;

  const { children } = slide.document;

  if (children.length <= 2) return 0;

  const body = children.slice(1);

  if (
    body.length === 1 &&
    typeof body[0]?.type === 'string' &&
    NON_STEPPABLE_SINGLE_TYPES.has(body[0].type)
  ) {
    return 0;
  }

  return body.length;
}

function formatDurationBadge(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;

  if (mins === 0) return `${secs}s`;
  if (secs === 0) return `${mins}m`;

  return `${mins}m${secs}s`;
}

/**
 * One projected slide scaled to fit its viewport. Defaults to `mode="live"`
 * using a bidirectional Plite `#4` `EditorLens` over live Plate plugins; pass
 * `mode="static"` for non-interactive thumbnails (overview grid, next preview).
 * Hostless mounts (thumbnails, overview, print, or `Live edit`) always reveal
 * every block cleanly.
 */
export function DeckSlideCanvas({
  className,
  contentClassName,
  editable = true,
  editor,
  mode = 'live',
  onOverflowChange,
  options,
  presentation,
  projection = 'accepted',
  revealedStep,
  slide,
  slideClassName,
  staticClassName,
  theme,
}: DeckSlideClassNames &
  Readonly<{
    className?: string;
    editable?: boolean;
    editor: Editor;
    mode?: DeckSlideRenderMode;
    onOverflowChange?: (overflowPx: number) => void;
    options?: ProjectDeckOptions;
    presentation: readonly BasePluginInput[];
    projection?: 'accepted' | 'proposed';
    revealedStep?: number;
    slide: DeckSlide;
    theme?: DeckThemeName | DeckThemeTokens;
  }>) {
  const viewportRef = React.useRef<HTMLDivElement>(null);
  const stageContentRef = React.useRef<HTMLDivElement>(null);
  const [scale, setScale] = React.useState(1);
  const [overflowState, setOverflowState] = React.useState<{
    px: number;
    slideId: string;
  }>({ px: 0, slideId: '' });
  const overflowPx =
    mode === 'live' &&
    slide.kind === 'document' &&
    overflowState.slideId === slide.id
      ? overflowState.px
      : 0;

  const themeVars = React.useMemo(
    () => (theme ? deckThemeToCssVars(theme) : undefined),
    [theme]
  );
  const resolvedTheme = React.useMemo(
    () => (theme ? resolveDeckTheme(theme) : null),
    [theme]
  );
  const themeName = isDeckThemeName(theme) ? theme : undefined;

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

  // Measure vertical overflow of projected document slides on the 16:9 stage.
  React.useEffect(() => {
    if (mode !== 'live' || slide.kind !== 'document') {
      onOverflowChange?.(0);

      return undefined;
    }

    const stageEl = stageContentRef.current;

    if (!stageEl) return undefined;

    const measure = () => {
      const clientH = stageEl.clientHeight;
      const scrollH = stageEl.scrollHeight;
      const next =
        clientH > 0 && scrollH > 0
          ? (() => {
              const delta = Math.max(0, Math.round(scrollH - clientH));

              return delta > 4 ? delta : 0;
            })()
          : 0;

      setOverflowState((prev) =>
        prev.slideId === slide.id && prev.px === next
          ? prev
          : { px: next, slideId: slide.id }
      );
      onOverflowChange?.(next);
    };

    const raf =
      typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame(measure)
        : null;

    const ro =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(measure)
        : null;
    const mo =
      typeof MutationObserver !== 'undefined'
        ? new MutationObserver(measure)
        : null;

    ro?.observe(stageEl);
    mo?.observe(stageEl, {
      characterData: true,
      childList: true,
      subtree: true,
    });

    return () => {
      if (raf !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(raf);
      }
      ro?.disconnect();
      mo?.disconnect();
    };
  }, [mode, onOverflowChange, slide.id, slide.kind]);

  // Progressive step visibility on live audience slides; hostless/static/edit
  // mounts leave all blocks fully visible.
  React.useLayoutEffect(() => {
    const stageEl = stageContentRef.current;

    if (!stageEl) return;

    const editorRoot = stageEl.querySelector<HTMLElement>(
      '[data-deck-live-slide]'
    );

    if (!editorRoot) return;

    const blocks = Array.from(editorRoot.children).filter(
      (child): child is HTMLElement => child instanceof HTMLElement
    );
    const activeStepping =
      mode === 'live' &&
      !editable &&
      revealedStep !== undefined &&
      slide.kind === 'document' &&
      countDeckSlideSteps(slide) > 0;
    const reduced = prefersReducedMotion();

    for (let idx = 0; idx < blocks.length; idx += 1) {
      const blockEl = blocks[idx];

      if (!blockEl) continue;

      const hidden = activeStepping && idx > 0 && idx > revealedStep;

      if (hidden) {
        blockEl.setAttribute('data-deck-step-hidden', 'true');
        blockEl.style.opacity = '0';
        blockEl.style.visibility = 'hidden';
        blockEl.style.transition = reduced
          ? 'none'
          : 'opacity 180ms cubic-bezier(0, 0, 0.2, 1)';
      } else {
        blockEl.removeAttribute('data-deck-step-hidden');
        blockEl.style.opacity = '';
        blockEl.style.visibility = '';
        blockEl.style.transition =
          activeStepping && !reduced
            ? 'opacity 180ms cubic-bezier(0, 0, 0.2, 1)'
            : '';
      }
    }
  }, [editable, mode, revealedStep, slide]);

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
          'relative overflow-hidden border bg-background text-foreground shadow-2xl',
          themeName === 'dark' && 'dark',
          slideClassName
        )}
        data-deck-slide-kind={slide.kind}
        data-deck-slide-mode={mode}
        data-deck-theme={themeName}
        data-slide-id={slide.id}
        style={{
          ...(themeVars as React.CSSProperties | undefined),
          ...(resolvedTheme
            ? {
                backgroundColor: resolvedTheme.background,
                borderColor: resolvedTheme.border,
                borderRadius: `${resolvedTheme.radiusPx ?? 12}px`,
                color: resolvedTheme.foreground,
                fontFamily: resolvedTheme.fontFamily,
              }
            : { borderRadius: '0.5rem' }),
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
          ref={stageContentRef}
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

        {mode === 'live' && editable && overflowPx > 0 && (
          <div
            className="pointer-events-none absolute right-3 bottom-3 z-20 flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-950/85 px-2.5 py-1 text-[11px] font-medium text-amber-200 shadow-sm backdrop-blur-sm"
            data-slot="deck-overflow-badge"
            role="status"
          >
            <TriangleAlert className="size-3" />
            Overflow +{overflowPx}px
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Full-screen live presentation overlay over headings, `horizontalRule`,
 * columns, `LiveBlock`, and isolated `boardFrame` slides backed by Plite `#4`
 * bidirectional lenses with shared themes, live overflow guard, auto-hiding
 * control pill, digit slide jump, touch swipe, laser pointer, blackout/whiteout,
 * per-slide time budgets, step reveals, WAAPI transitions, inline AI proposal
 * review, BroadcastChannel sync, and theme-aware 16:9 slide print.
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
  onRequestSlideAi,
  open,
  options,
  presentation = DEFAULT_DECK_PRESENTATION,
  presenterUrl,
  projection = 'accepted',
  slideClassName,
  staticClassName,
  stepReveal = 'none',
  theme,
  transition = 'fade',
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
      initialStepReveal={stepReveal}
      initialTheme={theme}
      mode={mode}
      onOpenChange={onOpenChange}
      onRequestSlideAi={onRequestSlideAi}
      options={options}
      presentation={presentation}
      presenterUrl={presenterUrl}
      projection={projection}
      slideClassNames={{ contentClassName, slideClassName, staticClassName }}
      transition={transition}
    />
  );
}

const HUD_IDLE_MS = 2600;
const JUMP_FLUSH_MS = 1100;

function DeckSlidePreloadLayer({
  activeIndex,
  editor,
  presentation,
  slideClassNames,
  slides,
  theme,
}: Readonly<{
  activeIndex: number;
  editor: Editor;
  presentation: readonly BasePluginInput[];
  slideClassNames: DeckSlideClassNames;
  slides: readonly DeckSlide[];
  theme?: DeckThemeName | DeckThemeTokens;
}>) {
  const upcoming = React.useMemo(() => {
    if (saveDataEnabled() || activeIndex < 0) return [];

    return slides.slice(activeIndex + 1, activeIndex + 3);
  }, [activeIndex, slides]);

  if (upcoming.length === 0) return null;

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed top-0 -left-[9999px] h-px w-px overflow-hidden opacity-0"
      data-slot="deck-preload-layer"
    >
      {upcoming.map((slide) => (
        <DeckSlideCanvas
          editor={editor}
          key={slide.id}
          mode="static"
          presentation={presentation}
          slide={slide}
          theme={theme}
          {...slideClassNames}
        />
      ))}
    </div>
  );
}

function DeckPresenterModal({
  channelId,
  className,
  editable,
  editor,
  initialSlideId,
  initialStepReveal,
  initialTheme,
  mode,
  onOpenChange,
  onRequestSlideAi,
  options,
  presentation,
  presenterUrl,
  projection,
  slideClassNames,
  transition,
}: Readonly<{
  channelId?: string;
  className?: string;
  editable: boolean;
  editor: Editor;
  initialSlideId?: string;
  initialStepReveal: DeckStepRevealMode;
  initialTheme?: DeckThemeName | DeckThemeTokens;
  mode: DeckSlideRenderMode;
  onOpenChange: (open: boolean) => void;
  onRequestSlideAi?: (context: DeckSlideAiContext) => Promise<void> | void;
  options?: ProjectDeckOptions;
  presentation: readonly BasePluginInput[];
  presenterUrl?: string;
  projection: 'accepted' | 'proposed';
  slideClassNames: DeckSlideClassNames;
  transition: DeckSlideTransition;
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
  const [authoredPreviewMode, setAuthoredPreviewMode] = React.useState<
    'accepted' | 'proposed'
  >(projection);
  const effectiveProjection = hasPendingAuthored
    ? authoredPreviewMode
    : projection;
  const canEditLive = mode === 'live' && !editorReadOnly && !hasPendingAuthored;
  const isStageEditable = canEditLive && liveEditingEnabled;

  const [activeTheme, setActiveTheme] = React.useState<
    DeckThemeName | DeckThemeTokens | undefined
  >(initialTheme);
  const [stepRevealMode, setStepRevealMode] =
    React.useState<DeckStepRevealMode>(initialStepReveal);
  const [revealedStep, setRevealedStep] = React.useState(0);
  const [overflowPx, setOverflowPx] = React.useState(0);

  const { deck, projectionError } = React.useMemo(() => {
    try {
      const projected = projectDocumentForDeck(
        editorValue,
        hasPendingAuthored,
        editor,
        effectiveProjection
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
  }, [editor, editorValue, effectiveProjection, hasPendingAuthored, options]);

  const [selectedSlideId, setSelectedSlideId] = React.useState<string | null>(
    null
  );
  const [showNotes, setShowNotes] = React.useState(false);
  const [showOverview, setShowOverview] = React.useState(false);
  const [showHelp, setShowHelp] = React.useState(false);
  const [curtain, setCurtain] = React.useState<DeckCurtainMode>('none');
  const [laserEnabled, setLaserEnabled] = React.useState(false);
  const [laserPos, setLaserPos] = React.useState<{
    visible: boolean;
    x: number;
    y: number;
  }>({ visible: false, x: 0, y: 0 });
  const [isFullscreen, setIsFullscreen] = React.useState(false);
  const [timerRunning, setTimerRunning] = React.useState(true);
  const [elapsedSeconds, setElapsedSeconds] = React.useState(0);
  const [slideTimer, setSlideTimer] = React.useState<{
    elapsed: number;
    slideId: string;
  }>({ elapsed: 0, slideId: '' });
  const [printError, setPrintError] = React.useState<string | null>(null);
  const [hudIdle, setHudIdle] = React.useState(false);
  const [jumpBuffer, setJumpBuffer] = React.useState('');

  const dialogRef = React.useRef<HTMLDialogElement>(null);
  const fullscreenRef = React.useRef<HTMLDivElement>(null);
  const stageContainerRef = React.useRef<HTMLDivElement>(null);
  const stageAnimRef = React.useRef<HTMLDivElement>(null);
  const previousFocusRef = React.useRef<HTMLElement | null>(null);
  const syncRef = React.useRef<DeckSyncChannel | null>(null);
  const idleTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const jumpTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const touchStartRef = React.useRef<{ x: number; y: number } | null>(null);
  const prevSlideIndexRef = React.useRef<number>(-1);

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
  const activeStepTotal = React.useMemo(
    () =>
      activeSlide && stepRevealMode === 'auto' && !isStageEditable
        ? countDeckSlideSteps(activeSlide)
        : 0,
    [activeSlide, isStageEditable, stepRevealMode]
  );

  // Keep latest sync snapshot in a ref for `request-state` replies.
  const latestSyncRef = React.useRef<DeckSyncState>({
    blackout: false,
    curtain: 'none',
    slideId: '',
    step: 0,
  });

  React.useEffect(() => {
    latestSyncRef.current = {
      blackout: curtain === 'black',
      curtain,
      slideId: activeSlide?.id ?? '',
      step: revealedStep,
    };
  }, [activeSlide?.id, curtain, revealedStep]);

  const activeSlideId = activeSlide?.id ?? '';
  const slideElapsedSeconds =
    slideTimer.slideId === activeSlideId ? slideTimer.elapsed : 0;

  // Lightweight WAAPI slide transition when navigating between slides.
  React.useEffect(() => {
    const prev = prevSlideIndexRef.current;

    prevSlideIndexRef.current = activeIndex;

    if (
      prev === -1 ||
      prev === activeIndex ||
      transition === 'none' ||
      prefersReducedMotion()
    ) {
      return;
    }

    const el = stageAnimRef.current;

    if (!el || typeof el.animate !== 'function') return;

    const direction = activeIndex > prev ? 1 : -1;
    const keyframes =
      transition === 'slide'
        ? [
            {
              opacity: 0.25,
              transform: `translate3d(${direction * 40}px,0,0)`,
            },
            { opacity: 1, transform: 'translate3d(0,0,0)' },
          ]
        : [{ opacity: 0.2 }, { opacity: 1 }];

    try {
      el.animate(keyframes, {
        duration: 200,
        easing: 'cubic-bezier(0.2, 0, 0, 1)',
      });
    } catch {
      // Ignore Web Animations API errors in non-browser test runners.
    }
  }, [activeIndex, transition]);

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
      setSlideTimer((prev) => ({
        elapsed: prev.slideId === activeSlideId ? prev.elapsed + 1 : 1,
        slideId: activeSlideId,
      }));
    }, 1000);

    return () => window.clearInterval(handle);
  }, [activeSlideId, timerRunning]);

  React.useEffect(() => {
    const scheduleIdle = () => {
      if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
      idleTimerRef.current = setTimeout(() => {
        setHudIdle(true);
      }, HUD_IDLE_MS);
    };
    const onPointerActivity = () => {
      setHudIdle(false);
      scheduleIdle();
    };

    scheduleIdle();
    window.addEventListener('pointermove', onPointerActivity, {
      passive: true,
    });

    return () => {
      window.removeEventListener('pointermove', onPointerActivity);
      if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
      if (jumpTimerRef.current) clearTimeout(jumpTimerRef.current);
    };
  }, []);

  React.useEffect(() => {
    if (!channelId) return undefined;

    const channel = createDeckSyncChannel(channelId);

    syncRef.current = channel;
    const unsubscribe = channel.subscribe((state) => {
      const nextCurtain: DeckCurtainMode =
        state.curtain ?? (state.blackout ? 'black' : 'none');

      setCurtain(nextCurtain);
      if (state.slideId) setSelectedSlideId(state.slideId);
      if (state.step !== undefined) setRevealedStep(state.step);
    });
    const unsubRequest = channel.onRequestState?.(() => {
      if (latestSyncRef.current.slideId) {
        channel.publish(latestSyncRef.current);
      }
    });

    channel.requestState?.();

    return () => {
      unsubscribe();
      unsubRequest?.();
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
    (
      nextIndex: number,
      nextCurtain: DeckCurtainMode = curtain,
      nextStep?: number
    ) => {
      if (deck.slides.length === 0) return;
      const clamped = Math.max(0, Math.min(deck.slides.length - 1, nextIndex));
      const slide = deck.slides[clamped];

      if (!slide) return;

      const resolvedStep = nextStep ?? 0;

      if (nextCurtain !== curtain) {
        setCurtain(nextCurtain);
      }
      setSelectedSlideId(slide.id);
      setRevealedStep(resolvedStep);
      syncRef.current?.publish({
        blackout: nextCurtain === 'black',
        curtain: nextCurtain,
        slideId: slide.id,
        step: resolvedStep,
      });
    },
    [curtain, deck.slides]
  );

  const stepForward = React.useCallback(() => {
    if (activeStepTotal > 0 && revealedStep < activeStepTotal && activeSlide) {
      const next = revealedStep + 1;

      setCurtain('none');
      setRevealedStep(next);
      syncRef.current?.publish({
        blackout: false,
        curtain: 'none',
        slideId: activeSlide.id,
        step: next,
      });

      return;
    }

    navigateTo(activeIndex + 1, 'none', 0);
  }, [activeIndex, activeSlide, activeStepTotal, navigateTo, revealedStep]);

  const stepBackward = React.useCallback(() => {
    if (activeStepTotal > 0 && revealedStep > 0 && activeSlide) {
      const next = revealedStep - 1;

      setCurtain('none');
      setRevealedStep(next);
      syncRef.current?.publish({
        blackout: false,
        curtain: 'none',
        slideId: activeSlide.id,
        step: next,
      });

      return;
    }

    const prevIndex = Math.max(0, activeIndex - 1);
    const prevSlide = deck.slides[prevIndex];
    const prevSteps =
      prevSlide && stepRevealMode === 'auto' && !isStageEditable
        ? countDeckSlideSteps(prevSlide)
        : 0;

    navigateTo(prevIndex, 'none', prevSteps);
  }, [
    activeIndex,
    activeSlide,
    activeStepTotal,
    deck.slides,
    isStageEditable,
    navigateTo,
    revealedStep,
    stepRevealMode,
  ]);

  const toggleCurtain = React.useCallback(
    (modeTarget: 'black' | 'white') => {
      const next: DeckCurtainMode =
        curtain === modeTarget ? 'none' : modeTarget;

      setCurtain(next);
      if (activeSlide) {
        syncRef.current?.publish({
          blackout: next === 'black',
          curtain: next,
          slideId: activeSlide.id,
          step: revealedStep,
        });
      }
    },
    [activeSlide, curtain, revealedStep]
  );

  const cycleTheme = React.useCallback(() => {
    setActiveTheme((current) =>
      getNextDeckTheme(isDeckThemeName(current) ? current : 'minimal')
    );
  }, []);

  const decideAllAuthored = React.useCallback(
    (action: 'accept' | 'reject') => {
      const authored = editor.plugin(AuthoredPlugin);

      if (!authored.installed) return;
      const pending = authored.read.changes().items;

      if (pending.length === 0) return;

      editor.update((tx) => {
        tx.history.newBatch();
        tx.plugin(AuthoredPlugin).decide([{ action, changes: [...pending] }]);
      });
      setAuthoredPreviewMode('accepted');
    },
    [editor]
  );

  const toggleFullscreen = React.useCallback(() => {
    if (typeof document === 'undefined') return;

    if (document.fullscreenElement) {
      void document.exitFullscreen?.().catch(() => {});
    } else {
      void fullscreenRef.current?.requestFullscreen?.().catch(() => {});
    }
  }, []);

  const handleEscape = React.useCallback(() => {
    if (jumpBuffer) {
      setJumpBuffer('');
      if (jumpTimerRef.current) clearTimeout(jumpTimerRef.current);
    } else if (typeof document !== 'undefined' && document.fullscreenElement) {
      void document.exitFullscreen?.().catch(() => {});
    } else if (showHelp) {
      setShowHelp(false);
    } else if (showOverview) {
      setShowOverview(false);
    } else if (curtain !== 'none') {
      setCurtain('none');
      if (activeSlide) {
        syncRef.current?.publish({
          blackout: false,
          curtain: 'none',
          slideId: activeSlide.id,
          step: revealedStep,
        });
      }
    } else if (laserEnabled) {
      setLaserEnabled(false);
    } else {
      onOpenChange(false);
    }
  }, [
    activeSlide,
    curtain,
    jumpBuffer,
    laserEnabled,
    onOpenChange,
    revealedStep,
    showHelp,
    showOverview,
  ]);

  const flushJumpBuffer = React.useCallback(
    (raw: string) => {
      if (!raw) return;
      const parsed = Number.parseInt(raw, 10);

      if (Number.isFinite(parsed) && parsed >= 1 && deck.slides.length > 0) {
        navigateTo(Math.min(deck.slides.length, parsed) - 1, 'none', 0);
      }
      setJumpBuffer('');
    },
    [deck.slides.length, navigateTo]
  );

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

      if (/^[0-9]$/.test(event.key)) {
        event.preventDefault();
        setJumpBuffer((prev) => {
          const next = (prev + event.key).slice(0, 4);

          if (jumpTimerRef.current) clearTimeout(jumpTimerRef.current);
          jumpTimerRef.current = setTimeout(() => {
            flushJumpBuffer(next);
          }, JUMP_FLUSH_MS);

          return next;
        });

        return;
      }

      if (event.key === 'Enter' && jumpBuffer) {
        event.preventDefault();
        if (jumpTimerRef.current) clearTimeout(jumpTimerRef.current);
        flushJumpBuffer(jumpBuffer);

        return;
      }

      if (event.key === 'Backspace' && jumpBuffer) {
        event.preventDefault();
        setJumpBuffer((prev) => prev.slice(0, -1));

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
          stepForward();
          break;
        }
        case 'ArrowLeft':
        case 'ArrowUp':
        case 'PageUp':
        case 'p':
        case 'P': {
          event.preventDefault();
          stepBackward();
          break;
        }
        case 'Home': {
          event.preventDefault();
          navigateTo(0, 'none', 0);
          break;
        }
        case 'End': {
          event.preventDefault();
          navigateTo(deck.slides.length - 1, 'none', 0);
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
          toggleCurtain('black');
          break;
        }
        case 'w':
        case 'W': {
          event.preventDefault();
          toggleCurtain('white');
          break;
        }
        case 'l':
        case 'L': {
          event.preventDefault();
          setLaserEnabled((prev) => !prev);
          break;
        }
        case 't':
        case 'T': {
          event.preventDefault();
          cycleTheme();
          break;
        }
        case '?': {
          event.preventDefault();
          setShowHelp((prev) => !prev);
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
    cycleTheme,
    deck.slides.length,
    flushJumpBuffer,
    handleEscape,
    jumpBuffer,
    navigateTo,
    stepBackward,
    stepForward,
    toggleCurtain,
    toggleFullscreen,
  ]);

  const progressPct =
    deck.slides.length > 0 ? ((activeIndex + 1) / deck.slides.length) * 100 : 0;
  const hudVisible =
    !hudIdle ||
    isStageEditable ||
    showNotes ||
    showOverview ||
    showHelp ||
    hasPendingAuthored;
  const activeThemeLabel = isDeckThemeName(activeTheme)
    ? activeTheme
    : activeTheme
      ? 'custom'
      : 'minimal';
  const slideBudgetSeconds = activeSlide?.durationSeconds;
  const isSlideOverBudget =
    slideBudgetSeconds !== undefined &&
    slideElapsedSeconds > slideBudgetSeconds;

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
        className="relative flex size-full flex-col bg-zinc-950 text-zinc-100"
        ref={fullscreenRef}
      >
        <div className="h-0.5 w-full shrink-0 bg-zinc-900">
          <div
            className="h-full bg-blue-500 transition-[width] duration-200"
            style={{ width: `${progressPct}%` }}
          />
        </div>

        {hasPendingAuthored && (
          <div
            className="flex items-center justify-between gap-3 border-b border-blue-500/30 bg-blue-950/70 px-4 py-2 text-xs text-blue-100"
            data-slot="deck-authored-review-bar"
            role="region"
            aria-label="Pending AI proposals"
          >
            <span className="font-medium">
              Pending AI proposals ({effectiveProjection} view)
            </span>
            <div className="flex items-center gap-1.5">
              <Button
                className="h-7 text-xs text-blue-100 hover:bg-blue-900/70 hover:text-white"
                onClick={() =>
                  setAuthoredPreviewMode((prev) =>
                    prev === 'accepted' ? 'proposed' : 'accepted'
                  )
                }
                size="sm"
                type="button"
                variant="ghost"
              >
                <Eye className="mr-1 size-3.5" />
                {effectiveProjection === 'accepted'
                  ? 'Preview proposed'
                  : 'Show accepted'}
              </Button>
              <Button
                className="h-7 border-blue-400/40 bg-transparent text-xs text-blue-100 hover:bg-blue-900/70"
                onClick={() => decideAllAuthored('reject')}
                size="sm"
                type="button"
                variant="outline"
              >
                <Undo2 className="mr-1 size-3.5" />
                Reject
              </Button>
              <Button
                className="h-7 text-xs"
                onClick={() => decideAllAuthored('accept')}
                size="sm"
                type="button"
              >
                <Check className="mr-1 size-3.5" />
                Accept
              </Button>
            </div>
          </div>
        )}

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
              className="grid size-full auto-rows-max grid-cols-1 gap-4 overflow-y-auto p-6 pb-20 sm:grid-cols-2 lg:grid-cols-3"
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
                    navigateTo(idx, 'none', 0);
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
                      theme={activeTheme}
                      {...slideClassNames}
                    />
                  </div>
                  <div className="flex items-center justify-between gap-2 bg-zinc-900/90 px-3 py-2 text-xs text-zinc-300">
                    <span className="truncate font-medium">{slide.title}</span>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {slide.durationSeconds !== undefined && (
                        <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-400 tabular-nums">
                          {formatDurationBadge(slide.durationSeconds)}
                        </span>
                      )}
                      {slide.notesText.trim().length > 0 && (
                        <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-400">
                          Notes
                        </span>
                      )}
                      <span className="text-zinc-500 tabular-nums">
                        {slide.slideNumber}
                      </span>
                    </div>
                  </div>
                </button>
              ))}
            </div>
          ) : (
            <>
              <div
                className={cn(
                  'relative flex min-w-0 flex-1 flex-col p-6',
                  laserEnabled && 'cursor-none'
                )}
                onMouseLeave={() => {
                  if (laserEnabled) {
                    setLaserPos((prev) => ({ ...prev, visible: false }));
                  }
                }}
                onMouseMove={(event) => {
                  if (!laserEnabled) return;
                  const rect =
                    stageContainerRef.current?.getBoundingClientRect();

                  if (!rect) return;
                  setLaserPos({
                    visible: true,
                    x: event.clientX - rect.left,
                    y: event.clientY - rect.top,
                  });
                }}
                onTouchEnd={(event) => {
                  const start = touchStartRef.current;

                  touchStartRef.current = null;
                  if (!start || isStageEditable) return;
                  const touch = event.changedTouches[0];

                  if (!touch) return;
                  const dx = touch.clientX - start.x;
                  const dy = touch.clientY - start.y;

                  if (Math.abs(dx) >= 48 && Math.abs(dx) > Math.abs(dy) * 1.3) {
                    if (dx < 0) stepForward();
                    else stepBackward();
                  }
                }}
                onTouchStart={(event) => {
                  const touch = event.touches[0];

                  if (!touch) return;
                  touchStartRef.current = {
                    x: touch.clientX,
                    y: touch.clientY,
                  };
                }}
                ref={stageContainerRef}
              >
                <div className="size-full" ref={stageAnimRef}>
                  {activeSlide ? (
                    <DeckSlideCanvas
                      editable={isStageEditable}
                      editor={editor}
                      mode={mode}
                      onOverflowChange={setOverflowPx}
                      options={options}
                      presentation={presentation}
                      projection={effectiveProjection}
                      revealedStep={
                        stepRevealMode === 'auto' && !isStageEditable
                          ? revealedStep
                          : undefined
                      }
                      slide={activeSlide}
                      theme={activeTheme}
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
                </div>

                {laserEnabled && laserPos.visible && curtain === 'none' && (
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute top-0 left-0 z-30 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-red-500 shadow-[0_0_16px_4px_rgba(239,68,68,0.85)]"
                    data-slot="deck-laser-pointer"
                    style={{
                      transform: `translate3d(${laserPos.x}px, ${laserPos.y}px, 0) translate(-50%, -50%)`,
                    }}
                  />
                )}

                {jumpBuffer && (
                  <div
                    aria-live="polite"
                    className="pointer-events-none absolute top-1/2 left-1/2 z-30 -translate-x-1/2 -translate-y-1/2 rounded-xl border border-white/15 bg-black/75 px-6 py-3 font-mono text-4xl font-medium text-white tabular-nums shadow-2xl backdrop-blur-md"
                    data-slot="deck-jump-badge"
                  >
                    <span className="text-white/55">→ </span>
                    {jumpBuffer}
                  </div>
                )}

                {curtain === 'black' && (
                  <button
                    className="absolute inset-0 z-20 flex size-full items-center justify-center border-0 bg-black text-xs text-zinc-500"
                    data-slot="deck-blackout"
                    onClick={() => toggleCurtain('black')}
                    type="button"
                  >
                    Screen blacked out. Press B or click to resume.
                  </button>
                )}

                {curtain === 'white' && (
                  <button
                    className="absolute inset-0 z-20 flex size-full items-center justify-center border-0 bg-white text-xs text-zinc-400"
                    data-slot="deck-whiteout"
                    onClick={() => toggleCurtain('white')}
                    type="button"
                  >
                    Screen whited out. Press W or click to resume.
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
                    <div className="flex flex-col">
                      <span className="font-mono text-lg text-zinc-100 tabular-nums">
                        {formatElapsed(elapsedSeconds)}
                      </span>
                      <span
                        className={cn(
                          'font-mono text-xs tabular-nums',
                          isSlideOverBudget
                            ? 'font-semibold text-red-400'
                            : 'text-zinc-400'
                        )}
                        data-over-budget={isSlideOverBudget ? 'true' : 'false'}
                        data-slot="deck-slide-timer"
                      >
                        Slide {formatElapsed(slideElapsedSeconds)}
                        {slideBudgetSeconds !== undefined
                          ? ` / ${formatElapsed(slideBudgetSeconds)}`
                          : ''}
                      </span>
                    </div>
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
                        onClick={() => {
                          setElapsedSeconds(0);
                          setSlideTimer({ elapsed: 0, slideId: activeSlideId });
                        }}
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
                          theme={activeTheme}
                          {...slideClassNames}
                        />
                      </div>
                    </div>
                  )}
                </aside>
              )}
            </>
          )}

          {showHelp && (
            <div className="absolute inset-0 z-40 flex items-center justify-center p-6">
              <button
                aria-label="Close keyboard shortcuts"
                className="absolute inset-0 border-0 bg-black/70 backdrop-blur-xs"
                onClick={() => setShowHelp(false)}
                type="button"
              />
              <dialog
                aria-label="Keyboard shortcuts"
                className="relative z-10 m-0 w-full max-w-md rounded-xl border border-zinc-800 bg-zinc-950 p-5 text-xs text-zinc-200 shadow-2xl"
                data-slot="deck-help-overlay"
                open
              >
                <div className="mb-3 flex items-center justify-between">
                  <span className="text-sm font-semibold">
                    Presenter shortcuts
                  </span>
                  <Button
                    aria-label="Close shortcuts"
                    onClick={() => setShowHelp(false)}
                    size="icon-sm"
                    type="button"
                    variant="ghost"
                  >
                    <X className="size-4" />
                  </Button>
                </div>
                <div className="grid grid-cols-2 gap-y-2">
                  <span>→ / Space / N</span>
                  <span className="text-zinc-400">Next slide or step</span>
                  <span>← / P</span>
                  <span className="text-zinc-400">Previous slide or step</span>
                  <span>0-9 + Enter</span>
                  <span className="text-zinc-400">Jump to slide number</span>
                  <span>S</span>
                  <span className="text-zinc-400">Speaker notes & timer</span>
                  <span>O / G</span>
                  <span className="text-zinc-400">Slide overview grid</span>
                  <span>B / W</span>
                  <span className="text-zinc-400">Blackout / whiteout</span>
                  <span>L</span>
                  <span className="text-zinc-400">Laser pointer</span>
                  <span>T</span>
                  <span className="text-zinc-400">Cycle slide theme</span>
                  <span>F / Esc</span>
                  <span className="text-zinc-400">Fullscreen / Exit</span>
                </div>
              </dialog>
            </div>
          )}
        </div>

        <div
          className={cn(
            'pointer-events-none absolute inset-x-0 bottom-4 z-30 flex justify-center px-4 transition-all duration-200',
            hudVisible ? 'translate-y-0 opacity-100' : 'translate-y-6 opacity-0'
          )}
          data-slot="deck-control-bar"
          data-state={hudVisible ? 'visible' : 'hidden'}
        >
          <div
            className={cn(
              'flex flex-wrap items-center gap-1 rounded-full border border-white/10 bg-zinc-900/85 px-2.5 py-1.5 text-xs text-zinc-200 shadow-2xl backdrop-blur-md',
              hudVisible ? 'pointer-events-auto' : 'pointer-events-none'
            )}
          >
            <Button
              aria-label="Previous slide"
              className="h-7 px-2 text-zinc-200 hover:bg-zinc-800"
              disabled={activeIndex <= 0 && revealedStep === 0}
              onClick={stepBackward}
              size="sm"
              type="button"
              variant="ghost"
            >
              <ChevronLeft className="size-4" />
            </Button>
            <Button
              aria-label="Next slide"
              className="h-7 px-2 text-zinc-200 hover:bg-zinc-800"
              disabled={
                activeIndex < 0 ||
                (activeIndex >= deck.slides.length - 1 &&
                  revealedStep >= activeStepTotal)
              }
              onClick={stepForward}
              size="sm"
              type="button"
              variant="ghost"
            >
              <ChevronRight className="size-4" />
            </Button>

            {activeSlide && (
              <span className="px-2 font-mono text-xs text-zinc-200 tabular-nums">
                {activeIndex + 1} / {deck.slides.length}
                {activeStepTotal > 0
                  ? ` · ${revealedStep}/${activeStepTotal}`
                  : ''}
              </span>
            )}

            <span className="hidden max-w-[18ch] truncate pr-1 text-zinc-400 md:inline">
              {activeSlide?.title ?? deck.title}
            </span>

            {activeSlide?.kind === 'frame' && (
              <span className="rounded-full bg-blue-500/20 px-2 py-0.5 text-[10px] text-blue-300">
                Board frame
              </span>
            )}

            <div className="mx-1 h-4 w-px bg-white/10" />

            {mode === 'live' && activeSlide?.kind !== 'frame' && (
              <Button
                aria-label="Toggle live slide editing"
                aria-pressed={isStageEditable}
                className="h-7 px-2 text-xs text-zinc-200 hover:bg-zinc-800 hover:text-white"
                data-slot="deck-live-edit-toggle"
                disabled={!canEditLive}
                onClick={() => setLiveEditingEnabled((prev) => !prev)}
                size="sm"
                type="button"
                variant="ghost"
              >
                <Pencil className="mr-1 size-3.5" />
                {isStageEditable ? 'Live edit' : 'Locked'}
              </Button>
            )}

            <Button
              aria-label={`Cycle theme (${activeThemeLabel})`}
              className="h-7 px-2 text-xs text-zinc-200 capitalize hover:bg-zinc-800 hover:text-white"
              data-slot="deck-theme-toggle"
              onClick={cycleTheme}
              size="sm"
              type="button"
              variant="ghost"
            >
              <Palette className="mr-1 size-3.5" />
              {activeThemeLabel}
            </Button>

            <Button
              aria-label="Toggle step reveals"
              aria-pressed={stepRevealMode === 'auto'}
              className="h-7 px-2 text-xs text-zinc-200 hover:bg-zinc-800 hover:text-white"
              data-slot="deck-steps-toggle"
              onClick={() => {
                setStepRevealMode((prev) =>
                  prev === 'auto' ? 'none' : 'auto'
                );
                setRevealedStep(0);
              }}
              size="sm"
              type="button"
              variant="ghost"
            >
              <Layers className="size-3.5" />
            </Button>

            {onRequestSlideAi && activeSlide && (
              <Button
                aria-label="Improve current slide with AI"
                className="h-7 px-2 text-xs text-zinc-200 hover:bg-zinc-800 hover:text-white"
                data-slot="deck-slide-ai-button"
                onClick={() => {
                  void onRequestSlideAi({
                    overflowPx,
                    slide: activeSlide,
                    slideIndex: activeIndex,
                    theme: activeTheme ?? DECK_THEMES.minimal,
                    totalSlides: deck.slides.length,
                  });
                }}
                size="sm"
                type="button"
                variant="ghost"
              >
                <Sparkles className="mr-1 size-3.5" />
                AI
              </Button>
            )}

            <Button
              aria-label="Toggle speaker notes"
              aria-pressed={showNotes}
              className="h-7 px-2 text-xs text-zinc-200 hover:bg-zinc-800 hover:text-white"
              onClick={() => setShowNotes((prev) => !prev)}
              size="sm"
              type="button"
              variant="ghost"
            >
              <StickyNote className="size-3.5" />
            </Button>
            <Button
              aria-label="Toggle slide overview"
              aria-pressed={showOverview}
              className="h-7 px-2 text-xs text-zinc-200 hover:bg-zinc-800 hover:text-white"
              onClick={() => setShowOverview((prev) => !prev)}
              size="sm"
              type="button"
              variant="ghost"
            >
              <Grid2X2 className="size-3.5" />
            </Button>
            <Button
              aria-label="Toggle laser pointer"
              aria-pressed={laserEnabled}
              className={cn(
                'h-7 px-2 text-xs hover:bg-zinc-800 hover:text-white',
                laserEnabled ? 'text-red-400' : 'text-zinc-200'
              )}
              data-slot="deck-laser-toggle"
              onClick={() => setLaserEnabled((prev) => !prev)}
              size="sm"
              type="button"
              variant="ghost"
            >
              <MousePointer2 className="size-3.5" />
            </Button>
            <Button
              aria-label="Toggle blackout"
              aria-pressed={curtain === 'black'}
              className="h-7 px-2 text-xs text-zinc-200 hover:bg-zinc-800 hover:text-white"
              onClick={() => toggleCurtain('black')}
              size="sm"
              type="button"
              variant="ghost"
            >
              <EyeOff className="size-3.5" />
            </Button>
            <Button
              aria-label="Toggle whiteout"
              aria-pressed={curtain === 'white'}
              className="h-7 px-2 text-xs text-zinc-200 hover:bg-zinc-800 hover:text-white"
              onClick={() => toggleCurtain('white')}
              size="sm"
              type="button"
              variant="ghost"
            >
              <Lightbulb className="size-3.5" />
            </Button>
            {presenterUrl && (
              <Button
                aria-label="Open presenter console window"
                className="h-7 px-2 text-xs text-zinc-200 hover:bg-zinc-800 hover:text-white"
                data-slot="deck-popout-presenter"
                onClick={() => {
                  window.open(
                    presenterUrl,
                    'deck-presenter-console',
                    'popup,width=1200,height=760'
                  );
                }}
                size="sm"
                type="button"
                variant="ghost"
              >
                <ExternalLink className="size-3.5" />
              </Button>
            )}
            <Button
              aria-label="Print slides"
              className="h-7 px-2 text-xs text-zinc-200 hover:bg-zinc-800 hover:text-white"
              onClick={() => {
                setPrintError(null);
                void printDeck(editor, {
                  ...options,
                  presentation,
                  projection: effectiveProjection,
                  theme: activeTheme,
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
              <FileText className="size-3.5" />
            </Button>
            <Button
              aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
              aria-pressed={isFullscreen}
              className="h-7 px-2 text-xs text-zinc-200 hover:bg-zinc-800 hover:text-white"
              onClick={toggleFullscreen}
              size="sm"
              type="button"
              variant="ghost"
            >
              <Scan className="size-3.5" />
            </Button>
            <Button
              aria-label="Keyboard shortcuts"
              aria-pressed={showHelp}
              className="h-7 px-2 text-xs text-zinc-200 hover:bg-zinc-800 hover:text-white"
              onClick={() => setShowHelp((prev) => !prev)}
              size="sm"
              type="button"
              variant="ghost"
            >
              <Keyboard className="size-3.5" />
            </Button>
            <Button
              aria-label="Exit presentation"
              className="h-7 px-2 text-xs text-zinc-200 hover:bg-zinc-800 hover:text-white"
              onClick={() => onOpenChange(false)}
              size="sm"
              type="button"
              variant="ghost"
            >
              <X className="size-3.5" />
            </Button>
          </div>
        </div>

        <DeckSlidePreloadLayer
          activeIndex={activeIndex}
          editor={editor}
          presentation={presentation}
          slideClassNames={slideClassNames}
          slides={deck.slides}
          theme={activeTheme}
        />
      </div>
    </dialog>,
    document.body
  );
}
