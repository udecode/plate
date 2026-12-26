import { type Descendant, isElementNode } from '../../../core';
import type { EditorDocumentRecords } from '../../internal/plateAdapter.internal';
import {
  extractRecordNode,
  forEachReserveRecordNode,
  isPlainRecord,
  walkOverEntries,
} from './verifyReviewShared.internal';

const ALLOWED_VERDICT_KEYS = new Set([
  'change',
  'changeId',
  'decision',
  'order',
  'outcome',
]);

const ALLOWED_VERDICT_OUTCOMES = new Set(['accepted', 'contested', 'rejected']);

const isPositiveSafeInt = (value: unknown, max?: number): value is number =>
  typeof value === 'number' &&
  Number.isSafeInteger(value) &&
  value >= 1 &&
  (max === undefined || value <= max);

export const hasPendingMarks = (nodes: readonly Descendant[]): boolean =>
  nodes.some(
    (n) =>
      ('authored' in n && n.authored !== undefined) ||
      (isElementNode(n) && hasPendingMarks(n.children))
  );

const hasAnyReviewRecords = (
  records: EditorDocumentRecords | undefined
): boolean =>
  Boolean(
    records &&
    Object.values(records).some(
      (set) =>
        Boolean(set) && typeof set === 'object' && Object.keys(set).length > 0
    )
  );

const parseValidVerdictChange = (
  verdictKey: string,
  entry: unknown,
  maxOrder: number
): string | null => {
  if (!verdictKey) return null;
  if (entry === 'accepted' || entry === 'rejected') return verdictKey;
  if (!isPlainRecord(entry)) return null;
  if (Object.keys(entry).some((key) => !ALLOWED_VERDICT_KEYS.has(key))) {
    return null;
  }
  if (typeof entry.change !== 'string' || entry.change.length === 0) {
    return null;
  }
  if (entry.changeId !== undefined && entry.changeId !== entry.change) {
    return null;
  }
  if (
    entry.outcome !== undefined &&
    (typeof entry.outcome !== 'string' ||
      !ALLOWED_VERDICT_OUTCOMES.has(entry.outcome))
  ) {
    return null;
  }
  if (entry.decision !== undefined && typeof entry.decision !== 'string') {
    return null;
  }
  if (entry.outcome === undefined && entry.decision === undefined) return null;
  if (entry.order !== undefined && !isPositiveSafeInt(entry.order, maxOrder)) {
    return null;
  }

  return entry.change;
};

export const admitsZeroRevisionRecords = (
  records: EditorDocumentRecords | undefined
): boolean => {
  if (!records) return true;
  const verdicts = records['authored-verdicts'];

  if (
    verdicts &&
    typeof verdicts === 'object' &&
    Object.entries(verdicts).some(
      ([verdictKey, entry]) => !parseValidVerdictChange(verdictKey, entry, 0)
    )
  ) {
    return false;
  }

  return Object.entries(records).every(
    ([bucketKey, bucket]) =>
      bucketKey === 'authored-verdicts' ||
      !bucket ||
      typeof bucket !== 'object' ||
      Object.keys(bucket).length === 0
  );
};

const hasChangeIn = (
  set: Record<string, Record<string, unknown>> | undefined,
  allowed: ReadonlySet<string>
): boolean =>
  !set ||
  typeof set !== 'object' ||
  Object.values(set).every(
    (entry) =>
      isPlainRecord(entry) &&
      typeof entry.change === 'string' &&
      allowed.has(entry.change)
  );

export const verifyReviewRecordInvariants = (
  reviewChildren: readonly Descendant[],
  records: EditorDocumentRecords | undefined
): boolean => {
  if (!hasAnyReviewRecords(records)) return true;

  const liveChanges = new Set<string>();
  const liveCtxIds = new Set<string>();
  const recordEntryRefs = (rec: Record<string, unknown>) => {
    if (typeof rec.change === 'string') liveChanges.add(rec.change);
    if (typeof rec.ctx === 'string') liveCtxIds.add(rec.ctx);
  };

  const collectLiveRefs = (nodes: readonly Descendant[]): void => {
    for (const node of nodes) {
      const record = node as Record<string, unknown>;

      if (Array.isArray(record.authored)) {
        for (const member of record.authored) {
          if (!isPlainRecord(member)) continue;
          recordEntryRefs(member);
          walkOverEntries(member.over, (rec) => {
            recordEntryRefs(rec);
            if (isPlainRecord(rec.member)) recordEntryRefs(rec.member);
          });
          if (member.kind === 'reserve') {
            const reserveNode = extractRecordNode(member);

            if (reserveNode) collectLiveRefs([reserveNode]);
          }
        }
      }
      if (isElementNode(node)) collectLiveRefs(node.children);
    }
  };

  collectLiveRefs(reviewChildren);
  forEachReserveRecordNode(records, (node) => {
    collectLiveRefs([node]);
  });

  const contexts = records?.['authored-contexts'];

  if (contexts && typeof contexts === 'object') {
    const reachableCtxIds = new Set<string>();
    const queue = [...liveCtxIds];

    while (queue.length > 0) {
      const ctxId = queue.pop();

      if (!ctxId || reachableCtxIds.has(ctxId)) continue;
      const entry = contexts[ctxId];

      if (!entry || typeof entry !== 'object') continue;
      reachableCtxIds.add(ctxId);
      const rec = entry as Record<string, unknown>;

      if (typeof rec.base === 'string') queue.push(rec.base);
      if (isPlainRecord(rec.member) && typeof rec.member.change === 'string') {
        liveChanges.add(rec.member.change);
      }
    }
    if (Object.keys(contexts).some((key) => !reachableCtxIds.has(key))) {
      return false;
    }
  }

  if (
    !hasChangeIn(records?.['authored-reserves'], liveChanges) ||
    !hasChangeIn(records?.['authored-landed'], liveChanges)
  ) {
    return false;
  }

  const meta = records?.['authored-meta'];

  if (
    meta &&
    typeof meta === 'object' &&
    Object.keys(meta).some((changeId) => !liveChanges.has(changeId))
  ) {
    return false;
  }

  const events = records?.['authored-events'];
  const eventEntries =
    events && typeof events === 'object' ? Object.values(events) : [];
  const verdicts = records?.['authored-verdicts'];

  if (
    verdicts &&
    typeof verdicts === 'object' &&
    Object.entries(verdicts).some(
      ([verdictKey, entry]) =>
        !parseValidVerdictChange(verdictKey, entry, eventEntries.length)
    )
  ) {
    return false;
  }

  if (eventEntries.length === 0) return true;

  const nodeAuthorsByChange = new Map<string, Set<string>>();
  const collectChangeAuthors = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) collectChangeAuthors(item);

      return;
    }
    if (!value || typeof value !== 'object') return;
    const rec = value as Record<string, unknown>;

    if (typeof rec.change === 'string' && typeof rec.author === 'string') {
      let set = nodeAuthorsByChange.get(rec.change);

      if (!set) {
        set = new Set();
        nodeAuthorsByChange.set(rec.change, set);
      }
      set.add(rec.author);
    }
    for (const key of ['authored', 'over', 'children'] as const) {
      if (Array.isArray(rec[key])) collectChangeAuthors(rec[key]);
    }
    if (rec.member) collectChangeAuthors(rec.member);
  };

  collectChangeAuthors(reviewChildren);
  if (contexts && typeof contexts === 'object') {
    collectChangeAuthors(Object.values(contexts));
  }

  const scopeClocks = new Map<string, Set<number>>();

  for (const entry of eventEntries) {
    if (
      !isPlainRecord(entry) ||
      typeof entry.author !== 'string' ||
      typeof entry.change !== 'string' ||
      !liveChanges.has(entry.change) ||
      typeof entry.scope !== 'string' ||
      !isPositiveSafeInt(entry.clock) ||
      !isPositiveSafeInt(entry.lamport, eventEntries.length) ||
      !nodeAuthorsByChange.get(entry.change)?.has(entry.author)
    ) {
      return false;
    }
    let clocks = scopeClocks.get(entry.scope);

    if (!clocks) {
      clocks = new Set<number>();
      scopeClocks.set(entry.scope, clocks);
    }
    if (clocks.has(entry.clock)) return false;
    clocks.add(entry.clock);
  }
  for (const entry of eventEntries) {
    const rec = entry as Record<string, unknown>;
    const scopeMax = scopeClocks.get(rec.scope as string)?.size ?? 0;

    if ((rec.clock as number) > scopeMax) return false;
    if (rec.vv && typeof rec.vv === 'object') {
      for (const [seenScope, seenClock] of Object.entries(
        rec.vv as Record<string, unknown>
      )) {
        if (
          !isPositiveSafeInt(seenClock, scopeClocks.get(seenScope)?.size ?? 0)
        ) {
          return false;
        }
      }
    }
  }

  return true;
};
