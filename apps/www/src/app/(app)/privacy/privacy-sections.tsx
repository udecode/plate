import Link from 'next/link';

import { VAT_NUMBER } from '@/app/(app)/security/security-facts';
import {
  TrustClause,
  type TrustDocumentSection,
  TrustEmail,
  TrustSubprocessorsTable,
} from '@/components/trust-document-layout';

export const PRIVACY_SECTIONS: readonly TrustDocumentSection[] = [
  {
    body: (
      <>
        <TrustClause title="Data controller">
          <p>
            The data controller under the EU General Data Protection Regulation
            (GDPR) is <strong>UDECODE SRL</strong>, a Belgian private limited
            company, Rue du Villageois 69, 1160 Auderghem, Brussels, Belgium
            (RPM Bruxelles / RPR Brussel, Enterprise and VAT number{' '}
            <span className="tabular-nums">{VAT_NUMBER}</span>). Privacy
            contact: <TrustEmail />.
          </p>
        </TrustClause>
        <TrustClause title="What this policy covers">
          <p>
            This policy covers three separate layers: (1) self-hosted Plate
            software, (2) the public platejs.org website and hosted interactive
            demos (space.platejs.org, paper.platejs.org, agent.platejs.org), and
            (3) the account, billing, and artifact-delivery service at
            api.platejs.org and the legacy pro.platejs.org portal.
          </p>
        </TrustClause>
      </>
    ),
    id: 'controller',
    title: 'Data controller and scope',
  },
  {
    body: (
      <>
        <TrustClause title="Self-hosted Plate software (zero customer PII)">
          <p>
            All open-source <code>platejs</code> packages, copied{' '}
            <code>@plate/*</code> UI kits, <code>@plate-pro/*</code> templates
            and modules, and <code>@plate-business/*</code> server security
            modules run inside your own infrastructure. Installed runtime source
            makes no runtime calls back to Plate and never sends your end-user
            documents to UDECODE SRL. AI features in self-hosted apps are
            bring-your-own-key and communicate directly between your
            infrastructure and your chosen model provider.
          </p>
        </TrustClause>
        <TrustClause title="plate verify CI license checks">
          <p>
            All editor fuzzing, breach probes, and counterexample shrinking run
            locally inside your CI runner with zero source code, schemas,
            documents, or findings sent to Plate. In default online mode,{' '}
            <code>plate verify</code> exchanges your{' '}
            <code>PLATE_VERIFY_KEY</code> with{' '}
            <code>POST https://api.platejs.org/verify/license</code> for a
            signed Ed25519 license JWT cached locally (with a bounded 72-hour
            grace fallback on transient <code>api.platejs.org</code> 5xx or
            network errors; explicit <code>401</code>/<code>403</code>{' '}
            revocations fail closed). For air-gapped CI with zero outbound
            network calls, pass <code>--offline --license-jwt</code> with a
            pre-minted Ed25519 license JWT.
          </p>
        </TrustClause>
        <TrustClause title="Public website and hosted interactive demos">
          <p>
            platejs.org is hosted on Vercel with cookieless Cloudflare Web
            Analytics and requires no account to browse docs or pricing.
            Interactive editor demos on platejs.org and hosted demos
            (space.platejs.org, paper.platejs.org, agent.platejs.org) run on
            Vercel and Cloudflare Workers, D1, Durable Objects, and R2, and
            route optional AI demo prompts through Vercel AI Gateway to Google
            Gemini and OpenAI models with Upstash rate limiting.
          </p>
          <p>
            Demo workspaces are ephemeral evaluation environments (auto-purged
            after 30 days of inactivity on Space, Paper, and Agent, or earlier
            when you delete a workspace or thread or request erasure via{' '}
            <TrustEmail />
            ); do not enter confidential, sensitive, or regulated personal data
            into public demos.
          </p>
        </TrustClause>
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
        <TrustClause title="Account and OAuth identity">
          <p>
            Email address, display name, profile image, and GitHub or Google
            OAuth identifiers.
          </p>
        </TrustClause>
        <TrustClause title="Organization seats (GDPR Art. 14 notice)">
          <p>
            GitHub usernames and numeric GitHub user IDs invited by a licensed
            Organization to the plate-plus GitHub organization. We obtain these
            identifiers from the inviting Organization and GitHub solely to
            provision and manage repository access; invited teammates may
            exercise all GDPR rights via <TrustEmail />.
          </p>
        </TrustClause>
        <TrustClause title="Billing, tax, and prepaid invoice / PO details">
          <p>
            Billing address, company legal name, billing email, Purchase Order
            (PO) numbers, EU VAT IDs, and, for card subscriptions, Stripe
            customer and subscription IDs. If you order or request an invoice by
            email, we receive the company, billing, GitHub, PO, and VAT details
            in your message. Stripe alone collects and stores payment card
            numbers (PCI DSS Level 1).
          </p>
          <p>
            When a buyer or procurement team submits a Business prepaid annual
            invoice and PO request to api.platejs.org (signed in or signed out),
            we store the submitted billing details, IP address, user-agent, and
            Terms acceptance evidence to issue the invoice and verify consent;
            unfulfilled pending requests are pruned after 90 days.
          </p>
        </TrustClause>
        <TrustClause title="API keys and delivery-proof logs">
          <p>
            SHA-256 key hashes, key prefixes, creation and last-used timestamps
            (never raw secret keys), IP address, user-agent, timestamped Terms
            acceptance and version, GitHub invitation and membership
            verification records, and deduplicated first-download records for
            registry items, skills, and <code>plate verify</code> releases.
          </p>
        </TrustClause>
      </>
    ),
    id: 'data-we-collect',
    title: 'Data we collect on api.platejs.org',
  },
  {
    body: (
      <>
        <TrustClause title="Contract performance (GDPR Art. 6(1)(b))">
          <p>
            Authenticating accounts, provisioning api.platejs.org keys and
            plate-plus GitHub seats, delivering paid catalogs, and providing
            support.
          </p>
        </TrustClause>
        <TrustClause title="Legal obligation (GDPR Art. 6(1)(c))">
          <p>
            VAT calculation, reverse-charge verification, and retaining Belgian
            accounting and tax invoices.
          </p>
        </TrustClause>
        <TrustClause title="Legitimate interests (GDPR Art. 6(1)(f))">
          <p>
            Rate limiting, abuse and credential-leak prevention, license
            enforcement, and maintaining delivery-proof records to establish,
            exercise, or defend payment disputes and legal claims.
          </p>
        </TrustClause>
      </>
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
        <TrustClause title="Session cookies (api.platejs.org and hosted demos)">
          <p>
            <code>HttpOnly</code>, <code>Secure</code> cookies set on
            api.platejs.org and hosted demo origins (space.platejs.org,
            paper.platejs.org, agent.platejs.org) solely to maintain
            authenticated sessions and OAuth CSRF state (storing session
            metadata including IP address and user-agent).
          </p>
        </TrustClause>
        <TrustClause title="Local preferences">
          <p>
            Browser storage on platejs.org for UI theme, language, and editor
            demo state.
          </p>
        </TrustClause>
        <TrustClause title="Analytics">
          <p>
            Cookieless Cloudflare Web Analytics (aggregate page metrics without
            persistent user tracking cookies).
          </p>
        </TrustClause>
      </>
    ),
    id: 'cookies',
    title: 'Cookies and cookieless analytics',
  },
  {
    body: (
      <>
        <TrustClause title="Account profile and active entitlements">
          <p>
            Retained while your account is active and deleted upon verified
            erasure request, except where statutory retention or dispute defense
            applies.
          </p>
        </TrustClause>
        <TrustClause title="Sessions, OAuth verifications, and checkout intents">
          <p>
            Purged automatically on expiry; Stripe webhook receipts are purged
            after 30 days.
          </p>
        </TrustClause>
        <TrustClause title="Invoices and accounting records">
          <p>
            Retained for 7 years as required by Belgian tax and accounting law.
          </p>
        </TrustClause>
        <TrustClause title="Billing, consent, and delivery-proof audit logs">
          <p>
            Retained for the duration of active entitlements plus up to 3 years
            (or longer if needed to resolve an open payment dispute or legal
            claim).
          </p>
        </TrustClause>
        <TrustClause title="International transfers">
          <p>
            Several subprocessors operate in the United States. Where personal
            data is transferred outside the EEA, transfers rely on the EU-US
            Data Privacy Framework (DPF) and/or EU Standard Contractual Clauses
            (SCCs) with supplementary safeguards.
          </p>
        </TrustClause>
      </>
    ),
    id: 'retention',
    title: 'Retention and international transfers',
  },
  {
    body: (
      <>
        <TrustClause title="Your rights">
          <p>
            Under the GDPR, you have the right to access, rectify, erase,
            restrict, or port your personal data, and to object to processing
            based on legitimate interests. California residents have equivalent
            rights under the CCPA/CPRA. We do not sell personal data.
          </p>
        </TrustClause>
        <TrustClause title="How to make a request">
          <p>
            To exercise any privacy right or request a B2B Data Processing
            Agreement (DPA), email <TrustEmail />. We respond within one month.
          </p>
        </TrustClause>
        <TrustClause title="Supervisory authority">
          <p>
            You also have the right to lodge a complaint with the Belgian Data
            Protection Authority (
            <strong>
              Gegevensbeschermingsautoriteit / Autorité de protection des
              données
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
        </TrustClause>
        <TrustClause title="Policy updates">
          <p>
            We post updates to this policy on this page and revise the date at
            the top.
          </p>
        </TrustClause>
      </>
    ),
    id: 'your-rights',
    title: 'Your rights and supervisory authority',
  },
];
