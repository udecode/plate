import { CheckIcon, PencilLineIcon, SmilePlusIcon, XIcon } from 'lucide-react';
import * as React from 'react';

import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';

const LINT_WARNING_CLASS =
  'underline decoration-wavy decoration-from-font underline-offset-4 decoration-amber-600 dark:decoration-amber-400';
const LINT_ERROR_CLASS =
  'underline decoration-wavy decoration-from-font underline-offset-4 decoration-destructive';
const LINT_INFO_CLASS =
  'underline decoration-wavy decoration-from-font underline-offset-4 decoration-sky-600 dark:decoration-sky-400';

const SIGN_OFF_ROWS = [
  ['Legal', 'Maya Chen', 'Pending §8.2 cap'],
  ['Security', 'Priya Shah', 'Approved Dec 4'],
  ['Infra', 'Leo Park', 'Approved Dec 6'],
] as const;

function FallbackTask({
  checked,
  children,
}: {
  checked: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="relative ms-6 px-0 py-1">
      <div
        aria-hidden
        className="absolute -start-6 top-1 flex h-[1lh] items-center select-none"
      >
        <span
          className="cn-checkbox shrink-0 border-muted-foreground data-checked:border-primary"
          data-checked={checked || undefined}
          data-state={checked ? 'checked' : 'unchecked'}
        >
          {checked && (
            <span className="cn-checkbox-indicator grid place-content-center text-current">
              <CheckIcon className="size-3.5" />
            </span>
          )}
        </span>
      </div>
      <div
        className={
          checked ? 'text-muted-foreground line-through' : 'text-foreground'
        }
      >
        {children}
      </div>
    </div>
  );
}

/**
 * Static SSR preview rendered inside the Docs tile while the live Plate editor
 * chunk loads, matching the live block pitch and margin cards to avoid jumps.
 */
export function HomeDocsFallback() {
  return (
    <div
      aria-busy="true"
      className="@container relative size-full overflow-hidden bg-card text-card-foreground select-none"
      data-slot="home-docs-fallback"
    >
      <div className="min-w-0 ps-5 pe-4 pt-4 pb-12 text-base leading-6 whitespace-break-spaces sm:ps-8 sm:pe-3 sm:text-sm sm:leading-5 @min-[560px]:pe-[296px]">
        <p className="mt-0 mb-1 pb-1 text-[1.25rem] leading-7 font-bold tracking-tight text-foreground">
          Copilot GA launch review
        </p>
        <p className="m-0 px-0 py-1 text-foreground">
          <strong className="font-bold">Owner</strong> Maya Chen, GC ·{' '}
          <strong className="font-bold">Target</strong> Dec&nbsp;18
        </p>
        <p className="m-0 px-0 py-1 text-foreground">
          Customer contracts stay in-region and never train shared models.
          Prompt and completion logs are retained for{' '}
          <span className="me-1 text-foreground/75 line-through decoration-foreground/55 dark:text-muted-foreground dark:decoration-muted-foreground/70">
            90&nbsp;days
          </span>
          <span className="ms-1 rounded-xs bg-[color-mix(in_oklab,var(--editor-suggestion-7)_14%,transparent)] text-[var(--editor-suggestion-7)] underline decoration-2 underline-offset-2">
            30&nbsp;days
          </span>
          , then purged from primary and{' '}
          <span className={LINT_WARNING_CLASS}>backup stores</span>.
        </p>
        <div aria-hidden className="pt-1 pb-[9px] @min-[560px]:hidden">
          <span className="inline-flex h-9 w-12 items-center gap-[7px] rounded-lg bg-muted/60 ps-2.5 pe-[11px] text-xs font-medium text-foreground/75">
            <PencilLineIcon className="size-3.5 shrink-0" />1
          </span>
        </div>
        <p className="m-0 px-0 py-1 text-foreground">
          Every AI edit lands as a tracked suggestion.{' '}
          <span className="border-b-2 border-b-amber-700 bg-highlight/20">
            A named reviewer
          </span>{' '}
          accepts or rejects it before the clause changes, and each decision is
          written to the <span className={LINT_ERROR_CLASS}>audit ledger</span>.
        </p>
        <p className="mt-4 mb-1 pb-px text-base leading-6 font-semibold tracking-tight text-foreground">
          Go / no-go
        </p>
        <FallbackTask checked>
          Pen test closed with zero critical findings
        </FallbackTask>
        <FallbackTask checked>DPA signed by three design partners</FallbackTask>
        <FallbackTask checked={false}>
          Prompt-injection suite at 100% on the redline agent
        </FallbackTask>
        <FallbackTask checked={false}>
          General Counsel sign-off on the{' '}
          <span className={LINT_INFO_CLASS}>Section 8.2</span> liability cap
        </FallbackTask>

        <p className="mt-4 mb-1 pb-px text-base leading-6 font-semibold tracking-tight text-foreground">
          Sign-off
        </p>
        <div className="pt-5">
          <table className="w-full min-w-[252px] table-fixed border-collapse text-[13px] leading-[18.6px]">
            <thead>
              <tr>
                <th className="border border-border bg-muted/40 px-2 py-1.5 text-left font-medium text-foreground">
                  Gate
                </th>
                <th className="border border-border bg-muted/40 px-2 py-1.5 text-left font-medium text-foreground">
                  Owner
                </th>
                <th className="border border-border bg-muted/40 px-2 py-1.5 text-left font-medium text-foreground">
                  Status
                </th>
              </tr>
            </thead>
            <tbody>
              {SIGN_OFF_ROWS.map(([gate, owner, status]) => (
                <tr key={gate}>
                  <td className="border border-border px-2 py-1.5 text-foreground">
                    {gate}
                  </td>
                  <td className="border border-border px-2 py-1.5 text-foreground">
                    {owner}
                  </td>
                  <td className="border border-border px-2 py-1.5 text-foreground">
                    {status}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div
        aria-hidden
        className="pointer-events-none absolute top-[109px] right-3 hidden w-[268px] flex-col gap-2.5 @min-[560px]:flex"
      >
        <div className="rounded-xl border border-border bg-popover p-3 text-popover-foreground shadow-xs">
          <div className="flex min-h-6 items-center gap-1.5">
            <PlateAiIcon
              aria-hidden
              className="size-5 shrink-0 text-foreground"
              still
            />
            <div className="flex min-w-0 flex-1 flex-nowrap items-baseline gap-1 overflow-hidden">
              <span className="min-w-0 truncate text-sm leading-5 font-semibold text-foreground">
                Agent
              </span>
              <span className="shrink-0 text-xs leading-4 text-muted-foreground tabular-nums">
                Dec 9
              </span>
            </div>
          </div>
          <div className="mt-1 mb-1 flex flex-col gap-1.5 text-sm">
            <p className="text-foreground">
              Replace &ldquo;90&nbsp;days&rdquo; with &ldquo;30&nbsp;days&rdquo;
            </p>
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              <span className="inline-flex h-6 items-center gap-1 rounded-md border bg-background px-1.5 text-xs font-medium text-foreground shadow-2xs">
                <CheckIcon className="size-3.5" />
                Accept
              </span>
              <span className="inline-flex h-6 items-center gap-1 rounded-md border bg-background px-1.5 text-xs font-medium text-foreground shadow-2xs">
                <XIcon className="size-3.5" />
                Reject
              </span>
            </div>
          </div>
        </div>

        <div className="rounded-xl border border-border bg-popover p-3 text-popover-foreground shadow-xs">
          <div>
            <div className="flex min-h-6 items-center gap-1.5">
              <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-[#7C3AED] text-xs leading-none font-semibold text-white">
                M
              </span>
              <div className="flex min-w-0 flex-1 flex-nowrap items-baseline gap-1 overflow-hidden">
                <span className="min-w-0 truncate text-sm leading-5 font-semibold text-foreground">
                  Maya Chen
                </span>
                <span className="shrink-0 text-xs leading-4 text-muted-foreground tabular-nums">
                  Dec 8
                </span>
              </div>
              <div className="ms-auto -me-1.5 flex shrink-0 items-center">
                <span className="inline-flex size-6 items-center justify-center p-1 text-muted-foreground">
                  <SmilePlusIcon className="size-4" />
                </span>
                <span className="inline-flex size-6 items-center justify-center p-1 text-muted-foreground">
                  <CheckIcon className="size-4" />
                </span>
              </div>
            </div>
            <div className="relative mt-1.5 mb-1 ps-7 text-sm">
              <div className="absolute start-[9px] top-0 h-full w-0.5 shrink-0 bg-muted" />
              <p className="text-foreground">SOC 2 CC8.1: is the ID logged?</p>
            </div>
          </div>

          <div className="mt-2.5 [@media(max-height:1000px)]:hidden">
            <div className="flex min-h-6 items-center gap-1.5">
              <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-[#0369A1] text-xs leading-none font-semibold text-white">
                D
              </span>
              <div className="flex min-w-0 flex-1 flex-nowrap items-baseline gap-1 overflow-hidden">
                <span className="min-w-0 truncate text-sm leading-5 font-semibold text-foreground">
                  Devon Brooks
                </span>
                <span className="shrink-0 text-xs leading-4 text-muted-foreground tabular-nums">
                  Dec 8
                </span>
              </div>
              <div className="ms-auto -me-1.5 flex shrink-0 items-center">
                <span className="inline-flex size-6 items-center justify-center p-1 text-muted-foreground">
                  <SmilePlusIcon className="size-4" />
                </span>
              </div>
            </div>
            <div className="relative mt-1 mb-1 ps-7 text-sm">
              <p className="text-foreground">Yes, with a timestamp.</p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
