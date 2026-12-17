// Thread settle-check evaluation and operator wake CLI handlers for Local CI.
import { join } from 'node:path';

import { withDirLock } from './local-ci-locks.mjs';
import { activeRedEvents } from './local-ci-rules.mjs';
import {
  appendLocalCiEvent,
  localCiFiles,
  readLocalCiEvents,
  readLocalCiState,
} from './local-ci-store.mjs';
import { PLATEJS_TEST_SHARDS } from './platejs-test-shards.mjs';
import { PLITE_BROWSER_SHARDS } from './plite-browser-shards.mjs';
import { PLITEJS_TEST_SHARDS } from './plitejs-test-shards.mjs';
import { failureFile } from './step-failures.mjs';
import { TEST_SLOW_SHARDS } from './test-slow-shards.mjs';

const filled = (value) => typeof value === 'string' && value.trim() !== '';

const readStdin = (input) => {
  try {
    return { value: JSON.parse(input()) };
  } catch (error) {
    return { error: `stdin is not JSON: ${error.message}` };
  }
};

const RUNNING_STATUSES = new Set([
  'active',
  'running',
  'starting',
  'streaming',
  'waiting_for_children',
  'working',
]);

const FOUNDATIONAL_BLOCKERS = {
  'plite-app-typecheck': (file) =>
    file.startsWith('apps/plite/') ||
    file.startsWith('packages/plitejs/') ||
    file.startsWith('packages/platejs/'),
  'plite-device-typecheck': (file) =>
    file.startsWith('apps/plite/') ||
    file.startsWith('packages/plitejs/') ||
    file.startsWith('packages/platejs/'),
  typecheck: (file) =>
    file.startsWith('packages/') ||
    file.startsWith('apps/') ||
    file.startsWith('tooling/') ||
    /^(?:package\.json|pnpm-lock\.yaml|tsconfig[^/]*\.json)$/u.test(file),
  'www-build': (file) =>
    file.startsWith('apps/www/') ||
    file.startsWith('packages/platejs/') ||
    file.startsWith('packages/plitejs/'),
};

const STEP_AREAS = {
  'agent-invariants': ['packages/platejs'],
  'authored-order': ['packages/plitejs'],
  'authored-recording': ['packages/plitejs'],
  'autoformat-rules': ['apps/www', 'packages/platejs'],
  'cli-test': ['packages/cli'],
  'clipboard-invariants': ['packages/plitejs'],
  'comments-invariants': ['packages/platejs'],
  'conversion-invariants': ['packages/platejs'],
  'delete-paste-ranges': ['packages/plitejs'],
  'deploy-beta': ['apps/www'],
  'diff-invariants': ['packages/plitejs'],
  'docx-import-report': ['packages/platejs'],
  'docx-round-trip': ['packages/platejs'],
  'markdown-round-trip': ['packages/platejs'],
  'platejs-test': ['packages/platejs'],
  ...Object.fromEntries(
    PLATEJS_TEST_SHARDS.map((shard) => [shard.name, ['packages/platejs']])
  ),
  'plite-browser': ['apps/plite', 'packages/plitejs'],
  ...Object.fromEntries(
    PLITE_BROWSER_SHARDS.map((shard) => [shard.name, shard.areas])
  ),
  'plite-docs': ['docs/plite', 'packages/plitejs'],
  'plite-test': ['packages/plitejs', 'packages/platejs', 'packages/test'],
  'plitejs-test': ['packages/plitejs'],
  ...Object.fromEntries(
    PLITEJS_TEST_SHARDS.map((shard) => [shard.name, ['packages/plitejs']])
  ),
  'sync-simulation': ['packages/plitejs'],
  'sync-template-agent': ['private-apps/agent'],
  'sync-template-paper': ['private-apps/paper'],
  'sync-template-space': ['private-apps/space'],
  'table-grid': ['packages/platejs'],
  'test-package-test': ['packages/test'],
  ...Object.fromEntries(
    TEST_SLOW_SHARDS.map((shard) => [shard.name, shard.areas])
  ),
  'undo-redo-history': ['packages/plitejs'],
  'v4-intent-oracle': ['packages/plitejs'],
  www: ['apps/www'],
  'www-clipboard-browser': ['apps/www'],
  'www-editor-browser': ['apps/www'],
  'www-tokens-browser': ['apps/www'],
};

const fileArea = (file) => {
  const pkg = /^(?:apps|packages|tooling|benchmarks)\/[^/]+/u.exec(file);
  if (pkg) return pkg[0];
  const top = /^([^/]+)\//u.exec(file);
  return top ? top[1] : file;
};

export const sessionMatches = (a, b) => {
  if (!a || !b) return false;
  if (a === b) return true;
  return (
    a.length >= 8 &&
    b.length >= 8 &&
    (a.endsWith(`:${b}`) || b.endsWith(`:${a}`))
  );
};

const redAreasOf = (event) => {
  const files = (event.failures ?? [])
    .map((key) => (key.includes(' › ') ? failureFile(key) : key))
    .filter(Boolean);
  if (files.length > 0) return new Set(files.map(fileArea));
  return new Set(STEP_AREAS[event.step]);
};

const stepVerifiedByPass = (red, shas, state, isAncestor) => {
  if (shas.length === 0) return false;
  const passedTips = [
    state?.passed?.[red.step],
    red.green,
    state?.green,
  ].filter(Boolean);
  return passedTips.some((passedTip) =>
    shas.every((sha) => isAncestor(sha, passedTip))
  );
};

export const evaluateSettleCheck = ({
  commitFiles,
  commits = [],
  events = [],
  isAncestor,
  state = {},
  threads = [],
}) => {
  const tip = state?.tip ?? null;
  const lastRunAt = state?.lastRunAt ?? null;
  const activeReds = activeRedEvents(state, events, isAncestor);
  const reds = [...activeReds.values()];
  const redSteps = [...activeReds.keys()].toSorted((a, b) =>
    a.localeCompare(b)
  );
  const eligible = [];
  const demoteToPending = [];
  const skip = [];

  for (const thread of threads) {
    const threadId = String(thread.threadId ?? '').trim();
    const title = typeof thread.title === 'string' ? thread.title : '';
    const settled = Boolean(thread.settled);
    const status = typeof thread.status === 'string' ? thread.status : '';
    const base = { settled, threadId, title };
    if (RUNNING_STATUSES.has(status.toLowerCase())) {
      skip.push({ ...base, commits: [], newest: null, reason: 'running' });
      continue;
    }
    const matched = commits.filter((commit) => {
      const sessions =
        commit.sessions ?? (commit.session ? [commit.session] : []);
      return sessions.some((session) => sessionMatches(session, threadId));
    });
    const shas = matched.map((commit) => commit.sha);
    const newest = shas[0] ?? null;
    const entry = { ...base, commits: shas, newest };

    const isRedTitle = title.trimStart().startsWith('🔴');

    if (!tip) {
      skip.push({ ...entry, reason: 'after-tip' });
      continue;
    }
    if (newest && !isAncestor(newest, tip)) {
      if (isRedTitle) demoteToPending.push({ ...entry, reason: 'after-tip' });
      else skip.push({ ...entry, reason: 'after-tip' });
      continue;
    }
    const shaSet = new Set(shas);
    const blamedReds = reds.filter(
      (red) =>
        sessionMatches(red.session, threadId) ||
        (red.culprit && shaSet.has(red.culprit))
    );
    if (blamedReds.length > 0) {
      const activeBlamed = blamedReds.find(
        (red) =>
          !newest ||
          !red.tip ||
          red.culprit === newest ||
          isAncestor(newest, red.tip)
      );
      if (activeBlamed) {
        skip.push({ ...entry, reason: `blamed-by:${activeBlamed.step}` });
        continue;
      }
      const pendingRetest = {
        ...entry,
        reason: `fix-after-red:${blamedReds[0].step}`,
      };
      if (isRedTitle) demoteToPending.push(pendingRetest);
      else skip.push(pendingRetest);
      continue;
    }
    const files = [
      ...new Set(
        matched.flatMap(
          (commit) => commit.files ?? commitFiles?.(commit.sha) ?? []
        )
      ),
    ];
    if (files.length > 0) {
      const unverifiedReds = reds.filter(
        (red) => !stepVerifiedByPass(red, shas, state, isAncestor)
      );
      const foundational = unverifiedReds.find(
        (red) =>
          FOUNDATIONAL_BLOCKERS[red.step] &&
          files.some(FOUNDATIONAL_BLOCKERS[red.step])
      );
      if (foundational) {
        const blocked = {
          ...entry,
          reason: `foundational-red:${foundational.step}`,
        };
        if (isRedTitle) demoteToPending.push(blocked);
        else skip.push(blocked);
        continue;
      }
      const touchedAreas = new Set(files.map(fileArea));
      const areaRed = unverifiedReds.find((red) =>
        [...redAreasOf(red)].some((area) => touchedAreas.has(area))
      );
      if (areaRed) {
        const blocked = {
          ...entry,
          reason: `area-red:${areaRed.step}`,
        };
        if (isRedTitle) demoteToPending.push(blocked);
        else skip.push(blocked);
        continue;
      }
    }
    eligible.push(entry);
  }

  return {
    demoteToPending,
    eligible,
    lastLine: events.length,
    lastRunAt,
    redSteps,
    skip,
    tip,
  };
};

const SETTLE_USAGE = `Usage: node tooling/scripts/local-ci.mjs settle-check [--stdin | --session <id>...] [--ref <ref>]`;

export const settleCheckCommand = (
  gitCommonDir,
  args,
  { commitFiles, input, isAncestor, listCommits }
) => {
  const refuse = (why) => {
    console.error(why ? `[local-ci] settle-check: ${why}` : SETTLE_USAGE);
    return 1;
  };
  let ref = 'origin/next';
  let useStdin = false;
  const sessions = [];
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at];
    if (arg === '--stdin') {
      useStdin = true;
    } else if (arg === '--session') {
      const id = args[at + 1];
      if (!filled(id) || id.startsWith('--')) {
        return refuse('--session needs an id');
      }
      sessions.push(id.trim());
      at += 1;
    } else if (arg === '--ref') {
      const value = args[at + 1];
      if (!filled(value) || value.startsWith('--')) {
        return refuse('--ref needs a ref');
      }
      ref = value.trim();
      at += 1;
    } else {
      return refuse();
    }
  }
  if (useStdin && sessions.length > 0) {
    return refuse('pass either --stdin or --session, not both');
  }
  let threads;
  if (sessions.length > 0) {
    threads = sessions.map((threadId) => ({
      settled: false,
      status: 'idle',
      threadId,
      title: '',
    }));
  } else {
    const { error, value } = readStdin(input);
    if (error) return refuse(error);
    if (
      !Array.isArray(value) ||
      !value.every(
        (item) => item && typeof item === 'object' && filled(item.threadId)
      )
    ) {
      return refuse(
        'stdin must be a JSON array of { threadId, title?, settled?, status? }'
      );
    }
    threads = value;
  }
  const state = readLocalCiState(gitCommonDir);
  const events = readLocalCiEvents(gitCommonDir);
  const commits = listCommits(state, ref);
  const result = evaluateSettleCheck({
    commitFiles,
    commits,
    events,
    isAncestor,
    state,
    threads,
  });
  console.info(JSON.stringify(result, null, 2));
  return 0;
};

const WAKE_USAGE = `Usage: node tooling/scripts/local-ci.mjs wake --kind <x-draft|quota-failover|claude-quota-failover|resume-failed|operator-reload|dispatch-hygiene> [--id <id>] [--from <inst> --to <inst>] [--hours <n>] [--force]`;
const WAKE_KINDS = new Set([
  'claude-quota-failover',
  'dispatch-hygiene',
  'operator-reload',
  'quota-failover',
  'resume-failed',
  'x-draft',
]);
export const RESUME_FAILED_COOLDOWN_MS = 30 * 60_000;
export const MAX_RESUME_FAILED_PER_24H = 12;
export const QUOTA_FAILOVER_COOLDOWN_MS = 5 * 60_000;
export const DISPATCH_HYGIENE_COOLDOWN_MS = 2 * 60_000;
export const DISPATCH_HYGIENE_REPEAT_ID_MS = 15 * 60_000;
const WAKE_WINDOW_MS = 24 * 3_600_000;

export const shouldEmitWakeEvent = (events, candidate, now = Date.now()) => {
  const { from, id, kind, to } = candidate ?? {};
  const cutoff = now - WAKE_WINDOW_MS;
  const inWindow = (event) => {
    if (event.dry || event.offNext || event.kind !== kind) return false;
    if (event.at === undefined) return true;
    const atMs = Date.parse(event.at);
    return Number.isFinite(atMs) && atMs >= cutoff;
  };
  const recent = events.filter(inWindow);
  if (kind === 'dispatch-hygiene') {
    if (id) {
      const lastSameId = recent.findLast((event) => event.id === id);
      if (lastSameId) {
        const lastSameIdAt = Date.parse(lastSameId.at ?? '');
        if (
          !Number.isFinite(lastSameIdAt) ||
          now - lastSameIdAt < DISPATCH_HYGIENE_REPEAT_ID_MS
        ) {
          return { emit: false, reason: 'duplicate-id' };
        }
      }
    }
    const last = recent.at(-1);
    if (last) {
      const lastAt = Date.parse(last.at ?? '');
      if (
        Number.isFinite(lastAt) &&
        now - lastAt < DISPATCH_HYGIENE_COOLDOWN_MS
      ) {
        return { emit: false, reason: 'cooldown' };
      }
    }
    return { emit: true, reason: null };
  }
  if (id && recent.some((event) => event.id === id)) {
    return { emit: false, reason: 'duplicate-id' };
  }
  if (kind === 'resume-failed') {
    const last = recent.at(-1);
    if (last) {
      const lastAt = Date.parse(last.at ?? '');
      if (Number.isFinite(lastAt) && now - lastAt < RESUME_FAILED_COOLDOWN_MS) {
        return { emit: false, reason: 'cooldown' };
      }
    }
    if (recent.length >= MAX_RESUME_FAILED_PER_24H) {
      return { emit: false, reason: 'rate-limit' };
    }
  } else if (kind === 'quota-failover') {
    const lastSamePair = recent.findLast(
      (event) => event.from === from && event.to === to
    );
    if (lastSamePair) {
      const lastAt = Date.parse(lastSamePair.at ?? '');
      if (
        Number.isFinite(lastAt) &&
        now - lastAt < QUOTA_FAILOVER_COOLDOWN_MS
      ) {
        return { emit: false, reason: 'cooldown' };
      }
    }
  } else if (kind === 'claude-quota-failover') {
    const last = recent.at(-1);
    if (last) {
      const lastAt = Date.parse(last.at ?? '');
      if (
        Number.isFinite(lastAt) &&
        now - lastAt < QUOTA_FAILOVER_COOLDOWN_MS
      ) {
        return { emit: false, reason: 'cooldown' };
      }
    }
  }
  return { emit: true, reason: null };
};

export const emitWakeEvent = (
  gitCommonDir,
  payload,
  { force = false, now = Date.now() } = {}
) => {
  const { home } = localCiFiles(gitCommonDir);
  return withDirLock(join(home, 'events.lock'), () => {
    if (!force) {
      const decision = shouldEmitWakeEvent(
        readLocalCiEvents(gitCommonDir),
        payload,
        now
      );
      if (!decision.emit) {
        return { emitted: false, reason: decision.reason };
      }
    }
    appendLocalCiEvent(gitCommonDir, {
      at: new Date(now).toISOString(),
      ...payload,
    });
    return { emitted: true, reason: null };
  });
};

export const wakeCommand = (gitCommonDir, args, { now = Date.now() } = {}) => {
  const refuse = (why) => {
    console.error(why ? `[local-ci] wake: ${why}` : WAKE_USAGE);
    return 1;
  };
  let kind = '';
  let id = '';
  let from = '';
  let to = '';
  let hours = null;
  let force = false;
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at];
    const value = args[at + 1];
    if (arg === '--kind') {
      if (!filled(value) || value.startsWith('--')) {
        return refuse('--kind needs a value');
      }
      kind = value.trim();
      at += 1;
    } else if (arg === '--id') {
      if (!filled(value) || value.startsWith('--')) {
        return refuse('--id needs a value');
      }
      id = value.trim();
      at += 1;
    } else if (arg === '--from') {
      if (!filled(value) || value.startsWith('--')) {
        return refuse('--from needs a value');
      }
      from = value.trim();
      at += 1;
    } else if (arg === '--to') {
      if (!filled(value) || value.startsWith('--')) {
        return refuse('--to needs a value');
      }
      to = value.trim();
      at += 1;
    } else if (arg === '--hours') {
      const parsed = Number(value);
      if (!Number.isInteger(parsed) || parsed <= 0) {
        return refuse('--hours needs a positive integer');
      }
      hours = parsed;
      at += 1;
    } else if (arg === '--force') {
      force = true;
    } else {
      return refuse();
    }
  }
  if (!WAKE_KINDS.has(kind)) {
    return refuse(`kind must be one of: ${[...WAKE_KINDS].join(', ')}`);
  }
  if (kind === 'quota-failover' && (!from || !to)) {
    return refuse('quota-failover requires --from and --to');
  }
  const payload = {
    ...(id ? { id } : {}),
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
    ...(hours !== null ? { hours } : {}),
    kind,
    wake: true,
  };
  const result = emitWakeEvent(gitCommonDir, payload, { force, now });
  if (!result.emitted) {
    console.info(
      `[local-ci] wake ${kind}${id ? ` ${id}` : ''} suppressed (${result.reason})`
    );
    return 0;
  }
  console.info(`[local-ci] wake ${kind}${id ? ` ${id}` : ''}`);
  return 0;
};
