import { ArrowRightIcon, CheckIcon, ScaleIcon } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';

import { siteConfig } from '@/config/site';
import { createOgImageUrl } from '@/lib/og-signature';

const title = 'Privacy Policy';
const description =
  'How UDECODE SRL handles account, billing, hosted demo, and delivery-audit data for platejs.org, api.platejs.org, and pro.platejs.org. Self-hosted Plate software never sends customer documents to Plate.';
const ogImage = createOgImageUrl(title, description);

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
  'Self-hosted Plate packages, Pro modules, Business security modules, and plate verify CI never send customer documents to Plate.',
  'Public platejs.org pages use cookieless Cloudflare Web Analytics and zero ad or third-party tracking cookies.',
  'Account, billing, and delivery-proof logs live strictly on api.platejs.org and Stripe.',
  'Hosted interactive demos process temporary demo content; do not enter confidential personal data into public demos.',
];

const SECTIONS = [
  {
    body: (
      <>
        <p>
          The data controller under the EU General Data Protection Regulation
          (GDPR) is <strong>UDECODE SRL</strong>, a Belgian private limited
          company, Rue du Villageois 69, 1160 Auderghem, Brussels, Belgium (RPM
          Bruxelles / RPR Brussel, Enterprise and VAT number{' '}
          <code>BE0775.660.203</code>). Privacy contact:{' '}
          <a href="mailto:zbeyens@udecode.dev">zbeyens@udecode.dev</a>.
        </p>
        <p>
          This policy covers three separate layers: (1) self-hosted Plate
          software, (2) the public <code>platejs.org</code> website and hosted
          interactive demos (<code>space.platejs.org</code>,{' '}
          <code>paper.platejs.org</code>, <code>agent.platejs.org</code>), and
          (3) the account, billing, and artifact-delivery service at{' '}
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
          <strong>Self-hosted Plate software (zero customer PII):</strong> All
          open-source <code>platejs</code> packages, copied{' '}
          <code>@plate/*</code> UI kits, <code>@plate-pro/*</code> templates and
          modules, <code>@plate-business/*</code> server security modules, and{' '}
          <code>plate verify</code> CI run inside your own infrastructure. They
          make no runtime calls back to Plate and never send your end-user
          documents to UDECODE SRL. AI features in self-hosted apps are
          bring-your-own-key and communicate directly between your
          infrastructure and your chosen model provider.
        </p>
        <p>
          <strong>Public website and hosted interactive demos:</strong>{' '}
          <code>platejs.org</code> is hosted on Vercel with cookieless
          Cloudflare Web Analytics and requires no account to browse docs or
          pricing. Interactive editor demos on <code>platejs.org</code> and
          hosted demos (<code>space.platejs.org</code>,{' '}
          <code>paper.platejs.org</code>, <code>agent.platejs.org</code>) run on
          Vercel and Cloudflare Workers, D1, Durable Objects, and R2, and route
          optional AI demo prompts through Vercel AI Gateway to Google Gemini
          and OpenAI models with Upstash rate limiting. Demo workspaces are
          ephemeral evaluation environments (auto-purged after 30 days on Space
          and Paper; retained on Agent until you delete the thread or request
          erasure via{' '}
          <a href="mailto:zbeyens@udecode.dev">zbeyens@udecode.dev</a>); do not
          enter confidential, sensitive, or regulated personal data into public
          demos.
        </p>
      </>
    ),
    id: 'software-vs-demos',
    title: 'Self-hosted software vs. public site and demos',
  },
  {
    body: (
      <>
        <p>
          We collect personal data when you sign in at{' '}
          <Link href="/account">/account</Link>, purchase a commercial license,
          or download private artifacts from <code>api.platejs.org</code>:
        </p>
        <ul>
          <li>
            <strong>Account and OAuth identity:</strong> email address, display
            name, profile image, and GitHub or Google OAuth identifiers.
          </li>
          <li>
            <strong>Organization seats (GDPR Art. 14 notice):</strong> GitHub
            usernames and numeric GitHub user IDs invited by a licensed
            Organization to the <code>plate-plus</code> GitHub organization. We
            obtain these identifiers from the inviting Organization and GitHub
            solely to provision and manage repository access; invited teammates
            may exercise all GDPR rights via{' '}
            <a href="mailto:zbeyens@udecode.dev">zbeyens@udecode.dev</a>.
          </li>
          <li>
            <strong>Billing and tax details:</strong> Stripe customer and
            subscription IDs, billing address, company name, and EU VAT IDs.
            Stripe alone collects and stores payment card numbers (PCI DSS Level
            1).
          </li>
          <li>
            <strong>API keys and delivery-proof logs:</strong> SHA-256 key
            hashes, key prefixes, creation and last-used timestamps (never raw
            secret keys), IP address, user-agent, timestamped Terms acceptance
            and version, GitHub invitation and membership verification records,
            and deduplicated first-download records for registry items, skills,
            and <code>plate verify</code> releases.
          </li>
        </ul>
      </>
    ),
    id: 'data-we-collect',
    title: 'Data we collect on api.platejs.org',
  },
  {
    body: (
      <ul>
        <li>
          <strong>Contract performance (GDPR Art. 6(1)(b)):</strong>{' '}
          authenticating accounts, provisioning <code>api.platejs.org</code>{' '}
          keys and <code>plate-plus</code> GitHub seats, delivering paid
          catalogs, and providing support.
        </li>
        <li>
          <strong>Legal obligation (GDPR Art. 6(1)(c)):</strong> VAT
          calculation, reverse-charge verification, and retaining Belgian
          accounting and tax invoices.
        </li>
        <li>
          <strong>Legitimate interests (GDPR Art. 6(1)(f)):</strong> rate
          limiting, abuse and credential-leak prevention, license enforcement,
          and maintaining delivery-proof records to establish, exercise, or
          defend payment disputes and legal claims.
        </li>
      </ul>
    ),
    id: 'legal-bases',
    title: 'Purposes and GDPR legal bases',
  },
  {
    body: (
      <>
        <p>
          We share personal data only with infrastructure subprocessors required
          to operate Plate:
        </p>
        <ul>
          <li>
            <strong>Stripe:</strong> subscription checkout, payment card
            processing, EU VAT calculation, PDF invoices, and the Billing
            Portal.
          </li>
          <li>
            <strong>Cloudflare:</strong> Workers, D1, R2, Durable Objects,
            Turnstile bot protection, CDN, and cookieless Web Analytics for{' '}
            <code>api.platejs.org</code> and hosted demos.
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
            <code>api.platejs.org</code>, Gemini model inference, and Google
            Fonts for hosted interactive demos.
          </li>
          <li>
            <strong>OpenAI:</strong> optional model inference routed through
            Vercel AI Gateway for hosted interactive demos.
          </li>
          <li>
            <strong>Upstash:</strong> Redis-based rate limiting on hosted
            interactive demos.
          </li>
          <li>
            <strong>jsDelivr:</strong> static CDN delivery for emoji and editor
            demo assets on hosted interactive demos.
          </li>
        </ul>
        <p>
          Optional web-search connectors on <code>agent.platejs.org</code> (such
          as Tavily, Exa, Brave, or Firecrawl), when enabled on a hosted demo,
          receive only the search query submitted during that run. We do not
          sell personal data or share it for cross-context behavioral
          advertising.
        </p>
      </>
    ),
    id: 'subprocessors',
    title: 'Subprocessors',
  },
  {
    body: (
      <>
        <p>
          Plate uses{' '}
          <strong>strictly necessary first-party storage only</strong> and runs
          zero third-party advertising trackers or cookie-based analytics (no
          Google Analytics):
        </p>
        <ul>
          <li>
            <strong>
              Session cookies (<code>plate-api</code> and hosted demos):
            </strong>{' '}
            <code>HttpOnly</code>, <code>Secure</code> cookies set on{' '}
            <code>api.platejs.org</code> and hosted demo origins (
            <code>space.platejs.org</code>, <code>paper.platejs.org</code>,{' '}
            <code>agent.platejs.org</code>) solely to maintain authenticated
            sessions and OAuth CSRF state (storing session metadata including IP
            address and user-agent).
          </li>
          <li>
            <strong>Local preferences:</strong> browser storage on{' '}
            <code>platejs.org</code> for UI theme, language, and editor demo
            state.
          </li>
          <li>
            <strong>Analytics:</strong> cookieless Cloudflare Web Analytics
            (aggregate page metrics without persistent user tracking cookies).
          </li>
        </ul>
      </>
    ),
    id: 'cookies',
    title: 'Cookies and cookieless analytics',
  },
  {
    body: (
      <>
        <p>
          <strong>Retention schedule:</strong>
        </p>
        <ul>
          <li>
            <strong>Account profile and active entitlements:</strong> retained
            while your account is active and deleted upon verified erasure
            request, except where statutory retention or dispute defense
            applies.
          </li>
          <li>
            <strong>
              Sessions, OAuth verifications, and checkout intents:
            </strong>{' '}
            purged automatically on expiry; Stripe webhook receipts are purged
            after 30 days.
          </li>
          <li>
            <strong>Invoices and accounting records:</strong> retained for 7
            years as required by Belgian tax and accounting law.
          </li>
          <li>
            <strong>Billing, consent, and delivery-proof audit logs:</strong>{' '}
            retained for the duration of active entitlements plus up to 3 years
            (or longer if needed to resolve an open payment dispute or legal
            claim).
          </li>
        </ul>
        <p>
          <strong>International transfers:</strong> Several subprocessors
          operate in the United States. Where personal data is transferred
          outside the EEA, transfers rely on the EU-US Data Privacy Framework
          (DPF) and/or EU Standard Contractual Clauses (SCCs) with supplementary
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
          Under the GDPR, you have the right to access, rectify, erase,
          restrict, or port your personal data, and to object to processing
          based on legitimate interests. California residents have equivalent
          rights under the CCPA/CPRA. We do not sell personal data.
        </p>
        <p>
          To exercise any privacy right or request a B2B Data Processing
          Agreement (DPA), email{' '}
          <a href="mailto:zbeyens@udecode.dev">zbeyens@udecode.dev</a>. We
          respond within one month.
        </p>
        <p>
          You also have the right to lodge a complaint with the Belgian Data
          Protection Authority (
          <strong>
            Gegevensbeschermingsautoriteit / Autorité de protection des données
          </strong>
          , Rue de la Presse 35, 1000 Brussels, Belgium,{' '}
          <a
            href="https://www.autoriteprotectiondonnees.be"
            rel="noreferrer"
            target="_blank"
          >
            autoriteprotectiondonnees.be
          </a>
          ).
        </p>
        <p>
          We post updates to this policy on this page and revise the date at the
          top.
        </p>
      </>
    ),
    id: 'your-rights',
    title: 'Your rights and supervisory authority',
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
            Last updated: December 9, 2026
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
            href="/security"
          >
            Security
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
