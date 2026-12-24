'use client';

import { cn } from 'cn';
import {
  ArrowUpToLineIcon,
  FileUpIcon,
  Loader2Icon,
  TriangleAlertIcon,
  XIcon,
} from 'lucide-react';
import {
  ContentSlice,
  HtmlPlugin,
  type BasePluginInput,
  type Editor,
  type EditorApplicationSchema,
  type EditorDocumentValue,
  focusEditor,
  ReplaceSlice,
} from 'platejs';
import {
  AuthoredPlugin,
  projectAuthoredDocument,
  authoredGroups,
  authoredView,
} from 'platejs/authored';
import { commentsApplyRemote } from 'platejs/comments';
import { CommentsPlugin } from 'platejs/comments/react';
import type { ImportedDocxComments } from 'platejs/docx';
import { parseHtml, htmlParseSlice } from 'platejs/html';
import {
  MarkdownPlugin,
  parseMarkdown,
  markdownParseSlice,
} from 'platejs/markdown';
import {
  createEditor,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  useModelEditor,
} from 'platejs/react';
import { useSyncApi, useSyncStatus } from 'platejs/sync/react';
import { BaseUploadPlugin } from 'platejs/upload';
import * as React from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { useDocxSource } from '@/registry/components/editor/docx-source';
import {
  FloatingPopover,
  FloatingPopoverContent,
  FloatingPopoverTrigger,
} from '@/registry/components/editor/floating-popover';
import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';
import { ToolbarButton } from '@/registry/components/editor/toolbar';
import { useUserDirectory } from '@/registry/components/editor/user-directory';

const loadDocx = () => import('platejs/docx');

type ImportFormat = 'docx' | 'html' | 'markdown';
type ImportMode = 'insert' | 'replace';
type ImportReport = Readonly<{
  fileName: string;
  warnings: readonly string[];
}>;
type FormatSpec = Readonly<{
  extensions: readonly string[];
  format: ImportFormat;
  label: string;
}>;

export type DocumentImportOptions = Readonly<{
  onImport: (editor: Editor) => void;
  plugins: readonly BasePluginInput[];
  schema?: EditorApplicationSchema;
}>;

const LAST_IMPORT_REPORTS = new WeakMap<Editor, ImportReport>();

const DOCX_MIME_TYPE =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const FORMAT_LABELS = { docx: 'Word', html: 'HTML', markdown: 'Markdown' };
const MAX_DETAIL_WARNINGS = 2;
const MAX_DOCX_IMPORT_BYTES = 32 * 1024 * 1024;
const MAX_TEXT_IMPORT_BYTES = 5 * 1024 * 1024;
const FORMAT_CHOICES = new Intl.ListFormat('en', { type: 'disjunction' });

const plural = (count: number, noun: string) =>
  `${count} ${noun}${count === 1 ? '' : 's'}`;

const detectFormat = (file: File): ImportFormat | null => {
  const name = file.name.toLowerCase();
  const extension = name.includes('.')
    ? name.slice(name.lastIndexOf('.') + 1)
    : '';
  const type = file.type.toLowerCase();

  if (extension === 'docx') return 'docx';
  if (extension === 'md' || extension === 'mdx' || extension === 'markdown') {
    return 'markdown';
  }
  if (extension === 'html' || extension === 'htm') return 'html';
  if (type === DOCX_MIME_TYPE) return 'docx';
  if (type === 'text/markdown' || type === 'text/x-markdown') return 'markdown';
  if (type === 'text/html') return 'html';

  return null;
};

const isFormatEnabled = (
  format: ImportFormat | null,
  htmlInstalled: boolean,
  markdownInstalled: boolean
): format is ImportFormat =>
  format === 'docx' ||
  (format === 'markdown' && markdownInstalled) ||
  (format === 'html' && htmlInstalled);

const matchesFormatMime = (type: string, format: ImportFormat): boolean => {
  if (format === 'docx') return type === DOCX_MIME_TYPE;
  if (format === 'markdown') {
    return type === 'text/markdown' || type === 'text/x-markdown';
  }

  return type === 'text/html';
};

const isPlausibleImportDrag = (
  dataTransfer: DataTransfer,
  formats: readonly FormatSpec[]
): boolean => {
  if (!dataTransfer.types.includes('Files')) return false;
  const fileItems = Array.from(dataTransfer.items ?? []).filter(
    (item) => item.kind === 'file'
  );

  if (fileItems.length === 0) return true;
  if (fileItems.some((item) => item.type === '')) return true;

  return fileItems.some((item) => {
    const type = item.type.toLowerCase();

    return formats.some(({ format }) => matchesFormatMime(type, format));
  });
};

const describeLosses = <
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

  return messages;
};

function useDocumentImportController({
  onImport,
  plugins,
  schema,
}: DocumentImportOptions) {
  const editor = useEditor();
  const model = useModelEditor();
  const readOnly = useEditorReadOnly();
  const syncApi = useSyncApi(editor);
  const syncStatus = useSyncStatus(syncApi ? editor : null);
  const authoredState = useEditorSelector(
    (current) => {
      const authored = current.plugin(AuthoredPlugin);

      if (!authored.installed) return 'none';
      const view = authoredView(current);

      if ('preview' in view) return 'preview';

      return view.intent === 'propose' ? 'propose' : 'edit';
    },
    { dependsOn: 'authored' }
  );
  const isAuthoredPreview = authoredState === 'preview';
  const isProposing = authoredState === 'propose';
  const syncReadOnly =
    syncApi !== null &&
    (syncStatus.connection === 'stopped' || syncStatus.access === 'read');
  const cannotEdit = readOnly || isAuthoredPreview || syncReadOnly;
  const replaceDisabled = syncApi !== null || isProposing;
  const docxSource = useDocxSource();
  const userDirectory = useUserDirectory();
  const htmlInstalled = model.plugin(HtmlPlugin).installed;
  const markdownInstalled = model.plugin(MarkdownPlugin).installed;
  const uploadInstalled = model.plugin(BaseUploadPlugin).installed;
  const [mode, setMode] = React.useState<ImportMode>('replace');
  const [isImporting, setIsImporting] = React.useState(false);
  const [lastImportState, setLastImportState] = React.useState<{
    editor: Editor;
    report: ImportReport | null;
  }>(() => ({
    editor: model,
    report: LAST_IMPORT_REPORTS.get(model) ?? null,
  }));
  const lastImport =
    lastImportState.editor === model
      ? lastImportState.report
      : (LAST_IMPORT_REPORTS.get(model) ?? null);
  const effectiveMode: ImportMode = replaceDisabled ? 'insert' : mode;
  const inFlightRef = React.useRef(false);
  const mountedRef = React.useRef(true);
  const abortControllerRef = React.useRef<AbortController | null>(null);
  // Picked and dropped files resolve after later renders; read props and
  // context from here.
  const latestRef = React.useRef({
    cannotEdit,
    docxSource,
    editor,
    effectiveMode,
    model,
    onImport,
    plugins,
    schema,
    userDirectory,
  });

  React.useLayoutEffect(() => {
    latestRef.current = {
      cannotEdit,
      docxSource,
      editor,
      effectiveMode,
      model,
      onImport,
      plugins,
      schema,
      userDirectory,
    };
  });

  React.useEffect(() => {
    if (cannotEdit) abortControllerRef.current?.abort();
  }, [cannotEdit]);

  React.useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
      abortControllerRef.current?.abort();
    };
  }, []);

  const formats: FormatSpec[] = [
    { extensions: ['.docx'], format: 'docx', label: 'Word (.docx)' },
    ...(markdownInstalled
      ? [
          {
            extensions: ['.md', '.mdx', '.markdown'],
            format: 'markdown' as const,
            label: 'Markdown (.md)',
          },
        ]
      : []),
    ...(htmlInstalled
      ? [
          {
            extensions: ['.html', '.htm'],
            format: 'html' as const,
            label: 'HTML (.html)',
          },
        ]
      : []),
  ];

  const createImportedEditor = (initialValue: EditorDocumentValue) => {
    const latest = latestRef.current;

    return createEditor({
      initialValue,
      plugins: latest.model.plugin(CommentsPlugin).installed
        ? [
            ...latest.plugins,
            CommentsPlugin.configure({
              initialState: { initialComments: null },
            }),
          ]
        : latest.plugins,
      ...(latest.schema ? { schema: latest.schema } : {}),
      userId: latest.model.userId,
    });
  };

  const saveImportReport = (
    targetEditor: Editor,
    fileName: string,
    warnings: readonly string[]
  ) => {
    const unique = [...new Set(warnings)];
    const report = unique.length > 0 ? { fileName, warnings: unique } : null;

    if (report) {
      LAST_IMPORT_REPORTS.set(targetEditor, report);
    } else {
      LAST_IMPORT_REPORTS.delete(targetEditor);
    }
    if (mountedRef.current) {
      setLastImportState({ editor: latestRef.current.model, report });
    }
  };

  const replaceEditor = (
    importedEditor: Editor,
    fileName: string,
    warnings: readonly string[]
  ) => {
    saveImportReport(importedEditor, fileName, warnings);
    try {
      latestRef.current.onImport(importedEditor);
    } catch (error) {
      LAST_IMPORT_REPORTS.delete(importedEditor);
      throw error;
    }
  };

  const commitTextImport = (
    file: File,
    format: 'html' | 'markdown',
    result:
      | Readonly<{
          diagnostics: ReadonlyArray<
            Readonly<{
              message?: string;
              severity: string;
            }>
          >;
          ok: false;
        }>
      | Readonly<{ document: EditorDocumentValue; ok: true }>
      | Readonly<{ ok: true; slice: ContentSlice }>,
    losses: readonly string[]
  ) => {
    const label = FORMAT_LABELS[format];

    if (!result.ok) {
      toast.error(
        result.diagnostics.find(({ severity }) => severity === 'error')
          ?.message ?? `The ${label} document could not be imported.`
      );

      return false;
    }
    const latest = latestRef.current;

    if ('slice' in result) {
      if (
        !latest.editor.update((tx) => {
          tx.run(ReplaceSlice, { slice: result.slice });
        })
      ) {
        toast.error(`The ${label} could not be inserted at the cursor.`);

        return false;
      }
      saveImportReport(latest.model, file.name, losses);
    } else {
      replaceEditor(createImportedEditor(result.document), file.name, losses);
      latest.docxSource?.replaceSource(null);
    }
    if (losses.length > 0) toast.warning(losses.join(' '));

    return true;
  };

  const importMarkdown = async (file: File, importMode: ImportMode) => {
    const text = await file.text();

    if (!mountedRef.current || latestRef.current.cannotEdit) return false;
    const latest = latestRef.current;
    const markdown = latest.editor.plugin(MarkdownPlugin);

    if (!latest.model.plugin(MarkdownPlugin).installed || !markdown.installed) {
      return false;
    }
    const result =
      importMode === 'insert'
        ? markdownParseSlice(latest.editor, text, { lossPolicy: 'allow' })
        : parseMarkdown(text, {
            lossPolicy: 'allow',
            plugins: latest.plugins,
            ...(latest.schema ? { schema: latest.schema } : {}),
          });

    const losses = result.ok
      ? describeLosses(result.diagnostics, (diagnostic) => {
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
        })
      : [];

    return commitTextImport(file, 'markdown', result, losses);
  };

  const importHtml = async (file: File, importMode: ImportMode) => {
    const text = await file.text();

    if (!mountedRef.current || latestRef.current.cannotEdit) return false;
    const latest = latestRef.current;

    if (
      !latest.model.plugin(HtmlPlugin).installed ||
      (importMode === 'insert' && !latest.editor.plugin(HtmlPlugin).installed)
    ) {
      return false;
    }
    const result =
      importMode === 'insert'
        ? htmlParseSlice(latest.editor, text, { lossPolicy: 'allow' })
        : parseHtml(text, {
            lossPolicy: 'allow',
            plugins: latest.plugins,
            ...(latest.schema ? { schema: latest.schema } : {}),
          });

    const losses = result.ok
      ? describeLosses(result.diagnostics, (diagnostic) => {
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
                  diagnostic.owner !== 'core:html' ? diagnostic.owner : 'style',
              };
            }
            const attribute =
              diagnostic.source?.kind === 'tree'
                ? diagnostic.source.attribute
                : undefined;
            const name =
              attribute ??
              diagnostic.model?.property ??
              (diagnostic.owner !== 'core:html' ? diagnostic.owner : undefined);

            return name ? { format: true, name } : undefined;
          }

          return undefined;
        })
      : [];

    return commitTextImport(file, 'html', result, losses);
  };

  const importWord = async (file: File, importMode: ImportMode) => {
    const { fromDocxComments, importDocx } = await loadDocx();

    if (!mountedRef.current || latestRef.current.cannotEdit) return false;
    const latest = latestRef.current;
    const controller = new AbortController();

    abortControllerRef.current = controller;
    const existingUsers = latest.userDirectory.getUsers();
    const result = await importDocx(file, {
      getAuthor: (userId) => existingUsers[userId],
      lossPolicy: 'allow',
      plugins: latest.plugins,
      retainSource: importMode === 'replace' && latest.docxSource !== null,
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
      if (!mountedRef.current || latestRef.current.cannotEdit) return false;

      if (!result.ok) {
        toast.error(
          result.diagnostics.find(({ severity }) => severity === 'error')
            ?.message ?? 'The Word document could not be imported.'
        );

        return false;
      }

      const losses = describeLosses(
        result.diagnostics.filter(
          (diagnostic) =>
            !('feature' in diagnostic) || diagnostic.feature !== 'comment-range'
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

      if (importMode === 'insert') {
        // The live editor has no review records for this file, so project all
        // pending Word tracked changes into proposed content before insertion.
        const projected = projectAuthoredDocument(result.document, {
          editor: latest.model,
          projection: 'proposed',
        });

        if (!projected.ok) {
          toast.error(
            projected.diagnostics.find(({ severity }) => severity === 'error')
              ?.message ??
              'The Word document could not be inserted at the cursor.'
          );

          return false;
        }

        const projectedContent = Array.isArray(projected.document)
          ? projected.document
          : projected.document.children;
        const projectedRoots = Array.isArray(projected.document)
          ? undefined
          : projected.document.roots;
        const slice = ContentSlice.fromJSON({
          content: projectedContent,
          openEnd: 0,
          openStart: 0,
          ...(projectedRoots && Object.keys(projectedRoots).length > 0
            ? { roots: projectedRoots }
            : {}),
        });

        if (
          !latest.editor.update((tx) => {
            tx.run(ReplaceSlice, { slice });
          })
        ) {
          toast.error('The Word document could not be inserted at the cursor.');

          return false;
        }

        const insertWarnings: string[] = [];

        if (projected.pending > 0) {
          const message =
            'Tracked changes were applied as text when inserting at cursor. Use Replace to keep tracked changes.';

          toast.warning(message);
          insertWarnings.push(message);
        }
        if (losses.length > 0) {
          toast.warning(losses.join(' '));
          insertWarnings.push(...losses);
        }
        const skipped = result.comments.length;

        if (skipped > 0) {
          const message = `${plural(skipped, 'Word comment')} ${skipped === 1 ? 'was' : 'were'} skipped when inserting at cursor. Use Replace to keep comments.`;

          toast.warning(message);
          insertWarnings.push(message);
        }
        saveImportReport(latest.model, file.name, insertWarnings);

        return true;
      }

      let adopted: ImportedDocxComments | null = null;
      let importedEditor: Editor;
      let commentsInstalled = false;

      try {
        importedEditor = createImportedEditor(result.document);
        commentsInstalled = importedEditor.plugin(CommentsPlugin).installed;

        if (commentsInstalled) {
          adopted = fromDocxComments(importedEditor, result.comments);
          commentsApplyRemote(importedEditor, { upserts: adopted.upserts });
        }
      } catch {
        toast.error(
          'The Word document and its comments could not be imported.'
        );

        return false;
      }

      const adoptedUsers: Record<string, { id: string; name: string }> = {
        ...adopted?.users,
      };
      const authoredPortal = importedEditor.plugin(AuthoredPlugin);

      if (authoredPortal.installed) {
        for (const group of authoredGroups(importedEditor)) {
          if (
            group.authorId &&
            !Object.hasOwn(adoptedUsers, group.authorId) &&
            !Object.hasOwn(existingUsers, group.authorId)
          ) {
            adoptedUsers[group.authorId] = {
              id: group.authorId,
              name: group.authorId,
            };
          }
        }
      }
      const hasAdoptedUsers = Object.keys(adoptedUsers).length > 0;

      if (hasAdoptedUsers && latest.userDirectory.writable) {
        latest.userDirectory.mergeUsers(adoptedUsers);
      }

      const imported = adopted?.imported ?? 0;
      const skipped = commentsInstalled
        ? (adopted?.skipped ?? result.comments.length)
        : result.comments.length;
      const userDirectoryWarning =
        hasAdoptedUsers && !latest.userDirectory.writable
          ? 'Word comment author names could not be saved without a UserDirectoryProvider.'
          : null;
      const skippedWarning =
        skipped > 0
          ? commentsInstalled
            ? `${plural(skipped, 'Word comment')} could not be attached.`
            : `${plural(skipped, 'Word comment')} require the Comments plugin.`
          : null;
      const allWarnings = [
        ...(userDirectoryWarning ? [userDirectoryWarning] : []),
        ...losses,
        ...(skippedWarning ? [skippedWarning] : []),
      ];

      replaceEditor(importedEditor, file.name, allWarnings);
      if (latest.docxSource && 'source' in result) {
        latest.docxSource.replaceSource(
          retainedSource,
          adopted?.originals ?? null
        );
        sourceAdopted = true;
      }

      if (userDirectoryWarning) toast.warning(userDirectoryWarning);
      if (losses.length > 0) toast.warning(losses.join(' '));
      if (imported > 0) {
        toast.success(`Imported ${plural(imported, 'Word comment')}.`);
      }
      if (skippedWarning) toast.warning(skippedWarning);

      return true;
    } finally {
      if (!sourceAdopted) retainedSource?.dispose();
    }
  };

  const importFile = async (file: File | undefined) => {
    if (!file || inFlightRef.current || latestRef.current.cannotEdit) return;
    const format = detectFormat(file);

    if (
      !format ||
      (format === 'markdown' && !markdownInstalled) ||
      (format === 'html' && !htmlInstalled)
    ) {
      toast.error(
        `Unsupported file type. Choose a ${FORMAT_CHOICES.format(
          formats.map(({ label }) => label)
        )} file.`
      );

      return;
    }

    const limit =
      format === 'docx' ? MAX_DOCX_IMPORT_BYTES : MAX_TEXT_IMPORT_BYTES;

    if (typeof file.size === 'number' && file.size > limit) {
      toast.error(
        `The ${FORMAT_LABELS[format]} file exceeds the ${limit / 1024 / 1024} MB limit.`
      );

      return;
    }

    const importMode = latestRef.current.effectiveMode;

    inFlightRef.current = true;
    setIsImporting(true);

    try {
      const task =
        format === 'docx'
          ? importWord
          : format === 'html'
            ? importHtml
            : importMarkdown;

      await task(file, importMode);
    } catch {
      if (mountedRef.current && !latestRef.current.cannotEdit) {
        toast.error(
          `The ${FORMAT_LABELS[format]} document could not be imported.`
        );
      }
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) setIsImporting(false);
    }
  };

  const dismissReport = () => {
    LAST_IMPORT_REPORTS.delete(model);
    setLastImportState({ editor: model, report: null });
  };

  const disabled = cannotEdit || isImporting;

  return {
    disabled,
    dismissReport,
    editor,
    effectiveMode,
    formats,
    htmlInstalled,
    importFile,
    isImporting,
    isProposing,
    lastImport,
    markdownInstalled,
    replaceDisabled,
    setMode,
    syncApi,
    uploadInstalled,
  };
}

type DocumentImportController = ReturnType<typeof useDocumentImportController>;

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
  const controller = useDocumentImportController({
    onImport,
    plugins,
    schema,
  });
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
          const supported = isFormatEnabled(
            format,
            controller.htmlInstalled,
            controller.markdownInstalled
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
  const controller = useDocumentImportController(options);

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
