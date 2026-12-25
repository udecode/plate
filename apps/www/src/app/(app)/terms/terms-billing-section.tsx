import Link from 'next/link';

import { TrustClause, TrustEmail } from '@/components/trust-document-layout';

import { BUSINESS_PRICE } from './terms-plans-section';

export function SupportedStack() {
  return (
    <>
      Our documented supported stack is <code>platejs@54</code>,{' '}
      <code>React &gt;=19.2</code>, <code>Tailwind v4</code>,{' '}
      <code>Node 22+</code>, <code>Next.js 16</code> or{' '}
      <code>TanStack Start</code>,{' '}
      <code>Cloudflare Workers / D1 / Durable Objects</code> or{' '}
      <code>Vercel</code> (with a Cloudflare or Postgres sync server), and{' '}
      <code>Expo SDK 58</code> for Space mobile or{' '}
      <code>@plate-pro/mobile-sync</code>.
    </>
  );
}

export function TermsBilling() {
  return (
    <>
      <TrustClause title="Checkout and payment">
        <p>
          Pro and Business are bought through email checkout, or through
          self-serve card checkout where it is enabled. Stripe processes card
          payments. Business can also be bought by prepaid annual invoice and
          Purchase Order (PO) at{' '}
          <span className="tabular-nums">{BUSINESS_PRICE}</span> under these
          standard click-through Terms. Access is provisioned once payment
          clears.
        </p>
      </TrustClause>
      <TrustClause title="Billing, USD pricing, and taxes">
        <p>
          All listed prices are in USD and exclude applicable VAT, GST, and
          sales taxes (EU reverse charge is supported when you provide a valid
          VAT ID with your order). Customer is responsible for any bank currency
          conversion or foreign transaction fees. Subscriptions renew
          automatically each year until canceled through Manage billing at{' '}
          <Link href="/account">/account</Link>, which opens the Stripe Billing
          Portal for card subscriptions and an email request for all others.
        </p>
      </TrustClause>
      <TrustClause title="Changes to Terms and renewal pricing">
        <p>
          UDECODE SRL may update these Terms, the Commercial License, or renewal
          pricing for future billing periods with at least 30 days&apos; advance
          notice via email or <Link href="/account">/account</Link>. If you do
          not agree to an update or renewal price change, you may cancel
          penalty-free before your next renewal date and retain perpetual rights
          to already installed code. Renewing after the notice period
          constitutes acceptance.
        </p>
      </TrustClause>
      <TrustClause title="Upgrades and downgrades">
        <p>
          Plan upgrades (such as Pro to Business) take effect immediately with
          prorated billing. Plan downgrades take effect at the end of the
          current paid annual period, with no mid-cycle credits or partial
          refunds.
        </p>
      </TrustClause>
      <TrustClause title="Business use and EU/UK withdrawal waiver">
        <p>
          Plate Pro and Business are designed for business and professional use.
          By completing checkout, you confirm that you are purchasing in a
          business or professional capacity. To the extent mandatory consumer
          protection law (including EU Directive 2011/83/EU Article 16(m) or the
          UK Consumer Contracts Regulations) nonetheless applies to an
          individual buyer, you expressly request immediate digital provisioning
          upon payment and acknowledge that you lose your 14-day statutory right
          of withdrawal once provisioning begins.
        </p>
      </TrustClause>
      <TrustClause title="Immediate delivery and non-refundable policy">
        <p>
          Provisioning occurs as soon as payment clears, via api.platejs.org
          entitlement activation, API key issuance, and plate-plus GitHub
          invitations. Checkout records (order emails, invoices, and Stripe
          records, including timestamped Terms acceptance and billing details),
          API delivery logs, and GitHub invitation and membership records
          constitute binding proof of delivery. Pro and Business are annual-only
          licenses (no monthly plan) and are{' '}
          <strong>non-refundable once provisioned</strong>, except under the two
          express guarantees below.
        </p>
      </TrustClause>
      <TrustClause title="Technical non-delivery remedy (7 days)">
        <p>
          If a verified technical fault on our side prevents entitlement
          provisioning or GitHub invitation delivery, email <TrustEmail />{' '}
          within 7 calendar days of purchase with your receipt and GitHub
          username. If no commercial source, skill, release, or repository has
          been downloaded or cloned and we cannot restore access within{' '}
          <strong>3 Belgian business days</strong>, we will issue a full refund.
        </p>
      </TrustClause>
      <TrustClause title="Documented supported-stack guarantee (14 days)">
        <p>
          <SupportedStack /> If a commercial template, module, or skill fails to
          install or run as documented on a documented supported stack, email{' '}
          <TrustEmail /> within <strong>14 calendar days</strong> of purchase
          with reproduction details. If we cannot resolve the defect within{' '}
          <strong>5 Belgian business days</strong> (even if day 14 has passed),
          we will issue a full refund and terminate the paid license (your MIT{' '}
          <code>platejs</code> and <code>@plate/*</code> code stays unaffected).
          Ports to undocumented custom stacks remain permitted within your
          Organization but are not covered for refunds.
        </p>
      </TrustClause>
      <TrustClause title="30-day notice-and-cure, disputes, and revocation">
        <p>
          For any curable material breach of these Terms or the Commercial
          License, UDECODE SRL will send written notice specifying the breach
          and allow <strong>30 calendar days</strong> to cure it before
          terminating paid rights; curing within 30 days preserves your license
          and perpetual fallback rights.
        </p>
        <p>
          Non-renewal, non-payment for a new term, or a good-faith billing
          dispute raised at <TrustEmail /> pauses future updates, new downloads,
          plate-plus GitHub access, and <code>plate verify</code> CI while
          resolved, and never revokes perpetual fallback rights to versions
          already released during a fully paid period.
        </p>
        <p>
          Retroactive termination (<em>ab initio</em>) and mandatory deletion of
          all commercial source copies apply only to uncured willful
          unauthorized redistribution or resale, fraud, or a period for which
          you received a full refund or an uncured unjustified chargeback.
        </p>
      </TrustClause>
    </>
  );
}
