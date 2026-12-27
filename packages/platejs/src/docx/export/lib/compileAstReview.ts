import {
  type Point,
  rangeEnd,
  rangeStart,
  type Descendant,
} from '../../../core';
import { docxLossyContent } from '../../internal/diagnostics';
import {
  type EditorDocumentRecords,
  MAIN_ROOT_KEY,
} from '../../internal/plateAdapter.internal';
import type { DocxComment, DocxDiagnostic } from '../../internal/types';
import type {
  PendingBlock,
  PendingInline,
  TextSpanRecord,
  MainBlockRenderRecord,
} from './compileAstTypes';
import type {
  PreparedDocxReviewBinding,
  ReviewProjection,
} from './reviewProjection';

export const collectChangeIdsDeep = (
  value: unknown,
  out: Set<string>
): void => {
  if (Array.isArray(value)) {
    for (const item of value) collectChangeIdsDeep(item, out);

    return;
  }
  if (!value || typeof value !== 'object') return;
  const rec = value as Record<string, unknown>;

  if (typeof rec.change === 'string') out.add(rec.change);
  if (Array.isArray(rec.authored)) collectChangeIdsDeep(rec.authored, out);
  if (Array.isArray(rec.over)) collectChangeIdsDeep(rec.over, out);
  if (rec.member) collectChangeIdsDeep(rec.member, out);
  if (Array.isArray(rec.children)) collectChangeIdsDeep(rec.children, out);
};

const scopeReviewRecordsToBindings = (
  records: EditorDocumentRecords,
  bindings: readonly PreparedDocxReviewBinding[]
): EditorDocumentRecords => {
  const liveChanges = new Set<string>();
  const contextQueue: string[] = [];
  const enqueueContext = (id: string) => {
    contextQueue.push(id);
  };
  const collectRefs = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) collectRefs(item);

      return;
    }
    if (!value || typeof value !== 'object') return;
    const rec = value as Record<string, unknown>;

    if (typeof rec.change === 'string') liveChanges.add(rec.change);
    if (typeof rec.ctx === 'string') enqueueContext(rec.ctx);
    if (typeof rec.context === 'string') enqueueContext(rec.context);
    if (Array.isArray(rec.authored)) collectRefs(rec.authored);
    if (Array.isArray(rec.over)) collectRefs(rec.over);
    if (rec.member) collectRefs(rec.member);
    if (Array.isArray(rec.children)) collectRefs(rec.children);
  };

  for (const binding of bindings) {
    collectRefs(binding.nodes);
  }

  const contexts = records['authored-contexts'];
  const reachableContexts = new Set<string>();

  if (contexts && typeof contexts === 'object') {
    while (contextQueue.length > 0) {
      const ctxId = contextQueue.pop();

      if (!ctxId || reachableContexts.has(ctxId)) continue;
      const entry = (contexts as Record<string, unknown>)[ctxId];

      if (!entry || typeof entry !== 'object') continue;
      reachableContexts.add(ctxId);
      const rec = entry as Record<string, unknown>;

      if (typeof rec.base === 'string') enqueueContext(rec.base);
      if (rec.member) collectRefs(rec.member);
    }
  }

  const verdicts = records['authored-verdicts'];

  if (verdicts && typeof verdicts === 'object') {
    for (const [verdictKey, entry] of Object.entries(verdicts)) {
      const rawEntry: unknown = entry;
      if (rawEntry === 'accepted' || rawEntry === 'rejected') {
        liveChanges.add(verdictKey);
      } else if (
        entry &&
        typeof entry === 'object' &&
        typeof (entry as Record<string, unknown>).change === 'string'
      ) {
        liveChanges.add((entry as Record<string, unknown>).change as string);
      }
    }
  }

  const events = records['authored-events'];
  const eventEntries =
    events && typeof events === 'object' ? Object.entries(events) : [];
  const keptEntries = eventEntries.filter(([, entry]) => {
    if (!entry || typeof entry !== 'object') return false;
    const { change } = entry as Record<string, unknown>;

    return typeof change === 'string' && liveChanges.has(change);
  });

  const sortedKept = [...keptEntries].sort(([, a], [, b]) => {
    const la =
      typeof (a as Record<string, unknown>).lamport === 'number'
        ? ((a as Record<string, unknown>).lamport as number)
        : 0;
    const lb =
      typeof (b as Record<string, unknown>).lamport === 'number'
        ? ((b as Record<string, unknown>).lamport as number)
        : 0;

    return la - lb;
  });
  const lamportMap = new Map<number, number>();
  const scopeClockList = new Map<string, number[]>();

  for (const [, entry] of sortedKept) {
    const rec = entry as Record<string, unknown>;

    if (typeof rec.scope === 'string' && typeof rec.clock === 'number') {
      let list = scopeClockList.get(rec.scope);

      if (!list) {
        list = [];
        scopeClockList.set(rec.scope, list);
      }
      list.push(rec.clock);
    }
  }
  const scopeClockMap = new Map<string, Map<number, number>>();

  for (const [scope, clocks] of scopeClockList) {
    const sortedClocks = [...new Set(clocks)].sort((a, b) => a - b);
    const map = new Map<number, number>();

    sortedClocks.forEach((orig, idx) => map.set(orig, idx + 1));
    scopeClockMap.set(scope, map);
  }

  const compactedEvents: Record<string, Record<string, unknown>> = {};

  sortedKept.forEach(([key, entry], idx) => {
    const rec = entry as Record<string, unknown>;
    const newLamport = idx + 1;

    if (typeof rec.lamport === 'number') {
      lamportMap.set(rec.lamport, newLamport);
    }
    const scope = typeof rec.scope === 'string' ? rec.scope : undefined;
    const origClock = typeof rec.clock === 'number' ? rec.clock : undefined;
    const newClock =
      scope && origClock !== undefined
        ? (scopeClockMap.get(scope)?.get(origClock) ?? 1)
        : origClock;
    let compactedVv: Record<string, number> | undefined;

    if (rec.vv && typeof rec.vv === 'object') {
      const nextVv: Record<string, number> = {};

      for (const [s, c] of Object.entries(rec.vv as Record<string, unknown>)) {
        if (typeof c !== 'number') continue;
        const map = scopeClockMap.get(s);

        if (!map) continue;
        let maxMapped = 0;

        for (const [origC, mappedC] of map) {
          if (origC <= c && mappedC > maxMapped) maxMapped = mappedC;
        }
        if (maxMapped > 0) nextVv[s] = maxMapped;
      }
      if (Object.keys(nextVv).length > 0) compactedVv = nextVv;
    }

    const nextRec: Record<string, unknown> = {
      ...rec,
      ...(newClock !== undefined ? { clock: newClock } : {}),
      lamport: newLamport,
    };

    if (compactedVv) nextRec.vv = compactedVv;
    else delete nextRec.vv;
    compactedEvents[key] = nextRec;
  });

  const filterByChange = (
    bucket: Record<string, Record<string, unknown>> | undefined
  ): Record<string, Record<string, unknown>> | undefined => {
    if (!bucket || typeof bucket !== 'object') return undefined;
    const filtered = Object.fromEntries(
      Object.entries(bucket).filter(([, entry]) => {
        if (!entry || typeof entry !== 'object') return false;
        const { change } = entry;

        return typeof change === 'string' && liveChanges.has(change);
      })
    );

    return Object.keys(filtered).length > 0 ? filtered : undefined;
  };

  const filteredContexts =
    contexts && typeof contexts === 'object'
      ? Object.fromEntries(
          Object.entries(contexts).filter(([id]) => reachableContexts.has(id))
        )
      : undefined;
  const filteredReserves = filterByChange(records['authored-reserves']);
  const filteredLanded = filterByChange(records['authored-landed']);
  const meta = records['authored-meta'];
  const filteredMeta =
    meta && typeof meta === 'object'
      ? Object.fromEntries(
          Object.entries(meta).filter(([changeId]) => liveChanges.has(changeId))
        )
      : undefined;
  const compactedVerdicts =
    verdicts && typeof verdicts === 'object'
      ? Object.fromEntries(
          Object.entries(verdicts).flatMap<readonly [string, unknown]>(
            ([k, entry]) => {
              const rawEntry: unknown = entry;
              if (rawEntry === 'accepted' || rawEntry === 'rejected') {
                return [[k, rawEntry]];
              }
              if (!entry || typeof entry !== 'object') return [];
              const rec = entry as Record<string, unknown>;

              if (typeof rec.order !== 'number') return [[k, entry]];
              let mappedOrder = lamportMap.get(rec.order);

              if (mappedOrder === undefined) {
                mappedOrder = 0;
                for (const [origL, nextL] of lamportMap) {
                  if (origL <= rec.order && nextL > mappedOrder) {
                    mappedOrder = nextL;
                  }
                }
              }

              return mappedOrder > 0
                ? [[k, { ...rec, order: mappedOrder }]]
                : [];
            }
          )
        )
      : undefined;

  const scoped: Record<string, Record<string, unknown>> = {};

  if (Object.keys(compactedEvents).length > 0) {
    scoped['authored-events'] = compactedEvents;
  }
  if (filteredContexts && Object.keys(filteredContexts).length > 0) {
    scoped['authored-contexts'] = filteredContexts;
  }
  if (filteredReserves) {
    scoped['authored-reserves'] = filteredReserves;
  }
  if (filteredLanded) {
    scoped['authored-landed'] = filteredLanded;
  }
  if (filteredMeta && Object.keys(filteredMeta).length > 0) {
    scoped['authored-meta'] = filteredMeta;
  }
  if (compactedVerdicts && Object.keys(compactedVerdicts).length > 0) {
    scoped['authored-verdicts'] = compactedVerdicts;
  }

  return scoped as EditorDocumentRecords;
};

export const buildScopedReviewRecords = (
  rawReviewRecords: EditorDocumentRecords | undefined,
  reviewBindings: readonly PreparedDocxReviewBinding[]
): EditorDocumentRecords | undefined => {
  if (!rawReviewRecords) return undefined;
  if (reviewBindings.length > 0) {
    return scopeReviewRecordsToBindings(rawReviewRecords, reviewBindings);
  }
  const verdicts = rawReviewRecords['authored-verdicts'];

  if (
    !verdicts ||
    typeof verdicts !== 'object' ||
    Object.keys(verdicts).length === 0
  ) {
    return undefined;
  }
  const decidedChanges = new Set<string>();

  for (const [verdictKey, entry] of Object.entries(verdicts)) {
    const rawEntry: unknown = entry;
    if (rawEntry === 'accepted' || rawEntry === 'rejected') {
      decidedChanges.add(verdictKey);
    } else if (
      entry &&
      typeof entry === 'object' &&
      typeof (entry as Record<string, unknown>).change === 'string'
    ) {
      decidedChanges.add((entry as Record<string, unknown>).change as string);
    }
  }
  const events = rawReviewRecords['authored-events'];
  const filteredEvents =
    events && typeof events === 'object'
      ? Object.fromEntries(
          Object.entries(events).filter(([, entry]) => {
            if (!entry || typeof entry !== 'object') return false;
            const { change } = entry as Record<string, unknown>;

            return typeof change === 'string' && decidedChanges.has(change);
          })
        )
      : undefined;

  return {
    ...(filteredEvents && Object.keys(filteredEvents).length > 0
      ? { 'authored-events': filteredEvents }
      : {}),
    'authored-verdicts': verdicts,
  };
};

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

const stripDroppedKeysFromRecord = (
  record: Record<string, unknown>,
  droppedKeys: ReadonlySet<string>
): Record<string, unknown> => {
  const next: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(record)) {
    if (!droppedKeys.has(key)) next[key] = value;
  }

  return next;
};

const stripDroppedAuthoredMembers = (
  authored: readonly unknown[],
  droppedKeys: ReadonlySet<string>
): unknown[] => {
  const next: unknown[] = [];

  for (const member of authored) {
    if (!member || typeof member !== 'object' || Array.isArray(member)) {
      next.push(member);
      continue;
    }
    const record = member as Record<string, unknown>;

    if (
      record.kind === 'format' &&
      typeof record.key === 'string' &&
      droppedKeys.has(record.key)
    ) {
      continue;
    }
    if (
      record.kind === 'as' &&
      record.values &&
      typeof record.values === 'object' &&
      !Array.isArray(record.values)
    ) {
      const values = stripDroppedKeysFromRecord(
        record.values as Record<string, unknown>,
        droppedKeys
      );

      if (Object.keys(values).length > 0) {
        next.push({ ...record, values });
      }
      continue;
    }
    if (record.kind === 'split') {
      let updated: Record<string, unknown> = record;

      if (
        record.kept &&
        typeof record.kept === 'object' &&
        !Array.isArray(record.kept)
      ) {
        const kept = stripDroppedKeysFromRecord(
          record.kept as Record<string, unknown>,
          droppedKeys
        );

        if (Object.keys(kept).length > 0) {
          updated = { ...updated, kept };
        } else {
          const { kept: _kept, ...rest } = updated;

          updated = rest;
        }
      }
      if (
        record.gave &&
        typeof record.gave === 'object' &&
        !Array.isArray(record.gave)
      ) {
        const gave = stripDroppedKeysFromRecord(
          record.gave as Record<string, unknown>,
          droppedKeys
        );

        if (Object.keys(gave).length > 0) {
          updated = { ...updated, gave };
        } else {
          const { gave: _gave, ...rest } = updated;

          updated = rest;
        }
      }
      next.push(updated);
      continue;
    }
    if (
      record.kind === 'reserve' &&
      record.node &&
      typeof record.node === 'object' &&
      !Array.isArray(record.node)
    ) {
      next.push({
        ...record,
        node: stripDroppedReviewNode(record.node as Descendant, droppedKeys),
      });
      continue;
    }
    next.push(member);
  }

  return next;
};

const stripDroppedReviewNode = <T extends Descendant>(
  node: T,
  droppedKeys: ReadonlySet<string>
): T => {
  if (droppedKeys.size === 0) return node;
  const record: Record<string, unknown> = { ...node };
  const next: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(record)) {
    if (droppedKeys.has(key)) continue;
    if (key === 'authored' && Array.isArray(value)) {
      const filtered = stripDroppedAuthoredMembers(value, droppedKeys);

      if (filtered.length > 0) next.authored = filtered;
      continue;
    }
    if (key === 'children' && Array.isArray(value)) {
      next.children = value.map((child) =>
        stripDroppedReviewNode(child as Descendant, droppedKeys)
      );
      continue;
    }
    next[key] = value;
  }

  return next as T;
};

const canonicalReserveJsonKey = (value: unknown): string => {
  if (value === null) return 'null';
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalReserveJsonKey(item)).join(',')}]`;
  }
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>;

    return `{${Object.keys(record)
      .sort()
      .map(
        (key) =>
          `${JSON.stringify(key)}:${canonicalReserveJsonKey(record[key])}`
      )
      .join(',')}}`;
  }

  return `${typeof value}:${JSON.stringify(value)}`;
};

// Matches core `hashSchemaIdentityString` (FNV-1a 64-bit) so stripped
// `built: true` authored-reserves keep valid content-hashed record IDs.
const hashReserveNodeKey = (value: string): string => {
  let high = 0xcb_f2_9c_e4;
  let low = 0x84_22_23_25;

  for (let index = 0; index < value.length; index++) {
    low = (low ^ value.charCodeAt(index)) >>> 0;

    const lowProduct = low * 0x01_b3;
    const carry = Math.floor(lowProduct / 0x1_00_00_00_00);

    high = (Math.imul(high, 0x01_b3) + Math.imul(low, 0x01_00) + carry) >>> 0;
    low = lowProduct >>> 0;
  }

  return `${high.toString(16).padStart(8, '0')}${low.toString(16).padStart(8, '0')}`;
};

const recomputeBuiltReserveId = (id: string, node: Descendant): string => {
  try {
    const parsed: unknown = JSON.parse(id);

    if (
      Array.isArray(parsed) &&
      parsed.length === 5 &&
      typeof parsed[4] === 'string' &&
      parsed[4].startsWith('b:')
    ) {
      const next = [...parsed];

      next[4] = `b:${hashReserveNodeKey(canonicalReserveJsonKey(node))}`;

      return JSON.stringify(next);
    }
  } catch {
    return id;
  }

  return id;
};

export const stripDroppedReviewRecords = (
  records: EditorDocumentRecords | undefined,
  droppedKeys: ReadonlySet<string>
): EditorDocumentRecords | undefined => {
  if (!records || droppedKeys.size === 0) return records;
  const reserves = records['authored-reserves'];

  if (!reserves || typeof reserves !== 'object') return records;
  const nextReserves: Record<string, Record<string, unknown>> = {};

  for (const [id, entry] of Object.entries(reserves)) {
    if (
      entry &&
      typeof entry === 'object' &&
      !Array.isArray(entry) &&
      'node' in entry &&
      entry.node &&
      typeof entry.node === 'object' &&
      !Array.isArray(entry.node)
    ) {
      const strippedNode = stripDroppedReviewNode(
        entry.node as Descendant,
        droppedKeys
      );
      const nextId =
        entry.built === true &&
        canonicalReserveJsonKey(strippedNode) !==
          canonicalReserveJsonKey(entry.node)
          ? recomputeBuiltReserveId(id, strippedNode)
          : id;

      nextReserves[nextId] = {
        ...entry,
        node: strippedNode,
      };
    } else {
      nextReserves[id] = entry;
    }
  }

  return {
    ...records,
    'authored-reserves': nextReserves,
  };
};

export const attachReviewBindings = (
  review: ReviewProjection | undefined,
  mainBlockRecords: ReadonlyMap<number, MainBlockRenderRecord>,
  diagnostics: DocxDiagnostic[],
  droppedKeys: ReadonlySet<string>
): PreparedDocxReviewBinding[] => {
  if (!review) return [];
  const bindings: PreparedDocxReviewBinding[] = [];

  for (const blockIndex of review.bound) {
    const record = mainBlockRecords.get(blockIndex);

    if (!record || !record.firstBlock || !record.lastBlock) {
      diagnostics.push(
        docxLossyContent({
          feature: 'authored-review',
          message: `The review marks of block ${blockIndex} have no rendered host to bind them to.`,
          path: [blockIndex],
        })
      );
      continue;
    }
    if (
      record.count > 1 ||
      record.duplicateTextPath ||
      record.hasForeignRoot ||
      record.hasSiblingMainBlock
    ) {
      continue;
    }
    const name = `_ReviewBlock${bindings.length + 1}`;

    record.firstBlock.reviewBlockStart = [
      ...(record.firstBlock.reviewBlockStart ?? []),
      name,
    ];
    record.lastBlock.reviewBlockEnd = [
      ...(record.lastBlock.reviewBlockEnd ?? []),
      name,
    ];
    bindings.push({
      name,
      nodes: [
        stripDroppedReviewNode(review.stored.children[blockIndex], droppedKeys),
      ],
    });
  }

  return bindings;
};
