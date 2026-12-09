'use client';

import {
  Archive,
  Check,
  Download,
  FileCode,
  FileText,
  FileUp,
  Link2,
  Lock,
  ShieldCheck,
  Table,
  TriangleAlert,
} from 'lucide-react';
import {
  exportMigratedVaultZip,
  migrateWorkspace,
  type MigratedDocument,
  type MigratedRecordTable,
  type MigrationInput,
  type MigrationInputEntry,
  type MigrationReport,
  type MigrationSourceFormat,
} from 'platejs/workspace/migrator';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';

export type WorkspaceMigratorPresetItem = Readonly<{
  description: string;
  id: MigrationSourceFormat;
  label: string;
  makeInput: () => MigrationInput;
}>;

export function WorkspaceMigratorWorkbench({
  className,
  presets,
  title = 'Workspace Migrator & CloudSafe Quarantine',
}: {
  className?: string;
  presets: readonly WorkspaceMigratorPresetItem[];
  title?: string;
}) {
  const [activePresetId, setActivePresetId] =
    React.useState<MigrationSourceFormat>(presets[0]?.id ?? 'notion');
  const [report, setReport] = React.useState<MigrationReport | null>(null);
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);
  const [isMigrating, setIsMigrating] = React.useState(false);
  const [selectedKind, setSelectedKind] = React.useState<'doc' | 'record'>(
    'doc'
  );
  const [selectedPath, setSelectedPath] = React.useState<string>('');
  const [ledgerFilter, setLedgerFilter] = React.useState<
    'all' | 'loss' | 'security'
  >('all');
  const [isDragging, setIsDragging] = React.useState(false);
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);

  const applyReport = React.useCallback((nextReport: MigrationReport) => {
    setReport(nextReport);
    const firstDoc = nextReport.documents[0];
    const firstRecord = nextReport.records[0];
    if (firstDoc) {
      setSelectedKind('doc');
      setSelectedPath(firstDoc.vaultPath);
    } else if (firstRecord) {
      setSelectedKind('record');
      setSelectedPath(firstRecord.basePath);
    } else {
      setSelectedPath('');
    }
  }, []);

  const runMigration = React.useCallback(
    async (input: MigrationInput) => {
      setIsMigrating(true);
      setErrorMessage(null);
      try {
        const nextReport = await migrateWorkspace(input);
        applyReport(nextReport);
      } catch (error) {
        setErrorMessage(
          error instanceof Error ? error.message : 'Migration failed.'
        );
      } finally {
        setIsMigrating(false);
      }
    },
    [applyReport]
  );

  React.useEffect(() => {
    const preset = presets.find((p) => p.id === activePresetId) ?? presets[0];
    if (!preset) return undefined;
    let cancelled = false;
    void migrateWorkspace(preset.makeInput())
      .then((nextReport) => {
        if (!cancelled) {
          setErrorMessage(null);
          applyReport(nextReport);
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setErrorMessage(
            error instanceof Error ? error.message : 'Migration failed.'
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activePresetId, applyReport, presets]);

  const handleFiles = React.useCallback(
    async (files: FileList | null) => {
      if (!files || files.length === 0) return;
      const firstFile = files[0];
      if (
        files.length === 1 &&
        firstFile &&
        firstFile.name.toLowerCase().endsWith('.zip')
      ) {
        const bytes = new Uint8Array(await firstFile.arrayBuffer());
        await runMigration({
          bytes,
          filename: firstFile.name,
          kind: 'zip',
        });
        return;
      }
      const entries: MigrationInputEntry[] = [];
      for (const file of Array.from(files)) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const path = file.webkitRelativePath || file.name;
        const lower = path.toLowerCase();
        const isText =
          lower.endsWith('.md') ||
          lower.endsWith('.markdown') ||
          lower.endsWith('.csv') ||
          lower.endsWith('.enex') ||
          lower.endsWith('.html') ||
          lower.endsWith('.htm') ||
          lower.endsWith('.txt');
        entries.push({
          bytes,
          path,
          ...(isText ? { text: await file.text() } : {}),
        });
      }
      await runMigration({ entries, kind: 'entries' });
    },
    [runMigration]
  );

  const handleDownloadZip = React.useCallback(() => {
    if (!report) return;
    const zipBytes = exportMigratedVaultZip(report);
    const copy = new Uint8Array(zipBytes.byteLength);
    copy.set(zipBytes);
    const blob = new Blob([copy.buffer], { type: 'application/zip' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `migrated-workspace-${report.source}.zip`;
    a.click();
    URL.revokeObjectURL(url);
  }, [report]);

  const selectedDoc: MigratedDocument | null =
    selectedKind === 'doc' && report
      ? (report.documents.find((d) => d.vaultPath === selectedPath) ??
        report.documents[0] ??
        null)
      : null;

  const selectedRecord: MigratedRecordTable | null =
    selectedKind === 'record' && report
      ? (report.records.find((r) => r.basePath === selectedPath) ??
        report.records[0] ??
        null)
      : null;

  const visibleLedger = React.useMemo(() => {
    if (!report) return [];
    if (ledgerFilter === 'all') return report.ledger;
    if (ledgerFilter === 'loss') {
      return report.ledger.filter(
        (e) => e.severity === 'loss' || e.severity === 'warning'
      );
    }
    return report.ledger.filter(
      (e) =>
        e.severity === 'quarantined' ||
        e.category === 'security' ||
        e.category === 'dlp' ||
        e.category === 'formula'
    );
  }, [ledgerFilter, report]);

  return (
    <div
      className={cn(
        '@container flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-background text-foreground shadow-xs',
        className
      )}
      data-slot="workspace-migrator-workbench"
      onDragLeave={() => setIsDragging(false)}
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragging(true);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setIsDragging(false);
        void handleFiles(e.dataTransfer.files);
      }}
    >
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-muted/30 px-4 py-3">
        <div className="flex items-center gap-2.5">
          <Archive className="size-4 text-foreground" />
          <div>
            <h2 className="text-sm leading-tight font-semibold">{title}</h2>
            <p className="text-xs text-muted-foreground">
              Offline ZIP/folder migration into clean .md + Records with
              rewritten [[wikilinks]] and CloudSafe quarantine
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            accept=".zip,.md,.markdown,.csv,.enex,.html,.htm,.docx"
            className="sr-only"
            multiple
            onChange={(e) => void handleFiles(e.target.files)}
            ref={fileInputRef}
            type="file"
          />
          <Button
            onClick={() => fileInputRef.current?.click()}
            size="sm"
            type="button"
            variant="outline"
          >
            <FileUp className="mr-1.5 size-3.5" />
            Drop / Upload Archive
          </Button>
          <Button
            disabled={!report || isMigrating}
            onClick={handleDownloadZip}
            size="sm"
            type="button"
          >
            <Download className="mr-1.5 size-3.5" />
            Export Clean Vault (.zip)
          </Button>
        </div>
      </header>

      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2">
        <div
          aria-label="Source workspace presets"
          className="flex flex-wrap items-center gap-1.5"
          role="tablist"
        >
          {presets.map((preset) => {
            const active = preset.id === activePresetId;
            return (
              <button
                aria-selected={active}
                className={cn(
                  'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                  active
                    ? 'bg-primary text-primary-foreground'
                    : 'bg-muted/60 text-muted-foreground hover:bg-muted hover:text-foreground'
                )}
                data-state={active ? 'active' : 'inactive'}
                key={preset.id}
                onClick={() => setActivePresetId(preset.id)}
                role="tab"
                type="button"
              >
                {preset.label}
              </button>
            );
          })}
        </div>

        {report ? (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/10 px-2 py-0.5 font-medium text-emerald-700 dark:text-emerald-300">
              <Check className="size-3" />
              Fidelity {report.fidelityScore}%
            </span>
            <span className="inline-flex items-center gap-1 rounded-md bg-muted px-2 py-0.5 text-muted-foreground">
              <Link2 className="size-3" />
              {report.stats.rewrittenLinks} links
            </span>
            {report.cloudSafePrivateCount > 0 ? (
              <span className="inline-flex items-center gap-1 rounded-md bg-amber-500/15 px-2 py-0.5 font-medium text-amber-800 dark:text-amber-300">
                <Lock className="size-3" />
                {report.cloudSafePrivateCount} CloudSafe private
              </span>
            ) : null}
            {report.stats.quarantinedCount > 0 ? (
              <span className="inline-flex items-center gap-1 rounded-md bg-destructive/10 px-2 py-0.5 font-medium text-destructive">
                <TriangleAlert className="size-3" />
                {report.stats.quarantinedCount} quarantined
              </span>
            ) : null}
          </div>
        ) : null}
      </div>

      {isDragging ? (
        <div className="border-b border-primary/60 bg-primary/10 px-4 py-3 text-center text-xs font-medium text-foreground">
          Drop your Notion .zip, Obsidian folder, Logseq graph, Evernote .enex,
          Confluence HTML, or .docx files to migrate locally
        </div>
      ) : null}

      {errorMessage ? (
        <div
          className="flex items-center gap-2 border-b border-destructive/30 bg-destructive/10 px-4 py-2.5 text-xs text-destructive"
          role="alert"
        >
          <TriangleAlert className="size-4 shrink-0" />
          <span>{errorMessage}</span>
        </div>
      ) : null}

      <div className="grid min-h-[460px] flex-1 divide-y divide-border @4xl:grid-cols-[240px_minmax(0,1fr)_300px] @4xl:divide-x @4xl:divide-y-0">
        {/* Left: Migrated Vault Tree */}
        <aside className="flex min-w-0 flex-col overflow-hidden bg-muted/15 p-3">
          <div className="mb-2 flex items-center justify-between text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
            <span>Clean Vault Output</span>
            <span>{report?.stats.documentsCount ?? 0} docs</span>
          </div>

          <div className="space-y-1 overflow-y-auto">
            {report?.documents.map((doc) => {
              const active =
                selectedKind === 'doc' &&
                selectedDoc?.vaultPath === doc.vaultPath;
              return (
                <button
                  className={cn(
                    'flex w-full items-center justify-between gap-1.5 rounded-md px-2 py-1.5 text-left text-xs transition-colors',
                    active
                      ? 'bg-accent font-medium text-accent-foreground'
                      : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'
                  )}
                  key={doc.vaultPath}
                  onClick={() => {
                    setSelectedKind('doc');
                    setSelectedPath(doc.vaultPath);
                  }}
                  type="button"
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <FileText className="size-3.5 shrink-0" />
                    <MiddleTruncate className="font-mono text-[11px]">
                      {doc.vaultPath}
                    </MiddleTruncate>
                  </span>
                  {doc.cloudSafe.private ? (
                    <Lock
                      aria-label="CloudSafe private"
                      className="size-3 shrink-0 text-amber-600 dark:text-amber-400"
                    />
                  ) : null}
                </button>
              );
            })}

            {report && report.records.length > 0 ? (
              <div className="pt-2">
                <div className="mb-1 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
                  Records (.base)
                </div>
                {report.records.map((rec) => {
                  const active =
                    selectedKind === 'record' &&
                    selectedRecord?.basePath === rec.basePath;
                  return (
                    <button
                      className={cn(
                        'flex w-full items-center justify-between gap-1.5 rounded-md px-2 py-1.5 text-left text-xs transition-colors',
                        active
                          ? 'bg-accent font-medium text-accent-foreground'
                          : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'
                      )}
                      key={rec.basePath}
                      onClick={() => {
                        setSelectedKind('record');
                        setSelectedPath(rec.basePath);
                      }}
                      type="button"
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        <Table className="size-3.5 shrink-0" />
                        <MiddleTruncate className="font-mono text-[11px]">
                          {rec.basePath}
                        </MiddleTruncate>
                      </span>
                      <span className="text-[10px] text-muted-foreground">
                        {rec.rows.length}r
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>
        </aside>

        {/* Center: Clean .md / Records Output */}
        <section className="flex min-w-0 flex-col p-4">
          {selectedDoc ? (
            <div className="flex h-full flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2.5">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <FileCode className="size-4 text-muted-foreground" />
                    <h3 className="truncate text-sm font-semibold">
                      {selectedDoc.title}
                    </h3>
                  </div>
                  <p className="flex min-w-0 items-center gap-1 font-mono text-[11px] text-muted-foreground">
                    <MiddleTruncate>{selectedDoc.sourcePath}</MiddleTruncate>
                    <span className="shrink-0">→</span>
                    <MiddleTruncate>{selectedDoc.vaultPath}</MiddleTruncate>
                  </p>
                </div>
                <span
                  className={cn(
                    'inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium',
                    selectedDoc.cloudSafe.private
                      ? 'bg-amber-500/15 text-amber-800 dark:text-amber-300'
                      : 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                  )}
                >
                  {selectedDoc.cloudSafe.private ? (
                    <>
                      <Lock className="size-3" />
                      CloudSafe: private (
                      {selectedDoc.cloudSafe.reasons.join(', ')})
                    </>
                  ) : (
                    <>
                      <ShieldCheck className="size-3" />
                      CloudSafe: verified clean
                    </>
                  )}
                </span>
              </div>

              <pre className="flex-1 overflow-auto rounded-lg border border-border bg-muted/30 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap">
                {selectedDoc.markdown}
              </pre>

              {selectedDoc.rewrittenLinks.length > 0 ? (
                <div className="rounded-lg border border-border/70 bg-muted/20 p-2.5">
                  <div className="mb-1.5 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
                    Rewritten Links ({selectedDoc.rewrittenLinks.length})
                  </div>
                  <ul className="space-y-1 text-xs">
                    {selectedDoc.rewrittenLinks.map((lnk) => (
                      <li
                        className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]"
                        key={`${lnk.from}-${lnk.to}-${lnk.status}`}
                      >
                        <span className="text-muted-foreground line-through">
                          {lnk.from}
                        </span>
                        <span>→</span>
                        <span
                          className={
                            lnk.status === 'resolved'
                              ? 'text-emerald-700 dark:text-emerald-300'
                              : 'text-amber-700 dark:text-amber-300'
                          }
                        >
                          {lnk.to}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          ) : selectedRecord ? (
            <div className="flex h-full flex-col gap-3">
              <div className="flex items-center justify-between border-b border-border pb-2.5">
                <div>
                  <h3 className="text-sm font-semibold">
                    {selectedRecord.name}
                  </h3>
                  <p className="font-mono text-[11px] text-muted-foreground">
                    {selectedRecord.basePath} · {selectedRecord.columns.length}{' '}
                    inferred columns · {selectedRecord.rows.length} rows
                  </p>
                </div>
              </div>
              <div className="overflow-x-auto rounded-lg border border-border">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-border bg-muted/40">
                    <tr>
                      {selectedRecord.columns.map((col) => (
                        <th className="px-2.5 py-2 font-medium" key={col.id}>
                          <div>{col.name}</div>
                          <div className="font-mono text-[10px] font-normal text-muted-foreground">
                            {col.kind}
                          </div>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {selectedRecord.rows.map((row) => (
                      <tr key={row.id}>
                        {selectedRecord.columns.map((col) => (
                          <td
                            className="px-2.5 py-1.5 font-mono text-[11px]"
                            key={col.id}
                          >
                            {String(row.cells[col.id] ?? '')}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <pre className="overflow-auto rounded-lg border border-border bg-muted/30 p-3 font-mono text-[11px]">
                {selectedRecord.baseYaml}
              </pre>
            </div>
          ) : (
            <div className="flex flex-1 items-center justify-center text-xs text-muted-foreground">
              {isMigrating
                ? 'Migrating workspace locally...'
                : 'Select a preset or drop a workspace archive.'}
            </div>
          )}
        </section>

        {/* Right: Loss & Fidelity Ledger + Quarantine */}
        <aside className="flex min-w-0 flex-col overflow-hidden bg-muted/10 p-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
              Loss &amp; Fidelity Ledger
            </span>
            <div className="flex items-center gap-1 text-[10px]">
              {(['all', 'security', 'loss'] as const).map((tab) => (
                <button
                  className={cn(
                    'rounded px-1.5 py-0.5 font-medium capitalize',
                    ledgerFilter === tab
                      ? 'bg-primary text-primary-foreground'
                      : 'bg-muted text-muted-foreground hover:text-foreground'
                  )}
                  key={tab}
                  onClick={() => setLedgerFilter(tab)}
                  type="button"
                >
                  {tab}
                </button>
              ))}
            </div>
          </div>

          <div className="flex-1 space-y-2 overflow-x-hidden overflow-y-auto">
            {visibleLedger.length === 0 ? (
              <div className="rounded-md border border-border/60 bg-background p-3 text-xs text-muted-foreground">
                No entries matching this filter.
              </div>
            ) : (
              visibleLedger.map((entry) => (
                <div
                  className="rounded-md border border-border/70 bg-background p-2.5 text-xs"
                  key={`${entry.code}-${entry.sourcePath ?? ''}-${entry.detail}`}
                >
                  <div className="flex min-w-0 items-center justify-between gap-1.5">
                    <span className="inline-flex min-w-0 items-center gap-1 font-mono text-[11px] font-semibold">
                      {entry.severity === 'quarantined' ? (
                        <TriangleAlert className="size-3 shrink-0 text-destructive" />
                      ) : entry.severity === 'loss' ? (
                        <TriangleAlert className="size-3 shrink-0 text-amber-600" />
                      ) : (
                        <Check className="size-3 shrink-0 text-muted-foreground" />
                      )}
                      <span className="truncate">{entry.code}</span>
                    </span>
                    <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground uppercase">
                      {entry.severity}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] leading-snug text-muted-foreground">
                    {entry.detail}
                  </p>
                </div>
              ))
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
