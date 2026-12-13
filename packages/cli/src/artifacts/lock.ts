import { randomUUID } from 'node:crypto';
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';

import { artifactStateRoot, pathFingerprint } from '../state';

export type ArtifactLock = Readonly<{
  path: string;
}>;

type ArtifactLockOwner = Readonly<{
  pid: number;
  processToken: string;
  token: string;
  version: 1;
}>;

export const ARTIFACT_PROCESS_TOKEN = randomUUID();

const LOCK_RETRY_ATTEMPTS = 20;
const LOCK_SLEEP_ARRAY = new Int32Array(new SharedArrayBuffer(4));

export const writeDurableFile = (path: string, content: string) => {
  mkdirSync(dirname(path), { recursive: true });
  const descriptor = openSync(path, 'w');

  try {
    writeFileSync(descriptor, content);
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
};

export const artifactLockPath = (artifactPath: string) =>
  join(
    artifactStateRoot(artifactPath),
    'locks',
    `artifact-${pathFingerprint(artifactPath)}`
  );

export const artifactBatchLockPath = (
  stateRoot: string,
  batchFingerprint: string
) => join(stateRoot, 'locks', `transaction-${batchFingerprint}`);

const isProcessAlive = (pid: number) => {
  try {
    process.kill(pid, 0);

    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
};

const sleepSync = (ms: number) => {
  Atomics.wait(LOCK_SLEEP_ARRAY, 0, 0, ms);
};

export const acquireArtifactLock = (lockPath: string): ArtifactLock => {
  const directory = dirname(lockPath);
  const prefix = `${basename(lockPath)}.`;

  mkdirSync(directory, { recursive: true });
  for (let attempt = 0; attempt <= LOCK_RETRY_ATTEMPTS; attempt++) {
    const token = randomUUID();
    const path = join(directory, `${prefix}${process.pid}-${token}.json`);
    const temporary = `${path}.tmp`;

    try {
      writeDurableFile(
        temporary,
        `${JSON.stringify({ pid: process.pid, processToken: ARTIFACT_PROCESS_TOKEN, token, version: 1 } satisfies ArtifactLockOwner)}\n`
      );
      renameSync(temporary, path);
    } finally {
      rmSync(temporary, { force: true });
    }

    let retryableContention = false;

    try {
      for (const name of readdirSync(directory)) {
        if (!name.startsWith(prefix) || !name.endsWith('.json')) continue;
        const candidate = join(directory, name);

        if (candidate === path) continue;
        let raw: string;

        try {
          raw = readFileSync(candidate, 'utf-8');
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
          throw error;
        }
        let owner: ArtifactLockOwner | undefined;
        let parsed: Partial<ArtifactLockOwner> | undefined;

        try {
          parsed = JSON.parse(raw) as Partial<ArtifactLockOwner>;
        } catch {
          parsed = undefined;
        }
        if (
          parsed &&
          typeof parsed.version === 'number' &&
          parsed.version !== 1
        ) {
          throw new Error(`Invalid Plate artifact lock: ${candidate}`);
        }
        if (
          parsed?.version === 1 &&
          typeof parsed.pid === 'number' &&
          Number.isSafeInteger(parsed.pid) &&
          parsed.pid > 0 &&
          typeof parsed.processToken === 'string' &&
          typeof parsed.token === 'string'
        ) {
          owner = parsed as ArtifactLockOwner;
        }
        if (owner) {
          if (owner.processToken === ARTIFACT_PROCESS_TOKEN) {
            throw new Error(
              'Another process is already replacing these generated artifacts.'
            );
          }
          if (owner.pid !== process.pid && isProcessAlive(owner.pid)) {
            retryableContention = true;
            break;
          }
        }
        const reclaimed = `${candidate}.stale-${token}`;

        try {
          renameSync(candidate, reclaimed);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
          throw error;
        }
        rmSync(reclaimed, { force: true });
      }

      if (!retryableContention) return { path };
      rmSync(path, { force: true });
    } catch (error) {
      rmSync(path, { force: true });
      throw error;
    }

    if (attempt < LOCK_RETRY_ATTEMPTS) {
      const baseDelay = Math.min(10 * (attempt + 1), 50);

      sleepSync(baseDelay + Math.floor(Math.random() * 15));
    }
  }

  throw new Error(
    'Another process is already replacing these generated artifacts.'
  );
};

export const releaseArtifactLock = ({ path }: ArtifactLock) => {
  rmSync(path, { force: true });
};

export const acquireArtifactPublicationGates = (
  artifactPaths: readonly string[]
) => {
  const locks: ArtifactLock[] = [];

  try {
    [...artifactPaths].sort().forEach((artifactPath) => {
      locks.push(acquireArtifactLock(artifactLockPath(artifactPath)));
    });
  } catch (error) {
    locks.reverse().forEach(releaseArtifactLock);
    throw error;
  }

  return locks;
};

export const releaseArtifactPublicationGates = (
  locks: readonly ArtifactLock[]
) => {
  [...locks].reverse().forEach(releaseArtifactLock);
};
