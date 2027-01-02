'use client';

import { cn } from 'cn';
import { SettingsIcon } from 'lucide-react';
import {
  definePlugin,
  type DocumentJSON,
  hasEdits,
  type Plugin,
} from 'platejs';
import { authoredEditor, AuthoredPlugin } from 'platejs/authored';
import {
  CommentsPlugin as CoreCommentsPlugin,
  type SavedComments,
  commentsSubscribeAttachments,
  commentsSubscribeSnapshot,
  commentsSubscribeThreads,
} from 'platejs/comments';
import { CommentsPlugin } from 'platejs/comments/react';
import {
  EditorRoot,
  slotView,
  useCreateEditor,
  type useEditor,
} from 'platejs/react';
import * as React from 'react';

import { createLazyAIKit } from '@/registry/components/editor/ai-lazy-kit';
import { CopilotKit } from '@/registry/components/editor/copilot';
import { createEditorKit } from '@/registry/components/editor/create-editor-kit';
import {
  DiscussionKit,
  DiscussionSlots,
} from '@/registry/components/editor/discussion';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { FixedToolbar } from '@/registry/components/editor/fixed-toolbar';
import {
  FixedToolbarButtons,
  FixedToolbarPlugin,
} from '@/registry/components/editor/fixed-toolbar-buttons';
import {
  FloatingDiscussionKit,
  FloatingDiscussionSlots,
} from '@/registry/components/editor/floating-discussion';
import { readFloatingDiscussionItems } from '@/registry/components/editor/floating-discussion-layout';
import { lazyComponent } from '@/registry/components/editor/lazy-component';
import { LockKit } from '@/registry/components/editor/lock';
import { createLazyMediaKit } from '@/registry/components/editor/media-lazy-kit';
import { ToolbarButton } from '@/registry/components/editor/toolbar';
import { TooltipProvider } from '@/registry/components/editor/tooltip';
import {
  aiUser,
  UserDirectoryProvider,
  type UserProfile,
} from '@/registry/components/editor/user-directory';

import {
  richTextEditorComments,
  richTextEditorValue,
} from './rich-text-editor-value';

const EditorKit = createEditorKit(createLazyAIKit(), createLazyMediaKit());

const DEFAULT_USERS: Readonly<Record<string, UserProfile>> = {
  [aiUser.id]: aiUser,
  user: {
    id: 'user',
    name: 'You',
  },
};

// Without LockKit the closed schema has no `locked` property, so the sample
// document drops it.
const UNLOCKED_VALUE: DocumentJSON = {
  ...richTextEditorValue,
  children: richTextEditorValue.children.map(
    ({ locked: _locked, ...block }) => block
  ),
};

type RuntimeEditor = ReturnType<typeof useEditor>;

const readHasMarginCards = (editor: RuntimeEditor) =>
  readFloatingDiscussionItems(editor, {
    authoredPlugin: AuthoredPlugin,
    commentsPlugin: CoreCommentsPlugin,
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
    const unsubscribeThreads = commentsSubscribeThreads(editor, schedule);
    const unsubscribeAttachments = commentsSubscribeAttachments(
      editor,
      schedule
    );
    const unsubscribeSnapshot = commentsSubscribeSnapshot(editor, schedule);
    const unsubscribeEditor = editor.subscribe((receipt) => {
      if (hasEdits(receipt)) schedule();
    });

    schedule();

    return () => {
      cancelAnimationFrame(frame);
      unsubscribeThreads();
      unsubscribeAttachments();
      unsubscribeSnapshot();
      unsubscribeEditor();
    };
  }, [editor, enabled]);

  return enabled && cards;
};

const MARGIN_CARD_TRANSITION =
  'group-data-[has-margin-cards=false]/docs-frame:transition-[padding] group-data-[has-margin-cards=false]/docs-frame:duration-300 group-data-[has-margin-cards=false]/docs-frame:ease-out group-data-[has-margin-cards=false]/docs-frame:motion-reduce:transition-none';

const AI_SETTINGS_OPEN_EVENT = 'editor-ai-settings-open';
type SettingsDialogProps = {
  defaultOpen?: boolean;
  onLoadError?: () => void;
  trigger?: React.ReactElement | null;
};

function ResetAiSettingsDialog({ onLoadError }: SettingsDialogProps) {
  React.useEffect(() => {
    onLoadError?.();
  }, [onLoadError]);

  return null;
}

const LazySettingsDialog = lazyComponent<SettingsDialogProps>(
  async () => {
    const mod = await import('@/registry/components/editor/settings-dialog');
    return { default: mod.SettingsDialog };
  },
  { failed: ResetAiSettingsDialog }
);

function LazyAiSettingsDialog() {
  const [mounted, setMounted] = React.useState(false);

  React.useEffect(() => {
    const onOpen = () => setMounted(true);
    window.addEventListener(AI_SETTINGS_OPEN_EVENT, onOpen);
    return () => window.removeEventListener(AI_SETTINGS_OPEN_EVENT, onOpen);
  }, []);

  return mounted ? (
    <LazySettingsDialog
      defaultOpen
      trigger={null}
      onLoadError={() => setMounted(false)}
    />
  ) : null;
}

function RichTextSettingsToolbar() {
  return (
    <FixedToolbar>
      <FixedToolbarButtons
        trailing={
          <ToolbarButton
            aria-label="AI Settings"
            onClick={() =>
              window.dispatchEvent(new Event(AI_SETTINGS_OPEN_EVENT))
            }
            tooltip="AI Settings"
          >
            <SettingsIcon />
          </ToolbarButton>
        }
      />
    </FixedToolbar>
  );
}

const RichTextSettingsToolbarPlugin = definePlugin({
  key: FixedToolbarPlugin.key,
  build() {
    return [slotView('beforeEditable', RichTextSettingsToolbar)];
  },
});

export function RichTextEditor({
  compact = false,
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
  /** Compact embedded card layout with narrower margin-card breakpoint. */
  compact?: boolean;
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
  initialValue?: DocumentJSON;
  plugins?: readonly Plugin[];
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
      ...(showSettings
        ? EditorKit.filter((plugin) => plugin !== FixedToolbarPlugin)
        : EditorKit),
      ...(showSettings ? [RichTextSettingsToolbarPlugin] : []),
      ...CopilotKit,
      ...(floatingDiscussion ? FloatingDiscussionKit : DiscussionKit),
      ...(enableBlockLock ? LockKit : []),
      CommentsPlugin.configure({ initialComments }),
      ...Object.entries(
        floatingDiscussion ? FloatingDiscussionSlots : DiscussionSlots
      ).map(([name, component]) =>
        slotView(
          name === 'wrapRoot'
            ? 'wrapRoot'
            : name === 'beforeEditable' || name === 'beforeContainer'
              ? 'beforeEditable'
              : 'afterEditable',
          component
        )
      ),
      ...(plugins ?? []),
    ],
    userId,
  });
  const hasMarginCards = useHasMarginCards(editor, floatingDiscussion);

  return (
    <TooltipProvider>
      <UserDirectoryProvider initialUsers={initialUsers}>
        <EditorRoot editor={authoredEditor(editor)}>
          <EditorFrame
            {...frameProps}
            className={cn(
              'group/docs-frame @container',
              floatingDiscussion &&
                // Accept, Reject and Resolve stay on screen instead of on hover.
                '[&_.editor-comment-actions]:pointer-events-auto [&_.editor-comment-actions]:opacity-100',
              frameClassName
            )}
            data-compact={compact ? '' : undefined}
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
                  floatingDiscussion && MARGIN_CARD_TRANSITION,
                  floatingDiscussion &&
                    (compact
                      ? 'group-data-[has-margin-cards=false]/docs-frame:@min-[560px]:pe-9 group-data-[has-margin-cards=true]/docs-frame:@min-[560px]:pe-[296px]'
                      : editorVariant === 'demo'
                        ? 'group-data-[has-margin-cards=true]/docs-frame:@min-[860px]:ps-[max(64px,calc(100%-700px-max(284px,calc(50%-350px))))] group-data-[has-margin-cards=true]/docs-frame:@min-[860px]:pe-[max(284px,calc(50%-350px))]'
                        : 'group-data-[has-margin-cards=false]/docs-frame:@min-[860px]:ps-[max(2.25rem,calc(50%-340px))] group-data-[has-margin-cards=false]/docs-frame:@min-[860px]:pe-[max(2.25rem,calc(50%-340px))] group-data-[has-margin-cards=true]/docs-frame:@min-[860px]:ps-[max(2.25rem,calc(50%-470px))] group-data-[has-margin-cards=true]/docs-frame:@min-[860px]:pe-[max(324px,calc(50%-170px))]'),
                  editorClassName
                )}
                variant={editorVariant}
              />
            </EditorContainer>
            {typeof presenceSlot === 'function'
              ? presenceSlot({ container })
              : presenceSlot}
          </EditorFrame>
          {showSettings ? <LazyAiSettingsDialog /> : null}
        </EditorRoot>
      </UserDirectoryProvider>
    </TooltipProvider>
  );
}
