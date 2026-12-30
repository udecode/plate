import { cn } from 'cn';
import { isElementNode, type NodeJSON, type valueOf } from 'platejs';

const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;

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
  height: 652,
  margins: {
    bottom: 36,
    left: 22,
    right: 22,
    top: 36,
  },
  pageGap: 24,
  width: 356,
};

export const BOOK_3D_PERSPECTIVE_PX = 6000;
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

export function formatBookTransform(scale: number, shift: string): string {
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
      'Insert an expanded Victorian editorial paragraph that visibly overflows the current page onto the next page.',
    id: 'expand-reflow',
    label: 'Expand & watch reflow',
    replacement:
      'Yet no sooner had the news travelled down the lanes of Hertfordshire than every drawing-room conversation bent toward Netherfield Park. Carriages paused longer at the gate, letters grew twice their customary length, and even the quietest neighbours began calculating the distance from Longbourn to the ballroom floor. A single paragraph inserted on this page proves the entire 638-page edition is live: every line below shifts downstream in one continuous Plate document, pushing overflow onto the facing page and updating chapter page numbers automatically.',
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

export const clamp01 = (value: number): number =>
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
    liftZPx: 6 * swing,
    origin: direction === 'next' ? 'left' : 'right',
    rotateYDeg,
  };
}

/** Sample 3D front-cover pose from `openProgress` (0 closed to 1 open). */
export function sampleBookCover3D(openProgress: number): BookCoverTurn3D {
  const amount = clamp01(openProgress);
  const eased = amount - 0.1 * amount * (1 - amount);
  const rotateYDeg = lerp(0, -180, eased);
  const openDeg = -rotateYDeg;
  const swing = arch(amount);

  return {
    castShadowOpacity: 0.56 * swing,
    castShadowReachPct: 12 + 88 * (1 - openDeg / 180),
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

export function nodePlainText(node: unknown): string {
  return isElementNode(node) ? nodeText(node) : '';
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

export const PAGE_W = BOOK_PAGE_GEOMETRY.width;
export const PAGE_H = BOOK_PAGE_GEOMETRY.height;
export const COMPACT_MAX_WIDTH = 640;
export const SPREAD_MIN_WIDTH = 960;
export const TURN_MS = 340;
export const BOOK_AUTHOR_ID = 'book-studio-ai';
export const BOOK_CHANGE_ID = 'book-studio-rewrite';
export const BOOK_SERIF =
  'Georgia, "Iowan Old Style", "Palatino Linotype", serif';

// Shared by the live editable and every cloned page so both set type identically.
const BOOK_TYPE_BASE =
  'whitespace-pre-wrap break-words text-(--book-ink) [font-family:var(--book-serif)] [font-kerning:normal] [-webkit-line-break:auto] [-webkit-nbsp-mode:normal] [&_strong]:font-bold [&_p]:m-0 [&_p]:indent-[1.4em] [&_p]:hyphens-auto [&_h2]:m-0 [&_h2]:text-center [&_h2]:text-[12px] [&_h2]:font-normal [&_h2]:tracking-[0.34em] [&_h2]:text-(--book-muted) [&_h2]:uppercase [&_h2]:after:mx-auto [&_h2]:after:block [&_h2]:after:h-px [&_h2]:after:w-8 [&_h2]:after:bg-(--book-accent) [&_blockquote]:m-0 [&_blockquote]:py-0.5 [&_blockquote]:ps-7 [&_blockquote]:pe-4 [&_blockquote]:italic [&_h2+p]:indent-0';

// Inline raised initial: floated ::first-letter teleports ArrowDown from h2 in Chromium.
const BOOK_DROPCAP_CLASS =
  '[&_h2+p]:first-letter:leading-[0.8] [&_h2+p]:first-letter:text-(--book-accent)';

export const getBookTypeClass = (compact: boolean) =>
  cn(
    BOOK_TYPE_BASE,
    compact
      ? 'text-[16px] leading-[1.48] [&_h2]:pt-3 [&_h2]:pb-4 [&_h2]:after:mt-2.5 [&_h2+p]:first-letter:text-[34px] [&_p]:text-left'
      : 'text-[16px] leading-[1.54] [&_h2]:pt-5 [&_h2]:pb-5 [&_h2]:after:mt-3 [&_h2+p]:first-letter:text-[38px] [&_p]:text-justify',
    BOOK_DROPCAP_CLASS
  );

export const DIFF_COLORS: Record<BookPaperThemeId, Record<string, string>> = {
  archival: {
    '--book-del': '#a5281b',
    '--book-del-bg': 'rgb(190 40 30 / 0.09)',
    '--book-del-solid': '#f5e4dd',
    '--book-ins': '#13613d',
    '--book-ins-bg': 'rgb(20 140 80 / 0.12)',
    '--book-ins-solid': '#deeadd',
  },
  ivory: {
    '--book-del': '#b42318',
    '--book-del-bg': 'rgb(220 38 38 / 0.08)',
    '--book-del-solid': '#fceeee',
    '--book-ins': '#0f6b45',
    '--book-ins-bg': 'rgb(16 185 129 / 0.12)',
    '--book-ins-solid': '#e2f7f0',
  },
  night: {
    '--book-del': '#f0a197',
    '--book-del-bg': 'rgb(240 120 100 / 0.14)',
    '--book-del-solid': '#3a2722',
    '--book-ins': '#8fdbb2',
    '--book-ins-bg': 'rgb(80 200 140 / 0.16)',
    '--book-ins-solid': '#24362a',
  },
};

// Chapter metadata lives in `asset.chapters`; the editor holds only content.
export const toEditorValue = (asset: BookDocumentAsset) =>
  asset.nodes.map(
    ({ bookChapter: _chapter, bookChapterRoman: _roman, id: _id, ...node }) =>
      node
  );

export const valueChildren = (value: ReturnType<typeof valueOf>) =>
  Array.isArray(value) ? value : value.children;

export type RewriteHunk = {
  deleteText: string;
  end: number;
  insertText: string;
  start: number;
};

/** One word-aligned hunk: shared prefix and suffix stay, the middle is tracked. */
export function buildRewriteHunk(
  before: string,
  after: string
): RewriteHunk | null {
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
