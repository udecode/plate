import { ArrowRightIcon } from 'lucide-react';
import Link from 'next/link';
import * as React from 'react';

import { Badge } from '@/components/ui/badge';

export function AnnouncementButton({
  href,
  label,
}: {
  href: string;
  label: string;
}) {
  return (
    <Badge
      asChild
      variant="outline"
      className="mb-2 h-6 max-w-full gap-1.5 border-border/80 bg-background px-2.5 text-muted-foreground transition-colors hover:text-foreground pointer-coarse:h-auto pointer-coarse:min-h-9 pointer-coarse:px-3"
    >
      <Link href={{ pathname: href }}>
        <span className="size-1.5 shrink-0 rounded-full bg-cyan-500 dark:bg-cyan-300" />
        <span className="truncate">{label}</span>
        <ArrowRightIcon className="shrink-0" />
      </Link>
    </Badge>
  );
}
