'use client';

import {
  ArrowRightIcon,
  ArrowUpRightIcon,
  CheckIcon,
  CircleCheckIcon,
  LoaderCircleIcon,
  RefreshCwIcon,
  XIcon,
} from 'lucide-react';

import { Button } from '@/components/ui/button';
import { PLATE_SALES_EMAIL } from '@/lib/pricing';
import { cn } from '@/lib/utils';

import type { AccountLocale } from './account-catalog';
import { COPY } from './account-page-copy';
import {
  type CheckoutActionStep,
  SETUP_STEPS,
  type SetupProgress,
  type SetupStep,
} from './account-state-resolvers';

export function CheckoutBanner({
  actionStep = null,
  activeStep,
  inviteHref,
  isConfirming = false,
  isPlanActive,
  isPrimaryAction = true,
  isRefreshing = false,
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
  actionStep?: CheckoutActionStep | null;
  activeStep?: SetupStep;
  inviteHref?: string;
  isConfirming?: boolean;
  isPrimaryAction?: boolean;
  isRefreshing?: boolean;
  steps?: readonly SetupStep[];
  onAction?: (step: CheckoutActionStep) => void;
  onDismiss: () => void;
  onRefresh?: () => void;
}) {
  const t = COPY[locale];

  if (!isPlanActive) {
    return (
      <div
        className="flex scroll-mt-20 items-start gap-3 rounded-xl border bg-muted/40 p-4"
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
              className="extend-touch-target max-sm:h-11 max-sm:w-full pointer-coarse:h-11"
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
          className="extend-touch-target sm:self-center"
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

  return (
    <div
      className="flex scroll-mt-20 items-start gap-3 rounded-xl border bg-muted/40 p-4"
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
        {actionStep &&
          onAction &&
          (actionStep === 'invite' && inviteHref ? (
            <Button
              asChild
              className="extend-touch-target max-sm:h-11 max-sm:w-full pointer-coarse:h-11"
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
              className="extend-touch-target max-sm:h-11 max-sm:w-full pointer-coarse:h-11"
              onClick={() => onAction(actionStep)}
              size="sm"
              type="button"
              variant={isPrimaryAction ? 'default' : 'outline'}
            >
              {t.stepActions[actionStep]}
            </Button>
          ))}
      </div>
      <Button
        aria-label={t.dismiss}
        className="extend-touch-target sm:self-center"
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
