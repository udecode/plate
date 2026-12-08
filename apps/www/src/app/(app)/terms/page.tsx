import { ArrowRightIcon, CheckIcon, ScaleIcon } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';

import { siteConfig } from '@/config/site';
import { createOgImageUrl } from '@/lib/og-signature';

const title = 'Terms of Service';
const description =
  'Terms for Plate Pro, Plate Business, Enterprise / OEM and Founding Plus from UDECODE SRL. Flat per-org pricing, keep installed code forever, governed by Belgian law.';
const ogImage = createOgImageUrl(title, description);

export const metadata: Metadata = {
  alternates: {
    canonical: `${siteConfig.url}/terms`,
  },
  description,
  openGraph: {
    description,
    images: [{ url: ogImage }],
    title,
    url: `${siteConfig.url}/terms`,
  },
  title,
  twitter: {
    card: 'summary_large_image',
    description,
    images: [{ url: ogImage }],
    title,
  },
};

const KEY_TERMS = [
  'Flat price per organization, unlimited developers.',
  'Keep installed code forever if you cancel.',
  'Zero Plate hosting and zero customer PII.',
  'Governed by Belgian law.',
];

const SECTIONS = [
  {
    body: (
      <>
        <p>
          These terms are an agreement between you, or the legal entity you
          represent, and <strong>UDECODE SRL</strong>, Rue du Villageois 69,
          1160 Auderghem, Brussels, Belgium, VAT <code>BE0775.660.203</code>.
        </p>
        <p>
          They cover <code>platejs.org</code>, <code>api.platejs.org</code>, the
          legacy <code>pro.platejs.org</code> portal, Plate Pro, Plate Business,
          Enterprise / OEM and Founding Plus.
        </p>
      </>
    ),
    id: 'agreement',
    title: 'Agreement and legal entity',
  },
  {
    body: (
      <ul>
        <li>
          <strong>Free (MIT):</strong> the open-source <code>platejs</code> and{' '}
          <code>plitejs</code> packages, codecs, sync primitives and{' '}
          <code>@plate/*</code> copied UI kits, under the MIT License.
        </li>
        <li>
          <strong>
            Pro ($1,490/yr annual, $124/mo equiv, Beta rate, 1 org):
          </strong>{' '}
          Plate Space, Paper, Space Mobile, Plate Agent, 41 copy-owned{' '}
          <code>@plate-pro/*</code> slices and 4 Pro skills (
          <code>plate-deploy-cloudflare</code>, <code>plate-deploy-expo</code>,{' '}
          <code>plate-deploy-vercel</code>, <code>plate-upgrade</code>). Annual
          only (no monthly plan).
        </li>
        <li>
          <strong>
            Business ($4,990/yr annual, $416/mo equiv, Beta rate, 1 org):
          </strong>{' '}
          everything in Pro, plus <code>@plate-business/security-kernel</code>,{' '}
          <code>@plate-business/compliance-pdf</code>,{' '}
          <code>@plate-business/security-proof</code> (63 must-fail security
          canaries), the <code>plate-security-hardening</code> skill and{' '}
          <code>plate verify</code> CI. Annual only (no monthly plan).
        </li>
        <li>
          <strong>
            Enterprise / OEM (Custom, async quote, no sales calls):
          </strong>{' '}
          a custom annual or OEM contract with multi-entity scope, OEM and
          client source redistribution rights, a custom DPA and compliance
          attestation.
        </li>
        <li>
          <strong>Founding Plus:</strong> buyers of the legacy €299 Personal
          lifetime Plate Plus plan keep lifetime Pro access for 1 developer seat
          (with a $299 Year-1 credit toward upgrading to a Pro org); buyers of
          the legacy €799 Teams plan keep lifetime Pro access with unlimited
          organization developer seats. Both preserve legacy client-project
          rights for Plate Plus templates and components, continued access to{' '}
          <code>pro.platejs.org</code> for Plate v53, and a 20% loyalty discount
          on Plate Business.
        </li>
      </ul>
    ),
    id: 'plans',
    title: 'Plans and deliverables',
  },
  {
    body: (
      <>
        <p>
          The <Link href="/docs/license">Commercial License</Link> holds the
          full license terms. A flat annual per-org license covers 1
          organization with unlimited employees and contractors for unlimited
          internal tools and your organization&apos;s own SaaS applications.
          Agencies shipping commercial source into client codebases and AI app
          builders redistributing source need Enterprise / OEM.
        </p>
        <p>
          If you cancel, you keep perpetual rights to every template, slice and
          security module already installed in your repository. Cancellation
          stops only future updates, new downloads, <code>plate-plus</code>{' '}
          GitHub organization access and <code>plate verify</code> CI runs.
        </p>
        <p>You may not:</p>
        <ul>
          <li>
            Redistribute commercial source as a competing template, UI library
            or builder kit.
          </li>
          <li>
            Share API keys or <code>plate-plus</code> access outside your
            organization.
          </li>
          <li>Resell OEM source without an Enterprise / OEM agreement.</li>
        </ul>
      </>
    ),
    id: 'license',
    title: 'License and the right to keep installed code',
  },
  {
    body: (
      <>
        <p>
          Stripe processes all payments and supports EU VAT IDs and reverse
          charge. Subscriptions renew automatically until you cancel them in the
          billing portal at <Link href="/account">/account</Link>.
        </p>
        <p>
          Delivery is immediate, through <code>api.platejs.org</code> API keys
          and <code>plate-plus</code> GitHub organization invitations. Stripe
          receipts, API logs and GitHub invitation logs are proof of delivery.
        </p>
        <p>
          Pro and Business are annual-only licenses (no monthly plan). Digital
          source licenses are non-refundable once accessed. We refund
          non-delivery and unresolved access issues: email{' '}
          <a href="mailto:zbeyens@udecode.dev">zbeyens@udecode.dev</a> within 7
          days of purchase and we resolve access within 24 hours or give you a
          full refund.
        </p>
        <p>
          Before you open a payment dispute, you must email{' '}
          <a href="mailto:zbeyens@udecode.dev">zbeyens@udecode.dev</a> with your
          receipt.
        </p>
      </>
    ),
    id: 'billing',
    title: 'Delivery, billing, cancellation and refunds',
  },
  {
    body: (
      <>
        <p>UDECODE SRL keeps the copyright in Plate commercial source.</p>
        <p>
          You keep full ownership of your End Products and of the content your
          end users create.
        </p>
        <p>
          We may use feedback you send to improve Plate, with no obligation to
          you.
        </p>
      </>
    ),
    id: 'ownership',
    title: 'Intellectual property and customer ownership',
  },
  {
    body: (
      <>
        <p>
          Plate is provided "AS IS", without warranties of any kind. We are not
          liable for indirect, incidental or consequential damages.
        </p>
        <p>
          To the maximum extent Belgian law permits, our direct liability is
          capped at the greater of USD $100 or the fees you paid to UDECODE SRL
          in the 12 months before the claim.
        </p>
      </>
    ),
    id: 'liability',
    title: 'Warranty disclaimer and limitation of liability',
  },
  {
    body: (
      <>
        <p>
          You indemnify UDECODE SRL against claims arising from your End
          Products or your breach of the license.
        </p>
        <p>
          If you materially breach these terms, we may terminate your agreement
          and revoke ongoing registry and organization access. Perpetual rights
          to compliant, previously installed code survive an ordinary
          subscription cancellation.
        </p>
      </>
    ),
    id: 'termination',
    title: 'Indemnification and termination',
  },
  {
    body: (
      <>
        <p>These terms are governed by the laws of Belgium.</p>
        <p>
          Before formal proceedings, both parties try to resolve a dispute
          informally for 60 days through{' '}
          <a href="mailto:zbeyens@udecode.dev">zbeyens@udecode.dev</a>. The
          courts of Brussels, Belgium have exclusive jurisdiction.
        </p>
      </>
    ),
    id: 'governing-law',
    title: 'Governing law and disputes',
  },
  {
    body: (
      <p>
        For legal, support, privacy, Enterprise / OEM, or invoicing requests,
        email <a href="mailto:zbeyens@udecode.dev">zbeyens@udecode.dev</a>.
      </p>
    ),
    id: 'contact',
    title: 'Contact',
  },
];

export default function TermsPage() {
  return (
    <div className="container-wrapper flex-1">
      <div className="container mx-auto max-w-3xl px-4 py-12 md:px-6 md:py-16">
        <header>
          <div className="inline-flex items-center gap-1.5 rounded-md border bg-muted/40 px-2 py-0.5 font-mono text-xs font-medium text-muted-foreground uppercase">
            <ScaleIcon className="size-3.5 text-foreground" />
            <span>Legal</span>
          </div>
          <h1 className="mt-4 text-3xl font-semibold tracking-tight sm:text-4xl">
            {title}
          </h1>
          <p className="mt-3 text-sm text-muted-foreground">
            Last updated: December 2, 2026
          </p>
        </header>

        <section
          aria-labelledby="terms-summary-heading"
          className="mt-8 rounded-xl border bg-muted/30 p-5 md:p-6"
          data-slot="legal-summary"
        >
          <h2
            className="font-mono text-xs font-medium tracking-wider text-muted-foreground uppercase"
            id="terms-summary-heading"
          >
            Key terms
          </h2>
          <ul className="mt-3 grid grid-cols-1 gap-2.5 text-sm sm:grid-cols-2">
            {KEY_TERMS.map((item) => (
              <li key={item} className="flex items-start gap-2">
                <CheckIcon className="mt-0.5 size-4 shrink-0 text-foreground" />
                <span className="text-foreground/90">{item}</span>
              </li>
            ))}
          </ul>
        </section>

        <div className="mt-10 divide-y border-y">
          {SECTIONS.map((section, index) => (
            <section
              key={section.id}
              aria-labelledby={`${section.id}-heading`}
              className="scroll-mt-24 py-8"
              data-slot="legal-section"
              id={section.id}
            >
              <h2
                className="flex items-baseline gap-3 text-lg font-semibold tracking-tight"
                id={`${section.id}-heading`}
              >
                <span className="font-mono text-xs font-medium text-muted-foreground tabular-nums">
                  {String(index + 1).padStart(2, '0')}
                </span>
                <span>{section.title}</span>
              </h2>
              <div className="mt-3 space-y-3 text-sm leading-relaxed text-muted-foreground [&_a]:font-medium [&_a]:text-foreground [&_a]:underline [&_a]:underline-offset-4 [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-xs [&_code]:text-foreground [&_li]:pl-1 [&_strong]:font-medium [&_strong]:text-foreground [&_ul]:list-disc [&_ul]:space-y-1.5 [&_ul]:pl-5">
                {section.body}
              </div>
            </section>
          ))}
        </div>

        <nav
          aria-label="Related legal pages"
          className="mt-10 flex flex-wrap items-center gap-x-5 gap-y-2 rounded-xl border bg-muted/30 px-5 py-4 text-sm"
          data-slot="legal-cross-links"
        >
          <Link
            className="inline-flex items-center gap-1 font-medium text-foreground underline-offset-4 hover:underline"
            href="/privacy"
          >
            Privacy Policy
            <ArrowRightIcon className="size-3.5" />
          </Link>
          <Link
            className="inline-flex items-center gap-1 font-medium text-foreground underline-offset-4 hover:underline"
            href="/docs/license"
          >
            Commercial License
            <ArrowRightIcon className="size-3.5" />
          </Link>
          <Link
            className="inline-flex items-center gap-1 font-medium text-foreground underline-offset-4 hover:underline"
            href="/pricing"
          >
            Pricing
            <ArrowRightIcon className="size-3.5" />
          </Link>
        </nav>
      </div>
    </div>
  );
}
