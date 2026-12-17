import type { Metadata } from 'next';
import Link from 'next/link';

import {
  type TrustDocumentSection,
  TrustDocumentLayout,
  TrustSubprocessorsTable,
  type TrustSummaryItem,
} from '@/components/trust-document-layout';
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

const SUMMARY: readonly TrustSummaryItem[] = [
  {
    text: 'Self-hosted Plate packages, Pro modules, Business security modules, and plate verify CI never send customer documents to Plate.',
  },
  {
    text: 'Public platejs.org pages use cookieless Cloudflare Web Analytics and zero ad or third-party tracking cookies.',
  },
  {
    text: 'Account, billing, and delivery-proof logs live strictly on api.platejs.org and Stripe.',
  },
  {
    text: 'Hosted interactive demos process temporary demo content; do not enter confidential personal data into public demos.',
    tone: 'info',
  },
];

const SECTIONS: readonly TrustDocumentSection[] = [
  {
    body: (
      <>
        <p>
          The data controller under the EU General Data Protection Regulation
          (GDPR) is <strong>UDECODE SRL</strong>, a Belgian private limited
          company, Rue du Villageois 69, 1160 Auderghem, Brussels, Belgium (RPM
          Bruxelles / RPR Brussel, Enterprise and VAT number{' '}
          <span className="tabular-nums">BE0775.660.203</span>). Privacy
          contact: <a href="mailto:zbeyens@udecode.dev">zbeyens@udecode.dev</a>.
        </p>
        <p>
          This policy covers three separate layers: (1) self-hosted Plate
          software, (2) the public platejs.org website and hosted interactive
          demos (space.platejs.org, paper.platejs.org, agent.platejs.org), and
          (3) the account, billing, and artifact-delivery service at
          api.platejs.org and the legacy pro.platejs.org portal.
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
          modules, and <code>@plate-business/*</code> server security modules
          run inside your own infrastructure. Installed runtime source makes no
          runtime calls back to Plate and never sends your end-user documents to
          UDECODE SRL. AI features in self-hosted apps are bring-your-own-key
          and communicate directly between your infrastructure and your chosen
          model provider.
        </p>
        <p>
          <strong>
            <code>plate verify</code> CI license checks:
          </strong>{' '}
          All editor fuzzing, breach probes, and counterexample shrinking run
          locally inside your CI runner with zero source code, schemas,
          documents, or findings sent to Plate. In default online mode,{' '}
          <code>plate verify</code> exchanges your <code>PLATE_VERIFY_KEY</code>{' '}
          with <code>POST https://api.platejs.org/verify/license</code> for a
          signed Ed25519 license JWT cached locally (with a bounded 72-hour
          grace fallback on transient <code>api.platejs.org</code> 5xx or
          network errors; explicit <code>401</code>/<code>403</code> revocations
          fail closed). For air-gapped CI with zero outbound network calls, pass{' '}
          <code>--offline --license-jwt</code> with a pre-minted Ed25519 license
          JWT.
        </p>
        <p>
          <strong>Public website and hosted interactive demos:</strong>{' '}
          platejs.org is hosted on Vercel with cookieless Cloudflare Web
          Analytics and requires no account to browse docs or pricing.
          Interactive editor demos on platejs.org and hosted demos
          (space.platejs.org, paper.platejs.org, agent.platejs.org) run on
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
          or download private artifacts from api.platejs.org:
        </p>
        <ul>
          <li>
            <strong>Account and OAuth identity:</strong> email address, display
            name, profile image, and GitHub or Google OAuth identifiers.
          </li>
          <li>
            <strong>Organization seats (GDPR Art. 14 notice):</strong> GitHub
            usernames and numeric GitHub user IDs invited by a licensed
            Organization to the plate-plus GitHub organization. We obtain these
            identifiers from the inviting Organization and GitHub solely to
            provision and manage repository access; invited teammates may
            exercise all GDPR rights via{' '}
            <a href="mailto:zbeyens@udecode.dev">zbeyens@udecode.dev</a>.
          </li>
          <li>
            <strong>Billing, tax, and prepaid invoice / PO details:</strong>{' '}
            Stripe customer and subscription IDs, billing address, company legal
            name, billing email, Purchase Order (PO) numbers, and EU VAT IDs.
            When a buyer or procurement team submits a Business prepaid annual
            invoice and PO request (signed in or signed out), we store the
            submitted billing details, IP address, user-agent, and Terms
            acceptance evidence to issue the invoice and verify consent;
            unfulfilled pending requests are pruned after 90 days. Stripe alone
            collects and stores payment card numbers (PCI DSS Level 1).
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
          authenticating accounts, provisioning api.platejs.org keys and
          plate-plus GitHub seats, delivering paid catalogs, and providing
          support.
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
        <TrustSubprocessorsTable includeNoSellNote />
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
            <strong>Session cookies (api.platejs.org and hosted demos):</strong>{' '}
            <code>HttpOnly</code>, <code>Secure</code> cookies set on
            api.platejs.org and hosted demo origins (space.platejs.org,
            paper.platejs.org, agent.platejs.org) solely to maintain
            authenticated sessions and OAuth CSRF state (storing session
            metadata including IP address and user-agent).
          </li>
          <li>
            <strong>Local preferences:</strong> browser storage on platejs.org
            for UI theme, language, and editor demo state.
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

const CROSS_LINKS = [
  { href: '/terms', label: 'Terms of Service' },
  { href: '/security', label: 'Security' },
  { href: '/docs/license', label: 'Commercial License' },
  { href: '/pricing', label: 'Pricing' },
] as const;

export default function PrivacyPage() {
  return (
    <TrustDocumentLayout
      badgeIcon="scale"
      badgeLabel="Legal"
      crossLinks={CROSS_LINKS}
      crossLinksLabel="Related legal pages"
      lastUpdated="December 9, 2026"
      sections={SECTIONS}
      summaryHeading="At a glance"
      summaryHeadingId="privacy-summary-heading"
      summaryItems={SUMMARY}
      title={title}
    />
  );
}
