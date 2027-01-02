'use client';

import { cn } from 'cn';
import {
  ArrowUpIcon,
  AtSignIcon,
  CheckIcon,
  Loader2Icon,
  PaperclipIcon,
  XIcon,
} from 'lucide-react';
import {
  caretInto,
  createEditor,
  domElementSpecFacet,
  draw,
  getLinkHref,
  hasPlugin,
  InsertBreak,
  insertText as insertEditorText,
  isElementNode,
  LinkPlugin,
  LinkRules,
  type NodeJSON,
  provide,
  replace,
  select,
  selectionOf,
  valueOf,
} from 'platejs';
import {
  type CommentInvalidReason,
  type CommentMutationResult,
  commentsGetSnapshot,
  commentsGetThread,
  commentsSubscribeSnapshot,
  fitCommentBody,
} from 'platejs/comments';
import { CommentsPlugin } from 'platejs/comments/react';
import {
  createShiftEnterReplayGuard,
  focusEditor,
  isComposingKeyEvent,
} from 'platejs/dom';
import {
  EditorElement,
  type EditorElementProps,
  EditorRoot,
  useCreateEditor,
  useEditor,
  useEditorReadOnly,
} from 'platejs/react';
import * as React from 'react';

import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import { onDocumentChange } from '@/registry/lib/editor-document';

import { Editor, EditorContainer } from './editor';
import {
  getAuthorAvatarStyle,
  getUserInitials,
  useUser,
  useUserDirectory,
} from './user-directory';

const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? React.useLayoutEffect : React.useEffect;

const commentLinkClass =
  'font-medium text-[var(--brand-active,var(--primary))] underline decoration-current/50 underline-offset-4 transition-colors hover:decoration-current dark:text-primary';

function commentLinkAttrs(url: unknown) {
  const href = getLinkHref(typeof url === 'string' ? url : undefined);
  return href
    ? { href, rel: 'noopener noreferrer', target: '_blank' }
    : undefined;
}

export const commentLinkView = provide(domElementSpecFacet, {
  renderer: (element) =>
    draw({
      tag: 'a',
      className: commentLinkClass,
      attrs: commentLinkAttrs(element.url),
    }),
  type: LinkPlugin.key,
});

export function CommentLinkElement(props: EditorElementProps) {
  return (
    <EditorElement
      {...props}
      as="a"
      {...commentLinkAttrs(props.element.url)}
      className={commentLinkClass}
    />
  );
}

const CommentComposerPlugins = [
  ...BasicMarksKit,
  provide(domElementSpecFacet, {
    renderer: () => draw({ tag: 'div' }),
    type: 'paragraph',
  }),
  LinkPlugin.configure({
    inputRules: [
      LinkRules.markdown(),
      LinkRules.autolink({ variant: 'paste' }),
      LinkRules.autolink({ variant: 'space' }),
      LinkRules.autolink({ variant: 'break' }),
    ],
  }),
  commentLinkView,
];

let sharedCommentComposerSchemaEditor: ReturnType<typeof createEditor> | null =
  null;
const getCommentComposerSchemaEditor = () => {
  sharedCommentComposerSchemaEditor ??= createEditor({
    plugins: CommentComposerPlugins,
  });
  return sharedCommentComposerSchemaEditor;
};

export const createCommentValue = (text = ''): readonly NodeJSON[] => [
  { children: [{ text }], type: 'paragraph' },
];

export const getCommentText = (body: readonly NodeJSON[]) =>
  body.map((node) => nodeText(node)).join('\n');

const BARE_URL_RE = /(?:https?:\/\/|www\.)\S+/gi;
const URL_CLOSERS: Readonly<Record<string, string>> = {
  ')': '(',
  ']': '[',
  '}': '{',
};

const trimUrlToken = (raw: string): string => {
  let token = raw.replace(/[.,;:!?]+$/, '');
  while (token.length > 0) {
    const last = token.at(-1) ?? '';
    const open = URL_CLOSERS[last];
    if (!open || token.split(open).length >= token.split(last).length) break;
    token = token.slice(0, -1).replace(/[.,;:!?]+$/, '');
  }
  return token;
};

const autolinkCommentBody = (body: readonly NodeJSON[]): readonly NodeJSON[] =>
  body.map((node) => {
    if (!isElementNode(node) || node.type !== 'paragraph') return node;
    const children: NodeJSON[] = [];
    for (const child of node.children) {
      if (isElementNode(child)) {
        children.push(child);
        continue;
      }
      const { text, ...marks } = child;
      let cursor = 0;
      for (const match of text.matchAll(BARE_URL_RE)) {
        const start = match.index ?? 0;
        const token = trimUrlToken(match[0]);
        const href = getLinkHref(
          /^www\./i.test(token) ? `https://${token}` : token
        );
        if (!href) continue;
        if (start > cursor) {
          children.push({ ...marks, text: text.slice(cursor, start) });
        }
        children.push({
          children: [{ ...marks, text: token }],
          type: LinkPlugin.key,
          url: href,
        });
        cursor = start + token.length;
      }
      if (cursor === 0) children.push(child);
      else if (cursor < text.length) {
        children.push({ ...marks, text: text.slice(cursor) });
      }
    }
    return { ...node, children };
  });

const normalizeBody = (
  body: readonly NodeJSON[]
): readonly NodeJSON[] | null => (getCommentText(body).trim() ? body : null);

const pendingDraftKey = (pendingId: string) => `pending:${pendingId}`;
const replyDraftKey = (threadId: string) => `reply:${threadId}`;

type DraftStoreEntry = {
  drafts: Map<string, readonly NodeJSON[]>;
  listeners: Set<() => void>;
  pendingPruneEditor?: object;
  unsubscribePending?: () => void;
  unsubscribeThreads?: () => void;
};

const commentDraftsByOwner = new WeakMap<object, DraftStoreEntry>();

const getDraftOwner = (editor: ReturnType<typeof useEditor>): object => editor;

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
  if (!hasPlugin(editor, CommentsPlugin)) return;
  entry.unsubscribeThreads = commentsSubscribeSnapshot(editor, () => {
    const existingIds = new Set(commentsGetSnapshot(editor).threadIds);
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
  if (!hasPlugin(editor, CommentsPlugin)) return;
  // Only bind pending pruning to an unmasked view observing this pending ID.
  if (commentsGetSnapshot(editor).pending?.id !== pendingId) return;
  entry.unsubscribePending?.();
  entry.pendingPruneEditor = editor;
  entry.unsubscribePending = commentsSubscribeSnapshot(editor, () => {
    const activePendingId = commentsGetSnapshot(editor).pending?.id ?? null;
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

export const getReplyDraft = (
  editor: ReturnType<typeof useEditor>,
  threadId: string
): readonly NodeJSON[] | undefined =>
  commentDraftsByOwner
    .get(getDraftOwner(editor))
    ?.drafts.get(replyDraftKey(threadId));

export const setReplyDraft = (
  editor: ReturnType<typeof useEditor>,
  threadId: string,
  body: readonly NodeJSON[] | null
) => {
  const owner = getDraftOwner(editor);
  const key = replyDraftKey(threadId);
  if (
    body &&
    hasPlugin(editor, CommentsPlugin) &&
    !commentsGetThread(editor, threadId)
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
  ensureThreadDraftPruning(editor, owner, entry);
  const previous = entry.drafts.get(key);
  entry.drafts.set(key, body);
  if (previous !== body) {
    notifyDraftEntry(entry);
  }
};

export const useHasReplyDraft = (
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
): readonly NodeJSON[] | undefined =>
  commentDraftsByOwner
    .get(getDraftOwner(editor))
    ?.drafts.get(pendingDraftKey(pendingId));

export const setPendingCommentDraft = (
  editor: ReturnType<typeof useEditor>,
  pendingId: string,
  body: readonly NodeJSON[] | null
) => {
  const owner = getDraftOwner(editor);
  const key = pendingDraftKey(pendingId);
  if (
    body &&
    hasPlugin(editor, CommentsPlugin) &&
    commentsGetSnapshot(editor).pending?.id !== pendingId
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

const COMMENT_INVALID_REASONS: Record<CommentInvalidReason, string> = {
  'ambiguous-quote': 'The quoted text appears more than once.',
  'anchor-unavailable': 'The commented text is no longer in the document.',
  'element-not-found': 'The commented block is no longer in the document.',
  'empty-body': 'The comment is empty.',
  'empty-range': 'Select some text to comment on.',
  'invalid-data': 'The comment data is invalid.',
  'invalid-occurrence': 'The quoted text match is invalid.',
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
};

const COMMENT_REFUSALS: Readonly<Record<string, string>> = {
  forbidden: 'You cannot change this comment.',
  locked: 'This page is locked.',
  stale: 'The thread changed elsewhere. Try again.',
};

export const describeCommentFailure = (
  failure: Exclude<CommentMutationResult<unknown>, { status: 'applied' }>
) =>
  failure.status === 'invalid'
    ? COMMENT_INVALID_REASONS[failure.reason]
    : failure.status === 'rejected'
      ? failure.code
        ? (COMMENT_REFUSALS[failure.code] ??
          `The comment service refused the change (${failure.code}).`)
        : 'The comment service refused the change.'
      : failure.status === 'stale'
        ? COMMENT_REFUSALS.stale
        : 'The request was cancelled.';

export const describeCommentError = (error: unknown) =>
  error instanceof Error && error.message
    ? error.message
    : 'Something went wrong. Try again.';

export function CommentError({ message }: { message: string }) {
  return (
    <p className="text-xs text-destructive" role="alert">
      Could not save comment. {message}
    </p>
  );
}

export function CommentComposer(
  props: Omit<
    React.ComponentProps<typeof CommentInput>,
    'showAvatar' | 'skipUnchangedSubmit'
  >
) {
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
  autoFocus,
  focusRef,
  formRef,
  onBufferedInput,
  restoreTick,
  takeBufferedInput,
}: {
  autoFocus: boolean;
  focusRef?: React.RefObject<(() => void) | null>;
  formRef: React.RefObject<HTMLFormElement | null>;
  onBufferedInput?: (text: string, shouldSubmit: boolean) => void;
  restoreTick: number;
  takeBufferedInput?: () => Readonly<{ submit: boolean; text: string }> | null;
}) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const handledTickRef = React.useRef(0);
  const claimedAutoFocusRef = React.useRef(false);
  const takeBufferedInputRef = React.useRef(takeBufferedInput);
  const onBufferedInputRef = React.useRef(onBufferedInput);

  useIsomorphicLayoutEffect(() => {
    takeBufferedInputRef.current = takeBufferedInput;
    onBufferedInputRef.current = onBufferedInput;
  });

  useIsomorphicLayoutEffect(() => {
    if (!autoFocus || readOnly || claimedAutoFocusRef.current) return;
    claimedAutoFocusRef.current = true;
    const buffered = takeBufferedInputRef.current?.() ?? null;
    if (buffered && buffered.text.length > 0) {
      onBufferedInputRef.current?.(buffered.text, buffered.submit);
      if (!buffered.submit) focusEditor(editor);
      return;
    }
    if (!selectionOf(editor) && normalizeBody(valueOf(editor).children)) {
      editor.update((tx) => caretInto(tx, tx.state.doc.size(), undefined, -1), {
        save: false,
      });
    }
    focusEditor(editor);
  }, [autoFocus, editor, readOnly]);

  useIsomorphicLayoutEffect(() => {
    if (!focusRef) return undefined;
    focusRef.current = () => {
      if (!editor.readOnly) {
        focusEditor(editor);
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
      focusEditor(editor);
    }
  }, [editor, formRef, readOnly, restoreTick]);

  return null;
}

export function CommentInput({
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
  takeBufferedInput,
  variant = 'card',
}: {
  ariaLabel: string;
  onSubmit: (
    body: readonly NodeJSON[]
  ) => Promise<CommentMutationResult<string | undefined>>;
  placeholder: string;
  showAvatar: boolean;
  autoFocus?: boolean;
  className?: string;
  focusRef?: React.RefObject<(() => void) | null>;
  initialBody?: readonly NodeJSON[];
  onAttach?: (files: File[]) => void;
  onCancel?: () => void;
  onDraftChange?: (body: readonly NodeJSON[] | null) => void;
  onInteractionChange?: (blocked: boolean) => void;
  skipUnchangedSubmit?: boolean;
  takeBufferedInput?: () => Readonly<{ submit: boolean; text: string }> | null;
  variant?: 'card' | 'inline';
}) {
  const hostEditor = useEditor();
  const currentUser = useUser(hostEditor.userId);
  const userDirectory = useUserDirectory();
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const commentEditor = useCreateEditor(
    {
      initialValue: initialBody
        ? fitCommentBody(initialBody, {
            from: hostEditor,
            to: getCommentComposerSchemaEditor(),
          })
        : createCommentValue(),
      plugins: CommentComposerPlugins,
    },
    []
  );
  const [canSubmit, setCanSubmit] = React.useState(() =>
    Boolean(normalizeBody(valueOf(commentEditor).children))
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
  const [shiftEnterGuard] = React.useState(createShiftEnterReplayGuard);
  const shiftEnterVersionRef = React.useRef<number | null>(null);
  const [focusRestoreTick, setFocusRestoreTick] = React.useState(0);
  const [focused, setFocused] = React.useState(autoFocus);
  const [mentionMenuOpen, setMentionMenuOpen] = React.useState(false);

  useIsomorphicLayoutEffect(() => {
    draftChangeRef.current = onDraftChange;
    interactionChangeRef.current = onInteractionChange;
  }, [onDraftChange, onInteractionChange]);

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
      if (!selectionOf(tx)) {
        caretInto(tx, tx.state.doc.size(), undefined, -1);
      }
      insertEditorText(tx, text);
    });
    focusEditor(commentEditor);
  };
  const applyBufferedInput = (text: string, shouldSubmit: boolean) => {
    const currentChildren = valueOf(commentEditor).children;
    const lines = text.split('\n');

    if (normalizeBody(currentChildren)) {
      commentEditor.update(
        (tx) => {
          caretInto(tx, tx.state.doc.size(), undefined, -1);
          lines.forEach((line, index) => {
            if (index > 0) tx.run(InsertBreak, { soft: false });
            if (line.length > 0) insertEditorText(tx, line);
          });
        },
        { save: false }
      );
    } else {
      const nextChildren = lines.map((line) => ({
        children: [{ text: line }],
        type: 'paragraph',
      }));
      commentEditor.update(
        (tx) => {
          replace(tx, 0, tx.state.doc.size(), undefined, nextChildren);
          caretInto(tx, tx.state.doc.size(), undefined, -1);
        },
        { save: false }
      );
    }

    dirtyRef.current = true;
    const nextBody = normalizeBody(valueOf(commentEditor).children);
    const nextCanSubmit = Boolean(nextBody);
    setCanSubmit(nextCanSubmit);
    draftChangeRef.current?.(nextBody);
    reportInteraction(nextCanSubmit || submitting.current);
    if (shouldSubmit && nextCanSubmit) {
      queueMicrotask(() => {
        if (!unmountedRef.current) void submitRef.current();
      });
    }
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
    const rawBody = normalizeBody(valueOf(commentEditor).children);
    if (!rawBody) return;
    const nextBody = autolinkCommentBody(rawBody);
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
          commentEditor.update(
            (tx) => {
              replace(
                tx,
                0,
                tx.state.doc.size(),
                undefined,
                createCommentValue()
              );
              select(tx, null);
            },
            { save: false }
          );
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
          : Boolean(normalizeBody(valueOf(commentEditor).children))
      );
    }
  };
  const submitRef = React.useRef(submit);
  useIsomorphicLayoutEffect(() => {
    submitRef.current = submit;
  });

  React.useEffect(
    () =>
      onDocumentChange(commentEditor, (value, receipt) => {
        if (
          receipt.dirty.length === 0 ||
          resetting.current ||
          unmountedRef.current
        ) {
          return;
        }
        dirtyRef.current = true;
        const nextBody = normalizeBody(value.children);
        const nextCanSubmit = Boolean(nextBody);
        setCanSubmit(nextCanSubmit);
        draftChangeRef.current?.(nextBody);
        reportInteraction(nextCanSubmit || submitting.current);
      }),
    [commentEditor, reportInteraction]
  );

  const guardComposingKey = (event: React.KeyboardEvent) => {
    if (!isComposingKeyEvent(event, commentEditor)) return false;
    if (event.key === 'Escape') {
      event.stopPropagation();
      event.nativeEvent.stopPropagation();
    }
    return true;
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
      aria-readonly={saving ? 'true' : undefined}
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
      onClick={(event) => {
        const sel = event.currentTarget.ownerDocument.getSelection();
        if (sel?.anchorNode === event.currentTarget && !saving) {
          focusEditor(commentEditor);
        }
      }}
      onFocus={() => {
        if (!saving && !selectionOf(commentEditor)) {
          commentEditor.update(
            (tx) => {
              caretInto(tx, tx.state.doc.size(), undefined, -1);
            },
            { save: false }
          );
        }
      }}
      onKeyDown={(event) => {
        if (guardComposingKey(event)) return;
        if (event.key === 'Enter' && event.shiftKey) {
          shiftEnterVersionRef.current = commentEditor.state.version;
        }
        if (shiftEnterGuard.onKeyDown(event)) {
          event.preventDefault();
          if (commentEditor.state.version === shiftEnterVersionRef.current) {
            commentEditor.update((tx) => {
              tx.run(InsertBreak, { soft: false });
            });
          }
          return;
        }
        if (event.key === 'Escape' && onCancel && !submitting.current) {
          event.preventDefault();
          event.stopPropagation();
          cancel();
          return;
        }
        if (event.key === 'Enter' && !event.shiftKey) {
          event.preventDefault();
          void submit();
        }
      }}
      placeholder={placeholder}
      readOnly={saving}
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
          shiftEnterGuard.reset();
          setFocused(false);
        }
      }}
      onFocus={() => setFocused(true)}
      onKeyDown={(event) => {
        if (guardComposingKey(event)) return;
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
        event.stopPropagation();
        event.nativeEvent.stopPropagation();
        cancel();
      }}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="relative flex min-w-0 grow flex-col gap-1">
        <EditorRoot editor={commentEditor} readOnly={saving}>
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
                <AvatarFallback
                  className="text-xs font-medium"
                  style={getAuthorAvatarStyle(
                    hostEditor.userId,
                    hostEditor.userId
                  )}
                >
                  {variant === 'inline'
                    ? getUserInitials(currentUser?.name).slice(0, 1)
                    : getUserInitials(currentUser?.name)}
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
                              <AvatarFallback
                                className="text-xs font-medium"
                                style={getAuthorAvatarStyle(
                                  user.id,
                                  hostEditor.userId
                                )}
                              >
                                {getUserInitials(user.name).slice(0, 1)}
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
              <div className="flex shrink-0 items-center gap-1">
                {onCancel && canSubmit && (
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
                )}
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
            </div>
          )}
          <CommentFocusRestorer
            autoFocus={autoFocus}
            focusRef={focusRef}
            formRef={formRef}
            onBufferedInput={applyBufferedInput}
            restoreTick={focusRestoreTick}
            takeBufferedInput={takeBufferedInput}
          />
        </EditorRoot>
        {failure && <CommentError message={failure} />}
      </div>
    </form>
  );
}
