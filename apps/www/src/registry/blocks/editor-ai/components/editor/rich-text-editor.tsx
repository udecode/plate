'use client';

import { cn } from 'cn';
import { SettingsIcon } from 'lucide-react';
import type { EditorDocumentValue, PluginReference } from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import { BaseCommentsPlugin, type SavedComments } from 'platejs/comments';
import { CommentsPlugin } from 'platejs/comments/react';
import { EditorRoot, useCreateEditor, type useEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { CopilotKit } from '@/registry/components/editor/copilot';
import {
  DiscussionKit,
  DiscussionSlots,
} from '@/registry/components/editor/discussion';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import {
  FloatingDiscussionKit,
  FloatingDiscussionSlots,
} from '@/registry/components/editor/floating-discussion';
import { readFloatingDiscussionItems } from '@/registry/components/editor/floating-discussion-layout';
import { LockKit } from '@/registry/components/editor/lock';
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

// Without LockKit the closed schema has no `locked` property, so the sample
// document drops it.
const UNLOCKED_VALUE: EditorDocumentValue = {
  ...richTextEditorValue,
  children: richTextEditorValue.children.map(
    ({ locked: _locked, ...block }) => block
  ),
};

type RuntimeEditor = ReturnType<typeof useEditor>;

const readHasMarginCards = (editor: RuntimeEditor) =>
  readFloatingDiscussionItems(editor, {
    authoredPlugin: AuthoredPlugin,
    commentsPlugin: BaseCommentsPlugin,
    includeSuggestions: true,
  }).length > 0;

/**
 * Whether any open comment, pending suggestion or draft comment needs the
 * margin column, read from the same stores the column reads.
 */
const useHasMarginCards = (editor: RuntimeEditor, enabled: boolean) => {
  const [cards, setCards] = React.useState(
    () => enabled && readHasMarginCards(editor)
  );

  React.useEffect(() => {
    if (!enabled) return undefined;

    let frame = 0;
    const schedule = () => {
      if (frame) return;

      frame = requestAnimationFrame(() => {
        frame = 0;
        setCards(readHasMarginCards(editor));
      });
    };
    const { api: comments } = editor.plugin(CommentsPlugin);
    const unsubscribes = [
      comments.subscribeThreads(schedule),
      comments.subscribeAttachments(schedule),
      comments.subscribeSnapshot(schedule),
      editor.subscribeCommit((commit) => {
        if (commit.changed.hasAny('document')) schedule();
      }),
      editor.plugin(AuthoredPlugin).api.subscribeChanges(schedule),
    ];

    schedule();

    return () => {
      cancelAnimationFrame(frame);
      for (const unsubscribe of unsubscribes) unsubscribe();
    };
  }, [editor, enabled]);

  return enabled && cards;
};

export function RichTextEditor({
  editorAriaLabel,
  editorClassName,
  editorVariant = 'demo',
  enableBlockLock = true,
  floatingDiscussion = true,
  frameClassName,
  frameProps,
  initialComments = richTextEditorComments,
  initialUsers = DEFAULT_USERS,
  initialValue,
  plugins,
  presenceSlot,
  showSettings = true,
  userId = 'user',
}: {
  editorAriaLabel?: string;
  editorClassName?: string;
  editorVariant?: React.ComponentProps<typeof Editor>['variant'];
  enableBlockLock?: boolean;
  /** Margin cards beside the text instead of a popover per block. */
  floatingDiscussion?: boolean;
  frameClassName?: string;
  frameProps?: Omit<
    React.ComponentProps<typeof EditorFrame>,
    'children' | 'className'
  > & { [key: `data-${string}`]: string | undefined };
  initialComments?: SavedComments;
  initialUsers?: Readonly<Record<string, UserProfile>>;
  initialValue?: EditorDocumentValue;
  plugins?: readonly PluginReference[];
  /** Rendered inside the frame, with the editor in context. */
  presenceSlot?:
    | React.ReactNode
    | ((context: { container: HTMLDivElement | null }) => React.ReactNode);
  showSettings?: boolean;
  userId?: string;
} = {}) {
  const [container, setContainer] = React.useState<HTMLDivElement | null>(null);
  const editor = useCreateEditor({
    initialValue:
      initialValue ?? (enableBlockLock ? richTextEditorValue : UNLOCKED_VALUE),
    plugins: [
      ...EditorKit,
      ...CopilotKit,
      ...(floatingDiscussion ? FloatingDiscussionKit : DiscussionKit),
      ...(enableBlockLock ? LockKit : []),
      CommentsPlugin.configure({
        initialState: { initialComments },
        slots: floatingDiscussion ? FloatingDiscussionSlots : DiscussionSlots,
      }),
      ...(plugins ?? []),
    ],
    userId,
  });
  const hasMarginCards = useHasMarginCards(editor, floatingDiscussion);

  return (
    <TooltipProvider>
      <UserDirectoryProvider initialUsers={initialUsers}>
        <EditorRoot editor={editor} authored={{ intent: 'edit' }}>
          <EditorFrame
            {...frameProps}
            className={cn(
              'group/docs-frame @container',
              floatingDiscussion && [
                // Accept, Reject and Resolve stay on screen instead of on hover.
                '[&_.editor-comment-actions]:pointer-events-auto [&_.editor-comment-actions]:opacity-100',
                // The `ai` author hashes to the rust slot, which reads as an
                // error beside a strikethrough; its edits take the indigo slot.
                '[&_[data-editor-authored-author=ai]]:[--editor-suggestion-5:var(--editor-suggestion-7)]',
              ],
              frameClassName
            )}
            data-has-margin-cards={hasMarginCards ? 'true' : 'false'}
          >
            <EditorContainer ref={setContainer}>
              <Editor
                aria-label={editorAriaLabel}
                className={cn(
                  'min-w-0',
                  // The margin column is reserved only while it has cards.
                  // Clearing the last one eases the text back to the center;
                  // a new card reserves the column at once so it never opens
                  // as a popover first.
                  floatingDiscussion &&
                    editorVariant === 'demo' &&
                    'group-data-[has-margin-cards=false]/docs-frame:transition-[padding] group-data-[has-margin-cards=false]/docs-frame:duration-300 group-data-[has-margin-cards=false]/docs-frame:ease-out group-data-[has-margin-cards=false]/docs-frame:motion-reduce:transition-none group-data-[has-margin-cards=true]/docs-frame:@min-[860px]:ps-[max(64px,calc(100%-700px-max(284px,calc(50%-350px))))] group-data-[has-margin-cards=true]/docs-frame:@min-[860px]:pe-[max(284px,calc(50%-350px))]',
                  editorClassName
                )}
                variant={editorVariant}
              />
            </EditorContainer>
            {typeof presenceSlot === 'function'
              ? presenceSlot({ container })
              : presenceSlot}
          </EditorFrame>
          {showSettings ? (
            <SettingsDialog
              trigger={
                floatingDiscussion && hasMarginCards ? (
                  <Button
                    aria-label="AI Settings"
                    className="group fixed bottom-4 z-40 size-10 overflow-hidden rounded-full shadow-md hover:shadow-lg max-lg:end-4 lg:start-4 print:hidden"
                    size="icon"
                    variant="default"
                  >
                    <SettingsIcon className="size-4" />
                  </Button>
                ) : undefined
              }
            />
          ) : null}
        </EditorRoot>
      </UserDirectoryProvider>
    </TooltipProvider>
  );
}
