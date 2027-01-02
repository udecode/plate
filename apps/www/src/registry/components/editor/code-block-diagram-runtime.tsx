'use client';

import { CodeBlockElement } from './code-block';
import { withDiagrams } from './code-block-diagram';
import { flowchartRenderer } from './code-block-diagram-flowchart';
import { graphvizRenderer } from './code-block-diagram-graphviz';
import { mermaidRenderer } from './code-block-diagram-mermaid';

export const DiagramCodeBlockElement = withDiagrams(CodeBlockElement, {
  renderers: [mermaidRenderer, graphvizRenderer, flowchartRenderer],
});
