import { nanoid } from 'nanoid';

import {
  type EditorDocumentValue,
  ElementApi,
  getRecordSetVersion,
  getValueRecords,
  isProposeOnlyView,
  type Node,
  type RecordSetVersion,
  type RuntimeAnyEditor,
  readAuthoredChangeBridge,
  readEditorSyncAccess,
  readRecord,
  recordSetChanges,
} from '../../../facade';
import { readEditorAuthor } from '../../../lib/editor/editorUser.internal';
import type {
  InkBrush,
  InkCopy,
  InkDigitizedMeta,
  InkDirection,
  InkLine,
  InkMargin,
  InkMark,
  InkMarkBlock,
  InkMarkInput,
  InkRun,
  InkSample,
} from './BaseInkPlugin';
import { isInkBrushStyle } from './inkBrushStyle.internal';
import { INK_VOID } from './inkDiff.internal';

export const COPIES = 'ink-copies';
export const DIGITIZED = 'ink-digitized';
export const MARKS = 'ink-marks';
export const ROUNDS = 'ink-rounds';

export type SavedRecord = Readonly<Record<string, unknown>>;

export type InkEncodedMark = Readonly<{
  copies: ReadonlyArray<Readonly<{ id: string; record: SavedRecord }>>;
  mark: SavedRecord;
}>;

export type InkRecordTx = Readonly<{
  records: Readonly<{
    drop: (set: string, id: string) => void;
    patch: (
      set: string,
      id: string,
      delta: Readonly<{ set?: SavedRecord; unset?: readonly string[] }>
    ) => void;
    put: (set: string, id: string, record: SavedRecord) => void;
  }>;
  value: () => EditorDocumentValue;
}>;

type InkBlockInput = Omit<InkCopy, 'id'> & Omit<InkMarkBlock, 'copy'>;

type InkBlockSchema = Readonly<{
  isInline: (node: Node) => boolean;
  isObject?: (node: Node) => boolean;
  isVoid: (node: Node) => boolean;
}>;

class InkRefusalError extends TypeError {
  override name = 'InkRefusalError';
}

export const isInkRefusal = (error: unknown) =>
  error instanceof InkRefusalError;

export const refuse = (message: string): never => {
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

export const recordSetIds = (version: RecordSetVersion) =>
  recordSetChanges(null, version);

export const copiesOf = ({ copies }: SavedRecord) => {
  const ids = typeof copies === 'string' ? copies.split(' ') : [];

  return ids.length > 0 && ids.every((id) => id !== '') ? ids : null;
};

export const cached = <K extends object, V>(
  map: WeakMap<K, V>,
  key: K,
  make: () => V
) => {
  let value = map.get(key);
  if (!value) map.set(key, (value = make()));
  return value;
};

const frozen = <T extends object>(value: T) => {
  for (const field of Object.values(value)) {
    if (typeof field === 'object' && field !== null) frozen(field);
  }
  Object.freeze(value);

  return value;
};

const sameFields = (encoded: SavedRecord, saved: SavedRecord) =>
  Object.entries(encoded).every(([key, value]) => value === saved[key]);

export const isTextBlock = (schema: InkBlockSchema, node: Node): boolean =>
  ElementApi.isElement(node) &&
  !schema.isInline(node) &&
  !schema.isVoid(node) &&
  !schema.isObject?.(node);

export const isVoidOrObjectBlock = (
  schema: InkBlockSchema,
  node: Node
): boolean =>
  ElementApi.isElement(node) &&
  !schema.isInline(node) &&
  (schema.isVoid(node) || Boolean(schema.isObject?.(node)));

export const isLiveVoidBlock = (
  schema: InkBlockSchema,
  node: Node | null | undefined,
  savedVoids: string | undefined,
  liveVoids: () => string | undefined
): boolean =>
  Boolean(node) &&
  isVoidOrObjectBlock(schema, node as Node) &&
  (savedVoids === undefined || liveVoids() === savedVoids);

const decodes = { copies: 0, marks: 0 };

const countInkDecode = (kind: keyof typeof decodes) => {
  decodes[kind] += 1;
};

export const getInkDecodeMetrics = () => Object.freeze({ ...decodes });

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

  const hex = (value: number) => (value >>> 0).toString(16).padStart(8, '0');

  return hex(h2) + hex(h1);
};

const zigzag = (delta: number) => (delta < 0 ? -delta * 2 - 1 : delta * 2);

const unzigzag = (value: number) =>
  value % 2 === 0 ? value / 2 : -(value + 1) / 2;

const SAFE_ZIGZAG_REACH = Number.MAX_SAFE_INTEGER / 4;

const onGrid = (value: number, steps: number) => {
  const grid = Math.round(value * steps);

  if (Math.abs(grid) > SAFE_ZIGZAG_REACH) refuse('a sample lies too far out');

  return grid === 0 ? 0 : grid / steps;
};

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

const encodePoints = (samples: readonly InkSample[]) => {
  const bytes: number[] = [];
  let last = [0, 0, 0, 0];

  writeVarint(bytes, samples.length);
  for (const sample of samples) {
    const grid = sample.map((value, at) => Math.round(value * GRID_STEPS[at]));

    for (const [at, value] of grid.entries()) {
      writeVarint(bytes, zigzag(value - last[at]));
    }
    last = grid;
  }

  return toUnpaddedBase64(bytes);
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
      if (byte < 0x80) break;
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
  let last = [0, 0, 0, 0];

  for (let sample = 0; sample < count; sample++) {
    const grid = last.map((value) => value + unzigzag(readVarint()));

    if (grid[2] < 0 || grid[2] > 1000) refuse('a pressure runs from 0 to 1');
    if (grid[3] < last[3]) refuse("a sample's time never goes back");
    if (grid.some((value) => Math.abs(value) > SAFE_ZIGZAG_REACH)) {
      refuse('a sample lies too far out');
    }
    samples[sample] = [grid[0] / 100, grid[1] / 100, grid[2] / 1000, grid[3]];
    last = grid;
  }
  if (at < bytes.length) refuse('points hold bytes after their last sample');
  if (encodePoints(samples) !== text) refuse('points must be what add writes');

  return samples;
};

const isNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const numberIn = (
  value: unknown,
  name: string,
  min = -Infinity,
  max = Infinity
) => {
  if (!isNumber(value) || value < min || value > max) {
    return refuse(`${name} must be a finite number from ${min} to ${max}`);
  }

  return value === 0 ? 0 : value;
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

export const validateInkBrush = (
  value: unknown,
  strictPositive = false
): InkBrush => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    refuse('brush must be an object');
  }

  const brush = value as Readonly<Partial<Record<keyof InkBrush, unknown>>>;
  const color = textIn(brush.color, 'brush.color');
  const opacity = numberIn(brush.opacity, 'brush.opacity', 0, 1);
  const size = numberIn(brush.size, 'brush.size', 0);

  if (strictPositive && (opacity <= 0 || size <= 0)) {
    refuse('brush opacity and size must be greater than 0');
  }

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
      const opacity = numberIn(brush.opacity, 'brush.opacity', 0, 1);

      if (opacity <= 0) refuse('brush.opacity must be greater than 0');
      set.opacity = opacity;
    }
    if (brush.size !== undefined) {
      const size = numberIn(brush.size, 'brush.size', 0);

      if (size <= 0) refuse('brush.size must be greater than 0');
      set.size = size;
    }
    if (brush.style !== undefined) {
      if (!isInkBrushStyle(brush.style)) {
        refuse('brush.style must be a valid ink brush style');
      }
      if (brush.style === 'solid') unset.push('style');
      else set.style = brush.style;
    }

    return Object.keys(set).length > 0 || unset.length > 0
      ? { set, unset }
      : null;
  }) ?? null;

export const encodeSamples = (input: unknown) => {
  const samples = listIn<InkSample>(input, 'samples');
  let time = 0;

  if (samples.length === 0) refuse('a mark needs at least one sample');

  const checked = samples.map((sample, at): InkSample => {
    const name = `samples[${at}]`;

    if (!Array.isArray(sample) || sample.length !== 4) {
      refuse(`${name} must be [x, y, pressure, time]`);
    }
    time = numberIn(sample[3], `${name} time`, time);

    return [
      numberIn(sample[0], `${name} x`),
      numberIn(sample[1], `${name} y`),
      numberIn(sample[2], `${name} pressure`, 0, 1),
      time,
    ];
  });

  return encodePoints(checked.map(roundSample));
};

const copyRecord = (
  copy: Readonly<Partial<Record<keyof Omit<InkCopy, 'id'>, unknown>>>,
  name: string
) => {
  const text =
    typeof copy.text === 'string'
      ? copy.text
      : refuse(`${name}.text must be a string`);
  const lines = listIn<InkLine>(copy.lines, `${name}.lines`);
  const flat: number[] = [];
  let end = 0;

  for (const [at, line] of lines.entries()) {
    const lineName = `${name}.lines[${at}]`;

    end = offsetIn(line?.end, `${lineName}.end`, end, text.length);
    flat.push(
      end,
      numberIn(line.left, `${lineName}.left`),
      numberIn(line.top, `${lineName}.top`),
      numberIn(line.width, `${lineName}.width`, 0),
      numberIn(line.height, `${lineName}.height`, 0)
    );
  }
  if (end !== text.length) refuse(`${name}.lines must end where its text ends`);

  return {
    block: textIn(copy.block, `${name}.block`),
    height: numberIn(copy.height, `${name}.height`, 0),
    lines: flat,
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

export const encodeMark = (
  input: InkMarkInput,
  author: string,
  voidsOf: (block: string, text: string) => string | undefined
): InkEncodedMark => {
  const list = <T>(values: readonly T[]) => values.join(' ');
  if (typeof input !== 'object' || input === null) {
    refuse('input must be an object');
  }

  const blocks = listIn<InkBlockInput>(input.blocks, 'blocks');
  const { margin } = input;

  if (blocks.length === 0) refuse('a mark needs at least one block');
  if (new Set(blocks.map((block) => block?.block)).size !== blocks.length) {
    refuse('a mark names each block once');
  }

  const copies = blocks.map((block, at) => {
    const {
      block: id,
      height,
      lines,
      text,
      voids: measured,
      width,
    } = typeof block === 'object' && block !== null
      ? copyRecord(block, `blocks[${at}]`)
      : refuse(`blocks[${at}] must be an object`);
    const voids = Object.hasOwn(block, 'voids') ? measured : voidsOf(id, text);
    // Exact key order is hashed for `p_<cyrb53>` copy deduplication IDs.
    const record = {
      block: id,
      height,
      lines: list(lines),
      text,
      width,
      ...(voids === undefined ? {} : { voids }),
    };

    return {
      id: `p_${digest(JSON.stringify(record))}`,
      record,
    };
  });
  const origins: number[] = [];
  const runs: number[] = [];

  for (const [at, block] of blocks.entries()) {
    const name = `blocks[${at}]`;
    const { length } = copies[at].record.text;
    const blockRuns = listIn<InkRun>(block.runs, `${name}.runs`);

    origins.push(
      numberIn(block.left, `${name}.left`),
      numberIn(block.top, `${name}.top`)
    );
    if (margin !== undefined && blockRuns.length > 0) {
      refuse('a margin note marks no words');
    }
    if (copies[at].record.lines.length === 0 && blockRuns.length > 0) {
      refuse('a zero-line block marks no words');
    }
    for (const [index, run] of blockRuns.entries()) {
      const runName = `${name}.runs[${index}]`;
      const start = offsetIn(run?.start, `${runName}.start`, 0, length);

      runs.push(
        at,
        start,
        offsetIn(run.end, `${runName}.end`, start, length),
        numberIn(run.left, `${runName}.left`),
        numberIn(run.width, `${runName}.width`, 0)
      );
    }
  }

  const brush = validateInkBrush(input.brush);
  const place =
    margin === undefined
      ? { runs: list(runs) }
      : typeof margin === 'object' && margin !== null
        ? {
            reach: numberIn(margin.reach, 'margin.reach', 0),
            side: sideIn(margin.side),
          }
        : refuse('margin must be an object');

  return {
    copies,
    mark: {
      at: numberIn(input.at, 'at', 0),
      author,
      color: brush.color,
      copies: list(copies.map((copy) => copy.id)),
      direction: directionIn(input.direction),
      opacity: brush.opacity,
      origins: list(origins),
      size: brush.size,
      ...(brush.style ? { style: brush.style } : {}),
      ...place,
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
  const numbers = savedList(value, name).map(Number);

  if (numbers.length % stride !== 0) {
    refuse(`${name} must hold ${stride} numbers per entry`);
  }

  return numbers.map((number, at) => numberIn(number, `${name}[${at}]`));
};

const groupsOf = <T>(
  numbers: readonly number[],
  stride: number,
  build: (at: number) => T
) =>
  Array.from({ length: numbers.length / stride }, (_, index) =>
    build(index * stride)
  );

// The store keeps an unchanged record as the same object, so each decode is
// cached on its record.
const decodedCopies = new WeakMap<SavedRecord, InkCopy | undefined>();

// A mark's decode also holds the copy record under each id the mark names, or
// `undefined` for a missing one, because a copy dropped or saved later changes
// what the mark decodes to.
const decodedMarks = new WeakMap<
  SavedRecord,
  Readonly<{ mark?: InkMark; named: ReadonlyArray<SavedRecord | undefined> }>
>();

const decodeCopy = (id: string, record: SavedRecord): InkCopy | undefined =>
  readSaved(() => {
    countInkDecode('copies');

    const numbers = savedNumbers(record.lines, 'lines', 5);
    const lines = groupsOf(numbers, 5, (at) => ({
      end: numbers[at],
      height: numbers[at + 4],
      left: numbers[at + 1],
      top: numbers[at + 2],
      width: numbers[at + 3],
    }));
    const { block, height, text, voids, width, ...written } = copyRecord(
      { ...record, lines },
      'copy'
    );

    if (written.lines.join(' ') !== record.lines) {
      refuse('a saved copy must be what add writes');
    }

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
    countInkDecode('marks');

    const copies = savedList(record.copies, 'copies').map(
      (copy, at) =>
        copyOf(copy) || refuse(`copies[${at}] must name a saved copy`)
    );
    const origins = savedNumbers(record.origins, 'origins', 2);
    const runs =
      record.runs === undefined ? [] : savedNumbers(record.runs, 'runs', 5);
    const marked = groupsOf(runs, 5, (at) => ({
      copy: runs[at],
      run: {
        end: runs[at + 2],
        left: runs[at + 3],
        start: runs[at + 1],
        width: runs[at + 4],
      },
    }));
    const blocks = copies.map((copy, index) => ({
      copy: copy.id,
      left: origins[index * 2],
      runs: marked
        .filter((entry) => entry.copy === index)
        .map((entry) => entry.run),
      top: origins[index * 2 + 1],
    }));
    const author =
      typeof record.author === 'string'
        ? record.author
        : refuse('author must be a string');
    const style =
      record.style === undefined
        ? undefined
        : isInkBrushStyle(record.style) && record.style !== 'solid'
          ? record.style
          : refuse('style must be a valid non-default ink brush style');
    const mark = {
      at: numberIn(record.at, 'at'),
      brush: {
        color: textIn(record.color, 'color'),
        opacity: numberIn(record.opacity, 'opacity'),
        size: numberIn(record.size, 'size'),
        ...(style ? { style } : {}),
      },
      direction: directionIn(record.direction),
      ...(record.runs === undefined
        ? {
            margin: {
              reach: numberIn(record.reach, 'reach'),
              side: sideIn(record.side),
            },
          }
        : {}),
      samples: decodePoints(textIn(record.points, 'points')),
    };
    const { copies: _, ...written } = encodeMark(
      {
        ...mark,
        blocks: blocks.map(({ copy, ...placed }, index) => ({
          ...placed,
          block: copies[index].block,
          height: copies[index].height,
          lines: copies[index].lines,
          text: copies[index].text,
          voids: copies[index].voids,
          width: copies[index].width,
        })),
      },
      author,
      () => undefined
    ).mark;

    if (!sameFields(written, record)) {
      refuse('a saved mark must be what add writes');
    }

    return frozen({ ...mark, author, blocks, id });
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
  const named = (copiesOf(record) ?? []).map((copy) =>
    readRecord(copies, copy)
  );
  const decoded = decodedMarks.get(record);

  if (decoded?.named.every((copy, at) => copy === named[at])) {
    return decoded.mark;
  }

  const mark = decodeMark(id, record, (copy) => copyIn(copies, copy));

  decodedMarks.set(record, { mark, named });

  return mark;
};

export const stringListOf = (value: unknown): readonly string[] | undefined => {
  if (!Array.isArray(value)) return undefined;

  const unique: string[] = [];
  const seen = new Set<string>();

  for (const item of value) {
    if (typeof item === 'string' && item.length > 0 && !seen.has(item)) {
      seen.add(item);
      unique.push(item);
    }
  }

  return unique.length > 0 ? Object.freeze(unique) : undefined;
};

const isChangeLinkedMeta = (meta: InkDigitizedMeta | undefined): boolean =>
  Boolean(
    meta?.changeIds &&
    meta.changeIds.length > 0 &&
    !(meta.threadIds && meta.threadIds.length > 0)
  );

const extractDigitizedMeta = (
  record: SavedRecord | InkDigitizedMeta
): {
  at?: number;
  by?: string;
  changeIds?: string[];
  roundId?: string;
  threadIds?: string[];
} => {
  const out: {
    at?: number;
    by?: string;
    changeIds?: string[];
    roundId?: string;
    threadIds?: string[];
  } = {};

  if (isNumber(record.at)) out.at = record.at;
  if (typeof record.by === 'string' && record.by.length > 0) out.by = record.by;
  const changeIds = stringListOf(record.changeIds);

  if (changeIds) out.changeIds = [...changeIds];
  if (typeof record.roundId === 'string' && record.roundId.length > 0) {
    out.roundId = record.roundId;
  }
  const threadIds = stringListOf(record.threadIds);

  if (threadIds) out.threadIds = [...threadIds];

  return out;
};

export const normalizeDigitizedMeta = (
  meta: InkDigitizedMeta
): Readonly<Record<string, unknown>> => extractDigitizedMeta(meta);

const decodeDigitizedMeta = (
  record: SavedRecord | undefined
): InkDigitizedMeta | undefined => {
  if (!record) return undefined;

  const extracted = extractDigitizedMeta(record);

  if (extracted.changeIds) Object.freeze(extracted.changeIds);
  if (extracted.threadIds) Object.freeze(extracted.threadIds);

  return Object.freeze(extracted);
};

const changeLinkedDigitizedCache = new WeakMap<
  NonNullable<RecordSetVersion>,
  boolean
>();

export const hasChangeLinkedDigitized = (
  digitized: RecordSetVersion
): boolean => {
  if (!digitized) return false;

  const cachedFlag = changeLinkedDigitizedCache.get(digitized);

  if (cachedFlag !== undefined) return cachedFlag;

  let linked = false;

  for (const id of recordSetIds(digitized)) {
    if (isChangeLinkedMeta(decodeDigitizedMeta(readRecord(digitized, id)))) {
      linked = true;
      break;
    }
  }

  changeLinkedDigitizedCache.set(digitized, linked);

  return linked;
};

export const readEffectiveDigitized = (
  editor: RuntimeAnyEditor,
  digitized: RecordSetVersion | undefined,
  id: string
): InkDigitizedMeta | undefined => {
  if (!digitized) return undefined;

  const meta = decodeDigitizedMeta(readRecord(digitized, id));

  if (!meta) return undefined;

  const { changeIds } = meta;

  if (changeIds && isChangeLinkedMeta(meta)) {
    const bridge = readAuthoredChangeBridge(editor);

    if (
      bridge &&
      changeIds.every((changeId) => bridge.outcome(changeId) === 'rejected')
    ) {
      return undefined;
    }
  }

  return meta;
};

const canModifyForeignInk = (editor: RuntimeAnyEditor): boolean => {
  if (isProposeOnlyView(editor)) return false;

  const access = readEditorSyncAccess(editor);

  return access !== 'suggest' && access !== 'read';
};

export const canRemoveMarkAuthor = (
  editor: RuntimeAnyEditor,
  author: unknown
): boolean =>
  canModifyForeignInk(editor) ||
  (typeof author === 'string' && author === readEditorAuthor(editor));

export const writeEncodedMark = (
  tx: InkRecordTx,
  id: string,
  encoded: InkEncodedMark,
  points: string,
  replaceExisting: boolean
) => {
  const store = getValueRecords(tx.value());
  const existingCopies = getRecordSetVersion(store, COPIES);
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
      tx.records.put(COPIES, copyId, copy.record);
    }
  }
  if (replaceExisting) {
    const patchSet: Record<string, unknown> = {
      copies: copyIds.join(' '),
      direction: encoded.mark.direction,
      origins: encoded.mark.origins,
      points,
    };
    let patchUnset: readonly string[] | undefined;

    if (typeof encoded.mark.runs === 'string') {
      patchSet.runs = encoded.mark.runs;
      patchUnset = ['reach', 'side'];
    } else if (typeof encoded.mark.side === 'string') {
      patchSet.side = encoded.mark.side;
      patchSet.reach = encoded.mark.reach;
      patchUnset = ['runs'];
    }
    tx.records.patch(MARKS, id, {
      set: patchSet,
      ...(patchUnset ? { unset: patchUnset } : {}),
    });

    return;
  }
  tx.records.put(MARKS, id, {
    ...encoded.mark,
    copies: copyIds.join(' '),
    points,
  });
};

export const pruneUnreferencedCopies = (
  tx: InkRecordTx,
  candidates?: Iterable<string>
) => {
  const store = getValueRecords(tx.value());
  const finalMarks = getRecordSetVersion(store, MARKS);
  const finalCopies = getRecordSetVersion(store, COPIES);

  if (!finalCopies) return;

  const referenced = new Set<string>();

  for (const markId of recordSetIds(finalMarks)) {
    const markRec = readRecord(finalMarks, markId);

    if (!markRec) continue;
    for (const copyId of copiesOf(markRec) ?? []) {
      referenced.add(copyId);
    }
  }

  for (const copyId of candidates ?? recordSetIds(finalCopies)) {
    if (
      !referenced.has(copyId) &&
      readRecord(finalCopies, copyId) !== undefined
    ) {
      tx.records.drop(COPIES, copyId);
    }
  }
};
