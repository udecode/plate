import { type Point, rangeEnd, rangeStart } from '../../../core';
import { docxLossyContent } from '../../internal/diagnostics';
import { MAIN_ROOT_KEY } from '../../internal/plateAdapter.internal';
import type { DocxComment, DocxDiagnostic } from '../../internal/types';
import type {
  PendingBlock,
  PendingInline,
  TextSpanRecord,
} from './compileAstTypes';

type OffsetMarkerGroup = {
  collapsed: PendingInline[];
  ends: PendingInline[];
  starts: PendingInline[];
};

const spanKey = (root: string, pathKey: string, occurrence: number) =>
  `${root}\0${pathKey}\0${occurrence}`;

export const anchorCommentsOnAst = (
  blocks: PendingBlock[],
  textSpans: readonly TextSpanRecord[],
  comments: readonly DocxComment[],
  diagnostics: DocxDiagnostic[]
): ReadonlyArray<{
  comment: DocxComment;
  id: number;
  paragraphId: string;
}> => {
  if (comments.length === 0) return [];

  const spansByRootAndPath = new Map<string, TextSpanRecord[]>();

  for (const span of textSpans) {
    const key = `${span.root}\0${span.pathKey}`;
    const list = spansByRootAndPath.get(key) ?? [];

    list.push(span);
    spansByRootAndPath.set(key, list);
  }

  const hasUnownedSpanBetween = (
    startSpan: TextSpanRecord,
    endSpan: TextSpanRecord,
    root: string
  ): boolean => {
    if (root === MAIN_ROOT_KEY) return false;

    for (const span of textSpans) {
      if (
        span.order > startSpan.order &&
        span.order < endSpan.order &&
        span.root !== root
      ) {
        return true;
      }
    }

    return false;
  };

  const resolveEndpoints = (
    start: Point,
    end: Point
  ): readonly [TextSpanRecord, TextSpanRecord] | null => {
    const startRoot = start.root ?? MAIN_ROOT_KEY;
    const endRoot = end.root ?? MAIN_ROOT_KEY;
    const startPath = start.path.join(',');
    const endPath = end.path.join(',');
    const startSpans =
      spansByRootAndPath.get(`${startRoot}\0${startPath}`) ?? [];

    if (startSpans.length === 0) return null;
    if (startRoot === endRoot && startPath === endPath) {
      return [startSpans[0], startSpans[0]];
    }
    const endSpans = spansByRootAndPath.get(`${endRoot}\0${endPath}`) ?? [];

    for (const startSpan of startSpans) {
      const endSpan = endSpans.find(
        (candidate) =>
          candidate.occurrence === startSpan.occurrence &&
          candidate.order > startSpan.order &&
          !hasUnownedSpanBetween(startSpan, candidate, startRoot)
      );

      if (endSpan) return [startSpan, endSpan];
    }

    return null;
  };

  const markersBySpan = new Map<string, Map<number, OffsetMarkerGroup>>();
  const groupAt = (span: TextSpanRecord, offset: number): OffsetMarkerGroup => {
    const key = spanKey(span.root, span.pathKey, span.occurrence);
    let byOffset = markersBySpan.get(key);

    if (!byOffset) {
      byOffset = new Map();
      markersBySpan.set(key, byOffset);
    }
    let group = byOffset.get(offset);

    if (!group) {
      group = { collapsed: [], ends: [], starts: [] };
      byOffset.set(offset, group);
    }

    return group;
  };

  const prepared: Array<{
    comment: DocxComment;
    id: number;
    paragraphId: string;
  }> = [];

  for (const comment of comments) {
    if (!comment.target) {
      diagnostics.push(
        docxLossyContent({
          feature: 'comment-range',
          message: `Comment ${comment.id} has no exportable range.`,
          sourceId: comment.id,
        })
      );
      continue;
    }
    const start = rangeStart(comment.target.range);
    const end = rangeEnd(comment.target.range);
    const endpoints = resolveEndpoints(start, end);

    if (!endpoints) {
      diagnostics.push(
        docxLossyContent({
          feature: 'comment-range',
          message: `Comment ${comment.id} addresses content outside the selected DOCX projection.`,
          sourceId: comment.id,
        })
      );
      continue;
    }
    const [startSpan, endSpan] = endpoints;
    const validStart =
      Number.isSafeInteger(start.offset) &&
      start.offset >= 0 &&
      start.offset <= startSpan.length;
    const validEnd =
      Number.isSafeInteger(end.offset) &&
      end.offset >= 0 &&
      end.offset <= endSpan.length;

    if (
      !validStart ||
      !validEnd ||
      (startSpan === endSpan && start.offset > end.offset)
    ) {
      diagnostics.push(
        docxLossyContent({
          feature: 'comment-range',
          message: `Comment ${comment.id} has an invalid text offset.`,
          sourceId: comment.id,
        })
      );
      continue;
    }

    const id = prepared.length;
    const paragraphId = (id + 1).toString(16).toUpperCase().padStart(8, '0');
    const startMarker: PendingInline = { id, kind: 'commentRangeStart' };
    const endMarker: PendingInline = { id, kind: 'commentRangeEnd' };

    if (startSpan === endSpan && start.offset === end.offset) {
      groupAt(startSpan, start.offset).collapsed.push(startMarker, endMarker);
    } else {
      groupAt(endSpan, end.offset).ends.push(endMarker);
      groupAt(startSpan, start.offset).starts.push(startMarker);
    }
    prepared.push({ comment, id, paragraphId });
  }

  if (markersBySpan.size === 0) return prepared;

  const spliceInlines = (inlines: PendingInline[]): PendingInline[] => {
    const out: PendingInline[] = [];

    for (const inline of inlines) {
      if (inline.kind === 'link') {
        out.push({ ...inline, children: spliceInlines(inline.children) });
        continue;
      }
      if (inline.kind === 'voidAnchor') {
        const key = spanKey(
          inline.provenance.root,
          inline.provenance.pathKey,
          inline.provenance.occurrence
        );
        const byOffset = markersBySpan.get(key);

        if (byOffset) {
          const group = byOffset.get(0);

          if (group) {
            out.push(...group.ends, ...group.collapsed, ...group.starts);
            byOffset.delete(0);
          }
        }
        continue;
      }
      if (inline.kind === 'text' && inline.provenance) {
        const key = spanKey(
          inline.provenance.root,
          inline.provenance.pathKey,
          inline.provenance.occurrence
        );
        const byOffset = markersBySpan.get(key);

        if (!byOffset || byOffset.size === 0) {
          out.push(inline);
          continue;
        }
        const sliceStart = inline.sliceStart ?? 0;
        const sliceEnd = inline.sliceEnd ?? inline.text.length;
        const relevantOffsets = [...byOffset.keys()]
          .filter((offset) => offset >= sliceStart && offset <= sliceEnd)
          .sort((a, b) => a - b);

        if (relevantOffsets.length === 0) {
          out.push(inline);
          continue;
        }

        let cursor = sliceStart;

        for (const offset of relevantOffsets) {
          if (offset > cursor) {
            out.push({
              ...inline,
              sliceEnd: offset,
              sliceStart: cursor,
              text: inline.text.slice(cursor - sliceStart, offset - sliceStart),
            });
            cursor = offset;
          }
          const group = byOffset.get(offset);

          if (group) {
            out.push(...group.ends, ...group.collapsed, ...group.starts);
            byOffset.delete(offset);
          }
        }
        if (
          cursor < sliceEnd ||
          (sliceStart === sliceEnd && inline.text === '')
        ) {
          const remaining = inline.text.slice(cursor - sliceStart);

          if (
            remaining.length > 0 ||
            (sliceStart === sliceEnd && inline.text === '')
          ) {
            out.push({
              ...inline,
              sliceEnd,
              sliceStart: cursor,
              text: remaining,
            });
          }
        }
        continue;
      }
      out.push(inline);
    }

    return out;
  };

  const spliceBlocks = (list: PendingBlock[]) => {
    for (const block of list) {
      if (block.voidAnchors?.length) {
        block.voidAnchors = spliceInlines(block.voidAnchors);
      }
      if (block.kind === 'paragraph') {
        block.children = spliceInlines(block.children);
      } else if (block.kind === 'blockImage' && block.caption) {
        block.caption = spliceInlines(block.caption);
      } else if (block.kind === 'blockquote' || block.kind === 'toc') {
        spliceBlocks(block.children);
      } else if (block.kind === 'table') {
        for (const row of block.rows) {
          for (const cell of row.cells) {
            spliceBlocks(cell.children);
          }
        }
      }
    }
  };

  spliceBlocks(blocks);

  return prepared;
};
