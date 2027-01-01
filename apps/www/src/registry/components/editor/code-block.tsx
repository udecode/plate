'use client';

import { cn } from 'cn';
import {
  CodeHighlightPlugin,
  type Editor,
  elementOf,
  findAbove,
  getPluginStore,
  hasPlugin,
  type NodeKey,
} from 'platejs';
import * as React from 'react';

import {
  CodeBlockContainer,
  type CodeBlockElementProps,
  createCodeBlockPlugin,
} from '@/registry/components/editor/code-block-container';

import {
  CodeBlockHighlightKit,
  loadCodeBlockLowlight,
} from './code-block-highlight';

const isInsideTableCell = (editor: Editor, nodeKey: NodeKey): boolean => {
  const block = elementOf(editor, nodeKey);
  if (!block) return false;

  return Boolean(
    findAbove(
      editor,
      (node) =>
        node.type === 'tableCell' ||
        node.type === 'tableHeaderCell' ||
        node.type === 'td' ||
        node.type === 'th',
      { assoc: 1, pos: block.at, root: block.root }
    )
  );
};

export function CodeBlockElement({
  addon,
  defaultLineWrap = false,
  showLanguageLabel = true,
  ...props
}: CodeBlockElementProps) {
  const [lineWrap, setLineWrap] = React.useState(
    () => defaultLineWrap || isInsideTableCell(props.editor, props.nodeKey)
  );

  React.useEffect(() => {
    if (!hasPlugin(props.editor, CodeHighlightPlugin)) return undefined;

    const ensureLanguage = () =>
      loadCodeBlockLowlight(props.editor, props.element.language);
    ensureLanguage();
    return getPluginStore(props.editor, CodeHighlightPlugin).subscribe(
      ensureLanguage
    );
  }, [props.editor, props.element.language]);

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
          'p-4 font-mono text-sm leading-[normal] [--node-selection-tint:transparent] [contain:style] [font-feature-settings:"liga"_0,"calt"_0] [font-variant-ligatures:none] [tab-size:2] print:break-inside-avoid',
          lineWrap ? 'whitespace-pre-wrap wrap-break-word' : 'overflow-x-auto'
        )}
        spellCheck={false}
      >
        <code className='[font-feature-settings:"liga"_0,"calt"_0] [font-variant-ligatures:none]'>
          {props.children}
        </code>
      </pre>
    </CodeBlockContainer>
  );
}

export const CodeBlockKit = [
  createCodeBlockPlugin(CodeBlockElement),
  ...CodeBlockHighlightKit,
];
