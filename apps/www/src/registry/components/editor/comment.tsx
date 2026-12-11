'use client';

import { cn } from 'cn';
import {
  differenceInDays,
  differenceInHours,
  differenceInMinutes,
  format,
} from 'date-fns';
import {
  ArrowUpIcon,
  AtSignIcon,
  CheckIcon,
  Loader2Icon,
  MoreHorizontalIcon,
  PaperclipIcon,
  PencilIcon,
  RotateCcwIcon,
  SmilePlusIcon,
  TrashIcon,
  XIcon,
} from 'lucide-react';
import {
  createEditor,
  type DecorationAttributes,
  getEditorRuntimeOwner,
  getLinkHref,
  LinkRules,
  NodeApi,
  TextApi,
  type Value,
} from 'platejs';
import {
  type CommentData,
  type CommentInvalidReason,
  type CommentMessage,
  type CommentMutationResult,
  type CommentThread,
  fitCommentBody,
} from 'platejs/comments';
import { CommentsPlugin, useCommentThread } from 'platejs/comments/react';
import { isComposingKeyEvent } from 'platejs/dom';
import {
  EditorElement,
  type EditorElementProps,
  EditorRoot,
  LinkPlugin,
  useCreateEditor,
  useEditor,
  useEditorReadOnly,
  useIsomorphicLayoutEffect,
} from 'platejs/react';
import * as React from 'react';

import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { BaseBasicMarksKit } from '@/registry/components/editor/basic-marks-static';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import { BaseLinkKit } from '@/registry/components/editor/link-static';

import { Editor, EditorContainer, EditorView } from './editor';
import { getUserInitials, useUser, useUserDirectory } from './user-directory';

export const commentDecorationAttributes: DecorationAttributes = {
  className:
    'border-b-2 border-b-highlight/60 bg-highlight/20 transition-colors hover:bg-highlight/30 data-comment-active:border-b-highlight/85! data-comment-active:bg-highlight/35! dark:border-b-highlight/55 dark:bg-highlight/15 dark:hover:bg-highlight/25 dark:data-comment-active:bg-highlight/30! [&_[data-comment-id]]:border-b-highlight/75 [&_[data-comment-id]]:bg-highlight/30',
};

export const CommentKit = [
  CommentsPlugin.configure({
    decorate: { attributes: commentDecorationAttributes },
  }),
];

function CommentLinkElement(props: EditorElementProps<typeof LinkPlugin>) {
  const href = getLinkHref(props.element.url);

  return (
    <EditorElement
      {...props}
      as="a"
      attributes={{
        ...props.attributes,
        ...(href
          ? { href, rel: 'noopener noreferrer', target: '_blank' }
          : undefined),
      }}
      className="font-medium text-primary underline decoration-primary/50 underline-offset-4 transition-colors hover:decoration-primary"
    >
      {props.children}
    </EditorElement>
  );
}

const CommentComposerPlugins = [
  ...BasicMarksKit,
  LinkPlugin.configure({
    component: CommentLinkElement,
    inputRules: [
      LinkRules.markdown(),
      LinkRules.autolink({ variant: 'paste' }),
      LinkRules.autolink({ variant: 'space' }),
      LinkRules.autolink({ variant: 'break' }),
    ],
  }),
];

const CommentBodyPlugins = [...BaseBasicMarksKit, ...BaseLinkKit];

export const createCommentValue = (text = ''): Value => [
  { children: [{ text }], type: 'paragraph' },
];

const getCommentText = (body: Value) =>
  body.map((node) => NodeApi.string(node)).join('\n');
const normalizeBody = (body: Value): Value | null =>
  getCommentText(body).trim() ? body : null;

const pendingDraftKey = (pendingId: string) => `pending:${pendingId}`;
const replyDraftKey = (threadId: string) => `reply:${threadId}`;

type DraftStoreEntry = {
  drafts: Map<string, Value>;
  listeners: Set<() => void>;
  pendingPruneEditor?: object;
  unsubscribePending?: () => void;
  unsubscribeThreads?: () => void;
};

const commentDraftsByOwner = new WeakMap<object, DraftStoreEntry>();

const getDraftOwner = (editor: ReturnType<typeof useEditor>): object => {
  try {
    return getEditorRuntimeOwner(editor);
  } catch {
    return editor;
  }
};

const getOrCreateDraftEntry = (owner: object): DraftStoreEntry => {
  let entry = commentDraftsByOwner.get(owner);
  if (!entry) {
    entry = {
      drafts: new Map(),
      listeners: new Set(),
    };
    commentDraftsByOwner.set(owner, entry);
  }
  return entry;
};

const notifyDraftEntry = (entry: DraftStoreEntry) => {
  for (const listener of [...entry.listeners]) {
    listener();
  }
};

const cleanupDraftEntryIfEmpty = (owner: object, entry: DraftStoreEntry) => {
  if (entry.drafts.size > 0 || entry.listeners.size > 0) return;
  entry.unsubscribeThreads?.();
  entry.unsubscribePending?.();
  entry.pendingPruneEditor = undefined;
  entry.unsubscribeThreads = undefined;
  entry.unsubscribePending = undefined;
  commentDraftsByOwner.delete(owner);
};

const ensureThreadDraftPruning = (
  editor: ReturnType<typeof useEditor>,
  owner: object,
  entry: DraftStoreEntry
) => {
  if (entry.unsubscribeThreads) return;
  const portal = editor.plugin(CommentsPlugin);
  if (!portal.installed) return;
  const comments = portal.api;
  entry.unsubscribeThreads = comments.subscribeSnapshot(() => {
    const existingIds = new Set(comments.getSnapshot().threadIds);
    let changed = false;
    for (const key of [...entry.drafts.keys()]) {
      if (!key.startsWith('reply:')) continue;
      const threadId = key.slice('reply:'.length);
      if (!existingIds.has(threadId)) {
        entry.drafts.delete(key);
        changed = true;
      }
    }
    if (changed) {
      notifyDraftEntry(entry);
      cleanupDraftEntryIfEmpty(owner, entry);
    }
  });
};

const ensurePendingDraftPruning = (
  editor: ReturnType<typeof useEditor>,
  owner: object,
  entry: DraftStoreEntry,
  pendingId: string
) => {
  if (entry.unsubscribePending && entry.pendingPruneEditor === editor) return;
  const portal = editor.plugin(CommentsPlugin);
  if (!portal.installed) return;
  const comments = portal.api;
  // Only bind pending pruning to an unmasked view observing this pending ID.
  if (comments.getSnapshot().pending?.id !== pendingId) return;
  entry.unsubscribePending?.();
  entry.pendingPruneEditor = editor;
  entry.unsubscribePending = comments.subscribeSnapshot(() => {
    const activePendingId = comments.getSnapshot().pending?.id ?? null;
    let changed = false;
    for (const key of [...entry.drafts.keys()]) {
      if (!key.startsWith('pending:')) continue;
      const id = key.slice('pending:'.length);
      if (id !== activePendingId) {
        entry.drafts.delete(key);
        changed = true;
      }
    }
    if (activePendingId === null) {
      entry.unsubscribePending?.();
      entry.unsubscribePending = undefined;
      entry.pendingPruneEditor = undefined;
    }
    if (changed) {
      notifyDraftEntry(entry);
      cleanupDraftEntryIfEmpty(owner, entry);
    }
  });
};

const getReplyDraft = (
  editor: ReturnType<typeof useEditor>,
  threadId: string
): Value | undefined =>
  commentDraftsByOwner
    .get(getDraftOwner(editor))
    ?.drafts.get(replyDraftKey(threadId));

const setReplyDraft = (
  editor: ReturnType<typeof useEditor>,
  threadId: string,
  body: Value | null
) => {
  const owner = getDraftOwner(editor);
  const key = replyDraftKey(threadId);
  const portal = editor.plugin(CommentsPlugin);
  if (body && portal.installed && !portal.api.getThread(threadId)) {
    const existing = commentDraftsByOwner.get(owner);
    if (existing?.drafts.delete(key)) {
      notifyDraftEntry(existing);
      cleanupDraftEntryIfEmpty(owner, existing);
    }
    return;
  }
  if (!body) {
    const entry = commentDraftsByOwner.get(owner);
    if (!entry) return;
    if (entry.drafts.delete(key)) {
      notifyDraftEntry(entry);
    }
    cleanupDraftEntryIfEmpty(owner, entry);
    return;
  }
  const entry = getOrCreateDraftEntry(owner);
  ensureThreadDraftPruning(editor, owner, entry);
  const previous = entry.drafts.get(key);
  entry.drafts.set(key, body);
  if (previous !== body) {
    notifyDraftEntry(entry);
  }
};

const useHasReplyDraft = (
  editor: ReturnType<typeof useEditor>,
  threadId: string
): boolean => {
  const owner = getDraftOwner(editor);
  const key = replyDraftKey(threadId);
  const subscribe = React.useCallback(
    (listener: () => void) => {
      const entry = getOrCreateDraftEntry(owner);
      entry.listeners.add(listener);
      return () => {
        entry.listeners.delete(listener);
        cleanupDraftEntryIfEmpty(owner, entry);
      };
    },
    [owner]
  );
  const getSnapshot = React.useCallback(
    () => Boolean(commentDraftsByOwner.get(owner)?.drafts.has(key)),
    [key, owner]
  );

  return React.useSyncExternalStore(subscribe, getSnapshot, () => false);
};

export const getPendingCommentDraft = (
  editor: ReturnType<typeof useEditor>,
  pendingId: string
): Value | undefined =>
  commentDraftsByOwner
    .get(getDraftOwner(editor))
    ?.drafts.get(pendingDraftKey(pendingId));

export const setPendingCommentDraft = (
  editor: ReturnType<typeof useEditor>,
  pendingId: string,
  body: Value | null
) => {
  const owner = getDraftOwner(editor);
  const key = pendingDraftKey(pendingId);
  const portal = editor.plugin(CommentsPlugin);
  if (
    body &&
    portal.installed &&
    portal.api.getSnapshot().pending?.id !== pendingId
  ) {
    const existing = commentDraftsByOwner.get(owner);
    if (existing?.drafts.delete(key)) {
      notifyDraftEntry(existing);
      cleanupDraftEntryIfEmpty(owner, existing);
    }
    return;
  }
  if (!body) {
    const entry = commentDraftsByOwner.get(owner);
    if (!entry) return;
    if (entry.drafts.delete(key)) {
      notifyDraftEntry(entry);
    }
    cleanupDraftEntryIfEmpty(owner, entry);
    return;
  }
  const entry = getOrCreateDraftEntry(owner);
  ensurePendingDraftPruning(editor, owner, entry, pendingId);
  const previous = entry.drafts.get(key);
  entry.drafts.set(key, body);
  if (previous !== body) {
    notifyDraftEntry(entry);
  }
};

/** Whether the user authored, requested, or replied in a comment thread. */
export const isOwnCommentThread = (
  thread: CommentThread,
  userId: string | undefined
): boolean =>
  Boolean(userId) &&
  (thread.userId === userId ||
    thread.data?.requestedBy === userId ||
    thread.messages.some((entry) => entry.userId === userId));

/** Whether a thread matches a normalized lowercase search query across excerpt, authors, and message text. */
export const matchesCommentQuery = (
  thread: CommentThread,
  normalizedQuery: string,
  getUserName: (userId: string) => string
): boolean => {
  if (normalizedQuery.length === 0) return true;
  if (thread.excerpt.toLowerCase().includes(normalizedQuery)) return true;
  if (getUserName(thread.userId).toLowerCase().includes(normalizedQuery)) {
    return true;
  }

  return thread.messages.some((entry) => {
    if (getUserName(entry.userId).toLowerCase().includes(normalizedQuery)) {
      return true;
    }

    return getCommentText(entry.body).toLowerCase().includes(normalizedQuery);
  });
};

const COMMENT_INVALID_REASONS: Record<CommentInvalidReason, string> = {
  'ambiguous-quote': 'The quoted text appears more than once.',
  'anchor-unavailable': 'The commented text is no longer in the document.',
  'document-view': 'Comments cannot change in this document view.',
  'duplicate-id': 'A comment with this ID already exists.',
  'element-not-found': 'The commented block is no longer in the document.',
  'empty-body': 'The comment is empty.',
  'empty-range': 'Select some text to comment on.',
  'invalid-data': 'The comment data is invalid.',
  'invalid-id': 'The comment ID is invalid.',
  'invalid-occurrence': 'The quoted text match is invalid.',
  'invalid-projection': 'Comments cannot be placed in this view.',
  'invalid-range': 'The selected range is invalid.',
  'invalid-target': 'The comment target is invalid.',
  'message-not-found': 'This comment no longer exists.',
  'no-pending-comment': 'There is no pending comment to save.',
  'not-resolved': 'This thread is already open.',
  'occurrence-out-of-range': 'The quoted text is no longer in the document.',
  'quote-not-found': 'The quoted text is no longer in the document.',
  'root-not-found': 'The commented section is no longer in the document.',
  'thread-not-found': 'This thread no longer exists.',
  'thread-resolved': 'This thread is resolved. Reopen it first.',
  'wrong-root': 'The comment belongs to another part of the document.',
};

const describeCommentFailure = (
  failure: Exclude<CommentMutationResult<unknown>, { status: 'applied' }>
) =>
  failure.status === 'invalid'
    ? COMMENT_INVALID_REASONS[failure.reason]
    : failure.status === 'rejected'
      ? failure.code
        ? `The comment service refused the change (${failure.code}).`
        : 'The comment service refused the change.'
      : failure.status === 'stale'
        ? 'The thread changed elsewhere. Try again.'
        : 'The request was cancelled.';

const describeCommentError = (error: unknown) =>
  error instanceof Error && error.message
    ? error.message
    : 'Something went wrong. Try again.';

function CommentError({ message }: { message: string }) {
  return (
    <p className="text-xs text-destructive" role="alert">
      Could not save comment. {message}
    </p>
  );
}

export function CommentComposer(props: {
  ariaLabel: string;
  onSubmit: (body: Value) => Promise<CommentMutationResult<string | undefined>>;
  placeholder: string;
  autoFocus?: boolean;
  className?: string;
  focusRef?: React.RefObject<(() => void) | null>;
  initialBody?: Value;
  onAttach?: (files: File[]) => void;
  onCancel?: () => void;
  onDraftChange?: (body: Value | null) => void;
  onInteractionChange?: (blocked: boolean) => void;
  /** `card` draws its own floating card; `inline` sits flush inside a host card. */
  variant?: 'card' | 'inline';
}) {
  return <CommentInput {...props} showAvatar />;
}

export const isFocusLostOrOnAncestor = (
  container: HTMLElement | null,
  active: Element | null
) => {
  const doc = container?.ownerDocument ?? document;

  return (
    !active ||
    active === doc.body ||
    active === doc.documentElement ||
    !active.isConnected ||
    (container !== null &&
      active !== container &&
      container.ownerDocument === active.ownerDocument &&
      active.contains(container))
  );
};

const shouldRestoreComposerFocus = (
  form: HTMLFormElement | null,
  active: Element | null
) =>
  isFocusLostOrOnAncestor(form, active) ||
  Boolean(form && active && form.contains(active));

function CommentFocusRestorer({
  focusRef,
  formRef,
  restoreTick,
}: {
  focusRef?: React.RefObject<(() => void) | null>;
  formRef: React.RefObject<HTMLFormElement | null>;
  restoreTick: number;
}) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const handledTickRef = React.useRef(0);

  useIsomorphicLayoutEffect(() => {
    if (!focusRef) return undefined;
    focusRef.current = () => {
      if (!editor.read.view.isReadOnly()) {
        editor.api.dom.focus();
      }
    };
    return () => {
      focusRef.current = null;
    };
  }, [editor, focusRef]);

  React.useEffect(() => {
    if (readOnly || restoreTick === handledTickRef.current) return;
    handledTickRef.current = restoreTick;

    if (shouldRestoreComposerFocus(formRef.current, document.activeElement)) {
      editor.api.dom.focus();
    }
  }, [editor, formRef, readOnly, restoreTick]);

  return null;
}

function CommentInput({
  ariaLabel,
  autoFocus = false,
  className,
  focusRef,
  initialBody,
  onAttach,
  onCancel,
  onDraftChange,
  onInteractionChange,
  onSubmit,
  placeholder,
  showAvatar,
  skipUnchangedSubmit = false,
  variant = 'card',
}: {
  ariaLabel: string;
  onSubmit: (body: Value) => Promise<CommentMutationResult<string | undefined>>;
  placeholder: string;
  showAvatar: boolean;
  autoFocus?: boolean;
  className?: string;
  focusRef?: React.RefObject<(() => void) | null>;
  initialBody?: Value;
  onAttach?: (files: File[]) => void;
  onCancel?: () => void;
  onDraftChange?: (body: Value | null) => void;
  onInteractionChange?: (blocked: boolean) => void;
  skipUnchangedSubmit?: boolean;
  variant?: 'card' | 'inline';
}) {
  const hostEditor = useEditor();
  const currentUser = useUser(hostEditor.userId);
  const userDirectory = useUserDirectory();
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const commentEditor = useCreateEditor(
    {
      plugins: CommentComposerPlugins,
      initialValue: ({ editor: target }) =>
        fitCommentBody(initialBody ?? createCommentValue(), {
          from: hostEditor,
          to: target,
        }),
    },
    []
  );
  const [canSubmit, setCanSubmit] = React.useState(() =>
    Boolean(normalizeBody(commentEditor.read.value().children))
  );
  const [saving, setSaving] = React.useState(false);
  const [failure, setFailure] = React.useState<string | null>(null);
  const submitting = React.useRef(false);
  const resetting = React.useRef(false);
  const dirtyRef = React.useRef(false);
  const unmountedRef = React.useRef(false);
  const draftChangeRef = React.useRef(onDraftChange);
  const interactionChangeRef = React.useRef(onInteractionChange);
  const formRef = React.useRef<HTMLFormElement>(null);
  const [focusRestoreTick, setFocusRestoreTick] = React.useState(0);
  const [focused, setFocused] = React.useState(autoFocus);
  const [mentionMenuOpen, setMentionMenuOpen] = React.useState(false);

  React.useEffect(() => {
    draftChangeRef.current = onDraftChange;
  }, [onDraftChange]);

  React.useEffect(() => {
    interactionChangeRef.current = onInteractionChange;
  }, [onInteractionChange]);

  React.useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      interactionChangeRef.current?.(false);
    };
  }, []);

  const reportInteraction = React.useCallback((blocked: boolean) => {
    if (unmountedRef.current) return;
    interactionChangeRef.current?.(blocked);
  }, []);

  const cancel = () => {
    draftChangeRef.current?.(null);
    reportInteraction(false);
    onCancel?.();
  };
  const insertText = (text: string) => {
    if (submitting.current) return;
    commentEditor.update((tx) => {
      // A composer opened by a button press has no caret yet; write at its end.
      const { children } = commentEditor.read.value();
      const lastBlock = children.length - 1;
      if (!commentEditor.read.selection() && lastBlock >= 0) {
        const [leaf, path] = NodeApi.last(children[lastBlock], []);
        const end = {
          offset: TextApi.isText(leaf) ? leaf.text.length : 0,
          path: [lastBlock, ...path],
        };
        tx.selection.set({ anchor: end, focus: end });
      }
      tx.text.insert(text);
    });
    commentEditor.api.dom.focus();
  };
  const mentionUsers = Object.values(userDirectory.getUsers()).filter(
    (user) => user.id !== hostEditor.userId
  );
  const submit = async () => {
    if (submitting.current) return;
    if (skipUnchangedSubmit && !dirtyRef.current) {
      cancel();
      return;
    }
    const nextBody = normalizeBody(commentEditor.read.value().children);
    if (!nextBody) return;
    const shouldRestoreFocus = shouldRestoreComposerFocus(
      formRef.current,
      document.activeElement
    );
    if (shouldRestoreFocus) {
      formRef.current?.focus({ preventScroll: true });
    }
    submitting.current = true;
    setSaving(true);
    setFailure(null);
    reportInteraction(true);
    let applied = false;
    try {
      const saved = await onSubmit(nextBody);
      if (saved.status !== 'applied') {
        setFailure(describeCommentFailure(saved));
        return;
      }
      applied = true;
      dirtyRef.current = false;
      draftChangeRef.current?.(null);
      setCanSubmit(false);
      if (!unmountedRef.current) {
        resetting.current = true;
        try {
          commentEditor.update({ history: 'skip' }).value.replace({
            children: createCommentValue(),
            selection: null,
          });
        } finally {
          resetting.current = false;
        }
      }
    } catch (error) {
      setFailure(describeCommentError(error));
    } finally {
      submitting.current = false;
      setSaving(false);
      if (shouldRestoreFocus && !unmountedRef.current) {
        setFocusRestoreTick((tick) => tick + 1);
      }
      reportInteraction(
        applied
          ? false
          : Boolean(normalizeBody(commentEditor.read.value().children))
      );
    }
  };
  const showToolbar =
    variant !== 'inline' ||
    focused ||
    canSubmit ||
    saving ||
    Boolean(failure) ||
    mentionMenuOpen ||
    Boolean(onCancel);
  const editorField = (
    <Editor
      aria-keyshortcuts={onCancel ? 'Escape' : undefined}
      aria-label={ariaLabel}
      autoComplete="off"
      autoFocus={autoFocus}
      enterKeyHint="send"
      className={cn(
        'placeholder:text-muted-foreground **:data-editor-placeholder:text-muted-foreground',
        showAvatar
          ? 'min-h-[24px] w-full py-0.5 leading-5'
          : 'min-h-[24px] min-w-0 grow basis-0 py-0.5 leading-5',
        saving &&
          '**:data-editor-inactive-selection-caret:hidden **:data-editor-inactive-selection:bg-transparent'
      )}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && onCancel && !submitting.current) {
          event.preventDefault();
          cancel();
          return true;
        }
        if (
          event.key === 'Enter' &&
          !event.shiftKey &&
          !isComposingKeyEvent(event)
        ) {
          event.preventDefault();
          void submit();
          return true;
        }
        return undefined;
      }}
      placeholder={placeholder}
      variant="comment"
    />
  );

  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Keyboard shortcut container: Escape cancels from any control inside the composer, not only the editor.
    <form
      ref={formRef}
      aria-busy={saving}
      className={cn(
        'flex w-full items-center gap-2 outline-none',
        !showAvatar &&
          'rounded-lg border border-border/80 bg-muted/30 px-2.5 py-1.5 transition-colors focus-within:border-foreground/20',
        showAvatar &&
          variant === 'card' &&
          'rounded-xl border border-border bg-popover px-3 py-2 shadow-sm transition-colors focus-within:border-foreground/25 focus-within:ring-1 focus-within:ring-ring/20',
        showAvatar && variant === 'inline' && 'bg-transparent',
        className
      )}
      data-editor-keep-selection-visible
      data-expanded={
        showAvatar && variant === 'inline'
          ? showToolbar
            ? 'true'
            : 'false'
          : undefined
      }
      data-saving={saving ? '' : undefined}
      data-slot="comment-composer"
      data-variant={showAvatar ? variant : 'edit'}
      tabIndex={-1}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setFocused(false);
        }
      }}
      onFocus={() => setFocused(true)}
      onKeyDown={(event) => {
        if (
          event.key !== 'Escape' ||
          event.defaultPrevented ||
          !onCancel ||
          submitting.current ||
          !(event.target instanceof Node) ||
          !event.currentTarget.contains(event.target)
        ) {
          return;
        }
        event.preventDefault();
        cancel();
      }}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="relative flex min-w-0 grow flex-col gap-1">
        <EditorRoot
          editor={commentEditor}
          readOnly={saving}
          onValueChange={({ value }) => {
            if (resetting.current || unmountedRef.current) return;
            dirtyRef.current = true;
            const nextBody = normalizeBody(value.children);
            const nextCanSubmit = Boolean(nextBody);
            setCanSubmit(nextCanSubmit);
            draftChangeRef.current?.(nextBody);
            reportInteraction(nextCanSubmit || submitting.current);
          }}
        >
          <CommentFocusRestorer
            focusRef={focusRef}
            formRef={formRef}
            restoreTick={focusRestoreTick}
          />
          {showAvatar ? (
            <div className="flex items-start gap-2">
              <Avatar
                className={cn(
                  'mt-0.5 shrink-0',
                  variant === 'inline' ? 'size-5' : 'size-6'
                )}
              >
                <AvatarImage
                  alt={currentUser?.name}
                  src={currentUser?.avatarUrl}
                />
                <AvatarFallback className="text-xs font-medium">
                  {getUserInitials(currentUser?.name)}
                </AvatarFallback>
              </Avatar>
              <EditorContainer
                className={cn(
                  'min-w-0 flex-1 p-0 transition-opacity',
                  saving && 'opacity-65'
                )}
                variant="comment"
              >
                {editorField}
              </EditorContainer>
            </div>
          ) : (
            <EditorContainer
              className={cn('transition-opacity', saving && 'opacity-65')}
              variant="comment"
            >
              {editorField}

              {onCancel && (
                <div className="flex shrink-0 items-center gap-1 self-end">
                  <Button
                    aria-label="Cancel comment"
                    className="extend-touch-target size-6 text-muted-foreground hover:text-foreground"
                    data-ink-passthrough=""
                    disabled={saving}
                    onClick={cancel}
                    size="icon"
                    title="Cancel (Esc)"
                    type="button"
                    variant="ghost"
                  >
                    <XIcon className="size-3.5 stroke-[2.5]" />
                  </Button>
                  <Button
                    aria-label="Send comment"
                    className={cn(
                      'extend-touch-target size-6 rounded-full disabled:opacity-100',
                      saving
                        ? 'cursor-default bg-primary/80 text-primary-foreground'
                        : canSubmit
                          ? 'bg-primary text-primary-foreground hover:bg-primary/90'
                          : 'bg-muted text-muted-foreground'
                    )}
                    data-ink-passthrough=""
                    disabled={!canSubmit || saving}
                    size="icon"
                    type="submit"
                    variant="ghost"
                  >
                    {saving ? (
                      <Loader2Icon className="size-3.5 animate-spin" />
                    ) : (
                      <CheckIcon className="size-3.5 stroke-[2.5]" />
                    )}
                  </Button>
                </div>
              )}
            </EditorContainer>
          )}

          {showAvatar && showToolbar && (
            <div
              className={cn(
                'mt-0.5 flex items-center justify-between gap-1',
                variant === 'inline' ? 'ps-7' : 'ps-8'
              )}
            >
              <div
                className={cn(
                  'flex items-center gap-0.5 transition-opacity',
                  saving && 'pointer-events-none opacity-40'
                )}
              >
                <input
                  aria-hidden="true"
                  className="hidden"
                  multiple
                  onChange={(event) => {
                    const files = [...(event.currentTarget.files ?? [])];
                    event.currentTarget.value = '';
                    if (files.length === 0) return;
                    if (onAttach) onAttach(files);
                    else {
                      insertText(
                        files.map((file) => `[${file.name}] `).join('')
                      );
                    }
                  }}
                  ref={fileInputRef}
                  tabIndex={-1}
                  type="file"
                />
                <Button
                  aria-label="Attach file"
                  className="extend-touch-target size-6 text-muted-foreground hover:text-foreground"
                  data-ink-passthrough=""
                  disabled={saving}
                  onClick={() => fileInputRef.current?.click()}
                  size="icon"
                  title="Attach file"
                  type="button"
                  variant="ghost"
                >
                  <PaperclipIcon className="size-3.5" />
                </Button>
                {mentionUsers.length > 0 ? (
                  <DropdownMenu
                    modal={false}
                    open={mentionMenuOpen}
                    onOpenChange={setMentionMenuOpen}
                  >
                    <DropdownMenuTrigger>
                      <Button
                        aria-label="Mention someone"
                        className="extend-touch-target size-6 text-muted-foreground hover:text-foreground"
                        data-ink-passthrough=""
                        disabled={saving}
                        size="icon"
                        title="Mention someone"
                        type="button"
                        variant="ghost"
                      >
                        <AtSignIcon className="size-3.5" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-48">
                      <DropdownMenuGroup>
                        {mentionUsers.map((user) => (
                          <DropdownMenuItem
                            key={user.id}
                            onClick={() => insertText(`@${user.name} `)}
                          >
                            <Avatar className="size-5">
                              <AvatarImage
                                alt={user.name}
                                src={user.avatarUrl}
                              />
                              <AvatarFallback className="text-xs font-medium">
                                {getUserInitials(user.name)}
                              </AvatarFallback>
                            </Avatar>
                            <span className="truncate">{user.name}</span>
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuGroup>
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : (
                  <Button
                    aria-label="Mention someone"
                    className="extend-touch-target size-6 text-muted-foreground hover:text-foreground"
                    data-ink-passthrough=""
                    disabled={saving}
                    onClick={() => insertText('@')}
                    size="icon"
                    title="Mention someone"
                    type="button"
                    variant="ghost"
                  >
                    <AtSignIcon className="size-3.5" />
                  </Button>
                )}
              </div>
              <Button
                aria-label="Send comment"
                className={cn(
                  'extend-touch-target size-6 rounded-full disabled:opacity-100',
                  saving
                    ? 'cursor-default bg-primary/80 text-primary-foreground'
                    : canSubmit
                      ? 'bg-primary text-primary-foreground hover:bg-primary/90'
                      : 'bg-muted text-muted-foreground'
                )}
                data-ink-passthrough=""
                disabled={!canSubmit || saving}
                size="icon"
                type="submit"
                variant="ghost"
              >
                {saving ? (
                  <Loader2Icon className="size-3.5 animate-spin" />
                ) : (
                  <ArrowUpIcon className="size-3.5 stroke-[2.5]" />
                )}
              </Button>
            </div>
          )}
        </EditorRoot>
        {failure && <CommentError message={failure} />}
      </div>
    </form>
  );
}

let sharedCommentBodyEditor: ReturnType<typeof createEditor> | null = null;
const getCommentBodyEditor = () => {
  sharedCommentBodyEditor ??= createEditor({ plugins: CommentBodyPlugins });
  return sharedCommentBodyEditor;
};

function CommentBody({ body }: { body: Value }) {
  const hostEditor = useEditor();
  const document = React.useMemo(
    () => ({
      children: fitCommentBody(body, {
        from: hostEditor,
        to: getCommentBodyEditor(),
      }),
    }),
    [body, hostEditor]
  );

  return (
    <EditorView
      className="min-h-0 w-auto grow px-0 py-0 text-sm"
      document={document}
      editor={getCommentBodyEditor()}
      variant="comment"
    />
  );
}

export type CommentThreadAction = 'remove' | 'reopen' | 'resolve';

export type CommentThreadActionHandler = (
  action: CommentThreadAction,
  threadId: string
) => void;

export function CommentThreadCard({
  autoFocusReply = false,
  id,
  onInteractionChange,
  onThreadAction,
  showReply = true,
}: {
  autoFocusReply?: boolean;
  id: string;
  onInteractionChange?: (blocked: boolean) => void;
  onThreadAction?: CommentThreadActionHandler;
  showReply?: boolean;
}) {
  const editor = useEditor();
  const commentsPortal = editor.plugin(CommentsPlugin);
  const comments = commentsPortal.installed ? commentsPortal.api : null;
  const thread = useCommentThread(id);
  const articleRef = React.useRef<HTMLElement>(null);
  const replyFocusRef = React.useRef<(() => void) | null>(null);
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [replyVersion, setReplyVersion] = React.useState(0);
  const hasReplyDraft = useHasReplyDraft(editor, id);
  const interactionsRef = React.useRef<ReadonlySet<string>>(new Set());
  const unmountedRef = React.useRef(false);
  const [interactions, setInteractions] = React.useState<ReadonlySet<string>>(
    () => new Set()
  );
  const interactionChangeRef = React.useRef(onInteractionChange);
  const handledAutoFocusRef = React.useRef(false);
  React.useEffect(() => {
    interactionChangeRef.current = onInteractionChange;
  }, [onInteractionChange]);
  React.useEffect(() => {
    if (!autoFocusReply) {
      handledAutoFocusRef.current = false;
      return;
    }
    if (handledAutoFocusRef.current || !comments || !thread) return;

    handledAutoFocusRef.current = true;
    const article = articleRef.current;
    const doc = article?.ownerDocument ?? document;
    const active = doc.activeElement;
    if (isFocusLostOrOnAncestor(article, active)) {
      if (replyFocusRef.current) {
        replyFocusRef.current();
      } else {
        const target = article?.querySelector<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        );

        if (target) {
          target.focus({ preventScroll: true });
        } else {
          editor.api.dom.focus();
        }
      }
    }
  }, [autoFocusReply, comments, editor, thread]);
  React.useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      interactionsRef.current = new Set();
      interactionChangeRef.current?.(false);
    };
  }, []);
  const setInteraction = React.useCallback((key: string, blocked: boolean) => {
    if (unmountedRef.current) return;
    const { current } = interactionsRef;
    const next = new Set(current);
    if (blocked) next.add(key);
    else next.delete(key);
    if (
      next.size === current.size &&
      [...next].every((entry) => current.has(entry))
    ) {
      return;
    }
    interactionsRef.current = next;
    setInteractions(next);
    interactionChangeRef.current?.(next.size > 0);
  }, []);
  const setReplyInteraction = React.useCallback(
    (blocked: boolean) => setInteraction('reply', blocked),
    [setInteraction]
  );
  if (!comments || !thread) return null;

  const activeEditingId =
    editingId !== null &&
    thread.messages.some((message) => message.id === editingId)
      ? editingId
      : null;

  return (
    <article className="relative" data-comment-thread={id} ref={articleRef}>
      {thread.messages.map((message, index) => (
        <CommentMessageRow
          canResolve={index === 0}
          interactionBlocked={interactions.size > 0}
          editing={activeEditingId === message.id}
          excerpt={thread.excerpt}
          id={id}
          index={index}
          isLast={index === thread.messages.length - 1}
          key={message.id}
          kind={index === 0 ? commentKindOf(thread.data?.kind) : undefined}
          message={message}
          onEdit={() => {
            if (activeEditingId && activeEditingId !== message.id) {
              setInteraction(`${activeEditingId}:edit`, false);
            }
            setInteraction(`${message.id}:edit`, true);
            setEditingId(message.id);
          }}
          onEditingChange={(next) => {
            if (next === null) {
              setInteraction(`${message.id}:edit`, false);
            }
            setEditingId(next);
          }}
          onInteractionChange={setInteraction}
          onThreadAction={onThreadAction}
          mine={
            message.userId === editor.userId ||
            (message.userId === thread.userId &&
              thread.data?.requestedBy === editor.userId)
          }
          question={
            index === 0 && typeof thread.data?.question === 'string'
              ? thread.data.question.trim() || undefined
              : undefined
          }
          resolved={thread.resolution !== null}
          showExcerpt={
            thread.target.type === 'range' &&
            index === 0 &&
            Boolean(thread.excerpt)
          }
          threadLength={thread.messages.length}
        />
      ))}

      {showReply && (!thread.resolution || interactions.has('reply')) && (
        <div className="mt-2 border-t border-border/60 pt-2">
          <CommentComposer
            ariaLabel="Reply to thread"
            autoFocus={replyVersion > 0}
            focusRef={replyFocusRef}
            initialBody={getReplyDraft(editor, id)}
            key={`${id}:${replyVersion}`}
            onCancel={
              hasReplyDraft || interactions.has('reply')
                ? () => {
                    setReplyDraft(editor, id, null);
                    setReplyInteraction(false);
                    setReplyVersion((version) => version + 1);
                  }
                : undefined
            }
            onDraftChange={(draft) => {
              setReplyDraft(editor, id, draft);
            }}
            onInteractionChange={setReplyInteraction}
            onSubmit={async (body) => {
              const result = await comments.reply(id, body);
              if (result.status === 'applied') {
                setReplyDraft(editor, id, null);
              }
              return result;
            }}
            placeholder="Write a reply..."
            variant="inline"
          />
        </div>
      )}
    </article>
  );
}

function CommentMessageRow({
  canResolve,
  editing,
  excerpt,
  id,
  index,
  isLast,
  kind,
  message,
  mine,
  onEdit,
  onEditingChange,
  onInteractionChange,
  onThreadAction,
  interactionBlocked,
  question,
  resolved,
  showExcerpt,
  threadLength,
}: {
  canResolve: boolean;
  editing: boolean;
  interactionBlocked: boolean;
  excerpt: string;
  id: string;
  index: number;
  isLast: boolean;
  kind?: CommentKind;
  message: CommentMessage;
  mine: boolean;
  onEdit: () => void;
  onEditingChange: React.Dispatch<React.SetStateAction<string | null>>;
  onInteractionChange: (key: string, blocked: boolean) => void;
  onThreadAction?: CommentThreadActionHandler;
  question?: string;
  resolved: boolean;
  showExcerpt: boolean;
  threadLength: number;
}) {
  const editor = useEditor();
  const commentsPortal = editor.plugin(CommentsPlugin);
  const comments = commentsPortal.installed ? commentsPortal.api : null;
  const userDirectory = useUserDirectory();
  const [menuOpen, setMenuOpen] = React.useState(false);
  const [reactionMenuOpen, setReactionMenuOpen] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [failure, setFailure] = React.useState<string | null>(null);
  const submitting = React.useRef(false);
  const interactionChangeRef = React.useRef(onInteractionChange);
  React.useEffect(() => {
    interactionChangeRef.current = onInteractionChange;
  }, [onInteractionChange]);
  React.useEffect(
    () => () => {
      interactionChangeRef.current(`${message.id}:edit`, false);
      interactionChangeRef.current(`${message.id}:action`, false);
    },
    [message.id]
  );
  const user = useUser(message.userId);
  const currentUserId = editor.userId || 'local';
  const reactions = React.useMemo(
    () => readMessageReactions(message.data),
    [message.data]
  );
  if (!comments) return null;
  const mutate = async (operation: CommentThreadAction) => {
    if (submitting.current) return;
    submitting.current = true;
    setSaving(true);
    setFailure(null);
    onInteractionChange(`${message.id}:action`, true);
    try {
      const result = await (operation === 'remove'
        ? comments.removeMessage(id, message.id)
        : comments[operation](id));
      if (result.status !== 'applied') {
        setFailure(describeCommentFailure(result));
        return;
      }
      if (operation === 'remove') onEditingChange(null);
      onThreadAction?.(operation, id);
    } catch (error) {
      setFailure(describeCommentError(error));
    } finally {
      submitting.current = false;
      setSaving(false);
      onInteractionChange(`${message.id}:action`, false);
    }
  };
  const toggleReaction = async (emoji: string) => {
    if (submitting.current) return;
    submitting.current = true;
    setSaving(true);
    setFailure(null);
    setReactionMenuOpen(false);
    onInteractionChange(`${message.id}:action`, true);
    try {
      const liveMessage = comments
        .getThread(id)
        ?.messages.find((entry) => entry.id === message.id);
      const latestData = liveMessage ? liveMessage.data : message.data;
      const nextData = buildNextReactionData(latestData, emoji, currentUserId);
      const result = await comments.setData(id, nextData, {
        messageId: message.id,
      });
      if (result.status !== 'applied') {
        setFailure(describeCommentFailure(result));
      }
    } catch (error) {
      setFailure(describeCommentError(error));
    } finally {
      submitting.current = false;
      setSaving(false);
      onInteractionChange(`${message.id}:action`, false);
    }
  };

  return (
    <div
      aria-busy={saving}
      className={cn(index > 0 && 'mt-2.5')}
      data-comment-message={message.id}
    >
      <div className="flex min-h-6 items-start gap-2">
        <Avatar className="mt-0.5 size-5 shrink-0">
          <AvatarImage alt={user?.name} src={user?.avatarUrl} />
          <AvatarFallback className="text-xs font-medium">
            {getUserInitials(user?.name)}
          </AvatarFallback>
        </Avatar>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h4 className="min-w-0 truncate text-sm leading-tight font-semibold">
            {user?.name ?? 'Unknown'}
          </h4>
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs leading-none text-muted-foreground">
            <span className="shrink-0 tabular-nums">
              {formatCommentDate(message.editedAt ?? message.createdAt)}
            </span>
            {message.editedAt && <span className="shrink-0">(edited)</span>}
            {resolved && index === 0 && (
              <span className="shrink-0">Resolved</span>
            )}
            {kind && (
              <span
                className={cn(
                  'shrink-0 rounded-full px-1.5 py-0.5 text-[10px] leading-none font-medium',
                  COMMENT_KIND_STYLES[kind]
                )}
                data-comment-kind={kind}
                data-slot="comment-kind"
              >
                {COMMENT_KIND_LABELS[kind]}
              </span>
            )}
            {saving && (
              <span
                aria-label="Saving"
                className="inline-flex shrink-0"
                role="status"
              >
                <Loader2Icon className="size-3 animate-spin text-muted-foreground" />
              </span>
            )}
          </div>
        </div>

        {!editing && (
          <div className="editor-comment-actions ms-auto -me-1 -mt-0.5 flex shrink-0 items-center gap-0.5">
            <DropdownMenu
              modal={false}
              open={reactionMenuOpen}
              onOpenChange={setReactionMenuOpen}
            >
              <DropdownMenuTrigger>
                <Button
                  aria-label="Add reaction"
                  className="extend-touch-target size-6 p-1 text-muted-foreground hover:text-foreground"
                  data-ink-passthrough=""
                  disabled={saving}
                  type="button"
                  variant="ghost"
                >
                  <SmilePlusIcon className="size-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent className="min-w-0 p-1">
                <div className="flex items-center gap-0.5" role="group">
                  {DEFAULT_COMMENT_REACTIONS.map((emoji) => {
                    const reacted = reactions.some(
                      (entry) =>
                        entry.emoji === emoji &&
                        entry.userIds.includes(currentUserId)
                    );

                    return (
                      <Button
                        aria-label={`React with ${emoji}`}
                        aria-pressed={reacted}
                        className={cn(
                          'size-7 p-0 text-sm',
                          reacted && 'bg-accent'
                        )}
                        data-ink-passthrough=""
                        disabled={saving}
                        key={emoji}
                        onClick={() => void toggleReaction(emoji)}
                        size="icon"
                        type="button"
                        variant="ghost"
                      >
                        {emoji}
                      </Button>
                    );
                  })}
                </div>
              </DropdownMenuContent>
            </DropdownMenu>

            {canResolve && (
              <Button
                aria-label={resolved ? 'Reopen thread' : 'Resolve thread'}
                className="extend-touch-target size-6 p-1 text-muted-foreground hover:text-foreground"
                data-ink-passthrough=""
                disabled={saving}
                onClick={() => void mutate(resolved ? 'reopen' : 'resolve')}
                type="button"
                variant="ghost"
              >
                {resolved ? (
                  <RotateCcwIcon className="size-4" />
                ) : (
                  <CheckIcon className="size-4" />
                )}
              </Button>
            )}

            {mine && (
              <DropdownMenu
                modal={false}
                open={menuOpen}
                onOpenChange={setMenuOpen}
              >
                <DropdownMenuTrigger>
                  <Button
                    aria-label="More comment actions"
                    className="extend-touch-target size-6 p-1 text-muted-foreground hover:text-foreground"
                    data-ink-passthrough=""
                    disabled={saving}
                    type="button"
                    variant="ghost"
                  >
                    <MoreHorizontalIcon className="size-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent className="w-48">
                  <DropdownMenuGroup>
                    <DropdownMenuItem
                      disabled={saving || interactionBlocked}
                      onClick={onEdit}
                    >
                      <PencilIcon className="size-4" />
                      Edit comment
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      disabled={saving || interactionBlocked}
                      onClick={() => void mutate('remove')}
                    >
                      <TrashIcon className="size-4" />
                      Delete comment
                    </DropdownMenuItem>
                  </DropdownMenuGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        )}
      </div>

      {showExcerpt && (
        <div
          className="text-subtle-foreground relative mt-1 flex ps-7 text-sm"
          data-comment-excerpt=""
        >
          {threadLength > 1 && (
            <div className="absolute start-[9px] top-[5px] h-full w-0.5 shrink-0 bg-muted" />
          )}
          <div className="my-px w-[3px] shrink-0 rounded-full bg-highlight/75 dark:bg-highlight/60" />
          {excerpt && (
            <div className="ms-2 line-clamp-3 min-w-0">{excerpt}</div>
          )}
        </div>
      )}

      {question && (
        <p
          className="relative mt-1 ps-7 text-xs text-muted-foreground italic"
          data-slot="comment-question"
        >
          {question}
        </p>
      )}

      <div
        className={cn('relative mb-1 ps-7', showExcerpt ? 'mt-1.5' : 'mt-1')}
      >
        {!isLast && (
          <div className="absolute start-[9px] top-0 h-full w-0.5 shrink-0 bg-muted" />
        )}
        {editing ? (
          <CommentInput
            ariaLabel="Edit comment"
            autoFocus
            initialBody={message.body}
            onCancel={() => onEditingChange(null)}
            onSubmit={async (body) => {
              const saved = await comments.edit(id, message.id, body);
              if (saved.status === 'applied') onEditingChange(null);
              return saved;
            }}
            placeholder="Edit comment"
            showAvatar={false}
            skipUnchangedSubmit
          />
        ) : (
          <>
            <CommentBody body={message.body} />
            {reactions.length > 0 && (
              <div
                className="mt-1.5 mb-1 flex flex-wrap gap-1"
                data-slot="comment-reactions"
              >
                {reactions.map(({ emoji, userIds }) => {
                  const reacted = userIds.includes(currentUserId);
                  const names = userIds.map(
                    (uid) => userDirectory.getUser(uid)?.name ?? uid
                  );

                  return (
                    <button
                      aria-label={`Toggle ${emoji} reaction (${userIds.length})`}
                      aria-pressed={reacted}
                      className={cn(
                        'inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-xs leading-none transition-colors hover:bg-accent',
                        reacted
                          ? 'border-amber-500/40 bg-amber-500/10 text-foreground dark:border-amber-400/40 dark:bg-amber-400/15'
                          : 'border-border bg-muted/40 text-muted-foreground'
                      )}
                      data-ink-passthrough=""
                      disabled={saving}
                      key={emoji}
                      onClick={() => void toggleReaction(emoji)}
                      title={names.join(', ')}
                      type="button"
                    >
                      <span>{emoji}</span>
                      <span className="tabular-nums">{userIds.length}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </>
        )}
        {failure && <CommentError message={failure} />}
      </div>
    </div>
  );
}

type CommentKind = 'answer' | 'note' | 'question';

const DEFAULT_COMMENT_REACTIONS = ['👍', '❤️', '👀', '🎉', '😂', '🚀'] as const;

type MessageReaction = Readonly<{
  emoji: string;
  userIds: readonly string[];
}>;

const isSafeRecordKey = (key: string): boolean =>
  key.length > 0 &&
  key !== '__proto__' &&
  key !== 'constructor' &&
  key !== 'prototype';

const readMessageReactions = (
  data: CommentMessage['data']
): readonly MessageReaction[] => {
  const raw =
    data && typeof data === 'object' && !Array.isArray(data)
      ? data.reactions
      : undefined;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];

  const entries: MessageReaction[] = [];
  for (const [emoji, value] of Object.entries(raw)) {
    if (!isSafeRecordKey(emoji) || !Array.isArray(value)) continue;
    const seen = new Set<string>();
    const userIds: string[] = [];
    for (const item of value) {
      if (typeof item === 'string' && item.length > 0 && !seen.has(item)) {
        seen.add(item);
        userIds.push(item);
      }
    }
    if (userIds.length > 0) {
      entries.push({ emoji, userIds });
    }
  }
  return entries;
};

const buildNextReactionData = (
  data: CommentMessage['data'],
  emoji: string,
  userId: string
): CommentData | null => {
  const nextReactionsMap = new Map<string, string[]>();
  for (const entry of readMessageReactions(data)) {
    nextReactionsMap.set(entry.emoji, [...entry.userIds]);
  }

  if (isSafeRecordKey(emoji)) {
    const current = nextReactionsMap.get(emoji) ?? [];
    const nextUsers = current.includes(userId)
      ? current.filter((id) => id !== userId)
      : [...current, userId];

    if (nextUsers.length > 0) {
      nextReactionsMap.set(emoji, nextUsers);
    } else {
      nextReactionsMap.delete(emoji);
    }
  }

  const nextData: Record<string, CommentData[string]> = {};
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    for (const [key, value] of Object.entries(data)) {
      if (key === 'reactions' || !isSafeRecordKey(key)) continue;
      Object.defineProperty(nextData, key, {
        configurable: true,
        enumerable: true,
        value,
        writable: true,
      });
    }
  }
  if (nextReactionsMap.size > 0) {
    const reactionsRecord: Record<string, string[]> = {};
    for (const [key, users] of nextReactionsMap) {
      Object.defineProperty(reactionsRecord, key, {
        configurable: true,
        enumerable: true,
        value: users,
        writable: true,
      });
    }
    nextData.reactions = reactionsRecord;
  }

  return Object.keys(nextData).length > 0 ? nextData : null;
};

const COMMENT_KIND_LABELS: Record<CommentKind, string> = {
  answer: 'Answer',
  note: 'Note',
  question: 'Question',
};

const COMMENT_KIND_STYLES: Record<CommentKind, string> = {
  answer:
    'bg-emerald-500/10 text-emerald-700 dark:bg-emerald-400/15 dark:text-emerald-300',
  note: 'bg-muted text-muted-foreground',
  question:
    'bg-amber-500/10 text-amber-700 dark:bg-amber-400/15 dark:text-amber-300',
};

const commentKindOf = (kind: unknown): CommentKind | undefined =>
  kind === 'answer' || kind === 'note' || kind === 'question'
    ? kind
    : undefined;

export const formatCommentDate = (date: Date | string) => {
  const target = typeof date === 'string' ? new Date(date) : date;
  const now = new Date();
  const diffMinutes = differenceInMinutes(now, target);
  const diffHours = differenceInHours(now, target);
  const diffDays = differenceInDays(now, target);
  const shortDate =
    target.getFullYear() === now.getFullYear()
      ? format(target, 'MMM d')
      : format(target, 'MMM d, yyyy');

  if (diffMinutes < 0) return shortDate;
  if (diffMinutes === 0) return 'now';
  if (diffMinutes < 60) return `${diffMinutes}m`;
  if (diffHours < 24) return `${diffHours}h`;
  if (diffDays < 2) return `${diffDays}d`;

  return shortDate;
};
