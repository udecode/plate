import type { EditorDocumentRecords } from '../../internal/plateAdapter.internal';
import type { PreparedDocxReviewBinding } from './reviewProjection';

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
