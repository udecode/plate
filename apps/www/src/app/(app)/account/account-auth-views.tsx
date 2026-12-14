'use client';

import {
  ArrowRightIcon,
  CheckIcon,
  CircleCheckIcon,
  RefreshCwIcon,
  XIcon,
} from 'lucide-react';
import Link from 'next/link';
import * as React from 'react';

import { Icons } from '@/components/icons';
import { Button } from '@/components/ui/button';
import type { AuthProviders } from '@/lib/account-session';
import { cn } from '@/lib/utils';

import type { AccountLocale } from './account-catalog';
import { COPY, SETUP_STEPS, type SetupProgress } from './account-page-copy';

function SignInConsentNotice({
  className,
  locale,
}: {
  className?: string;
  locale: AccountLocale;
}) {
  return (
    <p
      className={cn(
        'text-center text-xs leading-relaxed text-muted-foreground',
        className
      )}
    >
      {locale === 'cn' ? (
        <>
          登录即表示你同意{' '}
          <span className="whitespace-nowrap">
            <Link
              className="underline underline-offset-4 hover:text-foreground"
              href="/terms"
            >
              服务条款
            </Link>{' '}
            和{' '}
            <Link
              className="underline underline-offset-4 hover:text-foreground"
              href="/privacy"
            >
              隐私政策
            </Link>
            。
          </span>
        </>
      ) : (
        <>
          By signing in, you agree to our{' '}
          <span className="whitespace-nowrap">
            <Link
              className="underline underline-offset-4 hover:text-foreground"
              href="/terms"
            >
              Terms
            </Link>{' '}
            and{' '}
            <Link
              className="underline underline-offset-4 hover:text-foreground"
              href="/privacy"
            >
              Privacy Policy
            </Link>
            .
          </span>
        </>
      )}
    </p>
  );
}

export function CheckoutBanner({
  locale,
  onDismiss,
  progress,
}: {
  locale: AccountLocale;
  progress: SetupProgress;
  onDismiss: () => void;
}) {
  const t = COPY[locale];

  return (
    <div
      className="flex items-start gap-3 rounded-xl border bg-muted/40 p-4"
      data-slot="account-checkout-banner"
      role="status"
    >
      <CircleCheckIcon className="mt-0.5 size-5 shrink-0 text-emerald-600" />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">{t.checkoutTitle}</p>
        <ol className="mt-2 flex flex-col gap-1.5 text-sm sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-3">
          {SETUP_STEPS.map((step, index) => (
            <li
              key={step}
              className={cn(
                'inline-flex items-center gap-1.5',
                !progress[step] && 'text-muted-foreground'
              )}
              data-state={progress[step] ? 'done' : 'todo'}
            >
              <span className="flex size-5 items-center justify-center rounded-full border bg-background text-xs tabular-nums">
                {progress[step] ? (
                  <CheckIcon className="size-3 text-emerald-600" />
                ) : (
                  index + 1
                )}
              </span>
              {t.steps[step]}
              {index < SETUP_STEPS.length - 1 && (
                <ArrowRightIcon
                  aria-hidden
                  className="hidden size-3 text-muted-foreground sm:inline"
                />
              )}
            </li>
          ))}
        </ol>
      </div>
      <Button
        aria-label={t.dismiss}
        onClick={onDismiss}
        size="icon-sm"
        type="button"
        variant="ghost"
      >
        <XIcon />
      </Button>
    </div>
  );
}

export function AccountSignedOutCard({
  githubSignInHref,
  googleSignInHref,
  locale,
  providers,
}: {
  githubSignInHref: string;
  googleSignInHref: string;
  locale: AccountLocale;
  providers: AuthProviders;
}) {
  const t = COPY[locale];

  return (
    <div
      className="mx-auto mt-4 flex w-full max-w-[400px] flex-col gap-3 rounded-xl border bg-card p-6"
      data-slot="account-signin-card"
    >
      <div className="text-center">
        <h2 className="text-lg font-semibold tracking-tight">
          {t.signInHeading}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">{t.signInLead}</p>
      </div>
      <Button asChild className="w-full">
        <a href={githubSignInHref}>
          <Icons.gitHub />
          {t.continueGitHub}
        </a>
      </Button>
      {providers.google ? (
        <Button asChild className="w-full" variant="outline">
          <a href={googleSignInHref}>
            <Icons.google />
            {t.continueGoogle}
          </a>
        </Button>
      ) : (
        <>
          <Button
            className="w-full"
            disabled
            title={t.googleUnavailable}
            type="button"
            variant="outline"
          >
            <Icons.google />
            {t.continueGoogle}
          </Button>
          <p className="text-center text-xs text-muted-foreground">
            {t.googleUnavailable}
          </p>
        </>
      )}
      <SignInConsentNotice locale={locale} />
      <div className="space-y-1 border-t pt-3 text-xs leading-relaxed text-muted-foreground">
        <p>{t.signInManagers}</p>
        <p>{t.signInFounding}</p>
      </div>
    </div>
  );
}

export function AccountErrorCard({
  error,
  githubSignInHref,
  googleSignInHref,
  locale,
  onRetry,
  providers,
  providersVerified,
}: {
  error: string;
  githubSignInHref: string;
  googleSignInHref: string;
  locale: AccountLocale;
  providers: AuthProviders;
  providersVerified: boolean;
  onRetry: () => void;
}) {
  const t = COPY[locale];

  return (
    <div
      className="mx-auto mt-4 flex w-full max-w-[400px] flex-col gap-3 rounded-xl border bg-card p-6"
      data-slot="account-error-card"
      role="alert"
    >
      <div className="text-center">
        <h2 className="text-lg font-semibold tracking-tight">
          {t.errorHeading}
        </h2>
        <p className="mt-1 text-sm text-pretty text-muted-foreground">
          {error}
        </p>
      </div>
      <Button className="w-full" onClick={onRetry} type="button">
        <RefreshCwIcon />
        {t.retry}
      </Button>
      <div className="grid gap-2 sm:grid-cols-2">
        <Button asChild size="sm" variant="outline">
          <a href={githubSignInHref}>
            <Icons.gitHub />
            {t.continueGitHub}
          </a>
        </Button>
        {!providersVerified || providers.google ? (
          <Button asChild size="sm" variant="outline">
            <a href={googleSignInHref}>
              <Icons.google />
              {t.continueGoogle}
            </a>
          </Button>
        ) : (
          <Button
            disabled
            size="sm"
            title={t.googleUnavailable}
            type="button"
            variant="outline"
          >
            <Icons.google />
            {t.continueGoogle}
          </Button>
        )}
      </div>
      <SignInConsentNotice locale={locale} />
    </div>
  );
}
