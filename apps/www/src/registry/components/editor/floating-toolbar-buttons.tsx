'use client';

import {
  BaselineIcon,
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
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
} from 'platejs/react';
import { useSyncApi, useSyncStatus } from 'platejs/sync/react';
import * as React from 'react';

import { ToolbarGroup } from '@/registry/components/editor/toolbar';

import { AIToolbarButton } from './ai-toolbar-button';
import { CommentToolbarButton } from './comment-toolbar-button';
import { useEditorActionGuard } from './editor';
import { InlineEquationToolbarButton } from './equation-toolbar-button';
import { FloatingToolbar } from './floating-toolbar';
import { TextColorToolbarButton } from './font-color-toolbar-button';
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
          <AIToolbarButton className="gap-1.5 px-2" tooltip="AI commands">
            <WandSparklesIcon className="text-editor-primary" />
            Ask AI
          </AIToolbarButton>
        </ToolbarGroup>
      )}

      {!readOnly && (
        <ToolbarGroup>
          <TurnIntoToolbarButton />
          <StyleButtons />
          <TextColorToolbarButton>
            <BaselineIcon />
          </TextColorToolbarButton>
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
  const editor = useEditor();
  const syncApi = useSyncApi(editor);
  const syncStatus = useSyncStatus(syncApi ? editor : null);
  const guard = useEditorActionGuard();
  const commentsInstalled = useEditorSelector(
    (current) => current.plugin(CommentsPlugin).installed,
    { dependsOn: 'configuration' }
  );
  const syncReadOnly =
    syncApi !== null &&
    (syncStatus.connection === 'stopped' || syncStatus.access === 'read');

  return (
    <FloatingToolbar
      showInReadOnly={commentsInstalled && (!syncReadOnly || guard !== null)}
    >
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
