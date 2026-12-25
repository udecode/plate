import type { BrowserHandleRead } from 'platejs/testing';

import { BROWSER_HANDLE_KEY } from './constants';

const KiB = 1024;

export const readOptions = {
  budgets: {
    blocks: 16 * KiB,
    commit: 16 * KiB,
    frame: 1024 * KiB,
    inputState: 8 * KiB,
    selection: 4 * KiB,
    trace: 16 * KiB,
    value: 64 * KiB,
  },
  key: BROWSER_HANDLE_KEY,
  listItems: 100,
  nodeTextChars: 200,
  stringChars: 2000,
  traceEntries: 20,
  windowBlocks: 10,
};

export type FrameReadOptions = typeof readOptions;

export type FrameRead = {
  activeElement: string | null;
  editors: Array<Record<string, unknown>>;
  hasFocus: boolean;
};

export type FrameUnread = { state: 'unread'; reason: string; message?: string };

export type FrameField =
  | FrameUnread
  | { state: 'read'; value: unknown }
  | { state: 'cut'; value: unknown; note: string };

export type FrameCut = (value: unknown) => { value: unknown; note: string };

export type FrameHandle = Partial<BrowserHandleRead> & {
  getPathByNodeKey?: (key: string) => number[] | null;
};

// Self-contained factory embedded into readFrame; keep all helpers inside so
// Playwright serializes it with zero external closures.
export function createFrameBudgetTools({
  listItems,
  stringChars,
  windowBlocks,
}: {
  listItems: number;
  stringChars: number;
  windowBlocks: number;
}) {
  const encoder = new TextEncoder();

  const bytesOf = (value: unknown) =>
    encoder.encode(JSON.stringify(value) ?? 'null').length;

  const clip = <T extends string | null>(text: T, chars: number) =>
    text !== null && text.length > chars
      ? `${text.slice(0, chars)}… (${text.length} characters)`
      : text;

  const unread = (reason: string, message?: string): FrameUnread =>
    message === undefined
      ? { state: 'unread', reason }
      : { state: 'unread', reason, message: clip(message, 500) };

  const shortenNote = `strings over ${stringChars} characters and lists over ${listItems} items shortened`;

  const shorten = (value: unknown): unknown => {
    if (typeof value === 'string') {
      return value.length > stringChars
        ? `${value.slice(0, stringChars)}… (${value.length} characters)`
        : value;
    }
    if (Array.isArray(value)) {
      const kept = value.slice(0, listItems).map(shorten);

      return value.length > listItems
        ? [...kept, `… (${value.length} items)`]
        : kept;
    }
    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value).map(([name, item]) => [name, shorten(item)])
      );
    }

    return value;
  };

  const shortened: FrameCut = (value) => ({
    note: shortenNote,
    value: shorten(value),
  });

  const fit = (value: unknown, budget: number, cut = shortened): FrameField => {
    const bytes = bytesOf(value);

    if (bytes <= budget) return { state: 'read', value };

    const smaller = cut(value);
    const smallerBytes = bytesOf(smaller.value);

    if (smallerBytes <= budget) return { state: 'cut', ...smaller };

    return unread(
      'over-budget',
      `${bytes} bytes, still ${smallerBytes} after cutting (${smaller.note}), past the ${budget} byte limit`
    );
  };

  const call = (
    handle: FrameHandle | undefined,
    name: keyof BrowserHandleRead
  ): FrameUnread | { value: unknown } => {
    if (!handle) return unread('no-handle');

    const getter = handle[name];

    if (typeof getter !== 'function') return unread('no-getter');

    try {
      const raw: unknown = getter.call(handle);

      if (
        raw instanceof Node ||
        raw instanceof AbstractRange ||
        raw instanceof Selection
      ) {
        return unread('dom-object', `${name} returned a DOM object`);
      }

      return { value: JSON.parse(JSON.stringify(raw ?? null)) };
    } catch (error) {
      return unread('threw', String((error as Error)?.message ?? error));
    }
  };

  const read = (
    handle: FrameHandle | undefined,
    name: keyof BrowserHandleRead,
    budget: number,
    cut?: FrameCut
  ): FrameField => {
    const result = call(handle, name);

    return 'state' in result ? result : fit(result.value, budget, cut);
  };

  const createWindowedPicker = (centers: number[]) => {
    const keptRanges = (count: number) => {
      const ranges: Array<[number, number]> = [];

      for (const center of centers) {
        const from = Math.max(0, center - windowBlocks);
        const to = Math.min(count - 1, center + windowBlocks);
        const last = ranges.at(-1);

        if (from > to) continue;
        if (last && from <= last[1] + 1) {
          last[1] = Math.max(last[1], to);
        } else {
          ranges.push([from, to]);
        }
      }

      if (ranges.length > 0) return { around: true, ranges };

      return {
        around: false,
        ranges:
          count > 0
            ? [
                [0, Math.min(count, 2 * windowBlocks + 1) - 1] as [
                  number,
                  number,
                ],
              ]
            : [],
      };
    };

    return (
      count: number,
      budget: number,
      pick: (keep: (index: number) => boolean) => unknown[]
    ) => {
      const { around, ranges } = keptRanges(count);
      const kept = {
        blockCount: count,
        kept: ranges,
        blocks: pick((block) =>
          ranges.some(([from, to]) => block >= from && block <= to)
        ),
      };
      const note = `kept blocks ${
        ranges.map(([from, to]) => `${from} to ${to}`).join(', ') || 'none'
      } of ${count}, ${
        around
          ? 'around the selection ends'
          : 'from the start, with no selection'
      }`;

      return bytesOf(kept) <= budget
        ? { note, value: kept }
        : { note: `${note}; ${shortenNote}`, value: shorten(kept) };
    };
  };

  return {
    bytesOf,
    call,
    clip,
    createWindowedPicker,
    fit,
    read,
    shorten,
    shortened,
    shortenNote,
    unread,
  };
}
