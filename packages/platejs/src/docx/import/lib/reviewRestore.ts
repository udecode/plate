import {
  type Descendant,
  isElementNode,
  isTextNode,
  type Path,
  type Point,
} from '../../../core';
import { docxLossyContent } from '../../internal/diagnostics';
import {
  decodeXml,
  parseOptionalXml,
  relationshipPartFor,
} from '../../internal/packageParts';
import type {
  EditorDocumentRecords,
  Value,
} from '../../internal/plateAdapter.internal';
import * as RP from '../../internal/reviewPart';
import type { DocxRawBodySpan } from '../../internal/sourceEnvelope';
import type { DocxDiagnostic } from '../../internal/types';
import {
  XMLNS_NAMESPACE,
  xmlChildElements,
  type XmlDocument,
  xmlTextContent,
} from '../../internal/xmlTree';

export type DecodedStoryResult = Readonly<{
  bindingIdsByBlock: ReadonlyMap<Descendant, readonly string[]>;
  endpoints: ReadonlyMap<
    string,
    Readonly<{ end?: Point; ref?: Point; start?: Point }>
  >;
  nodeRangeByBlock: ReadonlyArray<Readonly<{ end: number; start: number }>>;
  nodes: readonly Descendant[];
}>;
export type VerifiedReviewBindings = Readonly<{
  bindingBookmarks: ReadonlyMap<string, string>;
  bindings: ReadonlyMap<string, RP.ReviewPartBinding>;
  records: EditorDocumentRecords | undefined;
}>;

export const isPlainRecord = (v: unknown): v is Record<string, unknown> =>
  Boolean(v) && typeof v === 'object' && !Array.isArray(v);

export const canonicalizeValue = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(canonicalizeValue)
    : v && typeof v === 'object'
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
            .map((k) => [
              k,
              canonicalizeValue((v as Record<string, unknown>)[k]),
            ])
        )
      : v;

export const iterActiveAuthoredMembers = (
  authored: unknown,
  opts?: Readonly<{
    excludeKinds?: ReadonlySet<string>;
    skipMovedInserts?: boolean;
  }>
): ReadonlyArray<Record<string, unknown>> => {
  if (!Array.isArray(authored)) return [];
  const ex = opts?.excludeKinds;
  const skipMoved = opts?.skipMovedInserts ?? Boolean(ex?.has('moved'));
  const movedOf = skipMoved
    ? new Set(
        authored
          .filter(
            (m) =>
              isPlainRecord(m) && m.kind === 'moved' && typeof m.of === 'string'
          )
          .map((m) => (m as Record<string, unknown>).of as string)
      )
    : null;
  return authored.filter(
    (m): m is Record<string, unknown> =>
      isPlainRecord(m) &&
      !(ex && typeof m.kind === 'string' && ex.has(m.kind)) &&
      !(
        movedOf &&
        m.kind === 'insert' &&
        typeof m.change === 'string' &&
        typeof m.at === 'number' &&
        movedOf.has(JSON.stringify([m.change, m.at]))
      )
  );
};

export const walkOverEntries = (
  over: unknown,
  visit: (entry: Record<string, unknown>) => boolean | void
): boolean => {
  if (!Array.isArray(over)) return true;
  for (const item of over) {
    if (Array.isArray(item)) {
      if (!walkOverEntries(item, visit)) return false;
    } else if (isPlainRecord(item) && visit(item) === false) return false;
  }
  return true;
};

export const extractRecordNode = (e: unknown): Descendant | undefined =>
  isPlainRecord(e) && isPlainRecord(e.node)
    ? (e.node as Descendant)
    : undefined;

export const forEachReserveRecordNode = (
  records: EditorDocumentRecords | undefined,
  visit: (n: Descendant) => boolean | void
): boolean => {
  const reserves = records?.['authored-reserves'];
  if (!reserves || typeof reserves !== 'object') return true;
  for (const entry of Object.values(reserves)) {
    const n = extractRecordNode(entry);
    if (n && visit(n) === false) return false;
  }
  return true;
};

export const coalesceMappedBodySpans = (
  bodySpans: readonly DocxRawBodySpan[],
  resolveRange: (
    idx: number
  ) => Readonly<{ end: number; start: number }> | undefined
): readonly DocxRawBodySpan[] => {
  const mapped: DocxRawBodySpan[] = [];
  let cur = 0;
  for (const span of bodySpans) {
    let blockStart = cur;
    let blockEnd = cur;
    if (span.blockStart < span.blockEnd) {
      let minS = Number.POSITIVE_INFINITY;
      let maxE = -1;
      for (let i = span.blockStart; i < span.blockEnd; i += 1) {
        const r = resolveRange(i);
        if (!r) continue;
        if (r.start < minS) minS = r.start;
        if (r.end > maxE) maxE = r.end;
      }
      if (maxE >= 0) {
        blockStart = minS;
        blockEnd = maxE;
        cur = maxE;
      }
    }
    const prev = mapped.at(-1);
    if (
      prev &&
      blockStart < blockEnd &&
      prev.blockStart < prev.blockEnd &&
      blockStart < prev.blockEnd
    ) {
      mapped[mapped.length - 1] = {
        blockEnd: Math.max(prev.blockEnd, blockEnd),
        blockStart: Math.min(prev.blockStart, blockStart),
        xmlEnd: span.xmlEnd,
        xmlStart: prev.xmlStart,
      };
    } else {
      mapped.push({
        blockEnd,
        blockStart,
        xmlEnd: span.xmlEnd,
        xmlStart: span.xmlStart,
      });
    }
  }
  return mapped;
};

export const mapBodySpansThroughDecoded = (
  bodySpans: readonly DocxRawBodySpan[],
  ranges: ReadonlyArray<Readonly<{ end: number; start: number }>>
) => coalesceMappedBodySpans(bodySpans, (i) => ranges[i]);

export const reviewLoss = (message: string, part: string): DocxDiagnostic =>
  docxLossyContent({ feature: 'authored-review', message, part });

type LeafOff = { path: Path; start: number; text: string };
type SubGroup = { from: number; nodes: readonly Descendant[]; to: number };

const collectLeaves = (
  nodes: readonly Descendant[],
  topOff: number
): LeafOff[] => {
  const out: LeafOff[] = [];
  let off = 0;
  const walk = (list: readonly Descendant[], base: Path) => {
    list.forEach((n, i) => {
      const p = [...base, i];
      if (isTextNode(n)) {
        out.push({
          path: [p[0] + topOff, ...p.slice(1)],
          start: off,
          text: n.text,
        });
        off += n.text.length;
      } else walk(n.children, p);
    });
  };
  walk(nodes, []);
  return out;
};

const buildListRemapper = (
  groups: readonly SubGroup[],
  decoded: readonly Descendant[]
) => {
  const idMap = new Map<string, string | null>();
  const lvlMap = new Map<string, Readonly<Record<string, unknown>> | null>();
  const recordPair = (
    s: Record<string, unknown>,
    d: Record<string, unknown>
  ) => {
    if (typeof d.listId !== 'string' || !d.listId) return;
    const stId = typeof s.listId === 'string' && s.listId ? s.listId : '';
    if (stId !== d.listId) {
      const ex = idMap.get(d.listId);
      if (ex === undefined) idMap.set(d.listId, stId);
      else if (ex !== stId) idMap.set(d.listId, null);
    }
    if (isPlainRecord(s.listLevels)) {
      const k = `${d.listId}\0${String(s.listType)}`;
      const ex = lvlMap.get(k);
      if (ex === undefined) lvlMap.set(k, s.listLevels);
      else if (
        ex !== null &&
        JSON.stringify(ex) !== JSON.stringify(s.listLevels)
      ) {
        lvlMap.set(k, null);
      }
    }
  };
  const pairTrees = (sl: readonly Descendant[], dl: readonly Descendant[]) => {
    if (sl.length === dl.length) {
      for (let i = 0; i < sl.length; i += 1) {
        const [s, d] = [sl[i], dl[i]];
        if (!isElementNode(s) || !isElementNode(d)) continue;
        if (typeof s.listType === 'string' && s.listType === d.listType) {
          recordPair(s, d);
        }
        if (s.children.length > 0 && d.children.length > 0) {
          pairTrees(s.children, d.children);
        }
      }
      return;
    }
    for (const s of sl) {
      if (!isElementNode(s) || typeof s.listType !== 'string') continue;
      const ms = dl.filter(
        (c): c is typeof s =>
          isElementNode(c) &&
          c.listType === s.listType &&
          typeof c.listId === 'string' &&
          c.listId.length > 0
      );
      if (new Set(ms.map((m) => m.listId as string)).size === 1) {
        recordPair(s, ms[0]);
      }
    }
  };
  for (const g of groups) pairTrees(g.nodes, decoded.slice(g.from, g.to + 1));

  const unreplacedIds = new Set<string>();
  let hasIdless = false;
  const scan = (n: Descendant) => {
    if (!isElementNode(n)) return;
    if (typeof n.listId === 'string' && n.listId) unreplacedIds.add(n.listId);
    else if (typeof n.listType === 'string') hasIdless = true;
    for (const c of n.children) scan(c);
  };
  let cur = 0;
  for (const g of groups) {
    for (let i = cur; i < g.from; i += 1) scan(decoded[i]);
    cur = g.to + 1;
  }
  for (let i = cur; i < decoded.length; i += 1) scan(decoded[i]);

  const counts = new Map<string, number>();
  for (const st of idMap.values()) {
    if (st !== null) counts.set(st, (counts.get(st) ?? 0) + 1);
  }
  const remap = new Map<string, string>();
  for (const [d, s] of idMap) {
    if (
      s !== null &&
      (s === '' ? !hasIdless && counts.get('') === 1 : !unreplacedIds.has(s))
    ) {
      remap.set(d, s);
    }
  }

  const remapNode = (n: Descendant): Descendant => {
    if ((remap.size === 0 && lvlMap.size === 0) || !isElementNode(n)) return n;
    const decId =
      typeof n.listId === 'string' && n.listId ? n.listId : undefined;
    const mappedId = decId !== undefined ? remap.get(decId) : undefined;
    const levels =
      decId !== undefined && typeof n.listType === 'string'
        ? lvlMap.get(`${decId}\0${n.listType}`)
        : undefined;
    let changed = false;
    const children = n.children.map((c) => {
      const m = remapNode(c);
      if (m !== c) changed = true;
      return m;
    });
    if (mappedId === undefined && !levels && !changed) return n;
    const next: Record<string, unknown> = { ...n, children };
    if (mappedId === '') delete next.listId;
    else if (mappedId !== undefined) next.listId = mappedId;
    if (levels) {
      next.listLevels = levels;
      const entry =
        levels[
          String(typeof n.indent === 'number' && n.indent > 0 ? n.indent : 1)
        ];
      if (
        isPlainRecord(entry) &&
        typeof entry.style === 'string' &&
        n.listStyle === entry.style
      ) {
        delete next.listStyle;
      }
    }
    return next as Descendant;
  };
  return remapNode;
};

const IGNORED_PENDING = new Set(['end', 'joined', 'moved']);
const hasPendingBindingMarks = (
  nodes: readonly Descendant[],
  ignJoined = false
): boolean =>
  nodes.some((n) => {
    if ('authored' in n && n.authored !== undefined) {
      if (!ignJoined || !Array.isArray(n.authored)) return true;
      if (
        n.authored.some((e) => !isPlainRecord(e)) ||
        iterActiveAuthoredMembers(n.authored, {
          excludeKinds: IGNORED_PENDING,
          skipMovedInserts: true,
        }).length > 0
      ) {
        return true;
      }
    }
    return isElementNode(n) && hasPendingBindingMarks(n.children, ignJoined);
  });

export const substituteReviewBindings = (
  decoded: DecodedStoryResult,
  review: VerifiedReviewBindings,
  mainDocumentPart: string,
  diagnostics: DocxDiagnostic[],
  inputSpans: readonly DocxRawBodySpan[]
) => {
  const starts = new Map<string, number>();
  const ends = new Map<string, number>();
  decoded.nodes.forEach((n, idx) => {
    for (const id of decoded.bindingIdsByBlock.get(n) ?? []) {
      if (!starts.has(id)) starts.set(id, idx);
      ends.set(id, idx);
    }
  });

  const ranges: Array<{ from: number; nodes: Value; to: number }> = [];
  for (const [id, b] of review.bindings) {
    const from = starts.get(id);
    const to = ends.get(id);
    if (from !== undefined && to !== undefined && from <= to) {
      ranges.push({ from, nodes: b.nodes, to });
    } else {
      diagnostics.push(
        reviewLoss(
          `The DOCX conversion lost the place of review binding ${b.name}, so its review facts are lost.`,
          mainDocumentPart
        )
      );
    }
  }

  const groups: Array<{ from: number; nodes: Descendant[]; to: number }> = [];
  for (const r of ranges.toSorted((a, b) => a.from - b.from)) {
    const last = groups.at(-1);
    if (last && r.from <= last.to) {
      last.nodes.push(...r.nodes);
      last.to = Math.max(last.to, r.to);
    } else groups.push({ ...r, nodes: [...r.nodes] });
  }

  const remapList = buildListRemapper(groups, decoded.nodes);
  const resultNodes: Descendant[] = [];
  const blockIndexMap = new Map<number, number>();
  type GroupRec = {
    from: number;
    groupIdx: number;
    resultStart: number;
    srcByPath: Map<string, LeafOff>;
    srcText: string;
    tgtLeaves: LeafOff[];
    tgtText: string;
  };
  const groupByOldTop = new Map<number, GroupRec>();
  let cursor = 0;
  let hasUnbackedPendingMarks = false;

  groups.forEach((g, groupIdx) => {
    for (let i = cursor; i < g.from; i += 1) {
      blockIndexMap.set(i, resultNodes.length);
      resultNodes.push(remapList(decoded.nodes[i]));
    }
    const resultStart = resultNodes.length;
    const replaced = decoded.nodes.slice(g.from, g.to + 1);
    if (
      hasPendingBindingMarks(g.nodes, true) &&
      !hasPendingBindingMarks(replaced)
    ) {
      hasUnbackedPendingMarks = true;
    }
    const srcLeaves = collectLeaves(replaced, g.from);
    const tgtLeaves = collectLeaves(g.nodes, resultStart);
    const rec: GroupRec = {
      from: g.from,
      groupIdx,
      resultStart,
      srcByPath: new Map(srcLeaves.map((l) => [l.path.join(','), l])),
      srcText: srcLeaves.map((l) => l.text).join(''),
      tgtLeaves,
      tgtText: tgtLeaves.map((l) => l.text).join(''),
    };
    for (let o = g.from; o <= g.to; o += 1) groupByOldTop.set(o, rec);
    resultNodes.push(...g.nodes);
    cursor = g.to + 1;
  });
  for (let i = cursor; i < decoded.nodes.length; i += 1) {
    blockIndexMap.set(i, resultNodes.length);
    resultNodes.push(remapList(decoded.nodes[i]));
  }

  const endpoints = new Map<
    string,
    Readonly<{ end?: Point; ref?: Point; start?: Point }>
  >();
  for (const [id, ep] of decoded.endpoints) {
    let sLeafIdx: number | undefined;
    let sAbs: number | undefined;
    const remapPt = (
      pt: Point | undefined,
      isEnd: boolean
    ): Point | undefined => {
      if (!pt || pt.path.length === 0) return pt;
      const direct = blockIndexMap.get(pt.path[0]);
      if (direct !== undefined) {
        return { offset: pt.offset, path: [direct, ...pt.path.slice(1)] };
      }
      const g = groupByOldTop.get(pt.path[0]);
      if (!g || g.srcText !== g.tgtText || g.tgtLeaves.length === 0) {
        return undefined;
      }
      const srcLeaf = g.srcByPath.get(pt.path.join(','));
      if (!srcLeaf) return undefined;
      const abs = srcLeaf.start + pt.offset;
      const found =
        isEnd && sLeafIdx !== undefined && sAbs === abs
          ? sLeafIdx
          : g.tgtLeaves.findIndex((l) =>
              l.text.length > 0
                ? isEnd
                  ? abs > l.start && abs <= l.start + l.text.length
                  : abs >= l.start && abs < l.start + l.text.length
                : abs === l.start
            );
      const idx = found === -1 ? (isEnd ? 0 : g.tgtLeaves.length - 1) : found;
      const leaf = g.tgtLeaves[idx];
      if (!isEnd) {
        sLeafIdx = idx;
        sAbs = abs;
      }
      return {
        offset: Math.max(0, Math.min(leaf.text.length, abs - leaf.start)),
        path: leaf.path,
      };
    };
    const [start, end, ref] = [
      remapPt(ep.start, false),
      remapPt(ep.end, true),
      remapPt(ep.ref, false),
    ];
    endpoints.set(id, {
      ...(end ? { end } : {}),
      ...(ref ? { ref } : {}),
      ...(start ? { start } : {}),
    });
  }

  const spans = coalesceMappedBodySpans(inputSpans, (idx) => {
    const direct = blockIndexMap.get(idx);
    if (direct !== undefined) return { end: direct + 1, start: direct };
    const g = groupByOldTop.get(idx);
    return g
      ? {
          end: g.resultStart + (groups[g.groupIdx]?.nodes.length ?? 0),
          start: g.resultStart,
        }
      : undefined;
  });

  return { endpoints, hasUnbackedPendingMarks, nodes: resultNodes, spans };
};

export const verifyReviewBindings = (
  entries: ReadonlyMap<string, Uint8Array>,
  mainDocumentPart: string,
  mainDoc: XmlDocument,
  numberingDoc: XmlDocument | undefined,
  stylesDoc: XmlDocument | undefined,
  customXmlParts: readonly string[],
  diagnostics: DocxDiagnostic[]
): VerifiedReviewBindings | null => {
  const candidates = new Set<string>(customXmlParts);
  for (const name of entries.keys()) {
    if (RP.isCustomXmlItem(name)) candidates.add(name);
  }

  let part: RP.ReviewPart | null | undefined;
  let matchCount = 0;
  for (const p of candidates) {
    const bytes = entries.get(p);
    const doc = parseOptionalXml(entries, p);
    if (!doc || !bytes || doc.root.uri !== RP.REVIEW_PART_NAMESPACE) continue;
    matchCount += 1;
    if (matchCount > 1) {
      part = null;
      break;
    }
    const extraAttr = doc.root.attributes.some(
      (a) =>
        a.uri !== XMLNS_NAMESPACE && a.name !== 'xmlns' && a.prefix !== 'xmlns'
    );
    if (
      doc.root.local !== 'review' ||
      extraAttr ||
      xmlChildElements(doc.root).length > 0 ||
      decodeXml(bytes).includes('<!--')
    ) {
      part = null;
      break;
    }
    part = RP.parseReviewPart(xmlTextContent(doc.root));
  }

  if (part === undefined) return null;
  if (part === null) {
    diagnostics.push(
      reviewLoss(
        'The DOCX review part cannot be read, so its review facts are lost.',
        mainDocumentPart
      )
    );
    return null;
  }

  const xmlBookmarks = RP.reviewBindingBookmarks(
    mainDoc,
    new Set(part.bindings.map((b) => b.name))
  );
  const fps = RP.reviewBindingFingerprints(
    xmlBookmarks,
    RP.reviewPackageKeys(
      mainDoc,
      {
        numbering: numberingDoc,
        relationships: parseOptionalXml(
          entries,
          relationshipPartFor(mainDocumentPart)
        ),
        styles: stylesDoc,
      },
      (p) => entries.get(p),
      mainDocumentPart
    )
  );
  const bindingBookmarks = new Map<string, string>();
  const bindings = new Map<string, RP.ReviewPartBinding>();

  part.bindings.forEach((b, i) => {
    const bm = xmlBookmarks.get(b.name);
    if (bm?.start && bm?.end && fps.get(b.name) === b.fingerprint) {
      const id = String(i);
      bindingBookmarks.set(b.name, id);
      bindings.set(id, b);
    } else {
      diagnostics.push(
        reviewLoss(
          `The DOCX changed the block that review binding ${b.name} keeps, so its review facts are lost.`,
          mainDocumentPart
        )
      );
    }
  });
  return { bindingBookmarks, bindings, records: part.records };
};

export const replacePlaceholderImageUrls = <T>(
  value: T,
  replacements: ReadonlyMap<string, string>,
  seen = new Map<object, unknown>()
): T => {
  if (value === null || typeof value !== 'object') return value;
  const ex = seen.get(value);
  if (ex !== undefined) return ex as T;
  if (Array.isArray(value)) {
    let changed = false;
    const mapped = new Array<unknown>(value.length);
    seen.set(value, mapped);
    for (let i = 0; i < value.length; i += 1) {
      mapped[i] = replacePlaceholderImageUrls(value[i], replacements, seen);
      if (mapped[i] !== value[i]) changed = true;
    }
    return (changed ? mapped : value) as T;
  }
  const rec = value as Record<string, unknown>;
  let changed = false;
  const clone: Record<string, unknown> = {};
  seen.set(value, clone);
  for (const k of Object.keys(rec)) {
    const prop = rec[k];
    if (k === 'url' && typeof prop === 'string') {
      const next = replacements.get(prop);
      if (next !== undefined) {
        clone[k] = next;
        changed = true;
        continue;
      }
    }
    clone[k] = replacePlaceholderImageUrls(prop, replacements, seen);
    if (clone[k] !== prop) changed = true;
  }
  return (changed ? clone : value) as T;
};
