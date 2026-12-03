'use client';

import { FileUpIcon, TriangleAlertIcon } from 'lucide-react';
import type { Editor as PlateEditor } from 'platejs';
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
  DocxSourceProvider,
  useDocxSource,
} from '@/registry/components/editor/docx-source';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { ExportToolbarButton } from '@/registry/components/editor/export-toolbar-button';
import { FixedToolbar } from '@/registry/components/editor/fixed-toolbar';
import { FixedToolbarButtons } from '@/registry/components/editor/fixed-toolbar-buttons';
import { ImportToolbarButton } from '@/registry/components/editor/import-toolbar-button';
import { SuggestionReviewBar } from '@/registry/components/editor/suggestion-review-bar';
import {
  ToolbarButton,
  ToolbarGroup,
} from '@/registry/components/editor/toolbar';
import {
  UserDirectoryProvider,
  type UserProfile,
  useUserDirectory,
} from '@/registry/components/editor/user-directory';
import {
  createDocxDemoEditor,
  DocxImportKit,
  docxDemoUsers,
} from '@/registry/examples/values/deserialize-docx-value';

const PROJECTIONS = [
  { key: 'review', label: 'Review', view: { intent: 'edit' } },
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
          className="h-7 px-2 text-xs data-[state=on]:bg-background data-[state=on]:shadow-xs"
          onClick={() => editor.plugin(AuthoredPlugin).api.setView(view)}
          pressed={active === key}
        >
          {label}
        </ToolbarButton>
      ))}
    </div>
  );
}

function DocxEditor() {
  const [editor, setEditor] = React.useState<PlateEditor>(() =>
    createDocxDemoEditor()
  );
  const [notes, setNotes] = React.useState<readonly string[]>([]);
  const [dragging, setDragging] = React.useState(false);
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
    const existingUsers = directory.getUsers();
    const result = await importDocx(file, {
      getAuthor: (userId) => existingUsers[userId],
      lossPolicy: 'allow',
      plugins: DocxImportKit,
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
      plugins: DocxImportKit,
      initialValue: result.document,
      userId: 'elena',
    });
    const adopted = fromDocxComments(next, result.comments);
    const users: Record<string, UserProfile> = { ...adopted.users };

    next.plugin(CommentsPlugin).api.applyRemote({ upserts: adopted.upserts });
    for (const { authorId } of next.plugin(AuthoredPlugin).read.changes()
      .items) {
      if (
        authorId &&
        !Object.hasOwn(users, authorId) &&
        !Object.hasOwn(existingUsers, authorId)
      ) {
        users[authorId] = { id: authorId, name: authorId };
      }
    }
    directory.mergeUsers(users);
    docxSource?.replaceSource(result.source, adopted.originals);
    setEditor(next);
    setNotes(result.diagnostics.map(({ message }) => message));
  };

  return (
    <EditorRoot editor={editor}>
      <EditorFrame
        className="h-[680px] overflow-hidden"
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
        <FixedToolbar>
          <FixedToolbarButtons>
            <ToolbarGroup>
              <ExportToolbarButton />
              <ImportToolbarButton
                onImport={(next) => {
                  setEditor(next);
                  setNotes([]);
                }}
                plugins={DocxImportKit}
              />
              <ProjectionToggle />
              {notes.length > 0 && (
                <Popover>
                  <PopoverTrigger asChild>
                    <ToolbarButton
                      aria-label="Import notes"
                      tooltip="Import notes"
                    >
                      <TriangleAlertIcon className="text-amber-600 dark:text-amber-400" />
                      <span className="text-xs tabular-nums">
                        {notes.length}
                      </span>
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
            </ToolbarGroup>
          </FixedToolbarButtons>
        </FixedToolbar>
        <EditorContainer className="min-h-0 flex-1">
          <Editor />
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

export default function DocxDemo() {
  return (
    <UserDirectoryProvider initialUsers={docxDemoUsers}>
      <DocxSourceProvider>
        <DocxEditor />
      </DocxSourceProvider>
    </UserDirectoryProvider>
  );
}
