'use client';

import * as React from 'react';

import {
  type AccountResponse,
  type AuthProviders,
  fetchAccountSession,
  markAccountSessionSignedOut,
  PLATE_API_URL,
} from '@/lib/account-session';

import type { AccountLocale } from './account-catalog';
import type { AccountState } from './account-page-copy';

const CHECKOUT_CONFIRM_MAX_ATTEMPTS = 4;
const CHECKOUT_CONFIRM_INTERVAL_MS = 2000;

export type CheckoutPlanTarget = 'business' | 'pro';

export type AccountMutationResult<T> =
  | { kind: 'network-error' }
  | { kind: 'response'; ok: boolean; payload: T; status: number }
  | { kind: 'stale'; ok?: boolean; status?: number };

export function isCheckoutPlanActive(
  entitlement: AccountResponse['entitlement'],
  checkoutPlan: CheckoutPlanTarget | null
): boolean {
  if (checkoutPlan === 'business') return entitlement.hasBusinessModules;
  if (checkoutPlan === 'pro') {
    return (
      entitlement.tier === 'pro' ||
      entitlement.tier === 'business' ||
      entitlement.tier === 'enterprise'
    );
  }
  return entitlement.hasProBlueprints;
}

export type AccountSessionSettled =
  | { status: 'signed-in'; userId: string }
  | { status: 'signed-out' };

export function useAccountSessionState({
  checkoutPlan,
  forceFetch,
  hasCheckoutProgress,
  initialData,
  locale,
  onSessionSettled,
  providers,
  sessionRevision,
  skipInitialFetch,
}: {
  checkoutPlan: CheckoutPlanTarget | null;
  forceFetch: boolean;
  hasCheckoutProgress: boolean;
  initialData: AccountResponse | null;
  locale: AccountLocale;
  providers: AuthProviders;
  sessionRevision: number;
  skipInitialFetch: boolean;
  onSessionSettled?: (outcome: AccountSessionSettled) => void;
}) {
  const [initialForceFetch] = React.useState(forceFetch);
  const [initialSkipFetch] = React.useState(skipInitialFetch);
  const [state, setState] = React.useState<AccountState>(() => {
    if (initialData) {
      return { data: initialData, status: 'signed-in' };
    }
    if (skipInitialFetch) {
      return { providers, status: 'signed-out' };
    }
    return { status: 'loading' };
  });
  const [createdToken, setCreatedToken] = React.useState<{
    token: string;
    userId: string;
  } | null>(null);
  const [checkoutPollAttempt, setCheckoutPollAttempt] = React.useState(0);
  const [isRefreshingCheckout, setIsRefreshingCheckout] = React.useState(false);

  const isMountedRef = React.useRef(true);
  const sessionFetchIdRef = React.useRef(0);

  const applyFetchedState = React.useCallback(
    (
      nextState: AccountState,
      options?: { preserveTokenForSameUser?: boolean }
    ) => {
      if (nextState.status === 'signed-in') {
        if (options?.preserveTokenForSameUser) {
          setCreatedToken((current) =>
            current && current.userId === nextState.data.user.id
              ? current
              : null
          );
        } else {
          setCreatedToken(null);
        }
        onSessionSettled?.({
          status: 'signed-in',
          userId: nextState.data.user.id,
        });
        setState(nextState);
        return;
      }

      if (nextState.status === 'signed-out') {
        setCreatedToken(null);
        onSessionSettled?.({ status: 'signed-out' });
        setState(nextState);
        return;
      }

      if (!options?.preserveTokenForSameUser) {
        setState(nextState);
      }
    },
    [onSessionSettled]
  );

  const loadAccount = React.useCallback(async () => {
    sessionFetchIdRef.current += 1;
    const fetchId = sessionFetchIdRef.current;
    setState({ status: 'loading' });
    setCreatedToken(null);
    const nextState = await fetchAccountSession(locale, { force: true });
    if (!isMountedRef.current || fetchId !== sessionFetchIdRef.current) return;
    applyFetchedState(nextState);
  }, [applyFetchedState, locale]);

  const refreshAccountInPlace = React.useCallback(async () => {
    sessionFetchIdRef.current += 1;
    const fetchId = sessionFetchIdRef.current;
    const nextState = await fetchAccountSession(locale, { force: true });
    if (!isMountedRef.current || fetchId !== sessionFetchIdRef.current) return;
    applyFetchedState(nextState, { preserveTokenForSameUser: true });
  }, [applyFetchedState, locale]);

  const requestAccountMutation = React.useCallback(
    async <T extends { error?: string; message?: string }>(
      path: string,
      options: {
        body?: unknown;
        method: 'DELETE' | 'POST';
      }
    ): Promise<AccountMutationResult<T>> => {
      try {
        const response = await fetch(`${PLATE_API_URL}${path}`, {
          body:
            options.body === undefined
              ? undefined
              : JSON.stringify(options.body),
          credentials: 'include',
          headers:
            options.body === undefined
              ? undefined
              : { 'Content-Type': 'application/json' },
          method: options.method,
        });
        if (!isMountedRef.current) {
          return {
            kind: 'stale',
            ok: response.ok,
            status: response.status,
          };
        }
        const payload = (await response.json().catch(() => ({}))) as T;
        if (!isMountedRef.current) {
          return {
            kind: 'stale',
            ok: response.ok,
            status: response.status,
          };
        }
        if (response.status === 401) {
          setCreatedToken(null);
          markAccountSessionSignedOut(sessionRevision);
        }
        return {
          kind: 'response',
          ok: response.ok,
          payload,
          status: response.status,
        };
      } catch {
        if (!isMountedRef.current) {
          return { kind: 'stale' };
        }
        return { kind: 'network-error' };
      }
    },
    [sessionRevision]
  );

  React.useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      sessionFetchIdRef.current += 1;
    };
  }, []);

  React.useEffect(() => {
    if (initialSkipFetch) {
      return undefined;
    }

    sessionFetchIdRef.current += 1;
    const fetchId = sessionFetchIdRef.current;

    void fetchAccountSession(
      locale,
      initialForceFetch ? { force: true } : undefined
    ).then((nextState) => {
      if (!isMountedRef.current || fetchId !== sessionFetchIdRef.current) {
        return;
      }
      applyFetchedState(nextState);
    });
    return () => {
      sessionFetchIdRef.current += 1;
    };
  }, [applyFetchedState, initialForceFetch, initialSkipFetch, locale]);

  const account = state.status === 'signed-in' ? state.data : null;
  const signedInUserId = account ? account.user.id : null;
  const visibleCreatedToken =
    signedInUserId && createdToken && createdToken.userId === signedInUserId
      ? createdToken.token
      : null;

  const checkoutTargetActive = account
    ? isCheckoutPlanActive(account.entitlement, checkoutPlan)
    : false;
  const isWaitingForCheckoutActivation = Boolean(
    hasCheckoutProgress && account && !checkoutTargetActive
  );
  const isConfirmingCheckout =
    isWaitingForCheckoutActivation &&
    checkoutPollAttempt < CHECKOUT_CONFIRM_MAX_ATTEMPTS;

  React.useEffect(() => {
    if (!isConfirmingCheckout) return undefined;

    const timer = window.setTimeout(() => {
      void refreshAccountInPlace().finally(() => {
        if (!isMountedRef.current) return;
        setCheckoutPollAttempt((attempt) => attempt + 1);
      });
    }, CHECKOUT_CONFIRM_INTERVAL_MS);

    return () => window.clearTimeout(timer);
  }, [checkoutPollAttempt, isConfirmingCheckout, refreshAccountInPlace]);

  const handleRefreshCheckoutStatus = React.useCallback(async () => {
    setIsRefreshingCheckout(true);
    try {
      await refreshAccountInPlace();
    } finally {
      if (isMountedRef.current) {
        setIsRefreshingCheckout(false);
      }
    }
  }, [refreshAccountInPlace]);

  return {
    account,
    checkoutTargetActive,
    handleRefreshCheckoutStatus,
    isConfirmingCheckout,
    isRefreshingCheckout,
    isWaitingForCheckoutActivation,
    loadAccount,
    refreshAccountInPlace,
    requestAccountMutation,
    setCreatedToken,
    setState,
    state,
    visibleCreatedToken,
  };
}
