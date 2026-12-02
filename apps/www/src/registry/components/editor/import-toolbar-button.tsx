'use client';

import { ArrowUpToLineIcon, Loader2Icon } from 'lucide-react';
import {
  createEditor,
  HtmlPlugin,
  type BasePluginInput,
  type Editor,
  type EditorApplicationSchema,
  type EditorDocumentValue,
} from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import { BaseCommentsPlugin } from 'platejs/comments';
import { CommentsPlugin } from 'platejs/comments/react';
import type { ImportedDocxComments } from 'platejs/docx/import';
import { MarkdownPlugin } from 'platejs/markdown';
import { useEditor, useEditorReadOnly, useModelEditor } from 'platejs/react';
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
import { useUserDirectory } from '@/registry/components/editor/user-directory';

const MAX_DETAIL_WARNINGS = 2;

const plural = (count: number, noun: string) =>
  `${count} ${noun}${count === 1 ? '' : 's'}`;

const readDocxSource = (
  file: Blob | { arrayBuffer: () => Promise<ArrayBuffer> }
): Promise<ArrayBuffer | Blob> =>
  file instanceof Blob ? Promise.resolve(file) : file.arrayBuffer();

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

export function ImportToolbarButton({
  onImport,
  plugins,
  schema,
}: {
  onImport: (editor: Editor) => void;
  plugins: readonly BasePluginInput[];
  schema?: EditorApplicationSchema;
}) {
  const editor = useEditor();
  const model = useModelEditor();
  const readOnly = useEditorReadOnly();
  const docxSource = useDocxSource();
  const userDirectory = useUserDirectory();
  const htmlInstalled = model.plugin(HtmlPlugin).installed;
  const markdownInstalled = model.plugin(MarkdownPlugin).installed;
  const [open, setOpen] = React.useState(false);
  const [isImporting, setIsImporting] = React.useState(false);
  const inFlightRef = React.useRef(false);
  const mountedRef = React.useRef(true);
  const abortControllerRef = React.useRef<AbortController | null>(null);
  // File pickers resolve after later renders; read props and context from here.
  const latestRef = React.useRef({
    docxSource,
    model,
    onImport,
    plugins,
    readOnly,
    schema,
    userDirectory,
  });

  React.useLayoutEffect(() => {
    latestRef.current = {
      docxSource,
      model,
      onImport,
      plugins,
      readOnly,
      schema,
      userDirectory,
    };
  });

  React.useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
      abortControllerRef.current?.abort();
    };
  }, []);

  const createImportedEditor = (initialValue: EditorDocumentValue) => {
    const latest = latestRef.current;

    return createEditor({
      initialValue,
      plugins: latest.model.plugin(CommentsPlugin).installed
        ? [
            ...latest.plugins,
            BaseCommentsPlugin.configure({
              initialState: { initialComments: null },
            }),
          ]
        : latest.plugins,
      ...(latest.schema ? { schema: latest.schema } : {}),
      userId: latest.model.userId,
    });
  };

  const runImport = async (
    plainFiles: readonly File[],
    fallbackError: string,
    task: (file: File) => Promise<void>
  ) => {
    const file = plainFiles[0];

    if (!file || inFlightRef.current || latestRef.current.readOnly) return;
    inFlightRef.current = true;
    setIsImporting(true);

    try {
      await task(file);
    } catch {
      if (mountedRef.current) toast.error(fallbackError);
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) setIsImporting(false);
    }
  };

  const { openFilePicker: openMdFilePicker } = useFilePicker({
    accept: ['.md', '.mdx', '.markdown'],
    multiple: false,
    readFilesContent: false,
    onFilesSelected: ({ plainFiles }: { plainFiles: File[] }) =>
      runImport(
        plainFiles,
        'The Markdown document could not be imported.',
        async (file) => {
          const text = await file.text();

          if (!mountedRef.current || latestRef.current.readOnly) return;
          const latest = latestRef.current;
          const markdown = latest.model.plugin(MarkdownPlugin);

          if (!markdown.installed) return;
          const result = markdown.api.parse(text, { lossPolicy: 'allow' });

          if (!result.ok) {
            toast.error(
              result.diagnostics.find(({ severity }) => severity === 'error')
                ?.message ?? 'The Markdown document could not be imported.'
            );

            return;
          }

          latest.onImport(createImportedEditor(result.document));
          latest.docxSource?.replaceSource(null);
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
    readFilesContent: false,
    onFilesSelected: ({ plainFiles }: { plainFiles: File[] }) =>
      runImport(
        plainFiles,
        'The HTML document could not be imported.',
        async (file) => {
          const text = await file.text();

          if (!mountedRef.current || latestRef.current.readOnly) return;
          const latest = latestRef.current;

          if (!latest.model.plugin(HtmlPlugin).installed) return;
          const result = latest.model.api.html.parse(text, {
            lossPolicy: 'allow',
          });

          if (!result.ok) {
            toast.error(
              result.diagnostics.find(({ severity }) => severity === 'error')
                ?.message ?? 'The HTML document could not be imported.'
            );

            return;
          }

          latest.onImport(createImportedEditor(result.document));
          latest.docxSource?.replaceSource(null);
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
    readFilesContent: false,
    onFilesSelected: ({ plainFiles }: { plainFiles: File[] }) =>
      runImport(
        plainFiles,
        'The Word document could not be imported.',
        async (file) => {
          const [{ fromDocxComments, importDocx }, source] = await Promise.all([
            import('platejs/docx/import'),
            readDocxSource(file),
          ]);

          if (!mountedRef.current || latestRef.current.readOnly) return;
          const latest = latestRef.current;
          const controller = new AbortController();

          abortControllerRef.current = controller;
          const result = await importDocx(source, {
            lossPolicy: 'allow',
            plugins: latest.plugins,
            retainSource: latest.docxSource !== null,
            ...(latest.schema ? { schema: latest.schema } : {}),
            signal: controller.signal,
          }).finally(() => {
            if (abortControllerRef.current === controller) {
              abortControllerRef.current = null;
            }
          });
          const retainedSource =
            result.ok && 'source' in result ? result.source : null;
          let sourceAdopted = false;

          try {
            if (!mountedRef.current || latestRef.current.readOnly) return;

            if (!result.ok) {
              toast.error(
                result.diagnostics.find(({ severity }) => severity === 'error')
                  ?.message ?? 'The Word document could not be imported.'
              );

              return;
            }

            let adopted: ImportedDocxComments | null = null;
            let importedEditor: Editor;
            let commentsInstalled = false;

            try {
              importedEditor = createImportedEditor(result.document);
              commentsInstalled =
                importedEditor.plugin(CommentsPlugin).installed;

              if (commentsInstalled) {
                adopted = fromDocxComments(importedEditor, result.comments);

                const comments = importedEditor.plugin(CommentsPlugin);

                comments.api.applyRemote({ upserts: adopted.upserts });
              }
            } catch {
              toast.error(
                'The Word document and its comments could not be imported.'
              );

              return;
            }

            const adoptedUsers: Record<string, { id: string; name: string }> = {
              ...adopted?.users,
            };
            const authoredPortal = importedEditor.plugin(AuthoredPlugin);

            if (authoredPortal.installed) {
              for (const change of authoredPortal.read.changes().items) {
                if (
                  change.authorId &&
                  !Object.hasOwn(adoptedUsers, change.authorId)
                ) {
                  adoptedUsers[change.authorId] = {
                    id: change.authorId,
                    name: change.authorId,
                  };
                }
              }
            }
            const hasAdoptedUsers = Object.keys(adoptedUsers).length > 0;

            if (hasAdoptedUsers && latest.userDirectory.writable) {
              latest.userDirectory.mergeUsers(adoptedUsers);
            }

            latest.onImport(importedEditor);
            if (!mountedRef.current) return;
            if (latest.docxSource && 'source' in result) {
              latest.docxSource.replaceSource(
                retainedSource,
                adopted?.originals ?? null
              );
              sourceAdopted = true;
            }

            if (hasAdoptedUsers && !latest.userDirectory.writable) {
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
              (diagnostic) => {
                if (!('feature' in diagnostic) || !diagnostic.feature) {
                  return undefined;
                }
                // Tracked revisions import as proposed text or with degraded
                // metadata, so "Not imported" would misstate the loss.
                if (
                  diagnostic.code === 'lossy-content' &&
                  diagnostic.feature === 'tracked-revision'
                ) {
                  return undefined;
                }

                return {
                  format:
                    diagnostic.code === 'property-dropped' ||
                    (diagnostic.code === 'unsupported-content' &&
                      (diagnostic.action === 'unwrapped' ||
                        diagnostic.action === 'replaced')),
                  name: diagnostic.feature,
                };
              }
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
        <ToolbarButton
          aria-busy={isImporting || undefined}
          disabled={readOnly || isImporting}
          pressed={open}
          tooltip="Import"
          isDropdown
        >
          {isImporting ? (
            <Loader2Icon className="size-4 animate-spin" />
          ) : (
            <ArrowUpToLineIcon className="size-4" />
          )}
        </ToolbarButton>
      </DropdownMenuTrigger>

      <DropdownMenuContent
        align="start"
        onFinalFocus={(event) => {
          event.preventDefault();
          editor.api.dom.focus();
        }}
      >
        <DropdownMenuGroup>
          {htmlInstalled && (
            <DropdownMenuItem
              disabled={isImporting}
              onSelect={() => {
                openHtmlFilePicker();
              }}
            >
              Import from HTML
            </DropdownMenuItem>
          )}

          {markdownInstalled && (
            <DropdownMenuItem
              disabled={isImporting}
              onSelect={() => {
                openMdFilePicker();
              }}
            >
              Import from Markdown
            </DropdownMenuItem>
          )}

          <DropdownMenuItem
            disabled={isImporting}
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
