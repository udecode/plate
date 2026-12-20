'use client';

import { cn } from 'cn';
import { ArrowDownToLineIcon, CopyIcon, Loader2Icon } from 'lucide-react';
import { type Editor, HtmlPlugin, NodeApi } from 'platejs';
import { AuthoredPlugin, projectAuthoredDocument } from 'platejs/authored';
import { CommentsPlugin } from 'platejs/comments/react';
import { MarkdownPlugin } from 'platejs/markdown';
import { type PageSettings, pageSettingsCodec } from 'platejs/pagination';
import { useEditor, useEditorSelector, useModelEditor } from 'platejs/react';
import { renderStaticHtml } from 'platejs/static';
import * as React from 'react';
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

import { EditorStatic } from './editor-static';

type CleanProjection = 'accepted' | 'proposed';
type ExportFormat = 'docx' | 'html' | 'markdown' | 'pdf';
type HtmlOutputMode = 'semantic' | 'styled';
type HtmlTheme = 'auto' | 'dark' | 'light';
type PageSizePreset = 'a4' | 'default' | 'letter';
type WordProjection = CleanProjection | 'review';

const loadDocx = () => import('platejs/docx');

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
  const stored = decodeStoredPageSettings(editor.read.value());

  if (stored !== null) return stored;

  const entry = editor.kit?.pluginsByKey?.get('pagination');

  if (!entry) return null;

  try {
    const inst = editor.plugin(entry.handle as never) as {
      readonly api?: { readonly getPage?: () => unknown };
      readonly installed?: boolean;
    };

    if (inst?.installed && typeof inst.api?.getPage === 'function') {
      return pageSettingsCodec.decode(inst.api.getPage());
    }
  } catch {
    // Ignore invalid plugin page state and fall back to defaults.
  }

  return null;
};

const formatPrintPageRule = (
  settings: PageSettings | null,
  options: Readonly<{ pageNumber?: boolean; pageSize?: PageSizePreset }> = {}
): string => {
  const explicitSize =
    options.pageSize === 'a4'
      ? 'A4'
      : options.pageSize === 'letter'
        ? 'letter'
        : null;
  const size =
    explicitSize ??
    (settings ? (settings.preset === 'a4' ? 'A4' : 'letter') : 'letter');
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
  const value = model.read.value();
  const headingProjection: CleanProjection =
    projection === 'review' ? 'proposed' : projection;
  const projected = model.plugin(AuthoredPlugin).installed
    ? projectAuthoredDocument(value, {
        editor: model,
        projection: headingProjection,
      })
    : null;

  if (projected && !projected.ok) return '';

  const children = projected ? projected.document.children : value.children;
  const heading = children.find((node) => node.type === 'heading');

  return heading ? NodeApi.string(heading).trim() : '';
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

const toastWarnings = (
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
) => {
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
  if (messages.length > 0) toast.warning(messages.join(' '));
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

const buildPreflightSummary = ({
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
  unresolved,
  wordProjection,
}: Readonly<{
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
  unresolved: boolean;
  wordProjection: WordProjection;
}>) => {
  if (format === 'pdf') {
    const parts = ['White-paper print layout'];

    if (pageSize === 'a4') parts.push('A4');
    else if (pageSize === 'letter') parts.push('Letter');
    if (pageNumber) parts.push('Page numbers');
    if (unresolved) {
      parts.push(
        projection === 'accepted'
          ? 'Excludes pending suggestions'
          : 'Includes pending suggestions'
      );
    }

    return parts.join(' · ');
  }

  if (format === 'html') {
    const modeLabel =
      htmlOutput === 'semantic'
        ? 'Clean semantic HTML'
        : htmlTheme === 'light'
          ? 'Light theme'
          : htmlTheme === 'dark'
            ? 'Dark theme'
            : 'Scoped app styles';
    const parts = [`${stem}.html`, modeLabel];

    if (unresolved) {
      parts.push(
        projection === 'accepted'
          ? 'Excludes pending suggestions'
          : 'Includes pending suggestions'
      );
    }

    return parts.join(' · ');
  }

  if (format === 'markdown') {
    if (!unresolved) return `${stem}.md`;

    return `${stem}.md · ${
      projection === 'accepted'
        ? 'Excludes pending suggestions'
        : 'Includes pending suggestions'
    }`;
  }

  if (cleanCopy) {
    return `${stem}.docx · Accepted text only; drops comments and source metadata`;
  }

  const keepsOriginalSource =
    hasRetainedSource &&
    !pageNumber &&
    pageSize === 'default' &&
    (!unresolved || wordProjection === 'review');

  if (unresolved && wordProjection === 'accepted') {
    return commentCount > 0
      ? `${stem}.docx · Accepted text only; includes ${plural(commentCount, 'comment')}`
      : `${stem}.docx · Accepted text only`;
  }

  const notes: string[] = [];

  if (unresolved) {
    notes.push(
      wordProjection === 'review' ? 'tracked changes' : 'suggested changes'
    );
  }
  if (commentCount > 0) {
    notes.push(plural(commentCount, 'comment'));
  }

  if (notes.length === 0) {
    return keepsOriginalSource
      ? `${stem}.docx · Keeps original Word layout`
      : `${stem}.docx`;
  }

  return `${stem}.docx · Includes ${notes.join(' and ')}`;
};

const loadReactServer = () => import('react-dom/server');

export function ExportToolbarButton({ filename }: { filename?: string } = {}) {
  const fieldId = React.useId();
  const editor = useEditor();
  const model = useModelEditor();
  const commentsInstalled = editor.plugin(CommentsPlugin).installed;
  const htmlInstalled = editor.plugin(HtmlPlugin).installed;
  const markdownInstalled = editor.plugin(MarkdownPlugin).installed;
  const docxSource = useDocxSource();
  const docxSourceRef = React.useRef(docxSource);

  React.useLayoutEffect(() => {
    docxSourceRef.current = docxSource;
  }, [docxSource]);
  const userDirectory = useUserDirectory();
  const mountedRef = React.useRef(true);
  const exportingRef = React.useRef(false);
  const suppressFinalFocusRef = React.useRef(false);
  const removePrintFrameRef = React.useRef<(() => void) | null>(null);
  const [isExporting, setIsExporting] = React.useState(false);
  const [open, setOpen] = React.useState(false);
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

  const exportMeta = useEditorSelector(
    (current) => {
      const authored = current.plugin(AuthoredPlugin);
      const unresolvedNow =
        authored.installed &&
        authored.read.changes({ limit: 1 }).items.length > 0;
      const mountedPreview = authored.installed
        ? (authored.read.view().preview ?? 'proposed')
        : 'proposed';
      const comments = current.plugin(CommentsPlugin);
      const commentsCount = comments.installed
        ? comments.api.getThreads().length
        : 0;
      const hasPageSettings = readEditorPageSettings(current) !== null;

      return `${unresolvedNow ? '1' : '0'}:${mountedPreview}:${commentsCount}:${hasPageSettings ? '1' : '0'}`;
    },
    { dependsOn: ['document', 'authored', 'state'] }
  );
  const [unresolvedFlag, mountedProjection, commentCountRaw, pageSettingsFlag] =
    exportMeta.split(':');
  const unresolved = unresolvedFlag === '1';
  const commentCount = Number(commentCountRaw) || 0;
  const hasStoredPageSettings = pageSettingsFlag === '1';
  const activeFormat: ExportFormat =
    format === 'markdown' && !markdownInstalled ? 'docx' : format;
  const effectiveHtmlOutput: HtmlOutputMode =
    htmlOutput === 'semantic' && !htmlInstalled ? 'styled' : htmlOutput;
  const hasRetainedSource = Boolean(docxSource?.source);
  const projection: CleanProjection =
    projectionChoice ??
    (mountedProjection === 'accepted' ? 'accepted' : 'proposed');
  const wordProjection: WordProjection = cleanCopy
    ? 'accepted'
    : unresolved
      ? (wordProjectionChoice ?? 'review')
      : 'review';
  const hasDocumentDefaultPageSize =
    activeFormat === 'docx'
      ? hasRetainedSource && !cleanCopy
      : hasStoredPageSettings;
  const effectivePageSizeChoice: PageSizePreset =
    pageSize === 'letter' && !hasDocumentDefaultPageSize ? 'default' : pageSize;
  const formatOptions: Array<ExportSelectOption<ExportFormat>> = [
    { label: 'Word (.docx)', value: 'docx' },
    { label: 'PDF / Print', value: 'pdf' },
    ...(markdownInstalled
      ? [{ label: 'Markdown (.md)', value: 'markdown' } as const]
      : []),
    { label: 'HTML (.html)', value: 'html' },
  ];
  const suggestionOptions: Array<ExportSelectOption<WordProjection>> = [
    ...(activeFormat === 'docx'
      ? [{ label: 'Track changes', value: 'review' } as const]
      : []),
    { label: 'Include changes', value: 'proposed' },
    { label: 'Exclude changes', value: 'accepted' },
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

  const naming = (exportedProjection: WordProjection) => {
    const name = filename?.trim() || exportedHeading(model, exportedProjection);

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

  const getOwnerDocument = () =>
    editor.api.dom.resolveWindow()?.document ?? document;

  const serializeSemanticHtml = () => {
    const htmlPlugin = model.plugin(HtmlPlugin);

    if (!htmlPlugin.installed) {
      toast.error('Clean HTML export is not available in this editor.');

      return null;
    }

    const result = htmlPlugin.api.serialize({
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
          downloadBlob(
            new Blob([result.data], { type: 'text/html' }),
            `${naming(projection).stem}.html`,
            getOwnerDocument()
          );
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
        toastWarnings(built.diagnostics);
      } catch (error) {
        console.error('Could not export HTML.', error);
        toast.error('The HTML file could not be exported.');
      }
    });

  const copyAsHtml = () =>
    runExclusive(async () => {
      try {
        if (effectiveHtmlOutput === 'semantic') {
          const result = serializeSemanticHtml();

          if (!result) return;
          await navigator.clipboard.writeText(result.data);
          toast.success('Copied HTML to clipboard.');
          toastWarnings(result.diagnostics);

          return;
        }

        const built = await buildStyledHtmlDocument();

        if (!built) return;
        await navigator.clipboard.writeText(built.html);
        toast.success('Copied HTML to clipboard.');
        toastWarnings(built.diagnostics);
      } catch (error) {
        console.error('Could not copy HTML.', error);
        toast.error('HTML could not be copied to the clipboard.');
      }
    });

  const serializeMarkdown = (
    markdownProjection: CleanProjection = projection
  ) => {
    const markdown = model.plugin(MarkdownPlugin);

    if (!markdown.installed) {
      toast.error('Markdown export is not available in this editor.');

      return null;
    }

    const result = markdown.api.serialize({ projection: markdownProjection });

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
      const result = serializeMarkdown();

      if (!result) return;
      downloadBlob(
        new Blob([result.data], { type: 'text/markdown' }),
        `${naming(projection).stem}.md`,
        getOwnerDocument()
      );
      toastWarnings(result.diagnostics);
    } catch (error) {
      console.error('Could not export Markdown.', error);
      toast.error('The Markdown file could not be exported.');
    }
  };

  const copyAsMarkdown = (markdownProjection: CleanProjection = projection) =>
    runExclusive(async () => {
      try {
        const result = serializeMarkdown(markdownProjection);

        if (!result) return;
        await navigator.clipboard.writeText(result.data);
        toast.success('Copied Markdown to clipboard.');
        toastWarnings(result.diagnostics);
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

        const authored = model.plugin(AuthoredPlugin);
        const unresolvedNow =
          authored.installed &&
          authored.read.changes({ limit: 1 }).items.length > 0;
        const resolvedWordProjection: WordProjection = cleanCopy
          ? 'accepted'
          : unresolvedNow
            ? (wordProjectionChoice ?? 'review')
            : 'review';
        const hasComments =
          !cleanCopy &&
          commentsInstalled &&
          model.plugin(CommentsPlugin).installed;
        const users =
          hasComments || resolvedWordProjection === 'review'
            ? userDirectory.getUsers()
            : undefined;
        const getAuthor = users ? (userId: string) => users[userId] : undefined;
        const exportedComments = hasComments
          ? toDocxComments(model, {
              getAuthor,
              originals: docxSourceRef.current?.importedComments,
              projection: resolvedWordProjection,
            })
          : null;
        const omittedCommentCount = exportedComments?.omittedCount ?? 0;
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
    void copyAsMarkdown(
      activeFormat === 'docx' && cleanCopy ? 'accepted' : projection
    );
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
        cleanCopy,
        commentCount,
        format: activeFormat,
        hasRetainedSource,
        htmlOutput: effectiveHtmlOutput,
        htmlTheme,
        pageNumber,
        pageSize: effectivePageSizeChoice,
        projection,
        stem: naming(activeFormat === 'docx' ? wordProjection : projection)
          .stem,
        unresolved,
        wordProjection,
      })
    : '';

  return (
    <FloatingPopover open={open} onOpenChange={handleOpenChange} modal={false}>
      <FloatingPopoverTrigger>
        <ToolbarButton
          aria-busy={isExporting || undefined}
          disabled={isExporting}
          pressed={open}
          tooltip="Export"
          isDropdown
        >
          {isExporting ? (
            <Loader2Icon className="size-4 animate-spin" />
          ) : (
            <ArrowDownToLineIcon className="size-4" />
          )}
        </ToolbarButton>
      </FloatingPopoverTrigger>

      <FloatingPopoverContent
        align="start"
        aria-label="Export options"
        className="w-80 rounded-lg border bg-popover p-0 text-popover-foreground shadow-md"
        onFinalFocus={(event) => {
          event.preventDefault();
          if (suppressFinalFocusRef.current) {
            suppressFinalFocusRef.current = false;

            return;
          }
          editor.api.dom.focus();
        }}
      >
        <div className="flex flex-col gap-3 p-3.5">
          <div className="grid grid-cols-[1fr_auto] items-center gap-3">
            <Label
              className="text-sm font-normal text-foreground"
              htmlFor={`${fieldId}-format`}
            >
              Export format
            </Label>
            <ExportSelect<ExportFormat>
              id={`${fieldId}-format`}
              disabled={isExporting}
              options={formatOptions}
              value={activeFormat}
              onValueChange={setFormat}
            />
          </div>

          {activeFormat === 'docx' && (
            <div className="flex items-center justify-between gap-3">
              <Label
                id={`${fieldId}-clean-copy-label`}
                className="cursor-pointer text-sm font-normal text-foreground"
                htmlFor={`${fieldId}-clean-copy`}
              >
                Clean copy
              </Label>
              <ExportSwitch
                id={`${fieldId}-clean-copy`}
                checked={cleanCopy}
                disabled={isExporting}
                labelId={`${fieldId}-clean-copy-label`}
                onCheckedChange={setCleanCopy}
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
            className="text-xs leading-relaxed break-words text-muted-foreground"
            data-slot="export-summary"
            title={preflightSummary}
          >
            {preflightSummary}
          </p>
        </div>

        <div className="flex items-center gap-2 border-t px-3.5 py-2.5">
          <Button
            className="flex-1"
            disabled={isExporting}
            size="sm"
            type="button"
            onClick={handleExport}
          >
            {activeFormat === 'pdf' ? 'Print / Save as PDF' : 'Export'}
          </Button>
          {activeFormat === 'html' ? (
            <Button
              aria-label="Copy as HTML"
              className="shrink-0"
              disabled={isExporting}
              size="sm"
              type="button"
              variant="outline"
              onClick={handleCopyHtml}
            >
              <CopyIcon className="size-3.5" />
              Copy HTML
            </Button>
          ) : (
            markdownInstalled && (
              <Button
                aria-label="Copy as Markdown"
                className="shrink-0"
                disabled={isExporting}
                size="sm"
                type="button"
                variant="outline"
                onClick={handleCopyMarkdown}
              >
                <CopyIcon className="size-3.5" />
                Copy MD
              </Button>
            )
          )}
        </div>
      </FloatingPopoverContent>
    </FloatingPopover>
  );
}
