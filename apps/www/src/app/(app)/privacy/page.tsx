import { ArrowRightIcon, CheckIcon, ScaleIcon } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';

import { siteConfig } from '@/config/site';

const title = 'Privacy Policy';
const description =
  'How UDECODE SRL handles account and billing data for platejs.org, api.platejs.org and pro.platejs.org. Plate never hosts your editor and never stores your documents.';
const ogImage = `/og?title=${encodeURIComponent(title)}&description=${encodeURIComponent(description)}`;

export const metadata: Metadata = {
  alternates: {
    canonical: `${siteConfig.url}/privacy`,
  },
  description,
  openGraph: {
    description,
    images: [{ url: ogImage }],
    title,
    url: `${siteConfig.url}/privacy`,
  },
  title,
  twitter: {
    card: 'summary_large_image',
    description,
    images: [{ url: ogImage }],
    title,
  },
};

const SUMMARY = [
  'The public platejs.org docs and pricing pages are static HTML.',
  'Plate never hosts your production editor servers.',
  'Plate never stores or reads your customer documents.',
  'AI features are bring-your-own-key and run between your app and your LLM provider.',
];

const SECTIONS = [
  {
    body: (
      <>
        <p>
          The data controller is <strong>UDECODE SRL</strong>, a Belgian private
          limited company, Rue du Villageois 69, 1160 Auderghem, Brussels,
          Belgium. Enterprise and VAT number: <code>BE0775.660.203</code>.
        </p>
        <p>
          This policy covers <code>platejs.org</code>,{' '}
          <code>api.platejs.org</code> and the legacy{' '}
          <code>pro.platejs.org</code> portal.
        </p>
      </>
    ),
    id: 'controller',
    title: 'Data controller and scope',
  },
  {
    body: (
      <>
        <p>
          The public <code>platejs.org</code> docs and pricing pages are static
          HTML. Reading them does not require an account.
        </p>
        <p>
          Commercial blueprints, <code>@plate-pro/*</code> slices,{' '}
          <code>@plate-business/*</code> security modules and{' '}
          <code>plate verify</code> CI run only inside your own infrastructure.
          They make no runtime calls back to Plate.
        </p>
        <p>
          Plate never trains AI models on your documents. AI features are
          bring-your-own-key: requests go directly from your app to the LLM
          provider you choose.
        </p>
      </>
    ),
    id: 'zero-editor-pii',
    title: 'No customer editor data',
  },
  {
    body: (
      <>
        <p>
          We collect personal data only when you sign in at{' '}
          <code>/account</code> or buy a commercial plan through{' '}
          <code>api.platejs.org</code>:
        </p>
        <ul>
          <li>Email address and display name.</li>
          <li>
            OAuth profile identifier, if you sign in with GitHub or Google.
          </li>
          <li>
            GitHub usernames you invite to the <code>plate-plus</code>{' '}
            organization.
          </li>
          <li>
            API key metadata: a SHA-256 hash, the key prefix, and creation and
            last-used timestamps. We never store raw secret keys.
          </li>
          <li>
            Stripe customer and subscription IDs, and billing and VAT details.
            Stripe alone handles payment cards (PCI DSS Level 1).
          </li>
          <li>
            Delivery and access logs: GitHub organization invitations and
            authenticated registry downloads.
          </li>
        </ul>
      </>
    ),
    id: 'data-we-collect',
    title: 'Data we collect (account and billing only)',
  },
  {
    body: (
      <ul>
        <li>Authenticate your account.</li>
        <li>Deliver registry, CLI and GitHub organization entitlements.</li>
        <li>Process Stripe invoices and EU VAT.</li>
        <li>Prevent abuse and fraud.</li>
        <li>Resolve access and support requests.</li>
        <li>Meet Belgian accounting and legal obligations.</li>
      </ul>
    ),
    id: 'how-we-use-data',
    title: 'How we use data',
  },
  {
    body: (
      <ul>
        <li>
          <strong>Stripe:</strong> payments and invoicing.
        </li>
        <li>
          <strong>Cloudflare:</strong> Workers, D1 and CDN for{' '}
          <code>api.platejs.org</code> and static site delivery.
        </li>
        <li>
          <strong>GitHub:</strong> repository delivery through the{' '}
          <code>plate-plus</code> organization.
        </li>
        <li>
          <strong>Transactional email provider:</strong> one-time sign-in codes
          and receipts.
        </li>
      </ul>
    ),
    id: 'subprocessors',
    title: 'Subprocessors',
  },
  {
    body: (
      <>
        <p>
          We keep data only while your account is active, or for as long as
          Belgian tax and accounting law requires. For invoices this is
          typically 7 years.
        </p>
        <p>
          Data may be processed in the EU and the US under appropriate
          safeguards.
        </p>
      </>
    ),
    id: 'retention',
    title: 'Retention and international transfers',
  },
  {
    body: (
      <>
        <p>
          Under the GDPR you can ask to access, correct, erase, restrict or port
          your data, and you can object to its processing. California residents
          have equivalent rights under the CCPA.
        </p>
        <p>We do not sell personal data.</p>
      </>
    ),
    id: 'your-rights',
    title: 'Your rights (GDPR and CCPA)',
  },
  {
    body: (
      <>
        <p>
          We post changes to this policy on this page and update the date at the
          top.
        </p>
        <p>
          For privacy requests, email{' '}
          <a href="mailto:zbeyens@udecode.dev">zbeyens@udecode.dev</a>. For a
          B2B DPA or procurement questions, email{' '}
          <a href="mailto:sales@platejs.org">sales@platejs.org</a>.
        </p>
      </>
    ),
    id: 'contact',
    title: 'Updates and contact',
  },
];

export default function PrivacyPage() {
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
          aria-labelledby="privacy-summary-heading"
          className="mt-8 rounded-xl border bg-muted/30 p-5 md:p-6"
          data-slot="legal-summary"
        >
          <h2
            className="font-mono text-xs font-medium tracking-wider text-muted-foreground uppercase"
            id="privacy-summary-heading"
          >
            At a glance
          </h2>
          <ul className="mt-3 grid grid-cols-1 gap-2.5 text-sm sm:grid-cols-2">
            {SUMMARY.map((item) => (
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
            href="/terms"
          >
            Terms of Service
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
