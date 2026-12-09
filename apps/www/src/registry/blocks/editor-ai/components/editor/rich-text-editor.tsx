'use client';

import type { EditorDocumentValue } from 'platejs';
import type { SavedComments } from 'platejs/comments';
import { CommentsPlugin } from 'platejs/comments/react';
import { EditorRoot, useCreateEditor } from 'platejs/react';

import { CopilotKit } from '@/registry/components/editor/copilot';
import { DiscussionKit } from '@/registry/components/editor/discussion';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { EditorKit } from '@/registry/components/editor/plugins';
import { SettingsDialog } from '@/registry/components/editor/settings-dialog';
import { TooltipProvider } from '@/registry/components/editor/tooltip';
import { aiUser } from '@/registry/components/editor/use-chat';
import {
  UserDirectoryProvider,
  type UserProfile,
} from '@/registry/components/editor/user-directory';

import {
  richTextEditorComments,
  richTextEditorValue,
} from './rich-text-editor-value';

const DEFAULT_USERS: Readonly<Record<string, UserProfile>> = {
  [aiUser.id]: aiUser,
  user: {
    id: 'user',
    name: 'You',
  },
};

export function RichTextEditor({
  initialComments = richTextEditorComments,
  initialUsers = DEFAULT_USERS,
  initialValue = richTextEditorValue,
  showSettings = true,
  userId = 'user',
}: {
  initialComments?: SavedComments;
  initialUsers?: Readonly<Record<string, UserProfile>>;
  initialValue?: EditorDocumentValue;
  showSettings?: boolean;
  userId?: string;
} = {}) {
  const editor = useCreateEditor({
    initialValue,
    plugins: [
      ...EditorKit,
      ...CopilotKit,
      ...DiscussionKit,
      CommentsPlugin.configure({
        initialState: {
          initialComments,
        },
      }),
    ],
    userId,
  });

  return (
    <TooltipProvider>
      <UserDirectoryProvider initialUsers={initialUsers}>
        <EditorRoot editor={editor} authored={{ intent: 'edit' }}>
          <EditorFrame>
            <EditorContainer>
              <Editor className="min-w-0" variant="demo" />
            </EditorContainer>
          </EditorFrame>
          {showSettings ? <SettingsDialog /> : null}
        </EditorRoot>
      </UserDirectoryProvider>
    </TooltipProvider>
  );
}
