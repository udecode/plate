// Thread settle-check evaluation, local T3 MCP bridge, direct green settle
// sweep, ephemeral auto-settling ops workers, and wake CLI handlers for Local CI.
import { execFile, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  accessSync,
  constants as fsConstants,
  existsSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { delimiter as pathDelimiter, join, resolve } from 'node:path';

import { frictionCommand } from './local-ci-friction.mjs';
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

const WAKE_USAGE = `Usage: node tooling/scripts/local-ci.mjs wake --kind <x-draft|quota-failover|claude-quota-failover|resume-failed|dispatch-hygiene> [--id <id>] [--from <inst> --to <inst>] [--hours <n>] [--force]`;
const WAKE_KINDS = new Set([
  'claude-quota-failover',
  'dispatch-hygiene',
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

const MCP_PROTOCOL_VERSION = '2025-06-18';
const T3_SHOW_TIMEOUT_MS = 15_000;
const T3_AUTH_TIMEOUT_MS = 8000;
const T3_ENV_KEYS = [
  'HOME',
  'USER',
  'LOGNAME',
  'PATH',
  'TMPDIR',
  'TMP',
  'TEMP',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'LC_MESSAGES',
];
const FENCED_CODE_BLOCK_RE = /```[\s\S]*?```|~~~[\s\S]*?~~~/gu;
const URL_RE = /https?:\/\/\S+/gu;
const LEADING_WHITE_RE = /^(?:⚪\uFE0F?\s*)+/u;
const DETERMINISTIC_OWNER_CALL_PATTERNS = [
  /^#{1,4}\s*Your decisions\b/imu,
  /^\*\*Your decisions\b/imu,
  /^#{1,4}\s*Needs you\b/imu,
  /^\*\*Needs you\b/imu,
  /\bReply\s+["'`]?go["'`]?\s+to\s+accept\b/iu,
  /\breply\s+`?go\s*\/\s*alt\s*\/\s*drop`?/iu,
  /\bwaiting\s+(?:for|on)\s+(?:the\s+)?(?:owner|zbeyens)\b/iu,
  /\bneeds\s+owner\s+(?:approval|decision|sign[- ]?off)\b/iu,
];
const AMBIGUOUS_REPLY_PATTERNS = [
  /\b(?:should\s+i|which\s+(?:option|approach|path|one)|please\s+confirm|want\s+me\s+to|do\s+you\s+want|need(?:s)?\s+your\s+(?:input|approval|decision|ok|sign[- ]?off)|blocked\s+on\s+(?:you|owner|approval|credentials|login))\b/iu,
];

const isExecutableFile = (filePath) => {
  try {
    if (!statSync(filePath).isFile()) return false;
    accessSync(filePath, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
};

const resolveLocalT3Home = ({
  env = process.env,
  homeDir = homedir(),
  t3Home = null,
} = {}) => {
  if (t3Home) return resolve(t3Home);
  const raw =
    typeof env?.T3CODE_HOME === 'string' ? env.T3CODE_HOME.trim() : '';
  if (raw) {
    const expanded =
      raw === '~'
        ? homeDir
        : raw.startsWith('~/')
          ? join(homeDir, raw.slice(2))
          : raw;
    if (expanded.startsWith('/')) return resolve(expanded);
  }
  return join(homeDir, '.t3');
};

const resolveLocalT3Bin = ({
  env = process.env,
  homeDir = homedir(),
  t3Home = null,
} = {}) => {
  const baseDir = resolveLocalT3Home({ env, homeDir, t3Home });
  const homeBin = join(baseDir, 'bin', 't3');
  const explicitHome = Boolean(
    t3Home || (typeof env?.T3CODE_HOME === 'string' && env.T3CODE_HOME.trim())
  );
  if (explicitHome && isExecutableFile(homeBin)) return homeBin;
  const pathEnv = typeof env?.PATH === 'string' ? env.PATH : '';
  for (const dir of pathEnv.split(pathDelimiter)) {
    const trimmed = dir.trim();
    if (!trimmed) continue;
    const candidate = join(trimmed, 't3');
    if (isExecutableFile(candidate)) return candidate;
  }
  const localBin = join(homeDir, '.local', 'bin', 't3');
  if (isExecutableFile(localBin)) return localBin;
  if (isExecutableFile(homeBin)) return homeBin;
  return 't3';
};

const buildLocalT3ChildEnv = ({
  env = process.env,
  homeDir = homedir(),
  t3Home = null,
} = {}) => {
  const out = {};
  for (const key of T3_ENV_KEYS) {
    const value = env?.[key];
    if (value !== undefined) out[key] = value;
  }
  if (out.HOME === undefined && homeDir) out.HOME = homeDir;
  out.T3CODE_HOME = resolveLocalT3Home({ env, homeDir, t3Home });
  return out;
};

const runLocalT3Cli = (
  args,
  {
    cwd = process.cwd(),
    env = process.env,
    homeDir = homedir(),
    input = undefined,
    t3Home = null,
    timeoutMs = T3_AUTH_TIMEOUT_MS,
  } = {}
) => {
  const binOpts = { env, homeDir, t3Home };
  const bin = resolveLocalT3Bin(binOpts);
  const childEnv = buildLocalT3ChildEnv(binOpts);
  return new Promise((resolvePromise, rejectPromise) => {
    const child = execFile(
      bin,
      args,
      {
        cwd,
        env: childEnv,
        maxBuffer: 32 * 1024 * 1024,
        timeout: timeoutMs,
      },
      (error, stdout, stderr) => {
        if (error) {
          rejectPromise(
            new Error(
              stderr?.trim() ||
                stdout?.trim() ||
                error.message ||
                `${bin} failed`
            )
          );
          return;
        }
        resolvePromise({ stderr: stderr ?? '', stdout: stdout ?? '' });
      }
    );
    if (input !== undefined && child.stdin) {
      child.stdin.write(input);
      child.stdin.end();
    }
  });
};

const readLocalT3ServerOrigin = ({
  env = process.env,
  homeDir = homedir(),
  t3Home = null,
} = {}) => {
  const baseDir = resolveLocalT3Home({ env, homeDir, t3Home });
  const runtimePath = join(baseDir, 'userdata', 'server-runtime.json');
  if (!existsSync(runtimePath)) return null;
  let state;
  try {
    state = JSON.parse(readFileSync(runtimePath, 'utf-8'));
  } catch {
    return null;
  }
  const pid = state?.pid;
  if (typeof pid === 'number' && Number.isInteger(pid) && pid > 0) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      if (error?.code !== 'EPERM') return null;
    }
  } else if (pid !== undefined) {
    return null;
  }
  if (typeof state?.origin === 'string' && state.origin.trim()) {
    return state.origin.trim().replace(/\/+$/u, '');
  }
  if (state?.host && state?.port) {
    return `http://${state.host}:${state.port}`;
  }
  return null;
};

const parseMcpResponsePayloads = (text) => {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) return [];
  try {
    const parsed = JSON.parse(trimmed);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    const out = [];
    for (const line of trimmed.split(/\r?\n/u)) {
      if (!line.startsWith('data:')) continue;
      const body = line.slice(5).trim();
      if (!body || body === '[DONE]') continue;
      try {
        out.push(JSON.parse(body));
      } catch {
        // Ignore non-JSON SSE control lines.
      }
    }
    return out;
  }
};

export const isMcpCallResultOk = (results, index, tool) => {
  if (Array.isArray(results)) {
    const entry = results[index];
    return Boolean(typeof entry === 'boolean' ? entry : entry?.ok);
  }
  if (results instanceof Map) {
    return Boolean(results.get(tool));
  }
  return false;
};

const T3_WS_COMMAND_TIMEOUT_MS = 15_000;
const T3_THREAD_START_TIMEOUT_MS = 30_000;
const T3_LIST_UNSETTLED_PAGE_LIMIT = 200;
const T3_LIST_UNSETTLED_MAX_PAGES = 20;
const T3_LIST_RECENT_SETTLED_LIMIT = 100;

const extractMcpToolError = (result) => {
  if (!result || typeof result !== 'object') return 'MCP tool returned isError';
  if (Array.isArray(result.content)) {
    const parts = result.content
      .map((block) =>
        typeof block?.text === 'string' ? block.text.trim() : ''
      )
      .filter(Boolean);
    if (parts.length > 0) return parts.join(' ');
  }
  if (
    result.structuredContent &&
    typeof result.structuredContent === 'object'
  ) {
    const msg =
      result.structuredContent.message ?? result.structuredContent.error;
    if (typeof msg === 'string' && msg.trim()) return msg.trim();
  }
  return 'MCP tool returned isError';
};

const mapLocalMcpCallToWsCommand = (tool, args) => {
  if (!args || typeof args !== 'object') return null;
  const threadId =
    typeof args.threadId === 'string' ? args.threadId.trim() : '';
  if (!threadId) return null;
  if (tool === 't3_thread_organize' && args.action === 'settle') {
    return {
      commandId: `cmd:local-dispatch:${randomUUID()}`,
      threadId,
      type: 'thread.settle',
    };
  }
  if (tool === 't3_thread_update' && args.action === 'rename') {
    const title = typeof args.title === 'string' ? args.title.trim() : '';
    if (!title) return null;
    return {
      commandId: `cmd:local-dispatch:${randomUUID()}`,
      threadId,
      title,
      type: 'thread.metadata.update',
    };
  }
  return null;
};

const extractWsRpcFailureMessage = (exit) => {
  const cause = exit?.cause;
  const failure = cause?.failure ?? cause?.defect ?? cause;
  if (typeof failure?.message === 'string' && failure.message.trim()) {
    return failure.message.trim();
  }
  if (typeof failure?.code === 'string' && failure.code.trim()) {
    return failure.code.trim();
  }
  try {
    return JSON.stringify(cause ?? exit);
  } catch {
    return 'T3 WebSocket RPC command failed';
  }
};

// Local T3 /mcp sessions issued via `t3 auth session issue` cap at
// approval-required, which rejects mutations on full-access threads. The
// local WebSocket command API authorizes settle/rename via orchestration:operate.
async function dispatchLocalT3WsCommands(
  entries,
  {
    baseDir,
    cwd,
    env,
    fetchImpl,
    homeDir,
    label,
    origin,
    runT3,
    t3Home,
    WebSocketImpl = globalThis.WebSocket,
  }
) {
  if (typeof WebSocketImpl !== 'function') {
    throw new Error('Global WebSocket is unavailable for local T3 RPC');
  }
  const { stdout } = await runT3(
    [
      'auth',
      'session',
      'issue',
      '--base-dir',
      baseDir,
      '--subject',
      'local-dispatch',
      '--scope',
      'orchestration:read',
      '--scope',
      'orchestration:operate',
      '--ttl',
      '2m',
      '--label',
      label,
      '--json',
    ],
    { cwd, env, homeDir, t3Home, timeoutMs: T3_AUTH_TIMEOUT_MS }
  );
  const issued = JSON.parse(stdout || '{}');
  const token = typeof issued?.token === 'string' ? issued.token.trim() : '';
  const sessionIdToRevoke =
    typeof issued?.sessionId === 'string' ? issued.sessionId.trim() : '';
  if (!token) {
    throw new Error('Failed to issue short-lived T3 local session token');
  }

  let ws = null;
  try {
    const ticketRes = await fetchImpl(
      `${origin}/api/auth/websocket-ticket/rpc`,
      {
        headers: { authorization: `Bearer ${token}` },
        method: 'POST',
      }
    );
    const ticketText = await ticketRes.text();
    if (!ticketRes.ok) {
      throw new Error(
        `T3 WebSocket ticket endpoint returned HTTP ${ticketRes.status}`
      );
    }
    const ticket = JSON.parse(ticketText || '{}')?.ticket;
    if (typeof ticket !== 'string' || !ticket.trim()) {
      throw new Error('T3 WebSocket ticket response missing ticket');
    }

    const wsOrigin = origin.replace(/^http/u, 'ws');
    const wsUrl = `${wsOrigin}/ws?orchestrationProtocol=2&wsTicket=${encodeURIComponent(ticket)}`;
    ws = new WebSocketImpl(wsUrl);

    const pending = new Map();
    const failAllPending = (err) => {
      for (const entry of pending.values()) {
        clearTimeout(entry.timer);
        entry.reject(err);
      }
      pending.clear();
    };

    await new Promise((resolveOpen, rejectOpen) => {
      const openTimer = setTimeout(() => {
        rejectOpen(new Error('T3 WebSocket connect timed out'));
      }, T3_WS_COMMAND_TIMEOUT_MS);
      ws.addEventListener('open', () => {
        clearTimeout(openTimer);
        resolveOpen();
      });
      ws.addEventListener('error', (event) => {
        clearTimeout(openTimer);
        const err = new Error(
          event?.message || 'T3 WebSocket connection error'
        );
        rejectOpen(err);
        failAllPending(err);
      });
      ws.addEventListener('close', (event) => {
        clearTimeout(openTimer);
        const err = new Error(
          `T3 WebSocket closed unexpectedly (${event?.code ?? 'unknown'})`
        );
        rejectOpen(err);
        failAllPending(err);
      });
      ws.addEventListener('message', (event) => {
        let parsed;
        try {
          parsed = JSON.parse(String(event?.data ?? ''));
        } catch {
          return;
        }
        const frames = Array.isArray(parsed) ? parsed : [parsed];
        for (const frame of frames) {
          if (frame?._tag !== 'Exit') continue;
          const reqId = String(frame.requestId ?? '');
          const waiter = pending.get(reqId);
          if (!waiter) continue;
          clearTimeout(waiter.timer);
          pending.delete(reqId);
          waiter.resolve(frame.exit);
        }
      });
    });

    const out = new Map();
    let nextReqId = 1;
    for (const entry of entries) {
      const reqId = String(nextReqId);
      nextReqId += 1;
      try {
        const exit = await new Promise((resolveReq, rejectReq) => {
          const timer = setTimeout(() => {
            pending.delete(reqId);
            rejectReq(new Error('T3 WebSocket RPC command timed out'));
          }, T3_WS_COMMAND_TIMEOUT_MS);
          pending.set(reqId, { reject: rejectReq, resolve: resolveReq, timer });
          ws.send(
            JSON.stringify([
              {
                _tag: 'Request',
                headers: [],
                id: reqId,
                payload: entry.command,
                tag: 'orchestration.dispatchCommand',
              },
            ])
          );
        });
        const ok = exit?._tag === 'Success';
        out.set(entry.index, {
          args: entry.args,
          error: ok ? null : extractWsRpcFailureMessage(exit),
          ok,
          result: ok ? (exit.value ?? null) : null,
          tool: entry.tool,
        });
      } catch (error) {
        out.set(entry.index, {
          args: entry.args,
          error: error instanceof Error ? error.message : String(error),
          ok: false,
          result: null,
          tool: entry.tool,
        });
      }
    }
    return out;
  } finally {
    try {
      ws?.close?.();
    } catch {
      // Best-effort close.
    }
    if (sessionIdToRevoke) {
      await runT3(
        ['auth', 'session', 'revoke', '--base-dir', baseDir, sessionIdToRevoke],
        { cwd, env, homeDir, t3Home, timeoutMs: T3_AUTH_TIMEOUT_MS }
      ).catch(() => {});
    }
  }
}

// Local T3 /mcp sessions issued via `t3 auth session issue` cap at
// approval-required, so launching full-access workers through `/mcp` fails
// with `runtime_mode_escalation_denied`. The bundled `t3 thread start` CLI
// mints a full-access local session and revokes it on exit.
const buildLocalT3ThreadStartArgs = (args, { baseDir, cwd }) => {
  const cliArgs = ['thread', 'start', '--base-dir', baseDir];
  if (filled(args?.title)) {
    cliArgs.push('--title', args.title.trim());
  }
  if (args?.generateTitle === true) {
    cliArgs.push('--generate-title');
  }
  const sel = args?.modelSelection;
  if (filled(sel?.instanceId) && filled(sel?.model)) {
    cliArgs.push(
      '--provider',
      sel.instanceId.trim(),
      '--model',
      sel.model.trim()
    );
    if (sel.options && typeof sel.options === 'object') {
      for (const [key, value] of Object.entries(sel.options)) {
        if (value !== undefined && value !== null) {
          cliArgs.push('--option', `${key}=${String(value)}`);
        }
      }
    }
  }
  const ws = args?.workspaceStrategy;
  if (ws?.type === 'worktree' && filled(ws.baseRef)) {
    cliArgs.push('--worktree', ws.baseRef.trim());
    if (filled(ws.branch)) {
      cliArgs.push('--branch', ws.branch.trim());
    }
  }
  const projectTarget = filled(args?.projectId)
    ? args.projectId.trim()
    : resolve(cwd);
  cliArgs.push('--json', projectTarget, '-');
  return cliArgs;
};

async function dispatchLocalT3ThreadLaunch(
  entry,
  { baseDir, cwd, env, homeDir, runT3, t3Home }
) {
  const message =
    typeof entry.args?.message === 'string' ? entry.args.message : '';
  if (!message.trim()) {
    return {
      args: entry.args,
      error: 't3_thread_launch requires a non-empty message',
      ok: false,
      result: null,
      tool: entry.tool,
    };
  }
  try {
    const cliArgs = buildLocalT3ThreadStartArgs(entry.args, { baseDir, cwd });
    const { stdout } = await runT3(cliArgs, {
      cwd,
      env,
      homeDir,
      input: message,
      t3Home,
      timeoutMs: T3_THREAD_START_TIMEOUT_MS,
    });
    return {
      args: entry.args,
      error: null,
      ok: true,
      result: {
        content: [{ text: String(stdout ?? '').trim(), type: 'text' }],
      },
      tool: entry.tool,
    };
  } catch (error) {
    return {
      args: entry.args,
      error: error instanceof Error ? error.message : String(error),
      ok: false,
      result: null,
      tool: entry.tool,
    };
  }
}

export async function callLocalT3McpTools(
  calls,
  {
    cwd = process.cwd(),
    env = process.env,
    fetchImpl = fetch,
    homeDir = homedir(),
    label = 'local-ci-settle',
    runT3 = runLocalT3Cli,
    t3Home = null,
    WebSocketImpl = globalThis.WebSocket,
  } = {}
) {
  const list = Array.isArray(calls) ? calls : [];
  if (list.length === 0) return [];
  const origin = readLocalT3ServerOrigin({ env, homeDir, t3Home });
  if (!origin) {
    throw new Error(
      'T3 Code server is not running (missing userdata/server-runtime.json)'
    );
  }
  const baseDir = resolveLocalT3Home({ env, homeDir, t3Home });

  const wsEntries = [];
  const launchEntries = [];
  const mcpEntries = [];
  for (let i = 0; i < list.length; i += 1) {
    const [tool, args] = list[i];
    const command = mapLocalMcpCallToWsCommand(tool, args);
    if (command) {
      wsEntries.push({ args, command, index: i, tool });
    } else if (tool === 't3_thread_launch') {
      launchEntries.push({ args, index: i, tool });
    } else {
      mcpEntries.push({ args, index: i, tool });
    }
  }

  const ordered = new Array(list.length);

  if (wsEntries.length > 0) {
    const wsResults = await dispatchLocalT3WsCommands(wsEntries, {
      baseDir,
      cwd,
      env,
      fetchImpl,
      homeDir,
      label,
      origin,
      runT3,
      t3Home,
      WebSocketImpl,
    });
    for (const [index, result] of wsResults.entries()) {
      ordered[index] = result;
    }
  }

  for (const entry of launchEntries) {
    ordered[entry.index] = await dispatchLocalT3ThreadLaunch(entry, {
      baseDir,
      cwd,
      env,
      homeDir,
      runT3,
      t3Home,
    });
  }

  if (mcpEntries.length > 0) {
    const { stdout } = await runT3(
      [
        'auth',
        'session',
        'issue',
        '--base-dir',
        baseDir,
        '--subject',
        'mcp-client',
        '--scope',
        'orchestration:read',
        '--scope',
        'orchestration:operate',
        '--ttl',
        '2m',
        '--label',
        label,
        '--json',
      ],
      { cwd, env, homeDir, t3Home, timeoutMs: T3_AUTH_TIMEOUT_MS }
    );
    const issued = JSON.parse(stdout || '{}');
    const token = typeof issued?.token === 'string' ? issued.token.trim() : '';
    const sessionIdToRevoke =
      typeof issued?.sessionId === 'string' ? issued.sessionId.trim() : '';
    if (!token) {
      throw new Error('Failed to issue short-lived T3 MCP session token');
    }

    const endpoint = `${origin}/mcp`;
    let mcpSessionId = null;
    let nextId = 1;
    const postMcp = async (payload) => {
      const res = await fetchImpl(endpoint, {
        body: JSON.stringify(payload),
        headers: {
          accept: 'application/json, text/event-stream',
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          ...(mcpSessionId ? { 'mcp-session-id': mcpSessionId } : {}),
        },
        method: 'POST',
      });
      const headerSession = res.headers?.get?.('mcp-session-id');
      if (headerSession) mcpSessionId = headerSession;
      const text = await res.text();
      if (!res.ok) {
        throw new Error(`T3 MCP endpoint returned HTTP ${res.status}`);
      }
      return parseMcpResponsePayloads(text);
    };

    try {
      const initId = nextId;
      nextId += 1;
      const initReplies = await postMcp({
        id: initId,
        jsonrpc: '2.0',
        method: 'initialize',
        params: {
          capabilities: {},
          clientInfo: { name: 'plate-local-ci', version: '1.0.0' },
          protocolVersion: MCP_PROTOCOL_VERSION,
        },
      });
      const initEnv = initReplies.find((entry) => entry?.id === initId);
      if (initEnv?.error) {
        throw new Error(
          `T3 MCP initialize failed: ${initEnv.error.message ?? JSON.stringify(initEnv.error)}`
        );
      }
      await postMcp({ jsonrpc: '2.0', method: 'notifications/initialized' });

      for (const entry of mcpEntries) {
        const reqId = nextId;
        nextId += 1;
        try {
          const replies = await postMcp({
            id: reqId,
            jsonrpc: '2.0',
            method: 'tools/call',
            params: { arguments: entry.args, name: entry.tool },
          });
          const envReply = replies.find((item) => item?.id === reqId);
          const ok = Boolean(
            envReply && !envReply.error && envReply.result?.isError !== true
          );
          const error = ok
            ? null
            : envReply?.error
              ? (envReply.error.message ?? JSON.stringify(envReply.error))
              : envReply?.result?.isError === true
                ? extractMcpToolError(envReply.result)
                : 'Missing MCP tool response';
          ordered[entry.index] = {
            args: entry.args,
            error,
            ok,
            result: envReply?.result ?? null,
            tool: entry.tool,
          };
        } catch (error) {
          ordered[entry.index] = {
            args: entry.args,
            error: error instanceof Error ? error.message : String(error),
            ok: false,
            result: null,
            tool: entry.tool,
          };
        }
      }
    } finally {
      if (mcpSessionId) {
        await fetchImpl(endpoint, {
          headers: {
            authorization: `Bearer ${token}`,
            'mcp-session-id': mcpSessionId,
          },
          method: 'DELETE',
        }).catch(() => {});
      }
      if (sessionIdToRevoke) {
        await runT3(
          [
            'auth',
            'session',
            'revoke',
            '--base-dir',
            baseDir,
            sessionIdToRevoke,
          ],
          { cwd, env, homeDir, t3Home, timeoutMs: T3_AUTH_TIMEOUT_MS }
        ).catch(() => {});
      }
    }
  }

  return ordered;
}

export async function listLocalT3ProjectThreads(
  projectRoot,
  {
    callLocalMcp = callLocalT3McpTools,
    env = process.env,
    homeDir = homedir(),
    label = 'local-t3-thread-list',
    recentSettledLimit = T3_LIST_RECENT_SETTLED_LIMIT,
    t3Home = null,
  } = {}
) {
  const mcpOpts = {
    cwd: projectRoot,
    env,
    homeDir,
    label,
    t3Home,
  };
  const projects = [];
  let projCursor = 0;
  for (let page = 0; page < 10 && projCursor !== null; page += 1) {
    const projRes = await callLocalMcp(
      [['t3_project_list', { cursor: projCursor, limit: 100 }]],
      mcpOpts
    );
    if (!isMcpCallResultOk(projRes, 0, 't3_project_list')) {
      throw new Error(
        `t3_project_list failed: ${projRes?.[0]?.error ?? 'unknown error'}`
      );
    }
    const payload = extractMcpToolPayload(projRes[0]?.result);
    const items = Array.isArray(payload?.projects)
      ? payload.projects
      : Array.isArray(payload)
        ? payload
        : [];
    projects.push(...items);
    projCursor =
      typeof payload?.nextCursor === 'number' ? payload.nextCursor : null;
  }

  const rootCandidates = canonicalPathCandidates(projectRoot);
  const matchedProject =
    projects.find((proj) => {
      if (!proj?.workspaceRoot || proj.deletedAt) return false;
      for (const candidate of canonicalPathCandidates(proj.workspaceRoot)) {
        if (rootCandidates.has(candidate)) return true;
      }
      return false;
    }) ?? null;
  const projectId = matchedProject?.id ? String(matchedProject.id) : null;
  if (!projectId) {
    throw new Error(
      `Project is not registered in local T3 Code server: ${resolve(projectRoot)}`
    );
  }

  const byId = new Map();
  let cursor = 0;
  for (
    let page = 0;
    page < T3_LIST_UNSETTLED_MAX_PAGES && cursor !== null;
    page += 1
  ) {
    const batch = [
      [
        't3_thread_list',
        {
          cursor,
          includeSubagents: true,
          limit: T3_LIST_UNSETTLED_PAGE_LIMIT,
          projectId,
          settled: false,
        },
      ],
    ];
    if (page === 0 && recentSettledLimit > 0) {
      batch.push([
        't3_thread_list',
        {
          includeSubagents: false,
          limit: recentSettledLimit,
          projectId,
          settled: true,
        },
      ]);
    }
    const listRes = await callLocalMcp(batch, mcpOpts);
    if (!isMcpCallResultOk(listRes, 0, 't3_thread_list')) {
      throw new Error(
        `t3_thread_list (unsettled) failed: ${listRes?.[0]?.error ?? 'unknown error'}`
      );
    }
    const unsettledPayload = extractMcpToolPayload(listRes[0]?.result);
    const unsettledThreads = Array.isArray(unsettledPayload?.threads)
      ? unsettledPayload.threads
      : [];
    for (const thread of unsettledThreads) {
      if (thread?.threadId) byId.set(thread.threadId, thread);
    }
    cursor =
      typeof unsettledPayload?.nextCursor === 'number'
        ? unsettledPayload.nextCursor
        : null;

    if (
      page === 0 &&
      recentSettledLimit > 0 &&
      isMcpCallResultOk(listRes, 1, 't3_thread_list')
    ) {
      const settledPayload = extractMcpToolPayload(listRes[1]?.result);
      const settledThreads = Array.isArray(settledPayload?.threads)
        ? settledPayload.threads
        : [];
      for (const thread of settledThreads) {
        if (thread?.threadId && !byId.has(thread.threadId)) {
          byId.set(thread.threadId, thread);
        }
      }
    }
  }

  return [...byId.values()];
}

const readLocalT3LastMessage = (
  threadId,
  { env = process.env, homeDir = homedir(), t3Home = null } = {}
) => {
  if (!filled(threadId)) return null;
  const binOpts = { env, homeDir, t3Home };
  const bin = resolveLocalT3Bin(binOpts);
  const res = spawnSync(
    bin,
    ['thread', 'show', '--messages', '2', '--json', threadId.trim()],
    {
      encoding: 'utf-8',
      env: buildLocalT3ChildEnv(binOpts),
      maxBuffer: 4 << 20,
      timeout: T3_SHOW_TIMEOUT_MS,
    }
  );
  if (res.status !== 0 || !res.stdout.trim()) return null;
  try {
    const parsed = JSON.parse(res.stdout);
    const messages = Array.isArray(parsed?.messages) ? parsed.messages : [];
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const msg = messages[i];
      const text = typeof msg?.text === 'string' ? msg.text.trim() : '';
      if (!text) continue;
      return {
        role: typeof msg?.role === 'string' ? msg.role : '',
        runId: typeof msg?.runId === 'string' ? msg.runId : null,
        text,
      };
    }
    return null;
  } catch {
    return null;
  }
};

const hasOpenPullRequest = (thread) =>
  Boolean(
    (typeof thread?.openPullRequestCount === 'number' &&
      thread.openPullRequestCount > 0) ||
    (thread?.linkedPullRequest &&
      String(thread.linkedPullRequest.state ?? 'open').toLowerCase() ===
        'open') ||
    (Array.isArray(thread?.pullRequests) &&
      thread.pullRequests.some(
        (pr) => String(pr?.state ?? 'open').toLowerCase() === 'open'
      ))
  );

const isAmbiguousReplyText = (cleanedText) => {
  if (AMBIGUOUS_REPLY_PATTERNS.some((re) => re.test(cleanedText))) return true;
  const nonEmptyLines = cleanedText
    .split('\n')
    .map((line) => line.replace(URL_RE, '').trim())
    .filter(Boolean);
  const lastLine = nonEmptyLines.at(-1) ?? '';
  return /\?\s*$/u.test(lastLine);
};

const classifyGreenWhiteThread = (thread, readLastMessage) => {
  if (
    thread.waitingForInput === true ||
    (typeof thread.pendingRequestCount === 'number' &&
      thread.pendingRequestCount > 0)
  ) {
    return { kind: 'owner-call', reason: 'pending-request' };
  }
  if (hasOpenPullRequest(thread)) {
    return { kind: 'ambiguous', reason: 'open-pr' };
  }
  const status = String(thread.status ?? '')
    .trim()
    .toLowerCase();
  if (status && status !== 'completed' && status !== 'idle') {
    return { kind: 'ambiguous', reason: `status:${status}` };
  }
  let lastMsg = null;
  try {
    lastMsg =
      typeof readLastMessage === 'function'
        ? readLastMessage(thread.threadId)
        : null;
  } catch {
    return { kind: 'ambiguous', reason: 'last-message-unavailable' };
  }
  if (!lastMsg || typeof lastMsg.text !== 'string' || !lastMsg.text.trim()) {
    return { kind: 'ambiguous', reason: 'last-message-unavailable' };
  }
  if (lastMsg.role !== 'assistant') {
    return { kind: 'ambiguous', reason: 'last-message-not-assistant' };
  }
  const cleaned = lastMsg.text.replace(FENCED_CODE_BLOCK_RE, '');
  if (
    lastMsg.hasOwnerCall === true ||
    DETERMINISTIC_OWNER_CALL_PATTERNS.some((re) => re.test(cleaned))
  ) {
    return { kind: 'owner-call', reason: 'owner-call-text' };
  }
  if (isAmbiguousReplyText(cleaned)) {
    return { kind: 'ambiguous', reason: 'ambiguous-reply' };
  }
  return { kind: 'settle', reason: 'unambiguous-non-owner-call' };
};

const isGreenSweepCandidate = (thread) => {
  if (!thread || typeof thread !== 'object') return false;
  if (thread.parentThreadId || thread.archived || thread.pinned) return false;
  const tid = typeof thread.threadId === 'string' ? thread.threadId.trim() : '';
  if (!tid || tid.startsWith('workflow:')) return false;
  const trimmedTitle = String(thread.title ?? '').trimStart();
  if (trimmedTitle.startsWith('📌')) return false;
  if (!trimmedTitle.startsWith('⚪') && !trimmedTitle.startsWith('🔴')) {
    return false;
  }
  const status = String(thread.status ?? '')
    .trim()
    .toLowerCase();
  if (RUNNING_STATUSES.has(status)) return false;
  if (thread.blockedOnThreadWait) return false;
  if (
    Array.isArray(thread.pendingBackgroundTasks) &&
    thread.pendingBackgroundTasks.length > 0
  ) {
    return false;
  }
  return true;
};

export async function applyDirectGreenSettleSweep({
  callLocalMcp = callLocalT3McpTools,
  commitFiles,
  commits = [],
  cwd = process.cwd(),
  env = process.env,
  events = [],
  homeDir = homedir(),
  isAncestor = () => false,
  listThreads,
  readLastMessage,
  state = {},
  t3Home = null,
  tip = null,
} = {}) {
  const resolveList =
    listThreads ??
    (() => listLocalT3ProjectThreads(cwd, { env, homeDir, t3Home }));
  const resolveLastMsg =
    readLastMessage ??
    ((threadId) => readLocalT3LastMessage(threadId, { env, homeDir, t3Home }));

  let rawThreads;
  try {
    rawThreads = await resolveList(cwd);
  } catch (error) {
    return {
      ambiguous: [],
      attempted: false,
      demoted: [],
      eligibleCount: 0,
      error: error instanceof Error ? error.message : String(error),
      failed: [],
      needsOperatorWake: true,
      promotedOrange: [],
      settled: [],
      skipped: [],
    };
  }

  const candidates = (Array.isArray(rawThreads) ? rawThreads : []).filter(
    isGreenSweepCandidate
  );
  if (candidates.length === 0) {
    return {
      ambiguous: [],
      attempted: true,
      demoted: [],
      eligibleCount: 0,
      error: null,
      failed: [],
      needsOperatorWake: false,
      promotedOrange: [],
      settled: [],
      skipped: [],
    };
  }

  const effectiveTip = tip ?? state?.tip ?? null;
  const sweepState = effectiveTip
    ? { ...state, green: effectiveTip, tip: effectiveTip }
    : state;
  const sweepEvents = effectiveTip
    ? [
        ...(Array.isArray(events) ? events : []),
        { kind: 'green', tip: effectiveTip },
      ]
    : Array.isArray(events)
      ? events
      : [];

  const evaluation = evaluateSettleCheck({
    commitFiles,
    commits,
    events: sweepEvents,
    isAncestor,
    state: sweepState,
    threads: candidates,
  });

  const threadById = new Map(
    candidates.map((thread) => [String(thread.threadId).trim(), thread])
  );
  const ambiguous = [];
  const plannedOps = [];
  const calls = [];

  for (const entry of evaluation.eligible) {
    const thread = threadById.get(entry.threadId);
    if (!thread) continue;
    const trimmedTitle = String(thread.title ?? '').trimStart();
    if (!trimmedTitle.startsWith('⚪')) {
      ambiguous.push({
        reason: 'red-thread',
        threadId: entry.threadId,
        title: entry.title,
      });
      continue;
    }
    const classification = classifyGreenWhiteThread(thread, resolveLastMsg);
    if (classification.kind === 'ambiguous') {
      ambiguous.push({
        reason: classification.reason,
        threadId: entry.threadId,
        title: entry.title,
      });
      continue;
    }
    const cleanTitle =
      trimmedTitle.replace(LEADING_WHITE_RE, '').trim() || entry.threadId;
    if (classification.kind === 'owner-call') {
      const targetTitle = `🟠 ${cleanTitle}`;
      const callIndexes = [];
      if (thread.title !== targetTitle) {
        callIndexes.push({
          index: calls.length,
          tool: 't3_thread_update',
        });
        calls.push([
          't3_thread_update',
          { action: 'rename', threadId: entry.threadId, title: targetTitle },
        ]);
      }
      if (thread.settled) {
        callIndexes.push({
          index: calls.length,
          tool: 't3_thread_organize',
        });
        calls.push([
          't3_thread_organize',
          { action: 'unsettle', threadId: entry.threadId },
        ]);
      }
      plannedOps.push({
        callIndexes,
        kind: 'owner-call',
        reason: classification.reason,
        targetTitle,
        threadId: entry.threadId,
      });
      continue;
    }

    const callIndexes = [];
    if (thread.title !== cleanTitle) {
      callIndexes.push({
        index: calls.length,
        tool: 't3_thread_update',
      });
      calls.push([
        't3_thread_update',
        { action: 'rename', threadId: entry.threadId, title: cleanTitle },
      ]);
    }
    if (!thread.settled) {
      callIndexes.push({
        index: calls.length,
        tool: 't3_thread_organize',
      });
      calls.push([
        't3_thread_organize',
        { action: 'settle', threadId: entry.threadId },
      ]);
    }
    plannedOps.push({
      callIndexes,
      kind: 'settle',
      reason: classification.reason,
      targetTitle: cleanTitle,
      threadId: entry.threadId,
    });
  }

  const settled = [];
  const promotedOrange = [];
  const failed = [];
  let mcpError = null;

  if (calls.length > 0) {
    let results = null;
    try {
      results = await callLocalMcp(calls, {
        cwd,
        env,
        homeDir,
        label: 'local-ci-green-settle',
        t3Home,
      });
    } catch (error) {
      mcpError = error instanceof Error ? error.message : String(error);
    }

    for (const op of plannedOps) {
      const ok =
        !mcpError &&
        op.callIndexes.every(({ index, tool }) =>
          isMcpCallResultOk(results, index, tool)
        );
      if (!ok) {
        failed.push({
          kind: op.kind,
          reason: mcpError ? 'mcp-error' : 'mcp-failed',
          threadId: op.threadId,
          title: op.targetTitle,
        });
      } else if (op.kind === 'owner-call') {
        promotedOrange.push({
          reason: op.reason,
          threadId: op.threadId,
          title: op.targetTitle,
        });
      } else {
        settled.push({
          reason: op.reason,
          threadId: op.threadId,
          title: op.targetTitle,
        });
      }
    }
  } else {
    for (const op of plannedOps) {
      if (op.kind === 'owner-call') {
        promotedOrange.push({
          reason: op.reason,
          threadId: op.threadId,
          title: op.targetTitle,
        });
      } else {
        settled.push({
          reason: op.reason,
          threadId: op.threadId,
          title: op.targetTitle,
        });
      }
    }
  }

  const needsOperatorWake =
    Boolean(mcpError) ||
    failed.length > 0 ||
    ambiguous.length > 0 ||
    evaluation.demoteToPending.length > 0;

  return {
    ambiguous,
    attempted: true,
    demoted: evaluation.demoteToPending,
    eligibleCount: evaluation.eligible.length,
    error: mcpError,
    failed,
    needsOperatorWake,
    promotedOrange,
    settled,
    skipped: evaluation.skip,
  };
}

export const FLAKE_WORKER_COOLDOWN_MS = 6 * 3_600_000;
export const FRICTION_WORKER_COOLDOWN_MS = 6 * 3_600_000;
export const MAX_EPHEMERAL_RED_WORKERS_PER_RUN = 3;

const EPHEMERAL_TERMINAL_FAILED_STATUSES = new Set([
  'cancelled',
  'failed',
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

const canonicalPathCandidates = (rawPath) => {
  const resolved = resolve(String(rawPath || process.cwd()));
  const out = new Set([resolved]);
  try {
    out.add(realpathSync(resolved));
  } catch {
    // Path may not exist yet in mocked environments.
  }
  return out;
};

const extractMcpToolPayload = (result) => {
  if (!result || typeof result !== 'object') return null;
  if (
    result.structuredContent &&
    typeof result.structuredContent === 'object'
  ) {
    return result.structuredContent;
  }
  if (Array.isArray(result.content)) {
    for (const block of result.content) {
      if (typeof block?.text === 'string' && block.text.trim()) {
        try {
          return JSON.parse(block.text);
        } catch {
          // Ignore non-JSON text blocks.
        }
      }
    }
  }
  return result;
};

const readActiveAntigravityInstanceId = ({
  env = process.env,
  homeDir = homedir(),
} = {}) => {
  const override =
    typeof env?.LOCAL_CI_WORKER_INSTANCE_ID === 'string'
      ? env.LOCAL_CI_WORKER_INSTANCE_ID.trim()
      : '';
  if (override) return override;
  const aswapBin =
    (typeof env?.ASWAP_BIN === 'string' && env.ASWAP_BIN.trim()) ||
    join(homeDir, '.local', 'bin', 'aswap');
  if (!isExecutableFile(aswapBin)) return null;
  const res = spawnSync(aswapBin, ['--active'], {
    encoding: 'utf-8',
    env: buildLocalT3ChildEnv({ env, homeDir }),
    timeout: 5000,
  });
  if (res.status !== 0) return null;
  const active = String(res.stdout ?? '').trim();
  return active || null;
};

let cachedNodeSqliteDatabaseSync;

const loadNodeSqlite = () => {
  if (cachedNodeSqliteDatabaseSync !== undefined) {
    return cachedNodeSqliteDatabaseSync;
  }
  const origEmitWarning = process.emitWarning.bind(process);
  const saved = Object.getOwnPropertyDescriptor(process, 'emitWarning');
  process.emitWarning = (warning, ...args) => {
    const msg =
      typeof warning === 'string' ? warning : (warning?.message ?? '');
    if (msg.includes('SQLite is an experimental feature')) return;
    origEmitWarning(warning, ...args);
  };
  try {
    const req = createRequire(import.meta.url);
    const mod = req(['node', 'sqlite'].join(':'));
    cachedNodeSqliteDatabaseSync =
      typeof mod?.DatabaseSync === 'function' ? mod.DatabaseSync : null;
  } catch {
    cachedNodeSqliteDatabaseSync = null;
  } finally {
    if (saved) {
      Object.defineProperty(process, 'emitWarning', saved);
    } else {
      delete process.emitWarning;
    }
  }
  return cachedNodeSqliteDatabaseSync;
};

// Fast read-only probe so Local CI knows whether cwd is registered in a live
// local T3 Code server without issuing auth tokens on temp test sandboxes.
export const probeLocalT3ProjectId = ({
  cwd = process.cwd(),
  env = process.env,
  homeDir = homedir(),
  t3Home = null,
} = {}) => {
  if (env?.LOCAL_CI_EPHEMERAL_WORKERS === '0') return null;
  const origin = readLocalT3ServerOrigin({ env, homeDir, t3Home });
  if (!origin) return null;
  const baseDir = resolveLocalT3Home({ env, homeDir, t3Home });
  const dbPath = join(baseDir, 'userdata', 'statev2.sqlite');
  if (!existsSync(dbPath)) return null;
  const candidates = [...canonicalPathCandidates(cwd)];
  const DatabaseSync = loadNodeSqlite();
  if (DatabaseSync) {
    let db = null;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });
      db.exec('PRAGMA busy_timeout = 50;');
      const marks = candidates.map(() => '?').join(', ');
      const row = db
        .prepare(
          `SELECT project_id AS projectId FROM projection_projects WHERE workspace_root IN (${marks}) AND deleted_at IS NULL LIMIT 1`
        )
        .get(...candidates);
      if (row?.projectId) return String(row.projectId);
      return null;
    } catch {
      // Fall through to sqlite3 CLI fallback.
    } finally {
      try {
        db?.close();
      } catch {
        // Ignore close failures on read-only handles.
      }
    }
  }
  const inClause = candidates
    .map((p) => `'${p.replaceAll("'", "''")}'`)
    .join(', ');
  const res = spawnSync(
    'sqlite3',
    [
      '-readonly',
      '-noheader',
      dbPath,
      `SELECT project_id FROM projection_projects WHERE workspace_root IN (${inClause}) AND deleted_at IS NULL LIMIT 1;`,
    ],
    { encoding: 'utf-8', timeout: 3000 }
  );
  if (res.status !== 0) return null;
  const projectId = String(res.stdout ?? '').trim();
  return projectId || null;
};

const formatFailureLines = (failures) => {
  const list = (Array.isArray(failures) ? failures : [])
    .map((item) => String(item ?? '').trim())
    .filter(Boolean);
  if (list.length === 0) return 'none captured';
  const shown = list.slice(0, 25);
  const suffix =
    list.length > shown.length
      ? `\n- ... (+${list.length - shown.length} more)`
      : '';
  return `${shown.map((line) => `- ${line}`).join('\n')}${suffix}`;
};

export const buildEphemeralOpsWorkerPlan = (
  spec,
  { cwd = process.cwd(), now = Date.now() } = {}
) => {
  const kind = String(spec?.kind ?? '').trim();
  const mainRoot = resolve(cwd);

  if (kind === 'red') {
    const step = String(spec?.step ?? '').trim();
    if (!step) throw new Error('red ephemeral worker requires step');
    const culprit = filled(spec?.culprit) ? spec.culprit.trim() : null;
    const tip = filled(spec?.tip) ? spec.tip.trim() : null;
    const shortCulprit = culprit ? culprit.slice(0, 10) : '';
    const shortTip = tip ? tip.slice(0, 10) : '';
    const identity = shortCulprit || shortTip || 'unknown';
    const fingerprint = `red:${step}:${identity}`;
    const title = `CI fix: ${step}${shortCulprit ? ` (${shortCulprit})` : shortTip ? ` (${shortTip})` : ''}`;
    const branch = `ci/fix-${sanitizeBranchPart(step)}-${shortHash(fingerprint, 6)}`;
    const clientRequestId = `ephemeral-ops:red:${sanitizeToken(step)}:${identity}`;
    const failures = Array.isArray(spec?.failures) ? spec.failures : [];
    const prompt = [
      `Local CI step \`${step}\` failed on \`origin/next\`. Work in this worktree (main repo: \`${mainRoot}\`); read \`AGENTS.md\` and \`.agents/skills/operator/references/briefs.md\`.`,
      '',
      '### Failure Context',
      `- Step: \`${step}\``,
      `- Culprit: ${culprit ? `\`${culprit}\`` : 'unbisected'}${spec?.subject ? ` (${spec.subject})` : ''}`,
      `- Range: ${spec?.range ? `\`${spec.range}\`` : tip ? `\`${tip}\`` : 'unknown'}`,
      `- Tip: ${tip ? `\`${tip}\`` : 'unknown'}${spec?.privateTip ? ` (private: \`${spec.privateTip}\`)` : ''}`,
      ...(spec?.author ? [`- Author: ${spec.author}`] : []),
      ...(spec?.session ? [`- Originating session: \`${spec.session}\``] : []),
      ...(spec?.log ? [`- Log: \`${spec.log}\``] : []),
      ...(spec?.results ? [`- Playwright results: \`${spec.results}\``] : []),
      `- Failures (${failures.length}):`,
      formatFailureLines(failures),
      '',
      '### Instructions',
      `1. Check \`${mainRoot}/.git/plate-local-ci/events.jsonl\` first: if \`${step}\` already passed on a newer tip, stop and settle immediately.`,
      `2. Inspect the log and run \`pnpm check ${step}\` (if already green on \`origin/next\`, stop and settle).`,
      '3. Follow the 3-step green-convergence loop (never cut sync tests, park, retry, or raise limits):',
      '   - Big red (>=3 failures with bisected culprit): try clean code-only `git revert <culprit>` (+ `Lands-With:`, skipping `docs/plans/` and `.decisions.tsv`). If `typecheck` and the failing step pass, land via `land.mjs`.',
      '   - Small red (1-2 failures), unknown culprit, or tangled revert: diagnose root cause via `.agents/playbooks/bug-fix.md`, add/verify regression coverage, and land via `land.mjs`.',
      '   - For `deploy-beta` / `deploy-<template>`: inspect the deploy log (and `$passwords` before alerting on auth/secrets), fix, land, and redeploy if needed.',
      `4. ${EPHEMERAL_SELF_SETTLE_FOOTER(title)}`,
    ].join('\n');
    return {
      branch,
      clientRequestId,
      cooldownMs: 0,
      fingerprint,
      kind,
      prompt,
      step,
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

const findMatchingActiveEphemeralThread = (threads, plan) => {
  const list = Array.isArray(threads) ? threads : [];
  for (const thread of list) {
    if (!thread || typeof thread !== 'object') continue;
    if (thread.archived || thread.settled || thread.parentThreadId) continue;
    const status = String(thread.status ?? '')
      .trim()
      .toLowerCase();
    const cleaned = stripStatusEmojiPrefix(thread.title);
    if (!cleaned) continue;
    if (cleaned.toLowerCase() === plan.title.toLowerCase()) {
      return thread;
    }
    if (EPHEMERAL_TERMINAL_FAILED_STATUSES.has(status)) continue;
    if (plan.kind === 'red' && plan.step) {
      if (matchesPrefixToken(cleaned, `CI fix: ${plan.step}`)) return thread;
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

const isEphemeralWorkerInCooldown = (events, plan, now) => {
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

const recordEphemeralWorkerEvent = (common, payload) => {
  if (!common) return;
  const { home } = localCiFiles(common);
  withDirLock(join(home, 'events.lock'), () => {
    appendLocalCiEvent(common, payload);
  });
};

export async function spawnEphemeralOpsWorker(
  spec,
  {
    callLocalMcp = callLocalT3McpTools,
    common = null,
    cwd = process.cwd(),
    env = process.env,
    events = null,
    homeDir = homedir(),
    instanceId = null,
    listProjects = null,
    listThreads = null,
    model = 'gemini-4-neon',
    now = Date.now(),
    projectId: explicitProjectId = null,
    t3Home = null,
    thoughtLevel = 'high',
  } = {}
) {
  const plan = buildEphemeralOpsWorkerPlan(spec, { cwd, now });
  if (env?.LOCAL_CI_EPHEMERAL_WORKERS === '0') {
    return {
      action: 'disabled',
      clientRequestId: plan.clientRequestId,
      deduped: false,
      error: null,
      link: null,
      ok: false,
      reason: 'disabled',
      spawned: false,
      threadId: null,
      title: plan.title,
    };
  }

  const existingEvents = Array.isArray(events)
    ? events
    : common
      ? readLocalCiEvents(common)
      : [];
  if (isEphemeralWorkerInCooldown(existingEvents, plan, now)) {
    return {
      action: 'skipped',
      clientRequestId: plan.clientRequestId,
      deduped: true,
      error: null,
      link: null,
      ok: true,
      reason: 'cooldown',
      spawned: false,
      threadId: null,
      title: plan.title,
    };
  }

  const mcpOpts = {
    cwd,
    env,
    homeDir,
    label: `local-ci-ephemeral-${plan.kind}`,
    t3Home,
  };

  let projectId = filled(explicitProjectId) ? explicitProjectId.trim() : null;
  let matchedProject = null;
  if (!projectId) {
    try {
      let projects = [];
      if (typeof listProjects === 'function') {
        projects = await listProjects();
      } else {
        const projResults = await callLocalMcp(
          [['t3_project_list', { limit: 100 }]],
          mcpOpts
        );
        if (!isMcpCallResultOk(projResults, 0, 't3_project_list')) {
          return {
            action: 'fallback',
            clientRequestId: plan.clientRequestId,
            deduped: false,
            error: projResults?.[0]?.error || 't3_project_list failed',
            link: null,
            ok: false,
            reason: 'mcp-unreachable',
            spawned: false,
            threadId: null,
            title: plan.title,
          };
        }
        const payload = extractMcpToolPayload(projResults[0]?.result);
        projects = Array.isArray(payload?.projects)
          ? payload.projects
          : Array.isArray(payload)
            ? payload
            : [];
      }
      const cwdPaths = canonicalPathCandidates(cwd);
      matchedProject =
        projects.find((proj) => {
          if (!proj?.workspaceRoot || proj.deletedAt) return false;
          for (const candidate of canonicalPathCandidates(proj.workspaceRoot)) {
            if (cwdPaths.has(candidate)) return true;
          }
          return false;
        }) ?? null;
      projectId = matchedProject?.id ? String(matchedProject.id) : null;
    } catch (error) {
      return {
        action: 'fallback',
        clientRequestId: plan.clientRequestId,
        deduped: false,
        error: error instanceof Error ? error.message : String(error),
        link: null,
        ok: false,
        reason: 'mcp-unreachable',
        spawned: false,
        threadId: null,
        title: plan.title,
      };
    }
  }

  if (!projectId) {
    return {
      action: 'fallback',
      clientRequestId: plan.clientRequestId,
      deduped: false,
      error: `Project is not registered in local T3 Code server: ${resolve(cwd)}`,
      link: null,
      ok: false,
      reason: 'project-not-registered',
      spawned: false,
      threadId: null,
      title: plan.title,
    };
  }

  try {
    let activeThreads = [];
    if (typeof listThreads === 'function') {
      activeThreads = await listThreads(projectId);
    } else {
      const listResults = await callLocalMcp(
        [
          [
            't3_thread_list',
            {
              includeSubagents: false,
              limit: 100,
              projectId,
              settled: false,
            },
          ],
        ],
        mcpOpts
      );
      if (!isMcpCallResultOk(listResults, 0, 't3_thread_list')) {
        return {
          action: 'fallback',
          clientRequestId: plan.clientRequestId,
          deduped: false,
          error: listResults?.[0]?.error || 't3_thread_list failed',
          link: null,
          ok: false,
          reason: 'mcp-unreachable',
          spawned: false,
          threadId: null,
          title: plan.title,
        };
      }
      const listPayload = extractMcpToolPayload(listResults[0]?.result);
      activeThreads = Array.isArray(listPayload?.threads)
        ? listPayload.threads
        : Array.isArray(listPayload)
          ? listPayload
          : [];
    }

    const existing = findMatchingActiveEphemeralThread(activeThreads, plan);
    if (existing) {
      return {
        action: 'deduped',
        clientRequestId: plan.clientRequestId,
        deduped: true,
        error: null,
        existingThreadId: existing.threadId ?? null,
        link: existing.link ?? null,
        ok: true,
        reason: 'already-active',
        spawned: false,
        threadId: existing.threadId ?? null,
        title: existing.title ?? plan.title,
      };
    }

    const resolvedInstanceId =
      (filled(instanceId) ? instanceId.trim() : null) ||
      readActiveAntigravityInstanceId({ env, homeDir }) ||
      (filled(matchedProject?.defaultModelSelection?.instanceId)
        ? matchedProject.defaultModelSelection.instanceId.trim()
        : null) ||
      'antigravity';

    const launchArgs = {
      clientRequestId: plan.clientRequestId,
      interactionMode: 'default',
      message: plan.prompt,
      modelSelection: {
        instanceId: resolvedInstanceId,
        model,
        options: { thought_level: thoughtLevel },
      },
      projectId,
      runtimeMode: 'full-access',
      title: plan.title,
      workspaceStrategy: {
        baseRef: 'origin/next',
        branch: plan.branch,
        startFromOrigin: true,
        type: 'worktree',
      },
    };

    const launchResults = await callLocalMcp(
      [['t3_thread_launch', launchArgs]],
      mcpOpts
    );
    if (!isMcpCallResultOk(launchResults, 0, 't3_thread_launch')) {
      return {
        action: 'fallback',
        clientRequestId: plan.clientRequestId,
        deduped: false,
        error: launchResults?.[0]?.error || 't3_thread_launch failed',
        link: null,
        ok: false,
        reason: 'launch-failed',
        spawned: false,
        threadId: null,
        title: plan.title,
      };
    }

    const launchPayload = extractMcpToolPayload(launchResults[0]?.result);
    const threadId =
      launchPayload?.threadId ??
      launchPayload?.id ??
      launchPayload?.thread?.threadId ??
      null;
    const link = launchPayload?.link ?? launchPayload?.thread?.link ?? null;

    if (common) {
      recordEphemeralWorkerEvent(common, {
        at: new Date(now).toISOString(),
        clientRequestId: plan.clientRequestId,
        ...(filled(spec?.culprit) ? { culprit: spec.culprit.trim() } : {}),
        fingerprint: plan.fingerprint,
        kind: 'ephemeral-worker',
        ...(link ? { link } : {}),
        spawned: true,
        ...(plan.step ? { step: plan.step } : {}),
        ...(threadId ? { threadId } : {}),
        ...(filled(spec?.tip) ? { tip: spec.tip.trim() } : {}),
        title: plan.title,
        wake: false,
        workerKind: plan.kind,
      });
    }

    return {
      action: 'spawned',
      clientRequestId: plan.clientRequestId,
      deduped: false,
      error: null,
      link,
      ok: true,
      reason: null,
      spawned: true,
      threadId,
      title: plan.title,
    };
  } catch (error) {
    return {
      action: 'fallback',
      clientRequestId: plan.clientRequestId,
      deduped: false,
      error: error instanceof Error ? error.message : String(error),
      link: null,
      ok: false,
      reason: 'mcp-unreachable',
      spawned: false,
      threadId: null,
      title: plan.title,
    };
  }
}

export async function dispatchCiRunEphemeralWorkers({
  callLocalMcp = callLocalT3McpTools,
  common = null,
  cwd = process.cwd(),
  emittedEvents = [],
  env = process.env,
  homeDir = homedir(),
  instanceId = null,
  listProjects = null,
  listThreads = null,
  log = (msg) => console.info(msg),
  maxRedPerRun = MAX_EPHEMERAL_RED_WORKERS_PER_RUN,
  now = Date.now(),
  projectId = null,
  t3Home = null,
} = {}) {
  const byStep = new Map();
  const releases = [];

  for (const item of Array.isArray(emittedEvents) ? emittedEvents : []) {
    const event = item?.event ?? item;
    const rawWake =
      item && typeof item === 'object' && 'rawWake' in item
        ? Boolean(item.rawWake)
        : Boolean(event?.wake);
    if (
      !event ||
      event.dry ||
      event.offNext ||
      event.known ||
      event.leftToMain
    ) {
      continue;
    }
    if (event.kind === 'flake' && filled(event.step)) {
      byStep.set(event.step, {
        event,
        kind: 'flake',
        shouldSpawn: rawWake,
      });
    } else if (event.kind === 'red' && filled(event.step)) {
      const prev = byStep.get(event.step);
      if (prev?.kind === 'flake') continue;
      byStep.set(event.step, {
        event: prev ? { ...prev.event, ...event } : event,
        kind: 'red',
        shouldSpawn: Boolean(prev?.shouldSpawn || rawWake),
      });
    } else if (event.kind === 'release' && rawWake) {
      releases.push(event);
    }
  }

  const redTargets = [...byStep.values()]
    .filter((entry) => entry.kind === 'red' && entry.shouldSpawn)
    .toSorted((a, b) => {
      const aBig =
        (Array.isArray(a.event.failures) ? a.event.failures.length : 0) >= 3 &&
        Boolean(a.event.culprit);
      const bBig =
        (Array.isArray(b.event.failures) ? b.event.failures.length : 0) >= 3 &&
        Boolean(b.event.culprit);
      if (aBig !== bBig) return aBig ? -1 : 1;
      return String(a.event.step).localeCompare(String(b.event.step));
    })
    .slice(0, Math.max(0, maxRedPerRun));

  const flakeTargets = [...byStep.values()].filter(
    (entry) => entry.kind === 'flake' && entry.shouldSpawn
  );

  const specs = [
    ...redTargets.map(({ event }) => ({
      author: event.author,
      culprit: event.culprit,
      failures: event.failures,
      kind: 'red',
      log: event.log,
      privateTip: event.privateTip,
      range: event.range,
      results: event.results,
      session: event.session,
      step: event.step,
      subject: event.subject,
      tip: event.tip,
    })),
    ...flakeTargets.map(({ event }) => ({
      failures: event.failures,
      kind: 'flake',
      load: event.load,
      loaded: event.loaded,
      log: event.log,
      results: event.results,
      step: event.step,
      tip: event.tip,
    })),
    ...releases.map((event) => ({
      green: event.green ?? event.tip,
      kind: 'beta-release',
      mode: event.mode ?? 'manual',
      reason: event.reason ?? null,
      tip: event.tip ?? null,
      why: event.why ?? null,
    })),
  ];

  const results = [];
  for (const spec of specs) {
    const res = await spawnEphemeralOpsWorker(spec, {
      callLocalMcp,
      common,
      cwd,
      env,
      homeDir,
      instanceId,
      listProjects,
      listThreads,
      now,
      projectId,
      t3Home,
    });
    results.push({ res, spec });
    if (res.spawned) {
      log(
        `[local-ci] spawned ephemeral worker "${res.title}" (${res.threadId ?? res.clientRequestId})`
      );
    } else if (res.deduped) {
      log(
        `[local-ci] skipped duplicate ephemeral worker "${res.title}" (${res.reason})`
      );
    } else if (!res.ok) {
      log(
        `[local-ci] ephemeral worker fallback for "${res.title}": ${res.error ?? res.reason}`
      );
    }
  }
  return results;
}

const clearFrictionWakeIfHandled = (common, id, workerThreadId) => {
  const { events: eventsPath, home } = localCiFiles(common);
  if (!existsSync(eventsPath)) return;
  withDirLock(join(home, 'events.lock'), () => {
    const rawLines = readFileSync(eventsPath, 'utf-8')
      .split('\n')
      .filter(Boolean);
    let updated = false;
    for (let i = rawLines.length - 1; i >= 0; i -= 1) {
      let parsed;
      try {
        parsed = JSON.parse(rawLines[i]);
      } catch {
        continue;
      }
      if (parsed.kind === 'friction' && parsed.id === id && parsed.wake) {
        rawLines[i] = JSON.stringify({
          ...parsed,
          ephemeralHandled: true,
          wake: false,
          ...(workerThreadId ? { workerThreadId } : {}),
        });
        updated = true;
        break;
      }
    }
    if (updated) {
      const tmpPath = `${eventsPath}.${process.pid}.${Date.now()}.tmp`;
      writeFileSync(tmpPath, `${rawLines.join('\n')}\n`);
      renameSync(tmpPath, eventsPath);
    }
  });
};

export async function runFrictionWithEphemeralWorker({
  args = [],
  callLocalMcp = callLocalT3McpTools,
  common,
  cwd = process.cwd(),
  env = process.env,
  homeDir = homedir(),
  input = () => readFileSync(0, 'utf-8'),
  instanceId = null,
  listProjects = null,
  listThreads = null,
  log = (msg) => console.info(msg),
  now = Date.now(),
  projectId = null,
  t3Home = null,
} = {}) {
  const beforeLen = readLocalCiEvents(common).length;
  const code = frictionCommand(common, args, input);
  if (code !== 0) return { code, spawned: [] };
  const sub = args[0];
  if (sub !== 'add' && sub !== 'add-agent') {
    return { code, spawned: [] };
  }
  const added = readLocalCiEvents(common).slice(beforeLen);
  const spawned = [];
  for (const ev of added) {
    if (ev.kind === 'friction-agent') {
      const res = await spawnEphemeralOpsWorker(
        {
          category: ev.category ?? 'tooling',
          detail: ev.detail,
          id: ev.id,
          kind: 'friction',
          sig: ev.sig,
          waiters: ev.waiters,
        },
        {
          callLocalMcp,
          common,
          cwd,
          env,
          homeDir,
          instanceId,
          listProjects,
          listThreads,
          now,
          projectId,
          t3Home,
        }
      );
      spawned.push(res);
      if (!res.ok) {
        log(
          `[local-ci] ephemeral friction worker fallback for "${res.title}": ${res.error ?? res.reason}`
        );
      }
    } else if (ev.kind === 'friction') {
      const res = await spawnEphemeralOpsWorker(
        {
          category: 'zbot',
          from: ev.from,
          id: ev.id,
          kind: 'friction',
          lines: ev.lines,
          sig: ev.id,
        },
        {
          callLocalMcp,
          common,
          cwd,
          env,
          homeDir,
          instanceId,
          listProjects,
          listThreads,
          now,
          projectId,
          t3Home,
        }
      );
      spawned.push(res);
      if (res.ok) {
        clearFrictionWakeIfHandled(common, ev.id, res.threadId);
      } else {
        log(
          `[local-ci] ephemeral friction worker fallback for "${res.title}": ${res.error ?? res.reason}`
        );
      }
    }
  }
  return { code, spawned };
}
