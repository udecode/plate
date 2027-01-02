// Laws of the page solver, checked against the real code: every small document and every edit of it, long random edits
// against a composition from the start, and what paper, DOCX and Typst make of the same settings. Each law also sees a
// broken result, and a law that accepts one fails the run.
import { isDeepStrictEqual } from 'node:util';

import { exportDocx, importDocx } from 'platejs/docx';

import {
  assertCalibration,
  assertReached,
} from '../../../tooling/scripts/oracle-assertions';
import {
  compilePageChromeBrowserPrintCss,
  resolvePageHeaderFooterRoots,
} from '../src/page-chrome';
import {
  type Block,
  compose,
  dirtyPage,
  type Flow,
  headOf,
  type Page,
  skippedOf,
  type Unit,
} from '../src/pagination/compose';
import {
  decodeStoredPageSettings,
  DEFAULT_PAGE_SETTINGS,
  PAGE_PRESETS,
  projectPageSections,
  resolvePageMetrics,
} from '../src/pagination/page-settings';
import { createEditor, ParagraphPlugin } from '../src/subpaths/root';

const RULE = 13;
const GAP = 4;
const LINE = 24;
const NOTE_LINE = 18;
/** How much a page may hold above its room: browsers round heights. */
const SLACK = 0.6;
/** Two lines of a paragraph stay together on each side of a page boundary. */
const RUN = 2;

type Rooms = (page: number, section: number) => number;

/** Lines that start inside of a word that the browser broke. */
const broken = new WeakSet<Unit>();
const breakWords = (lines: readonly Unit[], from = 1, to = lines.length) => {
  for (const line of lines.slice(from, to)) broken.add(line);
};

const flowOf = (blocks: readonly Block[], room: Rooms): Flow => ({
  at: (block) => blocks[block],
  get count() {
    return blocks.length;
  },
  gap: GAP,
  joins: (block, unit, cell, line = 0) => {
    const own = blocks[block].units[unit];
    return broken.has(
      cell === undefined ? own : (own.cells?.[cell][line] ?? own)
    );
  },
  room,
  rule: RULE,
});
const linesOf = (count: number): Unit[] =>
  Array.from({ length: count }, (_, line) => ({
    bottom: (line + 1) * LINE,
    line,
    lines: count,
    top: line * LINE,
  }));
const text = (count: number, more: Partial<Block> = {}): Block => ({
  before: 0,
  height: count * LINE,
  units: linesOf(count),
  ...more,
});
/** What no page cuts: an image, or a heading that stays with the block below it. */
const solid = (height: number, more: Partial<Block> = {}): Block => ({
  before: 0,
  height,
  units: [],
  ...more,
});
/** A note that pages cut between lines, with two left on each side. */
const note = (
  id: string,
  count: number,
  unit = 0
): NonNullable<Block['notes']>[number] => ({
  cuts: Array.from(
    { length: Math.max(0, count - 3) },
    (_, i) => (i + 2) * NOTE_LINE
  ),
  height: count * NOTE_LINE,
  id,
  unit,
});
const HEAD = 32;
const PAD = 10;
/** A table with a head and one row that is taller than a page, with some lines in each of its two cells. */
const tallTable = (left: number, right: number): Block => {
  const height = PAD + Math.max(left, right) * LINE;
  return {
    before: 0,
    height: HEAD + height,
    units: [
      { bottom: HEAD, line: 0, lines: 0, top: 0 },
      {
        bottom: HEAD + height,
        cells: [linesOf(left), linesOf(right)],
        head: HEAD,
        joined: true,
        line: 0,
        lines: 0,
        pad: PAD,
        top: HEAD,
      },
    ],
  };
};
/** A table with a head and rows that pages hold. */
const table = (rows: number): Block => ({
  before: 0,
  height: HEAD + rows * 40,
  units: [
    { bottom: HEAD, line: 0, lines: 0, top: 0 },
    ...Array.from({ length: rows }, (_, i) => ({
      bottom: HEAD + (i + 1) * 40,
      head: HEAD,
      line: 0,
      lines: 0,
      top: HEAD + i * 40,
      ...(i ? {} : { joined: true }),
    })),
  ],
});

const notedOn = ({ notes }: Page) =>
  notes.reduce((sum, { height }, i) => sum + height + (i ? GAP : RULE), 0);

/** Height of the content from the start of one page to that of the next one. */
const contentOf = (flow: Flow, { start }: Page, next: Page | undefined) => {
  const end: Page['start'] = next?.start ?? { block: flow.count, unit: 0 };
  if (start.block === end.block && start.unit === end.unit) {
    if (isDeepStrictEqual(start.part, end.part)) return 0;
    if (start.part && end.part) return end.part.above;
  }
  let sum = 0;
  for (let i = start.block; i < flow.count && i <= end.block; i += 1) {
    if (i === end.block && !end.unit && !end.part) break;
    const block = flow.at(i);
    const isFirst = i === start.block;
    const skipped = isFirst ? skippedOf(block, start) : 0;
    // Space above vanishes at the start of a page, but not at that of the document.
    if (!isFirst || !(i || start.unit || start.part)) sum += block.before;
    const bottom =
      i < end.block
        ? block.height
        : (block.units[end.unit]?.top ?? block.height) + (end.part?.above ?? 0);
    sum += bottom - skipped;
  }
  return sum;
};

/** Whether a page could start with one of some lines, so that two stay together and no word is broken. */
const hasPlace = (lines: readonly Unit[]) =>
  lines.some(
    (unit) =>
      !unit.joined &&
      !broken.has(unit) &&
      (!unit.line || (unit.line >= RUN && unit.lines - unit.line >= RUN))
  );

/** Pages that ended inside of a word since they had no better place. */
let forced = 0;
/** PAG-INV-1 to PAG-INV-4: what holds for the pages of any document. */
const assertPages = (flow: Flow, pages: readonly Page[], label: string) => {
  const drawn = new Map<string, number>();
  for (const [i, page] of pages.entries()) {
    const { notes, start, used } = page;
    const next = pages[i + 1];
    const fail = (law: string, why: string): never => {
      throw new Error(`${law} ${label}: page ${i} ${why}`);
    };
    const lead = flow.at(Math.min(start.block, flow.count - 1));
    const head = start.block < flow.count ? headOf(lead, start) : 0;
    const room = flow.room(i, lead.section ?? 0);

    const content = contentOf(flow, page, next);
    if (Math.abs(content - used) > 0.01) {
      fail('PAG-INV-1', `says ${used} and lies on ${content}`);
    }
    // What no page can hold and nothing cuts has a page of its own, with blocks below it that have no height.
    const isAlone =
      !notes.length && !lead.units.length && used <= lead.before + lead.height;
    if (!isAlone && head + used + notedOn(page) > room + SLACK) {
      fail(
        'PAG-INV-1',
        `holds ${head} + ${used} + ${notedOn(page)} of ${room}`
      );
    }
    for (const { height, id } of notes) {
      drawn.set(id, (drawn.get(id) ?? 0) + height);
    }
    if (!next) continue;

    const { block, owed, part, unit } = next.start;
    const isSame =
      block === start.block &&
      unit === start.unit &&
      isDeepStrictEqual(part, start.part);
    if (block < start.block || (isSame && !notes.length)) {
      fail('PAG-INV-1', 'gets nowhere');
    }
    const below = block < flow.count ? flow.at(block) : undefined;
    const cut = unit ? below?.units[unit] : undefined;
    // A page that has no good place for its end is full.
    const isForced =
      below &&
      cut?.lines &&
      block === start.block &&
      !hasPlace(below.units.slice(start.unit + 1, unit)) &&
      head + cut.bottom - skippedOf(below, start) > room;
    if (
      cut?.lines &&
      !isForced &&
      (cut.line < RUN || cut.lines - cut.line < RUN)
    ) {
      fail('PAG-INV-2', `ends at line ${cut.line} of ${cut.lines}`);
    }
    if (cut?.joined && !part) {
      fail('PAG-INV-3', 'ends below the head of a table');
    }
    if (cut && broken.has(cut)) {
      if (isForced) forced += 1;
      else fail('PAG-INV-3', 'ends inside of a word');
    }
    if (part) {
      const { cells } = below?.units[unit] ?? {};
      if (!cells) fail('PAG-INV-3', 'cuts a row that a page holds');
      for (const [c, to] of part.from.entries()) {
        const lines = cells?.[c] ?? [];
        const from =
          block === start.block && unit === start.unit
            ? (start.part?.from[c] ?? 0)
            : 0;
        const isBroken =
          to > from && to < lines.length && broken.has(lines[to]);
        if (isBroken && hasPlace(lines.slice(from + 1, to))) {
          fail('PAG-INV-3', 'ends inside of a word of a cell');
        }
      }
    }
    if (unit || part || !below || below.breakBefore || owed.length) continue;
    if ((below.section ?? 0) !== (flow.at(block - 1).section ?? 0)) continue;
    let chain = block;
    while (chain > start.block && flow.at(chain - 1).keepWithNext) chain -= 1;
    // Headings that fill a page from its start on have no better place.
    if (chain < block && (chain > start.block || start.unit)) {
      fail('PAG-INV-4', 'ends with a heading');
    }
  }
  for (let i = 0; i < flow.count; i += 1) {
    for (const { height, id } of flow.at(i).notes ?? []) {
      if (Math.abs((drawn.get(id) ?? 0) - height) > 0.01) {
        throw new Error(
          `PAG-INV-1 ${label}: ${drawn.get(id) ?? 0} of ${height} of note ${id}`
        );
      }
    }
  }
};
/** PAG-INV-6: an edit gives the pages that a composition from the start gives. */
const assertSamePages = (
  now: readonly Page[],
  cold: readonly Page[],
  label: string
) => {
  if (!isDeepStrictEqual(now, cold)) {
    const at = cold.findIndex((page, i) => !isDeepStrictEqual(page, now[i]));
    throw new Error(`PAG-INV-6 ${label}: other pages from page ${at} on`);
  }
};

const ROOM = 6 * LINE;
const KINDS: Readonly<Record<string, Block>> = {
  H: solid(LINE, { breakBefore: true, keepWithNext: true }),
  L: text(2, { notes: [note('L', 14)] }),
  T: tallTable(9, 3),
  a: text(1),
  b: text(9),
  c: text(4),
  g: text(9),
  h: solid(2 * LINE, { keepWithNext: true }),
  i: solid(ROOM + 30),
  n: text(3, { notes: [note('n', 1, 2)] }),
  s: text(2, { section: 1 }),
  t: { ...table(4), notes: [note('t', 1, 1)] },
  w: text(9),
};
// Pages end above the broken words when they can.
breakWords(KINDS.b.units, 3);
breakWords(KINDS.w.units);
const NAMES = Object.keys(KINDS);

/** Every document of up to three blocks, and every change of one block in it. */
function runEveryDocument(name: string, room: Rooms): void {
  const known = new Map<string, readonly Page[]>();
  // One note is cited once, so a letter that comes twice has another note each time.
  const blocksOf = (word: string) =>
    Array.from(word, (letter, i): Block => {
      const { notes, ...rest } = KINDS[letter];
      return notes
        ? { ...rest, notes: notes.map((n) => ({ ...n, id: `${n.id}${i}` })) }
        : rest;
    });
  let layer = [''];
  for (let size = 1; size <= 3; size += 1) {
    layer = layer.flatMap((word) => NAMES.map((letter) => word + letter));
    for (const word of layer) {
      const flow = flowOf(blocksOf(word), room);
      const pages = compose(flow);
      assertPages(flow, pages, `${name} ${word}`);
      known.set(word, pages);
    }
  }
  let edits = 0;
  // A note of the block that moved has another name in `blocksOf`, so moved blocks keep the notes that they had.
  const check = (
    blocks: Block[],
    was: string,
    old: readonly Page[],
    at: number,
    moved: number
  ) => {
    const flow = flowOf(blocks, room);
    edits += 1;
    assertSamePages(
      compose(flow, old, dirtyPage(old, at), at, moved),
      compose(flow),
      `${name} ${was} at ${at} by ${moved}`
    );
  };
  for (const [word, old] of known) {
    for (let at = 0; at < word.length; at += 1) {
      const blocks = blocksOf(word);
      if (word.length > 1) check(blocks.toSpliced(at, 1), word, old, at, -1);
      for (const letter of NAMES) {
        const [made] = blocksOf(letter);
        const fresh = {
          ...made,
          ...(made.notes
            ? { notes: made.notes.map((n) => ({ ...n, id: `new-${n.id}` })) }
            : {}),
        };
        check(blocks.with(at, fresh), word, old, at, 0);
        if (word.length < 3) {
          check(blocks.toSpliced(at, 0, fresh), word, old, at, 1);
        }
      }
    }
  }
  console.log(
    `[PASS] [PAG-02] [PAG-09] PAG-INV-1..4 + PAG-INV-6 ${name}: ${known.size} documents, ${edits} edits`
  );
}

runEveryDocument('equal pages', () => ROOM);
runEveryDocument('left, right and sections', (page, section) =>
  section % 2 ? ROOM + 2 * LINE : ROOM + (page % 2) * LINE
);

/** 9,000 edits of long documents: cut rows, long notes, sections, chains of headings, and pages with less room. */
function runManyEdits(): void {
  let edits = 0;
  let cutNotes = 0;
  let farReach = 0;
  for (const room of [592, 912]) {
    for (const byPage of [false, true]) {
      for (const seed of [60_836, 48_879, 1_193_046]) {
        let state = seed;
        const random = (below: number) => {
          state = Math.imul(state, 1_664_525) + 1_013_904_223;
          return (state >>> 0) % below;
        };
        let serial = 0;
        const breakSome = (lines: readonly Unit[], isAll: boolean) => {
          for (const unit of lines) {
            if (unit.line && (isAll || !random(4))) broken.add(unit);
          }
        };
        const make = (section: number): Block => {
          const kind = random(12);
          const block =
            kind < 4
              ? text(1 + random(3), { keepWithNext: true })
              : kind < 7
                ? tallTable(30 + random(52), 5 + random(20))
                : kind === 10
                  ? solid(0)
                  : kind === 11 && !random(3)
                    ? solid(room + 40, { before: 8 })
                    : text(1 + random(16), { before: 8 });
          if (byPage) {
            const isAll = !random(5);
            for (const { cells, ...unit } of block.units) {
              if (cells) for (const lines of cells) breakSome(lines, isAll);
              else if (!unit.line) breakSome(block.units, isAll);
            }
          }
          return {
            ...block,
            breakBefore: !random(19),
            section,
            ...(random(3)
              ? {}
              : {
                  notes: [
                    note(
                      `n${(serial += 1)}`,
                      4 + random(66),
                      random(block.units.length || 1)
                    ),
                  ],
                }),
          };
        };
        const blocks = Array.from({ length: 76 }, (_, i) =>
          make(Math.floor(i / 14))
        );
        const flow = flowOf(
          blocks,
          (page, section) => room - ((byPage ? page : section) % 2) * 36
        );
        let old = compose(flow);
        for (let n = 0; n < 750; n += 1) {
          const at = random(blocks.length);
          const block = blocks[at];
          const { section = 0 } = block;
          const kind = random(9);
          let moved = 0;
          if (kind === 0) {
            blocks.splice(at, 0, make(section));
            moved = 1;
          } else if (kind === 1 && blocks.length > 30) {
            blocks.splice(at, 1);
            moved = -1;
          } else if (kind === 2) blocks[at] = { ...block, section: random(5) };
          else blocks[at] = make(section);
          const cold = compose(flow);
          const label = `room ${room} seed ${seed} edit ${n}`;
          assertSamePages(
            compose(flow, old, dirtyPage(old, at), at, moved),
            cold,
            label
          );
          assertPages(flow, cold, label);
          edits += 1;
          cutNotes += cold.filter(({ notes }) =>
            notes.some(({ from }) => from)
          ).length;
          farReach += cold.filter(
            ({ reach }, i) => reach > (cold[i + 1]?.start.block ?? reach)
          ).length;
          old = cold;
        }
      }
    }
  }
  assertReached('notes that pages cut', cutNotes > 1000);
  assertReached('pages that a later block ends', farReach > 1000);
  assertReached('pages that have to end inside of a word', forced > 100);
  console.log(`[PASS] PAG-INV-6 ${edits} random edits give the same pages`);
}

runManyEdits();

/** PAG-INV-5: breaks and sections start pages, and one more page above changes the room of all that follow. */
function runBreaks(): void {
  const starts = (blocks: Block[], room: Rooms = () => 592) =>
    compose(flowOf(blocks, room)).map(({ start }) => start.block);
  const got = starts([
    text(1),
    text(1, { breakBefore: true }),
    text(1),
    text(1, { section: 1 }),
    solid(0, { breakBefore: true, section: 1 }),
    text(1, { section: 1 }),
  ]);
  if (got.join(',') !== '0,1,3,4') {
    throw new Error(`PAG-INV-5 pages start with blocks ${got.join(',')}`);
  }

  // Right pages have 36 pixels less. A page that moves to the other side cannot stay as it was.
  const rooms: Rooms = (page) => 592 - (page % 2) * 36;
  const blocks = [text(1), text(1), text(23), text(1), text(1)].map(
    (block, i) => (i === 1 || i === 2 ? { ...block, breakBefore: true } : block)
  );
  const flow = flowOf(blocks, rooms);
  const before = compose(flow);
  blocks[0] = text(28);
  const cold = compose(flow);
  assertReached('one more page above', cold.length > before.length);
  assertSamePages(
    compose(flow, before, dirtyPage(before, 0), 0),
    cold,
    'one more page above'
  );
  assertPages(flow, cold, 'one more page above');
  console.log('[PASS] PAG-INV-5 breaks, sections, left and right pages');
}

runBreaks();

/** PAG-INV-7: the cost of a long note grows with its lines and the pages it takes, not with both at once. */
function runLongNotes(): void {
  const readsOf = (count: number) => {
    let reads = 0;
    const { cuts: ends = [], ...long } = note('long', count);
    const cuts = new Proxy(ends, {
      get(target, key, self) {
        if (typeof key === 'string' && /^\d+$/.test(key)) reads += 1;
        return Reflect.get(target, key, self);
      },
    });
    const flow = flowOf(
      [text(3, { notes: [{ ...long, cuts }] }), text(2)],
      () => 592
    );
    const pages = compose(flow);
    assertPages(flow, pages, `note of ${count} lines`);
    return { pages: pages.length, reads };
  };
  const [short, long] = [readsOf(2000), readsOf(20_000)];
  assertReached('a note on hundreds of pages', long.pages > 500);
  const grown = long.reads / short.reads;
  if (grown > 15) {
    throw new Error(
      `PAG-INV-7 ten times the lines read ${grown.toFixed(1)} times the cuts`
    );
  }

  // An edit reads the blocks near it, and stops where the old pages go on.
  const blocks = Array.from({ length: 10_000 }, () => text(3));
  const flow = flowOf(blocks, () => 592);
  const old = compose(flow);
  let asked = 0;
  const counted: Flow = {
    ...flow,
    at: (i) => {
      asked += 1;
      return blocks[i];
    },
  };
  const at = 5000;
  blocks[at] = text(5);
  const now = compose(counted, old, dirtyPage(old, at), at);
  assertSamePages(now, compose(flow), 'one edit in 10,000 blocks');
  blocks[at] = { ...text(3) };
  asked = 0;
  compose(counted, old, dirtyPage(old, at), at);
  // Each page that stays is asked for its section once.
  if (asked > old.length + 100) {
    throw new Error(
      `PAG-INV-7 an edit that moves nothing read ${asked} blocks`
    );
  }
  console.log(
    `[PASS] PAG-INV-7 ${long.pages} pages of one note with ${grown.toFixed(1)}x reads for 10x lines`
  );
}

runLongNotes();

/** PAG-INV-8: DOCX keeps page breaks, and rows that stay whole. */
async function runExports(): Promise<void> {
  const { PageFlowPlugin } =
    await import('../src/features/basic-styles/page-flow');
  const { TablePlugin } = await import('../src/features/table');
  const { parseStrictZipArchive } =
    await import('../src/docx/internal/zipCodec.internal');

  const plugins = [ParagraphPlugin, PageFlowPlugin, TablePlugin];
  const editor = createEditor({
    initialValue: [
      {
        children: [{ text: 'Before break' }],
        pageBreakAfter: true,
        type: 'paragraph',
      },
      {
        children: [
          {
            children: [
              {
                children: [{ children: [{ text: 'A1' }], type: 'paragraph' }],
                type: 'tableCell',
              },
            ],
            keepLinesTogether: true,
            type: 'tableRow',
          },
        ],
        type: 'table',
      },
    ],
    plugins,
  });
  const exported = await exportDocx(editor, {
    projection: 'accepted',
    title: 'Flow parity',
  });
  if (!exported.ok) {
    throw new Error(
      `PAG-INV-8 DOCX export: ${JSON.stringify(exported.diagnostics)}`
    );
  }
  const { entries } = parseStrictZipArchive(
    new Uint8Array(await exported.blob.arrayBuffer()),
    { strict: false }
  );
  const body = entries.find(({ filename }) => filename === 'word/document.xml');
  const xml = body ? new TextDecoder().decode(await body.getData()) : '';
  for (const tag of ['<w:cantSplit/>', '<w:br w:type="page"/>']) {
    if (!xml.includes(tag)) {
      throw new Error(`PAG-INV-8 DOCX export has no ${tag}`);
    }
  }
  const imported = await importDocx(exported.blob, { plugins });
  if (!imported.ok) {
    throw new Error(
      `PAG-INV-8 DOCX import: ${JSON.stringify(imported.diagnostics)}`
    );
  }
  const [first] = imported.document.children as Array<{
    children?: Array<{ text?: string }>;
    pageBreakAfter?: boolean;
  }>;
  const row = (
    imported.document.children as Array<{
      children?: Array<{ keepLinesTogether?: boolean }>;
      type?: string;
    }>
  ).find(({ type }) => type === 'table')?.children?.[0];
  if (
    first?.pageBreakAfter !== true ||
    first.children?.some(({ text: own }) => own?.includes('\n')) ||
    row?.keepLinesTogether !== true
  ) {
    throw new Error(
      `PAG-INV-8 DOCX import: ${JSON.stringify(imported.document.children)}`
    );
  }

  console.log('[PASS] PAG-INV-8 DOCX keeps breaks and whole rows');
}

await runExports();

/** PAG-INV-9: paper sizes, sections that go on with the headers of the one before, and page numbers that start again. */
function runSettings(): void {
  const { length: sizes }: readonly string[] = PAGE_PRESETS;
  if (sizes !== 11) throw new Error(`PAG-INV-9 ${sizes} paper sizes`);
  for (const preset of PAGE_PRESETS) {
    const decoded = decodeStoredPageSettings({
      footerMarginPx: 32,
      headerMarginPx: 28,
      margins: 72,
      preset,
    });
    if (decoded?.preset !== preset) {
      throw new Error(`PAG-INV-9 ${preset} is not read`);
    }
    const { pageHeight, pageWidth } = resolvePageMetrics(decoded, 24);
    if (pageWidth < 400 || pageHeight < 700) {
      throw new Error(`PAG-INV-9 ${preset} is ${pageWidth} by ${pageHeight}`);
    }
  }

  const unlinked = projectPageSections(
    { ...DEFAULT_PAGE_SETTINGS, headerRoots: { default: 'header:default' } },
    [
      {
        blockIndex: 5,
        override: {
          linkHeaderToPrevious: false,
          orientation: 'landscape',
          preset: 'legal',
        },
      },
    ]
  );
  if (
    unlinked.length !== 2 ||
    unlinked[0].headerRoots?.default !== 'header:default' ||
    unlinked[1].headerRoots !== undefined
  ) {
    throw new Error(`PAG-INV-9 unlinked header: ${JSON.stringify(unlinked)}`);
  }
  const sectionCss = compilePageChromeBrowserPrintCss({
    pageSettings: { ...DEFAULT_PAGE_SETTINGS, sections: unlinked },
  });
  for (const part of [
    '@page editor-sec-1',
    'legal landscape',
    '[data-editor-page-section="1"]',
  ]) {
    if (!sectionCss.includes(part)) {
      throw new Error(`PAG-INV-9 print CSS has no ${part}`);
    }
  }

  const letter = { margins: 20, preset: 'letter' as const };
  const linked = {
    ...letter,
    headerRoots: { default: 'doc' },
    sections: [
      { ...letter, pageNumbering: { startAt: 9 } },
      {
        ...letter,
        headerRoots: { default: 'own' },
        linkHeaderToPrevious: false,
      },
      { ...letter, pageNumbering: { startAt: 5 } },
    ],
  };
  const projected = projectPageSections(linked, []);
  const resolved = resolvePageHeaderFooterRoots({
    pageIndex: 2,
    pageSettings: linked,
    section: linked.sections[2],
    sectionIndex: 2,
    sectionPageIndex: 0,
  });
  if (
    projected[0]?.pageNumbering?.startAt !== 9 ||
    projected[2]?.headerRoots?.default !== 'own' ||
    resolved.headerRoot !== 'own'
  ) {
    throw new Error(
      `PAG-INV-9 linked header: ${JSON.stringify(projected)} ${resolved.headerRoot}`
    );
  }
  const counter =
    ':not([data-editor-page-section="2"] ~ [data-editor-page-section="2"])';
  if (
    !compilePageChromeBrowserPrintCss({ pageSettings: linked }).includes(
      counter
    )
  ) {
    throw new Error(
      'PAG-INV-9 each block of a section starts its numbers again'
    );
  }

  const partial = {
    ...letter,
    differentFirstPage: true,
    headerRoots: { default: 'doc' },
    sections: [{ ...letter, headerRoots: { first: 'first' } }],
  };
  const headers = [0, 1].map(
    (page) =>
      resolvePageHeaderFooterRoots({
        pageIndex: page,
        pageSettings: partial,
        section: partial.sections[0],
        sectionIndex: 0,
        sectionPageIndex: page,
      }).headerRoot
  );
  if (headers.join(',') !== 'first,doc') {
    throw new Error(`PAG-INV-9 headers of a first page: ${headers.join(',')}`);
  }
  console.log('[PASS] [PAG-07] PAG-INV-9 paper sizes, sections and numbers');
}

runSettings();

/** Each law sees a result that breaks it. */
function runCalibrations(): void {
  const blocks = [
    text(4),
    solid(2 * LINE, { keepWithNext: true }),
    text(9, { notes: [note('n', 9, 1)] }),
    table(9),
  ];
  const flow = flowOf(blocks, () => ROOM);
  const pages = compose(flow);
  assertPages(flow, pages, 'as it is');
  const edit = (page: number, change: (was: Page) => Page) =>
    pages.with(page, change(pages[page]));
  const startAt = (block: number, unit: number) => (was: Page) => ({
    ...was,
    start: { block, owed: [], unit },
  });
  const wrong: ReadonlyArray<
    readonly [name: string, law: string, pages: readonly Page[]]
  > = [
    ['a page is missing', 'PAG-INV-1', pages.toSpliced(1, 1)],
    ['a note is missing', 'PAG-INV-1', pages.map((p) => ({ ...p, notes: [] }))],
  ];
  for (const [name, law, made] of wrong) {
    assertCalibration(name, law, () => assertPages(flow, made, name));
  }

  /** The same pages in a flow where they are wrong. */
  const law = (name: string, id: string, own: Block[], made: Page[]) =>
    assertCalibration(name, id, () =>
      assertPages(
        flowOf(own, () => ROOM),
        made,
        name
      )
    );
  const pageAt = (block: number, unit: number, used: number): Page => ({
    notes: [],
    reach: block,
    room: ROOM,
    section: 0,
    start: { block, owed: [], unit },
    used,
  });
  law(
    'a page that is too full',
    'PAG-INV-1',
    [text(9)],
    [pageAt(0, 0, 9 * LINE)]
  );
  law(
    'one line alone on a page',
    'PAG-INV-2',
    [text(7)],
    [pageAt(0, 0, 6 * LINE), pageAt(0, 6, LINE)]
  );
  law(
    'a head without its first row',
    'PAG-INV-3',
    [table(2)],
    [pageAt(0, 0, HEAD), pageAt(0, 1, 80)]
  );
  const words = text(9);
  breakWords(words.units, 5);
  law(
    'a page that ends inside of a word',
    'PAG-INV-3',
    [words],
    [pageAt(0, 0, 6 * LINE), pageAt(0, 6, 3 * LINE)]
  );
  const word = text(9);
  breakWords(word.units);
  law(
    'a word that leaves a page empty',
    'PAG-INV-3',
    [word],
    [pageAt(0, 0, 3 * LINE), pageAt(0, 3, 6 * LINE)]
  );
  law(
    'a heading at the end of a page',
    'PAG-INV-4',
    [text(4), solid(2 * LINE, { keepWithNext: true }), text(1)],
    [pageAt(0, 0, 6 * LINE), pageAt(2, 0, LINE)]
  );
  assertCalibration('old pages after an edit', 'PAG-INV-6', () =>
    assertSamePages(edit(1, startAt(2, 4)), pages, 'old pages')
  );
  console.log(`[PASS] ${wrong.length + 7} broken results are found`);
}

runCalibrations();
console.log('ALL PAGINATION SOLVER INVARIANTS PASSED (9 laws)');
