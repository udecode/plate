'use client';

import { cn } from 'cn';
import {
  ArrowUpIcon,
  AtSignIcon,
  BoldIcon,
  CheckIcon,
  Code2Icon,
  CornerDownLeftIcon,
  FileTextIcon,
  ItalicIcon,
  MoreHorizontalIcon,
  PaperclipIcon,
  StrikethroughIcon,
  XIcon,
} from 'lucide-react';
import {
  BoldRules,
  childrenGet,
  codeIsActive,
  CodeRules,
  codeToggle,
  type Descendant,
  domLeafSpecFacet,
  focusEditor,
  isElementNode,
  ItalicRules,
  keymap,
  MentionPlugin,
  pointsStart,
  provide,
  selectionSet,
  slotFacet,
  strikethroughIsActive,
  StrikethroughRules,
  strikethroughToggle,
  type Value,
  valueReplace,
} from 'platejs';
import { isComposingKeyEvent } from 'platejs/dom';
import { HtmlPlugin } from 'platejs/html';
import {
  BoldPlugin,
  CodePlugin,
  type EditableSiblingProps,
  EditorRoot,
  ItalicPlugin,
  openComboboxTrigger,
  ParagraphPlugin,
  StrikethroughPlugin,
  useCreateEditor,
  useEditor,
  useEditorSelector,
  nodeView,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { CodeLeaf } from '@/registry/components/editor/code';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { EmojiCombobox, EmojiPlugin } from '@/registry/components/editor/emoji';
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
import { useFileAttachments } from '@/registry/hooks/use-file-attachments';

export type CommentSubmitPart =
  | Readonly<{ label: string; ref?: string; type: 'mention' }>
  | Readonly<{ text: string; type: 'text' }>;

export type CommentSubmitPayload = Readonly<{
  attachments: File[];
  nodes: Value;
  parts: readonly CommentSubmitPart[];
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

const appendCommentParts = (
  node: Descendant,
  out: CommentSubmitPart[]
): void => {
  if (!isElementNode(node)) {
    if (!node.text) return;

    const prev = out.at(-1);

    if (prev?.type === 'text') {
      out[out.length - 1] = { text: prev.text + node.text, type: 'text' };
    } else {
      out.push({ text: node.text, type: 'text' });
    }

    return;
  }

  if (node.type === MentionPlugin.key) {
    const label =
      typeof node.label === 'string' && node.label
        ? node.label
        : typeof node.ref === 'string'
          ? node.ref
          : '';
    const ref = typeof node.ref === 'string' && node.ref ? node.ref : undefined;

    if (label) {
      out.push(
        ref ? { label, ref, type: 'mention' } : { label, type: 'mention' }
      );
    }

    return;
  }

  for (const child of node.children) {
    appendCommentParts(child, out);
  }
};

const extractCommentParts = (
  nodes: readonly Descendant[]
): CommentSubmitPart[] => {
  const parts: CommentSubmitPart[] = [];

  for (let index = 0; index < nodes.length; index += 1) {
    if (index > 0) {
      const prev = parts.at(-1);

      if (prev?.type === 'text') {
        parts[parts.length - 1] = { text: `${prev.text}\n`, type: 'text' };
      } else {
        parts.push({ text: '\n', type: 'text' });
      }
    }

    appendCommentParts(nodes[index], parts);
  }

  while (parts[0]?.type === 'text') {
    const trimmed = parts[0].text.trimStart();

    if (trimmed) {
      parts[0] = { text: trimmed, type: 'text' };
      break;
    }

    parts.shift();
  }

  while (parts.at(-1)?.type === 'text') {
    const last = parts.at(-1);

    if (last?.type !== 'text') break;

    const trimmed = last.text.trimEnd();

    if (trimmed) {
      parts[parts.length - 1] = { text: trimmed, type: 'text' };
      break;
    }

    parts.pop();
  }

  return parts;
};

const serializeCommentParts = (parts: readonly CommentSubmitPart[]): string =>
  parts
    .map((part) => (part.type === 'mention' ? `@${part.label}` : part.text))
    .join('');

const NARROW_QUERY = '(max-width: 639px)';

const subscribeNarrow = (onChange: () => void) => {
  const query = window.matchMedia(NARROW_QUERY);
  query.addEventListener('change', onChange);

  return () => query.removeEventListener('change', onChange);
};

const TOOL = 'size-7 min-w-7 px-0';
const COMPACT_HIDDEN = '@max-[19rem]/comment-footer:hidden';

const MentionSourcesContext = React.createContext<
  readonly MentionContextSource[]
>(DEFAULT_MENTION_SOURCES);

function CommentMentionCombobox(props: EditableSiblingProps) {
  const sources = React.useContext(MentionSourcesContext);

  return <MentionCombobox {...props} placement="top-start" sources={sources} />;
}

function CommentEmojiCombobox(props: EditableSiblingProps) {
  return <EmojiCombobox {...props} placement="top-start" />;
}

const CommentEditorKit = [
  ParagraphPlugin,
  nodeView({
    spec: () => ParagraphElement.domSpec(),
    type: ParagraphPlugin.key,
  }),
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
  }),
  keymap(StrikethroughPlugin.key, { toggle: { keys: 'mod+shift+x' } }),
  CodePlugin.configure({ inputRules: [CodeRules.markdown()] }),
  provide(domLeafSpecFacet, (marks) =>
    marks[CodePlugin.key] ? CodeLeaf.domSpec() : {}
  ),
  keymap(CodePlugin.key, { toggle: { keys: 'mod+e' } }),
  ...LinkKit,
  MentionPlugin,
  nodeView({
    component: MentionElement,
    hydrate: 'eager',
    type: MentionPlugin.key,
  }),
  provide(slotFacet, {
    component: CommentMentionCombobox,
    name: 'afterEditable',
    pluginKey: MentionPlugin.key,
  }),
  EmojiPlugin,
  provide(slotFacet, {
    component: CommentEmojiCombobox,
    name: 'afterEditable',
    pluginKey: EmojiPlugin.key,
  }),
  HtmlPlugin,
] as const;

function MentionTriggerButton() {
  const editor = useEditor();

  return (
    <ToolbarButton
      className={cn(TOOL, COMPACT_HIDDEN)}
      size="sm"
      tooltip="Mention (@)"
      onClick={() => openComboboxTrigger(editor, '@')}
    >
      <AtSignIcon />
    </ToolbarButton>
  );
}

const OVERFLOW_MARKS = [
  {
    icon: <StrikethroughIcon />,
    isActive: strikethroughIsActive,
    label: 'Strikethrough',
    toggle: strikethroughToggle,
  },
  {
    icon: <Code2Icon />,
    isActive: codeIsActive,
    label: 'Inline code',
    toggle: codeToggle,
  },
] as const;

/** Holds the tools that `COMPACT_HIDDEN` drops from narrow footers. */
function CommentOverflowMenu({ onAttach }: { onAttach: () => void }) {
  const editor = useEditor();
  const pendingMentionRef = React.useRef(false);
  const activeLabels = useEditorSelector(
    (current) =>
      OVERFLOW_MARKS.filter(({ isActive }) => isActive(current))
        .map(({ label }) => label)
        .join('|'),
    { dependsOn: ['document', 'selection', 'marks'] }
  );

  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger>
        <ToolbarButton
          className={cn(TOOL, 'hidden @max-[19rem]/comment-footer:inline-flex')}
          size="sm"
          tooltip="More"
        >
          <MoreHorizontalIcon />
        </ToolbarButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        onFinalFocus={(event) => {
          event.preventDefault();
          if (pendingMentionRef.current) {
            pendingMentionRef.current = false;
            openComboboxTrigger(editor, '@');
            return;
          }
          focusEditor(editor);
        }}
      >
        {OVERFLOW_MARKS.map(({ icon, label, toggle }) => (
          <DropdownMenuItem key={label} onSelect={() => toggle(editor)}>
            {icon}
            {label}
            {activeLabels.split('|').includes(label) && (
              <CheckIcon className="ms-auto" />
            )}
          </DropdownMenuItem>
        ))}
        <DropdownMenuItem
          onSelect={() => {
            pendingMentionRef.current = true;
          }}
        >
          <AtSignIcon />
          Mention
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onAttach}>
          <PaperclipIcon />
          Attach files
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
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
    (current) => extractCommentParts(childrenGet(current)).length > 0,
    { dependsOn: 'document' }
  );

  return (
    <Button
      aria-label={submitLabel}
      className="size-7 shrink-0 gap-1.5 rounded-full p-0 text-xs sm:h-7 sm:w-auto sm:rounded-md sm:px-2.5"
      disabled={!hasText && !hasAttachments}
      size="sm"
      type="button"
      onClick={onSubmit}
    >
      <ArrowUpIcon className="size-4 sm:hidden" />
      <span className="max-sm:sr-only">{submitLabel}</span>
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
  mobilePlaceholder = 'Reply...',
  onSubmit,
  placeholder = 'Leave a comment... (@ to mention, : for emoji)',
  submitLabel = 'Comment',
}: {
  className?: string;
  mentionSources?: readonly MentionContextSource[];
  mobilePlaceholder?: string;
  onSubmit?: (payload: CommentSubmitPayload) => void;
  placeholder?: string;
  submitLabel?: string;
}) {
  const narrow = React.useSyncExternalStore(
    subscribeNarrow,
    () => window.matchMedia(NARROW_QUERY).matches,
    () => false
  );
  const {
    addFiles,
    clearFiles,
    dropProps,
    files: attachments,
    inputProps,
    openFilePicker,
    removeFile,
  } = useFileAttachments();

  const editor = useCreateEditor({
    initialValue: EMPTY_COMMENT_VALUE,
    plugins: CommentEditorKit,
  });

  const handleSubmit = () => {
    const nodes = childrenGet(editor);
    const parts = extractCommentParts(nodes);
    const text = serializeCommentParts(parts);

    if (!text && attachments.length === 0) return;

    onSubmit?.({ attachments, nodes: [...nodes], parts, text });
    clearFiles();
    editor.update({ history: 'skip' }, (tx) => {
      valueReplace(tx, { children: EMPTY_COMMENT_VALUE });
      const start = pointsStart(tx, []);
      if (start) selectionSet(tx, start);
    });
    focusEditor(editor);
  };

  return (
    <TooltipProvider>
      <MentionSourcesContext value={mentionSources}>
        <div
          className={cn(
            'flex w-full flex-col rounded-xl border bg-background shadow-xs transition-[border-color,box-shadow] focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50',
            className
          )}
          data-slot="comment-editor"
          {...dropProps}
        >
          <input {...inputProps} />
          <EditorRoot editor={editor}>
            <EditorFrame>
              <EditorContainer
                className="h-auto overflow-visible"
                variant="comment"
              >
                <Editor
                  aria-label="Comment"
                  className="min-h-20 px-3.5 py-2.5 text-base sm:text-sm"
                  placeholder={narrow ? mobilePlaceholder : placeholder}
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
                      onClick={() => removeFile(file)}
                    >
                      <XIcon className="size-3" />
                    </button>
                  </span>
                ))}
              </div>
            ) : null}

            <div className="@container/comment-footer flex items-center justify-between gap-2 rounded-b-[11px] border-t bg-muted/25 px-2 py-1.5">
              <Toolbar className="flex min-w-0 flex-1 items-center gap-0.5">
                <MarkToolbarButton
                  className={TOOL}
                  plugin={BoldPlugin}
                  size="sm"
                  tooltip="Bold (⌘+B)"
                >
                  <BoldIcon />
                </MarkToolbarButton>
                <MarkToolbarButton
                  className={TOOL}
                  plugin={ItalicPlugin}
                  size="sm"
                  tooltip="Italic (⌘+I)"
                >
                  <ItalicIcon />
                </MarkToolbarButton>
                <MarkToolbarButton
                  className={cn(TOOL, COMPACT_HIDDEN)}
                  plugin={StrikethroughPlugin}
                  size="sm"
                  tooltip="Strikethrough"
                >
                  <StrikethroughIcon />
                </MarkToolbarButton>
                <MarkToolbarButton
                  className={cn(TOOL, COMPACT_HIDDEN)}
                  plugin={CodePlugin}
                  size="sm"
                  tooltip="Inline code (⌘+E)"
                >
                  <Code2Icon />
                </MarkToolbarButton>
                <LinkToolbarButton className={TOOL} size="sm" />
                <MentionTriggerButton />
                <EmojiToolbarButton
                  className={TOOL}
                  isDropdown={false}
                  size="sm"
                />
                <ToolbarButton
                  className={cn(TOOL, COMPACT_HIDDEN)}
                  size="sm"
                  tooltip="Attach files"
                  onClick={openFilePicker}
                >
                  <PaperclipIcon />
                </ToolbarButton>
                <CommentOverflowMenu onAttach={openFilePicker} />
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
