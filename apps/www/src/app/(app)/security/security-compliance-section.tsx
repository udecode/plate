import { XIcon } from 'lucide-react';
import type * as React from 'react';

import { HAIRLINE_GRID } from '@/components/trust-document-layout';
import { TRUST_SUBPROCESSORS } from '@/lib/trust-subprocessors';
import { cn } from '@/lib/utils';

import { STRIPE_SUBPROCESSOR_SCOPE } from './security-facts';
import { Code, TEXT_LINK } from './security-primitives';

const NOT_HELD = ['SOC 2 Type II', 'ISO 27001', 'HIPAA BAA'] as const;

const SUBPROCESSOR_ROLES = [
  { name: 'Stripe', scope: STRIPE_SUBPROCESSOR_SCOPE },
  { name: 'Cloudflare', scope: 'Buyer API, data & pack storage' },
  { name: 'Vercel', scope: 'platejs.org hosting' },
  { name: 'GitHub', scope: 'Sign-in and private repo delivery' },
] as const;

export function ComplianceScope() {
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
          <p className="mt-3 border-t pt-3 text-[13px] leading-5 text-pretty text-foreground/75">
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
                <span className="text-foreground/75">
                  <span className="font-medium text-foreground">
                    {vendor.name}
                  </span>
                  : {vendor.scope}
                </span>
              </li>
            ))}
          </ul>
          <div className="mt-auto pt-3">
            <p className="border-t pt-3 text-[13px] leading-5 text-foreground/75 tabular-nums">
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
      <p className="text-[13px] leading-5 text-foreground/75">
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

export function DeliverySpecs() {
  return (
    <ol className="divide-y overflow-hidden rounded-xl border bg-card">
      {DELIVERY_SPECS.map((spec) => (
        <li
          key={spec.title}
          className="grid gap-x-6 gap-y-3 p-4 sm:grid-cols-[minmax(0,1fr)_11.5rem] md:p-5 print:break-inside-avoid"
        >
          <div className="min-w-0">
            <h3 className="font-semibold text-foreground">{spec.title}</h3>
            <p className="mt-1.5 text-[13px] leading-6 text-pretty text-foreground/75">
              {spec.body}
            </p>
          </div>
          <dl className="divide-y self-stretch text-xs max-sm:rounded-lg max-sm:border max-sm:bg-muted/40 max-sm:px-3 sm:border-l sm:pl-5 sm:*:first:pt-0.5">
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
