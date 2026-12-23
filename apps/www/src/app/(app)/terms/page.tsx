import type { Metadata } from 'next';
import Link from 'next/link';

import {
  type TrustDocumentSection,
  TrustDocumentLayout,
  type TrustSummaryItem,
} from '@/components/trust-document-layout';
import { siteConfig } from '@/config/site';
import { createOgImageUrl } from '@/lib/og-signature';

const title = 'Terms of Service';
const description =
  'Terms for Plate Pro, Plate Business, Enterprise / OEM, and Founding Plus from UDECODE SRL. Copy-owned source, flat per-org annual licensing, governed by Belgian law.';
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

const KEY_TERMS: readonly TrustSummaryItem[] = [
  {
    text: 'Copy-owned source code, modules, skills, and CLI tools (not a hosted service).',
  },
  {
    text: 'Flat annual license per single legal entity, unlimited internal developers.',
  },
  {
    text: 'Non-refundable once provisioned (except 14-day supported-stack guarantee); keep installed code on ordinary cancel.',
    tone: 'info',
  },
  {
    text: 'Governed by Belgian law (Brussels courts); English text controls.',
    tone: 'info',
  },
];

const SECTIONS: readonly TrustDocumentSection[] = [
  {
    body: (
      <>
        <p>
          These Terms of Service (&quot;Terms&quot;) are a binding agreement
          between you, or the legal entity you represent (&quot;Customer&quot;),
          and <strong>UDECODE SRL</strong>, a Belgian private limited company (
          <em>société à responsabilité limitée</em>), Rue du Villageois 69, 1160
          Auderghem, Brussels, Belgium, registered with the Crossroads Bank for
          Enterprises (RPM Bruxelles / RPR Brussel), Enterprise and VAT number{' '}
          <span className="tabular-nums">BE0775.660.203</span>.
        </p>
        <p>
          These Terms cover platejs.org, api.platejs.org, Plate hosted demos
          (space.platejs.org, paper.platejs.org, agent.platejs.org), the legacy
          pro.platejs.org portal, Plate Pro, Plate Business, Enterprise / OEM,
          and Founding Plus.
        </p>
        <p>
          <strong>Order of precedence and controlling language:</strong> If a
          conflict arises, a signed Enterprise / OEM agreement prevails over the{' '}
          <Link href="/docs/license">Commercial License</Link>, which prevails
          over these Terms, which prevail over{' '}
          <Link href="/pricing">/pricing</Link> and product documentation. The
          English versions of these Terms, the Commercial License, and the{' '}
          <Link href="/privacy">Privacy Policy</Link> govern over any
          translation.
        </p>
      </>
    ),
    id: 'agreement',
    title: 'Agreement, legal entity, and precedence',
  },
  {
    body: (
      <>
        <p>
          Paid Plate plans grant immediate access to copy-owned source code
          templates, TypeScript modules, coding-agent skills, and CLI
          verification tools delivered via api.platejs.org and the plate-plus
          GitHub organization. Plate commercial plans are <strong>not</strong> a
          hosted SaaS service, managed cloud backend, or drop-in plug-and-play
          npm package.
        </p>
        <p>
          You are responsible for evaluating the open-source MIT core, public
          documentation, and live demos before purchasing. Our documented
          supported stack is <code>platejs@54</code>,{' '}
          <code>React &gt;=19.2</code>, <code>Tailwind v4</code>,{' '}
          <code>Node 22+</code>, <code>Next.js 16</code> or{' '}
          <code>TanStack Start</code>,{' '}
          <code>Cloudflare Workers / D1 / Durable Objects</code> or{' '}
          <code>Vercel</code> (with a Cloudflare or Postgres sync server), and{' '}
          <code>Expo SDK 58</code> for Space mobile or{' '}
          <code>@plate-pro/mobile-sync</code>. Except under the express 14-day
          documented supported-stack guarantee in the Billing section below,
          UDECODE SRL makes no warranty that commercial source code is
          compatible with, or drop-in ready for, any undocumented framework,
          router, database, cloud provider, runtime, or AI app builder.
        </p>
        <p>
          Ports to undocumented custom stacks, architectural preference, or
          integration effort are not defects and are not grounds for a refund.
          Within your licensed Organization, you are expressly permitted to
          adapt, refactor, and port copied commercial source code to your own
          framework, database, or cloud stack.
        </p>
      </>
    ),
    id: 'deliverables',
    title: 'What you are purchasing and stack compatibility',
  },
  {
    body: (
      <>
        <ul>
          <li>
            <strong>Free (MIT):</strong> open-source <code>platejs</code>{' '}
            package, codecs, sync primitives, and copied <code>@plate/*</code>{' '}
            UI kits under the MIT License.
          </li>
          <li>
            <strong>
              Pro ($1,490/yr, annual-only, no monthly plan, excl. VAT):
            </strong>{' '}
            1 Organization access to flagship full-stack templates (Plate Space
            web app with desktop and mobile preview companions, Paper, and Plate
            Agent), copy-owned <code>@plate-pro/*</code> modules, and Pro
            deployment and upgrade coding-agent skills.
          </li>
          <li>
            <strong>
              Business ($4,990/yr, annual-only, no monthly plan, excl. VAT):
            </strong>{' '}
            everything in Pro, plus copy-owned <code>@plate-business/*</code>{' '}
            server security, compliance PDF, and verification modules, Business
            hardening skills, and <code>plate verify</code> CI tooling.
          </li>
          <li>
            <strong>
              Enterprise / OEM (Custom, async default; optional 15-min diligence
              call):
            </strong>{' '}
            custom annual or OEM agreement with multi-entity scope, OEM or
            client source redistribution rights, custom DPA, and invoice
            billing.
          </li>
          <li>
            <strong>Founding Plus:</strong> legacy Plate Plus lifetime buyers
            retain Founding Plus Pro access (Personal: 1 developer seat plus a
            $299 Year-1 credit toward upgrading to a Pro Organization, with Year
            2+ renewing at the then-current standard Pro rate; Teams: 1
            Organization with unlimited internal developers), legacy
            client-project rights for Plate Plus templates and components, and a
            20% loyalty discount on Plate Business.
          </li>
        </ul>
        <p>
          <strong>Catalog evolution and business-model changes:</strong> Plate
          commercial catalogs evolve continuously. Unless expressly committed in
          a signed Enterprise contract, UDECODE SRL provides no guaranteed
          roadmap, release schedule, support SLA, or obligation to ship any
          future template, module, or feature. We may add, modify, re-tier,
          move, deprecate, or open-source (including under MIT) any template,
          module, skill, or CLI feature at any time. No catalog change,
          deprecation, or open-sourcing entitles any customer to a refund,
          credit, or price adjustment.
        </p>
        <p>
          <strong>Founding Plus lifetime scope and legacy portal:</strong> For
          Founding Plus plans, &quot;lifetime&quot; means the commercial
          lifetime of the Plate Pro product line, not perpetual operation of
          legacy infrastructure. UDECODE SRL may retire the legacy
          pro.platejs.org portal with at least 90 days&apos; advance notice via
          email or <Link href="/account">/account</Link>, provided Founding Plus
          holders retain access to current Plate Pro deliverables at{' '}
          <Link href="/account">/account</Link>.
        </p>
      </>
    ),
    id: 'plans',
    title: 'Plans, catalog evolution, and Founding Plus',
  },
  {
    body: (
      <>
        <p>
          Full grant terms live in the{' '}
          <Link href="/docs/license">Commercial License</Link>. A Pro or
          Business license covers <strong>one single legal entity</strong>{' '}
          (&quot;Organization&quot;) and excludes parent companies,
          subsidiaries, sister entities, external clients, and agency client
          codebases unless covered by Enterprise / OEM.
        </p>
        <p>
          Your license covers unlimited employees and contractors building your
          Organization&apos;s internal tools and own SaaS applications.
          Contractors may access commercial source only for work on behalf of
          your Organization and must delete local copies of uncompiled Plate
          commercial source when their engagement ends. To prevent abuse,
          self-serve plate-plus GitHub invitations default to 25 active seats
          (and 50 grants per rolling 30 days); email{' '}
          <a href="mailto:zbeyens@udecode.dev">zbeyens@udecode.dev</a> and we
          will raise your cap at no extra fee for legitimate internal teams.
        </p>
        <p>
          Upon an ordinary subscription cancellation (without refund,
          chargeback, or breach), you keep perpetual rights to commercial source
          already installed in your repositories. Cancellation stops future
          updates, new downloads, plate-plus GitHub access, and{' '}
          <code>plate verify</code> CI runs.
        </p>
        <p>You may not:</p>
        <ul>
          <li>
            Redistribute commercial source or derivatives as a competing
            template, starter kit, UI component library, editor SDK, or app
            builder.
          </li>
          <li>
            Commit or publish Plate Pro or Business commercial source files in
            any public repository.
          </li>
          <li>
            Deliver editable commercial source code to external clients or third
            parties without an Enterprise / OEM agreement.
          </li>
          <li>
            Share <code>PLATE_API_KEY</code> tokens, downloaded archives, or
            plate-plus access outside your Organization. You must immediately
            rotate any leaked or exposed API key upon discovery or notice from
            UDECODE SRL.
          </li>
          <li>
            Use commercial source, modules, or skills to train, fine-tune, or
            distill AI/ML models, or feed them into automated extraction or
            paraphrasing pipelines to recreate commercial offerings.
          </li>
          <li>
            Circumvent, tamper with, forge, or bypass <code>plate verify</code>{' '}
            Ed25519 license verification or entitlement controls.
          </li>
        </ul>
      </>
    ),
    id: 'license',
    title: 'License scope, organization boundary, and prohibitions',
  },
  {
    body: (
      <>
        <p>
          <strong>Billing, USD pricing, and taxes:</strong> Stripe processes all
          payments. All listed prices are in USD and exclude applicable VAT,
          GST, and sales taxes (EU reverse charge is supported when you enter a
          valid VAT ID at checkout). Customer is responsible for any bank
          currency conversion or foreign transaction fees. Subscriptions renew
          automatically each year until canceled in the Stripe Billing Portal at{' '}
          <Link href="/account">/account</Link>.
        </p>
        <p>
          <strong>Changes to Terms and renewal pricing:</strong> UDECODE SRL may
          update these Terms, the Commercial License, or renewal pricing for
          future billing periods with at least 30 days&apos; advance notice via
          email or <Link href="/account">/account</Link>. If you do not agree to
          an update or renewal price change, you may cancel penalty-free before
          your next renewal date and retain perpetual rights to already
          installed code. Renewing after the notice period constitutes
          acceptance.
        </p>
        <p>
          <strong>Upgrades and downgrades:</strong> Plan upgrades (such as Pro
          to Business) take effect immediately with prorated billing. Plan
          downgrades take effect at the end of the current paid annual period,
          with no mid-cycle credits or partial refunds.
        </p>
        <p>
          <strong>Business use and EU/UK withdrawal waiver:</strong> Plate Pro
          and Business are designed for business and professional use. By
          completing checkout, you confirm that you are purchasing in a business
          or professional capacity. To the extent mandatory consumer protection
          law (including EU Directive 2011/83/EU Article 16(m) or the UK
          Consumer Contracts Regulations) nonetheless applies to an individual
          buyer, you expressly request immediate digital provisioning upon
          payment and acknowledge that you lose your 14-day statutory right of
          withdrawal once provisioning begins.
        </p>
        <p>
          <strong>Immediate delivery and non-refundable policy:</strong>{' '}
          Provisioning occurs immediately upon payment via api.platejs.org
          entitlement activation, API key issuance, and plate-plus GitHub
          invitations. Stripe checkout records (including timestamped Terms
          acceptance and billing details), API delivery logs, and GitHub
          invitation and membership records constitute binding proof of
          delivery. Pro and Business are annual-only licenses (no monthly plan)
          and are <strong>non-refundable once provisioned</strong>, except under
          the two express guarantees below.
        </p>
        <p>
          <strong>Technical non-delivery remedy (7 days):</strong> If a verified
          technical fault on our side prevents entitlement provisioning or
          GitHub invitation delivery, email{' '}
          <a href="mailto:zbeyens@udecode.dev">zbeyens@udecode.dev</a> within 7
          calendar days of purchase with your receipt and GitHub username. If no
          commercial source, skill, release, or repository has been downloaded
          or cloned and we cannot restore access within{' '}
          <strong>3 Belgian business days</strong>, we will issue a full refund.
        </p>
        <p>
          <strong>Documented supported-stack guarantee (14 days):</strong> Our
          documented supported stack is <code>platejs@54</code>,{' '}
          <code>React &gt;=19.2</code>, <code>Tailwind v4</code>,{' '}
          <code>Node 22+</code>, <code>Next.js 16</code> or{' '}
          <code>TanStack Start</code>,{' '}
          <code>Cloudflare Workers / D1 / Durable Objects</code> or{' '}
          <code>Vercel</code> (with a Cloudflare or Postgres sync server), and{' '}
          <code>Expo SDK 58</code> for Space mobile or{' '}
          <code>@plate-pro/mobile-sync</code>. If a commercial template, module,
          or skill fails to install or run as documented on a documented
          supported stack, email{' '}
          <a href="mailto:zbeyens@udecode.dev">zbeyens@udecode.dev</a> within{' '}
          <strong>14 calendar days</strong> of purchase with reproduction
          details. If we cannot resolve the defect within{' '}
          <strong>5 Belgian business days</strong> (even if day 14 has passed),
          we will issue a full refund and terminate the paid license (your MIT{' '}
          <code>platejs</code> and <code>@plate/*</code> code stays unaffected).
          Ports to undocumented custom stacks remain permitted within your
          Organization but are not covered for refunds.
        </p>
        <p>
          <strong>30-day notice-and-cure, disputes, and revocation:</strong> For
          any curable material breach of these Terms or the Commercial License,
          UDECODE SRL will send written notice specifying the breach and allow{' '}
          <strong>30 calendar days</strong> to cure it before terminating paid
          rights; curing within 30 days preserves your license and perpetual
          fallback rights. Non-renewal, non-payment for a new term, or a
          good-faith billing dispute raised at{' '}
          <a href="mailto:zbeyens@udecode.dev">zbeyens@udecode.dev</a> pauses
          future updates, new downloads, plate-plus GitHub access, and{' '}
          <code>plate verify</code> CI while resolved, and never revokes
          perpetual fallback rights to versions already released during a fully
          paid period. Retroactive termination (<em>ab initio</em>) and
          mandatory deletion of all commercial source copies apply only to
          uncured willful unauthorized redistribution or resale, fraud, or a
          period for which you received a full refund or an uncured unjustified
          chargeback.
        </p>
      </>
    ),
    id: 'billing',
    title: 'Billing, pricing changes, delivery, and refunds',
  },
  {
    body: (
      <>
        <p>
          <code>@plate-business/*</code> modules, security canaries, Compliance
          PDF tooling, and <code>plate verify</code> CI are self-hosted software
          engineering tools provided to support your internal security and
          testing workflows. They do <strong>not</strong> constitute legal,
          regulatory, or security advice, do not create a HIPAA Business
          Associate Agreement (BAA), and do not guarantee or certify compliance
          with HIPAA, SOC 2, ISO 27001, GDPR, 21 CFR Part 11, or any other law
          or industry standard. Customer remains solely responsible for its
          architecture, deployment configuration, audits, and legal compliance.
        </p>
        <p>
          <strong>AI compliance and export controls:</strong> All AI features
          are bring-your-own-key. Customer is solely responsible for its AI
          deployments, model outputs, and compliance with applicable AI laws
          (including the EU AI Act). Customer represents that it is not located
          in, or controlled by a person or entity subject to, EU, US, or UN
          economic sanctions or export restrictions.
        </p>
      </>
    ),
    id: 'compliance-disclaimer',
    title: 'Security tooling disclaimer, AI, and export compliance',
  },
  {
    body: (
      <>
        <p>
          UDECODE SRL retains all copyright and intellectual property rights in
          Plate commercial source, modules, skills, and tooling. Customer
          retains full ownership of Customer&apos;s End Products and end-user
          content. UDECODE SRL may use feedback you voluntarily submit to
          improve Plate without obligation or compensation.
        </p>
        <p>
          EXCEPT FOR THE EXPRESS 7-DAY NON-DELIVERY AND 14-DAY DOCUMENTED
          SUPPORTED-STACK GUARANTEES IN THE BILLING SECTION ABOVE, ALL SOFTWARE,
          TEMPLATES, MODULES, SKILLS, DEMOS, AND CLI TOOLS ARE PROVIDED &quot;AS
          IS&quot; AND &quot;AS AVAILABLE&quot;, WITHOUT WARRANTIES OF ANY KIND,
          EXPRESS OR IMPLIED, INCLUDING MERCHANTABILITY, FITNESS FOR A
          PARTICULAR PURPOSE, NON-INFRINGEMENT, OR UNINTERRUPTED AVAILABILITY.
        </p>
        <p>
          To the maximum extent permitted by Belgian law, UDECODE SRL is not
          liable for any indirect, incidental, special, punitive, or
          consequential damages, or any loss of profits, revenue, data, or
          goodwill. UDECODE SRL&apos;s total aggregate liability for all claims
          arising out of or relating to Plate is capped at the greater of USD
          $100 or the total fees paid by Customer to UDECODE SRL in the 12
          months preceding the event giving rise to the claim. Nothing in these
          Terms excludes or limits liability for fraud (<em>bedrog</em> /{' '}
          <em>dol</em>), willful misconduct (<em>opzet</em> /{' '}
          <em>faute intentionnelle</em>), or any other liability that cannot be
          excluded under mandatory Belgian law.
        </p>
      </>
    ),
    id: 'liability',
    title: 'Intellectual property, warranties, and limitation of liability',
  },
  {
    body: (
      <>
        <p>
          Customer will indemnify and hold harmless UDECODE SRL against
          third-party claims, damages, and reasonable legal fees arising from
          Customer&apos;s End Products, deployments, end-user data, or breach of
          these Terms or the Commercial License.
        </p>
        <p>
          UDECODE SRL may immediately suspend access to api.platejs.org and
          plate-plus upon leaked credentials, fraud, refund, or an uncured
          unjustified chargeback, and may terminate paid rights for a curable
          material breach only after the 30-day written notice-and-cure period
          in the Billing section above. Sections governing ownership,
          disclaimers, liability caps, indemnification, payment obligations, and
          governing law survive termination.
        </p>
      </>
    ),
    id: 'termination',
    title: 'Indemnification and termination',
  },
  {
    body: (
      <>
        <p>
          These Terms are governed by the laws of Belgium, excluding its
          conflict-of-law rules. The United Nations Convention on Contracts for
          the International Sale of Goods (CISG) is expressly excluded.
        </p>
        <p>
          Before initiating formal litigation, both parties will attempt in good
          faith to resolve any dispute informally for 30 days via{' '}
          <a href="mailto:zbeyens@udecode.dev">zbeyens@udecode.dev</a>. Nothing
          in this clause prevents either party from seeking urgent injunctive or
          interim relief (<em>kort geding</em> / <em>référé</em>) to protect
          intellectual property or stop unauthorized redistribution. Subject to
          mandatory consumer jurisdiction rules where applicable, the Enterprise
          Courts of Brussels (<em>Ondernemingsrechtbank Brussel</em> /{' '}
          <em>Tribunal de l&apos;entreprise de Bruxelles</em>), Belgium have
          exclusive jurisdiction.
        </p>
        <p>
          If any provision of these Terms is held unenforceable, the remaining
          provisions remain in full force. For legal, privacy, Enterprise / OEM,
          or billing requests, email{' '}
          <a href="mailto:zbeyens@udecode.dev">zbeyens@udecode.dev</a>.
        </p>
      </>
    ),
    id: 'governing-law',
    title: 'Governing law, disputes, and contact',
  },
];

const CROSS_LINKS = [
  { href: '/privacy', label: 'Privacy Policy' },
  { href: '/security', label: 'Security' },
  { href: '/docs/license', label: 'Commercial License' },
  { href: '/pricing', label: 'Pricing' },
] as const;

export default function TermsPage() {
  return (
    <TrustDocumentLayout
      badgeIcon="scale"
      badgeLabel="Legal"
      crossLinks={CROSS_LINKS}
      crossLinksLabel="Related legal pages"
      lastUpdated="December 23, 2026"
      sections={SECTIONS}
      summaryHeading="Key terms"
      summaryHeadingId="terms-summary-heading"
      summaryItems={KEY_TERMS}
      title={title}
    />
  );
}
