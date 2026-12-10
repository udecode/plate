'use client';

import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import { ColumnKit } from '@/registry/components/editor/column';
import { DndKit } from '@/registry/components/editor/dnd';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { TableKit } from '@/registry/components/editor/table';
import {
  dndDocumentValue,
  dndOtherEditorValue,
} from '@/registry/examples/values/dnd-multi-editor-value';
import { dndTableValue } from '@/registry/examples/values/dnd-table-value';

type DndMultiEditorDemoTab = 'multi-editor' | 'table';

const TABS: ReadonlyArray<{ id: DndMultiEditorDemoTab; label: string }> = [
  { id: 'multi-editor', label: 'Multi-Editor' },
  { id: 'table', label: 'Table Rows & Columns' },
];

function Pane({
  children,
  label,
}: {
  children: React.ReactNode;
  label: string;
}) {
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h3 className="text-sm font-medium text-muted-foreground">{label}</h3>
      <div className="rounded-md border">{children}</div>
    </section>
  );
}

function MultiEditorTab() {
  const documentEditor = useCreateEditor({
    id: 'dnd-document',
    plugins: [...BasicNodesKit, ...DndKit],
    initialValue: dndDocumentValue,
  });
  const otherEditor = useCreateEditor({
    id: 'dnd-other-editor',
    plugins: [...BasicNodesKit, ...DndKit],
    initialValue: dndOtherEditorValue,
  });

  return (
    <div className="grid gap-4 p-4 md:grid-cols-3">
      <Pane label="Document">
        <EditorRoot editor={documentEditor}>
          <EditorContainer>
            <Editor className="px-12 py-4 text-base" variant="none" />
          </EditorContainer>
        </EditorRoot>
      </Pane>
      <Pane label="Same document, second view">
        <EditorRoot editor={documentEditor}>
          <EditorContainer>
            <Editor className="px-12 py-4 text-base" variant="none" />
          </EditorContainer>
        </EditorRoot>
      </Pane>
      <Pane label="Another editor">
        <EditorRoot editor={otherEditor}>
          <EditorContainer>
            <Editor className="px-12 py-4 text-base" variant="none" />
          </EditorContainer>
        </EditorRoot>
      </Pane>
    </div>
  );
}

function TableDndTab() {
  const editor = useCreateEditor({
    plugins: [...BasicNodesKit, ...TableKit, ...ColumnKit, ...DndKit],
    initialValue: dndTableValue,
  });

  return (
    <EditorRoot editor={editor}>
      <EditorFrame className="h-[650px]">
        <EditorContainer>
          <Editor variant="demo" />
        </EditorContainer>
      </EditorFrame>
    </EditorRoot>
  );
}

export default function DndMultiEditorDemo({
  defaultTab = 'multi-editor',
}: {
  defaultTab?: DndMultiEditorDemoTab;
}) {
  const [activeTab, setActiveTab] =
    React.useState<DndMultiEditorDemoTab>(defaultTab);

  return (
    <div className="flex w-full flex-col" data-slot="dnd-multi-editor-demo">
      <div
        aria-label="Drag and drop demo views"
        className="flex flex-wrap items-center gap-1 border-b bg-muted/30 px-2.5 py-1.5"
        role="tablist"
      >
        {TABS.map((tab) => (
          <Button
            key={tab.id}
            aria-selected={activeTab === tab.id}
            className="h-7 px-2.5 text-xs"
            role="tab"
            size="sm"
            type="button"
            variant={activeTab === tab.id ? 'secondary' : 'ghost'}
            onClick={() => setActiveTab(tab.id)}
          >
            {tab.label}
          </Button>
        ))}
      </div>
      {activeTab === 'multi-editor' && <MultiEditorTab />}
      {activeTab === 'table' && <TableDndTab />}
    </div>
  );
}
