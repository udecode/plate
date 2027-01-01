'use client';

import { cn } from 'cn';
import {
  ArrowUpToLineIcon,
  FileUpIcon,
  Loader2Icon,
  TriangleAlertIcon,
  XIcon,
} from 'lucide-react';
import { focusEditor } from 'platejs/dom';
import * as React from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import {
  detectFormat,
  type DocumentImportOptions,
  FORMAT_CHOICES,
  FORMAT_LABELS,
  isPlausibleImportDrag,
  plural,
  useDocumentImport,
} from '@/registry/components/editor/document-import';
import {
  FloatingPopover,
  FloatingPopoverContent,
  FloatingPopoverTrigger,
} from '@/registry/components/editor/floating-popover';
import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';
import { ToolbarButton } from '@/registry/components/editor/toolbar';

export type { DocumentImportOptions };

type DocumentImportController = ReturnType<typeof useDocumentImport>;

const DocumentImportContext =
  React.createContext<DocumentImportController | null>(null);

function ImportFileInput({
  controller: { formats, importFile },
  onPick,
  ref,
}: {
  controller: DocumentImportController;
  onPick?: () => void;
  ref: React.Ref<HTMLInputElement>;
}) {
  return (
    <input
      ref={ref}
      accept={formats.flatMap(({ extensions }) => extensions).join(',')}
      className="hidden"
      tabIndex={-1}
      type="file"
      aria-hidden
      onChange={(event) => {
        const file = event.currentTarget.files?.[0];

        event.currentTarget.value = '';
        onPick?.();
        void importFile(file);
      }}
    />
  );
}

/**
 * Opens the parent `ImportDropzone` file chooser from a menu item. Render
 * `input` outside the menu, which unmounts before the file is picked.
 */
export function useImportFilePicker() {
  const controller = React.useContext(DocumentImportContext);
  const inputRef = React.useRef<HTMLInputElement>(null);

  if (!controller) {
    throw new Error('useImportFilePicker requires a parent ImportDropzone.');
  }

  return {
    browse: () => inputRef.current?.click(),
    disabled: controller.disabled,
    input: <ImportFileInput ref={inputRef} controller={controller} />,
  };
}

export function ImportDropzone({
  children,
  className,
  onImport,
  plugins,
  schema,
}: DocumentImportOptions & {
  children: React.ReactNode;
  className?: string;
}) {
  const controller = useDocumentImport({ onImport, plugins, schema });
  const [isDragging, setIsDragging] = React.useState(false);
  const [prevDisabled, setPrevDisabled] = React.useState(controller.disabled);

  if (prevDisabled !== controller.disabled) {
    setPrevDisabled(controller.disabled);
    if (controller.disabled) setIsDragging(false);
  }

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

  const dropLabel = `Drop a ${FORMAT_CHOICES.format(
    controller.formats.map(({ format }) => FORMAT_LABELS[format])
  )} file to ${
    controller.effectiveMode === 'replace'
      ? 'replace document'
      : 'insert at cursor'
  }`;

  return (
    <DocumentImportContext.Provider value={controller}>
      <div
        className={cn(
          'relative flex h-full max-h-full min-h-0 w-full min-w-0 flex-col print:h-auto print:max-h-none',
          className
        )}
        data-slot="import-dropzone-frame"
        data-state={isDragging && !controller.disabled ? 'dragging' : 'idle'}
        onDragLeave={(event) => {
          if (
            event.relatedTarget instanceof Node &&
            event.currentTarget.contains(event.relatedTarget)
          ) {
            return;
          }
          setIsDragging(false);
        }}
        onDragOverCapture={(event) => {
          if (controller.disabled) return;
          if (
            !(event.target instanceof Node) ||
            !event.currentTarget.contains(event.target)
          ) {
            return;
          }
          if (
            event.target instanceof Element &&
            event.target.closest(
              '[data-slot="import-dropzone"], [data-slot="upload-dropzone"], [data-drag-over]'
            )
          ) {
            setIsDragging(false);

            return;
          }
          if (!isPlausibleImportDrag(event.dataTransfer, controller.formats)) {
            return;
          }
          event.preventDefault();
          event.dataTransfer.dropEffect = 'copy';
          setIsDragging(true);
        }}
        onDropCapture={(event) => {
          setIsDragging(false);
          if (!event.dataTransfer.types.includes('Files')) return;
          if (
            !(event.target instanceof Node) ||
            !event.currentTarget.contains(event.target)
          ) {
            return;
          }
          if (
            event.target instanceof Element &&
            event.target.closest(
              '[data-slot="import-dropzone"], [data-slot="upload-dropzone"], [data-drag-over]'
            )
          ) {
            return;
          }
          const file = event.dataTransfer.files[0];
          const format = file ? detectFormat(file) : null;
          const supported = controller.formats.some(
            (spec) => spec.format === format
          );

          if (!supported && controller.uploadInstalled) return;
          event.preventDefault();
          event.stopPropagation();
          if (controller.disabled || !file) return;
          if (event.dataTransfer.files.length > 1) {
            toast.info('Importing the first file only.');
          }
          void controller.importFile(file);
        }}
      >
        {children}
        {isDragging && !controller.disabled && (
          <div
            className="pointer-events-none absolute inset-2 z-50 flex items-center justify-center rounded-lg border-2 border-dashed border-primary/60 bg-background/85 backdrop-blur-xs transition-opacity duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]"
            data-slot="import-dropzone-overlay"
          >
            <p className="flex items-center gap-2 text-sm font-medium">
              <FileUpIcon className="size-4 text-primary" />
              {dropLabel}
            </p>
          </div>
        )}
      </div>
    </DocumentImportContext.Provider>
  );
}

function ImportToolbarButtonStandalone(options: DocumentImportOptions) {
  const controller = useDocumentImport(options);

  return <ImportToolbarButtonView controller={controller} />;
}

type ImportToolbarButtonProps =
  | DocumentImportOptions
  | Readonly<{
      onImport?: undefined;
      plugins?: undefined;
      schema?: undefined;
    }>;

export function ImportToolbarButton(props: ImportToolbarButtonProps = {}) {
  const inherited = React.useContext(DocumentImportContext);

  if (props.onImport && props.plugins) {
    return (
      <ImportToolbarButtonStandalone
        onImport={props.onImport}
        plugins={props.plugins}
        schema={props.schema}
      />
    );
  }
  if (!inherited) {
    throw new Error(
      'ImportToolbarButton requires onImport and plugins props or a parent ImportDropzone.'
    );
  }

  return <ImportToolbarButtonView controller={inherited} />;
}

function ImportToolbarButtonView({
  controller,
}: {
  controller: DocumentImportController;
}) {
  const {
    disabled,
    dismissReport,
    editor,
    effectiveMode,
    formats,
    importFile,
    isImporting,
    isProposing,
    lastImport,
    replaceDisabled,
    setMode,
    syncApi,
  } = controller;
  const contentRef = React.useRef<HTMLDivElement>(null);
  const pointerOpenedRef = React.useRef(false);
  const [open, setOpen] = React.useState(false);
  const [isDragging, setIsDragging] = React.useState(false);
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const suppressFinalFocusRef = React.useRef(false);

  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen) suppressFinalFocusRef.current = false;
    setIsDragging(false);
    setOpen(nextOpen);
  };

  const browse = () => {
    // Focusing the editor while the OS file chooser opens would steal focus
    // back from it.
    suppressFinalFocusRef.current = true;
    setOpen(false);
    fileInputRef.current?.click();
  };

  return (
    <FloatingPopover open={open} onOpenChange={handleOpenChange} modal={false}>
      <FloatingPopoverTrigger>
        <ToolbarButton
          className="relative"
          aria-busy={isImporting || undefined}
          disabled={disabled}
          pressed={open}
          tooltip="Import"
          isDropdown
          onKeyDown={() => {
            pointerOpenedRef.current = false;
          }}
          onPointerDown={() => {
            pointerOpenedRef.current = true;
          }}
        >
          {isImporting ? (
            <Loader2Icon className="size-4 animate-spin" />
          ) : (
            <ArrowUpToLineIcon className="size-4" />
          )}
          {lastImport && (
            <span
              className="absolute top-1 right-1 size-1.5 rounded-full bg-amber-500"
              aria-hidden
              data-slot="import-warning-dot"
            />
          )}
        </ToolbarButton>
      </FloatingPopoverTrigger>

      <ImportFileInput
        ref={fileInputRef}
        controller={controller}
        onPick={() => setOpen(false)}
      />

      <FloatingPopoverContent
        ref={contentRef}
        align="start"
        aria-label="Import options"
        className="w-[min(20rem,calc(100vw-1.5rem))] rounded-lg border bg-popover p-0 text-popover-foreground shadow-md"
        onFinalFocus={(event) => {
          event.preventDefault();
          if (suppressFinalFocusRef.current) {
            suppressFinalFocusRef.current = false;

            return;
          }
          focusEditor(editor);
        }}
        onInitialFocus={(event) => {
          if (!pointerOpenedRef.current) return;
          event.preventDefault();
          contentRef.current?.focus({ preventScroll: true });
        }}
      >
        <div className="flex flex-col gap-3 p-3.5">
          <div className="flex flex-col gap-1.5">
            <div
              className="grid grid-cols-2 gap-0.5 rounded-md bg-muted p-0.5"
              aria-label="Import destination"
              data-slot="import-destination"
              role="group"
            >
              {(
                [
                  ['replace', 'Replace'],
                  ['insert', 'Insert at cursor'],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  className="rounded-[5px] px-2 py-1 text-xs font-medium text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs"
                  aria-pressed={effectiveMode === value}
                  disabled={
                    disabled || (value === 'replace' && replaceDisabled)
                  }
                  type="button"
                  onClick={() => setMode(value)}
                >
                  {label}
                </button>
              ))}
            </div>
            <p
              className="text-xs text-muted-foreground"
              data-slot="import-hint"
            >
              {effectiveMode === 'replace'
                ? 'Replaces the document and keeps Word comments, tracked changes, and layout.'
                : syncApi !== null
                  ? 'Live collaboration inserts at the cursor instead of replacing the document.'
                  : isProposing
                    ? 'Suggesting mode inserts at the cursor. Switch to Editing to replace.'
                    : 'Inserts content at the cursor with undo support.'}
            </p>
          </div>

          <div
            className={cn(
              'flex flex-col items-center gap-2 rounded-md border border-dashed px-4 py-5 text-center transition-colors',
              'data-[state=dragging]:border-primary data-[state=dragging]:bg-primary/5',
              disabled && 'opacity-50'
            )}
            data-slot="import-dropzone"
            data-state={isDragging ? 'dragging' : 'idle'}
            onDragLeave={(event) => {
              if (
                event.relatedTarget instanceof Node &&
                event.currentTarget.contains(event.relatedTarget)
              ) {
                return;
              }
              setIsDragging(false);
            }}
            onDragOver={(event) => {
              if (!event.dataTransfer.types.includes('Files')) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = disabled ? 'none' : 'copy';
              if (!disabled) setIsDragging(true);
            }}
            onDrop={(event) => {
              if (!event.dataTransfer.types.includes('Files')) return;
              event.preventDefault();
              setIsDragging(false);
              if (disabled) return;
              const file = event.dataTransfer.files[0];

              if (!file) return;
              if (event.dataTransfer.files.length > 1) {
                toast.info('Importing the first file only.');
              }
              setOpen(false);
              void importFile(file);
            }}
          >
            <FileUpIcon
              className={cn(
                'size-5 text-muted-foreground transition-colors',
                isDragging && 'text-foreground'
              )}
            />
            <p className="text-sm text-foreground">
              Drop a file here or{' '}
              <button
                className="font-medium underline underline-offset-4 outline-none hover:text-foreground focus-visible:rounded-sm focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none"
                disabled={disabled}
                type="button"
                onClick={browse}
              >
                browse
              </button>
            </p>
            <div className="flex flex-wrap justify-center gap-1">
              {formats.map(({ extensions, format }) => (
                <span
                  key={format}
                  className="rounded-sm border bg-muted/50 px-1.5 py-px font-mono text-[11px] text-muted-foreground"
                  data-slot="import-format"
                >
                  {extensions[0]}
                </span>
              ))}
            </div>
          </div>
        </div>

        {lastImport && (
          <div className="border-t px-3.5 py-2.5" data-slot="import-warnings">
            <div className="flex items-center gap-2">
              <TriangleAlertIcon className="size-3.5 shrink-0 text-amber-600 dark:text-amber-500" />
              <p className="flex min-w-0 flex-1 text-xs font-medium">
                <MiddleTruncate>{lastImport.fileName}</MiddleTruncate>
              </p>
              <span className="shrink-0 text-xs text-muted-foreground">
                {plural(lastImport.warnings.length, 'warning')}
              </span>
              <Button
                className="-mr-1 shrink-0"
                aria-label="Dismiss import warnings"
                size="icon-xs"
                type="button"
                variant="ghost"
                onClick={dismissReport}
              >
                <XIcon />
              </Button>
            </div>
            <ul className="mt-1.5 flex max-h-28 list-disc flex-col gap-1 overflow-y-auto pl-5 text-xs text-muted-foreground">
              {lastImport.warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          </div>
        )}
      </FloatingPopoverContent>
    </FloatingPopover>
  );
}
