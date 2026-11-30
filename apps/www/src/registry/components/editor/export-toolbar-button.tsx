'use client';

import { ArrowDownToLineIcon } from 'lucide-react';
import { AuthoredPlugin } from 'platejs/authored';
import { CommentsPlugin } from 'platejs/comments/react';
import type { DocxComment } from 'platejs/docx/export';
import { MarkdownPlugin } from 'platejs/markdown';
import { useEditor, useEditorSelector, useModelEditor } from 'platejs/react';
import { renderStaticHtml } from 'platejs/static';
import * as React from 'react';
import { toast } from 'sonner';

import { DOCX_EXPORT_STYLES } from '@/registry/components/editor/docx-export';
import { useDocxSource } from '@/registry/components/editor/docx-source';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import { BaseEditorKit } from '@/registry/components/editor/plugins-static';
import { ToolbarButton } from '@/registry/components/editor/toolbar';
import { useUserDirectory } from '@/registry/components/editor/user-directory';

import { EditorStatic } from './editor-static';

type CleanProjection = 'accepted' | 'proposed';

const downloadBlob = (blob: Blob, filename: string) => {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');

  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
};

const absoluteCssUrls = (css: string, base: string) =>
  css.replaceAll(
    /url\((['"]?)([^'")]+)\1\)/g,
    (match, quote: string, url: string) =>
      url.startsWith('data:') || url.startsWith('#')
        ? match
        : `url(${quote}${new URL(url, base).href}${quote})`
  );

// Inline the app's own CSS so the file renders with the same styles without
// depending on a stylesheet URL that changes between deployments.
const readAppStyles = () =>
  Array.from(document.styleSheets, (sheet) => {
    try {
      const css = Array.from(sheet.cssRules, (rule) => rule.cssText).join('\n');

      return `<style>${absoluteCssUrls(css, sheet.href ?? document.baseURI)}</style>`;
    } catch {
      // Cross-origin rules are unreadable; keep the app's link instead.
      return sheet.href ? `<link rel="stylesheet" href="${sheet.href}" />` : '';
    }
  }).join('\n');

const escapeHtmlAttribute = (value: string) =>
  value.replaceAll('&', '&amp;').replaceAll('"', '&quot;');

const plural = (count: number, noun: string) =>
  `${count} ${noun}${count === 1 ? '' : 's'}`;

const MAX_DETAIL_WARNINGS = 2;

const toastWarnings = (
  diagnostics: ReadonlyArray<
    Readonly<{
      feature?: string;
      impact?: string;
      message?: string;
      plugin?: string;
      severity: 'error' | 'warning';
    }>
  >
) => {
  const lost = new Set<string>();
  const details = new Set<string>();
  let other = 0;

  for (const { feature, impact, message, plugin, severity } of diagnostics) {
    if (severity !== 'warning' || impact === 'lossless') continue;
    const label = feature ?? plugin;

    if (label) {
      lost.add(label.replaceAll('-', ' '));
    } else if (message?.trim()) {
      details.add(message.trim());
    } else {
      other += 1;
    }
  }

  const messages: string[] = [];

  if (lost.size > 0) {
    messages.push(`Lost on export: ${[...lost].join(', ')}.`);
  }
  const detailList = [...details];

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

export function ExportToolbarButton() {
  const editor = useEditor();
  const model = useModelEditor();
  const commentsInstalled = editor.plugin(CommentsPlugin).installed;
  const markdownInstalled = editor.plugin(MarkdownPlugin).installed;
  const docxSource = useDocxSource();
  const docxSourceRef = React.useRef(docxSource);

  React.useLayoutEffect(() => {
    docxSourceRef.current = docxSource;
  }, [docxSource]);
  const userDirectory = useUserDirectory();
  const exportingRef = React.useRef(false);
  const [isExporting, setIsExporting] = React.useState(false);
  const [open, setOpen] = React.useState(false);
  const [projectionChoice, setProjectionChoice] =
    React.useState<CleanProjection>();

  const authoredState = useEditorSelector((current) => {
    const authored = current.plugin(AuthoredPlugin);

    if (!authored.installed) return 'clean:proposed';

    const unresolved = authored.read.changes({ limit: 1 }).items.length > 0;
    const view = authored.read.view();

    return `${unresolved ? 'unresolved' : 'clean'}:${
      view.preview ?? 'proposed'
    }`;
  });
  const [authoredStatus, mountedProjection] = authoredState.split(':');
  const unresolved = authoredStatus === 'unresolved';
  const projection =
    projectionChoice ??
    (mountedProjection === 'accepted' ? 'accepted' : 'proposed');

  const exportToHtml = async () => {
    if (exportingRef.current) return;
    exportingRef.current = true;
    setIsExporting(true);

    try {
      const result = await renderStaticHtml(model, {
        component: EditorStatic,
        presentation: BaseEditorKit,
        projection,
        props: {
          style: {
            padding: '0 max(clamp(24px, 12.5%, 64px), calc(50% - 350px))',
          },
        },
      });

      const isDark = document.documentElement.classList.contains('dark');
      const bodyClass = escapeHtmlAttribute(document.body.className);
      const html = `<!DOCTYPE html>
<html lang="en"${isDark ? ' class="dark"' : ''}>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="color-scheme" content="${isDark ? 'dark' : 'light'}" />
    ${readAppStyles()}
  </head>
  <body class="${bodyClass}">
    ${result.data}
  </body>
</html>`;

      downloadBlob(new Blob([html], { type: 'text/html' }), 'document.html');
      toastWarnings(result.diagnostics);
    } catch (error) {
      console.error('Could not export HTML.', error);
      toast.error('The HTML file could not be exported.');
    } finally {
      exportingRef.current = false;
      setIsExporting(false);
    }
  };

  const exportToMarkdown = () => {
    if (exportingRef.current) return;
    const markdown = model.plugin(MarkdownPlugin);

    if (!markdown.installed) {
      toast.error('Markdown export is not available in this editor.');

      return;
    }

    try {
      const result = markdown.api.serialize({ projection });

      if (!result.ok) {
        toast.error(
          result.diagnostics.find(({ severity }) => severity === 'error')
            ?.message ?? 'Markdown export failed.'
        );

        return;
      }
      downloadBlob(
        new Blob([result.data], { type: 'text/markdown' }),
        'document.md'
      );
      toastWarnings(result.diagnostics);
    } catch (error) {
      console.error('Could not export Markdown.', error);
      toast.error('The Markdown file could not be exported.');
    }
  };

  const exportToWord = async (
    requestedProjection?: CleanProjection | 'review'
  ) => {
    if (exportingRef.current) return;
    exportingRef.current = true;
    setIsExporting(true);

    try {
      const { exportDocx } = await import('platejs/docx/export');
      let omittedCommentCount = 0;
      const docxComments: DocxComment[] = [];
      const hasComments =
        commentsInstalled && model.plugin(CommentsPlugin).installed;
      const importedComments = docxSourceRef.current?.importedComments;

      if (hasComments) {
        const comments = model.plugin(CommentsPlugin);
        const users = userDirectory.getUsers();

        comments.api.getThreads().forEach((thread) => {
          const attachment = comments.api.attachment(thread.id);

          if (
            attachment?.type !== 'range' ||
            attachment.status !== 'attached'
          ) {
            omittedCommentCount += 1;

            return;
          }
          const rootMessage = thread.messages[0];
          const rootOriginal = rootMessage
            ? importedComments?.get(`${thread.id}:${rootMessage.id}`)
            : undefined;
          const parentId = rootMessage
            ? (rootOriginal?.id ?? `${thread.id}:${rootMessage.id}`)
            : null;

          thread.messages.forEach((message, index) => {
            const original = importedComments?.get(
              `${thread.id}:${message.id}`
            );
            const user = users[message.userId];
            const name = user?.name ?? 'Unknown';
            const initials = name
              .split(/\s+/)
              .filter(Boolean)
              .map((part) => part[0])
              .join('')
              .slice(0, 4);

            docxComments.push({
              author:
                original && message.userId.startsWith('word:')
                  ? original.author
                  : { ...(initials ? { initials } : {}), name },
              body: message.body,
              createdAt: message.createdAt,
              durableId: original?.durableId ?? null,
              id: original?.id ?? `${thread.id}:${message.id}`,
              parentId: index === 0 ? null : parentId,
              resolved:
                index === 0
                  ? thread.resolution !== null
                    ? true
                    : (original?.resolved ?? false)
                  : null,
              target: { range: attachment.range },
            });
          });
        });
      }
      const wordProjection =
        requestedProjection ?? (unresolved ? projection : ('review' as const));
      const source = docxSourceRef.current?.source;
      const result = await exportDocx(model, {
        ...(hasComments ? { comments: docxComments } : {}),
        lossPolicy: 'allow',
        projection: wordProjection,
        source,
        ...(source && wordProjection === 'review'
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

      downloadBlob(result.blob, 'document.docx');
      toastWarnings(result.diagnostics);
      if (omittedCommentCount > 0) {
        toast.warning(
          `${omittedCommentCount} comment thread${omittedCommentCount === 1 ? '' : 's'} could not be attached to the Word document.`
        );
      }
    } catch (error) {
      console.error('Could not export Word.', error);
      toast.error('The Word document could not be exported.');
    } finally {
      exportingRef.current = false;
      setIsExporting(false);
    }
  };

  return (
    <DropdownMenu
      open={open}
      onOpenChange={(nextOpen) => {
        if (nextOpen) setProjectionChoice(undefined);
        setOpen(nextOpen);
      }}
      modal={false}
    >
      <DropdownMenuTrigger>
        <ToolbarButton pressed={open} tooltip="Export" isDropdown>
          <ArrowDownToLineIcon className="size-4" />
        </ToolbarButton>
      </DropdownMenuTrigger>

      <DropdownMenuContent align="start">
        {unresolved && (
          <>
            <DropdownMenuLabel>Unresolved suggestions</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={projection}
              onValueChange={(value) =>
                setProjectionChoice(
                  value === 'accepted' ? 'accepted' : 'proposed'
                )
              }
            >
              <DropdownMenuRadioItem
                value="proposed"
                onSelect={(event) => event.preventDefault()}
              >
                Include suggested changes
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem
                value="accepted"
                onSelect={(event) => event.preventDefault()}
              >
                Exclude suggested changes
              </DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuGroup>
          <DropdownMenuItem disabled={isExporting} onSelect={exportToHtml}>
            Export as HTML
          </DropdownMenuItem>
          {markdownInstalled && (
            <DropdownMenuItem
              disabled={isExporting}
              onSelect={exportToMarkdown}
            >
              Export as Markdown
            </DropdownMenuItem>
          )}
          <DropdownMenuItem
            disabled={isExporting}
            onSelect={() => exportToWord()}
          >
            Export as Word
          </DropdownMenuItem>
          {unresolved && (
            <DropdownMenuItem
              disabled={isExporting}
              onSelect={() => exportToWord('review')}
            >
              Export as Word with tracked changes
            </DropdownMenuItem>
          )}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
