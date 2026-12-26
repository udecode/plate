import {
  classifyPublicIp,
  exceedsMaxBytes,
  type HopOutcome,
  MAX_REMOTE_IMAGE_BYTES,
  mergeChunks,
  REDIRECT_STATUS_CODES,
  type ResolvedAddress,
  type ValidatedRemoteUrl,
} from './remoteImageUrl.internal';

type NodeDnsPromisesModule = Readonly<{
  lookup: (
    hostname: string,
    options: Readonly<{ all: true }>
  ) => Promise<ReadonlyArray<Readonly<{ address: string }>>>;
}>;

type NodeIncomingMessageLike = Readonly<{
  headers?: Readonly<Record<string, string | string[] | undefined>>;
  on: {
    (event: 'data', listener: (chunk: Uint8Array) => void): void;
    (event: 'close' | 'end' | 'error', listener: () => void): void;
  };
  statusCode?: number;
}>;

type NodeClientRequestLike = Readonly<{
  destroy: () => void;
  end: () => void;
  on: (event: 'error', listener: () => void) => void;
}>;

type NodeLookupCallback = (...args: unknown[]) => void;

type NodeHttpModule = Readonly<{
  request: (
    url: URL,
    options: Readonly<{
      agent: false;
      headers: Readonly<Record<string, string>>;
      lookup: (
        hostname: string,
        optionsOrCb: unknown,
        cb?: NodeLookupCallback
      ) => void;
      method: 'GET';
      servername?: string;
    }>,
    callback: (res: NodeIncomingMessageLike) => void
  ) => NodeClientRequestLike;
}>;

type RuntimeProcessLike = Readonly<{
  getBuiltinModule?: (id: string) => unknown;
  versions?: Readonly<{ node?: string }>;
}>;

export type NodeImageRuntime = Readonly<{
  dns: NodeDnsPromisesModule;
  httpMod: NodeHttpModule;
  httpsMod: NodeHttpModule;
}>;

const getRuntimeProcess = (): RuntimeProcessLike | undefined => {
  try {
    return typeof process === 'object' && process !== null
      ? process
      : undefined;
  } catch {
    return undefined;
  }
};

const isCloudflareWorkers = (): boolean => {
  try {
    const nav = (
      globalThis as Readonly<{
        navigator?: Readonly<{ userAgent?: string }>;
      }>
    ).navigator;
    return nav?.userAgent === 'Cloudflare-Workers';
  } catch {
    return false;
  }
};

const loadNodeBuiltin = <T>(
  proc: RuntimeProcessLike | undefined,
  specifier: string
): T | null => {
  try {
    if (typeof proc?.getBuiltinModule === 'function') {
      return (proc.getBuiltinModule(specifier) as T | undefined) ?? null;
    }
  } catch {
    // Non-Node runtimes do not expose Node built-ins.
  }
  return null;
};

export const resolveNodeImageRuntime = ():
  | Readonly<{ kind: 'node'; runtime: NodeImageRuntime }>
  | Readonly<{ kind: 'web' }>
  | Readonly<{ kind: 'unsupported-node' }> => {
  const proc = getRuntimeProcess();
  const dns = loadNodeBuiltin<NodeDnsPromisesModule>(proc, 'node:dns/promises');
  const httpMod = loadNodeBuiltin<NodeHttpModule>(proc, 'node:http');
  const httpsMod = loadNodeBuiltin<NodeHttpModule>(proc, 'node:https');

  if (dns && httpMod && httpsMod) {
    return { kind: 'node', runtime: { dns, httpMod, httpsMod } };
  }

  // Fail closed on Node runtimes lacking process.getBuiltinModule rather than
  // silently downgrading to unpinned fetch without DNS IP validation.
  if (typeof proc?.versions?.node === 'string' && !isCloudflareWorkers()) {
    return { kind: 'unsupported-node' };
  }

  return { kind: 'web' };
};

const singleHeaderString = (
  value: string | string[] | undefined
): string | null => {
  if (typeof value === 'string') return value;
  if (
    Array.isArray(value) &&
    value.length === 1 &&
    typeof value[0] === 'string'
  ) {
    return value[0];
  }
  return null;
};

const resolveHostAddressesBounded = (
  dns: NodeDnsPromisesModule,
  hostname: string,
  remainingMs: number,
  signal?: AbortSignal
): Promise<
  | Readonly<{ addresses: readonly ResolvedAddress[]; kind: 'ok' }>
  | Readonly<{ kind: 'aborted' | 'error' }>
> => {
  if (signal?.aborted) return Promise.resolve({ kind: 'aborted' });
  if (remainingMs <= 0) return Promise.resolve({ kind: 'error' });

  return new Promise((resolve) => {
    let settled = false;
    const finish = (
      result:
        | Readonly<{ addresses: readonly ResolvedAddress[]; kind: 'ok' }>
        | Readonly<{ kind: 'aborted' | 'error' }>
    ) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve(result);
    };

    const onAbort = () => finish({ kind: 'aborted' });
    const timer = setTimeout(() => finish({ kind: 'error' }), remainingMs);
    signal?.addEventListener('abort', onAbort, { once: true });

    dns
      .lookup(hostname, { all: true })
      .then((records) => {
        if (records.length === 0) {
          finish({ kind: 'error' });
          return;
        }
        const validated: ResolvedAddress[] = [];
        for (const record of records) {
          const entry = classifyPublicIp(record.address);
          if (!entry) {
            finish({ kind: 'error' });
            return;
          }
          validated.push(entry);
        }
        finish({ addresses: validated, kind: 'ok' });
      })
      .catch(() => {
        finish(signal?.aborted ? { kind: 'aborted' } : { kind: 'error' });
      });
  });
};

const requestPinnedNodeHop = (
  mod: NodeHttpModule,
  url: URL,
  bareHost: string,
  isIp: boolean,
  addresses: readonly ResolvedAddress[],
  remainingMs: number,
  signal?: AbortSignal
): Promise<HopOutcome> => {
  if (signal?.aborted) return Promise.resolve({ kind: 'aborted' });
  const [primary] = addresses;
  if (remainingMs <= 0 || !primary) {
    return Promise.resolve({ kind: 'error' });
  }

  const isHttps = url.protocol === 'https:';

  return new Promise<HopOutcome>((resolve) => {
    let settled = false;
    let totalTimer: ReturnType<typeof setTimeout> | undefined;
    let req: NodeClientRequestLike | undefined;

    const onAbort = () => {
      req?.destroy();
      finish({ kind: 'aborted' });
    };

    const finish = (outcome: HopOutcome) => {
      if (settled) return;
      settled = true;
      if (totalTimer !== undefined) {
        clearTimeout(totalTimer);
        totalTimer = undefined;
      }
      signal?.removeEventListener('abort', onAbort);
      resolve(outcome);
    };

    signal?.addEventListener('abort', onAbort, { once: true });

    try {
      req = mod.request(
        url,
        {
          agent: false,
          headers: { Host: url.host },
          lookup: (_host, optsOrCb, maybeCb) => {
            if (typeof optsOrCb === 'function') {
              (optsOrCb as NodeLookupCallback)(
                null,
                primary.address,
                primary.family
              );
              return;
            }
            if (
              typeof optsOrCb === 'object' &&
              optsOrCb !== null &&
              'all' in optsOrCb &&
              optsOrCb.all === true
            ) {
              maybeCb?.(
                null,
                addresses.map((entry) => ({
                  address: entry.address,
                  family: entry.family,
                }))
              );
              return;
            }
            const requestedFamily =
              typeof optsOrCb === 'number'
                ? optsOrCb
                : typeof optsOrCb === 'object' &&
                    optsOrCb !== null &&
                    'family' in optsOrCb &&
                    typeof optsOrCb.family === 'number'
                  ? optsOrCb.family
                  : undefined;
            const chosen =
              (requestedFamily === 4 || requestedFamily === 6
                ? addresses.find((entry) => entry.family === requestedFamily)
                : undefined) ?? primary;
            maybeCb?.(null, chosen.address, chosen.family);
          },
          method: 'GET',
          ...(isHttps && !isIp ? { servername: bareHost } : {}),
        },
        (res) => {
          res.on('error', () => finish({ kind: 'error' }));
          const status = res.statusCode ?? 0;

          if (REDIRECT_STATUS_CODES.has(status)) {
            const location = singleHeaderString(res.headers?.location);
            req?.destroy();
            finish(
              location ? { kind: 'redirect', location } : { kind: 'error' }
            );
            return;
          }

          if (status < 200 || status >= 300) {
            req?.destroy();
            finish({ kind: 'error' });
            return;
          }

          if (
            exceedsMaxBytes(singleHeaderString(res.headers?.['content-length']))
          ) {
            req?.destroy();
            finish({ kind: 'error' });
            return;
          }

          const chunks: Uint8Array[] = [];
          let total = 0;

          res.on('data', (chunk: Uint8Array) => {
            if (settled) return;
            total += chunk.byteLength;
            if (total > MAX_REMOTE_IMAGE_BYTES) {
              req?.destroy();
              finish({ kind: 'error' });
              return;
            }
            chunks.push(chunk);
          });
          res.on('end', () => {
            if (settled) return;
            finish({ bytes: mergeChunks(chunks, total), kind: 'ok' });
          });
          res.on('close', () => finish({ kind: 'error' }));
        }
      );

      totalTimer = setTimeout(() => {
        req?.destroy();
        finish({ kind: 'error' });
      }, remainingMs);
      req.on('error', () => finish({ kind: 'error' }));
      req.end();
    } catch {
      finish({ kind: 'error' });
    }
  });
};

export const executeNodePinnedHop = async (
  current: Extract<ValidatedRemoteUrl, { ok: true }>,
  deadline: number,
  runtime: NodeImageRuntime,
  signal?: AbortSignal
): Promise<HopOutcome> => {
  let addresses: readonly ResolvedAddress[];

  if (current.isIp) {
    const entry = classifyPublicIp(current.bareHost);
    if (!entry) return { kind: 'error' };
    addresses = [entry];
  } else {
    const resolved = await resolveHostAddressesBounded(
      runtime.dns,
      current.bareHost,
      deadline - Date.now(),
      signal
    );
    if (resolved.kind !== 'ok') return resolved;
    ({ addresses } = resolved);
  }

  const mod =
    current.url.protocol === 'https:' ? runtime.httpsMod : runtime.httpMod;
  return requestPinnedNodeHop(
    mod,
    current.url,
    current.bareHost,
    current.isIp,
    addresses,
    deadline - Date.now(),
    signal
  );
};
