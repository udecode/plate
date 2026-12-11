'use client';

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
    const highlight = editor.plugin(CodeHighlightPlugin);
    if (highlight.installed && !highlight.store.get().lowlight) {
      highlight.store.set((prev) => ({ ...prev, lowlight: getLowlight() }));
    }
  }, [editor]);

  return <DiagramCodeBlock {...props} />;
}
