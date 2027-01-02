import type { Props } from '../../core';
import type {
  InkBrush,
  InkBrushStyle,
  InkCopy,
  InkMargin,
  InkMark,
  InkMarkInput,
  InkRun,
  InkSample,
} from '../types';
import { FAR } from './inkGeometry.internal';
import { digest, INK_VOID } from './inkText.internal';

class InkRefusalError extends TypeError {
  override name = 'InkRefusalError';
}
const refuse = (message: string): never => {
  throw new InkRefusalError(`Ink mark refused: ${message}.`);
};
/** Reading a record that `add` did not write gives nothing, so nobody sees why. */
const unreadable = () => refuse('a record must be what add writes');
export const orUndefined = <T>(read: () => T): T | undefined => {
  try {
    return read();
  } catch (error) {
    if (error instanceof InkRefusalError) return undefined;
    throw error;
  }
};
const numberIn = (
  value: unknown,
  name: string,
  min = -FAR,
  max = FAR
): number =>
  typeof value === 'number' &&
  Number.isFinite(value) &&
  value >= min &&
  value <= max
    ? value || 0
    : refuse(`${name} must be a finite number from ${min} to ${max}`);
const offsetIn = (value: unknown, name: string, min: number, max?: number) =>
  Number.isInteger(value)
    ? numberIn(value, name, min, max)
    : refuse(`${name} must be a whole number`);
const textIn = (value: unknown, name: string) =>
  typeof value === 'string' && value
    ? value
    : refuse(`${name} must be a non-empty string`);
const listIn = (value: unknown, name: string): readonly unknown[] =>
  Array.isArray(value) ? value : refuse(`${name} must be an array`);
const objectIn = (value: unknown, name: string) =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : refuse(`${name} must be an object`);
/** Reads some numbers of an object. */
const numbersIn = <K extends string>(
  value: unknown,
  keys: readonly K[],
  min?: number
) => {
  const from = objectIn(value, 'what has numbers');
  const read = {} as Record<K, number>;
  for (const key of keys) read[key] = numberIn(from[key], key, min);
  return read;
};
const PLACE = ['left', 'top'] as const;
const SIZE = ['height', 'width'] as const;
const oneOf = <T extends string>(
  value: unknown,
  name: string,
  options: readonly T[]
): T =>
  options.find((option) => option === value) ??
  refuse(`${name} must be one of ${options.join(', ')}`);
const STEPS = [100, 100, 1000, 1] as const;
const MAX_GRID = Number.MAX_SAFE_INTEGER / 4;
const toGrid = (value: number, steps: number) => {
  const grid = Math.round(value * steps) || 0;
  return Math.abs(grid) > MAX_GRID ? refuse('a sample lies too far out') : grid;
};
export const roundPixel = (value: number) => toGrid(value, 100) / 100;
export const roundSample = ([x, y, pressure, time]: InkSample): InkSample => [
  roundPixel(x),
  roundPixel(y),
  toGrid(pressure, 1000) / 1000,
  toGrid(time, 1),
];

/**
 * Packs samples as unpadded base64. Its bytes are varints: the count, then for
 * each sample the zigzag difference from the one before of x and y in
 * hundredths, pressure in thousandths and time in milliseconds.
 */
export const encodeSamples = (input: unknown): string => {
  const samples = listIn(input, 'samples');
  let bytes = '';
  const write = (value: number) => {
    let rest = value;
    for (; rest >= 0x80; rest = Math.floor(rest / 0x80)) {
      bytes += String.fromCharCode((rest % 0x80) | 0x80);
    }
    bytes += String.fromCharCode(rest);
  };
  const last = [0, 0, 0, 0];
  let time = 0;
  if (samples.length === 0) refuse('a mark needs at least one sample');
  write(samples.length);
  for (const value of samples) {
    const sample = listIn(value, 'a sample');
    if (sample.length !== 4) refuse('a sample is [x, y, pressure, time]');
    time = numberIn(sample[3], "a sample's time", time);
    numberIn(sample[2], "a sample's pressure", 0, 1);
    for (const [k, steps] of STEPS.entries()) {
      const grid = toGrid(numberIn(sample[k], 'a sample'), steps);
      const delta = grid - last[k];
      write(delta < 0 ? -delta * 2 - 1 : delta * 2);
      last[k] = grid;
    }
  }
  return btoa(bytes).replace(/=+$/, '');
};
const decodeSamples = (text: string): InkSample[] => {
  let bytes = '';
  let at = 0;
  const read = () => {
    let value = 0;
    for (let scale = 1; ; scale *= 0x80) {
      const byte = bytes.charCodeAt(at);
      at += 1;
      value += (byte & 0x7f) * scale;
      if (!(byte >= 0x80)) return value;
    }
  };
  try {
    bytes = atob(text);
  } catch {
    unreadable();
  }
  const count = read();
  const grid = [0, 0, 0, 0];
  if (count > bytes.length / 4) unreadable();
  const samples = Array.from({ length: count }, (): InkSample => {
    for (const k of STEPS.keys()) {
      const packed = read();
      grid[k] += packed % 2 === 0 ? packed / 2 : -(packed + 1) / 2;
    }
    return [grid[0] / 100, grid[1] / 100, grid[2] / 1000, grid[3]];
  });
  return encodeSamples(samples) === text ? samples : unreadable();
};
const BRUSH_STYLES: readonly InkBrushStyle[] = [
  'calligraphy',
  'dashed',
  'dotted',
  'fountain',
  'pencil',
  'solid',
];
const brushFields = (value: unknown): Partial<InkBrush> => {
  const { color, opacity, size, style } = objectIn(value, 'brush');
  return {
    ...(color !== undefined && { color: textIn(color, 'color') }),
    ...(opacity !== undefined && {
      opacity: numberIn(opacity, 'opacity', 0, 1),
    }),
    ...(size !== undefined && { size: numberIn(size, 'size', 0) }),
    ...(style !== undefined && { style: oneOf(style, 'style', BRUSH_STYLES) }),
  };
};
const brushIn = (value: unknown): InkBrush => {
  const { color, opacity, size, style } = brushFields(value);
  return color === undefined || opacity === undefined || size === undefined
    ? refuse('a brush needs a color, an opacity and a size')
    : { color, opacity, size, ...(style && style !== 'solid' && { style }) };
};
const isVisible = ({ opacity, size }: Partial<InkBrush>) =>
  opacity !== 0 && size !== 0;
export const isInkBrush = (value: unknown): value is InkBrush => {
  const brush = orUndefined(() => brushIn(value));
  return brush !== undefined && isVisible(brush);
};
export const brushPatch = (brush: Partial<InkBrush>): Props | null => {
  const fields = orUndefined(() => brushFields(brush));
  return fields && Object.keys(fields).length > 0 && isVisible(fields)
    ? { ...fields, ...(fields.style === 'solid' && { style: null }) }
    : null;
};
const LINE = ['end', 'left', 'top', 'width', 'height'] as const;
const RUN = ['at', 'start', 'end', 'left', 'width'] as const;
const pack = <K extends string>(
  items: ReadonlyArray<Readonly<Record<K, number>>>,
  keys: readonly K[]
) => items.flatMap((item) => keys.map((key) => item[key])).join(' ');
const unpack = <K extends string>(
  value: unknown,
  keys: readonly K[]
): ReadonlyArray<Readonly<Record<K, number>>> => {
  if (value === '') return [];
  const numbers = typeof value === 'string' ? value.split(' ').map(Number) : [];
  const isWhole = numbers.length % keys.length === 0;
  if (!isWhole || numbers.join(' ') !== value) unreadable();
  return Array.from({ length: numbers.length / keys.length }, (_, at) => {
    const item = {} as Record<K, number>;
    for (const [k, key] of keys.entries()) {
      item[key] = numbers[at * keys.length + k];
    }
    return item;
  });
};
type Copied = Omit<InkCopy, 'id'>;
const copyIn = (value: unknown): Copied => {
  const { block, lines, text, voids } = objectIn(value, 'a block');
  if (typeof text !== 'string') return refuse('text must be a string');
  let last = 0;
  const checked = listIn(lines, 'lines').map((raw) => {
    const { end } = objectIn(raw, 'a line');
    last = offsetIn(end, "a line's end", last, text.length);
    return { ...numbersIn(raw, PLACE), ...numbersIn(raw, SIZE, 0), end: last };
  });
  if (last !== text.length) refuse('lines must end where the text ends');
  if (voids !== undefined && text && !text.includes(INK_VOID)) {
    refuse('voids need an inline void in the text');
  }
  return {
    ...numbersIn(value, SIZE, 0),
    block: textIn(block, 'block'),
    lines: checked,
    text,
    ...(voids !== undefined && { voids: textIn(voids, 'voids') }),
  };
};
const runIn = (value: unknown, { lines, text }: Copied): InkRun => {
  const { end, start } = objectIn(value, 'a run');
  const from = offsetIn(start, "a run's start", 0, text.length);
  if (lines.length === 0) refuse('a block without lines has no words to mark');
  return {
    ...numbersIn(value, ['left']),
    ...numbersIn(value, ['width'], 0),
    end: offsetIn(end, "a run's end", from, text.length),
    start: from,
  };
};
const marginIn = (value: unknown): InkMargin => ({
  ...numbersIn(value, ['reach'], 0),
  side: oneOf(objectIn(value, 'margin').side, 'side', ['left', 'right']),
});
const markIn = (
  input: unknown,
  copyOf: (block: unknown, index: number) => Copied
) => {
  const { at, blocks, brush, direction, margin } = objectIn(input, 'a mark');
  const checked = listIn(blocks, 'blocks').map((value, index) => {
    const copy = copyOf(value, index);
    const runs = listIn(objectIn(value, 'a block').runs, 'runs');
    return {
      ...numbersIn(value, PLACE),
      copy,
      runs: runs.map((run) => runIn(run, copy)),
    };
  });
  const names = new Set(checked.map(({ copy }) => copy.block));
  if (names.size === 0 || names.size < checked.length) {
    refuse('a mark names one block or more, each once');
  }
  if (margin && checked.some(({ runs }) => runs.length > 0)) {
    refuse('a margin note marks no words');
  }
  return {
    blocks: checked,
    fields: {
      at: numberIn(at, 'at', 0),
      brush: brushIn(brush),
      direction: oneOf(direction, 'direction', ['ltr', 'rtl']),
      ...(margin !== undefined && { margin: marginIn(margin) }),
    },
  };
};
export const encodeMark = (
  input: InkMarkInput,
  author: string,
  voidsOf: (block: string, text: string) => string | undefined
): Readonly<{
  copies: ReadonlyArray<Readonly<{ id: string; record: Props }>>;
  record: Props;
}> => {
  const { blocks, fields } = markIn(input, (block) => {
    const copy = copyIn(block);
    return Object.hasOwn(objectIn(block, 'a block'), 'voids')
      ? copy
      : { ...copy, voids: voidsOf(copy.block, copy.text) };
  });
  const { at, brush, direction, margin } = fields;
  return {
    copies: blocks.map(({ copy }) => {
      const { block, height, lines, text, voids, width } = copy;
      // The id hashes this record, so its key order is part of the format.
      const record = {
        block,
        height,
        lines: pack(lines, LINE),
        text,
        width,
        ...(voids !== undefined && { voids }),
      };
      return { id: `p_${digest(JSON.stringify(record))}`, record };
    }),
    record: {
      ...brush,
      at,
      author,
      direction,
      origins: pack(blocks, PLACE),
      points: encodeSamples(input.samples),
      ...(margin ?? {
        runs: pack(
          blocks.flatMap(({ runs }, index) =>
            runs.map((run) => ({ ...run, at: index }))
          ),
          RUN
        ),
      }),
    },
  };
};
export const decodeCopy = (id: string, record: Props): InkCopy | undefined =>
  orUndefined(() => {
    const lines = unpack(record.lines, LINE);
    return { id, ...copyIn({ ...record, lines }) };
  });
export const decodeMark = (
  id: string,
  { author, points, reach, runs, side, ...record }: Props,
  copies: ReadonlyArray<InkCopy | undefined>
): InkMark | undefined =>
  orUndefined(() => {
    const origins = unpack(record.origins, PLACE);
    const marked = runs === undefined ? [] : unpack(runs, RUN);
    if (
      origins.length !== copies.length ||
      marked.some(({ at }, index) => !copies[at] || at < marked[index - 1]?.at)
    ) {
      unreadable();
    }
    const { blocks, fields } = markIn(
      {
        ...record,
        blocks: origins.map((origin, index) => ({
          ...origin,
          runs: marked.filter(({ at }) => at === index),
        })),
        brush: record,
        margin: runs === undefined ? { reach, side } : undefined,
      },
      (_, index) => copies[index] ?? unreadable()
    );
    return {
      ...fields,
      author: typeof author === 'string' ? author : unreadable(),
      blocks: blocks.map(({ copy: _, ...block }, index) => ({
        ...block,
        copy: copies[index]?.id ?? '',
      })),
      id,
      samples: decodeSamples(textIn(points, 'points')),
    };
  });
