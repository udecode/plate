'use client';

import { cn } from 'cn';
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClockIcon,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  Grid2X2,
  Keyboard,
  Layers,
  Lightbulb,
  MoreHorizontal,
  MousePointer2,
  Palette,
  Pause,
  PenTool,
  Pencil,
  Play,
  RotateCcw,
  Scan,
  Scissors,
  StickyNote,
  TriangleAlert,
  Undo2,
  X,
} from 'lucide-react';
import {
  type BasePluginInput,
  type Descendant,
  type Editor,
  type EditorDocumentValue,
  type EditorLens,
  type EditorViewOptions,
  createEditorView,
  childrenGet,
  lastCommitGet,
  nodesGet,
  nodesInsert,
  nodesRemove,
  resolveWindow,
  valueGet,
} from 'platejs';
import {
  AuthoredPlugin,
  projectAuthoredDocument,
  authoredDecide,
  authoredChanges,
} from 'platejs/authored';
import {
  DECK_THEMES,
  type DeckJsonNode,
  type DeckProjection,
  type DeckSlide,
  type DeckStageSize,
  type DeckThemeName,
  type DeckThemeTokens,
  type ProjectDeckOptions,
  deckThemeToCssVars,
  extractDeckNodeText,
  getNextDeckTheme,
  isDeckThemeName,
  projectDeck,
  reconcileDeckProjection,
  resolveDeckTheme,
  selectDeckSlideRootIndices,
} from 'platejs/deck';
import { isComposingKeyEvent } from 'platejs/dom';
import { InkPlugin, inkSetHidden, inkSetTool } from 'platejs/ink/react';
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
  DECK_DESIGN_RECORD_ID,
  DECK_DESIGN_RECORD_SET,
  DECK_DESIGN_SHUFFLE_PRESETS,
  type DeckAccentStyle,
  type DeckAspectRatio,
  DeckDesignPlugin,
  type DeckDesignRecord,
  type DeckPhotoTextStyle,
  type DeckReadabilityIssue,
  analyzePhotoRegionReadability,
  buildDeckOutlineTextShadow,
  getDeckSafeZones,
  getReadableForeground,
  loadDeckGoogleFont,
  readDeckDesignFromEditor,
  readDeckDesignRecord,
  resolveDeckDesignTokens,
  resolveDeckDesignTokensFromRecord,
  resolveDeckStageSize,
  sameDeckDesignRecord,
} from '@/registry/components/editor/deck-design';
import {
  type DeckSlideLensOptions,
  type DeckSlideLensTarget,
  createDeckSlideLens,
  getDeckSlideKey,
} from '@/registry/components/editor/deck-lenses';
import { editorViewStages } from '@/registry/components/editor/editor';
import {
  escapeHtml,
  printHtmlDocument,
  readAppStyles,
  stripDarkClass,
} from '@/registry/components/editor/export-document-shell';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { BaseEditorKit } from '@/registry/components/editor/plugins-static';
import { observeResize } from '@/registry/lib/resize-observer';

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
    /** Open with the Presenter Console sidebar visible by default. */
    defaultShowNotes?: boolean;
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

export type DeckEmbedProps = DeckSlideClassNames &
  Readonly<{
    className?: string;
    editor?: Editor;
    initialSlideNumber?: number;
    options?: ProjectDeckOptions;
    presentation?: readonly BasePluginInput[];
    projection?: 'accepted' | 'proposed';
    stepReveal?: DeckStepRevealMode;
    theme?: DeckThemeName | DeckThemeTokens;
    transition?: DeckSlideTransition;
  }>;

export type DeckSlidePreviewProps = DeckSlideClassNames &
  Readonly<{
    className?: string;
    editor?: Editor;
    options?: ProjectDeckOptions;
    presentation?: readonly BasePluginInput[];
    projection?: 'accepted' | 'proposed';
    /** 1-based slide index to render with zero editor chrome. */
    slideNumber?: number;
    /** Optional progressive step index (`0..stepCount`). Defaults to all steps revealed. */
    step?: number;
    theme?: DeckThemeName | DeckThemeTokens;
  }>;

const PRINT_STAGE_WIDTH = 1280;
const PRINT_STAGE_HEIGHT = 720;

export const DECK_AUTOFIT_MIN_SCALE = 0.78;
export const DECK_AUTOFIT_STEPS = [1, 0.94, 0.88, 0.83, 0.78] as const;

const DECK_SLIDE_TYPOGRAPHY_CSS =
  '.deck-slide-typography :is(p, .editor-paragraph, [data-node-type="paragraph"]) { font-size: var(--deck-body-size, 1.5rem); }';
const DEFAULT_SLIDE_TYPOGRAPHY_CLASS_NAME =
  'deck-slide-typography prose max-w-none! [font-family:var(--deck-font-body,inherit)] text-[length:var(--deck-body-size,1.5rem)] leading-relaxed [&_strong]:font-bold [&_em]:italic [&_s]:line-through [&_h1]:[font-family:var(--deck-font-heading,inherit)] [&_h1]:text-[length:var(--deck-hero-size,3.25rem)] [&_h1]:font-bold [&_h1]:tracking-tight [&_h2]:[font-family:var(--deck-font-heading,inherit)] [&_h2]:mt-0! [&_h2]:mb-6! [&_h2]:pb-2! [&_h2]:text-[2.25rem] [&_h2]:leading-[1.2]! [&_h2]:font-semibold [&_h3]:[font-family:var(--deck-font-heading,inherit)] [&_h3]:font-semibold [&_p]:text-[length:var(--deck-body-size,1.5rem)] [&_.editor-paragraph]:text-[length:var(--deck-body-size,1.5rem)] [&_[data-node-type=paragraph]]:text-[length:var(--deck-body-size,1.5rem)] [&_li]:text-[length:var(--deck-body-size,1.5rem)] [&_a]:text-[color:var(--deck-accent,inherit)] [&_.editor-listType-bulleted_ul]:list-none! [&_.editor-listType-bulleted_ul]:p-0! [&_.editor-listType-bulleted_ul]:m-0! [&_.editor-columnGroup>div]:items-start! [&_.editor-columnGroup>div]:gap-8! [&_[data-slot=column]]:h-auto! [&_[data-slot=column]_.editor-column]:h-auto! [&_[data-slot=column]_.editor-column]:pt-0! [&_[data-slot=column]_.editor-column>div]:h-auto! [&_[data-slot=column]_.editor-column>div]:border-transparent! [&_[data-slot=column]_.editor-column>div]:p-0! [&_[data-slot=column]:hover_.editor-column>div]:border-border/70! [&_[data-slot=column]:focus-within_.editor-column>div]:border-border! [[data-deck-slide-mode=static]_&_[data-slot=live-block-header-actions]]:hidden! [[data-deck-accent-style=color]_&_mark]:bg-transparent! [[data-deck-accent-style=color]_&_mark]:text-[color:var(--deck-accent,inherit)]! [[data-deck-accent-style=pill]_&_mark]:rounded-[0.18em] [[data-deck-accent-style=pill]_&_mark]:[background-color:var(--deck-accent,currentColor)]! [[data-deck-accent-style=pill]_&_mark]:px-[0.22em] [[data-deck-accent-style=pill]_&_mark]:text-[color:var(--deck-accent-fg,#ffffff)]! [[data-deck-accent-style=underline]_&_mark]:bg-transparent! [[data-deck-accent-style=underline]_&_mark]:text-inherit! [[data-deck-accent-style=underline]_&_mark]:underline [[data-deck-accent-style=underline]_&_mark]:decoration-[color:var(--deck-accent,currentColor)] [[data-deck-accent-style=underline]_&_mark]:decoration-[0.12em] [[data-deck-accent-style=underline]_&_mark]:underline-offset-[0.14em] [[data-deck-photo-text=outline]_&_h1]:[text-shadow:var(--deck-outline-shadow)] [[data-deck-photo-text=outline]_&_h2]:[text-shadow:var(--deck-outline-shadow)] [[data-deck-photo-text=outline]_&_p]:[text-shadow:var(--deck-outline-shadow)] [[data-deck-photo-text=outline]_&_.editor-paragraph]:[text-shadow:var(--deck-outline-shadow)] [[data-deck-photo-text=outline]_&_[data-node-type=paragraph]]:[text-shadow:var(--deck-outline-shadow)] [[data-deck-photo-text=shadow]_&_h1]:[text-shadow:0_2px_14px_rgba(0,0,0,0.65)] [[data-deck-photo-text=shadow]_&_h2]:[text-shadow:0_2px_12px_rgba(0,0,0,0.6)] [[data-deck-photo-text=shadow]_&_p]:[text-shadow:0_1px_10px_rgba(0,0,0,0.55)] [[data-deck-photo-text=shadow]_&_.editor-paragraph]:[text-shadow:0_1px_10px_rgba(0,0,0,0.55)] [[data-deck-photo-text=shadow]_&_[data-node-type=paragraph]]:[text-shadow:0_1px_10px_rgba(0,0,0,0.55)] [[data-deck-photo-text=box]_&_h1]:inline-block [[data-deck-photo-text=box]_&_h1]:rounded-lg [[data-deck-photo-text=box]_&_h1]:bg-[color:var(--deck-surface,rgba(0,0,0,0.72))] [[data-deck-photo-text=box]_&_h1]:px-3 [[data-deck-photo-text=box]_&_h1]:py-1 [[data-deck-photo-text=box]_&_p]:inline-block [[data-deck-photo-text=box]_&_p]:rounded-md [[data-deck-photo-text=box]_&_p]:bg-[color:var(--deck-surface,rgba(0,0,0,0.65))] [[data-deck-photo-text=box]_&_p]:px-2.5 [[data-deck-photo-text=box]_&_p]:py-0.5 [[data-deck-photo-text=box]_&_.editor-paragraph]:inline-block [[data-deck-photo-text=box]_&_.editor-paragraph]:rounded-md [[data-deck-photo-text=box]_&_.editor-paragraph]:bg-[color:var(--deck-surface,rgba(0,0,0,0.65))] [[data-deck-photo-text=box]_&_.editor-paragraph]:px-2.5 [[data-deck-photo-text=box]_&_.editor-paragraph]:py-0.5 [[data-deck-photo-text=box]_&_[data-node-type=paragraph]]:inline-block [[data-deck-photo-text=box]_&_[data-node-type=paragraph]]:rounded-md [[data-deck-photo-text=box]_&_[data-node-type=paragraph]]:bg-[color:var(--deck-surface,rgba(0,0,0,0.65))] [[data-deck-photo-text=box]_&_[data-node-type=paragraph]]:px-2.5 [[data-deck-photo-text=box]_&_[data-node-type=paragraph]]:py-0.5';
const DEFAULT_LIVE_SLIDE_CARD_CLASS_NAME =
  '[&_[data-slot=live-block]_[data-slot=live-block-header-actions]]:hidden [&_[data-slot=live-block]:hover_[data-slot=live-block-header-actions]]:flex [&_[data-slot=live-block]:focus-within_[data-slot=live-block-header-actions]]:flex [&_table]:my-4 [&_table]:w-full [&_table]:overflow-hidden [&_table]:rounded-[var(--deck-radius,0.75rem)] [&_table]:border [&_table]:border-[color:var(--deck-border,var(--border))] [&_table]:bg-[color:var(--deck-surface,var(--card))] [&_table]:text-lg [&_pre]:my-4 [&_pre]:rounded-[var(--deck-radius,0.75rem)] [&_pre]:border [&_pre]:border-[color:var(--deck-border,var(--border))] [&_pre]:bg-[color:var(--deck-code-bg,var(--muted))] [&_pre]:text-base [&_.katex-display]:my-4 [&_.katex-display]:rounded-[var(--deck-radius,0.75rem)] [&_.katex-display]:border [&_.katex-display]:bg-[color:var(--deck-surface,var(--card))] [&_.katex-display]:p-4';
const COMPACT_SLIDE_DENSITY_CLASS_NAME =
  '[&_table]:my-2.5 [&_td]:py-2 [&_th]:py-2 [&_pre]:my-2.5 [&_blockquote]:my-2.5';

function countTableRows(block: DeckJsonNode): number {
  if (block.type !== 'table' || !Array.isArray(block.children)) return 0;

  return block.children.length;
}

/**
 * Determine whether a document slide benefits from tighter stage padding and
 * cell spacing (for example a table or code block paired with additional
 * blocks, or a dense table with 5+ rows).
 */
export function isCompactDeckSlide(slide: DeckSlide): boolean {
  if (slide.kind !== 'document') return false;

  const { children } = slide.document;
  let hasTableOrCode = false;
  let maxTableRows = 0;

  for (const child of children) {
    if (child.type === 'table') {
      hasTableOrCode = true;
      maxTableRows = Math.max(maxTableRows, countTableRows(child));
    } else if (child.type === 'codeBlock' || child.type === 'code_block') {
      hasTableOrCode = true;
    }
  }

  return maxTableRows >= 5 || (hasTableOrCode && children.length >= 3);
}

/**
 * Deterministic bounded fit scale (`1.0` down to `DECK_AUTOFIT_MIN_SCALE`) for
 * script-free print/export surfaces based on canonical block structure.
 */
export function estimateDeckSlideFitScale(
  slide: DeckSlide,
  stageSize: DeckStageSize
): number {
  if (slide.kind !== 'document') return 1;

  const compact = isCompactDeckSlide(slide);
  const padY = compact ? 40 : 56;
  const availH = Math.max(240, stageSize.height - padY * 2);
  const availW = Math.max(360, stageSize.width - (compact ? 80 : 112));
  const charsPerBodyLine = Math.max(32, Math.floor(availW / 13.5));

  let estH = 0;

  for (const block of slide.document.children) {
    const type = typeof block.type === 'string' ? block.type : '';
    const text = extractDeckNodeText(block).trim();

    if (type === 'heading' || /^h[1-6]$/i.test(type)) {
      const level =
        typeof block.level === 'number'
          ? block.level
          : /^h([1-6])$/i.test(type)
            ? Number(type.slice(1))
            : 2;
      const lineH = level === 1 ? 66 : level === 2 ? 48 : 38;
      const wrapLines = Math.max(
        1,
        Math.ceil(
          text.length /
            Math.max(18, Math.floor(availW / (level === 1 ? 28 : 21)))
        )
      );

      estH += wrapLines * lineH + 22;
    } else if (type === 'table') {
      const rows = Array.isArray(block.children) ? block.children : [];
      const rowPad = compact ? 20 : 30;
      let tableH = compact ? 20 : 32;

      for (const row of rows) {
        const cells = Array.isArray(row.children) ? row.children : [];
        const colChars = Math.max(
          14,
          Math.floor(availW / Math.max(1, cells.length) / 11)
        );
        let maxLines = 1;

        for (const cell of cells) {
          const cellLen = extractDeckNodeText(cell).trim().length;

          maxLines = Math.max(maxLines, Math.ceil(cellLen / colChars));
        }
        tableH += maxLines * 28 + rowPad;
      }
      estH += tableH;
    } else if (type === 'callout' || type === 'blockquote') {
      const lines = Math.max(
        1,
        Math.ceil(text.length / Math.max(24, charsPerBodyLine - 6))
      );

      estH += lines * 36 + 44;
    } else if (type === 'codeBlock' || type === 'code_block') {
      const lineCount = Math.max(1, text.split('\n').length);

      estH += lineCount * 24 + 52;
    } else if (type === 'columnGroup') {
      const cols = Array.isArray(block.children) ? block.children : [];
      const colChars = Math.max(
        18,
        Math.floor(availW / Math.max(2, cols.length) / 13.5)
      );
      let maxColH = 0;

      for (const col of cols) {
        const colBlocks = Array.isArray(col.children) ? col.children : [];
        let colH = 0;

        for (const colBlock of colBlocks) {
          const colText = extractDeckNodeText(colBlock).trim();

          colH += Math.max(1, Math.ceil(colText.length / colChars)) * 36 + 14;
        }
        maxColH = Math.max(maxColH, colH);
      }
      estH += maxColH + 16;
    } else if (type === 'liveBlock') {
      estH += 320;
    } else if (type === 'equation') {
      estH += 92;
    } else if (type === 'image') {
      estH += 300;
    } else {
      const lines = Math.max(1, Math.ceil(text.length / charsPerBodyLine));

      estH += lines * 36 + 14;
    }
  }

  if (estH <= availH + 4) return 1;

  for (const candidate of DECK_AUTOFIT_STEPS) {
    if (estH * candidate <= availH + 4) return candidate;
  }

  return DECK_AUTOFIT_MIN_SCALE;
}

function stripDeckNodeIds(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(stripDeckNodeIds);
  if (typeof node !== 'object' || node === null) return node;

  const out: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    if (key === 'id') continue;
    out[key] = stripDeckNodeIds(value);
  }

  return out;
}

function formatContinuationSlideTitle(rawTitle: string): string {
  const trimmed = rawTitle.trim() || 'Slide';
  const numbered = /^(.*)\s+\((\d+)\)$/.exec(trimmed);

  if (numbered?.[1] && numbered[2]) {
    return `${numbered[1].trim()} (${Number(numbered[2]) + 1})`;
  }
  if (/\s+\(cont\.\)$/i.test(trimmed)) {
    return trimmed.replace(/\s+\(cont\.\)$/i, ' (3)');
  }

  return `${trimmed} (cont.)`;
}

function isHeadingBlock(
  block: DeckJsonNode | undefined,
  headingType: string
): boolean {
  if (!block || typeof block.type !== 'string') return false;

  return block.type === headingType || /^h[1-6]$/i.test(block.type);
}

/**
 * Deterministically split an overflowing document slide into two slides in one
 * undoable transaction: splits before the first overflowing top-level block,
 * splits oversized tables cleanly while repeating the header row, or splits
 * tall code blocks at the midpoint line.
 */
export function splitDeckSlide(
  editor: Editor,
  slide: DeckSlide,
  options?: ProjectDeckOptions & Readonly<{ splitBlockIndex?: number }>
): boolean {
  if (slide.kind !== 'document') return false;

  const children = valueGet(editor).children as unknown as DeckJsonNode[];
  const indices = selectDeckSlideRootIndices(children, 'main', slide, {
    ...options,
    includeHidden: true,
  });

  if (indices.length === 0) return false;

  const headingType = options?.types?.heading ?? 'heading';
  const hrType = options?.types?.horizontalRule ?? 'horizontalRule';
  const splitBy = options?.splitBy ?? 'auto';
  const firstBlock = children[indices[0]];
  const hasLeadingHeading = isHeadingBlock(firstBlock, headingType);
  const continuationTitle = formatContinuationSlideTitle(slide.title);
  const continuationHeading: Descendant = {
    children: [{ text: continuationTitle }],
    level: 2,
    type: headingType,
  };
  const splitSeparator: Descendant[] =
    splitBy === 'hr'
      ? [{ children: [{ text: '' }], type: hrType }, continuationHeading]
      : [continuationHeading];

  // Case 1: Slide has multiple body blocks -> insert continuation slide break
  // at the first overflowing block (avoiding leaving a heading-only slide 1).
  const minSplitPos = hasLeadingHeading ? 2 : 1;

  if (indices.length > minSplitPos) {
    const requested = options?.splitBlockIndex;
    const defaultPos = Math.max(minSplitPos, Math.ceil(indices.length / 2));
    const chosenPos =
      typeof requested === 'number' &&
      Number.isInteger(requested) &&
      requested >= minSplitPos &&
      requested < indices.length
        ? requested
        : Math.min(indices.length - 1, defaultPos);
    const insertAt = indices[chosenPos];

    if (insertAt === undefined) return false;

    editor.update((tx) => {
      tx.history.newBatch();
      nodesInsert(tx, splitSeparator, { at: [insertAt] });
    });

    return true;
  }

  // Case 2: Single oversized table -> split rows in half and repeat header row.
  const bodyIndex = hasLeadingHeading ? indices[1] : indices[0];
  const bodyBlock = bodyIndex !== undefined ? children[bodyIndex] : undefined;

  if (
    bodyIndex !== undefined &&
    bodyBlock?.type === 'table' &&
    Array.isArray(bodyBlock.children) &&
    bodyBlock.children.length >= 4
  ) {
    const rows = bodyBlock.children;
    const headerRow = rows[0];
    const dataRows = rows.slice(1);
    const keepCount = Math.ceil(dataRows.length / 2);
    const tailRows = dataRows.slice(keepCount);

    if (headerRow && tailRows.length > 0) {
      const secondTable = stripDeckNodeIds(
        structuredClone({
          ...bodyBlock,
          children: [headerRow, ...tailRows],
        })
      ) as Descendant;

      editor.update((tx) => {
        tx.history.newBatch();
        for (let r = rows.length - 1; r >= keepCount + 1; r -= 1) {
          nodesRemove(tx, { at: [bodyIndex, r] });
        }
        nodesInsert(tx, [...splitSeparator, secondTable], {
          at: [bodyIndex + 1],
        });
      });

      return true;
    }
  }

  // Case 3: Single oversized code block -> split lines cleanly at midpoint.
  if (
    bodyIndex !== undefined &&
    (bodyBlock?.type === 'codeBlock' || bodyBlock?.type === 'code_block')
  ) {
    const lines = extractDeckNodeText(bodyBlock).split('\n');

    if (lines.length >= 6) {
      const mid = Math.ceil(lines.length / 2);
      const firstHalf = lines.slice(0, mid).join('\n');
      const secondHalf = lines.slice(mid).join('\n');
      const baseCode = stripDeckNodeIds(structuredClone(bodyBlock)) as Record<
        string,
        unknown
      >;
      const firstCode: Descendant = {
        ...baseCode,
        children: [{ text: firstHalf }],
        type: bodyBlock.type,
      };
      const secondCode: Descendant = {
        ...baseCode,
        children: [{ text: secondHalf }],
        type: bodyBlock.type,
      };

      editor.update((tx) => {
        tx.history.newBatch();
        nodesRemove(tx, { at: [bodyIndex] });
        nodesInsert(tx, [firstCode, ...splitSeparator, secondCode], {
          at: [bodyIndex],
        });
      });

      return true;
    }
  }

  // Fallback: insert a ready continuation slide right after this slide.
  const insertAt = (indices.at(-1) ?? 0) + 1;

  editor.update((tx) => {
    tx.history.newBatch();
    nodesInsert(
      tx,
      [...splitSeparator, { children: [{ text: '' }], type: 'paragraph' }],
      { at: [insertAt] }
    );
  });

  return true;
}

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
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel.postMessage takes one argument (not Window.postMessage).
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
  const raw = valueGet(editor);
  const authored = editor.plugin(AuthoredPlugin);
  const hasPendingAuthored =
    authored.installed &&
    authoredChanges(editor, { limit: 1 }).items.length > 0;

  return projectDocumentForDeck(raw, hasPendingAuthored, editor, projection);
}

/**
 * Subscribe to the persisted `deckDesign` record scoped only to its record set
 * so typing inside slide text never triggers design recalculation or re-renders.
 */
export function useDeckDesignRecord(
  editor: Editor
): DeckDesignRecord | undefined {
  const hasDeckDesignPlugin = editor.plugin(DeckDesignPlugin).installed;

  return useEditorSelector(
    editor,
    (current) => readDeckDesignFromEditor(current),
    {
      dependsOn: hasDeckDesignPlugin
        ? { id: DECK_DESIGN_RECORD_ID, recordSet: DECK_DESIGN_RECORD_SET }
        : 'document',
      equalityFn: sameDeckDesignRecord,
    }
  );
}

const HIDDEN_TITLE_MARKER_RE = /^\[(?:draft|hidden)\](?:\s+|$)/i;
const TRAILING_DURATION_RE =
  /\s*\[(\d{1,3}m(?:\s*\d{1,2}s)?|\d{1,4}s|\d{1,2}:\d{2})\]\s*$/i;

function canReuseDeckOnActiveSlideTextEdit(
  editor: Editor,
  previous: DeckProjection,
  activeSlideId: string
): boolean {
  const commit = lastCommitGet(editor);

  if (!commit) return false;
  if (
    commit.changed.hasAny('structure') ||
    commit.changed.hasAny('properties') ||
    commit.changed.hasAny('records') ||
    commit.changed.hasAny('root-order')
  ) {
    return false;
  }

  const authored = editor.plugin(AuthoredPlugin);

  if (
    authored.installed &&
    authoredChanges(editor, { limit: 1 }).items.length > 0
  ) {
    return false;
  }

  const activeSlide = previous.slides.find((s) => s.id === activeSlideId);

  if (
    !activeSlide ||
    activeSlide.kind !== 'document' ||
    activeSlide.source.hasNestedRedactions ||
    !activeSlide.source.blockIndices?.length
  ) {
    return false;
  }

  const touchedKeys = commit.changed.nodeKeys('text');

  if (touchedKeys.length === 0) return false;

  const activeIndices = new Set(activeSlide.source.blockIndices);
  const children = childrenGet(editor);

  for (const key of touchedKeys) {
    const entry = nodesGet(editor, key);

    if (!entry) return false;

    const topIndex = entry[1][0];

    if (topIndex === undefined || !activeIndices.has(topIndex)) return false;

    const topBlock = children[topIndex] as unknown as DeckJsonNode | undefined;

    if (!topBlock) return false;

    const blockType = typeof topBlock.type === 'string' ? topBlock.type : '';

    if (
      blockType === 'details' ||
      blockType === 'callout' ||
      blockType === 'footnoteDefinition'
    ) {
      return false;
    }

    if (blockType === 'heading' || /^h[1-6]$/i.test(blockType)) {
      const text = extractDeckNodeText(topBlock).trim();
      const isHidden = HIDDEN_TITLE_MARKER_RE.test(text);

      if (isHidden !== activeSlide.hidden) return false;
      const withoutHidden = text.replace(HIDDEN_TITLE_MARKER_RE, '').trim();
      const hasDurationToken = TRAILING_DURATION_RE.test(withoutHidden);

      if (hasDurationToken !== (activeSlide.durationSeconds !== undefined)) {
        return false;
      }
    }
  }

  return true;
}

function sameDeckOptionTypes(
  left: ProjectDeckOptions['types'],
  right: ProjectDeckOptions['types']
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;

  const leftKeys = Object.keys(left) as Array<keyof typeof left>;
  const rightKeys = Object.keys(right) as Array<keyof typeof right>;

  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every((key) => left[key] === right[key])
  );
}

function sameDeckSlideLensOptions(
  left: DeckSlideLensOptions | undefined,
  right: DeckSlideLensOptions | undefined
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;

  const leftLevels = left.headingLevels;
  const rightLevels = right.headingLevels;
  const sameLevels =
    leftLevels === rightLevels ||
    (leftLevels !== undefined &&
      rightLevels !== undefined &&
      leftLevels.length === rightLevels.length &&
      leftLevels.every((level, idx) => level === rightLevels[idx]));

  return (
    left.defaultStageSize?.width === right.defaultStageSize?.width &&
    left.defaultStageSize?.height === right.defaultStageSize?.height &&
    left.frameOrder === right.frameOrder &&
    left.getHeadingLevel === right.getHeadingLevel &&
    sameLevels &&
    left.includeHidden === right.includeHidden &&
    left.isHiddenSlide === right.isHiddenSlide &&
    left.isSpeakerNote === right.isSpeakerNote &&
    left.name === right.name &&
    left.readOnly === right.readOnly &&
    left.splitBy === right.splitBy &&
    left.title === right.title &&
    sameDeckOptionTypes(left.types, right.types)
  );
}

function resolveCachedDeckResult(
  cached: {
    readonly result: Readonly<{
      deck: DeckProjection;
      projectionError: string | null;
    }>;
  } | null,
  reconciled: DeckProjection
): Readonly<{ deck: DeckProjection; projectionError: string | null }> {
  if (
    cached &&
    cached.result.deck === reconciled &&
    cached.result.projectionError === null
  ) {
    return cached.result;
  }

  return { deck: reconciled, projectionError: null };
}

/**
 * Project the editor into slides with structural sharing so unchanged sibling
 * slides preserve their exact `DeckSlide` and `slide.document` references.
 * When `activeLiveSlideId` is provided, pure text edits inside that slide skip
 * full-deck re-projection because the active stage and active thumbnail read
 * directly from the slide's persistent live lens view.
 */
export function useProjectedDeck(
  editor: Editor,
  options?: ProjectDeckOptions,
  projection: 'accepted' | 'proposed' = 'accepted',
  activeLiveSlideId?: string | null
): Readonly<{ deck: DeckProjection; projectionError: string | null }> {
  const previousRef = React.useRef<DeckProjection | null>(null);
  const previousActiveIdRef = React.useRef<string | null | undefined>(
    activeLiveSlideId
  );
  const lastSnapshotRef = React.useRef<{
    children: EditorDocumentValue['children'];
    editor: Editor;
    hasPendingAuthored: boolean;
    options: ProjectDeckOptions | undefined;
    projection: 'accepted' | 'proposed';
    records: EditorDocumentValue['records'];
    result: Readonly<{ deck: DeckProjection; projectionError: string | null }>;
    revision: number;
    roots: EditorDocumentValue['roots'];
    skippedProjection: boolean;
  } | null>(null);

  return useEditorSelector(
    editor,
    (current) => {
      // Force a fresh projection when switching away from a live-edited slide
      // so its now-inactive static thumbnail receives its latest blocks.
      const switchedSlide = previousActiveIdRef.current !== activeLiveSlideId;

      previousActiveIdRef.current = activeLiveSlideId;

      const rawValue = valueGet(current);
      const revision = current.state.version;
      const authored = current.plugin(AuthoredPlugin);
      const hasPendingAuthored =
        authored.installed &&
        authoredChanges(current, { limit: 1 }).items.length > 0;
      const cached = lastSnapshotRef.current;

      if (
        cached &&
        (!switchedSlide || !cached.skippedProjection) &&
        cached.editor === current &&
        cached.revision === revision &&
        cached.children === rawValue.children &&
        cached.roots === rawValue.roots &&
        cached.records === rawValue.records &&
        cached.hasPendingAuthored === hasPendingAuthored &&
        cached.projection === projection &&
        sameDeckSlideLensOptions(cached.options, options)
      ) {
        return cached.result;
      }

      if (
        !switchedSlide &&
        previousRef.current &&
        activeLiveSlideId &&
        canReuseDeckOnActiveSlideTextEdit(
          current,
          previousRef.current,
          activeLiveSlideId
        )
      ) {
        const result =
          cached &&
          cached.result.deck === previousRef.current &&
          cached.result.projectionError === null
            ? cached.result
            : { deck: previousRef.current, projectionError: null };

        lastSnapshotRef.current = {
          children: rawValue.children,
          editor: current,
          hasPendingAuthored,
          options,
          projection,
          records: rawValue.records,
          result,
          revision,
          roots: rawValue.roots,
          skippedProjection: true,
        };

        return result;
      }

      try {
        const next = projectDeck(
          projectDocumentForDeck(
            rawValue,
            hasPendingAuthored,
            current,
            projection
          ),
          options
        );
        const reconciled = reconcileDeckProjection(previousRef.current, next);

        previousRef.current = reconciled;

        const result = resolveCachedDeckResult(cached, reconciled);

        lastSnapshotRef.current = {
          children: rawValue.children,
          editor: current,
          hasPendingAuthored,
          options,
          projection,
          records: rawValue.records,
          result,
          revision,
          roots: rawValue.roots,
          skippedProjection: false,
        };

        return result;
      } catch (error) {
        const result = {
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

        lastSnapshotRef.current = {
          children: rawValue.children,
          editor: current,
          hasPendingAuthored,
          options,
          projection,
          records: rawValue.records,
          result,
          revision,
          roots: rawValue.roots,
          skippedProjection: false,
        };

        return result;
      }
    },
    {
      dependsOn: ['document', 'authored'],
      equalityFn: (left, right) =>
        left.deck === right.deck &&
        left.projectionError === right.projectionError,
    }
  );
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
    authoredChanges(editor, { limit: 1 }).items.length > 0;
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

  const hasOptions = options !== undefined;
  const defaultStageWidth = options?.defaultStageSize?.width;
  const defaultStageHeight = options?.defaultStageSize?.height;
  const frameOrder = options?.frameOrder;
  const getHeadingLevel = options?.getHeadingLevel;
  const hasHeadingLevels = options?.headingLevels !== undefined;
  const headingLevelsKey = options?.headingLevels?.join(',') ?? '';
  const includeHidden = options?.includeHidden;
  const isHiddenSlide = options?.isHiddenSlide;
  const isSpeakerNote = options?.isSpeakerNote;
  const lensName = options?.name;
  const readOnly = options?.readOnly;
  const splitBy = options?.splitBy;
  const title = options?.title;
  const types = options?.types;
  const hasTypes = types !== undefined;
  const typeBoard = types?.board;
  const typeBoardArrow = types?.boardArrow;
  const typeBoardFrame = types?.boardFrame;
  const typeBoardNote = types?.boardNote;
  const typeCallout = types?.callout;
  const typeDetails = types?.details;
  const typeFootnote = types?.footnote;
  const typeFootnoteDefinition = types?.footnoteDefinition;
  const typeHeading = types?.heading;
  const typeHorizontalRule = types?.horizontalRule;
  const typeSummary = types?.summary;

  const stableOptions = React.useMemo<DeckSlideLensOptions | undefined>(() => {
    if (!hasOptions) return undefined;

    const headingLevels = hasHeadingLevels
      ? headingLevelsKey
        ? headingLevelsKey.split(',').map(Number)
        : []
      : undefined;
    const stableTypes = hasTypes
      ? {
          ...(typeBoard !== undefined ? { board: typeBoard } : {}),
          ...(typeBoardArrow !== undefined
            ? { boardArrow: typeBoardArrow }
            : {}),
          ...(typeBoardFrame !== undefined
            ? { boardFrame: typeBoardFrame }
            : {}),
          ...(typeBoardNote !== undefined ? { boardNote: typeBoardNote } : {}),
          ...(typeCallout !== undefined ? { callout: typeCallout } : {}),
          ...(typeDetails !== undefined ? { details: typeDetails } : {}),
          ...(typeFootnote !== undefined ? { footnote: typeFootnote } : {}),
          ...(typeFootnoteDefinition !== undefined
            ? { footnoteDefinition: typeFootnoteDefinition }
            : {}),
          ...(typeHeading !== undefined ? { heading: typeHeading } : {}),
          ...(typeHorizontalRule !== undefined
            ? { horizontalRule: typeHorizontalRule }
            : {}),
          ...(typeSummary !== undefined ? { summary: typeSummary } : {}),
        }
      : undefined;

    return {
      ...(defaultStageWidth !== undefined && defaultStageHeight !== undefined
        ? {
            defaultStageSize: {
              height: defaultStageHeight,
              width: defaultStageWidth,
            },
          }
        : {}),
      ...(frameOrder !== undefined ? { frameOrder } : {}),
      ...(getHeadingLevel !== undefined ? { getHeadingLevel } : {}),
      ...(headingLevels !== undefined ? { headingLevels } : {}),
      ...(includeHidden !== undefined ? { includeHidden } : {}),
      ...(isHiddenSlide !== undefined ? { isHiddenSlide } : {}),
      ...(isSpeakerNote !== undefined ? { isSpeakerNote } : {}),
      ...(lensName !== undefined ? { name: lensName } : {}),
      ...(readOnly !== undefined ? { readOnly } : {}),
      ...(splitBy !== undefined ? { splitBy } : {}),
      ...(title !== undefined ? { title } : {}),
      ...(stableTypes !== undefined ? { types: stableTypes } : {}),
    };
  }, [
    defaultStageHeight,
    defaultStageWidth,
    frameOrder,
    getHeadingLevel,
    hasHeadingLevels,
    hasOptions,
    hasTypes,
    headingLevelsKey,
    includeHidden,
    isHiddenSlide,
    isSpeakerNote,
    lensName,
    readOnly,
    splitBy,
    title,
    typeBoard,
    typeBoardArrow,
    typeBoardFrame,
    typeBoardNote,
    typeCallout,
    typeDetails,
    typeFootnote,
    typeFootnoteDefinition,
    typeHeading,
    typeHorizontalRule,
    typeSummary,
  ]);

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
      stableOptions
    );
  }, [
    anchorBlockId,
    boardRootKey,
    documentSlideIndex,
    excludedBoardsKey,
    fallbackBlockIdsKey,
    frameId,
    kind,
    slideIndex,
    slideKey,
    stableOptions,
  ]);
}

function formatSlideFramePrintStyles(
  slide: DeckSlide,
  stageSize: DeckStageSize
): Readonly<{
  boxStyle: string;
  stageStyle: string;
}> {
  const scale = Math.min(
    stageSize.width / slide.stageSize.width,
    stageSize.height / slide.stageSize.height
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
 * `@page` matching the deck's stage dimensions (16:9 by default, or persisted
 * `4:5` / `1:1` / `9:16`) and invoke the browser print dialog.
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
  const storedDesign = readDeckDesignRecord(valueGet(editor));
  const stageSize =
    options.defaultStageSize ??
    (storedDesign?.aspectRatio
      ? resolveDeckStageSize(storedDesign.aspectRatio)
      : { height: PRINT_STAGE_HEIGHT, width: PRINT_STAGE_WIDTH });
  const doc = resolveProjectedEditorDocument(editor, projectionMode);
  const deck = projectDeck(doc, { ...options, defaultStageSize: stageSize });

  if (deck.slides.length === 0) return false;

  const { renderToStaticMarkup } = await import('react-dom/server');
  const autoFitEnabled = storedDesign?.autoFit ?? true;
  const renderedSlides: string[] = [];

  for (const slide of deck.slides) {
    const html = await renderStaticHtml(editor, {
      document: slide.document as unknown as EditorDocumentValue,
      presentation,
      projection: projectionMode,
      renderToStaticMarkup,
    });
    const noteMarkup =
      includeNotes && slide.notesText.trim().length > 0
        ? `<aside class="deck-print-notes">${escapeHtml(
            slide.notesText
          )}</aside>`
        : '';
    const inner = (() => {
      if (slide.kind !== 'frame') {
        const compact = isCompactDeckSlide(slide);
        const fitScale = autoFitEnabled
          ? estimateDeckSlideFitScale(slide, stageSize)
          : 1;
        const stageClass = compact
          ? 'deck-doc-stage is-compact'
          : 'deck-doc-stage';
        const fitStyle =
          fitScale < 1
            ? ` style="width:${(100 / fitScale).toFixed(4)}%;transform:scale(${fitScale});transform-origin:top left;"`
            : '';

        return `<div class="${stageClass}" data-deck-autofit-scale="${fitScale}"><div class="deck-doc-fit"${fitStyle}>${html.data}</div></div>`;
      }

      const { boxStyle, stageStyle } = formatSlideFramePrintStyles(
        slide,
        stageSize
      );

      return `<div class="deck-frame-viewport"><div class="deck-frame-box" style="${boxStyle}"><div class="deck-frame-stage" style="${stageStyle}">${html.data}</div></div></div>`;
    })();

    renderedSlides.push(
      `<section class="deck-print-slide" data-slide-id="${escapeHtml(
        slide.id
      )}">${inner}${noteMarkup}</section>`
    );
  }

  const ownerDoc = resolveWindow(editor)?.document ?? document;
  const resolvedTheme = options.theme
    ? resolveDeckTheme(options.theme)
    : storedDesign
      ? resolveDeckDesignTokens(valueGet(editor), 'minimal')
      : null;
  const isDarkTheme =
    options.theme === 'dark' ||
    (resolvedTheme !== null && isDarkBackgroundHex(resolvedTheme.background));
  const printBodyClass = escapeHtml(
    isDarkTheme
      ? `${stripDarkClass(ownerDoc.body.className)} dark`.trim()
      : stripDarkClass(ownerDoc.body.className)
  );
  const styles = readAppStyles(ownerDoc);
  const themeVarsCss = resolvedTheme
    ? `:root { ${Object.entries(deckThemeToCssVars(resolvedTheme))
        .map(([k, v]) => `${k}: ${v};`)
        .join(
          ' '
        )} --deck-accent-fg: ${getReadableForeground(resolvedTheme.accent)}; }`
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
    `@page { size: ${stageSize.width}px ${stageSize.height}px; margin: 0; }`,
    `html, body { margin: 0; padding: 0; background: ${pageBg}; color: ${pageFg}; color-scheme: ${isDarkTheme ? 'dark' : 'light'}; -webkit-print-color-adjust: exact; print-color-adjust: exact; }`,
    '*, *::before, *::after { animation-delay: -1s !important; animation-duration: 1ms !important; animation-iteration-count: 1 !important; animation-fill-mode: forwards !important; transition: none !important; }',
    `.deck-print-slide { position: relative; width: ${stageSize.width}px; height: ${stageSize.height}px; box-sizing: border-box; overflow: hidden; break-after: page; page-break-after: always; display: flex; flex-direction: column; justify-content: center; background: ${pageBg}; color: ${pageFg}; font-family: ${resolvedTheme?.fontFamily ?? 'inherit'}; -webkit-print-color-adjust: exact; print-color-adjust: exact; }`,
    '.deck-print-slide:last-child { break-after: auto; page-break-after: auto; }',
    '.deck-doc-stage { padding: 56px 72px; width: 100%; height: 100%; box-sizing: border-box; overflow: hidden; }',
    '.deck-doc-stage.is-compact { padding: 40px 56px; }',
    '.deck-doc-stage.is-compact table { margin-top: 10px; margin-bottom: 10px; }',
    '.deck-doc-stage.is-compact th, .deck-doc-stage.is-compact td { padding-top: 8px; padding-bottom: 8px; }',
    '.deck-doc-fit { width: 100%; }',
    '.deck-doc-stage .editor-editor { white-space: break-spaces; overflow-wrap: break-word; }',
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
    (current) => current.state.readOnly,
    { dependsOn: 'readOnly' }
  );
  const hasPendingAuthored = useEditorSelector(
    editor,
    (current) => {
      if (authored) return false;

      const plugin = current.plugin(AuthoredPlugin);

      return (
        plugin.installed &&
        authoredChanges(current, { limit: 1 }).items.length > 0
      );
    },
    { dependsOn: 'authored' }
  );

  const hasBoardPlugin = useEditorSelector(
    editor,
    (current) =>
      current.state.schema.isVoid({ children: [{ text: '' }], type: 'board' }),
    { dependsOn: 'structure' }
  );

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
  const hasLiveBoardFrame =
    slide.kind === 'frame' &&
    !effectiveReadOnly &&
    Boolean(slide.source.boardRootKey) &&
    hasBoardPlugin;
  const requiresStaticFallback =
    (slide.kind === 'frame' && !hasLiveBoardFrame) ||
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

  const liveClassName = cn(
    'relative whitespace-break-spaces break-words outline-none',
    hasLiveBoardFrame ? 'size-full' : 'w-full',
    hasLiveBoardFrame &&
      '[&_.editor-gutterLeft]:hidden! [&_[data-board]]:my-0! [&_[data-board]]:h-[100cqh]! [&_[data-board]]:w-[100cqw]! [&_[data-board]]:rounded-none! [&_[data-board]]:border-0! [&_[data-board]]:bg-transparent! [&_[data-board]]:bg-none! [&_[data-board-frame-name]]:hidden! [&_.editor-boardFrame]:border-transparent!',
    staticClassName === undefined &&
      slide.kind === 'document' &&
      cn(
        DEFAULT_SLIDE_TYPOGRAPHY_CLASS_NAME,
        DEFAULT_LIVE_SLIDE_CARD_CLASS_NAME
      ),
    staticClassName,
    className
  );
  const { id: slideId, slideNumber } = slide;
  const liveSlideRef = React.useRef<HTMLDivElement>(null);

  React.useLayoutEffect(() => {
    const container = liveSlideRef.current;

    if (!hasLiveBoardFrame || !container) return undefined;

    let raf = 0;
    let fittedSize = '';
    let observedBoard: HTMLElement | null = null;
    let stopBoardResize: (() => void) | null = null;

    // The board camera ignores Shift+1 until its own ResizeObserver has
    // measured the surface. Resize notifications land after a frame's rAF
    // callbacks, so watch the board itself and fit on the frame after each
    // new non-zero size.
    const scheduleBoardFit = (retries = 30) => {
      window.cancelAnimationFrame(raf);
      raf = window.requestAnimationFrame(() => {
        const board = container.querySelector<HTMLElement>('[data-board]');
        const focusTarget =
          container.querySelector<HTMLElement>('[data-board-focus]');

        if (!board || !focusTarget) {
          if (retries > 0) scheduleBoardFit(retries - 1);

          return;
        }
        if (board !== observedBoard) {
          stopBoardResize?.();
          observedBoard = board;
          stopBoardResize = observeResize(board, () => scheduleBoardFit());

          return;
        }

        const { height, width } = board.getBoundingClientRect();
        const size = `${Math.round(width)}x${Math.round(height)}`;

        if (width <= 0 || height <= 0 || size === fittedSize) return;

        fittedSize = size;
        focusTarget.dispatchEvent(
          new KeyboardEvent('keydown', {
            bubbles: true,
            cancelable: true,
            code: 'Digit1',
            key: '!',
            shiftKey: true,
          })
        );
      });
    };

    scheduleBoardFit();

    return () => {
      window.cancelAnimationFrame(raf);
      stopBoardResize?.();
    };
  }, [hasLiveBoardFrame, slideId]);

  // Parents re-project the deck on every commit, handing DeckLiveSlide a new
  // slide object per keystroke. Keeping the EditorRoot element reference stable
  // on primitive slide metadata skips inner editor re-renders even without
  // React Compiler, while the slide-number label stays stable as the heading changes.
  const liveSlideElement = React.useMemo(() => {
    if (requiresStaticFallback || !slideLens || !slideEditor) return null;

    return (
      <div
        className={hasLiveBoardFrame ? 'relative size-full' : 'relative w-full'}
        ref={liveSlideRef}
        style={hasLiveBoardFrame ? { containerType: 'size' } : undefined}
      >
        <EditorRoot
          editor={slideEditor}
          lens={effectiveAuthored ? undefined : slideLens}
          primary={false}
          readOnly={effectiveReadOnly}
          suppressInstanceWarning
        >
          <EditorContent
            stages={editorViewStages}
            aria-label={`Slide ${slideNumber}`}
            className={liveClassName}
            data-deck-live-frame={hasLiveBoardFrame ? 'true' : undefined}
            data-deck-live-slide={slideId}
            data-deck-slide-mode="live"
            data-deck-slide-writable={effectiveReadOnly ? 'false' : 'true'}
            disableDefaultStyles
            readOnly={effectiveReadOnly}
          />
        </EditorRoot>
      </div>
    );
  }, [
    effectiveAuthored,
    effectiveReadOnly,
    hasLiveBoardFrame,
    liveClassName,
    requiresStaticFallback,
    slideEditor,
    slideId,
    slideLens,
    slideNumber,
  ]);

  if (!liveSlideElement) {
    return (
      <EditorStatic
        className={cn(
          'whitespace-break-spaces break-words',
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

  return liveSlideElement;
}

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

function DeckStaticLiveLensThumbnail({
  className,
  editor,
  options,
  presentation,
  slide,
  staticClassName,
}: Readonly<{
  className?: string;
  editor: Editor;
  options?: ProjectDeckOptions;
  presentation: readonly BasePluginInput[];
  slide: DeckSlide;
  staticClassName?: string;
}>) {
  const lensOptions = React.useMemo<DeckSlideLensOptions>(
    () => ({ ...options, readOnly: true }),
    [options]
  );
  const slideLens = useDeckSlideLens(slide, lensOptions);
  const slideView = React.useMemo(
    () =>
      slideLens
        ? createEditorView(editor, { lens: slideLens, readOnly: true })
        : null,
    [editor, slideLens]
  );

  const slideRevision = useEditorSelector(
    slideView ?? editor,
    (current) => current.state.version,
    { dependsOn: 'document' }
  );

  if (!slideView) {
    return (
      <EditorStatic
        className={cn(
          'whitespace-break-spaces break-words',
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
    <EditorStatic
      className={cn(
        'whitespace-break-spaces break-words',
        staticClassName === undefined &&
          slide.kind === 'document' &&
          DEFAULT_SLIDE_TYPOGRAPHY_CLASS_NAME,
        staticClassName,
        className
      )}
      data-deck-thumb-rev={slideRevision}
      editor={slideView}
      presentation={presentation}
    />
  );
}

/**
 * One projected slide scaled to fit its viewport. Defaults to `mode="live"`
 * using a bidirectional Plite `#4` `EditorLens` over live Plate plugins; pass
 * `mode="static"` for non-interactive thumbnails (overview grid, next preview).
 * Pass `liveThumbnail` on the active static thumbnail so it updates directly
 * from a persistent read-only lens view without per-keystroke `projectEditorView`
 * allocation.
 */
export function DeckSlideCanvas({
  accentStyle = 'color',
  aspectRatio,
  autoFit = true,
  className,
  contentClassName,
  editable = true,
  editor,
  liveThumbnail = false,
  mode = 'live',
  onAutoFitScaleChange,
  onCondenseSlide,
  onOverflowChange,
  onPhotoIssueChange,
  onSplitSlide,
  options,
  photoTextStyle = 'plain',
  presentation,
  projection = 'accepted',
  revealedStep,
  showSafeZones = false,
  slide,
  slideClassName,
  staticClassName,
  theme,
}: DeckSlideClassNames &
  Readonly<{
    accentStyle?: DeckAccentStyle;
    aspectRatio?: DeckAspectRatio;
    autoFit?: boolean;
    className?: string;
    editable?: boolean;
    editor: Editor;
    liveThumbnail?: boolean;
    mode?: DeckSlideRenderMode;
    onAutoFitScaleChange?: (scale: number) => void;
    onCondenseSlide?: () => void;
    onOverflowChange?: (overflowPx: number) => void;
    onPhotoIssueChange?: (issue: DeckReadabilityIssue | null) => void;
    onSplitSlide?: (splitBlockIndex?: number) => void;
    options?: ProjectDeckOptions;
    photoTextStyle?: DeckPhotoTextStyle;
    presentation: readonly BasePluginInput[];
    projection?: 'accepted' | 'proposed';
    revealedStep?: number;
    showSafeZones?: boolean;
    slide: DeckSlide;
    theme?: DeckThemeName | DeckThemeTokens;
  }>) {
  const viewportRef = React.useRef<HTMLDivElement>(null);
  const stageContentRef = React.useRef<HTMLDivElement>(null);
  const fitInnerRef = React.useRef<HTMLDivElement>(null);
  const [scale, setScale] = React.useState(1);
  const [autoFitState, setAutoFitState] = React.useState<{
    contentHeight: number;
    scale: number;
    slideId: string;
  }>({ contentHeight: 0, scale: 1, slideId: '' });
  const [overflowState, setOverflowState] = React.useState<{
    firstBlockIndex?: number;
    px: number;
    slideId: string;
  }>({ px: 0, slideId: '' });
  const [scrollHintState, setScrollHintState] = React.useState<{
    more: boolean;
    slideId: string;
  }>({ more: false, slideId: '' });
  const compactSlide = React.useMemo(() => isCompactDeckSlide(slide), [slide]);
  const autoFitScale =
    autoFit && slide.kind === 'document' && autoFitState.slideId === slide.id
      ? autoFitState.scale
      : 1;
  const fitContentHeight =
    autoFit && slide.kind === 'document' && autoFitState.slideId === slide.id
      ? autoFitState.contentHeight
      : 0;
  const overflowPx =
    slide.kind === 'document' && overflowState.slideId === slide.id
      ? overflowState.px
      : 0;
  const firstOverflowBlockIndex =
    slide.kind === 'document' && overflowState.slideId === slide.id
      ? overflowState.firstBlockIndex
      : undefined;
  const isScrollableStage =
    mode === 'live' && slide.kind === 'document' && overflowPx > 0;
  const hasMoreBelow =
    isScrollableStage &&
    scrollHintState.slideId === slide.id &&
    scrollHintState.more;

  const themeVars = React.useMemo(
    () => (theme ? deckThemeToCssVars(theme) : undefined),
    [theme]
  );
  const resolvedTheme = React.useMemo(
    () => (theme ? resolveDeckTheme(theme) : null),
    [theme]
  );
  const themeName = isDeckThemeName(theme) ? theme : undefined;
  const accentFg = React.useMemo(
    () =>
      resolvedTheme ? getReadableForeground(resolvedTheme.accent) : '#ffffff',
    [resolvedTheme]
  );
  const outlineShadow = React.useMemo(
    () =>
      photoTextStyle === 'outline'
        ? buildDeckOutlineTextShadow(
            Math.round((resolvedTheme?.heroSizePx ?? 56) * autoFitScale)
          )
        : undefined,
    [autoFitScale, photoTextStyle, resolvedTheme?.heroSizePx]
  );
  const effectiveAspectRatio: DeckAspectRatio =
    aspectRatio ??
    (slide.stageSize.width === 1080 && slide.stageSize.height === 1350
      ? '4:5'
      : slide.stageSize.width === 1080 && slide.stageSize.height === 1080
        ? '1:1'
        : slide.stageSize.width === 1080 && slide.stageSize.height === 1920
          ? '9:16'
          : '16:9');
  const stageSize =
    slide.kind === 'frame'
      ? resolveDeckStageSize(effectiveAspectRatio)
      : slide.stageSize;
  const safeZones = React.useMemo(
    () => (showSafeZones ? getDeckSafeZones(effectiveAspectRatio) : []),
    [effectiveAspectRatio, showSafeZones]
  );

  React.useLayoutEffect(() => {
    const el = viewportRef.current;

    if (!el) return undefined;

    const update = () => {
      const rect = el.getBoundingClientRect();

      if (rect.width <= 0 || rect.height <= 0) return;
      const next = Math.min(
        rect.width / stageSize.width,
        rect.height / stageSize.height
      );

      const resolved = Number.isFinite(next) && next > 0 ? next : 1;

      setScale((prev) => (Math.abs(prev - resolved) < 1e-4 ? prev : resolved));
    };

    update();

    return observeResize(el, update);
  }, [stageSize.height, stageSize.width]);

  const autoFitScaleRef = React.useRef(autoFitScale);

  React.useLayoutEffect(() => {
    autoFitScaleRef.current = autoFitScale;
  }, [autoFitScale]);

  // Measure vertical overflow and derive bounded whole-content fit scaling
  // (`1.0` down to `DECK_AUTOFIT_MIN_SCALE`) with zero interleaved DOM writes.
  React.useEffect(() => {
    if (slide.kind !== 'document') {
      onOverflowChange?.(0);
      onAutoFitScaleChange?.(1);

      return undefined;
    }

    const stageEl = stageContentRef.current;
    const fitEl = fitInnerRef.current;

    if (!stageEl || !fitEl) return undefined;

    const measure = () => {
      const clientH = stageEl.clientHeight;
      const fallbackPad = compactSlide ? 80 : 112;
      let padY = fallbackPad;

      if (
        typeof window !== 'undefined' &&
        typeof window.getComputedStyle === 'function'
      ) {
        const cs = window.getComputedStyle(stageEl);
        const parsed =
          Number.parseFloat(cs.paddingTop || '0') +
          Number.parseFloat(cs.paddingBottom || '0');

        if (Number.isFinite(parsed) && parsed > 0) padY = parsed;
      }

      const availH = Math.max(0, clientH - padY);
      const naturalH =
        fitEl.offsetHeight > 0 ? fitEl.offsetHeight : fitEl.scrollHeight;
      const currentScale = autoFitScaleRef.current;
      let chosenScale = 1;

      if (autoFit && availH > 0 && naturalH > 0) {
        chosenScale = DECK_AUTOFIT_MIN_SCALE;

        for (const candidate of DECK_AUTOFIT_STEPS) {
          const margin = candidate > currentScale ? -24 : 4;
          const projectedVisualH =
            candidate > currentScale
              ? naturalH * ((candidate * candidate) / currentScale)
              : naturalH * candidate;

          if (projectedVisualH <= availH + margin) {
            chosenScale = candidate;
            break;
          }
        }
      }

      const visualH = Math.ceil(naturalH * chosenScale);
      const nextOverflow =
        availH > 0 && naturalH > 0
          ? (() => {
              const delta = Math.max(0, Math.round(visualH - availH));

              return delta > 4 ? delta : 0;
            })()
          : 0;

      let firstBlockIndex: number | undefined;

      if (mode === 'live' && nextOverflow > 0 && availH > 0) {
        const liveRoot = fitEl.querySelector<HTMLElement>(
          '[data-deck-live-slide]'
        );

        if (liveRoot) {
          const blocks = Array.from(liveRoot.children).filter(
            (child): child is HTMLElement => child instanceof HTMLElement
          );

          for (let idx = 0; idx < blocks.length; idx += 1) {
            const el = blocks[idx];

            if (!el) continue;
            const bottom = (el.offsetTop + el.offsetHeight) * chosenScale;

            if (bottom > availH + 4) {
              firstBlockIndex = idx;
              break;
            }
          }
        }
      }

      setAutoFitState((prev) =>
        prev.slideId === slide.id &&
        Math.abs(prev.scale - chosenScale) < 1e-4 &&
        Math.abs(prev.contentHeight - naturalH) <= 1
          ? prev
          : { contentHeight: naturalH, scale: chosenScale, slideId: slide.id }
      );
      onAutoFitScaleChange?.(chosenScale);

      setOverflowState((prev) =>
        prev.slideId === slide.id &&
        prev.px === nextOverflow &&
        prev.firstBlockIndex === firstBlockIndex
          ? prev
          : {
              firstBlockIndex,
              px: nextOverflow,
              slideId: slide.id,
            }
      );
      onOverflowChange?.(nextOverflow);

      const more =
        nextOverflow > 0 &&
        stageEl.scrollTop + stageEl.clientHeight <
          Math.max(stageEl.scrollHeight, visualH + padY) - 6;

      setScrollHintState((prev) =>
        prev.slideId === slide.id && prev.more === more
          ? prev
          : { more, slideId: slide.id }
      );
    };

    let active = true;
    const runMeasure = () => {
      if (!active) return;
      measure();
    };

    if (typeof queueMicrotask === 'function') {
      queueMicrotask(runMeasure);
    }

    const raf =
      typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame(runMeasure)
        : null;

    const liveEditorRoot = fitEl.querySelector<HTMLElement>(
      '[data-deck-live-slide]'
    );
    const stopResize = observeResize(
      [stageEl, fitEl, liveEditorRoot],
      runMeasure
    );

    return () => {
      active = false;
      if (raf !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(raf);
      }
      stopResize();
    };
  }, [
    autoFit,
    compactSlide,
    mode,
    onAutoFitScaleChange,
    onOverflowChange,
    slide.document,
    slide.id,
    slide.kind,
    slide.stageSize.height,
    slide.stageSize.width,
  ]);

  // Sample photo luminance/busyness behind overlaid text when images overlap copy.
  React.useEffect(() => {
    if (mode !== 'live' || slide.kind !== 'document' || !onPhotoIssueChange) {
      return undefined;
    }

    const stageEl = stageContentRef.current;

    if (!stageEl) return undefined;

    const inspectPhotos = () => {
      const imgs = [...stageEl.querySelectorAll<HTMLImageElement>('img')];

      if (imgs.length === 0) {
        onPhotoIssueChange(null);

        return;
      }

      const textEls = [
        ...stageEl.querySelectorAll<HTMLElement>('h1, h2, h3, p'),
      ].filter((el) => (el.textContent?.trim().length ?? 0) > 0);
      let found: DeckReadabilityIssue | null = null;

      for (const img of imgs) {
        const imgRect = img.getBoundingClientRect();

        if (imgRect.width <= 0 || imgRect.height <= 0) continue;

        for (const textEl of textEls) {
          const textRect = textEl.getBoundingClientRect();
          const ix0 = Math.max(imgRect.left, textRect.left);
          const iy0 = Math.max(imgRect.top, textRect.top);
          const ix1 = Math.min(imgRect.right, textRect.right);
          const iy1 = Math.min(imgRect.bottom, textRect.bottom);

          if (ix1 - ix0 < 16 || iy1 - iy0 < 16) continue;

          const scaleX = img.naturalWidth / imgRect.width;
          const scaleY = img.naturalHeight / imgRect.height;

          found = analyzePhotoRegionReadability(
            img,
            {
              height: (iy1 - iy0) * scaleY,
              width: (ix1 - ix0) * scaleX,
              x: (ix0 - imgRect.left) * scaleX,
              y: (iy0 - imgRect.top) * scaleY,
            },
            0,
            photoTextStyle,
            slide.index
          );
          if (found) break;
        }
        if (found) break;
      }

      onPhotoIssueChange(found);
    };

    const raf =
      typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame(inspectPhotos)
        : null;

    return () => {
      if (raf !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(raf);
      }
    };
  }, [
    mode,
    onPhotoIssueChange,
    photoTextStyle,
    slide.id,
    slide.index,
    slide.kind,
  ]);

  const stepCount =
    mode === 'live' &&
    !editable &&
    revealedStep !== undefined &&
    slide.kind === 'document'
      ? countDeckSlideSteps(slide)
      : 0;

  // Progressive step visibility on live audience slides; hostless/static/edit
  // mounts leave all blocks fully visible.
  React.useLayoutEffect(() => {
    if (mode !== 'live' || editable || revealedStep === undefined) return;

    const stageEl = stageContentRef.current;

    if (!stageEl) return;

    const editorRoot = stageEl.querySelector<HTMLElement>(
      '[data-deck-live-slide]'
    );

    if (!editorRoot) return;

    const blocks = Array.from(editorRoot.children).filter(
      (child): child is HTMLElement => child instanceof HTMLElement
    );
    const activeStepping = slide.kind === 'document' && stepCount > 0;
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
  }, [editable, mode, revealedStep, slide.id, slide.kind, stepCount]);

  const hasBoardPlugin = useEditorSelector(
    editor,
    (current) =>
      current.state.schema.isVoid({ children: [{ text: '' }], type: 'board' }),
    { dependsOn: 'structure' }
  );
  const isLiveBoardFrame =
    mode === 'live' &&
    editable &&
    slide.kind === 'frame' &&
    Boolean(slide.source.boardRootKey) &&
    hasBoardPlugin;

  return (
    <div
      className={cn(
        'relative flex size-full items-center justify-center',
        mode === 'live' ? 'overflow-visible' : 'overflow-hidden',
        className
      )}
      ref={viewportRef}
    >
      <style href="deck-slide-typography" precedence="default">
        {DECK_SLIDE_TYPOGRAPHY_CSS}
      </style>
      <div
        className={cn(
          'relative overflow-hidden border bg-background text-foreground shadow-2xl',
          themeName === 'dark' && 'dark',
          slideClassName
        )}
        data-deck-accent-style={accentStyle}
        data-deck-aspect-ratio={effectiveAspectRatio}
        data-deck-autofit={autoFit ? 'true' : undefined}
        data-deck-autofit-scale={
          autoFitScale < 1 ? String(autoFitScale) : undefined
        }
        data-deck-compact={compactSlide ? 'true' : undefined}
        data-deck-photo-text={photoTextStyle}
        data-deck-scrollable={isScrollableStage ? 'true' : undefined}
        data-deck-slide-kind={slide.kind}
        data-deck-slide-mode={mode}
        data-deck-theme={themeName}
        data-slide-id={slide.id}
        style={{
          ...(themeVars as React.CSSProperties | undefined),
          ...({
            '--deck-accent-fg': accentFg,
            '--deck-autofit-scale': String(autoFitScale),
            ...(resolvedTheme
              ? {
                  '--primary': resolvedTheme.accent,
                  '--primary-foreground': accentFg,
                  '--records-chart-accent': resolvedTheme.accent,
                }
              : {}),
            ...(outlineShadow
              ? { '--deck-outline-shadow': outlineShadow }
              : {}),
          } as React.CSSProperties),
          ...(resolvedTheme
            ? {
                backgroundColor: resolvedTheme.background,
                borderColor: resolvedTheme.border,
                borderRadius: `${resolvedTheme.radiusPx ?? 12}px`,
                color: resolvedTheme.foreground,
                fontFamily: resolvedTheme.fontFamily,
              }
            : { borderRadius: '0.5rem' }),
          height: stageSize.height * scale,
          width: stageSize.width * scale,
        }}
      >
        <div
          className={cn(
            'relative',
            isScrollableStage
              ? 'overflow-x-hidden overflow-y-auto overscroll-contain'
              : 'overflow-hidden',
            slide.kind === 'document' &&
              (compactSlide
                ? cn('box-border p-10', COMPACT_SLIDE_DENSITY_CLASS_NAME)
                : slide.index === 0
                  ? 'box-border p-14'
                  : 'box-border px-14 py-12'),
            // Vertically center only cover slides; content slides share one
            // fixed top margin so headings never jump between slides.
            slide.kind === 'document' &&
              slide.index === 0 &&
              !isScrollableStage &&
              'flex flex-col justify-center-safe',
            contentClassName
          )}
          onScroll={
            isScrollableStage
              ? (event) => {
                  const target = event.currentTarget;
                  const more =
                    target.scrollTop + target.clientHeight <
                    target.scrollHeight - 6;

                  setScrollHintState((prev) =>
                    prev.slideId === slide.id && prev.more === more
                      ? prev
                      : { more, slideId: slide.id }
                  );
                }
              : undefined
          }
          ref={stageContentRef}
          style={
            isLiveBoardFrame
              ? { height: '100%', width: '100%' }
              : {
                  height: stageSize.height,
                  transform: `scale(${scale})`,
                  transformOrigin: 'top left',
                  width: stageSize.width,
                }
          }
        >
          {slide.kind === 'document' ? (
            <div
              className="relative w-full shrink-0"
              data-slot="deck-fit-wrapper"
              style={
                autoFitScale < 1 && fitContentHeight > 0
                  ? { height: Math.ceil(fitContentHeight * autoFitScale) }
                  : undefined
              }
            >
              <div
                className="relative"
                data-slot="deck-fit-inner"
                ref={fitInnerRef}
                style={
                  autoFitScale < 1
                    ? {
                        transform: `scale(${autoFitScale})`,
                        transformOrigin: 'top left',
                        width: `${(100 / autoFitScale).toFixed(4)}%`,
                      }
                    : { width: '100%' }
                }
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
                ) : liveThumbnail && !slide.source.hasNestedRedactions ? (
                  <DeckStaticLiveLensThumbnail
                    editor={editor}
                    options={options}
                    presentation={presentation}
                    slide={slide}
                    staticClassName={staticClassName}
                  />
                ) : (
                  <EditorStatic
                    className={cn(
                      'whitespace-break-spaces break-words',
                      staticClassName === undefined &&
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
          ) : mode === 'live' ? (
            <div className="flex size-full flex-col">
              {slide.title && (
                <div
                  className="shrink-0"
                  style={{
                    paddingLeft: Math.round(56 * scale),
                    paddingRight: Math.round(56 * scale),
                    paddingTop: Math.round(48 * scale),
                  }}
                >
                  <h2
                    className="m-0 border-b pb-2 font-semibold tracking-tight"
                    style={{
                      borderColor: resolvedTheme?.border ?? 'var(--border)',
                      fontFamily: resolvedTheme?.headingFontFamily ?? 'inherit',
                      fontSize: `${(36 * scale).toFixed(2)}px`,
                      lineHeight: 1.2,
                    }}
                  >
                    {slide.title}
                  </h2>
                </div>
              )}
              <div className="relative min-h-0 flex-1">
                <DeckLiveSlide
                  editable={editable}
                  editor={editor}
                  options={options}
                  presentation={presentation}
                  projection={projection}
                  slide={slide}
                  staticClassName={staticClassName}
                />
              </div>
            </div>
          ) : (
            (() => {
              const headerH = slide.title ? 124 : 0;
              const padX = 56;
              const padY = 24;
              const availW = Math.max(1, stageSize.width - padX * 2);
              const availH = Math.max(1, stageSize.height - headerH - padY * 2);
              const fitScale = Math.min(
                availW / Math.max(1, slide.stageSize.width),
                availH / Math.max(1, slide.stageSize.height)
              );
              const boxW = Math.round(slide.stageSize.width * fitScale);
              const boxH = Math.round(slide.stageSize.height * fitScale);

              return (
                <div
                  className="flex size-full flex-col"
                  data-slot="deck-static-frame-fit"
                >
                  {slide.title && (
                    <div className="shrink-0 px-14 pt-12">
                      <h2
                        className="m-0 border-b pb-2 font-semibold tracking-tight"
                        style={{
                          borderColor: resolvedTheme?.border ?? 'var(--border)',
                          fontFamily:
                            resolvedTheme?.headingFontFamily ?? 'inherit',
                          fontSize: '2.25rem',
                          lineHeight: 1.2,
                        }}
                      >
                        {slide.title}
                      </h2>
                    </div>
                  )}
                  <div className="flex min-h-0 flex-1 items-center justify-center px-14 py-6">
                    <div
                      className="relative overflow-hidden"
                      style={{ height: boxH, width: boxW }}
                    >
                      <div
                        style={{
                          height: slide.stageSize.height,
                          transform: `scale(${fitScale})`,
                          transformOrigin: 'top left',
                          width: slide.stageSize.width,
                        }}
                      >
                        <EditorStatic
                          className={cn(
                            'whitespace-break-spaces break-words [&_[data-board]]:h-full! [&_[data-board]]:w-full! [&_[data-board]]:bg-transparent! [&_[data-board]]:bg-none! [&_.editor-boardFrame]:hidden!',
                            staticClassName
                          )}
                          document={
                            slide.document as unknown as EditorDocumentValue
                          }
                          editor={editor}
                          presentation={presentation}
                        />
                      </div>
                    </div>
                  </div>
                </div>
              );
            })()
          )}
        </div>

        {safeZones.length > 0 && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 z-15"
            data-slot="deck-safe-zones"
          >
            {safeZones.map((zone) => (
              <div
                className="absolute flex items-center justify-center border border-rose-500/80 bg-rose-500/20 text-[10px] font-medium text-rose-100"
                data-safe-zone={zone.id}
                key={zone.id}
                style={{
                  height: `${zone.heightPct.toFixed(2)}%`,
                  left: `${zone.leftPct.toFixed(2)}%`,
                  top: `${zone.topPct.toFixed(2)}%`,
                  width: `${zone.widthPct.toFixed(2)}%`,
                }}
              >
                <span className="rounded bg-rose-950/75 px-1.5 py-0.5 text-[9px] tracking-wide uppercase">
                  {zone.label}
                </span>
              </div>
            ))}
          </div>
        )}

        {isScrollableStage && !editable && hasMoreBelow && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 z-15 flex h-12 items-end justify-center pb-2"
            data-slot="deck-scroll-hint"
            style={{
              background: `linear-gradient(to top, ${resolvedTheme?.background ?? 'var(--background)'}, transparent)`,
            }}
          >
            <span className="inline-flex items-center gap-1 rounded-full border border-border/60 bg-background/85 px-2.5 py-0.5 text-[10px] font-medium text-muted-foreground shadow-xs backdrop-blur-xs">
              <ChevronDown className="size-3" />
              Scroll for more
            </span>
          </div>
        )}

        {mode === 'live' && editable && overflowPx > 0 && (
          <div
            className="pointer-events-auto absolute right-3 bottom-3 z-20 flex items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-950/90 px-2.5 py-1 text-[11px] font-medium text-amber-100 shadow-sm backdrop-blur-sm"
            data-slot="deck-overflow-badge"
            role="status"
          >
            <TriangleAlert className="size-3 shrink-0 text-amber-300" />
            <span>Overflow +{overflowPx}px</span>
            {onSplitSlide && (
              <button
                className="ml-0.5 inline-flex items-center gap-1 rounded-full bg-amber-200 px-2 py-0.5 text-[10px] font-semibold text-amber-950 transition-colors hover:bg-white"
                data-slot="deck-split-slide"
                onClick={(event) => {
                  event.stopPropagation();
                  onSplitSlide(firstOverflowBlockIndex);
                }}
                type="button"
              >
                <Scissors className="size-2.5" />
                Split slide
              </button>
            )}
            {onCondenseSlide && (
              <button
                className="inline-flex items-center gap-1 rounded-full border border-amber-300/40 px-2 py-0.5 text-[10px] font-medium text-amber-100 transition-colors hover:bg-amber-900"
                data-slot="deck-condense-slide"
                onClick={(event) => {
                  event.stopPropagation();
                  onCondenseSlide();
                }}
                type="button"
              >
                <PlateAiIcon className="size-2.5" />
                Condense
              </button>
            )}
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
  defaultShowNotes = false,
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
      defaultShowNotes={defaultShowNotes}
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
const NOTES_FONT_SIZES = [12, 14, 16, 18, 21, 24] as const;
const NOTES_FONT_STORAGE_KEY = 'deck-notes-font-px';

function isDarkBackgroundHex(hex: string): boolean {
  const clean = hex.trim().replace('#', '');

  if (clean.length !== 6) return false;
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);

  return (r * 299 + g * 587 + b * 114) / 1000 < 128;
}

function readStoredNotesFontPx(): number {
  if (typeof window === 'undefined') return 14;

  try {
    const raw = Number(window.localStorage.getItem(NOTES_FONT_STORAGE_KEY));

    return NOTES_FONT_SIZES.includes(raw as (typeof NOTES_FONT_SIZES)[number])
      ? raw
      : 14;
  } catch {
    return 14;
  }
}

function formatWallClock(date: Date): string {
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function formatSignedDelta(seconds: number): string {
  const abs = Math.abs(seconds);
  const mins = Math.floor(abs / 60);
  const secs = abs % 60;
  const body = mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;

  if (seconds > 5) return `${body} ahead`;
  if (seconds < -5) return `${body} behind`;

  return 'On schedule';
}

/**
 * Clickable segmented progress bar showing one interactive segment per slide
 * with proportional intra-slide step progress on the active slide.
 */
export function DeckProgressBar({
  accentColor,
  activeIndex,
  activeStepTotal = 0,
  className,
  onSelectSlide,
  revealedStep = 0,
  slides,
}: Readonly<{
  accentColor?: string;
  activeIndex: number;
  activeStepTotal?: number;
  className?: string;
  onSelectSlide?: (index: number) => void;
  revealedStep?: number;
  slides: readonly DeckSlide[];
}>) {
  if (slides.length === 0) return null;

  return (
    <div
      aria-label="Slide progress"
      className={cn(
        'group/progress flex h-1.5 w-full shrink-0 gap-0.5 bg-zinc-900/90 px-0.5 py-px transition-[height] duration-150 hover:h-2.5',
        className
      )}
      data-slot="deck-progress-bar"
      role="navigation"
    >
      {slides.map((slide, idx) => {
        const fillPct =
          idx < activeIndex
            ? 100
            : idx > activeIndex
              ? 0
              : activeStepTotal > 0
                ? Math.min(
                    100,
                    Math.max(
                      12,
                      Math.round(
                        ((revealedStep + 1) / (activeStepTotal + 1)) * 100
                      )
                    )
                  )
                : 100;

        return (
          <button
            aria-current={idx === activeIndex ? 'step' : undefined}
            aria-label={`Go to slide ${idx + 1}: ${slide.title}`}
            className="relative h-full flex-1 overflow-hidden rounded-xs bg-zinc-800/90 transition-colors hover:bg-zinc-700"
            key={slide.id}
            onClick={() => onSelectSlide?.(idx)}
            title={`${idx + 1}. ${slide.title}`}
            type="button"
          >
            <span
              className="block h-full transition-[width] duration-200"
              style={{
                backgroundColor: accentColor ?? 'var(--deck-accent, #e4e4e7)',
                width: `${fillPct}%`,
              }}
            />
          </button>
        );
      })}
    </div>
  );
}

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
  defaultShowNotes,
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
  defaultShowNotes: boolean;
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
  const editorReadOnly = useEditorSelector(
    editor,
    (current) => current.state.readOnly,
    { dependsOn: 'readOnly' }
  );
  const hasPendingAuthored = useEditorSelector(
    editor,
    (current) => {
      const authored = current.plugin(AuthoredPlugin);

      return (
        authored.installed &&
        authoredChanges(current, { limit: 1 }).items.length > 0
      );
    },
    { dependsOn: 'authored' }
  );

  const [liveEditingEnabled, setLiveEditingEnabled] = React.useState(editable);
  const [authoredPreviewMode, setAuthoredPreviewMode] = React.useState<
    'accepted' | 'proposed'
  >(projection);
  const effectiveProjection = hasPendingAuthored
    ? authoredPreviewMode
    : projection;
  const canEditLive = mode === 'live' && !editorReadOnly && !hasPendingAuthored;
  const isStageEditable = canEditLive && liveEditingEnabled;

  const [themeOverride, setThemeOverride] = React.useState<
    DeckThemeName | DeckThemeTokens | undefined
  >(initialTheme);
  const storedDesign = useDeckDesignRecord(editor);
  const activeTheme = React.useMemo<
    DeckThemeName | DeckThemeTokens | undefined
  >(() => {
    if (themeOverride !== undefined) return themeOverride;
    if (storedDesign) {
      return resolveDeckDesignTokensFromRecord(storedDesign, 'minimal');
    }

    return undefined;
  }, [storedDesign, themeOverride]);
  const [stepRevealMode, setStepRevealMode] =
    React.useState<DeckStepRevealMode>(initialStepReveal);
  const [revealedStep, setRevealedStep] = React.useState(0);
  const [overflowPx, setOverflowPx] = React.useState(0);
  const [inkActive, setInkActive] = React.useState(false);
  const hasInkPlugin = editor.plugin(InkPlugin).installed;

  const storedAspectRatio = storedDesign?.aspectRatio;
  const effectiveOptions = React.useMemo<ProjectDeckOptions | undefined>(() => {
    if (!storedAspectRatio || options?.defaultStageSize) return options;

    return {
      ...options,
      defaultStageSize: resolveDeckStageSize(storedAspectRatio),
    };
  }, [options, storedAspectRatio]);
  const presenterStageSize =
    effectiveOptions?.defaultStageSize ??
    resolveDeckStageSize(storedAspectRatio);

  const { deck, projectionError } = useProjectedDeck(
    editor,
    effectiveOptions,
    effectiveProjection
  );

  const [selectedSlideId, setSelectedSlideId] = React.useState<string | null>(
    null
  );
  const [showNotes, setShowNotes] = React.useState(defaultShowNotes);
  const [notesFontPx, setNotesFontPx] = React.useState(readStoredNotesFontPx);
  const [notesJumpDraft, setNotesJumpDraft] = React.useState('');
  const [wallClock, setWallClock] = React.useState(() =>
    formatWallClock(new Date())
  );
  const [showOverview, setShowOverview] = React.useState(false);
  const [showHelp, setShowHelp] = React.useState(false);
  const [showToolsMenu, setShowToolsMenu] = React.useState(false);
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

  React.useLayoutEffect(() => {
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;

    const dialog = dialogRef.current;

    if (dialog) {
      if (typeof dialog.showModal === 'function' && !dialog.open) {
        try {
          dialog.showModal();
        } catch {
          dialog.setAttribute('open', '');
        }
      }
      if (!dialog.open) {
        dialog.setAttribute('open', '');
      }
      dialog.focus({ preventScroll: true });
    }

    return () => {
      if (dialog?.open) {
        if (typeof dialog.close === 'function') {
          try {
            dialog.close();
          } catch {
            dialog.removeAttribute('open');
          }
        } else {
          dialog.removeAttribute('open');
        }
      }
      previousFocusRef.current?.focus();
    };
  }, []);

  React.useEffect(() => {
    if (!activeTheme) return;
    const tokens = resolveDeckTheme(activeTheme);

    loadDeckGoogleFont(tokens.headingFontFamily);
    loadDeckGoogleFont(tokens.fontFamily);
  }, [activeTheme]);

  React.useEffect(() => {
    if (!timerRunning) return undefined;

    const handle = window.setInterval(() => {
      setElapsedSeconds((prev) => prev + 1);
      setSlideTimer((prev) => ({
        elapsed: prev.slideId === activeSlideId ? prev.elapsed + 1 : 1,
        slideId: activeSlideId,
      }));
      setWallClock(formatWallClock(new Date()));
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

  const storedThemeName = storedDesign?.theme;
  const cycleTheme = React.useCallback(() => {
    setThemeOverride((current) =>
      getNextDeckTheme(
        isDeckThemeName(current)
          ? current
          : isDeckThemeName(storedThemeName)
            ? storedThemeName
            : 'minimal'
      )
    );
  }, [storedThemeName]);

  const togglePresenterInk = React.useCallback(() => {
    if (!hasInkPlugin || !isStageEditable) return;
    setInkActive((prev) => {
      const next = !prev;

      if (next) {
        inkSetHidden(editor, false);
        inkSetTool(editor, {
          brush: { color: '#ef4444', opacity: 1, size: 3 },
          type: 'draw',
        });
      } else {
        inkSetTool(editor, null);
      }

      return next;
    });
  }, [editor, hasInkPlugin, isStageEditable]);

  const stepNotesFontSize = React.useCallback((delta: -1 | 1) => {
    setNotesFontPx((prev) => {
      const idx = NOTES_FONT_SIZES.indexOf(
        prev as (typeof NOTES_FONT_SIZES)[number]
      );
      const nextIdx = Math.max(
        0,
        Math.min(NOTES_FONT_SIZES.length - 1, (idx === -1 ? 1 : idx) + delta)
      );
      const next = NOTES_FONT_SIZES[nextIdx];

      try {
        window.localStorage.setItem(NOTES_FONT_STORAGE_KEY, String(next));
      } catch {
        // Ignore storage errors.
      }

      return next;
    });
  }, []);

  const decideAllAuthored = React.useCallback(
    (action: 'accept' | 'reject') => {
      const authored = editor.plugin(AuthoredPlugin);

      if (!authored.installed) return;
      const pending = authoredChanges(editor).items;

      if (pending.length === 0) return;

      editor.update((tx) => {
        tx.history.newBatch();
        authoredDecide(tx, [{ action, changes: [...pending] }]);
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
    } else if (showToolsMenu) {
      setShowToolsMenu(false);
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
    showToolsMenu,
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
        !isComposingKeyEvent(event) &&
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
        isComposingKeyEvent(event) ||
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
        case 'i':
        case 'I': {
          if (hasInkPlugin && isStageEditable) {
            event.preventDefault();
            togglePresenterInk();
          }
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
    hasInkPlugin,
    isStageEditable,
    jumpBuffer,
    navigateTo,
    stepBackward,
    stepForward,
    toggleCurtain,
    toggleFullscreen,
    togglePresenterInk,
  ]);

  const hudVisible =
    !hudIdle ||
    isStageEditable ||
    showNotes ||
    showOverview ||
    showHelp ||
    showToolsMenu ||
    hasPendingAuthored;
  const resolvedPresenterTheme = React.useMemo(
    () => (activeTheme ? resolveDeckTheme(activeTheme) : null),
    [activeTheme]
  );
  const matchedPresetLabel = React.useMemo(() => {
    if (!resolvedPresenterTheme) return null;

    return (
      DECK_DESIGN_SHUFFLE_PRESETS.find(
        (preset) =>
          preset.bg.toLowerCase() ===
            resolvedPresenterTheme.background.toLowerCase() &&
          preset.accent.toLowerCase() ===
            resolvedPresenterTheme.accent.toLowerCase()
      )?.label ?? null
    );
  }, [resolvedPresenterTheme]);
  const activeThemeLabel =
    matchedPresetLabel ??
    (isDeckThemeName(activeTheme)
      ? activeTheme
      : storedDesign?.theme
        ? storedDesign.theme
        : activeTheme
          ? 'custom'
          : 'minimal');
  const slideBudgetSeconds = activeSlide?.durationSeconds;
  const isSlideOverBudget =
    slideBudgetSeconds !== undefined &&
    slideElapsedSeconds > slideBudgetSeconds;
  const cumulativeBudgetSeconds = React.useMemo(() => {
    if (activeIndex < 0) return 0;
    let total = 0;

    for (let i = 0; i <= activeIndex; i++) {
      total += deck.slides[i]?.durationSeconds ?? 0;
    }

    return total;
  }, [activeIndex, deck.slides]);
  const scheduleDeltaSeconds =
    cumulativeBudgetSeconds > 0
      ? cumulativeBudgetSeconds - elapsedSeconds
      : null;

  return createPortal(
    <dialog
      aria-label={deck.title}
      aria-modal="true"
      className={cn(
        'fixed inset-0 z-50 m-0 hidden size-full max-h-none max-w-none border-0 bg-zinc-950 p-0 text-zinc-100 outline-none backdrop:bg-black/80 open:block',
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
        <DeckProgressBar
          accentColor={resolvedPresenterTheme?.accent}
          activeIndex={activeIndex}
          activeStepTotal={activeStepTotal}
          onSelectSlide={(idx) => navigateTo(idx, 'none', 0)}
          revealedStep={revealedStep}
          slides={deck.slides}
        />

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
                      ? 'border-white/70 ring-2 ring-white/25'
                      : 'border-zinc-800 hover:border-zinc-600'
                  )}
                  key={slide.id}
                  onClick={() => {
                    navigateTo(idx, 'none', 0);
                    setShowOverview(false);
                  }}
                  type="button"
                >
                  <div
                    className="w-full bg-zinc-900 p-2"
                    style={{
                      aspectRatio: `${presenterStageSize.width} / ${presenterStageSize.height}`,
                    }}
                  >
                    <DeckSlideCanvas
                      accentStyle={storedDesign?.accentStyle}
                      aspectRatio={storedDesign?.aspectRatio}
                      autoFit={storedDesign?.autoFit}
                      editor={editor}
                      mode="static"
                      photoTextStyle={storedDesign?.photoTextStyle}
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
                  'relative flex min-w-0 flex-1 flex-col px-8 pt-6 pb-16',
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
                      accentStyle={storedDesign?.accentStyle}
                      aspectRatio={storedDesign?.aspectRatio}
                      autoFit={storedDesign?.autoFit}
                      className="[&_[data-board]_[data-board-dock]]:transition-opacity [&_[data-board]_[role=toolbar]]:transition-opacity [&_[data-board]:not(:hover):not(:focus-within)_[data-board-dock]]:pointer-events-none [&_[data-board]:not(:hover):not(:focus-within)_[data-board-dock]]:opacity-0 [&_[data-board]:not(:hover):not(:focus-within)_[role=toolbar]]:pointer-events-none [&_[data-board]:not(:hover):not(:focus-within)_[role=toolbar]]:opacity-0"
                      editable={isStageEditable}
                      editor={editor}
                      mode={mode}
                      onCondenseSlide={
                        onRequestSlideAi
                          ? () => {
                              void onRequestSlideAi({
                                overflowPx,
                                slide: activeSlide,
                                slideIndex: activeIndex,
                                theme: activeTheme ?? DECK_THEMES.minimal,
                                totalSlides: deck.slides.length,
                              });
                            }
                          : undefined
                      }
                      onOverflowChange={setOverflowPx}
                      onSplitSlide={
                        activeSlide.kind === 'document'
                          ? (splitBlockIndex) => {
                              splitDeckSlide(editor, activeSlide, {
                                ...effectiveOptions,
                                splitBlockIndex,
                              });
                            }
                          : undefined
                      }
                      options={effectiveOptions}
                      photoTextStyle={storedDesign?.photoTextStyle}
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
                  <div className="mb-3 flex items-start justify-between gap-2 border-b border-zinc-800 pb-3">
                    <div className="flex flex-col gap-0.5">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-lg text-zinc-100 tabular-nums">
                          {formatElapsed(elapsedSeconds)}
                        </span>
                        <span
                          className="inline-flex items-center gap-1 font-mono text-xs text-zinc-400 tabular-nums"
                          data-slot="deck-wall-clock"
                        >
                          <ClockIcon className="size-3" />
                          {wallClock}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={cn(
                            'font-mono text-xs tabular-nums',
                            isSlideOverBudget
                              ? 'font-semibold text-red-400'
                              : 'text-zinc-400'
                          )}
                          data-over-budget={
                            isSlideOverBudget ? 'true' : 'false'
                          }
                          data-slot="deck-slide-timer"
                        >
                          Slide {formatElapsed(slideElapsedSeconds)}
                          {slideBudgetSeconds !== undefined
                            ? ` / ${formatElapsed(slideBudgetSeconds)}`
                            : ''}
                        </span>
                        {scheduleDeltaSeconds !== null && (
                          <span
                            className={cn(
                              'rounded-full px-1.5 py-px font-mono text-[10px] font-medium tabular-nums',
                              scheduleDeltaSeconds < -5
                                ? 'bg-red-500/20 text-red-300'
                                : scheduleDeltaSeconds > 5
                                  ? 'bg-emerald-500/20 text-emerald-300'
                                  : 'bg-zinc-800 text-zinc-300'
                            )}
                            data-slot="deck-schedule-delta"
                          >
                            {formatSignedDelta(scheduleDeltaSeconds)}
                          </span>
                        )}
                      </div>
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

                  {nextSlide && (
                    <div className="mb-3 border-b border-zinc-800 pb-3">
                      <div className="mb-1.5 flex items-center justify-between text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">
                        <span className="truncate">
                          Up next: {nextSlide.title}
                        </span>
                        <span className="font-mono text-zinc-500 tabular-nums">
                          {nextSlide.slideNumber} / {deck.slides.length}
                        </span>
                      </div>
                      <div
                        className="w-full overflow-hidden rounded border border-zinc-800 bg-zinc-950 p-1"
                        style={{
                          aspectRatio: `${presenterStageSize.width} / ${presenterStageSize.height}`,
                        }}
                      >
                        <DeckSlideCanvas
                          accentStyle={storedDesign?.accentStyle}
                          aspectRatio={storedDesign?.aspectRatio}
                          autoFit={storedDesign?.autoFit}
                          editor={editor}
                          mode="static"
                          photoTextStyle={storedDesign?.photoTextStyle}
                          presentation={presentation}
                          slide={nextSlide}
                          theme={activeTheme}
                          {...slideClassNames}
                        />
                      </div>
                    </div>
                  )}

                  <div className="min-h-0 flex-1 overflow-y-auto">
                    <div className="mb-2 flex items-center justify-between">
                      <span className="text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">
                        Speaker notes
                      </span>
                      <div className="flex items-center gap-0.5">
                        <button
                          aria-label="Decrease notes font size"
                          className="rounded px-1.5 py-0.5 font-mono text-[11px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                          data-slot="deck-notes-font-dec"
                          onClick={() => stepNotesFontSize(-1)}
                          type="button"
                        >
                          A-
                        </button>
                        <button
                          aria-label="Increase notes font size"
                          className="rounded px-1.5 py-0.5 font-mono text-[11px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                          data-slot="deck-notes-font-inc"
                          onClick={() => stepNotesFontSize(1)}
                          type="button"
                        >
                          A+
                        </button>
                      </div>
                    </div>
                    {activeSlide?.notesText ? (
                      <p
                        className="leading-relaxed whitespace-pre-wrap text-zinc-100"
                        data-slot="deck-notes-body"
                        style={{ fontSize: `${notesFontPx}px` }}
                      >
                        {activeSlide.notesText}
                      </p>
                    ) : (
                      <p
                        className="text-zinc-500 italic"
                        style={{ fontSize: `${notesFontPx}px` }}
                      >
                        No speaker notes for this slide.
                      </p>
                    )}
                  </div>

                  <div className="mt-3 flex items-center justify-between gap-2 border-t border-zinc-800 pt-3">
                    <form
                      className="flex items-center gap-1.5 text-xs text-zinc-400"
                      onSubmit={(event) => {
                        event.preventDefault();
                        const parsed = Number.parseInt(notesJumpDraft, 10);

                        if (
                          Number.isFinite(parsed) &&
                          parsed >= 1 &&
                          deck.slides.length > 0
                        ) {
                          navigateTo(
                            Math.min(deck.slides.length, parsed) - 1,
                            'none',
                            0
                          );
                        }
                        setNotesJumpDraft('');
                      }}
                    >
                      <span className="text-[11px] tracking-wide uppercase">
                        Jump
                      </span>
                      <input
                        aria-label="Jump to slide number"
                        className="h-6 w-11 rounded border border-zinc-700 bg-zinc-950 px-1.5 text-center font-mono text-xs text-zinc-100 tabular-nums outline-none focus:border-blue-500"
                        data-slot="deck-notes-jump-input"
                        inputMode="numeric"
                        onChange={(event) =>
                          setNotesJumpDraft(
                            event.target.value
                              .replaceAll(/[^0-9]/g, '')
                              .slice(0, 4)
                          )
                        }
                        placeholder={String(activeIndex + 1)}
                        value={notesJumpDraft}
                      />
                      <span className="font-mono text-zinc-500 tabular-nums">
                        / {deck.slides.length}
                      </span>
                    </form>
                    <div className="flex items-center gap-1">
                      <Button
                        className="h-6 px-2 text-[11px] text-zinc-300 hover:bg-zinc-800"
                        onClick={() => toggleCurtain('black')}
                        size="sm"
                        type="button"
                        variant={curtain === 'black' ? 'secondary' : 'ghost'}
                      >
                        Black
                      </Button>
                      <Button
                        className="h-6 px-2 text-[11px] text-zinc-300 hover:bg-zinc-800"
                        onClick={() => toggleCurtain('white')}
                        size="sm"
                        type="button"
                        variant={curtain === 'white' ? 'secondary' : 'ghost'}
                      >
                        White
                      </Button>
                    </div>
                  </div>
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
                  {hasInkPlugin && (
                    <>
                      <span>I</span>
                      <span className="text-zinc-400">Annotate with Ink</span>
                    </>
                  )}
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
            'pointer-events-none absolute inset-x-0 bottom-4 z-30 flex justify-center px-4 transition-[opacity,translate] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)]',
            showNotes && 'lg:right-96',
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

            <span className="hidden max-w-[22ch] truncate pr-1 text-zinc-400 md:inline">
              {activeSlide?.title ?? deck.title}
            </span>

            <div className="mx-1 h-4 w-px bg-white/10" />

            <div className="relative">
              <Button
                aria-expanded={showToolsMenu}
                aria-haspopup="menu"
                aria-label="Presenter tools"
                className="h-7 px-2 text-xs text-zinc-200 hover:bg-zinc-800 hover:text-white"
                data-slot="deck-presenter-more"
                onClick={() => setShowToolsMenu((prev) => !prev)}
                size="sm"
                type="button"
                variant="ghost"
              >
                <MoreHorizontal className="size-4" />
              </Button>

              {showToolsMenu && (
                <div
                  aria-label="Presenter tools"
                  className="absolute right-0 bottom-full mb-2 w-56 rounded-xl border border-white/10 bg-zinc-900/95 p-1.5 text-xs text-zinc-200 shadow-2xl backdrop-blur-md"
                  data-slot="deck-presenter-tools-menu"
                  role="menu"
                >
                  {mode === 'live' && (
                    <button
                      aria-checked={isStageEditable}
                      className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left hover:bg-zinc-800 disabled:opacity-40"
                      data-slot="deck-live-edit-toggle"
                      disabled={!canEditLive}
                      onClick={() => {
                        setLiveEditingEnabled((prev) => !prev);
                        setShowToolsMenu(false);
                      }}
                      role="menuitemcheckbox"
                      type="button"
                    >
                      <span className="flex items-center gap-2">
                        <Pencil className="size-3.5" />
                        Live edit
                      </span>
                      <span className="text-zinc-400">
                        {isStageEditable ? 'On' : 'Off'}
                      </span>
                    </button>
                  )}
                  {hasInkPlugin && isStageEditable && (
                    <button
                      aria-checked={inkActive}
                      className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left hover:bg-zinc-800"
                      data-slot="deck-ink-toggle"
                      onClick={() => {
                        togglePresenterInk();
                        setShowToolsMenu(false);
                      }}
                      role="menuitemcheckbox"
                      type="button"
                    >
                      <span className="flex items-center gap-2">
                        <PenTool className="size-3.5" />
                        Ink markup
                      </span>
                      <span className="text-zinc-400">
                        {inkActive ? 'On' : 'Off'}
                      </span>
                    </button>
                  )}
                  <button
                    className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left hover:bg-zinc-800"
                    data-slot="deck-theme-toggle"
                    onClick={() => {
                      cycleTheme();
                      setShowToolsMenu(false);
                    }}
                    role="menuitem"
                    type="button"
                  >
                    <span className="flex items-center gap-2">
                      <Palette className="size-3.5" />
                      Theme
                    </span>
                    <span className="text-zinc-400 capitalize">
                      {activeThemeLabel}
                    </span>
                  </button>
                  <button
                    aria-checked={stepRevealMode === 'auto'}
                    className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left hover:bg-zinc-800"
                    data-slot="deck-steps-toggle"
                    onClick={() => {
                      setStepRevealMode((prev) =>
                        prev === 'auto' ? 'none' : 'auto'
                      );
                      setRevealedStep(0);
                      setShowToolsMenu(false);
                    }}
                    role="menuitemcheckbox"
                    type="button"
                  >
                    <span className="flex items-center gap-2">
                      <Layers className="size-3.5" />
                      Step reveals
                    </span>
                    <span className="text-zinc-400">
                      {stepRevealMode === 'auto' ? 'On' : 'Off'}
                    </span>
                  </button>
                  {onRequestSlideAi && activeSlide && (
                    <button
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-zinc-800"
                      data-slot="deck-slide-ai-button"
                      onClick={() => {
                        setShowToolsMenu(false);
                        void onRequestSlideAi({
                          overflowPx,
                          slide: activeSlide,
                          slideIndex: activeIndex,
                          theme: activeTheme ?? DECK_THEMES.minimal,
                          totalSlides: deck.slides.length,
                        });
                      }}
                      role="menuitem"
                      type="button"
                    >
                      <PlateAiIcon className="size-3.5" />
                      Improve slide with AI
                    </button>
                  )}
                  <div className="my-1 h-px bg-white/10" />
                  <button
                    className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left hover:bg-zinc-800"
                    onClick={() => {
                      setShowNotes((prev) => !prev);
                      setShowToolsMenu(false);
                    }}
                    role="menuitem"
                    type="button"
                  >
                    <span className="flex items-center gap-2">
                      <StickyNote className="size-3.5" />
                      Speaker notes
                    </span>
                    <span className="text-zinc-400">S</span>
                  </button>
                  <button
                    className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left hover:bg-zinc-800"
                    onClick={() => {
                      setShowOverview((prev) => !prev);
                      setShowToolsMenu(false);
                    }}
                    role="menuitem"
                    type="button"
                  >
                    <span className="flex items-center gap-2">
                      <Grid2X2 className="size-3.5" />
                      Slide overview
                    </span>
                    <span className="text-zinc-400">O</span>
                  </button>
                  <button
                    aria-checked={laserEnabled}
                    className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left hover:bg-zinc-800"
                    data-slot="deck-laser-toggle"
                    onClick={() => {
                      setLaserEnabled((prev) => !prev);
                      setShowToolsMenu(false);
                    }}
                    role="menuitemcheckbox"
                    type="button"
                  >
                    <span className="flex items-center gap-2">
                      <MousePointer2 className="size-3.5" />
                      Laser pointer
                    </span>
                    <span className="text-zinc-400">L</span>
                  </button>
                  <button
                    className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left hover:bg-zinc-800"
                    onClick={() => {
                      toggleCurtain('black');
                      setShowToolsMenu(false);
                    }}
                    role="menuitem"
                    type="button"
                  >
                    <span className="flex items-center gap-2">
                      <EyeOff className="size-3.5" />
                      Blackout
                    </span>
                    <span className="text-zinc-400">B</span>
                  </button>
                  <button
                    className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left hover:bg-zinc-800"
                    onClick={() => {
                      toggleCurtain('white');
                      setShowToolsMenu(false);
                    }}
                    role="menuitem"
                    type="button"
                  >
                    <span className="flex items-center gap-2">
                      <Lightbulb className="size-3.5" />
                      Whiteout
                    </span>
                    <span className="text-zinc-400">W</span>
                  </button>
                  {presenterUrl && (
                    <button
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-zinc-800"
                      data-slot="deck-popout-presenter"
                      onClick={() => {
                        setShowToolsMenu(false);
                        window.open(
                          presenterUrl,
                          'deck-presenter-console',
                          'popup,width=1200,height=760'
                        );
                      }}
                      role="menuitem"
                      type="button"
                    >
                      <ExternalLink className="size-3.5" />
                      Presenter window
                    </button>
                  )}
                  <div className="my-1 h-px bg-white/10" />
                  <button
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-zinc-800"
                    onClick={() => {
                      setShowToolsMenu(false);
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
                    role="menuitem"
                    type="button"
                  >
                    <FileText className="size-3.5" />
                    Print PDF
                  </button>
                  <button
                    className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left hover:bg-zinc-800"
                    onClick={() => {
                      toggleFullscreen();
                      setShowToolsMenu(false);
                    }}
                    role="menuitem"
                    type="button"
                  >
                    <span className="flex items-center gap-2">
                      <Scan className="size-3.5" />
                      {isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
                    </span>
                    <span className="text-zinc-400">F</span>
                  </button>
                  <button
                    className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left hover:bg-zinc-800"
                    onClick={() => {
                      setShowHelp((prev) => !prev);
                      setShowToolsMenu(false);
                    }}
                    role="menuitem"
                    type="button"
                  >
                    <span className="flex items-center gap-2">
                      <Keyboard className="size-3.5" />
                      Shortcuts
                    </span>
                    <span className="text-zinc-400">?</span>
                  </button>
                </div>
              )}
            </div>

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

/**
 * Chrome-less, iframe-ready read-only Deck player with keyboard, touch swipe,
 * 30%-edge click navigation, clickable segmented progress bar, fullscreen
 * toggle, and persisted `DeckDesignPlugin` theme support.
 */
export function DeckEmbed(props: DeckEmbedProps) {
  const contextEditor = useOptionalEditor();
  const editor = props.editor ?? contextEditor;

  if (!editor) return null;

  return <DeckEmbedInner {...props} editor={editor} />;
}

function DeckEmbedInner({
  className,
  contentClassName,
  editor,
  initialSlideNumber = 1,
  options,
  presentation = DEFAULT_DECK_PRESENTATION,
  projection = 'accepted',
  slideClassName,
  staticClassName,
  stepReveal = 'none',
  theme,
  transition = 'fade',
}: Omit<DeckEmbedProps, 'editor'> & Readonly<{ editor: Editor }>) {
  const rootRef = React.useRef<HTMLDivElement>(null);
  const stageRef = React.useRef<HTMLDivElement>(null);
  const touchStartRef = React.useRef<{ x: number; y: number } | null>(null);
  const [index, setIndex] = React.useState(() =>
    Math.max(0, Math.trunc(initialSlideNumber) - 1)
  );
  const [revealedStep, setRevealedStep] = React.useState(0);
  const [isFullscreen, setIsFullscreen] = React.useState(false);

  const storedDesign = useDeckDesignRecord(editor);
  const storedAspectRatio = storedDesign?.aspectRatio;
  const effectiveOptions = React.useMemo<ProjectDeckOptions | undefined>(() => {
    if (!storedAspectRatio || options?.defaultStageSize) return options;

    return {
      ...options,
      defaultStageSize: resolveDeckStageSize(storedAspectRatio),
    };
  }, [options, storedAspectRatio]);
  const embedStageSize =
    effectiveOptions?.defaultStageSize ??
    resolveDeckStageSize(storedAspectRatio);
  const { deck } = useProjectedDeck(editor, effectiveOptions, projection);

  const activeTheme = React.useMemo(() => {
    if (theme !== undefined) return theme;
    if (storedDesign) {
      return resolveDeckDesignTokensFromRecord(storedDesign, 'minimal');
    }

    return undefined;
  }, [storedDesign, theme]);

  React.useEffect(() => {
    if (!activeTheme) return;
    const tokens = resolveDeckTheme(activeTheme);

    loadDeckGoogleFont(tokens.headingFontFamily);
    loadDeckGoogleFont(tokens.fontFamily);
  }, [activeTheme]);

  const { slides } = deck;
  const safeIndex =
    slides.length > 0 ? Math.max(0, Math.min(slides.length - 1, index)) : -1;
  const activeSlide = safeIndex >= 0 ? (slides[safeIndex] ?? null) : null;
  const activeStepTotal =
    activeSlide && stepReveal === 'auto' ? countDeckSlideSteps(activeSlide) : 0;

  const goForward = React.useCallback(() => {
    if (activeStepTotal > 0 && revealedStep < activeStepTotal) {
      setRevealedStep((prev) => prev + 1);

      return;
    }
    setRevealedStep(0);
    setIndex((prev) => Math.min(Math.max(0, slides.length - 1), prev + 1));
  }, [activeStepTotal, revealedStep, slides.length]);

  const goBackward = React.useCallback(() => {
    if (activeStepTotal > 0 && revealedStep > 0) {
      setRevealedStep((prev) => prev - 1);

      return;
    }
    setRevealedStep(0);
    setIndex((prev) => Math.max(0, prev - 1));
  }, [activeStepTotal, revealedStep]);

  React.useEffect(() => {
    const el = stageRef.current;

    if (!el || transition === 'none' || prefersReducedMotion()) return;
    const keyframes =
      transition === 'slide'
        ? [
            { opacity: 0.72, transform: 'translate3d(24px, 0, 0)' },
            { opacity: 1, transform: 'translate3d(0, 0, 0)' },
          ]
        : [{ opacity: 0.55 }, { opacity: 1 }];

    try {
      el.animate(keyframes, {
        duration: 180,
        easing: 'cubic-bezier(0.2, 0, 0, 1)',
      });
    } catch {
      // Ignore WAAPI errors in non-browser runners.
    }
  }, [safeIndex, transition]);

  React.useEffect(() => {
    const root = rootRef.current;

    if (!root) return undefined;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (
        event.key === 'ArrowRight' ||
        event.key === ' ' ||
        event.key === 'PageDown'
      ) {
        event.preventDefault();
        goForward();
      } else if (
        event.key === 'ArrowLeft' ||
        event.key === 'PageUp' ||
        event.key === 'p'
      ) {
        event.preventDefault();
        goBackward();
      } else if (event.key === 'Home') {
        event.preventDefault();
        setRevealedStep(0);
        setIndex(0);
      } else if (event.key === 'End') {
        event.preventDefault();
        setRevealedStep(0);
        setIndex(Math.max(0, slides.length - 1));
      }
    };

    root.addEventListener('keydown', onKeyDown);

    return () => root.removeEventListener('keydown', onKeyDown);
  }, [goBackward, goForward, slides.length]);

  return (
    <div
      aria-label={deck.title}
      className={cn(
        'relative flex w-full flex-col overflow-hidden rounded-xl border bg-zinc-950 text-zinc-100 outline-none focus-visible:ring-2 focus-visible:ring-ring',
        className
      )}
      data-slot="deck-embed"
      ref={rootRef}
      role="application"
      style={{
        aspectRatio: `${embedStageSize.width} / ${embedStageSize.height}`,
      }}
      // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- Embed deck player accepts keyboard navigation as an application region.
      tabIndex={0}
    >
      <DeckProgressBar
        activeIndex={safeIndex}
        activeStepTotal={activeStepTotal}
        onSelectSlide={(nextIdx) => {
          setRevealedStep(0);
          setIndex(nextIdx);
        }}
        revealedStep={revealedStep}
        slides={slides}
      />

      <div
        className="relative min-h-0 flex-1 p-3"
        onTouchEnd={(event) => {
          const start = touchStartRef.current;

          touchStartRef.current = null;
          if (!start) return;
          const touch = event.changedTouches[0];

          if (!touch) return;
          const dx = touch.clientX - start.x;
          const dy = touch.clientY - start.y;

          if (Math.abs(dx) >= 48 && Math.abs(dx) > Math.abs(dy) * 1.3) {
            if (dx < 0) goForward();
            else goBackward();
          }
        }}
        onTouchStart={(event) => {
          const touch = event.touches[0];

          if (touch) {
            touchStartRef.current = { x: touch.clientX, y: touch.clientY };
          }
        }}
        ref={stageRef}
      >
        {activeSlide ? (
          <DeckSlideCanvas
            accentStyle={storedDesign?.accentStyle}
            aspectRatio={storedDesign?.aspectRatio}
            autoFit={storedDesign?.autoFit}
            contentClassName={contentClassName}
            editable={false}
            editor={editor}
            mode="static"
            options={effectiveOptions}
            photoTextStyle={storedDesign?.photoTextStyle}
            presentation={presentation}
            projection={projection}
            revealedStep={stepReveal === 'auto' ? revealedStep : undefined}
            slide={activeSlide}
            slideClassName={slideClassName}
            staticClassName={staticClassName}
            theme={activeTheme}
          />
        ) : (
          <div className="flex size-full items-center justify-center text-sm text-zinc-400">
            No visible slides.
          </div>
        )}
        <button
          aria-label="Previous slide edge zone"
          className="absolute inset-y-0 left-0 w-[28%] cursor-w-resize border-0 bg-transparent"
          onClick={goBackward}
          tabIndex={-1}
          type="button"
        />
        <button
          aria-label="Next slide edge zone"
          className="absolute inset-y-0 right-0 w-[28%] cursor-e-resize border-0 bg-transparent"
          onClick={goForward}
          tabIndex={-1}
          type="button"
        />
      </div>

      <div className="pointer-events-none absolute inset-x-3 bottom-2.5 z-10 flex items-center justify-between text-xs">
        <div className="pointer-events-auto flex items-center gap-1 rounded-full border border-white/10 bg-zinc-900/80 px-2 py-1 text-zinc-200 backdrop-blur-md">
          <button
            aria-label="Previous slide"
            className="rounded p-0.5 hover:bg-zinc-800 disabled:opacity-40"
            disabled={safeIndex <= 0 && revealedStep === 0}
            onClick={goBackward}
            type="button"
          >
            <ChevronLeft className="size-3.5" />
          </button>
          <span className="px-1 font-mono tabular-nums">
            {safeIndex + 1} / {slides.length}
          </span>
          <button
            aria-label="Next slide"
            className="rounded p-0.5 hover:bg-zinc-800 disabled:opacity-40"
            disabled={
              safeIndex >= slides.length - 1 && revealedStep >= activeStepTotal
            }
            onClick={goForward}
            type="button"
          >
            <ChevronRight className="size-3.5" />
          </button>
        </div>
        <button
          aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
          className="pointer-events-auto rounded-full border border-white/10 bg-zinc-900/80 p-1.5 text-zinc-200 backdrop-blur-md hover:bg-zinc-800"
          onClick={() => {
            if (typeof document === 'undefined') return;
            if (document.fullscreenElement) {
              void document.exitFullscreen?.().catch(() => {});
              setIsFullscreen(false);
            } else {
              void rootRef.current?.requestFullscreen?.().catch(() => {});
              setIsFullscreen(true);
            }
          }}
          type="button"
        >
          <Scan className="size-3.5" />
        </button>
      </div>
    </div>
  );
}

/**
 * Chrome-less single-slide 16:9 preview target for automated visual self-checks.
 * Sets `data-deck-preview="ready"` once fonts and slide images finish loading,
 * or `data-deck-preview="error"` when the requested slide is out of range.
 */
export function DeckSlidePreview(props: DeckSlidePreviewProps) {
  const contextEditor = useOptionalEditor();
  const editor = props.editor ?? contextEditor;

  if (!editor) return null;

  return <DeckSlidePreviewInner {...props} editor={editor} />;
}

function DeckSlidePreviewInner({
  className,
  contentClassName,
  editor,
  options,
  presentation = DEFAULT_DECK_PRESENTATION,
  projection = 'accepted',
  slideClassName,
  slideNumber = 1,
  staticClassName,
  step,
  theme,
}: Omit<DeckSlidePreviewProps, 'editor'> & Readonly<{ editor: Editor }>) {
  const hostRef = React.useRef<HTMLDivElement>(null);
  const [settledKey, setSettledKey] = React.useState<string | null>(null);

  const storedDesign = useDeckDesignRecord(editor);
  const storedAspectRatio = storedDesign?.aspectRatio;
  const effectiveOptions = React.useMemo<ProjectDeckOptions | undefined>(() => {
    if (!storedAspectRatio || options?.defaultStageSize) return options;

    return {
      ...options,
      defaultStageSize: resolveDeckStageSize(storedAspectRatio),
    };
  }, [options, storedAspectRatio]);
  const previewStageSize =
    effectiveOptions?.defaultStageSize ??
    resolveDeckStageSize(storedAspectRatio);
  const { deck } = useProjectedDeck(editor, effectiveOptions, projection);

  const activeTheme = React.useMemo(() => {
    if (theme !== undefined) return theme;
    if (storedDesign) {
      return resolveDeckDesignTokensFromRecord(storedDesign, 'minimal');
    }

    return undefined;
  }, [storedDesign, theme]);

  const targetIndex = Math.trunc(slideNumber) - 1;
  const slide =
    targetIndex >= 0 && targetIndex < deck.slides.length
      ? deck.slides[targetIndex]
      : null;
  const previewKey = slide ? `${slide.id}:${step ?? 'all'}` : 'missing';

  React.useEffect(() => {
    if (!slide) return undefined;
    let cancelled = false;

    const settle = async () => {
      try {
        if (typeof document !== 'undefined' && 'fonts' in document) {
          await document.fonts.ready;
        }
        const host = hostRef.current;

        if (host) {
          const images = [...host.querySelectorAll('img')];

          await Promise.allSettled(
            images.map((img) =>
              img.complete
                ? Promise.resolve()
                : typeof img.decode === 'function'
                  ? img.decode()
                  : new Promise<void>((resolve) => {
                      img.addEventListener('load', () => resolve(), {
                        once: true,
                      });
                      img.addEventListener('error', () => resolve(), {
                        once: true,
                      });
                    })
            )
          );
        }
      } finally {
        if (!cancelled) setSettledKey(previewKey);
      }
    };

    void settle();

    return () => {
      cancelled = true;
    };
  }, [previewKey, slide]);

  const status = !slide
    ? 'error'
    : settledKey === previewKey
      ? 'ready'
      : 'loading';

  return (
    <div
      className={cn('relative w-full overflow-hidden', className)}
      data-deck-preview={status}
      data-deck-preview-error={
        !slide ? `Slide ${slideNumber} is out of range.` : undefined
      }
      data-slot="deck-slide-preview"
      ref={hostRef}
      style={{
        aspectRatio: `${previewStageSize.width} / ${previewStageSize.height}`,
      }}
    >
      {slide ? (
        <DeckSlideCanvas
          accentStyle={storedDesign?.accentStyle}
          aspectRatio={storedDesign?.aspectRatio}
          autoFit={storedDesign?.autoFit}
          contentClassName={contentClassName}
          editable={false}
          editor={editor}
          mode="static"
          options={effectiveOptions}
          photoTextStyle={storedDesign?.photoTextStyle}
          presentation={presentation}
          projection={projection}
          revealedStep={step}
          slide={slide}
          slideClassName={slideClassName}
          staticClassName={staticClassName}
          theme={activeTheme}
        />
      ) : (
        <div
          className="flex size-full items-center justify-center bg-zinc-950 text-sm text-zinc-400"
          role="alert"
        >
          Slide {slideNumber} is out of range.
        </div>
      )}
    </div>
  );
}
