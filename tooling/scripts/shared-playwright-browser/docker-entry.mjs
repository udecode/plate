import { createRequire } from 'node:module';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const SOCKS_VERSION = 0x05;
const SOCKS_CMD_CONNECT = 0x01;
const SOCKS_ATYP_IPV4 = 0x01;
const SOCKS_ATYP_DOMAIN = 0x03;
const SOCKS_ATYP_IPV6 = 0x04;
const SOCKS_REPLY_OK = Buffer.from([0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]);
const SOCKS_REPLY_REFUSED = Buffer.from([
  0x05, 0x05, 0x00, 0x01, 0, 0, 0, 0, 0, 0,
]);

export const isLoopbackHost = (host) => {
  const normalized = String(host ?? '')
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/gu, '');
  if (
    normalized === 'localhost' ||
    normalized === '::1' ||
    normalized === '0:0:0:0:0:0:0:1' ||
    normalized.endsWith('.localhost')
  ) {
    return true;
  }
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/u.test(normalized)) {
    return true;
  }
  if (/^::ffff:127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/u.test(normalized)) {
    return true;
  }
  return false;
};

const isIpv6LoopbackBytes = (bytes) => {
  if (bytes.length !== 16) return false;
  let isLocal = bytes[15] === 1;
  for (let i = 0; i < 15 && isLocal; i += 1) {
    if (bytes[i] !== 0) isLocal = false;
  }
  if (isLocal) return true;
  // IPv4-mapped IPv6 ::ffff:127.x.x.x
  let isMapped = bytes[10] === 0xff && bytes[11] === 0xff && bytes[12] === 127;
  for (let i = 0; i < 10 && isMapped; i += 1) {
    if (bytes[i] !== 0) isMapped = false;
  }
  return isMapped;
};

const formatIpv6Bytes = (bytes) => {
  const groups = [];
  for (let i = 0; i < 16; i += 2) {
    groups.push(bytes.readUInt16BE(i).toString(16));
  }
  return groups.join(':');
};

const parseSocksConnectRequest = (buf) => {
  if (buf.length < 4) return { needMore: true };
  if (buf[0] !== SOCKS_VERSION || buf[1] !== SOCKS_CMD_CONNECT) {
    return { error: true };
  }

  const atyp = buf[3];
  let host;
  let portOffset;
  let loopback = false;

  if (atyp === SOCKS_ATYP_IPV4) {
    if (buf.length < 10) return { needMore: true };
    host = `${buf[4]}.${buf[5]}.${buf[6]}.${buf[7]}`;
    loopback = buf[4] === 127;
    portOffset = 8;
  } else if (atyp === SOCKS_ATYP_DOMAIN) {
    if (buf.length < 5) return { needMore: true };
    const len = buf[4];
    if (buf.length < 5 + len + 2) return { needMore: true };
    host = buf.subarray(5, 5 + len).toString('utf-8');
    loopback = isLoopbackHost(host);
    portOffset = 5 + len;
  } else if (atyp === SOCKS_ATYP_IPV6) {
    if (buf.length < 22) return { needMore: true };
    const addrBytes = buf.subarray(4, 20);
    loopback = isIpv6LoopbackBytes(addrBytes);
    host = loopback ? '::1' : formatIpv6Bytes(addrBytes);
    portOffset = 20;
  } else {
    return { error: true };
  }

  return {
    extra: buf.subarray(portOffset + 2),
    host,
    loopback,
    port: buf.readUInt16BE(portOffset),
  };
};

export const startLoopbackSocksProxy = ({
  gatewayHost = 'host.docker.internal',
} = {}) =>
  new Promise((resolve, reject) => {
    const sockets = new Set();
    const server = net.createServer((client) => {
      sockets.add(client);
      client.on('close', () => sockets.delete(client));
      client.on('error', () => client.destroy());

      let phase = 'greeting';
      let buffer = Buffer.alloc(0);

      const onData = (chunk) => {
        buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);

        if (phase === 'greeting') {
          if (buffer.length < 2) return;
          if (buffer[0] !== SOCKS_VERSION) {
            client.destroy();
            return;
          }
          const methodsLen = buffer[1];
          if (buffer.length < 2 + methodsLen) return;
          buffer = buffer.subarray(2 + methodsLen);
          phase = 'request';
          client.write(Buffer.from([SOCKS_VERSION, 0x00]));
          if (buffer.length === 0) return;
        }

        if (phase === 'request') {
          const parsed = parseSocksConnectRequest(buffer);
          if (parsed.needMore) return;
          if (parsed.error) {
            client.destroy();
            return;
          }

          phase = 'tunnel';
          client.off('data', onData);
          const targetHost = parsed.loopback ? gatewayHost : parsed.host;
          const upstream = net.connect(
            { host: targetHost, port: parsed.port },
            () => {
              if (client.destroyed) {
                upstream.destroy();
                return;
              }
              client.write(SOCKS_REPLY_OK);
              if (parsed.extra.length > 0) {
                upstream.write(parsed.extra);
              }
              client.pipe(upstream);
              upstream.pipe(client);
            }
          );

          sockets.add(upstream);
          upstream.on('close', () => {
            sockets.delete(upstream);
            client.destroy();
          });
          upstream.on('error', () => {
            if (!client.destroyed) {
              try {
                client.write(SOCKS_REPLY_REFUSED);
              } catch {
                // Socket already closing.
              }
            }
            client.destroy();
          });
          client.on('close', () => upstream.destroy());
        }
      };

      client.on('data', onData);
    });

    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      resolve({
        close: () =>
          new Promise((resolveClose) => {
            for (const socket of sockets) socket.destroy();
            sockets.clear();
            server.close(() => resolveClose());
          }),
        port,
        server,
      });
    });
  });

export const buildContainerLaunchOptions = (
  browserName,
  rawOptions,
  { port, socksPort, wsPath }
) => {
  const input = rawOptions && typeof rawOptions === 'object' ? rawOptions : {};
  const next = {
    ...input,
    handleSIGHUP: false,
    handleSIGINT: false,
    handleSIGTERM: false,
    headless: true,
    host: '0.0.0.0',
    port,
    wsPath,
  };
  delete next.channel;
  delete next.env;
  delete next.executablePath;

  if (!next.proxy && Number.isInteger(socksPort) && socksPort > 0) {
    next.proxy = { server: `socks5://127.0.0.1:${socksPort}` };
    if (browserName === 'chromium') {
      const existingArgs = Array.isArray(next.args) ? [...next.args] : [];
      const hasBypass = existingArgs.some((arg) =>
        String(arg).startsWith('--proxy-bypass-list=')
      );
      if (!hasBypass) {
        existingArgs.push('--proxy-bypass-list=<-loopback>');
      }
      next.args = existingArgs;
    } else if (browserName === 'firefox') {
      next.firefoxUserPrefs = {
        ...(next.firefoxUserPrefs && typeof next.firefoxUserPrefs === 'object'
          ? next.firefoxUserPrefs
          : {}),
        'network.proxy.allow_hijacking_localhost': true,
      };
    }
  }

  return next;
};

const runContainerServer = async () => {
  const browserName = process.env.PW_DOCKER_BROWSER;
  if (browserName !== 'chromium' && browserName !== 'firefox') {
    throw new Error(`Unsupported Docker browser engine: "${browserName}"`);
  }

  const corePath = process.env.PW_DOCKER_CORE_PATH || '/pw-core';
  const port = Number.parseInt(process.env.PW_DOCKER_PORT || '9222', 10);
  const wsPath = process.env.PW_DOCKER_WS_PATH || '/pw';
  const gatewayHost =
    process.env.PW_DOCKER_GATEWAY_HOST || 'host.docker.internal';

  let parsedOptions = {};
  if (process.env.PW_DOCKER_LAUNCH_OPTIONS) {
    parsedOptions = JSON.parse(process.env.PW_DOCKER_LAUNCH_OPTIONS);
  }

  const socks = parsedOptions?.proxy
    ? null
    : await startLoopbackSocksProxy({ gatewayHost });
  const req = createRequire(import.meta.url);
  const playwright = req(corePath);
  const launchOptions = buildContainerLaunchOptions(
    browserName,
    parsedOptions,
    {
      port,
      socksPort: socks?.port,
      wsPath,
    }
  );

  const server = await playwright[browserName].launchServer(launchOptions);
  let shuttingDown = false;
  const shutdown = async (code = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    try {
      await server.close();
    } catch {
      // Best-effort close.
    }
    try {
      await socks?.close();
    } catch {
      // Best-effort close.
    }
    process.exit(code);
  };

  server.once?.('close', () => {
    void shutdown(0);
  });
  process.once('SIGTERM', () => {
    void shutdown(0);
  });
  process.once('SIGINT', () => {
    void shutdown(0);
  });

  process.stdout.write(`PLATE_PW_DOCKER_READY ${JSON.stringify({ wsPath })}\n`);
};

const isMain =
  process.env.PW_DOCKER_ENTRY_RUN === '1' ||
  (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]);

if (isMain) {
  runContainerServer().catch((error) => {
    process.stderr.write(
      `${error instanceof Error ? error.stack || error.message : String(error)}\n`
    );
    process.exit(1);
  });
}
