'use client';

import {
  Archive,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Download,
  FileText,
  FileUp,
  Lock,
  Table,
  TriangleAlert,
} from 'lucide-react';
import {
  exportMigratedVaultZip,
  migrateWorkspace,
  type MigrationInput,
  type MigrationInputEntry,
  type MigrationReport,
  type MigrationSourceFormat,
} from 'platejs/labs/workspace/migrator';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { cn } from '@/lib/utils';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import {
  WorkspaceMigratorPage,
  WorkspaceMigratorSourceFile,
  WorkspaceMigratorTable,
} from '@/registry/components/editor/workspace-migrator-document';
import {
  getReviewItems,
  getSkippedNote,
  LIST_FORMAT,
  plural,
  type WorkspaceMigratorReviewItem,
} from '@/registry/components/editor/workspace-migrator-review';

export type WorkspaceMigratorPresetItem = Readonly<{
  description: string;
  id: MigrationSourceFormat;
  label: string;
  makeInput: () => MigrationInput;
  /** Readable files to show before the import when `makeInput` returns bytes. */
  previewFiles?: ReadonlyArray<Readonly<{ path: string; text: string }>>;
}>;

type Stage =
  | Readonly<{ exportedName: string | null; report: MigrationReport }>
  | Readonly<{ error: string }>
  | null;

type FileItem = Readonly<{
  icon: 'file' | 'table';
  isNested?: boolean;
  isPrivate?: boolean;
  label: string;
  note?: string;
  path: string;
}>;

type FileSection = Readonly<{ items: readonly FileItem[]; label: string }>;

const ACCEPTED_FILES = '.zip,.md,.markdown,.csv,.enex,.html,.htm,.docx';
const TEXT_FILE = /\.(?:csv|enex|html?|markdown|md|txt|xhtml)$/iu;
const SYSTEM_FILE = /(?:^|\/)(?:__MACOSX\/|\.DS_Store$)/u;
const SETTINGS_FILE = /(?:^|\/)(?:\.obsidian|\.trash|logseq)\//iu;

/** The files a preset will import, without the settings the migrator skips. */
const getSourceFiles = (
  preset: WorkspaceMigratorPresetItem
): readonly MigrationInputEntry[] => {
  if (preset.previewFiles) return preset.previewFiles;

  const input = preset.makeInput();
  return input.kind === 'zip'
    ? [{ bytes: input.bytes, path: input.filename ?? `${preset.label}.zip` }]
    : input.entries.filter(
        ({ path }) => !SYSTEM_FILE.test(path) && !SETTINGS_FILE.test(path)
      );
};

const readDirectory = (directory: FileSystemDirectoryEntry) => {
  const reader = directory.createReader();
  const readNext = async (): Promise<readonly FileSystemEntry[]> => {
    const batch = await new Promise<readonly FileSystemEntry[]>(
      (resolve, reject) => {
        reader.readEntries(resolve, reject);
      }
    );
    return batch.length === 0 ? batch : [...batch, ...(await readNext())];
  };
  return readNext();
};

type PickedFile = Readonly<{ file: File; path: string }>;

const readEntry = async (
  entry: FileSystemEntry
): Promise<readonly PickedFile[]> => {
  if (entry.isDirectory) {
    const children = await readDirectory(entry as FileSystemDirectoryEntry);
    const files = await Promise.all(children.map(readEntry));
    return files.flat();
  }
  const file = await new Promise<File>((resolve, reject) => {
    (entry as FileSystemFileEntry).file(resolve, reject);
  });
  return [{ file, path: entry.fullPath.slice(1) }];
};

const toMigrationInput = async (
  picked: readonly PickedFile[]
): Promise<MigrationInput> => {
  const [first] = picked;
  if (picked.length === 1 && /\.zip$/iu.test(first.path)) {
    return {
      bytes: new Uint8Array(await first.file.arrayBuffer()),
      filename: first.path,
      kind: 'zip',
    };
  }

  // Logseq is detected by top-level `pages/`, so drop the picked folder's name.
  const root = `${first?.path.split('/')[0]}/`;
  const isInFolder = picked.every(({ path }) => path.startsWith(root));
  return {
    entries: await Promise.all(
      picked
        .filter(({ path }) => !SYSTEM_FILE.test(path))
        .map(async ({ file, path }) => ({
          bytes: new Uint8Array(await file.arrayBuffer()),
          path: isInFolder ? path.slice(root.length) : path,
          ...(TEXT_FILE.test(path) ? { text: await file.text() } : {}),
        }))
    ),
    kind: 'entries',
  };
};

/** Finds the imported version of a source file, so the page stays in place. */
const findImportedPath = (report: MigrationReport, sourcePath: string | null) =>
  report.documents.find((doc) => doc.sourcePath === sourcePath)?.vaultPath ??
  report.records.find((record) => record.sourcePath === sourcePath)?.basePath ??
  report.documents.find((doc) => doc.sourcePath.startsWith(`${sourcePath}#`))
    ?.vaultPath ??
  report.documents[0]?.vaultPath ??
  report.records[0]?.basePath ??
  null;

const getImportedSections = (
  report: MigrationReport,
  sourceOrder: readonly string[]
): readonly FileSection[] => {
  const rowPaths = new Set(
    report.records.flatMap(({ rowNotePaths }) => rowNotePaths)
  );
  const documents = new Map(
    report.documents.map((doc) => [doc.vaultPath, doc])
  );
  const orderIndex = (sourcePath: string) => {
    const base = sourcePath.split('#')[0] ?? sourcePath;
    const index = sourceOrder.indexOf(base);
    return index === -1 ? Number.MAX_SAFE_INTEGER : index;
  };
  const pages = report.documents
    .filter(({ vaultPath }) => !rowPaths.has(vaultPath))
    .sort((a, b) => orderIndex(a.sourcePath) - orderIndex(b.sourcePath));

  return [
    {
      items: pages.map((doc) => ({
        icon: 'file' as const,
        isPrivate: doc.cloudSafe.private,
        label: doc.title,
        path: doc.vaultPath,
      })),
      label: 'Pages',
    },
    {
      items: report.records.flatMap((record) => [
        {
          icon: 'table' as const,
          isPrivate: record.cloudSafe.private,
          label: record.name,
          note: plural(record.rows.length, 'row'),
          path: record.basePath,
        },
        ...record.rows.map((row) => ({
          icon: 'file' as const,
          isNested: true,
          isPrivate: documents.get(row.rowNotePath)?.cloudSafe.private,
          label: row.title,
          path: row.rowNotePath,
        })),
      ]),
      label: 'Databases',
    },
  ].filter(({ items }) => items.length > 0);
};

const getImportSummary = ({ assets, documents, records }: MigrationReport) => {
  const attachments = assets.filter(({ bytes }) => bytes);
  return LIST_FORMAT.format([
    ...(documents.length > 0 ? [plural(documents.length, 'page')] : []),
    ...(records.length > 0 ? [plural(records.length, 'database')] : []),
    ...(attachments.length > 0
      ? [plural(attachments.length, 'attachment')]
      : []),
  ]);
};

function FileIcon({ icon }: Pick<FileItem, 'icon'>) {
  return icon === 'table' ? (
    <Table
      aria-hidden="true"
      className="size-4 shrink-0 text-muted-foreground"
    />
  ) : (
    <FileText
      aria-hidden="true"
      className="size-4 shrink-0 text-muted-foreground"
    />
  );
}

function PrivateIcon() {
  return (
    <Lock
      aria-label="Private"
      className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400"
    />
  );
}

function FileTree({
  onSelect,
  sections,
  selectedPath,
  touch = false,
}: {
  onSelect: (path: string) => void;
  sections: readonly FileSection[];
  selectedPath: string | null;
  touch?: boolean;
}) {
  return sections.map((section) => (
    <div className="mb-3" key={section.label}>
      <p
        className={cn(
          'py-1 text-xs font-medium text-muted-foreground',
          touch ? 'px-3' : 'px-2'
        )}
      >
        {section.label}
      </p>
      <ul className={touch ? 'space-y-1' : 'space-y-0.5'}>
        {section.items.map((item) => (
          <li key={item.path}>
            <button
              aria-current={item.path === selectedPath ? 'page' : undefined}
              className={cn(
                'flex w-full items-center gap-1.5 rounded-md text-left text-sm text-muted-foreground outline-none hover:bg-muted/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring',
                touch ? 'h-11 px-3' : 'h-8 px-2',
                item.isNested && (touch ? 'ps-8' : 'ps-7'),
                item.path === selectedPath &&
                  'bg-muted font-medium text-foreground hover:bg-muted'
              )}
              onClick={() => onSelect(item.path)}
              title={item.label}
              type="button"
            >
              <FileIcon icon={item.icon} />
              <span className="min-w-0 flex-1 truncate">{item.label}</span>
              {item.isPrivate ? <PrivateIcon /> : null}
              {item.note ? (
                <span className="shrink-0 text-xs font-normal text-muted-foreground">
                  {item.note}
                </span>
              ) : null}
            </button>
          </li>
        ))}
      </ul>
    </div>
  ));
}

function ReviewList({
  items,
  onSelect,
  reviewedIds,
}: {
  items: readonly WorkspaceMigratorReviewItem[];
  onSelect: (item: WorkspaceMigratorReviewItem) => void;
  reviewedIds: ReadonlySet<string>;
}) {
  return (
    <ul className="divide-y">
      {items.map((item) => {
        const isReviewed = reviewedIds.has(item.id);
        const content = (
          <>
            {isReviewed ? (
              <Check
                aria-hidden="true"
                className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400"
              />
            ) : (
              <TriangleAlert
                aria-hidden="true"
                className={cn(
                  'mt-0.5 size-4 shrink-0',
                  item.tone === 'blocked'
                    ? 'text-destructive'
                    : 'text-amber-600 dark:text-amber-400'
                )}
              />
            )}
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium break-words">
                {item.title}
              </span>
              <span className="mt-0.5 block text-sm break-words text-muted-foreground">
                {item.description}
              </span>
            </span>
          </>
        );

        return (
          <li key={item.id}>
            {item.targetPath === null ? (
              <div className="flex gap-3 px-4 py-3">{content}</div>
            ) : (
              <button
                className="flex w-full gap-3 px-4 py-3 text-left transition-colors outline-none hover:bg-muted/60 focus-visible:bg-muted"
                onClick={() => onSelect(item)}
                type="button"
              >
                {content}
                <ChevronRight
                  aria-hidden="true"
                  className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                />
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function WorkspaceMigratorWorkbench({
  className,
  presets,
  title = 'Workspace migrator',
}: {
  className?: string;
  presets: readonly WorkspaceMigratorPresetItem[];
  /** Accessible name of the workbench. */
  title?: string;
}) {
  const [presetId, setPresetId] = React.useState<MigrationSourceFormat | null>(
    null
  );
  const [uploadName, setUploadName] = React.useState<string | null>(null);
  const [stage, setStage] = React.useState<Stage>(null);
  const [openPath, setOpenPath] = React.useState<string | null>(null);
  const [highlight, setHighlight] =
    React.useState<WorkspaceMigratorReviewItem | null>(null);
  const [reviewedIds, setReviewedIds] = React.useState<ReadonlySet<string>>(
    () => new Set()
  );
  const [visit, setVisit] = React.useState(0);
  const [isMarkupVisible, setIsMarkupVisible] = React.useState(false);
  const [isReviewOpen, setIsReviewOpen] = React.useState(false);
  const [isFileListOpen, setIsFileListOpen] = React.useState(false);
  const [isDownloaded, setIsDownloaded] = React.useState(false);
  const [isDragging, setIsDragging] = React.useState(false);
  const [isImporting, setIsImporting] = React.useState(false);
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const canvasRef = React.useRef<HTMLDivElement | null>(null);
  const runRef = React.useRef(0);
  const wasSheetOpenRef = React.useRef(false);

  React.useEffect(() => {
    if (!isDragging) return undefined;
    const clear = () => setIsDragging(false);
    window.addEventListener('dragend', clear);
    window.addEventListener('drop', clear);
    return () => {
      window.removeEventListener('dragend', clear);
      window.removeEventListener('drop', clear);
    };
  }, [isDragging]);

  React.useEffect(() => {
    if (!isDownloaded) return undefined;
    const timeout = setTimeout(() => setIsDownloaded(false), 3000);
    return () => clearTimeout(timeout);
  }, [isDownloaded]);

  const isSheetOpen = isReviewOpen || isFileListOpen;
  React.useEffect(() => {
    if (wasSheetOpenRef.current && !isSheetOpen) {
      canvasRef.current?.focus({ preventScroll: true });
    }
    wasSheetOpenRef.current = isSheetOpen;
  }, [isSheetOpen]);

  const preset = presets.find(({ id }) => id === presetId) ?? presets[0];
  const sourceFiles =
    uploadName === null && preset ? getSourceFiles(preset) : [];
  const sourceLabel = uploadName ?? preset?.label ?? 'Choose a source';
  const imported = stage && 'report' in stage ? stage : null;
  const report = imported?.report ?? null;
  const failure = stage && 'error' in stage ? stage.error : null;
  const reviewItems = report ? getReviewItems(report) : [];
  const skippedNote = report ? getSkippedNote(report) : null;

  const sections = report
    ? getImportedSections(
        report,
        sourceFiles.map(({ path }) => path)
      )
    : sourceFiles.length > 0
      ? [
          {
            items: sourceFiles.map(({ path }) => ({
              icon: /\.csv$/iu.test(path)
                ? ('table' as const)
                : ('file' as const),
              label: path,
              path,
            })),
            label: 'Files',
          },
        ]
      : [];
  const fileItems = sections.flatMap(({ items }) => items);
  const selected =
    fileItems.find(({ path }) => path === openPath) ?? fileItems[0];
  const selectedPath = selected?.path ?? null;

  const page = report?.documents.find(
    ({ vaultPath }) => vaultPath === selectedPath
  );
  const table = report?.records.find(
    ({ basePath }) => basePath === selectedPath
  );
  const parentTable = report?.records.find(
    ({ rowNotePaths }) =>
      selectedPath !== null && rowNotePaths.includes(selectedPath)
  );
  const sourceFile = report
    ? undefined
    : sourceFiles.find(({ path }) => path === selectedPath);
  const markup = page?.markdown ?? table?.baseYaml;
  const openHighlight =
    highlight?.targetPath === selectedPath ? highlight : null;

  const openFile = (
    path: string | null,
    item: WorkspaceMigratorReviewItem | null = null
  ) => {
    setOpenPath(path);
    setHighlight(item);
    setVisit((count) => count + 1);
    setIsFileListOpen(false);
  };

  const resetTo = (nextUploadName: string | null) => {
    runRef.current += 1;
    setUploadName(nextUploadName);
    setStage(null);
    setIsImporting(false);
    setIsDownloaded(false);
    setIsMarkupVisible(false);
    setIsReviewOpen(false);
    setIsFileListOpen(false);
    setReviewedIds(new Set());
    openFile(null);
    return runRef.current;
  };

  const importWorkspace = (
    input: MigrationInput | Promise<MigrationInput>,
    run: number,
    sourcePath: string | null
  ) => {
    setIsImporting(true);
    void Promise.resolve(input)
      .then((value) => migrateWorkspace(value))
      .then(
        (nextReport) => {
          if (runRef.current !== run) return;
          setIsImporting(false);
          if (nextReport.documents.length + nextReport.records.length === 0) {
            setStage({ error: 'There are no pages or databases in it.' });
            return;
          }
          setStage({ exportedName: null, report: nextReport });
          openFile(findImportedPath(nextReport, sourcePath));
        },
        (error: unknown) => {
          if (runRef.current !== run) return;
          setIsImporting(false);
          setStage({
            error:
              error instanceof Error
                ? error.message
                : 'The files could not be read.',
          });
        }
      );
  };

  const uploadFiles = (
    files: Promise<readonly PickedFile[]>,
    names: readonly string[]
  ) => {
    if (names.length === 0) return;
    const run = resetTo(
      names.length === 1 ? names[0] : plural(names.length, 'file')
    );
    importWorkspace(files.then(toMigrationInput), run, null);
  };

  const dropFiles = (transfer: DataTransfer) => {
    const entries = Array.from(transfer.items ?? []).flatMap((item) =>
      typeof item.webkitGetAsEntry === 'function'
        ? (item.webkitGetAsEntry() ?? [])
        : []
    );
    if (entries.length > 0) {
      uploadFiles(
        Promise.all(entries.map(readEntry)).then((picked) => picked.flat()),
        entries.map(({ name }) => name)
      );
      return;
    }
    const files = Array.from(transfer.files ?? []);
    uploadFiles(
      Promise.resolve(files.map((file) => ({ file, path: file.name }))),
      files.map(({ name }) => name)
    );
  };

  const downloadZip = (current: MigrationReport) => {
    const exportedName = `migrated-workspace-${current.source}.zip`;
    const url = URL.createObjectURL(
      new Blob([exportMigratedVaultZip(current).slice()], {
        type: 'application/zip',
      })
    );
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = exportedName;
    anchor.click();
    URL.revokeObjectURL(url);
    setStage({ exportedName, report: current });
    setIsDownloaded(true);
  };

  const primaryAction = (buttonClassName: string) => {
    if (report) {
      return (
        <Button
          className={buttonClassName}
          onClick={() => downloadZip(report)}
          type="button"
        >
          {isDownloaded ? <Check /> : <Download />}
          {isDownloaded ? 'Downloaded' : 'Download .zip'}
        </Button>
      );
    }
    if (preset && uploadName === null) {
      return (
        <Button
          aria-busy={isImporting || undefined}
          className={buttonClassName}
          disabled={isImporting}
          onClick={() => {
            runRef.current += 1;
            importWorkspace(preset.makeInput(), runRef.current, selectedPath);
          }}
          type="button"
        >
          Import {plural(sourceFiles.length, 'file')}
        </Button>
      );
    }
    return (
      <Button
        className={buttonClassName}
        onClick={() => fileInputRef.current?.click()}
        type="button"
      >
        <FileUp />
        Choose files
      </Button>
    );
  };

  const unreviewedItems = reviewItems.filter(({ id }) => !reviewedIds.has(id));
  const reviewLabel =
    unreviewedItems.length > 0
      ? `${unreviewedItems.length} to review`
      : 'Reviewed';
  const hasBlocked = unreviewedItems.some(({ tone }) => tone === 'blocked');

  const statusText = imported
    ? imported.exportedName
      ? `Exported ${imported.exportedName}`
      : `${getImportSummary(imported.report)} imported`
    : failure === null
      ? isImporting
        ? `Importing ${sourceLabel}`
        : uploadName === null
          ? `${sourceLabel} · ${plural(sourceFiles.length, 'file')} ready to import`
          : `Importing ${sourceLabel}`
      : `${sourceLabel} was not imported`;

  return (
    <div
      className={cn(
        '@container relative flex h-[640px] min-h-0 flex-col overflow-hidden rounded-xl border bg-background text-foreground shadow-xs',
        className
      )}
      data-slot="workspace-migrator-workbench"
      onDragLeave={(event) => {
        const next = event.relatedTarget;
        if (!(next instanceof Node && event.currentTarget.contains(next))) {
          setIsDragging(false);
        }
      }}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
        setIsDragging(true);
      }}
      onDrop={(event) => {
        setIsDragging(false);
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        dropFiles(event.dataTransfer);
      }}
    >
      <h2 className="sr-only">{title}</h2>
      <header className="flex h-12 shrink-0 items-center justify-between gap-2 border-b px-2">
        <DropdownMenu>
          <DropdownMenuTrigger>
            <Button
              aria-label={`Source: ${sourceLabel}`}
              className="min-w-0 shrink px-2 data-[state=open]:bg-muted"
              size="sm"
              type="button"
              variant="ghost"
            >
              <Archive className="text-muted-foreground" />
              <span className="min-w-0 truncate">{sourceLabel}</span>
              <ChevronDown className="text-muted-foreground" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-56">
            {presets.map((item) => (
              <DropdownMenuCheckboxItem
                checked={uploadName === null && item.id === preset?.id}
                key={item.id}
                onSelect={() => {
                  setPresetId(item.id);
                  resetTo(null);
                }}
              >
                {item.label}
              </DropdownMenuCheckboxItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => fileInputRef.current?.click()}>
              <FileUp />
              Upload .zip or files…
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <input
          accept={ACCEPTED_FILES}
          aria-label="Upload an export"
          className="hidden"
          multiple
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            event.target.value = '';
            uploadFiles(
              Promise.resolve(files.map((file) => ({ file, path: file.name }))),
              files.map(({ name }) => name)
            );
          }}
          ref={fileInputRef}
          type="file"
        />

        <div className="flex shrink-0 items-center gap-1.5">
          {reviewItems.length > 0 ? (
            <Button
              aria-haspopup="dialog"
              onClick={() => setIsReviewOpen(true)}
              size="sm"
              type="button"
              variant="ghost"
            >
              {unreviewedItems.length > 0 ? (
                <span
                  aria-hidden="true"
                  className={cn(
                    'size-1.5 rounded-full',
                    hasBlocked ? 'bg-destructive' : 'bg-amber-500'
                  )}
                />
              ) : (
                <Check
                  aria-hidden="true"
                  className="size-3.5 text-emerald-600 dark:text-emerald-400"
                />
              )}
              {reviewLabel}
            </Button>
          ) : null}
          {primaryAction('hidden h-8 min-w-40 @3xl:inline-flex')}
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col @3xl:flex-row">
        <nav
          aria-label="Files"
          className="hidden w-[220px] shrink-0 overflow-y-auto border-r bg-muted/20 px-1.5 py-2 @3xl:block"
        >
          <FileTree
            onSelect={openFile}
            sections={sections}
            selectedPath={selectedPath}
          />
        </nav>

        {selected ? (
          <div className="flex h-11 shrink-0 items-center gap-1 border-b px-2 @3xl:hidden">
            <button
              aria-haspopup="dialog"
              className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left text-sm font-medium outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => setIsFileListOpen(true)}
              type="button"
            >
              <FileIcon icon={selected.icon} />
              <span className="min-w-0 truncate">{selected.label}</span>
              {selected.isPrivate ? <PrivateIcon /> : null}
              <ChevronDown
                aria-hidden="true"
                className="size-4 shrink-0 text-muted-foreground"
              />
              <span className="ms-auto shrink-0 text-xs font-normal text-muted-foreground">
                {plural(fileItems.length, report ? 'item' : 'file')}
              </span>
            </button>
            {markup === undefined ? null : (
              <Button
                aria-label="View source"
                aria-pressed={isMarkupVisible}
                className="text-muted-foreground transition-none aria-pressed:bg-muted aria-pressed:text-foreground"
                onClick={() => setIsMarkupVisible(!isMarkupVisible)}
                size="icon-sm"
                type="button"
                variant="ghost"
              >
                <Code2 />
              </Button>
            )}
          </div>
        ) : null}

        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="hidden h-10 shrink-0 items-center gap-3 border-b px-4 @3xl:flex">
            <div
              className="flex min-w-0 flex-1 items-center gap-1.5 text-xs text-muted-foreground"
              role="status"
            >
              {parentTable ? (
                <>
                  <button
                    className="min-w-0 shrink-0 truncate rounded-sm text-foreground/80 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() => openFile(parentTable.basePath)}
                    type="button"
                  >
                    {parentTable.name}
                  </button>
                  <span aria-hidden="true">·</span>
                </>
              ) : null}
              {imported ? (
                <Check
                  aria-hidden="true"
                  className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400"
                />
              ) : null}
              <span className="min-w-0 truncate">{statusText}</span>
            </div>
            {selected?.isPrivate ? (
              <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs text-muted-foreground">
                <PrivateIcon />
                Private · local only
              </span>
            ) : null}
            {markup === undefined ? null : (
              <Button
                aria-pressed={isMarkupVisible}
                className="text-muted-foreground transition-none aria-pressed:bg-muted aria-pressed:text-foreground"
                onClick={() => setIsMarkupVisible(!isMarkupVisible)}
                size="sm"
                type="button"
                variant="ghost"
              >
                <Code2 />
                View source
              </Button>
            )}
          </div>

          <div
            aria-label={selected?.label ?? title}
            className="min-h-0 flex-1 overflow-y-auto outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            key={visit}
            ref={canvasRef}
            role="region"
            tabIndex={-1}
          >
            {markup !== undefined && isMarkupVisible ? (
              <pre className="px-5 py-6 font-mono text-[0.8125rem] leading-6 break-words whitespace-pre-wrap @3xl:px-8">
                {markup}
              </pre>
            ) : report && page ? (
              <WorkspaceMigratorPage
                document={page}
                highlight={openHighlight}
                links={{
                  assets: new Map(
                    report.assets.map((asset) => [asset.vaultPath, asset])
                  ),
                  onOpen: openFile,
                  titles: new Map(
                    report.documents.map((doc) => [doc.vaultPath, doc.title])
                  ),
                }}
                record={parentTable}
              />
            ) : table ? (
              <WorkspaceMigratorTable
                highlight={openHighlight}
                onOpen={openFile}
                record={table}
              />
            ) : sourceFile ? (
              <WorkspaceMigratorSourceFile file={sourceFile} />
            ) : (
              <div className="flex h-full flex-col items-center justify-center gap-1 px-6 text-center text-sm">
                {failure === null ? (
                  <p className="text-muted-foreground">
                    {uploadName === null
                      ? 'Drop an export here, or choose files to import.'
                      : `Importing ${uploadName}`}
                  </p>
                ) : (
                  <div role="alert">
                    <p className="font-medium">
                      {`Couldn't import ${sourceLabel}`}
                    </p>
                    <p className="mt-1 text-muted-foreground">{failure}</p>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="shrink-0 space-y-2 border-t bg-background p-3 @3xl:hidden">
        <div
          className="flex h-4 items-center justify-center gap-1.5 text-xs text-muted-foreground"
          role="status"
        >
          {imported ? (
            <Check
              aria-hidden="true"
              className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400"
            />
          ) : null}
          <span className="min-w-0 truncate">{statusText}</span>
        </div>
        {primaryAction('h-10 w-full')}
      </div>

      {isDragging ? (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-background/90 p-6 text-center text-sm font-medium">
          Drop a .zip, a folder, or files to import them
        </div>
      ) : null}

      <Sheet onOpenChange={setIsFileListOpen} open={isFileListOpen}>
        <SheetContent className="w-[85vw] gap-0" side="left">
          <SheetHeader className="border-b">
            <SheetTitle className="text-base">{sourceLabel}</SheetTitle>
            <SheetDescription>
              {plural(fileItems.length, report ? 'item' : 'file')}
            </SheetDescription>
          </SheetHeader>
          <div className="min-h-0 flex-1 overflow-y-auto p-2">
            <FileTree
              onSelect={openFile}
              sections={sections}
              selectedPath={selectedPath}
              touch
            />
          </div>
        </SheetContent>
      </Sheet>

      <Sheet onOpenChange={setIsReviewOpen} open={isReviewOpen}>
        <SheetContent className="w-[85vw] gap-0">
          <SheetHeader className="border-b">
            <SheetTitle className="text-base">{reviewLabel}</SheetTitle>
            <SheetDescription>
              Pick an item to see it on the page.
            </SheetDescription>
          </SheetHeader>
          <div className="min-h-0 flex-1 overflow-y-auto">
            <ReviewList
              items={reviewItems}
              onSelect={(item) => {
                setReviewedIds((prev) => new Set([...prev, item.id]));
                setIsMarkupVisible(false);
                setIsReviewOpen(false);
                openFile(item.targetPath, item);
              }}
              reviewedIds={reviewedIds}
            />
          </div>
          {skippedNote ? (
            <p className="border-t px-4 py-3 text-xs text-muted-foreground">
              {skippedNote}
            </p>
          ) : null}
        </SheetContent>
      </Sheet>
    </div>
  );
}
