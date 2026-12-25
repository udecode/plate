import Link from 'next/link';

import { VAT_NUMBER } from '@/app/(app)/security/security-facts';
import {
  TrustClause,
  type TrustDocumentSection,
  TrustEmail,
} from '@/components/trust-document-layout';

import { SupportedStack, TermsBilling } from './terms-billing-section';
import { TermsPlans } from './terms-plans-section';

export const TERMS_SECTIONS: readonly TrustDocumentSection[] = [
  {
    body: (
      <>
        <TrustClause title="Parties">
          <p>
            These Terms of Service (&quot;Terms&quot;) are a binding agreement
            between you, or the legal entity you represent
            (&quot;Customer&quot;), and <strong>UDECODE SRL</strong>, a Belgian
            private limited company (<em>société à responsabilité limitée</em>),
            Rue du Villageois 69, 1160 Auderghem, Brussels, Belgium, registered
            with the Crossroads Bank for Enterprises (RPM Bruxelles / RPR
            Brussel), Enterprise and VAT number{' '}
            <span className="tabular-nums">{VAT_NUMBER}</span>.
          </p>
        </TrustClause>
        <TrustClause title="What these Terms cover">
          <p>
            These Terms cover platejs.org, api.platejs.org, Plate hosted demos
            (space.platejs.org, paper.platejs.org, agent.platejs.org), the
            legacy pro.platejs.org portal, Plate Pro, Plate Business, Enterprise
            / OEM, and Founding Plus.
          </p>
        </TrustClause>
        <TrustClause title="Order of precedence and controlling language">
          <p>
            If a conflict arises, a signed Enterprise / OEM agreement prevails
            over the <Link href="/docs/license">Commercial License</Link>, which
            prevails over these Terms, which prevail over{' '}
            <Link href="/pricing">/pricing</Link> and product documentation. The
            English versions of these Terms, the Commercial License, and the{' '}
            <Link href="/privacy">Privacy Policy</Link> govern over any
            translation.
          </p>
        </TrustClause>
      </>
    ),
    id: 'agreement',
    title: 'Agreement, legal entity, and precedence',
  },
  {
    body: (
      <>
        <TrustClause title="What you receive">
          <p>
            Once payment clears, paid Plate plans grant access to copy-owned
            source code templates, TypeScript modules, coding-agent skills, and
            CLI verification tools delivered via api.platejs.org and the
            plate-plus GitHub organization. Plate commercial plans are{' '}
            <strong>not</strong> a hosted SaaS service, managed cloud backend,
            or drop-in plug-and-play npm package.
          </p>
        </TrustClause>
        <TrustClause title="Evaluation and supported stack">
          <p>
            You are responsible for evaluating the open-source MIT core, public
            documentation, and live demos before purchasing. <SupportedStack />
          </p>
          <p>
            Except under the express 14-day documented supported-stack guarantee
            in the Billing section below, UDECODE SRL makes no warranty that
            commercial source code is compatible with, or drop-in ready for, any
            undocumented framework, router, database, cloud provider, runtime,
            or AI app builder.
          </p>
        </TrustClause>
        <TrustClause title="Custom stacks and ports">
          <p>
            Ports to undocumented custom stacks, architectural preference, or
            integration effort are not defects and are not grounds for a refund.
            Within your licensed Organization, you are expressly permitted to
            adapt, refactor, and port copied commercial source code to your own
            framework, database, or cloud stack.
          </p>
        </TrustClause>
      </>
    ),
    id: 'deliverables',
    title: 'What you are purchasing and stack compatibility',
  },
  {
    body: <TermsPlans />,
    id: 'plans',
    title: 'Plans, catalog evolution, and Founding Plus',
  },
  {
    body: (
      <>
        <TrustClause title="Organization">
          <p>
            Full grant terms live in the{' '}
            <Link href="/docs/license">Commercial License</Link>. A Pro or
            Business license covers <strong>one single legal entity</strong>{' '}
            (&quot;Organization&quot;) and excludes parent companies,
            subsidiaries, sister entities, external clients, and agency client
            codebases unless covered by Enterprise / OEM.
          </p>
        </TrustClause>
        <TrustClause title="Developers, contractors, and seats">
          <p>
            Your license covers unlimited employees and contractors building
            your Organization&apos;s internal tools and own SaaS applications.
            Contractors may access commercial source only for work on behalf of
            your Organization and must delete local copies of uncompiled Plate
            commercial source when their engagement ends.
          </p>
          <p>
            To prevent abuse, self-serve plate-plus GitHub invitations default
            to 25 active seats (and 50 grants per rolling 30 days); email{' '}
            <TrustEmail /> and we will raise your cap at no extra fee for
            legitimate internal teams.
          </p>
        </TrustClause>
        <TrustClause title="Ordinary cancellation">
          <p>
            Upon an ordinary subscription cancellation (without refund,
            chargeback, or breach), you keep perpetual rights to commercial
            source already installed in your repositories. Cancellation stops
            future updates, new downloads, plate-plus GitHub access, and{' '}
            <code>plate verify</code> CI runs.
          </p>
        </TrustClause>
        <TrustClause title="Prohibited uses">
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
              Deliver editable commercial source code to external clients or
              third parties without an Enterprise / OEM agreement.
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
              Circumvent, tamper with, forge, or bypass{' '}
              <code>plate verify</code> Ed25519 license verification or
              entitlement controls.
            </li>
          </ul>
        </TrustClause>
      </>
    ),
    id: 'license',
    title: 'License scope, organization boundary, and prohibitions',
  },
  {
    body: <TermsBilling />,
    id: 'billing',
    title: 'Billing, pricing changes, delivery, and refunds',
  },
  {
    body: (
      <>
        <TrustClause title="Security tooling disclaimer">
          <p>
            <code>@plate-business/*</code> modules, security canaries,
            Compliance PDF tooling, and <code>plate verify</code> CI are
            self-hosted software engineering tools provided to support your
            internal security and testing workflows. They do{' '}
            <strong>not</strong> constitute legal, regulatory, or security
            advice, do not create a HIPAA Business Associate Agreement (BAA),
            and do not guarantee or certify compliance with HIPAA, SOC 2, ISO
            27001, GDPR, 21 CFR Part 11, or any other law or industry standard.
            Customer remains solely responsible for its architecture, deployment
            configuration, audits, and legal compliance.
          </p>
        </TrustClause>
        <TrustClause title="AI compliance and export controls">
          <p>
            All AI features are bring-your-own-key. Customer is solely
            responsible for its AI deployments, model outputs, and compliance
            with applicable AI laws (including the EU AI Act). Customer
            represents that it is not located in, or controlled by a person or
            entity subject to, EU, US, or UN economic sanctions or export
            restrictions.
          </p>
        </TrustClause>
      </>
    ),
    id: 'compliance-disclaimer',
    title: 'Security tooling disclaimer, AI, and export compliance',
  },
  {
    body: (
      <>
        <TrustClause title="Intellectual property">
          <p>
            UDECODE SRL retains all copyright and intellectual property rights
            in Plate commercial source, modules, skills, and tooling. Customer
            retains full ownership of Customer&apos;s End Products and end-user
            content. UDECODE SRL may use feedback you voluntarily submit to
            improve Plate without obligation or compensation.
          </p>
        </TrustClause>
        <TrustClause title="Warranty disclaimer">
          <p className="text-[13px]">
            EXCEPT FOR THE EXPRESS 7-DAY NON-DELIVERY AND 14-DAY DOCUMENTED
            SUPPORTED-STACK GUARANTEES IN THE BILLING SECTION ABOVE, ALL
            SOFTWARE, TEMPLATES, MODULES, SKILLS, DEMOS, AND CLI TOOLS ARE
            PROVIDED &quot;AS IS&quot; AND &quot;AS AVAILABLE&quot;, WITHOUT
            WARRANTIES OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING
            MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE, NON-INFRINGEMENT,
            OR UNINTERRUPTED AVAILABILITY.
          </p>
        </TrustClause>
        <TrustClause title="Limitation of liability">
          <p>
            To the maximum extent permitted by Belgian law, UDECODE SRL is not
            liable for any indirect, incidental, special, punitive, or
            consequential damages, or any loss of profits, revenue, data, or
            goodwill. UDECODE SRL&apos;s total aggregate liability for all
            claims arising out of or relating to Plate is capped at the greater
            of USD $100 or the total fees paid by Customer to UDECODE SRL in the
            12 months preceding the event giving rise to the claim.
          </p>
          <p>
            Nothing in these Terms excludes or limits liability for fraud (
            <em>bedrog</em> / <em>dol</em>), willful misconduct (<em>opzet</em>{' '}
            / <em>faute intentionnelle</em>), or any other liability that cannot
            be excluded under mandatory Belgian law.
          </p>
        </TrustClause>
      </>
    ),
    id: 'liability',
    title: 'Intellectual property, warranties, and limitation of liability',
  },
  {
    body: (
      <>
        <TrustClause title="Indemnification">
          <p>
            Customer will indemnify and hold harmless UDECODE SRL against
            third-party claims, damages, and reasonable legal fees arising from
            Customer&apos;s End Products, deployments, end-user data, or breach
            of these Terms or the Commercial License.
          </p>
        </TrustClause>
        <TrustClause title="Suspension and termination">
          <p>
            UDECODE SRL may immediately suspend access to api.platejs.org and
            plate-plus upon leaked credentials, fraud, refund, or an uncured
            unjustified chargeback, and may terminate paid rights for a curable
            material breach only after the 30-day written notice-and-cure period
            in the Billing section above. Sections governing ownership,
            disclaimers, liability caps, indemnification, payment obligations,
            and governing law survive termination.
          </p>
        </TrustClause>
      </>
    ),
    id: 'termination',
    title: 'Indemnification and termination',
  },
  {
    body: (
      <>
        <TrustClause title="Governing law">
          <p>
            These Terms are governed by the laws of Belgium, excluding its
            conflict-of-law rules. The United Nations Convention on Contracts
            for the International Sale of Goods (CISG) is expressly excluded.
          </p>
        </TrustClause>
        <TrustClause title="Disputes and jurisdiction">
          <p>
            Before initiating formal litigation, both parties will attempt in
            good faith to resolve any dispute informally for 30 days via{' '}
            <TrustEmail />. Nothing in this clause prevents either party from
            seeking urgent injunctive or interim relief (<em>kort geding</em> /{' '}
            <em>référé</em>) to protect intellectual property or stop
            unauthorized redistribution. Subject to mandatory consumer
            jurisdiction rules where applicable, the Enterprise Courts of
            Brussels (<em>Ondernemingsrechtbank Brussel</em> /{' '}
            <em>Tribunal de l&apos;entreprise de Bruxelles</em>), Belgium have
            exclusive jurisdiction.
          </p>
        </TrustClause>
        <TrustClause title="Severability and contact">
          <p>
            If any provision of these Terms is held unenforceable, the remaining
            provisions remain in full force. For legal, privacy, Enterprise /
            OEM, or billing requests, email <TrustEmail />.
          </p>
        </TrustClause>
      </>
    ),
    id: 'governing-law',
    title: 'Governing law, disputes, and contact',
  },
];
