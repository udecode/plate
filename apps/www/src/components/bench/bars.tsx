import type { ReactNode } from 'react';

import { formatValueParts, type Metric } from '@/lib/bench/results';
import { cn } from '@/lib/utils';

export type BarRow = {
  highlight: boolean;
  id: string;
  label: string;
  meta?: ReactNode;
  value: number;
};

export function BenchmarkBars({
  maximum,
  minimum = 0,
  rows,
  size = 'large',
  unit,
}: {
  maximum: number;
  minimum?: number;
  rows: readonly BarRow[];
  size?: 'compact' | 'large';
  unit: Metric['unit'];
}) {
  const range = maximum - minimum;
  // Signed heap deltas need a visible floor on each side of zero.
  const floor = minimum < 0 && maximum > 0 ? 12 : 6;
  const extent = (amount: number) => {
    if (!amount || range <= 0) return 0;
    const ratio = Math.abs(amount) / range;
    return `calc(${6 - floor * ratio}px + ${ratio * 100}%)`;
  };
  const compact = size === 'compact';

  return (
    <dl
      className={cn(
        'tabular-nums',
        compact ? 'space-y-4' : 'space-y-5 sm:space-y-6'
      )}
    >
      {rows.map((row) => {
        const parts = formatValueParts(row.value, unit);
        return (
          <div
            key={row.id}
            className={cn(
              'grid items-center gap-x-3',
              compact
                ? 'grid-cols-[minmax(0,1fr)_7.25rem] gap-y-1'
                : 'grid-cols-[minmax(0,1fr)_7.5rem] gap-y-1.5 sm:grid-cols-[minmax(0,1fr)_9.5rem]'
            )}
          >
            <dt className="col-start-1 row-start-2 flex min-w-0 flex-col gap-0.5 text-xs leading-tight text-muted-foreground">
              <span
                className={cn(
                  'truncate text-sm leading-tight',
                  row.highlight
                    ? 'font-medium text-foreground'
                    : 'font-normal text-foreground/90'
                )}
              >
                {row.label}
              </span>
              {row.meta && <span className="truncate">{row.meta}</span>}
            </dt>
            <dd className="contents">
              <div
                aria-hidden
                className={cn(
                  'relative col-start-1 row-start-1 rounded-[4px] bg-muted ring-1 ring-border/50 ring-inset dark:bg-muted/80',
                  compact ? 'h-2.5' : 'h-3'
                )}
              >
                <div
                  className={cn(
                    'absolute h-full rounded-[4px] transition-[width] duration-300 ease-out motion-reduce:transition-none',
                    row.highlight
                      ? 'bg-chart-3 dark:bg-chart-2'
                      : 'bg-foreground/45'
                  )}
                  style={{
                    left: row.value >= 0 ? extent(minimum) : undefined,
                    right: row.value < 0 ? extent(maximum) : undefined,
                    width: extent(row.value),
                  }}
                />
              </div>
              <span
                className={cn(
                  'col-start-2 row-span-2 row-start-1 self-center text-right whitespace-nowrap',
                  compact ? 'text-xl sm:text-2xl' : 'text-2xl sm:text-3xl',
                  row.highlight
                    ? 'font-semibold text-foreground'
                    : 'font-normal text-muted-foreground'
                )}
              >
                {parts.amount}
                <span
                  className={cn(
                    'ml-1 font-normal text-muted-foreground',
                    compact ? 'text-xs' : 'text-xs sm:text-sm'
                  )}
                >
                  {parts.unit}
                </span>
              </span>
            </dd>
          </div>
        );
      })}
    </dl>
  );
}
