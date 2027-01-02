// Red step staleness checks, history enrichment, and episode grouping.
import { filled } from '../local-ci-settle-core.mjs';
import {
  earliestIso,
  isNonRoutineStep,
  sanitizeToken,
  shortSha,
} from './shared.mjs';

export const normalizeRedStepEntry = (raw) => {
  const step = String(raw?.step ?? '').trim();
  if (!step) throw new Error('red ephemeral worker requires step');
  return {
    at: filled(raw?.at) ? raw.at.trim() : null,
    attribution: filled(raw?.attribution) ? raw.attribution.trim() : null,
    attributionUpdate: Boolean(raw?.attributionUpdate),
    author: filled(raw?.author) ? raw.author.trim() : null,
    culprit: filled(raw?.culprit) ? raw.culprit.trim() : null,
    failures: (Array.isArray(raw?.failures) ? raw.failures : [])
      .map((item) => String(item ?? '').trim())
      .filter(Boolean),
    known: Boolean(raw?.known),
    log: filled(raw?.log) ? raw.log.trim() : null,
    originPrivateTip: filled(raw?.originPrivateTip)
      ? raw.originPrivateTip.trim()
      : null,
    originTip: filled(raw?.originTip) ? raw.originTip.trim() : null,
    privateTip: filled(raw?.privateTip) ? raw.privateTip.trim() : null,
    range: filled(raw?.range) ? raw.range.trim() : null,
    redSince: filled(raw?.redSince) ? raw.redSince.trim() : null,
    results: filled(raw?.results) ? raw.results.trim() : null,
    session: filled(raw?.session) ? raw.session.trim() : null,
    step,
    subject: filled(raw?.subject) ? raw.subject.trim() : null,
    tip: filled(raw?.tip) ? raw.tip.trim() : null,
  };
};

export const isRedStepStale = (
  events,
  entry,
  { isAncestor = () => false } = {}
) => {
  const step = String(entry?.step ?? '').trim();
  if (!step) return false;
  const list = Array.isArray(events) ? events : [];
  const candTip = filled(entry?.tip) ? entry.tip.trim() : null;
  const candPriv = filled(entry?.privateTip) ? entry.privateTip.trim() : null;
  const candCulprit = filled(entry?.culprit) ? entry.culprit.trim() : null;
  const candAtMs = Date.parse(entry?.at ?? '');

  for (let i = list.length - 1; i >= 0; i -= 1) {
    const event = list[i];
    if (!event || event.dry || event.offNext) continue;
    const clearsStep =
      (event.kind === 'passed' && event.step === step) ||
      (event.kind === 'flake' && event.step === step) ||
      (event.kind === 'green' && !isNonRoutineStep(step));
    if (clearsStep) {
      const clearTip = filled(event.tip) ? event.tip.trim() : null;
      const clearPriv = filled(event.privateTip)
        ? event.privateTip.trim()
        : null;
      const clearAtMs = Date.parse(event.at ?? '');

      if (
        candTip &&
        clearTip &&
        clearTip !== candTip &&
        isAncestor(candTip, clearTip)
      ) {
        return true;
      }
      if (
        candTip &&
        clearTip &&
        clearTip === candTip &&
        (!candPriv || !clearPriv || clearPriv === candPriv) &&
        (!Number.isFinite(candAtMs) ||
          !Number.isFinite(clearAtMs) ||
          clearAtMs >= candAtMs)
      ) {
        return true;
      }
      if (
        Number.isFinite(candAtMs) &&
        Number.isFinite(clearAtMs) &&
        clearAtMs >= candAtMs
      ) {
        return true;
      }
      for (let j = i - 1; j >= 0; j -= 1) {
        const prev = list[j];
        if (!prev || prev.dry || prev.offNext) continue;
        if (prev.kind !== 'red' || prev.step !== step) continue;
        const prevTip = filled(prev.tip) ? prev.tip.trim() : null;
        const prevCulprit = filled(prev.culprit) ? prev.culprit.trim() : null;
        if (
          (candTip && prevTip === candTip) ||
          (candCulprit && prevCulprit === candCulprit)
        ) {
          return true;
        }
      }
      return false;
    }
    if (event.kind === 'red' && event.step === step) {
      const evTip = filled(event.tip) ? event.tip.trim() : null;
      const evPriv = filled(event.privateTip) ? event.privateTip.trim() : null;
      if (
        (!candTip || evTip === candTip) &&
        (!candPriv || !evPriv || evPriv === candPriv)
      ) {
        return false;
      }
    }
  }
  return false;
};

const enrichRedStepFromHistory = (events, rawEntry) => {
  const entry = normalizeRedStepEntry(rawEntry);
  const list = Array.isArray(events) ? events : [];
  let originTip = entry.originTip ?? entry.tip;
  let originPrivateTip = entry.originPrivateTip ?? entry.privateTip;
  let { culprit } = entry;
  let { subject } = entry;
  let { author } = entry;
  let { session } = entry;
  let { range } = entry;
  let redSince = earliestIso(entry.redSince, entry.at);
  const entryRedSinceMs = Date.parse(entry.redSince ?? '');

  // Fresh non-continuing reds start their own streak on their current tip;
  // only walk history when continuing a known/updated streak.
  if (entry.known || entry.attributionUpdate) {
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const event = list[i];
      if (!event || event.dry || event.offNext) continue;
      if (
        (event.kind === 'passed' && event.step === entry.step) ||
        (event.kind === 'green' && !isNonRoutineStep(entry.step))
      ) {
        break;
      }
      if (event.kind !== 'red' || event.step !== entry.step) continue;
      const evRedSinceMs = Date.parse(event.redSince ?? event.at ?? '');
      if (
        Number.isFinite(entryRedSinceMs) &&
        Number.isFinite(evRedSinceMs) &&
        entryRedSinceMs - evRedSinceMs > 60_000
      ) {
        break;
      }
      if (filled(event.tip)) originTip = event.tip.trim();
      if (filled(event.privateTip)) originPrivateTip = event.privateTip.trim();
      if (!culprit && filled(event.culprit)) culprit = event.culprit.trim();
      if (!subject && filled(event.subject)) subject = event.subject.trim();
      if (!author && filled(event.author)) author = event.author.trim();
      if (!session && filled(event.session)) session = event.session.trim();
      if (!range && filled(event.range)) range = event.range.trim();
      redSince = earliestIso(redSince, event.redSince, event.at);
      if (!event.known && !event.attributionUpdate) break;
    }
  }

  return {
    ...entry,
    author,
    culprit,
    originPrivateTip,
    originTip,
    range,
    redSince,
    session,
    subject,
  };
};

const collectActiveConfirmedRoutineCulprits = (events, entries) => {
  const culprits = new Set();
  for (const entry of entries) {
    if (!isNonRoutineStep(entry.step) && filled(entry.culprit)) {
      culprits.add(shortSha(entry.culprit));
    }
  }
  const clearedSteps = new Set();
  const list = Array.isArray(events) ? events : [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const event = list[i];
    if (!event || event.dry || event.offNext) continue;
    if (event.kind === 'green') break;
    if (event.kind === 'passed' && filled(event.step)) {
      clearedSteps.add(event.step.trim());
      continue;
    }
    if (
      event.kind === 'red' &&
      filled(event.step) &&
      !isNonRoutineStep(event.step) &&
      !clearedSteps.has(event.step.trim()) &&
      filled(event.culprit)
    ) {
      culprits.add(shortSha(event.culprit));
    }
  }
  return culprits;
};

export const resolveRedEpisodeKey = (
  entry,
  confirmedRoutineCulprits = new Set()
) => {
  const culpritShort = shortSha(entry.culprit);
  if (culpritShort) {
    return {
      episodeId: culpritShort,
      episodeKind: 'culprit',
      fingerprint: `red-episode:${culpritShort}`,
    };
  }
  const tipShort = shortSha(entry.originTip ?? entry.tip) || 'unknown';
  const privShort = shortSha(entry.originPrivateTip ?? entry.privateTip);
  const tipToken = privShort ? `${tipShort}+${privShort}` : tipShort;

  if (isNonRoutineStep(entry.step)) {
    return {
      episodeId: `${entry.step}:${tipToken}`,
      episodeKind: 'step-tip',
      fingerprint: `red-episode:${sanitizeToken(entry.step)}:${tipToken}`,
    };
  }
  if (tipShort !== 'unknown' && confirmedRoutineCulprits.has(tipShort)) {
    return {
      episodeId: tipShort,
      episodeKind: 'culprit',
      fingerprint: `red-episode:${tipShort}`,
    };
  }
  return {
    episodeId: tipToken,
    episodeKind: 'tip',
    fingerprint: `red-episode:tip:${tipToken}`,
  };
};

export const groupRedEpisodes = (
  rawEntries,
  existingEvents = [],
  { isAncestor = () => false } = {}
) => {
  const byStep = new Map();
  for (const item of Array.isArray(rawEntries) ? rawEntries : []) {
    const raw = item?.event ?? item;
    if (!raw || !filled(raw.step)) continue;
    const step = raw.step.trim();
    const prev = byStep.get(step);
    byStep.set(step, prev ? { ...prev, ...raw } : raw);
  }

  const activeEnriched = [];
  for (const raw of byStep.values()) {
    if (isRedStepStale(existingEvents, raw, { isAncestor })) continue;
    activeEnriched.push(enrichRedStepFromHistory(existingEvents, raw));
  }
  if (activeEnriched.length === 0) return [];

  const confirmedCulprits = collectActiveConfirmedRoutineCulprits(
    existingEvents,
    activeEnriched
  );

  const grouped = new Map();
  for (const entry of activeEnriched) {
    const key = resolveRedEpisodeKey(entry, confirmedCulprits);
    let bucket = grouped.get(key.fingerprint);
    if (!bucket) {
      bucket = {
        ...key,
        steps: [],
      };
      grouped.set(key.fingerprint, bucket);
    }
    bucket.steps.push(entry);
  }

  const episodes = [];
  for (const bucket of grouped.values()) {
    bucket.steps.sort((a, b) => a.step.localeCompare(b.step));
    const culpritEntry = bucket.steps.find((s) => filled(s.culprit)) ?? null;
    const primary = culpritEntry ?? bucket.steps[0];
    const latestTipEntry =
      [...bucket.steps]
        .filter((s) => filled(s.tip))
        .sort((a, b) => Date.parse(b.at ?? 0) - Date.parse(a.at ?? 0))[0] ??
      primary;
    const latestPrivEntry =
      [...bucket.steps]
        .filter((s) => filled(s.privateTip))
        .sort((a, b) => Date.parse(b.at ?? 0) - Date.parse(a.at ?? 0))[0] ??
      primary;
    const culprit =
      culpritEntry?.culprit ??
      (bucket.episodeKind === 'culprit' ? primary.originTip : null);
    const redSince = earliestIso(
      ...bucket.steps.map((s) => earliestIso(s.redSince, s.at))
    );
    const totalFailures = bucket.steps.reduce(
      (sum, s) => sum + s.failures.length,
      0
    );

    episodes.push({
      author: bucket.steps.find((s) => filled(s.author))?.author ?? null,
      culprit,
      episodeId: bucket.episodeId,
      episodeKind: bucket.episodeKind,
      failures: bucket.steps.flatMap((s) =>
        s.failures.map((line) =>
          bucket.steps.length > 1 ? `[${s.step}] ${line}` : line
        )
      ),
      fingerprint: bucket.fingerprint,
      kind: 'red',
      log: primary.log,
      originPrivateTip: primary.originPrivateTip,
      originTip: primary.originTip,
      privateTip: latestPrivEntry?.privateTip ?? null,
      range: bucket.steps.find((s) => filled(s.range))?.range ?? null,
      redSince,
      results: primary.results,
      session: bucket.steps.find((s) => filled(s.session))?.session ?? null,
      step: primary.step,
      steps: bucket.steps,
      subject: bucket.steps.find((s) => filled(s.subject))?.subject ?? null,
      tip: latestTipEntry?.tip ?? null,
      totalFailures,
    });
  }
  return episodes;
};
