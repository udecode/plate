import { ArrowRightIcon, ArrowUpRightIcon } from 'lucide-react';
import Link from 'next/link';

import { HAIRLINE_GRID } from '@/components/trust-document-layout';
import { PLATE_SALES_EMAIL } from '@/lib/pricing';
import { cn } from '@/lib/utils';
import { toLinkHref } from '@/lib/withLocale';

import {
  BUSINESS_PRICE,
  CHECKOUT_COPY,
  INVOICE_DELIVERY_COPY,
  INVOICE_HREF,
  VAT_NUMBER,
} from './security-facts';
import { QUIET_LINK, TEXT_LINK } from './security-primitives';

const VENDOR_RECORD = [
  { label: 'Legal entity', value: 'UDECODE SRL' },
  {
    label: 'Registered office',
    value: 'Rue du Villageois 69, 1160 Auderghem, Brussels, Belgium',
  },
  { label: 'Register', value: 'RPM Bruxelles / RPR Brussel' },
  { label: 'Enterprise & VAT', value: VAT_NUMBER },
  { label: 'Invoices', value: INVOICE_DELIVERY_COPY },
] as const;

export function VendorRecord() {
  return (
    <>
      <dl className="divide-y overflow-hidden rounded-xl border bg-card text-[13px] leading-5 print:break-inside-avoid">
        {VENDOR_RECORD.map((row) => (
          <div
            key={row.label}
            className="grid gap-x-6 gap-y-0.5 px-4 py-3 sm:grid-cols-[10rem_minmax(0,1fr)] md:px-5"
          >
            <dt className="text-muted-foreground">{row.label}</dt>
            <dd className="font-medium text-pretty text-foreground tabular-nums">
              {row.value}
            </dd>
          </div>
        ))}
      </dl>

      <div className={cn(HAIRLINE_GRID, 'sm:grid-cols-2')}>
        <div className="flex flex-col bg-card p-4 md:p-5">
          <h3 className="flex items-baseline justify-between gap-3 font-semibold text-foreground">
            Business
            <span className="tabular-nums">{BUSINESS_PRICE}</span>
          </h3>
          <p className="mt-0.5 text-xs text-muted-foreground">
            1 org, unlimited devs &amp; own apps, excl. VAT
          </p>
          <p className="mt-2.5 text-[13px] leading-5 text-pretty text-muted-foreground tabular-nums">
            {CHECKOUT_COPY}
          </p>
          <div className="mt-auto flex flex-wrap items-center gap-x-4 gap-y-1 pt-3 print:hidden">
            <Link className={QUIET_LINK} href={toLinkHref(INVOICE_HREF)}>
              Request a prepaid invoice
              <ArrowRightIcon aria-hidden className="size-3" />
            </Link>
            <Link className={QUIET_LINK} href="/pricing">
              Compare plans
              <ArrowRightIcon aria-hidden className="size-3" />
            </Link>
          </div>
        </div>
        <div className="flex flex-col bg-card p-4 md:p-5">
          <h3 className="flex items-baseline justify-between gap-3 font-semibold text-foreground">
            Enterprise / OEM
            <span>Custom</span>
          </h3>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Async written quote · optional 15-min diligence call
          </p>
          <p className="mt-2.5 text-[13px] leading-5 text-pretty text-muted-foreground">
            Net-30 or wire terms, MSA and DPA redlines, security questionnaires,
            air-gapped CI delivery, OEM redistribution, and multi-entity
            licensing.
          </p>
          <div className="mt-auto flex flex-wrap items-center pt-3">
            <a className={QUIET_LINK} href={`mailto:${PLATE_SALES_EMAIL}`}>
              {PLATE_SALES_EMAIL}
              <ArrowUpRightIcon aria-hidden className="size-3" />
            </a>
          </div>
        </div>
      </div>

      <p>
        <strong className="font-semibold text-foreground">
          Found a vulnerability?
        </strong>{' '}
        Report it privately to{' '}
        <a className={TEXT_LINK} href={`mailto:${PLATE_SALES_EMAIL}`}>
          {PLATE_SALES_EMAIL}
        </a>{' '}
        or through{' '}
        <a
          className={TEXT_LINK}
          href="/.well-known/security.txt"
          rel="noreferrer"
          target="_blank"
        >
          /.well-known/security.txt
        </a>
        .
      </p>
    </>
  );
}
