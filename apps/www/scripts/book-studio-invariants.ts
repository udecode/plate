import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { GlobalRegistrator } from '@happy-dom/global-registrator';

import type {
  BookChapterMeta,
  BookStageAction,
  BookStageState,
} from '../src/registry/components/editor/book-studio';

// React looks for a DOM when it loads.
GlobalRegistrator.register({ url: 'http://localhost/' });
const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const {
  BOOK_PAGE_GEOMETRY,
  BookStudioWorkspace,
  buildScrubberChapterTicks,
  computeBookPageSlices,
  findPageIndexForBlock,
  getAdjacentBookTarget,
  INITIAL_BOOK_STAGE,
  initialCoverShiftPx,
  isCoverShadowConfined,
  isLivePageHidden,
  leafWidthOf,
  reduceBookStage,
  resolveBookSpread,
  resolveScrubberPageIndex,
} = await import('../src/registry/components/editor/book-studio');

const light = process.argv.includes('--light');
const BOOK_STUDIO_PATHS = [
  resolve(import.meta.dir, '../src/registry/components/editor/book-studio.tsx'),
  resolve(
    import.meta.dir,
    '../src/registry/components/editor/book-studio-model.ts'
  ),
  resolve(
    import.meta.dir,
    '../src/registry/components/editor/book-studio-mirror.tsx'
  ),
] as const;

type Violation = {
  caseId: string;
  detail: string;
  fix: string;
  law: string;
};

const violations: Violation[] = [];
let casesChecked = 0;

const check = (
  law: string,
  caseId: string,
  condition: boolean,
  detail: string,
  fix: string
) => {
  casesChecked += 1;
  if (!condition) {
    violations.push({ caseId, detail, fix, law });
  }
};

// 1. Exhaustive stage state-machine and visual-invariant verification.
const sampleTurn = {
  direction: 'next' as const,
  drag: null,
  from: 0,
  id: 1,
  to: 1,
};
const sampleDrag = { pointerId: 7, startX: 240 };

const stageSeeds: readonly BookStageState[] = [
  INITIAL_BOOK_STAGE,
  { kind: 'turning', turn: sampleTurn },
  { drag: null, kind: 'cover', phase: 'closed', revealed: false },
  { drag: null, kind: 'cover', phase: 'closed', revealed: true },
  { drag: null, kind: 'cover', phase: 'opening', revealed: true },
  { drag: null, kind: 'cover', phase: 'closing', revealed: false },
  { drag: sampleDrag, kind: 'cover', phase: 'closing', revealed: false },
];

const stageActions: readonly BookStageAction[] = [
  { type: 'reset' },
  { turn: sampleTurn, type: 'start-turn' },
  { type: 'settle-turn' },
  { type: 'open-cover' },
  { type: 'close-cover' },
  { drag: sampleDrag, type: 'close-cover' },
  { type: 'reveal-cover' },
  { open: true, type: 'settle-cover' },
  { open: false, type: 'settle-cover' },
];

for (const seed of stageSeeds) {
  for (const action of stageActions) {
    const next = reduceBookStage(seed, action);
    const id = `${seed.kind}:${seed.kind === 'cover' ? seed.phase : 'none'}->${action.type}`;

    check(
      'stage-reset-clears-shift',
      id,
      next.kind !== 'idle' ||
        (!isCoverShadowConfined(next, true) &&
          initialCoverShiftPx(next, true) === '0px' &&
          !isLivePageHidden(next, true, false)),
      `Idle stage leaked cover shadow/shift/visibility (${JSON.stringify(next)})`,
      'Ensure INITIAL_BOOK_STAGE has unconfined shadow, 0px shift, and visible live page.'
    );

    check(
      'cover-shadow-confined',
      id,
      next.kind !== 'cover' || isCoverShadowConfined(next, true),
      `Cover stage (${JSON.stringify(next)}) failed to confine spread shadow to right page half [plate-private#425].`,
      'Confine [data-slot="book-shadow"] whenever spread && stage.kind === "cover".'
    );

    check(
      'cover-shift-consistent',
      id,
      next.kind !== 'cover' ||
        (next.phase === 'closing'
          ? initialCoverShiftPx(next, true) === '0px'
          : initialCoverShiftPx(next, true) ===
            `${-leafWidthOf(BOOK_PAGE_GEOMETRY.width, true) / 2}px`),
      `Cover shift mismatch for ${JSON.stringify(next)}.`,
      'Keep --cover-shift centered on closed/opening cover and 0px on closing/idle.'
    );

    check(
      'printing-never-hides-live-page',
      id,
      !isLivePageHidden(next, true, true),
      `Live page was hidden while printing in stage ${JSON.stringify(next)}.`,
      'Always keep live page visible when printing is true.'
    );
  }
}

// 2. Spread pairing, navigation, and scrubber invariants across small and full-novel page counts.
const pageCounts = light
  ? [1, 2, 3, 12, 401]
  : [1, 2, 3, 4, 11, 12, 199, 400, 701];

for (const pageCount of pageCounts) {
  for (let p = 0; p < pageCount; p += Math.max(1, Math.floor(pageCount / 13))) {
    const spread = resolveBookSpread(p, pageCount);

    check(
      'spread-verso-recto-parity',
      `spread:${pageCount}:${p}`,
      p === 0
        ? spread.leftPageIndex === null && spread.rightPageIndex === 0
        : spread.leftPageIndex !== null &&
            spread.leftPageIndex % 2 === 1 &&
            (spread.rightPageIndex === null ||
              spread.rightPageIndex === spread.leftPageIndex + 1),
      `Invalid spread pairing for page ${p}/${pageCount}: ${JSON.stringify(spread)}`,
      'Keep page 0 paired with half-title and odd 0-based indices on the left verso face.'
    );
  }

  check(
    'scroll-never-closes-cover',
    `scroll-prev-0:${pageCount}`,
    getAdjacentBookTarget(0, pageCount, 'scroll', 'prev', false) === null,
    'Scroll mode prev on page 0 attempted to close a cover.',
    'Return null for prev on page 0 in scroll mode.'
  );

  check(
    'scrubber-endpoints',
    `scrubber:${pageCount}`,
    resolveScrubberPageIndex(0, pageCount) === 0 &&
      resolveScrubberPageIndex(1, pageCount) === pageCount - 1,
    `Scrubber endpoints failed for pageCount=${pageCount}`,
    'Ensure ratio 0 hits page 0 and ratio 1 hits pageCount - 1.'
  );
}

// 3. Introspector-backed slice parity on a 2,277-block book.
const TOTAL_BLOCKS = 2277;
const BLOCKS_PER_PAGE = 6;
const TOTAL_PAGES = Math.ceil(TOTAL_BLOCKS / BLOCKS_PER_PAGE);
const blockPages = new Array<number>(TOTAL_BLOCKS);
const blockEndPages = new Array<number>(TOTAL_BLOCKS);

for (let i = 0; i < TOTAL_BLOCKS; i += 1) {
  const startP = Math.floor(i / BLOCKS_PER_PAGE);
  // Every 50th block straddles into the next page.
  const endP = i % 50 === 0 && startP + 1 < TOTAL_PAGES ? startP + 1 : startP;

  blockPages[i] = startP;
  blockEndPages[i] = endP;
}

const chapters: BookChapterMeta[] = Array.from({ length: 61 }, (_, idx) => ({
  blockIndex: Math.min(TOTAL_BLOCKS - 1, idx * 37),
  id: `chapter-${idx + 1}`,
  number: idx + 1,
  preview: `Chapter ${idx + 1}`,
  roman: `${idx + 1}`,
  title: `Chapter ${idx + 1}`,
  wordCount: 2000,
}));

const { chapterPageIndices, slices } = computeBookPageSlices(
  blockPages,
  TOTAL_PAGES,
  chapters,
  blockEndPages
);

check(
  'chapter-page-index-parity',
  'chapters-61',
  chapterPageIndices.length === 61 &&
    chapters.every(
      (ch, i) => chapterPageIndices[i] === blockPages[ch.blockIndex]
    ),
  'Chapter page indices drifted from LayoutIntrospector blockPages.',
  'Map each chapter blockIndex directly through blockPages.'
);

const ticks = buildScrubberChapterTicks(
  chapters,
  chapterPageIndices,
  TOTAL_PAGES
);

check(
  'scrubber-ticks-monotone',
  'ticks-61',
  ticks.length === 61 &&
    ticks.every(
      (tick, i) => i === 0 || tick.percent >= (ticks[i - 1]?.percent ?? 0)
    ),
  'Scrubber chapter tick percentages are not monotone.',
  'Keep chapter ticks ordered monotonically across pageCount.'
);

for (let b = 0; b < TOTAL_BLOCKS; b += light ? 29 : 5) {
  const found = findPageIndexForBlock(slices, b);

  check(
    'find-page-for-block-exact',
    `block:${b}`,
    found === blockPages[b],
    `findPageIndexForBlock(${b}) returned ${found}, expected ${blockPages[b]}.`,
    'Keep findPageIndexForBlock aligned with computeBookPageSlices.'
  );
}

// 4. What the turning leaf copies, counted in real turns of the whole novel. Text has no height here, so a page is one of
// the 61 chapters and holds more blocks than in a browser.
const MAX_STILL_NODES = 256;
const book = readFileSync(
  resolve(import.meta.dir, '../public/books/pride-and-prejudice.json'),
  'utf-8'
);

globalThis.fetch = Object.assign(() => Promise.resolve(new Response(book)), {
  preconnect: () => {},
});
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
for (const [name, value] of Object.entries({
  clientHeight: 900,
  clientWidth: 1200,
  offsetHeight: 900,
  offsetWidth: 1200,
})) {
  Object.defineProperty(HTMLElement.prototype, name, {
    configurable: true,
    get: () => value,
  });
}
const container = document.body.appendChild(document.createElement('div'));
const root = createRoot(container);
const rest = (ms: number) => act(() => Bun.sleep(ms));
const pageLabel = () =>
  container.textContent?.match(/p\. (\d+) of (\d+)/)?.slice(1) ?? [];

act(() => root.render(createElement(BookStudioWorkspace)));
for (let i = 0; i < 100 && pageLabel()[1] !== '61'; i += 1) await rest(20);

for (let turn = 1; turn <= (light ? 1 : 3); turn += 1) {
  const [before] = pageLabel();
  act(() =>
    [...container.querySelectorAll<HTMLElement>('[aria-label="Next page"]')]
      .at(-1)
      ?.click()
  );
  // A page that the live frame turns to is copied in the next frame.
  await rest(40);
  const copied = Array.from(
    container.querySelectorAll('[data-book-still]'),
    (still) => still.querySelectorAll('*').length
  );

  check(
    'turn-copies-rows-in-sight',
    `turn:${turn}`,
    copied.length >= 2 &&
      copied.every((count) => count > 0 && count <= MAX_STILL_NODES),
    `Turning from p. ${before} of ${pageLabel()[1]} copied ${copied.join(' and ') || 'no'} nodes, expected two or more faces of 1 to ${MAX_STILL_NODES} each from the ${TOTAL_BLOCKS}-block book.`,
    'Keep virtual={BOOK_ROWS} on PlateView so that PageStill copies the rows in sight and not the book.'
  );
  // The leaf settles by itself.
  await rest(500);
}
act(() => root.unmount());

// 5. Structural single-authority guards across all book-studio modules.
const source = BOOK_STUDIO_PATHS.map((filePath) =>
  readFileSync(filePath, 'utf-8')
).join('\n');

check(
  'single-pagination-authority',
  'uses-layout-introspector',
  source.includes('useLayoutIntrospector'),
  'book-studio.tsx must read block->page placement from useLayoutIntrospector().',
  'Consume useLayoutIntrospector() from platejs/pagination/react instead of DOM offsetTop scans.'
);

check(
  'no-editable-mutation-observer',
  'zero-mutation-observer',
  !source.includes('new MutationObserver('),
  'book-studio.tsx re-introduced a MutationObserver over the editable DOM.',
  'Drive caret and page updates from usePageLayout/useLayoutIntrospector and editor.subscribe.'
);

check(
  'live-spread',
  'both-pages-are-the-editor',
  source.includes("spread={spread && 'cover'}") &&
    source.includes('spreadKeys()') &&
    source.includes('<PaginationContent') &&
    (source.match(/<PlateView\b/g) ?? []).length === 1,
  'Both pages of a Book Studio spread must be the one live PlateView inside PaginationContent.',
  "Pass spread={spread && 'cover'} to PaginationContent, keep spreadKeys() in the plugins, and mount one PlateView."
);

check(
  'virtual-book',
  'only-rows-in-sight',
  source.includes('pagedRows(') && source.includes('virtual={'),
  'Book Studio draws all 2,277 blocks of the book instead of the rows in sight.',
  'Pass pagedRows() as virtual to PlateView.'
);

check(
  'native-hit-testing',
  'browser-owns-the-pointer',
  !/caret(?:PositionFromPoint|RangeFromPoint)|elementsFromPoint/.test(source) &&
    source.includes('.pageOfPoint('),
  'Book Studio works out text positions from pointer coordinates of its own.',
  'Leave presses and drags to the live view, and ask introspector.pageOfPoint for the page of the caret.'
);

check(
  'no-plate-api-duplicates',
  'reuses-point-and-node-api',
  !source.includes('function comparePoints(') &&
    !source.includes('function extractNodePlainText('),
  'book-studio.tsx duplicated comparePoints or extractNodePlainText.',
  'Keep point comparison and plain text extraction concise and deduplicated.'
);

check(
  'single-stage-reducer',
  'no-scattered-cover-states',
  source.includes('React.useReducer(\n    reduceBookStage') ||
    source.includes('React.useReducer(reduceBookStage'),
  'book-studio.tsx must manage turn and cover state through reduceBookStage.',
  'Use reduceBookStage discriminated union instead of scattered turn/cover booleans.'
);

check(
  'no-inherited-cover-recalc',
  'direct-book-transform-and-non-inherited-hide',
  !source.includes("'--cover-shift'") &&
    !source.includes('var(--cover-shift)') &&
    !source.includes("'pointer-events-none invisible'") &&
    source.includes('opacity-0 [clip-path:inset(50%)]'),
  'book-studio.tsx mutates inherited CSS properties (--cover-shift or visibility/pointer-events) on an ancestor of the full-book editor DOM [plate-private#452].',
  'Write bookRef.style.transform directly and hide livePageRef with non-inherited opacity-0 + clip-path:inset(50%) instead of inherited custom properties or visibility/pointer-events.'
);

check(
  'live-page-sibling-isolation',
  'stable-book-stage-slots',
  source.includes('data-slot="book-back-chrome"') &&
    source.includes('data-slot="book-front-chrome"'),
  'livePageRef must sit between stable book-back-chrome and book-front-chrome containers so mounting/unmounting cover or page chrome never triggers sibling-selector style recalculation across all book blocks [plate-private#452].',
  'Wrap dynamic back chrome (PageStack, book-shadow) in data-slot="book-back-chrome" and dynamic front overlays (Bookplate, RunningHead, edges, TurnLayer, CoverLayer) in data-slot="book-front-chrome".'
);

check(
  'shared-title-page-actions',
  'single-cta-component',
  source.includes('function BookTitlePageActions(') &&
    source.includes('<BookTitlePageActions'),
  'Book Studio live title page and flip-proxy buttons must share BookTitlePageActions so styling/copy cannot drift.',
  'Render both live and inert title-page CTA buttons through BookTitlePageActions.'
);

check(
  'no-floated-dropcap-first-letter',
  'non-floated-chapter-initial',
  !/first-letter:float-|first-letter:\[initial-letter|\binitial-letter\b/.test(
    source
  ),
  'Book Studio applies floated ::first-letter or initial-letter onto the live contenteditable root, which teleports ArrowDown from h2 to the end of the book in Chromium [plate-private#613].',
  'Style chapter opening initials inline (without float or initial-letter on ::first-letter) in BOOK_DROPCAP_CLASS.'
);

if (violations.length > 0) {
  for (const v of violations) {
    console.error(
      `[book-studio-invariants:${v.law}] (${v.caseId})\n  ${v.detail}\n  Fix: ${v.fix}`
    );
  }
  process.exit(1);
}

console.log(
  `book-studio-invariants: ok (${casesChecked} checks, ${TOTAL_BLOCKS} blocks${light ? ', light' : ''})`
);
