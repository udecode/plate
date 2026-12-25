'use client';

import * as React from 'react';

import {
  getAccountSessionDataForRevision,
  useAccountSession,
} from '@/lib/account-session';

import type { AccountLocale } from './account-catalog';
import { AccountPageContent } from './account-page-content';
import { formatAuthCallbackError } from './account-page-copy';
import type { SetupProgress, SetupStep } from './account-state-resolvers';
import type {
  AccountSessionSettled,
  CheckoutPlanTarget,
} from './use-account-session-state';

const EMPTY_SETUP_PROGRESS: SetupProgress = {
  install: false,
  invite: false,
  key: false,
  setup: false,
};

type CheckoutSessionState = Readonly<{
  ownerUserId: string | null;
  plan: CheckoutPlanTarget | null;
  progress: SetupProgress;
}>;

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
  const [checkoutSession, setCheckoutSession] =
    React.useState<CheckoutSessionState | null>(null);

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
        setCheckoutSession({
          ownerUserId: null,
          plan: parsedPlan,
          progress: EMPTY_SETUP_PROGRESS,
        });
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
    setCheckoutSession((current) =>
      !current || current.progress[step]
        ? current
        : {
            ...current,
            progress: { ...current.progress, [step]: true },
          }
    );
  }, []);

  const handleSessionSettled = React.useCallback(
    (outcome: AccountSessionSettled) => {
      setCheckoutSession((current) => {
        if (!current) return null;
        if (outcome.status === 'signed-out') return null;
        if (current.ownerUserId === null) {
          return { ...current, ownerUserId: outcome.userId };
        }
        return current.ownerUserId === outcome.userId ? current : null;
      });
    },
    []
  );

  const isPostMountTransition = session.revision !== initialRevision;
  const cachedTransitionData =
    isPostMountTransition && session.status === 'signed-in'
      ? getAccountSessionDataForRevision(session.revision)
      : null;

  if (checkoutSession) {
    if (isPostMountTransition && session.status === 'signed-out') {
      setCheckoutSession(null);
    } else if (cachedTransitionData) {
      if (checkoutSession.ownerUserId === null) {
        setCheckoutSession({
          ...checkoutSession,
          ownerUserId: cachedTransitionData.user.id,
        });
      } else if (checkoutSession.ownerUserId !== cachedTransitionData.user.id) {
        setCheckoutSession(null);
      }
    }
  }

  return (
    <AccountPageContent
      key={session.revision}
      authCallbackError={authCallbackError}
      checkoutPlan={checkoutSession ? checkoutSession.plan : null}
      checkoutProgress={checkoutSession ? checkoutSession.progress : null}
      forceFetch={isPostMountTransition}
      initialData={cachedTransitionData}
      locale={locale}
      onClearAuthCallbackError={() => setAuthCallbackError(null)}
      onDismissCheckout={() => setCheckoutSession(null)}
      onSessionSettled={handleSessionSettled}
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
