import Link from 'next/link';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { DOCS_OWNERSHIP_LAYERS } from '@/lib/docs-ownership';
import {
  DOCS_TIER_ACTIONS,
  DOCS_TIER_SCOPE,
  DOCS_TIERS,
  getDocsTier,
} from '@/lib/pricing';
import { cn } from '@/lib/utils';
import { toLinkHref } from '@/lib/withLocale';

import { PlateReleaseLink, REFERENCE_LINK } from './plate-release-link';

import styles from './docs-tiers.module.css';

const [ORG_SCOPE, CODE_RIGHTS] = DOCS_TIER_SCOPE.split(' · ');

export function TierCallout({ tier }: { tier: 'business' | 'pro' }) {
  const { checkout, monthly, name, price } = getDocsTier(tier);
  const [amount, period] = price.split('/');

  return (
    <Card
      className={cn(
        styles.callout,
        'mb-6 gap-0 overflow-hidden border-border/70 p-0 shadow-none md:flex-row'
      )}
    >
      <div className="flex min-w-0 flex-1 flex-col justify-center p-5 sm:p-6">
        <div className="flex items-center gap-2 text-sm font-medium">
          {name}
          {tier === 'business' ? (
            <Badge className="text-muted-foreground" variant="outline">
              Includes Pro
            </Badge>
          ) : null}
        </div>
        <div className="mt-3 flex flex-wrap items-baseline gap-x-3 gap-y-2 tabular-nums">
          <p className="text-3xl leading-none font-semibold tracking-tight">
            {amount}
            <span className="text-base font-medium tracking-normal text-muted-foreground">
              /{period}
            </span>
          </p>
          <p className="text-sm text-muted-foreground">
            ~${monthly}/mo equiv · Annual only, excl. VAT
          </p>
        </div>
        <p className="mt-3 text-sm leading-relaxed text-pretty text-muted-foreground">
          <span className="block">{ORG_SCOPE}</span>
          {CODE_RIGHTS} · <PlateReleaseLink />
        </p>
        <p className="mt-2 text-xs text-muted-foreground">
          Non-refundable once provisioned, with{' '}
          <Link
            className={REFERENCE_LINK}
            href="/docs/license#delivery-refunds-and-revocation"
          >
            two exceptions
          </Link>
          .
        </p>
      </div>
      <div className="grid shrink-0 grid-cols-1 content-center gap-2 border-t border-border/70 bg-muted/30 p-5 sm:grid-cols-2 sm:p-6 md:w-64 md:grid-cols-1 md:border-t-0 md:border-l">
        {DOCS_TIER_ACTIONS[tier].map(({ href, label }, index) => (
          <Button
            key={href}
            asChild
            className="h-10 shadow-none md:h-9"
            variant={index === 0 ? 'default' : 'outline'}
          >
            <Link href={href}>{label}</Link>
          </Button>
        ))}
        <p className="col-span-full text-center text-xs text-balance text-muted-foreground">
          {checkout}
        </p>
      </div>
    </Card>
  );
}

interface SummaryTableRow {
  body: string;
  href: string;
  label: string;
  sublabel: string;
}

function DocsSummaryTable({
  bodyHeading,
  labelHeading,
  rows,
  tabularSublabel = false,
}: {
  bodyHeading: string;
  labelHeading: string;
  rows: readonly SummaryTableRow[];
  tabularSublabel?: boolean;
}) {
  return (
    <div className="mt-6 overflow-hidden rounded-xl border bg-card">
      <Table className="max-sm:block">
        <TableHeader className="max-sm:sr-only">
          <TableRow className="bg-surface hover:bg-surface">
            <TableHead className="w-48 px-4 text-xs text-muted-foreground">
              {labelHeading}
            </TableHead>
            <TableHead className="px-4 text-xs text-muted-foreground">
              {bodyHeading}
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody className="max-sm:block">
          {rows.map(({ body, href, label, sublabel }) => (
            <TableRow key={`${href}:${label}`} className="max-sm:block">
              <TableHead
                className="h-auto px-4 py-3.5 align-top whitespace-normal max-sm:flex max-sm:items-baseline max-sm:justify-between max-sm:gap-4 max-sm:pb-1"
                scope="row"
              >
                <Link
                  className="underline underline-offset-4"
                  href={toLinkHref(href)}
                >
                  {label}
                </Link>
                <span
                  className={cn(
                    'block font-normal text-muted-foreground sm:mt-1',
                    tabularSublabel && 'tabular-nums'
                  )}
                >
                  {sublabel}
                </span>
              </TableHead>
              <TableCell className="px-4 py-3.5 align-top leading-relaxed text-pretty whitespace-normal max-sm:block max-sm:pt-0">
                {body.split(/(`[^`]+`)/gu).map((part) =>
                  part.startsWith('`') && part.endsWith('`') ? (
                    <code
                      key={part}
                      className="rounded-sm border border-border/60 bg-muted/80 px-[0.22rem] py-[0.1rem] font-mono text-[0.8125rem] whitespace-nowrap"
                    >
                      {part.slice(1, -1)}
                    </code>
                  ) : (
                    part
                  )
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

export function OwnershipTable() {
  return (
    <DocsSummaryTable
      bodyHeading="What it owns"
      labelHeading="Layer"
      rows={DOCS_OWNERSHIP_LAYERS.map(({ href, layer, owns, startHere }) => ({
        body: owns,
        href,
        label: layer,
        sublabel: startHere,
      }))}
    />
  );
}

export function TierTable() {
  return (
    <DocsSummaryTable
      bodyHeading="Included"
      labelHeading="Plan"
      rows={DOCS_TIERS.map(({ href, includes, name, price }) => ({
        body: includes,
        href,
        label: name,
        sublabel: price,
      }))}
      tabularSublabel
    />
  );
}
