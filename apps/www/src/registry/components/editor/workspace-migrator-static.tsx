import type { MigrationReport } from 'platejs/workspace/migrator';
import * as React from 'react';

import { cn } from '@/lib/utils';
import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';

export function WorkspaceMigratorStatic({
  className,
  report,
}: {
  className?: string;
  report: MigrationReport;
}) {
  return (
    <section
      className={cn(
        'rounded-lg border border-border bg-card text-card-foreground',
        className
      )}
      data-slot="workspace-migrator-static"
    >
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
        <div>
          <h3 className="text-sm font-semibold">
            Workspace Migration ({report.source})
          </h3>
          <p className="text-xs text-muted-foreground">
            {report.stats.documentsCount} docs ·{' '}
            {report.stats.recordTablesCount} Records ·{' '}
            {report.stats.rewrittenLinks} rewritten links ·{' '}
            {report.cloudSafePrivateCount} CloudSafe private
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs font-medium">
          <span className="rounded-md bg-muted px-2 py-0.5">
            Fidelity {report.fidelityScore}%
          </span>
          {report.stats.quarantinedCount > 0 ? (
            <span className="rounded-md bg-destructive/10 px-2 py-0.5 text-destructive">
              {report.stats.quarantinedCount} quarantined
            </span>
          ) : null}
        </div>
      </header>

      <div className="grid gap-4 p-4 md:grid-cols-2">
        <div className="space-y-2">
          <h4 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
            Migrated Documents
          </h4>
          <ul className="space-y-1.5 text-xs">
            {report.documents.slice(0, 12).map((doc) => (
              <li
                className="flex items-center justify-between gap-2 rounded-md border border-border/60 px-2.5 py-1.5"
                key={doc.vaultPath}
              >
                <MiddleTruncate className="font-mono">
                  {doc.vaultPath}
                </MiddleTruncate>
                <span className="shrink-0 text-[11px] text-muted-foreground">
                  {doc.cloudSafe.private ? 'CloudSafe: private' : 'Cloud-ready'}
                </span>
              </li>
            ))}
          </ul>
        </div>

        <div className="space-y-2">
          <h4 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
            Loss &amp; Fidelity Ledger
          </h4>
          {report.ledger.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              Zero losses or quarantine findings.
            </p>
          ) : (
            <ul className="space-y-1.5 text-xs">
              {report.ledger.slice(0, 12).map((item) => (
                <li
                  className="rounded-md border border-border/60 px-2.5 py-1.5"
                  key={`${item.code}-${item.sourcePath ?? ''}-${item.detail}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium">{item.code}</span>
                    <span className="text-[10px] text-muted-foreground uppercase">
                      {item.severity}
                    </span>
                  </div>
                  <p className="mt-0.5 text-muted-foreground">{item.detail}</p>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}
