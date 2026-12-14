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
import { DOCS_TIER_SCOPE, DOCS_TIERS, getDocsTier } from '@/lib/pricing';
import { cn } from '@/lib/utils';

import styles from './docs-tiers.module.css';

export function TierCallout({ tier }: { tier: 'business' | 'pro' }) {
  const { badge, monthly, name, price } = getDocsTier(tier);

  return (
    <Card
      className={cn(
        styles.callout,
        'gap-2 border-border/70 bg-card/50 p-4 shadow-none sm:p-5'
      )}
    >
      <div className="flex items-center gap-2 text-sm font-medium">
        {name}
        <Badge variant="secondary">{badge}</Badge>
      </div>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 tabular-nums">
        <span className="text-2xl font-semibold tracking-tight">{price}</span>
        <span className="text-sm text-muted-foreground">
          ~${monthly}/mo equiv. · Annual only, excl. VAT
        </span>
      </div>
      <p className="text-sm leading-relaxed text-pretty text-muted-foreground">
        {DOCS_TIER_SCOPE}
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button asChild className="max-sm:grow">
          <Link href="/pricing">View pricing</Link>
        </Button>
        <Button asChild className="max-sm:grow" variant="outline">
          <Link href="/docs/pro/installation">Setup &amp; install</Link>
        </Button>
      </div>
    </Card>
  );
}

export function TierTable() {
  return (
    <Table className="mt-4">
      <TableHeader>
        <TableRow>
          <TableHead>Plan</TableHead>
          <TableHead>Included</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {DOCS_TIERS.map(({ href, includes, name, price }) => (
          <TableRow key={href}>
            <TableHead className="py-3 align-top" scope="row">
              <Link className="underline underline-offset-4" href={href}>
                {name}
              </Link>
              <span className="block font-normal text-muted-foreground tabular-nums">
                {price}
              </span>
            </TableHead>
            <TableCell className="py-3 text-pretty whitespace-normal">
              {includes}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
