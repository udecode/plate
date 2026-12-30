import {
  type Json,
  type Props,
  recordPatch,
  recordSet,
  type Transaction,
} from '../../core';
import { nanoid } from '../../core/nanoid';
import type {
  InkBrush,
  InkCopy,
  InkDirection,
  InkLine,
  InkMargin,
  InkMark,
  InkMarkInput,
  InkRun,
  InkSample,
} from '../types';
import { isInkBrushStyle } from './inkBrushStyle.internal';
import { INK_VOID } from './inkDiff.internal';
import {
  COPIES,
  MARKS,
  copiesOf,
  docValueOf,
  getValueRecords,
  readRecord,
  type RecordSetVersion,
  type SavedRecord,
} from './inkRecords.internal';
import { inkDecodeWork } from './inkWork.internal';

export type InkEncodedMark = Readonly<{
  copies: ReadonlyArray<Readonly<{ id: string; record: SavedRecord }>>;
  mark: SavedRecord;
}>;

type InkBlockInput = InkMarkInput['blocks'][number];

class InkRefusalError extends TypeError {
  override name = 'InkRefusalError';
}

export const isInkRefusal = (error: unknown) =>
  error instanceof InkRefusalError;

const refuse = (message: string): never => {
  throw new InkRefusalError(`Ink mark refused: ${message}.`);
};

export const readSaved = <T>(read: () => T): T | undefined => {
  try {
    return read();
  } catch (error) {
    if (isInkRefusal(error)) return undefined;
    throw error;
  }
};

const frozen = <T extends object>(value: T): T => {
  for (const field of Object.values(value)) {
    if (typeof field === 'object' && field !== null) frozen(field);
  }

  return Object.freeze(value);
};

const sameFields = (encoded: SavedRecord, saved: SavedRecord) =>
  Object.entries(encoded).every(([key, value]) => value === saved[key]);

// cyrb53's mixing (public domain, bryc).
export const digest = (text: string) => {
  let h1 = 0xde_ad_be_ef;
  let h2 = 0x41_c6_ce_57;

  for (let at = 0; at < text.length; at++) {
    const code = text.charCodeAt(at);

    h1 = Math.imul(h1 ^ code, 2_654_435_761);
    h2 = Math.imul(h2 ^ code, 1_597_334_677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2_246_822_507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3_266_489_909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2_246_822_507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3_266_489_909);

  return (
    (h2 >>> 0).toString(16).padStart(8, '0') +
    (h1 >>> 0).toString(16).padStart(8, '0')
  );
};

const SAFE_ZIGZAG_REACH = Number.MAX_SAFE_INTEGER / 4;

const gridValue = (value: number, steps: number) => {
  const grid = Math.round(value * steps);

  if (Math.abs(grid) > SAFE_ZIGZAG_REACH) refuse('a sample lies too far out');

  return grid === 0 ? 0 : grid;
};

const onGrid = (value: number, steps: number) =>
  gridValue(value, steps) / steps;

export const roundPixel = (value: number) => onGrid(value, 100);

export const roundSample = ([x, y, pressure, time]: InkSample): InkSample => [
  roundPixel(x),
  roundPixel(y),
  onGrid(pressure, 1000),
  onGrid(time, 1),
];

const GRID_STEPS = [100, 100, 1000, 1];
const ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const VALUES = new Map(ALPHABET.split('').map((char, value) => [char, value]));

const toUnpaddedBase64 = (bytes: readonly number[]) => {
  let text = '';

  for (let at = 0; at < bytes.length; at += 3) {
    const chunk =
      (bytes[at] << 16) | ((bytes[at + 1] ?? 0) << 8) | (bytes[at + 2] ?? 0);
    const chars = Math.min(4, Math.ceil(((bytes.length - at) * 4) / 3));

    for (let char = 0; char < chars; char++) {
      text += ALPHABET[(chunk >> (18 - 6 * char)) & 63];
    }
  }

  return text;
};

const fromUnpaddedBase64 = (text: string) => {
  const bytes: number[] = [];
  let held = 0;
  let bits = 0;

  for (const char of text) {
    const value =
      VALUES.get(char) ?? refuse('points must be base64 without = padding');

    held = (held << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push(held >> bits);
      held &= (1 << bits) - 1;
    }
  }

  // An unpadded base64 tail has zero, two or four unused zero bits.
  if (bits === 6 || held !== 0) refuse('points must be what add writes');
  return bytes;
};

const writeVarint = (bytes: number[], value: number) => {
  let rest = value;

  while (rest >= 0x80) {
    bytes.push((rest % 0x80) | 0x80);
    rest = Math.floor(rest / 0x80);
  }
  bytes.push(rest);
};

const decodePoints = (text: string): InkSample[] => {
  const bytes = fromUnpaddedBase64(text);
  let at = 0;
  const readVarint = () => {
    let value = 0;
    let scale = 1;

    for (;;) {
      const byte = bytes[at] ?? refuse('points end inside a sample');

      at += 1;
      value += (byte & 0x7f) * scale;
      if (byte < 0x80) {
        if (byte === 0 && scale !== 1) refuse('points must be what add writes');
        break;
      }
      scale *= 0x80;
    }

    return Number.isSafeInteger(value)
      ? value
      : refuse('a points number is too large');
  };
  const count = readVarint();

  if (count > bytes.length / 4) {
    refuse('points name more samples than their bytes hold');
  }

  const samples = new Array<InkSample>(count);
  const grid = [0, 0, 0, 0];

  for (let i = 0; i < count; i++) {
    const time = grid[3];
    for (let k = 0; k < 4; k++) {
      const n = readVarint();
      grid[k] += n % 2 === 0 ? n / 2 : -(n + 1) / 2;
      if (Math.abs(grid[k]) > SAFE_ZIGZAG_REACH) {
        refuse('a sample lies too far out');
      }
    }
    if (grid[2] < 0 || grid[2] > 1000) refuse('a pressure runs from 0 to 1');
    if (grid[3] < time) refuse("a sample's time never goes back");
    samples[i] = [grid[0] / 100, grid[1] / 100, grid[2] / 1000, grid[3]];
  }
  if (at < bytes.length) refuse('points hold bytes after their last sample');
  return samples;
};

const isNumber = (value: unknown): value is number => Number.isFinite(value);

const numberIn = (
  value: unknown,
  name: string,
  min = -Infinity,
  max = Infinity
) =>
  isNumber(value) && value >= min && value <= max
    ? value === 0
      ? 0
      : value
    : refuse(`${name} must be a finite number from ${min} to ${max}`);

const positiveIn = (value: unknown, name: string, max?: number) => {
  const n = numberIn(value, name, 0, max);

  return n > 0 ? n : refuse(`${name} must be greater than 0`);
};

const offsetIn = (value: unknown, name: string, min: number, max?: number) => {
  const offset = numberIn(value, name, min, max);

  return Number.isInteger(offset)
    ? offset
    : refuse(`${name} must be a whole number`);
};

const textIn = (value: unknown, name: string) =>
  typeof value === 'string' && value.length > 0
    ? value
    : refuse(`${name} must be a non-empty string`);

const listIn = <T>(value: unknown, name: string) =>
  Array.isArray(value)
    ? (value as readonly T[])
    : refuse(`${name} must be an array`);

const directionIn = (value: unknown): InkDirection =>
  value === 'ltr' || value === 'rtl'
    ? value
    : refuse("direction must be 'ltr' or 'rtl'");

const sideIn = (value: unknown): InkMargin['side'] =>
  value === 'left' || value === 'right'
    ? value
    : refuse("margin.side must be 'left' or 'right'");

const brushStyleIn = (value: unknown): InkBrush['style'] =>
  value === undefined || value === 'solid'
    ? undefined
    : isInkBrushStyle(value)
      ? value
      : refuse('brush.style must be a valid ink brush style');

const validateInkBrush = (value: unknown, strictPositive = false): InkBrush => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    refuse('brush must be an object');
  }

  const brush = value as Readonly<Partial<Record<keyof InkBrush, unknown>>>;
  const color = textIn(brush.color, 'brush.color');
  const opacity = strictPositive
    ? positiveIn(brush.opacity, 'brush.opacity', 1)
    : numberIn(brush.opacity, 'brush.opacity', 0, 1);
  const size = strictPositive
    ? positiveIn(brush.size, 'brush.size')
    : numberIn(brush.size, 'brush.size', 0);
  const style = brushStyleIn(brush.style);

  return { color, opacity, size, ...(style ? { style } : {}) };
};

export const isValidInkBrush = (
  value: unknown,
  strictPositive = false
): value is InkBrush =>
  readSaved(() => validateInkBrush(value, strictPositive)) !== undefined;

export const parseInkBrushPatch = (
  brush: Partial<InkBrush>
): Readonly<{ set: Record<string, unknown>; unset: string[] }> | null =>
  readSaved(() => {
    const set: Record<string, unknown> = {};
    const unset: string[] = [];

    if (brush.color !== undefined) {
      set.color = textIn(brush.color, 'brush.color');
    }
    if (brush.opacity !== undefined) {
      set.opacity = positiveIn(brush.opacity, 'brush.opacity', 1);
    }
    if (brush.size !== undefined) {
      set.size = positiveIn(brush.size, 'brush.size');
    }
    if (brush.style !== undefined) {
      const style = brushStyleIn(brush.style);

      if (style) set.style = style;
      else unset.push('style');
    }

    return Object.keys(set).length > 0 || unset.length > 0
      ? { set, unset }
      : null;
  }) ?? null;

export const encodeSamples = (input: unknown) => {
  const samples = listIn<InkSample>(input, 'samples');
  let time = 0;

  if (samples.length === 0) refuse('a mark needs at least one sample');

  const bytes: number[] = [];
  const last = [0, 0, 0, 0];
  writeVarint(bytes, samples.length);
  for (let at = 0; at < samples.length; at++) {
    const sample = samples[at];
    const name = `samples[${at}]`;
    if (!Array.isArray(sample) || sample.length !== 4) {
      refuse(`${name} must be [x, y, pressure, time]`);
    }
    time = numberIn(sample[3], `${name} time`, time);
    numberIn(sample[0], `${name} x`);
    numberIn(sample[1], `${name} y`);
    numberIn(sample[2], `${name} pressure`, 0, 1);
    for (let k = 0; k < 4; k++) {
      const n = gridValue(sample[k], GRID_STEPS[k]);
      const delta = n - last[k];
      writeVarint(bytes, delta < 0 ? -delta * 2 - 1 : delta * 2);
      last[k] = n;
    }
  }
  return toUnpaddedBase64(bytes);
};

const validateCopy = (
  copy: Readonly<Partial<Record<keyof Omit<InkCopy, 'id'>, unknown>>>,
  name: string
) => {
  const text =
    typeof copy.text === 'string'
      ? copy.text
      : refuse(`${name}.text must be a string`);
  const rawLines = listIn<InkLine>(copy.lines, `${name}.lines`);
  const lines: InkLine[] = [];
  let end = 0;

  for (const [at, line] of rawLines.entries()) {
    const lineName = `${name}.lines[${at}]`;

    end = offsetIn(line?.end, `${lineName}.end`, end, text.length);
    const clean: InkLine = {
      end,
      height: numberIn(line.height, `${lineName}.height`, 0),
      left: numberIn(line.left, `${lineName}.left`),
      top: numberIn(line.top, `${lineName}.top`),
      width: numberIn(line.width, `${lineName}.width`, 0),
    };

    lines.push(clean);
  }
  if (end !== text.length) refuse(`${name}.lines must end where its text ends`);

  return {
    block: textIn(copy.block, `${name}.block`),

    height: numberIn(copy.height, `${name}.height`, 0),
    lines,
    text,
    voids:
      copy.voids === undefined
        ? undefined
        : text.includes(INK_VOID) || text.length === 0
          ? textIn(copy.voids, `${name}.voids`)
          : refuse(`${name}.voids needs an inline void in its text`),
    width: numberIn(copy.width, `${name}.width`, 0),
  };
};

const validateMargin = (margin: unknown): InkMargin | undefined =>
  margin === undefined
    ? undefined
    : typeof margin === 'object' && margin !== null && !Array.isArray(margin)
      ? {
          reach: numberIn(
            (margin as Record<string, unknown>).reach,
            'margin.reach',
            0
          ),
          side: sideIn((margin as Record<string, unknown>).side),
        }
      : refuse('margin must be an object');

const validateRun = (
  run: Partial<InkRun> | undefined,
  name: string,
  textLength: number
): InkRun => {
  const start = offsetIn(run?.start, `${name}.start`, 0, textLength);

  return {
    end: offsetIn(run?.end, `${name}.end`, start, textLength),
    left: numberIn(run?.left, `${name}.left`),
    start,
    width: numberIn(run?.width, `${name}.width`, 0),
  };
};

const validateInkMarkInput = (
  input: unknown,
  voidsOf: (block: string, text: string) => string | undefined
) => {
  if (typeof input !== 'object' || input === null) {
    refuse('input must be an object');
  }

  const raw = input as Partial<InkMarkInput>;
  const rawBlocks = listIn<InkBlockInput>(raw.blocks, 'blocks');
  const margin = validateMargin(raw.margin);

  if (rawBlocks.length === 0) refuse('a mark needs at least one block');

  const seenBlocks = new Set<string>();
  const blocks = rawBlocks.map((block, at) => {
    const name = `blocks[${at}]`;

    if (typeof block !== 'object' || block === null) {
      refuse(`${name} must be an object`);
    }
    const copy = validateCopy(block, name);

    if (seenBlocks.has(copy.block)) refuse('a mark names each block once');
    seenBlocks.add(copy.block);

    const rawRuns = listIn<InkRun>(block.runs, `${name}.runs`);

    if (margin !== undefined && rawRuns.length > 0) {
      refuse('a margin note marks no words');
    }
    if (copy.lines.length === 0 && rawRuns.length > 0) {
      refuse('a zero-line block marks no words');
    }

    const runs = rawRuns.map((run, index) =>
      validateRun(run, `${name}.runs[${index}]`, copy.text.length)
    );
    const voids = Object.hasOwn(block, 'voids')
      ? copy.voids
      : voidsOf(copy.block, copy.text);

    return {
      block: copy.block,
      flatLines: copy.lines.flatMap(({ end, left, top, width, height }) => [
        end,
        left,
        top,
        width,
        height,
      ]),
      height: copy.height,
      left: numberIn(block.left, `${name}.left`),
      lines: copy.lines,
      runs,
      text: copy.text,
      top: numberIn(block.top, `${name}.top`),
      ...(voids === undefined ? {} : { voids }),
      width: copy.width,
    };
  });

  return {
    at: numberIn(raw.at, 'at', 0),
    blocks,
    brush: validateInkBrush(raw.brush),
    direction: directionIn(raw.direction),
    ...(margin ? { margin } : {}),
  };
};

export const encodeMark = (
  input: InkMarkInput,
  author: string,
  voidsOf: (block: string, text: string) => string | undefined
): InkEncodedMark => {
  const clean = validateInkMarkInput(input, voidsOf);
  const copies = clean.blocks.map((block) => {
    // Exact key order is hashed for `p_<cyrb53>` copy deduplication IDs.
    const record = {
      block: block.block,
      height: block.height,
      lines: block.flatLines.join(' '),
      text: block.text,
      width: block.width,
      ...(block.voids === undefined ? {} : { voids: block.voids }),
    };

    return { id: `p_${digest(JSON.stringify(record))}`, record };
  });
  const origins: number[] = [];
  const runs: number[] = [];

  for (const [at, block] of clean.blocks.entries()) {
    origins.push(block.left, block.top);
    for (const run of block.runs) {
      runs.push(at, run.start, run.end, run.left, run.width);
    }
  }

  return {
    copies,
    mark: {
      at: clean.at,
      author,
      color: clean.brush.color,
      copies: copies.map((c) => c.id).join(' '),
      direction: clean.direction,
      opacity: clean.brush.opacity,
      origins: origins.join(' '),
      size: clean.brush.size,
      ...(clean.brush.style ? { style: clean.brush.style } : {}),
      ...(clean.margin
        ? { reach: clean.margin.reach, side: clean.margin.side }
        : { runs: runs.join(' ') }),
    },
  };
};

const savedList = (value: unknown, name: string) =>
  typeof value === 'string'
    ? value === ''
      ? []
      : value.split(' ')
    : refuse(`${name} must be a string`);

const savedNumbers = (value: unknown, name: string, stride: number) => {
  const numbers = savedList(value, name);

  if (numbers.length % stride !== 0) {
    refuse(`${name} must hold ${stride} numbers per entry`);
  }

  const parsed = numbers.map((n, at) => numberIn(Number(n), `${name}[${at}]`));
  if (parsed.join(' ') !== value) {
    refuse('a saved mark must be what add writes');
  }
  return parsed;
};

// The store keeps an unchanged record as the same object, so each decode is
// cached on its record.
const decodedCopies = new WeakMap<SavedRecord, InkCopy | undefined>();
const decodedMarks = new WeakMap<
  SavedRecord,
  Readonly<{ mark?: InkMark; named: ReadonlyArray<SavedRecord | undefined> }>
>();

const decodeCopy = (id: string, record: SavedRecord): InkCopy | undefined =>
  readSaved(() => {
    inkDecodeWork.copies += 1;

    const nums = savedNumbers(record.lines, 'lines', 5);
    const parsedLines: InkLine[] = [];

    for (let at = 0; at < nums.length; at += 5) {
      parsedLines.push({
        end: nums[at],
        height: nums[at + 4],
        left: nums[at + 1],
        top: nums[at + 2],
        width: nums[at + 3],
      });
    }

    const { block, height, lines, text, voids, width } = validateCopy(
      { ...record, lines: parsedLines },
      'copy'
    );

    return frozen({
      block,
      height,
      id,
      lines,
      text,
      width,
      ...(voids === undefined ? {} : { voids }),
    });
  });

const decodeMark = (
  id: string,
  record: SavedRecord,
  copyOf: (id: string) => InkCopy | undefined
): InkMark | undefined =>
  readSaved(() => {
    inkDecodeWork.marks += 1;

    const copyIds = savedList(record.copies, 'copies');

    if (copyIds.length === 0) refuse('a mark needs at least one block');
    const copies = copyIds.map(
      (cid, at) => copyOf(cid) || refuse(`copies[${at}] must name a saved copy`)
    );

    if (new Set(copies.map((c) => c.block)).size !== copies.length) {
      refuse('a mark names each block once');
    }

    const origins = savedNumbers(record.origins, 'origins', 2);

    if (origins.length !== copies.length * 2) {
      refuse('a saved mark must be what add writes');
    }

    const blockRuns: InkRun[][] = copies.map(() => []);
    let margin: InkMargin | undefined;

    if (record.runs === undefined) {
      margin = validateMargin({ reach: record.reach, side: record.side });
    } else {
      const rawRuns = savedNumbers(record.runs, 'runs', 5);

      let prevIdx = 0;

      for (let at = 0; at < rawRuns.length; at += 5) {
        const idx = offsetIn(
          rawRuns[at],
          `runs[${at}]`,
          prevIdx,
          copies.length - 1
        );
        const copy = copies[idx];

        if (copy.lines.length === 0) refuse('a zero-line block marks no words');
        prevIdx = idx;

        const run = validateRun(
          {
            end: rawRuns[at + 2],
            left: rawRuns[at + 3],
            start: rawRuns[at + 1],
            width: rawRuns[at + 4],
          },
          `runs[${at}]`,
          copy.text.length
        );

        blockRuns[idx].push(run);
      }
    }

    const author =
      typeof record.author === 'string'
        ? record.author
        : refuse('author must be a string');

    if (record.style === 'solid') {
      refuse('style must be a valid non-default ink brush style');
    }

    return frozen({
      at: numberIn(record.at, 'at', 0),
      author,
      blocks: copies.map((copy, i) => ({
        copy: copy.id,
        left: origins[i * 2],
        runs: blockRuns[i],
        top: origins[i * 2 + 1],
      })),
      brush: validateInkBrush(record),
      direction: directionIn(record.direction),
      id,
      ...(margin ? { margin } : {}),
      samples: decodePoints(textIn(record.points, 'points')),
    });
  });

export const copyIn = (copies: RecordSetVersion, id: string) => {
  const record = readRecord(copies, id);

  if (record && !decodedCopies.has(record)) {
    decodedCopies.set(record, decodeCopy(id, record));
  }

  return record && decodedCopies.get(record);
};

export const markIn = (
  id: string,
  record: SavedRecord,
  copies: RecordSetVersion
) => {
  const named = (copiesOf(record) ?? []).map((cid) => readRecord(copies, cid));
  const decoded = decodedMarks.get(record);

  if (decoded?.named.every((copy, at) => copy === named[at])) {
    return decoded.mark;
  }

  const mark = decodeMark(id, record, (cid) => copyIn(copies, cid));

  decodedMarks.set(record, { mark, named });

  return mark;
};

export const writeEncodedMark = (
  tx: Transaction,
  id: string,
  encoded: InkEncodedMark,
  points: string,
  replaceExisting: boolean
) => {
  const existingCopies = readRecord(getValueRecords(docValueOf(tx)), COPIES);
  const copyIds: string[] = [];

  for (const copy of encoded.copies) {
    let copyId = copy.id;
    let existing = readRecord(existingCopies, copyId);

    while (
      existing !== undefined &&
      (Object.keys(existing).length !== Object.keys(copy.record).length ||
        !sameFields(copy.record, existing))
    ) {
      copyId = `${copy.id}_${nanoid(6)}`;
      existing = readRecord(existingCopies, copyId);
    }
    copyIds.push(copyId);
    if (existing === undefined) {
      recordSet(tx, COPIES, copyId, copy.record as Props);
    }
  }
  if (!replaceExisting) {
    recordSet(tx, MARKS, id, {
      ...(encoded.mark as Props),
      copies: copyIds.join(' '),
      points,
    });

    return;
  }

  const patch: Record<string, Json> = {
    copies: copyIds.join(' '),
    direction: encoded.mark.direction as Json,
    origins: encoded.mark.origins as Json,
    points,
  };

  if (typeof encoded.mark.runs === 'string') {
    patch.runs = encoded.mark.runs;
    patch.reach = null;
    patch.side = null;
  } else if (typeof encoded.mark.side === 'string') {
    patch.side = encoded.mark.side;
    patch.reach = encoded.mark.reach as Json;
    patch.runs = null;
  }
  recordPatch(tx, MARKS, id, patch);
};
