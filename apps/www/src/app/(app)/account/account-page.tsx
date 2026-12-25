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
import type { CheckoutPlanTarget } from './use-account-session-state';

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
