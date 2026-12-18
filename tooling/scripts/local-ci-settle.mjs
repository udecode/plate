// Thread settle-check evaluation, local T3 MCP bridge, direct green settle
// sweep, and operator wake CLI handlers for Local CI.
import { execFile, spawnSync } from 'node:child_process';
import {
  accessSync,
  constants as fsConstants,
  existsSync,
  readFileSync,
  statSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { delimiter as pathDelimiter, join, resolve } from 'node:path';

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

const MCP_PROTOCOL_VERSION = '2025-06-18';
const T3_SHOW_TIMEOUT_MS = 15_000;
const T3_LIST_TIMEOUT_MS = 15_000;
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
    t3Home = null,
    timeoutMs = T3_AUTH_TIMEOUT_MS,
  } = {}
) => {
  const binOpts = { env, homeDir, t3Home };
  const bin = resolveLocalT3Bin(binOpts);
  const childEnv = buildLocalT3ChildEnv(binOpts);
  return new Promise((resolvePromise, rejectPromise) => {
    execFile(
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

    const results = [];
    for (const [tool, args] of list) {
      const reqId = nextId;
      nextId += 1;
      try {
        const replies = await postMcp({
          id: reqId,
          jsonrpc: '2.0',
          method: 'tools/call',
          params: { arguments: args, name: tool },
        });
        const envReply = replies.find((entry) => entry?.id === reqId);
        const ok = Boolean(
          envReply && !envReply.error && envReply.result?.isError !== true
        );
        const error = ok
          ? null
          : envReply?.error
            ? (envReply.error.message ?? JSON.stringify(envReply.error))
            : envReply?.result?.isError === true
              ? 'MCP tool returned isError'
              : 'Missing MCP tool response';
        results.push({
          args,
          error,
          ok,
          result: envReply?.result ?? null,
          tool,
        });
      } catch (error) {
        results.push({
          args,
          error: error instanceof Error ? error.message : String(error),
          ok: false,
          result: null,
          tool,
        });
      }
    }
    return results;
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
        ['auth', 'session', 'revoke', '--base-dir', baseDir, sessionIdToRevoke],
        { cwd, env, homeDir, t3Home, timeoutMs: T3_AUTH_TIMEOUT_MS }
      ).catch(() => {});
    }
  }
}

const listLocalT3ProjectThreads = (
  projectRoot,
  { env = process.env, homeDir = homedir(), t3Home = null } = {}
) => {
  const binOpts = { env, homeDir, t3Home };
  const bin = resolveLocalT3Bin(binOpts);
  const res = spawnSync(
    bin,
    ['thread', 'list', '--project', projectRoot, '--json'],
    {
      encoding: 'utf-8',
      env: buildLocalT3ChildEnv(binOpts),
      maxBuffer: 32 << 20,
      timeout: T3_LIST_TIMEOUT_MS,
    }
  );
  if (res.status !== 0) {
    throw new Error(
      `t3 thread list failed: ${res.error?.message ?? (res.stderr || res.stdout).trim()}`
    );
  }
  const parsed = JSON.parse(res.stdout || '[]');
  return Array.isArray(parsed) ? parsed : (parsed.threads ?? []);
};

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
