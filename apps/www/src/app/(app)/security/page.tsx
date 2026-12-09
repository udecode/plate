import { ArrowRightIcon, CheckIcon, ShieldCheckIcon } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';

import { siteConfig } from '@/config/site';
import { createOgImageUrl } from '@/lib/og-signature';

const title = 'Security';
const description =
  'Plate security architecture, zero-hosting deployment boundary, subprocessors, offline CI verification, and vulnerability disclosure for platejs.org and api.platejs.org.';
const ogImage = createOgImageUrl(title, description);

export const metadata: Metadata = {
  alternates: {
    canonical: `${siteConfig.url}/security`,
  },
  description,
  openGraph: {
    description,
    images: [{ url: ogImage }],
    title,
    url: `${siteConfig.url}/security`,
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
  'Plate never hosts your production editor servers or collaboration backends.',
  'Plate never stores, reads, or trains AI models on your customer documents.',
  'Paid Pro slices, Business security modules, and plate verify CI run inside your infrastructure.',
  'API keys are stored as SHA-256 hashes only; Stripe handles all payment card data.',
];

const SECTIONS = [
  {
    body: (
      <>
        <p>
          Plate is a zero-hosting, copy-owned editor framework operated by{' '}
          <strong>UDECODE SRL</strong> (Rue du Villageois 69, 1160 Auderghem,
          Brussels, Belgium; RPM Bruxelles / RPR Brussel; VAT{' '}
          <code>BE0775.660.203</code>).
        </p>
        <p>
          The open-source <code>platejs</code> package, copied UI components,{' '}
          <code>@plate-pro/*</code> templates and modules, and{' '}
          <code>@plate-business/*</code> server security modules execute inside
          your own application and cloud account. None of them phone home or
          send end-user document content to Plate.
        </p>
        <p>
          AI features in self-hosted apps are bring-your-own-key. Prompts and
          document excerpts move directly between your infrastructure and the
          model provider you configure. <code>@plate-business/*</code> modules
          and <code>plate verify</code> CI are self-hosted engineering tools and
          do not constitute legal advice, a HIPAA BAA, or regulatory
          certification.
        </p>
      </>
    ),
    id: 'zero-hosting-boundary',
    title: 'Zero-hosting deployment boundary',
  },
  {
    body: (
      <>
        <p>
          Public documentation and pricing pages on <code>platejs.org</code> run
          on Vercel with cookieless Cloudflare Web Analytics and no customer
          database queries.
        </p>
        <p>
          Authenticated account management, Stripe checkout, organization API
          keys, private registry downloads, and GitHub organization seat
          invitations run exclusively on <code>api.platejs.org</code>{' '}
          (Cloudflare Workers + D1 + R2).
        </p>
        <ul>
          <li>
            <strong>Organization API keys:</strong> minted as{' '}
            <code>pk_plate_*</code> tokens and persisted only as SHA-256 hashes
            with key prefixes and timestamps. Raw secrets are shown once at
            creation and cannot be recovered.
          </li>
          <li>
            <strong>Session and CSRF protection:</strong> authenticated
            endpoints enforce strict origin checks,{' '}
            <code>Sec-Fetch-Site: cross-site</code> guards on redirects, and{' '}
            <code>Cache-Control: private, no-store</code> headers.
          </li>
          <li>
            <strong>Offline CI verification:</strong> <code>plate verify</code>{' '}
            release bundles are signed offline with Ed25519 keys, and
            short-lived Ed25519 license JWTs let air-gapped or VPC CI runners
            verify builds without sending source code or documents to Plate.
          </li>
        </ul>
      </>
    ),
    id: 'api-and-delivery',
    title: 'API authentication and artifact delivery',
  },
  {
    body: (
      <>
        <p>
          Because Plate does not host your production documents, subprocessors
          touch only buyer account, billing, artifact-delivery, and public
          evaluation demo traffic:
        </p>
        <ul>
          <li>
            <strong>Stripe:</strong> subscription billing, EU VAT calculation,
            PDF invoices, and PCI DSS Level 1 card processing.
          </li>
          <li>
            <strong>Cloudflare:</strong> Workers, D1, R2, Durable Objects, CDN,
            and cookieless Web Analytics for <code>api.platejs.org</code> and
            hosted demos (<code>space.platejs.org</code>,{' '}
            <code>paper.platejs.org</code>, <code>agent.platejs.org</code>).
          </li>
          <li>
            <strong>Vercel:</strong> hosting for <code>platejs.org</code> and AI
            Gateway routing for hosted interactive demos.
          </li>
          <li>
            <strong>GitHub:</strong> OAuth sign-in and private{' '}
            <code>plate-plus</code> organization repository delivery.
          </li>
          <li>
            <strong>Google:</strong> optional OAuth sign-in on{' '}
            <code>api.platejs.org</code> and Gemini inference for hosted
            interactive demos.
          </li>
          <li>
            <strong>Upstash:</strong> rate limiting for hosted interactive
            demos.
          </li>
        </ul>
      </>
    ),
    id: 'subprocessors',
    title: 'Subprocessors',
  },
  {
    body: (
      <>
        <p>
          If you discover a security vulnerability in <code>platejs</code>,{' '}
          <code>plitejs</code>, <code>platejs.org</code>, or{' '}
          <code>api.platejs.org</code>, report it privately to{' '}
          <a href="mailto:security@platejs.org">security@platejs.org</a>.
        </p>
        <p>
          Machine-readable contact details are published at{' '}
          <a href="https://platejs.org/.well-known/security.txt">
            /.well-known/security.txt
          </a>
          . Please include reproduction steps and avoid accessing other accounts
          or disrupting production traffic while testing.
        </p>
      </>
    ),
    id: 'disclosure',
    title: 'Vulnerability disclosure',
  },
  {
    body: (
      <>
        <p>
          Self-serve Pro and Business buyers receive automated Stripe PDF
          invoices with VAT ID support through the Stripe Billing Portal in{' '}
          <Link href="/account">/account</Link>.
        </p>
        <p>
          Enterprise teams that need a custom Data Processing Agreement (DPA),
          vendor security questionnaire review, or OEM redistribution terms can
          email <a href="mailto:zbeyens@udecode.dev">zbeyens@udecode.dev</a>.
        </p>
      </>
    ),
    id: 'procurement',
    title: 'Procurement and enterprise review',
  },
];

export default function SecurityPage() {
  return (
    <div className="container-wrapper flex-1">
      <div className="container mx-auto max-w-3xl px-4 py-12 md:px-6 md:py-16">
        <header>
          <div className="inline-flex items-center gap-1.5 rounded-md border bg-muted/40 px-2 py-0.5 font-mono text-xs font-medium text-muted-foreground uppercase">
            <ShieldCheckIcon className="size-3.5 text-foreground" />
            <span>Trust &amp; Security</span>
          </div>
          <h1 className="mt-4 text-3xl font-semibold tracking-tight sm:text-4xl">
            {title}
          </h1>
          <p className="mt-3 text-sm text-muted-foreground">
            Last updated: December 9, 2026
          </p>
        </header>

        <section
          aria-labelledby="security-summary-heading"
          className="mt-8 rounded-xl border bg-muted/30 p-5 md:p-6"
          data-slot="legal-summary"
        >
          <h2
            className="font-mono text-xs font-medium tracking-wider text-muted-foreground uppercase"
            id="security-summary-heading"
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
          aria-label="Related trust and legal pages"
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
