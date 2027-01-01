'use client';

import {
  allBlocks,
  CodeBlockPlugin,
  decorationFacet,
  definePlugin,
  draw,
  innerText,
  point,
  provide,
  TrailingBlockPlugin,
} from 'platejs';
import {
  type EditorElementProps,
  EditorRoot,
  useCreateEditor,
} from 'platejs/react';
import { externalText } from 'platejs/react/external-text';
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
import { FixedToolbarPlugin } from '@/registry/components/editor/fixed-toolbar-buttons';
import { EditorKit } from '@/registry/components/editor/plugins';

import { codeBlockDiagramValue } from './values/code-block-diagram-value';

// The demo bar is the only fixed bar; selection formatting stays on the floating toolbar.
export const nativePlugins = EditorKit.filter(
  (plugin) => !('key' in plugin) || plugin.key !== FixedToolbarPlugin.key
);

const diagramCodeBlockPlugin = createCodeBlockPlugin(
  withDiagrams(CodeBlockElement, {
    renderers: [mermaidRenderer, graphvizRenderer, flowchartRenderer],
  })
);
export const diagramPlugins = nativePlugins.map((plugin) =>
  'key' in plugin && plugin.key === CodeBlockPlugin.key
    ? diagramCodeBlockPlugin
    : plugin
);

export function CodeBlockDiagramTab() {
  const editor = useCreateEditor({
    plugins: diagramPlugins,
    initialValue: codeBlockDiagramValue,
  });

  return (
    <EditorRoot editor={editor}>
      <EditorFrame className="h-[650px] in-data-[block-preview]:h-auto in-data-[block-preview]:min-h-0 in-data-[block-preview]:flex-1">
        <EditorContainer>
          <Editor />
        </EditorContainer>
      </EditorFrame>
    </EditorRoot>
  );
}

export const codeMirrorPlugins = [
  ...BasicBlocksKit,
  ...BasicMarksKit,
  createCodeBlockPlugin(CodeBlockCodeMirrorElement, {
    normalizeLanguage: resolveCodeMirrorLanguage,
  }),
  ...ExitBreakKit,
  TrailingBlockPlugin,
];

const NativeCode = React.createContext(false);

function CodeElement(props: EditorElementProps) {
  return React.useContext(NativeCode) ? (
    <CodeBlockElement {...props} />
  ) : (
    <CodeBlockCodeMirrorElement {...props} />
  );
}

const RangeHighlights = definePlugin({
  key: 'codeRangeHighlights',
  build() {
    return [
      provide(decorationFacet, {
        pluginKey: 'codeRangeHighlights',
        decorate: ({ editor }) => {
          const out = [];
          for (const block of allBlocks(editor)) {
            const text = innerText(editor.state, block);
            if (text.length < 12) continue;
            out.push(
              {
                kind: 'mark' as const,
                range: {
                  anchor: point(block.start, block.root),
                  focus: point(block.start + 12, block.root),
                },
                spec: draw({
                  tag: 'span',
                  attrs: { 'data-code-note': '' },
                  style: { backgroundColor: '#facc1540' },
                }),
              },
              {
                kind: 'mark' as const,
                range: {
                  anchor: point(block.start + 3, block.root),
                  focus: point(block.start + 8, block.root),
                },
                spec: draw({
                  tag: 'span',
                  attrs: { 'data-code-search': '' },
                  style: { textDecoration: 'underline' },
                }),
              }
            );
          }
          return out;
        },
      }),
    ];
  },
});

const viewsPlugins = [
  ...CodeBlockKit.map((plugin) =>
    'key' in plugin && plugin.key === CodeBlockPlugin.key
      ? createCodeBlockPlugin(CodeElement)
      : plugin
  ),
  RangeHighlights,
  externalText(),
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
          <p className="text-xs font-medium text-muted-foreground">
            CodeMirror
          </p>
          <EditorContainer className="h-auto">
            <Editor id="code-codemirror-view" variant="none" />
          </EditorContainer>
        </section>
        <section aria-label="Native view" className="space-y-2">
          <p className="text-xs font-medium text-muted-foreground">
            Native Plate
          </p>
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
