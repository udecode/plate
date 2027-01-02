'use client';

import * as React from 'react';

import type { AccountLocale } from '@/app/(app)/account/account-catalog';

import {
  beginSessionRequest,
  getAccountSessionSnapshot,
  getServerAccountSessionSnapshot,
  hydrateFromStorageHint,
  isAccountSessionSettled,
  publishSessionResponse,
  recordSessionRequestFailure,
  shareInFlightSession,
  subscribeAccountSession,
} from './account-session-store';
import {
  type AccountSessionFetchResult,
  type AccountSessionResponse,
  type AccountSessionSnapshot,
  canAutoProbeAccountSession,
  DEFAULT_AUTH_PROVIDERS,
  normalizeAuthProviders,
  PLATE_API_URL,
  type RawSessionOutcome,
  readStoredSessionHint,
} from './account-session-types';

export {
  getAccountSessionDataForRevision,
  markAccountSessionSignedOut,
} from './account-session-store';
export {
  ACCOUNT_SESSION_STORAGE_KEY,
  type AccountResponse,
  type AccountSessionFetchResult,
  type AccountSessionSnapshot,
  type AccountSessionStatus,
  type AuthProviders,
  canAutoProbeAccountSession,
  getAccountNavLabel,
  PLATE_API_URL,
  type PlanTier,
} from './account-session-types';

async function runRawSessionRequest(options?: {
  persist?: boolean;
}): Promise<RawSessionOutcome> {
  const request = beginSessionRequest();
  const publishSignedOut = (rawProviders: unknown): RawSessionOutcome => {
    const providers = normalizeAuthProviders(rawProviders);
    publishSessionResponse(request, false, {
      persist: options?.persist,
      providers,
      userId: null,
    });
    return { kind: 'signed-out', providers };
  };

  try {
    const response = await fetch(`${PLATE_API_URL}/session`, {
      credentials: 'include',
    });
    if (response.status === 401) {
      const payload = (await response.json().catch(() => ({}))) as {
        providers?: unknown;
      };
      return publishSignedOut(payload.providers);
    }

    const payload = response.ok
      ? ((await response
          .json()
          .catch(() => null)) as AccountSessionResponse | null)
      : null;
    if (!payload) {
      recordSessionRequestFailure(request);
      return { kind: 'http-error', status: response.status };
    }
    if (!payload.authenticated || !payload.user) {
      return publishSignedOut(payload.providers);
    }

    publishSessionResponse(request, true, {
      accountData: payload,
      persist: options?.persist,
      providers: normalizeAuthProviders(payload.providers),
      userId: payload.user.id,
    });
    return { data: payload, kind: 'signed-in' };
  } catch {
    recordSessionRequestFailure(request);
    return { kind: 'network-error' };
  }
}

function requestRawSession(options?: {
  force?: boolean;
  persist?: boolean;
}): Promise<RawSessionOutcome> {
  return shareInFlightSession(
    () => runRawSessionRequest(options),
    options?.force
  );
}

export async function fetchAccountSession(
  locale: AccountLocale,
  options?: { force?: boolean }
): Promise<AccountSessionFetchResult> {
  if (
    !options?.force &&
    typeof window !== 'undefined' &&
    !canAutoProbeAccountSession(window.location.origin, PLATE_API_URL) &&
    !readStoredSessionHint()?.authenticated &&
    !getAccountSessionSnapshot().authenticated
  ) {
    return { providers: DEFAULT_AUTH_PROVIDERS, status: 'signed-out' };
  }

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
        : 'Could not reach api.platejs.org. Retry in a moment, or sign in again.',
    status: 'error',
  };
}

export async function ensureAccountSession(options?: {
  force?: boolean;
  persist?: boolean;
}): Promise<AccountSessionSnapshot> {
  if (typeof window === 'undefined') {
    return getServerAccountSessionSnapshot();
  }

  hydrateFromStorageHint();

  if (!options?.force && isAccountSessionSettled()) {
    return getAccountSessionSnapshot();
  }

  const canProbe =
    canAutoProbeAccountSession(window.location.origin, PLATE_API_URL) ||
    Boolean(readStoredSessionHint()?.authenticated) ||
    getAccountSessionSnapshot().authenticated;

  if (canProbe) {
    await requestRawSession(options);
  }

  return getAccountSessionSnapshot();
}

const subscribeWithRevalidation = (listener: () => void) =>
  subscribeAccountSession(listener, ensureAccountSession);

export function useAccountSession(): AccountSessionSnapshot {
  const snapshot = React.useSyncExternalStore(
    subscribeWithRevalidation,
    getAccountSessionSnapshot,
    getServerAccountSessionSnapshot
  );

  React.useEffect(() => {
    void ensureAccountSession();
  }, []);

  return snapshot;
}
