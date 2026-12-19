'use client';

import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { EditorKit } from '@/registry/components/editor/plugins';

import {
  CodeBlockCodeMirrorTab,
  CodeBlockDiagramTab,
  CodeBlockHugeTab,
  CodeBlockViewsTab,
} from './code-block-demo-tabs';
import { codeBlockValue } from './values/code-block-value';

type CodeBlockDemoTab = 'basic' | 'diagram' | 'codemirror' | 'huge' | 'views';

const TABS: ReadonlyArray<{ id: CodeBlockDemoTab; label: string }> = [
  { id: 'basic', label: 'Standard' },
  { id: 'diagram', label: 'Diagrams' },
  { id: 'codemirror', label: 'CodeMirror' },
  { id: 'huge', label: 'Large File' },
  { id: 'views', label: 'Custom Views' },
];

function CodeBlockBasicTab() {
  const editor = useCreateEditor({
    plugins: EditorKit,
    initialValue: codeBlockValue,
  });

  return (
    <EditorRoot editor={editor}>
      <EditorFrame className="h-[650px]">
        <EditorContainer>
          <Editor />
        </EditorContainer>
      </EditorFrame>
    </EditorRoot>
  );
}

export default function CodeBlockDemo({
  defaultTab = 'basic',
  id,
}: {
  defaultTab?: CodeBlockDemoTab;
  id?: string;
}) {
  const [activeTab, setActiveTab] =
    React.useState<CodeBlockDemoTab>(defaultTab);

  return (
    <div
      className="flex w-full flex-col"
      data-slot="code-block-demo"
      data-tab={activeTab}
      id={id === 'code-block-preview' ? id : undefined}
    >
      <div
        aria-label="Code block demo views"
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
      {activeTab === 'basic' && <CodeBlockBasicTab />}
      {activeTab === 'diagram' && <CodeBlockDiagramTab />}
      {activeTab === 'codemirror' && <CodeBlockCodeMirrorTab />}
      {activeTab === 'huge' && <CodeBlockHugeTab id={id} />}
      {activeTab === 'views' && <CodeBlockViewsTab />}
    </div>
  );
}
