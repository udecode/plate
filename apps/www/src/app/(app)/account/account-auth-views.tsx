'use client';

import {
  AlertCircleIcon,
  KeyRoundIcon,
  PackageIcon,
  RefreshCwIcon,
  UsersIcon,
} from 'lucide-react';
import Link from 'next/link';
import type * as React from 'react';

import { Icons } from '@/components/icons';
import { Button } from '@/components/ui/button';
import type { AuthProviders } from '@/lib/account-session';
import { PLATE_SALES_EMAIL } from '@/lib/pricing';
import { cn } from '@/lib/utils';

import type { AccountLocale } from './account-catalog';
import { COPY } from './account-page-copy';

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

const AUTH_BUTTON = 'h-11 w-full md:pointer-fine:h-10';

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
      className="grid overflow-hidden rounded-xl border bg-card md:grid-cols-[minmax(0,22rem)_minmax(0,1fr)] lg:grid-cols-[minmax(0,28rem)_minmax(0,1fr)]"
      {...props}
    >
      <div className="flex flex-col gap-2.5 p-5 md:p-6 lg:p-8">
        <div className="mb-2.5">
          <h2 className="text-lg font-semibold tracking-tight">{heading}</h2>
          <p className="mt-1 text-sm text-balance text-muted-foreground">
            {lead}
          </p>
        </div>
        {children}
        <SignInConsentNotice className="mt-auto pt-1.5" locale={locale} />
      </div>
      <div className="flex flex-col border-t md:border-t-0 md:border-l">
        <SignInCues locale={locale} />
        <div className="space-y-1 border-t bg-muted/30 px-5 py-3.5 text-xs leading-relaxed text-pretty text-muted-foreground md:px-6 lg:px-8">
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
    <ul className="flex flex-1 flex-col divide-y text-sm">
      {SIGN_IN_CUES.map(({ icon: Icon, id }) => {
        const [title, detail] = t.signInCues[id];
        return (
          <li
            key={id}
            className="flex flex-1 items-center gap-4 px-5 py-3.5 md:px-6 lg:px-8"
          >
            <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-muted/30">
              <Icon aria-hidden className="size-4 text-muted-foreground" />
            </span>
            <div className="min-w-0 tabular-nums">
              <div className="font-medium">{title}</div>
              <div className="text-pretty text-muted-foreground">{detail}</div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function GitHubButton({
  href,
  locale,
}: {
  href: string;
  locale: AccountLocale;
}) {
  return (
    <Button asChild className={AUTH_BUTTON}>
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
      <Button asChild className={AUTH_BUTTON} variant="outline">
        <a href={href}>
          <Icons.google />
          {t.continueGoogle}
        </a>
      </Button>
    );
  }

  return (
    <Button
      className={AUTH_BUTTON}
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
  locale,
  onRetry,
}: {
  error: string;
  locale: AccountLocale;
  onRetry: () => void;
}) {
  const t = COPY[locale];

  return (
    <section
      className="rounded-xl border bg-card p-5 md:p-6"
      data-slot="account-error-card"
      role="alert"
    >
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex items-start gap-3">
          <AlertCircleIcon
            aria-hidden
            className="mt-0.5 size-5 shrink-0 text-muted-foreground"
          />
          <div className="min-w-0 space-y-1.5">
            <h2 className="text-base font-semibold tracking-tight">
              {t.errorHeading}
            </h2>
            <p className="text-sm text-pretty text-muted-foreground">
              {t.errorBody}{' '}
              <a
                className="font-medium text-foreground underline underline-offset-4 hover:text-muted-foreground"
                href={`mailto:${PLATE_SALES_EMAIL}`}
              >
                {PLATE_SALES_EMAIL}
              </a>
              {locale === 'cn' ? '。' : '.'}
            </p>
            <p className="pt-0.5 text-xs text-muted-foreground">{error}</p>
          </div>
        </div>
        <Button
          className="shrink-0 max-sm:h-11 max-sm:w-full pointer-coarse:h-11"
          onClick={onRetry}
          type="button"
        >
          <RefreshCwIcon />
          {t.retry}
        </Button>
      </div>
    </section>
  );
}
