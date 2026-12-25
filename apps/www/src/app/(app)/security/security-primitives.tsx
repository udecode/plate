import type * as React from 'react';

export const TEXT_LINK =
  'rounded-sm font-medium text-foreground underline decoration-foreground/30 underline-offset-4 outline-none hover:decoration-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50';

export const QUIET_LINK =
  'inline-flex items-center gap-1 rounded-sm text-xs font-medium text-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50 max-sm:min-h-9';

export const MONO_CHIP =
  'inline-flex h-6 items-center rounded-md border bg-muted/40 px-2 font-mono text-xs whitespace-nowrap text-muted-foreground';

export const CELL_LABEL =
  'font-mono text-xs font-medium tracking-wider text-muted-foreground uppercase';

export const STATUS_PILL =
  'inline-flex h-6 items-center gap-1.5 rounded-md border px-2 text-xs font-medium whitespace-nowrap';

export function Code({ children }: { children: React.ReactNode }) {
  return (
    <code className="rounded-sm border border-border/60 bg-muted/80 px-1 py-0.5 font-mono text-[0.8em] [overflow-wrap:anywhere] text-foreground sm:whitespace-nowrap">
      {children}
    </code>
  );
}
