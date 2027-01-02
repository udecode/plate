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

const PEERS = [
  { initial: 'F', tone: 'bg-sky-700' },
  { initial: 'M', tone: 'bg-violet-700' },
  { initial: 'A', tone: 'bg-emerald-700' },
] as const;

function Cursor({ color, name }: { color: string; name: string }) {
  return (
    <span
      className={cn(
        'relative mx-px inline-block h-3.5 w-0.5 align-text-bottom',
        color
      )}
    >
      <span
        className={cn(
          'absolute -top-3.5 left-0 rounded-sm px-1 text-[10px] leading-3.5 font-medium whitespace-nowrap text-white',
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
          <div className="flex items-center justify-between gap-1 text-xs font-medium">
            <span className="flex min-w-0 items-center gap-1">
              <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-emerald-500 motion-reduce:animate-none" />
              <span className="truncate">Live block</span>
            </span>
            <span className="hidden shrink-0 font-mono text-xs text-muted-foreground tabular-nums sm:inline">
              1.8s p95
            </span>
          </div>
          <div className="flex h-6 flex-col justify-center gap-1">
            <div className="flex items-center justify-between gap-1 text-xs leading-none text-muted-foreground tabular-nums">
              <span className="truncate">42 pilots</span>
              <span className="shrink-0 font-medium text-foreground">78%</span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
              <div className="h-full w-[78%] rounded-full bg-emerald-600/80 dark:bg-emerald-500/80" />
            </div>
          </div>
        </div>
        <div className="flex min-w-0 flex-col gap-1.5 rounded-md border bg-card p-2">
          <div className="flex items-center gap-1 text-xs font-medium">
            <ShieldCheckIcon className="size-3 shrink-0 text-sky-600 dark:text-sky-400" />
            <span className="truncate">MCP App</span>
          </div>
          <div className="flex h-6 items-center justify-between gap-1">
            <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">
              deploy
            </span>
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
      <CapabilitySheet className="left-5 w-[47%] overflow-hidden">
        <p className="text-xs leading-4 font-semibold tracking-tight text-foreground">
          Q4 Architecture
        </p>
        <p className="mt-1.5 text-xs leading-5 text-muted-foreground">
          Sync hydrates{' '}
          <span className="relative inline-block text-foreground">
            50k rows
            <svg
              aria-hidden
              className="pointer-events-none absolute -bottom-1 left-0 h-1.5 w-full text-sky-600 dark:text-sky-400"
              fill="none"
              preserveAspectRatio="none"
              viewBox="0 0 60 8"
            >
              <path
                d="M1 5 C 18 2, 42 7, 59 3"
                stroke="currentColor"
                strokeLinecap="round"
                strokeWidth="2"
              />
            </svg>
          </span>{' '}
          <span className="relative inline-block px-1 font-medium text-foreground">
            under 4s
            <svg
              aria-hidden
              className="pointer-events-none absolute -inset-x-1 -inset-y-0.5 size-[calc(100%+8px)] text-sky-600 dark:text-sky-400"
              fill="none"
              preserveAspectRatio="none"
              viewBox="0 0 80 28"
            >
              <path
                d="M14 5 C 36 1, 74 3, 76 14 C 78 25, 42 27, 14 24 C 2 22, 1 9, 18 6"
                stroke="currentColor"
                strokeLinecap="round"
                strokeWidth="1.75"
              />
            </svg>
          </span>{' '}
          with local replay.
        </p>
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
            className="fill-amber-100 stroke-amber-500/50 dark:fill-amber-400/25"
            height="30"
            rx="5"
            strokeWidth="1.25"
            width="60"
            x="10"
            y="18"
          />
          <text
            className="fill-amber-950 dark:fill-amber-100"
            dominantBaseline="middle"
            fontSize="10"
            fontWeight="600"
            textAnchor="middle"
            x="40"
            y="34"
          >
            Sync API
          </text>
          <path
            className="stroke-foreground/55"
            d="M70 33 C 86 33, 84 69, 98 69 M93 65 L99 69 L93 73"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="1.5"
          />
          <rect
            className="fill-background stroke-foreground/45"
            height="28"
            rx="14"
            strokeWidth="1.5"
            width="50"
            x="102"
            y="55"
          />
          <text
            className="fill-foreground"
            dominantBaseline="middle"
            fontSize="10"
            fontWeight="500"
            textAnchor="middle"
            x="127"
            y="70"
          >
            Client
          </text>
        </svg>
      </div>
    </>
  ),
  collaboration: (
    <CapabilitySheet className="inset-x-5 overflow-hidden">
      <div className="mb-3 flex items-center justify-between">
        <div className="flex -space-x-1.5">
          {PEERS.map(({ initial, tone }) => (
            <span
              key={initial}
              className={cn(
                'flex size-5 items-center justify-center rounded-full border-2 border-background text-[9px] font-semibold text-white',
                tone
              )}
            >
              {initial}
            </span>
          ))}
        </div>
        <span className="flex items-center gap-1 text-xs text-muted-foreground">
          <LockIcon className="size-3 text-emerald-600 dark:text-emerald-400" />
          E2EE · Synced
        </span>
      </div>
      <div className="space-y-4 pt-2 text-xs leading-5 text-muted-foreground">
        <p className="whitespace-nowrap">
          Clause 8.2 caps liability at{' '}
          <Cursor color="bg-sky-700" name="Felix" />
          <span className="text-foreground">12 months</span>
        </p>
        <p className="whitespace-nowrap">
          of fees, synced <Cursor color="bg-violet-700" name="Mia" />
          <span className="text-foreground">across 3 peers.</span>
        </p>
      </div>
    </CapabilitySheet>
  ),
  export: (
    <CapabilitySheet className="inset-x-5 flex items-center gap-2 sm:gap-2.5">
      <div className="flex h-20 w-24 shrink-0 flex-col justify-center overflow-hidden rounded-md border bg-muted/30 p-2 sm:w-[7.25rem]">
        <p className="truncate text-xs leading-4 font-semibold text-foreground">
          Q4 Release
        </p>
        <p className="mt-0.5 text-xs leading-4 text-muted-foreground">
          Sync ships Thursday.
        </p>
      </div>
      <ArrowRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
      <div className="grid min-w-0 flex-1 grid-cols-2 gap-1.5">
        {['Email', 'DOCX', 'MD', 'PDF'].map((format) => (
          <span
            key={format}
            className="flex min-w-0 items-center justify-between gap-1 rounded-md border bg-card px-2 py-1.5 font-mono text-xs"
          >
            <span className="truncate">{format}</span>
            <CheckIcon className="size-3 shrink-0 text-emerald-600 dark:text-emerald-400" />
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
