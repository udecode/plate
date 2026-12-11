'use client';

import { cn } from 'cn';
import {
  BookIcon,
  BookOpenIcon,
  CheckIcon,
  CornerUpLeftIcon,
  FileTextIcon,
  ListIcon,
  PrinterIcon,
  ScrollTextIcon,
  SearchIcon,
  ShareIcon,
  Undo2Icon,
  XIcon,
} from 'lucide-react';
import {
  createEditorView,
  ElementApi,
  NodeApi,
  PointApi,
  type Element,
  type Path,
  type Point,
} from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import { AuthoredReactPlugin } from 'platejs/authored/react';
import {
  normalizePageMargins,
  type PageLayoutPage,
  pageSettingsCodec,
  paginationPageField,
} from 'platejs/pagination';
import {
  PaginationContent,
  PaginationPlugin,
  useLayoutIntrospector,
  usePageLayout,
} from 'platejs/pagination/react';
import {
  BlockquotePlugin,
  type Editor as PlateEditor,
  EditorContent,
  EditorRoot,
  HeadingPlugin,
  PageFlowPlugin,
  ParagraphPlugin,
  useCreateEditor,
  useEditor,
  useEditorHistory,
  useEditorSelector,
} from 'platejs/react';
import * as React from 'react';

import { Button, buttonVariants } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { EditorContainer } from '@/registry/components/editor/editor';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';

export type BookViewMode = 'scroll' | 'single' | 'spread';
export type BookPaperThemeId = 'archival' | 'ivory' | 'night';
export type BookFlipDirection = 'next' | 'prev';

export type BookPageGeometry = Readonly<{
  height: number;
  margins: Readonly<{
    bottom: number;
    left: number;
    right: number;
    top: number;
  }>;
  pageGap: number;
  width: number;
}>;

/** Classic ~2:3 trade-book proportion rendered 1:1 on desktop viewports. */
export const BOOK_PAGE_GEOMETRY: BookPageGeometry = {
  height: 708,
  margins: {
    bottom: 58,
    left: 46,
    right: 46,
    top: 58,
  },
  pageGap: 24,
  width: 480,
};

/** Full-bleed mobile reader geometry (1:1 CSS pixels on 390px phones at 16px body serif). */
export const BOOK_MOBILE_PAGE_GEOMETRY: BookPageGeometry = {
  height: 640,
  margins: {
    bottom: 40,
    left: 26,
    right: 26,
    top: 40,
  },
  pageGap: 24,
  width: 352,
};

export const BOOK_3D_PERSPECTIVE_PX = 1800;
export const BOOK_DRAG_COMMIT_THRESHOLD = 0.35;
export const BOOK_DRAG_VELOCITY_THRESHOLD = 0.45;
export const BOOK_ASSET_URL = '/books/pride-and-prejudice.json';

export type BookPaperTheme = Readonly<{
  accent: string;
  deskBg: string;
  edgeLine: string;
  id: BookPaperThemeId;
  inkMuted: string;
  inkText: string;
  label: string;
  paperBg: string;
  paperBorder: string;
  swatch: string;
}>;

export const BOOK_PAPER_THEMES: readonly BookPaperTheme[] = [
  {
    accent: '#8c3b2b',
    deskBg: '#ebe6dc',
    edgeLine: '#d6cebe',
    id: 'archival',
    inkMuted: '#6b6358',
    inkText: '#231f1a',
    label: 'Archival',
    paperBg: '#faf7f0',
    paperBorder: '#e2dacb',
    swatch: '#faf7f0',
  },
  {
    accent: '#1d4e4f',
    deskBg: '#e8eaed',
    edgeLine: '#d2d5da',
    id: 'ivory',
    inkMuted: '#5b616a',
    inkText: '#181a1f',
    label: 'Press White',
    paperBg: '#ffffff',
    paperBorder: '#dfe2e7',
    swatch: '#ffffff',
  },
  {
    accent: '#d69866',
    deskBg: '#121110',
    edgeLine: '#2d2a26',
    id: 'night',
    inkMuted: '#9a9286',
    inkText: '#e8e2d7',
    label: 'Night Folio',
    paperBg: '#1c1a17',
    paperBorder: '#312d27',
    swatch: '#1c1a17',
  },
];

export function getBookPaperTheme(id: BookPaperThemeId): BookPaperTheme {
  return (
    BOOK_PAPER_THEMES.find((theme) => theme.id === id) ?? BOOK_PAPER_THEMES[0]
  );
}

export type BookChapterMeta = Readonly<{
  blockIndex: number;
  id: string;
  number: number;
  preview: string;
  roman: string;
  title: string;
  wordCount: number;
}>;

export type BookTextLeaf = Readonly<{
  bold?: boolean;
  italic?: boolean;
  text: string;
}>;

export type BookBlockNode = Readonly<{
  bookChapter?: number;
  bookChapterRoman?: string;
  children: readonly BookTextLeaf[];
  id?: string;
  level?: number;
  pageBreakBefore?: boolean;
  type: string;
}>;

export type BookDocumentAsset = Readonly<{
  author: string;
  chapters: readonly BookChapterMeta[];
  edition: string;
  license: string;
  nodes: readonly BookBlockNode[];
  subtitle: string;
  title: string;
  totalWords: number;
}>;

export type BookPageSlice = Readonly<{
  chapterNumber: number;
  chapterRoman: string;
  chapterTitle: string;
  endBlockIndex: number;
  firstCoveringBlockIndex: number;
  lastCoveringBlockIndex: number;
  pageIndex: number;
  startBlockIndex: number;
}>;

export type BookOverlay = 'export' | 'find' | 'jump' | 'rewrite' | 'toc';

export type BookTurnDrag = Readonly<{ pointerId: number; startX: number }>;

export type BookTurnSpec = Readonly<{
  direction: BookFlipDirection;
  drag: BookTurnDrag | null;
  from: number;
  id: number;
  to: number;
}>;

export type BookCoverPhase = 'closed' | 'closing' | 'opening';

export type BookStageState =
  | Readonly<{ kind: 'idle' }>
  | Readonly<{ kind: 'turning'; turn: BookTurnSpec }>
  | Readonly<{
      drag: BookTurnDrag | null;
      kind: 'cover';
      phase: BookCoverPhase;
      revealed: boolean;
    }>;

export type BookStageAction =
  | Readonly<{ drag?: BookTurnDrag | null; type: 'close-cover' }>
  | Readonly<{ type: 'open-cover' }>
  | Readonly<{ type: 'reset' }>
  | Readonly<{ type: 'reveal-cover' }>
  | Readonly<{ open: boolean; type: 'settle-cover' }>
  | Readonly<{ type: 'settle-turn' }>
  | Readonly<{ turn: BookTurnSpec; type: 'start-turn' }>;

export const INITIAL_BOOK_STAGE: BookStageState = { kind: 'idle' };

export function reduceBookStage(
  state: BookStageState,
  action: BookStageAction
): BookStageState {
  switch (action.type) {
    case 'close-cover': {
      return {
        drag: action.drag ?? null,
        kind: 'cover',
        phase: 'closing',
        revealed: false,
      };
    }
    case 'open-cover': {
      return {
        drag: null,
        kind: 'cover',
        phase: 'opening',
        revealed: true,
      };
    }
    case 'reset': {
      return INITIAL_BOOK_STAGE;
    }
    case 'reveal-cover': {
      return state.kind === 'cover' ? { ...state, revealed: true } : state;
    }
    case 'settle-cover': {
      return action.open
        ? INITIAL_BOOK_STAGE
        : {
            drag: null,
            kind: 'cover',
            phase: 'closed',
            revealed: false,
          };
    }
    case 'settle-turn': {
      return state.kind === 'turning' ? INITIAL_BOOK_STAGE : state;
    }
    case 'start-turn': {
      return { kind: 'turning', turn: action.turn };
    }
    default: {
      return state;
    }
  }
}

export function isCoverShadowConfined(
  stage: BookStageState,
  spread: boolean
): boolean {
  return spread && stage.kind === 'cover';
}

export function isLivePageHidden(
  stage: BookStageState,
  paged: boolean,
  printing: boolean,
  spread: boolean,
  liveLeft: number
): boolean {
  return (
    paged &&
    !printing &&
    stage.kind === 'cover' &&
    ((stage.phase === 'closed' && !stage.revealed) ||
      (stage.phase === 'closing' && spread && liveLeft === 0))
  );
}

export function initialCoverShiftPx(
  stage: BookStageState,
  spread: boolean
): string {
  return spread &&
    stage.kind === 'cover' &&
    (stage.phase === 'closed' || stage.phase === 'opening')
    ? `${-PAGE_W / 2}px`
    : '0px';
}

function formatBookTransform(scale: number, shift: string): string {
  return `translate(-50%, -50%) scale(${scale}) translateX(${shift})`;
}

export type BookSpreadState = Readonly<{
  /** True when the hardcover front cover is closed over Page 1. */
  coverClosed: boolean;
  /** 0-based page index on the left (verso) face, or null for the inside half-title page. */
  leftPageIndex: number | null;
  /** 0-based page index on the right (recto) face, or null past the final page. */
  rightPageIndex: number | null;
  /** Spread ordinal (0 = [Half-Title | Page 1], 1 = [Page 2 | Page 3], ...). */
  spreadIndex: number;
}>;

export type BookStackThickness = Readonly<{
  leftLayers: number;
  leftWidthPx: number;
  rightLayers: number;
  rightWidthPx: number;
}>;

export type BookScrubberTick = Readonly<{
  chapterNumber: number;
  chapterTitle: string;
  pageIndex: number;
  percent: number;
}>;

export type BookLeafTurn3D = Readonly<{
  backHighlight: number;
  castShadowOpacity: number;
  castShadowWidthPct: number;
  direction: BookFlipDirection;
  edgeGlintOpacity: number;
  frontShade: number;
  liftZPx: number;
  origin: 'left' | 'right';
  rotateYDeg: number;
}>;

export type BookCoverTurn3D = Readonly<{
  castShadowOpacity: number;
  castShadowReachPct: number;
  rotateYDeg: number;
  sheenOpacity: number;
  sheenXPercent: number;
}>;

export type BookRewritePreset = Readonly<{
  description: string;
  id: string;
  label: string;
  /** Optional substring match to pick the target paragraph cleanly on the active page. */
  matchHint?: string;
  replacement: string;
}>;

export const BOOK_REWRITE_PRESETS: readonly BookRewritePreset[] = [
  {
    description:
      'Rewrite the famous opening into crisp modern prose that expands and pushes downstream lines to Page 2.',
    id: 'modernize',
    label: 'Modernize opening',
    matchHint: 'truth universally acknowledged',
    replacement:
      'Everyone knows the unspoken rule of our neighborhood: the moment a wealthy, unmarried founder buys the biggest house on the block, every ambitious family within ten miles quietly starts penciling him into their daughter’s calendar. Before he has even unpacked his boxes or learned a single local name, half the county already treats his fortune as shared community property, debating which dinner invitation will lock in the first introduction.',
  },
  {
    description:
      'Insert an expanded Victorian editorial paragraph that visibly overflows the current page onto the facing page.',
    id: 'expand-reflow',
    label: 'Expand & watch reflow',
    replacement:
      'Yet no sooner had the news travelled down the lanes of Hertfordshire than every drawing-room conversation bent toward Netherfield Park. Carriages paused longer at the gate, letters grew twice their customary length, and even the quietest neighbours began calculating the distance from Longbourn to the ballroom floor. A single paragraph inserted on this page proves the entire four-hundred-page edition is live: every line below shifts downstream in one continuous Plate document, pushing overflow onto the facing page and updating chapter page numbers automatically.',
  },
  {
    description:
      'Tighten the active paragraph into a sharp one-sentence summary to pull lines backward from the next page.',
    id: 'tighten',
    label: 'Tighten prose',
    replacement:
      'News of a wealthy newcomer at Netherfield instantly turned the whole neighbourhood into a matchmaking syndicate.',
  },
];

const clamp01 = (value: number): number =>
  Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;

const lerp = (from: number, to: number, amount: number): number =>
  from + (to - from) * amount;

const smooth = (amount: number): number => {
  const t = clamp01(amount);
  return t * t * (3 - 2 * t);
};

const arch = (amount: number): number => Math.sin(Math.PI * clamp01(amount));

const toRadians = (deg: number): number => (deg * Math.PI) / 180;

export function clampPageIndex(pageIndex: number, pageCount: number): number {
  if (pageCount <= 0) return 0;
  if (!Number.isFinite(pageIndex)) return 0;
  return Math.min(pageCount - 1, Math.max(0, Math.trunc(pageIndex)));
}

/**
 * Resolve classic physical-book verso (even) / recto (odd) spread pairing.
 *
 * Spread 0 shows [Half-Title (null) | Page 1 (index 0)].
 * Spread 1 shows [Page 2 (index 1) | Page 3 (index 2)], and so on.
 */
export function resolveBookSpread(
  activePageIndex: number,
  pageCount: number,
  coverClosed = false
): BookSpreadState {
  if (coverClosed) {
    return {
      coverClosed: true,
      leftPageIndex: null,
      rightPageIndex: 0,
      spreadIndex: -1,
    };
  }
  const safeCount = Math.max(1, pageCount);
  const clamped = clampPageIndex(activePageIndex, safeCount);
  if (clamped === 0) {
    return {
      coverClosed: false,
      leftPageIndex: null,
      rightPageIndex: 0,
      spreadIndex: 0,
    };
  }
  // Odd 0-based index (1, 3, 5...) is an even 1-based page (2, 4, 6...) -> left verso face.
  const leftPageIndex = clamped % 2 === 1 ? clamped : clamped - 1;
  const rightCandidate = leftPageIndex + 1;
  return {
    coverClosed: false,
    leftPageIndex,
    rightPageIndex: rightCandidate < safeCount ? rightCandidate : null,
    spreadIndex: Math.floor((leftPageIndex + 1) / 2),
  };
}

/** Compute the target active page index when flipping forward or backward. */
export function getAdjacentBookTarget(
  activePageIndex: number,
  pageCount: number,
  viewMode: BookViewMode,
  direction: BookFlipDirection,
  coverClosed = false
): Readonly<{ coverClosed: boolean; pageIndex: number }> | null {
  const safeCount = Math.max(1, pageCount);

  if (coverClosed) {
    return direction === 'next' ? { coverClosed: false, pageIndex: 0 } : null;
  }

  const current = clampPageIndex(activePageIndex, safeCount);

  if (viewMode === 'spread') {
    const spread = resolveBookSpread(current, safeCount, false);
    if (direction === 'next') {
      const nextLeft =
        spread.rightPageIndex !== null ? spread.rightPageIndex + 1 : safeCount;
      if (nextLeft >= safeCount) return null;
      return { coverClosed: false, pageIndex: nextLeft };
    }
    if (spread.spreadIndex === 0) {
      return { coverClosed: true, pageIndex: 0 };
    }
    if (spread.spreadIndex === 1) {
      return { coverClosed: false, pageIndex: 0 };
    }
    const prevLeft = Math.max(1, (spread.leftPageIndex ?? 1) - 2);
    return { coverClosed: false, pageIndex: prevLeft };
  }

  if (direction === 'next') {
    if (current + 1 >= safeCount) return null;
    return { coverClosed: false, pageIndex: current + 1 };
  }
  if (current === 0) {
    return viewMode === 'scroll' ? null : { coverClosed: true, pageIndex: 0 };
  }
  return { coverClosed: false, pageIndex: current - 1 };
}

/**
 * Sample 3D leaf-turn pose from `progress` (0 flat to 1 laid across spine).
 * Ported from `apps/www/src/app/dev/plate-note/book-3d.ts` and generalized for
 * bidirectional next/prev turns.
 */
export function sampleBookLeafTurn3D(
  progress: number,
  direction: BookFlipDirection
): BookLeafTurn3D {
  const amount = clamp01(progress);
  const turn = amount - (0.18 * Math.sin(2 * Math.PI * amount)) / (2 * Math.PI);
  const absDeg = lerp(0, 180, turn);
  const rotateYDeg = absDeg === 0 ? 0 : direction === 'next' ? -absDeg : absDeg;
  const swing = arch(amount);
  const footprint = Math.max(0, Math.cos(toRadians(absDeg)));

  return {
    backHighlight: 0.36 * arch((absDeg - 90) / 60),
    castShadowOpacity: 0.42 * swing,
    castShadowWidthPct: Math.min(100, 100 * footprint + 22 * swing),
    direction,
    edgeGlintOpacity: 0.68 * swing,
    frontShade: 0.32 * smooth(absDeg / 90),
    liftZPx: 14 * swing,
    origin: direction === 'next' ? 'left' : 'right',
    rotateYDeg,
  };
}

/** Sample 3D front-cover pose from `openProgress` (0 closed to 1 open). */
export function sampleBookCover3D(openProgress: number): BookCoverTurn3D {
  const amount = clamp01(openProgress);
  const eased = amount - 0.1 * amount * (1 - amount);
  const rotateYDeg = lerp(0, -172, eased);
  const openDeg = -rotateYDeg;
  const swing = arch(amount);

  return {
    castShadowOpacity: 0.56 * swing,
    castShadowReachPct: 12 + 88 * (1 - openDeg / 172),
    rotateYDeg,
    sheenOpacity: 0.42 * arch(clamp01((90 - openDeg) / 90)),
    sheenXPercent: -70 + 140 * clamp01((90 - openDeg) / 90),
  };
}

/** Proportional physical page-stack thickness along left/right book edges. */
export function getBookStackThickness(
  pageIndex: number,
  pageCount: number
): BookStackThickness {
  const safeCount = Math.max(1, pageCount);
  const progress =
    safeCount <= 1
      ? 0
      : clamp01(clampPageIndex(pageIndex, safeCount) / (safeCount - 1));
  const minWidth = 4;
  const maxWidth = 18;
  const leftWidthPx = Math.round(lerp(minWidth, maxWidth, progress));
  const rightWidthPx = Math.round(lerp(maxWidth, minWidth, progress));

  return {
    leftLayers: Math.max(2, Math.round(lerp(2, 9, progress))),
    leftWidthPx,
    rightLayers: Math.max(2, Math.round(lerp(9, 2, progress))),
    rightWidthPx,
  };
}

/**
 * Map every PaginationPlugin page to its exact `[startBlockIndex, endBlockIndex]`
 * and covering block bounds from `LayoutIntrospector` block page assignments.
 *
 * Runs in O(blocks + pages) with zero DOM measurement.
 */
export function computeBookPageSlices(
  blockPages: readonly number[],
  pageCount: number,
  chapters: readonly BookChapterMeta[],
  blockEndPages?: readonly number[]
): Readonly<{
  chapterPageIndices: readonly number[];
  slices: readonly BookPageSlice[];
}> {
  if (pageCount <= 0) {
    return { chapterPageIndices: [], slices: [] };
  }

  const blockCount = blockPages.length;
  const startBlocks = new Int32Array(pageCount).fill(-1);
  const endBlocks = new Int32Array(pageCount).fill(-1);
  const firstCovering = new Int32Array(pageCount).fill(-1);
  const lastCovering = new Int32Array(pageCount).fill(-1);

  for (let b = 0; b < blockCount; b += 1) {
    const startP = clampPageIndex(blockPages[b] ?? 0, pageCount);
    const endP = Math.max(
      startP,
      clampPageIndex(blockEndPages?.[b] ?? startP, pageCount)
    );

    if (startBlocks[startP] === -1) startBlocks[startP] = b;
    endBlocks[startP] = b;

    for (let p = startP; p <= endP; p += 1) {
      if (firstCovering[p] === -1) firstCovering[p] = b;
      lastCovering[p] = b;
    }
  }

  const chapterPageIndices = chapters.map((chapter) => {
    if (blockCount === 0) return 0;
    const idx = Math.min(Math.max(0, chapter.blockIndex), blockCount - 1);

    return clampPageIndex(blockPages[idx] ?? 0, pageCount);
  });

  const slices: BookPageSlice[] = [];
  let chapterCursor = 0;
  let lastKnownStart = 0;

  for (let p = 0; p < pageCount; p += 1) {
    const startBlock = startBlocks[p] ?? -1;
    const endBlock = endBlocks[p] ?? -1;
    const firstCover = firstCovering[p] ?? -1;
    const lastCover = lastCovering[p] ?? -1;
    const anchorBlock =
      startBlock >= 0
        ? startBlock
        : firstCover >= 0
          ? firstCover
          : lastKnownStart;

    if (startBlock >= 0) lastKnownStart = startBlock;
    else if (firstCover >= 0) lastKnownStart = firstCover;

    while (
      chapterCursor + 1 < chapters.length &&
      (chapters[chapterCursor + 1]?.blockIndex ?? Number.POSITIVE_INFINITY) <=
        anchorBlock
    ) {
      chapterCursor += 1;
    }

    const chapter = chapters[chapterCursor];

    slices.push({
      chapterNumber: chapter?.number ?? 1,
      chapterRoman: chapter?.roman ?? 'I',
      chapterTitle: chapter?.title ?? 'Chapter I',
      endBlockIndex: endBlock,
      firstCoveringBlockIndex: firstCover,
      lastCoveringBlockIndex: lastCover,
      pageIndex: p,
      startBlockIndex: startBlock,
    });
  }

  return { chapterPageIndices, slices };
}

/**
 * Resolve the O(blocks-on-page) top-level block index range covering `pageIndex`,
 * including a 1-block guard on each side for sub-pixel overhang without scanning the full book.
 */
export function resolvePageBlockRange(
  slices: readonly BookPageSlice[],
  pageIndex: number,
  totalBlocks: number
): Readonly<{ end: number; start: number }> | null {
  if (totalBlocks <= 0) return null;
  const slice = slices[pageIndex];

  if (!slice) return null;

  let first =
    slice.firstCoveringBlockIndex >= 0
      ? slice.firstCoveringBlockIndex
      : slice.startBlockIndex;
  let last =
    slice.lastCoveringBlockIndex >= 0
      ? slice.lastCoveringBlockIndex
      : slice.endBlockIndex;

  if (first < 0) {
    for (let p = pageIndex - 1; p >= 0; p -= 1) {
      const prev = slices[p];

      if (!prev) continue;
      const candidate =
        prev.lastCoveringBlockIndex >= 0
          ? prev.lastCoveringBlockIndex
          : prev.endBlockIndex;

      if (candidate >= 0) {
        first = candidate;
        last = candidate;
        break;
      }
    }
  }
  if (first < 0 || last < 0) return null;

  return {
    end: Math.min(totalBlocks - 1, last + 1),
    start: Math.max(0, first - 1),
  };
}

/** O(log P) lookup of the page owning `blockIndex`, resilient to empty slices. */
export function findPageIndexForBlock(
  slices: readonly BookPageSlice[],
  blockIndex: number
): number {
  if (slices.length === 0) return 0;
  let lo = 0;
  let hi = slices.length - 1;
  let best = 0;

  while (lo <= hi) {
    let mid = (lo + hi) >>> 1;
    let slice = slices[mid];

    if (slice && slice.startBlockIndex === -1) {
      let left = mid - 1;
      let right = mid + 1;
      let probe = -1;

      while (left >= lo || right <= hi) {
        if (left >= lo && (slices[left]?.startBlockIndex ?? -1) !== -1) {
          probe = left;
          break;
        }
        if (right <= hi && (slices[right]?.startBlockIndex ?? -1) !== -1) {
          probe = right;
          break;
        }
        left -= 1;
        right += 1;
      }
      if (probe === -1) break;
      mid = probe;
      slice = slices[mid];
    }
    if (!slice) break;
    if (blockIndex < slice.startBlockIndex) {
      hi = mid - 1;
    } else if (blockIndex > slice.endBlockIndex) {
      best = mid;
      lo = mid + 1;
    } else {
      return slice.pageIndex;
    }
  }
  return best;
}

export function resolveScrubberPageIndex(
  ratio: number,
  pageCount: number
): number {
  if (pageCount <= 1) return 0;
  return clampPageIndex(
    Math.round(clamp01(ratio) * (pageCount - 1)),
    pageCount
  );
}

export function buildScrubberChapterTicks(
  chapters: readonly BookChapterMeta[],
  chapterPageIndices: readonly number[],
  pageCount: number
): readonly BookScrubberTick[] {
  if (pageCount <= 1 || chapters.length === 0) return [];
  const denom = pageCount - 1;
  return chapters.map((chapter, i) => {
    const pageIndex = clampPageIndex(chapterPageIndices[i] ?? 0, pageCount);
    return {
      chapterNumber: chapter.number,
      chapterTitle: chapter.title,
      pageIndex,
      percent: (pageIndex / denom) * 100,
    };
  });
}

function nodePlainText(node: unknown): string {
  return ElementApi.isElement(node) ? NodeApi.string(node) : '';
}

/** Tiny Chapter I seed rendered immediately while the full 248 KiB JSON loads. */
export const BOOK_INITIAL_EXCERPT: BookDocumentAsset = {
  author: 'Jane Austen',
  chapters: [
    {
      blockIndex: 0,
      id: 'chapter-1',
      number: 1,
      preview:
        'It is a truth universally acknowledged, that a single man in possession of a good fortune, must be in want of a wife.',
      roman: 'I',
      title: 'Chapter I',
      wordCount: 230,
    },
  ],
  edition: '1813 · Standard Ebooks CC0',
  license: 'CC0-1.0',
  nodes: [
    {
      bookChapter: 1,
      bookChapterRoman: 'I',
      children: [{ text: 'Chapter I' }],
      id: 'chapter-1',
      level: 2,
      type: 'heading',
    },
    {
      children: [
        {
          text: 'It is a truth universally acknowledged, that a single man in possession of a good fortune, must be in want of a wife.',
        },
      ],
      type: 'paragraph',
    },
    {
      children: [
        {
          text: 'However little known the feelings or views of such a man may be on his first entering a neighbourhood, this truth is so well fixed in the minds of the surrounding families, that he is considered the rightful property of some one or other of their daughters.',
        },
      ],
      type: 'paragraph',
    },
    {
      children: [
        {
          text: '“My dear Mr. Bennet,” said his lady to him one day, “have you heard that Netherfield Park is let at last?”',
        },
      ],
      type: 'paragraph',
    },
    {
      children: [{ text: 'Mr. Bennet replied that he had not.' }],
      type: 'paragraph',
    },
    {
      children: [
        {
          text: '“But it is,” returned she; “for Mrs. Long has just been here, and she told me all about it.”',
        },
      ],
      type: 'paragraph',
    },
    {
      children: [{ text: 'Mr. Bennet made no answer.' }],
      type: 'paragraph',
    },
    {
      children: [
        {
          text: '“Do you not want to know who has taken it?” cried his wife impatiently.',
        },
      ],
      type: 'paragraph',
    },
    {
      children: [
        { text: '“' },
        { italic: true, text: 'You' },
        { text: ' want to tell me, and I have no objection to hearing it.”' },
      ],
      type: 'paragraph',
    },
  ],
  subtitle: 'A Novel · Unabridged 61-Chapter Edition',
  title: 'Pride and Prejudice',
  totalWords: 121_497,
};

const PAGE_W = BOOK_PAGE_GEOMETRY.width;
const PAGE_H = BOOK_PAGE_GEOMETRY.height;
const COMPACT_MAX_WIDTH = 640;
const SPREAD_MIN_WIDTH = 960;
const TURN_MS = 340;
const BOOK_AUTHOR_ID = 'book-studio-ai';
const BOOK_CHANGE_ID = 'book-studio-rewrite';
const BOOK_SERIF = 'Georgia, "Iowan Old Style", "Palatino Linotype", serif';

// Shared by the live editable and every cloned page so both set type identically.
const BOOK_TYPE_BASE =
  'whitespace-pre-wrap break-words text-(--book-ink) [font-family:var(--book-serif)] [font-kerning:normal] [-webkit-line-break:auto] [-webkit-nbsp-mode:normal] [&_strong]:font-bold [&_h2+p]:indent-0';

const BOOK_DROPCAP_CLASS =
  '[&_h2+p]:first-letter:float-left [&_h2+p]:first-letter:pe-1.5 [&_h2+p]:first-letter:pt-1 [&_h2+p]:first-letter:leading-[0.8] [&_h2+p]:first-letter:text-(--book-accent)';

const getBookTypeClass = (compact: boolean) =>
  cn(
    BOOK_TYPE_BASE,
    compact
      ? 'text-[16px] leading-[1.58] [&_h2+p]:first-letter:text-[46px] [&_p]:text-left'
      : 'text-[16px] leading-[1.54] [&_h2+p]:first-letter:text-[50px]',
    BOOK_DROPCAP_CLASS
  );

// Tailwind only sees literal class strings, so each selector is spelled out.
const BOOK_DIFF_CLASS = [
  '[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:rounded-xs',
  '[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:bg-(--book-del-bg)',
  '[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:text-(--book-del)',
  '[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:line-through',
  '[&_[data-editor-node=text][data-editor-authored-kind~=insert]]:rounded-xs',
  '[&_[data-editor-node=text][data-editor-authored-kind~=insert]]:bg-(--book-ins-bg)',
  '[&_[data-editor-node=text][data-editor-authored-kind~=insert]]:text-(--book-ins)',
  '[&_[data-editor-node=text][data-editor-authored-kind~=insert]]:shadow-[inset_0_-1.5px_0_var(--book-ins)]',
  '[&_h2+p:has(>[data-editor-node=text]:first-child[data-editor-authored-kind~=delete])]:first-letter:rounded-xs',
  '[&_h2+p:has(>[data-editor-node=text]:first-child[data-editor-authored-kind~=delete])]:first-letter:bg-(--book-del-bg)',
  '[&_h2+p:has(>[data-editor-node=text]:first-child[data-editor-authored-kind~=delete])]:first-letter:text-(--book-del)',
  '[&_h2+p:has(>[data-editor-node=text]:first-child[data-editor-authored-kind~=delete])]:first-letter:opacity-45',
  '[&_[data-editor-node=text][data-editor-authored-kind~=delete]:has(+[data-editor-node=text][data-editor-authored-kind~=insert])]:after:block',
  '[&_[data-editor-node=text][data-editor-authored-kind~=delete]:has(+[data-editor-node=text][data-editor-authored-kind~=insert])]:after:clear-both',
  '[&_[data-editor-node=text][data-editor-authored-kind~=delete]:has(+[data-editor-node=text][data-editor-authored-kind~=insert])]:after:h-1.5',
  "[&_[data-editor-node=text][data-editor-authored-kind~=delete]:has(+[data-editor-node=text][data-editor-authored-kind~=insert])]:after:content-['']",
  '[&_h2+p:has(>[data-editor-node=text]:first-child[data-editor-authored-kind~=insert])]:first-letter:rounded-xs',
  '[&_h2+p:has(>[data-editor-node=text]:first-child[data-editor-authored-kind~=insert])]:first-letter:bg-(--book-ins-bg)',
  '[&_h2+p:has(>[data-editor-node=text]:first-child[data-editor-authored-kind~=insert])]:first-letter:text-(--book-ins)',
  '[&_p:has([data-editor-authored-kind])]:pb-10',
].join(' ');

const DIFF_COLORS: Record<BookPaperThemeId, Record<string, string>> = {
  archival: {
    '--book-del': '#a5281b',
    '--book-del-bg': 'rgb(190 40 30 / 0.09)',
    '--book-ins': '#13613d',
    '--book-ins-bg': 'rgb(20 140 80 / 0.12)',
  },
  ivory: {
    '--book-del': '#b42318',
    '--book-del-bg': 'rgb(220 38 38 / 0.08)',
    '--book-ins': '#0f6b45',
    '--book-ins-bg': 'rgb(16 185 129 / 0.12)',
  },
  night: {
    '--book-del': '#f0a197',
    '--book-del-bg': 'rgb(240 120 100 / 0.14)',
    '--book-ins': '#8fdbb2',
    '--book-ins-bg': 'rgb(80 200 140 / 0.16)',
  },
};

function BookFolio({ pageIndex }: { pageIndex: number }) {
  return (
    <div
      className={cn(
        'pointer-events-none flex h-full items-end bg-(--book-paper) px-(--book-pad-x,36px) pb-(--book-folio-pb,16px) text-[11px] text-(--book-muted) select-none tabular-nums [font-family:var(--book-serif)]',
        pageIndex % 2 === 1 ? 'justify-start' : 'justify-end'
      )}
    >
      {pageIndex + 1}
    </div>
  );
}

const BookPaginationContent = (
  props: React.ComponentProps<typeof PaginationContent>
) => (
  <PaginationContent
    {...props}
    fitToContainer
    renderFooter={({ page }) => <BookFolio pageIndex={page.index} />}
    renderPage={() => <div className="size-full bg-(--book-paper)" />}
  />
);

// Intrinsic HTML tags keep all 2,277 blocks on Plite's native BlockFlow path
// (zero React element fibers per paragraph/heading/blockquote).
const BOOK_PLUGINS = [
  ParagraphPlugin.configure({
    component: 'p',
    render: {
      attributes: {
        className: 'm-0 text-justify indent-[1.4em] hyphens-auto',
      },
    },
  }),
  HeadingPlugin.configure({
    component: 'h2',
    render: {
      attributes: {
        className:
          'm-0 pt-6 pb-4 text-center text-[12px] font-normal tracking-[0.34em] text-(--book-muted) uppercase after:mx-auto after:mt-3 after:block after:h-px after:w-8 after:bg-(--book-accent)',
        'data-editor-keep-with-next': 'true',
      },
    },
  }),
  BlockquotePlugin.configure({
    component: 'blockquote',
    render: {
      attributes: {
        className: 'm-0 py-0.5 ps-7 pe-4 italic',
      },
    },
  }),
  PageFlowPlugin,
  ...BasicMarksKit,
  AuthoredReactPlugin.configure(() => ({
    render: { contentAttributes: { className: BOOK_DIFF_CLASS } },
  })),
  PaginationPlugin.configure({
    initialState: {
      enabled: true,
      page: {
        margins: { ...BOOK_PAGE_GEOMETRY.margins },
        preset: 'letter',
        size: { heightPx: PAGE_H, widthPx: PAGE_W },
      },
      pageGap: BOOK_PAGE_GEOMETRY.pageGap,
    },
    slots: { wrapContent: BookPaginationContent },
  }),
];

// Chapter metadata lives in `asset.chapters`; the editor holds only content.
const toEditorValue = (asset: BookDocumentAsset) =>
  asset.nodes.map(
    ({ bookChapter: _chapter, bookChapterRoman: _roman, id: _id, ...node }) =>
      node
  );

const valueChildren = (value: ReturnType<PlateEditor['read']['value']>) =>
  Array.isArray(value) ? value : value.children;

type RewriteHunk = {
  deleteText: string;
  end: number;
  insertText: string;
  start: number;
};

/** One word-aligned hunk: shared prefix and suffix stay, the middle is tracked. */
function buildRewriteHunk(before: string, after: string): RewriteHunk | null {
  if (before === after) return null;

  let start = 0;

  while (start < before.length && before[start] === after[start]) start += 1;
  if (start < before.length) {
    while (start > 0 && !/\s/u.test(before[start - 1] ?? '')) start -= 1;
  }

  let tail = 0;

  while (
    tail < before.length - start &&
    tail < after.length - start &&
    before.at(-1 - tail) === after.at(-1 - tail)
  ) {
    tail += 1;
  }
  if (start < before.length - tail) {
    while (tail > 0 && !/\s/u.test(before.at(-tail) ?? '')) tail -= 1;
  }

  return {
    deleteText: before.slice(start, before.length - tail),
    end: before.length - tail,
    insertText: after.slice(start, after.length - tail),
    start,
  };
}

function decideBookRewrite(
  editor: PlateEditor,
  action: 'accept' | 'reject',
  newBatch = true
) {
  const change = editor.plugin(AuthoredPlugin).read.change(BOOK_CHANGE_ID);

  if (!change) return;

  editor.update((tx) => {
    if (newBatch) tx.history.newBatch();
    tx.plugin(AuthoredPlugin).decide([{ action, changes: [change] }]);
  });
}

/** Proposes `after` over block `blockIndex` as one tracked AI suggestion. */
/** Text offset inside top-level block `blockIndex` to a leaf point, clamped to its end. */
function blockPoint(block: Element, blockIndex: number, offset: number) {
  let remaining = offset;
  let lastPoint: Point | null = null;

  for (const [leaf, relPath] of NodeApi.texts(block)) {
    const path: Path = [blockIndex, ...relPath];

    if (remaining <= leaf.text.length) return { offset: remaining, path };

    remaining -= leaf.text.length;
    lastPoint = { offset: leaf.text.length, path };
  }

  return lastPoint;
}

function proposeBookRewrite(
  editor: PlateEditor,
  blockIndex: number,
  after: string,
  reason: string
) {
  const block = valueChildren(editor.read.value())[blockIndex];

  if (!block || !ElementApi.isElement(block)) return false;

  const hunk = buildRewriteHunk(NodeApi.string(block), after);

  if (!hunk) return false;

  createEditorView(editor, { authorId: BOOK_AUTHOR_ID }).update((tx) => {
    tx.history.newBatch();
    tx.plugin(AuthoredPlugin).propose({
      changeId: BOOK_CHANGE_ID,
      data: { reason },
    });

    const anchor = blockPoint(block, blockIndex, hunk.start);
    const focus = blockPoint(block, blockIndex, hunk.end);

    if (!anchor || !focus) return;
    if (hunk.deleteText) tx.text.delete({ at: { anchor, focus } });
    if (hunk.insertText) tx.text.insert(hunk.insertText, { at: anchor });
  });

  return true;
}

function pickRewriteTarget(
  children: readonly unknown[],
  slice: BookPageSlice | undefined,
  preset: BookRewritePreset
) {
  const isProse = (index: number) => {
    const type = (children[index] as { type?: string } | undefined)?.type;

    return type === 'paragraph' || type === 'blockquote';
  };

  if (preset.matchHint) {
    const hint = preset.matchHint;
    const hinted = children.findIndex(
      (node, index) => isProse(index) && nodePlainText(node).includes(hint)
    );

    if (hinted !== -1) return hinted;

    return children.findIndex((_, index) => isProse(index));
  }
  if (!slice || slice.startBlockIndex < 0) return -1;

  let fallback = -1;

  for (let i = slice.startBlockIndex; i <= slice.endBlockIndex; i += 1) {
    if (!isProse(i)) continue;
    if (fallback < 0) fallback = i;
    if (nodePlainText(children[i]).length > 120) return i;
  }

  return fallback;
}

function resolvePageBlockElements(
  editor: PlateEditor,
  slices: readonly BookPageSlice[],
  pageIndex: number
): HTMLElement[] {
  const totalBlocks = valueChildren(editor.read.value()).length;
  const range = resolvePageBlockRange(slices, pageIndex, totalBlocks);

  if (!range) return [];

  const keys = editor.read((state) => {
    const result: Array<ReturnType<typeof state.key>> = [];

    for (let i = range.start; i <= range.end; i += 1) {
      result.push(state.key([i]));
    }

    return result;
  });

  const elements: HTMLElement[] = [];

  for (const key of keys) {
    if (!key) continue;
    const el = editor.api.dom.resolveDOMNode(key);

    if (el && el.dataset.editorNode === 'element') {
      elements.push(el);
    }
  }

  return elements;
}

function findPageIndexForOffsetTop(
  pages: readonly PageLayoutPage[],
  offsetTop: number
): number {
  if (pages.length === 0) return 0;

  let lo = 0;
  let hi = pages.length - 1;
  let best = 0;

  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const cur = pages[mid];
    const next = pages[mid + 1];

    if (!cur) break;
    const boundary = next
      ? Math.min(cur.top + cur.height - 2, next.top)
      : Number.POSITIVE_INFINITY;

    if (offsetTop + 2 >= boundary) {
      lo = mid + 1;
      best = Math.min(pages.length - 1, mid + 1);
    } else if (offsetTop + 2 < cur.top) {
      hi = mid - 1;
    } else {
      return mid;
    }
  }

  return best;
}

/** Clones only the mounted live blocks overlapping one page in O(blocks-on-page). */
function cloneBookPage(
  editor: PlateEditor,
  editable: HTMLElement,
  pages: readonly PageLayoutPage[],
  slices: readonly BookPageSlice[],
  pageIndex: number
) {
  const page = pages[pageIndex];
  const nextPage = pages[pageIndex + 1];
  const clones: HTMLElement[] = [];

  if (!page) return clones;

  const minTop = page.top - 2;
  const maxTop = nextPage
    ? Math.min(page.top + page.height - 2, nextPage.top - 2)
    : page.top + page.height - 2;

  const blocks = resolvePageBlockElements(editor, slices, pageIndex);

  if (blocks.length === 0) return clones;

  const editableRect = editable.getBoundingClientRect();
  const useRects = editableRect.width > 0 && editable.offsetWidth > 0;
  const invScale = useRects ? editable.offsetWidth / editableRect.width : 1;

  for (const child of blocks) {
    const top = child.offsetTop;

    if (top >= maxTop) break;
    if (top + child.offsetHeight <= minTop) continue;

    const rect = useRects ? child.getBoundingClientRect() : null;
    const exactTop = rect ? (rect.top - editableRect.top) * invScale : top;
    const exactLeft = rect
      ? (rect.left - editableRect.left) * invScale
      : child.offsetLeft;
    const exactWidth = rect ? rect.width * invScale : child.offsetWidth;
    const clone = child.cloneNode(true) as HTMLElement;

    clone.removeAttribute('contenteditable');
    Object.assign(clone.style, {
      left: `${exactLeft}px`,
      margin: '0',
      position: 'absolute',
      top: `${exactTop - page.top}px`,
      width: `${exactWidth}px`,
    });
    clones.push(clone);
  }

  return clones;
}

function blockCharOffset(block: Element, point: Point): number {
  let total = 0;

  for (const [leaf, relPath] of NodeApi.texts(block)) {
    const matches =
      relPath.length === point.path.length - 1 &&
      relPath.every((part, idx) => part === point.path[idx + 1]);

    if (matches) return total + Math.min(point.offset, leaf.text.length);
    total += leaf.text.length;
  }

  return total;
}

const isZeroWidthTextNode = (node: Text): boolean =>
  Boolean(node.parentElement?.closest('[data-editor-zero-width]'));

const visibleTextLength = (text: string): number => {
  let count = 0;

  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) !== 0xfe_ff) count += 1;
  }

  return count;
};

const visibleIndexToDomOffset = (text: string, visibleIdx: number): number => {
  if (visibleIdx <= 0) return 0;
  let seen = 0;

  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) !== 0xfe_ff) {
      seen += 1;
      if (seen === visibleIdx) return i + 1;
    }
  }

  return text.length;
};

function createBlockDomRange(
  blockEl: HTMLElement,
  startChar: number,
  endChar: number
): globalThis.Range | null {
  const walker = blockEl.ownerDocument.createTreeWalker(
    blockEl,
    NodeFilter.SHOW_TEXT
  );
  let consumed = 0;
  let startNode: Text | null = null;
  let startOffset = 0;
  let endNode: Text | null = null;
  let endOffset = 0;
  let lastTextNode: Text | null = null;
  let current = walker.nextNode() as Text | null;

  while (current) {
    if (isZeroWidthTextNode(current)) {
      current = walker.nextNode() as Text | null;
      continue;
    }
    lastTextNode = current;
    const len = visibleTextLength(current.data);
    const nextConsumed = consumed + len;

    if (!startNode && startChar <= nextConsumed) {
      startNode = current;
      startOffset = visibleIndexToDomOffset(
        current.data,
        Math.max(0, startChar - consumed)
      );
    }
    if (endChar <= nextConsumed) {
      endNode = current;
      endOffset = visibleIndexToDomOffset(
        current.data,
        Math.max(0, endChar - consumed)
      );
      break;
    }
    consumed = nextConsumed;
    current = walker.nextNode() as Text | null;
  }

  if (!startNode) return null;
  if (!endNode) {
    const fallback = lastTextNode ?? startNode;

    endNode = fallback;
    endOffset = fallback.data.length;
  }
  const range = blockEl.ownerDocument.createRange();

  range.setStart(startNode, startOffset);
  range.setEnd(endNode, endOffset);

  return range;
}

function expandWordOffsets(text: string, offset: number): [number, number] {
  if (text.length === 0) return [0, 0];
  const clamped = Math.min(Math.max(0, offset), text.length - 1);
  const isWord = (ch: string) => /[\p{L}\p{N}_’']/u.test(ch);

  if (!isWord(text[clamped] ?? '')) {
    return [clamped, Math.min(text.length, clamped + 1)];
  }
  let start = clamped;
  let end = clamped + 1;

  while (start > 0 && isWord(text[start - 1] ?? '')) start -= 1;
  while (end < text.length && isWord(text[end] ?? '')) end += 1;

  return [start, end];
}

function caretDomPositionFromPoint(
  doc: Document,
  x: number,
  y: number
): { node: Node; offset: number } | null {
  const caretPosFn = Reflect.get(doc, 'caretPositionFromPoint') as
    | ((px: number, py: number) => { offset: number; offsetNode: Node } | null)
    | undefined;

  if (typeof caretPosFn === 'function') {
    const pos = caretPosFn.call(doc, x, y);

    if (pos) return { node: pos.offsetNode, offset: pos.offset };
  }
  const caretRangeFn = Reflect.get(doc, 'caretRangeFromPoint') as
    | ((px: number, py: number) => globalThis.Range | null)
    | undefined;

  if (typeof caretRangeFn === 'function') {
    const range = caretRangeFn.call(doc, x, y);

    if (range) return { node: range.startContainer, offset: range.startOffset };
  }

  return null;
}

/** Maps any viewport coordinate inside a live or mirrored page to an exact Plate Point in O(blocks-on-page). */
function resolvePointInBlocks(
  editor: PlateEditor,
  doc: Document,
  candidateBlocks: readonly HTMLElement[],
  clientX: number,
  clientY: number,
  visibleBounds?: DOMRect
): Point | null {
  const blocks = visibleBounds
    ? candidateBlocks.filter((child) => {
        const rect = child.getBoundingClientRect();

        return (
          rect.bottom > visibleBounds.top + 2 &&
          rect.top < visibleBounds.bottom - 2
        );
      })
    : candidateBlocks;

  const firstBlock = blocks[0];

  if (!firstBlock) return null;

  let bestBlock = firstBlock;
  let bestRect = bestBlock.getBoundingClientRect();
  let bestDist = Number.POSITIVE_INFINITY;

  for (const block of blocks) {
    const rect = block.getBoundingClientRect();
    const dist =
      clientY < rect.top
        ? rect.top - clientY
        : clientY > rect.bottom
          ? clientY - rect.bottom
          : 0;

    if (dist < bestDist) {
      bestDist = dist;
      bestBlock = block;
      bestRect = rect;
      if (dist === 0) break;
    }
  }

  const nodeKey = bestBlock.dataset.editorNodeKey;
  const path = nodeKey
    ? editor.read.nodes.path(
        nodeKey as Parameters<PlateEditor['read']['nodes']['path']>[0]
      )
    : null;
  const blockIndex = path?.[0];

  if (typeof blockIndex !== 'number') return null;

  const modelBlock = valueChildren(editor.read.value())[blockIndex];

  if (!modelBlock || !ElementApi.isElement(modelBlock)) return null;

  const plainText = NodeApi.string(modelBlock);

  if (clientY < bestRect.top - 4 && bestBlock === blocks[0]) {
    return blockPoint(modelBlock, blockIndex, 0);
  }
  if (clientY > bestRect.bottom + 4 && bestBlock === blocks.at(-1)) {
    return blockPoint(modelBlock, blockIndex, plainText.length);
  }

  const clampedX = Math.min(
    Math.max(clientX, bestRect.left + 1),
    Math.max(bestRect.left + 1, bestRect.right - 1)
  );
  const clampedY = Math.min(
    Math.max(clientY, bestRect.top + 2),
    Math.max(bestRect.top + 2, bestRect.bottom - 2)
  );
  const pos = caretDomPositionFromPoint(doc, clampedX, clampedY);

  let charOffset = 0;

  if (pos && bestBlock.contains(pos.node)) {
    const walker = doc.createTreeWalker(bestBlock, NodeFilter.SHOW_TEXT);
    let current = walker.nextNode() as Text | null;
    let found = false;

    while (current) {
      if (isZeroWidthTextNode(current)) {
        if (current === pos.node) {
          found = true;
          break;
        }
        current = walker.nextNode() as Text | null;
        continue;
      }
      if (current === pos.node) {
        charOffset += visibleTextLength(
          current.data.slice(0, Math.min(pos.offset, current.data.length))
        );
        found = true;
        break;
      }
      charOffset += visibleTextLength(current.data);
      current = walker.nextNode() as Text | null;
    }

    if (!found && pos.node instanceof globalThis.Element) {
      const before = doc.createRange();

      before.selectNodeContents(bestBlock);
      before.setEnd(pos.node, pos.offset);
      charOffset = visibleTextLength(before.toString());
    }
  } else if (clientX >= bestRect.right - 2) {
    charOffset = plainText.length;
  }

  return blockPoint(modelBlock, blockIndex, charOffset);
}

type PageSlot = 'left' | 'right' | 'single';
type RenderFace = (
  pageIndex: number | null,
  slot: PageSlot,
  interactive?: boolean
) => React.ReactNode;

function MirrorSelectionHighlight({
  editorFocused,
  hostRef,
  measureRef,
  pageIndex,
  scale,
  slice,
  version,
}: {
  editorFocused: boolean;
  hostRef: React.RefObject<HTMLDivElement | null>;
  measureRef: React.RefObject<(() => void) | null>;
  pageIndex: number;
  scale: number;
  slice: BookPageSlice | undefined;
  version: number;
}) {
  const editor = useEditor();
  const selection = useEditorSelector((current) => current.read.selection());
  const [rects, setRects] = React.useState<
    ReadonlyArray<{ height: number; left: number; top: number; width: number }>
  >([]);

  const computeRects = React.useEffectEvent(() => {
    const host = hostRef.current;

    if (
      !host ||
      !editorFocused ||
      !selection ||
      PointApi.compare(selection.anchor, selection.focus) === 0
    ) {
      setRects((prev) => (prev.length === 0 ? prev : []));
      return;
    }

    const forward = PointApi.compare(selection.anchor, selection.focus) <= 0;
    const startPt = forward ? selection.anchor : selection.focus;
    const endPt = forward ? selection.focus : selection.anchor;
    const startBlock = startPt.path[0] ?? 0;
    const endBlock = endPt.path[0] ?? 0;
    const children = valueChildren(editor.read.value());
    const hostRect = host.getBoundingClientRect();
    const invScale = scale > 0 ? 1 / scale : 1;
    const next: Array<{
      height: number;
      left: number;
      top: number;
      width: number;
    }> = [];

    for (const child of Array.from(host.children)) {
      if (
        !(child instanceof HTMLElement) ||
        child.dataset.editorNode !== 'element'
      ) {
        continue;
      }
      const nodeKey = child.dataset.editorNodeKey;
      const path = nodeKey
        ? editor.read.nodes.path(
            nodeKey as Parameters<PlateEditor['read']['nodes']['path']>[0]
          )
        : null;
      const idx = path?.[0];

      if (typeof idx !== 'number' || idx < startBlock || idx > endBlock) {
        continue;
      }
      const modelBlock = children[idx];

      if (!modelBlock || !ElementApi.isElement(modelBlock)) continue;
      const plainLen = NodeApi.string(modelBlock).length;
      const fromChar =
        idx === startBlock ? blockCharOffset(modelBlock, startPt) : 0;
      const toChar =
        idx === endBlock ? blockCharOffset(modelBlock, endPt) : plainLen;

      if (toChar <= fromChar) continue;
      const domRange = createBlockDomRange(child, fromChar, toChar);

      if (!domRange) continue;
      for (const rect of Array.from(domRange.getClientRects())) {
        if (rect.width < 0.5 || rect.height < 0.5) continue;
        next.push({
          height: rect.height * invScale,
          left: (rect.left - hostRect.left) * invScale,
          top: (rect.top - hostRect.top) * invScale,
          width: rect.width * invScale,
        });
      }
    }

    setRects(next);
  });

  React.useLayoutEffect(() => {
    measureRef.current = computeRects;
    computeRects();

    return () => {
      if (measureRef.current === computeRects) measureRef.current = null;
    };
  }, [editorFocused, measureRef, pageIndex, scale, selection, slice, version]);

  if (rects.length === 0) return null;

  return (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-0 z-[1]"
      data-slot="book-mirror-selection"
    >
      {rects.map((rect, index) => (
        <span
          className="absolute rounded-[1px] bg-(--book-accent)/22"
          key={index}
          style={{
            height: rect.height,
            left: rect.left,
            top: rect.top,
            width: rect.width,
          }}
        />
      ))}
    </div>
  );
}

function PageMirror({
  compact = false,
  editorFocused = false,
  interactive = false,
  margins = BOOK_PAGE_GEOMETRY.margins,
  pageIndex,
  pages,
  scale = 1,
  slices,
  version,
}: {
  compact?: boolean;
  editorFocused?: boolean;
  interactive?: boolean;
  margins?: BookPageGeometry['margins'];
  pageIndex: number;
  pages: readonly PageLayoutPage[];
  scale?: number;
  slices: readonly BookPageSlice[];
  version: number;
}) {
  const editor = useEditor();
  const ref = React.useRef<HTMLDivElement>(null);
  const measureSelectionRef = React.useRef<(() => void) | null>(null);
  const slice = slices[pageIndex];

  React.useLayoutEffect(() => {
    const host = ref.current;
    const editable = editor.api.dom.editable();

    if (!host) return;
    host.replaceChildren(
      ...(editable && slice
        ? cloneBookPage(editor, editable, pages, slices, pageIndex)
        : [])
    );
    measureSelectionRef.current?.();
  }, [editor, pageIndex, pages, slice, slices, version]);

  return (
    <>
      <div
        aria-hidden
        className={cn(
          'absolute inset-0 select-none',
          getBookTypeClass(compact),
          BOOK_DIFF_CLASS
        )}
        data-book-mirror-host={interactive ? 'true' : undefined}
        ref={ref}
        style={{
          clipPath: `inset(${margins.top}px 0 ${margins.bottom}px 0)`,
        }}
        tabIndex={-1}
      />
      {interactive && (
        <MirrorSelectionHighlight
          editorFocused={editorFocused}
          hostRef={ref}
          measureRef={measureSelectionRef}
          pageIndex={pageIndex}
          scale={scale}
          slice={slice}
          version={version}
        />
      )}
    </>
  );
}

function RunningHead({
  chapterTitle,
  hidden,
  pageIndex,
}: {
  chapterTitle: string;
  hidden: boolean;
  pageIndex: number;
}) {
  const verso = pageIndex % 2 === 1;

  return (
    <div
      className={cn(
        'pointer-events-none absolute inset-x-0 top-0 flex h-(--book-band-h,44px) items-start bg-(--book-paper) px-(--book-pad-x,36px) pt-(--book-head-pt,20px) text-[9.5px] tracking-[0.28em] text-(--book-muted) uppercase [font-family:var(--book-serif)]',
        verso ? 'justify-start' : 'justify-end'
      )}
    >
      {hidden ? null : verso ? 'Jane Austen' : chapterTitle}
    </div>
  );
}

function SpineShade({ pageIndex }: { pageIndex: number }) {
  return (
    <div
      className={cn(
        'pointer-events-none absolute inset-y-0 w-14',
        pageIndex % 2 === 1
          ? 'right-0 bg-linear-to-l from-black/[0.07] to-transparent'
          : 'left-0 bg-linear-to-r from-black/[0.06] to-transparent'
      )}
    />
  );
}

function Bookplate({
  asset,
  loading,
  onDarcy,
  onRewrite,
  pending = false,
}: {
  asset: BookDocumentAsset;
  loading: boolean;
  onDarcy?: () => void;
  onRewrite?: () => void;
  pending?: boolean;
}) {
  const rewriteClass =
    'rounded-full bg-(--book-ink) px-4 text-(--book-paper) hover:bg-(--book-ink)/90 has-[>svg]:px-4';
  const darcyClass =
    'rounded-full text-(--book-muted) hover:bg-(--book-ink)/8 hover:text-(--book-ink) dark:hover:bg-(--book-ink)/8';

  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center bg-(--book-paper) px-12 text-center [font-family:var(--book-serif)] text-(--book-ink)">
      <SpineShade pageIndex={1} />
      <p className="text-[10px] tracking-[0.36em] text-(--book-muted) uppercase">
        Jane Austen · 1813
      </p>
      <h1 className="mt-5 text-[38px] leading-[1.1] font-normal tracking-tight italic">
        {asset.title}
      </h1>
      <div className="my-6 flex items-center gap-2 text-(--book-accent)">
        <span className="h-px w-10 bg-current opacity-60" />
        <span className="size-1 rotate-45 bg-current" />
        <span className="h-px w-10 bg-current opacity-60" />
      </div>
      <p className="text-[13px] text-(--book-muted) tabular-nums">
        {loading
          ? 'Opening the full edition…'
          : `${asset.chapters.length} Chapters · ${asset.totalWords.toLocaleString('en-US')} Words`}
      </p>
      <p className="mt-2 text-[9.5px] tracking-[0.26em] text-(--book-muted) uppercase">
        Public Domain · Live Plate Document
      </p>
      <div
        aria-hidden={!(onRewrite && onDarcy) || undefined}
        className="mt-10 flex flex-col items-center gap-2 font-sans"
      >
        {onRewrite && onDarcy ? (
          <>
            {pending ? (
              <span className="inline-flex h-8 items-center justify-center gap-1.5 rounded-full border border-(--book-edge) px-4 text-xs font-medium text-(--book-muted)">
                Review rewrite on Page 1 →
              </span>
            ) : (
              <Button
                className={rewriteClass}
                size="sm"
                onClick={onRewrite}
                onMouseDown={(event) => event.preventDefault()}
              >
                <PlateAiIcon /> Rewrite Page 1 & watch reflow
              </Button>
            )}
            <Button
              className={darcyClass}
              disabled={loading}
              size="sm"
              variant="ghost"
              onClick={onDarcy}
            >
              Jump to Darcy’s Letter (Ch. XXXV)
            </Button>
          </>
        ) : (
          <>
            {pending ? (
              <span className="inline-flex h-8 items-center justify-center gap-1.5 rounded-full border border-(--book-edge) px-4 text-xs font-medium text-(--book-muted)">
                Review rewrite on Page 1 →
              </span>
            ) : (
              <span
                className={cn(buttonVariants({ size: 'sm' }), rewriteClass)}
              >
                <PlateAiIcon /> Rewrite Page 1 & watch reflow
              </span>
            )}
            <span
              className={cn(
                buttonVariants({ size: 'sm', variant: 'ghost' }),
                darcyClass
              )}
            >
              Jump to Darcy’s Letter (Ch. XXXV)
            </span>
          </>
        )}
      </div>
    </div>
  );
}

type TurnSpec = BookTurnSpec;

function useSettleAnimation(
  initial: number,
  onSettle: (committed: boolean) => void,
  onFrame: (progress: number) => void
) {
  const progressRef = React.useRef(initial);
  const frameRef = React.useRef(0);
  const settleRef = React.useRef(onSettle);
  const frameCbRef = React.useRef(onFrame);

  React.useLayoutEffect(() => {
    settleRef.current = onSettle;
    frameCbRef.current = onFrame;
  });

  const cancel = () => {
    cancelAnimationFrame(frameRef.current);
  };
  const set = (value: number) => {
    progressRef.current = value;
    frameCbRef.current(value);
  };
  const animateTo = (target: 0 | 1) => {
    cancelAnimationFrame(frameRef.current);
    const from = progressRef.current;
    const start = performance.now();
    const duration = Math.max(140, TURN_MS * Math.abs(target - from));
    const tick = (now: number) => {
      const k = Math.min(1, (now - start) / duration);

      set(from + (target - from) * (1 - (1 - k) ** 3));
      if (k < 1) frameRef.current = requestAnimationFrame(tick);
      else settleRef.current(target === 1);
    };

    frameRef.current = requestAnimationFrame(tick);
  };

  React.useEffect(() => () => cancelAnimationFrame(frameRef.current), []);

  return { animateTo, cancel, progressRef, set };
}

/** Tracks one pointer drag and releases into a commit-or-snap-back animation. */
function trackDrag(
  pointerId: number,
  toProgress: (clientX: number) => number,
  onProgress: (value: number) => void,
  onRelease: (commit: boolean) => void,
  readProgress: () => number
) {
  let lastX = Number.NaN;
  let lastTime = performance.now();
  let velocity = 0;
  let moved = false;
  const startProgress = readProgress();

  const move = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return;
    const now = performance.now();
    const value = toProgress(event.clientX);

    if (!Number.isNaN(lastX)) {
      velocity =
        (toProgress(event.clientX) - toProgress(lastX)) *
        (PAGE_W / Math.max(1, now - lastTime));
    }
    if (Math.abs(value - startProgress) > 0.01) moved = true;
    lastX = event.clientX;
    lastTime = now;
    onProgress(value);
  };
  const up = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return;
    cleanup();
    const value = readProgress();
    const forward = startProgress < 0.5;
    const freshVelocity = performance.now() - lastTime <= 120 ? velocity : 0;

    if (!moved) {
      onRelease(forward);
    } else if (forward) {
      onRelease(
        value > BOOK_DRAG_COMMIT_THRESHOLD ||
          freshVelocity > BOOK_DRAG_VELOCITY_THRESHOLD
      );
    } else {
      onRelease(
        value > 1 - BOOK_DRAG_COMMIT_THRESHOLD &&
          freshVelocity > -BOOK_DRAG_VELOCITY_THRESHOLD
      );
    }
  };
  const onCancel = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return;
    cleanup();
    onRelease(startProgress >= 0.5);
  };
  const cleanup = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', onCancel);
  };

  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', onCancel);

  return cleanup;
}

function TurnLayer({
  onSettle,
  pageCount,
  pageHeight = PAGE_H,
  pageWidth = PAGE_W,
  renderFace,
  scale,
  spread,
  turn,
}: {
  onSettle: (committed: boolean) => void;
  pageCount: number;
  pageHeight?: number;
  pageWidth?: number;
  renderFace: RenderFace;
  scale: number;
  spread: boolean;
  turn: TurnSpec;
}) {
  const castShadowRef = React.useRef<HTMLDivElement>(null);
  const leafRef = React.useRef<HTMLDivElement>(null);
  const frontShadeRef = React.useRef<HTMLDivElement>(null);
  const glintRef = React.useRef<HTMLDivElement>(null);
  const backHighlightRef = React.useRef<HTMLDivElement>(null);

  const next = turn.direction === 'next';
  const leafLeft = spread && next ? pageWidth : 0;
  const poseDirection = spread ? turn.direction : 'next';

  const applyPose = (value: number) => {
    const pose = sampleBookLeafTurn3D(
      spread || next ? value : 1 - value,
      poseDirection
    );
    const { origin } = pose;
    const shadowWidth = (pageWidth * pose.castShadowWidthPct) / 100;

    if (castShadowRef.current) {
      castShadowRef.current.style.background = `linear-gradient(${origin === 'left' ? 'to right' : 'to left'}, rgb(0 0 0 / ${pose.castShadowOpacity}), transparent)`;
      castShadowRef.current.style.left = `${origin === 'left' ? leafLeft : pageWidth - shadowWidth}px`;
      castShadowRef.current.style.width = `${shadowWidth}px`;
    }
    if (leafRef.current) {
      leafRef.current.style.transform = `translateZ(${pose.liftZPx}px) rotateY(${pose.rotateYDeg}deg)`;
    }
    if (frontShadeRef.current) {
      frontShadeRef.current.style.background = `linear-gradient(${origin === 'left' ? 'to left' : 'to right'}, rgb(0 0 0 / ${pose.frontShade}), rgb(0 0 0 / ${pose.frontShade * 0.25}))`;
    }
    if (glintRef.current) {
      glintRef.current.style.opacity = String(pose.edgeGlintOpacity);
    }
    if (backHighlightRef.current) {
      backHighlightRef.current.style.background = `linear-gradient(${origin === 'left' ? 'to left' : 'to right'}, rgb(255 255 255 / ${pose.backHighlight}), transparent 65%)`;
    }
  };

  const { animateTo, progressRef, set } = useSettleAnimation(
    0,
    onSettle,
    applyPose
  );
  const start = React.useEffectEvent(() => {
    applyPose(0);
    if (!turn.drag) {
      animateTo(1);

      return undefined;
    }

    const { pointerId, startX } = turn.drag;
    const span = pageWidth * scale * (spread ? 1.6 : 1.1);
    const sign = turn.direction === 'next' ? -1 : 1;

    return trackDrag(
      pointerId,
      (clientX) => clamp01(((clientX - startX) * sign) / span),
      set,
      (commit) => animateTo(commit ? 1 : 0),
      () => progressRef.current
    );
  });

  React.useEffect(() => start(), []);

  const from = resolveBookSpread(turn.from, pageCount);
  const to = resolveBookSpread(turn.to, pageCount);
  const initialPose = sampleBookLeafTurn3D(
    spread || next ? 0 : 1,
    poseDirection
  );
  const { origin } = initialPose;
  const initialShadowWidth = (pageWidth * initialPose.castShadowWidthPct) / 100;

  let underlay: React.ReactNode;
  let front: React.ReactNode;
  let back: React.ReactNode;

  if (spread) {
    underlay = (
      <>
        <div className="absolute inset-y-0 left-0 w-1/2">
          {renderFace(next ? from.leftPageIndex : to.leftPageIndex, 'left')}
        </div>
        <div className="absolute inset-y-0 right-0 w-1/2">
          {renderFace(next ? to.rightPageIndex : from.rightPageIndex, 'right')}
        </div>
      </>
    );
    front = renderFace(
      next ? from.rightPageIndex : from.leftPageIndex,
      next ? 'right' : 'left'
    );
    back = renderFace(
      next ? to.leftPageIndex : to.rightPageIndex,
      next ? 'left' : 'right'
    );
  } else {
    underlay = renderFace(next ? turn.to : turn.from, 'single');
    front = renderFace(next ? turn.from : turn.to, 'single');
    back = (
      <div className="absolute inset-0 bg-(--book-paper)">
        <div className="absolute inset-0 -scale-x-100 opacity-[0.06]">
          {front}
        </div>
      </div>
    );
  }

  return (
    <div
      className="pointer-events-none absolute inset-0 z-30 print:hidden"
      data-slot="book-turn"
      style={{ perspective: `${BOOK_3D_PERSPECTIVE_PX}px` }}
    >
      {underlay}
      <div
        className="absolute inset-y-0"
        ref={castShadowRef}
        style={{
          background: `linear-gradient(${origin === 'left' ? 'to right' : 'to left'}, rgb(0 0 0 / ${initialPose.castShadowOpacity}), transparent)`,
          left: origin === 'left' ? leafLeft : pageWidth - initialShadowWidth,
          width: initialShadowWidth,
        }}
      />
      <div
        className="absolute top-0 transform-3d"
        ref={leafRef}
        style={{
          height: pageHeight,
          left: leafLeft,
          transform: `translateZ(${initialPose.liftZPx}px) rotateY(${initialPose.rotateYDeg}deg)`,
          transformOrigin: origin === 'left' ? '0 50%' : '100% 50%',
          width: pageWidth,
        }}
      >
        <div className="absolute inset-0 overflow-hidden backface-hidden">
          {front}
          <div
            className="absolute inset-0"
            ref={frontShadeRef}
            style={{
              background: `linear-gradient(${origin === 'left' ? 'to left' : 'to right'}, rgb(0 0 0 / ${initialPose.frontShade}), rgb(0 0 0 / ${initialPose.frontShade * 0.25}))`,
            }}
          />
          <div
            className={cn(
              'absolute inset-y-0 w-px bg-white',
              origin === 'left' ? 'right-0' : 'left-0'
            )}
            ref={glintRef}
            style={{ opacity: initialPose.edgeGlintOpacity }}
          />
        </div>
        <div className="absolute inset-0 [transform:rotateY(180deg)] overflow-hidden backface-hidden">
          {back}
          <div
            className="absolute inset-0"
            ref={backHighlightRef}
            style={{
              background: `linear-gradient(${origin === 'left' ? 'to left' : 'to right'}, rgb(255 255 255 / ${initialPose.backHighlight}), transparent 65%)`,
            }}
          />
        </div>
      </div>
    </div>
  );
}

type CoverMode = BookCoverPhase;

function CoverLayer({
  asset,
  bookRef,
  drag = null,
  mode,
  onOpenStart,
  onSettle,
  pageWidth = PAGE_W,
  scale,
  spread,
}: {
  asset: BookDocumentAsset;
  bookRef: React.RefObject<HTMLDivElement | null>;
  drag?: TurnSpec['drag'];
  mode: CoverMode;
  onOpenStart?: () => void;
  onSettle: (open: boolean) => void;
  pageWidth?: number;
  scale: number;
  spread: boolean;
}) {
  const initialProgress = mode === 'closing' ? 1 : 0;
  const castShadowRef = React.useRef<HTMLDivElement>(null);
  const coverBtnRef = React.useRef<HTMLButtonElement>(null);
  const sheenRef = React.useRef<HTMLSpanElement>(null);
  const tiltRef = React.useRef({ x: 0, y: 0 });
  const draggingRef = React.useRef(Boolean(drag));
  const dragCleanup = React.useRef<(() => void) | null>(null);

  const applyCoverPose = (value: number) => {
    const pose = sampleBookCover3D(value);
    const resting = mode === 'closed' && value === 0 && !draggingRef.current;
    const tilt = resting ? tiltRef.current : { x: 0, y: 0 };

    if (bookRef.current) {
      bookRef.current.style.transform = formatBookTransform(
        scale,
        spread ? `${(-pageWidth / 2) * (1 - value)}px` : '0px'
      );
    }
    if (castShadowRef.current) {
      castShadowRef.current.style.opacity = String(pose.castShadowOpacity);
      castShadowRef.current.style.transform = `scaleX(${pose.castShadowReachPct / 100})`;
    }
    if (coverBtnRef.current) {
      coverBtnRef.current.style.transform = `rotateY(${pose.rotateYDeg + tilt.y}deg) rotateX(${tilt.x}deg)`;
    }
    if (sheenRef.current) {
      sheenRef.current.style.opacity = String(pose.sheenOpacity);
      sheenRef.current.style.transform = `translateX(${pose.sheenXPercent * 1.5}%)`;
    }
  };

  const { animateTo, cancel, progressRef, set } = useSettleAnimation(
    initialProgress,
    onSettle,
    applyCoverPose
  );
  const start = React.useEffectEvent(() => {
    applyCoverPose(initialProgress);
    if (mode === 'opening') animateTo(1);
    if (mode === 'closing') {
      if (drag) {
        const { pointerId, startX } = drag;

        draggingRef.current = true;
        dragCleanup.current = trackDrag(
          pointerId,
          (clientX) =>
            clamp01(1 - (clientX - startX) / (pageWidth * scale * 1.3)),
          set,
          (keepOpen) => {
            draggingRef.current = false;
            animateTo(keepOpen ? 1 : 0);
          },
          () => progressRef.current
        );
      } else {
        animateTo(0);
      }
    }

    return () => dragCleanup.current?.();
  });

  React.useEffect(() => start(), []);

  const initialPose = sampleBookCover3D(initialProgress);

  return (
    <div
      className="pointer-events-auto absolute inset-y-0 z-40 print:hidden"
      data-slot="book-cover"
      style={{
        left: spread ? pageWidth : 0,
        perspective: `${BOOK_3D_PERSPECTIVE_PX}px`,
        width: pageWidth,
      }}
    >
      <div
        className="pointer-events-none absolute inset-0 origin-left bg-linear-to-r from-black to-transparent"
        ref={castShadowRef}
        style={{
          opacity: initialPose.castShadowOpacity,
          transform: `scaleX(${initialPose.castShadowReachPct / 100})`,
        }}
      />
      <button
        aria-label="Open the book"
        className="absolute -inset-y-1.5 -right-1.5 left-0 cursor-grab touch-none outline-none transform-3d focus-visible:ring-2 focus-visible:ring-[#c9a85c] active:cursor-grabbing"
        ref={coverBtnRef}
        style={{
          transform: `rotateY(${initialPose.rotateYDeg}deg) rotateX(0deg)`,
          transformOrigin: '0 50%',
        }}
        type="button"
        onKeyDown={(event) => {
          if (
            event.key === 'Enter' ||
            event.key === ' ' ||
            event.key === 'ArrowRight' ||
            event.key === 'PageDown' ||
            event.key === 'j'
          ) {
            event.preventDefault();
            onOpenStart?.();
            animateTo(1);
          }
        }}
        onPointerDown={(event) => {
          if (mode !== 'closed' || event.button !== 0) return;
          event.preventDefault();
          dragCleanup.current?.();
          cancel();
          draggingRef.current = true;
          tiltRef.current = { x: 0, y: 0 };
          onOpenStart?.();
          const startX = event.clientX;

          dragCleanup.current = trackDrag(
            event.pointerId,
            (clientX) =>
              clamp01((startX - clientX) / (pageWidth * scale * 1.3)),
            set,
            (commit) => {
              draggingRef.current = false;
              animateTo(commit ? 1 : 0);
            },
            () => progressRef.current
          );
        }}
        onPointerLeave={() => {
          if (draggingRef.current) return;
          tiltRef.current = { x: 0, y: 0 };
          applyCoverPose(progressRef.current);
        }}
        onPointerMove={(event) => {
          if (
            mode !== 'closed' ||
            draggingRef.current ||
            progressRef.current !== 0
          ) {
            return;
          }
          const rect = event.currentTarget.getBoundingClientRect();

          tiltRef.current = {
            x: ((event.clientY - rect.top) / rect.height - 0.5) * -5,
            y: ((event.clientX - rect.left) / rect.width - 0.5) * 6,
          };
          applyCoverPose(0);
        }}
      >
        <span className="absolute inset-0 flex flex-col items-center justify-center overflow-hidden rounded-e-[5px] bg-[#1c2e2a] bg-[repeating-linear-gradient(0deg,rgb(255_255_255/0.025)_0_1px,transparent_1px_3px),repeating-linear-gradient(90deg,rgb(0_0_0/0.08)_0_1px,transparent_1px_3px)] [font-family:var(--book-serif)] text-[#d8bd7a] shadow-[inset_6px_0_10px_rgb(0_0_0/0.35),0_18px_40px_rgb(0_0_0/0.35)] backface-hidden">
          <span className="absolute inset-5 rounded-[3px] border border-[#c9a85c]/60" />
          <span className="absolute inset-7 rounded-[2px] border border-[#c9a85c]/30" />
          <span className="text-xs tracking-[0.5em] uppercase opacity-80">
            A Novel
          </span>
          <span className="mt-6 text-center text-[34px] leading-[1.15] tracking-[0.12em] uppercase [text-shadow:0_1px_0_rgb(0_0_0/0.55),0_-1px_0_rgb(255_255_255/0.08)]">
            Pride
            <br />
            <span className="text-[16px] tracking-[0.4em]">and</span>
            <br />
            Prejudice
          </span>
          <span className="my-7 h-px w-16 bg-[#c9a85c]/70" />
          <span className="text-[12px] tracking-[0.42em] uppercase [text-shadow:0_1px_0_rgb(0_0_0/0.55)]">
            Jane Austen
          </span>
          <span
            className="pointer-events-none absolute inset-y-0 left-0 w-2/3 bg-linear-to-r from-transparent via-white to-transparent mix-blend-soft-light"
            ref={sheenRef}
            style={{
              opacity: initialPose.sheenOpacity,
              transform: `translateX(${initialPose.sheenXPercent * 1.5}%)`,
            }}
          />
          <span className="absolute inset-y-0 left-0 w-3 bg-linear-to-r from-black/40 to-transparent" />
        </span>
        <span className="absolute inset-0 [transform:rotateY(180deg)] overflow-hidden rounded-s-[5px] shadow-[0_18px_40px_rgb(0_0_0/0.24),0_2px_6px_rgb(0_0_0/0.1)] backface-hidden">
          {spread ? (
            <Bookplate asset={asset} loading={false} />
          ) : (
            <span className="absolute inset-0 bg-(--book-paper)" />
          )}
        </span>
      </button>
    </div>
  );
}

function PageStack({
  activePage,
  disabled = false,
  layers,
  onScrub,
  pageCount,
  side,
  width,
}: {
  activePage: number;
  disabled?: boolean;
  layers: number;
  onScrub: (delta: number) => void;
  pageCount: number;
  side: 'left' | 'right';
  width: number;
}) {
  const [delta, setDelta] = React.useState<number | null>(null);
  const minDelta = -activePage;
  const maxDelta = Math.max(0, pageCount - 1 - activePage);
  const clampDelta = (raw: number) =>
    Math.min(maxDelta, Math.max(minDelta, raw));

  return (
    <div
      aria-hidden
      className={cn(
        'absolute top-1 bottom-1 touch-none shadow-[0_6px_14px_rgb(0_0_0/0.14)] print:hidden',
        disabled
          ? 'pointer-events-none'
          : 'pointer-events-auto cursor-ns-resize',
        side === 'left' ? 'rounded-s-[3px]' : 'rounded-e-[3px]'
      )}
      data-book-stack={side}
      style={{
        background: `repeating-linear-gradient(90deg, var(--book-paper) 0 ${Math.max(1.2, width / layers - 0.6)}px, var(--book-edge) ${Math.max(1.2, width / layers - 0.6)}px ${width / layers}px)`,
        [side === 'left' ? 'right' : 'left']: '100%',
        width,
      }}
      onPointerDown={(event) => {
        if (disabled || event.button !== 0) return;
        event.preventDefault();
        const { pointerId } = event;
        const target = event.currentTarget;

        target.setPointerCapture(pointerId);
        const startY = event.clientY;

        setDelta(0);
        const move = (moveEvent: PointerEvent) => {
          if (moveEvent.pointerId !== pointerId) return;
          setDelta(clampDelta(Math.round((moveEvent.clientY - startY) / 3)));
        };
        const cleanup = () => {
          target.removeEventListener('pointermove', move);
          target.removeEventListener('pointerup', up);
          target.removeEventListener('pointercancel', cancel);
          target.removeEventListener('lostpointercapture', cancel);
          setDelta(null);
        };
        const cancel = (cancelEvent: PointerEvent) => {
          if (cancelEvent.pointerId !== pointerId) return;
          cleanup();
        };
        const up = (upEvent: PointerEvent) => {
          if (upEvent.pointerId !== pointerId) return;
          const amount = clampDelta(Math.round((upEvent.clientY - startY) / 3));

          cleanup();
          if (amount !== 0) onScrub(amount);
        };

        target.addEventListener('pointermove', move);
        target.addEventListener('pointerup', up);
        target.addEventListener('pointercancel', cancel);
        target.addEventListener('lostpointercapture', cancel);
      }}
    >
      {delta !== null && delta !== 0 && (
        <span className="absolute top-1/2 left-1/2 -translate-1/2 rounded-full bg-foreground px-2 py-0.5 font-sans text-[11px] whitespace-nowrap text-background tabular-nums">
          {`${delta > 0 ? '+' : ''}${delta} pp.`}
        </span>
      )}
    </div>
  );
}

function ForeEdgeScrubber({
  activePage,
  chapters,
  chapterPageIndices,
  dark = false,
  describePage,
  onCommit,
  onStep,
  pageCount,
}: {
  activePage: number;
  chapterPageIndices: readonly number[];
  chapters: readonly BookChapterMeta[];
  dark?: boolean;
  describePage: (pageIndex: number) => { text: string; title: string };
  onCommit: (pageIndex: number) => void;
  onStep: (direction: BookFlipDirection) => void;
  pageCount: number;
}) {
  const [scrub, setScrub] = React.useState<{
    page: number;
    percent: number;
  } | null>(null);
  const ticks = buildScrubberChapterTicks(
    chapters,
    chapterPageIndices,
    pageCount
  );
  const thumb = pageCount > 1 ? (activePage / (pageCount - 1)) * 100 : 0;
  const preview = scrub ? describePage(scrub.page) : null;

  const read = (event: React.PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const inset = Math.min(8, rect.width * 0.02);
    const span = Math.max(1, rect.width - inset * 2);
    const ratio = clamp01((event.clientX - (rect.left + inset)) / span);

    return {
      page: resolveScrubberPageIndex(ratio, pageCount),
      percent: ratio * 100,
    };
  };

  return (
    <div className="relative mx-auto w-full max-w-[920px] px-4 pt-1 pb-3 print:hidden">
      <div
        aria-label="Scrub through the book"
        aria-valuemax={pageCount}
        aria-valuemin={1}
        aria-valuenow={activePage + 1}
        className={cn(
          'group relative h-7 cursor-ew-resize touch-none rounded-[3px] bg-(--book-paper) bg-[repeating-linear-gradient(90deg,var(--book-edge)_0_1px,transparent_1px_3px)] focus-visible:ring-2 focus-visible:ring-(--book-accent) focus-visible:outline-none sm:h-6',
          dark
            ? 'shadow-[inset_0_1px_2px_rgb(0_0_0/0.45),0_1px_0_rgb(255_255_255/0.06)]'
            : 'shadow-[inset_0_1px_2px_rgb(0_0_0/0.12),0_1px_0_rgb(255_255_255/0.5)]'
        )}
        role="slider"
        tabIndex={0}
        onKeyDown={(event) => {
          if (event.key === 'ArrowRight') {
            event.preventDefault();
            onStep('next');
          } else if (event.key === 'ArrowLeft') {
            event.preventDefault();
            onStep('prev');
          } else if (event.key === 'Home') {
            event.preventDefault();
            onCommit(0);
          } else if (event.key === 'End') {
            event.preventDefault();
            onCommit(pageCount - 1);
          }
        }}
        onLostPointerCapture={() => setScrub(null)}
        onMouseDown={(event) => event.preventDefault()}
        onPointerCancel={() => setScrub(null)}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          setScrub(read(event));
        }}
        onPointerMove={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            setScrub(read(event));
          }
        }}
        onPointerUp={(event) => {
          if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
          const next = read(event);

          setScrub(null);
          onCommit(next.page);
        }}
      >
        <div
          className={cn(
            'absolute inset-y-0 left-0 rounded-s-[3px] bg-linear-to-r',
            dark
              ? 'from-white/[0.05] to-white/[0.12]'
              : 'from-black/[0.04] to-black/[0.09]'
          )}
          style={{ width: `${thumb}%` }}
        />
        {ticks.map((tick) => (
          <span
            className="absolute top-0 h-2 w-px bg-(--book-accent)/70"
            key={tick.chapterNumber}
            style={{ left: `${tick.percent}%` }}
          />
        ))}
        <span
          className="pointer-events-none absolute -top-1.5 -bottom-1.5 flex w-6 -translate-x-1/2 items-center justify-center transition-[left] duration-150"
          style={{ left: `${scrub ? scrub.percent : thumb}%` }}
        >
          <span className="h-full w-1 rounded-full bg-(--book-accent) shadow-[0_0_0_2px_var(--book-paper)]" />
        </span>
      </div>
      {scrub && preview && (
        <div
          className={cn(
            'pointer-events-none absolute bottom-full mb-2 w-64 -translate-x-1/2 rounded-lg border bg-popover px-3 py-2 text-popover-foreground shadow-lg',
            dark && 'dark'
          )}
          style={{
            left: `clamp(8rem, ${scrub.percent}%, calc(100% - 8rem))`,
          }}
        >
          <p className="text-xs font-medium text-muted-foreground tabular-nums">
            {`${preview.title} · Page ${scrub.page + 1} of ${pageCount}`}
          </p>
          <p className="mt-1 line-clamp-2 font-serif text-[12.5px] leading-snug">
            {preview.text}
          </p>
        </div>
      )}
    </div>
  );
}

type FindMatch = {
  blockIndex: number;
  endOffset: number;
  offset: number;
  snippet: [string, string, string];
};

function findBookMatches(
  editor: PlateEditor,
  value: ReturnType<PlateEditor['read']['value']>,
  query: string,
  limit = 60
): { matches: FindMatch[]; needleLength: number; total: number } {
  const needle = query.trim().toLowerCase();

  if (needle.length < 2) return { matches: [], needleLength: 0, total: 0 };

  const authoredRead = editor.plugin(AuthoredPlugin).read;
  const matches: FindMatch[] = [];
  let total = 0;

  valueChildren(value).forEach((node, blockIndex) => {
    if (!ElementApi.isElement(node)) return;

    let visibleText = '';
    const offsetMap: number[] = [];
    let fullOffset = 0;

    for (const [leaf] of NodeApi.texts(node)) {
      const isDeleted = authoredRead
        .reviewOf(leaf)
        .marks.some((mark) => mark.kind === 'delete');

      if (!isDeleted) {
        for (let i = 0; i < leaf.text.length; i += 1) {
          offsetMap.push(fullOffset + i);
        }
        visibleText += leaf.text;
      }
      fullOffset += leaf.text.length;
    }

    const lower = visibleText.toLowerCase();
    let visOffset = lower.indexOf(needle);

    while (visOffset >= 0) {
      total += 1;
      if (matches.length < limit) {
        const startOffset = offsetMap[visOffset] ?? visOffset;
        const lastCharOffset =
          offsetMap[visOffset + needle.length - 1] ??
          startOffset + needle.length - 1;

        matches.push({
          blockIndex,
          endOffset: lastCharOffset + 1,
          offset: startOffset,
          snippet: [
            visibleText.slice(Math.max(0, visOffset - 48), visOffset),
            visibleText.slice(visOffset, visOffset + needle.length),
            visibleText.slice(
              visOffset + needle.length,
              visOffset + needle.length + 64
            ),
          ],
        });
      }
      visOffset = lower.indexOf(needle, visOffset + needle.length);
    }
  });

  return { matches, needleLength: needle.length, total };
}

function FindResults({
  onPick,
  query,
  slices,
}: {
  onPick: (match: FindMatch) => void;
  query: string;
  slices: readonly BookPageSlice[];
}) {
  const selector = React.useCallback(
    (current: PlateEditor) =>
      findBookMatches(current, current.read.value(), query),
    [query]
  );
  const { matches, needleLength, total } = useEditorSelector(selector, {
    dependsOn: 'document',
  });

  if (needleLength < 2) {
    return (
      <p className="px-3 py-6 text-center text-xs text-muted-foreground">
        Search all 61 chapters of the live document.
      </p>
    );
  }

  return (
    <div>
      <p className="border-b px-3 py-1.5 text-xs text-muted-foreground tabular-nums">
        {total === 0
          ? 'No matches'
          : `${total.toLocaleString('en-US')} matches${total > matches.length ? ` · first ${matches.length}` : ''}`}
      </p>
      <div className="max-h-80 overflow-y-auto p-1">
        {matches.map((match) => {
          const page = findPageIndexForBlock(slices, match.blockIndex);
          const title = slices[page]?.chapterTitle ?? 'Chapter I';

          return (
            <button
              className="block w-full rounded-md px-2 py-1.5 text-left hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
              key={`${match.blockIndex}:${match.offset}`}
              type="button"
              onClick={() => onPick(match)}
            >
              <span className="block text-xs text-muted-foreground tabular-nums">
                {`${title} · p. ${page + 1}`}
              </span>
              <span className="line-clamp-2 font-serif text-[12.5px] leading-snug">
                {match.snippet[0]}
                <mark className="rounded-xs bg-amber-200/80 px-px text-foreground dark:bg-amber-400/40">
                  {match.snippet[1]}
                </mark>
                {match.snippet[2]}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

const iconButton =
  'size-11 text-muted-foreground hover:text-foreground data-[state=open]:bg-accent data-[state=open]:text-foreground sm:size-8';
const iconButtonCompact =
  'size-9 text-muted-foreground hover:text-foreground data-[state=open]:bg-accent data-[state=open]:text-foreground sm:size-8';

const EMPTY_PAGES: readonly PageLayoutPage[] = [];

function readScrollMetrics(
  frame: HTMLElement,
  editable: HTMLElement | null
): Readonly<{ fitZoom: number; offset: number }> {
  if (!editable) return { fitZoom: 1, offset: 0 };
  const frameRect = frame.getBoundingClientRect();
  const editRect = editable.getBoundingClientRect();
  const rawOffset = editRect.top - frameRect.top + frame.scrollTop;
  const fitZoom =
    editable.offsetWidth > 0 && editRect.width > 0
      ? editRect.width / editable.offsetWidth
      : 1;

  return {
    fitZoom,
    offset: Number.isFinite(rawOffset) ? rawOffset : 0,
  };
}

function BookReader({
  asset,
  loadError,
  loading,
}: {
  asset: BookDocumentAsset;
  loadError: string | null;
  loading: boolean;
}) {
  const editor = useEditor();
  const layout = usePageLayout();
  const introspector = useLayoutIntrospector();
  const selectDocumentStructure = React.useCallback(
    (current: PlateEditor) => {
      const liveNodes = valueChildren(current.read.value());
      const liveCount = liveNodes.length;
      const headingIndices: number[] = [];
      const headingByTitle = new Map<string, number>();

      for (let i = 0; i < liveCount; i += 1) {
        const node = liveNodes[i];

        if (ElementApi.isElement(node) && node.type === 'heading') {
          headingIndices.push(i);
          const key = NodeApi.string(node).trim().toLowerCase();

          if (key && !headingByTitle.has(key)) headingByTitle.set(key, i);
        }
      }

      const liveChapters: readonly BookChapterMeta[] =
        headingIndices.length === asset.chapters.length
          ? asset.chapters.map((chapter, idx) => ({
              ...chapter,
              blockIndex: headingIndices[idx] ?? chapter.blockIndex,
            }))
          : asset.chapters.map((chapter) => {
              const byTitle = headingByTitle.get(chapter.title.toLowerCase());
              const fallback = Math.min(
                Math.max(0, liveCount - 1),
                chapter.blockIndex
              );

              return {
                ...chapter,
                blockIndex: byTitle ?? fallback,
              };
            });

      const blockKeys = current.read((state) => {
        const keys = new Array<string | null>(liveCount);

        for (let i = 0; i < liveCount; i += 1) {
          keys[i] = state.key([i]);
        }

        return keys;
      });

      return { blockKeys, liveChapters };
    },
    [asset.chapters]
  );
  const { blockKeys, liveChapters } = useEditorSelector(
    selectDocumentStructure,
    { dependsOn: 'document' }
  );
  const blockCount = blockKeys.length;
  const pending = useEditorSelector(
    (current) =>
      Boolean(current.plugin(AuthoredPlugin).read.change(BOOK_CHANGE_ID)),
    { dependsOn: 'document' }
  );
  const { canUndo, undo } = useEditorHistory({ editor });

  const rootRef = React.useRef<HTMLDivElement>(null);
  const stageRef = React.useRef<HTMLDivElement>(null);
  const bookRef = React.useRef<HTMLDivElement>(null);
  const livePageRef = React.useRef<HTMLDivElement>(null);
  const frameRef = React.useRef<HTMLDivElement>(null);
  const partnerRef = React.useRef<HTMLDivElement>(null);
  const offsetRef = React.useRef(0);
  const fitZoomRef = React.useRef(1);
  const expectedTopRef = React.useRef(0);
  const isMouseSelectingRef = React.useRef(false);
  const dragCleanupRef = React.useRef<(() => void) | null>(null);
  const clickStreakRef = React.useRef({
    count: 0,
    page: -1,
    time: 0,
    x: 0,
    y: 0,
  });
  const lastCaretPageRef = React.useRef(-1);
  const turnIdRef = React.useRef(0);
  const docEditTimeRef = React.useRef(0);
  const pulseTimerRef = React.useRef(0);
  const scrollRafRef = React.useRef(0);
  const pendingBlockJumpRef = React.useRef<{
    blockIndex: number;
    selectEndOffset?: number;
    selectOffset?: number;
  } | null>(null);

  const [themeId, setThemeId] = React.useState<BookPaperThemeId>('archival');
  const [preferredMode, setPreferredMode] =
    React.useState<BookViewMode>('spread');
  const [stageSize, setStageSize] = React.useState({ height: 0, width: 0 });
  const [activePageRaw, setActivePage] = React.useState(0);
  const [stage, dispatchStage] = React.useReducer(
    reduceBookStage,
    INITIAL_BOOK_STAGE
  );
  const [editorFocused, setEditorFocused] = React.useState(false);
  const [printing, setPrinting] = React.useState(false);
  const [docVersion, setDocVersion] = React.useState(0);
  const [returnTo, setReturnTo] = React.useState<number | null>(null);
  const [pulse, setPulse] = React.useState<{ from: number; to: number } | null>(
    null
  );
  const [rewriteSession, setRewriteSession] = React.useState<{
    basePages: number;
    blockIndex: number;
  } | null>(null);
  const [activeOverlay, setActiveOverlay] = React.useState<BookOverlay | null>(
    null
  );
  const [findQuery, setFindQuery] = React.useState('');
  const inlineReviewRef = React.useRef<HTMLDivElement>(null);

  const turn = stage.kind === 'turning' ? stage.turn : null;
  const cover = stage.kind === 'cover' ? stage : null;
  const coverMode = cover?.phase ?? null;
  const tocOpen = activeOverlay === 'toc';
  const findOpen = activeOverlay === 'find';
  const jumpOpen = activeOverlay === 'jump';
  const rewriteOpen = activeOverlay === 'rewrite';
  const exportOpen = activeOverlay === 'export';
  const anyOverlayOpen = activeOverlay !== null;
  const setOverlayOpen = (overlay: BookOverlay) => (open: boolean) =>
    setActiveOverlay((prev) =>
      open ? overlay : prev === overlay ? null : prev
    );

  const dark = themeId === 'night';
  const deferredQuery = React.useDeferredValue(findQuery);
  const theme = getBookPaperTheme(themeId);
  const pages = layout?.pages ?? EMPTY_PAGES;
  const pageCount = Math.max(1, layout?.pageCount ?? 1);
  const activePage = clampPageIndex(activePageRaw, pageCount);
  const mode: BookViewMode =
    preferredMode === 'spread' &&
    stageSize.width > 0 &&
    stageSize.width < SPREAD_MIN_WIDTH
      ? 'single'
      : preferredMode;
  const paged = mode !== 'scroll';
  const spread = mode === 'spread';
  const pagedRef = React.useRef(paged);

  React.useLayoutEffect(() => {
    pagedRef.current = paged;
  }, [paged]);

  const { chapterPageIndices, slices } = React.useMemo(() => {
    if (!layout || layout.pages.length === 0 || !introspector) {
      return {
        chapterPageIndices: [] as readonly number[],
        slices: [] as readonly BookPageSlice[],
      };
    }

    const liveCount = blockKeys.length;
    const blockPages = new Array<number>(liveCount);
    const blockEndPages = new Array<number>(liveCount);
    let prevPage = 0;

    for (let i = 0; i < liveCount; i += 1) {
      const key = blockKeys[i];
      const loc = key ? introspector.getPageOfBlock(key) : null;
      const startPage = loc ? loc.pageIndex : prevPage;
      const endPage = loc ? Math.max(startPage, loc.endPageIndex) : startPage;

      blockPages[i] = startPage;
      blockEndPages[i] = endPage;
      prevPage = startPage;
    }

    return computeBookPageSlices(
      blockPages,
      layout.pages.length,
      liveChapters,
      blockEndPages
    );
  }, [blockKeys, introspector, layout, liveChapters]);

  const openingPages = React.useMemo(
    () => new Set(chapterPageIndices),
    [chapterPageIndices]
  );
  const compact =
    !printing && stageSize.width > 0 && stageSize.width < COMPACT_MAX_WIDTH;
  const pageGeometry = compact ? BOOK_MOBILE_PAGE_GEOMETRY : BOOK_PAGE_GEOMETRY;
  const pageW = pageGeometry.width;
  const pageH = pageGeometry.height;
  const spreadState = resolveBookSpread(activePage, pageCount);
  const liveLeft =
    spread && spreadState.rightPageIndex === activePage ? pageW : 0;
  const partnerIndex = spread
    ? liveLeft === 0
      ? spreadState.rightPageIndex
      : spreadState.leftPageIndex
    : null;
  const stacksRaw = getBookStackThickness(activePage, pageCount);
  const stacks = compact
    ? {
        leftLayers: Math.min(stacksRaw.leftLayers, 5),
        leftWidthPx: Math.min(stacksRaw.leftWidthPx, 10),
        rightLayers: Math.min(stacksRaw.rightLayers, 5),
        rightWidthPx: Math.min(stacksRaw.rightWidthPx, 10),
      }
    : stacksRaw;
  const pagesWidth = spread ? pageW * 2 : pageW;
  const scale =
    stageSize.width > 0 && stageSize.height > 0
      ? Math.max(
          0.3,
          Math.min(
            1,
            compact
              ? (stageSize.width - 24) / (pagesWidth + 14)
              : (stageSize.width - 40) / (pagesWidth + 44),
            compact
              ? (stageSize.height - 20) / (pageH + 8)
              : (stageSize.height - 44) / (pageH + 12)
          )
        )
      : 1;

  React.useLayoutEffect(() => {
    const current = editor.plugin(PaginationPlugin).api.getPage();
    const margins = normalizePageMargins(current.margins);

    if (
      current.size?.widthPx === pageGeometry.width &&
      current.size?.heightPx === pageGeometry.height &&
      margins.left === pageGeometry.margins.left &&
      margins.top === pageGeometry.margins.top
    ) {
      return;
    }

    editor.update({ history: 'skip' }, (tx) => {
      tx.setField(
        paginationPageField,
        pageSettingsCodec.decode({
          margins: { ...pageGeometry.margins },
          preset: 'letter',
          size: { heightPx: pageGeometry.height, widthPx: pageGeometry.width },
        })
      );
    });
  }, [editor, pageGeometry]);
  const chapterTitleFor = (pageIndex: number) =>
    slices[pageIndex]?.chapterTitle ?? 'Chapter I';

  React.useEffect(() => {
    const onBeforePrint = () => setPrinting(true);
    const onAfterPrint = () => setPrinting(false);
    const media =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('print')
        : null;
    const onMediaChange = (event: MediaQueryListEvent) =>
      setPrinting(event.matches);

    window.addEventListener('beforeprint', onBeforePrint);
    window.addEventListener('afterprint', onAfterPrint);
    media?.addEventListener('change', onMediaChange);

    return () => {
      window.removeEventListener('beforeprint', onBeforePrint);
      window.removeEventListener('afterprint', onAfterPrint);
      media?.removeEventListener('change', onMediaChange);
    };
  }, []);

  React.useEffect(() => {
    const frame = frameRef.current;

    if (!frame) return undefined;
    const onFocusIn = () => setEditorFocused(true);
    const onFocusOut = (event: FocusEvent) => {
      const next = event.relatedTarget;

      if (next instanceof Node && frame.contains(next)) return;
      setEditorFocused(false);
      if (next === null && !isMouseSelectingRef.current) {
        editor.api.dom.blur();
      }
    };

    frame.addEventListener('focusin', onFocusIn);
    frame.addEventListener('focusout', onFocusOut);

    return () => {
      frame.removeEventListener('focusin', onFocusIn);
      frame.removeEventListener('focusout', onFocusOut);
    };
  }, [editor]);

  React.useEffect(() => {
    if (paged) cancelAnimationFrame(scrollRafRef.current);

    return () => cancelAnimationFrame(scrollRafRef.current);
  }, [paged]);

  React.useLayoutEffect(() => {
    const element = stageRef.current;

    if (!element) return undefined;
    const update = () =>
      setStageSize((prev) =>
        prev.width === element.clientWidth &&
        prev.height === element.clientHeight
          ? prev
          : { height: element.clientHeight, width: element.clientWidth }
      );
    const observer = new ResizeObserver(update);

    observer.observe(element);
    update();

    return () => observer.disconnect();
  }, []);

  const prevPagedRef = React.useRef(paged);

  // Lock the clipped frame onto the active page whenever the spread changes, and sync scroll metrics in Scroll mode.
  React.useLayoutEffect(() => {
    const frame = frameRef.current;
    const page = layout?.pages[activePage];
    const wasPaged = prevPagedRef.current;

    prevPagedRef.current = paged;
    if (!frame || !page || printing) return;
    if (!paged) {
      const metrics = readScrollMetrics(frame, editor.api.dom.editable());

      offsetRef.current = metrics.offset;
      fitZoomRef.current = metrics.fitZoom;
      if (wasPaged) {
        frame.scrollTop = metrics.offset + page.top * metrics.fitZoom - 16;
      }
      return;
    }
    offsetRef.current = 0;
    fitZoomRef.current = 1;
    expectedTopRef.current = page.top;
    frame.scrollTop = expectedTopRef.current;
  }, [activePage, editor, layout, liveLeft, paged, printing, stageSize]);

  // Resolve a pending block jump in one step as soon as PaginationSurface settles its introspector.
  const resolvePendingJump = React.useEffectEvent(() => {
    const pendingJump =
      stage.kind === 'cover' ? null : pendingBlockJumpRef.current;

    if (!pendingJump || !layout || !introspector) return;

    const targetKey = editor.read((state) =>
      state.key([pendingJump.blockIndex])
    );
    const loc = targetKey ? introspector.getPageOfBlock(targetKey) : null;

    if (!loc) return;
    pendingBlockJumpRef.current = null;

    if (loc.pageIndex !== activePage) {
      setActivePage(loc.pageIndex);
      if (!paged) {
        const frame = frameRef.current;
        const targetBound = layout.pages[loc.pageIndex];

        if (frame && targetBound) {
          const metrics = readScrollMetrics(frame, editor.api.dom.editable());

          offsetRef.current = metrics.offset;
          fitZoomRef.current = metrics.fitZoom;
          frame.scrollTo({
            top: metrics.offset + targetBound.top * metrics.fitZoom - 16,
          });
        }
      }
    }

    if (
      pendingJump.selectOffset !== undefined &&
      pendingJump.selectEndOffset !== undefined
    ) {
      const block = valueChildren(editor.read.value())[pendingJump.blockIndex];

      if (block && ElementApi.isElement(block)) {
        const anchor = blockPoint(
          block,
          pendingJump.blockIndex,
          pendingJump.selectOffset
        );
        const focus = blockPoint(
          block,
          pendingJump.blockIndex,
          pendingJump.selectEndOffset
        );

        if (anchor && focus) {
          editor.update((tx) => {
            tx.selection.set({ anchor, focus });
          });
          editor.api.dom.focus();
        }
      }
    }
  });

  React.useEffect(() => {
    resolvePendingJump();
  }, [introspector, layout]);

  const rewritePageIndex =
    pending && rewriteSession && slices.length > 0
      ? findPageIndexForBlock(slices, rewriteSession.blockIndex)
      : null;
  const showInlineReview =
    pending &&
    paged &&
    coverMode === null &&
    !printing &&
    !turn &&
    (rewritePageIndex === null || rewritePageIndex === activePage);
  const rewritePulse =
    pending &&
    rewriteSession &&
    rewriteSession.basePages > 1 &&
    pageCount !== rewriteSession.basePages
      ? { from: rewriteSession.basePages, to: pageCount }
      : null;
  const activePulse = rewritePulse ?? pulse;
  const rewritePageDelta = rewritePulse
    ? rewritePulse.to - rewritePulse.from
    : 0;

  React.useLayoutEffect(() => {
    const chip = inlineReviewRef.current;

    if (!chip || !showInlineReview) return;
    const livePage = livePageRef.current;
    const editable = editor.api.dom.editable();

    if (!livePage || !editable || scale <= 0) return;
    const marks = editable.querySelectorAll<HTMLElement>(
      '[data-editor-authored-kind]'
    );
    const liveRect = livePage.getBoundingClientRect();
    let maxBottom = -1;

    for (const mark of marks) {
      for (const rect of mark.getClientRects()) {
        if (rect.width === 0 && rect.height === 0) continue;
        const relTop = (rect.top - liveRect.top) / scale;
        const relBottom = (rect.bottom - liveRect.top) / scale;

        if (
          relBottom >= pageGeometry.margins.top - 4 &&
          relTop <= pageH - pageGeometry.margins.bottom + 4
        ) {
          maxBottom = Math.max(maxBottom, relBottom);
        }
      }
    }

    if (maxBottom < 0) return;
    const nextTop = Math.max(
      pageGeometry.margins.top,
      Math.min(
        pageH - pageGeometry.margins.bottom - 28,
        Math.round(maxBottom + 6)
      )
    );

    chip.style.top = `${nextTop}px`;
  }, [
    activePage,
    docVersion,
    editor,
    layout,
    liveLeft,
    pageGeometry,
    pageH,
    scale,
    showInlineReview,
  ]);

  React.useLayoutEffect(() => {
    if (stage.kind !== 'cover' && bookRef.current) {
      bookRef.current.style.transform = formatBookTransform(scale, '0px');
    }
  }, [scale, stage.kind]);

  React.useEffect(
    () => () => {
      dragCleanupRef.current?.();
      window.clearTimeout(pulseTimerRef.current);
    },
    []
  );

  const previousCount = React.useRef({ page: activePage, total: pageCount });

  React.useEffect(() => {
    const before = previousCount.current;

    previousCount.current = { page: activePage, total: pageCount };
    const editedRecently = performance.now() - docEditTimeRef.current < 2500;

    if (
      loading ||
      !canUndo ||
      !editedRecently ||
      before.page !== activePage ||
      before.total === pageCount ||
      before.total <= 1
    ) {
      return;
    }
    setPulse({ from: before.total, to: pageCount });
    window.clearTimeout(pulseTimerRef.current);
    pulseTimerRef.current = window.setTimeout(() => setPulse(null), 2200);
  }, [activePage, canUndo, loading, pageCount]);

  const startTurn = (
    to: number,
    direction: BookFlipDirection,
    drag: TurnSpec['drag'] = null
  ) => {
    turnIdRef.current += 1;
    dispatchStage({
      turn: { direction, drag, from: activePage, id: turnIdRef.current, to },
      type: 'start-turn',
    });
  };

  const blurEditorIfFocused = () => {
    if (
      editor.api.dom.isFocused() &&
      document.activeElement instanceof HTMLElement
    ) {
      document.activeElement.blur();
    }
  };

  const jumpTo = (
    pageIndex: number,
    options?: {
      clearPendingBlock?: boolean;
      keepFocus?: boolean;
      recordReturn?: boolean;
    }
  ) => {
    const target = clampPageIndex(pageIndex, pageCount);

    if (!options?.keepFocus && target !== activePage) {
      blurEditorIfFocused();
    }
    if (options?.clearPendingBlock !== false) {
      pendingBlockJumpRef.current = null;
    }
    if (options?.recordReturn !== false && Math.abs(target - activePage) > 4) {
      setReturnTo(activePage);
    }
    dispatchStage({ type: 'reset' });
    if (!paged) {
      const frame = frameRef.current;
      const page = layout?.pages[target];

      if (frame && page) {
        const metrics = readScrollMetrics(frame, editor.api.dom.editable());

        offsetRef.current = metrics.offset;
        fitZoomRef.current = metrics.fitZoom;
        frame.scrollTo({
          top: metrics.offset + page.top * metrics.fitZoom - 16,
        });
      }
      setActivePage(target);
      return;
    }

    const sameSpread =
      spread &&
      resolveBookSpread(target, pageCount).spreadIndex ===
        spreadState.spreadIndex;

    if (
      target === activePage ||
      sameSpread ||
      stage.kind === 'cover' ||
      Math.abs(target - activePage) > 4
    ) {
      setActivePage(target);
      return;
    }
    startTurn(target, target > activePage ? 'next' : 'prev');
  };

  const jumpToBlock = (
    blockIndex: number,
    options?: {
      recordReturn?: boolean;
      selectEndOffset?: number;
      selectOffset?: number;
    }
  ) => {
    const targetKey = editor.read((state) => state.key([blockIndex]));
    const loc = targetKey ? introspector?.getPageOfBlock(targetKey) : null;
    const targetPage =
      loc?.pageIndex ?? findPageIndexForBlock(slices, blockIndex);

    if (
      options?.recordReturn !== false &&
      Math.abs(targetPage - activePage) > 4
    ) {
      setReturnTo(activePage);
    }
    if (loc) {
      pendingBlockJumpRef.current = null;
      jumpTo(loc.pageIndex, { recordReturn: false });
      if (
        options?.selectOffset !== undefined &&
        options?.selectEndOffset !== undefined
      ) {
        const block = valueChildren(editor.read.value())[blockIndex];

        if (block && ElementApi.isElement(block)) {
          const anchor = blockPoint(block, blockIndex, options.selectOffset);
          const focus = blockPoint(block, blockIndex, options.selectEndOffset);

          if (anchor && focus) {
            editor.update((tx) => {
              tx.selection.set({ anchor, focus });
            });
            editor.api.dom.focus();
          }
        }
      }
      return;
    }

    pendingBlockJumpRef.current = {
      blockIndex,
      selectEndOffset: options?.selectEndOffset,
      selectOffset: options?.selectOffset,
    };
    jumpTo(targetPage, { clearPendingBlock: false, recordReturn: false });
  };

  const flip = (
    direction: BookFlipDirection,
    drag: TurnSpec['drag'] = null
  ) => {
    blurEditorIfFocused();
    if (stage.kind === 'cover') {
      if (direction === 'next' && stage.phase === 'closed') {
        dispatchStage({ type: 'open-cover' });
      }
      return;
    }
    if (turn?.drag) return;

    const base = turn ? turn.to : activePage;
    const target = getAdjacentBookTarget(base, pageCount, mode, direction);

    if (!target) {
      if (turn) {
        setActivePage(turn.to);
        dispatchStage({ type: 'reset' });
      }
      return;
    }
    if (!paged) {
      jumpTo(target.pageIndex);
      return;
    }
    if (target.coverClosed) {
      pendingBlockJumpRef.current = null;
      dispatchStage({ drag, type: 'close-cover' });
      return;
    }
    if (turn) {
      dispatchStage({ type: 'reset' });
      setActivePage(target.pageIndex);
      return;
    }
    turnIdRef.current += 1;
    dispatchStage({
      turn: {
        direction,
        drag,
        from: base,
        id: turnIdRef.current,
        to: target.pageIndex,
      },
      type: 'start-turn',
    });
  };

  const shouldStayOnCurrentPage = (targetPage: number) => {
    const sel = editor.read.selection();

    if (!sel || PointApi.compare(sel.anchor, sel.focus) === 0) return false;
    const aBlock = sel.anchor.path[0] ?? 0;
    const fBlock = sel.focus.path[0] ?? 0;

    if (
      Math.min(aBlock, fBlock) === 0 &&
      Math.max(aBlock, fBlock) >= blockCount - 1
    ) {
      return true;
    }
    if (spread && (targetPage === activePage || targetPage === partnerIndex)) {
      return true;
    }

    return false;
  };

  // Single unified caret-follow controller using LayoutIntrospector with collapsed-caret Y fallback inside straddling blocks.
  const syncCaretPage = React.useEffectEvent(() => {
    if (
      !paged ||
      !layout ||
      stage.kind !== 'idle' ||
      isMouseSelectingRef.current ||
      pendingBlockJumpRef.current !== null ||
      !editor.api.dom.isFocused()
    ) {
      return;
    }

    const sel = editor.read.selection();
    const idx = sel?.focus.path[0];
    const blockKey =
      typeof idx === 'number' ? editor.read((state) => state.key([idx])) : null;

    if (!blockKey) return;

    const loc = introspector?.getPageOfBlock(blockKey) ?? null;
    let realPage = loc?.pageIndex ?? -1;

    if (!loc || loc.endPageIndex > loc.pageIndex) {
      const editable = editor.api.dom.editable();
      const domSel = window.getSelection();

      if (editable && domSel && domSel.rangeCount > 0 && domSel.isCollapsed) {
        const range = domSel.getRangeAt(0);
        const caretRect =
          range.getClientRects()[0] ?? range.getBoundingClientRect();

        if (caretRect.height > 0) {
          const editRect = editable.getBoundingClientRect();
          const invScale =
            editRect.width > 0 && editable.offsetWidth > 0
              ? editable.offsetWidth / editRect.width
              : scale > 0
                ? 1 / scale
                : 1;

          realPage = findPageIndexForOffsetTop(
            layout.pages,
            (caretRect.top - editRect.top) * invScale
          );
        }
      }
      if (realPage < 0) {
        const blockEl = editor.api.dom.resolveDOMNode(blockKey);

        if (blockEl) {
          realPage = findPageIndexForOffsetTop(layout.pages, blockEl.offsetTop);
        }
      }
    }

    if (realPage < 0) return;
    if (realPage === activePage) {
      lastCaretPageRef.current = activePage;
      return;
    }
    if (
      realPage === lastCaretPageRef.current ||
      shouldStayOnCurrentPage(realPage)
    ) {
      lastCaretPageRef.current = realPage;
      return;
    }
    lastCaretPageRef.current = realPage;
    jumpTo(realPage, { keepFocus: true });
  });

  React.useEffect(() => {
    let rafId = 0;
    const scheduleSync = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => syncCaretPage());
    };

    const unsubscribe = editor.subscribeCommit(({ changed }) => {
      if (changed.has('document')) {
        docEditTimeRef.current = performance.now();
        setDocVersion((prev) => prev + 1);
      }
      if (changed.has('document') || changed.has('selection')) {
        scheduleSync();
      }
    });

    if (paged) scheduleSync();

    return () => {
      cancelAnimationFrame(rafId);
      unsubscribe();
    };
  }, [editor, introspector, layout, paged]);

  const onKey = React.useEffectEvent((event: KeyboardEvent) => {
    const target =
      event.target instanceof HTMLElement
        ? event.target
        : event.target instanceof Node
          ? event.target.parentElement
          : null;
    const activeEl =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const isEditable = (el: HTMLElement | null) =>
      Boolean(
        el &&
        (el.isContentEditable ||
          el.closest('[contenteditable], input, textarea, select'))
      );
    const typing =
      editor.api.dom.isFocused() || isEditable(target) || isEditable(activeEl);
    const inBook =
      !target ||
      target === document.body ||
      rootRef.current?.contains(target) ||
      Boolean(target.closest('[data-book-portal="true"]'));

    if (!inBook) return;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
      event.preventDefault();
      setActiveOverlay('find');
      return;
    }
    if (event.key === 'Escape' && typing && !anyOverlayOpen) {
      blurEditorIfFocused();
      return;
    }
    if (typing || event.metaKey || event.ctrlKey || event.altKey) return;
    if (
      anyOverlayOpen ||
      target?.closest('[role="dialog"], [role="slider"], button')
    ) {
      return;
    }

    const { key } = event;

    if (key === 'PageDown' && !event.shiftKey) {
      event.preventDefault();
      flip('next');
    } else if (key === 'PageUp' && !event.shiftKey) {
      event.preventDefault();
      flip('prev');
    } else if (!paged && !event.shiftKey && key === 'ArrowDown') {
      event.preventDefault();
      frameRef.current?.scrollBy({ behavior: 'smooth', top: 120 });
    } else if (!paged && !event.shiftKey && key === 'ArrowUp') {
      event.preventDefault();
      frameRef.current?.scrollBy({ behavior: 'smooth', top: -120 });
    } else if (
      !event.shiftKey &&
      (key === 'ArrowRight' || key === 'j' || key === ' ')
    ) {
      event.preventDefault();
      flip('next');
    } else if (
      (!event.shiftKey && (key === 'ArrowLeft' || key === 'k')) ||
      (event.shiftKey && key === ' ')
    ) {
      event.preventDefault();
      flip('prev');
    } else if (!event.shiftKey && key === 'g') {
      event.preventDefault();
      setActiveOverlay('jump');
    }
  });

  // Wheel and trackpad swipes turn pages instead of scrolling the clipped page.
  const wheelRef = React.useRef({ at: 0, delta: 0 });
  const onWheel = React.useEffectEvent((event: WheelEvent) => {
    if (!paged || event.ctrlKey || anyOverlayOpen) return;
    event.preventDefault();
    const wheel = wheelRef.current;

    if (wheel.delta === Number.POSITIVE_INFINITY) {
      if (event.timeStamp - wheel.at < 260) return;
      wheel.delta = 0;
    } else if (event.timeStamp - wheel.at > 250) {
      wheel.delta = 0;
    }
    wheel.at = event.timeStamp;
    if (turn) return;
    wheel.delta += event.deltaY + event.deltaX;
    if (Math.abs(wheel.delta) < 80) return;
    flip(wheel.delta > 0 ? 'next' : 'prev');
    wheel.delta = Number.POSITIVE_INFINITY;
  });

  React.useEffect(() => {
    const stageElement = stageRef.current;
    const handler = (event: WheelEvent) => onWheel(event);

    stageElement?.addEventListener('wheel', handler, { passive: false });

    return () => stageElement?.removeEventListener('wheel', handler);
  }, []);

  React.useEffect(() => {
    const handler = (event: KeyboardEvent) => onKey(event);

    window.addEventListener('keydown', handler);

    return () => window.removeEventListener('keydown', handler);
  }, []);

  const runRewrite = (preset: BookRewritePreset) => {
    setActiveOverlay(null);
    blurEditorIfFocused();
    if (stage.kind === 'cover') {
      dispatchStage({ type: 'reset' });
    }
    const children = valueChildren(editor.read.value());
    let blockIndex = pickRewriteTarget(children, slices[activePage], preset);

    if (blockIndex < 0 && partnerIndex !== null) {
      blockIndex = pickRewriteTarget(children, slices[partnerIndex], preset);
    }
    if (blockIndex < 0) return;

    decideBookRewrite(editor, 'reject', false);
    setRewriteSession((prev) => ({
      basePages: pending && prev ? prev.basePages : pageCount,
      blockIndex,
    }));
    const updatedChildren = valueChildren(editor.read.value());
    const before = nodePlainText(updatedChildren[blockIndex]);
    const after =
      preset.id === 'expand-reflow'
        ? `${before} ${preset.replacement}`
        : preset.replacement;

    if (proposeBookRewrite(editor, blockIndex, after, preset.label)) {
      const page = findPageIndexForBlock(slices, blockIndex);

      if (slices.length > 0 && page !== activePage) jumpToBlock(blockIndex);
    }
  };

  const pickMatch = (match: FindMatch) => {
    setActiveOverlay(null);
    jumpToBlock(match.blockIndex, {
      selectEndOffset: match.endOffset,
      selectOffset: match.offset,
    });
  };

  const describePage = (pageIndex: number) => {
    const slice = slices[pageIndex];
    const startBlock = slice?.startBlockIndex ?? -1;
    let text = '';

    if (startBlock >= 0) {
      const children = valueChildren(editor.read.value());
      const firstText = nodePlainText(children[startBlock]).slice(0, 160);
      const chapter = liveChapters[(slice?.chapterNumber ?? 1) - 1];
      const isChapterHeading =
        firstText.length > 0 &&
        (firstText === slice?.chapterTitle ||
          (chapter !== undefined && startBlock === chapter.blockIndex));

      text = isChapterHeading
        ? nodePlainText(children[startBlock + 1]).slice(0, 160) ||
          chapter?.preview ||
          firstText
        : firstText || nodePlainText(children[startBlock + 1]).slice(0, 160);
    }

    return {
      text,
      title: chapterTitleFor(pageIndex),
    };
  };

  const renderFace: RenderFace = (pageIndex, slot, interactive = false) => {
    if (pageIndex === null) {
      return slot === 'left' ? (
        <Bookplate asset={asset} loading={loading} pending={pending} />
      ) : (
        <div className="absolute inset-0 bg-(--book-paper)" />
      );
    }

    return (
      <div className="absolute inset-0 overflow-hidden bg-(--book-paper)">
        <PageMirror
          compact={compact}
          editorFocused={editorFocused}
          interactive={interactive}
          key={pageIndex}
          margins={pageGeometry.margins}
          pageIndex={pageIndex}
          pages={pages}
          scale={scale}
          slices={slices}
          version={docVersion}
        />
        <RunningHead
          chapterTitle={chapterTitleFor(pageIndex)}
          hidden={openingPages.has(pageIndex)}
          pageIndex={pageIndex}
        />
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-(--book-band-h,44px)">
          <BookFolio pageIndex={pageIndex} />
        </div>
        {spread && <SpineShade pageIndex={pageIndex} />}
      </div>
    );
  };

  const resolveSpreadPoint = (
    clientX: number,
    clientY: number
  ): { page: number; point: Point } | null => {
    const frame = frameRef.current;
    const editable = editor.api.dom.editable();
    const partnerHost = partnerRef.current?.querySelector<HTMLElement>(
      '[data-book-mirror-host="true"]'
    );
    const frameRect = frame?.getBoundingClientRect();
    const partnerRect = partnerHost?.getBoundingClientRect();

    let usePartner = false;

    if (
      spread &&
      partnerIndex !== null &&
      partnerHost &&
      partnerRect &&
      frameRect
    ) {
      const partnerIsRight = partnerRect.left >= frameRect.left;

      usePartner = partnerIsRight
        ? clientX >= partnerRect.left
        : clientX <= partnerRect.right;
    }

    if (usePartner && partnerHost && partnerIndex !== null) {
      const partnerBlocks = Array.from(partnerHost.children).filter(
        (child): child is HTMLElement =>
          child instanceof HTMLElement && child.dataset.editorNode === 'element'
      );
      const point = resolvePointInBlocks(
        editor,
        partnerHost.ownerDocument,
        partnerBlocks,
        clientX,
        clientY
      );

      if (point) return { page: partnerIndex, point };
    }
    if (editable && frameRect) {
      const liveBlocks = resolvePageBlockElements(editor, slices, activePage);
      const point = resolvePointInBlocks(
        editor,
        editable.ownerDocument,
        liveBlocks,
        clientX,
        clientY,
        frameRect
      );

      if (point) return { page: activePage, point };
    }

    return null;
  };

  const handleSpreadPointerDown = (
    event: React.PointerEvent<HTMLDivElement>,
    originSide: 'live' | 'partner'
  ) => {
    if (!paged || turn || coverMode || event.button !== 0) return;
    const target = event.target instanceof HTMLElement ? event.target : null;

    if (target?.closest('[data-book-edge="true"], button, a')) return;
    if (originSide === 'partner' && partnerIndex === null) return;

    dragCleanupRef.current?.();
    const resolved = resolveSpreadPoint(event.clientX, event.clientY);

    if (!resolved) return;

    const existingSelection = editor.read.selection();
    const existingAnchorPage = existingSelection
      ? findPageIndexForBlock(slices, existingSelection.anchor.path[0] ?? 0)
      : -1;
    const existingOnVisibleSpread =
      existingAnchorPage === activePage ||
      (partnerIndex !== null && existingAnchorPage === partnerIndex);
    const isShiftExtend = Boolean(
      event.shiftKey &&
      editorFocused &&
      existingSelection &&
      existingOnVisibleSpread
    );
    let anchor =
      isShiftExtend && existingSelection
        ? existingSelection.anchor
        : resolved.point;
    let focus = resolved.point;
    let originGranularity: {
      end: Point;
      kind: 'block' | 'word';
      start: Point;
    } | null = null;

    const expandGranular = (
      point: Point,
      kind: 'block' | 'word'
    ): { end: Point; start: Point } | null => {
      const idx = point.path[0] ?? 0;
      const modelBlock = valueChildren(editor.read.value())[idx];

      if (!modelBlock || !ElementApi.isElement(modelBlock)) return null;
      const plain = NodeApi.string(modelBlock);

      if (kind === 'block') {
        const start = blockPoint(modelBlock, idx, 0);
        const end = blockPoint(modelBlock, idx, plain.length);

        return start && end ? { end, start } : null;
      }
      const offset = blockCharOffset(modelBlock, point);
      const [wStart, wEnd] = expandWordOffsets(plain, offset);
      const start = blockPoint(modelBlock, idx, wStart);
      const end = blockPoint(modelBlock, idx, wEnd);

      return start && end ? { end, start } : null;
    };

    const now = performance.now();
    const prevClick = clickStreakRef.current;
    const isRepeat =
      !event.shiftKey &&
      prevClick.page === resolved.page &&
      now - prevClick.time < 500 &&
      Math.hypot(event.clientX - prevClick.x, event.clientY - prevClick.y) < 12;
    const clickCount = isRepeat ? Math.min(3, prevClick.count + 1) : 1;

    clickStreakRef.current = {
      count: clickCount,
      page: resolved.page,
      time: now,
      x: event.clientX,
      y: event.clientY,
    };

    if (!isShiftExtend && clickCount >= 2) {
      const kind: 'block' | 'word' = clickCount >= 3 ? 'block' : 'word';
      const range = expandGranular(resolved.point, kind);

      if (range) {
        anchor = range.start;
        focus = range.end;
        originGranularity = { end: range.end, kind, start: range.start };
      }
    }

    const takeOver =
      originSide === 'partner' ||
      event.shiftKey ||
      event.pointerType !== 'touch';

    if (takeOver) {
      event.preventDefault();
      editor.update((tx) => {
        tx.selection.set({ anchor, focus });
      });
      editor.api.dom.focus();
    }

    const anchorPage = isShiftExtend ? existingAnchorPage : resolved.page;

    isMouseSelectingRef.current = true;
    const { pointerId } = event;
    let tookOver = takeOver;
    let latestPage = resolved.page;

    const onMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return;
      const liveRect = (
        livePageRef.current ?? frameRef.current
      )?.getBoundingClientRect();

      if (!tookOver && liveRect) {
        const partnerIsRight = liveLeft === 0;
        const crossedIntoPartner =
          spread &&
          partnerIndex !== null &&
          (partnerIsRight
            ? moveEvent.clientX >= liveRect.right
            : moveEvent.clientX <= liveRect.left);
        const outsideVertically =
          moveEvent.clientY < liveRect.top ||
          moveEvent.clientY > liveRect.bottom;

        if (!crossedIntoPartner && !outsideVertically) return;
        tookOver = true;
      }

      moveEvent.preventDefault();
      const next = resolveSpreadPoint(moveEvent.clientX, moveEvent.clientY);

      if (!next) return;
      latestPage = next.page;
      if (originGranularity) {
        const targetRange = expandGranular(next.point, originGranularity.kind);

        if (PointApi.compare(next.point, originGranularity.start) < 0) {
          anchor = originGranularity.end;
          focus = targetRange?.start ?? next.point;
        } else {
          anchor = originGranularity.start;
          focus = targetRange?.end ?? next.point;
        }
      } else {
        focus = next.point;
      }
      editor.update((tx) => {
        tx.selection.set({ anchor, focus });
      });
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      isMouseSelectingRef.current = false;
      dragCleanupRef.current = null;
    };

    const onUp = (upEvent: PointerEvent) => {
      if (upEvent.pointerId !== pointerId) return;
      cleanup();
      if (originSide === 'partner' && partnerIndex !== null) {
        const finalSel = editor.read.selection();
        const isCollapsed =
          !finalSel || PointApi.compare(finalSel.anchor, finalSel.focus) === 0;
        const entirelyOnPartner =
          isCollapsed ||
          (anchorPage === partnerIndex &&
            latestPage === partnerIndex &&
            resolved.page === partnerIndex);

        if (entirelyOnPartner) {
          lastCaretPageRef.current = partnerIndex;
          setActivePage(partnerIndex);
        }
        editor.api.dom.focus();
      } else if (tookOver) {
        editor.update((tx) => {
          tx.selection.set({ anchor, focus });
        });
        editor.api.dom.focus();
      }
    };

    dragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const edgeStrip = (side: 'left' | 'right') => {
    const direction: BookFlipDirection = side === 'left' ? 'prev' : 'next';

    return (
      <>
        <button
          aria-label={direction === 'next' ? 'Next page' : 'Previous page'}
          className={cn(
            'absolute top-0 bottom-10 z-10 w-5 cursor-pointer outline-none',
            side === 'left' ? 'left-0' : 'right-0'
          )}
          data-book-edge="true"
          tabIndex={-1}
          type="button"
          onClick={() => flip(direction)}
          onMouseDown={(event) => event.preventDefault()}
        />
        <div
          aria-hidden
          className={cn(
            'group absolute bottom-0 z-10 size-9 cursor-grab touch-none active:cursor-grabbing',
            side === 'left' ? 'left-0' : 'right-0'
          )}
          data-book-edge="true"
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            flip(direction, {
              pointerId: event.pointerId,
              startX: event.clientX,
            });
          }}
        >
          <span
            className={cn(
              'absolute bottom-0 size-0 shadow-[0_0_6px_rgb(0_0_0/0.18)] transition-[width,height] duration-200 group-hover:size-4',
              side === 'left'
                ? 'left-0 bg-[linear-gradient(45deg,var(--book-desk)_50%,color-mix(in_oklab,var(--book-paper),black_9%)_50%)]'
                : 'right-0 bg-[linear-gradient(315deg,var(--book-desk)_50%,color-mix(in_oklab,var(--book-paper),black_9%)_50%)]'
            )}
          />
        </div>
      </>
    );
  };

  const activeChapter = slices[activePage]?.chapterNumber ?? 1;
  const darcyChapter = liveChapters[34];

  return (
    <div
      className={cn(
        'flex h-full min-h-0 w-full flex-col bg-(--book-desk) print:block print:h-auto print:bg-white',
        dark && !printing && 'dark'
      )}
      data-slot="book-studio"
      ref={rootRef}
      style={
        {
          '--book-accent': printing ? '#8c3b2b' : theme.accent,
          '--book-band-h': compact ? '38px' : '54px',
          '--book-desk': printing ? '#ffffff' : theme.deskBg,
          '--book-edge': theme.edgeLine,
          '--book-folio-pb': compact ? '12px' : '20px',
          '--book-head-pt': compact ? '14px' : '24px',
          '--book-ink': printing ? '#111111' : theme.inkText,
          '--book-muted': printing ? '#555555' : theme.inkMuted,
          '--book-pad-x': compact ? '26px' : '46px',
          '--book-paper': printing ? '#ffffff' : theme.paperBg,
          '--book-serif': BOOK_SERIF,
          ...DIFF_COLORS[printing ? 'ivory' : themeId],
        } as React.CSSProperties
      }
    >
      <div
        className={cn(
          'flex h-12 shrink-0 items-center gap-0.5 border-b px-1.5 sm:h-11 sm:gap-1 sm:px-3 print:hidden',
          dark
            ? 'dark border-[#2d2a26] bg-[#181614] text-[#e8e2d7]'
            : 'bg-background'
        )}
      >
        <Button
          aria-label={
            coverMode === 'closed' ? 'Open the cover' : 'Close the cover'
          }
          className={
            canUndo && returnTo !== null ? iconButtonCompact : iconButton
          }
          disabled={
            !paged || coverMode === 'opening' || coverMode === 'closing'
          }
          size="icon"
          variant="ghost"
          onClick={() => {
            if (coverMode === 'closed') {
              dispatchStage({ type: 'open-cover' });
              return;
            }
            pendingBlockJumpRef.current = null;
            if (activePage > 4) setReturnTo(activePage);
            if (activePage !== 0) setActivePage(0);
            dispatchStage({ type: 'close-cover' });
          }}
          onMouseDown={(event) => event.preventDefault()}
        >
          <BookIcon />
        </Button>
        <div className="hidden min-w-0 flex-col leading-none md:flex">
          <span
            className={cn(
              'truncate font-serif text-sm',
              themeId === 'night' && 'text-[#e8e2d7]'
            )}
          >
            {asset.title}
          </span>
          <span
            className={cn(
              'mt-0.5 text-[10px]',
              themeId === 'night' ? 'text-[#9a9286]' : 'text-muted-foreground',
              loadError && 'text-destructive'
            )}
          >
            {loadError
              ? `${loadError}, showing Chapter I only`
              : loading
                ? 'Loading 61 chapters…'
                : 'Jane Austen · live Plate document'}
          </span>
        </div>
        <Popover open={jumpOpen} onOpenChange={setOverlayOpen('jump')}>
          <PopoverTrigger asChild>
            <Button
              className={cn(
                'ms-1 h-7 rounded-full px-2.5 text-xs font-medium tabular-nums',
                themeId === 'night' &&
                  'border-[#3a352e] bg-[#24211d] text-[#e8e2d7] hover:bg-[#2d2924] hover:text-[#e8e2d7]'
              )}
              size="sm"
              variant="outline"
              onMouseDown={(event) => event.preventDefault()}
            >
              {`p. ${activePage + 1} of ${pageCount}`}
            </Button>
          </PopoverTrigger>
          <PopoverContent
            align="start"
            className={cn('w-56 p-3', dark && 'dark')}
            data-book-portal="true"
            onCloseAutoFocus={(event) => event.preventDefault()}
          >
            <form
              className="flex items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                const input = new FormData(event.currentTarget).get('page');
                const raw = typeof input === 'string' ? input.trim() : '';

                if (!raw) return;
                const parsed = Number(raw);

                if (!Number.isFinite(parsed)) return;
                setActiveOverlay(null);
                jumpTo(parsed - 1);
              }}
            >
              <Input
                aria-label="Page number"
                autoFocus
                className="h-8"
                defaultValue={activePage + 1}
                max={pageCount}
                min={1}
                name="page"
                required
                type="number"
              />
              <Button size="sm" type="submit">
                Go
              </Button>
            </form>
            <p className="mt-2 text-[11px] text-muted-foreground">
              Press <kbd className="font-mono">G</kbd> anywhere to jump.
            </p>
          </PopoverContent>
        </Popover>
        {activePulse && (
          <span className="hidden shrink-0 animate-in rounded-full bg-(--book-accent)/10 px-2 py-0.5 text-xs font-medium whitespace-nowrap text-(--book-accent) tabular-nums fade-in-0 zoom-in-95 sm:inline-flex">
            {`${activePulse.from} → ${activePulse.to} pages`}
          </span>
        )}
        {returnTo !== null && returnTo !== activePage && (
          <Button
            aria-label={`Back to p. ${returnTo + 1}`}
            className="h-7 shrink-0 rounded-full px-2 text-xs text-muted-foreground"
            size="sm"
            variant="ghost"
            onClick={() => {
              jumpTo(returnTo);
              setReturnTo(null);
            }}
            onMouseDown={(event) => event.preventDefault()}
          >
            <CornerUpLeftIcon />
            <span className="hidden sm:inline">{`Back to p. ${returnTo + 1}`}</span>
            <span className="sm:hidden">{`p. ${returnTo + 1}`}</span>
          </Button>
        )}
        <div className="ms-auto flex shrink-0 items-center gap-0.5">
          {pending && !showInlineReview && (
            <div className="me-1 hidden items-center gap-0.5 rounded-full border bg-background p-0.5 sm:flex">
              <Button
                className="h-6 rounded-full px-2 text-xs"
                size="sm"
                onClick={() => {
                  decideBookRewrite(editor, 'accept');
                  setRewriteSession(null);
                }}
                onMouseDown={(event) => event.preventDefault()}
              >
                <CheckIcon /> Accept
              </Button>
              <Button
                className="h-6 rounded-full px-2 text-xs"
                size="sm"
                variant="ghost"
                onClick={() => {
                  decideBookRewrite(editor, 'reject');
                  setRewriteSession(null);
                }}
                onMouseDown={(event) => event.preventDefault()}
              >
                <XIcon /> Reject
              </Button>
            </div>
          )}
          <Button
            aria-label="Undo"
            className={cn(
              canUndo && returnTo !== null ? iconButtonCompact : iconButton,
              !canUndo && 'hidden sm:inline-flex'
            )}
            disabled={!canUndo}
            size="icon"
            variant="ghost"
            onClick={() => undo()}
            onMouseDown={(event) => event.preventDefault()}
          >
            <Undo2Icon />
          </Button>
          <Popover open={rewriteOpen} onOpenChange={setOverlayOpen('rewrite')}>
            <PopoverTrigger asChild>
              <Button
                aria-label="Rewrite with AI"
                className="h-11 gap-1.5 px-2.5 text-muted-foreground hover:text-foreground data-[state=open]:bg-accent sm:h-8"
                size="sm"
                variant="ghost"
                onMouseDown={(event) => event.preventDefault()}
              >
                <PlateAiIcon />
                <span
                  className={cn(
                    returnTo !== null ? 'hidden sm:inline' : 'inline'
                  )}
                >
                  Rewrite
                </span>
              </Button>
            </PopoverTrigger>
            <PopoverContent
              align="end"
              className={cn('w-80 p-1', dark && 'dark')}
              data-book-portal="true"
              onCloseAutoFocus={(event) => event.preventDefault()}
            >
              <p className="px-2 pt-1.5 pb-1 text-[11px] text-muted-foreground">
                Tracked suggestions — accept or reject inline.
              </p>
              {BOOK_REWRITE_PRESETS.map((preset) => (
                <button
                  className="block w-full rounded-md px-2 py-2 text-left hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
                  key={preset.id}
                  type="button"
                  onClick={() => runRewrite(preset)}
                >
                  <span className="block text-sm font-medium">
                    {preset.label}
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    {preset.description}
                  </span>
                </button>
              ))}
            </PopoverContent>
          </Popover>
          <Popover open={findOpen} onOpenChange={setOverlayOpen('find')}>
            <PopoverTrigger asChild>
              <Button
                aria-label="Find in book"
                className={
                  canUndo && returnTo !== null ? iconButtonCompact : iconButton
                }
                size="icon"
                variant="ghost"
                onMouseDown={(event) => event.preventDefault()}
              >
                <SearchIcon />
              </Button>
            </PopoverTrigger>
            <PopoverContent
              align="end"
              className={cn('w-[22rem] p-0', dark && 'dark')}
              data-book-portal="true"
              onCloseAutoFocus={(event) => event.preventDefault()}
            >
              <div className="p-2">
                <Input
                  aria-label="Find in book"
                  autoFocus
                  className="h-8"
                  placeholder="Find in Pride and Prejudice"
                  value={findQuery}
                  onChange={(event) => setFindQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key !== 'Enter') return;
                    const found = findBookMatches(
                      editor,
                      editor.read.value(),
                      findQuery,
                      1
                    );
                    const first = found.matches[0];

                    if (!first) return;
                    event.preventDefault();
                    pickMatch(first);
                  }}
                />
              </div>
              {findOpen && (
                <FindResults
                  onPick={pickMatch}
                  query={deferredQuery}
                  slices={slices}
                />
              )}
            </PopoverContent>
          </Popover>
          <Button
            aria-label="Contents"
            className={
              canUndo && returnTo !== null ? iconButtonCompact : iconButton
            }
            size="icon"
            variant="ghost"
            onClick={() => setActiveOverlay('toc')}
            onMouseDown={(event) => event.preventDefault()}
          >
            <ListIcon />
          </Button>
          <div className="mx-1 hidden items-center rounded-md border p-0.5 sm:flex">
            {(
              [
                ['spread', <BookOpenIcon key="spread" />, 'Two-page spread'],
                ['single', <FileTextIcon key="single" />, 'Single page'],
                [
                  'scroll',
                  <ScrollTextIcon key="scroll" />,
                  'Continuous scroll',
                ],
              ] as ReadonlyArray<[BookViewMode, React.ReactNode, string]>
            ).map(([id, icon, label]) => (
              <Button
                aria-label={label}
                aria-pressed={mode === id}
                className={cn(
                  'size-7 text-muted-foreground',
                  mode === id && 'bg-accent text-foreground'
                )}
                disabled={
                  id === 'spread' &&
                  stageSize.width > 0 &&
                  stageSize.width < SPREAD_MIN_WIDTH
                }
                key={id}
                size="icon"
                variant="ghost"
                onClick={() => {
                  dispatchStage({ type: 'reset' });
                  setPreferredMode(id);
                }}
                onMouseDown={(event) => event.preventDefault()}
              >
                {icon}
              </Button>
            ))}
          </div>
          <div className="hidden items-center gap-1 px-1 md:flex">
            {BOOK_PAPER_THEMES.map((option) => (
              <button
                aria-label={`${option.label} paper`}
                aria-pressed={option.id === themeId}
                className={cn(
                  'size-4 rounded-full border border-foreground/25 shadow-xs outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring',
                  option.id === themeId &&
                    'ring-2 ring-ring ring-offset-1 ring-offset-background'
                )}
                key={option.id}
                style={{ backgroundColor: option.swatch }}
                title={option.label}
                type="button"
                onClick={() => setThemeId(option.id)}
                onMouseDown={(event) => event.preventDefault()}
              />
            ))}
          </div>
          <Popover open={exportOpen} onOpenChange={setOverlayOpen('export')}>
            <PopoverTrigger asChild>
              <Button
                aria-label="Export"
                className={
                  canUndo && returnTo !== null ? iconButtonCompact : iconButton
                }
                size="icon"
                variant="ghost"
                onMouseDown={(event) => event.preventDefault()}
              >
                <ShareIcon />
              </Button>
            </PopoverTrigger>
            <PopoverContent
              align="end"
              className={cn('w-64 p-1', dark && 'dark')}
              data-book-portal="true"
              onCloseAutoFocus={(event) => event.preventDefault()}
            >
              <div className="flex items-center justify-between gap-2 border-b px-2 py-2 sm:hidden">
                <span className="text-xs text-muted-foreground">View</span>
                <div className="flex items-center gap-0.5 rounded-md border p-0.5">
                  {(
                    [
                      ['single', 'Single'],
                      ['scroll', 'Scroll'],
                    ] as ReadonlyArray<[BookViewMode, string]>
                  ).map(([id, label]) => (
                    <button
                      className={cn(
                        'rounded px-2 py-0.5 text-xs',
                        mode === id
                          ? 'bg-accent text-foreground'
                          : 'text-muted-foreground'
                      )}
                      key={id}
                      type="button"
                      onClick={() => {
                        dispatchStage({ type: 'reset' });
                        setPreferredMode(id);
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="flex items-center justify-between gap-2 border-b px-2 py-2 md:hidden">
                <span className="text-xs text-muted-foreground">Paper</span>
                <div className="flex items-center gap-1.5">
                  {BOOK_PAPER_THEMES.map((option) => (
                    <button
                      aria-label={`${option.label} paper`}
                      aria-pressed={option.id === themeId}
                      className={cn(
                        'size-4 rounded-full border border-foreground/25 shadow-xs',
                        option.id === themeId &&
                          'ring-2 ring-ring ring-offset-1 ring-offset-background'
                      )}
                      key={option.id}
                      style={{ backgroundColor: option.swatch }}
                      type="button"
                      onClick={() => setThemeId(option.id)}
                    />
                  ))}
                </div>
              </div>
              <button
                className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm hover:bg-accent"
                type="button"
                onClick={() => {
                  setActiveOverlay(null);
                  setPrinting(true);
                  requestAnimationFrame(() =>
                    requestAnimationFrame(() => {
                      window.print();
                      window.setTimeout(() => setPrinting(false), 0);
                    })
                  );
                }}
              >
                <PrinterIcon className="size-4 text-muted-foreground" /> Print
                book PDF
              </button>
              <p className="border-t px-2 pt-2 pb-1.5 text-xs text-muted-foreground">
                Self-hosted, zero-network PDF export ships with{' '}
                <a
                  className="font-medium text-foreground underline-offset-2 hover:underline"
                  href="https://platejs.org/pricing"
                  rel="noreferrer"
                  target="_blank"
                >
                  Plate Business
                </a>
                .
              </p>
            </PopoverContent>
          </Popover>
        </div>
      </div>
      {pending && !showInlineReview && (
        <div
          className={cn(
            'flex shrink-0 items-center justify-between gap-2 border-b px-3 py-1.5 sm:hidden print:hidden',
            dark
              ? 'dark border-[#2d2a26] bg-[#181614] text-[#e8e2d7]'
              : 'bg-background'
          )}
        >
          <span className="truncate text-xs text-muted-foreground">
            Rewrite suggestion
          </span>
          <div className="flex shrink-0 items-center gap-1">
            <Button
              className="h-6 rounded-full px-2.5 text-xs"
              size="sm"
              onClick={() => {
                decideBookRewrite(editor, 'accept');
                setRewriteSession(null);
              }}
              onMouseDown={(event) => event.preventDefault()}
            >
              <CheckIcon /> Accept
            </Button>
            <Button
              className="h-6 rounded-full px-2.5 text-xs"
              size="sm"
              variant="ghost"
              onClick={() => {
                decideBookRewrite(editor, 'reject');
                setRewriteSession(null);
              }}
              onMouseDown={(event) => event.preventDefault()}
            >
              <XIcon /> Reject
            </Button>
          </div>
        </div>
      )}

      <div
        className="relative min-h-0 flex-1 overflow-hidden print:static print:overflow-visible"
        ref={stageRef}
      >
        <div
          className={cn(
            paged && !printing
              ? 'absolute top-1/2 left-1/2 print:static print:transform-none'
              : 'absolute inset-0 print:static'
          )}
          data-page-zoom={paged && !printing ? scale : 1}
          ref={bookRef}
          style={
            paged && !printing
              ? {
                  height: pageH,
                  transform: formatBookTransform(
                    scale,
                    initialCoverShiftPx(stage, spread)
                  ),
                  width: pagesWidth,
                }
              : undefined
          }
        >
          <div
            className="pointer-events-none absolute inset-0 print:hidden"
            data-slot="book-back-chrome"
          >
            {paged && !printing && !coverMode && (
              <PageStack
                activePage={activePage}
                disabled={activePage === 0}
                layers={stacks.leftLayers}
                pageCount={pageCount}
                side="left"
                width={stacks.leftWidthPx}
                onScrub={(delta) => jumpTo(activePage + delta)}
              />
            )}
            {paged && !printing && (
              <PageStack
                activePage={activePage}
                disabled={coverMode !== null || activePage >= pageCount - 1}
                layers={stacks.rightLayers}
                pageCount={pageCount}
                side="right"
                width={stacks.rightWidthPx}
                onScrub={(delta) => jumpTo(activePage + delta)}
              />
            )}
            {paged && !printing && (
              <div
                className="absolute inset-y-0 shadow-[0_24px_60px_-20px_rgb(0_0_0/0.45),0_2px_6px_rgb(0_0_0/0.12)] print:hidden"
                data-slot="book-shadow"
                style={
                  isCoverShadowConfined(stage, spread)
                    ? { left: pageW, width: pageW }
                    : { insetInline: 0 }
                }
              />
            )}
          </div>
          <div
            className={cn(
              'print:static print:h-auto print:w-auto print:overflow-visible print:opacity-100 print:[clip-path:none]',
              paged && !printing
                ? 'absolute top-0 h-(--page-h) w-(--page-w) overflow-hidden'
                : 'absolute inset-0',
              isLivePageHidden(stage, paged, printing, spread, liveLeft) &&
                'opacity-0 [clip-path:inset(50%)]'
            )}
            ref={livePageRef}
            role="presentation"
            style={
              paged && !printing
                ? ({
                    '--page-h': `${pageH}px`,
                    '--page-w': `${pageW}px`,
                    left: liveLeft,
                  } as React.CSSProperties)
                : undefined
            }
            onPointerDown={(event) => handleSpreadPointerDown(event, 'live')}
          >
            <EditorContainer
              className={cn(
                'print:static print:h-auto print:w-auto print:overflow-visible',
                paged && !printing
                  ? 'h-(--page-h) flex-none overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden'
                  : 'h-full w-full overflow-y-auto py-8'
              )}
              ref={frameRef}
              style={
                paged && !printing
                  ? { marginInline: -8, width: pageW + 16 }
                  : undefined
              }
              onScroll={(event) => {
                const frame = event.currentTarget;

                if (paged) {
                  if (Math.abs(frame.scrollTop - expectedTopRef.current) > 1) {
                    frame.scrollTop = expectedTopRef.current;
                  }
                  return;
                }

                cancelAnimationFrame(scrollRafRef.current);
                scrollRafRef.current = requestAnimationFrame(() => {
                  if (pagedRef.current) return;
                  const zoom = fitZoomRef.current > 0 ? fitZoomRef.current : 1;
                  const probe =
                    (frame.scrollTop -
                      offsetRef.current +
                      frame.clientHeight * 0.3) /
                    zoom;
                  const scrollPages = layout?.pages ?? [];
                  const atBottom =
                    frame.scrollTop + frame.clientHeight >=
                    frame.scrollHeight - 4;
                  let found = atBottom
                    ? Math.max(0, scrollPages.length - 1)
                    : 0;

                  if (!atBottom) {
                    while (
                      found + 1 < scrollPages.length &&
                      (scrollPages[found + 1]?.top ?? 0) <= probe
                    ) {
                      found += 1;
                    }
                  }
                  if (found !== activePage) setActivePage(found);
                });
              }}
            >
              <EditorContent
                aria-label={`${asset.title} by ${asset.author}`}
                className={cn(
                  'relative w-full cursor-text select-text overflow-x-hidden whitespace-pre-wrap break-words selection:bg-(--book-accent)/22 focus-visible:outline-none [print-color-adjust:exact]',
                  getBookTypeClass(compact),
                  'caret-(--book-accent)'
                )}
                disableDefaultStyles
                spellCheck={false}
              />
            </EditorContainer>
          </div>
          <div
            className="pointer-events-none absolute inset-0 print:hidden"
            data-slot="book-front-chrome"
          >
            {spread && !coverMode && !printing && (
              <div
                className={cn(
                  'pointer-events-auto absolute inset-y-0 print:hidden',
                  partnerIndex !== null && 'cursor-text'
                )}
                ref={partnerRef}
                role="presentation"
                style={{ left: pageW - liveLeft, width: pageW }}
                onPointerDown={(event) =>
                  handleSpreadPointerDown(event, 'partner')
                }
              >
                {partnerIndex === null && spreadState.spreadIndex === 0 ? (
                  <Bookplate
                    asset={asset}
                    loading={loading}
                    pending={pending}
                    onDarcy={() =>
                      darcyChapter !== undefined &&
                      jumpToBlock(darcyChapter.blockIndex)
                    }
                    onRewrite={() => {
                      const preset = BOOK_REWRITE_PRESETS[0];

                      if (preset) runRewrite(preset);
                    }}
                  />
                ) : (
                  renderFace(
                    partnerIndex,
                    liveLeft === 0 ? 'right' : 'left',
                    true
                  )
                )}
              </div>
            )}
            {paged &&
              !printing &&
              (!cover || cover.phase !== 'closed' || cover.revealed) && (
                <div
                  className={cn(
                    'pointer-events-none absolute top-0 z-[5] h-(--page-h) w-(--page-w) print:hidden',
                    cover?.phase === 'closing' &&
                      spread &&
                      liveLeft === 0 &&
                      'invisible'
                  )}
                  style={
                    {
                      '--page-h': `${pageH}px`,
                      '--page-w': `${pageW}px`,
                      left: liveLeft,
                    } as React.CSSProperties
                  }
                >
                  <RunningHead
                    chapterTitle={chapterTitleFor(activePage)}
                    hidden={openingPages.has(activePage)}
                    pageIndex={activePage}
                  />
                  {showInlineReview && (
                    <div
                      className="pointer-events-auto absolute z-20 flex items-center gap-0.5 rounded-full border border-border/80 bg-background/95 p-0.5 font-sans shadow-sm backdrop-blur-xs print:hidden"
                      data-slot="book-inline-review"
                      ref={inlineReviewRef}
                      style={{
                        left: pageGeometry.margins.left,
                        top: pageGeometry.margins.top,
                      }}
                    >
                      <Button
                        className="h-6 rounded-full px-2.5 text-xs"
                        size="sm"
                        onClick={() => {
                          decideBookRewrite(editor, 'accept');
                          setRewriteSession(null);
                        }}
                        onMouseDown={(event) => event.preventDefault()}
                      >
                        <CheckIcon /> Accept
                      </Button>
                      <Button
                        className="h-6 rounded-full px-2.5 text-xs"
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          decideBookRewrite(editor, 'reject');
                          setRewriteSession(null);
                        }}
                        onMouseDown={(event) => event.preventDefault()}
                      >
                        <XIcon /> Reject
                      </Button>
                      {rewritePageDelta !== 0 && (
                        <span className="border-s border-border/70 ps-2 pe-2.5 text-[11px] font-medium whitespace-nowrap text-(--book-accent) tabular-nums">
                          {`${rewritePageDelta > 0 ? '+' : ''}${rewritePageDelta} ${Math.abs(rewritePageDelta) === 1 ? 'page' : 'pages'}`}
                        </span>
                      )}
                    </div>
                  )}
                  {spread && <SpineShade pageIndex={activePage} />}
                </div>
              )}
            {paged && spread && !coverMode && !printing && (
              <div
                className={cn(
                  'pointer-events-none absolute inset-y-0 left-1/2 z-[6] w-px -translate-x-1/2 print:hidden',
                  dark ? 'bg-white/10' : 'bg-black/10'
                )}
              />
            )}
            {paged && !turn && !coverMode && !printing && (
              <>
                <div
                  className="pointer-events-none absolute inset-y-0 left-0 z-10 *:pointer-events-auto print:hidden"
                  style={{ width: pageW }}
                >
                  {edgeStrip('left')}
                </div>
                {getAdjacentBookTarget(activePage, pageCount, mode, 'next') !==
                  null && (
                  <div
                    className="pointer-events-none absolute inset-y-0 right-0 z-10 *:pointer-events-auto print:hidden"
                    style={{ width: pageW }}
                  >
                    {edgeStrip('right')}
                  </div>
                )}
              </>
            )}
            {paged && turn && !printing && (
              <TurnLayer
                key={turn.id}
                pageCount={pageCount}
                pageHeight={pageH}
                pageWidth={pageW}
                renderFace={renderFace}
                scale={scale}
                spread={spread}
                turn={turn}
                onSettle={(committed) => {
                  if (committed) setActivePage(turn.to);
                  dispatchStage({ type: 'settle-turn' });
                }}
              />
            )}
            {paged && cover && !printing && (
              <CoverLayer
                asset={asset}
                bookRef={bookRef}
                drag={cover.drag}
                key={`${cover.phase}:${cover.drag ? cover.drag.pointerId : 'auto'}`}
                mode={cover.phase}
                pageWidth={pageW}
                scale={scale}
                spread={spread}
                onOpenStart={() => dispatchStage({ type: 'reveal-cover' })}
                onSettle={(open) =>
                  dispatchStage({ open, type: 'settle-cover' })
                }
              />
            )}
          </div>
        </div>
      </div>

      {!spread && !coverMode && !pending && !printing && activePage === 0 && (
        <div className="flex shrink-0 items-center justify-center px-3 pt-0.5 pb-2 print:hidden">
          <Button
            className="h-9 rounded-full bg-(--book-ink) px-4 text-xs font-medium text-(--book-paper) shadow-sm hover:bg-(--book-ink)/90"
            size="sm"
            onClick={() => {
              const preset = BOOK_REWRITE_PRESETS[0];

              if (preset) runRewrite(preset);
            }}
            onMouseDown={(event) => event.preventDefault()}
          >
            <PlateAiIcon /> Rewrite Page 1 &amp; watch reflow
          </Button>
        </div>
      )}

      <ForeEdgeScrubber
        activePage={activePage}
        chapterPageIndices={chapterPageIndices}
        chapters={asset.chapters}
        dark={dark}
        describePage={describePage}
        pageCount={pageCount}
        onCommit={jumpTo}
        onStep={(direction) => flip(direction)}
      />

      <Sheet open={tocOpen} onOpenChange={setOverlayOpen('toc')}>
        <SheetContent
          className={cn('w-[380px] gap-0 p-0 sm:max-w-[380px]', dark && 'dark')}
          data-book-portal="true"
          side="left"
          onCloseAutoFocus={(event) => event.preventDefault()}
          onOpenAutoFocus={(event) => event.preventDefault()}
        >
          <SheetHeader className="border-b">
            <SheetTitle className="font-serif text-lg font-normal">
              Contents
            </SheetTitle>
            <SheetDescription className="tabular-nums">
              {`${asset.chapters.length} chapters · ${pageCount} pages · live page numbers`}
            </SheetDescription>
          </SheetHeader>
          <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
            {tocOpen &&
              asset.chapters.map((chapter, index) => {
                const page = chapterPageIndices[index] ?? 0;

                return (
                  <button
                    aria-current={
                      chapter.number === activeChapter ? 'true' : undefined
                    }
                    className="group flex w-full items-baseline gap-3 rounded-md px-2.5 py-2 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-[current=true]:bg-accent"
                    key={chapter.id}
                    type="button"
                    onClick={() => {
                      setActiveOverlay(null);
                      jumpToBlock(
                        liveChapters[index]?.blockIndex ?? chapter.blockIndex
                      );
                    }}
                  >
                    <span className="w-11 shrink-0 font-serif text-xs text-muted-foreground group-aria-[current=true]:font-medium group-aria-[current=true]:text-(--book-accent)">
                      {chapter.roman}
                    </span>
                    <span className="line-clamp-2 min-w-0 flex-1 font-serif text-[13px] leading-snug">
                      {chapter.preview.replace(/\s*(?:\.{3}|…)\s*$/u, '')}
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                      {page + 1}
                    </span>
                  </button>
                );
              })}
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}

let bookAssetPromise: Promise<BookDocumentAsset> | null = null;

function loadBookAsset(): Promise<BookDocumentAsset> {
  if (!bookAssetPromise) {
    bookAssetPromise = fetch(BOOK_ASSET_URL)
      .then((response) => {
        if (!response.ok) {
          throw new Error(`Book request failed (${response.status})`);
        }

        return response.json() as Promise<BookDocumentAsset>;
      })
      .catch((error: unknown) => {
        bookAssetPromise = null;
        throw error;
      });
  }

  return bookAssetPromise;
}

/** Live, editable 400+ page book: one paginated Plate document read as a physical spread. */
export function BookStudioWorkspace() {
  const [asset, setAsset] =
    React.useState<BookDocumentAsset>(BOOK_INITIAL_EXCERPT);
  const [loadError, setLoadError] = React.useState<string | null>(null);

  React.useEffect(() => {
    let cancelled = false;

    loadBookAsset()
      .then((loaded) => {
        if (!cancelled) setAsset(loaded);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setLoadError(
          error instanceof Error ? error.message : 'Book request failed'
        );
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const editor = useCreateEditor(
    {
      initialValue: toEditorValue(asset),
      plugins: BOOK_PLUGINS,
      userId: 'book-reader',
    },
    [asset]
  );

  return (
    <EditorRoot editor={editor}>
      <BookReader
        asset={asset}
        key={asset === BOOK_INITIAL_EXCERPT ? 'seed' : 'full'}
        loadError={loadError}
        loading={asset === BOOK_INITIAL_EXCERPT && !loadError}
      />
    </EditorRoot>
  );
}
