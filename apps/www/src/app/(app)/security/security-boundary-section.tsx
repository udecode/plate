import { ArrowUpRightIcon, CheckIcon } from 'lucide-react';
import Link from 'next/link';
import type * as React from 'react';

import { cn } from '@/lib/utils';

import { BUYER_RECORDS_DETAIL } from './security-facts';
import { CELL_LABEL, STATUS_PILL, TEXT_LINK } from './security-primitives';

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
      detail: BUYER_RECORDS_DETAIL,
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

function StackedLabel({ children }: { children: React.ReactNode }) {
  return (
    <span className={cn(CELL_LABEL, 'mb-1 block sm:hidden')}>{children}</span>
  );
}

export function BoundaryMatrix() {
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
