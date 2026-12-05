import { cn } from 'cn';
import {
  FileTextIcon,
  GitBranchIcon,
  Lightbulb,
  ShieldCheckIcon,
  TriangleAlert,
} from 'lucide-react';
import * as React from 'react';

import {
  type AgentMemoryEntry,
  type AgentProject,
  type MemoryProvenance,
  type MemorySourceKind,
  type ThreadBranchNode,
  getThreadBranchLineage,
} from '@/registry/lib/agent-memory-engine';

export const MEMORY_SOURCE_LABELS: Readonly<Record<MemorySourceKind, string>> =
  {
    assistant_extracted: 'Extracted',
    document_excerpt: 'Document',
    external_retrieval: 'Web',
    imported: 'Imported',
    tool_output: 'Tool',
    user_explicit: 'User',
  };

export const memoryPillClassName =
  'inline-flex h-5 shrink-0 items-center gap-1 rounded-full border px-1.5 text-[11px] leading-none font-medium whitespace-nowrap';

export function isTrustedMemory(provenance: MemoryProvenance): boolean {
  return provenance.taint === 'trusted_human';
}

/** Trusted human memories read green; anything a tool, import or model wrote reads amber. */
export function memoryTrustClassName(provenance: MemoryProvenance): string {
  return isTrustedMemory(provenance)
    ? 'border-emerald-600/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
    : 'border-amber-600/30 bg-amber-500/10 text-amber-800 dark:text-amber-300';
}

export function getBranchVersionLabel(branch: ThreadBranchNode): string | null {
  return branch.artifactState.kind === 'checkpoint'
    ? `v${branch.artifactState.artifactVersion}`
    : null;
}

export function MemoryProvenancePill({
  provenance,
  className,
}: Readonly<{ provenance: MemoryProvenance; className?: string }>) {
  const trusted = isTrustedMemory(provenance);

  return (
    <span
      className={cn(
        memoryPillClassName,
        memoryTrustClassName(provenance),
        className
      )}
      data-slot="memory-provenance-pill"
      data-state={trusted ? 'trusted' : 'untrusted'}
    >
      {trusted ? (
        <ShieldCheckIcon aria-hidden className="size-3" />
      ) : (
        <TriangleAlert aria-hidden className="size-3" />
      )}
      {MEMORY_SOURCE_LABELS[provenance.sourceKind]}
    </span>
  );
}

const NO_BRANCHES: readonly ThreadBranchNode[] = [];

export type AgentMemorySummaryStaticProps = Readonly<{
  activeBranchId?: string | null;
  branches?: readonly ThreadBranchNode[];
  className?: string;
  memories: readonly AgentMemoryEntry[];
  project: AgentProject;
}>;

/** Server-rendered summary of a project's context, memory and branch lineage. */
export function AgentMemorySummaryStatic({
  activeBranchId,
  branches = NO_BRANCHES,
  className,
  memories,
  project,
}: AgentMemorySummaryStaticProps) {
  const active = memories.filter(
    (memory) =>
      memory.status === 'active' &&
      (memory.scope === 'global' || memory.projectId === project.id)
  );
  const pendingCount = memories.filter(
    (memory) =>
      memory.status === 'pending_confirm' &&
      (memory.scope === 'global' || memory.projectId === project.id)
  ).length;
  const sourceCounts = new Map<MemorySourceKind, number>();
  for (const memory of active) {
    const kind = memory.provenance.sourceKind;
    sourceCounts.set(kind, (sourceCounts.get(kind) ?? 0) + 1);
  }
  const safeFiles = project.files.filter((file) => file.cloudSafe);
  const lineage = activeBranchId
    ? getThreadBranchLineage(branches, activeBranchId)
    : [];

  return (
    <section
      className={cn('flex flex-col gap-4 text-sm', className)}
      data-slot="agent-memory-summary-static"
    >
      <header className="flex flex-col gap-1">
        <h3 className="text-base font-semibold">{project.name}</h3>
        {project.description && (
          <p className="text-muted-foreground">{project.description}</p>
        )}
      </header>

      {project.instructions && (
        <div className="flex flex-col gap-1.5">
          <h4 className="text-xs font-semibold text-muted-foreground uppercase">
            Instructions
          </h4>
          <p className="line-clamp-4 rounded-md border bg-muted/40 px-3 py-2 whitespace-pre-line">
            {project.instructions}
          </p>
        </div>
      )}

      <div className="flex flex-col gap-1.5">
        <h4 className="text-xs font-semibold text-muted-foreground uppercase">
          Files
        </h4>
        {safeFiles.length === 0 ? (
          <p className="text-muted-foreground">No cloud-safe files attached.</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {safeFiles.map((file) => (
              <li key={file.id} className="flex min-w-0 items-center gap-2">
                <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate">{file.title}</span>
                <span
                  className={cn(
                    memoryPillClassName,
                    'border-emerald-600/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                  )}
                >
                  <ShieldCheckIcon aria-hidden className="size-3" />
                  CloudSafe
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="flex flex-col gap-1.5">
        <h4 className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground uppercase">
          <Lightbulb aria-hidden className="size-3.5" />
          Memory
        </h4>
        <p>
          <span className="font-medium">{active.length}</span> active
          {pendingCount > 0 && (
            <span className="text-muted-foreground">
              {' '}
              · {pendingCount} awaiting review
            </span>
          )}
        </p>
        {sourceCounts.size > 0 && (
          <ul className="flex flex-wrap gap-1">
            {[...sourceCounts].map(([kind, count]) => (
              <li
                key={kind}
                className={cn(
                  memoryPillClassName,
                  kind === 'user_explicit'
                    ? 'border-emerald-600/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                    : 'border-border text-muted-foreground'
                )}
              >
                {MEMORY_SOURCE_LABELS[kind]} · {count}
              </li>
            ))}
          </ul>
        )}
      </div>

      {lineage.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <h4 className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground uppercase">
            <GitBranchIcon aria-hidden className="size-3.5" />
            Branch
          </h4>
          <ol className="flex flex-wrap items-center gap-1 text-xs">
            {lineage.map((branch, index) => {
              const version = getBranchVersionLabel(branch);

              return (
                <li key={branch.id} className="flex items-center gap-1">
                  {index > 0 && (
                    <span aria-hidden className="text-muted-foreground">
                      /
                    </span>
                  )}
                  <span
                    className={cn(
                      memoryPillClassName,
                      branch.id === activeBranchId
                        ? 'border-primary/40 bg-primary/10 text-foreground'
                        : 'border-border text-muted-foreground'
                    )}
                  >
                    {branch.label}
                    {version && <span className="font-mono">{version}</span>}
                  </span>
                </li>
              );
            })}
          </ol>
        </div>
      )}
    </section>
  );
}
