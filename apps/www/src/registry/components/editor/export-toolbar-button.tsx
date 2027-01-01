'use client';

import { cn } from 'cn';
import { ArrowDownToLineIcon, CopyIcon, Loader2Icon } from 'lucide-react';
import { hasPlugin } from 'platejs';
import {
  AuthoredPlugin,
  type AuthoredView,
  authoredChanges,
  authoredSetView,
  authoredView,
} from 'platejs/authored';
import { commentsAttachment, commentsGetThreads } from 'platejs/comments';
import { CommentsPlugin } from 'platejs/comments/react';
import { focusEditor, getEditableElement } from 'platejs/dom';
import { HtmlPlugin } from 'platejs/html';
import { MarkdownPlugin } from 'platejs/markdown';
import { useEditor, useEditorSelector } from 'platejs/react';
import * as React from 'react';
import { createPortal } from 'react-dom';

import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  buildPreflightSummary,
  type CleanProjection,
  copyHtml,
  copyMarkdown,
  type DocumentExport,
  downloadHtml,
  downloadMarkdown,
  downloadWord,
  type ExportFormat,
  getOwnerDocument,
  type HtmlOutputMode,
  type HtmlTheme,
  nameExport,
  type PageSizePreset,
  printDocument,
  readEditorPageSettings,
  type WordProjection,
} from '@/registry/components/editor/document-export';
import { useDocxSource } from '@/registry/components/editor/docx-source';
import {
  FloatingPopover,
  FloatingPopoverContent,
  FloatingPopoverTrigger,
} from '@/registry/components/editor/floating-popover';
import { ToolbarButton } from '@/registry/components/editor/toolbar';
import { useUserDirectory } from '@/registry/components/editor/user-directory';

type ExportSelectOption<T extends string> = { label: string; value: T };

function ExportSelect<T extends string>({
  disabled,
  id,
  options,
  value,
  onValueChange,
}: Readonly<{
  disabled?: boolean;
  id: string;
  options: ReadonlyArray<ExportSelectOption<T>>;
  value: T;
  onValueChange: (value: T) => void;
}>) {
  return (
    <Select
      disabled={disabled}
      value={value}
      onValueChange={(nextValue) => {
        const option = options.find((item) => item.value === nextValue);

        if (option) onValueChange(option.value);
      }}
    >
      <SelectTrigger id={id} className="w-40" size="sm">
        <SelectValue>
          {options.find((option) => option.value === value)?.label}
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

const HTML_OUTPUT_OPTIONS: ReadonlyArray<ExportSelectOption<HtmlOutputMode>> = [
  { label: 'Styled page', value: 'styled' },
  { label: 'Clean HTML', value: 'semantic' },
];

const HTML_THEME_OPTIONS: ReadonlyArray<ExportSelectOption<HtmlTheme>> = [
  { label: 'Match app', value: 'auto' },
  { label: 'Light', value: 'light' },
  { label: 'Dark', value: 'dark' },
];

function ExportSwitch({
  checked,
  disabled,
  id,
  labelId,
  onCheckedChange,
}: Readonly<{
  checked: boolean;
  disabled?: boolean;
  id: string;
  labelId: string;
  onCheckedChange: (checked: boolean) => void;
}>) {
  return (
    <button
      id={id}
      aria-checked={checked}
      aria-labelledby={labelId}
      className={cn(
        'peer relative inline-flex h-[18px] w-8 shrink-0 cursor-pointer items-center rounded-full border border-transparent shadow-xs transition-colors outline-none after:absolute after:-inset-x-3 after:-inset-y-2 focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50',
        checked ? 'bg-primary' : 'bg-input dark:bg-input/80'
      )}
      disabled={disabled}
      role="switch"
      type="button"
      onClick={() => onCheckedChange(!checked)}
    >
      <span
        className={cn(
          'pointer-events-none block size-3.5 rounded-full bg-background ring-0 transition-transform dark:bg-foreground',
          checked
            ? 'translate-x-3.5 dark:bg-primary-foreground'
            : 'translate-x-0.5'
        )}
      />
    </button>
  );
}

const SUBMIT_LABELS: Readonly<Record<ExportFormat, string>> = {
  docx: 'Download .docx',
  html: 'Download .html',
  markdown: 'Download .md',
  pdf: 'Print / Save as PDF',
};

const NARROW_VIEWPORT_QUERY = '(max-width: 639px)';
const SELECT_LAYER_SELECTOR = '[role="listbox"], [data-slot="select-content"]';

const subscribeNarrowViewport = (onChange: () => void) => {
  const query = window.matchMedia(NARROW_VIEWPORT_QUERY);

  query.addEventListener('change', onChange);

  return () => query.removeEventListener('change', onChange);
};

/**
 * Export options for phone-width windows. The page stays undimmed and
 * interactive so the canvas above keeps showing the copy being exported.
 */
function ExportSheet({
  children,
  container,
  onInitialFocus,
  onOutsidePress,
  triggerRef,
}: Readonly<{
  children: React.ReactNode;
  container: Element;
  onInitialFocus: (sheet: HTMLElement) => void;
  onOutsidePress: () => void;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
}>) {
  const sheetRef = React.useRef<HTMLDialogElement>(null);
  const handleInitialFocus = React.useEffectEvent(onInitialFocus);
  const handleOutsidePress = React.useEffectEvent(onOutsidePress);

  React.useEffect(() => {
    const sheet = sheetRef.current;

    if (!sheet) return undefined;
    handleInitialFocus(sheet);

    const { ownerDocument } = sheet;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Element;

      if (
        sheet.contains(target) ||
        triggerRef.current?.contains(target) ||
        target.closest?.(SELECT_LAYER_SELECTOR)
      ) {
        return;
      }
      handleOutsidePress();
    };

    ownerDocument.addEventListener('pointerdown', onPointerDown, true);

    return () =>
      ownerDocument.removeEventListener('pointerdown', onPointerDown, true);
  }, [triggerRef]);

  // An open Select turns off pointer events on the body, so the sheet turns
  // its own back on. Otherwise a tap on it would count as an outside press.
  return createPortal(
    <dialog
      ref={sheetRef}
      aria-label="Export options"
      className="pointer-events-auto fixed inset-x-0 bottom-0 z-40 m-0 max-h-[calc(100dvh-1rem)] w-auto overflow-y-auto overscroll-contain rounded-t-2xl border border-b-0 bg-popover p-0 pb-[env(safe-area-inset-bottom)] text-popover-foreground shadow-lg outline-none print:hidden"
      data-slot="export-sheet"
      tabIndex={-1}
      open
    >
      {children}
    </dialog>,
    container
  );
}

/** `primary` renders a filled, always-labeled button for a slim toolbar. */
export function ExportToolbarButton({
  align = 'start',
  className,
  filename,
  variant = 'toolbar',
}: {
  align?: 'center' | 'end' | 'start';
  className?: string;
  filename?: string;
  variant?: 'primary' | 'toolbar';
} = {}) {
  const fieldId = React.useId();
  const editor = useEditor();
  const htmlInstalled = hasPlugin(editor, HtmlPlugin);
  const markdownInstalled = hasPlugin(editor, MarkdownPlugin);
  const docxSource = useDocxSource();
  const docxSourceRef = React.useRef(docxSource);

  React.useLayoutEffect(() => {
    docxSourceRef.current = docxSource;
  }, [docxSource]);
  const userDirectory = useUserDirectory();
  const mountedRef = React.useRef(true);
  const exportingRef = React.useRef(false);
  const suppressFinalFocusRef = React.useRef(false);
  const contentRef = React.useRef<HTMLDivElement>(null);
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const sheetOpenRef = React.useRef(false);
  const pointerOpenedRef = React.useRef(false);
  const removePrintFrameRef = React.useRef<(() => void) | null>(null);
  const isMobile = React.useSyncExternalStore(
    subscribeNarrowViewport,
    () => window.matchMedia(NARROW_VIEWPORT_QUERY).matches,
    () => false
  );
  const [isExporting, setIsExporting] = React.useState(false);
  const [open, setOpen] = React.useState(false);
  const [openedView, setOpenedView] = React.useState<AuthoredView | null>(null);
  const [format, setFormat] = React.useState<ExportFormat>('docx');
  const [cleanCopy, setCleanCopy] = React.useState(false);
  const [htmlOutput, setHtmlOutput] = React.useState<HtmlOutputMode>('styled');
  const [htmlTheme, setHtmlTheme] = React.useState<HtmlTheme>('auto');
  const [pageNumber, setPageNumber] = React.useState(false);
  const [pageSize, setPageSize] = React.useState<PageSizePreset>('default');
  const [projectionChoice, setProjectionChoice] =
    React.useState<CleanProjection>();
  const [wordProjectionChoice, setWordProjectionChoice] =
    React.useState<WordProjection>();

  React.useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
      removePrintFrameRef.current?.();
      removePrintFrameRef.current = null;
    };
  }, []);

  // FloatingPopover returns focus only from its own content.
  React.useEffect(() => {
    if (open) {
      sheetOpenRef.current = isMobile;

      return undefined;
    }
    if (!sheetOpenRef.current) return undefined;
    sheetOpenRef.current = false;
    if (suppressFinalFocusRef.current) return undefined;
    const timer = setTimeout(() => focusEditor(editor), 0);

    return () => clearTimeout(timer);
  }, [editor, isMobile, open]);

  const exportMeta = useEditorSelector(
    () => {
      if (!open) return '0:0:0:0';
      const changes = hasPlugin(editor, AuthoredPlugin)
        ? authoredChanges(editor).length
        : 0;
      let rangeThreads = 0;
      let changeThreads = 0;

      if (hasPlugin(editor, CommentsPlugin)) {
        for (const { id } of commentsGetThreads(editor)) {
          const status = commentsAttachment(editor, id)?.status;

          if (status === 'attached') rangeThreads += 1;
          else if (status === 'pending') changeThreads += 1;
        }
      }
      const hasPageSettings = readEditorPageSettings(editor) !== null;

      return `${changes}:${rangeThreads}:${changeThreads}:${hasPageSettings ? '1' : '0'}`;
    },
    { dependsOn: ['document', 'configuration'] }
  );
  const [changesFlag, rangeThreadsFlag, changeThreadsFlag, pageSettingsFlag] =
    exportMeta.split(':');
  const changeCount = Number(changesFlag);
  const unresolved = changeCount > 0;
  const hasStoredPageSettings = pageSettingsFlag === '1';
  const activeFormat: ExportFormat =
    format === 'markdown' && !markdownInstalled ? 'docx' : format;
  const effectiveHtmlOutput: HtmlOutputMode =
    htmlOutput === 'semantic' && !htmlInstalled ? 'styled' : htmlOutput;
  const hasRetainedSource = Boolean(docxSource?.source);
  const projection: CleanProjection =
    projectionChoice ??
    (openedView?.mode === 'original' ? 'accepted' : 'proposed');
  const wordProjection: WordProjection = cleanCopy
    ? 'accepted'
    : unresolved
      ? (wordProjectionChoice ?? 'review')
      : 'review';
  const dropsComments = activeFormat !== 'docx' || cleanCopy;
  // Word anchors a thread on a tracked change only while the change is tracked.
  // A copy without comments drops that thread too.
  const commentCount =
    Number(rangeThreadsFlag) +
    (dropsComments || wordProjection === 'review'
      ? Number(changeThreadsFlag)
      : 0);
  const exportedProjection =
    activeFormat === 'docx' ? wordProjection : projection;
  const canvasPreview =
    unresolved && exportedProjection !== 'review' ? exportedProjection : null;
  const hidesComments = open && dropsComments;

  React.useLayoutEffect(() => {
    if (!openedView || !canvasPreview) return undefined;
    if (!hasPlugin(editor, AuthoredPlugin)) return undefined;
    authoredSetView(editor, {
      mode: canvasPreview === 'accepted' ? 'original' : 'accepted',
    });

    return () => authoredSetView(editor, openedView);
  }, [canvasPreview, editor, openedView]);

  React.useLayoutEffect(() => {
    if (!hidesComments) return undefined;
    const editable = getEditableElement(editor);
    const target = editable?.closest('[data-slot="editor-frame"]') ?? editable;

    target?.setAttribute('data-export-clean-preview', '');

    return () => target?.removeAttribute('data-export-clean-preview');
  }, [editor, hidesComments]);

  const hasDocumentDefaultPageSize =
    activeFormat === 'docx'
      ? hasRetainedSource && !cleanCopy
      : hasStoredPageSettings;
  const effectivePageSizeChoice: PageSizePreset =
    pageSize === 'letter' && !hasDocumentDefaultPageSize ? 'default' : pageSize;
  const formatOptions: Array<ExportSelectOption<ExportFormat>> = [
    { label: 'Word', value: 'docx' },
    { label: 'PDF', value: 'pdf' },
    { label: 'HTML', value: 'html' },
    ...(markdownInstalled
      ? [{ label: 'Markdown', value: 'markdown' } as const]
      : []),
  ];
  const suggestionOptions: Array<ExportSelectOption<WordProjection>> = [
    ...(activeFormat === 'docx'
      ? [{ label: 'Track changes', value: 'review' } as const]
      : []),
    { label: 'Accept changes', value: 'proposed' },
    { label: 'Reject changes', value: 'accepted' },
  ];
  const pageSizeOptions: Array<ExportSelectOption<PageSizePreset>> = [
    ...(hasDocumentDefaultPageSize
      ? [
          {
            label: activeFormat === 'docx' ? 'Original' : 'Document',
            value: 'default',
          } as const,
          { label: 'Letter', value: 'letter' } as const,
        ]
      : [{ label: 'Letter', value: 'default' } as const]),
    { label: 'A4', value: 'a4' },
  ];

  // One export at a time: a second click while Word, HTML, or Print is still
  // working would otherwise race the first for the same document.
  const startExport = (
    task: (job: DocumentExport) => Promise<void> | void,
    { returnsFocus = true }: Readonly<{ returnsFocus?: boolean }> = {}
  ) => {
    if (exportingRef.current) return;
    suppressFinalFocusRef.current = !returnsFocus;
    setOpen(false);
    const pending = task({
      changeCount,
      cleanCopy,
      commentCount,
      editor,
      filename,
      getDocxSource: () => docxSourceRef.current,
      htmlOutput: effectiveHtmlOutput,
      htmlTheme,
      isMounted: () => mountedRef.current,
      pageNumber,
      pageSize,
      projection,
      userDirectory,
      wordProjectionChoice,
    });

    if (!pending) return;
    exportingRef.current = true;
    setIsExporting(true);
    void pending.finally(() => {
      exportingRef.current = false;
      if (mountedRef.current) setIsExporting(false);
    });
  };

  const handleExport = () => {
    if (activeFormat === 'pdf') {
      startExport((job) => printDocument(job, removePrintFrameRef), {
        returnsFocus: false,
      });
    } else if (activeFormat === 'html') {
      startExport(downloadHtml);
    } else if (activeFormat === 'markdown') {
      startExport(downloadMarkdown);
    } else {
      startExport(downloadWord);
    }
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen && exportingRef.current) return;
    if (nextOpen) {
      suppressFinalFocusRef.current = false;
      setProjectionChoice(undefined);
      setWordProjectionChoice(undefined);
      setOpenedView(
        hasPlugin(editor, AuthoredPlugin) ? authoredView(editor) : null
      );
    }
    setOpen(nextOpen);
  };

  const showSuggestions = unresolved && !(activeFormat === 'docx' && cleanCopy);
  const preflightSummary = open
    ? buildPreflightSummary({
        changeCount,
        cleanCopy,
        commentCount,
        format: activeFormat,
        hasRetainedSource,
        htmlOutput: effectiveHtmlOutput,
        htmlTheme,
        pageNumber,
        pageSize: effectivePageSizeChoice,
        projection,
        stem: nameExport({ editor, filename }, exportedProjection).stem,
        wordProjection,
      })
    : '';

  const triggerProps = {
    'aria-busy': isExporting || undefined,
    disabled: isExporting,
    onKeyDown: () => {
      pointerOpenedRef.current = false;
    },
    onPointerDown: () => {
      pointerOpenedRef.current = true;
    },
  };

  const panel = (
    <>
      <div
        className={cn(
          'flex flex-col gap-2.5 p-3',
          isMobile && 'min-h-[17.25rem]'
        )}
      >
        <div
          className={cn(
            'grid gap-0.5 rounded-md bg-muted p-0.5',
            markdownInstalled ? 'grid-cols-4' : 'grid-cols-3'
          )}
          aria-label="Export format"
          role="group"
        >
          {formatOptions.map(({ label, value }) => (
            <button
              key={value}
              className="rounded-[5px] px-2 py-1 text-xs font-medium text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs"
              aria-pressed={activeFormat === value}
              disabled={isExporting}
              type="button"
              onClick={() => setFormat(value)}
            >
              {label}
            </button>
          ))}
        </div>

        {activeFormat === 'docx' && (
          <div className="flex items-center justify-between gap-3">
            <Label
              id={`${fieldId}-include-review-label`}
              className="cursor-pointer text-sm font-normal text-foreground"
              htmlFor={`${fieldId}-include-review`}
            >
              Include comments & changes
            </Label>
            <ExportSwitch
              id={`${fieldId}-include-review`}
              checked={!cleanCopy}
              disabled={isExporting}
              labelId={`${fieldId}-include-review-label`}
              onCheckedChange={(checked) => setCleanCopy(!checked)}
            />
          </div>
        )}

        {showSuggestions && (
          <div className="grid grid-cols-[1fr_auto] items-center gap-3">
            <Label
              className="text-sm font-normal text-foreground"
              htmlFor={`${fieldId}-suggestions`}
            >
              Suggestions
            </Label>
            <ExportSelect<WordProjection>
              id={`${fieldId}-suggestions`}
              disabled={isExporting}
              options={suggestionOptions}
              value={activeFormat === 'docx' ? wordProjection : projection}
              onValueChange={(next) => {
                if (activeFormat === 'docx') {
                  setWordProjectionChoice(next);
                  if (next !== 'review') setProjectionChoice(next);
                } else if (next !== 'review') {
                  setProjectionChoice(next);
                  setWordProjectionChoice(next);
                }
              }}
            />
          </div>
        )}

        {(activeFormat === 'docx' || activeFormat === 'pdf') && (
          <>
            <div className="grid grid-cols-[1fr_auto] items-center gap-3">
              <Label
                className="text-sm font-normal text-foreground"
                htmlFor={`${fieldId}-page-size`}
              >
                Page size
              </Label>
              <ExportSelect<PageSizePreset>
                id={`${fieldId}-page-size`}
                disabled={isExporting}
                options={pageSizeOptions}
                value={effectivePageSizeChoice}
                onValueChange={setPageSize}
              />
            </div>

            <div className="flex items-center justify-between gap-3">
              <Label
                id={`${fieldId}-page-numbers-label`}
                className="cursor-pointer text-sm font-normal text-foreground"
                htmlFor={`${fieldId}-page-numbers`}
              >
                Page numbers
              </Label>
              <ExportSwitch
                id={`${fieldId}-page-numbers`}
                checked={pageNumber}
                disabled={isExporting}
                labelId={`${fieldId}-page-numbers-label`}
                onCheckedChange={setPageNumber}
              />
            </div>
          </>
        )}

        {activeFormat === 'html' && (
          <>
            {htmlInstalled && (
              <div className="grid grid-cols-[1fr_auto] items-center gap-3">
                <Label
                  className="text-sm font-normal text-foreground"
                  htmlFor={`${fieldId}-html-output`}
                >
                  Output
                </Label>
                <ExportSelect<HtmlOutputMode>
                  id={`${fieldId}-html-output`}
                  disabled={isExporting}
                  options={HTML_OUTPUT_OPTIONS}
                  value={effectiveHtmlOutput}
                  onValueChange={setHtmlOutput}
                />
              </div>
            )}

            {effectiveHtmlOutput === 'styled' && (
              <div className="grid grid-cols-[1fr_auto] items-center gap-3">
                <Label
                  className="text-sm font-normal text-foreground"
                  htmlFor={`${fieldId}-html-theme`}
                >
                  Theme
                </Label>
                <ExportSelect<HtmlTheme>
                  id={`${fieldId}-html-theme`}
                  disabled={isExporting}
                  options={HTML_THEME_OPTIONS}
                  value={htmlTheme}
                  onValueChange={setHtmlTheme}
                />
              </div>
            )}
          </>
        )}

        <p
          className={cn(
            'text-xs leading-snug text-pretty break-words text-muted-foreground',
            isMobile && 'mt-auto'
          )}
          data-slot="export-summary"
          title={preflightSummary}
        >
          {preflightSummary}
        </p>
      </div>

      <div className="flex items-center gap-2 border-t px-3 py-2.5">
        <Button
          className="flex-1"
          disabled={isExporting}
          size="sm"
          type="button"
          onClick={handleExport}
        >
          {SUBMIT_LABELS[activeFormat]}
        </Button>
        {(activeFormat === 'html' || activeFormat === 'markdown') && (
          <Button
            aria-label={
              activeFormat === 'html' ? 'Copy as HTML' : 'Copy as Markdown'
            }
            className="shrink-0"
            disabled={isExporting}
            size="sm"
            type="button"
            variant="outline"
            onClick={() =>
              startExport(activeFormat === 'html' ? copyHtml : copyMarkdown)
            }
          >
            <CopyIcon className="size-3.5" />
            {activeFormat === 'html' ? 'Copy HTML' : 'Copy Markdown'}
          </Button>
        )}
      </div>
    </>
  );

  return (
    <FloatingPopover
      // ExportSheet handles its own outside presses.
      isInside={() => isMobile}
      modal={false}
      open={open}
      onOpenChange={handleOpenChange}
    >
      <FloatingPopoverTrigger>
        {variant === 'primary' ? (
          <Button
            ref={triggerRef}
            className={cn('h-7 gap-1.5 px-2.5 text-xs font-medium', className)}
            size="sm"
            type="button"
            {...triggerProps}
          >
            {isExporting ? (
              <Loader2Icon className="size-3.5 animate-spin" />
            ) : (
              <ArrowDownToLineIcon className="size-3.5" />
            )}
            Export
          </Button>
        ) : (
          <ToolbarButton
            ref={triggerRef}
            className={className}
            pressed={open}
            tooltip="Export"
            isDropdown
            {...triggerProps}
          >
            {isExporting ? (
              <Loader2Icon className="size-4 animate-spin" />
            ) : (
              <ArrowDownToLineIcon className="size-4" />
            )}
          </ToolbarButton>
        )}
      </FloatingPopoverTrigger>

      {isMobile ? (
        open && (
          <ExportSheet
            container={getOwnerDocument(editor).body}
            onInitialFocus={(sheet) => {
              const target = pointerOpenedRef.current
                ? sheet
                : sheet.querySelector('button');

              target?.focus({ preventScroll: true });
            }}
            onOutsidePress={() => {
              suppressFinalFocusRef.current = true;
              setOpen(false);
            }}
            triggerRef={triggerRef}
          >
            {panel}
          </ExportSheet>
        )
      ) : (
        <FloatingPopoverContent
          ref={contentRef}
          align={align}
          aria-label="Export options"
          className="w-[min(21rem,calc(100vw-1.5rem))] gap-0 rounded-lg border bg-popover p-0 text-popover-foreground shadow-md"
          onInitialFocus={(event) => {
            if (!pointerOpenedRef.current) return;
            event.preventDefault();
            contentRef.current?.focus({ preventScroll: true });
          }}
          onFinalFocus={(event) => {
            event.preventDefault();
            if (suppressFinalFocusRef.current) {
              suppressFinalFocusRef.current = false;

              return;
            }
            focusEditor(editor);
          }}
        >
          {panel}
        </FloatingPopoverContent>
      )}
    </FloatingPopover>
  );
}
