'use client';

import { getPluginStore, hasPlugin } from 'platejs';
import {
  type CodeBlockPlugin,
  CodeHighlightPlugin,
  type EditorElementProps,
  useEditor,
} from 'platejs/react';
import { useEffect } from 'react';

import { CodeBlockElement } from './code-block';
import { withDiagrams } from './code-block-diagram';
import { flowchartRenderer } from './code-block-diagram-flowchart';
import { graphvizRenderer } from './code-block-diagram-graphviz';
import { mermaidRenderer } from './code-block-diagram-mermaid';
import { createCodeBlockLowlight } from './code-block-lowlight';

const DiagramCodeBlock = withDiagrams(CodeBlockElement, {
  renderers: [mermaidRenderer, graphvizRenderer, flowchartRenderer],
});

let cachedLowlight: ReturnType<typeof createCodeBlockLowlight> | null = null;

const getLowlight = () => {
  if (!cachedLowlight) {
    cachedLowlight = createCodeBlockLowlight();
  }

  return cachedLowlight;
};

export function DiagramCodeBlockElement(
  props: EditorElementProps<typeof CodeBlockPlugin>
) {
  const editor = useEditor();

  useEffect(() => {
    if (
      hasPlugin(editor, CodeHighlightPlugin) &&
      !getPluginStore<{ lowlight?: unknown }>(editor, CodeHighlightPlugin).get()
        .lowlight
    ) {
      getPluginStore<{ lowlight?: unknown }>(editor, CodeHighlightPlugin).set(
        (prev) => ({ ...prev, lowlight: getLowlight() })
      );
    }
  }, [editor]);

  return <DiagramCodeBlock {...props} />;
}
