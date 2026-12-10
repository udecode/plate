'use client';

import { cn } from 'cn';
import {
  AtSignIcon,
  BoldIcon,
  Code2Icon,
  CornerDownLeftIcon,
  FileTextIcon,
  ItalicIcon,
  PaperclipIcon,
  StrikethroughIcon,
  XIcon,
} from 'lucide-react';
import {
  BoldRules,
  CodeRules,
  ItalicRules,
  NodeApi,
  StrikethroughRules,
  type Value,
} from 'platejs';
import { isComposingKeyEvent } from 'platejs/dom';
import { MentionPlugin } from 'platejs/mention/react';
import {
  BoldPlugin,
  CodePlugin,
  type EditableSiblingProps,
  EditorRoot,
  ItalicPlugin,
  ParagraphPlugin,
  StrikethroughPlugin,
  useCreateEditor,
  useEditor,
  useEditorSelector,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { CodeLeaf } from '@/registry/components/editor/code';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { EmojiKit } from '@/registry/components/editor/emoji';
import { EmojiToolbarButton } from '@/registry/components/editor/emoji-toolbar-button';
import { LinkKit } from '@/registry/components/editor/link';
import { LinkToolbarButton } from '@/registry/components/editor/link-toolbar-button';
import { MarkToolbarButton } from '@/registry/components/editor/mark-toolbar-button';
import {
  MentionCombobox,
  type MentionContextSource,
  MentionElement,
} from '@/registry/components/editor/mention';
import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';
import { ParagraphElement } from '@/registry/components/editor/paragraph';
import { Toolbar, ToolbarButton } from '@/registry/components/editor/toolbar';
import { TooltipProvider } from '@/registry/components/editor/tooltip';

export type CommentSubmitPayload = Readonly<{
  attachments: File[];
  nodes: Value;
  text: string;
}>;

const DEFAULT_MENTION_SOURCES: readonly MentionContextSource[] = [
  {
    id: 'people',
    items: [
      { description: 'Frontend lead', label: 'Maya Lin', ref: 'maya' },
      { description: 'API & infra', label: 'Devon Brooks', ref: 'devon' },
      { description: 'Design systems', label: 'Priya Patel', ref: 'priya' },
      { description: 'Product', label: 'Sam Rivera', ref: 'sam' },
    ],
    label: 'People',
  },
];

const EMPTY_COMMENT_VALUE: Value = [
  { children: [{ text: '' }], type: 'paragraph' },
];

const MentionSourcesContext = React.createContext<
  readonly MentionContextSource[]
>(DEFAULT_MENTION_SOURCES);

function CommentMentionCombobox(props: EditableSiblingProps) {
  const sources = React.useContext(MentionSourcesContext);

  return <MentionCombobox {...props} sources={sources} />;
}

const CommentEditorKit = [
  ParagraphPlugin.configure({ component: ParagraphElement }),
  BoldPlugin.configure({
    inputRules: [
      BoldRules.markdown({ variant: '*' }),
      BoldRules.markdown({ variant: '_' }),
    ],
  }),
  ItalicPlugin.configure({
    inputRules: [
      ItalicRules.markdown({ variant: '*' }),
      ItalicRules.markdown({ variant: '_' }),
    ],
  }),
  StrikethroughPlugin.configure({
    inputRules: [StrikethroughRules.markdown()],
    shortcuts: { toggle: { keys: 'mod+shift+x' } },
  }),
  CodePlugin.configure({
    component: CodeLeaf,
    inputRules: [CodeRules.markdown()],
    shortcuts: { toggle: { keys: 'mod+e' } },
  }),
  ...LinkKit,
  MentionPlugin.configure({
    component: MentionElement,
    slots: { afterEditable: CommentMentionCombobox },
  }),
  ...EmojiKit,
] as const;

function MentionTriggerButton() {
  const editor = useEditor();

  return (
    <ToolbarButton
      size="sm"
      tooltip="Mention (@)"
      onClick={() => {
        editor.api.dom.focus();
        editor.update((tx) => {
          tx.text.insert('@');
        });
      }}
    >
      <AtSignIcon />
    </ToolbarButton>
  );
}

function CommentSubmitButton({
  hasAttachments,
  onSubmit,
  submitLabel,
}: {
  hasAttachments: boolean;
  onSubmit: () => void;
  submitLabel: string;
}) {
  const hasText = useEditorSelector(
    (current) =>
      current.read
        .children()
        .some((node) => NodeApi.string(node).trim().length > 0),
    { dependsOn: 'document' }
  );

  return (
    <Button
      className="h-7 shrink-0 gap-1.5 px-2.5 text-xs"
      disabled={!hasText && !hasAttachments}
      size="sm"
      type="button"
      onClick={onSubmit}
    >
      {submitLabel}
      <kbd className="hidden items-center gap-0.5 rounded-xs bg-primary-foreground/15 px-1 py-0.5 font-sans text-[10px] leading-none sm:inline-flex">
        ⌘
        <CornerDownLeftIcon className="size-2.5" />
      </kbd>
    </Button>
  );
}

export function CommentEditor({
  className,
  mentionSources = DEFAULT_MENTION_SOURCES,
  onSubmit,
  placeholder = 'Leave a comment... (@ to mention, : for emoji)',
  submitLabel = 'Comment',
}: {
  className?: string;
  mentionSources?: readonly MentionContextSource[];
  onSubmit?: (payload: CommentSubmitPayload) => void;
  placeholder?: string;
  submitLabel?: string;
}) {
  const [attachments, setAttachments] = React.useState<File[]>([]);
  const fileInputRef = React.useRef<HTMLInputElement>(null);

  const editor = useCreateEditor({
    initialValue: EMPTY_COMMENT_VALUE,
    plugins: CommentEditorKit,
  });

  const addFiles = (added: File[]) => {
    if (added.length === 0) return;
    setAttachments((current) => [...current, ...added]);
  };

  const handleSubmit = () => {
    const nodes = editor.read.children();
    const text = nodes
      .map((node) => NodeApi.string(node))
      .join('\n')
      .trim();

    if (!text && attachments.length === 0) return;

    onSubmit?.({ attachments, nodes: [...nodes], text });
    setAttachments([]);
    editor.update({ history: 'skip' }, (tx) => {
      tx.value.replace({ children: EMPTY_COMMENT_VALUE });
      const start = tx.points.start([]);
      if (start) tx.selection.set(start);
    });
    editor.api.dom.focus();
  };

  return (
    <TooltipProvider>
      <MentionSourcesContext value={mentionSources}>
        <div
          className={cn(
            'flex w-full flex-col overflow-hidden rounded-xl border bg-background shadow-xs transition-colors focus-within:border-ring/60 focus-within:ring-2 focus-within:ring-ring/20',
            className
          )}
          data-slot="comment-editor"
          onDragOver={(event) => {
            if (event.dataTransfer.types.includes('Files')) {
              event.preventDefault();
            }
          }}
          onDrop={(event) => {
            const dropped = Array.from(event.dataTransfer.files);
            if (dropped.length === 0) return;
            event.preventDefault();
            addFiles(dropped);
          }}
        >
          <input
            ref={fileInputRef}
            className="sr-only"
            multiple
            tabIndex={-1}
            type="file"
            onChange={(event) => {
              addFiles(Array.from(event.target.files ?? []));
              event.target.value = '';
            }}
          />
          <EditorRoot editor={editor}>
            <EditorFrame>
              <EditorContainer className="h-auto" variant="comment">
                <Editor
                  aria-label="Comment"
                  className="min-h-20 px-3.5 py-2.5 text-sm"
                  placeholder={placeholder}
                  variant="comment"
                  onKeyDown={(event) => {
                    if (isComposingKeyEvent(event.nativeEvent)) return;
                    if (
                      (event.metaKey || event.ctrlKey) &&
                      event.key === 'Enter'
                    ) {
                      event.preventDefault();
                      handleSubmit();
                    }
                  }}
                  onPaste={(event) => {
                    const pastedFiles = Array.from(event.clipboardData.files);
                    if (pastedFiles.length > 0) {
                      event.preventDefault();
                      addFiles(pastedFiles);
                    }
                  }}
                />
              </EditorContainer>
            </EditorFrame>

            {attachments.length > 0 ? (
              <div className="flex flex-wrap gap-1.5 px-3 pb-2">
                {attachments.map((file, index) => (
                  <span
                    // oxlint-disable-next-line react-doctor/no-array-index-as-key -- Attached files may share a filename.
                    key={`${index}-${file.name}`}
                    className="inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-md border bg-muted/40 py-0.5 ps-2 pe-1 text-xs text-foreground"
                    data-filename={file.name}
                    data-slot="comment-attachment"
                  >
                    <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" />
                    <MiddleTruncate>{file.name}</MiddleTruncate>
                    <button
                      aria-label={`Remove ${file.name}`}
                      className="inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-xs text-muted-foreground hover:bg-muted hover:text-foreground"
                      type="button"
                      onClick={() =>
                        setAttachments((current) =>
                          current.filter((candidate) => candidate !== file)
                        )
                      }
                    >
                      <XIcon className="size-3" />
                    </button>
                  </span>
                ))}
              </div>
            ) : null}

            <div className="flex items-center justify-between gap-2 border-t bg-muted/25 px-2 py-1.5">
              <Toolbar className="no-scrollbar flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto">
                <MarkToolbarButton
                  plugin={BoldPlugin}
                  size="sm"
                  tooltip="Bold (⌘+B)"
                >
                  <BoldIcon />
                </MarkToolbarButton>
                <MarkToolbarButton
                  plugin={ItalicPlugin}
                  size="sm"
                  tooltip="Italic (⌘+I)"
                >
                  <ItalicIcon />
                </MarkToolbarButton>
                <MarkToolbarButton
                  plugin={StrikethroughPlugin}
                  size="sm"
                  tooltip="Strikethrough"
                >
                  <StrikethroughIcon />
                </MarkToolbarButton>
                <MarkToolbarButton
                  plugin={CodePlugin}
                  size="sm"
                  tooltip="Inline code (⌘+E)"
                >
                  <Code2Icon />
                </MarkToolbarButton>
                <LinkToolbarButton size="sm" />
                <MentionTriggerButton />
                <EmojiToolbarButton size="sm" />
                <ToolbarButton
                  size="sm"
                  tooltip="Attach files"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <PaperclipIcon />
                </ToolbarButton>
              </Toolbar>

              <CommentSubmitButton
                hasAttachments={attachments.length > 0}
                submitLabel={submitLabel}
                onSubmit={handleSubmit}
              />
            </div>
          </EditorRoot>
        </div>
      </MentionSourcesContext>
    </TooltipProvider>
  );
}
