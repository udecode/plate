import http from 'node:http';
import { createRequire } from 'node:module';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_CLOSE_GRACE_MS = 5000;
const DEFAULT_HEALTH_TIMEOUT_MS = 1000;

const toHealthUrl = (wsEndpoint) => {
  const parsed = new URL(wsEndpoint);
  if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
    return null;
  }
  parsed.protocol = parsed.protocol === 'wss:' ? 'https:' : 'http:';
  parsed.search = '';
  parsed.pathname = `${parsed.pathname.replace(/\/+$/u, '')}/health`;
  return parsed;
};

export const isSharedBrowserEndpointReachable = (
  wsEndpoint,
  { timeoutMs = DEFAULT_HEALTH_TIMEOUT_MS } = {}
) =>
  new Promise((resolveReachable) => {
    let healthUrl;
    try {
      healthUrl = toHealthUrl(wsEndpoint);
    } catch {
      resolveReachable(false);
      return;
    }
    if (!healthUrl) {
      resolveReachable(false);
      return;
    }

    const request = http.get(
      healthUrl,
      { agent: false, headers: { connection: 'close' }, timeout: timeoutMs },
      (response) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.once('end', () => {
          if (response.statusCode !== 200) {
            resolveReachable(false);
            return;
          }
          try {
            const payload = JSON.parse(Buffer.concat(chunks).toString('utf-8'));
            resolveReachable(payload?.ok === true);
          } catch {
            resolveReachable(false);
          }
        });
        response.once('error', () => resolveReachable(false));
      }
    );

    request.once('timeout', () => {
      request.destroy();
      resolveReachable(false);
    });
    request.once('error', () => resolveReachable(false));
  });

export const loadPlaywrightRuntime = (resolveFrom) => {
  const from = resolveFrom
    ? path.resolve(resolveFrom)
    : fileURLToPath(import.meta.url);
  const req = createRequire(from);
  return req('@playwright/test');
};

export const safeKillPid = (pid, signal) => {
  if (!Number.isInteger(pid) || pid <= 0) return;
  try {
    process.kill(pid, signal);
  } catch {
    // Process already exited.
  }
};

export const closeBrowserServer = async (
  browserServer,
  graceMs = DEFAULT_CLOSE_GRACE_MS
) => {
  if (!browserServer) return;

  const pid = browserServer.process?.()?.pid;
  let forceTimer;
  try {
    await Promise.race([
      Promise.resolve()
        .then(() => browserServer.close())
        .catch(() => {}),
      new Promise((resolveTimeout) => {
        forceTimer = setTimeout(async () => {
          try {
            await browserServer.kill?.();
          } catch {
            // Fall through to direct SIGKILL.
          }
          safeKillPid(pid, 'SIGKILL');
          resolveTimeout();
        }, graceMs);
        forceTimer.unref?.();
      }),
    ]);
  } finally {
    if (forceTimer) clearTimeout(forceTimer);
  }
};

export const connectTcp = (port, host) =>
  new Promise((resolveSocket, rejectSocket) => {
    const upstream = net.connect({ host, port });
    const onError = (error) => {
      upstream.destroy();
      rejectSocket(error instanceof Error ? error : new Error(String(error)));
    };
    upstream.once('error', onError);
    upstream.once('connect', () => {
      upstream.off('error', onError);
      resolveSocket(upstream);
    });
  });

export const buildUpstreamUpgradeHeader = (req, wsUrl) => {
  const lines = [
    `${req.method ?? 'GET'} ${wsUrl.pathname}${wsUrl.search} HTTP/${req.httpVersion ?? '1.1'}`,
  ];
  for (let index = 0; index < req.rawHeaders.length; index += 2) {
    const name = req.rawHeaders[index];
    const value = req.rawHeaders[index + 1];
    const lower = name.toLowerCase();
    // Pre-launched launchServer() ignores x-playwright-launch-options; stripping
    // it avoids overflowing the internal server's 16KB default maxHeaderSize
    // when projects include process.env in launchOptions.env (e.g. Firefox).
    if (lower === 'x-playwright-launch-options') continue;
    if (lower === 'host') {
      lines.push(`Host: ${wsUrl.host}`);
      continue;
    }
    lines.push(`${name}: ${value}`);
  }
  lines.push('', '');
  return lines.join('\r\n');
};

export const writeHttpReject = (socket, statusLine) => {
  if (socket.destroyed) return;
  try {
    socket.end(`HTTP/1.1 ${statusLine}\r\nConnection: close\r\n\r\n`);
  } catch {
    socket.destroy();
  }
};
