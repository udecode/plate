'use client';

import {
  ArrowRightIcon,
  CheckIcon,
  type LucideIcon,
  XIcon,
} from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';
import {
  getCheckoutDisclosure,
  parsePricingAttributionSource,
  PRICING_TIERS,
  type PricingAttributionSource,
  type PricingTier,
  type PricingTierId,
  resolveSelectedPricingTier,
} from '@/lib/pricing';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';

import { COPY, type PricingCopy } from './pricing-copy';
import type { PricingLocale } from './pricing-cta';

type CheckoutStatus = 'canceled' | 'success';

export function formatPrice(
  tier: PricingTier,
  t: PricingCopy,
  locale: PricingLocale
) {
  if (tier.annualPriceUsd === null) {
    return { note: t.enterpriseNote, primary: t.custom, unit: '' };
  }
  if (tier.annualPriceUsd === 0) {
    return { note: t.freeNote, primary: '$0', unit: '' };
  }

  const monthlyNote = t.monthly(Math.round(tier.annualPriceUsd / 12));

  return {
    note:
      tier.checkoutMode === 'contact'
        ? `${monthlyNote} · ${getCheckoutDisclosure('contact', locale, 'short')}`
        : monthlyNote,
    primary: `$${tier.annualPriceUsd.toLocaleString('en-US')}`,
    unit: t.yearUnit,
  };
}

export function PricingAttributionSync({
  onChange,
  onTierChange,
}: {
  onChange: (from: PricingAttributionSource | undefined) => void;
  onTierChange?: (tier: PricingTierId) => void;
}) {
  const searchParams = useSearchParams();
  const from = parsePricingAttributionSource(searchParams?.get('from'));
  const rawTier = searchParams?.get('tier');

  React.useEffect(() => {
    onChange(from);
  }, [from, onChange]);

  React.useEffect(() => {
    if (!onTierChange) return undefined;

    const syncTier = () => {
      onTierChange(
        resolveSelectedPricingTier({
          hash: window.location.hash,
          tierParam: rawTier,
        })
      );
    };

    syncTier();
    window.addEventListener('hashchange', syncTier);

    return () => {
      window.removeEventListener('hashchange', syncTier);
    };
  }, [rawTier, onTierChange]);

  return null;
}

export function CheckoutBanner({ locale }: { locale: PricingLocale }) {
  const raw = useSearchParams()?.get('checkout');
  const status: CheckoutStatus | null =
    raw === 'success' || raw === 'canceled' ? raw : null;
  const [dismissed, setDismissed] = React.useState<CheckoutStatus | null>(null);

  if (!status || dismissed === status) return null;

  const t = COPY[locale].checkout;
  const [title, body] = t[status];

  return (
    <div
      className="mx-auto mb-6 flex max-w-3xl items-start justify-between gap-4 rounded-xl border bg-muted/40 px-4 py-3 text-sm"
      data-checkout-banner={status}
      role="status"
    >
      <div className="flex gap-2.5">
        <span
          aria-hidden
          className={cn(
            'mt-1.5 size-2 shrink-0 rounded-full',
            status === 'success' ? 'bg-emerald-600' : 'bg-muted-foreground/60'
          )}
        />
        <div>
          <p className="font-medium">{title}</p>
          <p className="mt-0.5 text-muted-foreground">{body}</p>
          {status === 'success' && (
            <Link
              className="mt-2 inline-flex items-center gap-1 font-medium underline underline-offset-4"
              href={hrefWithLocale('/account', locale)}
            >
              {t.action}
              <ArrowRightIcon aria-hidden className="size-3.5" />
            </Link>
          )}
        </div>
      </div>
      <Button
        aria-label={t.dismiss}
        className="size-7 shrink-0"
        size="icon"
        type="button"
        variant="ghost"
        onClick={() => setDismissed(status)}
      >
        <XIcon className="size-3.5" />
      </Button>
    </div>
  );
}

export function TierSwitcher({
  className,
  label,
  onChange,
  value,
}: {
  label: string;
  value: PricingTierId;
  onChange: (value: PricingTierId) => void;
  className?: string;
}) {
  return (
    <div
      aria-label={label}
      className={cn(
        'grid grid-cols-4 rounded-lg border bg-muted/50 p-0.5 md:hidden',
        className
      )}
      data-slot="tier-switcher"
      role="group"
    >
      {PRICING_TIERS.map((tier) => (
        <button
          key={tier.id}
          aria-pressed={value === tier.id}
          className={cn(
            'h-10 cursor-pointer rounded-md text-xs font-medium transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
            value === tier.id
              ? 'bg-background text-foreground shadow-xs dark:bg-input/60'
              : 'text-muted-foreground hover:text-foreground'
          )}
          type="button"
          onClick={() => onChange(tier.id)}
        >
          {tier.name}
        </button>
      ))}
    </div>
  );
}

export function CopyPromptButton({
  copiedLabel,
  icon: Icon,
  label,
  text,
  ...props
}: {
  copiedLabel: string;
  icon: LucideIcon;
  label: string;
  text: string;
} & Omit<React.ComponentProps<typeof Button>, 'children' | 'onClick'>) {
  const { copyToClipboard, isCopied } = useCopyToClipboard();

  return (
    <Button
      className="inline-grid h-7 px-2.5 text-xs shadow-none"
      size="sm"
      type="button"
      variant="outline"
      onClick={() => copyToClipboard(text)}
      {...props}
    >
      {[
        { active: !isCopied, content: label, id: 'idle', StateIcon: Icon },
        {
          active: isCopied,
          content: copiedLabel,
          id: 'copied',
          StateIcon: CheckIcon,
        },
      ].map(({ active, content, id, StateIcon }) => (
        <span
          key={id}
          aria-hidden={!active || undefined}
          className={cn(
            'col-start-1 row-start-1 inline-flex items-center justify-center gap-1.5',
            !active && 'invisible'
          )}
        >
          <StateIcon aria-hidden className="size-3.5" />
          {content}
        </span>
      ))}
    </Button>
  );
}
