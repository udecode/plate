import {
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isMainThread, parentPort, Worker } from 'node:worker_threads';

export const cloneDirFast = (src, dst) => {
  mkdirSync(dst, { recursive: true });
  for (const entry of readdirSync(src, { withFileTypes: true })) {
    const srcPath = join(src, entry.name);
    const dstPath = join(dst, entry.name);
    if (entry.isDirectory()) {
      cloneDirFast(srcPath, dstPath);
    } else if (entry.isSymbolicLink()) {
      symlinkSync(readlinkSync(srcPath), dstPath);
    } else {
      copyFileSync(srcPath, dstPath, constants.COPYFILE_FICLONE);
    }
  }
  return dst;
};

const RM_OPTS = { force: true, maxRetries: 5, recursive: true, retryDelay: 50 };
const localTemplates = new Map();
const SLEEP_BUF = new Int32Array(new SharedArrayBuffer(4));

process.once('exit', () => {
  for (const dir of localTemplates.values()) {
    rmSync(dir, RM_OPTS);
  }
  localTemplates.clear();
});

const tryAcquireLock = (lockDir) => {
  try {
    mkdirSync(lockDir);
    return true;
  } catch (error) {
    if (error?.code === 'EEXIST') return false;
    throw error;
  }
};

const publishTemplate = (staging, target) => {
  try {
    renameSync(staging, target);
    return target;
  } catch {
    rmSync(staging, RM_OPTS);
    return target;
  }
};

export const getSharedTemplateSync = (
  name,
  build,
  {
    isolated = process.env.PLATE_ISOLATED_TMPDIR === '1',
    tempRoot = tmpdir(),
  } = {}
) => {
  if (!isolated) {
    const cached = localTemplates.get(name);
    if (cached && existsSync(cached)) return cached;
    const dir = mkdtempSync(join(tempRoot, `${name}-`));
    build(dir);
    localTemplates.set(name, dir);
    return dir;
  }
  const target = join(tempRoot, `plate-tpl-${name}`);
  if (existsSync(target)) return target;
  const lockDir = `${target}.lock`;
  const deadline = Date.now() + 15_000;
  while (!existsSync(target)) {
    if (tryAcquireLock(lockDir)) {
      try {
        if (existsSync(target)) return target;
        const staging = mkdtempSync(join(tempRoot, `plate-tpl-${name}-`));
        build(staging);
        return publishTemplate(staging, target);
      } finally {
        rmSync(lockDir, RM_OPTS);
      }
    }
    if (Date.now() > deadline) break;
    Atomics.wait(SLEEP_BUF, 0, 0, 20);
  }
  if (existsSync(target)) return target;
  const fallback = mkdtempSync(join(tempRoot, `plate-tpl-${name}-`));
  build(fallback);
  return publishTemplate(fallback, target);
};

export const getSharedTemplate = async (
  name,
  build,
  {
    isolated = process.env.PLATE_ISOLATED_TMPDIR === '1',
    tempRoot = tmpdir(),
  } = {}
) => {
  if (!isolated) {
    const cached = localTemplates.get(name);
    if (cached && existsSync(cached)) return cached;
    const dir = mkdtempSync(join(tempRoot, `${name}-`));
    await build(dir);
    localTemplates.set(name, dir);
    return dir;
  }
  const target = join(tempRoot, `plate-tpl-${name}`);
  if (existsSync(target)) return target;
  const lockDir = `${target}.lock`;
  const deadline = Date.now() + 15_000;
  while (!existsSync(target)) {
    if (tryAcquireLock(lockDir)) {
      try {
        if (existsSync(target)) return target;
        const staging = mkdtempSync(join(tempRoot, `plate-tpl-${name}-`));
        await build(staging);
        return publishTemplate(staging, target);
      } finally {
        rmSync(lockDir, RM_OPTS);
      }
    }
    if (Date.now() > deadline) break;
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
  }
  if (existsSync(target)) return target;
  const fallback = mkdtempSync(join(tempRoot, `plate-tpl-${name}-`));
  await build(fallback);
  return publishTemplate(fallback, target);
};

export const registerWorkerHandler = (handler) => {
  if (isMainThread || !parentPort) return;
  parentPort.on('message', async ({ id, payload }) => {
    try {
      const result = await handler(payload);
      parentPort.postMessage({ id, result }, []);
    } catch (error) {
      parentPort.postMessage(
        {
          error: {
            message: error?.message ?? String(error),
            stack: error?.stack ?? '',
          },
          id,
        },
        []
      );
    }
  });
};

export const createWorkerPool = (
  workerUrl,
  { maxWorkers = 2, workerData = {} } = {}
) => {
  const workers = [];
  const idle = [];
  const queue = [];
  let nextId = 1;

  const dispatch = () => {
    while (
      queue.length > 0 &&
      (idle.length > 0 || workers.length < maxWorkers)
    ) {
      let entry = idle.pop();
      if (!entry) {
        const worker = new Worker(workerUrl, { workerData });
        entry = { current: null, worker };
        workers.push(entry);
        worker.on('message', (msg) => {
          const active = entry.current;
          entry.current = null;
          worker.unref();
          idle.push(entry);
          if (active) {
            if (msg.error) {
              const err = new Error(msg.error.message);
              if (msg.error.stack) err.stack = msg.error.stack;
              active.reject(err);
            } else {
              active.resolve(msg.result);
            }
          }
          dispatch();
        });
        worker.on('error', (error) => {
          const idx = workers.indexOf(entry);
          if (idx !== -1) workers.splice(idx, 1);
          const idleIdx = idle.indexOf(entry);
          if (idleIdx !== -1) idle.splice(idleIdx, 1);
          const active = entry.current;
          entry.current = null;
          if (active) active.reject(error);
          dispatch();
        });
        worker.on('exit', (code) => {
          const idx = workers.indexOf(entry);
          if (idx !== -1) workers.splice(idx, 1);
          const idleIdx = idle.indexOf(entry);
          if (idleIdx !== -1) idle.splice(idleIdx, 1);
          const active = entry.current;
          entry.current = null;
          if (active) {
            active.reject(new Error(`worker exited unexpectedly (${code})`));
          }
          dispatch();
        });
      }
      const task = queue.shift();
      entry.current = task;
      entry.worker.ref();
      entry.worker.postMessage({ id: task.id, payload: task.payload }, []);
    }
  };

  return {
    close: () =>
      Promise.all(workers.splice(0).map((entry) => entry.worker.terminate())),
    run: (payload) =>
      new Promise((resolveTask, rejectTask) => {
        const id = nextId;
        nextId += 1;
        queue.push({
          id,
          payload,
          reject: rejectTask,
          resolve: resolveTask,
        });
        dispatch();
      }),
  };
};
