// Where pages and rows lie, worked out from what the composer made. It reads nothing from the page, so each row has its
// place whether it is drawn or not.
import { type Block, headOf, over, type Page, skippedOf } from '../compose';
import type { NormalizedPageMargins } from '../page-settings';
import { NOWHERE, type Offset } from './measure';

export interface Sheet {
  readonly width: number;
  readonly height: number;
  readonly margin: NormalizedPageMargins;
  /** Columns of text, and the space between two of them. */
  readonly columns: number;
  readonly columnGap: number;
}
export interface LayoutOptions {
  /** The sheet of a section. */
  readonly sheet: (section: number) => Sheet;
  /** Space between two pages. */
  readonly gap: number;
  /** Puts each second page to the right of the one before it, with this much between them. */
  readonly facing: number | undefined;
  /** How many places before the first page stay empty. With 1 it lies alone on the right, as in a book. */
  readonly lead: number;
  /** The side of the sheet that a section has to start on: 0 for the first of two, 1 for the second, or -1. */
  readonly side: (section: number) => number;
}
/** Where the text of the composer's page lies, from the top left of that on the first sheet. */
interface Spot extends Offset {
  readonly top: number;
}
/** A sheet of paper where it lies, with the first and the last page of the composer on it. A blank one has none. */
export interface PlacedSheet {
  readonly sheet: Sheet;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly first: number;
  readonly last: number;
}
/** The rows that pages are made of. */
export interface Laid {
  readonly count: number;
  readonly sections: number;
  block(i: number): Block;
  /** Whether a row is a note, which lies in no flow. */
  isHeld(i: number): boolean;
}
/** Height of the line above the notes of a page, and the space between two notes. */
export const RULE = 13;
export const NOTE_GAP = 4;

/**
 * What the composer calls a page is a column here, or a whole sheet. A place in the flow is where something would be with
 * all of those below each other, from the top of the text on the first one. Its offset takes it to where it is drawn.
 */
export class Layout {
  /** Empty when each page is a sheet, below the one before. */
  readonly spots: readonly Spot[];
  /** Top of the text of each page in the flow. */
  readonly flow: number[] = [];
  /** Height of what repeats on top of a page, and all that is on it. */
  readonly heads: number[] = [];
  readonly talls: number[] = [];
  /** Space in the flow from the end of the text before to the first line of a page. A page with notes only has none. */
  readonly spaces: number[] = [];
  /** The first page of each row, the last one, and its edges in the flow. */
  readonly homes: Int32Array;
  readonly lasts: Int32Array;
  readonly tops: Float64Array;
  readonly ends: Float64Array;
  readonly sheets: readonly PlacedSheet[];
  /** The sheet and the column of each page. A sheet that no page has is blank. */
  readonly #numbers: number[] = [];
  readonly #columns: number[] = [];
  readonly pages: readonly Page[];
  readonly #rows: Laid;
  readonly options: LayoutOptions;
  constructor(pages: readonly Page[], rows: Laid, options: LayoutOptions) {
    this.pages = pages;
    this.#rows = rows;
    this.options = options;
    const { count } = rows;
    this.homes = new Int32Array(count);
    this.lasts = new Int32Array(count);
    this.tops = new Float64Array(count);
    this.ends = new Float64Array(count);
    const columns = Array.from({ length: rows.sections }, (_, i) =>
      this.column(i)
    );
    this.isBeside =
      options.facing !== undefined || columns.some(({ count: n }) => n > 1);
    this.isEven =
      !this.isBeside && columns.every(({ left, right }) => !left && !right);
    this.#number();
    this.#measure();
    [this.sheets, this.spots] = this.#lay();
  }
  sheetOf(section = 0): Sheet {
    return this.options.sheet(section);
  }
  /** Height for content on a page of a section. */
  roomOf(section?: number) {
    const { height, margin } = this.sheetOf(section);
    return height - margin.top - margin.bottom;
  }
  /** The first column of a section, from the left edge of the text on the first sheet. Sheets lie on one middle line. */
  column(section = 0) {
    const [a, b] = [this.sheetOf(), this.sheetOf(section)];
    const { columns, columnGap } = b;
    const textOf = (s: Sheet) => s.width - s.margin.left - s.margin.right;
    const width = (textOf(b) - (columns - 1) * columnGap) / columns;
    const left = (a.width - b.width) / 2 + b.margin.left - a.margin.left;
    return {
      count: columns,
      left,
      width,
      right: textOf(a) - left - width,
      pitch: width + columnGap,
    };
  }
  /** Whether pages or columns lie beside each other. */
  readonly isBeside: boolean;
  /** Whether all text lies in one column, as wide as that of the first page. */
  readonly isEven: boolean;
  /** Whether a page has text, and not only notes. */
  isText(frame: number) {
    const { start } = this.pages[frame];
    return !start.isBare && start.block < this.#rows.count;
  }
  /** Height that the notes of a page take. */
  noted(frame: number) {
    return this.pages[frame].notes.reduce(
      (sum, n, i) => sum + n.height + (i ? NOTE_GAP : RULE),
      0
    );
  }
  /** Where the text of a page ends, in the flow. */
  endOf(frame: number) {
    return this.flow[frame] + this.heads[frame] + this.pages[frame].used;
  }
  /** Where a page is drawn, from where the flow has it. */
  offset(frame: number): Offset {
    return this.spots[frame] ?? NOWHERE;
  }
  /** Top of the text of a page as it is drawn, from that of the first one. */
  topOf(frame: number) {
    return this.spots[frame]?.top ?? this.flow[frame] ?? 0;
  }
  #number() {
    const { pages } = this;
    const [rows, numbers, columns] = [this.#rows, this.#numbers, this.#columns];
    for (const [i, { start, section }] of pages.entries()) {
      const isSame = !!i && pages[i - 1].section === section;
      const isBreak =
        !start.unit &&
        !start.part &&
        start.block < rows.count &&
        rows.block(start.block).breakBefore === true;
      const column = isSame && !isBreak ? columns[i - 1] + 1 : 0;
      const isNext = column > 0 && column < this.sheetOf(section).columns;
      const number = i ? numbers[i - 1] + (isNext ? 0 : 1) : 0;
      const side = i && !isSame ? this.options.side(section) : -1;
      numbers.push(side < 0 || number % 2 === side ? number : number + 1);
      columns.push(isNext ? column : 0);
    }
  }
  #measure() {
    const { pages, options, flow, heads, talls } = this;
    const rows = this.#rows;
    /** The last page with text, and the end of that text. */
    let end = 0;
    let isFirst = true;
    /** The end of the sheet before. */
    let foot = 0;
    for (const [f, page] of pages.entries()) {
      const { start, used, section } = page;
      const isText = this.isText(f);
      const block = isText ? rows.block(start.block) : undefined;
      heads.push(block ? headOf(block, start) : 0);
      const sheet = this.sheetOf(section);
      const { margin } = sheet;
      const free = this.roomOf(section) - heads[f] - used;
      const noted = this.noted(f);
      // A page grows when one thing on it is taller.
      talls.push(heads[f] + used + (free < noted - 1 ? noted : free));
      flow.push(
        f
          ? foot +
              options.gap +
              // A blank sheet can lie between the two.
              (this.#numbers[f] - this.#numbers[f - 1] > 1
                ? sheet.height + options.gap
                : 0) +
              margin.top
          : 0
      );
      foot = flow[f] + talls[f] + margin.bottom;
      if (!block) {
        this.spaces.push(0);
        continue;
      }
      // Margin above the unit that a page starts with vanishes there.
      const lost =
        start.unit && !start.part
          ? block.units[start.unit].top - block.units[start.unit - 1].bottom
          : 0;
      let y = flow[f] + heads[f];
      this.spaces.push(isFirst ? 0 : y - end - lost);
      isFirst = false;
      let next = f + 1;
      while (next < pages.length && !this.isText(next)) next += 1;
      const until = pages[next]?.start ?? {
        block: rows.count,
        unit: 0,
        part: undefined,
      };
      for (
        let i = start.block;
        i < until.block || (i === until.block && (until.unit || until.part));
        i += 1
      ) {
        const b = rows.block(i);
        const isRest = i === start.block && (start.unit > 0 || !!start.part);
        if (!isRest) {
          if (i !== start.block || !i) y += b.before;
          this.homes[i] = f;
          this.tops[i] = y;
        }
        if (i === until.block) break;
        y += b.height - (isRest ? skippedOf(b, start) : 0);
        this.lasts[i] = f;
        this.ends[i] = y;
      }
      end = this.endOf(f);
    }
  }
  /** Puts sheets below or beside each other, from the top left of the first one, and the text of pages on them. */
  #lay(): readonly [readonly PlacedSheet[], readonly Spot[]] {
    const { isBeside } = this;
    const { facing, gap, lead } = this.options;
    const base = this.sheetOf();
    /** The left edge of the pages on the right. */
    const right = lead ? 0 : base.width + (facing ?? 0);
    const spots: Spot[] = [];
    const sheets: Array<{
      -readonly [K in keyof PlacedSheet]: PlacedSheet[K];
    }> = [];
    /** Top of the sheets beside each other, and their height. */
    let top = 0;
    let tall = 0;
    for (const [i, { section }] of this.pages.entries()) {
      const sheet = this.sheetOf(section);
      const { margin, width } = sheet;
      const middle = (base.width - width) / 2;
      const number = this.#numbers[i];
      for (let n = sheets.length; n <= number; n += 1) {
        const isRight = (n + lead) % 2 > 0;
        if (n && !(facing !== undefined && isRight)) {
          top += tall + gap;
          tall = 0;
        }
        const height = n < number ? sheet.height : 0;
        tall = Math.max(tall, height);
        // Sheets beside each other meet at the fold. Below each other they have one middle line.
        const x =
          facing === undefined
            ? middle
            : isRight
              ? right
              : right - facing - width;
        sheets.push({ sheet, x, y: top, width, height, first: i, last: i - 1 });
      }
      const own = sheets[number];
      own.last = i;
      own.height = Math.max(
        own.height,
        this.talls[i] + margin.top + margin.bottom
      );
      tall = Math.max(tall, own.height);
      if (!isBeside) continue;
      const y = top + margin.top - base.margin.top;
      spots.push({
        x: own.x - middle + this.#columns[i] * this.column(section).pitch,
        y: y - this.flow[i],
        top: y,
      });
    }
    return [sheets, spots];
  }
  sheetNo(frame: number) {
    return this.#numbers[frame] ?? 0;
  }
  /** Edges of a row as it is drawn, with all pages that it lies on moved like the first one. */
  topOfRow(i: number) {
    return this.tops[i] + this.offset(this.homes[i]).y;
  }
  endOfRow(i: number) {
    return this.ends[i] + this.offset(this.homes[i]).y;
  }
  /** The row before one in the flow, or -1. */
  priorTo(i: number) {
    let prior = i - 1;
    while (prior >= 0 && this.#rows.isHeld(prior)) prior -= 1;
    return prior;
  }
  /** Whether a page starts with a row. */
  isStart(i: number) {
    const home = this.homes[i];
    if (!home) return false;
    const { block, unit, part } = this.pages[home].start;
    return block === i && !unit && !part;
  }
  /** Pages that start inside of a row. */
  framesOf(i: number) {
    const frames: number[] = [];
    for (let f = (this.homes[i] ?? 0) + 1; f <= (this.lasts[i] ?? 0); f += 1) {
      if (this.isText(f)) frames.push(f);
    }
    return frames;
  }
  /** The first and the last sheet between two heights on the desk, or the nearest one. */
  sheetsIn(top: number, bottom: number): readonly [number, number] {
    const { sheets } = this;
    const most = sheets.length - 1;
    /** The last sheet that starts above a height, or the first one. */
    const above = (height: number) =>
      Math.max(0, over(sheets, ({ y }) => y >= height) - 1);
    let first = above(top);
    // Sheets of one spread start at the same height, and one of them can be higher.
    while (first > 0 && sheets[first - 1].y === sheets[first].y) first -= 1;
    while (first < most && sheets[first].y + sheets[first].height <= top) {
      first += 1;
    }
    return [first, Math.max(first, above(bottom))];
  }
}
