import { ArrowRightIcon } from 'lucide-react';
import Link from 'next/link';

import {
  BUSINESS_CANARY_COUNT,
  BUSINESS_MODULE_COUNT,
  BUSINESS_VERIFY_SUITE_COUNT,
  BUSINESS_VERIFY_SUITES,
} from '@/app/(app)/account/account-catalog-business';
import { HAIRLINE_GRID, HAIRLINES } from '@/components/trust-document-layout';
import { PLATE_VERIFY_DEMO_PR_URL } from '@/lib/pricing';
import { cn } from '@/lib/utils';
import { toLinkHref } from '@/lib/withLocale';

import { CHECK_GROUPS, SECURITY_PACKS } from './security-facts';
import { Code, MONO_CHIP, QUIET_LINK, TEXT_LINK } from './security-primitives';

export function PacksAndChecks() {
  return (
    <>
      <p>
        Business ships {BUSINESS_MODULE_COUNT} TypeScript packs that run on your
        servers. <Code>plate verify</Code> then tests your policy in your own
        CI. Each check pairs an action that must succeed with an attack that
        must fail, and every run reports what it executed and what it skipped.
      </p>

      <ul className={cn(HAIRLINE_GRID, 'sm:grid-cols-2')}>
        {SECURITY_PACKS.map((pack) => (
          <li key={pack.name} className="flex min-w-0 bg-card">
            <Link
              className="group flex min-w-0 flex-1 flex-col p-4 transition-colors outline-none hover:bg-muted/40 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset"
              href={toLinkHref(pack.href)}
              prefetch={false}
            >
              <span className="flex items-center justify-between gap-2 font-semibold text-foreground">
                {pack.title}
                <ArrowRightIcon
                  aria-hidden
                  className="size-3.5 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground print:hidden"
                />
              </span>
              <span className="mt-1 truncate font-mono text-xs text-foreground/70">
                {pack.name}
              </span>
              <span className="mt-2 text-[13px] leading-5 text-pretty text-foreground/75">
                {pack.summary}
              </span>
            </Link>
          </li>
        ))}
      </ul>

      <div className="overflow-hidden rounded-xl border bg-card print:break-inside-avoid">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b bg-muted/40 px-4 py-2.5 text-xs">
          <h3 className="font-medium text-foreground tabular-nums">
            {BUSINESS_CANARY_COUNT} available checks
          </h3>
          <Link
            className={cn(
              QUIET_LINK,
              'extend-touch-target max-sm:min-h-0 pointer-coarse:after:-top-2.5 pointer-coarse:after:-bottom-4.5'
            )}
            href={toLinkHref(
              `/docs/business/verify#complete-${BUSINESS_CANARY_COUNT}-check-coverage-table`
            )}
          >
            Full coverage table
            <ArrowRightIcon aria-hidden className="size-3" />
          </Link>
        </div>
        <dl
          className={cn(
            HAIRLINES,
            'grid-cols-2 lg:grid-cols-4 print:grid-cols-4'
          )}
        >
          {CHECK_GROUPS.map((group) => (
            <div key={group.id} className="flex min-w-0 flex-col bg-card p-4">
              <dt className="order-2 mt-2.5 text-[13px] leading-5 font-medium text-foreground">
                {group.label}
              </dt>
              <dd className="order-1 text-2xl leading-none font-semibold tracking-tight text-foreground tabular-nums">
                {group.count}
              </dd>
              <dd className="order-3 mt-0.5 text-xs leading-5 text-pretty text-foreground/75">
                {group.detail}
              </dd>
            </div>
          ))}
        </dl>
        <div className="flex flex-col gap-2 border-t px-4 py-3">
          <p className="text-xs font-medium text-foreground tabular-nums">
            {BUSINESS_VERIFY_SUITE_COUNT} suites
          </p>
          <ul className="flex flex-wrap gap-1.5">
            {BUSINESS_VERIFY_SUITES.map((suite) => (
              <li key={suite} className={MONO_CHIP}>
                {suite}
              </li>
            ))}
          </ul>
        </div>
      </div>

      <p>
        See it fail before you buy.{' '}
        <a
          className={TEXT_LINK}
          href={PLATE_VERIFY_DEMO_PR_URL}
          rel="noreferrer"
          target="_blank"
        >
          udecode/plate-verify-demo PR #1
        </a>{' '}
        is a small refactor that leaks redacted text and lets an agent write
        directly. <Code>plate verify</Code> turns the check red and files both
        findings in GitHub Code Scanning. The same repo holds signed
        tamper-evident audit evidence and a redacted Compliance PDF you can
        verify locally without an API key.
      </p>
    </>
  );
}
