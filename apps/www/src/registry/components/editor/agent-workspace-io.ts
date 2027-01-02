import type { Plugin } from 'platejs';
import {
  hasPlugin,
  rangeOf,
  rootsReplace,
  selectionOf,
  valueOf,
} from 'platejs';
import {
  type ArtifactReviewComment,
  describeDocumentTarget,
  targetAtPath,
} from 'platejs/agent/artifacts';
import { commentsBegin } from 'platejs/comments';
import { CommentsPlugin } from 'platejs/comments/react';
import { parseHtml } from 'platejs/html';
import { parseMarkdown, serializeMarkdown } from 'platejs/markdown';
import type { Editor } from 'platejs/react';
import { toast } from 'sonner';

import { KATEX_STYLESHEET_URL } from '@/registry/lib/katex-stylesheet';

import type { ArtifactFileFormat } from './agent-workspace-types';
import { EditorStatic } from './editor-shell';
import {
  escapeHtml,
  printHtmlDocument,
  readAppStyles,
  stripDarkClass,
} from './export-document-shell';
import { BaseEditorKit } from './plugins-static';
import type { UserProfile } from './user-directory';

type FormatDiagnostics = ReadonlyArray<
  Readonly<{ message?: string; severity: string }>
>;

export const sha256Hex = async (text: string) => {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(text)
  );

  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('');
};

const fileSlug = (title: string) =>
  title
    .trim()
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, '-')
    .replaceAll(/^-+|-+$/g, '')
    .slice(0, 80) || 'artifact';

const downloadFile = (blob: Blob, filename: string) => {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');

  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
};

const firstError = (diagnostics: FormatDiagnostics, fallback: string) =>
  diagnostics.find(({ severity }) => severity === 'error')?.message ?? fallback;

const toastOutcome = (
  success: string | null,
  diagnostics: FormatDiagnostics
) => {
  const warnings = diagnostics.filter(
    ({ severity }) => severity === 'warning'
  ).length;

  if (warnings > 0) {
    toast.warning(
      `${success ?? 'Done'} with ${warnings} warning${warnings === 1 ? '' : 's'}.`
    );
  } else if (success) {
    toast.success(`${success}.`);
  }
};

// Print always uses white paper; HTML matches the app theme.
const buildArtifactPage = async (
  editor: Editor,
  title: string,
  print: boolean
) => {
  const { renderStaticHtml } = await import('platejs/static');
  const result = await renderStaticHtml(editor, {
    component: EditorStatic,
    presentation: BaseEditorKit,
    projection: 'proposed',
    props: print ? { style: { padding: '0' } } : { variant: 'export' },
  });
  const isDark = !print && document.documentElement.classList.contains('dark');
  const bodyClass = isDark
    ? document.body.className
    : stripDarkClass(document.body.className);
  const styles = readAppStyles(document, {
    bodyClass,
    html: result.data,
    isDark,
  });
  const mathStyles =
    result.data.includes('class="katex"') &&
    !styles.includes(KATEX_STYLESHEET_URL) &&
    !styles.includes('KaTeX_Main')
      ? `<link rel="stylesheet" href="${KATEX_STYLESHEET_URL}" />`
      : '';
  const printStyles = print
    ? '<style>@page { size: letter; margin: 16mm; } html, body { background: #fff; color: #000; color-scheme: light; margin: 0; }</style>'
    : '';
  const html = `<!DOCTYPE html>
<html lang="en"${isDark ? ' class="dark"' : ''}>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="color-scheme" content="${isDark ? 'dark' : 'light'}" />
    <title>${escapeHtml(title)}</title>
    ${styles}
    ${mathStyles}
    ${printStyles}
  </head>
  <body class="${escapeHtml(bodyClass)}">
    ${result.data}
  </body>
</html>`;

  return { diagnostics: result.diagnostics, html };
};

export const exportArtifact = async (
  editor: Editor,
  format: ArtifactFileFormat,
  {
    plugins,
    title,
    users,
  }: Readonly<{
    plugins: readonly Plugin[];
    title: string;
    users?: Readonly<Record<string, UserProfile>>;
  }>
): Promise<boolean> => {
  const slug = fileSlug(title);

  try {
    if (format === 'markdown') {
      const result = serializeMarkdown(valueOf(editor), {
        lossPolicy: 'allow',
        plugins,
        projection: 'proposed',
      });

      if (!result.ok) {
        toast.error(firstError(result.diagnostics, 'Markdown export failed.'));
        return false;
      }
      downloadFile(
        new Blob([result.data], { type: 'text/markdown' }),
        `${slug}.md`
      );
      toastOutcome(`Exported ${slug}.md`, result.diagnostics);
      return true;
    }
    if (format === 'docx') {
      const { exportDocx, toDocxComments } = await import('platejs/docx');
      const getAuthor = (userId: string) => users?.[userId];
      const comments = hasPlugin(editor, CommentsPlugin)
        ? toDocxComments(editor, { getAuthor, projection: 'review' })
        : null;
      const result = await exportDocx(editor, {
        ...(comments ? { comments: comments.comments } : {}),
        getAuthor,
        lossPolicy: 'allow',
        projection: 'review',
        renderMathML: (tex, options) =>
          import('katex').then(({ default: katex }) =>
            katex.renderToString(tex, options)
          ),
      });

      if (!result.ok) {
        toast.error(firstError(result.diagnostics, 'Word export failed.'));
        return false;
      }
      downloadFile(result.blob, `${slug}.docx`);
      toastOutcome(`Exported ${slug}.docx`, result.diagnostics);
      return true;
    }

    const page = await buildArtifactPage(editor, title, format === 'pdf');

    if (format === 'html') {
      downloadFile(
        new Blob([page.html], { type: 'text/html' }),
        `${slug}.html`
      );
      toastOutcome(`Exported ${slug}.html`, page.diagnostics);
      return true;
    }
    if (await printHtmlDocument(page.html, { strictLoad: true })) {
      toastOutcome(null, page.diagnostics);
      return true;
    }
    return false;
  } catch (error) {
    console.error(`Could not export ${format}.`, error);
    toast.error(`${title} could not be exported.`);
    return false;
  }
};

export const importArtifactFile = async (
  editor: Editor,
  file: File,
  plugins: readonly Plugin[]
) => {
  const name = file.name.toLowerCase();

  try {
    const docx = name.endsWith('.docx') ? await import('platejs/docx') : null;
    const result = docx
      ? await docx.importDocx(file, { lossPolicy: 'allow', plugins })
      : /\.html?$/.test(name)
        ? parseHtml(await file.text(), { lossPolicy: 'allow', plugins })
        : parseMarkdown(await file.text(), { lossPolicy: 'allow', plugins });

    if (!result.ok) {
      toast.error(
        firstError(result.diagnostics, `${file.name} could not be imported.`)
      );
      return;
    }
    editor.update(
      (tx) => {
        rootsReplace(tx, undefined, result.document.children);
      },
      { merge: false }
    );
    toastOutcome(`Imported ${file.name}`, result.diagnostics);
  } catch (error) {
    console.error('Could not import.', error);
    toast.error(`${file.name} could not be imported.`);
  }
};

export const commentOnArtifactCaret = (
  editor: Editor,
  options: Readonly<{
    artifactId: string;
    artifactTitle: string;
    nextId: (prefix: string) => string;
    onAttach: (comment: ArtifactReviewComment) => void;
    onNotice: (message: string) => void;
    userId: string;
  }>
) => {
  if (hasPlugin(editor, CommentsPlugin)) {
    if (!commentsBegin(editor)) {
      options.onNotice('Click into a block, then comment on it.');
    }
    return;
  }
  const selRange = rangeOf(selectionOf(editor));
  const docValue = valueOf(editor);
  const selPath = selRange ? editor.doc.path(selRange.anchor)?.path : undefined;
  const target = selPath ? targetAtPath(docValue, selPath) : null;
  if (!target) {
    options.onNotice('Click into a block, then comment on it.');
    return;
  }
  const targetLabel =
    describeDocumentTarget(docValue, target.id, {
      artifactTitle: options.artifactTitle,
    }) ?? undefined;
  options.onAttach({
    artifactId: options.artifactId,
    authorId: options.userId,
    blockId: target.id,
    body: '',
    createdAt: Date.now(),
    id: options.nextId('comment'),
    lineEnd: target.line,
    lineStart: target.line,
    quote: target.text,
    ...(targetLabel ? { targetLabel } : {}),
  });
};
