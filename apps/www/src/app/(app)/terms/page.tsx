import { ArrowRightIcon, CheckIcon, ScaleIcon } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';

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

const KEY_TERMS = [
  'Copy-owned source code, modules, skills, and CLI tools (not a hosted service).',
  'Flat annual license per single legal entity, unlimited internal developers.',
  'Non-refundable once provisioned; keep installed code on ordinary cancel.',
  'Governed by Belgian law (Brussels courts); English text controls.',
];

const SECTIONS = [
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
          <code>BE0775.660.203</code>.
        </p>
        <p>
          These Terms cover <code>platejs.org</code>,{' '}
          <code>api.platejs.org</code>, Plate hosted demos (
          <code>space.platejs.org</code>, <code>paper.platejs.org</code>,{' '}
          <code>agent.platejs.org</code>), the legacy{' '}
          <code>pro.platejs.org</code> portal, Plate Pro, Plate Business,
          Enterprise / OEM, and Founding Plus.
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
          verification tools delivered via <code>api.platejs.org</code> and the{' '}
          <code>plate-plus</code> GitHub organization. Plate commercial plans
          are <strong>not</strong> a hosted SaaS service, managed cloud backend,
          or drop-in plug-and-play npm package.
        </p>
        <p>
          You are responsible for evaluating the open-source MIT core, public
          documentation, and live demos before purchasing. UDECODE SRL makes no
          warranty that commercial source code is compatible with, or drop-in
          ready for, any specific framework, router, database, cloud provider,
          runtime, or AI app builder (including Next.js, TanStack Start, Vite,
          Cloudflare Workers/D1/Durable Objects, Postgres, Vercel, Expo,
          Lovable, or specific versions of the shadcn CLI).
        </p>
        <p>
          Stack mismatch, architectural preference, or integration effort is not
          a defect and is never grounds for a refund. Within your licensed
          Organization, you are expressly permitted to adapt, refactor, and port
          copied commercial source code to your own framework, database, or
          cloud stack.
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
            <strong>Free (MIT):</strong> open-source <code>platejs</code> and{' '}
            <code>plitejs</code> packages, codecs, sync primitives, and copied{' '}
            <code>@plate/*</code> UI kits under the MIT License.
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
            <strong>Enterprise / OEM (Custom, async written quote):</strong>{' '}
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
          legacy infrastructure. UDECODE SRL may retire the legacy{' '}
          <code>pro.platejs.org</code> portal with at least 90 days&apos;
          advance notice via email or <Link href="/account">/account</Link>,
          provided Founding Plus holders retain access to current Plate Pro
          deliverables at <Link href="/account">/account</Link>.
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
          self-serve <code>plate-plus</code> GitHub invitations default to 25
          active seats (and 50 grants per rolling 30 days); email{' '}
          <a href="mailto:zbeyens@udecode.dev">zbeyens@udecode.dev</a> and we
          will raise your cap at no extra fee for legitimate internal teams.
        </p>
        <p>
          Upon an ordinary subscription cancellation (without refund,
          chargeback, or breach), you keep perpetual rights to commercial source
          already installed in your repositories. Cancellation stops future
          updates, new downloads, <code>plate-plus</code> GitHub access, and{' '}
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
            Share <code>PLATE_API_KEY</code> tokens, downloaded archives, or{' '}
            <code>plate-plus</code> access outside your Organization. You must
            immediately rotate any leaked or exposed API key upon discovery or
            notice from UDECODE SRL.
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
          Provisioning occurs immediately upon payment via{' '}
          <code>api.platejs.org</code> entitlement activation, API key issuance,
          and <code>plate-plus</code> GitHub invitations. Stripe checkout
          records (including timestamped Terms acceptance and billing details),
          API delivery logs, and GitHub invitation and membership records
          constitute binding proof of delivery. Pro and Business are annual-only
          licenses (no monthly plan) and are{' '}
          <strong>non-refundable once provisioned</strong>.
        </p>
        <p>
          <strong>Technical non-delivery remedy:</strong> If a verified
          technical fault on our side prevents entitlement provisioning or
          GitHub invitation delivery, email{' '}
          <a href="mailto:zbeyens@udecode.dev">zbeyens@udecode.dev</a> within 7
          calendar days of purchase with your receipt and GitHub username. If no
          commercial source, skill, release, or repository has been downloaded
          or cloned and we cannot restore access within{' '}
          <strong>3 Belgian business days</strong>, we will issue a full refund.
        </p>
        <p>
          <strong>Payment disputes and chargebacks:</strong> If you experience a
          billing or access issue, please contact{' '}
          <a href="mailto:zbeyens@udecode.dev">zbeyens@udecode.dev</a> first so
          we can resolve it directly. Filing an unjustified chargeback or
          payment dispute, receiving a refund, or materially breaching these
          Terms terminates this agreement and voids <strong>all</strong> license
          rights retroactively (<em>ab initio</em>), including any perpetual
          fallback rights to previously installed code, and requires immediate
          deletion of all commercial source copies.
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
          ALL SOFTWARE, TEMPLATES, MODULES, SKILLS, DEMOS, AND CLI TOOLS ARE
          PROVIDED &quot;AS IS&quot; AND &quot;AS AVAILABLE&quot;, WITHOUT
          WARRANTIES OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING MERCHANTABILITY,
          FITNESS FOR A PARTICULAR PURPOSE, NON-INFRINGEMENT, OR UNINTERRUPTED
          AVAILABILITY.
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
          UDECODE SRL may immediately suspend or terminate access to{' '}
          <code>api.platejs.org</code> and <code>plate-plus</code> upon material
          breach, leaked credentials, fraud, refund, or chargeback. Sections
          governing ownership, disclaimers, liability caps, indemnification,
          payment obligations, and governing law survive termination.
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
            Last updated: December 9, 2026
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
