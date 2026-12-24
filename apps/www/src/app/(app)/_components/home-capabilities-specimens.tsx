import {
  ArrowRightIcon,
  CheckIcon,
  Link2Icon,
  LockIcon,
  ShieldCheckIcon,
} from 'lucide-react';
import type * as React from 'react';

import { cn } from '@/lib/utils';

import type { CapabilityId } from './home-capabilities-data';

function Bar({ className }: { className?: string }) {
  return (
    <div className={cn('h-1.5 rounded-full bg-foreground/15', className)} />
  );
}

export function CapabilitySheet({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'absolute top-5 bottom-0 rounded-t-md border border-b-0 bg-background p-3 shadow-xs',
        className
      )}
    >
      {children}
    </div>
  );
}

const TABLE_ROWS = [
  {
    status: 'Done',
    task: 'Pricing page',
    tone: 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300',
  },
  {
    status: 'Review',
    task: 'Launch email',
    tone: 'bg-amber-500/15 text-amber-800 dark:text-amber-300',
  },
  {
    status: 'Todo',
    task: 'Changelog',
    tone: 'bg-muted text-foreground/80',
  },
];

function Cursor({ color, name }: { color: string; name: string }) {
  return (
    <span className={cn('relative h-3 w-px shrink-0', color)}>
      <span
        className={cn(
          'absolute -top-4 left-0 rounded-sm px-1 text-xs leading-4 font-medium text-white',
          color
        )}
      >
        {name}
      </span>
    </span>
  );
}

const SPECIMENS: Record<CapabilityId, React.ReactNode> = {
  ai: (
    <CapabilitySheet className="inset-x-5 flex flex-col gap-3 *:shrink-0">
      <p className="truncate text-xs">
        Ship on{' '}
        <span className="text-muted-foreground line-through decoration-red-500/70">
          Friday
        </span>{' '}
        <span className="rounded-sm bg-emerald-500/15 px-0.5 text-emerald-700 dark:text-emerald-300">
          Thursday
        </span>{' '}
        with live metrics
        <span className="ml-0.5 inline-block h-3 w-px animate-pulse bg-foreground align-middle motion-reduce:animate-none" />
      </p>
      <div className="grid grid-cols-2 gap-2">
        <div className="flex min-w-0 flex-col gap-1.5 rounded-md border bg-card p-2">
          <div className="flex items-center gap-1 text-xs font-medium">
            <span className="size-1.5 animate-pulse rounded-full bg-emerald-500 motion-reduce:animate-none" />
            Live block
          </div>
          <div className="flex h-6 items-end gap-0.5">
            {['h-2', 'h-3.5', 'h-2.5', 'h-5', 'h-6'].map((height) => (
              <span
                key={height}
                className={cn('flex-1 rounded-sm bg-foreground/70', height)}
              />
            ))}
          </div>
        </div>
        <div className="flex min-w-0 flex-col gap-1.5 rounded-md border bg-card p-2">
          <div className="flex items-center gap-1 text-xs font-medium">
            <ShieldCheckIcon className="size-3 text-sky-600 dark:text-sky-400" />
            MCP App
          </div>
          <div className="flex h-6 items-center gap-2">
            <Bar className="min-w-0 flex-1" />
            <span className="shrink-0 rounded bg-foreground px-1.5 py-px text-xs font-medium text-background">
              Approve
            </span>
          </div>
        </div>
      </div>
    </CapabilitySheet>
  ),
  canvas: (
    <>
      <CapabilitySheet className="left-5 w-[46%]">
        <div className="flex flex-col gap-2.5">
          <Bar className="w-full" />
          <Bar className="w-4/5" />
          <Bar className="w-11/12" />
          <Bar className="w-3/5" />
        </div>
        <svg
          className="absolute inset-0 size-full text-sky-600 dark:text-sky-400"
          fill="none"
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          stroke="currentColor"
          strokeLinecap="round"
        >
          <path
            d="M10 30 C 30 22, 55 36, 88 26"
            strokeWidth="2"
            vectorEffect="non-scaling-stroke"
          />
          <path
            d="M70 52 C 84 44, 94 58, 82 66 C 70 74, 62 60, 74 54"
            strokeWidth="1.5"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
      </CapabilitySheet>
      <div
        className="absolute top-5 right-5 bottom-0 w-[40%] rounded-t-md border border-b-0 bg-background"
        style={{
          backgroundImage:
            'radial-gradient(var(--border) 1px, transparent 1px)',
          backgroundSize: '10px 10px',
        }}
      >
        <svg
          className="absolute inset-0 size-full"
          fill="none"
          preserveAspectRatio="xMidYMid meet"
          viewBox="0 0 160 116"
        >
          <rect
            className="fill-amber-200 stroke-amber-500/40 dark:fill-amber-400/40"
            height="32"
            rx="4"
            strokeWidth="1.25"
            width="44"
            x="14"
            y="18"
          />
          <path
            className="stroke-foreground/60"
            d="M58 34 C 82 34, 82 68, 105 68 M100 64 L106 68 L100 72"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="1.5"
          />
          <rect
            className="stroke-foreground/50"
            height="28"
            rx="14"
            strokeWidth="2"
            width="38"
            x="108"
            y="54"
          />
        </svg>
      </div>
    </>
  ),
  collaboration: (
    <CapabilitySheet className="inset-x-5">
      <div className="mb-5 flex items-center justify-between">
        <div className="flex -space-x-1.5">
          {[
            'bg-sky-700',
            'bg-violet-700',
            'bg-neutral-400 dark:bg-neutral-500',
          ].map((tone) => (
            <span
              key={tone}
              className={cn(
                'size-5 rounded-full border-2 border-background',
                tone
              )}
            />
          ))}
        </div>
        <span className="flex items-center gap-1 text-xs text-muted-foreground">
          <LockIcon className="size-3 text-emerald-600 dark:text-emerald-400" />
          E2EE · Synced
        </span>
      </div>
      <div className="flex flex-col gap-5">
        <div className="flex items-center gap-1">
          <Bar className="w-2/5" />
          <Cursor color="bg-sky-700" name="Felix" />
          <Bar className="w-1/4" />
        </div>
        <div className="flex items-center gap-1">
          <Bar className="w-3/5" />
          <Cursor color="bg-violet-700" name="Mia" />
        </div>
        <Bar className="w-4/5" />
      </div>
    </CapabilitySheet>
  ),
  export: (
    <CapabilitySheet className="inset-x-5 flex items-center gap-3">
      <div className="h-20 w-16 shrink-0 rounded-md border bg-muted/30 p-2">
        <div className="flex flex-col gap-1.5">
          <Bar className="w-2/3 bg-foreground/30" />
          <Bar className="w-full" />
          <Bar className="w-4/5" />
          <Bar className="w-full" />
        </div>
      </div>
      <ArrowRightIcon className="size-4 shrink-0 text-muted-foreground" />
      <div className="grid min-w-0 flex-1 grid-cols-2 gap-1.5">
        {['Email', 'DOCX', 'MD', 'PDF'].map((format) => (
          <span
            key={format}
            className="flex items-center justify-between gap-1 rounded-md border bg-card px-2 py-1.5 font-mono text-xs"
          >
            {format}
            <CheckIcon className="size-3 text-emerald-600 dark:text-emerald-400" />
          </span>
        ))}
      </div>
    </CapabilitySheet>
  ),
  guardrails: (
    <CapabilitySheet className="inset-x-5 flex flex-col justify-center gap-2">
      <p className="text-xs leading-5 text-pretty text-muted-foreground">
        Our fund offers{' '}
        <span className="text-foreground underline decoration-red-500 decoration-wavy underline-offset-2">
          guaranteed returns
        </span>{' '}
        to investors.
      </p>
      <div className="rounded-md border bg-popover p-2 text-xs shadow-sm">
        <div className="mb-1 flex items-center justify-between gap-2">
          <span className="truncate font-medium text-red-600 dark:text-red-400">
            Banned claim · FINRA 2210
          </span>
          <span className="shrink-0 rounded bg-foreground px-1.5 py-px font-medium text-background">
            Fix
          </span>
        </div>
        <p className="truncate text-muted-foreground">
          Replace with &quot;historical returns&quot;
        </p>
      </div>
    </CapabilitySheet>
  ),
  tables: (
    <CapabilitySheet className="inset-x-5 p-0">
      <div className="flex items-center justify-between gap-2 border-b px-2.5 py-1.5 text-xs">
        <span className="truncate font-mono font-medium">
          launch-tracker.md
        </span>
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-sky-500/30 bg-sky-500/10 px-1.5 text-sky-700 dark:text-sky-300">
          <Link2Icon className="size-3" />
          Synced · 2 docs
        </span>
      </div>
      <div className="text-xs">
        <div className="grid grid-cols-[1fr_4.5rem] gap-2 border-b bg-muted/50 px-2.5 py-1 font-medium text-muted-foreground">
          <span>Task</span>
          <span>Status</span>
        </div>
        {TABLE_ROWS.map((row) => (
          <div
            key={row.task}
            className="grid grid-cols-[1fr_4.5rem] items-center gap-2 border-b px-2.5 py-1 last:border-b-0"
          >
            <span className="truncate">{row.task}</span>
            <span
              className={cn('w-fit rounded-full px-1.5 font-medium', row.tone)}
            >
              {row.status}
            </span>
          </div>
        ))}
      </div>
    </CapabilitySheet>
  ),
};

export function CapabilitySpecimen({ id }: { id: CapabilityId }) {
  return SPECIMENS[id];
}
