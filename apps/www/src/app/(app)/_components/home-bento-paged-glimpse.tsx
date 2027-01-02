/* oxlint-disable react-doctor/no-tiny-text -- The glimpse tile is an aria-hidden miniature of the full editor. It opens the readable, full-size view. */

import { cn } from '@/lib/utils';

import { HOME_MSA } from './home-content';
import { LEGAL_SERIF } from './home-starter-shared';

const RULER_INCHES = [1, 2, 3, 4, 5, 6];

function PageRulerGlimpse() {
  return (
    <div className="relative h-5 shrink-0 border-b bg-background">
      <div className="absolute inset-y-0 right-5 left-5">
        <div
          aria-hidden
          className="absolute inset-y-0 right-[10%] left-[10%] bg-[repeating-linear-gradient(90deg,var(--border)_0_1px,transparent_1px_15.375%)] bg-[length:100%_5px] bg-bottom bg-no-repeat"
        />
        <div className="absolute inset-y-0 left-0 w-[10%] bg-muted" />
        <div className="absolute inset-y-0 right-0 w-[10%] bg-muted" />
        {RULER_INCHES.map((inch) => (
          <span
            key={inch}
            className="absolute top-0.5 -translate-x-1/2 text-[8px] leading-none text-muted-foreground tabular-nums"
            style={{ left: `${10 + inch * 12.3}%` }}
          >
            {inch}
          </span>
        ))}
        <span className="absolute top-0 left-[10%] h-2 w-1.5 -translate-x-1/2 bg-sky-600 [clip-path:polygon(0_0,100%_0,50%_100%)]" />
        <span className="absolute top-0 right-[10%] h-2 w-1.5 translate-x-1/2 bg-sky-600 [clip-path:polygon(0_0,100%_0,50%_100%)]" />
      </div>
    </div>
  );
}

export function PagedGlimpse() {
  return (
    <div className="flex h-full flex-col bg-muted/60 dark:bg-muted/20">
      <PageRulerGlimpse />
      <div className="relative min-h-0 flex-1 overflow-hidden px-5 pt-3">
        <div
          className={cn(
            'relative h-full overflow-hidden rounded-t-[3px] border border-b-0 bg-background px-[10%] pt-4 shadow-sm ring-1 ring-border/70 [mask-image:linear-gradient(to_bottom,black_82%,transparent_100%)]',
            LEGAL_SERIF
          )}
        >
          <p className="mb-3 border-b pb-1.5 text-[7px] font-semibold tracking-[0.03em] whitespace-nowrap text-muted-foreground">
            MASTER SERVICES AGREEMENT · CONFIDENTIAL
          </p>
          <h4 className="text-center text-[15px] leading-5 font-semibold tracking-tight text-balance xl:text-[17px] xl:leading-6">
            {HOME_MSA.title}
          </h4>
          <p className="mt-1 text-center text-[10px] leading-4 text-pretty text-muted-foreground italic">
            {HOME_MSA.reference}
          </p>
          <p className="mt-3 text-[11px] leading-[1.55] text-pretty">
            This Master Services Agreement (the &ldquo;Agreement&rdquo;) is
            entered into between Northwind Analytics, Inc.
            (&ldquo;Provider&rdquo;) and Halcyon Bank, N.A.
            (&ldquo;Customer&rdquo;). The parties agree as follows.
          </p>
          <p className="mt-3.5 text-[11.5px] font-semibold tracking-tight">
            1. Services
          </p>
          <p className="mt-1 text-[11px] leading-[1.55] text-pretty">
            <strong className="font-semibold">1.1 Scope.</strong> Provider will
            deliver the hosted contract-intelligence services described in each
            Order Form, including clause extraction, page layout, and export to
            Word and PDF.
          </p>
          <p className="mt-3 text-[11.5px] font-semibold tracking-tight">
            8. Limitation of Liability
          </p>
          <p className="mt-1 text-[11px] leading-[1.55] text-pretty">
            <strong className="font-semibold">8.2 Liability cap.</strong> Each
            party&apos;s aggregate liability will not exceed the Fees paid in
            the twelve (12) months preceding the claim.
          </p>
        </div>
      </div>
      <div className="flex h-6 shrink-0 items-center justify-between gap-2 border-t bg-background px-3 text-[10.5px] text-muted-foreground tabular-nums">
        <span className="truncate">Page 1 of 2 · Letter</span>
        <span className="font-medium text-foreground">Export DOCX</span>
      </div>
    </div>
  );
}
