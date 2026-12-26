import type { Descendant } from '../../../core';
import type { EditorDocumentRecords } from '../../internal/plateAdapter.internal';
import type { DocxRawBodySpan } from '../../internal/sourceEnvelope';

export const isPlainRecord = (
  value: unknown
): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

export const canonicalizeValue = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonicalizeValue);
  if (value && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};

    for (const key of Object.keys(value).sort()) {
      const entry = (value as Record<string, unknown>)[key];

      if (entry !== undefined) {
        sorted[key] = canonicalizeValue(entry);
      }
    }

    return sorted;
  }

  return value;
};

const movedStandingOfMarks = (
  authored: readonly unknown[]
): ReadonlySet<string> => {
  const out = new Set<string>();

  for (const member of authored) {
    if (
      member &&
      typeof member === 'object' &&
      (member as Record<string, unknown>).kind === 'moved' &&
      typeof (member as Record<string, unknown>).of === 'string'
    ) {
      out.add((member as Record<string, unknown>).of as string);
    }
  }

  return out;
};

const isMovedStandingInsert = (
  entry: Record<string, unknown>,
  movedStandingOf: ReadonlySet<string>
): boolean =>
  entry.kind === 'insert' &&
  typeof entry.change === 'string' &&
  typeof entry.at === 'number' &&
  movedStandingOf.has(JSON.stringify([entry.change, entry.at]));

export const iterActiveAuthoredMembers = (
  authored: unknown,
  options?: Readonly<{
    excludeKinds?: ReadonlySet<string>;
    skipMovedInserts?: boolean;
  }>
): ReadonlyArray<Record<string, unknown>> => {
  if (!Array.isArray(authored)) return [];
  const excludeKinds = options?.excludeKinds;
  const skipMovedInserts =
    options?.skipMovedInserts ?? Boolean(excludeKinds?.has('moved'));
  const movedStandingOf = skipMovedInserts
    ? movedStandingOfMarks(authored)
    : null;
  const out: Array<Record<string, unknown>> = [];

  for (const member of authored) {
    if (!member || typeof member !== 'object' || Array.isArray(member)) {
      continue;
    }
    const entry = member as Record<string, unknown>;

    if (
      excludeKinds &&
      typeof entry.kind === 'string' &&
      excludeKinds.has(entry.kind)
    ) {
      continue;
    }
    if (movedStandingOf && isMovedStandingInsert(entry, movedStandingOf)) {
      continue;
    }
    out.push(entry);
  }

  return out;
};

export const walkOverEntries = (
  over: unknown,
  visit: (entry: Record<string, unknown>) => boolean | void
): boolean => {
  if (!Array.isArray(over)) return true;

  for (const item of over) {
    if (Array.isArray(item)) {
      if (!walkOverEntries(item, visit)) return false;
      continue;
    }
    if (
      item &&
      typeof item === 'object' &&
      visit(item as Record<string, unknown>) === false
    ) {
      return false;
    }
  }

  return true;
};

export const extractRecordNode = (entry: unknown): Descendant | undefined => {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    return undefined;
  }
  const { node } = entry as Record<string, unknown>;

  return node && typeof node === 'object' && !Array.isArray(node)
    ? (node as Descendant)
    : undefined;
};

export const forEachReserveRecordNode = (
  records: EditorDocumentRecords | undefined,
  visit: (node: Descendant) => boolean | void
): boolean => {
  const reserveRecords = records?.['authored-reserves'];

  if (!reserveRecords || typeof reserveRecords !== 'object') return true;

  for (const entry of Object.values(reserveRecords)) {
    const node = extractRecordNode(entry);

    if (node && visit(node) === false) return false;
  }

  return true;
};

export const coalesceMappedBodySpans = (
  bodySpans: readonly DocxRawBodySpan[],
  resolveBlockRange: (
    blockIdx: number
  ) => Readonly<{ end: number; start: number }> | undefined
): readonly DocxRawBodySpan[] => {
  const mapped: DocxRawBodySpan[] = [];
  let cursor = 0;

  for (const span of bodySpans) {
    let blockStart: number;
    let blockEnd: number;

    if (span.blockStart < span.blockEnd) {
      let minStart = Number.POSITIVE_INFINITY;
      let maxEnd = -1;

      for (let idx = span.blockStart; idx < span.blockEnd; idx += 1) {
        const range = resolveBlockRange(idx);

        if (!range) continue;
        if (range.start < minStart) minStart = range.start;
        if (range.end > maxEnd) maxEnd = range.end;
      }
      if (maxEnd < 0) {
        blockStart = cursor;
        blockEnd = cursor;
      } else {
        blockStart = minStart;
        blockEnd = maxEnd;
        cursor = maxEnd;
      }
    } else {
      blockStart = cursor;
      blockEnd = cursor;
    }

    const prev = mapped.at(-1);

    if (
      prev &&
      blockStart < blockEnd &&
      prev.blockStart < prev.blockEnd &&
      blockStart < prev.blockEnd
    ) {
      mapped[mapped.length - 1] = Object.freeze({
        blockEnd: Math.max(prev.blockEnd, blockEnd),
        blockStart: Math.min(prev.blockStart, blockStart),
        xmlEnd: span.xmlEnd,
        xmlStart: prev.xmlStart,
      });
    } else {
      mapped.push(
        Object.freeze({
          blockEnd,
          blockStart,
          xmlEnd: span.xmlEnd,
          xmlStart: span.xmlStart,
        })
      );
    }
  }

  return Object.freeze(mapped);
};
