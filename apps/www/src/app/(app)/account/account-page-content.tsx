'use client';

import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  type AccountResponse,
  type AuthProviders,
  PLATE_API_URL,
} from '@/lib/account-session';

import { AccountApiKeysSection } from './account-api-keys-section';
import { AccountErrorCard, AccountSignedOutCard } from './account-auth-views';
import type { AccountLocale } from './account-catalog';
import {
  AccountActivatingCard,
  CheckoutBanner,
} from './account-checkout-banner';
import { AccountOrgSeatsSection } from './account-org-seats-section';
import { COPY } from './account-page-copy';
import { AccountPageHeader } from './account-page-header';
import { AccountProfileSection } from './account-profile-section';
import {
  resolveAccountCheckoutState,
  resolveAccountPrimaryAction,
  resolveAccountSeatState,
  resolveSetupCopyTransition,
  type SetupCopyTarget,
  type SetupProgress,
  type SetupStep,
} from './account-state-resolvers';
import { UnlockedCatalog } from './unlocked-catalog';
import { UpgradeCard } from './upgrade-card';
import { useAccountActions } from './use-account-actions';
import {
  type AccountSessionSettled,
  type CheckoutPlanTarget,
  useAccountSessionState,
} from './use-account-session-state';

const SETUP_STEP_TARGET_IDS: Record<SetupStep, string> = {
  install: 'unlocked-catalog',
  invite: 'seats',
  key: 'key-name',
  setup: 'keys',
};

const STICKY_HEADER_CLEARANCE_PX = 72;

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

const scrollCheckoutBannerIntoView = () => {
  const banner = document.querySelector<HTMLElement>(
    '[data-slot="account-checkout-banner"]'
  );
  if (!banner) return;
  const rect = banner.getBoundingClientRect();
  if (
    rect.top >= STICKY_HEADER_CLEARANCE_PX &&
    rect.bottom <= window.innerHeight
  ) {
    return;
  }
  banner.scrollIntoView?.({
    behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
      ? 'auto'
      : 'smooth',
    block: 'start',
  });
};

export function AccountPageContent({
  authCallbackError,
  checkoutPlan,
  checkoutProgress,
  forceFetch,
  initialData,
  locale,
  onClearAuthCallbackError,
  onDismissCheckout,
  onSessionSettled,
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
  onSessionSettled: (outcome: AccountSessionSettled) => void;
  onSetupStep: (step: SetupStep) => void;
}) {
  const t = COPY[locale];
  const accountPath = locale === 'cn' ? '/cn/account' : '/account';
  const [isSetupOpen, setIsSetupOpen] = React.useState(false);
  const [copiedEnvToken, setCopiedEnvToken] = React.useState<string | null>(
    null
  );
  const [copiedComponents, setCopiedComponents] = React.useState(false);

  const sessionState = useAccountSessionState({
    checkoutPlan,
    forceFetch,
    hasCheckoutProgress: Boolean(checkoutProgress),
    initialData,
    locale,
    onSessionSettled,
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

  const hasCopiedEnv = Boolean(
    visibleCreatedToken && copiedEnvToken === visibleCreatedToken
  );
  const setupCompleted = Boolean(checkoutProgress?.setup);
  const prevSetupCompletedRef = React.useRef(setupCompleted);

  React.useEffect(() => {
    const wasCompleted = prevSetupCompletedRef.current;
    prevSetupCompletedRef.current = setupCompleted;
    if (!wasCompleted && setupCompleted) {
      scrollCheckoutBannerIntoView();
    }
  }, [setupCompleted]);
  const handleSetupCopied = React.useCallback(
    (target: SetupCopyTarget) => {
      const next = resolveSetupCopyTransition({
        copiedComponents,
        copiedEnvToken,
        target,
        visibleCreatedToken,
      });
      if (next.copiedEnvToken !== copiedEnvToken) {
        setCopiedEnvToken(next.copiedEnvToken);
      }
      if (next.copiedComponents !== copiedComponents) {
        setCopiedComponents(next.copiedComponents);
      }
      if (next.completedSetup) {
        onSetupStep('setup');
      }
    },
    [copiedComponents, copiedEnvToken, onSetupStep, visibleCreatedToken]
  );

  const seatState = account ? resolveAccountSeatState(account) : null;
  const checkoutState = resolveAccountCheckoutState({
    account,
    checkoutProgress,
    checkoutTargetActive,
    isSetupOpen,
    seatState,
    visibleCreatedToken,
  });
  const primaryAction = resolveAccountPrimaryAction({
    hasCopiedComponents: copiedComponents,
    hasCopiedEnv,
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
    isSetupOpen: checkoutState.isSetupVisible,
    showBannerStepAction: checkoutState.showBannerStepAction,
  });

  return (
    <div className="container-wrapper">
      <div className="container flex max-w-6xl flex-col gap-4 py-8 md:py-12">
        <AccountPageHeader account={account} locale={locale} />

        {authCallbackError && (
          <div
            className="flex items-start justify-between gap-3 rounded-xl border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm text-destructive"
            data-slot="account-auth-error"
            role="alert"
          >
            <span>{authCallbackError}</span>
            <Button
              className="extend-touch-target h-auto px-2 py-0.5 text-xs text-destructive hover:text-destructive pointer-coarse:after:-inset-3"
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
            {checkoutState.effectiveProgress && (
              <CheckoutBanner
                actionStep={checkoutState.bannerActionStep}
                activeStep={checkoutState.activeStep}
                inviteHref={checkoutState.inviteHref}
                isConfirming={isConfirmingCheckout}
                isPlanActive={checkoutTargetActive}
                isPrimaryAction={
                  primaryAction === 'banner-step' ||
                  primaryAction === 'banner-refresh'
                }
                isRefreshing={isRefreshingCheckout}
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
                progress={checkoutState.effectiveProgress}
                steps={checkoutState.steps}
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
                    onSetupCopied={handleSetupCopied}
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
