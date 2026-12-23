'use client';

import { ArrowRightIcon, ArrowUpRightIcon, CreditCardIcon } from 'lucide-react';
import Link from 'next/link';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  type AccountResponse,
  type AuthProviders,
  ensureAccountSession,
  fetchAccountSession,
  getAccountSessionDataForRevision,
  markAccountSessionSignedOut,
  PLATE_API_URL,
  useAccountSession,
} from '@/lib/account-session';
import { PLATE_SALES_EMAIL } from '@/lib/pricing';
import { hrefWithLocale } from '@/lib/withLocale';

import { AccountApiKeysSection } from './account-api-keys-section';
import {
  AccountActivatingCard,
  AccountErrorCard,
  AccountSignedOutCard,
  CheckoutBanner,
} from './account-auth-views';
import type { AccountLocale } from './account-catalog';
import { AccountOrgSeatsSection } from './account-org-seats-section';
import {
  type AccountState,
  type ApiKey,
  type ApiKeyScopePreset,
  COPY,
  formatAuthCallbackError,
  PLAN_LABELS,
  resolveAccountPrimaryAction,
  SETUP_STEPS,
  type SetupProgress,
  type SetupStep,
} from './account-page-copy';
import { AccountProfileSection } from './account-profile-section';
import { UnlockedCatalog } from './unlocked-catalog';
import { UpgradeCard } from './upgrade-card';

const CHECKOUT_CONFIRM_MAX_ATTEMPTS = 4;
const CHECKOUT_CONFIRM_INTERVAL_MS = 2000;

type CheckoutPlanTarget = 'business' | 'pro';

function isCheckoutPlanActive(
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

const SETUP_STEP_TARGET_IDS: Record<SetupStep, string> = {
  install: 'unlocked-catalog',
  key: 'key-name',
  setup: 'keys',
};

const goToSetupStep = (step: SetupStep) => {
  const target = document.getElementById(SETUP_STEP_TARGET_IDS[step]);
  target?.focus({ preventScroll: true });
  target?.scrollIntoView({
    behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches
      ? 'auto'
      : 'smooth',
    block: step === 'key' ? 'center' : 'start',
  });
};

export function AccountPageClient({
  locale = 'en',
}: {
  locale?: AccountLocale;
}) {
  const session = useAccountSession();
  const [initialRevision] = React.useState(session.revision);
  const [authCallbackError, setAuthCallbackError] = React.useState<
    string | null
  >(null);
  const [checkoutSuccess, setCheckoutSuccess] = React.useState(false);
  const [checkoutPlan, setCheckoutPlan] =
    React.useState<CheckoutPlanTarget | null>(null);
  const [setupProgress, setSetupProgress] = React.useState<SetupProgress>({
    install: false,
    key: false,
    setup: false,
  });

  React.useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const errorCode = params.get('error');
    const isCheckoutSuccess = params.get('checkout') === 'success';
    const rawPlan = params.get('plan')?.trim().toLowerCase();
    const parsedPlan: CheckoutPlanTarget | null =
      rawPlan === 'business' || rawPlan === 'pro' ? rawPlan : null;
    if (!errorCode && !isCheckoutSuccess) return;

    const formatted = errorCode
      ? formatAuthCallbackError(errorCode, locale)
      : null;
    queueMicrotask(() => {
      if (formatted) setAuthCallbackError(formatted);
      if (isCheckoutSuccess) {
        setCheckoutSuccess(true);
        setCheckoutPlan(parsedPlan);
      }
    });
    params.delete('error');
    params.delete('error_description');
    params.delete('checkout');
    params.delete('plan');
    const nextSearch = params.toString();
    const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash}`;
    window.history.replaceState(null, '', nextUrl);
  }, [locale]);

  const markSetupStep = React.useCallback((step: SetupStep) => {
    setSetupProgress((current) =>
      current[step] ? current : { ...current, [step]: true }
    );
  }, []);

  const isPostMountTransition = session.revision !== initialRevision;
  const cachedTransitionData =
    isPostMountTransition && session.status === 'signed-in'
      ? getAccountSessionDataForRevision(session.revision)
      : null;

  return (
    <AccountPageContent
      key={session.revision}
      authCallbackError={authCallbackError}
      checkoutPlan={checkoutPlan}
      checkoutProgress={checkoutSuccess ? setupProgress : null}
      forceFetch={isPostMountTransition}
      initialData={cachedTransitionData}
      locale={locale}
      onClearAuthCallbackError={() => setAuthCallbackError(null)}
      onDismissCheckout={() => {
        setCheckoutSuccess(false);
        setCheckoutPlan(null);
      }}
      onSetupStep={markSetupStep}
      providers={session.providers}
      providersVerified={session.providersVerified}
      sessionRevision={session.revision}
      skipInitialFetch={
        isPostMountTransition &&
        ((session.status === 'signed-out' && session.providersVerified) ||
          cachedTransitionData !== null)
      }
    />
  );
}

function AccountPageContent({
  authCallbackError,
  checkoutPlan,
  checkoutProgress,
  forceFetch,
  initialData,
  locale,
  onClearAuthCallbackError,
  onDismissCheckout,
  onSetupStep,
  providers,
  providersVerified,
  sessionRevision,
  skipInitialFetch,
}: {
  authCallbackError: string | null;
  checkoutPlan: CheckoutPlanTarget | null;
  checkoutProgress: SetupProgress | null;
  forceFetch: boolean;
  initialData: AccountResponse | null;
  locale: AccountLocale;
  providers: AuthProviders;
  providersVerified: boolean;
  sessionRevision: number;
  skipInitialFetch: boolean;
  onClearAuthCallbackError: () => void;
  onDismissCheckout: () => void;
  onSetupStep: (step: SetupStep) => void;
}) {
  const t = COPY[locale];
  const accountPath = locale === 'cn' ? '/cn/account' : '/account';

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
  const isMountedRef = React.useRef(true);
  const sessionFetchIdRef = React.useRef(0);

  const [isLinkingGitHub, setIsLinkingGitHub] = React.useState(false);
  const [linkError, setLinkError] = React.useState<string | null>(null);

  const [keyName, setKeyName] = React.useState('');
  const [keyScopePreset, setKeyScopePreset] = React.useState<ApiKeyScopePreset>(
    'skills:read,verify:run'
  );
  const [keyError, setKeyError] = React.useState<string | null>(null);
  const [isCreatingKey, setIsCreatingKey] = React.useState(false);
  const [revokingKeyId, setRevokingKeyId] = React.useState<string | null>(null);
  const [createdToken, setCreatedToken] = React.useState<{
    token: string;
    userId: string;
  } | null>(null);

  const [isSetupOpen, setIsSetupOpen] = React.useState(false);

  const [inviteUsername, setInviteUsername] = React.useState('');
  const [inviteError, setInviteError] = React.useState<string | null>(null);
  const [isInviting, setIsInviting] = React.useState(false);
  const [revokingLicenseId, setRevokingLicenseId] = React.useState<
    string | null
  >(null);

  const [isSigningOut, setIsSigningOut] = React.useState(false);
  const [signOutError, setSignOutError] = React.useState<string | null>(null);
  const [checkoutPollAttempt, setCheckoutPollAttempt] = React.useState(0);
  const [isRefreshingCheckout, setIsRefreshingCheckout] = React.useState(false);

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
        setState(nextState);
        return;
      }

      if (nextState.status === 'signed-out') {
        setCreatedToken(null);
        setState(nextState);
        return;
      }

      if (!options?.preserveTokenForSameUser) {
        setState(nextState);
      }
    },
    []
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
    ): Promise<
      | { kind: 'network-error' }
      | { kind: 'response'; ok: boolean; payload: T; status: number }
      | { kind: 'stale'; ok?: boolean; status?: number }
    > => {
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

  const signedInUserId =
    state.status === 'signed-in' ? state.data.user.id : null;
  const visibleCreatedToken =
    signedInUserId && createdToken && createdToken.userId === signedInUserId
      ? createdToken.token
      : null;

  const githubSignInHref = `${PLATE_API_URL}/sign-in?provider=github&returnTo=${encodeURIComponent(accountPath)}`;
  const googleSignInHref = `${PLATE_API_URL}/sign-in?provider=google&returnTo=${encodeURIComponent(accountPath)}`;

  const handleLinkGitHub = async () => {
    setLinkError(null);
    onClearAuthCallbackError();
    setIsLinkingGitHub(true);
    try {
      const returnUrl = `${window.location.origin}${accountPath}`;
      const result = await requestAccountMutation<{
        error?: string;
        message?: string;
        url?: string;
      }>('/auth/link-social', {
        body: {
          callbackURL: returnUrl,
          disableRedirect: true,
          errorCallbackURL: returnUrl,
          provider: 'github',
        },
        method: 'POST',
      });
      if (result.kind === 'stale') return;
      if (result.kind === 'network-error') {
        setLinkError(t.errApiReach);
        return;
      }
      if (!result.ok || !result.payload.url) {
        setLinkError(
          result.payload.error ?? result.payload.message ?? t.errLink
        );
        return;
      }
      window.location.assign(result.payload.url);
    } finally {
      setIsLinkingGitHub(false);
    }
  };

  const handleSignOut = async () => {
    setIsSigningOut(true);
    setSignOutError(null);
    try {
      const result = await requestAccountMutation('/sign-out', {
        body: {},
        method: 'POST',
      });
      if (result.kind === 'stale') {
        if (result.ok || result.status === 401) {
          const markedSignedOut = markAccountSessionSignedOut(sessionRevision);
          if (!markedSignedOut && result.ok) {
            void ensureAccountSession({ force: true });
          }
        }
        return;
      }
      if (result.kind === 'network-error') {
        setSignOutError(t.errApiReach);
        return;
      }
      if (result.status === 401) {
        return;
      }
      if (!result.ok) {
        setSignOutError(t.errSignOut);
        return;
      }
      const markedSignedOut = markAccountSessionSignedOut(sessionRevision);
      if (!markedSignedOut) {
        void ensureAccountSession({ force: true });
      }
    } finally {
      setIsSigningOut(false);
    }
  };

  const handleCreateKey = async (event: React.SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const ownerUserId =
      state.status === 'signed-in' ? state.data.user.id : null;
    if (!ownerUserId) return;
    setKeyError(null);
    setCreatedToken(null);
    setIsCreatingKey(true);
    try {
      const canChooseScopes =
        state.status === 'signed-in' && state.data.entitlement.hasPlateVerifyCi;
      const bodyPayload: { name: string; scopes?: string } = {
        name: keyName.trim() || 'Default key',
      };
      if (canChooseScopes) {
        bodyPayload.scopes = keyScopePreset;
      }
      const result = await requestAccountMutation<{
        apiKey?: ApiKey;
        error?: string;
        token?: string;
      }>('/api-keys', {
        body: bodyPayload,
        method: 'POST',
      });
      if (result.kind === 'stale') return;
      if (result.kind === 'network-error') {
        setKeyError(t.errApiReach);
        return;
      }
      const { apiKey, token } = result.payload;
      if (!result.ok || !token) {
        setKeyError(result.payload.error ?? t.errCreateKey);
        return;
      }
      const mintedKey: ApiKey = apiKey ?? {
        createdAt: new Date().toISOString(),
        id: `pending:${token.slice(0, 14)}`,
        keyPrefix: token.slice(0, 14),
        lastUsedAt: null,
        name: bodyPayload.name,
        scopes: bodyPayload.scopes ?? '',
      };
      setState((current) =>
        current.status === 'signed-in' && current.data.user.id === ownerUserId
          ? {
              ...current,
              data: {
                ...current.data,
                apiKeys: [
                  mintedKey,
                  ...current.data.apiKeys.filter(
                    (key) => key.id !== mintedKey.id
                  ),
                ],
              },
            }
          : current
      );
      setCreatedToken({ token, userId: ownerUserId });
      setKeyName('');
      onSetupStep('key');
      await refreshAccountInPlace();
    } finally {
      setIsCreatingKey(false);
    }
  };

  const handleRevokeKey = async (id: string) => {
    setKeyError(null);
    setRevokingKeyId(id);
    try {
      const result = await requestAccountMutation(`/api-keys/${id}`, {
        method: 'DELETE',
      });
      if (result.kind === 'stale') return;
      if (result.kind === 'network-error') {
        setKeyError(t.errApiReach);
        return;
      }
      if (!result.ok) {
        setKeyError(result.payload.error ?? t.errRevokeKey);
        return;
      }
      await refreshAccountInPlace();
    } finally {
      setRevokingKeyId(null);
    }
  };

  const inviteMember = async (rawUsername: string) => {
    setInviteError(null);
    const username = rawUsername.trim().replace(/^@/, '');
    if (!username) {
      setInviteError(t.errEnterGithub);
      return;
    }
    setIsInviting(true);
    try {
      const result = await requestAccountMutation('/licenses', {
        body: { githubUsername: username },
        method: 'POST',
      });
      if (result.kind === 'stale') return;
      if (result.kind === 'network-error') {
        setInviteError(t.errApiReach);
        return;
      }
      if (!result.ok) {
        setInviteError(result.payload.error ?? t.errInvite);
        return;
      }
      setInviteUsername('');
      await refreshAccountInPlace();
    } finally {
      setIsInviting(false);
    }
  };

  const handleRevokeLicense = async (id: string) => {
    setInviteError(null);
    setRevokingLicenseId(id);
    try {
      const result = await requestAccountMutation(`/licenses/${id}`, {
        method: 'DELETE',
      });
      if (result.kind === 'stale') return;
      if (result.kind === 'network-error') {
        setInviteError(t.errApiReach);
        return;
      }
      if (!result.ok) {
        setInviteError(result.payload.error ?? t.errRevokeSeat);
        return;
      }
      await refreshAccountInPlace();
    } finally {
      setRevokingLicenseId(null);
    }
  };

  const account = state.status === 'signed-in' ? state.data : null;
  const entitlement = account?.entitlement;
  const checkoutTargetActive = entitlement
    ? isCheckoutPlanActive(entitlement, checkoutPlan)
    : false;
  const isWaitingForCheckoutActivation = Boolean(
    checkoutProgress && account && !checkoutTargetActive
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

  const seatActive =
    state.status === 'signed-in'
      ? (state.data.orgSeats?.active ?? state.data.licenses.length)
      : 0;
  const seatCap =
    state.status === 'signed-in' ? (state.data.orgSeats?.cap ?? 25) : 0;

  const effectiveCheckoutProgress =
    checkoutProgress && account
      ? {
          ...checkoutProgress,
          key: checkoutProgress.key || account.apiKeys.length > 0,
        }
      : null;
  const activeCheckoutStep =
    effectiveCheckoutProgress && checkoutTargetActive
      ? SETUP_STEPS.find((step) => !effectiveCheckoutProgress[step])
      : undefined;
  const isSetupVisible = isSetupOpen || Boolean(visibleCreatedToken);
  const showBannerStepAction = Boolean(
    activeCheckoutStep && !(activeCheckoutStep === 'setup' && isSetupVisible)
  );
  const showStripeBillingPortal = Boolean(
    account?.hasStripeCustomer && account.stripeEnabled
  );
  const billingHref = showStripeBillingPortal
    ? `${PLATE_API_URL}/portal`
    : account && entitlement?.hasProBlueprints
      ? `mailto:${PLATE_SALES_EMAIL}?subject=${encodeURIComponent(
          `Plate billing (${PLAN_LABELS[entitlement.tier]})`
        )}`
      : null;
  const isGoogleOrgManager = Boolean(
    account && !account.user.githubUsername && entitlement?.unlimitedOrgDevs
  );
  const isPendingCheckoutBanner = Boolean(
    isWaitingForCheckoutActivation && !isConfirmingCheckout
  );
  const githubUsername = account?.user.githubUsername ?? null;
  const normalizedGithubUsername = githubUsername?.trim().toLowerCase() ?? null;
  const selfSeatLicense = normalizedGithubUsername
    ? (account?.licenses.find(
        (lic) =>
          lic.githubUsername.trim().toLowerCase() === normalizedGithubUsername
      ) ?? null)
    : null;
  const hasOwnerGithubInvite = Boolean(
    normalizedGithubUsername && account?.user.githubInvitationSent
  );
  const hasSelfSeat = Boolean(selfSeatLicense || hasOwnerGithubInvite);
  const templateSeatStatus = (() => {
    if (!entitlement) return 'needs-seat' as const;
    if (!entitlement.unlimitedOrgDevs) {
      return normalizedGithubUsername
        ? ('ready' as const)
        : ('needs-seat' as const);
    }
    if (normalizedGithubUsername) {
      if (selfSeatLicense) {
        return selfSeatLicense.invitationSentAt
          ? ('invited-self' as const)
          : ('pending-invite' as const);
      }
      if (hasOwnerGithubInvite) return 'invited-self' as const;
      return 'needs-seat' as const;
    }
    if (account && account.licenses.length > 0) {
      return account.licenses.some((lic) => Boolean(lic.invitationSentAt))
        ? ('invited-team' as const)
        : ('pending-invite' as const);
    }
    return 'needs-seat' as const;
  })();
  const primaryAction = resolveAccountPrimaryAction({
    hasCreatedToken: Boolean(visibleCreatedToken),
    hasExistingKeys: Boolean(account && account.apiKeys.length > 0),
    hasProBlueprints: Boolean(entitlement?.hasProBlueprints),
    isConfirmingCheckout,
    isGoogleOrgManager,
    isPendingCheckoutBanner,
    isSetupOpen,
    showBannerStepAction,
  });

  return (
    <div className="container-wrapper">
      <div className="container flex max-w-6xl flex-col gap-4 py-8 md:py-12">
        <div className="flex items-center justify-between gap-3">
          <h1 className="text-2xl font-bold tracking-tight md:text-3xl">
            {t.heading}
          </h1>
          {billingHref ? (
            <Button asChild size="sm" variant="outline">
              <a href={billingHref}>
                <CreditCardIcon />
                {t.manageBilling}
                {!showStripeBillingPortal && (
                  <ArrowUpRightIcon aria-hidden className="size-3.5" />
                )}
              </a>
            </Button>
          ) : (
            <Button asChild size="sm" variant="outline">
              <Link href={hrefWithLocale('/pricing', locale)}>
                {t.viewPricing}
                <ArrowRightIcon />
              </Link>
            </Button>
          )}
        </div>

        {authCallbackError && (
          <div
            className="flex items-start justify-between gap-3 rounded-xl border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm text-destructive"
            data-slot="account-auth-error"
            role="alert"
          >
            <span>{authCallbackError}</span>
            <Button
              className="h-auto px-2 py-0.5 text-xs text-destructive hover:text-destructive"
              onClick={onClearAuthCallbackError}
              size="sm"
              type="button"
              variant="ghost"
            >
              {t.dismiss}
            </Button>
          </div>
        )}

        {state.status === 'loading' && (
          <div className="min-h-[820px] rounded-xl border bg-card p-6 text-sm text-muted-foreground">
            {t.checkingSession}
          </div>
        )}

        {state.status === 'signed-out' && (
          <AccountSignedOutCard
            githubSignInHref={githubSignInHref}
            googleSignInHref={googleSignInHref}
            locale={locale}
            providers={state.providers}
          />
        )}

        {state.status === 'error' && (
          <AccountErrorCard
            error={state.error}
            githubSignInHref={githubSignInHref}
            googleSignInHref={googleSignInHref}
            locale={locale}
            onRetry={() => void loadAccount()}
            providers={providers}
            providersVerified={providersVerified}
          />
        )}

        {account && entitlement && (
          <>
            {effectiveCheckoutProgress && (
              <CheckoutBanner
                isConfirming={isConfirmingCheckout}
                isPlanActive={checkoutTargetActive}
                isPrimaryAction={
                  primaryAction === 'banner-step' ||
                  primaryAction === 'banner-refresh'
                }
                isRefreshing={isRefreshingCheckout}
                isSetupOpen={isSetupVisible}
                locale={locale}
                onAction={
                  checkoutTargetActive
                    ? (step) => {
                        if (step === 'setup') setIsSetupOpen(true);
                        goToSetupStep(step);
                      }
                    : undefined
                }
                onDismiss={onDismissCheckout}
                onRefresh={() => void handleRefreshCheckoutStatus()}
                progress={effectiveCheckoutProgress}
              />
            )}

            <AccountProfileSection
              account={account}
              isLinkingGitHub={isLinkingGitHub}
              isSigningOut={isSigningOut}
              linkError={linkError}
              locale={locale}
              onFocusKeyName={() => goToSetupStep('key')}
              onLinkGitHub={() => void handleLinkGitHub()}
              onSignOut={() => void handleSignOut()}
              seatActive={seatActive}
              seatCap={seatCap}
              signOutError={signOutError}
            />

            {entitlement.hasProBlueprints ? (
              <>
                <div className="flex flex-col gap-4">
                  <AccountApiKeysSection
                    account={account}
                    isCreatingKey={isCreatingKey}
                    isSetupOpen={isSetupOpen}
                    keyError={keyError}
                    keyName={keyName}
                    keyScopePreset={keyScopePreset}
                    locale={locale}
                    onCloseSetup={() => {
                      setCreatedToken(null);
                      setIsSetupOpen(false);
                    }}
                    onCreateKey={(event) => void handleCreateKey(event)}
                    onKeyNameChange={setKeyName}
                    onKeyScopePresetChange={setKeyScopePreset}
                    onRevokeKey={(id) => void handleRevokeKey(id)}
                    onSetupCopied={() => onSetupStep('setup')}
                    onToggleSetup={() => setIsSetupOpen((open) => !open)}
                    primaryAction={primaryAction}
                    revokingKeyId={revokingKeyId}
                    visibleCreatedToken={visibleCreatedToken}
                  />

                  <AccountOrgSeatsSection
                    account={account}
                    inviteError={inviteError}
                    inviteUsername={inviteUsername}
                    isInviting={isInviting}
                    isPrimaryAction={primaryAction === 'invite-seat'}
                    locale={locale}
                    onInviteMember={(username) => void inviteMember(username)}
                    onInviteUsernameChange={setInviteUsername}
                    onRevokeLicense={(id) => void handleRevokeLicense(id)}
                    revokingLicenseId={revokingLicenseId}
                    seatCap={seatCap}
                  />
                </div>

                <UnlockedCatalog
                  apiKeyCount={account.apiKeys.length}
                  apiUrl={PLATE_API_URL}
                  entitlement={entitlement}
                  githubUsername={githubUsername}
                  isInvitingSeat={isInviting}
                  locale={locale}
                  onAddSelfSeat={
                    entitlement.unlimitedOrgDevs &&
                    githubUsername &&
                    !hasSelfSeat
                      ? () => void inviteMember(githubUsername)
                      : undefined
                  }
                  onInstallCopied={() => onSetupStep('install')}
                  seatStatus={templateSeatStatus}
                />
              </>
            ) : isConfirmingCheckout ? (
              <AccountActivatingCard locale={locale} />
            ) : (
              <UpgradeCard
                isPrimaryAction={primaryAction === 'upgrade-pro'}
                locale={locale}
              />
            )}
          </>
        )}
      </div>
    </div>
  );
}
