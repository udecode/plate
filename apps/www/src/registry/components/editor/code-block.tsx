'use client';

import { cn } from 'cn';
import { CodeHighlightPlugin } from 'platejs/react';
import * as React from 'react';

import {
  CodeBlockContainer,
  type CodeBlockElementProps,
  createCodeBlockPlugin,
} from '@/registry/components/editor/code-block-container';
import { createCodeBlockLowlight } from '@/registry/components/editor/code-block-lowlight';

export function CodeBlockElement({
  addon,
  defaultLineWrap = false,
  showLanguageLabel = true,
  ...props
}: CodeBlockElementProps) {
  const [lineWrap, setLineWrap] = React.useState(defaultLineWrap);

  return (
    <CodeBlockContainer
      addon={addon}
      elementProps={props}
      lineWrap={lineWrap}
      onLineWrapChange={setLineWrap}
      showLanguageLabel={showLanguageLabel}
    >
      <pre
        className={cn(
          'px-4 pt-9 pb-4 font-mono text-sm leading-[normal] [tab-size:2] group-data-[code-block-header]/code-block:p-4 print:break-inside-avoid',
          lineWrap ? 'whitespace-pre-wrap wrap-break-word' : 'overflow-x-auto'
        )}
        spellCheck={false}
      >
        <code>{props.children}</code>
      </pre>
    </CodeBlockContainer>
  );
}

const lowlight = createCodeBlockLowlight();

export const CodeBlockKit = [
  createCodeBlockPlugin(CodeBlockElement),
  CodeHighlightPlugin.configure({
    initialState: { lowlight },
  }),
];
