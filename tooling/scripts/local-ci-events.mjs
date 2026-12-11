// Local CI keeps its state and events in the clone's git common directory, so
// every worktree of the clone, the beta release job's included, reads one copy.
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

import { PLATEJS_TEST_SHARDS } from './platejs-test-shards.mjs';
import { PLITE_BROWSER_SHARDS } from './plite-browser-shards.mjs';
import { PLITEJS_TEST_SHARDS } from './plitejs-test-shards.mjs';
import { failureFile } from './step-failures.mjs';
import { TEST_SLOW_SHARDS } from './test-slow-shards.mjs';

export const FULL_RUN_HOUR = 4;
export const PERF_STEP = 'cross-editor-perf-gate';
export const PERF_RUN_HOUR = 3;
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

export const localCiFiles = (gitCommonDir) => {
  const home = join(gitCommonDir, 'plate-local-ci');
  return {
    deployState: join(home, 'deploy-state.json'),
    events: join(home, 'events.jsonl'),
    home,
    opsState: join(home, 'ops-state.json'),
    state: join(home, 'state.json'),
  };
};

export const readLocalCiState = (gitCommonDir) => {
  const { state } = localCiFiles(gitCommonDir);
  return existsSync(state) ? JSON.parse(readFileSync(state, 'utf-8')) : {};
};

export const asPlainObject = (value) =>
  value && typeof value === 'object' && !Array.isArray(value) ? value : {};

export const writeJsonAtomic = (filePath, value) => {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.${randomUUID().slice(0, 8)}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(tmp, filePath);
};

export const readJsonSafe = (filePath, fallback = null) => {
  if (!existsSync(filePath)) return fallback;
  try {
    return JSON.parse(readFileSync(filePath, 'utf-8'));
  } catch {
    return fallback;
  }
};

export const isGitAncestor = (cwd, ancestor, descendant, gitArgs = []) => {
  if (!ancestor || !descendant) return false;
  if (ancestor === descendant) return true;
  return (
    spawnSync(
      'git',
      [...gitArgs, 'merge-base', '--is-ancestor', ancestor, descendant],
      { cwd }
    ).status === 0
  );
};

// Moves a shared last-green ref forward only, so a run on an older tip
// never takes it back.
export const pushGreenRef = (root, ref, tip) => {
  if (!root || !ref || !tip) return false;
  const runGit = (args) =>
    spawnSync('git', args, {
      cwd: root,
      encoding: 'utf-8',
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      maxBuffer: 64 << 20,
      timeout: 30_000,
    });
  const lsRemote = runGit(['ls-remote', 'origin', ref]);
  if (lsRemote.status !== 0) {
    const detail = (lsRemote.stderr || lsRemote.stdout || '')
      .trim()
      .split('\n')[0];
    console.error(
      `[local-ci] failed to read ${ref}: ${detail || `exit ${lsRemote.status}`}`
    );
    return false;
  }
  const remote = lsRemote.stdout.split('\t')[0]?.trim() || '';
  if (remote === tip) return true;
  if (remote) {
    const fetched = runGit(['fetch', '--quiet', 'origin', ref]);
    if (fetched.status !== 0) {
      const detail = (fetched.stderr || fetched.stdout || '')
        .trim()
        .split('\n')[0];
      console.error(
        `[local-ci] failed to fetch ${ref}: ${detail || `exit ${fetched.status}`}`
      );
      return false;
    }
    if (runGit(['merge-base', '--is-ancestor', remote, tip]).status !== 0) {
      return false;
    }
  }
  const pushed = runGit([
    'push',
    '--quiet',
    `--force-with-lease=${ref}:${remote}`,
    'origin',
    `${tip}:${ref}`,
  ]);
  if (pushed.status !== 0) {
    const detail = (pushed.stderr || pushed.stdout || '').trim().split('\n')[0];
    console.error(
      `[local-ci] failed to push ${ref} (${tip.slice(0, 10)}): ${detail || `exit ${pushed.status}`}`
    );
    return false;
  }
  return true;
};

const DEPLOY_HISTORY_LIMIT = 80;

export const readLocalCiDeployState = (gitCommonDir) => {
  const { deployState, state } = localCiFiles(gitCommonDir);
  const dedicated = asPlainObject(readJsonSafe(deployState));
  const legacy = asPlainObject(readJsonSafe(state));
  return {
    deployed: {
      ...asPlainObject(legacy.deployed),
      ...asPlainObject(dedicated.deployed),
    },
    deployedAt: { ...asPlainObject(dedicated.deployedAt) },
    deployedPublic: { ...asPlainObject(dedicated.deployedPublic) },
    history: Array.isArray(dedicated.history) ? [...dedicated.history] : [],
    lastRunAt:
      typeof dedicated.lastRunAt === 'string' ? dedicated.lastRunAt : null,
    wwwCheckedTip:
      typeof dedicated.wwwCheckedTip === 'string'
        ? dedicated.wwwCheckedTip
        : null,
    wwwGreenTip:
      typeof dedicated.wwwGreenTip === 'string' ? dedicated.wwwGreenTip : null,
  };
};

export const writeLocalCiDeployState = (gitCommonDir, next) => {
  const { deployState } = localCiFiles(gitCommonDir);
  writeJsonAtomic(deployState, next);
};

export const recordDeployAttempt = (prevState, entry) => {
  const deployed = { ...prevState?.deployed };
  const deployedAt = { ...prevState?.deployedAt };
  const deployedPublic = { ...prevState?.deployedPublic };
  if (entry.ok && entry.name && entry.commitSha) {
    deployed[entry.name] = entry.commitSha;
    deployedAt[entry.name] = entry.at;
    if (entry.publicSha) {
      deployedPublic[entry.name] = entry.publicSha;
    }
  }
  const history = [...(prevState?.history ?? []), entry].slice(
    -DEPLOY_HISTORY_LIMIT
  );
  return {
    deployed,
    deployedAt,
    deployedPublic,
    history,
    lastRunAt: entry.at,
    wwwCheckedTip:
      typeof prevState?.wwwCheckedTip === 'string'
        ? prevState.wwwCheckedTip
        : null,
    wwwGreenTip:
      typeof prevState?.wwwGreenTip === 'string' ? prevState.wwwGreenTip : null,
  };
};

export const readLocalCiOpsState = (gitCommonDir) => {
  const { opsState, state } = localCiFiles(gitCommonDir);
  const dedicated = asPlainObject(readJsonSafe(opsState));
  const legacy = asPlainObject(readJsonSafe(state));
  return {
    lastRunAt:
      typeof dedicated.lastRunAt === 'string' ? dedicated.lastRunAt : null,
    templateSync: {
      ...asPlainObject(legacy.templateSync),
      ...asPlainObject(dedicated.templateSync),
    },
  };
};

export const writeLocalCiOpsState = (gitCommonDir, next) => {
  const { opsState } = localCiFiles(gitCommonDir);
  writeJsonAtomic(opsState, next);
};

export const readLocalCiEventsWithLines = (gitCommonDir) => {
  const { events } = localCiFiles(gitCommonDir);
  if (!existsSync(events)) return [];
  const rows = [];
  let lineNumber = 0;
  for (const raw of readFileSync(events, 'utf-8').split('\n')) {
    if (!raw) continue;
    lineNumber += 1;
    rows.push({ ...JSON.parse(raw), line: lineNumber });
  }
  return rows;
};

export const readLocalCiEvents = (gitCommonDir) => {
  const { events } = localCiFiles(gitCommonDir);
  return existsSync(events)
    ? readFileSync(events, 'utf-8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : [];
};

export const appendLocalCiEvent = (gitCommonDir, event) => {
  const { home, events } = localCiFiles(gitCommonDir);
  mkdirSync(home, { recursive: true });
  const line = { at: new Date().toISOString(), ...event };
  appendFileSync(events, `${JSON.stringify(line)}\n`);
  return line;
};

export const pidAlive = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

export const sleepSync = (ms) => {
  if (ms <= 0) return;
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

const OWNER_FILE = 'owner.json';
const ORPHAN_LOCK_AGE_MS = 5000;
const STALE_RECLAIM_AGE_MS = 10_000;

const readLockOwner = (lockDir) => {
  try {
    const parsed = JSON.parse(readFileSync(join(lockDir, OWNER_FILE), 'utf-8'));
    if (parsed && typeof parsed === 'object') {
      const pid = Number(parsed.pid);
      if (Number.isInteger(pid) && pid > 0) {
        return {
          atMs: Date.parse(parsed.at ?? ''),
          pid,
          token:
            typeof parsed.token === 'string' && parsed.token.trim()
              ? parsed.token.trim()
              : null,
        };
      }
    }
  } catch {
    // Fall back to legacy pid file when owner.json is absent.
  }
  try {
    const raw = readFileSync(join(lockDir, 'pid'), 'utf-8').trim();
    if (raw) {
      const pid = Number(raw);
      if (Number.isInteger(pid) && pid > 0) {
        return { atMs: Number.NaN, pid, token: null };
      }
    }
  } catch {
    // Contender has not finished publishing owner metadata yet, or lock vanished.
  }
  return null;
};

const readLockMtimeMs = (lockDir) => {
  try {
    return statSync(lockDir).mtimeMs;
  } catch {
    return Number.NaN;
  }
};

const isOwnerStale = (owner, lockDir, { nowMs, staleMs }) => {
  if (!owner) return false;
  if (!pidAlive(owner.pid)) return true;
  if (Number.isFinite(staleMs) && staleMs > 0) {
    const refMs = Number.isFinite(owner.atMs)
      ? owner.atMs
      : readLockMtimeMs(lockDir);
    if (Number.isFinite(refMs) && nowMs - refMs >= staleMs) return true;
  }
  return false;
};

const inspectLockDir = (lockDir, { nowMs, staleMs }) => {
  const owner = readLockOwner(lockDir);
  if (owner) {
    return isOwnerStale(owner, lockDir, { nowMs, staleMs })
      ? { holder: owner.pid, owner, state: 'dead' }
      : { holder: owner.pid, owner, state: 'alive' };
  }
  const mtimeMs = readLockMtimeMs(lockDir);
  if (!Number.isFinite(mtimeMs)) {
    return { holder: null, owner: null, state: 'gone' };
  }
  const orphanMs =
    Number.isFinite(staleMs) && staleMs > 0
      ? Math.min(staleMs, ORPHAN_LOCK_AGE_MS)
      : ORPHAN_LOCK_AGE_MS;
  return nowMs - mtimeMs > orphanMs
    ? { holder: null, owner: null, state: 'dead' }
    : { holder: null, owner: null, state: 'initializing' };
};

const writePidFile = (lockDir) => {
  const tmpPid = join(
    lockDir,
    `.pid.${process.pid}.${randomUUID().slice(0, 6)}`
  );
  writeFileSync(tmpPid, String(process.pid));
  renameSync(tmpPid, join(lockDir, 'pid'));
};

const makeOwnerPayload = (nowMs, token) =>
  `${JSON.stringify({
    at: new Date(nowMs).toISOString(),
    pid: process.pid,
    token,
  })}\n`;

const readReclaimOwner = (reclaimDir) => {
  try {
    const parsed = JSON.parse(
      readFileSync(join(reclaimDir, OWNER_FILE), 'utf-8')
    );
    if (
      parsed &&
      typeof parsed === 'object' &&
      Number.isInteger(parsed.pid) &&
      parsed.pid > 0 &&
      typeof parsed.token === 'string' &&
      parsed.token
    ) {
      return { pid: parsed.pid, token: parsed.token };
    }
  } catch {
    // Reclaim dir is initializing or vanished.
  }
  return null;
};

const releaseReclaimDir = (reclaimDir, token) => {
  if (!token) return;
  const owner = readReclaimOwner(reclaimDir);
  if (!owner || owner.token !== token) return;
  rmSync(reclaimDir, { force: true, recursive: true });
};

const publishExclusiveFile = (dir, filename, content) => {
  const tmp = join(dir, `.tmp.${process.pid}.${randomUUID().slice(0, 8)}`);
  writeFileSync(tmp, content);
  try {
    linkSync(tmp, join(dir, filename));
  } finally {
    rmSync(tmp, { force: true });
  }
};

// Serializes lock recovery and release. Never steals reclaimDir from a live PID
// so a paused releaser can never wake up after a timeout and delete a takeover
// owner's lockDir; dead PIDs (!pidAlive) elect one recoverer via linkSync
// O_EXCL monotonic rounds (never unlinking another contender's live claim).
const acquireReclaimDir = (reclaimDir, nowMs) => {
  const token = randomUUID();
  const payload = makeOwnerPayload(nowMs, token);
  let created = false;
  try {
    mkdirSync(reclaimDir);
    created = true;
  } catch (error) {
    if (error?.code !== 'EEXIST') return null;
  }
  if (created) {
    try {
      publishExclusiveFile(reclaimDir, OWNER_FILE, payload);
      return token;
    } catch {
      // Another contender reclaimed or removed reclaimDir before we published.
      return null;
    }
  }
  const owner = readReclaimOwner(reclaimDir);
  if (owner) {
    if (pidAlive(owner.pid)) return null;
    let wonRound = -1;
    for (let round = 0; round < 32; round += 1) {
      const claimName = `.takeover-${owner.token}-${round}`;
      try {
        publishExclusiveFile(reclaimDir, claimName, `${process.pid}\n`);
        wonRound = round;
        break;
      } catch (error) {
        if (error?.code !== 'EEXIST') return null;
        try {
          const claimPid = Number(
            readFileSync(join(reclaimDir, claimName), 'utf-8').trim()
          );
          if (
            Number.isInteger(claimPid) &&
            claimPid > 0 &&
            pidAlive(claimPid)
          ) {
            return null;
          }
        } catch {
          return null;
        }
      }
    }
    if (wonRound < 0) return null;
    try {
      const current = readReclaimOwner(reclaimDir);
      if (!current || current.token !== owner.token || pidAlive(current.pid)) {
        return null;
      }
      const tmp = join(
        reclaimDir,
        `.owner.${process.pid}.${token.slice(0, 8)}.tmp`
      );
      writeFileSync(tmp, payload);
      renameSync(tmp, join(reclaimDir, OWNER_FILE));
      if (readReclaimOwner(reclaimDir)?.token !== token) return null;
      for (let r = 0; r <= wonRound; r += 1) {
        rmSync(join(reclaimDir, `.takeover-${owner.token}-${r}`), {
          force: true,
        });
      }
      return token;
    } catch {
      return null;
    }
  }
  const mtimeMs = readLockMtimeMs(reclaimDir);
  if (Number.isFinite(mtimeMs) && nowMs - mtimeMs > STALE_RECLAIM_AGE_MS) {
    try {
      publishExclusiveFile(reclaimDir, OWNER_FILE, payload);
      return token;
    } catch {
      return null;
    }
  }
  return null;
};

export const releaseLockDir = (lockDir, token) => {
  if (typeof token !== 'string' || !token) return false;
  const pre = readLockOwner(lockDir);
  if (!pre || pre.token !== token) return false;
  const reclaimDir = `${lockDir}.reclaim`;
  let reclaimToken = null;
  for (let i = 0; i < 200; i += 1) {
    reclaimToken = acquireReclaimDir(reclaimDir, Date.now());
    if (reclaimToken) break;
    sleepSync(10);
  }
  if (!reclaimToken) return false;
  try {
    const current = readLockOwner(lockDir);
    if (!current || current.token !== token) return false;
    rmSync(lockDir, { force: true, recursive: true });
    return true;
  } finally {
    releaseReclaimDir(reclaimDir, reclaimToken);
  }
};

// Acquires a directory lock with a unique ownership token, O_EXCL orphan-safe
// owner publishing, and serialized in-place stale takeover so lockDir is never
// vacated while a live owner could still publish or hold its token.
export const tryAcquireLockDir = (lockDir, { nowMs, staleMs = null } = {}) => {
  mkdirSync(dirname(lockDir), { recursive: true });
  const reclaimDir = `${lockDir}.reclaim`;
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const currentNowMs =
      typeof nowMs === 'function'
        ? nowMs()
        : Number.isFinite(nowMs)
          ? nowMs
          : Date.now();
    let created = false;
    try {
      mkdirSync(lockDir);
      created = true;
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
    }
    if (created) {
      const token = randomUUID();
      let published = false;
      try {
        publishExclusiveFile(
          lockDir,
          OWNER_FILE,
          makeOwnerPayload(currentNowMs, token)
        );
        published = true;
        writePidFile(lockDir);
      } catch (error) {
        if (
          !published &&
          (error?.code === 'EEXIST' || error?.code === 'ENOENT')
        ) {
          // A recoverer atomically claimed or removed this orphaned dir before we published.
          const holder = readLockOwner(lockDir)?.pid ?? null;
          return { acquired: false, holder, token: null };
        }
        if (published) releaseLockDir(lockDir, token);
        throw error;
      }
      return { acquired: true, holder: null, token };
    }
    const first = inspectLockDir(lockDir, { nowMs: currentNowMs, staleMs });
    if (first.state === 'alive') {
      return { acquired: false, holder: first.holder, token: null };
    }
    if (first.state === 'gone') continue;
    if (first.state === 'initializing') {
      sleepSync(15);
      continue;
    }
    const reclaimToken = acquireReclaimDir(reclaimDir, currentNowMs);
    if (!reclaimToken) {
      sleepSync(15);
      continue;
    }
    try {
      const current = inspectLockDir(lockDir, { nowMs: currentNowMs, staleMs });
      if (current.state === 'alive') {
        return { acquired: false, holder: current.holder, token: null };
      }
      if (current.state === 'gone') continue;
      if (current.state === 'initializing') {
        sleepSync(15);
        continue;
      }
      const token = randomUUID();
      const payload = makeOwnerPayload(currentNowMs, token);
      if (!current.owner) {
        // Dead orphan with no owner.json yet: race the original creator via linkSync O_EXCL.
        try {
          publishExclusiveFile(lockDir, OWNER_FILE, payload);
        } catch (error) {
          if (error?.code === 'EEXIST') {
            const holder = readLockOwner(lockDir)?.pid ?? null;
            return { acquired: false, holder, token: null };
          }
          continue;
        }
        try {
          writePidFile(lockDir);
        } catch {
          // owner.json already established ownership.
        }
        return { acquired: true, holder: null, token };
      }
      // Dead or stale owner: take over in place under reclaimDir without vacating lockDir.
      const tmpOwner = join(
        lockDir,
        `.owner.${process.pid}.${token.slice(0, 8)}.tmp`
      );
      try {
        writeFileSync(tmpOwner, payload);
        renameSync(tmpOwner, join(lockDir, OWNER_FILE));
        writePidFile(lockDir);
      } catch {
        continue;
      }
      if (readLockOwner(lockDir)?.token === token) {
        return { acquired: true, holder: null, token };
      }
    } finally {
      releaseReclaimDir(reclaimDir, reclaimToken);
    }
  }
  return { acquired: false, holder: null, token: null };
};

export const withDirLock = (
  lockDir,
  fn,
  { staleMs = null, timeoutMs = 5000 } = {}
) => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const attempt = tryAcquireLockDir(lockDir, { staleMs });
    if (attempt.acquired) {
      try {
        return fn();
      } finally {
        releaseLockDir(lockDir, attempt.token);
      }
    }
    if (Date.now() >= deadline) {
      throw new Error(
        `timed out waiting for lock ${lockDir}${attempt.holder ? ` (held by pid ${attempt.holder})` : ''}`
      );
    }
    sleepSync(25);
  }
};

// A step outside check.mjs (Worker deploys and post-beta template syncs).
export const isDeployStep = (step) =>
  typeof step === 'string' &&
  (step.startsWith('deploy-') || step.startsWith('sync-template-'));

export const isPerfStep = (step) => step === PERF_STEP;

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

export const shouldEmitOperatorReload = (
  events,
  tip,
  privateTip = null,
  files = []
) => {
  if (!Array.isArray(files) || files.length === 0) return false;
  const last = events.findLast((event) => event.kind === 'operator-reload');
  if (!last) return true;
  return last.tip !== tip || (privateTip ?? null) !== (last.privateTip ?? null);
};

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
      event.wake === true &&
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

const OUTCOMES = ['fixed', 'issue', 'dropped'];
const FIXED_BY = ['fix', 'same', 'commit'];
const MAX_FAILURES = 2;

const lineOf = (ref) => {
  const match =
    typeof ref === 'string' ? ref.match(/^(.+)-(0|[1-9]\d*)$/u) : null;
  return match ? { id: match[1], n: Number(match[2]) } : null;
};
const opensItem = (verdict) =>
  verdict.outcome === 'fixed' && verdict.commit === undefined;
const filled = (value) => typeof value === 'string' && value.trim() !== '';
const agentFrictionId = (sig) =>
  `agent-${createHash('sha1').update(sig).digest('hex').slice(0, 10)}`;

export const frictionQueue = (events) => {
  const reports = new Map();
  const judged = new Set();
  const items = new Map();
  const agentItems = new Map();
  const history = [];
  for (const event of events) {
    if (event.kind === 'friction' && !reports.has(event.id)) {
      reports.set(event.id, event);
    } else if (event.kind === 'friction-agent' && !agentItems.has(event.id)) {
      agentItems.set(event.id, {
        at: event.at,
        closed: null,
        detail: event.detail,
        id: event.id,
        kind: event.category ?? 'tooling',
        sig: event.sig,
        waiters: [
          ...new Set(Array.isArray(event.waiters) ? event.waiters : []),
        ],
      });
    } else if (
      event.kind === 'friction-waiter' &&
      agentItems.has(event.item) &&
      filled(event.threadId)
    ) {
      const entry = agentItems.get(event.item);
      if (!entry.closed && !entry.waiters.includes(event.threadId)) {
        entry.waiters.push(event.threadId);
      }
    } else if (event.kind === 'friction-judged') {
      for (const verdict of event.verdicts) {
        const { id, n } = lineOf(verdict.line);
        const report = reports.get(id);
        judged.add(id);
        const entry = {
          at: event.at,
          from: report?.from,
          text: report?.lines[n],
          ...verdict,
        };
        history.push(entry);
        if (opensItem(verdict)) {
          items.set(verdict.line, {
            entry,
            failures: 0,
            fix: verdict.fix ?? items.get(verdict.same)?.fix,
            running: false,
          });
        }
      }
    } else if (event.kind === 'friction-done' && agentItems.has(event.item)) {
      const entry = agentItems.get(event.item);
      entry.closed = event.commit
        ? { commit: event.commit }
        : event.issue
          ? { issue: event.issue }
          : { reason: event.reason };
    } else if (event.kind?.startsWith('friction-') && items.has(event.item)) {
      const item = items.get(event.item);
      item.running = event.kind === 'friction-start';
      if (event.kind === 'friction-failed') item.failures += 1;
      if (event.kind === 'friction-done') {
        item.closed = event.commit
          ? { commit: event.commit }
          : event.issue
            ? { issue: event.issue }
            : event.reason
              ? { reason: event.reason }
              : { task: event.task };
      }
    }
  }
  for (const item of items.values()) {
    const target = items.get(item.entry.same);
    const propagated = target?.closed?.issue
      ? { issue: target.closed.issue }
      : target?.closed?.reason
        ? { reason: target.closed.reason }
        : target?.closed?.task
          ? { task: target.closed.task }
          : null;
    if (!item.closed && propagated) {
      item.closed = propagated;
    }
    if (item.closed) Object.assign(item.entry, item.closed);
    item.state = item.closed
      ? 'closed'
      : target && !target.closed
        ? 'waiting'
        : item.failures >= MAX_FAILURES
          ? 'stuck'
          : 'open';
  }
  const inState = (state) =>
    [...items.values()]
      .filter((item) => item.state === state)
      .map((item) => ({
        ...(item.entry.same === undefined
          ? {}
          : {
              after: items.get(item.entry.same).closed?.commit,
              same: item.entry.same,
            }),
        failures: item.failures,
        fix: item.fix,
        from: item.entry.from,
        id: item.entry.line,
        line: item.entry.text,
        running: item.running,
      }));
  const agentOpen = [...agentItems.values()]
    .filter((entry) => !entry.closed)
    .map(({ at, detail, id, kind, sig, waiters }) => ({
      at,
      detail,
      id,
      kind,
      sig,
      waiters: [...waiters],
    }));
  return {
    agentOpen,
    history,
    open: inState('open'),
    stuck: inState('stuck'),
    unjudged: [...reports.values()].filter((report) => !judged.has(report.id)),
    waiting: inState('waiting'),
  };
};

const outcomeError = (verdict, items) => {
  if (!OUTCOMES.includes(verdict.outcome)) {
    return `the outcome is ${OUTCOMES.join(', ')}`;
  }
  if (verdict.outcome === 'issue') {
    return filled(verdict.issue) ? null : 'an issue outcome names its issue';
  }
  if (verdict.outcome === 'dropped') {
    return filled(verdict.reason) ? null : 'a dropped line names its reason';
  }
  const given = FIXED_BY.filter((key) => verdict[key] !== undefined);
  if (given.length !== 1 || !filled(verdict[given[0]])) {
    return 'a fixed line names exactly one of fix, same or commit';
  }
  return given[0] === 'same' && !items.has(verdict.same)
    ? `same names ${verdict.same}, which opened no fix item`
    : null;
};

const verdictsError = (events, verdicts) => {
  if (!Array.isArray(verdicts) || verdicts.length === 0) {
    return 'verdicts holds no verdict';
  }
  const queue = frictionQueue(events);
  const waiting = new Map(queue.unjudged.map((report) => [report.id, report]));
  const items = new Set(
    queue.history.filter(opensItem).map((entry) => entry.line)
  );
  const seen = new Set();
  for (const verdict of verdicts) {
    const ref = lineOf(verdict?.line);
    const report = ref && waiting.get(ref.id);
    if (!report || ref.n >= report.lines.length) {
      return `${verdict?.line} is no line of an unjudged friction report`;
    }
    if (seen.has(verdict.line)) return `${verdict.line} has two outcomes`;
    seen.add(verdict.line);
    const error = outcomeError(verdict, items);
    if (error) return `${verdict.line}: ${error}`;
    if (opensItem(verdict)) items.add(verdict.line);
  }
  for (const id of new Set([...seen].map((ref) => lineOf(ref).id))) {
    const missing = waiting
      .get(id)
      .lines.findIndex((_, n) => !seen.has(`${id}-${n}`));
    if (missing !== -1) return `${id}-${missing} has no outcome`;
  }
  return null;
};

const reportError = (report) =>
  !filled(report?.id) || !filled(report?.from)
    ? 'a report names its id and from'
    : !Array.isArray(report.lines) ||
        report.lines.length === 0 ||
        !report.lines.every(filled)
      ? 'a report holds one or more lines'
      : null;

const FRICTION_USAGE = `Usage: node tooling/scripts/local-ci.mjs friction <command>
  add        queue one zbot session's report, read as JSON from stdin:
             {"id": "<report id>", "from": "<where>", "lines": ["<what | fix>"]}
             a report id already queued adds nothing
  add-agent  persist an agent FRICTION ping from stdin JSON:
             {"sig": "<signature>", "kind": "<tooling|skill|pstack|t3>", "detail": "<text>", "blocking"?: "<threadId>"}
             deduplicates open signatures and records blocking waiter threadIds
  list       print the queue as JSON: unjudged reports, open, waiting, stuck,
             agentOpen items, and every verdict
  next       print the first open fix item and counts of unjudged, stuck, and
             agentOpen items
  judged     record the verdicts JSON read from stdin
  start      --item <id>   a fix agent starts on an open item
  failed     --item <id>   the fix agent ended and left its item open
  done       --item <id> (--commit <sha> | --issue <ref> | --reason <text>)   close the item`;

const FLAGS = {
  done: { need: ['--item'], one: ['--commit', '--issue', '--reason'] },
  failed: { need: ['--item'] },
  start: { need: ['--item'] },
};

const readFlags = (args, { need = [], one = [] }) => {
  const values = {};
  for (let at = 0; at < args.length; at += 2) {
    const [name, value] = [args[at], args[at + 1]];
    if (![...need, ...one].includes(name) || name in values) return null;
    if (!value?.trim() || value.startsWith('--')) return null;
    values[name] = value.trim();
  }
  return need.every((name) => name in values) ? values : null;
};

const readStdin = (input) => {
  try {
    return { value: JSON.parse(input()) };
  } catch (error) {
    return { error: `stdin is not JSON: ${error.message}` };
  }
};

const agentFrictionError = (report) =>
  !filled(report?.sig) || !filled(report?.detail)
    ? 'an agent friction report names its sig and detail'
    : report.kind !== undefined && !filled(report.kind)
      ? 'kind must be non-empty when given'
      : report.blocking !== undefined && !filled(report.blocking)
        ? 'blocking must be a non-empty threadId when given'
        : null;

export const frictionCommand = (gitCommonDir, [command, ...args], input) => {
  const refuse = (why) => {
    console.error(
      why ? `[local-ci] friction ${command}: ${why}` : FRICTION_USAGE
    );
    return 1;
  };
  if (command === 'list' || command === 'next') {
    if (args.length > 0) return refuse();
    const queue = frictionQueue(readLocalCiEvents(gitCommonDir));
    console.info(
      command === 'list'
        ? JSON.stringify(queue, null, 2)
        : JSON.stringify({
            agentOpen: queue.agentOpen.length,
            item: queue.open[0] ?? null,
            stuck: queue.stuck.length,
            unjudged: queue.unjudged.length,
          })
    );
    return 0;
  }
  const { home } = localCiFiles(gitCommonDir);
  return withDirLock(join(home, 'events.lock'), () => {
    if (command === 'add' || command === 'add-agent' || command === 'judged') {
      if (args.length > 0) return refuse();
      const { error, value } = readStdin(input);
      if (error) return refuse(error);
      const events = readLocalCiEvents(gitCommonDir);
      if (command === 'judged') {
        const why = verdictsError(events, value?.verdicts);
        if (why) return refuse(why);
        appendLocalCiEvent(gitCommonDir, {
          kind: 'friction-judged',
          verdicts: value.verdicts,
        });
        console.info(
          `[local-ci] friction judged ${value.verdicts.length} line(s)`
        );
        return 0;
      }
      if (command === 'add-agent') {
        const why = agentFrictionError(value);
        if (why) return refuse(why);
        const sig = value.sig.trim();
        const blocking = value.blocking?.trim() || null;
        const queue = frictionQueue(events);
        const existing = queue.agentOpen.find((entry) => entry.sig === sig);
        if (existing) {
          const waiters = [...existing.waiters];
          if (blocking && !waiters.includes(blocking)) {
            appendLocalCiEvent(gitCommonDir, {
              item: existing.id,
              kind: 'friction-waiter',
              threadId: blocking,
            });
            waiters.push(blocking);
          }
          console.info(
            JSON.stringify({ action: 'deduped', id: existing.id, waiters })
          );
          return 0;
        }
        const id = agentFrictionId(sig);
        const waiters = blocking ? [blocking] : [];
        appendLocalCiEvent(gitCommonDir, {
          category: value.kind?.trim() || 'tooling',
          detail: value.detail.trim(),
          id,
          kind: 'friction-agent',
          sig,
          waiters,
          wake: false,
        });
        console.info(JSON.stringify({ action: 'opened', id, waiters }));
        return 0;
      }
      const why = reportError(value);
      if (why) return refuse(why);
      const id = value.id.trim();
      if (
        events.some((event) => event.kind === 'friction' && event.id === id)
      ) {
        console.info(`[local-ci] friction ${id} is already queued`);
        return 0;
      }
      appendLocalCiEvent(gitCommonDir, {
        from: value.from.trim(),
        id,
        kind: 'friction',
        lines: value.lines.map((line) => line.trim()),
        wake: true,
      });
      console.info(`[local-ci] friction ${id}: ${value.lines.length} line(s)`);
      return 0;
    }
    const queue = frictionQueue(readLocalCiEvents(gitCommonDir));
    const flags = FLAGS[command] && readFlags(args, FLAGS[command]);
    if (!flags) return refuse();
    const id = flags['--item'];
    const open = queue.open.find((item) => item.id === id);
    const stuck = queue.stuck.find((item) => item.id === id);
    const agentItem = queue.agentOpen.find((item) => item.id === id);
    if (command === 'failed' && !open?.running) {
      console.info(`[local-ci] friction ${id} has no running fix to count`);
      return 0;
    }
    if (command === 'start' && !open) {
      return refuse(`${id} is no open friction item`);
    }
    if (command === 'done') {
      if (!open && !stuck && !agentItem) {
        return refuse(`${id} is no open or stuck friction item`);
      }
      const closes = ['--commit', '--issue', '--reason'].filter(
        (flag) => flag in flags
      );
      if (closes.length !== 1) {
        return refuse(
          'done takes exactly one of --commit, --issue, or --reason'
        );
      }
    }
    appendLocalCiEvent(gitCommonDir, {
      item: id,
      kind: `friction-${command}`,
      ...(flags['--commit'] ? { commit: flags['--commit'] } : {}),
      ...(flags['--issue'] ? { issue: flags['--issue'] } : {}),
      ...(flags['--reason'] ? { reason: flags['--reason'] } : {}),
    });
    if (command === 'done' && agentItem) {
      console.info(JSON.stringify({ id, waiters: agentItem.waiters }));
    } else {
      console.info(`[local-ci] friction ${command} ${id}`);
    }
    return 0;
  });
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

export const activeRedEvents = (state, events, isAncestor) => {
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
  { isAncestor = () => false } = {}
) => {
  const active = activeRedEvents(
    readLocalCiState(common),
    readLocalCiEvents(common),
    isAncestor
  );
  return {
    perfReserved: false,
    redSteps: [...active.keys()].filter((step) => !isPerfStep(step)),
  };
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

const WAKE_USAGE = `Usage: node tooling/scripts/local-ci.mjs wake --kind <x-draft|quota-failover|claude-quota-failover|resume-failed|operator-reload> [--id <id>] [--from <inst> --to <inst>] [--hours <n>] [--force]`;
const WAKE_KINDS = new Set([
  'claude-quota-failover',
  'operator-reload',
  'quota-failover',
  'resume-failed',
  'x-draft',
]);
export const RESUME_FAILED_COOLDOWN_MS = 30 * 60_000;
export const MAX_RESUME_FAILED_PER_24H = 12;
export const QUOTA_FAILOVER_COOLDOWN_MS = 5 * 60_000;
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
  const { home } = localCiFiles(gitCommonDir);
  return withDirLock(join(home, 'events.lock'), () => {
    if (!force) {
      const decision = shouldEmitWakeEvent(
        readLocalCiEvents(gitCommonDir),
        payload,
        now
      );
      if (!decision.emit) {
        console.info(
          `[local-ci] wake ${kind}${id ? ` ${id}` : ''} suppressed (${decision.reason})`
        );
        return 0;
      }
    }
    appendLocalCiEvent(gitCommonDir, {
      at: new Date(now).toISOString(),
      ...payload,
    });
    console.info(`[local-ci] wake ${kind}${id ? ` ${id}` : ''}`);
    return 0;
  });
};
