import { throwIfDocxAborted } from '../../internal/abort';
import { DEFAULT_DOCX_IMPORT_LIMITS } from '../../internal/docxPackage';
import { decideUrl } from '../../internal/listAndTableHelpers.internal';

const MAX_BYTES = DEFAULT_DOCX_IMPORT_LIMITS.maxImageBytes;
const MAX_REDIRECTS = 3;
const TIMEOUT_MS = 15_000;
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);
const FORBIDDEN_HOSTS = new Set([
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
const FORBIDDEN_SUFFIXES = [
  '.home.arpa',
  '.internal',
  '.lan',
  '.local',
  '.localdomain',
  '.localhost',
] as const;

type ResolvedAddr = Readonly<{ address: string; family: 4 | 6 }>;
type ValidUrl =
  | Readonly<{ bareHost: string; isIp: boolean; ok: true; url: URL }>
  | Readonly<{ ok: false }>;
type HopOutcome =
  | Readonly<{ bytes: Uint8Array; kind: 'ok' }>
  | Readonly<{ kind: 'redirect'; location: string }>
  | Readonly<{ kind: 'aborted' | 'error' }>;

type NodeDnsMod = Readonly<{
  lookup: (
    h: string,
    o: Readonly<{ all: true }>
  ) => Promise<ReadonlyArray<Readonly<{ address: string }>>>;
}>;
type NodeRes = Readonly<{
  headers?: Readonly<Record<string, string | string[] | undefined>>;
  on: {
    (e: 'data', fn: (c: Uint8Array) => void): void;
    (e: 'close' | 'end' | 'error', fn: () => void): void;
  };
  statusCode?: number;
}>;
type NodeReq = Readonly<{
  destroy: () => void;
  end: () => void;
  on: (e: 'error', fn: () => void) => void;
}>;
type NodeHttpMod = Readonly<{
  request: (
    url: URL,
    opts: Readonly<{
      agent: false;
      headers: Readonly<Record<string, string>>;
      lookup: (h: string, o: unknown, cb?: (...a: unknown[]) => void) => void;
      method: 'GET';
      servername?: string;
    }>,
    cb: (res: NodeRes) => void
  ) => NodeReq;
}>;

const parseIpv4Part = (p: string): number | null => {
  if (!p || p.length > 16) return null;
  const radix = /^0x[0-9a-f]+$/i.test(p)
    ? 16
    : /^0[0-7]+$/.test(p)
      ? 8
      : /^(?:0|[1-9]\d*)$/.test(p)
        ? 10
        : 0;
  if (!radix) return null;
  const v = Number.parseInt(radix === 16 ? p.slice(2) : p, radix);
  return Number.isSafeInteger(v) && v >= 0 ? v : null;
};

const parseIpv4 = (
  host: string
): readonly [number, number, number, number] | null => {
  const parts = host.trim().toLowerCase().split('.');
  if (parts.length === 0 || parts.length > 4) return null;
  const n = parts.map(parseIpv4Part);
  if (n.some((v) => v === null)) return null;
  const nums = n as number[];
  if (nums.length === 1) {
    const v = nums[0];
    return v > 0xff_ff_ff_ff
      ? null
      : [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
  }
  if (nums.length === 2) {
    return nums[0] > 255 || nums[1] > 0xff_ff_ff
      ? null
      : [nums[0], (nums[1] >>> 16) & 255, (nums[1] >>> 8) & 255, nums[1] & 255];
  }
  if (nums.length === 3) {
    return nums[0] > 255 || nums[1] > 255 || nums[2] > 0xff_ff
      ? null
      : [nums[0], nums[1], (nums[2] >>> 8) & 255, nums[2] & 255];
  }
  return nums.some((x) => x > 255)
    ? null
    : [nums[0], nums[1], nums[2], nums[3]];
};

const isBlockedIpv4 = ([a, b, c]: readonly [
  number,
  number,
  number,
  number,
]): boolean =>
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

const parseIpv6 = (raw: string): number[] | null => {
  if (!raw || raw.includes('%') || !raw.includes(':')) return null;
  let expanded = raw;
  const lastColon = raw.lastIndexOf(':');
  const tail = raw.slice(lastColon + 1);
  if (tail.includes('.')) {
    const v4 = parseIpv4(tail);
    if (!v4) return null;
    expanded = `${raw.slice(0, lastColon + 1)}${((v4[0] << 8) | v4[1]).toString(16)}:${((v4[2] << 8) | v4[3]).toString(16)}`;
  }
  const halves = expanded.split('::');
  if (halves.length > 2) return null;
  const parseSide = (s: string) => {
    if (!s) return [];
    const out: number[] = [];
    for (const g of s.split(':')) {
      if (!/^[0-9a-f]{1,4}$/i.test(g)) return null;
      out.push(Number.parseInt(g, 16));
    }
    return out;
  };
  const left = parseSide(halves[0] ?? '');
  if (!left) return null;
  if (halves.length === 1) return left.length === 8 ? left : null;
  const right = parseSide(halves[1] ?? '');
  const missing = right ? 8 - (left.length + right.length) : 0;
  return right && missing >= 1
    ? [...left, ...new Array<number>(missing).fill(0), ...right]
    : null;
};

const isBlockedIpv6 = (h: readonly number[]): boolean => {
  if (
    h[0] === 0 &&
    h[1] === 0 &&
    h[2] === 0 &&
    h[3] === 0 &&
    h[4] === 0 &&
    h[5] === 0xff_ff
  ) {
    return isBlockedIpv4([
      (h[6] >>> 8) & 255,
      h[6] & 255,
      (h[7] >>> 8) & 255,
      h[7] & 255,
    ]);
  }
  if ((h[0] & 0xe0_00) !== 0x20_00) return true;
  if (
    h[0] === 0x20_01 &&
    (h[1] === 0 ||
      (h[1] === 0x00_02 && h[2] === 0) ||
      (h[1] & 0xff_f0) === 0x00_10 ||
      (h[1] & 0xff_f0) === 0x00_20 ||
      h[1] === 0x0d_b8)
  ) {
    return true;
  }
  return h[0] === 0x20_02 || (h[0] === 0x3f_ff && (h[1] & 0xf0_00) === 0);
};

const stripBrackets = (h: string) => {
  const t = h.trim().toLowerCase();
  return t.startsWith('[') && t.endsWith(']') ? t.slice(1, -1) : t;
};

const classifyPublicIp = (ip: string): ResolvedAddr | null => {
  const bare = stripBrackets(ip);
  if (!bare || bare.includes('%')) return null;
  const v4 = parseIpv4(bare);
  if (v4) return isBlockedIpv4(v4) ? null : { address: bare, family: 4 };
  const v6 = bare.includes(':') ? parseIpv6(bare) : null;
  return v6 && !isBlockedIpv6(v6) ? { address: bare, family: 6 } : null;
};

const validateUrl = (rawUrl: string): ValidUrl => {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false };
  }
  if (
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.port !== ''
  ) {
    return { ok: false };
  }
  const rawHost = stripBrackets(parsed.hostname);
  if (!rawHost || rawHost.includes('%')) return { ok: false };
  if (rawHost.includes(':')) {
    const v6 = parseIpv6(rawHost);
    return v6 && !isBlockedIpv6(v6)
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
  const v4 = parseIpv4(bareHost);
  if (v4) {
    return isBlockedIpv4(v4)
      ? { ok: false }
      : { bareHost, isIp: true, ok: true, url: parsed };
  }
  const tld = bareHost.slice(bareHost.lastIndexOf('.') + 1);
  if (
    !bareHost.includes('.') ||
    /^(?:0x[0-9a-f]+|\d+)$/i.test(tld) ||
    FORBIDDEN_HOSTS.has(bareHost) ||
    FORBIDDEN_SUFFIXES.some((s) => bareHost.endsWith(s))
  ) {
    return { ok: false };
  }
  return { bareHost, isIp: false, ok: true, url: parsed };
};

const mergeChunks = (
  chunks: readonly Uint8Array[],
  total: number
): Uint8Array => {
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
};

const exceedsMax = (len: string | null) => {
  if (!len) return false;
  const n = Number.parseInt(len, 10);
  return Number.isFinite(n) && n > MAX_BYTES;
};

const singleHeader = (v: string | string[] | undefined): string | null =>
  typeof v === 'string'
    ? v
    : Array.isArray(v) && v.length === 1 && typeof v[0] === 'string'
      ? v[0]
      : null;

const resolveNodeRuntime = () => {
  let proc:
    | Readonly<{
        getBuiltinModule?: (id: string) => unknown;
        versions?: Readonly<{ node?: string }>;
      }>
    | undefined;
  try {
    proc =
      typeof process === 'object' && process !== null ? process : undefined;
  } catch {
    proc = undefined;
  }
  const load = <T>(id: string): T | null => {
    try {
      return typeof proc?.getBuiltinModule === 'function'
        ? ((proc.getBuiltinModule(id) as T | undefined) ?? null)
        : null;
    } catch {
      return null;
    }
  };
  const dns = load<NodeDnsMod>('node:dns/promises');
  const httpMod = load<NodeHttpMod>('node:http');
  const httpsMod = load<NodeHttpMod>('node:https');
  if (dns && httpMod && httpsMod) {
    return { kind: 'node' as const, runtime: { dns, httpMod, httpsMod } };
  }
  let isCf = false;
  try {
    isCf =
      (globalThis as Readonly<{ navigator?: Readonly<{ userAgent?: string }> }>)
        .navigator?.userAgent === 'Cloudflare-Workers';
  } catch {
    isCf = false;
  }
  return typeof proc?.versions?.node === 'string' && !isCf
    ? { kind: 'unsupported-node' as const }
    : { kind: 'web' as const };
};

const executeNodeHop = async (
  cur: Extract<ValidUrl, { ok: true }>,
  deadline: number,
  rt: { dns: NodeDnsMod; httpMod: NodeHttpMod; httpsMod: NodeHttpMod },
  signal?: AbortSignal
): Promise<HopOutcome> => {
  let addrs: readonly ResolvedAddr[];
  if (cur.isIp) {
    const entry = classifyPublicIp(cur.bareHost);
    if (!entry) return { kind: 'error' };
    addrs = [entry];
  } else {
    const rem = deadline - Date.now();
    if (signal?.aborted) return { kind: 'aborted' };
    if (rem <= 0) return { kind: 'error' };
    const resolved = await new Promise<
      | Readonly<{ addrs: readonly ResolvedAddr[]; kind: 'ok' }>
      | Readonly<{ kind: 'aborted' | 'error' }>
    >((resolve) => {
      let done = false;
      const fin = (
        r:
          | Readonly<{ addrs: readonly ResolvedAddr[]; kind: 'ok' }>
          | Readonly<{ kind: 'aborted' | 'error' }>
      ) => {
        if (done) return;
        done = true;
        clearTimeout(t);
        signal?.removeEventListener('abort', onAbort);
        resolve(r);
      };
      const onAbort = () => fin({ kind: 'aborted' });
      const t = setTimeout(() => fin({ kind: 'error' }), rem);
      signal?.addEventListener('abort', onAbort, { once: true });
      rt.dns
        .lookup(cur.bareHost, { all: true })
        .then((recs) => {
          const valid = recs.map((r) => classifyPublicIp(r.address));
          fin(
            valid.length > 0 && valid.every(Boolean)
              ? { addrs: valid as ResolvedAddr[], kind: 'ok' }
              : { kind: 'error' }
          );
        })
        .catch(() =>
          fin(signal?.aborted ? { kind: 'aborted' } : { kind: 'error' })
        );
    });
    if (resolved.kind !== 'ok') return resolved;
    ({ addrs } = resolved);
  }

  const rem = deadline - Date.now();
  if (signal?.aborted) return { kind: 'aborted' };
  const [primary] = addrs;
  if (rem <= 0 || !primary) return { kind: 'error' };
  const mod = cur.url.protocol === 'https:' ? rt.httpsMod : rt.httpMod;
  return new Promise<HopOutcome>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let req: NodeReq | undefined;
    const fin = (outcome: HopOutcome) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve(outcome);
    };
    const onAbort = () => {
      req?.destroy();
      fin({ kind: 'aborted' });
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      req = mod.request(
        cur.url,
        {
          agent: false,
          headers: { Host: cur.url.host },
          lookup: (_h, optsOrCb, cb) => {
            if (typeof optsOrCb === 'function') {
              (optsOrCb as (...a: unknown[]) => void)(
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
              cb?.(
                null,
                addrs.map((e) => ({ address: e.address, family: e.family }))
              );
              return;
            }
            const fam =
              typeof optsOrCb === 'number'
                ? optsOrCb
                : typeof optsOrCb === 'object' &&
                    optsOrCb !== null &&
                    'family' in optsOrCb &&
                    typeof optsOrCb.family === 'number'
                  ? optsOrCb.family
                  : undefined;
            const chosen =
              (fam === 4 || fam === 6
                ? addrs.find((e) => e.family === fam)
                : undefined) ?? primary;
            cb?.(null, chosen.address, chosen.family);
          },
          method: 'GET',
          ...(cur.url.protocol === 'https:' && !cur.isIp
            ? { servername: cur.bareHost }
            : {}),
        },
        (res) => {
          res.on('error', () => fin({ kind: 'error' }));
          const status = res.statusCode ?? 0;
          if (REDIRECT_STATUS.has(status)) {
            const loc = singleHeader(res.headers?.location);
            req?.destroy();
            fin(loc ? { kind: 'redirect', location: loc } : { kind: 'error' });
            return;
          }
          if (
            status < 200 ||
            status >= 300 ||
            exceedsMax(singleHeader(res.headers?.['content-length']))
          ) {
            req?.destroy();
            fin({ kind: 'error' });
            return;
          }
          const chunks: Uint8Array[] = [];
          let total = 0;
          res.on('data', (chunk) => {
            if (settled) return;
            total += chunk.byteLength;
            if (total > MAX_BYTES) {
              req?.destroy();
              fin({ kind: 'error' });
              return;
            }
            chunks.push(chunk);
          });
          res.on('end', () =>
            fin({ bytes: mergeChunks(chunks, total), kind: 'ok' })
          );
          res.on('close', () => fin({ kind: 'error' }));
        }
      );
      timer = setTimeout(() => {
        req?.destroy();
        fin({ kind: 'error' });
      }, rem);
      req.on('error', () => fin({ kind: 'error' }));
      req.end();
    } catch {
      fin({ kind: 'error' });
    }
  });
};

const raceAbort = <T>(p: Promise<T>, sig: AbortSignal): Promise<T> =>
  sig.aborted
    ? Promise.reject(new Error('Aborted'))
    : new Promise<T>((resolve, reject) => {
        const onAbort = () => reject(new Error('Aborted'));
        sig.addEventListener('abort', onAbort, { once: true });
        p.then(
          (v) => {
            sig.removeEventListener('abort', onAbort);
            resolve(v);
          },
          (error: unknown) => {
            sig.removeEventListener('abort', onAbort);
            reject(
              error instanceof Error ? error : new Error('Request failed')
            );
          }
        );
      });

const executeWebHop = async (
  cur: Extract<ValidUrl, { ok: true }>,
  deadline: number,
  signal?: AbortSignal
): Promise<HopOutcome> => {
  if (signal?.aborted) return { kind: 'aborted' };
  const rem = deadline - Date.now();
  if (rem <= 0) return { kind: 'error' };
  const ctl = new AbortController();
  const onAbort = () => ctl.abort();
  const timer = setTimeout(() => ctl.abort(), rem);
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const res = await fetch(cur.url.toString(), {
      redirect: 'manual',
      signal: ctl.signal,
    });
    if (res.type === 'opaqueredirect') {
      await res.body?.cancel().catch(() => {});
      return { kind: 'error' };
    }
    if (REDIRECT_STATUS.has(res.status)) {
      const loc = res.headers.get('location');
      await res.body?.cancel().catch(() => {});
      return loc ? { kind: 'redirect', location: loc } : { kind: 'error' };
    }
    if (!res.ok || exceedsMax(res.headers.get('content-length'))) {
      await res.body?.cancel().catch(() => {});
      return { kind: 'error' };
    }
    if (!res.body) {
      const cl = res.headers.get('content-length')?.trim() ?? '';
      const declared = /^\d+$/.test(cl) ? Number(cl) : -1;
      if (
        !Number.isSafeInteger(declared) ||
        declared < 0 ||
        declared > MAX_BYTES
      ) {
        return { kind: 'error' };
      }
      const bytes = new Uint8Array(
        await raceAbort(res.arrayBuffer(), ctl.signal)
      );
      return bytes.byteLength <= MAX_BYTES
        ? { bytes, kind: 'ok' }
        : { kind: 'error' };
    }
    const reader = res.body.getReader();
    const cancel = () => {
      void reader.cancel().catch(() => {});
    };
    ctl.signal.addEventListener('abort', cancel, { once: true });
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await raceAbort(reader.read(), ctl.signal);
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > MAX_BYTES) {
          await reader.cancel().catch(() => {});
          return { kind: 'error' };
        }
        chunks.push(value);
      }
    } finally {
      ctl.signal.removeEventListener('abort', cancel);
      reader.releaseLock();
    }
    return { bytes: mergeChunks(chunks, total), kind: 'ok' };
  } catch {
    return signal?.aborted ? { kind: 'aborted' } : { kind: 'error' };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
};

export const fetchSafeRemoteDocxImage = async (
  rawUrl: string,
  signal?: AbortSignal
): Promise<Uint8Array | null> => {
  throwIfDocxAborted(signal);
  let cur = validateUrl(rawUrl);
  if (!cur.ok) return null;
  const rt = resolveNodeRuntime();
  if (rt.kind === 'unsupported-node') return null;
  const deadline = Date.now() + TIMEOUT_MS;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    throwIfDocxAborted(signal);
    if (deadline - Date.now() <= 0) return null;
    const outcome =
      rt.kind === 'node'
        ? await executeNodeHop(cur, deadline, rt.runtime, signal)
        : await executeWebHop(cur, deadline, signal);
    if (outcome.kind === 'aborted') {
      throwIfDocxAborted(signal);
      return null;
    }
    if (outcome.kind === 'ok') return outcome.bytes;
    if (outcome.kind !== 'redirect' || hop === MAX_REDIRECTS) return null;
    const trimmed = outcome.location.trim();
    if (!trimmed) return null;
    let nextUrl: URL;
    try {
      nextUrl = new URL(trimmed, cur.url);
    } catch {
      return null;
    }
    if (cur.url.protocol === 'https:' && nextUrl.protocol !== 'https:') {
      return null;
    }
    const decision = decideUrl('image', nextUrl.toString());
    if (!decision.ok) return null;
    cur = validateUrl(decision.url);
    if (!cur.ok) return null;
  }
  return null;
};
