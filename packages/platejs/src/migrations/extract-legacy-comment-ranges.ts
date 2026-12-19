import {
  type Descendant,
  isElementNode,
  isTextNode,
  type Path,
  type Point,
} from '../core';

/** Document anchor and focus range extracted for a legacy comment thread. */
export interface LegacyCommentRange {
  readonly anchor: Point;
  readonly focus: Point;
}

/** Diagnostic report entry describing anomalies found during legacy comment extraction. */
export type LegacyCommentExtractionReportEntry =
  | Readonly<{ code: 'missing-thread'; id: string }>
  | Readonly<{
      code: 'invalid-range';
      id: string;
      path: Path;
      reason: 'empty-text' | 'non-text-node' | 'void-or-caption';
    }>
  | Readonly<{
      code: 'malformed-key';
      key: string;
      path: Path;
    }>
  | Readonly<{
      code: 'split-range';
      id: string;
      segments: number;
    }>;

/** Options supplying known comment thread IDs for legacy range extraction. */
export interface ExtractLegacyCommentRangesOptions {
  readonly threadIds?: readonly string[];
}

/** Result containing the cleaned document, extracted comment ranges, and diagnostic report. */
export interface ExtractLegacyCommentRangesResult {
  readonly document: Descendant[];
  readonly ranges: Record<string, LegacyCommentRange>;
  readonly report: LegacyCommentExtractionReportEntry[];
}

const LEGACY_VOID_TYPES = new Set([
  'audio',
  'date',
  'equation',
  'excalidraw',
  'file',
  'horizontalRule',
  'hr',
  'image',
  'img',
  'inline_equation',
  'media_embed',
  'mention',
  'toc',
  'video',
]);

function isLegacyCommentProperty(key: string): boolean {
  return key === 'comment' || key.startsWith('comment_');
}

/**
 * Extracts legacy inline `comment` / `comment_<id>` leaf marks from a document
 * into `{ document, ranges, report }` matching Space's historical comment upgrade contract.
 */
export function extractLegacyCommentRanges(
  document: readonly Descendant[],
  options: ExtractLegacyCommentRangesOptions = {}
): ExtractLegacyCommentRangesResult {
  const report: LegacyCommentExtractionReportEntry[] = [];
  interface Segment {
    readonly id: string;
    readonly path: Path;
    readonly textLength: number;
    readonly visibleAfter: number;
    readonly visibleBefore: number;
  }
  const segments: Segment[] = [];
  const firstSeenIds: string[] = [];
  const seenIdSet = new Set<string>();
  let visibleTextCount = 0;

  const sanitizeNode = (
    node: Descendant,
    path: Path,
    insideVoid: boolean,
    inCaption = false
  ): Descendant => {
    const rec = node as Record<string, unknown>;
    const validIds: string[] = [];

    for (const key of Object.keys(rec)) {
      if (!isLegacyCommentProperty(key) || key === 'comment') continue;
      const id = key.slice('comment_'.length);
      if (id.length === 0 || rec[key] !== true) {
        report.push({ code: 'malformed-key', key, path });
        continue;
      }
      validIds.push(id);
      if (!seenIdSet.has(id)) {
        seenIdSet.add(id);
        firstSeenIds.push(id);
      }
    }

    if (isTextNode(node)) {
      const { text } = node;
      const visibleBefore = visibleTextCount;
      if (!insideVoid && !inCaption && text.length > 0) {
        visibleTextCount += text.length;
      }
      for (const id of validIds) {
        if (insideVoid || inCaption) {
          report.push({
            code: 'invalid-range',
            id,
            path,
            reason: 'void-or-caption',
          });
          continue;
        }
        if (text.length === 0) {
          report.push({
            code: 'invalid-range',
            id,
            path,
            reason: 'empty-text',
          });
          continue;
        }
        segments.push({
          id,
          path,
          textLength: text.length,
          visibleAfter: visibleTextCount,
          visibleBefore,
        });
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

    const entries: Array<[string, unknown]> = [];
    for (const [k, v] of Object.entries(rec)) {
      if (!isLegacyCommentProperty(k)) entries.push([k, v]);
    }
    const sanitized = Object.fromEntries(entries) as Record<string, unknown>;

    if (Array.isArray(rec.caption)) {
      sanitized.caption = (rec.caption as readonly Descendant[]).map((c) =>
        sanitizeNode(c, path, true, true)
      );
    }
    if (isElementNode(node)) {
      const childVoid = insideVoid || LEGACY_VOID_TYPES.has(node.type);
      sanitized.children = node.children.map((c, idx) =>
        sanitizeNode(c, inCaption ? path : [...path, idx], childVoid, inCaption)
      );
    }
    return sanitized as unknown as Descendant;
  };

  const sanitizedDoc = document.map((node, idx) =>
    sanitizeNode(node, [idx], false)
  );

  const threadIdSet = options.threadIds
    ? new Set(options.threadIds)
    : undefined;
  const ranges = Object.create(null) as Record<string, LegacyCommentRange>;

  for (const id of firstSeenIds) {
    const idSegs = segments.filter((s) => s.id === id);
    if (idSegs.length > 0) {
      const groups: LegacyCommentRange[] = [];
      let curStart = idSegs[0];
      let curEnd = idSegs[0];
      for (let i = 1; i < idSegs.length; i += 1) {
        const seg = idSegs[i];
        if (seg.visibleBefore !== curEnd.visibleAfter) {
          groups.push({
            anchor: { offset: 0, path: curStart.path },
            focus: { offset: curEnd.textLength, path: curEnd.path },
          });
          curStart = seg;
        }
        curEnd = seg;
      }
      groups.push({
        anchor: { offset: 0, path: curStart.path },
        focus: { offset: curEnd.textLength, path: curEnd.path },
      });

      if (groups.length > 1) {
        report.push({ code: 'split-range', id, segments: groups.length });
      } else {
        ranges[id] = groups[0];
      }
    }

    if (threadIdSet && !threadIdSet.has(id)) {
      report.push({ code: 'missing-thread', id });
    }
  }

  return { document: sanitizedDoc, ranges, report };
}
