import {
  type DocumentValue,
  type ElementNode,
  isSafeObjectKey,
  type Path,
} from '../core';

/** Recorded text insertion or deletion suggestion attached to a document path. */
export type SuggestionRecord = {
  readonly authorId: string;
  readonly createdAt: number;
  readonly data?: Readonly<Record<string, unknown>>;
  readonly groupId?: string;
  readonly id: string;
  readonly kind: 'delete' | 'insert';
  readonly offset: number;
  readonly path: Path;
  readonly root?: string;
  readonly text: string;
};

/** Projection target for `projectAuthoredDocument`: `'proposed'` applies pending suggestions, `'accepted'` drops them. */
export type AuthoredFormatProjection = 'accepted' | 'proposed';

/** Diagnostic emitted when `projectAuthoredDocument` warns or refuses a projection. */
export interface AuthoredProjectionDiagnostic {
  readonly code?: string;
  readonly message: string;
  readonly severity?: 'error' | 'info' | 'warning';
}

/** Result returned by `projectAuthoredDocument`. */
export interface AuthoredDocumentProjection {
  readonly diagnostics: readonly AuthoredProjectionDiagnostic[];
  readonly document: DocumentValue & {
    readonly children: readonly ElementNode[];
    readonly roots?: Readonly<Record<string, readonly ElementNode[]>>;
  };
  readonly ok: true;
  readonly pending: number;
}

export type ProposedLeafSegment =
  | {
      readonly baseEnd: number;
      readonly baseStart: number;
      readonly kind: 'base';
      readonly propEnd: number;
      readonly propStart: number;
      readonly text: string;
    }
  | {
      readonly baseOffset: number;
      readonly kind: 'insert';
      readonly propEnd: number;
      readonly propStart: number;
      readonly sug: SuggestionRecord;
      readonly text: string;
    };

const TRAILING_NUM_RE = /^(.*?)(\d+)$/;

/** Compares suggestion IDs using numeric order on trailing digits (sug_a_2 < sug_a_10). */
function compareSuggestionIds(a: string, b: string): number {
  const ma = TRAILING_NUM_RE.exec(a);
  const mb = TRAILING_NUM_RE.exec(b);
  if (ma && mb && ma[1] === mb[1]) {
    const na = Number(ma[2]);
    const nb = Number(mb[2]);
    if (na !== nb) return na - nb;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

function isSuggestionRecord(v: unknown): v is SuggestionRecord {
  if (!v || typeof v !== 'object') return false;
  const r = v as Record<string, unknown>;
  return (
    typeof r.id === 'string' &&
    (r.kind === 'insert' || r.kind === 'delete') &&
    typeof r.offset === 'number' &&
    Number.isFinite(r.offset) &&
    Array.isArray(r.path) &&
    typeof r.text === 'string'
  );
}

export function readSuggestionsFromRecords(
  records:
    | Readonly<Record<string, Readonly<Record<string, unknown>>>>
    | undefined
): SuggestionRecord[] {
  const col =
    records && Object.hasOwn(records, 'suggestions')
      ? records.suggestions
      : undefined;
  if (!col) return [];
  const out: SuggestionRecord[] = [];
  for (const k of Object.keys(col)) {
    if (!isSafeObjectKey(k)) continue;
    const item = col[k];
    if (isSuggestionRecord(item) && item.id === k) {
      out.push(item);
    }
  }
  out.sort(
    (a, b) => a.createdAt - b.createdAt || compareSuggestionIds(a.id, b.id)
  );
  return out;
}

export function readSuggestionsFromValue(
  value: DocumentValue
): SuggestionRecord[] {
  return readSuggestionsFromRecords(value.records);
}

export function buildMergedDeleteIntervals(
  baseText: string,
  sugs: readonly SuggestionRecord[]
): Array<{ end: number; start: number }> {
  const len = baseText.length;
  const rawDeletes: Array<{ end: number; start: number }> = [];
  for (const sug of sugs) {
    if (sug.kind !== 'delete') continue;
    const start = Math.max(0, Math.min(Math.floor(sug.offset), len));
    const end = Math.max(start, Math.min(start + sug.text.length, len));
    if (end > start) rawDeletes.push({ end, start });
  }
  rawDeletes.sort((a, b) => a.start - b.start || a.end - b.end);
  const deletes: Array<{ end: number; start: number }> = [];
  for (const del of rawDeletes) {
    const prev = deletes.at(-1);
    if (prev && del.start <= prev.end) {
      if (del.end > prev.end) prev.end = del.end;
    } else {
      deletes.push(del);
    }
  }
  return deletes;
}

/**
 * Single unified segment builder shared by proposed rendering and proposed-offset
 * editing so surviving base slices and pending inserts always match 1:1.
 */
export function buildLeafProposedSegments(
  baseText: string,
  sugs: readonly SuggestionRecord[]
): ProposedLeafSegment[] {
  const len = baseText.length;
  const deletes = buildMergedDeleteIntervals(baseText, sugs);
  const inserts: Array<{
    readonly clampedOffset: number;
    readonly sug: SuggestionRecord;
  }> = [];
  for (const sug of sugs) {
    if (sug.kind === 'insert' && sug.text.length > 0) {
      inserts.push({
        clampedOffset: Math.max(0, Math.min(Math.floor(sug.offset), len)),
        sug,
      });
    }
  }

  inserts.sort(
    (a, b) =>
      a.clampedOffset - b.clampedOffset ||
      a.sug.createdAt - b.sug.createdAt ||
      compareSuggestionIds(a.sug.id, b.sug.id)
  );

  const segments: ProposedLeafSegment[] = [];
  let pos = 0;
  let propCursor = 0;
  let delIdx = 0;
  let insIdx = 0;

  while (pos <= len) {
    while (insIdx < inserts.length && inserts[insIdx].clampedOffset === pos) {
      const { sug } = inserts[insIdx];
      segments.push({
        baseOffset: pos,
        kind: 'insert',
        propEnd: propCursor + sug.text.length,
        propStart: propCursor,
        sug,
        text: sug.text,
      });
      propCursor += sug.text.length;
      insIdx += 1;
    }
    if (pos === len) break;

    while (delIdx < deletes.length && deletes[delIdx].end <= pos) {
      delIdx += 1;
    }
    const activeDel = deletes[delIdx];
    const nextIns =
      insIdx < inserts.length ? inserts[insIdx].clampedOffset : len;

    if (activeDel && activeDel.start <= pos && pos < activeDel.end) {
      pos = Math.min(activeDel.end, nextIns);
    } else {
      const nextDelStart = activeDel ? activeDel.start : len;
      const stop = Math.min(len, nextIns, nextDelStart);
      const endPos = stop > pos ? stop : pos + 1;
      const slice = baseText.slice(pos, endPos);
      segments.push({
        baseEnd: endPos,
        baseStart: pos,
        kind: 'base',
        propEnd: propCursor + slice.length,
        propStart: propCursor,
        text: slice,
      });
      propCursor += slice.length;
      pos = endPos;
    }
  }

  return segments;
}
