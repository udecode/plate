'use client';

import {
  ArrowRightIcon,
  ArrowUpRightIcon,
  CheckIcon,
  CircleCheckIcon,
  KeyRoundIcon,
  LoaderCircleIcon,
  PackageIcon,
  RefreshCwIcon,
  UsersIcon,
  XIcon,
} from 'lucide-react';
import Link from 'next/link';
import type * as React from 'react';

import { Icons } from '@/components/icons';
import { Button } from '@/components/ui/button';
import type { AuthProviders } from '@/lib/account-session';
import { PLATE_SALES_EMAIL } from '@/lib/pricing';
import { cn } from '@/lib/utils';

import type { AccountLocale } from './account-catalog';
import {
  COPY,
  SETUP_STEPS,
  type SetupProgress,
  type SetupStep,
} from './account-page-copy';

function SignInConsentNotice({
  className,
  locale,
}: {
  className?: string;
  locale: AccountLocale;
}) {
  return (
    <p
      className={cn('text-xs leading-relaxed text-muted-foreground', className)}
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
  inviteHref,
  isConfirming = false,
  isPlanActive,
  isPrimaryAction = true,
  isRefreshing = false,
  isSetupOpen = false,
  locale,
  onAction,
  onDismiss,
  onRefresh,
  progress,
  steps = SETUP_STEPS,
}: {
  isPlanActive: boolean;
  locale: AccountLocale;
  progress: SetupProgress;
  inviteHref?: string;
  isConfirming?: boolean;
  isPrimaryAction?: boolean;
  isRefreshing?: boolean;
  isSetupOpen?: boolean;
  steps?: readonly SetupStep[];
  onAction?: (step: SetupStep) => void;
  onDismiss: () => void;
  onRefresh?: () => void;
}) {
  const t = COPY[locale];

  if (!isPlanActive) {
    return (
      <div
        className="flex items-start gap-3 rounded-xl border bg-muted/40 p-4"
        data-slot="account-checkout-banner"
        role="status"
      >
        {isConfirming || isRefreshing ? (
          <LoaderCircleIcon className="mt-0.5 size-5 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" />
        ) : (
          <RefreshCwIcon className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
        )}
        <div className="flex min-w-0 flex-1 flex-col items-start gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <p className="text-sm font-medium">
              {isConfirming
                ? t.checkoutConfirmingTitle
                : t.checkoutPendingTitle}
            </p>
            <p className="mt-1 text-sm text-muted-foreground">
              {isConfirming ? (
                t.checkoutConfirmingDetail
              ) : (
                <>
                  {t.checkoutPendingDetail} {t.activatingSupport}{' '}
                  <a
                    className="underline underline-offset-4 hover:text-foreground"
                    href={`mailto:${PLATE_SALES_EMAIL}`}
                  >
                    {PLATE_SALES_EMAIL}
                  </a>
                  .
                </>
              )}
            </p>
          </div>
          {!isConfirming && onRefresh && (
            <Button
              disabled={isRefreshing}
              onClick={onRefresh}
              size="sm"
              type="button"
              variant={isPrimaryAction ? 'default' : 'outline'}
            >
              {isRefreshing ? t.checkoutRefreshing : t.checkoutRefresh}
            </Button>
          )}
        </div>
        <Button
          aria-label={t.dismiss}
          className="sm:self-center"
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

  const activeStep = steps.find((step) => !progress[step]);

  return (
    <div
      className="flex items-start gap-3 rounded-xl border bg-muted/40 p-4"
      data-slot="account-checkout-banner"
      role="status"
    >
      <CircleCheckIcon className="mt-0.5 size-5 shrink-0 text-emerald-600 dark:text-emerald-400" />
      <div className="flex min-w-0 flex-1 flex-col items-start gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <p className="text-sm font-medium">
            {activeStep ? t.checkoutTitle : t.checkoutDoneTitle}
          </p>
          <ol className="mt-2 flex flex-col gap-1.5 text-sm sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-3">
            {steps.map((step, index) => {
              const isActive = step === activeStep;
              return (
                <li
                  key={step}
                  aria-current={isActive ? 'step' : undefined}
                  className={cn(
                    'inline-flex items-center gap-1.5',
                    isActive && 'font-medium',
                    !isActive && !progress[step] && 'text-muted-foreground'
                  )}
                  data-state={
                    progress[step] ? 'done' : isActive ? 'active' : 'todo'
                  }
                >
                  <span
                    className={cn(
                      'flex size-5 items-center justify-center rounded-full border bg-background text-xs tabular-nums',
                      isActive && 'border-foreground'
                    )}
                  >
                    {progress[step] ? (
                      <CheckIcon className="size-3 text-emerald-600 dark:text-emerald-400" />
                    ) : (
                      index + 1
                    )}
                  </span>
                  {t.steps[step]}
                  {index < steps.length - 1 && (
                    <ArrowRightIcon
                      aria-hidden
                      className="hidden size-3 text-muted-foreground sm:inline"
                    />
                  )}
                </li>
              );
            })}
          </ol>
        </div>
        {activeStep &&
          activeStep !== 'key' &&
          onAction &&
          !(activeStep === 'setup' && isSetupOpen) &&
          (activeStep === 'invite' && inviteHref ? (
            <Button
              asChild
              size="sm"
              variant={isPrimaryAction ? 'default' : 'outline'}
            >
              <a
                href={inviteHref}
                onClick={() => onAction('invite')}
                rel="noreferrer"
                target="_blank"
              >
                {t.stepActions.invite}
                <ArrowUpRightIcon aria-hidden className="size-3.5" />
              </a>
            </Button>
          ) : (
            <Button
              onClick={() => onAction(activeStep)}
              size="sm"
              type="button"
              variant={isPrimaryAction ? 'default' : 'outline'}
            >
              {t.stepActions[activeStep]}
            </Button>
          ))}
      </div>
      <Button
        aria-label={t.dismiss}
        className="sm:self-center"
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

export function AccountActivatingCard({ locale }: { locale: AccountLocale }) {
  const t = COPY[locale];

  return (
    <section
      className="rounded-xl border bg-card p-6"
      data-slot="account-activating-card"
      role="status"
    >
      <div className="flex items-start gap-3">
        <LoaderCircleIcon className="mt-0.5 size-5 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" />
        <div className="min-w-0 space-y-1.5">
          <h2 className="text-base font-semibold tracking-tight">
            {t.activatingHeading}
          </h2>
          <p className="text-sm text-pretty text-muted-foreground">
            {t.activatingDetail}
          </p>
          <p className="pt-1 text-xs text-muted-foreground">
            {t.activatingSupport}{' '}
            <a
              className="underline underline-offset-4 hover:text-foreground"
              href={`mailto:${PLATE_SALES_EMAIL}`}
            >
              {PLATE_SALES_EMAIL}
            </a>
            .
          </p>
        </div>
      </div>
    </section>
  );
}

const SIGN_IN_CUES = [
  { icon: KeyRoundIcon, id: 'keys' },
  { icon: UsersIcon, id: 'seats' },
  { icon: PackageIcon, id: 'packs' },
] as const;

function AuthCard({
  children,
  heading,
  lead,
  locale,
  notes,
  ...props
}: {
  children: React.ReactNode;
  heading: string;
  lead: string;
  locale: AccountLocale;
  notes: readonly string[];
} & Pick<React.ComponentProps<'div'>, 'role'> & { 'data-slot': string }) {
  return (
    <div
      className="grid overflow-hidden rounded-xl border bg-card md:grid-cols-[minmax(0,22rem)_minmax(0,1fr)] lg:grid-cols-[minmax(0,26rem)_minmax(0,1fr)]"
      {...props}
    >
      <div className="flex flex-col gap-2.5 p-5 md:p-6 lg:p-8">
        <div className="mb-2.5">
          <h2 className="text-lg font-semibold tracking-tight">{heading}</h2>
          <p className="mt-1 text-sm text-pretty text-muted-foreground">
            {lead}
          </p>
        </div>
        {children}
        <SignInConsentNotice className="mt-1.5" locale={locale} />
      </div>
      <div className="flex flex-col border-t md:border-t-0 md:border-l">
        <SignInCues locale={locale} />
        <div className="space-y-1.5 border-t bg-muted/30 px-5 py-4 text-xs leading-relaxed text-pretty text-muted-foreground md:px-3 lg:px-8">
          {notes.map((note) => (
            <p key={note}>{note}</p>
          ))}
        </div>
      </div>
    </div>
  );
}

function SignInCues({ locale }: { locale: AccountLocale }) {
  const t = COPY[locale];

  return (
    <ul className="grid flex-1 grid-cols-3 divide-x text-xs lg:text-sm">
      {SIGN_IN_CUES.map(({ icon: Icon, id }) => {
        const [title, detail] = t.signInCues[id];
        return (
          <li
            key={id}
            className="flex flex-col justify-center px-1 py-3.5 max-md:items-center max-md:text-center md:px-3 lg:px-8"
          >
            <Icon
              aria-hidden
              className="mb-1.5 size-4 text-muted-foreground lg:mb-3 lg:size-5"
            />
            <div className="font-medium tabular-nums">{title}</div>
            <div className="text-muted-foreground tabular-nums">{detail}</div>
          </li>
        );
      })}
    </ul>
  );
}

function GitHubButton({
  href,
  locale,
  variant,
}: {
  href: string;
  locale: AccountLocale;
  variant?: 'outline';
}) {
  return (
    <Button asChild className="w-full" variant={variant}>
      <a href={href}>
        <Icons.gitHub />
        {COPY[locale].continueGitHub}
      </a>
    </Button>
  );
}

function GoogleButton({
  enabled,
  href,
  locale,
}: {
  enabled: boolean;
  href: string;
  locale: AccountLocale;
}) {
  const t = COPY[locale];

  if (enabled) {
    return (
      <Button asChild className="w-full" variant="outline">
        <a href={href}>
          <Icons.google />
          {t.continueGoogle}
        </a>
      </Button>
    );
  }

  return (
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
    <AuthCard
      data-slot="account-signin-card"
      heading={t.signInHeading}
      lead={t.signInLead}
      locale={locale}
      notes={
        providers.google
          ? [t.signInManagers, t.signInFounding]
          : [t.signInFounding]
      }
    >
      <GitHubButton href={githubSignInHref} locale={locale} />
      <GoogleButton
        enabled={providers.google}
        href={googleSignInHref}
        locale={locale}
      />
      {!providers.google && (
        <p className="text-xs text-muted-foreground">{t.googleUnavailable}</p>
      )}
    </AuthCard>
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
    <AuthCard
      data-slot="account-error-card"
      heading={t.errorHeading}
      lead={error}
      locale={locale}
      notes={[t.signInFounding]}
      role="alert"
    >
      <Button className="w-full" onClick={onRetry} type="button">
        <RefreshCwIcon />
        {t.retry}
      </Button>
      <GitHubButton href={githubSignInHref} locale={locale} variant="outline" />
      <GoogleButton
        enabled={!providersVerified || providers.google}
        href={googleSignInHref}
        locale={locale}
      />
    </AuthCard>
  );
}
