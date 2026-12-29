import { projectAuthoredDocument } from '../../../authored/projection-document';
import { type Descendant, isElementNode, isTextNode } from '../../../core';
import type {
  DocxDecodeContext,
  DocxImportNodeKind,
} from '../../internal/docxMappingTypes.internal';
import { decideUrl } from '../../internal/listAndTableHelpers.internal';
import type * as A from '../../internal/plateAdapter.internal';
import {
  dequal,
  stripMovedStandingDocument,
} from '../../internal/plateAdapter.internal';
import {
  extractRecordNode,
  forEachReserveRecordNode,
  isPlainRecord,
  iterActiveAuthoredMembers,
  walkOverEntries,
} from './reviewRestore';
import { createReviewTreeMatcher } from './verifyReviewTree.internal';

export type ElementDecoderEntry = Readonly<{
  decode: (
    context: DocxDecodeContext
  ) => Descendant | readonly Descendant[] | null | undefined;
  node: DocxImportNodeKind;
  owner: string;
  targetType: string;
}>;
type FormatOpCtx = ReturnType<
  ReturnType<typeof A.createPluginFormatOperationContext>
>;

export type VerifyRestoredReviewContext = Readonly<{
  authored: A.NativeAuthoredDocumentCapability | undefined;
  compiled: A.CompiledEditorSchema;
  defaultBlockType: string;
  droppedDocxPropertyKeys: ReadonlySet<string>;
  editorSchema: A.EditorStateSchemaApi;
  elementDecoders: ReadonlyMap<DocxImportNodeKind, ElementDecoderEntry[]>;
  generated: Readonly<{
    element: ReadonlySet<string>;
    text: ReadonlySet<string>;
  }>;
  readFormatContext: (ownerName: string) => FormatOpCtx;
}>;

const URL_PROPS = ['url', 'href', 'src'] as const;
const FMT_KINDS = new Set('as format unwrap wrap'.split(' '));
const VERDICT_KEYS = new Set(
  'change changeId decision order outcome'.split(' ')
);
const VERDICT_OUTCOMES = new Set('accepted contested rejected'.split(' '));
const isPosInt = (v: unknown, max?: number): v is number =>
  typeof v === 'number' &&
  Number.isSafeInteger(v) &&
  v >= 1 &&
  (max === undefined || v <= max);

const hasPendingMarks = (nodes: readonly Descendant[]): boolean =>
  nodes.some(
    (n) =>
      ('authored' in n && n.authored !== undefined) ||
      (isElementNode(n) && hasPendingMarks(n.children))
  );

const parseVerdictChange = (
  key: string,
  entry: unknown,
  maxOrder: number
): string | null => {
  if (!key) return null;
  if (entry === 'accepted' || entry === 'rejected') return key;
  if (
    !isPlainRecord(entry) ||
    Object.keys(entry).some((k) => !VERDICT_KEYS.has(k))
  ) {
    return null;
  }
  if (typeof entry.change !== 'string' || !entry.change) return null;
  if (entry.changeId !== undefined && entry.changeId !== entry.change) {
    return null;
  }
  if (
    entry.outcome !== undefined &&
    (typeof entry.outcome !== 'string' || !VERDICT_OUTCOMES.has(entry.outcome))
  ) {
    return null;
  }
  if (entry.decision !== undefined && typeof entry.decision !== 'string') {
    return null;
  }
  if (entry.outcome === undefined && entry.decision === undefined) return null;
  if (entry.order !== undefined && !isPosInt(entry.order, maxOrder)) {
    return null;
  }
  return entry.change;
};

const verifyRecordInvariants = (
  reviewChildren: readonly Descendant[],
  records: A.EditorDocumentRecords | undefined
): boolean => {
  if (
    !records ||
    !Object.values(records).some(
      (s) => Boolean(s) && typeof s === 'object' && Object.keys(s).length > 0
    )
  ) {
    return true;
  }

  const liveChanges = new Set<string>();
  const liveCtxIds = new Set<string>();
  const addRefs = (r: Record<string, unknown>) => {
    if (typeof r.change === 'string') liveChanges.add(r.change);
    if (typeof r.ctx === 'string') liveCtxIds.add(r.ctx);
  };
  const collectLive = (nodes: readonly Descendant[]) => {
    for (const n of nodes) {
      const a = (n as Record<string, unknown>).authored;
      if (Array.isArray(a)) {
        for (const m of a) {
          if (!isPlainRecord(m)) continue;
          addRefs(m);
          walkOverEntries(m.over, (r) => {
            addRefs(r);
            if (isPlainRecord(r.member)) addRefs(r.member);
          });
          const rn = m.kind === 'reserve' ? extractRecordNode(m) : undefined;
          if (rn) collectLive([rn]);
        }
      }
      if (isElementNode(n)) collectLive(n.children);
    }
  };
  collectLive(reviewChildren);
  forEachReserveRecordNode(records, (n) => collectLive([n]));

  const contexts = records['authored-contexts'];
  if (contexts && typeof contexts === 'object') {
    const reachable = new Set<string>();
    const queue = [...liveCtxIds];
    while (queue.length > 0) {
      const id = queue.pop();
      const e = id && !reachable.has(id) ? contexts[id] : undefined;
      if (!id || !isPlainRecord(e)) continue;
      reachable.add(id);
      if (typeof e.base === 'string') queue.push(e.base);
      if (isPlainRecord(e.member) && typeof e.member.change === 'string') {
        liveChanges.add(e.member.change);
      }
    }
    if (Object.keys(contexts).some((k) => !reachable.has(k))) return false;
  }

  const hasCh = (set: Record<string, Record<string, unknown>> | undefined) =>
    !set ||
    typeof set !== 'object' ||
    Object.values(set).every(
      (e) =>
        isPlainRecord(e) &&
        typeof e.change === 'string' &&
        liveChanges.has(e.change)
    );
  if (
    !hasCh(records['authored-reserves']) ||
    !hasCh(records['authored-landed'])
  ) {
    return false;
  }
  const meta = records['authored-meta'];
  if (
    meta &&
    typeof meta === 'object' &&
    Object.keys(meta).some((id) => !liveChanges.has(id))
  ) {
    return false;
  }

  const events = records['authored-events'];
  const eventList =
    events && typeof events === 'object' ? Object.values(events) : [];
  const verdicts = records['authored-verdicts'];
  if (
    verdicts &&
    typeof verdicts === 'object' &&
    Object.entries(verdicts).some(
      ([k, e]) => !parseVerdictChange(k, e, eventList.length)
    )
  ) {
    return false;
  }
  if (eventList.length === 0) return true;

  const authorsByCh = new Map<string, Set<string>>();
  const collectAuth = (val: unknown) => {
    if (Array.isArray(val)) {
      for (const item of val) collectAuth(item);
      return;
    }
    if (!isPlainRecord(val)) return;
    if (typeof val.change === 'string' && typeof val.author === 'string') {
      const s = authorsByCh.get(val.change) ?? new Set();
      s.add(val.author);
      authorsByCh.set(val.change, s);
    }
    for (const k of ['authored', 'over', 'children'] as const) {
      if (Array.isArray(val[k])) collectAuth(val[k]);
    }
    if (val.member) collectAuth(val.member);
  };
  collectAuth(reviewChildren);
  if (contexts && typeof contexts === 'object') {
    collectAuth(Object.values(contexts));
  }

  const scopeClocks = new Map<string, Set<number>>();
  for (const e of eventList) {
    if (
      !isPlainRecord(e) ||
      typeof e.author !== 'string' ||
      typeof e.change !== 'string' ||
      !liveChanges.has(e.change) ||
      typeof e.scope !== 'string' ||
      !isPosInt(e.clock) ||
      !isPosInt(e.lamport, eventList.length) ||
      !authorsByCh.get(e.change)?.has(e.author)
    ) {
      return false;
    }
    const clocks = scopeClocks.get(e.scope) ?? new Set<number>();
    if (clocks.has(e.clock)) return false;
    clocks.add(e.clock);
    scopeClocks.set(e.scope, clocks);
  }
  for (const e of eventList) {
    const rec = e as Record<string, unknown>;
    if (
      (rec.clock as number) > (scopeClocks.get(rec.scope as string)?.size ?? 0)
    ) {
      return false;
    }
    if (isPlainRecord(rec.vv)) {
      for (const [s, c] of Object.entries(rec.vv)) {
        if (!isPosInt(c, scopeClocks.get(s)?.size ?? 0)) return false;
      }
    }
  }
  return true;
};

const createAdmitter = (
  ctx: VerifyRestoredReviewContext,
  nativeChildren: readonly Descendant[]
) => {
  const linkDecs = ctx.elementDecoders.get('link') ?? [];
  const imgDecs = ctx.elementDecoders.get('blockImage') ?? [];
  const types = new Set<string>([ctx.defaultBlockType]);
  const nativeUrls = new Set<string>();
  const scan = (nodes: readonly Descendant[]) => {
    for (const n of nodes) {
      if (!isElementNode(n)) continue;
      types.add(n.type);
      for (const p of URL_PROPS) {
        if (typeof (n as Record<string, unknown>)[p] === 'string') {
          nativeUrls.add(
            `${n.type}\0${p}\0${String((n as Record<string, unknown>)[p])}`
          );
        }
      }
      scan(n.children);
    }
  };
  scan(nativeChildren);
  for (const list of ctx.elementDecoders.values()) {
    for (const e of list) types.add(e.targetType);
  }

  const admitsUrl = (type: string, prop: string, val: string): boolean => {
    if (!nativeUrls.has(`${type}\0${prop}\0${val}`)) return false;
    const ld = linkDecs.findLast((e) => e.targetType === type);
    if (ld && prop === 'url') {
      const dec = ld.decode({
        ...ctx.readFormatContext(ld.owner),
        decodeBlocks: () => [],
        decodeInlines: () => [{ text: '' }],
        node: { children: [], kind: 'link', url: val },
        report: () => {},
      });
      return Boolean(
        dec &&
        !Array.isArray(dec) &&
        isElementNode(dec) &&
        dec.type === ld.targetType &&
        typeof dec.url === 'string'
      );
    }
    if (imgDecs.some((e) => e.targetType === type) && prop === 'url') {
      return decideUrl('image', val).ok;
    }
    return decideUrl('navigation', val).ok || decideUrl('image', val).ok;
  };
  const admitsProp = (t: string, k: string, v: unknown) =>
    !ctx.droppedDocxPropertyKeys.has(k) &&
    (k === 'type'
      ? typeof v === 'string' && types.has(v)
      : (k === 'url' || k === 'href' || k === 'src') && typeof v === 'string'
        ? admitsUrl(t, k, v)
        : true);
  const admitsWrite = (t: string, k: string, w: unknown) =>
    !isPlainRecord(w) || w.kind !== 'set' || admitsProp(t, k, w.value);
  const admitsMap = (t: string, map: unknown) =>
    !isPlainRecord(map) ||
    Object.entries(map).every(([k, v]) => admitsProp(t, k, v));

  const admits = (nodes: readonly Descendant[]): boolean => {
    for (const n of nodes) {
      const rec = n as Record<string, unknown>;
      const t = isElementNode(n) ? n.type : '';
      for (const k of ctx.droppedDocxPropertyKeys) {
        if (rec[k] !== undefined) return false;
      }
      if (Array.isArray(rec.authored)) {
        for (const m of rec.authored) {
          if (!isPlainRecord(m)) continue;
          if (m.kind === 'format' && typeof m.key === 'string') {
            if (ctx.droppedDocxPropertyKeys.has(m.key)) return false;
            if (
              m.over === undefined &&
              isPlainRecord(m.write) &&
              ((m.write.kind === 'remove' &&
                (m.before === undefined || m.before === false)) ||
                (m.write.kind === 'set' &&
                  'before' in m &&
                  dequal(m.before, m.write.value)))
            ) {
              return false;
            }
            const mk = m.key;
            if (
              typeof mk !== 'string' ||
              ('before' in m &&
                m.before !== undefined &&
                !admitsProp(t, mk, m.before)) ||
              !admitsWrite(t, mk, m.write) ||
              !admitsWrite(t, mk, m.base) ||
              !walkOverEntries(m.over, (r) => admitsWrite(t, mk, r.write))
            ) {
              return false;
            }
          }
          if (m.kind === 'as' && !admitsMap(t, m.values)) return false;
          if (m.kind === 'split') {
            if (!admitsMap(t, m.kept)) return false;
            if (
              isPlainRecord(m.gave) &&
              !Object.entries(m.gave).every(
                ([k, v]) =>
                  !ctx.droppedDocxPropertyKeys.has(k) && admitsWrite(t, k, v)
              )
            ) {
              return false;
            }
          }
          const rn = m.kind === 'reserve' ? extractRecordNode(m) : undefined;
          if (rn && !admits([rn])) return false;
        }
      }
      if (!isElementNode(n)) continue;
      if (!types.has(n.type)) return false;
      for (const p of URL_PROPS) {
        if (typeof rec[p] === 'string' && !admitsUrl(n.type, p, rec[p])) {
          return false;
        }
      }
      if (!admits(n.children)) return false;
    }
    return true;
  };
  return admits;
};

const pushTxt = (m: Map<string, string[]>, k: string, t: string) => {
  const l = m.get(k);
  if (l) l.push(t);
  else m.set(k, [t]);
};

const collectAuthorSegments = (
  nodes: readonly Descendant[],
  schema: A.EditorStateSchemaApi,
  mapAuth: (id: string) => string = (id) => id,
  ancIns: ReadonlySet<string> = new Set(),
  ancDel: ReadonlySet<string> = new Set(),
  ancFmt: ReadonlySet<string> = new Set(),
  ancHasIns = false,
  ancHasDel = false,
  out = {
    del: new Map<string, string[]>(),
    dual: new Map<string, string[]>(),
    dualContent: { blocks: 0, cur: '', segments: [] as string[], text: '' },
    formatText: new Map<string, string[]>(),
    ins: new Map<string, string[]>(),
    touchedText: new Map<string, string[]>(),
    voids: new Map<string, number>(),
  }
) => {
  const flush = () => {
    if (out.dualContent.cur) {
      out.dualContent.segments.push(out.dualContent.cur);
      out.dualContent.cur = '';
    }
  };
  const bump = (k: string) => out.voids.set(k, (out.voids.get(k) ?? 0) + 1);
  for (const n of nodes) {
    const oI = new Set<string>();
    const oD = new Set<string>();
    const oF = new Set<string>();
    let hI = ancHasIns;
    let hD = ancHasDel;
    for (const e of iterActiveAuthoredMembers(
      (n as Record<string, unknown>).authored,
      { skipMovedInserts: true }
    )) {
      if (e.kind === 'insert') hI = true;
      else if (e.kind === 'delete') hD = true;
      if (typeof e.author !== 'string') continue;
      const a = mapAuth(e.author);
      if (e.kind === 'insert') oI.add(a);
      else if (e.kind === 'delete') oD.add(a);
      else if (typeof e.kind === 'string' && FMT_KINDS.has(e.kind)) oF.add(a);
    }
    const insA = oI.size > 0 ? oI : ancIns;
    const delA = oD.size > 0 ? oD : ancDel;
    const fmtA = oF.size > 0 ? new Set([...ancFmt, ...oF]) : ancFmt;

    if (isTextNode(n)) {
      if (!n.text) continue;
      if (hI && hD) {
        out.dualContent.text += n.text;
        out.dualContent.cur += n.text;
      } else flush();
      for (const a of insA) pushTxt(out.touchedText, a, n.text);
      for (const a of delA) pushTxt(out.touchedText, a, n.text);
      for (const a of fmtA) {
        pushTxt(out.formatText, a, n.text);
        pushTxt(out.touchedText, a, n.text);
      }
      if (insA.size > 0 && delA.size === 0) {
        for (const a of insA) pushTxt(out.ins, a, n.text);
      } else if (delA.size > 0 && insA.size === 0) {
        for (const a of delA) pushTxt(out.del, a, n.text);
      } else if (insA.size > 0 && delA.size > 0) {
        for (const ia of insA) {
          for (const da of delA) pushTxt(out.dual, `${ia}\0${da}`, n.text);
        }
      }
    } else {
      const isInl = schema.isInline(n);
      if (!isInl) flush();
      const isVO = schema.isVoid(n) || schema.isObject(n);
      if (
        (isVO && hI && hD) ||
        (!isVO && hI && hD && n.children.every((c) => isTextNode(c) && !c.text))
      ) {
        out.dualContent.blocks += 1;
      }
      if (isVO) {
        for (const a of insA) {
          bump(`${a}\0insert\0${n.type}`);
          if (delA.has(a)) bump(`${a}\0format\0${n.type}`);
        }
        for (const a of delA) bump(`${a}\0delete\0${n.type}`);
        for (const a of oF) bump(`${a}\0format\0${n.type}`);
      }
      if (!schema.isVoid(n)) {
        collectAuthorSegments(
          n.children,
          schema,
          mapAuth,
          insA,
          delA,
          isVO ? ancFmt : fmtA,
          hI,
          hD,
          out
        );
      }
      if (!isInl) flush();
    }
  }
  flush();
  return out;
};

const collectAuthors = (
  nodes: readonly Descendant[],
  exclude: ReadonlySet<string>,
  out = new Set<string>()
): Set<string> => {
  for (const n of nodes) {
    for (const e of iterActiveAuthoredMembers(
      (n as Record<string, unknown>).authored,
      { excludeKinds: exclude }
    )) {
      if (typeof e.author === 'string') out.add(e.author);
      walkOverEntries(e.over, (r) => {
        if (typeof r.author === 'string') out.add(r.author);
        if (
          isPlainRecord(r.member) &&
          typeof r.member.author === 'string' &&
          (typeof r.member.kind !== 'string' || !exclude.has(r.member.kind))
        ) {
          out.add(r.member.author);
        }
      });
    }
    if (isElementNode(n)) collectAuthors(n.children, exclude, out);
  }
  return out;
};

const reserveHasUnbacked = (
  n: Descendant,
  s: A.EditorStateSchemaApi
): boolean =>
  isTextNode(n)
    ? n.text.length > 0
    : s.isVoid(n) ||
      s.isObject(n) ||
      n.children.some((c) => reserveHasUnbacked(c, s));

export const verifyRestoredReviewDocument = <V extends A.Value>(
  ctx: VerifyRestoredReviewContext,
  review: A.EditorDocumentValue<V>,
  proposed: A.EditorDocumentValue<V>,
  nativeReview: A.EditorDocumentValue<V>,
  nativeRawReview: A.EditorDocumentValue<V>,
  wordRevisionAuthors: ReadonlySet<string>,
  hasUnbackedPendingMarks: boolean,
  hasReviewBindings: boolean,
  resolveAuthorName: (userId: string) => string = (id) => id
): boolean => {
  if (hasUnbackedPendingMarks) return false;
  const project = (doc: A.EditorDocumentValue, p: 'accepted' | 'proposed') =>
    ctx.authored
      ? ctx.authored.projectDecided(doc, p, ctx.compiled)
      : projectAuthoredDocument(stripMovedStandingDocument(doc), {
          projection: p,
        });

  const [projProp, projAcc, natAcc] = [
    project(review, 'proposed'),
    project(review, 'accepted'),
    project(nativeReview, 'accepted'),
  ];
  if (!projProp.ok || !projAcc.ok || !natAcc.ok) return false;

  const fitProp = ctx.editorSchema.fitDocument(projProp.document);
  const fitAcc = ctx.editorSchema.fitDocument(projAcc.document);
  const fitNatAcc = ctx.editorSchema.fitDocument(natAcc.document).children;
  const admits = createAdmitter(ctx, nativeReview.children);
  if (
    !admits(review.children) ||
    !admits(fitProp.children) ||
    !admits(fitAcc.children) ||
    !forEachReserveRecordNode(review.records, (n) => admits([n]))
  ) {
    return false;
  }

  const hasWordRevs = hasPendingMarks(nativeReview.children);
  const zeroRecsOk =
    !review.records ||
    ((!review.records['authored-verdicts'] ||
      typeof review.records['authored-verdicts'] !== 'object' ||
      Object.entries(review.records['authored-verdicts']).every(([k, e]) =>
        Boolean(parseVerdictChange(k, e, 0))
      )) &&
      Object.entries(review.records).every(
        ([k, b]) =>
          k === 'authored-verdicts' ||
          !b ||
          typeof b !== 'object' ||
          Object.keys(b).length === 0
      ));
  if (
    !hasWordRevs &&
    (hasReviewBindings || hasPendingMarks(review.children) || !zeroRecsOk)
  ) {
    return false;
  }
  if (!verifyRecordInvariants(review.children, review.records)) return false;

  const revSegs = collectAuthorSegments(
    review.children,
    ctx.editorSchema,
    resolveAuthorName
  );
  if (hasWordRevs) {
    const natAuthors = collectAuthors(nativeRawReview.children, new Set());
    for (const a of wordRevisionAuthors) natAuthors.add(a);
    for (const a of collectAuthors(
      review.children,
      new Set(['joined', 'moved'])
    )) {
      if (!natAuthors.has(resolveAuthorName(a))) return false;
    }
    const natSegs = collectAuthorSegments(
      nativeRawReview.children,
      ctx.editorSchema
    );
    for (const [rMap, nMap] of [
      [revSegs.ins, natSegs.ins],
      [revSegs.del, natSegs.del],
      [revSegs.dual, natSegs.dual],
      [revSegs.formatText, natSegs.touchedText],
    ] as const) {
      for (const [k, segs] of rMap) {
        const hay = (nMap.get(k) ?? []).join('');
        let off = 0;
        for (const s of segs) {
          const found = hay.indexOf(s, off);
          if (found === -1) return false;
          off = found + s.length;
        }
      }
    }
    for (const [vk, count] of revSegs.voids) {
      let nc = natSegs.voids.get(vk) ?? 0;
      if (nc < count) {
        const [author, kind, type] = vk.split('\0');
        if (kind === 'format') {
          nc += Math.min(
            natSegs.voids.get(`${author}\0insert\0${type}`) ?? 0,
            natSegs.voids.get(`${author}\0delete\0${type}`) ?? 0
          );
        }
      }
      if (nc < count) return false;
    }
  }

  const rDual = revSegs.dualContent;
  const nDual = collectAuthorSegments(
    nativeReview.children,
    ctx.editorSchema
  ).dualContent;
  if (rDual.text.length > nDual.text.length || rDual.blocks > nDual.blocks) {
    return false;
  }
  let si = 0;
  let co = 0;
  for (const s of rDual.segments) {
    let matched = false;
    while (si < nDual.segments.length) {
      const f = nDual.segments[si].indexOf(s, co);
      if (f !== -1) {
        co = f + s.length;
        matched = true;
        break;
      }
      si += 1;
      co = 0;
    }
    if (!matched) return false;
  }

  const reserves: Descendant[] = [];
  const walkRes = (nodes: readonly Descendant[]) => {
    for (const n of nodes) {
      const a = (n as Record<string, unknown>).authored;
      if (Array.isArray(a)) {
        for (const m of a) {
          const rn =
            isPlainRecord(m) && m.kind === 'reserve'
              ? extractRecordNode(m)
              : undefined;
          if (rn) reserves.push(rn);
        }
      }
      if (isElementNode(n)) walkRes(n.children);
    }
  };
  walkRes(review.children);
  forEachReserveRecordNode(review.records, (n) => {
    reserves.push(n);
  });
  if (reserves.some((n) => reserveHasUnbacked(n, ctx.editorSchema))) {
    return false;
  }

  const treesMatch = createReviewTreeMatcher({
    defaultBlockType: ctx.defaultBlockType,
    editorSchema: ctx.editorSchema,
    generated: ctx.generated,
    imageDecoders: ctx.elementDecoders.get('blockImage') ?? [],
  });
  return (
    treesMatch(fitProp.children, proposed.children, false, hasWordRevs) &&
    treesMatch(fitAcc.children, fitNatAcc, hasWordRevs, hasWordRevs)
  );
};
