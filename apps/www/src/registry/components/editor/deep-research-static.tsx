import {
  CheckIcon,
  FileTextIcon,
  GlobeIcon,
  ShieldCheckIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import * as React from 'react';

import type {
  ResearchBudget,
  ResearchCitationVerificationResult,
  ResearchEffortLevel,
  ResearchPlan,
  ResearchSourceRecord,
} from '@/registry/lib/deep-research-engine';

export const RESEARCH_EFFORT_LABELS: Readonly<
  Record<ResearchEffortLevel, string>
> = {
  deep: 'Deep',
  persistent: 'Persistent',
  quick: 'Quick',
  standard: 'Standard',
};

export function shortResearchDigest(digest: string): string {
  return digest.length <= 10 ? digest : digest.slice(0, 10);
}

export function formatResearchCostUsd(costMicrosUsd: number): string {
  const dollars = Math.max(0, costMicrosUsd) / 1_000_000;
  return `$${dollars.toFixed(2)}`;
}

export function SourceKindBadge({
  label,
  sourceKind,
}: Readonly<{
  label: string;
  sourceKind: 'web' | 'workspace';
}>) {
  return (
    <span
      className="inline-flex items-center gap-1 rounded-full border border-border/70 bg-muted/60 px-2 py-0.5 text-xs font-medium text-foreground"
      data-slot="research-source-kind-badge"
      data-source-kind={sourceKind}
    >
      {sourceKind === 'web' ? (
        <GlobeIcon className="size-3 shrink-0 text-muted-foreground" />
      ) : (
        <FileTextIcon className="size-3 shrink-0 text-muted-foreground" />
      )}
      <span className="truncate">{label}</span>
    </span>
  );
}

export function ResearchVerificationBadge({
  state,
}: Readonly<{
  state: 'needs-recheck' | 'unverified' | 'verified-web' | 'verified-workspace';
}>) {
  const verified = state === 'verified-web' || state === 'verified-workspace';
  const label =
    state === 'verified-web'
      ? 'Snippet verified in fetched source'
      : state === 'verified-workspace'
        ? 'Workspace source verified'
        : state === 'needs-recheck'
          ? 'Claim edited — needs re-check'
          : 'Unverified citation';

  return (
    <span
      className={
        verified
          ? 'inline-flex items-center gap-1 rounded-full bg-emerald-500/12 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-300'
          : 'inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-medium text-amber-800 dark:text-amber-300'
      }
      data-slot="research-verification-badge"
      data-state={state}
    >
      {verified ? (
        <ShieldCheckIcon className="size-3 shrink-0" />
      ) : (
        <TriangleAlertIcon className="size-3 shrink-0" />
      )}
      <span>{label}</span>
    </span>
  );
}

/**
 * Zero-JS React Server Component summary for an approved Deep Research plan,
 * clamped effort budget, and verified web + workspace source ledger.
 */
export function DeepResearchSummaryStatic({
  budget,
  className,
  plan,
  planDigestSha256,
  sources,
  verification,
}: Readonly<{
  budget: ResearchBudget;
  className?: string;
  plan: ResearchPlan;
  planDigestSha256: string;
  sources: readonly ResearchSourceRecord[];
  verification?: ResearchCitationVerificationResult;
}>) {
  const enabledSteps = plan.steps.filter((s) => s.enabled);

  return (
    <section
      className={
        className ??
        'space-y-4 rounded-xl border border-border bg-card p-4 text-card-foreground'
      }
      data-slot="deep-research-summary-static"
    >
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-3">
        <div className="min-w-0">
          <h3 className="truncate text-sm font-semibold">{plan.title}</h3>
          <p className="text-xs text-muted-foreground">
            {RESEARCH_EFFORT_LABELS[budget.effort]}
            {budget.persistent ? ' (Async Cron)' : ''} · {enabledSteps.length}{' '}
            steps · cap {formatResearchCostUsd(budget.maxCostMicrosUsd)}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
            plan:{shortResearchDigest(planDigestSha256)}
          </span>
          {verification && (
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/12 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-300">
              <CheckIcon className="size-3" />
              {verification.verifiedCount} verified citations
            </span>
          )}
        </div>
      </header>

      <div className="space-y-2">
        <h4 className="text-xs font-medium text-muted-foreground">
          Verified sources ({sources.length})
        </h4>
        <ul className="space-y-1.5">
          {sources.map((source) => (
            <li
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 bg-background px-3 py-2 text-xs"
              key={source.citationKey}
            >
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium text-foreground">
                  {source.title}
                </p>
                <p className="truncate font-mono text-xs text-muted-foreground">
                  {source.sourceKind === 'web'
                    ? source.finalUrl
                    : `${source.docId} · ${source.revision}`}{' '}
                  · sha256:{shortResearchDigest(source.contentSha256)}
                </p>
              </div>
              <SourceKindBadge
                label={
                  source.sourceKind === 'web' ? source.domain : 'Workspace'
                }
                sourceKind={source.sourceKind}
              />
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
