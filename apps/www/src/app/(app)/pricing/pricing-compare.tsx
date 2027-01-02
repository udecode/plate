'use client';

import { ArrowRightIcon, CheckIcon, MinusIcon } from 'lucide-react';
import Link from 'next/link';

import {
  PRICING_MATRIX_GROUPS,
  PRICING_TIERS,
  type PricingAttributionSource,
  type PricingMatrixCell,
  type PricingTierId,
} from '@/lib/pricing';
import { cn } from '@/lib/utils';

import { formatPrice, TierSwitcher } from './pricing-controls';
import { COPY } from './pricing-copy';
import { type PricingLocale, TierCta } from './pricing-cta';

function MatrixCell({
  cell,
  locale,
}: {
  cell: PricingMatrixCell;
  locale: PricingLocale;
}) {
  const t = COPY[locale];

  if (cell.tone === 'no') {
    return (
      <span
        className="inline-flex align-middle text-muted-foreground"
        title={t.legend.no}
      >
        <MinusIcon aria-hidden className="size-3.5" strokeWidth={2.25} />
        <span className="sr-only">{t.legend.no}</span>
      </span>
    );
  }

  const label = cell.label?.[locale];

  if (cell.tone === 'yes' && (!label || label === t.legend.yes)) {
    return (
      <span className="inline-flex align-middle" title={t.legend.yes}>
        <CheckIcon aria-hidden className="size-4" strokeWidth={2.25} />
        <span className="sr-only">{t.legend.yes}</span>
      </span>
    );
  }

  return (
    <span className="inline-block text-xs leading-snug text-balance tabular-nums">
      {label}
    </span>
  );
}

export function ComparePlans({
  from,
  locale,
  onInvoiceOpen,
  onTierChange,
  tierId,
}: {
  locale: PricingLocale;
  tierId: PricingTierId;
  onInvoiceOpen: () => void;
  onTierChange: (value: PricingTierId) => void;
  from?: PricingAttributionSource;
}) {
  const t = COPY[locale];
  const cellClass = (id: PricingTierId) =>
    cn(
      'px-2 text-center md:table-cell',
      id === tierId ? 'table-cell' : 'hidden',
      id === tierId && 'bg-muted/50 dark:bg-muted/35'
    );

  return (
    <section aria-labelledby="compare-heading" className="mt-16 md:mt-20">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between sm:gap-6">
        <div>
          <h2
            className="scroll-mt-20 text-2xl font-semibold tracking-tight"
            id="compare-heading"
          >
            {t.compare.heading}
          </h2>
          <p className="mt-1.5 text-sm text-muted-foreground">
            {t.compare.subtitle}
          </p>
        </div>
        <Link
          className="extend-touch-target inline-flex items-center gap-1 self-start rounded-sm text-sm font-medium underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:self-auto pointer-coarse:after:-inset-y-3"
          data-slot="compare-editors-link"
          href="/compare"
        >
          {t.compare.link}
          <ArrowRightIcon aria-hidden className="size-3.5" />
        </Link>
      </div>
      <TierSwitcher
        className="mt-4"
        label={t.switcher}
        value={tierId}
        onChange={onTierChange}
      />
      <div className="mt-4 overflow-hidden rounded-xl border bg-card md:mt-6">
        <table className="w-full table-fixed border-collapse text-left text-sm">
          <thead>
            <tr className="border-b">
              <th
                className="w-[60%] px-4 py-4 align-bottom text-xs font-medium text-muted-foreground md:w-[28%] md:px-5 lg:leading-8"
                scope="col"
              >
                {t.capability}
              </th>
              {PRICING_TIERS.map((tier) => {
                const price = formatPrice(tier, t, locale);

                return (
                  <th
                    key={tier.id}
                    className={cn(
                      cellClass(tier.id),
                      'w-[40%] py-4 md:w-auto',
                      tier.id === tierId &&
                        'md:shadow-[inset_0_2px_0_var(--foreground)]'
                    )}
                    scope="col"
                  >
                    <div className="flex flex-col items-center gap-0.5">
                      <span className="text-sm font-semibold">{tier.name}</span>
                      <span className="text-xs font-normal text-muted-foreground tabular-nums">
                        {price.primary}
                        {price.unit}
                      </span>
                    </div>
                    <TierCta
                      className="mt-3 hidden h-8 w-full max-w-44 px-2 text-xs has-[>svg]:px-2 lg:inline-flex max-xl:[&_svg]:hidden"
                      from={from}
                      locale={locale}
                      size="sm"
                      tierId={tier.id}
                      variant={tier.id === tierId ? 'default' : 'outline'}
                    />
                  </th>
                );
              })}
            </tr>
          </thead>
          {PRICING_MATRIX_GROUPS.map((group) => (
            <tbody
              key={group.id}
              className="md:last-of-type:[&>tr:last-child]:border-b-0"
            >
              <tr className="border-b">
                <th
                  className="px-4 pt-6 pb-2 text-sm font-semibold tracking-tight md:px-5"
                  scope="rowgroup"
                >
                  {group.label[locale]}
                </th>
                {PRICING_TIERS.map((tier) => (
                  <td
                    key={tier.id}
                    aria-hidden
                    className={cellClass(tier.id)}
                  />
                ))}
              </tr>
              {group.rows.map((row) => (
                <tr
                  key={row.id}
                  className="border-b border-border/60 transition-colors last:border-border hover:bg-muted/40"
                >
                  <th
                    className="px-4 py-2.5 text-[13px] leading-snug font-normal md:px-5 md:leading-5"
                    scope="row"
                  >
                    {row.label[locale]}
                  </th>
                  {PRICING_TIERS.map((tier) => (
                    <td
                      key={tier.id}
                      className={cn(
                        cellClass(tier.id),
                        'py-2.5',
                        tier.id === tierId
                          ? 'font-medium'
                          : 'md:text-muted-foreground'
                      )}
                    >
                      {row.id === 'invoice-po' && tier.id === 'business' ? (
                        <button
                          className="extend-touch-target cursor-pointer rounded-sm text-xs font-medium text-foreground underline decoration-muted-foreground/50 underline-offset-4 transition-colors outline-none hover:decoration-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 max-md:min-h-8 md:whitespace-nowrap"
                          data-invoice-po-trigger="compare"
                          type="button"
                          onClick={onInvoiceOpen}
                        >
                          {row.cells.business.label?.[locale]}
                        </button>
                      ) : (
                        <MatrixCell cell={row.cells[tier.id]} locale={locale} />
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          ))}
          <tfoot>
            <tr className="md:hidden">
              <td className="p-4" colSpan={2}>
                <TierCta
                  className="h-10 w-full"
                  from={from}
                  locale={locale}
                  size="sm"
                  tierId={tierId}
                  variant="default"
                />
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
    </section>
  );
}
