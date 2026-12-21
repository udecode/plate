// Ephemeral ops worker plan construction, red episode grouping, thread dedupe matching, and cooldown checks.
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';

import { filled } from './local-ci-settle-core.mjs';

export const FLAKE_WORKER_COOLDOWN_MS = 6 * 3_600_000;
export const FRICTION_WORKER_COOLDOWN_MS = 6 * 3_600_000;
export const RED_WORKER_AWAIT_RERUN_TIMEOUT_MS = 60 * 60_000;
export const PENDING_RED_GRACE_MS = 10 * 60_000;
export const MAX_RED_WORKER_ATTEMPTS = 2;
export const MAX_EPHEMERAL_RED_WORKERS_PER_RUN = 2;
export const MAX_EPHEMERAL_FLAKE_WORKERS_PER_RUN = 1;
export const EPHEMERAL_LOAD_BUSY_RATIO = 1;
export const EPHEMERAL_LOAD_OVERLOADED_RATIO = 1.75;

export const resolveEphemeralWorkerCaps = ({
  cpuCount = 1,
  loadAvg1m = 0,
  maxFlakePerRun = MAX_EPHEMERAL_FLAKE_WORKERS_PER_RUN,
  maxRedPerRun = MAX_EPHEMERAL_RED_WORKERS_PER_RUN,
} = {}) => {
  const baseRed = Math.max(0, maxRedPerRun);
  const baseFlake = Math.max(0, maxFlakePerRun);
  const cores = Math.max(1, Number.isFinite(cpuCount) ? cpuCount : 1);
  const load = Number.isFinite(loadAvg1m) && loadAvg1m > 0 ? loadAvg1m : 0;
  const ratio = load / cores;
  if (ratio >= EPHEMERAL_LOAD_OVERLOADED_RATIO) {
    return { flakeCap: 0, load, ratio, redCap: 0, throttled: 'overloaded' };
  }
  if (ratio >= EPHEMERAL_LOAD_BUSY_RATIO) {
    return {
      flakeCap: 0,
      load,
      ratio,
      redCap: Math.min(baseRed, 1),
      throttled: 'busy',
    };
  }
  return {
    flakeCap: baseFlake,
    load,
    ratio,
    redCap: baseRed,
    throttled: null,
  };
};

const EPHEMERAL_ACTIVE_STATUSES = new Set([
  'preparing',
  'queued',
  'running',
  'starting',
  'waiting',
]);
const EPHEMERAL_TERMINAL_STATUSES = new Set([
  'cancelled',
  'completed',
  'failed',
  'idle',
  'interrupted',
  'rolled_back',
]);
const STATUS_EMOJI_PREFIX_RE = /^(?:(?:⚪|🔴|🟠|🔥|⏳|📌)\uFE0F?\s*)+/u;
const EPHEMERAL_SELF_SETTLE_FOOTER = (title) =>
  `When finished (after landing any fix via \`node .agents/pstack/land.mjs --check 'pnpm check --affected'\` or verifying no code edit is needed), call \`t3_thread_organize({ action: 'settle' })\` on yourself so this ephemeral worker closes cleanly. Send no team messages. Only if a genuine irreversible owner decision is required, rename yourself to \`🟠 ${title}\` via \`t3_thread_update\` and leave yourself unsettled.`;

const sanitizeToken = (value, maxLen = 40) =>
  String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, maxLen) || 'item';

const sanitizeBranchPart = (value, maxLen = 28) =>
  String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/gu, '-')
    .replace(/-+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, maxLen) || 'ops';

const shortHash = (input, len = 6) =>
  createHash('sha256').update(String(input)).digest('hex').slice(0, len);

const shortSha = (value) => (filled(value) ? value.trim().slice(0, 10) : '');

const isNonRoutineStep = (step) =>
  typeof step === 'string' &&
  (step.startsWith('deploy-') ||
    step.startsWith('sync-template-') ||
    step === 'cross-editor-perf-gate');

const isCheckCliStep = (step) =>
  typeof step === 'string' &&
  Boolean(step) &&
  !step.startsWith('deploy-') &&
  !step.startsWith('sync-template-');

const formatFailureLines = (failures, maxLines = 25) => {
  const list = (Array.isArray(failures) ? failures : [])
    .map((item) => String(item ?? '').trim())
    .filter(Boolean);
  if (list.length === 0) return 'none captured';
  const shown = list.slice(0, maxLines);
  const suffix =
    list.length > shown.length
      ? `\n- ... (+${list.length - shown.length} more)`
      : '';
  return `${shown.map((line) => `- ${line}`).join('\n')}${suffix}`;
};

const earliestIso = (...values) => {
  let best = null;
  let bestMs = Number.POSITIVE_INFINITY;
  for (const value of values) {
    if (!filled(value)) continue;
    const trimmed = value.trim();
    const ms = Date.parse(trimmed);
    if (Number.isFinite(ms) && ms < bestMs) {
      best = trimmed;
      bestMs = ms;
    } else if (!best) {
      best = trimmed;
    }
  }
  return best;
};

const normalizeRedStepEntry = (raw) => {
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

const resolveRedEpisodeKey = (entry, confirmedRoutineCulprits = new Set()) => {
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

const formatEpisodeStepSection = (stepEntry) => {
  const lines = [`#### \`${stepEntry.step}\``];
  if (stepEntry.tip || stepEntry.privateTip) {
    lines.push(
      `- Tip: ${stepEntry.tip ? `\`${stepEntry.tip}\`` : 'unknown'}${stepEntry.privateTip ? ` (private: \`${stepEntry.privateTip}\`)` : ''}`
    );
  }
  if (stepEntry.log) lines.push(`- Log: \`${stepEntry.log}\``);
  if (stepEntry.results) {
    lines.push(`- Playwright results: \`${stepEntry.results}\``);
  }
  lines.push(`- Failures (${stepEntry.failures.length}):`);
  lines.push(formatFailureLines(stepEntry.failures, 15));
  return lines.join('\n');
};

export const buildRedEpisodeFollowUpMessage = (
  plan,
  addedSteps,
  existingSteps = []
) => {
  const stepNames = addedSteps.map((s) => s.step);
  const allStepNames = [
    ...new Set([...existingSteps, ...plan.stepNames, ...stepNames]),
  ].toSorted((a, b) => a.localeCompare(b));
  const checkSteps = allStepNames.filter(isCheckCliStep);
  const unionCmd =
    checkSteps.length > 0
      ? `pnpm check ${checkSteps.join(' ')}`
      : 'pnpm check --affected';

  return [
    `Additional Local CI step(s) failed in this same episode (\`${plan.fingerprint}\`): ${stepNames.map((s) => `\`${s}\``).join(', ')}.`,
    '',
    '### Newly Attached Failing Steps',
    ...addedSteps.map(formatEpisodeStepSection),
    '',
    '### Updated Verification Requirement',
    `- Include all red steps in this episode (${allStepNames.map((s) => `\`${s}\``).join(', ')}) in your diagnosis and verification.`,
    `- **Union-gated revert:** if you revert instead of forward-fixing, you MUST verify \`${unionCmd}\` PLUS \`pnpm check --affected\` (and \`typecheck\`) before landing. Never land a revert that only verifies one step.`,
  ].join('\n');
};

export const buildEphemeralOpsWorkerPlan = (
  spec,
  { cwd = process.cwd(), now = Date.now() } = {}
) => {
  const kind = String(spec?.kind ?? '').trim();
  const mainRoot = resolve(cwd);

  if (kind === 'red') {
    const rawSteps =
      Array.isArray(spec?.steps) && spec.steps.length > 0
        ? spec.steps.map(normalizeRedStepEntry)
        : [normalizeRedStepEntry(spec)];
    const uniqueSteps = [
      ...new Map(rawSteps.map((entry) => [entry.step, entry])).values(),
    ].toSorted((a, b) => a.step.localeCompare(b.step));

    const primaryStep =
      (filled(spec?.step) &&
        uniqueSteps.find((s) => s.step === spec.step.trim())) ||
      uniqueSteps[0];
    const stepNames = uniqueSteps.map((s) => s.step);
    const culprit = filled(spec?.culprit)
      ? spec.culprit.trim()
      : (uniqueSteps.find((s) => filled(s.culprit))?.culprit ?? null);
    const tip = filled(spec?.tip)
      ? spec.tip.trim()
      : (uniqueSteps.find((s) => filled(s.tip))?.tip ?? null);
    const privateTip = filled(spec?.privateTip)
      ? spec.privateTip.trim()
      : (uniqueSteps.find((s) => filled(s.privateTip))?.privateTip ?? null);
    const redSince = earliestIso(
      spec?.redSince,
      ...uniqueSteps.map((s) => earliestIso(s.redSince, s.at))
    );
    const attempt =
      Number.isInteger(spec?.attempt) && spec.attempt > 0 ? spec.attempt : 0;

    const resolvedKey =
      filled(spec?.fingerprint) &&
      filled(spec?.episodeId) &&
      filled(spec?.episodeKind)
        ? {
            episodeId: spec.episodeId.trim(),
            episodeKind: spec.episodeKind.trim(),
            fingerprint: spec.fingerprint.trim(),
          }
        : resolveRedEpisodeKey({
            culprit,
            originPrivateTip: spec?.originPrivateTip ?? privateTip,
            originTip: spec?.originTip ?? tip,
            privateTip,
            step: primaryStep.step,
            tip,
          });

    const { episodeId, episodeKind, fingerprint } = resolvedKey;
    const titleTag =
      episodeKind === 'step-tip'
        ? episodeId.slice(primaryStep.step.length + 1)
        : episodeId;
    const stepSummary =
      stepNames.length > 1
        ? `${primaryStep.step} +${stepNames.length - 1}`
        : primaryStep.step;
    const title = `CI fix: ${stepSummary} (${titleTag})`;
    const branchSeed = attempt > 0 ? `${fingerprint}:r${attempt}` : fingerprint;
    const branchPart =
      episodeKind === 'culprit'
        ? shortSha(culprit) || primaryStep.step
        : primaryStep.step;
    const branch = `ci/fix-${sanitizeBranchPart(branchPart)}-${shortHash(branchSeed, 6)}`;
    const clientRequestId = `ephemeral-ops:${fingerprint
      .split(':')
      .map((part) => sanitizeToken(part))
      .join(':')}${attempt > 0 ? `:r${attempt}` : ''}`;

    const checkSteps = stepNames.filter(isCheckCliStep);
    const unionCheckCmd =
      checkSteps.length > 0
        ? `pnpm check ${checkSteps.join(' ')}`
        : 'pnpm check --affected';
    const stepListInline = stepNames.map((s) => `\`${s}\``).join(', ');
    const subject = filled(spec?.subject)
      ? spec.subject.trim()
      : (uniqueSteps.find((s) => filled(s.subject))?.subject ?? null);
    const range = filled(spec?.range)
      ? spec.range.trim()
      : (uniqueSteps.find((s) => filled(s.range))?.range ?? null);
    const author = filled(spec?.author)
      ? spec.author.trim()
      : (uniqueSteps.find((s) => filled(s.author))?.author ?? null);
    const session = filled(spec?.session)
      ? spec.session.trim()
      : (uniqueSteps.find((s) => filled(s.session))?.session ?? null);

    const retryNote =
      attempt >= MAX_RED_WORKER_ATTEMPTS - 1
        ? `Note: this is automatic recovery attempt ${attempt + 1}/${MAX_RED_WORKER_ATTEMPTS}; a prior fixer exited without clearing this red episode. If genuinely blocked on an owner decision or external outage you cannot fix, rename yourself to \`🟠 ${title}\` via \`t3_thread_update\` and leave yourself unsettled instead of settling.`
        : attempt > 0
          ? `Note: this is automatic recovery attempt ${attempt + 1}/${MAX_RED_WORKER_ATTEMPTS}; a prior fixer exited without clearing this red episode. Diagnose why ${stepListInline} still fail on \`origin/next\` and land a verified fix.`
          : null;

    const prompt = [
      `Local CI failed on \`origin/next\` (${stepNames.length === 1 ? `step ${stepListInline}` : `${stepNames.length} red steps: ${stepListInline}`}). Work in this worktree (main repo: \`${mainRoot}\`); read \`AGENTS.md\` and \`.agents/skills/operator/references/briefs.md\`.`,
      ...(retryNote ? ['', retryNote] : []),
      '',
      '### Episode Context',
      `- Episode: \`${fingerprint}\``,
      `- Culprit: ${culprit ? `\`${culprit}\`` : 'unbisected'}${subject ? ` (${subject})` : ''}`,
      `- Range: ${range ? `\`${range}\`` : tip ? `\`${tip}\`` : 'unknown'}`,
      `- Tip: ${tip ? `\`${tip}\`` : 'unknown'}${privateTip ? ` (private: \`${privateTip}\`)` : ''}`,
      ...(redSince ? [`- Red since: \`${redSince}\``] : []),
      ...(author ? [`- Author: ${author}`] : []),
      ...(session ? [`- Originating session: \`${session}\``] : []),
      `- Red steps (${stepNames.length}): ${stepListInline}`,
      '',
      '### Failing Steps',
      ...uniqueSteps.map(formatEpisodeStepSection),
      '',
      '### Instructions',
      `1. Check \`${mainRoot}/.git/plate-local-ci/events.jsonl\` first: if all red steps in this episode (${stepListInline}) already passed on a newer tip, stop and settle immediately.`,
      `2. Inspect every failing step's log and run \`${unionCheckCmd}\` (if already green on \`origin/next\`, stop and settle).`,
      '3. Follow the green-convergence loop (never cut sync tests, park, retry, or raise limits):',
      `   - **Union-gated revert** (when reverting ${culprit ? `\`${culprit}\`` : 'a culprit commit'} instead of forward-fixing, e.g. big red >=3 failures with bisected culprit): try clean code-only \`git revert ${culprit ?? '<culprit>'}\` (+ \`Lands-With:\`, skipping \`docs/plans/\` and \`.decisions.tsv\`). Before landing any revert, you MUST verify the union of ALL red steps for this episode (\`${unionCheckCmd}\`) PLUS \`pnpm check --affected\` (and \`typecheck\`) on the reverted tree — never land a blind revert that only verified one step and breaks other steps. If reverting fails any step in the union or affected checks, abort the revert and forward-fix the root cause instead.`,
      `   - **Forward fix** (small red, unknown culprit, or tangled/failing revert): diagnose root cause across all failing steps via \`.agents/playbooks/bug-fix.md\`, add/verify regression coverage, verify \`${unionCheckCmd}\` plus \`pnpm check --affected\`, and land via \`node .agents/pstack/land.mjs --check 'pnpm check --affected'\`.`,
      '   - For `deploy-beta` / `deploy-<template>`: inspect the deploy log (and `$passwords` before alerting on auth/secrets), fix, land, and redeploy if needed.',
      `4. ${EPHEMERAL_SELF_SETTLE_FOOTER(title)}`,
    ].join('\n');

    return {
      attempt,
      branch,
      clientRequestId,
      cooldownMs: 0,
      culprit,
      episodeId,
      episodeKind,
      fingerprint,
      kind,
      privateTip,
      prompt,
      redSince,
      step: primaryStep.step,
      stepNames,
      steps: uniqueSteps,
      tip,
      title,
    };
  }

  if (kind === 'flake') {
    const step = String(spec?.step ?? '').trim();
    if (!step) throw new Error('flake ephemeral worker requires step');
    const failures = (Array.isArray(spec?.failures) ? spec.failures : [])
      .map((item) => String(item ?? '').trim())
      .filter(Boolean)
      .toSorted();
    const sigHash = shortHash(`${step}\n${failures.join('\n')}`, 8);
    const windowBucket = Math.floor(now / FLAKE_WORKER_COOLDOWN_MS);
    const fingerprint = `flake:${step}:${sigHash}`;
    const title = `CI flake: ${step}`;
    const branch = `ci/flake-${sanitizeBranchPart(step)}-${shortHash(`${fingerprint}:${windowBucket}`, 6)}`;
    const clientRequestId = `ephemeral-ops:flake:${sanitizeToken(step)}:${sigHash}:${windowBucket}`;
    const prompt = [
      `Local CI step \`${step}\` flaked on \`origin/next\` (failed in the main run, passed in isolated rerun). Work in this worktree (main repo: \`${mainRoot}\`); read \`AGENTS.md\`.`,
      '',
      '### Flake Context',
      `- Step: \`${step}\``,
      `- Tip: ${spec?.tip ? `\`${spec.tip}\`` : 'unknown'}`,
      ...(spec?.load !== undefined
        ? [`- Host load: ${spec.load}${spec?.loaded ? ' (loaded)' : ''}`]
        : []),
      ...(spec?.log ? [`- Log: \`${spec.log}\``] : []),
      ...(spec?.results ? [`- Playwright results: \`${spec.results}\``] : []),
      `- Failure signature (${failures.length}):`,
      formatFailureLines(failures),
      '',
      '### Instructions',
      '1. Inspect the log and failure signature; locate the root timing, load, shared-state, or ordering nondeterminism.',
      '2. Fix the root cause cleanly (never skip tests, weaken assertions, add blind sleeps/retries, or inflate timeouts).',
      "3. Prove stability with 5 consecutive warm retry-free runs of the affected test/step, then land via `node .agents/pstack/land.mjs --check 'pnpm check --affected'`.",
      `4. ${EPHEMERAL_SELF_SETTLE_FOOTER(title)}`,
    ].join('\n');
    return {
      branch,
      clientRequestId,
      cooldownMs: FLAKE_WORKER_COOLDOWN_MS,
      fingerprint,
      kind,
      prompt,
      step,
      title,
    };
  }

  if (kind === 'beta-release') {
    const green = filled(spec?.green)
      ? spec.green.trim()
      : filled(spec?.tip)
        ? spec.tip.trim()
        : null;
    const mode = spec?.mode === 'auto' ? 'auto' : 'manual';
    const keyPart = green
      ? green.slice(0, 10)
      : new Date(now).toISOString().slice(0, 13);
    const fingerprint = `beta-release:${keyPart}`;
    const title = 'Beta release (next)';
    const branch = `ci/beta-release-${shortHash(fingerprint, 6)}`;
    const clientRequestId = `ephemeral-ops:beta-release:${sanitizeToken(keyPart)}`;
    const prompt = [
      `Publish the next beta release from \`origin/next\`. Work from \`${mainRoot}\` (or this worktree); read \`AGENTS.md\` and \`.agents/skills/release-lanes/SKILL.md\`.`,
      '',
      '### Release Context',
      `- Mode: \`${mode}\``,
      `- Green tip: ${green ? `\`${green}\`` : 'resolve via `beta-release.mjs due`'}`,
      ...(spec?.reason ? [`- Trigger: ${spec.reason}`] : []),
      ...(spec?.why ? [`- Details: ${spec.why}`] : []),
      '',
      '### Instructions',
      '1. Run `node tooling/scripts/beta-release.mjs due` to inspect green tip, unreleased changesets, open `[Release] Version packages` PR, and any stuck tag state.',
      `2. Run \`node tooling/scripts/beta-release.mjs trigger --${mode}\` (or reconcile/merge the green-pinned \`[Release] Version packages\` PR per \`.agents/skills/release-lanes/SKILL.md\`).`,
      '3. Verify the published npm `beta` dist-tag, git tags, and GitHub pre-release state match cleanly.',
      `4. ${EPHEMERAL_SELF_SETTLE_FOOTER(title)}`,
    ].join('\n');
    return {
      branch,
      clientRequestId,
      cooldownMs: 0,
      fingerprint,
      kind,
      prompt,
      step: null,
      title,
    };
  }

  if (kind === 'friction') {
    const category = String(spec?.category ?? 'tooling').trim() || 'tooling';
    const id = filled(spec?.id) ? spec.id.trim() : null;
    const sig = filled(spec?.sig) ? spec.sig.trim() : null;
    const detail = filled(spec?.detail) ? spec.detail.trim() : '';
    const lines = (Array.isArray(spec?.lines) ? spec.lines : [])
      .map((line) => String(line ?? '').trim())
      .filter(Boolean);
    const waiters = (Array.isArray(spec?.waiters) ? spec.waiters : [])
      .map((item) => String(item ?? '').trim())
      .filter(Boolean);
    const fingerprintSeed =
      sig || id || `${category}:${detail || lines.join('\n')}`;
    const sigHash = shortHash(fingerprintSeed, 10);
    const token = id || sigHash;
    const fingerprint = `friction:${token}`;
    const windowBucket = Math.floor(now / FRICTION_WORKER_COOLDOWN_MS);
    const title = `Friction fix: ${category}${id ? ` (${id})` : ''}`;
    const branch = `ci/friction-${sanitizeBranchPart(category)}-${shortHash(`${fingerprint}:${windowBucket}`, 6)}`;
    const clientRequestId = `ephemeral-ops:friction:${sanitizeToken(token)}`;
    const isZbotReport = lines.length > 0 && !sig;
    const prompt = [
      `Resolve reported agent/tooling friction. Work in this worktree (main repo: \`${mainRoot}\`); read \`AGENTS.md\` and \`.agents/skills/operator/SKILL.md\`.`,
      '',
      '### Friction Context',
      `- Category: \`${category}\``,
      ...(id ? [`- Item ID: \`${id}\``] : []),
      ...(sig ? [`- Signature: \`${sig}\``] : []),
      ...(spec?.from ? [`- Source: ${spec.from}`] : []),
      ...(detail ? [`- Detail: ${detail}`] : []),
      ...(lines.length > 0
        ? [`- Reported lines (${lines.length}):`, formatFailureLines(lines)]
        : []),
      ...(waiters.length > 0
        ? [`- Blocking waiter threads: ${waiters.join(', ')}`]
        : []),
      '',
      '### Instructions',
      ...(isZbotReport
        ? [
            `1. Inspect \`node ${mainRoot}/tooling/scripts/local-ci.mjs friction list\` and classify each unjudged line of \`${id ?? 'this report'}\` via \`friction judged\`.`,
            '2. Fix any opened item cleanly with a test, land via `land.mjs`, and close with `friction done --item <line-id> --commit <sha>` (or `--issue` / `--reason` if external).',
          ]
        : [
            `1. If this is an external T3 bug outside \`plate\`/\`ustack\`, do not edit repo code; close via \`node ${mainRoot}/tooling/scripts/local-ci.mjs friction done --item ${id ?? '<id>'} --reason "external-t3: <summary>"\`.`,
            `2. Otherwise fix the root cause with a test, land via \`node .agents/pstack/land.mjs --check 'pnpm check --affected'\`, and close via \`node ${mainRoot}/tooling/scripts/local-ci.mjs friction done --item ${id ?? '<id>'} --commit <sha>\`.`,
          ]),
      ...(waiters.length > 0
        ? [
            `3. Notify blocking waiter thread(s) (${waiters.join(', ')}) via \`t3_thread_send\` once closed.`,
          ]
        : []),
      `${waiters.length > 0 ? 4 : 3}. ${EPHEMERAL_SELF_SETTLE_FOOTER(title)}`,
    ].join('\n');
    return {
      branch,
      clientRequestId,
      cooldownMs: FRICTION_WORKER_COOLDOWN_MS,
      fingerprint,
      id,
      kind,
      prompt,
      step: null,
      title,
    };
  }

  throw new Error(`Unsupported ephemeral ops worker kind: "${kind}"`);
};

const stripStatusEmojiPrefix = (title) =>
  String(title ?? '')
    .trimStart()
    .replace(STATUS_EMOJI_PREFIX_RE, '')
    .trim();

const matchesPrefixToken = (cleanedTitle, prefix) => {
  const lowerTitle = cleanedTitle.toLowerCase();
  const lowerPrefix = prefix.toLowerCase();
  if (lowerTitle === lowerPrefix) return true;
  if (!lowerTitle.startsWith(lowerPrefix)) return false;
  const nextChar = lowerTitle[lowerPrefix.length];
  return nextChar === ' ' || nextChar === '(' || nextChar === ':';
};

const extractTitleParenTag = (cleanedTitle) => {
  const match = /\(([^()]+)\)\s*$/u.exec(cleanedTitle);
  return match ? match[1].trim().toLowerCase() : '';
};

const extractTitleStepName = (cleanedTitle) => {
  const match = /^ci fix:\s+([^\s(+]+)/iu.exec(cleanedTitle);
  return match ? match[1].trim() : '';
};

export const isOrangeEscalatedThread = (thread) =>
  String(thread?.title ?? '')
    .trimStart()
    .startsWith('🟠');

const hasLiveSelfExecution = (thread) => {
  if (!thread || typeof thread !== 'object') return false;
  const status = String(thread.status ?? '')
    .trim()
    .toLowerCase();
  if (
    EPHEMERAL_ACTIVE_STATUSES.has(status) ||
    filled(thread.activeRunId) ||
    thread.blockedOnThreadWait === true ||
    thread.hasPendingChildRuns === true ||
    (Array.isArray(thread.pendingChildRuns) &&
      thread.pendingChildRuns.length > 0) ||
    (Array.isArray(thread.pendingBackgroundTasks) &&
      thread.pendingBackgroundTasks.length > 0)
  ) {
    return true;
  }
  return status === '';
};

export const isLiveEphemeralThread = (thread, threads = []) => {
  if (!thread || typeof thread !== 'object') return false;
  if (thread.archived || thread.settled || thread.parentThreadId) return false;
  if (hasLiveSelfExecution(thread)) return true;
  const status = String(thread.status ?? '')
    .trim()
    .toLowerCase();
  if (
    EPHEMERAL_TERMINAL_STATUSES.has(status) &&
    Array.isArray(threads) &&
    filled(thread.threadId)
  ) {
    return threads.some(
      (child) =>
        child?.parentThreadId === thread.threadId && hasLiveSelfExecution(child)
    );
  }
  return false;
};

export const countLiveRedFixerThreads = (threads = []) => {
  const list = Array.isArray(threads) ? threads : [];
  let count = 0;
  for (const thread of list) {
    if (!isLiveEphemeralThread(thread, list)) continue;
    const cleaned = stripStatusEmojiPrefix(thread.title);
    if (matchesPrefixToken(cleaned, 'CI fix:')) count += 1;
  }
  return count;
};

export const countLiveFlakeFixerThreads = (threads = []) => {
  const list = Array.isArray(threads) ? threads : [];
  let count = 0;
  for (const thread of list) {
    if (!isLiveEphemeralThread(thread, list)) continue;
    const cleaned = stripStatusEmojiPrefix(thread.title);
    if (matchesPrefixToken(cleaned, 'CI flake:')) count += 1;
  }
  return count;
};

const threadMatchesRedPlan = (cleaned, plan) => {
  if (!cleaned) return false;
  if (cleaned.toLowerCase() === plan.title.toLowerCase()) return true;
  if (!matchesPrefixToken(cleaned, 'CI fix:')) return false;
  const threadStep = extractTitleStepName(cleaned);
  if (plan.episodeKind === 'step-tip') {
    return Boolean(
      plan.step && matchesPrefixToken(cleaned, `CI fix: ${plan.step}`)
    );
  }
  if (threadStep && isNonRoutineStep(threadStep)) return false;
  const threadTag = extractTitleParenTag(cleaned);
  const planTag = String(plan.episodeId ?? '').toLowerCase();
  if (!threadTag || !planTag) return false;
  return (
    threadTag === planTag ||
    (plan.episodeKind === 'culprit' && threadTag.startsWith(`${planTag}+`)) ||
    (plan.episodeKind === 'tip' && planTag.startsWith(`${threadTag}+`))
  );
};

export const findMatchingActiveEphemeralThread = (threads, plan) => {
  const list = Array.isArray(threads) ? threads : [];
  for (const thread of list) {
    if (!thread || typeof thread !== 'object') continue;
    if (thread.archived || thread.settled || thread.parentThreadId) continue;
    if (
      !isLiveEphemeralThread(thread, list) &&
      !isOrangeEscalatedThread(thread)
    ) {
      continue;
    }
    const cleaned = stripStatusEmojiPrefix(thread.title);
    if (!cleaned) continue;
    if (plan.kind === 'red') {
      if (threadMatchesRedPlan(cleaned, plan)) return thread;
    } else if (cleaned.toLowerCase() === plan.title.toLowerCase()) {
      return thread;
    } else if (plan.kind === 'flake' && plan.step) {
      if (matchesPrefixToken(cleaned, `CI flake: ${plan.step}`)) return thread;
    } else if (plan.kind === 'beta-release') {
      if (matchesPrefixToken(cleaned, 'Beta release (next)')) return thread;
    } else if (
      plan.kind === 'friction' &&
      plan.id &&
      cleaned.toLowerCase().includes(`(${plan.id.toLowerCase()})`)
    ) {
      return thread;
    }
  }
  return null;
};

export const hasDeadUnsettledRedThread = (threads, plan) => {
  if (!plan || plan.kind !== 'red') return false;
  const list = Array.isArray(threads) ? threads : [];
  for (const thread of list) {
    if (!thread || typeof thread !== 'object') continue;
    if (thread.archived || thread.settled || thread.parentThreadId) continue;
    if (
      isLiveEphemeralThread(thread, list) ||
      isOrangeEscalatedThread(thread)
    ) {
      continue;
    }
    const cleaned = stripStatusEmojiPrefix(thread.title);
    if (threadMatchesRedPlan(cleaned, plan)) return true;
  }
  return false;
};

export const collectDeliveredStepsForThread = (events, thread, plan) => {
  const delivered = new Set();
  const threadStep = extractTitleStepName(
    stripStatusEmojiPrefix(thread?.title)
  );
  if (threadStep) delivered.add(threadStep);
  const threadId = filled(thread?.threadId) ? thread.threadId.trim() : null;
  const list = Array.isArray(events) ? events : [];
  const planSteps = new Set(
    Array.isArray(plan?.stepNames)
      ? plan.stepNames
      : filled(plan?.step)
        ? [plan.step.trim()]
        : []
  );
  const uncleared = new Set(planSteps);

  for (let i = list.length - 1; i >= 0; i -= 1) {
    const event = list[i];
    if (!event || event.dry || event.offNext) continue;
    if (event.kind === 'passed' && filled(event.step)) {
      uncleared.delete(event.step.trim());
      if (uncleared.size === 0 && !threadId) break;
      continue;
    }
    if (event.kind === 'green') {
      for (const step of [...uncleared]) {
        if (!isNonRoutineStep(step)) uncleared.delete(step);
      }
      if (uncleared.size === 0 && !threadId) break;
      continue;
    }
    if (event.kind !== 'ephemeral-worker' || event.workerKind !== 'red') {
      continue;
    }
    const matchesThread =
      (threadId && event.threadId === threadId) ||
      (!threadId && event.fingerprint === plan?.fingerprint);
    if (!matchesThread) continue;
    if (filled(event.step)) delivered.add(event.step.trim());
    if (Array.isArray(event.steps)) {
      for (const step of event.steps) {
        if (filled(step)) delivered.add(step.trim());
      }
    }
  }
  return delivered;
};

const matchesEpisodeWorkerEvent = (event, plan) => {
  if (event.fingerprint === plan.fingerprint) return true;
  if (plan.episodeKind === 'culprit') {
    const culpritShort = shortSha(plan.culprit) || String(plan.episodeId ?? '');
    if (
      culpritShort &&
      filled(event.culprit) &&
      shortSha(event.culprit) === culpritShort
    ) {
      return true;
    }
    if (
      culpritShort &&
      typeof event.fingerprint === 'string' &&
      (event.fingerprint === `red-episode:tip:${culpritShort}` ||
        event.fingerprint.startsWith(`red-episode:tip:${culpritShort}+`))
    ) {
      return true;
    }
  }
  if (
    plan.episodeKind === 'step-tip' &&
    filled(plan.step) &&
    event.step === plan.step
  ) {
    return true;
  }
  return false;
};

export const evaluateRedWorkerRetryState = (
  events,
  plan,
  now = Date.now(),
  {
    currentPrivateTip = null,
    currentTip = null,
    deadUnsettledThread = false,
    isAncestor = () => false,
  } = {}
) => {
  if (!plan || plan.kind !== 'red') {
    return { allow: true, attempt: 0, episodeAttempts: 0, reason: null };
  }
  const list = Array.isArray(events) ? events : [];
  const planSteps =
    Array.isArray(plan.steps) && plan.steps.length > 0
      ? plan.steps
      : filled(plan.step)
        ? [
            {
              culprit: plan.culprit ?? null,
              privateTip: plan.privateTip ?? null,
              step: plan.step.trim(),
              tip: plan.tip ?? null,
            },
          ]
        : [];
  const activeSteps = planSteps.filter(
    (entry) => !isRedStepStale(list, entry, { isAncestor })
  );
  if (planSteps.length > 0 && activeSteps.length === 0) {
    return {
      allow: false,
      attempt: 0,
      episodeAttempts: 0,
      reason: 'already-passed',
    };
  }

  const activeStepNames = new Set(activeSteps.map((s) => s.step));
  const unclearedSteps = new Set(activeStepNames);
  let totalEpisodeSpawns = 0;
  const attemptsByStep = new Map([...activeStepNames].map((step) => [step, 0]));
  let lastSpawnMs = Number.NEGATIVE_INFINITY;
  let latestRedMs = Number.NEGATIVE_INFINITY;
  let latestRedTip = null;
  let latestRedPrivateTip = null;

  const attachedStepsByThread = new Map();
  for (const event of list) {
    if (
      event?.kind !== 'ephemeral-worker' ||
      event.workerKind !== 'red' ||
      event.attached !== true ||
      !filled(event.threadId)
    ) {
      continue;
    }
    const tid = event.threadId.trim();
    if (!attachedStepsByThread.has(tid)) {
      attachedStepsByThread.set(tid, new Set());
    }
    const set = attachedStepsByThread.get(tid);
    if (filled(event.step)) set.add(event.step.trim());
    if (Array.isArray(event.steps)) {
      for (const s of event.steps) if (filled(s)) set.add(s.trim());
    }
  }

  for (let i = list.length - 1; i >= 0; i -= 1) {
    const event = list[i];
    if (!event || event.dry || event.offNext) continue;
    if (event.kind === 'passed' && filled(event.step)) {
      unclearedSteps.delete(event.step.trim());
      if (unclearedSteps.size === 0) break;
      continue;
    }
    if (event.kind === 'green') {
      for (const step of [...unclearedSteps]) {
        if (!isNonRoutineStep(step)) unclearedSteps.delete(step);
      }
      if (unclearedSteps.size === 0) break;
      continue;
    }
    if (
      event.kind === 'red' &&
      filled(event.step) &&
      activeStepNames.has(event.step.trim())
    ) {
      const redAtMs = Date.parse(event.at ?? '');
      if (Number.isFinite(redAtMs) && redAtMs > latestRedMs) {
        latestRedMs = redAtMs;
      }
      if (latestRedTip === null && latestRedPrivateTip === null) {
        latestRedTip = filled(event.tip) ? event.tip.trim() : null;
        latestRedPrivateTip = filled(event.privateTip)
          ? event.privateTip.trim()
          : null;
      }
      continue;
    }
    if (
      event.kind !== 'ephemeral-worker' ||
      event.workerKind !== 'red' ||
      event.spawned !== true
    ) {
      continue;
    }
    if (!matchesEpisodeWorkerEvent(event, plan)) continue;
    totalEpisodeSpawns += 1;
    // Track delivered attempts per active step so an undelivered step in a
    // multi-step episode is never stranded at retry-cap while another step
    // already exhausted its attempts.
    if (activeStepNames.size > 0) {
      const covered = new Set();
      if (filled(event.step)) covered.add(event.step.trim());
      if (Array.isArray(event.steps)) {
        for (const s of event.steps) if (filled(s)) covered.add(s.trim());
      }
      if (filled(event.threadId)) {
        for (const s of attachedStepsByThread.get(event.threadId.trim()) ??
          []) {
          covered.add(s);
        }
      }
      const matchedSteps =
        covered.size > 0
          ? [...activeStepNames].filter((step) => covered.has(step))
          : [...activeStepNames];
      if (matchedSteps.length === 0) continue;
      for (const step of matchedSteps) {
        attemptsByStep.set(step, (attemptsByStep.get(step) ?? 0) + 1);
      }
    }
    const atMs = Date.parse(event.at ?? '');
    if (Number.isFinite(atMs) && atMs > lastSpawnMs) {
      lastSpawnMs = atMs;
    }
  }

  const episodeAttempts =
    activeStepNames.size > 0
      ? Math.min(...attemptsByStep.values())
      : totalEpisodeSpawns;

  if (episodeAttempts === 0) {
    return {
      allow: true,
      attempt: totalEpisodeSpawns,
      episodeAttempts: 0,
      reason: null,
    };
  }
  if (episodeAttempts >= MAX_RED_WORKER_ATTEMPTS) {
    return {
      allow: false,
      attempt: totalEpisodeSpawns,
      episodeAttempts,
      reason: 'retry-cap',
    };
  }
  const checkedTip = filled(plan.tip) ? plan.tip.trim() : latestRedTip;
  const checkedPrivateTip = filled(plan.privateTip)
    ? plan.privateTip.trim()
    : latestRedPrivateTip;
  const tipAdvanced =
    filled(currentTip) &&
    filled(checkedTip) &&
    currentTip.trim() !== checkedTip;
  const privateTipAdvanced =
    filled(currentPrivateTip) &&
    filled(checkedPrivateTip) &&
    currentPrivateTip.trim() !== checkedPrivateTip;
  const withinAwaitTimeout =
    Number.isFinite(lastSpawnMs) &&
    now - lastSpawnMs < RED_WORKER_AWAIT_RERUN_TIMEOUT_MS;
  if ((tipAdvanced || privateTipAdvanced) && withinAwaitTimeout) {
    return {
      allow: false,
      attempt: totalEpisodeSpawns,
      episodeAttempts,
      reason: 'awaiting-rerun',
    };
  }
  // A prior fixer that settled cleanly waits for Local CI to confirm the
  // episode is still red in a post-spawn run (or for the stall timeout).
  // A fixer that died unsettled (failed/interrupted/completed without settling)
  // recovers immediately within the episode attempt cap.
  const confirmedPostSpawnRed =
    Number.isFinite(latestRedMs) &&
    Number.isFinite(lastSpawnMs) &&
    latestRedMs > lastSpawnMs;
  if (!deadUnsettledThread && !confirmedPostSpawnRed && withinAwaitTimeout) {
    return {
      allow: false,
      attempt: totalEpisodeSpawns,
      episodeAttempts,
      reason: 'awaiting-rerun',
    };
  }
  return {
    allow: true,
    attempt: totalEpisodeSpawns,
    episodeAttempts,
    reason: 'recovery-retry',
  };
};

export const sortRedRecoveryEntries = (
  episodes,
  events,
  now = Date.now(),
  { isAncestor = () => false } = {}
) => {
  const scored = episodes.map((episode) => {
    const stepList = Array.isArray(episode.steps) ? episode.steps : [];
    const totalFailures =
      episode.totalFailures ??
      stepList.reduce((sum, s) => sum + (s.failures?.length ?? 0), 0);
    const big =
      Boolean(episode.culprit) && (totalFailures >= 3 || stepList.length >= 2);
    const retry = evaluateRedWorkerRetryState(events, episode, now, {
      isAncestor,
    });
    const redSinceMs = Date.parse(episode.redSince ?? episode.at ?? '');
    return {
      big,
      episode,
      neverSpawned: retry.episodeAttempts === 0,
      redSinceMs: Number.isFinite(redSinceMs)
        ? redSinceMs
        : Number.POSITIVE_INFINITY,
    };
  });
  scored.sort((a, b) => {
    if (a.big !== b.big) return a.big ? -1 : 1;
    if (a.neverSpawned !== b.neverSpawned) return a.neverSpawned ? -1 : 1;
    if (a.redSinceMs !== b.redSinceMs) return a.redSinceMs - b.redSinceMs;
    return String(a.episode.fingerprint ?? '').localeCompare(
      String(b.episode.fingerprint ?? '')
    );
  });
  return scored.map((item) => item.episode);
};

export const isEphemeralWorkerInCooldown = (events, plan, now) => {
  if (!plan.cooldownMs || plan.cooldownMs <= 0) return false;
  const list = Array.isArray(events) ? events : [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const event = list[i];
    if (
      event?.kind !== 'ephemeral-worker' ||
      event.workerKind !== plan.kind ||
      event.spawned !== true
    ) {
      continue;
    }
    const atMs = Date.parse(event.at ?? '');
    if (!Number.isFinite(atMs)) continue;
    if (now - atMs >= plan.cooldownMs) continue;
    if (event.fingerprint === plan.fingerprint) return true;
    if (plan.kind === 'flake' && plan.step && event.step === plan.step) {
      return true;
    }
  }
  return false;
};
