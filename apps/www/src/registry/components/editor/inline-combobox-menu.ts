import { ends, span } from 'platejs';
import { resolveRangeRect } from 'platejs/dom';
import {
  type ComboboxMatch,
  type Editor,
  useEditor,
  type UseComboboxOptions,
  type UseComboboxReturn,
} from 'platejs/react';
import * as React from 'react';

import { listen } from '@/registry/components/editor/keyboard-bar';

/** How far a mouse has to go before it takes the active option from the keys. */
const POINTER_MOVE_DELTA_PX = 4;

type Live = Pick<UseComboboxReturn, 'dismiss' | 'syncPopup'> & {
  /** The trigger is there, and it may show a list. */
  isActive: boolean;
  isLoading: boolean;
  /** The query ends with a space, so text that matches nothing is only text. */
  isProse: boolean;
};

/**
 * The state of one list. Its options are React children that register
 * themselves, and the DOM holds their order, because `rankOptions` can reorder
 * mounted options on any query.
 */
export function createComboboxMenu() {
  const items = new Set<{ id: string; value?: string }>();
  const listeners = new Set<() => void>();
  let live: Live | null = null;
  let list: HTMLElement | null = null;
  let activeId: string | null = null;
  let hasEmpty = false;
  let isBusy = false;
  let isClipped = false;
  let isOpen = false;
  let isQueued = false;
  let followsFirst = true;
  let pointer: { x: number; y: number } | null = null;
  // A resting or jittering mouse cannot take the active option back from the
  // keyboard until it really moves.
  let isPointerLocked = true;

  const options = () => [
    ...(list?.querySelectorAll<HTMLElement>(
      '[role="option"]:not([aria-disabled="true"])'
    ) ?? []),
  ];
  const publish = () => {
    isOpen = !!live?.isActive && (items.size > 0 || hasEmpty);
    if (!isOpen) isClipped = false;

    const isShown = isOpen && !isClipped;
    const active = isShown && [...items].find(({ id }) => id === activeId);
    live?.syncPopup({
      activeOptionId: isShown ? activeId : null,
      activeValue: (active && active.value) || null,
      busy: live.isLoading || isBusy,
      hasOptions: items.size > 0,
      open: isShown,
    });
    for (const listener of listeners) listener();
  };
  const activate = (option: HTMLElement | null, scroll = false) => {
    if (activeId !== (option?.id ?? null)) {
      activeId = option?.id ?? null;
      publish();
    }
    if (scroll) option?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };
  const sync = (queryChanged: boolean) => {
    isQueued = false;
    publish();
    if (!isOpen) {
      activate(null);
      followsFirst = true;
      isPointerLocked = true;
      pointer = null;
      list?.scrollTo({ top: 0 });
      return;
    }
    followsFirst ||= queryChanged;

    const all = options();
    const [first = null] = all;
    const isKnown = all.some(({ id }) => id === activeId);
    if (!first || !activeId) activate(first);
    else if (first.id === activeId) activate(first, queryChanged);
    else if (followsFirst || !isKnown) activate(first, true);
  };
  const dismissProse = () => {
    const isWaiting = isBusy || list?.getAttribute('aria-busy') === 'true';
    if (live?.isProse && list && !isWaiting && !options().length) {
      live.dismiss();
    }
  };
  /** Options that mount or go together settle once. */
  const queue = () => {
    if (isQueued) return;
    isQueued = true;
    queueMicrotask(() => {
      if (isQueued) sync(false);
      dismissProse();
    });
  };

  return {
    dismissProse,
    getActiveId: () => activeId,
    getCount: () => items.size,
    isOpen: () => isOpen,
    onKeyDown: ({ key }: { key: string }, isLoading: boolean) => {
      const isPick = key === 'Enter' || key === 'Tab';
      if (isLoading || list?.getAttribute('aria-busy') === 'true') {
        return isPick;
      }

      const all = options();
      const at = all.findIndex(({ id }) => id === activeId);
      if (!all.length) return false;
      if (key === 'ArrowDown' || key === 'ArrowUp') {
        followsFirst = false;
        isPointerLocked = true;
        const above = at > 0 ? at - 1 : all.length - 1;
        const next = key === 'ArrowDown' ? (at + 1) % all.length : above;
        activate(all[next], true);
      } else if (isPick) (all[at] ?? all[0]).click();
      else return false;

      return true;
    },
    onPointerMove: (event: React.PointerEvent<HTMLElement>) => {
      if (event.pointerType === 'touch') return;

      const { clientX: x, clientY: y } = event;
      const from = pointer;
      pointer ??= { x, y };
      // The first move only tells where a resting mouse is, and content that
      // scrolls under a still one sends moves in place.
      const distance = from ? Math.hypot(x - from.x, y - from.y) : 0;
      if (distance === 0) return;
      if (isPointerLocked && distance < POINTER_MOVE_DELTA_PX) return;

      isPointerLocked = false;
      pointer = { x, y };
      followsFirst = false;
      activate(event.currentTarget);
    },
    onUserScroll: () => {
      followsFirst = false;
    },
    register: (item: { id: string; value?: string }) => {
      items.add(item);
      queue();

      return () => {
        items.delete(item);
        queue();
      };
    },
    setBusy: (next: boolean) => {
      if (isBusy === next) return;
      isBusy = next;
      if (next) publish();
      else queue();
    },
    setClipped: (next: boolean) => {
      isClipped = next;
      publish();
    },
    setEmpty: (next: boolean) => {
      hasEmpty = next;
      queue();
    },
    setList: (next: HTMLElement | null) => {
      list = next;
      if (next && live?.isProse) queue();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    update: (next: Live, queryChanged: boolean) => {
      live = next;
      sync(queryChanged);
    },
  };
}
export type ComboboxMenu = ReturnType<typeof createComboboxMenu>;

/** The box of the trigger. It keeps the last one while a block renders again, until the page moves. */
function createTriggerAnchor(
  editor: Editor,
  live: Readonly<{
    editableRef: UseComboboxOptions['editableRef'];
    match: ComboboxMatch | null;
  }>
) {
  let last: DOMRect | null = null;

  return {
    get contextElement() {
      return live.editableRef.current ?? undefined;
    },
    getBoundingClientRect: () => {
      if (!live.match) return null;
      const { from, root, to } = ends(live.match.range);
      // A caret still has a box where its block has none, so the character goes first.
      const triggerRect =
        resolveRangeRect(editor, span(from, Math.min(from + 1, to), root)) ??
        resolveRangeRect(editor, span(from, from, root));
      const endRect =
        to > from
          ? (resolveRangeRect(editor, span(Math.max(from, to - 1), to, root)) ??
            resolveRangeRect(editor, span(to, to, root)))
          : null;
      const now =
        triggerRect && endRect && endRect.bottom > triggerRect.bottom + 2
          ? DOMRectReadOnly.fromRect({
              height: endRect.bottom - triggerRect.top,
              width: Math.max(
                triggerRect.width,
                endRect.right - triggerRect.left
              ),
              x: triggerRect.left,
              y: triggerRect.top,
            })
          : (triggerRect ?? endRect);
      if (now && (now.height || now.width || now.top || now.left)) last = now;

      return last;
    },
    invalidate: () => {
      last = null;
    },
  };
}

export function useTriggerAnchor(
  editableRef: UseComboboxOptions['editableRef'],
  match: ComboboxMatch | null,
  menu: ComboboxMenu
) {
  const editor = useEditor();
  const range = match && ends(match.range);
  const key = range && `${range.root ?? ''}:${range.from}`;
  const [live] = React.useState(() => ({ editableRef, match }));
  React.useInsertionEffect(() => {
    Object.assign(live, { editableRef, match });
  });

  const anchor = React.useMemo(() => {
    void key;
    return createTriggerAnchor(editor, live);
  }, [editor, key, live]);

  // The first query can come while its block renders, so the box of the trigger is read before.
  React.useLayoutEffect(() => {
    anchor.getBoundingClientRect();
  }, [anchor]);
  React.useEffect(() => {
    const editable = editableRef.current;
    if (!key || !editable) return undefined;

    const refresh = () => {
      if (menu.isOpen()) return;
      anchor.invalidate();
      anchor.getBoundingClientRect();
    };
    const roots = [editable.ownerDocument.defaultView, editable.getRootNode()];

    return listen(roots, 'resize scroll', refresh, {
      capture: true,
      passive: true,
    });
  }, [anchor, editableRef, key, menu]);

  return anchor;
}
