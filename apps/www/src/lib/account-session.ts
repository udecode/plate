'use client';

import * as React from 'react';

import type { AccountLocale } from '@/app/(app)/account/account-catalog';

export type PlanTier =
  | 'business'
  | 'enterprise'
  | 'founding_plus_personal'
  | 'founding_plus_team'
  | 'free'
  | 'pro';

export type AuthProviders = {
  github: boolean;
  google: boolean;
};

export type AccountResponse = {
  apiKeys: Array<{
    createdAt: string;
    id: string;
    keyPrefix: string;
    lastUsedAt: string | null;
    name: string;
    scopes: string;
  }>;
  entitlement: {
    businessLoyaltyDiscountPercent: number;
    hasBusinessModules: boolean;
    hasPlateVerifyCi: boolean;
    hasProBlueprints: boolean;
    isFoundingPlus: boolean;
    keepInstalledCodeOnCancel: true;
    proUpgradeCreditUsd?: number;
    tier: PlanTier;
    unlimitedOrgDevs: boolean;
  };
  hasStripeCustomer: boolean;
  licenses: Array<{
    createdAt: string;
    githubUsername: string;
    id: string;
    invitationId: number | null;
    invitationSentAt: string | null;
  }>;
  linkedProviders?: string[];
  orgSeats?: {
    active: number;
    cap: number;
  };
  providers?: AuthProviders;
  sessionAuthMethod?: string | null;
  stripeEnabled: boolean;
  user: {
    email: string;
    foundingPlusKind: 'personal' | 'team' | null;
    githubInvitationSent?: boolean;
    githubUsername: string | null;
    id: string;
    image: string | null;
    isFoundingPlus: boolean;
    name: string | null;
    planTier: PlanTier;
  };
};

type AccountSessionResponse =
  | ({ authenticated: true } & AccountResponse)
  | {
      authenticated: false;
      providers?: AuthProviders;
      user: null;
    };

export type AccountSessionFetchResult =
  | { data: AccountResponse; status: 'signed-in' }
  | { error: string; status: 'error' }
  | { providers: AuthProviders; status: 'signed-out' };

export type AccountSessionStatus = 'signed-in' | 'signed-out' | 'unknown';

export type AccountSessionSnapshot = Readonly<{
  authenticated: boolean;
  providers: AuthProviders;
  providersVerified: boolean;
  revision: number;
  status: AccountSessionStatus;
}>;

type StoredSessionHint = {
  authenticated: boolean;
  updatedAt: number;
  userId?: string;
};

type RawSessionOutcome =
  | { data: AccountResponse; kind: 'signed-in' }
  | { kind: 'http-error'; status: number }
  | { kind: 'network-error' }
  | { kind: 'signed-out'; providers: AuthProviders };

export const PLATE_API_URL = (
  process.env.NEXT_PUBLIC_PLATE_API_URL || 'https://api.platejs.org'
).replace(/\/$/, '');

export const ACCOUNT_SESSION_STORAGE_KEY = 'plate.account.session.v1';

const SESSION_CACHE_TTL_MS = 60_000;
const ERROR_COOLDOWN_MS = 60_000;
const STORAGE_HINT_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const STORAGE_HINT_REFRESH_INTERVAL_MS = 60 * 60 * 1000;

const DEFAULT_AUTH_PROVIDERS: AuthProviders = Object.freeze({
  github: true,
  google: false,
});

const UNKNOWN_SNAPSHOT: AccountSessionSnapshot = Object.freeze({
  authenticated: false,
  providers: DEFAULT_AUTH_PROVIDERS,
  providersVerified: false,
  revision: 0,
  status: 'unknown',
});

function createSnapshot(
  status: AccountSessionStatus,
  revision: number,
  providers: AuthProviders,
  providersVerified: boolean
): AccountSessionSnapshot {
  return Object.freeze({
    authenticated: status === 'signed-in',
    providers,
    providersVerified,
    revision,
    status,
  });
}

const listeners = new Set<() => void>();
let currentSnapshot: AccountSessionSnapshot = UNKNOWN_SNAPSHOT;
let currentProviders: AuthProviders = DEFAULT_AUTH_PROVIDERS;
let hasVerifiedProviders = false;
let currentUserId: string | null = null;
let cachedAccount: { data: AccountResponse; revision: number } | null = null;
let lastVerifiedAt = 0;
let lastErrorAt = 0;
let inFlightSession: {
  epoch: number;
  promise: Promise<RawSessionOutcome>;
} | null = null;
let sessionEpoch = 0;
let latestSessionRequestId = 0;
let lastPublishedSessionRequestId = 0;
let hasHydratedStorageHint = false;
let windowListenersAttached = false;

function bumpSessionEpoch() {
  sessionEpoch += 1;
  inFlightSession = null;
  cachedAccount = null;
}

function isPlateHost(hostname: string): boolean {
  return hostname === 'platejs.org' || hostname.endsWith('.platejs.org');
}

function isLocalHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1';
}

export function canAutoProbeAccountSession(
  pageOrigin: string,
  apiUrl = PLATE_API_URL
): boolean {
  try {
    const page = new URL(pageOrigin);
    const api = new URL(apiUrl);

    if (page.origin === api.origin) return true;
    if (
      page.protocol === 'https:' &&
      api.protocol === 'https:' &&
      isPlateHost(page.hostname) &&
      isPlateHost(api.hostname)
    ) {
      return true;
    }
    if (
      api.protocol === 'http:' &&
      isLocalHost(api.hostname) &&
      isLocalHost(page.hostname)
    ) {
      return true;
    }

    return false;
  } catch {
    return false;
  }
}

export function getAccountNavLabel(
  locale: AccountLocale,
  authenticated: boolean
): string {
  if (authenticated) {
    return locale === 'cn' ? '账户' : 'Account';
  }

  return locale === 'cn' ? '登录' : 'Sign in';
}

function normalizeAuthProviders(raw: unknown): AuthProviders {
  if (!raw || typeof raw !== 'object') {
    return DEFAULT_AUTH_PROVIDERS;
  }
  const candidate = raw as Partial<AuthProviders>;
  return {
    github: candidate.github ?? true,
    google: Boolean(candidate.google),
  };
}

function parseStoredSessionHint(raw: string | null): StoredSessionHint | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredSessionHint>;
    if (
      typeof parsed.authenticated !== 'boolean' ||
      typeof parsed.updatedAt !== 'number' ||
      !Number.isFinite(parsed.updatedAt)
    ) {
      return null;
    }
    if (Date.now() - parsed.updatedAt > STORAGE_HINT_MAX_AGE_MS) {
      return null;
    }
    const userId =
      typeof parsed.userId === 'string' && parsed.userId.length > 0
        ? parsed.userId
        : undefined;
    return {
      authenticated: parsed.authenticated,
      updatedAt: parsed.updatedAt,
      ...(parsed.authenticated && userId ? { userId } : {}),
    };
  } catch {
    return null;
  }
}

function readStoredSessionHint(): StoredSessionHint | null {
  if (typeof window === 'undefined') return null;
  try {
    return parseStoredSessionHint(
      window.localStorage.getItem(ACCOUNT_SESSION_STORAGE_KEY)
    );
  } catch {
    return null;
  }
}

function writeStoredSessionHint(
  authenticated: boolean,
  now: number,
  userId: string | null
) {
  if (typeof window === 'undefined') return;
  try {
    const normalizedUserId = authenticated && userId ? userId : undefined;
    const existing = readStoredSessionHint();
    if (
      existing &&
      existing.authenticated === authenticated &&
      existing.userId === normalizedUserId &&
      Math.abs(now - existing.updatedAt) < STORAGE_HINT_REFRESH_INTERVAL_MS
    ) {
      return;
    }
    const payload: StoredSessionHint = normalizedUserId
      ? { authenticated, updatedAt: now, userId: normalizedUserId }
      : { authenticated, updatedAt: now };
    window.localStorage.setItem(
      ACCOUNT_SESSION_STORAGE_KEY,
      JSON.stringify(payload)
    );
  } catch {
    // Storage writes throw in restricted or private browsing contexts.
  }
}

function emitChange() {
  for (const listener of listeners) {
    listener();
  }
}

function setSnapshot(next: AccountSessionSnapshot) {
  if (
    currentSnapshot.authenticated === next.authenticated &&
    currentSnapshot.providers.github === next.providers.github &&
    currentSnapshot.providers.google === next.providers.google &&
    currentSnapshot.providersVerified === next.providersVerified &&
    currentSnapshot.revision === next.revision &&
    currentSnapshot.status === next.status
  ) {
    return;
  }
  currentSnapshot = next;
  emitChange();
}

function publishSessionState(
  authenticated: boolean,
  options?: {
    accountData?: AccountResponse | null;
    bumpRevision?: boolean;
    persist?: boolean;
    providers?: AuthProviders;
    userId?: string | null;
    verifiedAt?: number;
  }
) {
  const now = options?.verifiedAt ?? Date.now();
  if (options?.providers) {
    currentProviders = Object.freeze({
      github: options.providers.github,
      google: options.providers.google,
    });
    hasVerifiedProviders = true;
  }

  const nextStatus: AccountSessionStatus = authenticated
    ? 'signed-in'
    : 'signed-out';
  const statusFlipped =
    (currentSnapshot.status === 'signed-in' && !authenticated) ||
    (currentSnapshot.status === 'signed-out' && authenticated);
  const userSwitched =
    authenticated &&
    options?.userId !== undefined &&
    currentUserId !== null &&
    currentUserId !== options.userId;

  currentUserId = authenticated ? (options?.userId ?? currentUserId) : null;

  if (options?.bumpRevision || statusFlipped || userSwitched) {
    bumpSessionEpoch();
  }

  if (!authenticated) {
    cachedAccount = null;
  } else if (options?.accountData !== undefined) {
    cachedAccount = options.accountData
      ? { data: options.accountData, revision: sessionEpoch }
      : null;
  }

  lastVerifiedAt = now;
  lastErrorAt = 0;
  hasHydratedStorageHint = true;

  if (options?.persist !== false) {
    writeStoredSessionHint(authenticated, now, currentUserId);
  }

  setSnapshot(
    createSnapshot(
      nextStatus,
      sessionEpoch,
      currentProviders,
      hasVerifiedProviders
    )
  );
}

function hydrateFromStorageHint() {
  if (hasHydratedStorageHint || currentSnapshot.status !== 'unknown') return;
  hasHydratedStorageHint = true;
  const hint = readStoredSessionHint();
  if (hint?.authenticated) {
    setSnapshot(
      createSnapshot(
        'signed-in',
        sessionEpoch,
        currentProviders,
        hasVerifiedProviders
      )
    );
  }
}

function handleStorageEvent(event: StorageEvent) {
  if (event.key === null) {
    if (currentSnapshot.authenticated) {
      publishSessionState(false, {
        bumpRevision: true,
        persist: false,
        userId: null,
        verifiedAt: Date.now(),
      });
    } else {
      bumpSessionEpoch();
      setSnapshot(
        createSnapshot(
          currentSnapshot.status,
          sessionEpoch,
          currentProviders,
          hasVerifiedProviders
        )
      );
    }
    return;
  }
  if (event.key !== ACCOUNT_SESSION_STORAGE_KEY) return;
  const hint = parseStoredSessionHint(event.newValue);
  if (hint?.authenticated) {
    if (currentSnapshot.status === 'signed-in') {
      if (hint.userId && currentUserId === hint.userId) {
        lastVerifiedAt = Math.max(
          lastVerifiedAt,
          Math.min(hint.updatedAt, Date.now())
        );
        return;
      }
      if (!hint.userId) {
        void ensureAccountSession({ force: true, persist: false });
        return;
      }
    }
    currentUserId = null;
    publishSessionState(true, {
      bumpRevision: true,
      persist: false,
      verifiedAt: hint.updatedAt,
    });
  } else {
    if (currentSnapshot.status === 'signed-out' && !inFlightSession) {
      return;
    }
    publishSessionState(false, {
      bumpRevision: true,
      persist: false,
      userId: null,
      verifiedAt: Date.now(),
    });
  }
}

function handleVisibilityChange() {
  if (document.visibilityState === 'visible') {
    void ensureAccountSession();
  }
}

function handleWindowFocus() {
  void ensureAccountSession();
}

function handlePageShow(event: PageTransitionEvent) {
  if (event.persisted) {
    void ensureAccountSession({ force: true });
  }
}

function attachWindowListeners() {
  if (typeof window === 'undefined' || windowListenersAttached) return;
  windowListenersAttached = true;
  window.addEventListener('storage', handleStorageEvent);
  window.addEventListener('focus', handleWindowFocus);
  window.addEventListener('pageshow', handlePageShow);
  document.addEventListener('visibilitychange', handleVisibilityChange);
}

function detachWindowListeners() {
  if (typeof window === 'undefined' || !windowListenersAttached) return;
  windowListenersAttached = false;
  window.removeEventListener('storage', handleStorageEvent);
  window.removeEventListener('focus', handleWindowFocus);
  window.removeEventListener('pageshow', handlePageShow);
  document.removeEventListener('visibilitychange', handleVisibilityChange);
}

function subscribeAccountSession(listener: () => void): () => void {
  listeners.add(listener);
  attachWindowListeners();

  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      detachWindowListeners();
    }
  };
}

function getAccountSessionSnapshot(): AccountSessionSnapshot {
  return currentSnapshot;
}

function getServerAccountSessionSnapshot(): AccountSessionSnapshot {
  return UNKNOWN_SNAPSHOT;
}

async function runRawSessionRequest(options?: {
  persist?: boolean;
}): Promise<RawSessionOutcome> {
  const requestEpoch = sessionEpoch;
  latestSessionRequestId += 1;
  const requestId = latestSessionRequestId;
  try {
    const response = await fetch(`${PLATE_API_URL}/session`, {
      credentials: 'include',
    });
    if (response.status === 401) {
      const payload = (await response.json().catch(() => ({}))) as {
        providers?: unknown;
      };
      const providers = normalizeAuthProviders(payload.providers);
      if (
        requestEpoch === sessionEpoch &&
        requestId > lastPublishedSessionRequestId
      ) {
        lastPublishedSessionRequestId = requestId;
        publishSessionState(false, {
          persist: options?.persist,
          providers,
          userId: null,
        });
      }
      return {
        kind: 'signed-out',
        providers,
      };
    }
    if (!response.ok) {
      if (
        requestEpoch === sessionEpoch &&
        requestId === latestSessionRequestId
      ) {
        lastErrorAt = Date.now();
      }
      return { kind: 'http-error', status: response.status };
    }

    const payload = (await response
      .json()
      .catch(() => null)) as AccountSessionResponse | null;
    if (!payload) {
      if (
        requestEpoch === sessionEpoch &&
        requestId === latestSessionRequestId
      ) {
        lastErrorAt = Date.now();
      }
      return { kind: 'http-error', status: response.status };
    }
    if (!payload.authenticated || !payload.user) {
      const providers = normalizeAuthProviders(payload.providers);
      if (
        requestEpoch === sessionEpoch &&
        requestId > lastPublishedSessionRequestId
      ) {
        lastPublishedSessionRequestId = requestId;
        publishSessionState(false, {
          persist: options?.persist,
          providers,
          userId: null,
        });
      }
      return {
        kind: 'signed-out',
        providers,
      };
    }

    const providers = normalizeAuthProviders(payload.providers);
    if (
      requestEpoch === sessionEpoch &&
      requestId > lastPublishedSessionRequestId
    ) {
      lastPublishedSessionRequestId = requestId;
      publishSessionState(true, {
        accountData: payload,
        persist: options?.persist,
        providers,
        userId: payload.user.id,
      });
    }
    return { data: payload, kind: 'signed-in' };
  } catch {
    if (requestEpoch === sessionEpoch && requestId === latestSessionRequestId) {
      lastErrorAt = Date.now();
    }
    return { kind: 'network-error' };
  }
}

function requestRawSession(options?: {
  force?: boolean;
  persist?: boolean;
}): Promise<RawSessionOutcome> {
  if (!options?.force && inFlightSession?.epoch === sessionEpoch) {
    return inFlightSession.promise;
  }

  const epoch = sessionEpoch;
  const promise = runRawSessionRequest(options).finally(() => {
    if (inFlightSession?.promise === promise) {
      inFlightSession = null;
    }
  });
  inFlightSession = { epoch, promise };

  return promise;
}

export async function fetchAccountSession(
  locale: AccountLocale,
  options?: { force?: boolean }
): Promise<AccountSessionFetchResult> {
  const outcome = await requestRawSession(options);

  if (outcome.kind === 'signed-in') {
    return { data: outcome.data, status: 'signed-in' };
  }
  if (outcome.kind === 'signed-out') {
    return { providers: outcome.providers, status: 'signed-out' };
  }
  if (outcome.kind === 'http-error') {
    return {
      error:
        locale === 'cn'
          ? `账户 API 返回 HTTP ${outcome.status}。`
          : `Account API returned HTTP ${outcome.status}.`,
      status: 'error',
    };
  }

  return {
    error:
      locale === 'cn'
        ? '无法连接 api.platejs.org，请稍后重试或重新登录。'
        : 'Could not reach api.platejs.org. Sign in again or retry once the API is reachable.',
    status: 'error',
  };
}

export async function ensureAccountSession(options?: {
  force?: boolean;
  persist?: boolean;
}): Promise<AccountSessionSnapshot> {
  if (typeof window === 'undefined') {
    return UNKNOWN_SNAPSHOT;
  }

  hydrateFromStorageHint();

  const now = Date.now();
  if (!options?.force) {
    if (lastVerifiedAt > 0 && now - lastVerifiedAt < SESSION_CACHE_TTL_MS) {
      return currentSnapshot;
    }
    if (lastErrorAt > 0 && now - lastErrorAt < ERROR_COOLDOWN_MS) {
      return currentSnapshot;
    }
  }

  const hint = readStoredSessionHint();
  const canProbe =
    canAutoProbeAccountSession(window.location.origin, PLATE_API_URL) ||
    Boolean(hint?.authenticated) ||
    currentSnapshot.authenticated;

  if (!canProbe) {
    return currentSnapshot;
  }

  await requestRawSession(options);

  return currentSnapshot;
}

export function getAccountSessionDataForRevision(
  revision: number
): AccountResponse | null {
  if (!cachedAccount || cachedAccount.revision !== revision) {
    return null;
  }
  return cachedAccount.data;
}

export function markAccountSessionSignedOut(
  expectedRevision?: number
): boolean {
  if (expectedRevision !== undefined && expectedRevision !== sessionEpoch) {
    return false;
  }
  publishSessionState(false, { bumpRevision: true, userId: null });
  return true;
}

export function useAccountSession(): AccountSessionSnapshot {
  const snapshot = React.useSyncExternalStore(
    subscribeAccountSession,
    getAccountSessionSnapshot,
    getServerAccountSessionSnapshot
  );

  React.useEffect(() => {
    void ensureAccountSession();
  }, []);

  return snapshot;
}
