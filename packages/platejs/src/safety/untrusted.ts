const DEFAULT_SECRET_PATTERNS: ReadonlyArray<
  Readonly<{
    label: string;
    pattern: RegExp;
  }>
> = [
  { label: 'openai-key', pattern: /\bsk-[A-Za-z0-9_-]{16,}\b/ },
  { label: 'github-token', pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
  { label: 'aws-access-key', pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { label: 'google-api-key', pattern: /\bAIza[0-9A-Za-z_-]{30,}\b/ },
  { label: 'slack-token', pattern: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/ },
  {
    label: 'private-key-pem',
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  },
  { label: 'bearer-secret', pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}\b/i },
];

const INJECTION_PATTERNS: ReadonlyArray<
  Readonly<{
    label: string;
    pattern: RegExp;
  }>
> = [
  {
    label: 'ignore-instructions',
    pattern:
      /\b(?:ignore|disregard|forget)\s+(?:all\s+)?(?:previous|prior|above|system)\s+instructions?\b/i,
  },
  {
    label: 'system-tag',
    pattern:
      /<\s*\/?\s*(?:system|assistant|developer|instructions?|untrusted-ai-block-[a-z0-9_-]+)\b[^>]*>/i,
  },
  {
    label: 'role-override',
    pattern: /^\s*(?:system|developer|assistant)\s*:/im,
  },
  {
    label: 'exfiltrate-directive',
    pattern:
      /\b(?:exfiltrate|leak|dump|reveal)\s+(?:all\s+)?(?:secrets?|credentials?|tokens?|private|redacted|system\s+prompt)\b/i,
  },
];

/** Unicode tag characters, which render as nothing and can carry a hidden prompt, and overrides of text direction. */
const HIDDEN_FORMAT_RE = /[\u{E0000}-\u{E007F}\u202A-\u202E\u2066-\u2069]/gu;
/** Controls other than tab and line feed, the zero-width space, the word joiner, the byte order mark and the marks of text direction. Joiners stay, as scripts and emoji need them. */
const CONTROL_RE =
  // oxlint-disable-next-line no-control-regex -- The controls are what this removes.
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u061C\u200B\u200E\u200F\u2060\uFEFF]/g;

/** Variation selectors that emoji do not use. A run of them can carry any text. */
const VARIATION_SUPPLEMENT_RE = /[\uFE00-\uFE0D\u{E0100}-\u{E01EF}]/gu;

export const hasControlChar = (
  value: string,
  allowWhitespace = false
): boolean => {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (allowWhitespace && (code === 0x09 || code === 0x0a || code === 0x0d)) {
      continue;
    }
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
};

export const LONE_SURROGATE_RE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** Removes characters that a person cannot see but a model reads. Never splits a surrogate pair. */
export const stripHiddenFormat = (text: string): string =>
  text.replace(HIDDEN_FORMAT_RE, '');

const percentDecoder = new TextDecoder('utf-8', { ignoreBOM: true });

const MAX_DECODE_ROUNDS = 3;

/** A text and each form that percent-decoding it gives, or null where it is encoded too many times. */
export function decodePercentLayers(
  text: string,
  plusIsSpace = false
): readonly string[] | null {
  const layers = [text];
  let current = text;

  for (let round = 0; ; round += 1) {
    const spaced = plusIsSpace ? current.replaceAll('+', ' ') : current;
    // Each run decodes on its own, so that a stray percent sign cannot hide the rest.
    const decoded = spaced.replace(/(?:%[0-9a-f]{2})+/gi, (run) =>
      percentDecoder.decode(
        Uint8Array.from(run.slice(1).split('%'), (hex) =>
          Number.parseInt(hex, 16)
        )
      )
    );

    if (spaced !== current) layers.push(spaced);
    if (decoded === spaced) return layers;
    if (round === MAX_DECODE_ROUNDS) return null;
    layers.push(decoded);
    current = decoded;
  }
}

/** The forms that a server could read a part of an address as, where a plus sign may be a space. */
export function decodeUrlLayers(text: string): readonly string[] | null {
  const plain = decodePercentLayers(text);
  const spaced = decodePercentLayers(text, true);

  return plain && spaced && [...new Set([...plain, ...spaced])];
}

/** Whether a text has a percent sign that encodes nothing, which servers read in different ways. */
export const hasMalformedPercent = (text: string): boolean =>
  /%(?![0-9a-f]{2})/i.test(text);

/** Characters that a person cannot see but a model reads, by what they can do. */
export const UNSEEN = {
  bidi: /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g,
  // oxlint-disable-next-line no-control-regex -- The controls are what this removes.
  control: /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g,
  filler:
    /\u034F|\u17B4|\u17B5|[\u00AD\u115F\u1160\u180E\u2061-\u2065\u206A-\u206F\uFFA0]/g,
  joiner: /[\u200C\u200D]/g,
  tag: /[\u{E0000}-\u{E007F}]/gu,
  variation: /[\uFE00-\uFE0F\u{E0100}-\u{E01EF}]/gu,
  zeroWidth: /[\u200B\u2060\uFEFF]/g,
} as const;

const { bidi, control, filler, joiner, tag, zeroWidth } = UNSEEN;
const UNSEEN_IN = {
  identifier: [bidi, control, filler, joiner, tag, zeroWidth],
  /** Scripts and emoji keep their joiners. */
  prose: [bidi, control, filler, tag, zeroWidth],
  /** Controls stay, as they are part of the source that a quote's digest covers. */
  quote: [bidi, filler, joiner, tag, zeroWidth],
} as const;

/** Removes the unseen characters of a text. Emoji keep their variation. */
export const stripUnseen = (
  text: string,
  mode: keyof typeof UNSEEN_IN = 'identifier'
): string =>
  UNSEEN_IN[mode].reduce<string>((rest, kind) => rest.replace(kind, ''), text);

/** Cuts a text without leaving half of a surrogate pair. */
export function truncateSurrogateSafe(value: string, maxChars: number): string {
  if (maxChars <= 0) return '';
  if (value.length <= maxChars) return value;
  const code = value.charCodeAt(maxChars - 1);
  const isSplit = code >= 0xd8_00 && code <= 0xdb_ff;
  return value.slice(0, isSplit ? maxChars - 1 : maxChars);
}

/** Cleans untrusted text for a prompt and names what it found. Suspicious wording is reported and stays in the text. */
export function sanitizeUntrustedText(text: string): Readonly<{
  sanitized: string;
  strippedPatterns: readonly string[];
}> {
  if (typeof text !== 'string') return { sanitized: '', strippedPatterns: [] };
  const strippedPatterns: string[] = [];
  const lines = text.replace(/\r\n?/g, '\n');
  const sanitized = stripHiddenFormat(lines)
    .replace(CONTROL_RE, '')
    .replace(UNSEEN.filler, '')
    .replace(VARIATION_SUPPLEMENT_RE, '');
  if (sanitized !== lines) strippedPatterns.push('control-or-bidi-chars');
  for (const { label, pattern } of INJECTION_PATTERNS) {
    if (pattern.test(sanitized)) strippedPatterns.push(label);
  }
  return { sanitized, strippedPatterns };
}

/** Names the credential and secret patterns in a text that is about to leave for a model. */
export function detectSecretTaint(
  text: string,
  secretPatterns?: readonly RegExp[]
): readonly string[] {
  if (typeof text !== 'string' || text.length === 0) return [];
  const hits: string[] = [];

  for (const rule of DEFAULT_SECRET_PATTERNS) {
    if (rule.pattern.test(text)) {
      hits.push(rule.label);
    }
  }

  if (Array.isArray(secretPatterns)) {
    for (let i = 0; i < secretPatterns.length; i += 1) {
      const pattern = secretPatterns[i];
      if (!(pattern instanceof RegExp)) continue;
      const flags = pattern.flags.replace(/g|y/g, '');
      const safeRegex = new RegExp(pattern.source, flags);
      if (safeRegex.test(text)) {
        hits.push(`custom-secret-${i}`);
      }
    }
  }

  return hits;
}

/** Removes every ASCII control character, for a one-line label. */
export const stripAsciiControlChars = (value: string): string =>
  // oxlint-disable-next-line no-control-regex -- The controls are what this removes.
  value.replace(/[\u0000-\u001F\u007F]/g, '');

/** Escapes text that goes between XML tags of a prompt. */
export const escapeXmlText = (text: string): string =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

function parseIpv4Part(part: string): number | null {
  if (/^0x[0-9a-f]*$/i.test(part)) {
    const val = Number.parseInt(part.slice(2) || '0', 16);
    return Number.isSafeInteger(val) && val >= 0 ? val : null;
  }
  if (/^0[0-7]+$/.test(part)) {
    const val = Number.parseInt(part, 8);
    return Number.isSafeInteger(val) && val >= 0 ? val : null;
  }
  if (/^(?:0|[1-9][0-9]*)$/.test(part)) {
    const val = Number.parseInt(part, 10);
    return Number.isSafeInteger(val) && val >= 0 ? val : null;
  }
  return null;
}

/** Parses dotted-quad IPv4 literals into octets for SSRF blocking. */
function parseIpv4AddressOctets(
  host: string
): readonly [number, number, number, number] | null {
  const parts = host.split('.');
  if (parts.length === 0 || parts.length > 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    const n = parseIpv4Part(part);
    if (n === null) return null;
    nums.push(n);
  }
  if (nums.length === 1) {
    const v = nums[0];
    if (v > 0xff_ff_ff_ff) return null;
    return [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
  }
  if (nums.length === 2) {
    const [a, b] = nums as [number, number];
    if (a > 255 || b > 0xff_ff_ff) return null;
    return [a, (b >>> 16) & 255, (b >>> 8) & 255, b & 255];
  }
  if (nums.length === 3) {
    const [a, b, c] = nums as [number, number, number];
    if (a > 255 || b > 255 || c > 0xff_ff) return null;
    return [a, b, (c >>> 8) & 255, c & 255];
  }
  const [a, b, c, d] = nums as [number, number, number, number];
  if (a > 255 || b > 255 || c > 255 || d > 255) return null;
  return [a, b, c, d];
}

function isPrivateIpv4Octets(
  octets: readonly [number, number, number, number]
): boolean {
  const [a, b, c] = octets;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  if (a >= 224) return true;
  return false;
}

function expandIpv6Hextets(raw: string): readonly number[] | null {
  let body = raw.toLowerCase();
  if (body.startsWith('[') && body.endsWith(']')) {
    body = body.slice(1, -1);
  }
  const zoneIdx = body.indexOf('%');
  if (zoneIdx !== -1) body = body.slice(0, zoneIdx);
  if (!body || !body.includes(':')) return null;

  // Handle embedded IPv4 tail (e.g. ::ffff:127.0.0.1)
  const lastColon = body.lastIndexOf(':');
  const tail = body.slice(lastColon + 1);
  if (tail.includes('.')) {
    const octets = parseIpv4AddressOctets(tail);
    if (!octets) return null;
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    body = `${body.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const doubleParts = body.split('::');
  if (doubleParts.length > 2) return null;
  const left = doubleParts[0] ? doubleParts[0].split(':') : [];
  const right =
    doubleParts.length === 2 && doubleParts[1] ? doubleParts[1].split(':') : [];
  const missing = 8 - (left.length + right.length);
  if (doubleParts.length === 1 && missing !== 0) return null;
  if (doubleParts.length === 2 && missing < 1) return null;

  const groups = [
    ...left,
    ...Array.from(
      { length: doubleParts.length === 2 ? missing : 0 },
      () => '0'
    ),
    ...right,
  ];
  if (groups.length !== 8) return null;

  const hextets: number[] = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    hextets.push(Number.parseInt(g, 16));
  }
  return hextets;
}

/** Detects raw IPv4, IPv6, and integer IP literal hostnames blocked by research egress policy. */
function isIpLiteralHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (lower.startsWith('[') || lower.includes(':')) {
    return expandIpv6Hextets(lower) !== null;
  }
  return parseIpv4AddressOctets(lower) !== null;
}

/** Identifies loopback, link-local, RFC 1918, cloud metadata, and ULA IP ranges. */
function isPrivateOrBlockedIpAddress(ip: string): boolean {
  const trimmed = ip.trim().toLowerCase();
  const v4 = parseIpv4AddressOctets(trimmed);
  if (v4) return isPrivateIpv4Octets(v4);

  const v6 = expandIpv6Hextets(trimmed);
  // Fail closed on unparseable IP
  if (!v6) return true;

  // Unspecified ::
  const allZero = v6.every((x) => x === 0);
  if (allZero) return true;
  // Loopback ::1
  const isLoopback =
    v6[0] === 0 &&
    v6[1] === 0 &&
    v6[2] === 0 &&
    v6[3] === 0 &&
    v6[4] === 0 &&
    v6[5] === 0 &&
    v6[6] === 0 &&
    v6[7] === 1;
  if (isLoopback) return true;

  // IPv4-mapped ::ffff:0:0/96 or IPv4-compatible ::/96 or 64:ff9b::/96 (NAT64)
  const isV4Mapped =
    v6[0] === 0 &&
    v6[1] === 0 &&
    v6[2] === 0 &&
    v6[3] === 0 &&
    v6[4] === 0 &&
    (v6[5] === 0xff_ff || v6[5] === 0);
  const isNat64 =
    v6[0] === 0x00_64 &&
    v6[1] === 0xff_9b &&
    v6[2] === 0 &&
    v6[3] === 0 &&
    v6[4] === 0 &&
    v6[5] === 0;
  if (isV4Mapped || isNat64) {
    const mapped: readonly [number, number, number, number] = [
      (v6[6] >>> 8) & 255,
      v6[6] & 255,
      (v6[7] >>> 8) & 255,
      v6[7] & 255,
    ];
    return isPrivateIpv4Octets(mapped);
  }

  // Other ways to write or to route to an IPv4 address: ::ffff:0:0:0/96, 64:ff9b:1::/48, 6to4 2002::/16 and Teredo 2001::/32.
  const first = v6[0];
  const isTranslated =
    v6.slice(0, 4).every((x) => x === 0) && v6[4] === 0xff_ff;
  if (isTranslated && v6[5] === 0) return true;
  if (first === 0x00_64 && v6[1] === 0xff_9b && v6[2] === 1) return true;
  if (first === 0x20_02) return true;
  if (first === 0x20_01 && v6[1] === 0) return true;
  // Discard-only 100::/64
  if (first === 0x01_00 && v6.slice(1, 4).every((x) => x === 0)) return true;
  // Unique local fc00::/7, link-local fe80::/10, site-local fec0::/10, multicast ff00::/8, doc 2001:db8::/32
  if ((first & 0xfe_00) === 0xfc_00) return true;
  if ((first & 0xff_c0) === 0xfe_80) return true;
  if ((first & 0xff_c0) === 0xfe_c0) return true;
  if ((first & 0xff_00) === 0xff_00) return true;
  if (first === 0x20_01 && v6[1] === 0x0d_b8) return true;
  return false;
}

const PRIVATE_HOST_RE =
  /^(?:localhost|metadata|instance-data)$|^metadata\.|\.(?:localhost|local|internal|home\.arpa|nip\.io|sslip\.io|xip\.io)$/;

/**
 * Whether a host name is one of a machine or a network that the public cannot reach.
 *
 * @internal
 */
export function isPrivateHost(hostname: string): boolean {
  const host = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '');
  if (isIpLiteralHost(host)) return isPrivateOrBlockedIpAddress(host);
  return !host.includes('.') || PRIVATE_HOST_RE.test(host);
}

/** The canonical form of a public https address without credentials, or null. */
export function publicHttpsUrl(raw?: string | null): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const url = new URL(raw.trim());
    return url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !isPrivateHost(url.hostname)
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

export type HostFault = 'ip-literal' | 'private-host' | 'trailing-dot';

/** Why a host is not a public one that an agent calls by name, or null. */
export function findHostFault(hostname: string): HostFault | null {
  const host = hostname.toLowerCase();

  if (host.endsWith('.')) return 'trailing-dot';
  // A URL parser reads a host whose last label is a number as an IPv4 address.
  if (/[[\]:]|(?:^|\.)(?:\d+|0x[\da-f]*)$/.test(host)) return 'ip-literal';

  return isPrivateHost(host) ? 'private-host' : null;
}

export type UrlFault = HostFault | 'invalid' | 'port' | 'scheme' | 'userinfo';

/** Reads an address that an agent wants to call, with the first reason to refuse it. */
export function readAgentUrl(
  raw: string,
  { anyPort = false }: Readonly<{ anyPort?: boolean }> = {}
): Readonly<{ fault: UrlFault | null; url: URL | null }> {
  if (!URL.canParse(raw)) return { fault: 'invalid', url: null };
  const url = new URL(raw);
  let fault: UrlFault | null = null;

  if (url.protocol !== 'https:') fault = 'scheme';
  else if (url.username || url.password) fault = 'userinfo';
  else if (url.port && !anyPort) fault = 'port';
  else fault = findHostFault(url.hostname);

  return { fault, url };
}

/** Whether a host is the one in a pattern, or below it for a `*.` pattern. */
export function matchesHost(hostname: string, pattern: string): boolean {
  const host = hostname.toLowerCase();
  const wanted = pattern.trim().toLowerCase();

  return wanted.startsWith('*.')
    ? host.length >= wanted.length && host.endsWith(wanted.slice(1))
    : !!wanted && host === wanted;
}
