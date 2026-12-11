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
