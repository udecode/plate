'use client';

import {
  autoUpdate,
  flip,
  FloatingPortal,
  offset,
  shift,
  useFloating,
} from '@floating-ui/react';
import { CheckIcon, MessageSquareTextIcon, XIcon } from 'lucide-react';
import { RangeApi } from 'platejs';
import {
  AUTHORED_COLOR_COUNT,
  type AuthoredChangeGroup,
  AuthoredPlugin,
  suggestionColorOf,
} from 'platejs/authored';
import { AuthoredReactPlugin, useActiveAuthored } from 'platejs/authored/react';
import { CommentsPlugin } from 'platejs/comments/react';
import { isLockRefusal } from 'platejs/lock';
import {
  type EditableSiblingProps,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
} from 'platejs/react';
import { isSyncRefusal } from 'platejs/sync';
import { useSyncApi, useSyncStatus } from 'platejs/sync/react';
import * as React from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';

const escapeCssString = (value: string) =>
  Array.from(value)
    .map((character) => {
      const code = character.codePointAt(0) ?? 0;

      if (character === '"' || character === '\\') return `\\${character}`;
      if (code < 0x20 || code === 0x7f) return `\\${code.toString(16)} `;

      return character;
    })
    .join('');

const slotColor = (slot: number) => `var(--editor-suggestion-${slot + 1})`;

const tint = (color: string, percent: number) =>
  `color-mix(in oklab, ${color} ${percent}%, var(--background))`;

const restingDeclarations = (slot: number) => {
  const color = slotColor(slot);

  return `--suggestion-bg:${tint(color, 14)};--suggestion-fg:${color};--suggestion-hover:${tint(color, 22)};`;
};

const activeDeclarations = (slot: number) => {
  const color = slotColor(slot);
  const hover = tint(color, 22);

  return `--suggestion-bg:${hover};--suggestion-fg:color-mix(in oklab, ${color} 72%, var(--foreground));--suggestion-hover:${hover};`;
};

function SuggestionColorStyles({ editableRef }: EditableSiblingProps) {
  const scopeId = React.useId();
  const { activeId } = useActiveAuthored();
  // The active change's card, read again after each review commit, so the
  // active rule follows the card through a merge or a new oldest change.
  const activeCard = useEditorSelector((editor) => {
    const card = activeId
      ? editor.plugin(AuthoredPlugin).read.groupOf(activeId)
      : null;

    return card
      ? {
          color: suggestionColorOf(card.authorId, { userId: editor.userId }),
          id: card.id,
        }
      : null;
  });

  React.useLayoutEffect(() => {
    const root = editableRef.current;
    if (!root) return undefined;

    root.setAttribute('data-editor-suggestion-scope', scopeId);

    return () => {
      if (root.getAttribute('data-editor-suggestion-scope') === scopeId) {
        root.removeAttribute('data-editor-suggestion-scope');
      }
    };
  }, [editableRef, scopeId]);

  const scope = `[data-editor-suggestion-scope="${escapeCssString(scopeId)}"]`;
  const rules = [
    `${scope} :where([data-editor-authored-change]){${restingDeclarations(0)}}`,
    ...Array.from(
      { length: AUTHORED_COLOR_COUNT },
      (_, slot) =>
        `${scope} [data-editor-authored-color="${slot}"]{${restingDeclarations(slot)}}`
    ),
    activeCard
      ? `${scope} [data-editor-authored-change][data-editor-authored-groups~="${escapeCssString(
          activeCard.id
        )}"]{${activeDeclarations(activeCard.color)}}`
      : '',
  ];

  return (
    <style
      data-editor-suggestion-active={activeId ?? undefined}
      data-editor-suggestion-colors=""
    >
      {rules.join('')}
    </style>
  );
}

const refusedPlaces = new Intl.ListFormat('en');

function vetoMessage(reasons: readonly string[]) {
  return reasons.length > 0
    ? `Suggesting is off in ${refusedPlaces.format(reasons)} for now. Switch to Editing to change them.`
    : 'Suggesting cannot record this change yet. Switch to Editing to make it.';
}

function SuggestionRefusals() {
  const editor = useEditor();

  React.useEffect(() => {
    const authored = editor.plugin(AuthoredPlugin);

    return authored.api.subscribeRefusals((refusal) => {
      const view = authored.read.view();
      const unrecorded =
        'intent' in view && view.intent === 'edit'
          ? 'Editing cannot record this change next to a pending suggestion yet. Accept or reject that suggestion first.'
          : refusal.message ||
            'Suggesting cannot record this change yet. Switch to Editing to make it.';

      toast.error(
        refusal.code === 'veto'
          ? vetoMessage(refusal.reasons)
          : refusal.code === 'generated-values'
            ? 'Suggesting is off in this editor.'
            : unrecorded,
        { id: 'suggestion-refusal' }
      );
    });
  }, [editor]);

  return null;
}

type RuntimeEditor = ReturnType<typeof useEditor>;

const HOVER_INTENT_DELAY_MS = 250;
const HOVER_LEAVE_DELAY_MS = 250;
// A pointer must travel this far before a typing or click suppression lifts,
// so the jitter of a resting hand never reopens the pill.
const HOVER_RESUME_DISTANCE_PX = 4;
const HOVER_SPAN_SELECTOR =
  '[data-editor-authored-change][data-editor-authored-groups]';
const MODIFIER_KEYS = new Set([
  'Alt',
  'AltGraph',
  'CapsLock',
  'Control',
  'Fn',
  'Hyper',
  'Meta',
  'OS',
  'Shift',
  'Super',
]);

type HoverTarget = Readonly<{
  groupId: string;
  span: HTMLElement;
  x: number;
  y: number;
}>;

const reviewCardSelector = (groupId: string) =>
  `[data-suggestion-review="${escapeCssString(groupId)}"]`;

const isReviewCardOpen = (ownerDocument: Document, groupId: string) =>
  Boolean(ownerDocument.querySelector(reviewCardSelector(groupId)));

// A wrapped suggestion has one rect per line; anchoring to the line under the
// pointer keeps the pill above the hovered word instead of the whole span.
const rectNearPointer = ({ span, x, y }: HoverTarget) => {
  let nearest: DOMRect | null = null;
  let nearestDistance = Number.POSITIVE_INFINITY;

  for (const rect of span.getClientRects()) {
    if (rect.width === 0 && rect.height === 0) continue;
    const dx = Math.max(rect.left - x, 0, x - rect.right);
    const dy = Math.max(rect.top - y, 0, y - rect.bottom);
    const distance = dx * dx + dy * dy;

    if (distance < nearestDistance) {
      nearest = rect;
      nearestDistance = distance;
    }
  }

  return nearest ?? span.getBoundingClientRect();
};

// A decision closes each conversation whose suggestion it settled, including
// related suggestions decided alongside. Resolving keeps the messages, and a
// failed resolve must not undo the decision.
const watchSuggestionThreads = (editor: RuntimeEditor) => {
  const comments = editor.plugin(CommentsPlugin);
  const pending = comments.installed
    ? comments.api.getThreads().flatMap(({ id, resolution, target }) => {
        if (resolution !== null || target.type !== 'change') return [];
        const attachment = comments.api.attachment(id);
        return attachment?.type === 'change' && attachment.status === 'pending'
          ? [id]
          : [];
      })
    : [];

  return () => {
    for (const id of pending) {
      const attachment = comments.api.attachment(id);
      if (attachment?.type === 'change' && attachment.status !== 'pending') {
        void Promise.resolve()
          .then(() => comments.api.resolve(id, { history: 'skip' }))
          .catch(() => undefined);
      }
    }
  };
};

const focusReviewComposer = (ownerDocument: Document, groupId: string) => {
  const view = ownerDocument.defaultView;
  if (!view) return;

  // The review card mounts after the active id commits; give it two frames.
  let attempts = 2;
  const tryFocus = () => {
    const composer = ownerDocument
      .querySelector(reviewCardSelector(groupId))
      ?.querySelector<HTMLElement>('[aria-label="Comment on suggestion"]');

    if (composer) {
      composer.focus();
      return;
    }
    attempts -= 1;
    if (attempts > 0) view.requestAnimationFrame(tryFocus);
  };

  view.requestAnimationFrame(tryFocus);
};

function SuggestionHoverPill({
  group,
  onClose,
  onPointerEnter,
  onPointerLeave,
  onPointerMove,
  target,
}: {
  group: AuthoredChangeGroup;
  onClose: () => void;
  onPointerEnter: () => void;
  onPointerLeave: () => void;
  onPointerMove: () => void;
  target: HoverTarget;
}) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const { activeId, setActiveId } = useActiveAuthored();
  const commentsInstalled = editor.plugin(CommentsPlugin).installed;
  const syncApi = useSyncApi(editor);
  const syncStatus = useSyncStatus(syncApi ? editor : null);
  const syncOpening = syncApi !== null && syncStatus.connection === 'opening';
  const syncDecideDenied = syncApi !== null && syncStatus.decide === false;
  const isOwnGroup =
    editor.userId !== undefined && group.authorId === editor.userId;
  const canAccept = !readOnly && !syncOpening && !syncDecideDenied;
  const canReject =
    !readOnly && !syncOpening && (!syncDecideDenied || isOwnGroup);
  const groupKey = `${group.id}:${group.revision}`;
  const [blockedState, setBlockedState] = React.useState<{
    groupKey: string;
    related: readonly string[];
  } | null>(null);
  const relatedIds =
    blockedState?.groupKey === groupKey ? blockedState.related : [];
  const allRelatedOwned = useEditorSelector(
    (current) => {
      if (!syncDecideDenied || relatedIds.length === 0) return true;
      const { read } = current.plugin(AuthoredPlugin);

      return relatedIds.every((id) => {
        const change = read.change(id);

        return (
          change !== null &&
          current.userId !== undefined &&
          change.authorId === current.userId
        );
      });
    },
    { dependsOn: ['document', 'authored'] }
  );
  const canRejectRelated = canReject && (!syncDecideDenied || allRelatedOwned);

  const [floating, setFloating] = React.useState<HTMLElement | null>(null);
  const { floatingStyles, isPositioned, refs } = useFloating({
    elements: { floating },
    middleware: [offset(6), flip({ padding: 8 }), shift({ padding: 8 })],
    open: true,
    placement: 'top',
    strategy: 'fixed',
    whileElementsMounted: autoUpdate,
  });

  React.useLayoutEffect(() => {
    refs.setPositionReference({
      contextElement: target.span,
      getBoundingClientRect: () => rectNearPointer(target),
    });
  }, [refs, target]);

  const decide = (
    action: 'accept' | 'reject',
    related: readonly string[] = []
  ) => {
    const authored = editor.plugin(AuthoredPlugin);
    const relatedChanges = related.flatMap((id) => {
      const change = authored.read.change(id);
      return change ? [change] : [];
    });
    const resolveSettledThreads = watchSuggestionThreads(editor);
    const groupChanges =
      action === 'reject' && syncDecideDenied && isOwnGroup
        ? (authored.read.groupMembers(group.id)?.flatMap((member) => {
            const change = authored.read.change(member.id);

            return change ? [change] : [];
          }) ?? [])
        : [];
    const withdrawChanges = [...groupChanges, ...relatedChanges];
    const shouldWithdrawOwn =
      action === 'reject' &&
      syncDecideDenied &&
      isOwnGroup &&
      groupChanges.length > 0 &&
      withdrawChanges.every((change) => change.authorId === editor.userId);

    const outcome = editor.update.result((tx) =>
      shouldWithdrawOwn
        ? tx.plugin(AuthoredPlugin).withdraw(withdrawChanges)
        : tx
            .plugin(AuthoredPlugin)
            .decide([
              { action, groups: [group] },
              ...(relatedChanges.length > 0
                ? [{ action, changes: relatedChanges }]
                : []),
            ])
    );

    if (outcome.status === 'refused') {
      const { refusal } = outcome;

      toast.error(
        isSyncRefusal(refusal) && refusal.reason === 'sync-decide-denied'
          ? 'Your room permission does not allow accepting or rejecting other authors’ suggestions.'
          : isLockRefusal(refusal)
            ? 'This suggestion is inside a locked block. Unlock the block to accept or reject it.'
            : 'This suggestion could not be decided right now.',
        { id: 'suggestion-decision' }
      );
      return;
    }

    const result = outcome.value;

    switch (result.status) {
      case 'applied':
      case 'unchanged': {
        resolveSettledThreads();
        if (activeId && !authored.read.groupOf(activeId)) setActiveId(null);
        onClose();
        return;
      }
      case 'blocked': {
        if (result.with.length > 0) {
          setBlockedState({ groupKey, related: result.with });
        }
        return;
      }
      case 'invalid': {
        toast.error('This decision would leave the document invalid.', {
          id: 'suggestion-decision',
        });
        return;
      }
      case 'stale': {
        toast.error(
          'This suggestion changed. Review it again before deciding.',
          { id: 'suggestion-decision' }
        );
        return;
      }
      default: {
        const unsupportedStatus: never = result;

        throw new Error(
          `Unsupported authored result: ${String(unsupportedStatus)}`
        );
      }
    }
  };

  const comment = () => {
    onClose();
    setActiveId(group.id);
    focusReviewComposer(target.span.ownerDocument, group.id);
  };

  return (
    <FloatingPortal root={target.span.ownerDocument.body}>
      <div
        ref={setFloating}
        aria-label="Suggestion quick actions"
        className="z-50 flex items-center gap-0.5 rounded-md border border-border/80 bg-popover/95 p-0.5 text-popover-foreground shadow-md backdrop-blur-xs print:hidden"
        data-slot="suggestion-hover-pill"
        data-state="open"
        data-suggestion-hover-group={group.id}
        onPointerEnter={onPointerEnter}
        onPointerLeave={onPointerLeave}
        onPointerMove={onPointerMove}
        role="toolbar"
        style={{
          ...floatingStyles,
          visibility: isPositioned ? undefined : 'hidden',
        }}
      >
        {relatedIds.length > 0 ? (
          <>
            <span
              className="px-1.5 text-xs whitespace-nowrap text-muted-foreground"
              role="alert"
            >
              Affects {relatedIds.length} related
            </span>
            <Button
              className="h-6 px-2 text-xs"
              data-ink-passthrough=""
              disabled={!canAccept}
              onClick={() => decide('accept', relatedIds)}
              onMouseDown={(event) => event.preventDefault()}
              size="xs"
              variant="ghost"
            >
              Accept related
            </Button>
            <Button
              className="h-6 px-2 text-xs"
              data-ink-passthrough=""
              disabled={!canRejectRelated}
              onClick={() => decide('reject', relatedIds)}
              onMouseDown={(event) => event.preventDefault()}
              size="xs"
              variant="ghost"
            >
              Reject related
            </Button>
          </>
        ) : (
          <>
            <Button
              aria-label="Accept suggestion"
              className="size-6 p-1 text-muted-foreground hover:bg-emerald-500/10 hover:text-emerald-700 dark:hover:text-emerald-400"
              data-ink-passthrough=""
              disabled={!canAccept}
              onClick={() => decide('accept')}
              onMouseDown={(event) => event.preventDefault()}
              size="icon-xs"
              title="Accept suggestion"
              variant="ghost"
            >
              <CheckIcon className="size-3.5" />
            </Button>
            <Button
              aria-label="Reject suggestion"
              className="size-6 p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
              data-ink-passthrough=""
              disabled={!canReject}
              onClick={() => decide('reject')}
              onMouseDown={(event) => event.preventDefault()}
              size="icon-xs"
              title="Reject suggestion"
              variant="ghost"
            >
              <XIcon className="size-3.5" />
            </Button>
            {commentsInstalled && (
              <>
                <span aria-hidden className="mx-0.5 h-3.5 w-px bg-border" />
                <Button
                  aria-label="Comment on suggestion"
                  className="size-6 p-1 text-muted-foreground hover:text-foreground"
                  data-ink-passthrough=""
                  onClick={comment}
                  size="icon-xs"
                  title="Comment on suggestion"
                  variant="ghost"
                >
                  <MessageSquareTextIcon className="size-3.5" />
                </Button>
              </>
            )}
          </>
        )}
      </div>
    </FloatingPortal>
  );
}

/**
 * Hover quick actions for pending suggestions: rests on a suggested span for
 * 250ms to show Accept, Reject and (with comments) Comment above it. Typing,
 * selecting, clicking, scrolling, viewing and an open review card all keep it
 * away.
 */
export function SuggestionHoverActions({
  editableRef,
  enabled = true,
}: EditableSiblingProps & { enabled?: boolean }) {
  const readOnly = useEditorReadOnly();
  const { activeId } = useActiveAuthored();
  const quiet = useEditorSelector(
    (editor) => {
      const authored = editor.plugin(AuthoredPlugin);
      const selection = editor.read.selection();

      return (
        (authored.installed && 'preview' in authored.read.view()) ||
        (!!selection && RangeApi.isExpanded(selection))
      );
    },
    { dependsOn: ['selection', 'authored'] }
  );
  const active = enabled && !readOnly && !quiet;
  const [target, setTarget] = React.useState<HoverTarget | null>(null);
  const group = useEditorSelector(
    (editor) =>
      target
        ? editor.plugin(AuthoredPlugin).read.groupOf(target.groupId)
        : null,
    { dependsOn: ['document', 'authored'] }
  );
  const targetRef = React.useRef(target);
  const intentRef = React.useRef<{
    target: HoverTarget;
    timer: ReturnType<typeof setTimeout>;
  } | null>(null);
  const leaveTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(
    null
  );
  const pointerInPillRef = React.useRef(false);
  // Where the pointer was when typing or a click hid the pill; null when the
  // pill may open again.
  const suppressedAtRef = React.useRef<{ x: number; y: number } | null>(null);
  const lastPointerRef = React.useRef({ x: 0, y: 0 });

  const cancelIntent = React.useCallback(() => {
    if (!intentRef.current) return;
    clearTimeout(intentRef.current.timer);
    intentRef.current = null;
  }, []);
  const cancelLeave = React.useCallback(() => {
    if (leaveTimerRef.current === null) return;
    clearTimeout(leaveTimerRef.current);
    leaveTimerRef.current = null;
  }, []);
  const show = React.useCallback((next: HoverTarget | null) => {
    targetRef.current = next;
    setTarget(next);
  }, []);
  const close = React.useCallback(() => {
    pointerInPillRef.current = false;
    cancelIntent();
    cancelLeave();
    show(null);
  }, [cancelIntent, cancelLeave, show]);
  const scheduleLeave = React.useCallback(() => {
    if (
      pointerInPillRef.current ||
      leaveTimerRef.current !== null ||
      !targetRef.current
    ) {
      return;
    }
    leaveTimerRef.current = setTimeout(() => {
      leaveTimerRef.current = null;
      show(null);
    }, HOVER_LEAVE_DELAY_MS);
  }, [show]);
  const enterPill = React.useCallback(() => {
    pointerInPillRef.current = true;
    cancelLeave();
  }, [cancelLeave]);
  const leavePill = React.useCallback(() => {
    pointerInPillRef.current = false;
    scheduleLeave();
  }, [scheduleLeave]);
  const scheduleIntent = React.useEffectEvent((next: HoverTarget) => {
    cancelIntent();
    const intent = {
      target: next,
      timer: setTimeout(() => {
        if (intentRef.current !== intent) return;
        intentRef.current = null;
        const hovered = intent.target;
        if (
          !hovered.span.isConnected ||
          isReviewCardOpen(hovered.span.ownerDocument, hovered.groupId)
        ) {
          return;
        }
        show(hovered);
      }, HOVER_INTENT_DELAY_MS),
    };
    intentRef.current = intent;
  });

  // A review card opened for this change (click, keyboard, or another
  // control) owns its actions, so the pill steps aside once it mounts.
  React.useEffect(() => {
    if (!target) return undefined;
    const { groupId, span } = target;
    const { ownerDocument } = span;
    const view = ownerDocument.defaultView;
    const frame = view?.requestAnimationFrame(() => {
      if (isReviewCardOpen(ownerDocument, groupId)) close();
    });

    return () => {
      if (frame !== undefined) view?.cancelAnimationFrame(frame);
    };
  }, [activeId, close, target]);

  React.useEffect(() => {
    const root = editableRef.current;
    if (!active || !root) return undefined;
    const { ownerDocument } = root;
    const view = ownerDocument.defaultView;

    const suppress = () => {
      suppressedAtRef.current = { ...lastPointerRef.current };
      close();
    };
    const leaveSpans = (event?: PointerEvent) => {
      cancelIntent();
      const ElementCtor = view?.Element ?? Element;
      if (
        event?.relatedTarget instanceof ElementCtor &&
        event.relatedTarget.closest('[data-slot="suggestion-hover-pill"]')
      ) {
        return;
      }
      scheduleLeave();
    };
    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType === 'touch' || event.buttons !== 0) return;
      const x = event.clientX;
      const y = event.clientY;
      lastPointerRef.current = { x, y };

      const suppressedAt = suppressedAtRef.current;
      if (suppressedAt) {
        if (
          Math.hypot(x - suppressedAt.x, y - suppressedAt.y) <=
          HOVER_RESUME_DISTANCE_PX
        ) {
          return;
        }
        suppressedAtRef.current = null;
      }
      if (ownerDocument.getSelection()?.isCollapsed === false) {
        close();
        return;
      }

      const ElementCtor = view?.Element ?? Element;
      const span =
        event.target instanceof ElementCtor
          ? event.target.closest<HTMLElement>(HOVER_SPAN_SELECTOR)
          : null;
      const groupId =
        span && root.contains(span)
          ? span
              .getAttribute('data-editor-authored-groups')
              ?.trim()
              .split(/\s+/)[0]
          : undefined;

      if (!span || !groupId) {
        leaveSpans();
        return;
      }

      cancelLeave();
      const open = targetRef.current;
      if (open?.groupId === groupId && open.span.isConnected) {
        cancelIntent();
        if (isReviewCardOpen(ownerDocument, groupId)) close();
        return;
      }

      const next = { groupId, span, x, y };
      const pending = intentRef.current;
      if (pending?.target.groupId === groupId) {
        pending.target = next;
        return;
      }

      scheduleIntent(next);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      // Escape is not a modifier, so it dismisses here too.
      if (!MODIFIER_KEYS.has(event.key)) suppress();
    };
    const onDocumentKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && targetRef.current) close();
    };
    const onScroll = () => {
      if (targetRef.current || intentRef.current) close();
    };

    root.addEventListener('pointermove', onPointerMove);
    root.addEventListener('pointerleave', leaveSpans);
    root.addEventListener('pointerdown', suppress);
    root.addEventListener('keydown', onKeyDown);
    root.addEventListener('beforeinput', suppress);
    root.addEventListener('compositionstart', suppress);
    ownerDocument.addEventListener('keydown', onDocumentKeyDown);
    view?.addEventListener('scroll', onScroll, {
      capture: true,
      passive: true,
    });

    return () => {
      root.removeEventListener('pointermove', onPointerMove);
      root.removeEventListener('pointerleave', leaveSpans);
      root.removeEventListener('pointerdown', suppress);
      root.removeEventListener('keydown', onKeyDown);
      root.removeEventListener('beforeinput', suppress);
      root.removeEventListener('compositionstart', suppress);
      ownerDocument.removeEventListener('keydown', onDocumentKeyDown);
      view?.removeEventListener('scroll', onScroll, { capture: true });
      close();
    };
  }, [active, cancelIntent, cancelLeave, close, editableRef, scheduleLeave]);

  if (!active || !target || !group) return null;

  return (
    <SuggestionHoverPill
      key={group.id}
      group={group}
      onClose={close}
      onPointerEnter={enterPill}
      onPointerLeave={leavePill}
      onPointerMove={enterPill}
      target={target}
    />
  );
}

// Deletions read as muted strikethrough and insertions carry the author tint,
// so adjacent replaced and inserted words never fuse into one colored run.
const SUGGESTED_TEXT =
  '[&_[data-editor-node=text][data-editor-authored-change]:not([data-editor-authored-kind~=delete])]:bg-[var(--suggestion-bg,color-mix(in_oklab,var(--editor-suggestion-1)_14%,var(--background)))] [&_[data-editor-node=text][data-editor-authored-change]:not([data-editor-authored-kind~=delete])]:text-[var(--suggestion-fg,var(--editor-suggestion-1))] [&_[data-editor-node=text][data-editor-authored-change]:not([data-editor-authored-kind~=delete]):hover]:bg-[var(--suggestion-hover,color-mix(in_oklab,var(--editor-suggestion-1)_22%,var(--background)))] [&_[data-editor-node=text][data-editor-authored-kind~=insert]:not([data-editor-authored-kind~=delete])]:rounded-xs [&_[data-editor-node=text][data-editor-authored-kind~=insert]:not([data-editor-authored-kind~=delete])]:underline [&_[data-editor-node=text][data-editor-authored-kind~=insert]:not([data-editor-authored-kind~=delete])]:decoration-2 [&_[data-editor-node=text][data-editor-authored-kind~=insert]:not([data-editor-authored-kind~=delete])]:underline-offset-2 [&_[data-editor-node=text][data-editor-authored-kind~=delete]]:bg-transparent [&_[data-editor-node=text][data-editor-authored-kind~=delete]]:text-muted-foreground [&_[data-editor-node=text][data-editor-authored-kind~=delete]]:line-through [&_[data-editor-node=text][data-editor-authored-kind~=delete]]:decoration-muted-foreground/70 [&_[data-editor-node=text][data-editor-authored-kind~=delete]:hover]:bg-muted/60';
const CHANGED_BLOCK_BAR =
  '[&_[data-editor-node=element][data-editor-authored-change]:not([data-editor-inline])]:after:pointer-events-none [&_[data-editor-node=element][data-editor-authored-change]:not([data-editor-inline])]:after:absolute [&_[data-editor-node=element][data-editor-authored-change]:not([data-editor-inline])]:after:inset-y-1 [&_[data-editor-node=element][data-editor-authored-change]:not([data-editor-inline])]:after:-start-7 [&_[data-editor-node=element][data-editor-authored-change]:not([data-editor-inline])]:after:w-0.5 [&_[data-editor-node=element][data-editor-authored-change]:not([data-editor-inline])]:after:rounded-full [&_[data-editor-node=element][data-editor-authored-change]:not([data-editor-inline])]:after:bg-[var(--suggestion-fg,var(--editor-suggestion-1))] [&_[data-editor-node=element][data-editor-authored-change]:not([data-editor-inline])]:after:content-[""]';
const LINE_BREAK_PILCROW =
  '[&_[data-editor-node=element][data-editor-authored-change]:is([data-editor-authored-kind~=split],[data-editor-authored-kind~=join]):not([data-editor-inline])]:after:-start-8 [&_[data-editor-node=element][data-editor-authored-change]:is([data-editor-authored-kind~=split],[data-editor-authored-kind~=join]):not([data-editor-inline])]:after:w-auto [&_[data-editor-node=element][data-editor-authored-change]:is([data-editor-authored-kind~=split],[data-editor-authored-kind~=join]):not([data-editor-inline])]:after:bg-transparent [&_[data-editor-node=element][data-editor-authored-change]:is([data-editor-authored-kind~=split],[data-editor-authored-kind~=join]):not([data-editor-inline])]:after:font-semibold [&_[data-editor-node=element][data-editor-authored-change]:is([data-editor-authored-kind~=split],[data-editor-authored-kind~=join]):not([data-editor-inline])]:after:text-[var(--suggestion-fg,var(--editor-suggestion-1))] [&_[data-editor-node=element][data-editor-authored-change]:is([data-editor-authored-kind~=split],[data-editor-authored-kind~=join]):not([data-editor-inline])]:after:content-["¶"] [&_[data-editor-node=element][data-editor-authored-change][data-editor-authored-kind~=join]:not([data-editor-inline])]:after:line-through';
const WHOLE_TABLE_TINT =
  '[&_:is(td,th):is([data-editor-authored-kind~=insert],[data-editor-authored-kind~=delete])]:bg-[var(--suggestion-bg,color-mix(in_oklab,var(--editor-suggestion-1)_14%,var(--background)))] [&_:is(tr,td,th)[data-editor-node=element]:is([data-editor-authored-kind~=insert],[data-editor-authored-kind~=delete]):not([data-editor-inline],[data-editor-authored-kind~=format])]:after:content-none [&_:is(td,th):is([data-editor-authored-kind~=insert],[data-editor-authored-kind~=delete])_[data-editor-node=element][data-editor-authored-change]:not([data-editor-authored-kind~=split],[data-editor-authored-kind~=join],[data-editor-authored-kind~=format])]:after:content-none';

/**
 * Build the suggestion kit. Hover quick actions are on by default; pass
 * `hoverActions: false` for click-only review.
 */
export function createSuggestionKit({
  hoverActions = true,
}: { hoverActions?: boolean } = {}) {
  function SuggestionSiblings(props: EditableSiblingProps) {
    return (
      <>
        <SuggestionColorStyles {...props} />
        <SuggestionRefusals />
        {hoverActions && <SuggestionHoverActions {...props} />}
      </>
    );
  }

  return [
    AuthoredReactPlugin.configure(() => ({
      render: {
        contentAttributes: {
          className: [
            SUGGESTED_TEXT,
            CHANGED_BLOCK_BAR,
            LINE_BREAK_PILCROW,
            WHOLE_TABLE_TINT,
          ].join(' '),
        },
      },
      slots: { afterEditable: SuggestionSiblings },
    })),
  ];
}

export const SuggestionKit = createSuggestionKit();
