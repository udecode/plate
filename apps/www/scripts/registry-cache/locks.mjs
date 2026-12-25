import { randomBytes } from 'node:crypto';
import {
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

const LOCK_WAIT_TIMEOUT_MS = 300_000;
const LOCK_POLL_MS = 100;
const CORRUPT_LOCK_GRACE_MS = 5000;
const sleepView = new Int32Array(new SharedArrayBuffer(4));

function sleepMs(ms) {
  Atomics.wait(sleepView, 0, 0, ms);
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code !== 'ESRCH';
  }
}

function readLockFile(lockPath) {
  let raw;
  try {
    raw = readFileSync(lockPath, 'utf-8');
  } catch (error) {
    if (error?.code === 'ENOENT') return { kind: 'missing' };
    throw error;
  }

  try {
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === 'object' &&
      Number.isInteger(parsed.pid) &&
      parsed.pid > 0 &&
      typeof parsed.token === 'string' &&
      parsed.token.length > 0
    ) {
      return { kind: 'valid', owner: parsed };
    }
  } catch {
    // Handle a concurrent creator mid-write or a truncated lock file via mtime grace.
  }

  let mtimeMs = Date.now();
  try {
    ({ mtimeMs } = statSync(lockPath));
  } catch (error) {
    if (error?.code === 'ENOENT') return { kind: 'missing' };
  }
  return { kind: 'unreadable', mtimeMs };
}

function recoverDeadEnsureLock(buildRoot, lockPath, expected) {
  const recoverSuffix =
    expected.kind === 'valid'
      ? expected.owner.token
      : `corrupt-${Math.floor(expected.mtimeMs)}`;
  const recoverPath = path.join(
    buildRoot,
    `ensure-lock.recover-${recoverSuffix}`
  );
  const recoverPayload = `${JSON.stringify({
    pid: process.pid,
    startedAt: new Date().toISOString(),
    token: recoverSuffix,
  })}\n`;

  try {
    writeFileSync(recoverPath, recoverPayload, { flag: 'wx' });
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error;
    const recoverState = readLockFile(recoverPath);
    if (
      (recoverState.kind === 'valid' &&
        !isProcessAlive(recoverState.owner.pid)) ||
      (recoverState.kind === 'unreadable' &&
        Date.now() - recoverState.mtimeMs >= CORRUPT_LOCK_GRACE_MS)
    ) {
      rmSync(recoverPath, { force: true });
    }
    return false;
  }

  try {
    const current = readLockFile(lockPath);
    if (
      expected.kind === 'valid' &&
      current.kind === 'valid' &&
      current.owner.token === expected.owner.token &&
      !isProcessAlive(current.owner.pid)
    ) {
      rmSync(lockPath, { force: true });
      return true;
    }
    if (
      expected.kind === 'unreadable' &&
      current.kind === 'unreadable' &&
      Math.floor(current.mtimeMs) === Math.floor(expected.mtimeMs) &&
      Date.now() - current.mtimeMs >= CORRUPT_LOCK_GRACE_MS
    ) {
      rmSync(lockPath, { force: true });
      return true;
    }
    return false;
  } finally {
    rmSync(recoverPath, { force: true });
  }
}

export function acquireEnsureLock(appRoot) {
  const buildRoot = path.join(appRoot, '.registry-build');
  const lockPath = path.join(buildRoot, 'ensure-lock');
  const token = `${process.pid}-${randomBytes(8).toString('hex')}`;
  const payload = `${JSON.stringify(
    {
      pid: process.pid,
      startedAt: new Date().toISOString(),
      token,
    },
    null,
    2
  )}\n`;
  const deadline = Date.now() + LOCK_WAIT_TIMEOUT_MS;

  mkdirSync(buildRoot, { recursive: true });

  while (true) {
    try {
      writeFileSync(lockPath, payload, { flag: 'wx' });
      return { lockPath, token };
    } catch (error) {
      if (error?.code === 'ENOENT') {
        mkdirSync(buildRoot, { recursive: true });
        continue;
      }
      if (error?.code !== 'EEXIST') throw error;
    }

    const state = readLockFile(lockPath);
    if (state.kind === 'missing') continue;

    const isRecoverable =
      (state.kind === 'valid' && !isProcessAlive(state.owner.pid)) ||
      (state.kind === 'unreadable' &&
        Date.now() - state.mtimeMs >= CORRUPT_LOCK_GRACE_MS);
    if (isRecoverable && recoverDeadEnsureLock(buildRoot, lockPath, state)) {
      continue;
    }

    if (Date.now() >= deadline) {
      const ownerDetail =
        state.kind === 'valid'
          ? ` owned by running pid ${state.owner.pid}`
          : '';
      throw new Error(
        `Timed out waiting for registry ensure lock${ownerDetail}.`
      );
    }

    sleepMs(LOCK_POLL_MS);
  }
}

export function releaseEnsureLock({ lockPath, token }) {
  const current = readLockFile(lockPath);
  if (current.kind === 'valid' && current.owner.token === token) {
    rmSync(lockPath, { force: true });
  }
}

export function hasActiveBuildLock(appRoot) {
  const state = readLockFile(path.join(appRoot, '.registry-build/lock'));
  return state.kind === 'valid' && isProcessAlive(state.owner.pid);
}

export function waitForActiveBuildLock(appRoot) {
  const lockPath = path.join(appRoot, '.registry-build/lock');
  const deadline = Date.now() + LOCK_WAIT_TIMEOUT_MS;

  while (true) {
    const state = readLockFile(lockPath);
    if (state.kind === 'missing') return;
    if (state.kind === 'valid' && !isProcessAlive(state.owner.pid)) return;
    if (
      state.kind === 'unreadable' &&
      Date.now() - state.mtimeMs >= CORRUPT_LOCK_GRACE_MS
    ) {
      return;
    }
    if (Date.now() >= deadline) {
      const ownerDetail =
        state.kind === 'valid'
          ? ` owned by running pid ${state.owner.pid}`
          : '';
      throw new Error(
        `Timed out waiting for registry build lock${ownerDetail}.`
      );
    }
    sleepMs(LOCK_POLL_MS);
  }
}
