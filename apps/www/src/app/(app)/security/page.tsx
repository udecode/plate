import {
  ArrowUpRightIcon,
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
import { PLATE_VERIFY_DEMO_PR_URL } from '@/lib/pricing';

const title = 'Security & Procurement Sheet';
const description =
  'One-page printable zero-hosting deployment boundary, what stays in your infra vs api.platejs.org, plate verify license & offline JWT model, SOC 2 scope, UDECODE SRL vendor details, and prepaid $4,990/yr PO invoicing.';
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
    text: 'Zero production hosting: your editor, sync server, database, AI keys, and customer documents stay 100% inside your cloud or VPC.',
  },
  {
    text: 'Honest CI boundary: plate verify runs locally and exchanges only PLATE_VERIFY_KEY at POST /verify/license (72h cached grace; --offline --license-jwt for air-gapped CI).',
  },
  {
    text: 'Verifiable before purchase: inspect a real failing redaction PR, SARIF Code Scanning alert, and zero-key cryptographic proofs on GitHub.',
  },
  {
    text: 'Fast B2B procurement: UDECODE SRL (Belgium, VAT BE0775.660.203) offers $4,990/yr Business via self-serve annual checkout or prepaid annual invoice & PO with zero sales calls.',
  },
];

const BOUNDARY_ROWS = [
  {
    data: 'End-user documents, CRDT sync frames, comments & approvals',
    plateApi: 'Never sent to Plate',
    yourInfra: '100% in your Cloudflare, Vercel, or VPC infra',
  },
  {
    data: 'LLM prompts, AI agent tool calls & model API keys',
    plateApi: 'Never sent to Plate',
    yourInfra: 'Direct BYOK from your server to your model provider',
  },
  {
    data: 'Compliance PDF rendering, watermarks & WORM audit chains',
    plateApi: 'Never sent to Plate',
    yourInfra: 'Zero-network worker + your D1/Postgres/R2 storage',
  },
  {
    data: 'Installed @plate-pro/* & @plate-business/* source modules',
    plateApi: 'Downloaded at install/sync time only (zero runtime calls)',
    yourInfra: 'Copy-owned TypeScript inside your repo (perpetual fallback)',
  },
  {
    data: 'plate verify CI runs (fuzzing, breach probes, SARIF, counterexamples)',
    plateApi:
      'POST /verify/license key exchange only (zero source/docs/findings; 72h cached grace; 0 calls with --offline)',
    yourInfra: 'Runs 100% inside your CI runner or workstation',
  },
  {
    data: 'Buyer account, billing, SHA-256 API key hashes & GitHub seat invites',
    plateApi: 'api.platejs.org (Cloudflare Workers/D1/R2) + Stripe PCI DSS L1',
    yourInfra: 'Managed self-serve at platejs.org/account',
  },
] as const;

const SECTIONS: readonly TrustDocumentSection[] = [
  {
    body: (
      <>
        <p>
          Plate is a zero-hosting, copy-owned editor framework operated by{' '}
          <strong>UDECODE SRL</strong> (Rue du Villageois 69, 1160 Auderghem,
          Brussels, Belgium; RPM Bruxelles / RPR Brussel; Enterprise &amp; VAT{' '}
          <span className="tabular-nums">BE0775.660.203</span>).
        </p>
        <div className="my-4 overflow-x-auto rounded-lg border">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b bg-muted/40">
                <th className="px-3 py-2 font-medium text-foreground">
                  Workload / Data
                </th>
                <th className="px-3 py-2 font-medium text-foreground">
                  Stays in your infra
                </th>
                <th className="px-3 py-2 font-medium text-foreground">
                  Touches api.platejs.org
                </th>
              </tr>
            </thead>
            <tbody>
              {BOUNDARY_ROWS.map((row) => (
                <tr key={row.data} className="border-b last:border-b-0">
                  <td className="px-3 py-2 font-medium text-foreground">
                    {row.data}
                  </td>
                  <td className="px-3 py-2 text-muted-foreground">
                    {row.yourInfra}
                  </td>
                  <td className="px-3 py-2 text-muted-foreground">
                    {row.plateApi}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p>
          Inspect a live public proof before procurement:{' '}
          <a
            className="font-medium underline underline-offset-4"
            href={PLATE_VERIFY_DEMO_PR_URL}
            rel="noreferrer"
            target="_blank"
          >
            udecode/plate-verify-demo PR #1
          </a>{' '}
          shows a real failing wire-redaction and agent-sandbox refactor caught
          in GitHub Code Scanning SARIF, plus zero-key verifiable{' '}
          <code>pae1.</code> audit evidence and byte-stripped Compliance PDF
          attestation artifacts.
        </p>
      </>
    ),
    id: 'zero-hosting-boundary',
    title: 'What stays in your infra vs. what touches api.platejs.org',
  },
  {
    body: (
      <>
        <p>
          <strong>
            Explicitly NOT held: SOC 2 Type II, ISO 27001, HIPAA BAA.
          </strong>{' '}
          UDECODE SRL does not hold a SOC 2 Type II report because Plate is not
          a hosted SaaS data processor for your customer documents. Your
          production editor, sync backend, and AI keys run entirely inside
          infrastructure you already audit. <code>@plate-business/*</code>{' '}
          modules and <code>plate verify</code> CI are self-hosted engineering
          tools and do not constitute legal advice, a HIPAA BAA, or regulatory
          certification.
        </p>
        <p>
          <strong>Held by billing &amp; delivery subprocessors:</strong> Buyer
          accounts, billing records, SHA-256 API key hashes, and private
          registry downloads run on audited infrastructure providers (Stripe PCI
          DSS Level 1, Cloudflare, Vercel, and GitHub).
        </p>
      </>
    ),
    id: 'soc2-scope',
    title: 'Compliance boundary & SOC 2 scope',
  },
  {
    body: (
      <ul>
        <li>
          <strong>
            <code>plate verify</code> online license exchange &amp; outage
            resilience:
          </strong>{' '}
          Default CI runs exchange <code>PLATE_VERIFY_KEY</code> at{' '}
          <code>POST https://api.platejs.org/verify/license</code> (zero source
          code, schemas, documents, or findings transmitted) for a signed
          Ed25519 JWT cached locally under <code>~/.cache/plate-verify</code>{' '}
          (or <code>XDG_CACHE_HOME</code>). Transient <code>5xx</code>/network
          blips fall back to a bounded 72-hour grace window on valid cached JWTs
          so an API hiccup never blocks PR merges. Cached JWTs remain valid
          locally until their short TTL expires (up to 24 hours), after which
          explicit <code>401</code>/<code>403</code> revocations fail closed (
          <code>exit 2</code>).
        </li>
        <li>
          <strong>Air-gapped / VPC offline mode:</strong> Release bundles are
          signed offline with pinned Ed25519 keys (<code>plate-release-v1</code>
          ), and <code>--offline --license-jwt</code> runs with zero outbound
          network calls.
        </li>
        <li>
          <strong>API keys &amp; session hygiene:</strong>{' '}
          <code>pk_plate_*</code> tokens are stored only as SHA-256 hashes;
          authenticated routes enforce strict origin checks,{' '}
          <code>Sec-Fetch-Site</code> guards, and{' '}
          <code>Cache-Control: private, no-store</code>.
        </li>
      </ul>
    ),
    id: 'api-and-delivery',
    title: 'plate verify CI license model & API delivery',
  },
  {
    body: (
      <>
        <p>
          Subprocessors touch only buyer account, billing, artifact-delivery,
          and public evaluation demo traffic (never your self-hosted production
          documents):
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
          <strong>Vendor record:</strong> UDECODE SRL, Rue du Villageois 69,
          1160 Auderghem, Brussels, Belgium. RPM Bruxelles / RPR Brussel. VAT{' '}
          <span className="tabular-nums">BE0775.660.203</span>. Belgian domestic
          B2B invoices support Peppol structured e-invoicing; EU and non-EU
          buyers receive VAT-compliant invoices via Stripe.
        </p>
        <p>
          <strong>
            Business ($4,990/yr, 1 org unlimited devs &amp; own apps):
          </strong>{' '}
          Request a{' '}
          <Link
            className="font-medium underline underline-offset-4"
            href="/pricing#business-invoice"
          >
            Prepaid Annual Invoice &amp; Purchase Order (PO) at $4,990/yr
          </Link>{' '}
          under standard click-through Terms with zero sales calls (access
          provisions once payment clears; self-serve card checkout unlocks at
          v54 GA).
        </p>
        <p>
          <strong>Enterprise / OEM (Custom, async email only):</strong> Net-30
          or wire terms, custom MSA/DPA redlines, security questionnaires, OEM
          redistribution, and multi-entity licensing are handled asynchronously
          via <a href="mailto:zbeyens@udecode.dev">zbeyens@udecode.dev</a>.
          Report security vulnerabilities privately to the same address or via{' '}
          <a href="/.well-known/security.txt" rel="noreferrer" target="_blank">
            /.well-known/security.txt
          </a>
          .
        </p>
      </>
    ),
    id: 'procurement',
    title: 'Vendor summary, prepaid PO invoicing & disclosure',
  },
];

const CROSS_LINKS = [
  {
    href: '/pricing#business-invoice',
    label: 'Prepaid Invoice & PO ($4,990/yr)',
  },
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
            variant="default"
          >
            <Link href="/pricing#business-invoice">
              <FileSpreadsheetIcon aria-hidden className="size-3.5" />
              <span>Prepaid Invoice &amp; PO ($4,990/yr)</span>
            </Link>
          </Button>
          <Button
            asChild
            className="h-8 gap-1.5 px-3 text-xs shadow-none"
            size="sm"
            variant="outline"
          >
            <a href={PLATE_VERIFY_DEMO_PR_URL} rel="noreferrer" target="_blank">
              <span>Live Red PR #1 proof</span>
              <ArrowUpRightIcon aria-hidden className="size-3.5" />
            </a>
          </Button>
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
            <a
              href="/.well-known/security.txt"
              rel="noreferrer"
              target="_blank"
            >
              <ShieldAlertIcon aria-hidden className="size-3.5" />
              <span>Report vulnerability</span>
            </a>
          </Button>
          <TrustPrintButton />
        </>
      }
      badgeIcon="shield"
      badgeLabel="1-Page Zero-Hosting & Procurement Sheet"
      crossLinks={CROSS_LINKS}
      crossLinksLabel="Related trust and procurement links"
      lastUpdated="December 17, 2026"
      sections={SECTIONS}
      summaryHeading="CISO 60-second summary"
      summaryHeadingId="security-summary-heading"
      summaryItems={SUMMARY}
      title={title}
    />
  );
}
