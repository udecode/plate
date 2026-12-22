import {
  ArrowRightIcon,
  ArrowUpRightIcon,
  CheckIcon,
  XIcon,
} from 'lucide-react';
import Link from 'next/link';
import type * as React from 'react';

import {
  BUSINESS_CANARY_COUNT,
  BUSINESS_MODULE_COUNT,
  BUSINESS_VERIFY_SUITE_COUNT,
  BUSINESS_VERIFY_SUITES,
} from '@/app/(app)/account/account-catalog-business';
import {
  type TrustDocumentSection,
  TrustSubprocessorsTable,
} from '@/components/trust-document-layout';
import { PLATE_SALES_EMAIL, PLATE_VERIFY_DEMO_PR_URL } from '@/lib/pricing';
import { TRUST_SUBPROCESSORS } from '@/lib/trust-subprocessors';
import { cn } from '@/lib/utils';
import { toLinkHref } from '@/lib/withLocale';

import {
  BUSINESS_PRICE,
  CHECK_GROUPS,
  CHECKOUT_COPY,
  INVOICE_HREF,
  SECURITY_PACKS,
  VAT_NUMBER,
} from './security-facts';

// Browsers drop backgrounds when printing, so the 1px gaps lose their color.
// Cell outlines draw the same hairlines on paper.
const HAIRLINES =
  'grid gap-px bg-border print:*:outline print:*:outline-border';

export const HAIRLINE_GRID = cn(
  HAIRLINES,
  'overflow-hidden rounded-xl border print:break-inside-avoid'
);

const TEXT_LINK =
  'rounded-sm font-medium text-foreground underline decoration-foreground/30 underline-offset-4 outline-none hover:decoration-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50';

const QUIET_LINK =
  'inline-flex items-center gap-1 rounded-sm text-xs font-medium text-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50 max-sm:min-h-9';

const MONO_CHIP =
  'inline-flex h-6 items-center rounded-md border bg-muted/40 px-2 font-mono text-xs whitespace-nowrap text-muted-foreground';

const CELL_LABEL =
  'font-mono text-xs font-medium tracking-wider text-muted-foreground uppercase';

function Code({ children }: { children: React.ReactNode }) {
  return (
    <code className="rounded-sm border border-border/60 bg-muted/80 px-1 py-0.5 font-mono text-[0.8em] [overflow-wrap:anywhere] text-foreground sm:whitespace-nowrap">
      {children}
    </code>
  );
}

type BoundaryRow = {
  data: string;
  sentToPlate: { detail: string; scope: string } | null;
  yourInfra: React.ReactNode;
};

const BOUNDARY_ROWS: readonly BoundaryRow[] = [
  {
    data: 'Documents, sync frames, comments & approvals',
    sentToPlate: null,
    yourInfra: 'Your Cloudflare, Vercel, or VPC.',
  },
  {
    data: 'LLM prompts, agent tool calls & model API keys',
    sentToPlate: null,
    yourInfra: 'Direct from your server to your model provider (BYOK).',
  },
  {
    data: 'Compliance PDF rendering & audit logs',
    sentToPlate: null,
    yourInfra: 'Zero-network worker plus your D1, Postgres, or R2.',
  },
  {
    data: 'Installed Pro & Business source packs',
    sentToPlate: {
      detail: 'Source downloads only. The installed code never calls back.',
      scope: 'Install & sync only',
    },
    yourInfra: 'Copy-owned TypeScript in your repo, yours to keep on cancel.',
  },
  {
    data: 'plate verify CI runs',
    sentToPlate: {
      detail:
        'Returns a license JWT and the signed CLI bundle. Source, documents, and findings stay with you.',
      scope: 'License key only',
    },
    yourInfra: (
      <>
        Your CI runner or workstation. Zero calls with{' '}
        <span className="whitespace-nowrap">--offline</span>.
      </>
    ),
  },
  {
    data: 'Buyer account, billing, API key hashes & GitHub invites',
    sentToPlate: {
      detail:
        'Cloudflare Workers, D1, and R2. Stripe (PCI DSS Level 1) handles cards.',
      scope: 'Buyer records',
    },
    yourInfra: (
      <>
        Nothing to host. Manage it at{' '}
        <Link className={TEXT_LINK} href="/account">
          /account
        </Link>
        .
      </>
    ),
  },
];

const STATUS_PILL =
  'inline-flex h-6 items-center gap-1.5 rounded-md border px-2 text-xs font-medium whitespace-nowrap';

function StackedLabel({ children }: { children: React.ReactNode }) {
  return (
    <span className={cn(CELL_LABEL, 'mb-1 block sm:hidden')}>{children}</span>
  );
}

function BoundaryMatrix() {
  return (
    <div className="overflow-hidden rounded-xl border bg-card">
      <table className="w-full border-collapse text-left text-[13px] leading-5 max-sm:block">
        <thead className="border-b bg-muted/40 text-xs max-sm:sr-only">
          <tr>
            <th className="w-[31%] px-4 py-2.5 font-medium" scope="col">
              Workload / Data
            </th>
            <th className="w-[31%] px-4 py-2.5 font-medium" scope="col">
              Stays in your infra
            </th>
            <th className="px-4 py-2.5 font-medium" scope="col">
              Touches api.platejs.org
            </th>
          </tr>
        </thead>
        <tbody className="divide-y max-sm:block">
          {BOUNDARY_ROWS.map((row) => (
            <tr
              key={row.data}
              className="align-top max-sm:grid max-sm:gap-3 max-sm:p-4 sm:*:px-4 sm:*:py-3 print:break-inside-avoid"
            >
              <th
                className="font-medium text-foreground max-sm:text-sm"
                scope="row"
              >
                {row.data}
              </th>
              <td className="text-muted-foreground">
                <StackedLabel>Your infra</StackedLabel>
                {row.yourInfra}
              </td>
              <td className="text-muted-foreground">
                <StackedLabel>api.platejs.org</StackedLabel>
                {row.sentToPlate ? (
                  <>
                    <span
                      className={cn(STATUS_PILL, 'bg-muted/40 text-foreground')}
                    >
                      <ArrowUpRightIcon aria-hidden className="size-3" />
                      {row.sentToPlate.scope}
                    </span>
                    <span className="mt-1.5 block">
                      {row.sentToPlate.detail}
                    </span>
                  </>
                ) : (
                  <span
                    className={cn(
                      STATUS_PILL,
                      'border-emerald-600/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 dark:print:text-emerald-700'
                    )}
                  >
                    <CheckIcon aria-hidden className="size-3" />
                    Never sent to Plate
                  </span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function PacksAndChecks() {
  return (
    <>
      <p>
        Business ships {BUSINESS_MODULE_COUNT} TypeScript packs that run on your
        servers. <Code>plate verify</Code> then tests your policy in your own
        CI. Each check pairs an action that must succeed with an attack that
        must fail, and every run reports what it executed and what it skipped.
      </p>

      <ul className={cn(HAIRLINE_GRID, 'sm:grid-cols-2')}>
        {SECURITY_PACKS.map((pack) => (
          <li key={pack.name} className="flex min-w-0 bg-card">
            <Link
              className="group flex min-w-0 flex-1 flex-col p-4 transition-colors outline-none hover:bg-muted/40 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset"
              href={toLinkHref(pack.href)}
              prefetch={false}
            >
              <span className="flex items-center justify-between gap-2 font-semibold text-foreground">
                {pack.title}
                <ArrowRightIcon
                  aria-hidden
                  className="size-3.5 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground print:hidden"
                />
              </span>
              <span className="mt-0.5 truncate font-mono text-xs text-muted-foreground">
                {pack.name}
              </span>
              <span className="mt-2 text-[13px] leading-5 text-pretty text-muted-foreground">
                {pack.summary}
              </span>
            </Link>
          </li>
        ))}
      </ul>

      <div className="overflow-hidden rounded-xl border bg-card print:break-inside-avoid">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b bg-muted/40 px-4 py-2.5 text-xs">
          <h3 className="font-medium text-foreground tabular-nums">
            {BUSINESS_CANARY_COUNT} available checks
          </h3>
          <Link
            className={cn(QUIET_LINK, 'max-sm:min-h-0')}
            href={toLinkHref(
              `/docs/business/verify#complete-${BUSINESS_CANARY_COUNT}-check-coverage-table`
            )}
          >
            Full coverage table
            <ArrowRightIcon aria-hidden className="size-3" />
          </Link>
        </div>
        <dl
          className={cn(
            HAIRLINES,
            'grid-cols-2 lg:grid-cols-4 print:grid-cols-4'
          )}
        >
          {CHECK_GROUPS.map((group) => (
            <div key={group.id} className="flex min-w-0 flex-col bg-card p-4">
              <dt className="order-2 mt-1 text-[13px] font-medium text-foreground">
                {group.label}
              </dt>
              <dd className="order-1 text-2xl font-semibold tracking-tight text-foreground tabular-nums">
                {group.count}
              </dd>
              <dd className="order-3 mt-0.5 text-xs leading-relaxed text-pretty text-muted-foreground">
                {group.detail}
              </dd>
            </div>
          ))}
        </dl>
        <div className="flex flex-col gap-2 border-t px-4 py-3 sm:flex-row sm:items-center sm:gap-4">
          <p className="shrink-0 text-xs font-medium text-foreground tabular-nums">
            {BUSINESS_VERIFY_SUITE_COUNT} suites
          </p>
          <ul className="flex flex-wrap gap-1.5">
            {BUSINESS_VERIFY_SUITES.map((suite) => (
              <li key={suite} className={MONO_CHIP}>
                {suite}
              </li>
            ))}
          </ul>
        </div>
      </div>

      <p>
        See it fail before you buy.{' '}
        <a
          className={TEXT_LINK}
          href={PLATE_VERIFY_DEMO_PR_URL}
          rel="noreferrer"
          target="_blank"
        >
          udecode/plate-verify-demo PR #1
        </a>{' '}
        is a small refactor that leaks redacted text and lets an agent write
        directly. <Code>plate verify</Code> turns the check red and files both
        findings in GitHub Code Scanning. The same repo holds signed
        tamper-evident audit evidence and a redacted Compliance PDF you can
        verify locally without an API key.
      </p>
    </>
  );
}

const NOT_HELD = ['SOC 2 Type II', 'ISO 27001', 'HIPAA BAA'] as const;

const SUBPROCESSOR_ROLES = [
  { name: 'Stripe', scope: 'Card payments, PCI DSS Level 1' },
  { name: 'Cloudflare', scope: 'Buyer API, data & pack storage' },
  { name: 'Vercel', scope: 'platejs.org hosting' },
  { name: 'GitHub', scope: 'Sign-in and private repo delivery' },
] as const;

function ComplianceScope() {
  return (
    <>
      <div className={cn(HAIRLINE_GRID, 'sm:grid-cols-2')}>
        <div className="bg-card p-4 md:p-5">
          <h3 className="font-semibold text-foreground">
            Explicitly NOT held by UDECODE SRL
          </h3>
          <ul className="mt-3 space-y-2 text-[13px] leading-5">
            {NOT_HELD.map((name) => (
              <li key={name} className="flex items-start gap-2">
                <XIcon
                  aria-hidden
                  className="mt-0.75 size-3.5 shrink-0 text-muted-foreground"
                  strokeWidth={2.5}
                />
                <span className="font-medium text-foreground">{name}</span>
              </li>
            ))}
          </ul>
          <p className="mt-3 border-t pt-3 text-[13px] leading-5 text-pretty text-muted-foreground">
            Plate is not a hosted processor for your customer documents. The
            editor, sync backend, and AI keys run in infrastructure you already
            audit.
          </p>
        </div>
        <div className="flex flex-col bg-card p-4 md:p-5">
          <h3 className="font-semibold text-foreground">
            What our subprocessors handle
          </h3>
          <ul className="mt-3 space-y-2 text-[13px] leading-5">
            {SUBPROCESSOR_ROLES.map((vendor) => (
              <li key={vendor.name} className="flex items-start gap-2.5">
                <span
                  aria-hidden
                  className="mt-2 size-1.5 shrink-0 rounded-full bg-muted-foreground/60"
                />
                <span className="text-muted-foreground">
                  <span className="font-medium text-foreground">
                    {vendor.name}
                  </span>
                  : {vendor.scope}
                </span>
              </li>
            ))}
          </ul>
          <div className="mt-auto pt-3">
            <p className="border-t pt-3 text-[13px] leading-5 text-muted-foreground tabular-nums">
              All {TRUST_SUBPROCESSORS.length} vendors and their transfer
              regions are listed under{' '}
              <a className={TEXT_LINK} href="#subprocessors">
                Subprocessors
              </a>
              .
            </p>
          </div>
        </div>
      </div>
      <p className="text-[13px] leading-5 text-muted-foreground">
        The packs and <Code>plate verify</Code> are self-hosted engineering
        tools. They are not legal advice, a HIPAA BAA, or a regulatory
        certification.
      </p>
    </>
  );
}

const DELIVERY_SPECS: ReadonlyArray<{
  body: React.ReactNode;
  facts: ReadonlyArray<{ label: string; value: string }>;
  title: string;
}> = [
  {
    body: (
      <>
        Runs send <Code>PLATE_VERIFY_KEY</Code> to{' '}
        <Code>POST https://api.platejs.org/verify/license</Code> and cache the
        signed Ed25519 JWT in <Code>~/.cache/plate-verify</Code> or under{' '}
        <Code>XDG_CACHE_HOME</Code>. If the JWT expires during an API outage (
        <Code>5xx</Code> or network error), the license check keeps passing for
        up to 72 hours. A <Code>401</Code> or <Code>403</Code> at refresh fails
        closed.
      </>
    ),
    facts: [
      { label: 'JWT lifetime', value: '24h' },
      { label: 'Outage grace', value: '72h' },
      { label: 'Revoked key', value: 'exit 2' },
    ],
    title: 'Online license exchange',
  },
  {
    body: (
      <>
        <Code>--offline --license-jwt</Code> checks the license against pinned
        Ed25519 keys on your machine. The release bundle is signed with{' '}
        <Code>plate-release-v1</Code> and must be installed or cached before you
        cut the network. Air-gapped delivery is an Enterprise option.
      </>
    ),
    facts: [
      { label: 'Outbound calls', value: '0' },
      { label: 'Signature', value: 'Ed25519' },
    ],
    title: 'Air-gapped / VPC offline mode',
  },
  {
    body: (
      <>
        <Code>pk_plate_*</Code> tokens are stored only as SHA-256 hashes.
        Signed-in routes check the request origin and{' '}
        <Code>Sec-Fetch-Site</Code>, and respond with{' '}
        <Code>Cache-Control: private, no-store</Code>.
      </>
    ),
    facts: [
      { label: 'Key storage', value: 'SHA-256' },
      { label: 'Caching', value: 'no-store' },
    ],
    title: 'API keys & session hygiene',
  },
];

function DeliverySpecs() {
  return (
    <ol className="divide-y overflow-hidden rounded-xl border bg-card">
      {DELIVERY_SPECS.map((spec) => (
        <li
          key={spec.title}
          className="grid gap-x-6 gap-y-3 p-4 sm:grid-cols-[minmax(0,1fr)_10.5rem] md:p-5 print:break-inside-avoid"
        >
          <div className="min-w-0">
            <h3 className="font-semibold text-foreground">{spec.title}</h3>
            <p className="mt-1.5 text-[13px] leading-6 text-pretty text-muted-foreground">
              {spec.body}
            </p>
          </div>
          <dl className="divide-y self-start text-xs max-sm:border-t sm:*:first:pt-0.5">
            {spec.facts.map((fact) => (
              <div
                key={fact.label}
                className="flex items-baseline justify-between gap-3 py-2"
              >
                <dt className="text-muted-foreground">{fact.label}</dt>
                <dd className="font-mono font-medium text-foreground tabular-nums">
                  {fact.value}
                </dd>
              </div>
            ))}
          </dl>
        </li>
      ))}
    </ol>
  );
}

const VENDOR_RECORD = [
  { label: 'Legal entity', value: 'UDECODE SRL' },
  {
    label: 'Registered office',
    value: 'Rue du Villageois 69, 1160 Auderghem, Brussels, Belgium',
  },
  { label: 'Register', value: 'RPM Bruxelles / RPR Brussel' },
  { label: 'Enterprise & VAT', value: VAT_NUMBER },
  {
    label: 'Invoices',
    value:
      'Peppol e-invoices for Belgian domestic B2B. VAT-compliant invoices via Stripe for EU and non-EU buyers.',
  },
] as const;

function VendorRecord() {
  return (
    <>
      <dl className="divide-y overflow-hidden rounded-xl border bg-card text-[13px] leading-5 print:break-inside-avoid">
        {VENDOR_RECORD.map((row) => (
          <div
            key={row.label}
            className="grid gap-x-6 gap-y-0.5 px-4 py-3 sm:grid-cols-[10rem_minmax(0,1fr)] md:px-5"
          >
            <dt className="text-muted-foreground">{row.label}</dt>
            <dd className="font-medium text-pretty text-foreground tabular-nums">
              {row.value}
            </dd>
          </div>
        ))}
      </dl>

      <div className={cn(HAIRLINE_GRID, 'sm:grid-cols-2')}>
        <div className="flex flex-col bg-card p-4 md:p-5">
          <h3 className="flex items-baseline justify-between gap-3 font-semibold text-foreground">
            Business
            <span className="tabular-nums">{BUSINESS_PRICE}</span>
          </h3>
          <p className="mt-0.5 text-xs text-muted-foreground">
            1 org, unlimited devs &amp; own apps, excl. VAT
          </p>
          <p className="mt-2.5 text-[13px] leading-5 text-pretty text-muted-foreground tabular-nums">
            {CHECKOUT_COPY}
          </p>
          <div className="mt-auto flex flex-wrap items-center gap-x-4 gap-y-1 pt-3 print:hidden">
            <Link className={QUIET_LINK} href={toLinkHref(INVOICE_HREF)}>
              Request a prepaid invoice
              <ArrowRightIcon aria-hidden className="size-3" />
            </Link>
            <Link className={QUIET_LINK} href="/pricing">
              Compare plans
              <ArrowRightIcon aria-hidden className="size-3" />
            </Link>
          </div>
        </div>
        <div className="flex flex-col bg-card p-4 md:p-5">
          <h3 className="flex items-baseline justify-between gap-3 font-semibold text-foreground">
            Enterprise / OEM
            <span>Custom</span>
          </h3>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Async written quote · optional 15-min diligence call
          </p>
          <p className="mt-2.5 text-[13px] leading-5 text-pretty text-muted-foreground">
            Net-30 or wire terms, MSA and DPA redlines, security questionnaires,
            air-gapped CI delivery, OEM redistribution, and multi-entity
            licensing.
          </p>
          <div className="mt-auto pt-3">
            <a className={QUIET_LINK} href={`mailto:${PLATE_SALES_EMAIL}`}>
              {PLATE_SALES_EMAIL}
              <ArrowUpRightIcon aria-hidden className="size-3" />
            </a>
          </div>
        </div>
      </div>

      <p>
        <strong className="font-semibold text-foreground">
          Found a vulnerability?
        </strong>{' '}
        Report it privately to{' '}
        <a className={TEXT_LINK} href={`mailto:${PLATE_SALES_EMAIL}`}>
          {PLATE_SALES_EMAIL}
        </a>{' '}
        or through{' '}
        <a
          className={TEXT_LINK}
          href="/.well-known/security.txt"
          rel="noreferrer"
          target="_blank"
        >
          /.well-known/security.txt
        </a>
        .
      </p>
    </>
  );
}

export const SECURITY_SECTIONS: readonly TrustDocumentSection[] = [
  {
    body: <BoundaryMatrix />,
    id: 'zero-hosting-boundary',
    title: 'What stays in your infra vs. api.platejs.org',
  },
  {
    body: <PacksAndChecks />,
    id: 'security-packs',
    title: `Business security packs & ${BUSINESS_CANARY_COUNT}-check CI proof`,
  },
  {
    body: <ComplianceScope />,
    id: 'soc2-scope',
    title: 'Compliance boundary & SOC 2 scope',
  },
  {
    body: <DeliverySpecs />,
    id: 'api-and-delivery',
    title: 'plate verify CI license model & API delivery',
  },
  {
    body: (
      <>
        <p>
          These vendors handle buyer accounts, billing, pack delivery, and
          public demos. We never send them your self-hosted production
          documents.
        </p>
        <TrustSubprocessorsTable />
      </>
    ),
    id: 'subprocessors',
    title: 'Subprocessors',
  },
  {
    body: <VendorRecord />,
    id: 'procurement',
    title: 'Vendor record, prepaid PO invoicing & disclosure',
  },
];
