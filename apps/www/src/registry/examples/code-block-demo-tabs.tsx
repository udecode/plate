'use client';

import { TextApi, TrailingBlockPlugin } from 'platejs';
import {
  CodeBlockPlugin,
  definePlugin,
  type EditorElementProps,
  EditorRoot,
  useCreateEditor,
} from 'platejs/react';
import * as React from 'react';

import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import {
  CodeBlockElement,
  CodeBlockKit,
} from '@/registry/components/editor/code-block';
import {
  CodeBlockCodeMirrorElement,
  resolveCodeMirrorLanguage,
} from '@/registry/components/editor/code-block-codemirror';
import { createCodeBlockPlugin } from '@/registry/components/editor/code-block-container';
import { withDiagrams } from '@/registry/components/editor/code-block-diagram';
import { flowchartRenderer } from '@/registry/components/editor/code-block-diagram-flowchart';
import { graphvizRenderer } from '@/registry/components/editor/code-block-diagram-graphviz';
import { mermaidRenderer } from '@/registry/components/editor/code-block-diagram-mermaid';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { ExitBreakKit } from '@/registry/components/editor/exit-break';
import { FixedToolbar } from '@/registry/components/editor/fixed-toolbar';
import { ModeToolbarButton } from '@/registry/components/editor/mode-toolbar-button';
import { EditorKit } from '@/registry/components/editor/plugins';

import { codeBlockDiagramValue } from './values/code-block-diagram-value';
import {
  codeBlockPreviewValue,
  hugeCodeBlockValue,
} from './values/huge-code-block-value';

const diagramCodeBlockPlugin = createCodeBlockPlugin(
  withDiagrams(CodeBlockElement, {
    renderers: [mermaidRenderer, graphvizRenderer, flowchartRenderer],
  })
);
const diagramPlugins = EditorKit.map((plugin) =>
  plugin.name === CodeBlockPlugin.name ? diagramCodeBlockPlugin : plugin
);

export function CodeBlockDiagramTab() {
  const editor = useCreateEditor({
    plugins: diagramPlugins,
    initialValue: codeBlockDiagramValue,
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

const codeMirrorPlugins = [
  ...BasicBlocksKit,
  ...BasicMarksKit,
  createCodeBlockPlugin(CodeBlockCodeMirrorElement, {
    normalizeLanguage: resolveCodeMirrorLanguage,
  }),
  ...ExitBreakKit,
  TrailingBlockPlugin,
];

export function CodeBlockCodeMirrorTab() {
  const editor = useCreateEditor({
    plugins: codeMirrorPlugins,
    initialValue: hugeCodeBlockValue,
  });

  return (
    <EditorRoot editor={editor}>
      <EditorFrame className="h-[650px]">
        <FixedToolbar className="justify-end">
          <ModeToolbarButton />
        </FixedToolbar>
        <EditorContainer>
          <Editor />
        </EditorContainer>
      </EditorFrame>
    </EditorRoot>
  );
}

export function CodeBlockHugeTab({ id }: { id?: string }) {
  const editor = useCreateEditor({
    plugins: EditorKit,
    initialValue:
      id === 'code-block-preview' ? codeBlockPreviewValue : hugeCodeBlockValue,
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

const NativeCode = React.createContext(false);

function CodeElement(props: EditorElementProps<typeof CodeBlockPlugin>) {
  return React.useContext(NativeCode) ? (
    <CodeBlockElement {...props} />
  ) : (
    <CodeBlockCodeMirrorElement {...props} />
  );
}

const RangeHighlights = definePlugin('codeRangeHighlights', {
  decorate: {
    read: ({ entry: [node, path] }) => {
      if (!TextApi.isText(node) || node.text.length < 12) return [];
      return [
        {
          key: 'note',
          range: { anchor: { path, offset: 0 }, focus: { path, offset: 12 } },
          attributes: {
            'data-code-note': '',
            style: { backgroundColor: '#facc1540' },
          },
        },
        {
          key: 'search',
          range: { anchor: { path, offset: 3 }, focus: { path, offset: 8 } },
          attributes: {
            'data-code-search': '',
            style: { textDecoration: 'underline' },
          },
        },
      ];
    },
  },
});

const viewsPlugins = [
  ...CodeBlockKit.map((plugin) =>
    plugin.name === CodeBlockPlugin.name
      ? createCodeBlockPlugin(CodeElement)
      : plugin
  ),
  RangeHighlights,
];

export function CodeBlockViewsTab() {
  const editor = useCreateEditor({
    plugins: viewsPlugins,
    initialValue: [
      {
        type: 'codeBlock',
        language: 'typescript',
        children: [{ text: 'const shared = 1;\nconst doubled = shared * 2;' }],
      },
    ],
  });

  return (
    <EditorRoot editor={editor}>
      <div className="grid gap-6 p-4 md:grid-cols-2">
        <section aria-label="CodeMirror view" className="space-y-2">
          <p>CodeMirror</p>
          <EditorContainer className="h-auto">
            <Editor id="code-codemirror-view" variant="none" />
          </EditorContainer>
        </section>
        <section aria-label="Native view" className="space-y-2">
          <p>Native Plate</p>
          <NativeCode.Provider value>
            <EditorContainer className="h-auto">
              <Editor id="code-native-view" variant="none" />
            </EditorContainer>
          </NativeCode.Provider>
        </section>
      </div>
    </EditorRoot>
  );
}
