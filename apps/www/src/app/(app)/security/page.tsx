import {
  FileCheck2Icon,
  FileSpreadsheetIcon,
  ShieldAlertIcon,
} from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';

import { TrustPrintButton } from '@/components/trust-document-chrome';
import {
  type TrustDocumentSection,
  TrustDocumentLayout,
  TrustSubprocessorsTable,
  type TrustSummaryItem,
} from '@/components/trust-document-layout';
import { Button } from '@/components/ui/button';
import { siteConfig } from '@/config/site';
import { createOgImageUrl } from '@/lib/og-signature';

const title = 'Security';
const description =
  'Plate security architecture, zero-hosting deployment boundary, SOC 2 scope, subprocessors, offline CI verification, and vulnerability disclosure for platejs.org and api.platejs.org.';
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

const SUMMARY: readonly TrustSummaryItem[] = [
  {
    text: 'Plate never hosts your production editor servers or collaboration backends.',
  },
  {
    text: 'Plate never stores, reads, or trains AI models on your customer documents.',
  },
  {
    text: 'Paid Pro slices, Business security modules, and plate verify CI run inside your infrastructure.',
  },
  {
    text: 'API keys are stored as SHA-256 hashes only; Stripe handles all payment card data.',
  },
];

const SECTIONS: readonly TrustDocumentSection[] = [
  {
    body: (
      <>
        <p>
          Plate is a zero-hosting, copy-owned editor framework operated by{' '}
          <strong>UDECODE SRL</strong> (Rue du Villageois 69, 1160 Auderghem,
          Brussels, Belgium; RPM Bruxelles / RPR Brussel; VAT{' '}
          <span className="tabular-nums">BE0775.660.203</span>).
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
          <strong>No SOC 2 Type II report on Plate software:</strong> UDECODE
          SRL does not hold a SOC 2 Type II report because Plate does not
          operate as a hosted SaaS data processor for your customer documents.
          All runtime editor code, collaboration servers, and AI calls execute
          inside your own cloud account or VPC, so your production compliance
          boundary stays inside infrastructure you already audit.
        </p>
        <p>
          For commercial buyer accounts, billing, and artifact delivery on
          api.platejs.org, Plate stores only buyer identity, billing metadata,
          SHA-256 API key hashes, and download records on audited infrastructure
          providers (Stripe PCI DSS Level 1, Cloudflare, Vercel, and GitHub). If
          your procurement review requires a written architecture attestation or
          security questionnaire response, email{' '}
          <a href="mailto:zbeyens@udecode.dev?subject=Plate%20Security%20Questionnaire">
            zbeyens@udecode.dev
          </a>
          .
        </p>
      </>
    ),
    id: 'soc2-scope',
    title: 'Zero-hosting model vs. SOC 2 scope',
  },
  {
    body: (
      <>
        <p>
          Public documentation and pricing pages on platejs.org run on Vercel
          with cookieless Cloudflare Web Analytics and no customer database
          queries.
        </p>
        <p>
          Authenticated account management, Stripe checkout, organization API
          keys, private registry downloads, and GitHub organization seat
          invitations run exclusively on api.platejs.org (Cloudflare Workers,
          D1, and R2).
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
        <TrustSubprocessorsTable />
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
          <code>plitejs</code>, platejs.org, or api.platejs.org, report it
          privately to{' '}
          <a href="mailto:zbeyens@udecode.dev">zbeyens@udecode.dev</a>.
        </p>
        <p>
          Machine-readable contact details are published at{' '}
          <a href="/.well-known/security.txt" rel="noreferrer" target="_blank">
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

const CROSS_LINKS = [
  { href: '/privacy', label: 'Privacy Policy' },
  { href: '/terms', label: 'Terms of Service' },
  { href: '/docs/license', label: 'Commercial License' },
  { href: '/pricing', label: 'Pricing' },
] as const;

export default function SecurityPage() {
  return (
    <TrustDocumentLayout
      actions={
        <>
          <Button
            asChild
            className="h-8 gap-1.5 px-3 text-xs shadow-none"
            size="sm"
            variant="outline"
          >
            <a href="mailto:zbeyens@udecode.dev?subject=Plate%20DPA%20Request">
              <FileCheck2Icon aria-hidden className="size-3.5" />
              <span>Request DPA</span>
            </a>
          </Button>
          <Button
            asChild
            className="h-8 gap-1.5 px-3 text-xs shadow-none"
            size="sm"
            variant="outline"
          >
            <a href="mailto:zbeyens@udecode.dev?subject=Plate%20Security%20Questionnaire">
              <FileSpreadsheetIcon aria-hidden className="size-3.5" />
              <span>Security questionnaire</span>
            </a>
          </Button>
          <Button
            asChild
            className="h-8 gap-1.5 px-3 text-xs shadow-none"
            size="sm"
            variant="outline"
          >
            <a
              href="/.well-known/security.txt"
              rel="noreferrer"
              target="_blank"
            >
              <ShieldAlertIcon aria-hidden className="size-3.5" />
              <span>Report a vulnerability</span>
            </a>
          </Button>
          <TrustPrintButton />
        </>
      }
      badgeIcon="shield"
      badgeLabel="Trust & Security"
      crossLinks={CROSS_LINKS}
      crossLinksLabel="Related trust and legal pages"
      lastUpdated="December 9, 2026"
      sections={SECTIONS}
      summaryHeading="At a glance"
      summaryHeadingId="security-summary-heading"
      summaryItems={SUMMARY}
      title={title}
    />
  );
}
