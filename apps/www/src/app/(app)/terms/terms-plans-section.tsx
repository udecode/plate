import Link from 'next/link';
import type * as React from 'react';

import {
  BUSINESS_CANARY_COUNT,
  BUSINESS_MODULE_COUNT,
  BUSINESS_SKILLS,
  BUSINESS_VERIFY_SUITE_COUNT,
  PRO_SKILL_COUNT,
  PRO_SLICE_COUNT,
  PRO_SLICES,
} from '@/app/(app)/account/account-catalog';
import { TrustClause } from '@/components/trust-document-layout';
import {
  FOUNDING_PLUS_SUMMARY,
  getDocsTier,
  PLATE_V54_RELEASE_NOTICE,
} from '@/lib/pricing';

export const BUSINESS_PRICE = getDocsTier('business').price;

const PLAYWRIGHT_SUITE_COUNT = PRO_SLICES.find(
  (slice) => slice.name === 'playwright-suite'
)?.files.filter((file) => file.endsWith('-proof-suite.ts')).length;

const PLANS: ReadonlyArray<{
  body: React.ReactNode;
  name: string;
  price: string;
}> = [
  {
    body: (
      <>
        Open-source <code>platejs</code> package, codecs, sync primitives, and
        copied <code>@plate/*</code> UI kits under the MIT License.
      </>
    ),
    name: 'Free',
    price: '$0 (MIT)',
  },
  {
    body: (
      <>
        1 Organization access to flagship full-stack templates (Plate Space web
        app with desktop and mobile preview companions, Paper, and Plate Agent),{' '}
        {PRO_SLICE_COUNT} copy-owned <code>@plate-pro/*</code> modules,{' '}
        {PRO_SKILL_COUNT} deployment and upgrade coding-agent skills, and{' '}
        {PLAYWRIGHT_SUITE_COUNT} Playwright proof suites.
      </>
    ),
    name: 'Pro',
    price: getDocsTier('pro').price,
  },
  {
    body: (
      <>
        Everything in Pro, plus {BUSINESS_MODULE_COUNT} copy-owned{' '}
        <code>@plate-business/*</code> server security and compliance PDF packs,
        the <code>{BUSINESS_SKILLS[0].name}</code> skill, and{' '}
        <code>plate verify</code> CI with {BUSINESS_CANARY_COUNT} available
        security checks across {BUSINESS_VERIFY_SUITE_COUNT} suites. Prepaid
        annual invoice and Purchase Order (PO) billing is included at the same
        price.
      </>
    ),
    name: 'Business',
    price: BUSINESS_PRICE,
  },
  {
    body: (
      <>
        Everything in Business under a custom annual or OEM agreement, plus
        multi-entity scope, OEM or client source redistribution rights, custom
        MSA and DPA, and Net-30 invoice or wire billing. Async written quote by
        default, with an optional 15-min diligence call.
      </>
    ),
    name: 'Enterprise / OEM',
    price: 'Custom',
  },
  {
    body: (
      <>
        Legacy Plate Plus lifetime buyers retain Founding Plus Pro access
        (Personal: 1 developer seat plus a $
        {FOUNDING_PLUS_SUMMARY.personalProUpgradeCreditUsd} Year-1 credit toward
        upgrading to a Pro Organization, with Year 2+ renewing at the
        then-current standard Pro rate; Teams: 1 Organization with unlimited
        internal developers), legacy client-project rights for Plate Plus
        templates and components, and a{' '}
        {FOUNDING_PLUS_SUMMARY.businessLoyaltyDiscountPercent}% loyalty discount
        on Plate Business.
      </>
    ),
    name: 'Founding Plus',
    price: 'Lifetime',
  },
];

export function TermsPlans() {
  return (
    <>
      <dl className="divide-y overflow-hidden rounded-xl border bg-card">
        {PLANS.map((plan) => (
          <div
            key={plan.name}
            className="grid gap-x-6 gap-y-1 px-4 py-3.5 md:grid-cols-[10rem_minmax(0,1fr)] print:break-inside-avoid print:grid-cols-[10rem_minmax(0,1fr)]"
          >
            <dt className="flex items-baseline justify-between gap-3 md:block">
              <span className="font-semibold text-foreground">{plan.name}</span>
              <span className="text-[13px] text-muted-foreground tabular-nums md:block">
                {plan.price}
              </span>
            </dt>
            <dd className="text-[13px] leading-5.5 text-pretty">{plan.body}</dd>
          </div>
        ))}
      </dl>
      <p className="text-[13px] leading-5 text-muted-foreground">
        Pro and Business are annual-only, with no monthly plan. Prices are in
        USD and exclude VAT.
      </p>
      <TrustClause title="Plate v54 release">
        <p>{PLATE_V54_RELEASE_NOTICE.en}</p>
      </TrustClause>
      <TrustClause title="Catalog evolution and business-model changes">
        <p>
          Plate commercial catalogs evolve continuously. Unless expressly
          committed in a signed Enterprise contract, UDECODE SRL provides no
          guaranteed roadmap, release schedule, support SLA, or obligation to
          ship any future template, module, or feature. We may add, modify,
          re-tier, move, deprecate, or open-source (including under MIT) any
          template, module, skill, or CLI feature at any time. No catalog
          change, deprecation, or open-sourcing entitles any customer to a
          refund, credit, or price adjustment.
        </p>
      </TrustClause>
      <TrustClause title="Founding Plus lifetime scope and legacy portal">
        <p>
          For Founding Plus plans, &quot;lifetime&quot; means the commercial
          lifetime of the Plate Pro product line, not perpetual operation of
          legacy infrastructure. UDECODE SRL may retire the legacy
          pro.platejs.org portal with at least 90 days&apos; advance notice via
          email or <Link href="/account">/account</Link>, provided Founding Plus
          holders retain access to current Plate Pro deliverables at{' '}
          <Link href="/account">/account</Link>.
        </p>
      </TrustClause>
    </>
  );
}
