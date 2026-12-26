import { DEFAULT_DOCX_IMPORT_LIMITS } from '../../internal/docxPackage';
import { decideUrl } from '../../internal/listAndTableHelpers.internal';

export const MAX_REMOTE_IMAGE_BYTES = DEFAULT_DOCX_IMPORT_LIMITS.maxImageBytes;
export const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308]);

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

export type ResolvedAddress = Readonly<{ address: string; family: 4 | 6 }>;

export type ValidatedRemoteUrl =
  | Readonly<{ bareHost: string; isIp: boolean; ok: true; url: URL }>
  | Readonly<{ ok: false }>;

export type HopOutcome =
  | Readonly<{ bytes: Uint8Array; kind: 'ok' }>
  | Readonly<{ kind: 'redirect'; location: string }>
  | Readonly<{ kind: 'aborted' }>
  | Readonly<{ kind: 'error' }>;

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

export const classifyPublicIp = (ip: string): ResolvedAddress | null => {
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

export const validateRemoteImageUrl = (rawUrl: string): ValidatedRemoteUrl => {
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

export const resolveRedirectHop = (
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

export const exceedsMaxBytes = (contentLength: string | null): boolean => {
  if (!contentLength) return false;
  const declared = Number.parseInt(contentLength, 10);
  return Number.isFinite(declared) && declared > MAX_REMOTE_IMAGE_BYTES;
};

export const mergeChunks = (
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
