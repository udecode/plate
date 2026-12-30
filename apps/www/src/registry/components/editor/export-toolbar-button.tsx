'use client';

import { cn } from 'cn';
import { ArrowDownToLineIcon, CopyIcon, Loader2Icon } from 'lucide-react';
import {
  type Editor,
  hasPlugin,
  isElementNode,
  type NodeJSON,
  valueOf,
} from 'platejs';
import {
  AuthoredPlugin,
  type AuthoredView,
  projectAuthoredDocument,
  authoredChanges,
  authoredSetView,
  authoredView,
} from 'platejs/authored';
import { commentsAttachment, commentsGetThreads } from 'platejs/comments';
import { CommentsPlugin } from 'platejs/comments/react';
import { focusEditor, getEditableElement, resolveWindow } from 'platejs/dom';
import { HtmlPlugin, serializeHtml } from 'platejs/html';
import { MarkdownPlugin, serializeMarkdown } from 'platejs/markdown';
import {
  formatCssPageSize,
  type PageSettings,
  pageSettingsCodec,
} from 'platejs/pagination';
import { paginationGetPage } from 'platejs/pagination/react';
import { useEditor, useEditorSelector } from 'platejs/react';
import { renderStaticHtml } from 'platejs/static';
import * as React from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { DOCX_EXPORT_STYLES } from '@/registry/components/editor/docx-export';
import { useDocxSource } from '@/registry/components/editor/docx-source';
import {
  escapeHtml,
  printHtmlDocument,
  readAppStyles,
  stripDarkClass,
} from '@/registry/components/editor/export-document-shell';
import {
  FloatingPopover,
  FloatingPopoverContent,
  FloatingPopoverTrigger,
} from '@/registry/components/editor/floating-popover';
import { BaseEditorKit } from '@/registry/components/editor/plugins-static';
import { ToolbarButton } from '@/registry/components/editor/toolbar';
import { useUserDirectory } from '@/registry/components/editor/user-directory';

import { EditorStatic } from './editor-shell';

const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;

type CleanProjection = 'accepted' | 'proposed';
type ExportFormat = 'docx' | 'html' | 'markdown' | 'pdf';
type HtmlOutputMode = 'semantic' | 'styled';
type HtmlTheme = 'auto' | 'dark' | 'light';
type PageSizePreset = 'a4' | 'default' | 'letter';
type WordProjection = CleanProjection | 'review';

const loadDocx = () => import('platejs/docx');
const loadKatex = () => import('katex');

const A4_PAGE_SIZE = { height: '297mm', width: '210mm' } as const;
const LETTER_PAGE_SIZE = { height: '11in', width: '8.5in' } as const;
const MAX_DETAIL_WARNINGS = 2;

const downloadBlob = (
  blob: Blob,
  filename: string,
  ownerDocument: Document = document
) => {
  const url = URL.createObjectURL(blob);
  const link = ownerDocument.createElement('a');

  link.href = url;
  link.download = filename;
  ownerDocument.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
};

const plural = (count: number, noun: string) =>
  `${count} ${noun}${count === 1 ? '' : 's'}`;

const decodeStoredPageSettings = (value: unknown): PageSettings | null => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }

  const doc = value as {
    meta?: Record<string, unknown>;
    records?: Record<string, Record<string, unknown>>;
  };
  const sharedEntry = doc.records?.['shared-state']?.['layout.page'];

  if (
    typeof sharedEntry === 'object' &&
    sharedEntry !== null &&
    'value' in sharedEntry
  ) {
    try {
      const persisted = sharedEntry.value;
      const raw =
        typeof persisted === 'object' &&
        persisted !== null &&
        'value' in persisted
          ? persisted.value
          : persisted;

      if (raw != null) return pageSettingsCodec.decode(raw);
    } catch {
      // Ignore invalid persisted register entries and fall back to default print margins.
    }
  }

  const metaEntry = doc.meta?.['layout.page'];

  if (metaEntry != null) {
    try {
      return pageSettingsCodec.decode(metaEntry);
    } catch {
      return null;
    }
  }

  return null;
};

const readEditorPageSettings = (editor: Editor): PageSettings | null => {
  const stored = decodeStoredPageSettings(valueOf(editor));

  if (stored !== null) return stored;

  if (!hasPlugin(editor, 'pagination')) return null;

  try {
    return pageSettingsCodec.decode(paginationGetPage(editor));
  } catch {
    // Ignore invalid plugin page state and fall back to defaults.
  }

  return null;
};

const formatPrintPageRule = (
  settings: PageSettings | null,
  options: Readonly<{ pageNumber?: boolean; pageSize?: PageSizePreset }> = {}
): string => {
  const explicitPreset =
    options.pageSize && options.pageSize !== 'default'
      ? options.pageSize
      : undefined;
  const size = explicitPreset
    ? settings?.orientation
      ? formatCssPageSize({
          orientation: settings.orientation,
          preset: explicitPreset,
        })
      : explicitPreset === 'a4'
        ? 'A4'
        : explicitPreset
    : settings
      ? settings.orientation ||
        settings.size ||
        (settings.preset !== 'a4' && settings.preset !== 'letter')
        ? formatCssPageSize(settings)
        : settings.preset === 'a4'
          ? 'A4'
          : 'letter'
      : 'letter';
  const margins = settings
    ? typeof settings.margins === 'number'
      ? `${settings.margins}px`
      : `${settings.margins.top}px ${settings.margins.right}px ${settings.margins.bottom}px ${settings.margins.left}px`
    : '16mm';
  const declarations = [
    `size: ${size};`,
    `margin: ${margins};`,
    ...(options.pageNumber
      ? [
          '@bottom-center { content: counter(page) " / " counter(pages); font-family: system-ui, -apple-system, sans-serif; font-size: 9pt; color: #6b7280; }',
        ]
      : []),
  ];

  return `@page { ${declarations.join(' ')} }`;
};

// Name the file after the heading of the document being exported, so a
// pending suggested heading never names a file that excludes it and a review
// export never mixes inserted and deleted heading text.
const exportedHeading = (model: Editor, projection: WordProjection) => {
  const value = valueOf(model);
  const projected = hasPlugin(model, AuthoredPlugin)
    ? projectAuthoredDocument(
        model,
        projection === 'accepted' ? 'original' : 'accepted'
      )
    : value;

  const heading = projected.children.find((node) => node.type === 'heading');

  return heading ? nodeText(heading).trim() : '';
};

const fileStem = (name: string) =>
  Array.from(
    name
      .trim()
      .normalize('NFC')
      .replace(/\.(?:docx|html|md)$/i, '')
      .replaceAll(/[^\p{L}\p{M}\p{N}]+/gu, '-')
      .replaceAll(/^[-.]+|[-.]+$/g, '')
  )
    .slice(0, 80)
    .join('')
    .replace(/[-.]+$/, '') || 'document';

const formatExportWarnings = (
  diagnostics: ReadonlyArray<
    Readonly<{
      code?: string;
      feature?: string;
      impact?: string;
      message?: string;
      plugin?: string;
      severity: 'error' | 'warning';
    }>
  >
): string | null => {
  const lost = new Set<string>();
  const contentDetails = new Set<string>();
  const sourceDetails = new Set<string>();
  let other = 0;

  for (const {
    code,
    feature,
    impact,
    message,
    plugin,
    severity,
  } of diagnostics) {
    if (severity !== 'warning' || impact === 'lossless') continue;
    const label = feature ?? plugin;

    if (label) {
      lost.add(label.replaceAll('-', ' '));
    } else if (code === 'authored-lossy-projection') {
      contentDetails.add(
        message?.includes('"accepted"')
          ? 'Pending suggestions were omitted.'
          : 'Pending suggestions were applied without tracking history.'
      );
    } else if (message?.trim()) {
      if (code?.startsWith('source-')) {
        sourceDetails.add(message.trim());
      } else {
        contentDetails.add(message.trim());
      }
    } else {
      other += 1;
    }
  }

  const messages: string[] = [];

  if (lost.size > 0) {
    messages.push(`Lost on export: ${[...lost].join(', ')}.`);
  }
  const detailList = [...contentDetails, ...sourceDetails];

  for (const detail of detailList.slice(0, MAX_DETAIL_WARNINGS)) {
    messages.push(detail);
  }
  if (detailList.length > MAX_DETAIL_WARNINGS) {
    other += detailList.length - MAX_DETAIL_WARNINGS;
  }
  if (other > 0) {
    messages.push(
      messages.length > 0
        ? `${plural(other, 'other warning')}.`
        : `Exported with ${plural(other, 'warning')}.`
    );
  }

  return messages.length > 0 ? messages.join(' ') : null;
};

const toastWarnings = (
  diagnostics: Parameters<typeof formatExportWarnings>[0]
) => {
  const message = formatExportWarnings(diagnostics);

  if (message) toast.warning(message);
};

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
        'peer inline-flex h-[18px] w-8 shrink-0 cursor-pointer items-center rounded-full border border-transparent shadow-xs transition-colors outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50',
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

const decidedChanges = (count: number, projection: CleanProjection) =>
  `${plural(count, 'change')} ${projection === 'accepted' ? 'rejected' : 'accepted'}`;

const buildPreflightSummary = ({
  changeCount,
  cleanCopy,
  commentCount,
  format,
  hasRetainedSource,
  htmlOutput,
  htmlTheme,
  pageNumber,
  pageSize,
  projection,
  stem,
  wordProjection,
}: Readonly<{
  changeCount: number;
  cleanCopy: boolean;
  commentCount: number;
  format: ExportFormat;
  hasRetainedSource: boolean;
  htmlOutput: HtmlOutputMode;
  htmlTheme: HtmlTheme;
  pageNumber: boolean;
  pageSize: PageSizePreset;
  projection: CleanProjection;
  stem: string;
  wordProjection: WordProjection;
}>) => {
  const unresolved = changeCount > 0;
  const comments = commentCount > 0 ? [plural(commentCount, 'comment')] : [];

  if (format === 'docx') {
    const file = `${stem}.docx`;

    if (cleanCopy) {
      const omitted = [
        ...(unresolved ? [plural(changeCount, 'pending change')] : []),
        ...comments,
      ];

      return omitted.length > 0
        ? `${file} · ${unresolved ? 'Original text' : 'Clean copy'} · ${omitted.join(' & ')} omitted`
        : `${file} · Clean copy · drops source metadata`;
    }

    const kept = [
      ...(unresolved
        ? [
            wordProjection === 'review'
              ? plural(changeCount, 'tracked change')
              : decidedChanges(changeCount, wordProjection),
          ]
        : []),
      ...comments,
    ];

    if (kept.length > 0) return `${file} · ${kept.join(', ')}`;

    return hasRetainedSource && !pageNumber && pageSize === 'default'
      ? `${file} · Keeps original Word layout`
      : file;
  }

  const parts: string[] = [];

  if (format === 'pdf') {
    parts.push('Prints on white background');
    if (pageSize === 'a4') parts.push('A4');
    else if (pageSize === 'letter') parts.push('Letter');
    if (pageNumber) parts.push('Page numbers');
  } else if (format === 'html') {
    parts.push(
      `${stem}.html`,
      htmlOutput === 'semantic'
        ? 'Clean HTML'
        : htmlTheme === 'light'
          ? 'Light theme'
          : htmlTheme === 'dark'
            ? 'Dark theme'
            : 'Styled'
    );
  } else {
    parts.push(`${stem}.md`);
  }
  const notes = [
    ...(unresolved ? [decidedChanges(changeCount, projection)] : []),
    ...(commentCount > 0 ? ['no comments'] : []),
  ];

  if (notes.length > 0) parts.push(notes.join(', '));

  return parts.join(' · ');
};

const loadReactServer = () => import('react-dom/server');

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
  const model = useEditor();
  const commentsInstalled = hasPlugin(editor, CommentsPlugin);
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
      const changes = hasPlugin(model, AuthoredPlugin)
        ? authoredChanges(model).length
        : 0;
      let rangeThreads = 0;
      let changeThreads = 0;

      if (hasPlugin(model, CommentsPlugin)) {
        for (const { id } of commentsGetThreads(model)) {
          const status = commentsAttachment(model, id)?.status;

          if (status === 'attached') rangeThreads += 1;
          else if (status === 'pending') changeThreads += 1;
        }
      }
      const hasPageSettings = readEditorPageSettings(model) !== null;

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

  const naming = (nameProjection: WordProjection) => {
    const name = filename?.trim() || exportedHeading(model, nameProjection);

    return {
      stem: fileStem(name),
      title: name.replace(/\.(?:docx|html|md)$/i, '') || 'Document',
    };
  };

  // One export at a time: a second click while Word, HTML, or Print is still
  // working would otherwise race the first for the same document.
  const runExclusive = async (task: () => Promise<void>) => {
    if (exportingRef.current) return;
    exportingRef.current = true;
    setIsExporting(true);
    try {
      await task();
    } finally {
      exportingRef.current = false;
      if (mountedRef.current) setIsExporting(false);
    }
  };

  const renderHtml = async (
    props: Pick<React.ComponentProps<typeof EditorStatic>, 'style' | 'variant'>
  ) => {
    const { renderToStaticMarkup } = await loadReactServer();
    return renderStaticHtml(model, {
      component: EditorStatic,
      presentation: BaseEditorKit,
      projection,
      props,
      renderToStaticMarkup,
    });
  };

  const getOwnerDocument = () => resolveWindow(editor)?.document ?? document;

  const serializeSemanticHtml = () => {
    if (!hasPlugin(model, HtmlPlugin)) {
      toast.error('Clean HTML export is not available in this editor.');

      return null;
    }

    const result = serializeHtml(model, {
      lossPolicy: 'allow',
      projection,
    });

    if (!result.ok) {
      toast.error(
        result.diagnostics.find(({ severity }) => severity === 'error')
          ?.message ?? 'The HTML document could not be exported.'
      );

      return null;
    }

    return result;
  };

  const buildStyledHtmlDocument = async () => {
    const ownerDoc = getOwnerDocument();
    const { stem, title } = naming(projection);
    const result = await renderHtml({ variant: 'export' });
    if (!mountedRef.current) return null;

    const isDark =
      htmlTheme === 'dark'
        ? true
        : htmlTheme === 'light'
          ? false
          : ownerDoc.documentElement.classList.contains('dark');
    const rawBodyClass = isDark
      ? ownerDoc.body.className
      : stripDarkClass(ownerDoc.body.className);
    const bodyClass = escapeHtml(rawBodyClass);
    const styles = readAppStyles(ownerDoc, {
      bodyClass: rawBodyClass,
      html: result.data,
      isDark,
    });
    const html = `<!DOCTYPE html>
<html lang="en"${isDark ? ' class="dark"' : ''}>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="color-scheme" content="${isDark ? 'dark' : 'light'}" />
    <title>${escapeHtml(title)}</title>
    ${styles}
  </head>
  <body class="${bodyClass}">
    ${result.data}
  </body>
</html>`;

    return {
      diagnostics: result.diagnostics,
      html,
      ownerDoc,
      stem,
    };
  };

  const exportToHtml = () =>
    runExclusive(async () => {
      try {
        if (effectiveHtmlOutput === 'semantic') {
          const result = serializeSemanticHtml();

          if (!result) return;
          const { stem } = naming(projection);

          downloadBlob(
            new Blob([result.data], { type: 'text/html' }),
            `${stem}.html`,
            getOwnerDocument()
          );
          toast.success(`Exported ${stem}.html`);
          toastWarnings(result.diagnostics);

          return;
        }

        const built = await buildStyledHtmlDocument();

        if (!built) return;
        downloadBlob(
          new Blob([built.html], { type: 'text/html' }),
          `${built.stem}.html`,
          built.ownerDoc
        );
        toast.success(`Exported ${built.stem}.html`);
        toastWarnings(built.diagnostics);
      } catch (error) {
        console.error('Could not export HTML.', error);
        toast.error('The HTML file could not be exported.');
      }
    });

  const copyToast = (
    formatLabel: 'HTML' | 'Markdown',
    copiedProjection: CleanProjection,
    diagnostics: Parameters<typeof formatExportWarnings>[0]
  ) => {
    const notes: string[] = [];

    if (changeCount > 0) {
      notes.push(
        copiedProjection === 'accepted'
          ? `${plural(changeCount, 'change')} rejected`
          : `${plural(changeCount, 'change')} accepted`
      );
    }
    if (commentCount > 0) {
      notes.push('no comments');
    }

    const title =
      notes.length > 0
        ? `Copied ${formatLabel} with ${notes.join(', ')}`
        : `Copied ${formatLabel} to clipboard.`;
    const otherWarnings = formatExportWarnings(
      diagnostics.filter(({ code }) => code !== 'authored-lossy-projection')
    );

    if (otherWarnings) {
      toast.success(title, { description: otherWarnings });
    } else {
      toast.success(title);
    }
  };

  const copyAsHtml = () =>
    runExclusive(async () => {
      try {
        if (effectiveHtmlOutput === 'semantic') {
          const result = serializeSemanticHtml();

          if (!result) return;
          await navigator.clipboard.writeText(result.data);
          copyToast('HTML', projection, result.diagnostics);

          return;
        }

        const built = await buildStyledHtmlDocument();

        if (!built) return;
        await navigator.clipboard.writeText(built.html);
        copyToast('HTML', projection, built.diagnostics);
      } catch (error) {
        console.error('Could not copy HTML.', error);
        toast.error('HTML could not be copied to the clipboard.');
      }
    });

  const buildMarkdown = () => {
    if (!hasPlugin(model, MarkdownPlugin)) {
      toast.error('Markdown export is not available in this editor.');

      return null;
    }

    const result = serializeMarkdown(model, {
      lossPolicy: 'allow',
      projection,
    });

    if (!result.ok) {
      toast.error(
        result.diagnostics.find(({ severity }) => severity === 'error')
          ?.message ?? 'Markdown export failed.'
      );

      return null;
    }

    return result;
  };

  const exportToMarkdown = () => {
    if (exportingRef.current) return;

    try {
      const result = buildMarkdown();

      if (!result) return;
      const { stem } = naming(projection);

      downloadBlob(
        new Blob([result.data], { type: 'text/markdown' }),
        `${stem}.md`,
        getOwnerDocument()
      );
      toast.success(`Exported ${stem}.md`);
      toastWarnings(result.diagnostics);
    } catch (error) {
      console.error('Could not export Markdown.', error);
      toast.error('The Markdown file could not be exported.');
    }
  };

  const copyAsMarkdown = () =>
    runExclusive(async () => {
      try {
        const result = buildMarkdown();

        if (!result) return;
        await navigator.clipboard.writeText(result.data);
        copyToast('Markdown', projection, result.diagnostics);
      } catch (error) {
        console.error('Could not copy Markdown.', error);
        toast.error('Markdown could not be copied to the clipboard.');
      }
    });

  const exportToWord = () =>
    runExclusive(async () => {
      try {
        // Load the exporter before reading comments or pending state, so edits
        // made while it loads cannot shift ranges or leak new suggestions.
        const { exportDocx, toDocxComments } = await loadDocx();
        if (!mountedRef.current) return;
        const pendingChanges = hasPlugin(model, AuthoredPlugin)
          ? authoredChanges(model).length
          : 0;
        const resolvedWordProjection: WordProjection = cleanCopy
          ? 'accepted'
          : pendingChanges > 0
            ? (wordProjectionChoice ?? 'review')
            : 'review';
        const hasComments =
          !cleanCopy && commentsInstalled && hasPlugin(model, CommentsPlugin);
        const users =
          hasComments || resolvedWordProjection === 'review'
            ? userDirectory.getUsers()
            : undefined;
        const getAuthor = users ? (userId: string) => users[userId] : undefined;
        let unavailableCommentCount = 0;
        const docxThreads = hasComments
          ? commentsGetThreads(model).flatMap((thread) => {
              const attachment = commentsAttachment(model, thread.id);
              if (
                attachment?.type === 'range' &&
                attachment.status === 'attached'
              ) {
                return [
                  {
                    createdAt: thread.createdAt,
                    excerpt: thread.excerpt,
                    id: thread.id,
                    messages: thread.messages,
                    range: attachment.range,
                    resolution: thread.resolution,
                    userId: thread.userId,
                  },
                ];
              }
              if (attachment?.type === 'change') {
                if (resolvedWordProjection !== 'review') return [];
                const firstRange =
                  attachment.status === 'pending'
                    ? attachment.ranges[0]
                    : undefined;
                if (firstRange) {
                  return [
                    {
                      createdAt: thread.createdAt,
                      excerpt: thread.excerpt,
                      id: thread.id,
                      messages: thread.messages,
                      range: firstRange,
                      resolution: thread.resolution,
                      userId: thread.userId,
                    },
                  ];
                }
              }
              unavailableCommentCount += 1;
              return [];
            })
          : undefined;
        const exportedComments = hasComments
          ? toDocxComments(model, {
              getAuthor,
              originals: docxSourceRef.current?.importedComments,
              projection: resolvedWordProjection,
              threads: docxThreads,
            })
          : null;
        const omittedCommentCount =
          (exportedComments?.omittedCount ?? 0) + unavailableCommentCount;
        const { stem } = naming(resolvedWordProjection);
        const source = cleanCopy ? undefined : docxSourceRef.current?.source;
        const resolvedPageSize =
          pageSize === 'a4'
            ? A4_PAGE_SIZE
            : pageSize === 'letter' && Boolean(source)
              ? LETTER_PAGE_SIZE
              : undefined;
        const result = await exportDocx(model, {
          ...(exportedComments ? { comments: exportedComments.comments } : {}),
          ...(getAuthor ? { getAuthor } : {}),
          lossPolicy: 'allow',
          ...(pageNumber ? { pageNumber: true } : {}),
          ...(resolvedPageSize ? { pageSize: resolvedPageSize } : {}),
          projection: resolvedWordProjection,
          renderMathML: (tex, options) =>
            loadKatex().then(({ default: katex }) =>
              katex.renderToString(tex, options)
            ),
          ...(source ? { source } : {}),
          ...(source && resolvedWordProjection === 'review'
            ? {}
            : { styles: DOCX_EXPORT_STYLES }),
        });

        if (!result.ok) {
          toast.error(
            result.diagnostics.find(({ severity }) => severity === 'error')
              ?.message ?? 'The Word document could not be exported.'
          );

          return;
        }

        downloadBlob(result.blob, `${stem}.docx`, getOwnerDocument());
        const trackedChanges =
          resolvedWordProjection === 'review' ? pendingChanges : 0;
        const attachedThreads =
          exportedComments?.comments.filter(({ parentId }) => parentId === null)
            .length ?? 0;
        const kept = [
          ...(trackedChanges > 0 ? [plural(trackedChanges, 'change')] : []),
          ...(attachedThreads > 0 ? [plural(attachedThreads, 'comment')] : []),
        ].join(' and ');

        toast.success(
          cleanCopy
            ? `Exported ${stem}.docx (${pendingChanges > 0 ? 'original text' : 'clean copy'})`
            : `Exported ${stem}.docx${kept ? ` with ${kept}` : ''}`
        );
        toastWarnings(result.diagnostics);
        if (omittedCommentCount > 0) {
          toast.warning(
            `${plural(omittedCommentCount, 'comment thread')} could not be attached to the Word document.`
          );
        }
      } catch (error) {
        console.error('Could not export Word.', error);
        toast.error('The Word document could not be exported.');
      }
    });

  const printDocument = () =>
    runExclusive(async () => {
      try {
        const { title } = naming(projection);
        const storedSettings = readEditorPageSettings(model);
        const pageRule = formatPrintPageRule(storedSettings, {
          pageNumber,
          pageSize:
            pageSize === 'letter' && storedSettings === null
              ? 'default'
              : pageSize,
        });
        const result = await renderHtml({ style: { padding: '0' } });
        if (!mountedRef.current) return;

        const ownerDoc = getOwnerDocument();
        const rawPrintBodyClass = stripDarkClass(ownerDoc.body.className);
        const printBodyClass = escapeHtml(rawPrintBodyClass);
        const printStyles = readAppStyles(ownerDoc, {
          bodyClass: rawPrintBodyClass,
          html: result.data,
          isDark: false,
        });
        // Print on white paper whatever theme the app shows.
        const html = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>${escapeHtml(title)}</title>
    ${printStyles}
    <style>
      ${pageRule}
      html, body { background: #fff; color: #000; color-scheme: light; margin: 0; }
    </style>
  </head>
  <body${printBodyClass ? ` class="${printBodyClass}"` : ''}>
    ${result.data}
  </body>
</html>`;
        removePrintFrameRef.current?.();
        let activeRemove: (() => void) | null = null;
        const printed = await printHtmlDocument(html, {
          isCancelled: () => !mountedRef.current,
          onCleanup: () => {
            if (activeRemove && removePrintFrameRef.current === activeRemove) {
              removePrintFrameRef.current = null;
            }
          },
          onFrameReady: (remove) => {
            activeRemove = remove;
            removePrintFrameRef.current = remove;
          },
          ownerDocument: ownerDoc,
          strictLoad: true,
        });

        if (printed) {
          toastWarnings(result.diagnostics);
        }
      } catch (error) {
        console.error('Could not print.', error);
        toast.error('The document could not be printed.');
      }
    });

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

  const handleExport = () => {
    if (exportingRef.current) return;
    if (activeFormat === 'pdf') {
      suppressFinalFocusRef.current = true;
      setOpen(false);
      void printDocument();

      return;
    }

    suppressFinalFocusRef.current = false;
    setOpen(false);

    if (activeFormat === 'html') {
      void exportToHtml();
    } else if (activeFormat === 'markdown') {
      exportToMarkdown();
    } else {
      void exportToWord();
    }
  };

  const handleCopyMarkdown = () => {
    if (exportingRef.current) return;
    suppressFinalFocusRef.current = false;
    setOpen(false);
    void copyAsMarkdown();
  };

  const handleCopyHtml = () => {
    if (exportingRef.current) return;
    suppressFinalFocusRef.current = false;
    setOpen(false);
    void copyAsHtml();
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
        stem: naming(exportedProjection).stem,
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
            onClick={
              activeFormat === 'html' ? handleCopyHtml : handleCopyMarkdown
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
            container={getOwnerDocument().body}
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
