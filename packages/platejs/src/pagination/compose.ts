// Puts blocks on pages. It knows heights and nothing else: no document, no DOM, no styles.
import { sameJson } from '../core/json';

/** Something that a page boundary cannot cut: a line of text, an image, a row of a table. */
export interface Unit {
  /** Edges from the top of the block, as if it lay on one page. */
  readonly top: number;
  readonly bottom: number;
  /** Which line of its paragraph this is, and how many there are. Both 0 for anything else. */
  readonly line: number;
  readonly lines: number;
  /** A page does not start here, as below the head of a table. */
  readonly joined?: boolean | undefined;
  /** Height that repeats on top of a page that starts here. */
  readonly head?: number;
  /** Only for a table row that no page can hold: the lines of each cell, from the top of its text. Pages cut it. */
  readonly cells?: ReadonlyArray<readonly Unit[]> | undefined;
  /** Space above and below the text of its cells. */
  readonly pad?: number;
}
interface Note {
  readonly id: string;
  readonly height: number;
  /** The unit that cites it. */
  readonly unit: number;
  /** Where a page may cut it, from its top. Only a note that no page can hold is cut. */
  readonly cuts?: readonly number[];
  /** How much of it lies on the pages before. */
  readonly from?: number;
}
export interface Block {
  readonly height: number;
  /** Space between this block and the one before it on the same page. */
  readonly before: number;
  /** Empty when nothing may cut it. */
  readonly units: readonly Unit[];
  readonly keepWithNext?: boolean;
  /** Starts a page. `'column'` goes on in the next column of the same sheet when there is one. */
  readonly breakBefore?: boolean | 'column' | undefined;
  readonly notes?: readonly Note[];
  readonly section?: number;
}
/** How far the pages before got into a table row that a page cuts. */
export interface Part {
  /** Lines of each cell that lie on the pages before. */
  readonly from: readonly number[];
  /** Height of the row on the page before this one. */
  readonly above: number;
}
/** Where a page starts: a block, and how many of its units lie on the pages before. */
export interface Start {
  readonly block: number;
  readonly unit: number;
  /** Notes that found no room on the page that cites them. */
  readonly owed: readonly Note[];
  readonly part?: Part | undefined;
  /** The page has room for notes only. The text it would start with, and the head above that, come on a later one. */
  readonly isBare?: boolean;
}
export interface Page {
  readonly start: Start;
  readonly section: number;
  /** Height for content and notes when the page was made. Another one makes another page. */
  readonly room: number;
  /** Height that content takes, without notes. */
  readonly used: number;
  readonly notes: readonly Note[];
  /**
   * The last block that had a say in where this page ends. It can lie pages behind it: a block that did not fit sends
   * the headings above it along, and those can fill a page of their own.
   */
  readonly reach: number;
}
export interface Flow {
  readonly count: number;
  at(block: number): Block;
  /** Height for content and notes on a page. */
  room(page: number, section: number): number;
  /**
   * Whether the browser broke a word above a line of a block, or of a cell in it. A page starts there only when it has
   * no better place. It is asked of lines that a page can start with, since the answer has to be read.
   */
  joins?(block: number, unit: number, cell?: number, line?: number): boolean;
  /** Height of the line above the first note, and the space between two of them. */
  readonly rule: number;
  readonly gap: number;
}
const FIRST: Start = { block: 0, unit: 0, owed: [] };
/** Lines of one paragraph that stay together at the end and at the start of a page. */
const RUN = 2;
const EPSILON = 0.51;
const NONE: readonly Note[] = [];

/** Whether two pages start in the same way. `isBare` is not in it: the page finds that out by itself. */
const sameStart = (a: Start, b: Start, moved: number) =>
  a.block === b.block + moved &&
  a.unit === b.unit &&
  sameJson(a.part, b.part) &&
  sameJson(a.owed, b.owed);

/** Height that repeats on top of a page. */
export const headOf = ({ units }: Block, { unit, part, isBare }: Start) =>
  !isBare && (unit || part) ? (units[unit]?.head ?? 0) : 0;
/** The first of some things in order that is over a limit. */
export const over = <T>(list: readonly T[], isOver: (each: T) => boolean) => {
  let low = 0;
  let high = list.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (isOver(list[mid])) high = mid;
    else low = mid + 1;
  }
  return low;
};

export const mayCut = ({ line, lines, joined }: Unit) =>
  !joined && (line === 0 || (line >= RUN && lines - line >= RUN));

/** Height of a cut row from some lines of its cells to others, or to the end. */
const heightOf = (
  { cells = [], pad = 0 }: Unit,
  from: readonly number[],
  to?: readonly number[]
) =>
  pad +
  Math.max(
    ...cells.map((lines, i) => {
      const end = to ? to[i] : lines.length;
      return end > from[i] ? lines[end - 1].bottom - lines[from[i]].top : 0;
    })
  );
/** Height of a block that lies on the pages before one that starts with the rest of it. */
export const skippedOf = (
  { units }: Block,
  { unit, part }: Pick<Start, 'unit' | 'part'>
) =>
  part
    ? units[unit].bottom - heightOf(units[unit], part.from)
    : unit
      ? units[unit].top
      : 0;
/** The lines of each cell that fit a height. Null when no cell gets on. */
const cutRow = (
  { cells = [], pad = 0 }: Unit,
  from: readonly number[],
  room: number,
  must: boolean | undefined,
  joins: (cell: number, line: number) => boolean | undefined
) => {
  const to = cells.map((lines, i) => {
    const start = from[i];
    let end = start;
    while (
      end < lines.length &&
      lines[end].bottom - lines[start].top + pad <= room + EPSILON
    ) {
      end += 1;
    }
    const full = end;
    while (
      end > start &&
      lines[end] &&
      (!mayCut(lines[end]) || joins(i, end))
    ) {
      end -= 1;
    }
    return must && end === start && start < lines.length
      ? Math.max(full, end + 1)
      : end;
  });
  // A row starts only where each of its cells does.
  if (
    !must &&
    from.every((n) => !n) &&
    to.some((end, i) => !end && cells[i].length)
  ) {
    return null;
  }
  return to.some((end, i) => end > from[i]) ? to : null;
};

/** The first page that a change of a block can make another one. */
export function dirtyPage(pages: readonly Page[], block: number): number {
  const page = pages.findIndex(({ reach }) => reach >= block);
  return page === -1 ? Math.max(0, pages.length - 1) : page;
}
/**
 * Composes pages from one of the old ones on. It stops at the first page after `last` that starts where an old page
 * did, and takes the old pages from there. `moved` is how many blocks the edit added.
 */
export function compose(
  flow: Flow,
  old: readonly Page[] = [],
  from = 0,
  last = flow.count,
  moved = 0
): Page[] {
  const pages = old.slice(0, from);
  let start: Start | null = old[from]?.start ?? FIRST;
  let ahead = from;
  const shifted = (at: Start): Start => ({ ...at, block: at.block + moved });
  /** Notes can have pages after the last block. */
  const sectionOf = (block: number) =>
    flow.count ? (flow.at(Math.min(block, flow.count - 1)).section ?? 0) : 0;
  while (start) {
    // What an old page found out about itself does not hold for a new one.
    const { isBare: _, ...first }: Start = start;
    const here: Start = first;
    const section = sectionOf(here.block);
    const whole = flow.room(pages.length, section);
    if (pages.length > from && here.block > last) {
      while (
        ahead < old.length &&
        old[ahead].start.block + moved < here.block
      ) {
        ahead += 1;
      }
      // The first page of a document has space above its first block, which no other page has.
      const prior = ahead ? old[ahead] : undefined;
      if (
        prior &&
        prior.room === whole &&
        prior.section === section &&
        sameStart(here, prior.start, moved)
      ) {
        // An old page holds only where it has the same room, and left and right pages can differ.
        let same = ahead;
        for (; same < old.length; same += 1) {
          const { start: at, room, section: own } = old[same];
          const now = sectionOf(at.block + moved);
          if (own !== now || flow.room(pages.length, now) !== room) break;
          pages.push(
            moved
              ? {
                  ...old[same],
                  reach: old[same].reach + moved,
                  start: shifted(at),
                }
              : old[same]
          );
        }
        if (same === old.length) return pages;
        ahead = same;
        start = shifted(old[same].start);
        continue;
      }
    }
    const lead = here.block < flow.count ? flow.at(here.block) : undefined;
    const head = lead ? headOf(lead, here) : 0;
    const room = whole - head;
    const notes: Note[] = [];
    const owed: Note[] = [];
    let used = 0;
    let noted = 0;
    /**
     * The highest part of a note that fits a height, or the lowest one. All of it when an empty page holds it or nothing
     * cuts it. The cuts are in order, so a long note is not read again for each page that has a part of it.
     */
    const partOf = ({ cuts = [], from: top = 0, height }: Note, left = 0) => {
      const low =
        height > whole - flow.rule + EPSILON
          ? over(cuts, (at) => at > top + EPSILON)
          : cuts.length;
      return low < cuts.length
        ? cuts[Math.max(low, over(cuts, (at) => at > top + left) - 1)] - top
        : height;
    };
    /**
     * Puts a note on this page, or what fits of one that no page holds. The rest goes to the next page. Notes from the
     * page before come first and can take all of it, since the head goes to the next page with the text below it.
     */
    const cite = (n: Note, isOwed: boolean) => {
      const line = notes.length ? flow.gap : flow.rule;
      const left = (isOwed ? whole : room) - used - noted - line + EPSILON;
      const least = n.height <= left ? n.height : partOf(n, left);
      const part = least <= left || (isOwed && !notes.length) ? least : 0;
      if (owed.length || !part) {
        owed.push(n);
        return;
      }
      noted += line + part;
      notes.push(part < n.height ? { ...n, height: part } : n);
      if (part < n.height) {
        owed.push({
          ...n,
          height: n.height - part,
          from: (n.from ?? 0) + part,
        });
      }
    };
    /** Height that the page has to have for the notes that some units cite. One that is cut starts there at least. */
    const needs = (cited: readonly Note[], until: number) => {
      let sum = 0;
      if (!owed.length) {
        for (const n of cited) {
          if (n.unit < until) {
            sum += (sum || notes.length ? flow.gap : flow.rule) + partOf(n);
          }
        }
      }
      return sum;
    };
    for (const n of here.owed) cite(n, true);
    let next: Start | null = null;
    /** The page as it was above the headings at its end. They go along with a block that does not fit below them. */
    let kept: {
      block: number;
      used: number;
      noted: number;
      notes: number;
      owed: number;
    } | null = null;
    let { block, unit } = here;
    /** Where the page after a block that fills this one starts. What has no height stays here, as a page break does. */
    const below = (): Start => {
      for (block += 1; block < flow.count; block += 1) {
        const b = flow.at(block);
        if (
          b.height ||
          b.notes?.length ||
          b.breakBefore ||
          (b.section ?? 0) !== section
        ) {
          break;
        }
      }
      return { block, unit: 0, owed };
    };
    /** Notes from the page before can leave no room for text, and then this page has only them. */
    const isFree = !notes.length;
    let isBare = !isFree;
    for (; block < flow.count; block += 1, unit = 0) {
      const b = flow.at(block);
      const isFirst = block === here.block;
      if (!isFirst && (b.breakBefore || (b.section ?? 0) !== section)) {
        next = { block, unit: 0, owed };
        break;
      }
      const { units } = b;
      const part = isFirst ? here.part : undefined;
      const skipped = skippedOf(b, { unit, part });
      // Space above vanishes at the start of a page, but not at that of the document.
      const gap = isFirst && (block || unit || part) ? 0 : b.before;
      const cited =
        b.notes?.filter((n) => n.unit >= unit + (part ? 1 : 0)) ?? NONE;
      const left = room - used - noted - gap;
      // One without height is no reason for another page, also below something that is too tall for this one.
      if (
        !b.height ||
        b.height - skipped + needs(cited, 1 / 0) <= left + EPSILON
      ) {
        if (!b.keepWithNext) kept = null;
        else {
          kept ??= {
            block,
            used,
            noted,
            notes: notes.length,
            owed: owed.length,
          };
        }
        used += gap + b.height - skipped;
        isBare &&= !b.height;
        for (const n of cited) cite(n, false);
        continue;
      }
      const isEmpty = isFirst && isFree;
      let cut = unit;
      let full = unit;
      let to: readonly number[] | null = null;
      // Where nothing fits an empty page together with its notes, the page fills up without them, and they come after it.
      for (const near of isEmpty ? [cited, NONE] : [cited]) {
        cut = unit;
        while (
          cut < units.length &&
          units[cut].bottom - skipped + needs(near, cut + 1) <= left + EPSILON
        ) {
          cut += 1;
        }
        const tall = units[cut];
        if (tall?.cells) {
          const isOn = cut === unit;
          to = cutRow(
            tall,
            isOn && part ? part.from : tall.cells.map(() => 0),
            left - (isOn ? 0 : tall.top - skipped) - needs(near, cut + 1),
            // The head of a table is not left alone above it.
            isEmpty && near === NONE && (isOn || tall.joined),
            (cell, line) => flow.joins?.(block, cut, cell, line)
          );
          if (to) break;
        }
        full = cut;
        while (
          cut > unit &&
          units[cut] &&
          (!mayCut(units[cut]) || flow.joins?.(block, cut) === true)
        ) {
          cut -= 1;
        }
        if (cut > unit) break;
      }
      const tall = units[cut];
      if (to && tall) {
        const isOn = cut === unit;
        const above = heightOf(
          tall,
          isOn && part ? part.from : to.map(() => 0),
          to
        );
        used += gap + (isOn ? 0 : tall.top - skipped) + above;
        isBare = false;
        for (const n of cited) if (n.unit <= cut) cite(n, false);
        if (to.some((n, i) => n < (tall.cells?.[i].length ?? 0))) {
          next = { block, unit: cut, owed, part: { from: to, above } };
        } else {
          next =
            cut + 1 < units.length ? { block, unit: cut + 1, owed } : below();
        }
        break;
      }
      // What no page holds is cut where the page is full when no better place is on it, or takes one of its own.
      if (cut === unit && isEmpty) cut = Math.max(full, cut + 1);
      if (cut === unit && isFirst) next = { ...here, owed };
      else if (cut > unit) {
        const end = units[cut - 1]?.bottom ?? b.height;
        used += gap + end - skipped;
        isBare = false;
        for (const n of cited) if (n.unit < cut) cite(n, false);
        next = cut < units.length ? { block, unit: cut, owed } : below();
      } else if (kept && kept.block > here.block) {
        ({ used, noted } = kept);
        notes.length = kept.notes;
        owed.length = kept.owed;
        next = { block: kept.block, unit: 0, owed };
      } else next = { block, unit: 0, owed };
      break;
    }
    if (next && next.block >= flow.count && !owed.length) next = null;
    if (!next && owed.length) next = { block: flow.count, unit: 0, owed };
    // At the end of the document, what is added there has a say too.
    pages.push({
      start: isBare ? { ...here, isBare } : here,
      section,
      room: whole,
      used,
      notes,
      reach: block < flow.count ? block : 1 / 0,
    });
    start = next;
  }
  return pages;
}
