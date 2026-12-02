import { CheckIcon, CircleIcon, GitBranchIcon } from 'lucide-react';
import type * as React from 'react';

import { cn } from '@/lib/utils';

function Bar({ className }: { className?: string }) {
  return (
    <div className={cn('h-1.5 rounded-full bg-foreground/10', className)} />
  );
}

function Sheet({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'absolute inset-x-6 top-5 bottom-0 rounded-t-md border border-b-0 bg-background p-3 shadow-xs',
        className
      )}
    >
      {children}
    </div>
  );
}

function Chip({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-sm border bg-muted/60 px-1 py-px font-mono text-xs leading-none text-foreground/80',
        className
      )}
    >
      {children}
    </span>
  );
}

const DOT_GRID = {
  backgroundImage: 'radial-gradient(var(--border) 1px, transparent 1px)',
  backgroundSize: '10px 10px',
};

export function BlockSpecimen({ name }: { name: string }) {
  switch (name) {
    case 'approvals': {
      return (
        <Sheet>
          <div className="mb-3 flex items-center justify-between">
            <Bar className="w-1/3 bg-foreground/20" />
            <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-1.5 text-xs text-emerald-700 dark:text-emerald-400">
              Verified
            </span>
          </div>
          <div className="flex flex-col gap-1.5">
            {(
              [
                ['Legal', true],
                ['Security', true],
                ['Finance', false],
              ] as const
            ).map(([team, approved]) => (
              <div
                key={team}
                className="flex items-center justify-between rounded-sm border px-2 py-1 text-xs text-muted-foreground"
              >
                {team}
                {approved ? (
                  <CheckIcon className="size-3 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <CircleIcon className="size-2.5" />
                )}
              </div>
            ))}
          </div>
        </Sheet>
      );
    }
    case 'board-workspace': {
      return (
        <div
          className="absolute inset-x-6 top-5 bottom-0 rounded-t-md border border-b-0 bg-background"
          style={DOT_GRID}
        >
          <span className="absolute top-5 left-6 h-9 w-14 rounded-sm border bg-amber-200/70 dark:bg-amber-400/25" />
          <span className="absolute top-4 right-10 size-10 rounded-full border-2 border-foreground/40" />
          <span className="absolute bottom-5 left-1/2 h-7 w-16 -translate-x-1/2 rounded-md border bg-sky-500/15" />
          <span className="absolute top-[42px] left-[84px] h-px w-16 -rotate-6 bg-foreground/40" />
        </div>
      );
    }
    case 'change-requests': {
      return (
        <Sheet>
          <div className="flex flex-col gap-2 text-xs leading-relaxed text-muted-foreground">
            <p>
              Payment is due within{' '}
              <span className="text-red-600 line-through decoration-red-500/70 dark:text-red-400">
                60
              </span>{' '}
              <span className="rounded-sm bg-emerald-500/10 text-emerald-700 underline decoration-emerald-500/60 dark:text-emerald-400">
                30
              </span>{' '}
              days.
            </p>
            <Bar className="w-11/12" />
            <Bar className="w-3/4" />
          </div>
          <div className="absolute right-3 bottom-3 flex items-center gap-1 text-xs text-muted-foreground">
            <Chip>.docx</Chip>2 changes
          </div>
        </Sheet>
      );
    }
    case 'citations': {
      return (
        <Sheet>
          <p className="text-xs leading-relaxed text-muted-foreground">
            Pagination survives export
            <sup className="ml-0.5 text-sky-600 dark:text-sky-400">[1]</sup> and
            round-trips cleanly
            <sup className="ml-0.5 text-sky-600 dark:text-sky-400">[2]</sup>.
          </p>
          <div className="mt-3 flex flex-col gap-1.5 border-t pt-2">
            {['Knuth 1984', 'Lamport 1994'].map((ref, index) => (
              <div
                key={ref}
                className="flex items-center gap-1.5 text-xs text-muted-foreground"
              >
                <span className="font-mono text-sky-600 dark:text-sky-400">
                  {index + 1}
                </span>
                {ref}
              </div>
            ))}
          </div>
        </Sheet>
      );
    }
    case 'context-chips': {
      return (
        <div className="absolute inset-x-6 top-1/2 -translate-y-1/2 rounded-lg border bg-background p-3 shadow-xs">
          <p className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
            Summarize <Chip>@Q3 roadmap</Chip> against <Chip>@Linear</Chip>
          </p>
          <div className="mt-3 flex items-center justify-between">
            <Chip className="text-muted-foreground">/summarize</Chip>
            <span className="size-5 rounded-md bg-foreground" />
          </div>
        </div>
      );
    }
    case 'database-block': {
      return (
        <Sheet className="p-0">
          <div className="grid grid-cols-[1.4fr_1fr_0.8fr] text-xs text-muted-foreground">
            {['Name', 'Status', 'Total'].map((header) => (
              <span key={header} className="border-b px-2 py-1 font-medium">
                {header}
              </span>
            ))}
            {(
              [
                ['Acme', 'Won', '12.40'],
                ['Globex', 'Open', '8.15'],
                ['Initech', 'Won', '3.90'],
              ] as const
            ).map(([company, status, total]) => (
              <div key={company} className="contents">
                <span className="border-b px-2 py-1">{company}</span>
                <span className="border-b px-2 py-1">
                  <span
                    className={cn(
                      'rounded-sm px-1',
                      status === 'Won'
                        ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                        : 'bg-foreground/5'
                    )}
                  >
                    {status}
                  </span>
                </span>
                <span className="border-b px-2 py-1 font-mono">{total}</span>
              </div>
            ))}
          </div>
        </Sheet>
      );
    }
    case 'deck': {
      return (
        <div className="absolute inset-0 flex items-center justify-center gap-2 px-6">
          {[0, 1, 2].map((slide) => (
            <div
              key={slide}
              className={cn(
                'flex aspect-video w-1/3 flex-col justify-center gap-1.5 rounded-md border bg-background p-2 shadow-xs',
                slide === 1 && 'ring-2 ring-sky-500/40'
              )}
            >
              <Bar className="w-2/3 bg-foreground/20" />
              <Bar className="w-full" />
              <Bar className="w-1/2" />
            </div>
          ))}
        </div>
      );
    }
    case 'document-tabs': {
      return (
        <Sheet className="flex gap-3 p-0">
          <div className="flex w-2/5 flex-col gap-1 border-r p-2 text-xs text-muted-foreground">
            <span className="rounded-sm bg-muted px-1.5 py-0.5 font-medium text-foreground">
              Overview
            </span>
            <span className="px-1.5 py-0.5">Launch plan</span>
            <span className="ml-2 border-l px-1.5 py-0.5">Pricing</span>
            <span className="ml-2 border-l px-1.5 py-0.5">FAQ</span>
          </div>
          <div className="flex flex-1 flex-col gap-2 py-3 pr-3">
            <Bar className="w-2/3 bg-foreground/20" />
            <Bar className="w-full" />
            <Bar className="w-5/6" />
            <Bar className="w-3/4" />
          </div>
        </Sheet>
      );
    }
    case 'emailpress': {
      return (
        <Sheet className="inset-x-10 flex flex-col items-center gap-2">
          <Bar className="w-1/4 bg-foreground/20" />
          <div className="h-8 w-full rounded-sm bg-sky-500/10" />
          <Bar className="w-11/12" />
          <Bar className="w-4/5" />
          <span className="mt-1 h-4 w-16 rounded-sm bg-foreground" />
        </Sheet>
      );
    }
    case 'floating-discussion': {
      return (
        <>
          <Sheet className="inset-x-auto left-6 w-[56%]">
            <div className="flex flex-col gap-2.5">
              <Bar className="w-full" />
              <div className="flex items-center gap-1">
                <Bar className="w-1/4" />
                <span className="h-2 w-1/3 rounded-sm bg-amber-400/40" />
              </div>
              <Bar className="w-5/6" />
            </div>
          </Sheet>
          <div className="absolute top-10 right-6 w-[34%] rounded-md border bg-popover p-2 shadow-sm">
            <div className="mb-1.5 flex items-center gap-1">
              <span className="size-3 rounded-full bg-violet-500/70" />
              <Bar className="w-1/2 bg-foreground/20" />
            </div>
            <Bar className="mb-1 w-full" />
            <Bar className="w-2/3" />
          </div>
        </>
      );
    }
    case 'gitsync': {
      return (
        <Sheet className="p-0 font-mono text-xs">
          <div className="flex items-center gap-1.5 border-b px-2 py-1 text-muted-foreground">
            <GitBranchIcon className="size-3" />
            docs/rfc-042.mdx
          </div>
          <div className="flex flex-col py-1">
            <span className="px-2 text-muted-foreground"> ## Motivation</span>
            <span className="bg-red-500/10 px-2 text-red-700 dark:text-red-400">
              - Sync runs nightly.
            </span>
            <span className="bg-emerald-500/10 px-2 text-emerald-700 dark:text-emerald-400">
              + Sync runs on every push.
            </span>
          </div>
        </Sheet>
      );
    }
    case 'guardrails': {
      return (
        <Sheet>
          <p className="text-xs leading-relaxed text-muted-foreground">
            Our fund offers{' '}
            <span className="text-foreground underline decoration-red-500 decoration-wavy underline-offset-2">
              guaranteed returns
            </span>{' '}
            for every investor.
          </p>
          <div className="absolute top-12 left-8 w-44 rounded-md border bg-popover p-2 text-xs shadow-md">
            <div className="mb-1 font-medium text-red-600 dark:text-red-400">
              Banned claim
            </div>
            <div className="flex items-center justify-between gap-2 text-muted-foreground">
              <span className="truncate">
                Use &quot;historical returns&quot;
              </span>
              <span className="rounded bg-foreground px-1.5 py-px text-background">
                Fix
              </span>
            </div>
          </div>
        </Sheet>
      );
    }
    case 'ink-loop': {
      return (
        <Sheet>
          <div className="flex flex-col gap-2.5">
            <Bar className="w-full" />
            <Bar className="w-4/5" />
            <Bar className="w-11/12" />
            <Bar className="w-2/3" />
          </div>
          <svg
            className="absolute inset-0 size-full text-sky-600/80 dark:text-sky-400/80"
            fill="none"
            preserveAspectRatio="none"
            viewBox="0 0 100 100"
          >
            <path
              d="M8 36 C 30 28, 52 42, 70 32"
              stroke="currentColor"
              strokeLinecap="round"
              strokeWidth="2"
              vectorEffect="non-scaling-stroke"
            />
            <path
              d="M76 52 C 90 44, 98 60, 86 68 C 74 76, 66 60, 80 54"
              stroke="currentColor"
              strokeLinecap="round"
              strokeWidth="1.5"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
          <span className="absolute right-3 bottom-3 rounded-sm border bg-muted/60 px-1 text-xs text-muted-foreground">
            AI review
          </span>
        </Sheet>
      );
    }
    case 'playbooks': {
      return (
        <Sheet>
          <div className="mb-2 flex items-center justify-between text-xs">
            <span className="font-medium text-foreground/80">
              § 8 Liability cap
            </span>
            <span className="rounded-full border border-amber-500/30 bg-amber-500/10 px-1.5 text-amber-700 dark:text-amber-300">
              Deviation
            </span>
          </div>
          <div className="flex flex-col gap-2 border-l-2 border-amber-500/40 pl-2">
            <Bar className="w-full" />
            <Bar className="w-5/6" />
          </div>
          <div className="mt-2.5 flex items-center gap-1.5 text-xs text-muted-foreground">
            <CheckIcon className="size-3 text-emerald-600 dark:text-emerald-400" />
            Fallback: 12 months fees
          </div>
        </Sheet>
      );
    }
    case 'procedures': {
      return (
        <Sheet>
          <div className="flex flex-col gap-1.5 text-xs text-muted-foreground">
            {(
              [
                ['Isolate the line', 'done'],
                ['Verify zero energy', 'stop'],
                ['Replace the valve', 'todo'],
              ] as const
            ).map(([step, state], index) => (
              <div
                key={step}
                className={cn(
                  'flex items-center gap-2 rounded-sm border px-2 py-1',
                  state === 'stop' &&
                    'border-red-500/30 bg-red-500/5 text-foreground/80'
                )}
              >
                <span
                  className={cn(
                    'flex size-3.5 items-center justify-center rounded-full border font-mono text-xs',
                    state === 'done' &&
                      'border-emerald-500/40 text-emerald-700 dark:text-emerald-400'
                  )}
                >
                  {index + 1}
                </span>
                {step}
                {state === 'stop' ? (
                  <span className="ml-auto font-medium text-red-600 dark:text-red-400">
                    Stop
                  </span>
                ) : null}
              </div>
            ))}
          </div>
        </Sheet>
      );
    }
    case 'smart-chips': {
      return (
        <Sheet>
          <p className="flex flex-wrap items-center gap-1 text-xs leading-relaxed text-muted-foreground">
            Blocked on
            <Chip>
              <span className="size-1.5 rounded-full bg-violet-500" />
              #1284 Merged
            </Chip>
            and
            <Chip>
              <span className="size-1.5 rounded-full bg-amber-500" />
              ENG-311 In review
            </Chip>
          </p>
          <div className="mt-3 flex flex-col gap-2">
            <Bar className="w-full" />
            <Bar className="w-3/4" />
          </div>
        </Sheet>
      );
    }
    case 'sources': {
      return (
        <>
          <Sheet className="inset-x-auto left-6 w-[44%]">
            <Bar className="mb-2 w-2/3 bg-foreground/20" />
            <div className="rounded-sm border border-dashed border-foreground/25 p-1.5">
              <Bar className="mb-1 w-full" />
              <Bar className="w-3/4" />
            </div>
          </Sheet>
          <div className="absolute top-8 right-6 flex w-[36%] flex-col gap-1 rounded-md border bg-popover p-2 text-xs text-muted-foreground shadow-sm">
            <span className="font-medium text-foreground/80">
              Linked from 3
            </span>
            {['Roadmap', 'Q3 review', 'Spec'].map((page) => (
              <span key={page} className="truncate">
                ↳ {page}
              </span>
            ))}
          </div>
        </>
      );
    }
    case 'synced-block': {
      return (
        <>
          {['left-6', 'right-6'].map((side) => (
            <Sheet key={side} className={cn('inset-x-auto w-[40%]', side)}>
              <Bar className="mb-2.5 w-2/3 bg-foreground/20" />
              <div className="rounded border border-dashed border-foreground/25 p-1.5">
                <div className="mb-1.5 flex items-center gap-1 text-xs text-muted-foreground">
                  <span className="size-1.5 rounded-full bg-sky-500" />
                  Status
                </div>
                <div className="flex gap-1">
                  <span className="h-3 flex-1 rounded-sm bg-emerald-500/20" />
                  <span className="h-3 flex-1 rounded-sm bg-foreground/10" />
                </div>
              </div>
            </Sheet>
          ))}
          <svg
            className="absolute top-1/2 left-1/2 h-4 w-12 -translate-x-1/2 text-muted-foreground"
            fill="none"
            viewBox="0 0 48 16"
          >
            <path
              d="M2 8 H46 M40 3 L46 8 L40 13 M8 3 L2 8 L8 13"
              stroke="currentColor"
              strokeDasharray="3 3"
              strokeLinecap="round"
              strokeWidth="1.5"
            />
          </svg>
        </>
      );
    }
    case 'templates': {
      return (
        <Sheet>
          <p className="flex flex-wrap items-center gap-1 text-xs leading-relaxed text-muted-foreground">
            Dear <Chip>{'{{ name }}'}</Chip>, your plan renews on
            <Chip>{'{{ date }}'}</Chip>.
          </p>
          <div className="mt-3 flex flex-col gap-2">
            <Bar className="w-full" />
            <Bar className="w-2/3" />
          </div>
          <span className="absolute right-3 bottom-3 font-mono text-xs text-muted-foreground">
            × 248 rows
          </span>
        </Sheet>
      );
    }
    default: {
      return (
        <Sheet>
          <div className="flex flex-col gap-2.5">
            <Bar className="w-2/3 bg-foreground/20" />
            <Bar className="w-full" />
            <Bar className="w-5/6" />
          </div>
        </Sheet>
      );
    }
  }
}
