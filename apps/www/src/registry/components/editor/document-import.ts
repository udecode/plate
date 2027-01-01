'use client';

import {
  type DocumentJSON,
  type Editor,
  hasPlugin,
  insertSlice,
  isElementNode,
  isTextblock,
  type NodeJSON,
  type Plugin,
  pluginOptions,
  type Slice,
  sliceOf,
} from 'platejs';
import {
  AuthoredPlugin,
  authoredChanges,
  authoredView,
  projectAuthoredDocument,
} from 'platejs/authored';
import {
  type CommentData,
  type CommentDataValue,
  commentsApplyRemote,
  encodeCommentAnchor,
} from 'platejs/comments';
import { CommentsPlugin } from 'platejs/comments/react';
import type { ImportedDocxComments } from 'platejs/docx';
import { HtmlPlugin, parseHtml } from 'platejs/html';
import { MarkdownPlugin, parseMarkdown } from 'platejs/markdown';
import {
  createEditor,
  NavigationFeedbackPlugin,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
} from 'platejs/react';
import { UploadPlugin } from 'platejs/upload';
import * as React from 'react';
import { toast } from 'sonner';

import { useDocxSource } from '@/registry/components/editor/docx-source';
import { useUserDirectory } from '@/registry/components/editor/user-directory';
import {
  getOptionalSyncApi,
  useOptionalSyncStatus,
} from '@/registry/lib/sync-status';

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
  plugins: readonly Plugin[];
  schema?: Readonly<{ id: string; version: number }>;
}>;

const LAST_IMPORT_REPORTS = new WeakMap<Editor, ImportReport>();

const DOCX_MIME_TYPE =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export const FORMAT_LABELS = {
  docx: 'Word',
  html: 'HTML',
  markdown: 'Markdown',
};
const MAX_DETAIL_WARNINGS = 2;
const MAX_DOCX_IMPORT_BYTES = 32 * 1024 * 1024;
const MAX_TEXT_IMPORT_BYTES = 5 * 1024 * 1024;
export const FORMAT_CHOICES = new Intl.ListFormat('en', {
  type: 'disjunction',
});

export const plural = (count: number, noun: string) =>
  `${count} ${noun}${count === 1 ? '' : 's'}`;

export const detectFormat = (file: File): ImportFormat | null => {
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

const matchesFormatMime = (type: string, format: ImportFormat): boolean => {
  if (format === 'docx') return type === DOCX_MIME_TYPE;
  if (format === 'markdown') {
    return type === 'text/markdown' || type === 'text/x-markdown';
  }

  return type === 'text/html';
};

export const isPlausibleImportDrag = (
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

const openTextSlice = (
  editor: Editor,
  nodes: readonly NodeJSON[],
  base?: Slice
): Slice => {
  const first = nodes[0];
  const last = nodes.at(-1);
  const openStart = Math.max(
    base?.openStart ?? 0,
    first && isElementNode(first) && isTextblock(editor.state, first.type)
      ? 1
      : 0
  );
  const openEnd = Math.max(
    base?.openEnd ?? 0,
    last && isElementNode(last) && isTextblock(editor.state, last.type) ? 1 : 0
  );
  return sliceOf(nodes, openStart, openEnd);
};

const hasAuthoredRecords = (doc: DocumentJSON): boolean => {
  const { records } = doc;
  if (!records) return false;
  return Boolean(
    records['review-proposals'] ||
    records['authored-change'] ||
    records.authored
  );
};
/** What an import writes to. It can change while a file is being read. */
type ImportTarget = Readonly<{
  cannotEdit: boolean;
  docxSource: ReturnType<typeof useDocxSource>;
  editor: Editor;
  mode: ImportMode;
  onImport: DocumentImportOptions['onImport'];
  plugins: readonly Plugin[];
  schema: DocumentImportOptions['schema'];
  userDirectory: ReturnType<typeof useUserDirectory>;
}>;

/** One mounted importer. Read `target` again after every await. */
type ImportSession = {
  abortController: AbortController | null;
  isMounted: boolean;
  isRunning: boolean;
  readonly onReport: (editor: Editor, report: ImportReport | null) => void;
  target: ImportTarget;
};

const canImport = ({ isMounted, target }: ImportSession) =>
  isMounted && !target.cannotEdit;

const firstError = (
  diagnostics: ReadonlyArray<Readonly<{ message?: string; severity: string }>>
) => diagnostics.find(({ severity }) => severity === 'error')?.message;

const createImportedEditor = (
  { editor, plugins }: ImportTarget,
  initialValue: DocumentJSON
) => {
  const importedPlugins: Plugin[] = [...plugins];
  if (!hasPlugin(editor, NavigationFeedbackPlugin)) {
    importedPlugins.push(NavigationFeedbackPlugin);
  }
  if (hasPlugin(editor, CommentsPlugin)) {
    const existing = pluginOptions(editor, CommentsPlugin) as
      | { initialState?: Record<string, unknown> }
      | undefined;
    importedPlugins.push(
      CommentsPlugin.configure({
        initialComments: null,
        ...(existing?.initialState
          ? {
              initialState: {
                ...existing.initialState,
                initialComments: null,
              },
            }
          : {}),
      })
    );
  }

  return createEditor({
    initialValue,
    plugins: importedPlugins,
    userId: editor.userId,
  });
};

const saveImportReport = (
  session: ImportSession,
  editor: Editor,
  fileName: string,
  warnings: readonly string[]
) => {
  const unique = [...new Set(warnings)];
  const report = unique.length > 0 ? { fileName, warnings: unique } : null;

  if (report) {
    LAST_IMPORT_REPORTS.set(editor, report);
  } else {
    LAST_IMPORT_REPORTS.delete(editor);
  }
  if (session.isMounted) session.onReport(session.target.editor, report);
};

const replaceEditor = (
  session: ImportSession,
  importedEditor: Editor,
  fileName: string,
  warnings: readonly string[]
) => {
  saveImportReport(session, importedEditor, fileName, warnings);
  try {
    session.target.onImport(importedEditor);
  } catch (error) {
    LAST_IMPORT_REPORTS.delete(importedEditor);
    throw error;
  }
};

const insertImportedSlice = (editor: Editor, slice: Slice) =>
  editor.update((tx) => {
    insertSlice(tx, slice);
  });

const commitTextImport = (
  session: ImportSession,
  file: File,
  format: 'html' | 'markdown',
  result:
    | Readonly<{
        diagnostics: ReadonlyArray<
          Readonly<{ message?: string; severity: string }>
        >;
        ok: false;
      }>
    | Readonly<{ document: DocumentJSON; ok: true }>
    | Readonly<{
        ok: true;
        slice:
          | Slice
          | Readonly<{
              content: readonly NodeJSON[];
              openEnd: number;
              openStart: number;
            }>;
      }>,
  losses: readonly string[]
) => {
  const label = FORMAT_LABELS[format];

  if (!result.ok) {
    toast.error(
      firstError(result.diagnostics) ??
        `The ${label} document could not be imported.`
    );

    return false;
  }
  const { target } = session;

  if ('slice' in result) {
    const { slice } = result;
    const inserted =
      'value' in slice
        ? openTextSlice(target.editor, slice.value.children, slice)
        : openTextSlice(
            target.editor,
            slice.content,
            sliceOf(slice.content, slice.openStart, slice.openEnd)
          );

    if (!insertImportedSlice(target.editor, inserted)) {
      toast.error(`The ${label} could not be inserted at the cursor.`);

      return false;
    }
    saveImportReport(session, target.editor, file.name, losses);
  } else {
    replaceEditor(
      session,
      createImportedEditor(target, result.document),
      file.name,
      losses
    );
    target.docxSource?.replaceSource(null);
  }
  if (losses.length > 0) toast.warning(losses.join(' '));

  return true;
};

const importMarkdown = async (
  session: ImportSession,
  file: File,
  mode: ImportMode
) => {
  const text = await file.text();

  if (!canImport(session)) return false;
  const { editor, plugins, schema } = session.target;

  if (!hasPlugin(editor, MarkdownPlugin)) return false;
  const result =
    mode === 'insert'
      ? parseMarkdown(text, editor, { lossPolicy: 'allow', mode: 'slice' })
      : parseMarkdown(text, {
          lossPolicy: 'allow',
          plugins,
          ...(schema ? { schema } : {}),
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

  return commitTextImport(
    session,
    file,
    'markdown',
    result as Parameters<typeof commitTextImport>[3],
    losses
  );
};

const importHtml = async (
  session: ImportSession,
  file: File,
  mode: ImportMode
) => {
  const text = await file.text();

  if (!canImport(session)) return false;
  const { editor, plugins, schema } = session.target;

  if (!hasPlugin(editor, HtmlPlugin)) return false;
  const result =
    mode === 'insert'
      ? parseHtml(text, editor, { lossPolicy: 'allow', slice: true })
      : parseHtml(text, {
          lossPolicy: 'allow',
          plugins,
          ...(schema ? { schema } : {}),
        });

  const losses = result.ok
    ? describeLosses(result.diagnostics, (diagnostic) => {
        if (
          diagnostic.code !== 'html-unsafe-content' &&
          diagnostic.code !== 'html-unsupported-content'
        ) {
          return undefined;
        }
        if (diagnostic.kind === 'element') {
          return diagnostic.source?.tag
            ? { name: diagnostic.source.tag }
            : undefined;
        }
        if (diagnostic.code === 'html-unsafe-content') {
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
        const owner =
          diagnostic.owner === 'core:html' ? undefined : diagnostic.owner;

        if (diagnostic.kind === 'style') {
          return { format: true, name: owner ?? 'style' };
        }
        const attribute =
          diagnostic.source?.kind === 'tree'
            ? diagnostic.source.attribute
            : undefined;
        const name = attribute ?? diagnostic.model?.property ?? owner;

        return name ? { format: true, name: String(name) } : undefined;
      })
    : [];

  return commitTextImport(session, file, 'html', result, losses);
};

type DocxImportSuccess = Extract<
  Awaited<ReturnType<Awaited<ReturnType<typeof loadDocx>>['importDocx']>>,
  { ok: true }
>;

const describeDocxLosses = (result: DocxImportSuccess) =>
  describeLosses(
    result.diagnostics.filter(
      (diagnostic) =>
        !('feature' in diagnostic) || diagnostic.feature !== 'comment-range'
    ),
    (diagnostic) => {
      if (!('feature' in diagnostic) || !diagnostic.feature) return undefined;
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

const insertWordDocument = (
  session: ImportSession,
  { editor, plugins }: ImportTarget,
  file: File,
  result: DocxImportSuccess,
  losses: readonly string[]
) => {
  let content = result.document.children;
  let hadTrackedChanges = false;

  if (hasAuthoredRecords(result.document)) {
    const reviewEditor = createEditor({
      initialValue: result.document,
      plugins: hasPlugin(editor, AuthoredPlugin)
        ? [...plugins]
        : [...plugins, AuthoredPlugin],
      userId: editor.userId,
    });
    try {
      if (authoredChanges(reviewEditor).length > 0) {
        content = projectAuthoredDocument(reviewEditor, 'accepted').children;
        hadTrackedChanges = true;
      }
    } finally {
      reviewEditor.destroy();
    }
  }

  if (!insertImportedSlice(editor, openTextSlice(editor, content))) {
    toast.error('The Word document could not be inserted at the cursor.');

    return false;
  }

  const skipped = result.comments.length;
  const notices = [
    ...(hadTrackedChanges
      ? [
          'Tracked changes were applied as text when inserting at cursor. Use Replace to keep tracked changes.',
        ]
      : []),
    ...(skipped > 0
      ? [
          `${plural(skipped, 'Word comment')} ${skipped === 1 ? 'was' : 'were'} skipped when inserting at cursor. Use Replace to keep comments.`,
        ]
      : []),
  ];

  if (losses.length > 0) toast.warning(losses.join(' '));
  for (const notice of notices) toast.warning(notice);
  saveImportReport(session, editor, file.name, [...losses, ...notices]);

  return true;
};

const toCommentDataValue = (value: unknown): CommentDataValue | undefined => {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return value;
  }
  if (Array.isArray(value)) {
    return value
      .map(toCommentDataValue)
      .filter((v): v is CommentDataValue => v !== undefined);
  }
  if (typeof value === 'object') {
    return toCommentData(value as Readonly<Record<string, unknown>>);
  }

  return undefined;
};

const toCommentData = (
  raw: Readonly<Record<string, unknown>> | undefined
): CommentData | undefined => {
  if (!raw) return undefined;
  const data: Record<string, CommentDataValue> = {};

  for (const [key, value] of Object.entries(raw)) {
    const clean = toCommentDataValue(value);
    if (clean !== undefined) data[key] = clean;
  }

  return data;
};

const applyWordComments = (
  editor: Editor,
  { threads }: ImportedDocxComments
) => {
  const upserts = threads.flatMap((thread) => {
    const anchor = encodeCommentAnchor(editor, thread.range);
    if (!anchor) return [];

    return [
      {
        anchor,
        thread: {
          createdAt: thread.createdAt,
          excerpt: thread.excerpt,
          id: thread.id,
          messages: thread.messages.map((message) => ({
            ...message,
            data: toCommentData(message.data),
          })),
          resolution: thread.resolution,
          target: { type: 'range' as const },
          userId: thread.userId,
        },
      },
    ];
  });

  if (upserts.length > 0) commentsApplyRemote(editor, { upserts });
};

const importWord = async (
  session: ImportSession,
  file: File,
  mode: ImportMode
) => {
  const { fromDocxComments, importDocx } = await loadDocx();

  if (!canImport(session)) return false;
  const { target } = session;
  const controller = new AbortController();

  session.abortController = controller;
  const existingUsers = target.userDirectory.getUsers();
  const result = await importDocx(file, {
    getAuthor: (userId) => existingUsers[userId],
    lossPolicy: 'allow',
    plugins: target.plugins,
    retainSource: mode === 'replace' && target.docxSource !== null,
    ...(target.schema ? { schema: target.schema } : {}),
    signal: controller.signal,
  }).finally(() => {
    if (session.abortController === controller) session.abortController = null;
  });
  const retainedSource =
    result.ok && 'source' in result
      ? ((result as { source?: { dispose(): void } | null }).source ?? null)
      : null;
  let sourceAdopted = false;

  try {
    if (!canImport(session)) return false;

    if (!result.ok) {
      toast.error(
        firstError(result.diagnostics) ??
          'The Word document could not be imported.'
      );

      return false;
    }

    const losses = describeDocxLosses(result);

    if (mode === 'insert') {
      return insertWordDocument(session, target, file, result, losses);
    }

    let adopted: ImportedDocxComments | null = null;
    let importedEditor: Editor;
    let commentsInstalled = false;

    try {
      importedEditor = createImportedEditor(session.target, result.document);
      commentsInstalled = hasPlugin(importedEditor, CommentsPlugin);

      if (commentsInstalled) {
        adopted = fromDocxComments(importedEditor, result.comments);
        applyWordComments(importedEditor, adopted);
      }
    } catch {
      toast.error('The Word document and its comments could not be imported.');

      return false;
    }

    const adoptedUsers: Record<string, { id: string; name: string }> = {
      ...adopted?.users,
    };
    if (hasPlugin(importedEditor, AuthoredPlugin)) {
      for (const { author } of authoredChanges(importedEditor)) {
        if (
          author &&
          !Object.hasOwn(adoptedUsers, author) &&
          !Object.hasOwn(existingUsers, author)
        ) {
          adoptedUsers[author] = { id: author, name: author };
        }
      }
    }
    const hasAdoptedUsers = Object.keys(adoptedUsers).length > 0;

    if (hasAdoptedUsers && target.userDirectory.writable) {
      target.userDirectory.mergeUsers(adoptedUsers);
    }

    const imported = adopted?.imported ?? 0;
    const skipped = adopted?.skipped ?? result.comments.length;
    const userDirectoryWarning =
      hasAdoptedUsers && !target.userDirectory.writable
        ? 'Word comment author names could not be saved without a UserDirectoryProvider.'
        : null;
    const skippedWarning =
      skipped > 0
        ? commentsInstalled
          ? `${plural(skipped, 'Word comment')} could not be attached.`
          : `${plural(skipped, 'Word comment')} require the Comments plugin.`
        : null;

    replaceEditor(session, importedEditor, file.name, [
      ...(userDirectoryWarning ? [userDirectoryWarning] : []),
      ...losses,
      ...(skippedWarning ? [skippedWarning] : []),
    ]);
    if (target.docxSource && 'source' in result) {
      target.docxSource.replaceSource(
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

const IMPORTERS = {
  docx: importWord,
  html: importHtml,
  markdown: importMarkdown,
};

const importFile = async (
  session: ImportSession,
  file: File,
  formats: readonly FormatSpec[],
  onRunningChange: (isRunning: boolean) => void
) => {
  const format = detectFormat(file);

  if (!format || !formats.some((spec) => spec.format === format)) {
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

  session.isRunning = true;
  onRunningChange(true);

  try {
    await IMPORTERS[format](session, file, session.target.mode);
  } catch {
    if (canImport(session)) {
      toast.error(
        `The ${FORMAT_LABELS[format]} document could not be imported.`
      );
    }
  } finally {
    session.isRunning = false;
    if (session.isMounted) onRunningChange(false);
  }
};

/** Parses dropped or picked files and inserts them or replaces the document. */
export function useDocumentImport({
  onImport,
  plugins,
  schema,
}: DocumentImportOptions) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const syncApi = getOptionalSyncApi(editor);
  const syncStatus = useOptionalSyncStatus(syncApi ? editor : null);
  const authoredState = useEditorSelector((current) => {
    if (!hasPlugin(current, AuthoredPlugin)) return 'none';
    const view = authoredView(current);

    if (view.mode === 'accepted' || view.mode === 'original') return 'preview';

    return view.intent === 'propose' ? 'propose' : 'edit';
  }, {});
  const isProposing = authoredState === 'propose';
  const syncReadOnly =
    syncApi !== null &&
    (syncStatus.connection === 'stopped' || syncStatus.access === 'read');
  const cannotEdit = readOnly || authoredState === 'preview' || syncReadOnly;
  const replaceDisabled = syncApi !== null || isProposing;
  const docxSource = useDocxSource();
  const userDirectory = useUserDirectory();
  const htmlInstalled = hasPlugin(editor, HtmlPlugin);
  const markdownInstalled = hasPlugin(editor, MarkdownPlugin);
  const uploadInstalled = hasPlugin(editor, UploadPlugin);
  const [mode, setMode] = React.useState<ImportMode>('replace');
  const [isImporting, setIsImporting] = React.useState(false);
  const [lastImportState, setLastImportState] = React.useState<{
    editor: Editor;
    report: ImportReport | null;
  }>(() => ({
    editor,
    report: LAST_IMPORT_REPORTS.get(editor) ?? null,
  }));
  const lastImport =
    lastImportState.editor === editor
      ? lastImportState.report
      : (LAST_IMPORT_REPORTS.get(editor) ?? null);
  const effectiveMode: ImportMode = replaceDisabled ? 'insert' : mode;
  const target: ImportTarget = {
    cannotEdit,
    docxSource,
    editor,
    mode: effectiveMode,
    onImport,
    plugins,
    schema,
    userDirectory,
  };
  const sessionRef = React.useRef<ImportSession>({
    abortController: null,
    isMounted: true,
    isRunning: false,
    onReport: (reportedEditor, report) =>
      setLastImportState({ editor: reportedEditor, report }),
    target,
  });

  React.useLayoutEffect(() => {
    sessionRef.current.target = target;
  });

  React.useEffect(() => {
    if (cannotEdit) sessionRef.current.abortController?.abort();
  }, [cannotEdit]);

  React.useEffect(() => {
    const session = sessionRef.current;

    session.isMounted = true;

    return () => {
      session.isMounted = false;
      session.abortController?.abort();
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

  return {
    disabled: cannotEdit || isImporting,
    dismissReport: () => {
      LAST_IMPORT_REPORTS.delete(editor);
      setLastImportState({ editor, report: null });
    },
    editor,
    effectiveMode,
    formats,
    importFile: async (file: File | undefined) => {
      const session = sessionRef.current;

      if (!file || session.isRunning || session.target.cannotEdit) return;
      await importFile(session, file, formats, setIsImporting);
    },
    isImporting,
    isProposing,
    lastImport,
    replaceDisabled,
    setMode,
    syncApi,
    uploadInstalled,
  };
}
