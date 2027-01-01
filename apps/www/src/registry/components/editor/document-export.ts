import {
  type Editor,
  hasPlugin,
  isElementNode,
  type NodeJSON,
  valueOf,
} from 'platejs';
import {
  AuthoredPlugin,
  authoredChanges,
  projectAuthoredDocument,
} from 'platejs/authored';
import { commentsAttachment, commentsGetThreads } from 'platejs/comments';
import { CommentsPlugin } from 'platejs/comments/react';
import { resolveWindow } from 'platejs/dom';
import { HtmlPlugin, serializeHtml } from 'platejs/html';
import { MarkdownPlugin, serializeMarkdown } from 'platejs/markdown';
import {
  formatCssPageSize,
  type PageSettings,
  pageSettingsCodec,
} from 'platejs/pagination';
import { paginationGetPage } from 'platejs/pagination/react';
import { renderStaticHtml } from 'platejs/static';
import type * as React from 'react';
import { toast } from 'sonner';

import { DOCX_EXPORT_STYLES } from '@/registry/components/editor/docx-export';
import type { useDocxSource } from '@/registry/components/editor/docx-source';
import { EditorStatic } from '@/registry/components/editor/editor-shell';
import {
  escapeHtml,
  printHtmlDocument,
  readAppStyles,
  stripDarkClass,
} from '@/registry/components/editor/export-document-shell';
import { BaseEditorKit } from '@/registry/components/editor/plugins-static';
import type { useUserDirectory } from '@/registry/components/editor/user-directory';

const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;

export type CleanProjection = 'accepted' | 'proposed';
export type ExportFormat = 'docx' | 'html' | 'markdown' | 'pdf';
export type HtmlOutputMode = 'semantic' | 'styled';
export type HtmlTheme = 'auto' | 'dark' | 'light';
export type PageSizePreset = 'a4' | 'default' | 'letter';
export type WordProjection = CleanProjection | 'review';

const loadDocx = () => import('platejs/docx');
const loadKatex = () => import('katex');
const loadReactServer = () => import('react-dom/server');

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

export const readEditorPageSettings = (editor: Editor): PageSettings | null => {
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
const exportedHeading = (editor: Editor, projection: WordProjection) => {
  const projected = hasPlugin(editor, AuthoredPlugin)
    ? projectAuthoredDocument(
        editor,
        projection === 'accepted' ? 'original' : 'accepted'
      )
    : valueOf(editor);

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

const decidedChanges = (count: number, projection: CleanProjection) =>
  `${plural(count, 'change')} ${projection === 'accepted' ? 'rejected' : 'accepted'}`;

export const buildPreflightSummary = ({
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

/** The export panel's choices when the user confirms. */
export type DocumentExport = Readonly<{
  changeCount: number;
  cleanCopy: boolean;
  commentCount: number;
  editor: Editor;
  filename?: string;
  /** Word loads its exporter first, so read the source after that. */
  getDocxSource: () => ReturnType<typeof useDocxSource>;
  htmlOutput: HtmlOutputMode;
  htmlTheme: HtmlTheme;
  isMounted: () => boolean;
  pageNumber: boolean;
  pageSize: PageSizePreset;
  projection: CleanProjection;
  userDirectory: ReturnType<typeof useUserDirectory>;
  wordProjectionChoice?: WordProjection;
}>;

type ExportDiagnostics = Parameters<typeof formatExportWarnings>[0];
type ExportedText = Readonly<{
  data: string;
  diagnostics: ExportDiagnostics;
  stem: string;
}>;

const firstError = (
  diagnostics: ReadonlyArray<Readonly<{ message?: string; severity: string }>>
) => diagnostics.find(({ severity }) => severity === 'error')?.message;

export const getOwnerDocument = (editor: Editor) =>
  resolveWindow(editor)?.document ?? document;

export const nameExport = (
  { editor, filename }: Pick<DocumentExport, 'editor' | 'filename'>,
  projection: WordProjection
) => {
  const name = filename?.trim() || exportedHeading(editor, projection);

  return {
    stem: fileStem(name),
    title: name.replace(/\.(?:docx|html|md)$/i, '') || 'Document',
  };
};

const renderHtml = async (
  { editor, projection }: DocumentExport,
  props: Pick<React.ComponentProps<typeof EditorStatic>, 'style' | 'variant'>
) => {
  const { renderToStaticMarkup } = await loadReactServer();

  return renderStaticHtml(editor, {
    component: EditorStatic,
    presentation: BaseEditorKit,
    projection,
    props,
    renderToStaticMarkup,
  });
};

const buildSemanticHtml = (job: DocumentExport): ExportedText | null => {
  const { editor, projection } = job;

  if (!hasPlugin(editor, HtmlPlugin)) {
    toast.error('Clean HTML export is not available in this editor.');

    return null;
  }

  const result = serializeHtml(editor, { lossPolicy: 'allow', projection });

  if (!result.ok) {
    toast.error(
      firstError(result.diagnostics) ??
        'The HTML document could not be exported.'
    );

    return null;
  }

  return {
    data: result.data,
    diagnostics: result.diagnostics,
    stem: nameExport(job, projection).stem,
  };
};

const buildStyledHtml = async (
  job: DocumentExport
): Promise<ExportedText | null> => {
  const ownerDocument = getOwnerDocument(job.editor);
  const { stem, title } = nameExport(job, job.projection);
  const result = await renderHtml(job, { variant: 'export' });
  if (!job.isMounted()) return null;

  const isDark =
    job.htmlTheme === 'auto'
      ? ownerDocument.documentElement.classList.contains('dark')
      : job.htmlTheme === 'dark';
  const bodyClass = isDark
    ? ownerDocument.body.className
    : stripDarkClass(ownerDocument.body.className);
  const styles = readAppStyles(ownerDocument, {
    bodyClass,
    html: result.data,
    isDark,
  });

  return {
    data: `<!DOCTYPE html>
<html lang="en"${isDark ? ' class="dark"' : ''}>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="color-scheme" content="${isDark ? 'dark' : 'light'}" />
    <title>${escapeHtml(title)}</title>
    ${styles}
  </head>
  <body class="${escapeHtml(bodyClass)}">
    ${result.data}
  </body>
</html>`,
    diagnostics: result.diagnostics,
    stem,
  };
};

const buildMarkdown = (job: DocumentExport): ExportedText | null => {
  const { editor, projection } = job;

  if (!hasPlugin(editor, MarkdownPlugin)) {
    toast.error('Markdown export is not available in this editor.');

    return null;
  }

  const result = serializeMarkdown(editor, { lossPolicy: 'allow', projection });

  if (!result.ok) {
    toast.error(firstError(result.diagnostics) ?? 'Markdown export failed.');

    return null;
  }

  return {
    data: result.data,
    diagnostics: result.diagnostics,
    stem: nameExport(job, projection).stem,
  };
};

const downloadText = (
  { editor }: DocumentExport,
  { data, diagnostics, stem }: ExportedText,
  { extension, type }: Readonly<{ extension: string; type: string }>
) => {
  downloadBlob(
    new Blob([data], { type }),
    `${stem}.${extension}`,
    getOwnerDocument(editor)
  );
  toast.success(`Exported ${stem}.${extension}`);
  toastWarnings(diagnostics);
};

const copyText = async (
  { changeCount, commentCount, projection }: DocumentExport,
  { data, diagnostics }: ExportedText,
  formatLabel: 'HTML' | 'Markdown'
) => {
  await navigator.clipboard.writeText(data);

  const notes = [
    ...(changeCount > 0 ? [decidedChanges(changeCount, projection)] : []),
    ...(commentCount > 0 ? ['no comments'] : []),
  ];
  const title =
    notes.length > 0
      ? `Copied ${formatLabel} with ${notes.join(', ')}`
      : `Copied ${formatLabel} to clipboard.`;
  const description = formatExportWarnings(
    diagnostics.filter(({ code }) => code !== 'authored-lossy-projection')
  );

  if (description) toast.success(title, { description });
  else toast.success(title);
};

export const downloadHtml = async (job: DocumentExport) => {
  try {
    const built =
      job.htmlOutput === 'semantic'
        ? buildSemanticHtml(job)
        : await buildStyledHtml(job);

    if (built) {
      downloadText(job, built, { extension: 'html', type: 'text/html' });
    }
  } catch (error) {
    console.error('Could not export HTML.', error);
    toast.error('The HTML file could not be exported.');
  }
};

export const copyHtml = async (job: DocumentExport) => {
  try {
    const built =
      job.htmlOutput === 'semantic'
        ? buildSemanticHtml(job)
        : await buildStyledHtml(job);

    if (built) await copyText(job, built, 'HTML');
  } catch (error) {
    console.error('Could not copy HTML.', error);
    toast.error('HTML could not be copied to the clipboard.');
  }
};

export const downloadMarkdown = (job: DocumentExport) => {
  try {
    const built = buildMarkdown(job);

    if (built) {
      downloadText(job, built, { extension: 'md', type: 'text/markdown' });
    }
  } catch (error) {
    console.error('Could not export Markdown.', error);
    toast.error('The Markdown file could not be exported.');
  }
};

export const copyMarkdown = async (job: DocumentExport) => {
  try {
    const built = buildMarkdown(job);

    if (built) await copyText(job, built, 'Markdown');
  } catch (error) {
    console.error('Could not copy Markdown.', error);
    toast.error('Markdown could not be copied to the clipboard.');
  }
};

/** The comment threads a Word file can anchor, and how many it cannot. */
const collectWordThreads = (editor: Editor, projection: WordProjection) => {
  let unavailableCount = 0;
  const threads = commentsGetThreads(editor).flatMap((thread) => {
    const attachment = commentsAttachment(editor, thread.id);

    if (attachment?.type === 'change' && projection !== 'review') return [];
    const range =
      attachment?.type === 'range' && attachment.status === 'attached'
        ? attachment.range
        : attachment?.type === 'change' && attachment.status === 'pending'
          ? attachment.ranges[0]
          : undefined;

    if (!range) {
      unavailableCount += 1;

      return [];
    }

    return [
      {
        createdAt: thread.createdAt,
        excerpt: thread.excerpt,
        id: thread.id,
        messages: thread.messages,
        range,
        resolution: thread.resolution,
        userId: thread.userId,
      },
    ];
  });

  return { threads, unavailableCount };
};

export const downloadWord = async (job: DocumentExport) => {
  const { cleanCopy, editor, pageNumber, pageSize } = job;

  try {
    // Load the exporter before reading comments or pending state, so edits
    // made while it loads cannot shift ranges or leak new suggestions.
    const { exportDocx, toDocxComments } = await loadDocx();
    if (!job.isMounted()) return;
    const pendingChanges = hasPlugin(editor, AuthoredPlugin)
      ? authoredChanges(editor).length
      : 0;
    const projection: WordProjection = cleanCopy
      ? 'accepted'
      : pendingChanges > 0
        ? (job.wordProjectionChoice ?? 'review')
        : 'review';
    const hasComments = !cleanCopy && hasPlugin(editor, CommentsPlugin);
    const users =
      hasComments || projection === 'review'
        ? job.userDirectory.getUsers()
        : undefined;
    const getAuthor = users ? (userId: string) => users[userId] : undefined;
    const docxSource = job.getDocxSource();
    const wordThreads = hasComments
      ? collectWordThreads(editor, projection)
      : null;
    const exportedComments = wordThreads
      ? toDocxComments(editor, {
          getAuthor,
          originals: docxSource?.importedComments,
          projection,
          threads: wordThreads.threads,
        })
      : null;
    const omittedCommentCount =
      (exportedComments?.omittedCount ?? 0) +
      (wordThreads?.unavailableCount ?? 0);
    const { stem } = nameExport(job, projection);
    const source = cleanCopy ? undefined : docxSource?.source;
    const resolvedPageSize =
      pageSize === 'a4'
        ? A4_PAGE_SIZE
        : pageSize === 'letter' && Boolean(source)
          ? LETTER_PAGE_SIZE
          : undefined;
    const result = await exportDocx(editor, {
      ...(exportedComments ? { comments: exportedComments.comments } : {}),
      ...(getAuthor ? { getAuthor } : {}),
      lossPolicy: 'allow',
      ...(pageNumber ? { pageNumber: true } : {}),
      ...(resolvedPageSize ? { pageSize: resolvedPageSize } : {}),
      projection,
      renderMathML: (tex, options) =>
        loadKatex().then(({ default: katex }) =>
          katex.renderToString(tex, options)
        ),
      ...(source ? { source } : {}),
      ...(source && projection === 'review'
        ? {}
        : { styles: DOCX_EXPORT_STYLES }),
    });

    if (!result.ok) {
      toast.error(
        firstError(result.diagnostics) ??
          'The Word document could not be exported.'
      );

      return;
    }

    downloadBlob(result.blob, `${stem}.docx`, getOwnerDocument(editor));
    const trackedChanges = projection === 'review' ? pendingChanges : 0;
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
};

/** `frameRef` holds the cleanup of the open print frame. */
export const printDocument = async (
  job: DocumentExport,
  frameRef: React.RefObject<(() => void) | null>
) => {
  const { editor, pageNumber, pageSize } = job;

  try {
    const { title } = nameExport(job, job.projection);
    const storedSettings = readEditorPageSettings(editor);
    const pageRule = formatPrintPageRule(storedSettings, {
      pageNumber,
      pageSize:
        pageSize === 'letter' && storedSettings === null ? 'default' : pageSize,
    });
    const result = await renderHtml(job, { style: { padding: '0' } });
    if (!job.isMounted()) return;

    const ownerDocument = getOwnerDocument(editor);
    const bodyClass = stripDarkClass(ownerDocument.body.className);
    const styles = readAppStyles(ownerDocument, {
      bodyClass,
      html: result.data,
      isDark: false,
    });
    // Print on white paper whatever theme the app shows.
    const html = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>${escapeHtml(title)}</title>
    ${styles}
    <style>
      ${pageRule}
      html, body { background: #fff; color: #000; color-scheme: light; margin: 0; }
    </style>
  </head>
  <body${bodyClass ? ` class="${escapeHtml(bodyClass)}"` : ''}>
    ${result.data}
  </body>
</html>`;
    frameRef.current?.();
    let activeRemove: (() => void) | null = null;
    const printed = await printHtmlDocument(html, {
      isCancelled: () => !job.isMounted(),
      onCleanup: () => {
        if (activeRemove && frameRef.current === activeRemove) {
          frameRef.current = null;
        }
      },
      onFrameReady: (remove) => {
        activeRemove = remove;
        frameRef.current = remove;
      },
      ownerDocument,
      strictLoad: true,
    });

    if (printed) toastWarnings(result.diagnostics);
  } catch (error) {
    console.error('Could not print.', error);
    toast.error('The document could not be printed.');
  }
};
