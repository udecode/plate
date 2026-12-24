'use client';

import { ArrowRightIcon, ArrowUpRightIcon, CreditCardIcon } from 'lucide-react';
import Link from 'next/link';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  type AccountResponse,
  type AuthProviders,
  getAccountSessionDataForRevision,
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
  COPY,
  formatAuthCallbackError,
  getCheckoutSetupSteps,
  GITHUB_ORG_INVITATION_URL,
  PLAN_LABELS,
  resolveAccountPrimaryAction,
  resolveAccountSeatState,
  type SetupProgress,
  type SetupStep,
} from './account-page-copy';
import { AccountProfileSection } from './account-profile-section';
import { UnlockedCatalog } from './unlocked-catalog';
import { UpgradeCard } from './upgrade-card';
import { useAccountActions } from './use-account-actions';
import {
  type CheckoutPlanTarget,
  useAccountSessionState,
} from './use-account-session-state';

const SETUP_STEP_TARGET_IDS: Record<SetupStep, string> = {
  install: 'unlocked-catalog',
  invite: 'seats',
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
    invite: false,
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
  const [isSetupOpen, setIsSetupOpen] = React.useState(false);

  const sessionState = useAccountSessionState({
    checkoutPlan,
    forceFetch,
    hasCheckoutProgress: Boolean(checkoutProgress),
    initialData,
    locale,
    providers,
    sessionRevision,
    skipInitialFetch,
  });

  const actions = useAccountActions({
    account: sessionState.account,
    accountPath,
    locale,
    onClearAuthCallbackError,
    onSetupStep,
    refreshAccountInPlace: sessionState.refreshAccountInPlace,
    requestAccountMutation: sessionState.requestAccountMutation,
    sessionRevision,
    setCreatedToken: sessionState.setCreatedToken,
    setState: sessionState.setState,
  });

  const {
    account,
    checkoutTargetActive,
    isConfirmingCheckout,
    isRefreshingCheckout,
    isWaitingForCheckoutActivation,
    state,
    visibleCreatedToken,
  } = sessionState;

  const githubSignInHref = `${PLATE_API_URL}/sign-in?provider=github&returnTo=${encodeURIComponent(accountPath)}`;
  const googleSignInHref = `${PLATE_API_URL}/sign-in?provider=google&returnTo=${encodeURIComponent(accountPath)}`;

  const seatState = account ? resolveAccountSeatState(account) : null;
  const hasPendingGitHubInvite =
    seatState?.templateSeatStatus === 'invited-self';
  const checkoutSteps = getCheckoutSetupSteps(hasPendingGitHubInvite);
  const effectiveCheckoutProgress =
    checkoutProgress && account
      ? {
          ...checkoutProgress,
          key: checkoutProgress.key || account.apiKeys.length > 0,
        }
      : null;
  const activeCheckoutStep =
    effectiveCheckoutProgress && checkoutTargetActive
      ? checkoutSteps.find((step) => !effectiveCheckoutProgress[step])
      : undefined;
  const isSetupVisible = isSetupOpen || Boolean(visibleCreatedToken);
  const showBannerStepAction = Boolean(
    activeCheckoutStep &&
    activeCheckoutStep !== 'key' &&
    !(activeCheckoutStep === 'setup' && isSetupVisible)
  );
  const showStripeBillingPortal = Boolean(
    account?.hasStripeCustomer && account.stripeEnabled
  );
  const billingHref = showStripeBillingPortal
    ? `${PLATE_API_URL}/portal`
    : account?.entitlement.hasProBlueprints
      ? `mailto:${PLATE_SALES_EMAIL}?subject=${encodeURIComponent(
          `Plate billing (${PLAN_LABELS[account.entitlement.tier]})`
        )}`
      : null;
  const primaryAction = resolveAccountPrimaryAction({
    hasCreatedToken: Boolean(visibleCreatedToken),
    hasExistingKeys: Boolean(account && account.apiKeys.length > 0),
    hasProBlueprints: Boolean(account?.entitlement.hasProBlueprints),
    isConfirmingCheckout,
    isGoogleOrgManager: Boolean(
      account &&
      !seatState?.githubUsername &&
      account.entitlement.unlimitedOrgDevs
    ),
    isPendingCheckoutBanner: Boolean(
      isWaitingForCheckoutActivation && !isConfirmingCheckout
    ),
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
            onRetry={() => void sessionState.loadAccount()}
            providers={providers}
            providersVerified={providersVerified}
          />
        )}

        {account && seatState && (
          <>
            {effectiveCheckoutProgress && (
              <CheckoutBanner
                inviteHref={
                  hasPendingGitHubInvite ? GITHUB_ORG_INVITATION_URL : undefined
                }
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
                        if (step === 'invite') {
                          onSetupStep('invite');
                          return;
                        }
                        if (step === 'setup') setIsSetupOpen(true);
                        goToSetupStep(step);
                      }
                    : undefined
                }
                onDismiss={onDismissCheckout}
                onRefresh={() =>
                  void sessionState.handleRefreshCheckoutStatus()
                }
                progress={effectiveCheckoutProgress}
                steps={checkoutSteps}
              />
            )}

            <AccountProfileSection
              account={account}
              isLinkingGitHub={actions.isLinkingGitHub}
              isSigningOut={actions.isSigningOut}
              linkError={actions.linkError}
              locale={locale}
              onFocusKeyName={() => goToSetupStep('key')}
              onLinkGitHub={() => void actions.handleLinkGitHub()}
              onSignOut={() => void actions.handleSignOut()}
              seatState={seatState}
              signOutError={actions.signOutError}
            />

            {account.entitlement.hasProBlueprints ? (
              <>
                <div className="flex flex-col gap-4">
                  <AccountApiKeysSection
                    account={account}
                    isCreatingKey={actions.isCreatingKey}
                    isSetupOpen={isSetupOpen}
                    keyError={actions.keyError}
                    keyName={actions.keyName}
                    keyScopePreset={actions.keyScopePreset}
                    locale={locale}
                    onCloseSetup={() => {
                      sessionState.setCreatedToken(null);
                      setIsSetupOpen(false);
                    }}
                    onCreateKey={(event) => void actions.handleCreateKey(event)}
                    onKeyNameChange={actions.setKeyName}
                    onKeyScopePresetChange={actions.setKeyScopePreset}
                    onRevokeKey={(id) => void actions.handleRevokeKey(id)}
                    onSetupCopied={() => onSetupStep('setup')}
                    onToggleSetup={() => setIsSetupOpen((open) => !open)}
                    primaryAction={primaryAction}
                    revokingKeyId={actions.revokingKeyId}
                    visibleCreatedToken={visibleCreatedToken}
                  />

                  <AccountOrgSeatsSection
                    account={account}
                    inviteError={actions.inviteError}
                    inviteUsername={actions.inviteUsername}
                    isInviting={actions.isInviting}
                    isLinkingGitHub={actions.isLinkingGitHub}
                    isPrimaryAction={primaryAction === 'invite-seat'}
                    linkError={actions.linkError}
                    locale={locale}
                    onAcceptInvite={() => onSetupStep('invite')}
                    onInviteMember={(username) =>
                      void actions.inviteMember(username)
                    }
                    onInviteUsernameChange={actions.setInviteUsername}
                    onLinkGitHub={() => void actions.handleLinkGitHub()}
                    onRevokeLicense={(id) =>
                      void actions.handleRevokeLicense(id)
                    }
                    revokingLicenseId={actions.revokingLicenseId}
                    seatState={seatState}
                  />
                </div>

                <UnlockedCatalog
                  apiKeyCount={account.apiKeys.length}
                  apiUrl={PLATE_API_URL}
                  entitlement={account.entitlement}
                  locale={locale}
                  onAcceptInvite={() => onSetupStep('invite')}
                  onInstallCopied={() => onSetupStep('install')}
                  seatStatus={seatState.templateSeatStatus}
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
