// Shared Local CI state, event log, atomic JSON, and git green-ref storage.
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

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

const ANCESTOR_SHA_RE = /^[0-9a-f]{40}$/u;
const ancestorTrueCache = new Set();

export const isGitAncestor = (
  cwd,
  ancestor,
  descendant,
  gitArgs = [],
  env = process.env
) => {
  if (!ancestor || !descendant) return false;
  if (ancestor === descendant) return true;
  const cacheable =
    ANCESTOR_SHA_RE.test(ancestor) && ANCESTOR_SHA_RE.test(descendant);
  const key = cacheable
    ? `${cwd}\0${gitArgs.join('\0')}\0${ancestor}\0${descendant}`
    : '';
  if (cacheable && ancestorTrueCache.has(key)) return true;
  const ok =
    spawnSync(
      'git',
      [...gitArgs, 'merge-base', '--is-ancestor', ancestor, descendant],
      { cwd, env }
    ).status === 0;
  if (ok && cacheable) {
    if (ancestorTrueCache.size >= 2000) ancestorTrueCache.clear();
    ancestorTrueCache.add(key);
  }
  return ok;
};

const DEFAULT_GREEN_REF_TIMEOUT_MS = 30_000;
const DEFAULT_GREEN_REF_RETRIES = 1;
const PUSH_OK_FLAGS = new Set([' ', '+', '*', '=']);
const TRANSIENT_GIT_NETWORK_RE =
  /ETIMEDOUT|Operation timed out|Recv failure|Connection reset|Could not resolve host|RPC failed|HTTP 50[234]|TLS|SSL/iu;

const isTransientGitFailure = (result, timeoutMs) =>
  result.error?.code === 'ETIMEDOUT' ||
  TRANSIENT_GIT_NETWORK_RE.test(formatGitError(result, timeoutMs));

const formatGitError = (result, timeoutMs) => {
  const detail = (result.stderr || result.stdout || '').trim().split('\n')[0];
  if (result.error?.code === 'ETIMEDOUT') {
    const signal = result.signal ? ` (${result.signal})` : '';
    return `ETIMEDOUT after ${timeoutMs}ms${signal}${detail ? `: ${detail}` : ''}`;
  }
  if (result.error) {
    const code = result.error.code || result.error.message || 'error';
    return `${code}${detail ? `: ${detail}` : ''}`;
  }
  if (result.signal) {
    return `signal ${result.signal}${detail ? `: ${detail}` : ''}`;
  }
  return detail || `exit ${result.status}`;
};

const parsePushPorcelain = (stdout) => {
  const statuses = new Map();
  for (const line of (stdout || '').split('\n')) {
    const parts = line.split('\t');
    if (parts.length < 2) continue;
    const [flag, refspec, summary = ''] = parts;
    const colon = refspec.indexOf(':');
    if (colon === -1) continue;
    const destRef = refspec.slice(colon + 1);
    if (!destRef) continue;
    if (PUSH_OK_FLAGS.has(flag)) {
      statuses.set(destRef, { ok: true, summary });
    } else if (flag === '!') {
      statuses.set(destRef, { ok: false, summary });
    }
  }
  return statuses;
};

// Moves shared last-green refs forward only in one batched remote round-trip
// sequence, keeping independent lane eligibility and fail-closed leases.
export const pushGreenRefs = (
  root,
  refs,
  tip,
  {
    env = process.env,
    retries = DEFAULT_GREEN_REF_RETRIES,
    timeoutMs = DEFAULT_GREEN_REF_TIMEOUT_MS,
  } = {}
) => {
  const uniqueRefs = [...new Set((refs ?? []).filter(Boolean))];
  if (uniqueRefs.length === 0) return { failed: [], ok: true, pushed: [] };
  if (!root || !tip) return { failed: uniqueRefs, ok: false, pushed: [] };

  const runGitOnce = (args) =>
    spawnSync('git', args, {
      cwd: root,
      encoding: 'utf-8',
      env: { ...env, GIT_TERMINAL_PROMPT: '0' },
      maxBuffer: 64 << 20,
      timeout: timeoutMs,
    });

  const maxAttempts = Math.max(1, Math.trunc(retries) + 1);
  const runGit = (args, { retryNetwork = false } = {}) => {
    let result = runGitOnce(args);
    if (!retryNetwork) return result;
    for (
      let attempt = 1;
      attempt < maxAttempts &&
      result.status !== 0 &&
      isTransientGitFailure(result, timeoutMs);
      attempt += 1
    ) {
      result = runGitOnce(args);
    }
    return result;
  };

  let lastError = '';
  const recordError = (message) => {
    if (!lastError && message) lastError = message;
  };

  const lsRemote = runGit(['ls-remote', 'origin', ...uniqueRefs], {
    retryNetwork: true,
  });
  if (lsRemote.status !== 0) {
    const err = formatGitError(lsRemote, timeoutMs);
    recordError(err);
    console.error(`[local-ci] failed to read ${uniqueRefs.join(', ')}: ${err}`);
    return { error: lastError, failed: uniqueRefs, ok: false, pushed: [] };
  }

  const refSet = new Set(uniqueRefs);
  const remoteByRef = new Map();
  for (const line of lsRemote.stdout.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const [sha, ref] = trimmed.split(/\s+/u);
    if (sha && ref && refSet.has(ref)) remoteByRef.set(ref, sha);
  }

  const pushedSet = new Set();
  const failedSet = new Set();
  const ancestorCache = new Map();
  const checkAncestor = (remote) => {
    if (!ancestorCache.has(remote)) {
      const res = runGit(['merge-base', '--is-ancestor', remote, tip]);
      // git merge-base --is-ancestor exits 0 (ancestor), 1 (not ancestor, both
      // objects present locally), or >=128 (object missing locally).
      ancestorCache.set(
        remote,
        res.status === 0 ? 'yes' : res.status === 1 ? 'no' : 'missing'
      );
    }
    return ancestorCache.get(remote);
  };

  const missingRefs = [];
  for (const ref of uniqueRefs) {
    const remote = remoteByRef.get(ref) ?? '';
    if (remote === tip) {
      pushedSet.add(ref);
      continue;
    }
    if (remote && checkAncestor(remote) === 'missing') {
      missingRefs.push(ref);
    }
  }

  if (missingRefs.length > 0) {
    const fetched = runGit(
      ['fetch', '--quiet', '--no-tags', 'origin', ...missingRefs],
      { retryNetwork: true }
    );
    if (fetched.status === 0) {
      for (const ref of missingRefs) {
        const remote = remoteByRef.get(ref);
        if (remote) ancestorCache.delete(remote);
      }
    } else if (
      fetched.error?.code === 'ETIMEDOUT' ||
      missingRefs.length === 1
    ) {
      const err = formatGitError(fetched, timeoutMs);
      recordError(err);
      console.error(
        `[local-ci] failed to fetch ${missingRefs.join(', ')}: ${err}`
      );
      for (const ref of missingRefs) failedSet.add(ref);
    } else {
      for (let i = 0; i < missingRefs.length; i += 1) {
        const ref = missingRefs[i];
        const single = runGit(
          ['fetch', '--quiet', '--no-tags', 'origin', ref],
          { retryNetwork: true }
        );
        if (single.status === 0) {
          const remote = remoteByRef.get(ref);
          if (remote) ancestorCache.delete(remote);
        } else {
          const err = formatGitError(single, timeoutMs);
          recordError(err);
          console.error(`[local-ci] failed to fetch ${ref}: ${err}`);
          failedSet.add(ref);
          if (single.error?.code === 'ETIMEDOUT') {
            for (const rest of missingRefs.slice(i + 1)) failedSet.add(rest);
            break;
          }
        }
      }
    }
  }

  const toPush = [];
  for (const ref of uniqueRefs) {
    if (pushedSet.has(ref) || failedSet.has(ref)) continue;
    const remote = remoteByRef.get(ref) ?? '';
    if (remote && checkAncestor(remote) !== 'yes') {
      failedSet.add(ref);
      continue;
    }
    toPush.push({ ref, remote });
  }

  if (toPush.length > 0) {
    const noVerifyArgs = toPush.every(({ ref }) =>
      ref.startsWith('refs/pstack/')
    )
      ? ['--no-verify']
      : [];
    const batchPush = runGit(
      [
        'push',
        ...noVerifyArgs,
        '--porcelain',
        '--no-progress',
        ...toPush.map(
          ({ ref, remote }) => `--force-with-lease=${ref}:${remote}`
        ),
        'origin',
        ...toPush.map(({ ref }) => `${tip}:${ref}`),
      ],
      { retryNetwork: true }
    );
    if (batchPush.status === 0) {
      for (const { ref } of toPush) pushedSet.add(ref);
    } else if (
      batchPush.error?.code === 'ETIMEDOUT' ||
      batchPush.error ||
      batchPush.signal
    ) {
      const err = formatGitError(batchPush, timeoutMs);
      recordError(err);
      console.error(
        `[local-ci] failed to push ${toPush.map((item) => item.ref).join(', ')} (${tip.slice(0, 10)}): ${err}`
      );
      for (const { ref } of toPush) failedSet.add(ref);
    } else {
      const statuses = parsePushPorcelain(batchPush.stdout);
      const retryIndividually = [];
      const unreported = [];
      for (const item of toPush) {
        const status = statuses.get(item.ref);
        if (status?.ok) {
          pushedSet.add(item.ref);
        } else if (status && !status.ok) {
          if (
            toPush.length > 1 &&
            status.summary.includes('[remote rejected]')
          ) {
            retryIndividually.push(item);
          } else {
            const err = status.summary || formatGitError(batchPush, timeoutMs);
            recordError(err);
            console.error(
              `[local-ci] failed to push ${item.ref} (${tip.slice(0, 10)}): ${err}`
            );
            failedSet.add(item.ref);
          }
        } else {
          unreported.push(item.ref);
        }
      }
      if (unreported.length > 0) {
        const err = formatGitError(batchPush, timeoutMs);
        recordError(err);
        console.error(
          `[local-ci] failed to push ${unreported.join(', ')} (${tip.slice(0, 10)}): ${err}`
        );
        for (const ref of unreported) failedSet.add(ref);
      }
      for (let i = 0; i < retryIndividually.length; i += 1) {
        const { ref, remote } = retryIndividually[i];
        const single = runGit(
          [
            'push',
            ...(ref.startsWith('refs/pstack/') ? ['--no-verify'] : []),
            '--quiet',
            `--force-with-lease=${ref}:${remote}`,
            'origin',
            `${tip}:${ref}`,
          ],
          { retryNetwork: true }
        );
        if (single.status === 0) {
          pushedSet.add(ref);
        } else {
          const err = formatGitError(single, timeoutMs);
          recordError(err);
          console.error(
            `[local-ci] failed to push ${ref} (${tip.slice(0, 10)}): ${err}`
          );
          failedSet.add(ref);
          if (single.error?.code === 'ETIMEDOUT') {
            for (const rest of retryIndividually.slice(i + 1)) {
              failedSet.add(rest.ref);
            }
            break;
          }
        }
      }
    }
  }

  const pushed = uniqueRefs.filter((ref) => pushedSet.has(ref));
  const failed = uniqueRefs.filter((ref) => !pushedSet.has(ref));
  return {
    ...(lastError ? { error: lastError } : {}),
    failed,
    ok: failed.length === 0,
    pushed,
  };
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
  };
};

export const readLocalCiOpsState = (gitCommonDir) => {
  const { opsState, state } = localCiFiles(gitCommonDir);
  const dedicated = asPlainObject(readJsonSafe(opsState));
  const legacy = asPlainObject(readJsonSafe(state));
  const rawBetaCheck = dedicated.betaCheck;
  const betaCheck =
    rawBetaCheck &&
    typeof rawBetaCheck === 'object' &&
    !Array.isArray(rawBetaCheck)
      ? {
          checkedAt:
            typeof rawBetaCheck.checkedAt === 'string'
              ? rawBetaCheck.checkedAt
              : null,
          confirmed: Boolean(rawBetaCheck.confirmed),
          firstFailedAt:
            typeof rawBetaCheck.firstFailedAt === 'string'
              ? rawBetaCheck.firstFailedAt
              : null,
          publishedAt:
            typeof rawBetaCheck.publishedAt === 'string'
              ? rawBetaCheck.publishedAt
              : null,
          reason:
            typeof rawBetaCheck.reason === 'string'
              ? rawBetaCheck.reason
              : null,
          version:
            typeof rawBetaCheck.version === 'string'
              ? rawBetaCheck.version
              : null,
        }
      : null;
  return {
    alerts: { ...asPlainObject(dedicated.alerts) },
    betaCheck,
    lastRunAt:
      typeof dedicated.lastRunAt === 'string' ? dedicated.lastRunAt : null,
    missingBinaries: { ...asPlainObject(dedicated.missingBinaries) },
    opsFailures: { ...asPlainObject(dedicated.opsFailures) },
    repairs: { ...asPlainObject(dedicated.repairs) },
    templateSync: {
      ...asPlainObject(legacy.templateSync),
      ...asPlainObject(dedicated.templateSync),
    },
    triagePending: { ...asPlainObject(dedicated.triagePending) },
    triageProviderRetryAt:
      typeof dedicated.triageProviderRetryAt === 'string'
        ? dedicated.triageProviderRetryAt
        : null,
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
