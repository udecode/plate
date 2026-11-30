'use client';

import { ArrowUpToLineIcon } from 'lucide-react';
import {
  createEditor,
  NodeApi,
  type BasePluginInput,
  type Editor,
  type EditorDocumentValue,
  type Range,
} from 'platejs';
import {
  BaseCommentsPlugin,
  type CommentRemoteUpsert,
  type CommentThread,
} from 'platejs/comments';
import { CommentsPlugin } from 'platejs/comments/react';
import type { DocxComment } from 'platejs/docx/import';
import { MarkdownPlugin } from 'platejs/markdown';
import { useEditor, useModelEditor } from 'platejs/react';
import * as React from 'react';
import { toast } from 'sonner';
import { useFilePicker } from 'use-file-picker';

import { useDocxSource } from '@/registry/components/editor/docx-source';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import { ToolbarButton } from '@/registry/components/editor/toolbar';
import {
  type UserProfile,
  useUserDirectory,
} from '@/registry/components/editor/user-directory';

const MAX_DETAIL_WARNINGS = 2;

const plural = (count: number, noun: string) =>
  `${count} ${noun}${count === 1 ? '' : 's'}`;

const toastLosses = <
  D extends Readonly<{ impact?: string; message?: string; severity: string }>,
>(
  diagnostics: readonly D[],
  nameLoss: (
    diagnostic: D
  ) => Readonly<{ format?: boolean; name: string }> | undefined
) => {
  const dropped = new Set<string>();
  const formats = new Set<string>();
  const details = new Set<string>();
  const seenDetails = new Set<string>();
  let other = 0;

  for (const diagnostic of diagnostics) {
    if (diagnostic.severity !== 'warning' || diagnostic.impact === 'lossless') {
      continue;
    }

    const loss = nameLoss(diagnostic);
    const label = loss?.name
      .replace(/^data-(?:editor-(?:html-)?)?/i, '')
      .replaceAll(/[-_]+|(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/g, ' ')
      .trim()
      .toLowerCase();

    if (loss && label) {
      (loss.format ? formats : dropped).add(label);
    } else {
      const detail = diagnostic.message?.trim();

      if (detail) {
        if (!seenDetails.has(detail)) {
          seenDetails.add(detail);
          if (details.size < MAX_DETAIL_WARNINGS) {
            details.add(detail);
          } else {
            other += 1;
          }
        }
      } else {
        other += 1;
      }
    }
  }

  const messages: string[] = [];

  if (dropped.size > 0) {
    messages.push(`Not imported: ${[...dropped].join(', ')}.`);
  }
  if (formats.size > 0) {
    messages.push(`Lost formatting: ${[...formats].join(', ')}.`);
  }
  for (const detail of details) {
    messages.push(detail);
  }
  if (other > 0) {
    messages.push(
      messages.length > 0
        ? `${plural(other, 'other warning')}.`
        : `Imported with ${plural(other, 'warning')}.`
    );
  }
  if (messages.length > 0) toast.warning(messages.join(' '));
};

const docxCommentText = (comment: DocxComment) =>
  comment.body
    .map((node) => NodeApi.string(node))
    .join('\n')
    .trim();

const docxCommentUser = (
  comment: DocxComment,
  users: Record<string, UserProfile>
) => {
  const name = comment.author?.name.trim() || 'Unknown';
  const id = `word:${JSON.stringify([name, comment.author?.initials ?? ''])}`;

  users[id] ??= Object.freeze({ id, name });

  return id;
};

const importDocxComments = (editor: Editor, source: readonly DocxComment[]) => {
  const importedAt = new Date().toISOString();
  const timestamp = (value: string | null) =>
    value &&
    /^\d{4}-\d{2}-\d{2}T/.test(value) &&
    Number.isFinite(Date.parse(value))
      ? value
      : importedAt;
  const byId = new Map(source.map((comment) => [comment.id, comment]));
  const groups = new Map<string, DocxComment[]>();
  const rootOf = (comment: DocxComment) => {
    let current = comment;
    const seen = new Set([comment.id]);

    while (current.parentId) {
      const parent = byId.get(current.parentId);

      if (!parent || seen.has(parent.id)) break;
      seen.add(parent.id);
      current = parent;
    }

    return current;
  };

  source.forEach((comment) => {
    const root = rootOf(comment);
    const group = groups.get(root.id) ?? [];

    group.push(comment);
    groups.set(root.id, group);
  });

  const commentsApi = editor.plugin(CommentsPlugin).api;
  const users: Record<string, UserProfile> = {};
  const upserts: CommentRemoteUpsert[] = [];
  const originals = new Map<string, DocxComment>();
  let imported = 0;

  groups.forEach((group, rootId) => {
    const root = byId.get(rootId) ?? group[0];
    const target =
      root.target ?? group.find((comment) => comment.target)?.target;
    const kept = [root, ...group.filter((comment) => comment !== root)].filter(
      (comment) => docxCommentText(comment)
    );
    const messages = kept.map((comment) => ({
      body: structuredClone(comment.body),
      createdAt: timestamp(comment.createdAt),
      id: `word:${comment.id}`,
      userId: docxCommentUser(comment, users),
    }));

    if (!target || messages.length === 0) return;

    let range: Range | null;

    try {
      const anchor = editor.anchor(target.range, {
        association: 'inward',
        deletion: 'nearest',
      });

      try {
        range = anchor.resolve();
      } finally {
        anchor.release();
      }
    } catch {
      return;
    }
    if (!range) return;

    const encodedAnchor = commentsApi.encodeAnchor(range);
    if (!encodedAnchor) return;

    const userId = docxCommentUser(root, users);
    const createdAt = timestamp(root.createdAt);
    const id = `word:${root.id}`;
    const thread: CommentThread = Object.freeze({
      createdAt,
      excerpt: editor.read.text.string(target.range),
      id,
      messages: Object.freeze(messages),
      resolution:
        root.resolved === true
          ? Object.freeze({ resolvedAt: null, userId: null })
          : null,
      target: Object.freeze({ type: 'range' }),
      userId,
    });

    kept.forEach((comment, index) => {
      originals.set(`${id}:${messages[index].id}`, comment);
    });
    upserts.push(Object.freeze({ anchor: encodedAnchor, thread }));
    imported += messages.length;
  });

  return Object.freeze({
    imported,
    originals,
    skipped: source.length - imported,
    upserts: Object.freeze(upserts),
    users: Object.freeze(users),
  });
};

export function ImportToolbarButton({
  onImport,
  plugins,
}: {
  onImport: (editor: Editor) => void;
  plugins: readonly BasePluginInput[];
}) {
  const editor = useEditor();
  const model = useModelEditor();
  const [open, setOpen] = React.useState(false);
  const inFlightRef = React.useRef(false);
  const mountedRef = React.useRef(true);

  React.useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
    };
  }, []);

  const docxSource = useDocxSource();
  const userDirectory = useUserDirectory();
  const markdownApi = editor.plugin(MarkdownPlugin).api;
  const commentsInstalled = editor.plugin(CommentsPlugin).installed;
  const createImportedEditor = (
    initialValue: EditorDocumentValue,
    clearInitialComments = false
  ) =>
    createEditor({
      initialValue,
      plugins:
        clearInitialComments && commentsInstalled
          ? [
              ...plugins,
              BaseCommentsPlugin.configure({
                initialState: { initialComments: null },
              }),
            ]
          : plugins,
      userId: model.userId,
    });

  const runImport = async (
    plainFiles: readonly File[],
    fallbackError: string,
    task: (file: File) => Promise<void>
  ) => {
    const file = plainFiles[0];

    if (!file || inFlightRef.current) return;
    inFlightRef.current = true;

    try {
      await task(file);
    } catch {
      if (mountedRef.current) toast.error(fallbackError);
    } finally {
      inFlightRef.current = false;
    }
  };

  const { openFilePicker: openMdFilePicker } = useFilePicker({
    accept: ['.md', '.mdx', '.markdown'],
    multiple: false,
    onFilesSelected: ({ plainFiles }: { plainFiles: File[] }) =>
      runImport(
        plainFiles,
        'The Markdown document could not be imported.',
        async (file) => {
          const text = await file.text();

          if (!mountedRef.current) return;
          const result = markdownApi.parse(text, { lossPolicy: 'allow' });

          if (!result.ok) {
            toast.error(
              result.diagnostics.find(({ severity }) => severity === 'error')
                ?.message ?? 'The Markdown document could not be imported.'
            );

            return;
          }

          onImport(createImportedEditor(result.document));
          docxSource?.replaceSource(null);
          toastLosses(result.diagnostics, (diagnostic) => {
            if (diagnostic.code === 'markdown-unsupported-node') {
              return diagnostic.action === 'unwrapped' &&
                diagnostic.nodeType === 'link'
                ? { format: true, name: 'link' }
                : { name: diagnostic.nodeType };
            }
            if (diagnostic.code === 'markdown-unsafe-content') {
              return { name: diagnostic.nodeType };
            }
            if (diagnostic.code === 'markdown-property-omitted') {
              return { format: true, name: diagnostic.key };
            }

            return undefined;
          });
        }
      ),
  });

  const { openFilePicker: openHtmlFilePicker } = useFilePicker({
    accept: ['.html', '.htm'],
    multiple: false,
    onFilesSelected: ({ plainFiles }: { plainFiles: File[] }) =>
      runImport(
        plainFiles,
        'The HTML document could not be imported.',
        async (file) => {
          const text = await file.text();

          if (!mountedRef.current) return;
          const result = editor.api.html.parse(text, { lossPolicy: 'allow' });

          if (!result.ok) {
            toast.error(
              result.diagnostics.find(({ severity }) => severity === 'error')
                ?.message ?? 'The HTML document could not be imported.'
            );

            return;
          }

          onImport(createImportedEditor(result.document));
          docxSource?.replaceSource(null);
          toastLosses(result.diagnostics, (diagnostic) => {
            if (diagnostic.code === 'html-unsafe-content') {
              if (diagnostic.kind === 'element') {
                return diagnostic.source?.tag
                  ? { name: diagnostic.source.tag }
                  : undefined;
              }
              if (diagnostic.kind === 'style') {
                return { format: true, name: 'style' };
              }
              if (diagnostic.kind === 'url') {
                return diagnostic.action === 'unwrapped'
                  ? { format: true, name: 'link' }
                  : { name: diagnostic.source?.tag ?? 'url' };
              }

              return { name: diagnostic.source?.tag ?? 'embedded content' };
            }
            if (diagnostic.code === 'html-unsupported-content') {
              if (diagnostic.kind === 'element') {
                return diagnostic.source?.tag
                  ? { name: diagnostic.source.tag }
                  : undefined;
              }
              if (diagnostic.kind === 'style') {
                return {
                  format: true,
                  name:
                    diagnostic.owner !== 'core:html'
                      ? diagnostic.owner
                      : 'style',
                };
              }
              const attribute =
                diagnostic.source?.kind === 'tree'
                  ? diagnostic.source.attribute
                  : undefined;
              const name =
                attribute ??
                diagnostic.model?.property ??
                (diagnostic.owner !== 'core:html'
                  ? diagnostic.owner
                  : undefined);

              return name ? { format: true, name } : undefined;
            }

            return undefined;
          });
        }
      ),
  });

  const { openFilePicker: openDocxFilePicker } = useFilePicker({
    accept: ['.docx'],
    multiple: false,
    onFilesSelected: ({ plainFiles }: { plainFiles: File[] }) =>
      runImport(
        plainFiles,
        'The Word document could not be imported.',
        async (file) => {
          const [{ importDocx }, arrayBuffer] = await Promise.all([
            import('platejs/docx/import'),
            file.arrayBuffer(),
          ]);

          if (!mountedRef.current) return;
          const result = await importDocx(arrayBuffer, {
            lossPolicy: 'allow',
            plugins,
            retainSource: docxSource !== null,
          });
          const retainedSource =
            result.ok && 'source' in result ? result.source : null;
          let sourceAdopted = false;

          try {
            if (!mountedRef.current) return;

            if (!result.ok) {
              toast.error(
                result.diagnostics.find(({ severity }) => severity === 'error')
                  ?.message ?? 'The Word document could not be imported.'
              );

              return;
            }

            let adopted: ReturnType<typeof importDocxComments> | null = null;
            let importedEditor: Editor;

            try {
              importedEditor = createImportedEditor(result.document, true);

              if (commentsInstalled) {
                adopted = importDocxComments(importedEditor, result.comments);

                const comments = importedEditor.plugin(CommentsPlugin);

                comments.api.applyRemote({ upserts: adopted.upserts });
              }
            } catch {
              toast.error(
                'The Word document and its comments could not be imported.'
              );

              return;
            }

            const adoptedUsers = adopted?.users ?? {};
            const hasAdoptedUsers = Object.keys(adoptedUsers).length > 0;

            if (hasAdoptedUsers && userDirectory.writable) {
              userDirectory.mergeUsers(adoptedUsers);
            }

            onImport(importedEditor);
            if (!mountedRef.current) return;
            if (docxSource && 'source' in result) {
              docxSource.replaceSource(
                retainedSource,
                adopted?.originals ?? null
              );
              sourceAdopted = true;
            }

            if (hasAdoptedUsers && !userDirectory.writable) {
              toast.warning(
                'Word comment author names could not be saved without a UserDirectoryProvider.'
              );
            }

            toastLosses(
              result.diagnostics.filter(
                (diagnostic) =>
                  !('feature' in diagnostic) ||
                  diagnostic.feature !== 'comment-range'
              ),
              (diagnostic) =>
                'feature' in diagnostic && diagnostic.feature
                  ? {
                      format: diagnostic.code === 'property-dropped',
                      name: diagnostic.feature,
                    }
                  : undefined
            );
            const imported = adopted?.imported ?? 0;
            const skipped = commentsInstalled
              ? (adopted?.skipped ?? result.comments.length)
              : result.comments.length;

            if (imported > 0) {
              toast.success(
                `Imported ${imported} Word comment${imported === 1 ? '' : 's'}.`
              );
            }
            if (skipped > 0) {
              toast.warning(
                commentsInstalled
                  ? `${skipped} Word comment${skipped === 1 ? '' : 's'} could not be attached.`
                  : `${skipped} Word comment${skipped === 1 ? '' : 's'} require the Comments plugin.`
              );
            }
          } finally {
            if (!sourceAdopted) retainedSource?.dispose();
          }
        }
      ),
  });

  return (
    <DropdownMenu open={open} onOpenChange={setOpen} modal={false}>
      <DropdownMenuTrigger>
        <ToolbarButton pressed={open} tooltip="Import" isDropdown>
          <ArrowUpToLineIcon className="size-4" />
        </ToolbarButton>
      </DropdownMenuTrigger>

      <DropdownMenuContent align="start">
        <DropdownMenuGroup>
          <DropdownMenuItem
            onSelect={() => {
              openHtmlFilePicker();
            }}
          >
            Import from HTML
          </DropdownMenuItem>

          <DropdownMenuItem
            onSelect={() => {
              openMdFilePicker();
            }}
          >
            Import from Markdown
          </DropdownMenuItem>

          <DropdownMenuItem
            onSelect={() => {
              openDocxFilePicker();
            }}
          >
            Import from Word
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
