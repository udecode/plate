'use client';

import { DownloadIcon, FileUpIcon, TriangleAlertIcon } from 'lucide-react';
import { AuthoredPlugin } from 'platejs/authored';
import { CommentsPlugin } from 'platejs/comments/react';
import {
  createEditor,
  EditorRoot,
  useEditor,
  useEditorSelector,
} from 'platejs/react';
import * as React from 'react';
import { toast } from 'sonner';

import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  AllCommentsButton,
  CommentToolbarButton,
} from '@/registry/components/editor/comment-toolbar-button';
import { DOCX_EXPORT_STYLES } from '@/registry/components/editor/docx-export';
import {
  DocxSourceProvider,
  useDocxSource,
} from '@/registry/components/editor/docx-source';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { SuggestionReviewBar } from '@/registry/components/editor/suggestion-review-bar';
import {
  Toolbar,
  ToolbarButton,
  ToolbarGroup,
} from '@/registry/components/editor/toolbar';
import {
  UserDirectoryProvider,
  type UserProfile,
  useUserDirectory,
} from '@/registry/components/editor/user-directory';
import {
  createMsaEditor,
  DocxReviewKit,
  msaUsers,
} from '@/registry/examples/values/docx-review-value';

const PROJECTIONS = [
  { key: 'review', label: 'Review', view: { intent: 'propose' } },
  { key: 'proposed', label: 'Final', view: { preview: 'proposed' } },
  { key: 'accepted', label: 'Original', view: { preview: 'accepted' } },
] as const;

function ProjectionToggle() {
  const editor = useEditor();
  const active = useEditorSelector(
    (current) => {
      const view = current.plugin(AuthoredPlugin).read.view();
      return 'preview' in view ? view.preview : 'review';
    },
    { dependsOn: 'authored' }
  );

  return (
    <div
      className="flex items-center rounded-md bg-muted p-0.5"
      role="group"
      aria-label="Document view"
    >
      {PROJECTIONS.map(({ key, label, view }) => (
        <ToolbarButton
          key={key}
          className="h-7 px-2.5 text-xs data-[state=on]:bg-background data-[state=on]:shadow-xs"
          onClick={() => editor.plugin(AuthoredPlugin).api.setView(view)}
          pressed={active === key}
        >
          {label}
        </ToolbarButton>
      ))}
    </div>
  );
}

function ExportDocxButton() {
  const editor = useEditor();
  const docxSource = useDocxSource();
  const directory = useUserDirectory();

  const exportRedline = async () => {
    const { exportDocx, toDocxComments } = await import('platejs/docx/export');
    const users = directory.getUsers();
    const { comments } = toDocxComments(editor, {
      getAuthor: (userId) => users[userId],
      originals: docxSource?.importedComments,
      projection: 'review',
    });
    const source = docxSource?.source;
    const result = await exportDocx(editor, {
      comments,
      lossPolicy: 'allow',
      projection: 'review',
      ...(source ? { source } : { styles: DOCX_EXPORT_STYLES }),
    });

    if (!result.ok) {
      toast.error('The redline could not be exported to Word.');
      return;
    }
    const link = document.createElement('a');
    link.href = URL.createObjectURL(result.blob);
    link.download = 'msa-redline.docx';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 0);
  };

  return (
    <ToolbarButton
      onClick={() =>
        exportRedline().catch(() =>
          toast.error('The redline could not be exported to Word.')
        )
      }
      tooltip="Download with tracked changes and comments"
    >
      <DownloadIcon />
      <span className="hidden sm:inline">Export .docx</span>
    </ToolbarButton>
  );
}

function DocxReviewWorkspace() {
  const [editor, setEditor] = React.useState(createMsaEditor);
  const [notes, setNotes] = React.useState<readonly string[]>([]);
  const [dragging, setDragging] = React.useState(false);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const docxSource = useDocxSource();
  const directory = useUserDirectory();

  const openDocx = (file: File | undefined) =>
    importRedline(file).catch(() =>
      toast.error('This Word file could not be opened.')
    );

  const importRedline = async (file: File | undefined) => {
    if (!file?.name.toLowerCase().endsWith('.docx')) {
      if (file) toast.error('Drop a Word .docx file.');
      return;
    }
    const { fromDocxComments, importDocx } =
      await import('platejs/docx/import');
    const result = await importDocx(file, {
      lossPolicy: 'allow',
      plugins: DocxReviewKit,
      retainSource: true,
    });

    if (!result.ok) {
      toast.error(
        result.diagnostics.find(({ severity }) => severity === 'error')
          ?.message ?? `${file.name} could not be opened.`
      );
      return;
    }
    const next = createEditor({
      plugins: DocxReviewKit,
      initialValue: result.document,
      userId: 'elena',
    });
    const adopted = fromDocxComments(next, result.comments);
    const users: Record<string, UserProfile> = { ...adopted.users };

    next.plugin(CommentsPlugin).api.applyRemote({ upserts: adopted.upserts });
    for (const { authorId } of next.plugin(AuthoredPlugin).read.changes()
      .items) {
      if (authorId && !Object.hasOwn(users, authorId)) {
        users[authorId] = { id: authorId, name: authorId };
      }
    }
    directory.mergeUsers(users);
    docxSource?.replaceSource(result.source, adopted.originals);
    setEditor(next);
    setNotes(result.diagnostics.map(({ message }) => message));
  };

  return (
    <EditorRoot editor={editor} authored={{ intent: 'propose' }}>
      <EditorFrame
        className="h-[680px] overflow-hidden rounded-lg border bg-background"
        onDragLeave={(event) => {
          if (
            !event.currentTarget.contains(event.relatedTarget as Node | null)
          ) {
            setDragging(false);
          }
        }}
        onDragOverCapture={(event) => {
          if (!event.dataTransfer.types.includes('Files')) return;
          event.preventDefault();
          setDragging(true);
        }}
        onDropCapture={(event) => {
          if (!event.dataTransfer.types.includes('Files')) return;
          event.preventDefault();
          event.stopPropagation();
          setDragging(false);
          void openDocx(event.dataTransfer.files[0]);
        }}
      >
        <Toolbar className="shrink-0 gap-1 border-b px-3 py-1.5">
          <ProjectionToggle />
          <ToolbarGroup>
            <CommentToolbarButton />
            <AllCommentsButton />
          </ToolbarGroup>
          <div className="ml-auto flex items-center gap-1">
            {notes.length > 0 && (
              <Popover>
                <PopoverTrigger asChild>
                  <ToolbarButton
                    aria-label="Import notes"
                    tooltip="Import notes"
                  >
                    <TriangleAlertIcon className="text-amber-600 dark:text-amber-400" />
                    <span className="text-xs tabular-nums">{notes.length}</span>
                  </ToolbarButton>
                </PopoverTrigger>
                <PopoverContent align="end" className="w-80 text-sm">
                  <p className="mb-2 font-medium">
                    Word features Plate simplified
                  </p>
                  <ul className="flex max-h-60 list-disc flex-col gap-1 overflow-y-auto ps-4 text-muted-foreground">
                    {notes.map((note, index) => (
                      <li key={`${index}-${note}`}>{note}</li>
                    ))}
                  </ul>
                </PopoverContent>
              </Popover>
            )}
            <ToolbarButton
              onClick={() => inputRef.current?.click()}
              tooltip="Open a Word redline"
            >
              <FileUpIcon />
              <span className="hidden sm:inline">Open .docx</span>
            </ToolbarButton>
            <input
              ref={inputRef}
              accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
              className="hidden"
              onChange={(event) => {
                void openDocx(event.target.files?.[0]);
                event.target.value = '';
              }}
              type="file"
            />
            <ExportDocxButton />
          </div>
        </Toolbar>
        <EditorContainer className="min-h-0 flex-1">
          <Editor
            aria-label="Master Services Agreement redline"
            className="px-[clamp(24px,10%,96px)] pt-10 pb-24"
            variant="demo"
          />
        </EditorContainer>
        <SuggestionReviewBar className="shrink-0 border-t" />
        {dragging && (
          <div className="pointer-events-none absolute inset-2 z-50 flex items-center justify-center rounded-lg border-2 border-dashed border-primary/60 bg-background/85 backdrop-blur-xs">
            <p className="flex items-center gap-2 text-sm font-medium">
              <FileUpIcon className="size-4 text-primary" />
              Drop a .docx file to review tracked changes and comments
            </p>
          </div>
        )}
      </EditorFrame>
    </EditorRoot>
  );
}

export default function DocxReviewDemo() {
  return (
    <UserDirectoryProvider initialUsers={msaUsers}>
      <DocxSourceProvider>
        <DocxReviewWorkspace />
      </DocxSourceProvider>
    </UserDirectoryProvider>
  );
}
