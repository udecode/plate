import { execFile, spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { LINUX_DOCKER_IMAGE_ENV_VAR } from './options.mjs';
import { safeKillPid } from './proxy.mjs';

const CONTAINER_WS_PORT = 9222;
const DEFAULT_DOCKER_PROBE_TIMEOUT_MS = 3000;
const DEFAULT_DOCKER_STARTUP_TIMEOUT_MS = 30_000;
const DEFAULT_DOCKER_STOP_TIMEOUT_S = 2;
const READY_PREFIX = 'PLATE_PW_DOCKER_READY ';
const DOCKER_ENTRY_PATH = fileURLToPath(
  new URL('docker-entry.mjs', import.meta.url)
);

const execFileAsync = (file, args, options = {}) =>
  new Promise((resolve, reject) => {
    execFile(file, args, options, (error, stdout, stderr) => {
      if (error) {
        const err = new Error(error.message, { cause: error });
        err.stdout = stdout;
        err.stderr = stderr;
        reject(err);
        return;
      }
      resolve({ stderr, stdout });
    });
  });

export const resolvePlaywrightCoreInfo = (resolveFrom) => {
  const from = resolveFrom
    ? path.resolve(resolveFrom)
    : fileURLToPath(import.meta.url);
  const req = createRequire(from);
  let pwCorePkgPath;
  try {
    const pwTestPkgPath = req.resolve('@playwright/test/package.json');
    pwCorePkgPath = createRequire(pwTestPkgPath).resolve(
      'playwright-core/package.json'
    );
  } catch {
    pwCorePkgPath = req.resolve('playwright-core/package.json');
  }
  const pkg = JSON.parse(readFileSync(pwCorePkgPath, 'utf-8'));
  return {
    dir: path.dirname(pwCorePkgPath),
    version: String(pkg.version),
  };
};

export const resolveLinuxDockerImage = ({
  env = process.env,
  playwrightVersion,
} = {}) => {
  const explicit = env[LINUX_DOCKER_IMAGE_ENV_VAR]?.trim();
  if (explicit) return explicit;
  if (!playwrightVersion) return null;
  return `mcr.microsoft.com/playwright:v${playwrightVersion}-noble`;
};

export const parseDockerPublishedPort = (output) => {
  const lines = String(output ?? '')
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
  const preferred =
    lines.find((line) => line.startsWith('127.0.0.1:')) ?? lines[0];
  if (!preferred) return null;
  const match = /:(\d+)$/u.exec(preferred);
  if (!match) return null;
  const port = Number.parseInt(match[1], 10);
  return Number.isInteger(port) && port > 0 && port <= 65_535 ? port : null;
};

export const sanitizeLaunchOptionsForDocker = (launchOptions = {}) => {
  const input =
    launchOptions && typeof launchOptions === 'object' ? launchOptions : {};
  const sanitized = { headless: true };
  if (Array.isArray(input.args) && input.args.length > 0) {
    sanitized.args = input.args.map(String);
  }
  if (typeof input.chromiumSandbox === 'boolean') {
    sanitized.chromiumSandbox = input.chromiumSandbox;
  }
  if (
    input.firefoxUserPrefs &&
    typeof input.firefoxUserPrefs === 'object' &&
    Object.keys(input.firefoxUserPrefs).length > 0
  ) {
    sanitized.firefoxUserPrefs = input.firefoxUserPrefs;
  }
  if (input.ignoreDefaultArgs === true) {
    sanitized.ignoreDefaultArgs = true;
  } else if (
    Array.isArray(input.ignoreDefaultArgs) &&
    input.ignoreDefaultArgs.length > 0
  ) {
    sanitized.ignoreDefaultArgs = input.ignoreDefaultArgs.map(String);
  }
  if (input.proxy && typeof input.proxy === 'object') {
    sanitized.proxy = input.proxy;
  }
  if (
    typeof input.slowMo === 'number' &&
    Number.isFinite(input.slowMo) &&
    input.slowMo > 0
  ) {
    sanitized.slowMo = input.slowMo;
  }
  return sanitized;
};

export const probeDockerImage = async (
  image,
  { dockerBin = 'docker', timeoutMs = DEFAULT_DOCKER_PROBE_TIMEOUT_MS } = {}
) => {
  if (!image) return false;
  try {
    const { stdout } = await execFileAsync(
      dockerBin,
      ['image', 'inspect', '--format', '{{.Id}}', image],
      { encoding: 'utf-8', timeout: timeoutMs }
    );
    return stdout.trim().length > 0;
  } catch {
    return false;
  }
};

export const forceRemoveDockerContainer = async (
  containerName,
  { dockerBin = 'docker', timeoutMs = 5000 } = {}
) => {
  if (!containerName) return;
  try {
    await execFileAsync(dockerBin, ['rm', '-f', containerName], {
      encoding: 'utf-8',
      timeout: timeoutMs,
    });
  } catch {
    // Container already removed or daemon gone.
  }
};

export const forceRemoveDockerContainerSync = (
  containerName,
  { dockerBin = 'docker', timeoutMs = 3000 } = {}
) => {
  if (!containerName) return;
  try {
    spawnSync(dockerBin, ['rm', '-f', containerName], {
      stdio: 'ignore',
      timeout: timeoutMs,
    });
  } catch {
    // Container already removed or daemon gone.
  }
};

export const createDockerBrowserBackend = ({
  dockerBin = 'docker',
  dockerEntryPath = DOCKER_ENTRY_PATH,
  env = process.env,
  resolveFrom,
  startupTimeoutMs = DEFAULT_DOCKER_STARTUP_TIMEOUT_MS,
} = {}) => {
  let availabilityPromise = null;

  const isAvailable = () => {
    availabilityPromise ??= (async () => {
      let coreInfo;
      try {
        coreInfo = resolvePlaywrightCoreInfo(resolveFrom);
      } catch {
        return { available: false, reason: 'playwright-core-unresolved' };
      }

      const image = resolveLinuxDockerImage({
        env,
        playwrightVersion: coreInfo.version,
      });
      if (!image) {
        return { available: false, reason: 'image-unresolved' };
      }

      const present = await probeDockerImage(image, { dockerBin });
      if (!present) {
        return { available: false, image, reason: 'docker-or-image-missing' };
      }

      return {
        available: true,
        image,
        playwrightCoreDir: coreInfo.dir,
      };
    })();
    return availabilityPromise;
  };

  const launchServer = async ({
    browserName,
    image,
    launchOptions = {},
    playwrightCoreDir,
    registerContainer,
    unregisterContainer,
  }) => {
    const containerName = `plate-pw-${browserName}-${process.pid}-${randomBytes(4).toString('hex')}`;
    const wsPath = `/pw-${randomBytes(8).toString('hex')}`;
    const sanitized = sanitizeLaunchOptionsForDocker(launchOptions);
    const args = [
      'run',
      '--rm',
      '--ipc=host',
      '--init',
      '--add-host=host.docker.internal:host-gateway',
      '--label',
      'plate.pw.pool=1',
      '--label',
      `plate.pw.pid=${process.pid}`,
      '--label',
      `plate.pw.browser=${browserName}`,
      '--name',
      containerName,
      '-p',
      `127.0.0.1:0:${CONTAINER_WS_PORT}`,
      '-v',
      `${playwrightCoreDir}:/pw-core:ro`,
      '-v',
      `${dockerEntryPath}:/pw-docker-entry.mjs:ro`,
      '-e',
      'PW_DOCKER_ENTRY_RUN=1',
      '-e',
      `PW_DOCKER_BROWSER=${browserName}`,
      '-e',
      `PW_DOCKER_PORT=${CONTAINER_WS_PORT}`,
      '-e',
      `PW_DOCKER_WS_PATH=${wsPath}`,
      '-e',
      'PW_DOCKER_CORE_PATH=/pw-core',
      '-e',
      `PW_DOCKER_LAUNCH_OPTIONS=${JSON.stringify(sanitized)}`,
      image,
      'node',
      '/pw-docker-entry.mjs',
    ];

    registerContainer?.(containerName);
    const child = spawn(dockerBin, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const closeListeners = new Set();
    let exited = false;
    let closePromise = null;
    const exitPromise = new Promise((resolveExit) => {
      const handleExit = () => {
        if (exited) return;
        exited = true;
        unregisterContainer?.(containerName);
        for (const listener of [...closeListeners]) {
          closeListeners.delete(listener);
          listener();
        }
        resolveExit();
      };
      child.once('exit', handleExit);
      child.once('error', handleExit);
    });

    let stderrTail = '';
    const appendStderr = (chunk) => {
      stderrTail = `${stderrTail}${chunk.toString('utf-8')}`.slice(-2000);
    };
    child.stderr?.on('data', appendStderr);

    const cleanupStartupFailure = async () => {
      safeKillPid(child.pid, 'SIGKILL');
      await forceRemoveDockerContainer(containerName, { dockerBin });
      unregisterContainer?.(containerName);
    };

    try {
      await new Promise((resolveReady, rejectReady) => {
        let stdoutBuf = '';
        let settled = false;
        const finish = (error) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          child.stdout?.off('data', onStdout);
          child.off('exit', onExit);
          child.off('error', onError);
          if (error) {
            rejectReady(
              error instanceof Error ? error : new Error(String(error))
            );
          } else {
            resolveReady();
          }
        };
        const onStdout = (chunk) => {
          stdoutBuf += chunk.toString('utf-8');
          const lines = stdoutBuf.split(/\r?\n/u);
          stdoutBuf = lines.pop() ?? '';
          if (lines.some((line) => line.startsWith(READY_PREFIX))) {
            finish();
          }
        };
        const onExit = (code, signal) => {
          finish(
            new Error(
              `Docker ${browserName} server exited before ready (code=${code}, signal=${signal}): ${stderrTail.trim()}`
            )
          );
        };
        const onError = (error) => {
          finish(error instanceof Error ? error : new Error(String(error)));
        };
        const timer = setTimeout(() => {
          finish(
            new Error(
              `Timed out waiting for Docker ${browserName} server (${startupTimeoutMs}ms): ${stderrTail.trim()}`
            )
          );
        }, startupTimeoutMs);
        timer.unref?.();

        child.stdout?.on('data', onStdout);
        child.once('exit', onExit);
        child.once('error', onError);
      });

      const { stdout: portOutput } = await execFileAsync(
        dockerBin,
        ['port', containerName, `${CONTAINER_WS_PORT}/tcp`],
        { encoding: 'utf-8', timeout: 5000 }
      );
      const hostPort = parseDockerPublishedPort(portOutput);
      if (!hostPort) {
        throw new Error(
          `Unable to resolve mapped port for Docker container ${containerName}: "${portOutput.trim()}"`
        );
      }

      const wsEndpoint = `ws://127.0.0.1:${hostPort}${wsPath}`;

      const stopContainer = async () => {
        if (!exited) {
          try {
            await execFileAsync(
              dockerBin,
              [
                'stop',
                '-t',
                String(DEFAULT_DOCKER_STOP_TIMEOUT_S),
                containerName,
              ],
              { encoding: 'utf-8', timeout: 5000 }
            );
          } catch {
            // Fall through to force remove if stop fails.
          }
        }
        await Promise.race([
          exitPromise,
          new Promise((resolveWait) => {
            const t = setTimeout(resolveWait, 1500);
            t.unref?.();
          }),
        ]);
        if (!exited) {
          await forceRemoveDockerContainer(containerName, { dockerBin });
          safeKillPid(child.pid, 'SIGKILL');
          await exitPromise;
        }
        unregisterContainer?.(containerName);
      };

      return {
        backend: 'docker',
        close: () => {
          closePromise ??= stopContainer();
          return closePromise;
        },
        containerName,
        kill: async () => {
          await forceRemoveDockerContainer(containerName, { dockerBin });
          safeKillPid(child.pid, 'SIGKILL');
          await exitPromise;
          unregisterContainer?.(containerName);
        },
        killSync: () => {
          forceRemoveDockerContainerSync(containerName, { dockerBin });
          safeKillPid(child.pid, 'SIGKILL');
          unregisterContainer?.(containerName);
        },
        once: (event, listener) => {
          if (event !== 'close') return;
          if (exited) {
            listener();
            return;
          }
          closeListeners.add(listener);
        },
        process: () => child,
        wsEndpoint: () => wsEndpoint,
      };
    } catch (error) {
      await cleanupStartupFailure();
      throw error;
    }
  };

  return {
    forceRemoveContainer: (containerName) =>
      forceRemoveDockerContainer(containerName, { dockerBin }),
    forceRemoveContainerSync: (containerName) =>
      forceRemoveDockerContainerSync(containerName, { dockerBin }),
    isAvailable,
    launchServer,
  };
};
