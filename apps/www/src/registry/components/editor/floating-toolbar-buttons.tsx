'use client';

import {
  BoldIcon,
  Code2Icon,
  ItalicIcon,
  StrikethroughIcon,
  UnderlineIcon,
  WandSparklesIcon,
} from 'lucide-react';
import { CommentsPlugin } from 'platejs/comments/react';
import {
  BoldPlugin,
  CodePlugin,
  definePlugin,
  ItalicPlugin,
  StrikethroughPlugin,
  UnderlinePlugin,
  useEditorReadOnly,
  useEditorSelector,
} from 'platejs/react';
import * as React from 'react';

import { ToolbarGroup } from '@/registry/components/editor/toolbar';

import { AIToolbarButton } from './ai-toolbar-button';
import { CommentToolbarButton } from './comment-toolbar-button';
import { InlineEquationToolbarButton } from './equation-toolbar-button';
import { FloatingToolbar } from './floating-toolbar';
import { LinkToolbarButton } from './link-toolbar-button';
import { MarkToolbarButton } from './mark-toolbar-button';
import { MoreToolbarButton } from './more-toolbar-button';
import { SuggestionToolbarButton } from './suggestion-toolbar-button';
import { TurnIntoToolbarButton } from './turn-into-toolbar-button';

export function FloatingToolbarButtons() {
  const readOnly = useEditorReadOnly();

  return (
    <>
      {!readOnly && (
        <ToolbarGroup>
          <AIToolbarButton tooltip="AI commands">
            <WandSparklesIcon />
            Ask AI
          </AIToolbarButton>
        </ToolbarGroup>
      )}

      {!readOnly && (
        <ToolbarGroup>
          <TurnIntoToolbarButton />
          <StyleButtons />
          <InlineEquationToolbarButton />
          <LinkToolbarButton />
        </ToolbarGroup>
      )}

      <ToolbarGroup>
        <CommentToolbarButton />
        <SuggestionToolbarButton />

        {!readOnly && <MoreToolbarButton />}
      </ToolbarGroup>
    </>
  );
}

function StyleButtons() {
  return (
    <>
      <MarkToolbarButton plugin={BoldPlugin} tooltip="Bold">
        <BoldIcon />
      </MarkToolbarButton>

      <MarkToolbarButton plugin={ItalicPlugin} tooltip="Italic">
        <ItalicIcon />
      </MarkToolbarButton>

      <MarkToolbarButton plugin={UnderlinePlugin} tooltip="Underline">
        <UnderlineIcon />
      </MarkToolbarButton>

      <MarkToolbarButton plugin={StrikethroughPlugin} tooltip="Strikethrough">
        <StrikethroughIcon />
      </MarkToolbarButton>

      <MarkToolbarButton plugin={CodePlugin} tooltip="Code">
        <Code2Icon />
      </MarkToolbarButton>
    </>
  );
}

function FloatingToolbarSlot() {
  const showInReadOnly = useEditorSelector(
    (editor) => editor.plugin(CommentsPlugin).installed
  );

  return (
    <FloatingToolbar showInReadOnly={showInReadOnly}>
      <FloatingToolbarButtons />
    </FloatingToolbar>
  );
}

export const FloatingToolbarPlugin = definePlugin('floatingToolbar', {
  slots: {
    caret: () => <FloatingToolbarSlot />,
  },
});

export const FloatingToolbarKit = [FloatingToolbarPlugin] as const;
