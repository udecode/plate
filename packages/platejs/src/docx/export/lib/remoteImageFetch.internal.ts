import { throwIfDocxAborted } from '../../internal/abort';
import { DEFAULT_DOCX_IMPORT_LIMITS } from '../../internal/docxPackage';
import { decideUrl } from '../../internal/listAndTableHelpers.internal';

const MAX_REMOTE_IMAGE_BYTES = DEFAULT_DOCX_IMPORT_LIMITS.maxImageBytes;
const MAX_REMOTE_IMAGE_REDIRECTS = 3;
const REMOTE_IMAGE_TIMEOUT_MS = 15_000;
const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308]);

const FORBIDDEN_HOSTNAMES = new Set([
  'instance-data',
  'ip6-localhost',
  'ip6-loopback',
  'localhost',
  'localhost.localdomain',
  'metadata',
  'metadata.azure.internal',
  'metadata.goog',
  'metadata.google.internal',
]);

const FORBIDDEN_HOSTNAME_SUFFIXES = [
  '.home.arpa',
  '.internal',
  '.lan',
  '.local',
  '.localdomain',
  '.localhost',
] as const;

type Ipv4Octets = readonly [number, number, number, number];
type Ipv6Hextets = readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];
type ResolvedAddress = Readonly<{ address: string; family: 4 | 6 }>;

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

type ValidatedRemoteUrl =
  | Readonly<{ bareHost: string; isIp: boolean; ok: true; url: URL }>
  | Readonly<{ ok: false }>;

type HopOutcome =
  | Readonly<{ bytes: Uint8Array; kind: 'ok' }>
  | Readonly<{ kind: 'redirect'; location: string }>
  | Readonly<{ kind: 'aborted' }>
  | Readonly<{ kind: 'error' }>;

type RuntimeProcessLike = Readonly<{
  getBuiltinModule?: (id: string) => unknown;
  versions?: Readonly<{ node?: string }>;
}>;

const parseIpv4Part = (part: string): number | null => {
  if (!part || part.length > 16) return null;
  if (/^0x[0-9a-f]+$/i.test(part)) {
    const val = Number.parseInt(part.slice(2), 16);
    return Number.isSafeInteger(val) && val >= 0 ? val : null;
  }
  if (/^0[0-7]+$/.test(part)) {
    const val = Number.parseInt(part, 8);
    return Number.isSafeInteger(val) && val >= 0 ? val : null;
  }
  if (/^(?:0|[1-9]\d*)$/.test(part)) {
    const val = Number.parseInt(part, 10);
    return Number.isSafeInteger(val) && val >= 0 ? val : null;
  }
  return null;
};

const parseIpv4Octets = (host: string): Ipv4Octets | null => {
  const cleaned = host.trim().toLowerCase();
  if (!cleaned) return null;

  const parts = cleaned.split('.');
  if (parts.length === 0 || parts.length > 4) return null;

  const nums: number[] = [];
  for (const part of parts) {
    const value = parseIpv4Part(part);
    if (value === null) return null;
    nums.push(value);
  }

  if (nums.length === 1) {
    const [v] = nums as [number];
    return v > 0xff_ff_ff_ff
      ? null
      : [(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff];
  }
  if (nums.length === 2) {
    const [n0, n1] = nums as [number, number];
    return n0 > 255 || n1 > 0xff_ff_ff
      ? null
      : [n0, (n1 >>> 16) & 0xff, (n1 >>> 8) & 0xff, n1 & 0xff];
  }
  if (nums.length === 3) {
    const [n0, n1, n2] = nums as [number, number, number];
    return n0 > 255 || n1 > 255 || n2 > 0xff_ff
      ? null
      : [n0, n1, (n2 >>> 8) & 0xff, n2 & 0xff];
  }
  const [n0, n1, n2, n3] = nums as [number, number, number, number];
  return n0 > 255 || n1 > 255 || n2 > 255 || n3 > 255 ? null : [n0, n1, n2, n3];
};

const isBlockedIpv4 = ([a, b, c]: Ipv4Octets): boolean =>
  a === 0 ||
  a === 10 ||
  (a === 100 && b >= 64 && b <= 127) ||
  a === 127 ||
  (a === 169 && b === 254) ||
  (a === 172 && b >= 16 && b <= 31) ||
  (a === 192 && b === 0 && (c === 0 || c === 2)) ||
  (a === 192 && b === 88 && c === 99) ||
  (a === 192 && b === 168) ||
  (a === 198 && (b === 18 || b === 19)) ||
  (a === 198 && b === 51 && c === 100) ||
  (a === 203 && b === 0 && c === 113) ||
  a >= 224;

const parseIpv6Hextets = (raw: string): Ipv6Hextets | null => {
  if (!raw || raw.includes('%') || !raw.includes(':')) return null;

  let expanded = raw;
  const lastColon = raw.lastIndexOf(':');
  const tail = raw.slice(lastColon + 1);
  if (tail.includes('.')) {
    const v4 = parseIpv4Octets(tail);
    if (!v4) return null;
    expanded = `${raw.slice(0, lastColon + 1)}${((v4[0] << 8) | v4[1]).toString(16)}:${((v4[2] << 8) | v4[3]).toString(16)}`;
  }

  const parts = expanded.split('::');
  if (parts.length > 2) return null;

  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const out: number[] = [];
    for (const group of side.split(':')) {
      if (!/^[0-9a-f]{1,4}$/i.test(group)) return null;
      out.push(Number.parseInt(group, 16));
    }
    return out;
  };

  const toHextets = (values: readonly number[]): Ipv6Hextets | null =>
    values.length === 8
      ? [
          values[0],
          values[1],
          values[2],
          values[3],
          values[4],
          values[5],
          values[6],
          values[7],
        ]
      : null;

  const left = parseSide(parts[0] ?? '');
  if (!left) return null;
  if (parts.length === 1) {
    return toHextets(left);
  }

  const right = parseSide(parts[1] ?? '');
  if (!right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;

  return toHextets([...left, ...new Array<number>(missing).fill(0), ...right]);
};

// Allow only IANA Global Unicast (2000::/3 excluding special-purpose sub-blocks)
// and IPv4-mapped addresses (::ffff:0:0/96) wrapping a public IPv4 address.
const isBlockedIpv6Hextets = ([
  h0,
  h1,
  h2,
  h3,
  h4,
  h5,
  h6,
  h7,
]: Ipv6Hextets): boolean => {
  if (
    h0 === 0 &&
    h1 === 0 &&
    h2 === 0 &&
    h3 === 0 &&
    h4 === 0 &&
    h5 === 0xff_ff
  ) {
    return isBlockedIpv4([
      (h6 >>> 8) & 0xff,
      h6 & 0xff,
      (h7 >>> 8) & 0xff,
      h7 & 0xff,
    ]);
  }
  if ((h0 & 0xe0_00) !== 0x20_00) return true;
  if (
    h0 === 0x20_01 &&
    (h1 === 0 ||
      (h1 === 0x00_02 && h2 === 0) ||
      (h1 & 0xff_f0) === 0x00_10 ||
      (h1 & 0xff_f0) === 0x00_20 ||
      h1 === 0x0d_b8)
  ) {
    return true;
  }
  if (h0 === 0x20_02) return true;
  if (h0 === 0x3f_ff && (h1 & 0xf0_00) === 0) return true;
  return false;
};

const stripBrackets = (host: string): string => {
  const trimmed = host.trim().toLowerCase();
  return trimmed.startsWith('[') && trimmed.endsWith(']')
    ? trimmed.slice(1, -1)
    : trimmed;
};

const classifyPublicIp = (ip: string): ResolvedAddress | null => {
  const bare = stripBrackets(ip);
  if (!bare || bare.includes('%')) return null;

  const v4 = parseIpv4Octets(bare);
  if (v4) {
    return isBlockedIpv4(v4) ? null : { address: bare, family: 4 };
  }
  if (bare.includes(':')) {
    const hextets = parseIpv6Hextets(bare);
    return hextets && !isBlockedIpv6Hextets(hextets)
      ? { address: bare, family: 6 }
      : null;
  }
  return null;
};

const validateRemoteImageUrl = (rawUrl: string): ValidatedRemoteUrl => {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false };
  }
  if (parsed.username !== '' || parsed.password !== '') {
    return { ok: false };
  }
  // WHATWG URL normalizes :80 for http: and :443 for https: to ''.
  if (parsed.port !== '') {
    return { ok: false };
  }

  const rawHost = stripBrackets(parsed.hostname);
  if (!rawHost || rawHost.includes('%')) {
    return { ok: false };
  }

  if (rawHost.includes(':')) {
    const hextets = parseIpv6Hextets(rawHost);
    return hextets && !isBlockedIpv6Hextets(hextets)
      ? { bareHost: rawHost, isIp: true, ok: true, url: parsed }
      : { ok: false };
  }

  const bareHost = rawHost.endsWith('.') ? rawHost.slice(0, -1) : rawHost;
  if (
    !bareHost ||
    bareHost.startsWith('.') ||
    bareHost.endsWith('.') ||
    bareHost.includes('..')
  ) {
    return { ok: false };
  }

  const v4 = parseIpv4Octets(bareHost);
  if (v4) {
    return isBlockedIpv4(v4)
      ? { ok: false }
      : { bareHost, isIp: true, ok: true, url: parsed };
  }

  // Reject numeric TLDs (including malformed octal IPv4 like 172.018.0.1).
  const lastLabel = bareHost.slice(bareHost.lastIndexOf('.') + 1);
  if (
    !bareHost.includes('.') ||
    /^(?:0x[0-9a-f]+|\d+)$/i.test(lastLabel) ||
    FORBIDDEN_HOSTNAMES.has(bareHost) ||
    FORBIDDEN_HOSTNAME_SUFFIXES.some((suffix) => bareHost.endsWith(suffix))
  ) {
    return { ok: false };
  }

  return { bareHost, isIp: false, ok: true, url: parsed };
};

const resolveRedirectHop = (
  currentUrl: URL,
  location: string
): ValidatedRemoteUrl => {
  const trimmed = location.trim();
  if (!trimmed) return { ok: false };

  let next: URL;
  try {
    next = new URL(trimmed, currentUrl);
  } catch {
    return { ok: false };
  }

  if (currentUrl.protocol === 'https:' && next.protocol !== 'https:') {
    return { ok: false };
  }

  const decision = decideUrl('image', next.toString());
  if (!decision.ok) return { ok: false };

  return validateRemoteImageUrl(decision.url);
};

const exceedsMaxBytes = (contentLength: string | null): boolean => {
  if (!contentLength) return false;
  const declared = Number.parseInt(contentLength, 10);
  return Number.isFinite(declared) && declared > MAX_REMOTE_IMAGE_BYTES;
};

const mergeChunks = (
  chunks: readonly Uint8Array[],
  total: number
): Uint8Array => {
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
};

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

const raceAbort = <T>(
  promise: Promise<T>,
  hopSignal: AbortSignal
): Promise<T> => {
  if (hopSignal.aborted) {
    return Promise.reject(new Error('Aborted'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error('Aborted'));
    hopSignal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        hopSignal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        hopSignal.removeEventListener('abort', onAbort);
        reject(error instanceof Error ? error : new Error('Request failed'));
      }
    );
  });
};

const readBoundedFetchBytes = async (
  response: Response,
  hopSignal: AbortSignal
): Promise<Uint8Array | null> => {
  if (exceedsMaxBytes(response.headers.get('content-length'))) {
    await response.body?.cancel().catch(() => {});
    return null;
  }

  if (!response.body) {
    const contentLength = response.headers.get('content-length');
    if (contentLength === null || !/^\d+$/.test(contentLength.trim())) {
      return null;
    }
    const declared = Number(contentLength.trim());
    if (!Number.isSafeInteger(declared) || declared > MAX_REMOTE_IMAGE_BYTES) {
      return null;
    }
    const bytes = new Uint8Array(
      await raceAbort(response.arrayBuffer(), hopSignal)
    );
    return bytes.byteLength <= MAX_REMOTE_IMAGE_BYTES ? bytes : null;
  }

  const reader = response.body.getReader();
  const onAbort = () => {
    void reader.cancel().catch(() => {});
  };
  hopSignal.addEventListener('abort', onAbort, { once: true });

  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await raceAbort(reader.read(), hopSignal);
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > MAX_REMOTE_IMAGE_BYTES) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    hopSignal.removeEventListener('abort', onAbort);
    reader.releaseLock();
  }

  return mergeChunks(chunks, total);
};

const executeWebFetchHop = async (
  current: Extract<ValidatedRemoteUrl, { ok: true }>,
  deadline: number,
  signal?: AbortSignal
): Promise<HopOutcome> => {
  if (signal?.aborted) return { kind: 'aborted' };
  const remainingMs = deadline - Date.now();
  if (remainingMs <= 0) return { kind: 'error' };

  const hopController = new AbortController();
  const onAbort = () => hopController.abort();
  const timer = setTimeout(() => hopController.abort(), remainingMs);
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    const response = await fetch(current.url.toString(), {
      redirect: 'manual',
      signal: hopController.signal,
    });

    if (response.type === 'opaqueredirect') {
      await response.body?.cancel().catch(() => {});
      return { kind: 'error' };
    }

    if (REDIRECT_STATUS_CODES.has(response.status)) {
      const location = response.headers.get('location');
      await response.body?.cancel().catch(() => {});
      return location ? { kind: 'redirect', location } : { kind: 'error' };
    }

    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return { kind: 'error' };
    }

    const bytes = await readBoundedFetchBytes(response, hopController.signal);
    return bytes ? { bytes, kind: 'ok' } : { kind: 'error' };
  } catch {
    return signal?.aborted ? { kind: 'aborted' } : { kind: 'error' };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
};

const executeNodePinnedHop = async (
  current: Extract<ValidatedRemoteUrl, { ok: true }>,
  deadline: number,
  dns: NodeDnsPromisesModule,
  httpMod: NodeHttpModule,
  httpsMod: NodeHttpModule,
  signal?: AbortSignal
): Promise<HopOutcome> => {
  let addresses: readonly ResolvedAddress[];

  if (current.isIp) {
    const entry = classifyPublicIp(current.bareHost);
    if (!entry) return { kind: 'error' };
    addresses = [entry];
  } else {
    const resolved = await resolveHostAddressesBounded(
      dns,
      current.bareHost,
      deadline - Date.now(),
      signal
    );
    if (resolved.kind !== 'ok') return resolved;
    ({ addresses } = resolved);
  }

  const mod = current.url.protocol === 'https:' ? httpsMod : httpMod;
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

/**
 * Fetch a remote HTTP(S) image for DOCX export while enforcing public-host
 * destination checks, standard ports, bounded redirect-hop validation, DNS IP
 * pinning in Node runtimes, timeouts, and size limits.
 */
export const fetchSafeRemoteDocxImage = async (
  rawUrl: string,
  signal?: AbortSignal
): Promise<Uint8Array | null> => {
  throwIfDocxAborted(signal);

  const initial = validateRemoteImageUrl(rawUrl);
  if (!initial.ok) return null;

  const proc = getRuntimeProcess();
  const dns = loadNodeBuiltin<NodeDnsPromisesModule>(proc, 'node:dns/promises');
  const httpMod = loadNodeBuiltin<NodeHttpModule>(proc, 'node:http');
  const httpsMod = loadNodeBuiltin<NodeHttpModule>(proc, 'node:https');
  const nodeRuntime =
    dns && httpMod && httpsMod ? { dns, httpMod, httpsMod } : null;

  // Fail closed on Node runtimes lacking process.getBuiltinModule rather than
  // silently downgrading to unpinned fetch without DNS IP validation.
  if (
    !nodeRuntime &&
    typeof proc?.versions?.node === 'string' &&
    !isCloudflareWorkers()
  ) {
    return null;
  }

  const deadline = Date.now() + REMOTE_IMAGE_TIMEOUT_MS;
  let current = initial;

  for (let hop = 0; hop <= MAX_REMOTE_IMAGE_REDIRECTS; hop += 1) {
    throwIfDocxAborted(signal);
    if (deadline - Date.now() <= 0) return null;

    const outcome = nodeRuntime
      ? await executeNodePinnedHop(
          current,
          deadline,
          nodeRuntime.dns,
          nodeRuntime.httpMod,
          nodeRuntime.httpsMod,
          signal
        )
      : await executeWebFetchHop(current, deadline, signal);

    if (outcome.kind === 'aborted') {
      throwIfDocxAborted(signal);
      return null;
    }
    if (outcome.kind === 'ok') return outcome.bytes;
    if (outcome.kind !== 'redirect' || hop === MAX_REMOTE_IMAGE_REDIRECTS) {
      return null;
    }

    const next = resolveRedirectHop(current.url, outcome.location);
    if (!next.ok) return null;
    current = next;
  }

  return null;
};
