import {
  PathApi,
  type Point,
  PointApi,
  type Range,
  RangeApi,
  TextApi,
} from '../../../core';
import type {
  EditorStateView,
  EditorTransactionSpecBuilder,
} from '../../../facade';
import type { Editor } from '../../editor';

type ComboboxRead =
  | Editor['read']
  | EditorStateView
  | EditorTransactionSpecBuilder;

export type ComboboxPolicy = Readonly<{
  label: string;
  maxQueryLength: number;
  queryPattern: RegExp | null;
  trigger: string | readonly string[];
  triggerPreviousCharPattern: RegExp | null;
  triggerQuery: ((editor: Editor) => boolean) | null;
}>;

export type TypedInsertion = Readonly<{ caret: Point; length: number }>;

const stateless = (pattern: RegExp) =>
  pattern.global || pattern.sticky
    ? new RegExp(pattern.source, pattern.flags.replace(/[gy]/g, ''))
    : pattern;

const rootOf = (point: Point) => point.root ?? 'main';

export const isAdjacentTextBoundary = (
  read: ComboboxRead,
  from: Point,
  to: Point
) => {
  if (
    rootOf(from) !== rootOf(to) ||
    !PathApi.equals(PathApi.parent(from.path), PathApi.parent(to.path)) ||
    PointApi.isAfter(from, to)
  ) {
    return false;
  }

  const parent = PathApi.parent(from.path);
  const first = from.path.at(-1) ?? 0;
  const last = to.path.at(-1) ?? 0;

  for (let index = first; index <= last; index += 1) {
    const node = read.nodes.get([...parent, index])?.[0];

    if (!TextApi.isText(node)) return false;

    const start = index === first ? from.offset : 0;
    const end = index === last ? to.offset : node.text.length;

    if (end > start) return false;
  }

  return true;
};

const readTextBeforeCaret = (
  read: ComboboxRead,
  caret: Point,
  length: number
) => {
  const parent = PathApi.parent(caret.path);
  const leaves: Array<{ path: number[]; start: number; text: string }> = [];
  let collected = 0;

  for (
    let index = caret.path.at(-1) ?? 0;
    index >= 0 && collected < length;
    index -= 1
  ) {
    const path = [...parent, index];
    const node = read.nodes.get(path)?.[0];

    if (!TextApi.isText(node)) break;

    const end = leaves.length === 0 ? caret.offset : node.text.length;
    const start = Math.max(0, end - (length - collected));

    leaves.push({ path, start, text: node.text.slice(start, end) });
    collected += end - start;
  }

  leaves.reverse();

  const text = leaves.map((leaf) => leaf.text).join('');
  const pointAt = (offset: number, edge: 'end' | 'start'): Point => {
    let rest = offset;

    for (const leaf of leaves) {
      if (
        edge === 'start'
          ? rest < leaf.text.length
          : leaf.text.length > 0 && rest <= leaf.text.length
      ) {
        return { ...caret, offset: leaf.start + rest, path: leaf.path };
      }

      rest -= leaf.text.length;
    }

    return caret;
  };

  return { pointAt, text };
};

export const isComboboxQuery = (query: string, policy: ComboboxPolicy) => {
  const triggerWasProse = /^\s/.test(query);

  if (query.length > policy.maxQueryLength || triggerWasProse) return false;

  const pattern = policy.queryPattern ? stateless(policy.queryPattern) : null;

  for (const char of query) {
    if (char === '\n' || (pattern && !pattern.test(char))) return false;
  }

  return true;
};

const readTriggerAndQuery = (
  read: ComboboxRead,
  start: Point,
  end: Point,
  caret: Point,
  maxTotalLength: number
) => {
  const parent = PathApi.parent(caret.path);
  const first = start.path.at(-1) ?? 0;
  const endLeaf = end.path.at(-1) ?? 0;
  const last = caret.path.at(-1) ?? 0;
  let total = 0;
  let triggerLen = 0;
  const parts: string[] = [];

  for (let index = first; index <= last; index += 1) {
    const node = read.nodes.get([...parent, index])?.[0];

    if (!TextApi.isText(node)) return null;

    const from = index === first ? start.offset : 0;
    const to = index === last ? caret.offset : node.text.length;
    const sliceLen = to - from;

    total += sliceLen;
    if (total > maxTotalLength) return null;

    if (index < endLeaf) {
      triggerLen += sliceLen;
    } else if (index === endLeaf) {
      triggerLen += end.offset - from;
    }

    parts.push(node.text.slice(from, to));
  }

  const run = parts.join('');

  return {
    query: run.slice(triggerLen),
    trigger: run.slice(0, triggerLen),
  };
};

const normalizeComboboxTriggers = (
  trigger: ComboboxPolicy['trigger']
): readonly string[] => {
  if (typeof trigger === 'string') {
    return trigger ? [trigger] : [];
  }

  const unique: string[] = [];

  for (const candidate of trigger) {
    if (candidate && !unique.includes(candidate)) {
      unique.push(candidate);
    }
  }

  return unique;
};

export const sameComboboxTriggers = (
  a: ComboboxPolicy['trigger'],
  b: ComboboxPolicy['trigger']
): boolean => {
  if (a === b) return true;
  if (typeof a === 'string' && typeof b === 'string') return false;

  const listA = normalizeComboboxTriggers(a);
  const listB = normalizeComboboxTriggers(b);

  return (
    listA.length === listB.length &&
    listA.every((value, index) => value === listB[index])
  );
};

const matchesPolicyTrigger = (
  policyTrigger: ComboboxPolicy['trigger'],
  triggerText: string
): boolean =>
  typeof policyTrigger === 'string'
    ? policyTrigger === triggerText
    : policyTrigger.includes(triggerText);

const findLatestTriggerInText = (
  text: string,
  typedFrom: number,
  triggerText: string,
  previousPattern: RegExp | null
): { end: number; start: number } | null => {
  if (!triggerText) return null;

  let searchFrom = text.length;

  while (searchFrom >= 0) {
    const start = text.lastIndexOf(triggerText, searchFrom);

    if (start === -1) return null;

    const end = start + triggerText.length;

    if (end <= typedFrom) return null;

    if (!previousPattern) {
      return { end, start };
    }

    // The run stops at a block start or an inline element's edge, where the
    // previous character is ''.
    const previousChar = start > 0 ? text.slice(start - 1, start) : '';

    if (previousPattern.test(previousChar)) {
      return { end, start };
    }

    searchFrom = start - 1;
  }

  return null;
};

export const findTypedTrigger = (
  read: ComboboxRead,
  { caret, length }: TypedInsertion,
  policy: ComboboxPolicy
): Range | null => {
  if (typeof policy.trigger === 'string') {
    if (!policy.trigger) return null;

    const run = readTextBeforeCaret(
      read,
      caret,
      length + policy.trigger.length + 1
    );
    const typedFrom = Math.max(0, run.text.length - length);
    const previousPattern = policy.triggerPreviousCharPattern
      ? stateless(policy.triggerPreviousCharPattern)
      : null;
    const hit = findLatestTriggerInText(
      run.text,
      typedFrom,
      policy.trigger,
      previousPattern
    );

    return hit
      ? {
          anchor: run.pointAt(hit.start, 'start'),
          focus: run.pointAt(hit.end, 'end'),
        }
      : null;
  }

  let maxTriggerLength = 0;

  for (const candidate of policy.trigger) {
    if (candidate.length > maxTriggerLength) {
      maxTriggerLength = candidate.length;
    }
  }

  if (maxTriggerLength === 0) return null;

  const run = readTextBeforeCaret(read, caret, length + maxTriggerLength + 1);
  const typedFrom = Math.max(0, run.text.length - length);
  const previousPattern = policy.triggerPreviousCharPattern
    ? stateless(policy.triggerPreviousCharPattern)
    : null;
  let best: { end: number; start: number } | null = null;

  for (const candidate of policy.trigger) {
    const hit = findLatestTriggerInText(
      run.text,
      typedFrom,
      candidate,
      previousPattern
    );

    if (
      hit &&
      (!best ||
        hit.start > best.start ||
        (hit.start === best.start && hit.end > best.end))
    ) {
      best = hit;
    }
  }

  return best
    ? {
        anchor: run.pointAt(best.start, 'start'),
        focus: run.pointAt(best.end, 'end'),
      }
    : null;
};

export const readComboboxQuery = (
  read: ComboboxRead,
  {
    caret,
    typedExtentEnd,
    trigger,
    triggerText,
  }: Readonly<{
    caret: Point;
    typedExtentEnd: Point;
    trigger: Range;
    triggerText: string;
  }>,
  policy: ComboboxPolicy
): string | null => {
  const [start, end] = RangeApi.edges(trigger);

  if (
    !matchesPolicyTrigger(policy.trigger, triggerText) ||
    rootOf(start) !== rootOf(caret) ||
    !PathApi.equals(PathApi.parent(start.path), PathApi.parent(caret.path)) ||
    PointApi.isBefore(caret, end) ||
    PointApi.isAfter(caret, typedExtentEnd)
  ) {
    return null;
  }

  const run = readTriggerAndQuery(
    read,
    start,
    end,
    caret,
    triggerText.length + policy.maxQueryLength
  );

  if (!run || run.trigger !== triggerText) return null;

  return isComboboxQuery(run.query, policy) ? run.query : null;
};
