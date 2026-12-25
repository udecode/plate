import {
  ACCOUNT_SESSION_STORAGE_KEY,
  type AccountResponse,
  type AccountSessionSnapshot,
  type AccountSessionStatus,
  type AuthProviders,
  DEFAULT_AUTH_PROVIDERS,
  parseStoredSessionHint,
  type RawSessionOutcome,
  readStoredSessionHint,
  writeStoredSessionHint,
} from './account-session-types';

type RevalidateSession = (options?: {
  force?: boolean;
  persist?: boolean;
}) => Promise<unknown>;

type SessionRequest = Readonly<{ epoch: number; id: number }>;

type SessionUpdate = {
  accountData?: AccountResponse | null;
  bumpRevision?: boolean;
  persist?: boolean;
  providers?: AuthProviders;
  userId?: string | null;
  verifiedAt?: number;
};

const SESSION_CACHE_TTL_MS = 60_000;
const ERROR_COOLDOWN_MS = 60_000;

const UNKNOWN_SNAPSHOT: AccountSessionSnapshot = Object.freeze({
  authenticated: false,
  providers: DEFAULT_AUTH_PROVIDERS,
  providersVerified: false,
  revision: 0,
  status: 'unknown',
});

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
let revalidateSession: RevalidateSession | null = null;

function bumpSessionEpoch() {
  sessionEpoch += 1;
  inFlightSession = null;
  cachedAccount = null;
}

function publishSnapshot(status: AccountSessionStatus) {
  if (
    currentSnapshot.providers.github === currentProviders.github &&
    currentSnapshot.providers.google === currentProviders.google &&
    currentSnapshot.providersVerified === hasVerifiedProviders &&
    currentSnapshot.revision === sessionEpoch &&
    currentSnapshot.status === status
  ) {
    return;
  }
  currentSnapshot = Object.freeze({
    authenticated: status === 'signed-in',
    providers: currentProviders,
    providersVerified: hasVerifiedProviders,
    revision: sessionEpoch,
    status,
  });
  for (const listener of listeners) {
    listener();
  }
}

function publishSessionState(authenticated: boolean, options?: SessionUpdate) {
  const now = options?.verifiedAt ?? Date.now();
  if (options?.providers) {
    currentProviders = Object.freeze({
      github: options.providers.github,
      google: options.providers.google,
    });
    hasVerifiedProviders = true;
  }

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

  publishSnapshot(authenticated ? 'signed-in' : 'signed-out');
}

export function beginSessionRequest(): SessionRequest {
  latestSessionRequestId += 1;
  return { epoch: sessionEpoch, id: latestSessionRequestId };
}

/** Drops a response that an epoch bump or a newer response superseded. */
export function publishSessionResponse(
  request: SessionRequest,
  authenticated: boolean,
  update: SessionUpdate
) {
  if (
    request.epoch !== sessionEpoch ||
    request.id <= lastPublishedSessionRequestId
  ) {
    return;
  }
  lastPublishedSessionRequestId = request.id;
  publishSessionState(authenticated, update);
}

export function recordSessionRequestFailure(request: SessionRequest) {
  if (request.epoch === sessionEpoch && request.id === latestSessionRequestId) {
    lastErrorAt = Date.now();
  }
}

export function shareInFlightSession(
  startRequest: () => Promise<RawSessionOutcome>,
  force = false
): Promise<RawSessionOutcome> {
  if (!force && inFlightSession?.epoch === sessionEpoch) {
    return inFlightSession.promise;
  }

  const epoch = sessionEpoch;
  const promise = startRequest().finally(() => {
    if (inFlightSession?.promise === promise) {
      inFlightSession = null;
    }
  });
  inFlightSession = { epoch, promise };

  return promise;
}

export function isAccountSessionSettled(): boolean {
  const now = Date.now();
  return (
    (lastVerifiedAt > 0 && now - lastVerifiedAt < SESSION_CACHE_TTL_MS) ||
    (lastErrorAt > 0 && now - lastErrorAt < ERROR_COOLDOWN_MS)
  );
}

export function hydrateFromStorageHint() {
  if (hasHydratedStorageHint || currentSnapshot.status !== 'unknown') return;
  hasHydratedStorageHint = true;
  const hint = readStoredSessionHint();
  if (hint?.authenticated) {
    publishSnapshot('signed-in');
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
      publishSnapshot(currentSnapshot.status);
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
        void revalidateSession?.({ force: true, persist: false });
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
    void revalidateSession?.();
  }
}

function handleWindowFocus() {
  void revalidateSession?.();
}

function handlePageShow(event: PageTransitionEvent) {
  if (event.persisted) {
    void revalidateSession?.({ force: true });
  }
}

function attachWindowListeners(revalidate: RevalidateSession) {
  if (typeof window === 'undefined' || revalidateSession) return;
  revalidateSession = revalidate;
  window.addEventListener('storage', handleStorageEvent);
  window.addEventListener('focus', handleWindowFocus);
  window.addEventListener('pageshow', handlePageShow);
  document.addEventListener('visibilitychange', handleVisibilityChange);
}

function detachWindowListeners() {
  if (typeof window === 'undefined' || !revalidateSession) return;
  revalidateSession = null;
  window.removeEventListener('storage', handleStorageEvent);
  window.removeEventListener('focus', handleWindowFocus);
  window.removeEventListener('pageshow', handlePageShow);
  document.removeEventListener('visibilitychange', handleVisibilityChange);
}

export function subscribeAccountSession(
  listener: () => void,
  revalidate: RevalidateSession
): () => void {
  listeners.add(listener);
  attachWindowListeners(revalidate);

  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      detachWindowListeners();
    }
  };
}

export function getAccountSessionSnapshot(): AccountSessionSnapshot {
  return currentSnapshot;
}

export function getServerAccountSessionSnapshot(): AccountSessionSnapshot {
  return UNKNOWN_SNAPSHOT;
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
