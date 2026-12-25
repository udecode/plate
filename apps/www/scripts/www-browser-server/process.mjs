import { createRequire } from 'node:module';
import path from 'node:path';

const SERVER_STOP_GRACE_MS = 5000;

const require = createRequire(import.meta.url);

export const resolveNextCli = (appRoot) => {
  let nextPackagePath;
  try {
    nextPackagePath = require.resolve('next/package.json');
  } catch (error) {
    if (!appRoot) throw error;
    nextPackagePath = createRequire(path.join(appRoot, 'package.json')).resolve(
      'next/package.json'
    );
  }
  return path.join(path.dirname(nextPackagePath), 'dist', 'bin', 'next');
};

export const killProcessGroup = (child, signal) => {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) {
    return;
  }

  if (process.platform !== 'win32') {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch (error) {
      if (error?.code === 'ESRCH') return;
    }
  }

  try {
    child.kill(signal);
  } catch (error) {
    if (error?.code !== 'ESRCH') throw error;
  }
};

export const stopServer = async (child) => {
  if (!child || child.exitCode !== null || child.signalCode !== null) {
    return;
  }

  const closed = new Promise((resolve) => {
    child.once('close', resolve);
  });

  killProcessGroup(child, 'SIGTERM');

  const timer = setTimeout(() => {
    killProcessGroup(child, 'SIGKILL');
  }, SERVER_STOP_GRACE_MS);

  await closed;
  clearTimeout(timer);
};

export const waitForAbortableDelay = (ms, signal) =>
  new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }

    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    signal?.addEventListener('abort', onAbort, { once: true });
  });
