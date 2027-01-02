import type { Descendant, Path, Range } from './detached.internal';
import { V53_VOID_ELEMENT_TYPES } from './v54-context.internal';

/** One problem the extractor found in a thread's legacy comment marks. */
export type LegacyCommentReportRow =
  | Readonly<{ code: 'anonymous-comment'; path: Path }>
  | Readonly<{ code: 'draft-only'; path: Path }>
  | Readonly<{
      code: 'invalid-range';
      id: string;
      path: Path;
      reason:
        | 'caption-text'
        | 'empty-text'
        | 'non-boolean-mark'
        | 'non-text-node';
    }>
  | Readonly<{ code: 'missing-thread'; id: string }>
  | Readonly<{ code: 'orphan-id'; id: string; path: Path }>
  /** Unmarked visible text split the thread into these ranges, in order. */
  | Readonly<{ code: 'split-group'; id: string; ranges: readonly Range[] }>;

/** Stored thread ids, so a marked id without a thread is reported. */
export type ExtractLegacyCommentRangesOptions = Readonly<{
  threadIds?: readonly string[] | ReadonlySet<string>;
}>;

/**
 * The sanitized document, one range per thread id into it, ready for
 * `migrateDocument`'s `ranges`, and every mark problem found.
 */
export type ExtractLegacyCommentRangesResult = Readonly<{
  document: readonly Descendant[];
  ranges: Readonly<Record<string, Range>>;
  report: readonly LegacyCommentReportRow[];
}>;

const COMMENT_PREFIX = 'comment_';
const DRAFT_KEY = 'comment_draft';
const isLegacyKey = (k: string) =>
  k === 'comment' || k === 'commentTransient' || k.startsWith(COMMENT_PREFIX);

/**
 * Extracts legacy document comment marks for an offline application migration.
 * The returned document contains no live comment compatibility properties, and
 * each range points into it, so pass both to one `migrateDocument` call.
 */
export const extractLegacyCommentRanges = (
  document: readonly Descendant[],
  options: ExtractLegacyCommentRangesOptions = {}
): ExtractLegacyCommentRangesResult => {
  const report: LegacyCommentReportRow[] = [];
  const firstSeenIds: string[] = [];
  const seenIds = new Set<string>();
  const segments: Array<
    Readonly<{
      id: string;
      path: Path;
      textLength: number;
      visibleAfter: number;
      visibleBefore: number;
    }>
  > = [];
  let visibleCount = 0;

  const sanitize = (
    node: Descendant,
    path: Path,
    insideVoid: boolean,
    inCaption = false
  ): Descendant => {
    const rec = node as unknown as Readonly<Record<string, unknown>>;
    const validIds: string[] = [];
    for (const [k, v] of Object.entries(rec)) {
      if (!k.startsWith(COMMENT_PREFIX) || k === DRAFT_KEY) continue;
      const id = k.slice(COMMENT_PREFIX.length);
      if (v === true) {
        if (!seenIds.has(id)) {
          seenIds.add(id);
          firstSeenIds.push(id);
        }
        validIds.push(id);
      } else if (v !== false && v !== undefined) {
        report.push({
          code: 'invalid-range',
          id,
          path,
          reason: 'non-boolean-mark',
        });
      }
    }
    const text = typeof rec.text === 'string' ? rec.text : null;
    if (text !== null) {
      const visibleBefore = visibleCount;
      if (!insideVoid && !inCaption && text.length) visibleCount += 1;
      if (rec.comment === true && !validIds.length) {
        report.push({
          code: rec[DRAFT_KEY] === true ? 'draft-only' : 'anonymous-comment',
          path,
        });
      }
      for (const id of validIds) {
        if (rec.comment !== true) report.push({ code: 'orphan-id', id, path });
        if (inCaption || !text.length) {
          report.push({
            code: 'invalid-range',
            id,
            path,
            reason: inCaption ? 'caption-text' : 'empty-text',
          });
        } else {
          segments.push({
            id,
            path,
            textLength: text.length,
            visibleAfter: visibleCount,
            visibleBefore,
          });
        }
      }
    } else {
      for (const id of validIds) {
        report.push({
          code: 'invalid-range',
          id,
          path,
          reason: 'non-text-node',
        });
      }
    }

    const out = Object.fromEntries(
      Object.entries(rec).filter(([k]) => !isLegacyKey(k))
    ) as Record<string, unknown>;
    if (Array.isArray(rec.caption)) {
      out.caption = rec.caption.map((c) =>
        sanitize(c as Descendant, path, insideVoid, true)
      );
    }
    if (Array.isArray(rec.children)) {
      const nextVoid =
        insideVoid ||
        (typeof rec.type === 'string' && V53_VOID_ELEMENT_TYPES.has(rec.type));
      out.children = rec.children.map((c, i) =>
        sanitize(
          c as Descendant,
          inCaption ? path : [...path, i],
          nextVoid,
          inCaption
        )
      );
    }
    return out as Descendant;
  };

  const sanitizedDocument = document.map((n, i) => sanitize(n, [i], false));
  const byId = new Map<string, Array<{ range: Range; visibleAfter: number }>>();
  for (const seg of segments) {
    const groups = byId.get(seg.id) ?? [];
    const prev = groups.at(-1);
    if (prev && prev.visibleAfter === seg.visibleBefore) {
      prev.visibleAfter = seg.visibleAfter;
      prev.range = {
        anchor: prev.range.anchor,
        focus: { offset: seg.textLength, path: seg.path },
      };
    } else {
      groups.push({
        range: {
          anchor: { offset: 0, path: seg.path },
          focus: { offset: seg.textLength, path: seg.path },
        },
        visibleAfter: seg.visibleAfter,
      });
    }
    byId.set(seg.id, groups);
  }

  const ranges: Record<string, Range> = Object.create(null);
  for (const id of firstSeenIds) {
    const groups = byId.get(id);
    if (!groups) continue;
    if (groups.length > 1) {
      report.push({
        code: 'split-group',
        id,
        ranges: groups.map((g) => g.range),
      });
    } else ranges[id] = groups[0].range;
  }
  const threadIds = options.threadIds ? new Set(options.threadIds) : undefined;
  if (threadIds) {
    for (const id of firstSeenIds) {
      if (!threadIds.has(id)) report.push({ code: 'missing-thread', id });
    }
  }
  return { document: sanitizedDocument, ranges, report };
};
