'use client';

import { EditorRoot, useCreateEditor } from 'platejs/react';
import { externalText } from 'platejs/react/external-text';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { ModeToolbarButton } from '@/registry/components/editor/mode-toolbar-button';
import { Toolbar } from '@/registry/components/editor/toolbar';

import {
  CodeBlockDiagramTab,
  CodeBlockViewsTab,
  codeMirrorPlugins,
  diagramPlugins,
  nativePlugins,
} from './code-block-demo-tabs';
import { codeBlockValue } from './values/code-block-value';
import {
  codeBlockPreviewValue,
  hugeCodeBlockValue,
} from './values/huge-code-block-value';

type CodeBlockEditorView = 'basic' | 'codemirror' | 'huge';
type CodeBlockDemoTab = CodeBlockEditorView | 'diagram' | 'views';

const TABS = [
  { id: 'basic', label: 'Runbook' },
  { id: 'huge', label: 'Large File' },
] as const;

const ENGINES = [
  { id: 'huge', label: 'Native' },
  { id: 'codemirror', label: 'CodeMirror' },
] as const;

const PLUGINS = {
  basic: diagramPlugins,
  codemirror: codeMirrorPlugins,
  huge: nativePlugins,
};

type CodeBlockViewControl = 'engine' | 'tab';

type CodeBlockEditorTabProps = {
  view: CodeBlockEditorView;
  onViewChange: (
    view: CodeBlockEditorView,
    pressed: CodeBlockViewControl
  ) => void;
  /** The control that opened this view. Its bar mounts with the new editor, so it takes focus back. */
  pressed?: CodeBlockViewControl;
};

function CodeBlockDemoBar({
  pressed,
  view,
  onViewChange,
}: CodeBlockEditorTabProps) {
  const activeTab = view === 'basic' ? 'basic' : 'huge';

  return (
    <div
      className="flex min-h-10 shrink-0 items-center justify-between gap-2 border-b bg-muted/30 px-2.5 py-1.5"
      data-slot="code-block-demo-bar"
    >
      <div
        aria-label="Code block demo views"
        className="flex items-center gap-1"
        role="tablist"
      >
        {TABS.map((tab) => (
          <Button
            key={tab.id}
            aria-selected={activeTab === tab.id}
            autoFocus={pressed === 'tab' && activeTab === tab.id}
            className="h-7 px-2.5 text-xs"
            role="tab"
            size="sm"
            type="button"
            variant={activeTab === tab.id ? 'secondary' : 'ghost'}
            onClick={() => {
              if (activeTab !== tab.id) onViewChange(tab.id, 'tab');
            }}
          >
            {tab.label}
          </Button>
        ))}
      </div>
      <div className="flex items-center gap-1">
        {activeTab === 'huge' && (
          <div
            aria-label="Code block engine"
            className="flex items-center gap-1"
            role="group"
          >
            {ENGINES.map((engine) => (
              <Button
                key={engine.id}
                aria-pressed={view === engine.id}
                autoFocus={pressed === 'engine' && view === engine.id}
                className="h-7 px-2.5 text-xs"
                size="sm"
                type="button"
                variant={view === engine.id ? 'secondary' : 'ghost'}
                onClick={() => {
                  if (view !== engine.id) onViewChange(engine.id, 'engine');
                }}
              >
                {engine.label}
              </Button>
            ))}
          </div>
        )}
        <Toolbar aria-label="Editing mode">
          <ModeToolbarButton />
        </Toolbar>
      </div>
    </div>
  );
}

function CodeBlockEditorTab({
  id,
  view,
  ...barProps
}: CodeBlockEditorTabProps & { id?: string }) {
  const largeFileValue =
    id === 'code-block-preview' ? codeBlockPreviewValue : hugeCodeBlockValue;
  const editor = useCreateEditor({
    plugins: PLUGINS[view],
    initialValue: view === 'basic' ? codeBlockValue : largeFileValue,
  });

  return (
    <EditorRoot editor={editor}>
      <CodeBlockDemoBar view={view} {...barProps} />
      <EditorFrame className="h-[650px] in-data-[block-preview]:h-auto in-data-[block-preview]:min-h-0 in-data-[block-preview]:flex-1">
        <EditorContainer>
          <Editor
            features={view === 'codemirror' ? [externalText()] : undefined}
          />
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
  const [{ pressed, tab }, setActive] = React.useState<{
    tab: CodeBlockDemoTab;
    pressed?: CodeBlockViewControl;
  }>({ tab: defaultTab });

  return (
    <div
      className="flex w-full flex-col in-data-[block-preview]:min-h-0"
      data-slot="code-block-demo"
      data-tab={tab}
      id={id === 'code-block-preview' ? id : undefined}
    >
      {tab === 'diagram' ? (
        <CodeBlockDiagramTab />
      ) : tab === 'views' ? (
        <CodeBlockViewsTab />
      ) : (
        <CodeBlockEditorTab
          key={tab}
          id={id}
          pressed={pressed}
          view={tab}
          onViewChange={(nextTab, control) =>
            setActive({ pressed: control, tab: nextTab })
          }
        />
      )}
    </div>
  );
}
