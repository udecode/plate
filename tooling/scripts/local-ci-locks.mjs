// Directory-based process locking with O_EXCL owner publishing and serialized
// stale-lock takeover.
import { randomUUID } from 'node:crypto';
import {
  linkSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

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

export const isLockDirHeld = (
  lockDir,
  { nowMs = Date.now(), staleMs = null } = {}
) => {
  const { state } = inspectLockDir(lockDir, { nowMs, staleMs });
  return state === 'alive' || state === 'initializing';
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

export const withDirLockAsync = async (
  lockDir,
  fn,
  { pollMs = 25, staleMs = null, timeoutMs = 120_000 } = {}
) => {
  const waitMs = Math.max(1, pollMs);
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const attempt = tryAcquireLockDir(lockDir, { staleMs });
    if (attempt.acquired) {
      try {
        return await fn();
      } finally {
        releaseLockDir(lockDir, attempt.token);
      }
    }
    if (Date.now() >= deadline) {
      throw new Error(
        `timed out waiting for lock ${lockDir}${attempt.holder ? ` (held by pid ${attempt.holder})` : ''}`
      );
    }
    await new Promise((resolve) => {
      setTimeout(resolve, waitMs);
    });
  }
};

export const osClipboardLockDir = ({
  env = process.env,
  platform = process.platform,
  uid = process.getuid?.(),
} = {}) => {
  const explicit = env.PLATE_CLIPBOARD_LOCK_DIR?.trim();
  if (explicit) return explicit;
  // On macOS, launchd omits TMPDIR (os.tmpdir() -> /tmp) while interactive
  // shells set /var/folders/.../T, so anchor POSIX locks under /tmp directly.
  const base = platform === 'win32' ? tmpdir() : '/tmp';
  const suffix = Number.isInteger(uid) ? `-${uid}` : '';
  return join(base, `plate-os-clipboard${suffix}.lock`);
};
