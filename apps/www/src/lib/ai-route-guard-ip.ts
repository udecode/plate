import { createHash } from 'node:crypto';

function parseIpv4Octets(ip: string): number[] | null {
  const parts = ip.split('.');

  if (parts.length !== 4) return null;

  const octets: number[] = [];

  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;

    const value = Number.parseInt(part, 10);

    if (value < 0 || value > 255) return null;

    octets.push(value);
  }

  return octets;
}

function expandIpv6Hextets(raw: string): number[] | null {
  const doubleColonParts = raw.split('::');

  if (doubleColonParts.length > 2) return null;

  const parseSegmentList = (segment: string): number[] | null => {
    if (!segment) return [];

    const items = segment.split(':');
    const result: number[] = [];

    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];

      if (item.includes('.')) {
        if (index !== items.length - 1) return null;

        const octets = parseIpv4Octets(item);

        if (!octets) return null;

        result.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
        continue;
      }

      if (!/^[0-9a-f]{1,4}$/.test(item)) return null;

      result.push(Number.parseInt(item, 16));
    }

    return result;
  };

  if (doubleColonParts.length === 1) {
    const groups = parseSegmentList(doubleColonParts[0]);

    return groups && groups.length === 8 ? groups : null;
  }

  const left = parseSegmentList(doubleColonParts[0]);
  const right = parseSegmentList(doubleColonParts[1]);

  if (!left || !right) return null;

  const missing = 8 - left.length - right.length;

  if (missing < 1) return null;

  return [...left, ...Array.from({ length: missing }, () => 0), ...right];
}

export function normalizeClientIp(rawIp: string): string {
  let ip = rawIp.trim();

  if (!ip) return 'unknown';

  if (ip.startsWith('[')) {
    const closingBracket = ip.indexOf(']');

    if (closingBracket > 1) {
      ip = ip.slice(1, closingBracket);
    }
  }

  const zoneIndex = ip.indexOf('%');

  if (zoneIndex !== -1) {
    ip = ip.slice(0, zoneIndex);
  }

  const ipv4PortMatch = /^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/.exec(ip);

  if (ipv4PortMatch) {
    return ipv4PortMatch[1];
  }

  if (!ip.includes(':')) {
    return ip;
  }

  const lowered = ip.toLowerCase();
  const hextets = expandIpv6Hextets(lowered);

  if (!hextets) {
    return lowered;
  }

  // Unwrap IPv4-mapped IPv6 addresses (::ffff:a.b.c.d) to canonical IPv4.
  if (
    hextets[0] === 0 &&
    hextets[1] === 0 &&
    hextets[2] === 0 &&
    hextets[3] === 0 &&
    hextets[4] === 0 &&
    hextets[5] === 0xff_ff
  ) {
    const hi = hextets[6];
    const lo = hextets[7];

    return `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;
  }

  // Mask IPv6 addresses to /64 so one /64 allocation cannot rotate host bits to bypass limits.
  const prefix = hextets
    .slice(0, 4)
    .map((group) => group.toString(16).padStart(4, '0'))
    .join(':');

  return `${prefix}::/64`;
}

function getClientIp(request: Pick<Request, 'headers'>): string {
  const vercelForwarded = request.headers.get('x-vercel-forwarded-for');
  const vercelIp = vercelForwarded?.split(',')[0]?.trim();

  if (vercelIp) return normalizeClientIp(vercelIp);

  const realIp = request.headers.get('x-real-ip')?.trim();

  if (realIp) return normalizeClientIp(realIp);

  const forwarded = request.headers.get('x-forwarded-for');

  if (forwarded) {
    const entries = forwarded
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean);
    const rightmostIp = entries.at(-1);

    if (rightmostIp) return normalizeClientIp(rightmostIp);
  }

  return 'unknown';
}

export function getClientIpHash(request: Pick<Request, 'headers'>) {
  return createHash('sha256')
    .update(getClientIp(request))
    .digest('hex')
    .slice(0, 16);
}
