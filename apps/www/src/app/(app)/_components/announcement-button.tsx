import { ArrowRightIcon } from 'lucide-react';
import Link from 'next/link';
import * as React from 'react';

import { Badge } from '@/components/ui/badge';

export function AnnouncementButton({
  href = '/docs',
  label = 'Plate v2 · Plite engine, real-time sync & AI',
}: {
  href?: string;
  label?: string;
}) {
  return (
    <Badge
      asChild
      variant="outline"
      className="mb-2 h-6 gap-1.5 border-border/80 bg-background px-2.5 text-muted-foreground transition-colors hover:text-foreground"
    >
      <Link href={{ pathname: href }}>
        <span className="size-1.5 rounded-full bg-foreground/70" />
        {label}
        <ArrowRightIcon />
      </Link>
    </Badge>
  );
}
