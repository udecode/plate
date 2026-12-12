import type { SyncClock } from './clock';
import { SYNC_MAX_RETRY_AFTER_MS } from './protocol';

/**
 * Value returned by `WebSocketTransportOptions.token`.
 * - Return a token string (or `{ token, expiresAt? }`) to connect or reauthenticate.
 *   When `expiresAt` (Unix epoch ms) is provided, the transport reuses the token across
 *   reconnects until its refresh lead window and evicts it on auth refusal.
 * - Return `{ retryAfterMs }` or `{ retryAfter }` (HTTP `Retry-After` header: delay-seconds
 *   or HTTP-date) to back off cleanly on transient rate limits (e.g. HTTP 429 / 503).
 * - Return `{ stop: 'auth' | 'room' }` to halt reconnects with `SyncStatus.stoppedReason`
 *   `'auth'` or `'room'`.
 * - Throwing or rejecting signals a transient failure and retries with backoff (also honoring
 *   a thrown `Response` or error carrying `retryAfterMs` or a `Retry-After` header).
 */
export type SyncTokenResult =
  | string
  | Readonly<{
      /** Optional Unix epoch timestamp in milliseconds when this token expires. */
      expiresAt?: number;
      /** Auth token carried inside protocol `hello` and `reauth` frames. */
      token: string;
    }>
  | Readonly<{
      /**
       * HTTP `Retry-After` header value (delay-seconds or HTTP-date).
       * `null` or unparseable values fall back to `retryAfterMs` or rate-limit backoff.
       */
      retryAfter: string | null;
      /** Optional fallback delay in milliseconds when `retryAfter` is absent or unparseable. */
      retryAfterMs?: number;
    }>
  | Readonly<{
      /** Explicit retry delay in milliseconds before the next token attempt. */
      retryAfterMs: number;
    }>
  | Readonly<{ stop: 'auth' | 'room' }>;

export type SyncTokenSource =
  | string
  | (() => Promise<SyncTokenResult> | SyncTokenResult);

export type ResolvedTokenOutcome =
  | Readonly<{
      expiresAt?: number;
      fromCache: boolean;
      kind: 'token';
      token: string;
    }>
  | Readonly<{ kind: 'stop'; reason: 'room' | 'unauthorized' }>
  | Readonly<{ kind: 'retry'; retryAfterMs: number | null }>
  | Readonly<{ kind: 'error' }>;

type CachedToken = Readonly<{
  expiresAt: number;
  refreshAt: number;
  token: string;
}>;

const RETRY_AFTER_SECONDS_PATTERN = /^\d+(?:\.\d+)?$/;
const TOKEN_CACHE_LEAD_MS = 15_000;

export const FIRST_RECONNECT_MS = 250;
export const RATE_LIMIT_RECONNECT_MS = 2000;
export const LAST_RECONNECT_MS = 10_000;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isThenable = (value: unknown): value is PromiseLike<SyncTokenResult> =>
  value !== null &&
  typeof value === 'object' &&
  'then' in value &&
  typeof (value as { then?: unknown }).then === 'function';

const clampRetryAfterMs = (ms: number): number =>
  Math.min(
    Math.max(FIRST_RECONNECT_MS, Math.ceil(ms)),
    SYNC_MAX_RETRY_AFTER_MS
  );

const parseRetryAfterHeader = (raw: string, now: number): number | null => {
  const trimmed = raw.trim();

  if (trimmed.length === 0) return null;
  if (RETRY_AFTER_SECONDS_PATTERN.test(trimmed)) {
    const seconds = Number(trimmed);

    return Number.isFinite(seconds) ? Math.ceil(seconds * 1000) : null;
  }

  const timestamp = Date.parse(trimmed);

  return Number.isFinite(timestamp)
    ? Math.max(0, Math.ceil(timestamp - now))
    : null;
};

const readHeaderRetryAfter = (headers: unknown, now: number): number | null => {
  if (
    headers !== null &&
    typeof headers === 'object' &&
    'get' in headers &&
    typeof (headers as { get?: unknown }).get === 'function'
  ) {
    const raw = (headers as { get: (name: string) => string | null }).get(
      'retry-after'
    );

    if (typeof raw === 'string') {
      return parseRetryAfterHeader(raw, now);
    }
  }

  return null;
};

const extractRetryDelayMs = (
  value: Record<string, unknown>,
  now: number
): number | null => {
  if (typeof value.retryAfter === 'string') {
    const parsed = parseRetryAfterHeader(value.retryAfter, now);

    if (parsed !== null) return clampRetryAfterMs(parsed);
  }
  if (
    typeof value.retryAfterMs === 'number' &&
    Number.isFinite(value.retryAfterMs)
  ) {
    return clampRetryAfterMs(value.retryAfterMs);
  }

  return null;
};

const normalizeTokenResult = (
  value: unknown,
  now: number
): ResolvedTokenOutcome => {
  if (typeof value === 'string') {
    return { fromCache: false, kind: 'token', token: value };
  }
  if (!isRecord(value)) return { kind: 'error' };

  if ('stop' in value) {
    if (value.stop === 'auth') return { kind: 'stop', reason: 'unauthorized' };
    if (value.stop === 'room') return { kind: 'stop', reason: 'room' };

    return { kind: 'error' };
  }
  if (typeof value.token === 'string') {
    const expiresAt =
      typeof value.expiresAt === 'number' &&
      Number.isFinite(value.expiresAt) &&
      value.expiresAt > 0
        ? value.expiresAt
        : undefined;

    return {
      ...(expiresAt === undefined ? {} : { expiresAt }),
      fromCache: false,
      kind: 'token',
      token: value.token,
    };
  }
  if ('retryAfter' in value || 'retryAfterMs' in value) {
    return {
      kind: 'retry',
      retryAfterMs: extractRetryDelayMs(value, now),
    };
  }

  return { kind: 'error' };
};

const normalizeThrownTokenError = (
  error: unknown,
  now: number
): ResolvedTokenOutcome => {
  if (typeof error !== 'object' || error === null) {
    return { kind: 'error' };
  }

  const record = error as Record<string, unknown>;
  const headerDelay = readHeaderRetryAfter(record.headers, now);

  if (headerDelay !== null) {
    return { kind: 'retry', retryAfterMs: clampRetryAfterMs(headerDelay) };
  }

  const fieldDelay = extractRetryDelayMs(record, now);

  if (fieldDelay !== null) {
    return { kind: 'retry', retryAfterMs: fieldDelay };
  }

  if (record.status === 429 || record.status === 503) {
    return { kind: 'retry', retryAfterMs: null };
  }

  return { kind: 'error' };
};

const computeRefreshAt = (mintedAt: number, expiresAt: number): number => {
  const remaining = Math.max(0, expiresAt - mintedAt);
  const lead = Math.min(
    Math.max(TOKEN_CACHE_LEAD_MS, remaining * 0.1),
    remaining * 0.5
  );

  return expiresAt - lead;
};

export type TokenCoordinator = Readonly<{
  invalidate: (token?: string) => void;
  recordCooldown: (delayMs: number) => void;
  remainingCooldownMs: () => number;
  resolve: (
    forceFresh?: boolean
  ) => Promise<ResolvedTokenOutcome> | ResolvedTokenOutcome;
}>;

/**
 * Coordinates token minting for one transport instance: coalesces concurrent
 * in-flight fetches, reuses fresh `{ token, expiresAt }` tokens across
 * reconnects, and tracks server-asserted rate-limit cooldowns.
 */
export const createTokenCoordinator = (
  tokenSource: SyncTokenSource | undefined,
  clock: SyncClock
): TokenCoordinator => {
  let cachedToken: CachedToken | null = null;
  let inFlight: Promise<ResolvedTokenOutcome> | null = null;
  let retryAfterUntil = 0;

  const commitOutcome = (
    outcome: ResolvedTokenOutcome
  ): ResolvedTokenOutcome => {
    const now = clock.now();

    if (outcome.kind === 'token') {
      retryAfterUntil = 0;
      if (outcome.expiresAt !== undefined) {
        const refreshAt = computeRefreshAt(now, outcome.expiresAt);

        cachedToken =
          refreshAt > now
            ? {
                expiresAt: outcome.expiresAt,
                refreshAt,
                token: outcome.token,
              }
            : null;
      } else {
        cachedToken = null;
      }
    } else if (outcome.kind === 'stop') {
      cachedToken = null;
      retryAfterUntil = 0;
    } else if (outcome.kind === 'retry' && outcome.retryAfterMs !== null) {
      retryAfterUntil = Math.max(retryAfterUntil, now + outcome.retryAfterMs);
    }

    return outcome;
  };

  return {
    invalidate: (token) => {
      if (token === undefined || cachedToken?.token === token) {
        cachedToken = null;
      }
    },
    recordCooldown: (delayMs) => {
      if (delayMs > 0) {
        retryAfterUntil = Math.max(retryAfterUntil, clock.now() + delayMs);
      }
    },
    remainingCooldownMs: () => Math.max(0, retryAfterUntil - clock.now()),
    resolve: (forceFresh = false) => {
      if (tokenSource === undefined || typeof tokenSource === 'string') {
        return {
          fromCache: false,
          kind: 'token',
          token: tokenSource ?? '',
        };
      }

      if (!forceFresh && cachedToken !== null) {
        if (clock.now() < cachedToken.refreshAt) {
          return {
            expiresAt: cachedToken.expiresAt,
            fromCache: true,
            kind: 'token',
            token: cachedToken.token,
          };
        }
        cachedToken = null;
      }

      if (inFlight !== null) {
        return inFlight;
      }

      try {
        const raw = tokenSource();

        if (!isThenable(raw)) {
          return commitOutcome(normalizeTokenResult(raw, clock.now()));
        }

        const pending = Promise.resolve(raw).then(
          (resolved) =>
            commitOutcome(normalizeTokenResult(resolved, clock.now())),
          (error: unknown) =>
            commitOutcome(normalizeThrownTokenError(error, clock.now()))
        );
        const tracked = pending.finally(() => {
          if (inFlight === tracked) {
            inFlight = null;
          }
        });

        inFlight = tracked;

        return tracked;
      } catch (error) {
        return commitOutcome(normalizeThrownTokenError(error, clock.now()));
      }
    },
  };
};
