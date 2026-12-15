'use client';

import type { Editor as PlateEditor, Value } from 'platejs';
import { createEditor, EditorRoot } from 'platejs/react';
import * as React from 'react';

import { DocxKit } from '@/registry/components/editor/docx';
import { DocxSourceProvider } from '@/registry/components/editor/docx-source';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { ExportToolbarButton } from '@/registry/components/editor/export-toolbar-button';
import { FixedToolbar } from '@/registry/components/editor/fixed-toolbar';
import {
  FixedToolbarButtons,
  FixedToolbarPlugin,
} from '@/registry/components/editor/fixed-toolbar-buttons';
import {
  ImportDropzone,
  ImportToolbarButton,
} from '@/registry/components/editor/import-toolbar-button';
import { EditorKit } from '@/registry/components/editor/plugins';
import { ToolbarGroup } from '@/registry/components/editor/toolbar';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';

const docxPluginNames = new Set<string>(DocxKit.map((plugin) => plugin.name));

const ExportKit = [
  ...EditorKit.filter(
    (plugin) =>
      plugin.name !== FixedToolbarPlugin.name &&
      !docxPluginNames.has(plugin.name)
  ),
  ...DocxKit,
] as const;

const cell = (text: string, header?: boolean) => ({
  children: [
    {
      children: [{ ...(header ? { bold: true } : {}), text }],
      type: 'paragraph',
    },
  ],
  ...(header ? { header: true } : {}),
  type: 'tableCell',
});

const row = (cells: readonly string[], header?: boolean) => ({
  children: cells.map((text) => cell(text, header)),
  type: 'tableRow',
});

const exportValue: Value = [
  {
    children: [{ text: 'Project Release Brief' }],
    level: 1,
    type: 'heading',
  },
  {
    children: [
      { text: 'Open the ' },
      { bold: true, text: 'Export' },
      {
        text: ' menu above. Every file is named after this heading, and Print / Save as PDF prints it on white paper in any theme.',
      },
    ],
    type: 'paragraph',
  },
  {
    children: [{ text: 'Highlights' }],
    level: 2,
    type: 'heading',
  },
  {
    children: [
      { text: 'Word export keeps ' },
      { italic: true, text: 'comments' },
      { text: ' and tracked changes.' },
    ],
    indent: 1,
    listType: 'bulleted',
    type: 'paragraph',
  },
  {
    children: [
      { text: 'Copy as Markdown puts ' },
      { code: true, text: 'GFM' },
      { text: ' on the clipboard for issues and chat.' },
    ],
    indent: 1,
    listType: 'bulleted',
    type: 'paragraph',
  },
  {
    children: [{ text: 'HTML export inlines the app styles.' }],
    indent: 1,
    listType: 'bulleted',
    type: 'paragraph',
  },
  {
    children: [
      row(['Format', 'Keeps', 'Best for'], true),
      row(['Word', 'Comments, suggestions', 'Review rounds']),
      row(['Markdown', 'Structure, marks', 'Docs and issues']),
      row(['PDF', 'Layout, fonts', 'Sharing a final copy']),
    ],
    type: 'table',
  },
  {
    children: [
      {
        children: [
          {
            text: 'Ship the brief when every reviewer has signed off on the accepted copy.',
          },
        ],
        type: 'paragraph',
      },
    ],
    type: 'blockquote',
  },
  {
    children: [
      {
        text: "const result = editor.plugin(MarkdownPlugin).api.serialize({\n  projection: 'accepted',\n});",
      },
    ],
    language: 'typescript',
    type: 'codeBlock',
  },
];

function ExportEditor() {
  const [editor, setEditor] = React.useState<PlateEditor>(() =>
    createEditor({
      plugins: ExportKit,
      initialValue: exportValue,
      userId: 'alice',
    })
  );

  return (
    <EditorRoot editor={editor}>
      <ImportDropzone
        className="h-[650px]"
        onImport={setEditor}
        plugins={ExportKit}
      >
        <EditorFrame className="h-full">
          <FixedToolbar>
            <FixedToolbarButtons>
              <ToolbarGroup>
                <ExportToolbarButton />
                <ImportToolbarButton />
              </ToolbarGroup>
            </FixedToolbarButtons>
          </FixedToolbar>
          <EditorContainer>
            <Editor />
          </EditorContainer>
        </EditorFrame>
      </ImportDropzone>
    </EditorRoot>
  );
}

export default function ExportDemo() {
  return (
    <UserDirectoryProvider>
      <DocxSourceProvider>
        <ExportEditor />
      </DocxSourceProvider>
    </UserDirectoryProvider>
  );
}
