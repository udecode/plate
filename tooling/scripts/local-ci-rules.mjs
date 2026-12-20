// Change classification, perf/triage/reload cadence rules, red tracking, and
// culprit bisection for Local CI.
import { activeFormalSteps, steps as checkSteps } from './check/steps.mjs';
import { readLocalCiEvents, readLocalCiState } from './local-ci-store.mjs';

export const FULL_RUN_HOUR = 4;
export const PERF_STEP = 'cross-editor-perf-gate';
const PERF_RUN_HOUR = 3;
export const ATTRIBUTION_BUDGET_MS = 5 * 60_000;
export const MAX_ATTRIBUTED_STEPS = 3;

const MD_ONLY_DIRS = ['docs/plans/', 'docs/research/', 'docs/editor-behavior/'];
const NON_SKIP_MD_DIRS = [
  'content/docs/',
  '.agents/',
  '.claude/',
  '.changeset/',
  'api/',
  'apps/',
  'business/',
  'packages/',
  'tooling/',
  'docs/plite/',
];
const AFFECTED_ONLY_DIRS = [
  '.agents/',
  '.claude/skills/',
  'content/docs/',
  'docs/plite/',
];

const isMdOnlyFile = (file) =>
  MD_ONLY_DIRS.some((dir) => file.startsWith(dir)) ||
  file.endsWith('.decisions.tsv') ||
  (file.endsWith('.md') &&
    file !== 'AGENTS.md' &&
    !NON_SKIP_MD_DIRS.some((dir) => file.startsWith(dir)));

const isAffectedOnlyFile = (file) =>
  isMdOnlyFile(file) ||
  file === 'AGENTS.md' ||
  AFFECTED_ONLY_DIRS.some((dir) => file.startsWith(dir));

export const classifyLocalCiChanges = (files) => {
  if (files.every(isMdOnlyFile)) return 'md-only';
  if (files.every(isAffectedOnlyFile)) return 'affected';
  return 'deep';
};

// A step outside check.mjs (Worker deploys and post-beta template syncs).
const isDeployStep = (step) =>
  typeof step === 'string' &&
  (step.startsWith('deploy-') || step.startsWith('sync-template-'));

export const isPerfStep = (step) => step === PERF_STEP;

export const LIVE_CHECK_STEPS = new Set([
  ...checkSteps.map((step) => step.name),
  ...activeFormalSteps,
]);

const isTrackedActiveStep = (step, validSteps) =>
  !validSteps ||
  isDeployStep(step) ||
  isPerfStep(step) ||
  (typeof step === 'string' && step.startsWith('release')) ||
  validSteps.has(step);

export const shouldRunPerf = ({
  cadence = 'on-demand',
  force = false,
  hasRedPerf = false,
  isMain = true,
  now = new Date(),
  offNext = false,
  perfState = null,
  privateTip = null,
  tip,
}) => {
  if (!isMain && !offNext) return { reason: 'not-main', run: false };
  if (force) return { reason: 'forced', run: true };
  if (offNext) return { reason: 'off-next', run: true };
  const normalizedPrivate = privateTip ?? null;
  const completed =
    perfState?.status === 'passed' || perfState?.status === 'red';
  const sameCheckedPair =
    Boolean(tip) &&
    completed &&
    perfState.tip === tip &&
    (perfState.privateTip ?? null) === normalizedPrivate;
  if (sameCheckedPair) return { reason: 'already-checked', run: false };
  if (cadence === 'daily' && !hasRedPerf && completed) {
    const today = now.toISOString().slice(0, 10);
    if (perfState.day === today) {
      return { reason: 'already-ran-today', run: false };
    }
    const yesterday = new Date(now.getTime() - 86_400_000)
      .toISOString()
      .slice(0, 10);
    if (perfState.day === yesterday && now.getUTCHours() < PERF_RUN_HOUR) {
      return { reason: 'before-hour', run: false };
    }
  }
  return { reason: hasRedPerf ? 'red-recovery' : 'due', run: true };
};

const RUN_KINDS = new Set(['red', 'flake', 'passed', 'green', 'broken']);
export const isRunEvent = (event) => RUN_KINDS.has(event.kind);

export const startsBrokenStreak = (events) =>
  events.findLast(isRunEvent)?.kind !== 'broken';

const TRIAGE_DRIFT_COOLDOWN_MS = 12 * 3_600_000;

export const shouldEmitTriageEvent = (
  events,
  kind,
  tip,
  issues,
  now = Date.now(),
  repo = null
) => {
  if (!Array.isArray(issues) || issues.length === 0) return false;
  const last = events.findLast(
    (event) =>
      event.kind === kind &&
      event.sandboxOk !== false &&
      (repo == null || (event.repo ?? 'plate-private') === repo)
  );
  if (!last) return true;
  if (tip && last.tip === tip) return false;
  const prev = new Set(Array.isArray(last.issues) ? last.issues : []);
  if (issues.some((issue) => !prev.has(issue))) return true;
  const lastAt = Date.parse(last.at ?? '');
  return !Number.isFinite(lastAt) || now - lastAt >= TRIAGE_DRIFT_COOLDOWN_MS;
};

export const shouldEmitTriageDrift = (
  events,
  tip,
  issues,
  now = Date.now(),
  repo = null
) => shouldEmitTriageEvent(events, 'triage-drift', tip, issues, now, repo);

const OPERATOR_RELOAD_PATH =
  /^(?:\.agents\/(?:skills\/operator\/|rules\/operator(?:\.mdc|\/))|tooling\/scripts\/(?:local-ci|dispatch)[^/]*\.mjs$)/u;

export const operatorReloadFiles = (files = []) =>
  [
    ...new Set(
      (Array.isArray(files) ? files : []).filter(
        (file) =>
          typeof file === 'string' &&
          OPERATOR_RELOAD_PATH.test(file) &&
          !file.endsWith('.test.mjs')
      )
    ),
  ].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

// Pinned operator thread is retired; self-inflicted operator-reload wakes are disabled.
export const shouldEmitOperatorReload = () => false;

export const firstRedAfterRecordedPass = (runs, step, passedTip) => {
  const lastPassedEvent = runs.findLastIndex(
    (event) => event.step === step && event.kind === 'passed'
  );
  const passedTipRun = passedTip
    ? runs.findLastIndex((event) => event.tip === passedTip)
    : -1;
  const startAfter = Math.max(lastPassedEvent, passedTipRun);
  const first = runs
    .slice(startAfter + 1)
    .find(
      (event) =>
        event.step === step && (event.kind === 'red' || event.kind === 'flake')
    );
  return first ? Date.parse(first.at) : Number.POSITIVE_INFINITY;
};

export const localCiRedSince = (
  redStart,
  taskRowTimes = [],
  now = Date.now()
) => ({
  redSince: new Date(Math.min(now, redStart, ...taskRowTimes)).toISOString(),
});

const nextUntested = (good, bad, skipped) => {
  const center = Math.floor((good + bad) / 2);
  for (
    let offset = 0;
    center + offset < bad || center - offset > good;
    offset += 1
  ) {
    const right = center + offset;
    if (right < bad && !skipped.has(right)) return right;
    const left = center - offset;
    if (offset > 0 && left > good && !skipped.has(left)) return left;
  }
  return -1;
};

export const shouldRunAttribution = ({
  attributedCount = 0,
  deadline,
  maxSteps = MAX_ATTRIBUTED_STEPS,
  now = Date.now(),
}) => {
  if (attributedCount >= maxSteps) {
    return { reason: 'step-cap', run: false };
  }
  if (now >= deadline) {
    return { reason: 'deadline', run: false };
  }
  return { reason: null, run: true };
};

const sameFailureSignature = (a = [], b = []) => {
  const listA = Array.isArray(a) ? a : [];
  const listB = Array.isArray(b) ? b : [];
  if (listB.length === 0) return listA.length === 0;
  return listB.every((key) => listA.includes(key));
};

export const shouldWakeForRedEvent = (events, candidate) => {
  if (!candidate || candidate.kind !== 'red') return false;
  if (candidate.known || candidate.attributionUpdate) return false;
  const candidateDry = Boolean(candidate.dry);
  const candidateOffNext = Boolean(candidate.offNext);
  const candidatePrivate = candidate.privateTip ?? null;
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i];
    if (Boolean(event.dry) !== candidateDry) continue;
    if (Boolean(event.offNext) !== candidateOffNext) continue;
    if (event.kind === 'passed' && event.step === candidate.step) {
      return true;
    }
    if (
      event.kind === 'green' &&
      !isDeployStep(candidate.step) &&
      !isPerfStep(candidate.step)
    ) {
      return true;
    }
    if (
      event.kind === 'red' &&
      event.step === candidate.step &&
      (event.wake === true || event.ephemeralHandled === true) &&
      event.tip === candidate.tip &&
      (event.privateTip ?? null) === candidatePrivate &&
      sameFailureSignature(event.failures, candidate.failures)
    ) {
      return false;
    }
  }
  return true;
};

export const lastRunReds = (events, tip) => {
  const reds = new Map();
  if (!tip) return reds;
  for (const event of events) {
    if (
      event.dry ||
      event.offNext ||
      event.tip !== tip ||
      !event.step ||
      isDeployStep(event.step) ||
      isPerfStep(event.step)
    ) {
      continue;
    }
    if (event.kind === 'red') {
      reds.set(event.step, event);
    } else if (event.kind === 'flake' || event.kind === 'passed') {
      reds.delete(event.step);
    }
  }
  return reds;
};

export const searchFirstBad = (commits, fails, deadline, now = Date.now) => {
  if (commits.length < 2) {
    return { range: commits[0] ?? '' };
  }
  if (now() >= deadline) {
    return {
      range: `${commits[0]}..${commits.at(-1)}`,
      timedOut: true,
    };
  }
  const startVerdict = fails(commits[0]);
  if (startVerdict === true) {
    return { failsAtStart: commits[0] };
  }
  let good = 0;
  let bad = commits.length - 1;
  const skipped = new Set();
  let timedOut = false;
  while (bad - good > 1) {
    if (now() >= deadline) {
      timedOut = true;
      break;
    }
    const mid = nextUntested(good, bad, skipped);
    if (mid === -1) break;
    const verdict = fails(commits[mid]);
    if (verdict === 'skip') skipped.add(mid);
    else if (verdict) bad = mid;
    else good = mid;
  }
  if (bad - good === 1 && !(good === 0 && startVerdict === 'skip')) {
    return { culprit: commits[bad] };
  }
  return timedOut
    ? { range: `${commits[good]}..${commits[bad]}`, timedOut: true }
    : { range: `${commits[good]}..${commits[bad]}` };
};

export const activeRedEvents = (
  state,
  events,
  isAncestor,
  { validSteps = null } = {}
) => {
  const active = new Map();
  for (const event of events) {
    if (event.dry || event.offNext || !isRunEvent(event)) continue;
    if (event.kind === 'green') {
      // A green run checks routine code steps, not deploys or the decoupled
      // perf gate, so those stay red until their own passed event.
      for (const step of active.keys()) {
        if (!isDeployStep(step) && !isPerfStep(step)) active.delete(step);
      }
    } else if (event.kind === 'passed') active.delete(event.step);
    else if (event.kind === 'red' || event.kind === 'flake') {
      active.set(event.step, event);
    }
  }
  const passed = state?.passed ?? {};
  for (const [step, event] of [...active]) {
    if (!isTrackedActiveStep(step, validSteps)) {
      active.delete(step);
      continue;
    }
    const passedTip = passed[step];
    if (
      passedTip &&
      event.tip &&
      passedTip !== event.tip &&
      isAncestor(event.tip, passedTip)
    ) {
      active.delete(step);
    }
  }
  return active;
};

export const readActiveLocalCiReds = (
  common,
  { isAncestor = () => false, validSteps = LIVE_CHECK_STEPS } = {}
) => {
  const active = activeRedEvents(
    readLocalCiState(common),
    readLocalCiEvents(common),
    isAncestor,
    { validSteps }
  );
  return {
    perfReds: [...active.keys()].filter((step) => isPerfStep(step)),
    perfReserved: false,
    redSteps: [...active.keys()].filter((step) => !isPerfStep(step)),
  };
};
