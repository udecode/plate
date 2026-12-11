import type {
  BlindRelayEpochResult,
  BlindRelayPublishResult,
} from '../local/relay';
import { isPlainObject } from '../wire/json';
import type { RoomSocket } from './platform';

/** Wire subprotocol identifier negotiated on v2 causal BeeKEM blind-relay WebSockets and `/health`. */
export const BLIND_RELAY_PROTOCOL = 'blind-relay.2';

const AUTH_SUBPROTOCOL_PREFIX = 'relay-auth.';
const textDecoder = new TextDecoder();

/** Hibernation-safe attachment persisted on each authenticated blind-relay WebSocket. */
export type BlindRelaySocketAttachment = Readonly<{
  access: 'edit' | 'read' | 'suggest';
  actor: string;
  /** Token expiration timestamp in Unix seconds. */
  exp: number;
  jti?: string;
  version: 1;
}>;

export type AllowedOriginsOption =
  | readonly string[]
  | ((origin: string, request: Request) => boolean)
  | undefined;

export const isOriginAllowed = (
  origin: string,
  request: Request,
  allowedOrigins: AllowedOriginsOption
): boolean => {
  if (!origin || origin === 'null') return false;
  if (!allowedOrigins) return false;
  if (typeof allowedOrigins === 'function') {
    return Boolean(allowedOrigins(origin, request));
  }

  return allowedOrigins.includes(origin);
};

export const buildRelayHeaders = (
  allowedOrigin: string | null,
  extra?: Readonly<Record<string, string>>
): Headers => {
  const headers = new Headers({
    'Cache-Control': 'private, no-store',
    Vary: allowedOrigin ? 'Authorization, Origin' : 'Authorization',
    ...extra,
  });

  if (allowedOrigin) {
    headers.set('Access-Control-Allow-Origin', allowedOrigin);
  }

  return headers;
};

export const relayJsonResponse = (
  body: unknown,
  status: number,
  allowedOrigin: string | null
): Response =>
  Response.json(body, {
    headers: buildRelayHeaders(allowedOrigin, {
      'Content-Type': 'application/json; charset=utf-8',
    }),
    status,
  });

export const extractBearerHeader = (request: Request): string | null => {
  const header = request.headers.get('authorization');

  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  const token = match?.[1]?.trim();

  return token && token.length > 0 ? token : null;
};

export type ParsedWebSocketSubprotocol = Readonly<{
  hasRelayProtocol: boolean;
  invalid: boolean;
  token: string | null;
}>;

export const parseWebSocketSubprotocol = (
  request: Request
): ParsedWebSocketSubprotocol => {
  const raw = request.headers.get('sec-websocket-protocol');

  if (!raw) return { hasRelayProtocol: false, invalid: false, token: null };
  const parts = raw
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  let hasRelayProtocol = false;
  let token: string | null = null;
  let invalid = false;

  for (const part of parts) {
    if (part === BLIND_RELAY_PROTOCOL) {
      hasRelayProtocol = true;
    } else if (part.startsWith(AUTH_SUBPROTOCOL_PREFIX)) {
      const candidate = part.slice(AUTH_SUBPROTOCOL_PREFIX.length).trim();

      if (candidate.length === 0 || token !== null) {
        invalid = true;
      } else {
        token = candidate;
      }
    } else {
      invalid = true;
    }
  }

  return { hasRelayProtocol, invalid, token };
};

export const isJsonContentType = (headerValue: string | null): boolean => {
  if (!headerValue) return false;
  const mediaType = headerValue.split(';', 1)[0]?.trim().toLowerCase() ?? '';

  return mediaType === 'application/json' || mediaType.endsWith('+json');
};

export const readBoundedText = async (
  request: Request,
  maxBytes: number
): Promise<{ ok: true; text: string } | { ok: false }> => {
  const contentLength = request.headers.get('content-length');

  if (contentLength !== null) {
    const parsed = Number.parseInt(contentLength, 10);

    if (Number.isFinite(parsed) && parsed > maxBytes) {
      return { ok: false };
    }
  }

  if (!request.body) {
    return { ok: true, text: '' };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();

      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);

        return { ok: false };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(total);
  let offset = 0;

  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return { ok: true, text: textDecoder.decode(combined) };
};

export const normalizeRelayEndpoint = (pathname: string): string => {
  const trimmed = pathname.replace(/\/+$/, '') || '/';

  if (trimmed === '/health') return '/health';
  if (trimmed === '/epochs' || trimmed.endsWith('/epochs')) return '/epochs';
  if (trimmed === '/envelopes' || trimmed.endsWith('/envelopes')) {
    return '/envelopes';
  }
  if (trimmed === '/ws' || trimmed.endsWith('/ws')) return '/ws';

  return trimmed;
};

export const statusForPublishEnvelopeResult = (
  result: BlindRelayPublishResult
): number => {
  if (result.ok) return 200;
  switch (result.reason) {
    case 'crypto-shredded': {
      return 410;
    }
    case 'size': {
      return 413;
    }
    case 'unauthorized': {
      return 403;
    }
    case 'key-pending':
    case 'stale-epoch': {
      return 409;
    }
    default: {
      return 400;
    }
  }
};

export const statusForPublishEpochResult = (
  result: BlindRelayEpochResult
): number => {
  if (result.ok) return 200;
  switch (result.reason) {
    case 'epoch-conflict':
    case 'stale-heads':
    case 'too-many-heads': {
      return 409;
    }
    case 'size': {
      return 413;
    }
    case 'unauthorized': {
      return 403;
    }
    default: {
      return 400;
    }
  }
};

export const readSocketAttachment = (
  ws: RoomSocket
): BlindRelaySocketAttachment | null => {
  try {
    const raw = ws.deserializeAttachment();

    if (!isPlainObject(raw)) return null;
    if (
      raw.version !== 1 ||
      typeof raw.actor !== 'string' ||
      raw.actor.trim().length === 0 ||
      (raw.access !== 'read' &&
        raw.access !== 'suggest' &&
        raw.access !== 'edit') ||
      typeof raw.exp !== 'number' ||
      !Number.isSafeInteger(raw.exp)
    ) {
      return null;
    }

    const jti =
      typeof raw.jti === 'string' && raw.jti.trim().length > 0
        ? raw.jti
        : undefined;

    return {
      access: raw.access,
      actor: raw.actor,
      exp: raw.exp,
      ...(jti !== undefined ? { jti } : {}),
      version: 1,
    };
  } catch {
    return null;
  }
};
