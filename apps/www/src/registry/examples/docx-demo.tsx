'use client';

import type { Editor as PlateEditor } from 'platejs';
import {
  authoredEditor,
  authoredSetView,
  authoredView,
} from 'platejs/authored';
import { EditorRoot, useEditor, useEditorSelector } from 'platejs/react';
import * as React from 'react';

import { DocxSourceProvider } from '@/registry/components/editor/docx-source';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { ExportToolbarButton } from '@/registry/components/editor/export-toolbar-button';
import { FixedToolbar } from '@/registry/components/editor/fixed-toolbar';
import { FixedToolbarButtons } from '@/registry/components/editor/fixed-toolbar-buttons';
import {
  ImportDropzone,
  ImportToolbarButton,
} from '@/registry/components/editor/import-toolbar-button';
import { SuggestionReviewBar } from '@/registry/components/editor/suggestion-review-bar';
import {
  ToolbarButton,
  ToolbarGroup,
} from '@/registry/components/editor/toolbar';
import { createBrowserUploadKit } from '@/registry/components/editor/upload/browser';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';

import {
  createDocxDemoEditor,
  DocxImportKit,
  docxDemoUsers,
} from './values/deserialize-docx-value';

const PROJECTIONS = [
  { key: 'review', label: 'Review', view: { intent: 'edit', mode: 'all' } },
  { key: 'proposed', label: 'Final', view: { mode: 'accepted' } },
  { key: 'accepted', label: 'Original', view: { mode: 'original' } },
] as const;

function ProjectionToggle() {
  const editor = useEditor();
  const active = useEditorSelector((current) => {
    const view = authoredView(current);
    if (view.mode === 'accepted') return 'proposed';
    if (view.mode === 'original') return 'accepted';
    return 'review';
  }, {});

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
          onClick={() => authoredSetView(editor, view)}
          pressed={active === key}
        >
          {label}
        </ToolbarButton>
      ))}
    </div>
  );
}

function DocxEditor() {
  const [browserUploads] = React.useState(createBrowserUploadKit);
  const plugins = React.useMemo(
    () => [...DocxImportKit, ...browserUploads.plugins],
    [browserUploads]
  );
  const [editor, setEditor] = React.useState<PlateEditor>(() =>
    createDocxDemoEditor(browserUploads.plugins)
  );

  React.useEffect(() => browserUploads.dispose, [browserUploads]);

  return (
    <EditorRoot editor={authoredEditor(editor)}>
      <ImportDropzone
        className="h-[680px]"
        onImport={setEditor}
        plugins={plugins}
      >
        <EditorFrame className="h-full overflow-hidden">
          <FixedToolbar>
            <FixedToolbarButtons>
              <ToolbarGroup>
                <ExportToolbarButton />
                <ImportToolbarButton />
                <ProjectionToggle />
              </ToolbarGroup>
            </FixedToolbarButtons>
          </FixedToolbar>
          <EditorContainer className="min-h-0 flex-1">
            <Editor />
          </EditorContainer>
          <SuggestionReviewBar
            className="shrink-0 border-t"
            showViewToggle={false}
          />
        </EditorFrame>
      </ImportDropzone>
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
