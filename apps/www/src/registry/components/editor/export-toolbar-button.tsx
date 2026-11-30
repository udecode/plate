'use client';

import { ArrowDownToLineIcon } from 'lucide-react';
import { type Editor, NodeApi } from 'platejs';
import { AuthoredPlugin, projectAuthoredDocument } from 'platejs/authored';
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

const PRINT_READY_TIMEOUT = 2000;
// Safari returns from print() before the dialog closes, so the frame must
// outlive the dialog; afterprint normally removes it much sooner.
const PRINT_CLEANUP_TIMEOUT = 60_000;
const MAX_DETAIL_WARNINGS = 2;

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

const escapeHtml = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

// Inline the app's own CSS so the file renders with the same styles without
// depending on a stylesheet URL that changes between deployments.
const readAppStyles = () =>
  Array.from(document.styleSheets, (sheet) => {
    try {
      const css = Array.from(sheet.cssRules, (rule) => rule.cssText).join('\n');
      const safeCss = absoluteCssUrls(
        css,
        sheet.href ?? document.baseURI
      ).replaceAll(/<\/(style)/gi, '<\\/$1');

      return `<style>${safeCss}</style>`;
    } catch {
      // Cross-origin rules are unreadable; keep the app's link instead.
      return sheet.href
        ? `<link rel="stylesheet" href="${escapeHtml(sheet.href)}" />`
        : '';
    }
  }).join('\n');

const plural = (count: number, noun: string) =>
  `${count} ${noun}${count === 1 ? '' : 's'}`;

// Name the file after the heading of the document being exported, so a
// pending suggested heading never names a file that excludes it and a review
// export never mixes inserted and deleted heading text.
const exportedHeading = (
  model: Editor,
  projection: CleanProjection | 'review'
) => {
  const value = model.read.value();
  const headingProjection: CleanProjection =
    projection === 'review' ? 'proposed' : projection;
  const children = model.plugin(AuthoredPlugin).installed
    ? projectAuthoredDocument(value, { projection: headingProjection }).document
        .children
    : value.children;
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

const waitAtMost = (ms: number, ...tasks: Array<Promise<unknown>>) =>
  Promise.race([
    Promise.allSettled(tasks),
    new Promise((resolve) => {
      setTimeout(resolve, ms);
    }),
  ]);

export function ExportToolbarButton({ filename }: { filename?: string } = {}) {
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
  const mountedRef = React.useRef(true);
  const exportingRef = React.useRef(false);
  const removePrintFrameRef = React.useRef<(() => void) | null>(null);
  const [isExporting, setIsExporting] = React.useState(false);
  const [open, setOpen] = React.useState(false);
  const [projectionChoice, setProjectionChoice] =
    React.useState<CleanProjection>();

  React.useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
      removePrintFrameRef.current?.();
    };
  }, []);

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

  const naming = (exportedProjection: CleanProjection | 'review') => {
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

  const renderHtml = (padding: string) =>
    renderStaticHtml(model, {
      component: EditorStatic,
      presentation: BaseEditorKit,
      projection,
      props: { style: { padding } },
    });

  const exportToHtml = () =>
    runExclusive(async () => {
      try {
        const { stem, title } = naming(projection);
        const result = await renderHtml(
          '0 max(clamp(24px, 12.5%, 64px), calc(50% - 350px))'
        );
        const isDark = document.documentElement.classList.contains('dark');
        const bodyClass = escapeHtml(document.body.className);
        const html = `<!DOCTYPE html>
<html lang="en"${isDark ? ' class="dark"' : ''}>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="color-scheme" content="${isDark ? 'dark' : 'light'}" />
    <title>${escapeHtml(title)}</title>
    ${readAppStyles()}
  </head>
  <body class="${bodyClass}">
    ${result.data}
  </body>
</html>`;

        downloadBlob(new Blob([html], { type: 'text/html' }), `${stem}.html`);
        toastWarnings(result.diagnostics);
      } catch (error) {
        console.error('Could not export HTML.', error);
        toast.error('The HTML file could not be exported.');
      }
    });

  const serializeMarkdown = () => {
    const markdown = model.plugin(MarkdownPlugin);

    if (!markdown.installed) {
      toast.error('Markdown export is not available in this editor.');

      return null;
    }

    const result = markdown.api.serialize({ projection });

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
        `${naming(projection).stem}.md`
      );
      toastWarnings(result.diagnostics);
    } catch (error) {
      console.error('Could not export Markdown.', error);
      toast.error('The Markdown file could not be exported.');
    }
  };

  const copyAsMarkdown = () =>
    runExclusive(async () => {
      try {
        const result = serializeMarkdown();

        if (!result) return;
        await navigator.clipboard.writeText(result.data);
        toast.success('Copied Markdown to clipboard.');
        toastWarnings(result.diagnostics);
      } catch (error) {
        console.error('Could not copy Markdown.', error);
        toast.error('Markdown could not be copied to the clipboard.');
      }
    });

  const exportToWord = (requestedProjection?: CleanProjection | 'review') =>
    runExclusive(async () => {
      try {
        // Load the exporter before reading comments or pending state, so edits
        // made while it loads cannot shift ranges or leak new suggestions.
        const { exportDocx } = await import('platejs/docx/export');
        if (!mountedRef.current) return;

        const authored = model.plugin(AuthoredPlugin);
        const unresolvedNow =
          authored.installed &&
          authored.read.changes({ limit: 1 }).items.length > 0;
        const wordProjection =
          requestedProjection ??
          (unresolvedNow
            ? (projectionChoice ?? (unresolved ? projection : 'accepted'))
            : ('review' as const));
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
        const { stem } = naming(wordProjection);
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

        downloadBlob(result.blob, `${stem}.docx`);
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
        const result = await renderHtml('0');
        if (!mountedRef.current) return;

        // Print on white paper whatever theme the app shows.
        const html = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>${escapeHtml(title)}</title>
    ${readAppStyles()}
    <style>
      @page { margin: 16mm; }
      html, body { background: #fff; color: #000; color-scheme: light; margin: 0; }
    </style>
  </head>
  <body>
    ${result.data}
  </body>
</html>`;
        removePrintFrameRef.current?.();
        const frame = document.createElement('iframe');

        frame.setAttribute('aria-hidden', 'true');
        frame.tabIndex = -1;
        frame.style.cssText =
          'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden;';

        let didLoad = false;
        const loaded = new Promise<void>((resolve) => {
          frame.addEventListener(
            'load',
            () => {
              didLoad = true;
              resolve();
            },
            { once: true }
          );
        });

        const remove = () => {
          clearTimeout(timer);
          frame.remove();
          if (removePrintFrameRef.current === remove) {
            removePrintFrameRef.current = null;
          }
        };
        const timer = setTimeout(remove, PRINT_CLEANUP_TIMEOUT);

        removePrintFrameRef.current = remove;
        frame.srcdoc = html;
        document.body.append(frame);

        try {
          await waitAtMost(PRINT_READY_TIMEOUT, loaded);
          if (!mountedRef.current || !frame.isConnected) {
            remove();

            return;
          }
          if (!didLoad) {
            throw new Error('The print frame did not finish loading.');
          }

          const frameWindow = frame.contentWindow;
          const frameDocument = frame.contentDocument;

          if (!frameWindow || !frameDocument) {
            throw new Error('The print frame has no document.');
          }
          await waitAtMost(
            PRINT_READY_TIMEOUT,
            frameDocument.fonts?.ready ?? Promise.resolve(),
            ...Array.from(frameDocument.querySelectorAll('img'), (image) =>
              image.decode()
            )
          );
          if (!mountedRef.current || !frame.isConnected) {
            remove();

            return;
          }
          frameWindow.addEventListener('afterprint', remove, { once: true });
          frameWindow.focus();
          frameWindow.print();
          toastWarnings(result.diagnostics);
        } catch (error) {
          remove();
          throw error;
        }
      } catch (error) {
        console.error('Could not print.', error);
        toast.error('The document could not be printed.');
      }
    });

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
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          {markdownInstalled && (
            <DropdownMenuItem disabled={isExporting} onSelect={copyAsMarkdown}>
              Copy as Markdown
            </DropdownMenuItem>
          )}
          <DropdownMenuItem disabled={isExporting} onSelect={printDocument}>
            Print / Save as PDF
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
