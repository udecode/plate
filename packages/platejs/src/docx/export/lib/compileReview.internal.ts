import {
  type Descendant,
  type Point,
  rangeEnd,
  rangeStart,
} from '../../../core';
import { docxLossyContent } from '../../internal/diagnostics';
import {
  type EditorDocumentRecords,
  MAIN_ROOT_KEY,
} from '../../internal/plateAdapter.internal';
import type { DocxComment, DocxDiagnostic } from '../../internal/types';
import type {
  MainBlockRenderRecord,
  PendingBlock,
  PendingInline,
  TextSpanRecord,
} from './compileAst';
import type {
  PreparedDocxReviewBinding,
  ReviewProjection,
} from './reviewProjection';

type AnyRecord = Record<string, unknown>;
const isObj = (v: unknown): v is AnyRecord =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const collectRefsDeep = (
  value: unknown,
  changes: Set<string>,
  contexts?: string[]
): void => {
  if (Array.isArray(value)) {
    for (const item of value) collectRefsDeep(item, changes, contexts);
    return;
  }
  if (!isObj(value)) return;
  if (typeof value.change === 'string') changes.add(value.change);
  if (contexts) {
    if (typeof value.ctx === 'string') contexts.push(value.ctx);
    if (typeof value.context === 'string') contexts.push(value.context);
  }
  if (Array.isArray(value.authored)) {
    collectRefsDeep(value.authored, changes, contexts);
  }
  if (Array.isArray(value.over)) collectRefsDeep(value.over, changes, contexts);
  if (value.member) collectRefsDeep(value.member, changes, contexts);
  if (Array.isArray(value.children)) {
    collectRefsDeep(value.children, changes, contexts);
  }
};

export const collectChangeIdsDeep = (value: unknown, out: Set<string>): void =>
  collectRefsDeep(value, out);

const addVerdictChanges = (verdicts: unknown, out: Set<string>): void => {
  if (!isObj(verdicts)) return;
  for (const [k, e] of Object.entries(verdicts)) {
    if (e === 'accepted' || e === 'rejected') out.add(k);
    else if (isObj(e) && typeof e.change === 'string') out.add(e.change);
  }
};

const filterByChange = (
  bucket: Record<string, AnyRecord> | undefined,
  live: ReadonlySet<string>
): Record<string, AnyRecord> | undefined => {
  if (!isObj(bucket)) return undefined;
  const out = Object.fromEntries(
    Object.entries(bucket).filter(
      ([, e]) => isObj(e) && typeof e.change === 'string' && live.has(e.change)
    )
  );
  return Object.keys(out).length > 0 ? out : undefined;
};

const floorMapped = (map: ReadonlyMap<number, number>, n: number): number => {
  let max = 0;
  for (const [orig, mapped] of map) if (orig <= n && mapped > max) max = mapped;
  return max;
};

const scopeReviewRecordsToBindings = (
  records: EditorDocumentRecords,
  bindings: readonly PreparedDocxReviewBinding[]
): EditorDocumentRecords => {
  const liveChanges = new Set<string>();
  const ctxQueue: string[] = [];
  for (const b of bindings) collectRefsDeep(b.nodes, liveChanges, ctxQueue);

  const contexts = records['authored-contexts'];
  const reachable = new Set<string>();
  if (isObj(contexts)) {
    while (ctxQueue.length > 0) {
      const id = ctxQueue.pop();
      if (!id || reachable.has(id)) continue;
      const entry = contexts[id];
      if (!isObj(entry)) continue;
      reachable.add(id);
      if (typeof entry.base === 'string') ctxQueue.push(entry.base);
      if (entry.member) collectRefsDeep(entry.member, liveChanges, ctxQueue);
    }
  }

  const verdicts = records['authored-verdicts'];
  addVerdictChanges(verdicts, liveChanges);

  const events = records['authored-events'];
  const keptEvents = (isObj(events) ? Object.entries(events) : [])
    .filter(
      ([, e]) =>
        isObj(e) && typeof e.change === 'string' && liveChanges.has(e.change)
    )
    .sort(
      ([, a], [, b]) =>
        (isObj(a) && typeof a.lamport === 'number' ? a.lamport : 0) -
        (isObj(b) && typeof b.lamport === 'number' ? b.lamport : 0)
    );

  const scopeClocks = new Map<string, number[]>();
  for (const [, e] of keptEvents) {
    if (
      isObj(e) &&
      typeof e.scope === 'string' &&
      typeof e.clock === 'number'
    ) {
      const list = scopeClocks.get(e.scope) ?? [];
      list.push(e.clock);
      scopeClocks.set(e.scope, list);
    }
  }
  const scopeClockMap = new Map<string, Map<number, number>>();
  for (const [scope, clocks] of scopeClocks) {
    const map = new Map<number, number>();
    [...new Set(clocks)]
      .sort((a, b) => a - b)
      .forEach((orig, idx) => map.set(orig, idx + 1));
    scopeClockMap.set(scope, map);
  }

  const lamportMap = new Map<number, number>();
  const compactedEvents: Record<string, AnyRecord> = {};
  keptEvents.forEach(([key, entry], idx) => {
    const rec = entry as AnyRecord;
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

    let vv: Record<string, number> | undefined;
    if (isObj(rec.vv)) {
      const nextVv: Record<string, number> = {};
      for (const [s, c] of Object.entries(rec.vv)) {
        const map = typeof c === 'number' ? scopeClockMap.get(s) : undefined;
        const m = map ? floorMapped(map, c as number) : 0;
        if (m > 0) nextVv[s] = m;
      }
      if (Object.keys(nextVv).length > 0) vv = nextVv;
    }
    const nextRec: AnyRecord = {
      ...rec,
      ...(newClock !== undefined ? { clock: newClock } : {}),
      lamport: newLamport,
    };
    if (vv) nextRec.vv = vv;
    else delete nextRec.vv;
    compactedEvents[key] = nextRec;
  });

  const scoped: Record<string, AnyRecord> = {};
  const setNonEmpty = (k: string, v: Record<string, unknown> | undefined) => {
    if (v && Object.keys(v).length > 0) scoped[k] = v;
  };
  setNonEmpty('authored-events', compactedEvents);
  if (isObj(contexts)) {
    setNonEmpty(
      'authored-contexts',
      Object.fromEntries(
        Object.entries(contexts).filter(([id]) => reachable.has(id))
      )
    );
  }
  setNonEmpty(
    'authored-reserves',
    filterByChange(records['authored-reserves'], liveChanges)
  );
  setNonEmpty(
    'authored-landed',
    filterByChange(records['authored-landed'], liveChanges)
  );
  if (isObj(records['authored-meta'])) {
    setNonEmpty(
      'authored-meta',
      Object.fromEntries(
        Object.entries(records['authored-meta']).filter(([id]) =>
          liveChanges.has(id)
        )
      )
    );
  }
  if (isObj(verdicts)) {
    setNonEmpty(
      'authored-verdicts',
      Object.fromEntries(
        Object.entries(verdicts).flatMap<readonly [string, unknown]>(
          ([k, e]) => {
            if (typeof e === 'string') {
              return e === 'accepted' || e === 'rejected' ? [[k, e]] : [];
            }
            if (!isObj(e)) return [];
            if (typeof e.order !== 'number') return [[k, e]];
            const mapped =
              lamportMap.get(e.order) ?? floorMapped(lamportMap, e.order);
            return mapped > 0 ? [[k, { ...e, order: mapped }]] : [];
          }
        )
      )
    );
  }
  return scoped as EditorDocumentRecords;
};

export const buildScopedReviewRecords = (
  raw: EditorDocumentRecords | undefined,
  bindings: readonly PreparedDocxReviewBinding[]
): EditorDocumentRecords | undefined => {
  if (!raw) return undefined;
  if (bindings.length > 0) return scopeReviewRecordsToBindings(raw, bindings);
  const verdicts = raw['authored-verdicts'];
  if (!isObj(verdicts) || Object.keys(verdicts).length === 0) return undefined;
  const decided = new Set<string>();
  addVerdictChanges(verdicts, decided);
  const events = filterByChange(raw['authored-events'], decided);
  return {
    ...(events ? { 'authored-events': events } : {}),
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
): ReadonlyArray<{ comment: DocxComment; id: number; paragraphId: string }> => {
  if (comments.length === 0) return [];
  const spansByKey = new Map<string, TextSpanRecord[]>();
  for (const s of textSpans) {
    const k = `${s.root}\0${s.pathKey}`;
    const list = spansByKey.get(k) ?? [];
    list.push(s);
    spansByKey.set(k, list);
  }

  const resolveEndpoints = (
    start: Point,
    end: Point
  ): readonly [TextSpanRecord, TextSpanRecord] | null => {
    const sRoot = start.root ?? MAIN_ROOT_KEY;
    const eRoot = end.root ?? MAIN_ROOT_KEY;
    const sPath = start.path.join(',');
    const ePath = end.path.join(',');
    const sSpans = spansByKey.get(`${sRoot}\0${sPath}`) ?? [];
    if (sSpans.length === 0) return null;
    if (sRoot === eRoot && sPath === ePath) return [sSpans[0], sSpans[0]];
    const eSpans = spansByKey.get(`${eRoot}\0${ePath}`) ?? [];
    for (const s of sSpans) {
      const e = eSpans.find(
        (c) =>
          c.occurrence === s.occurrence &&
          c.order > s.order &&
          (sRoot === MAIN_ROOT_KEY ||
            !textSpans.some(
              (t) => t.order > s.order && t.order < c.order && t.root !== sRoot
            ))
      );
      if (e) return [s, e];
    }
    return null;
  };

  const markersBySpan = new Map<string, Map<number, OffsetMarkerGroup>>();
  const groupAt = (span: TextSpanRecord, offset: number): OffsetMarkerGroup => {
    const k = spanKey(span.root, span.pathKey, span.occurrence);
    let byOffset = markersBySpan.get(k);
    if (!byOffset) markersBySpan.set(k, (byOffset = new Map()));
    let group = byOffset.get(offset);
    if (!group) {
      byOffset.set(offset, (group = { collapsed: [], ends: [], starts: [] }));
    }
    return group;
  };

  const prepared: Array<{
    comment: DocxComment;
    id: number;
    paragraphId: string;
  }> = [];
  const warnComment = (id: string, message: string) =>
    diagnostics.push(
      docxLossyContent({ feature: 'comment-range', message, sourceId: id })
    );

  for (const comment of comments) {
    if (!comment.target) {
      warnComment(comment.id, `Comment ${comment.id} has no exportable range.`);
      continue;
    }
    const start = rangeStart(comment.target.range);
    const end = rangeEnd(comment.target.range);
    const endpoints = resolveEndpoints(start, end);
    if (!endpoints) {
      warnComment(
        comment.id,
        `Comment ${comment.id} addresses content outside the selected DOCX projection.`
      );
      continue;
    }
    const [sSpan, eSpan] = endpoints;
    if (
      !Number.isSafeInteger(start.offset) ||
      start.offset < 0 ||
      start.offset > sSpan.length ||
      !Number.isSafeInteger(end.offset) ||
      end.offset < 0 ||
      end.offset > eSpan.length ||
      (sSpan === eSpan && start.offset > end.offset)
    ) {
      warnComment(
        comment.id,
        `Comment ${comment.id} has an invalid text offset.`
      );
      continue;
    }
    const id = prepared.length;
    const startM: PendingInline = { id, kind: 'commentRangeStart' };
    const endM: PendingInline = { id, kind: 'commentRangeEnd' };
    if (sSpan === eSpan && start.offset === end.offset) {
      groupAt(sSpan, start.offset).collapsed.push(startM, endM);
    } else {
      groupAt(eSpan, end.offset).ends.push(endM);
      groupAt(sSpan, start.offset).starts.push(startM);
    }
    prepared.push({
      comment,
      id,
      paragraphId: (id + 1).toString(16).toUpperCase().padStart(8, '0'),
    });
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
        const byOffset = markersBySpan.get(
          spanKey(
            inline.provenance.root,
            inline.provenance.pathKey,
            inline.provenance.occurrence
          )
        );
        const g = byOffset?.get(0);
        if (byOffset && g) {
          out.push(...g.ends, ...g.collapsed, ...g.starts);
          byOffset.delete(0);
        }
        continue;
      }
      if (inline.kind === 'text' && inline.provenance) {
        const byOffset = markersBySpan.get(
          spanKey(
            inline.provenance.root,
            inline.provenance.pathKey,
            inline.provenance.occurrence
          )
        );
        if (!byOffset?.size) {
          out.push(inline);
          continue;
        }
        const s0 = inline.sliceStart ?? 0;
        const s1 = inline.sliceEnd ?? inline.text.length;
        const offsets = [...byOffset.keys()]
          .filter((o) => o >= s0 && o <= s1)
          .sort((a, b) => a - b);
        if (offsets.length === 0) {
          out.push(inline);
          continue;
        }
        let cur = s0;
        for (const o of offsets) {
          if (o > cur) {
            out.push({
              ...inline,
              sliceEnd: o,
              sliceStart: cur,
              text: inline.text.slice(cur - s0, o - s0),
            });
            cur = o;
          }
          const g = byOffset.get(o);
          if (g) {
            out.push(...g.ends, ...g.collapsed, ...g.starts);
            byOffset.delete(o);
          }
        }
        const rem = inline.text.slice(cur - s0);
        if (rem.length > 0 || (s0 === s1 && inline.text === '')) {
          out.push({ ...inline, sliceEnd: s1, sliceStart: cur, text: rem });
        }
        continue;
      }
      out.push(inline);
    }
    return out;
  };

  const spliceBlocks = (list: PendingBlock[]) => {
    for (const b of list) {
      if (b.voidAnchors?.length) b.voidAnchors = spliceInlines(b.voidAnchors);
      if (b.kind === 'paragraph') b.children = spliceInlines(b.children);
      else if (b.kind === 'blockImage' && b.caption) {
        b.caption = spliceInlines(b.caption);
      } else if (b.kind === 'blockquote' || b.kind === 'toc') {
        spliceBlocks(b.children);
      } else if (b.kind === 'table') {
        for (const r of b.rows) {
          for (const c of r.cells) spliceBlocks(c.children);
        }
      }
    }
  };
  spliceBlocks(blocks);
  return prepared;
};

const stripDroppedKeys = (
  record: AnyRecord,
  dropped: ReadonlySet<string>
): AnyRecord =>
  Object.fromEntries(Object.entries(record).filter(([k]) => !dropped.has(k)));

const stripDroppedReviewNode = <T extends Descendant>(
  node: T,
  dropped: ReadonlySet<string>
): T => {
  if (dropped.size === 0) return node;
  const next: AnyRecord = {};
  for (const [k, v] of Object.entries(node)) {
    if (dropped.has(k)) continue;
    if (k === 'authored' && Array.isArray(v)) {
      const filtered: unknown[] = [];
      for (const m of v) {
        if (!isObj(m)) {
          filtered.push(m);
          continue;
        }
        if (
          m.kind === 'format' &&
          typeof m.key === 'string' &&
          dropped.has(m.key)
        ) {
          continue;
        }
        if (m.kind === 'as' && isObj(m.values)) {
          const vals = stripDroppedKeys(m.values, dropped);
          if (Object.keys(vals).length > 0) {
            filtered.push({ ...m, values: vals });
          }
        } else if (m.kind === 'split') {
          const u: AnyRecord = { ...m };
          for (const side of ['kept', 'gave'] as const) {
            if (!isObj(m[side])) continue;
            const s = stripDroppedKeys(m[side], dropped);
            if (Object.keys(s).length > 0) u[side] = s;
            else delete u[side];
          }
          filtered.push(u);
        } else if (m.kind === 'reserve' && isObj(m.node)) {
          filtered.push({
            ...m,
            node: stripDroppedReviewNode(m.node as Descendant, dropped),
          });
        } else filtered.push(m);
      }
      if (filtered.length > 0) next.authored = filtered;
    } else if (k === 'children' && Array.isArray(v)) {
      next.children = v.map((c) =>
        stripDroppedReviewNode(c as Descendant, dropped)
      );
    } else next[k] = v;
  }
  return next as T;
};

const canonicalJsonKey = (v: unknown): string =>
  v === null
    ? 'null'
    : Array.isArray(v)
      ? `[${v.map(canonicalJsonKey).join(',')}]`
      : isObj(v)
        ? `{${Object.keys(v)
            .sort()
            .map((k) => `${JSON.stringify(k)}:${canonicalJsonKey(v[k])}`)
            .join(',')}}`
        : `${typeof v}:${JSON.stringify(v)}`;

// Matches core hashSchemaIdentityString (FNV-1a 64-bit) for stripped built reserves.
const hashReserveKey = (value: string): string => {
  let hi = 0xcb_f2_9c_e4;
  let lo = 0x84_22_23_25;
  for (let i = 0; i < value.length; i += 1) {
    lo = (lo ^ value.charCodeAt(i)) >>> 0;
    const p = lo * 0x01_b3;
    hi =
      (Math.imul(hi, 0x01_b3) +
        Math.imul(lo, 0x01_00) +
        Math.floor(p / 0x1_00_00_00_00)) >>>
      0;
    lo = p >>> 0;
  }
  return `${hi.toString(16).padStart(8, '0')}${lo.toString(16).padStart(8, '0')}`;
};

const recomputeBuiltReserveId = (id: string, node: Descendant): string => {
  try {
    const p: unknown = JSON.parse(id);
    if (
      Array.isArray(p) &&
      p.length === 5 &&
      typeof p[4] === 'string' &&
      p[4].startsWith('b:')
    ) {
      const next = [...p];
      next[4] = `b:${hashReserveKey(canonicalJsonKey(node))}`;
      return JSON.stringify(next);
    }
  } catch {
    // Non-JSON reserve id stays unchanged.
  }
  return id;
};

export const stripDroppedReviewRecords = (
  records: EditorDocumentRecords | undefined,
  dropped: ReadonlySet<string>
): EditorDocumentRecords | undefined => {
  if (!records || dropped.size === 0 || !isObj(records['authored-reserves'])) {
    return records;
  }
  const nextReserves: Record<string, AnyRecord> = {};
  for (const [id, entry] of Object.entries(records['authored-reserves'])) {
    if (isObj(entry) && isObj(entry.node)) {
      const stripped = stripDroppedReviewNode(
        entry.node as Descendant,
        dropped
      );
      const nextId =
        entry.built === true &&
        canonicalJsonKey(stripped) !== canonicalJsonKey(entry.node)
          ? recomputeBuiltReserveId(id, stripped)
          : id;
      nextReserves[nextId] = { ...entry, node: stripped };
    } else nextReserves[id] = entry;
  }
  return { ...records, 'authored-reserves': nextReserves };
};

export const attachReviewBindings = (
  review: ReviewProjection | undefined,
  mainBlockRecords: ReadonlyMap<number, MainBlockRenderRecord>,
  diagnostics: DocxDiagnostic[],
  dropped: ReadonlySet<string>
): PreparedDocxReviewBinding[] => {
  if (!review) return [];
  const bindings: PreparedDocxReviewBinding[] = [];
  for (const idx of review.bound) {
    const rec = mainBlockRecords.get(idx);
    if (!rec?.firstBlock || !rec.lastBlock) {
      diagnostics.push(
        docxLossyContent({
          feature: 'authored-review',
          message: `The review marks of block ${idx} have no rendered host to bind them to.`,
          path: [idx],
        })
      );
      continue;
    }
    if (
      rec.count > 1 ||
      rec.duplicateTextPath ||
      rec.hasForeignRoot ||
      rec.hasSiblingMainBlock
    ) {
      continue;
    }
    const name = `_ReviewBlock${bindings.length + 1}`;
    rec.firstBlock.reviewBlockStart = [
      ...(rec.firstBlock.reviewBlockStart ?? []),
      name,
    ];
    rec.lastBlock.reviewBlockEnd = [
      ...(rec.lastBlock.reviewBlockEnd ?? []),
      name,
    ];
    bindings.push({
      name,
      nodes: [stripDroppedReviewNode(review.stored.children[idx], dropped)],
    });
  }
  return bindings;
};
