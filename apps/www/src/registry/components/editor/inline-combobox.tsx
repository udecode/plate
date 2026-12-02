'use client';

import {
  FloatingPortal,
  type VirtualElement,
  autoUpdate,
  flip,
  offset,
  shift,
  size,
  useDismiss,
  useFloating,
  useInteractions,
} from '@floating-ui/react';
import { cva } from 'class-variance-authority';
import { cn } from 'cn';
import { SelectionApi } from 'platejs';
import {
  type ComboboxCompletion,
  type ComboboxMatch,
  type UseComboboxOptions,
  type UseComboboxReturn,
  useCombobox,
} from 'platejs/combobox/react';
import {
  useComposedRef,
  useEditor,
  useIsomorphicLayoutEffect,
} from 'platejs/react';
import * as React from 'react';

import { useVisibleAnchor } from '@/registry/hooks/use-visible-anchor';

type AnchorRectCache = {
  editable: HTMLDivElement | null;
  key: string;
  rect: DOMRect;
};

type ComboboxAnchorCache = {
  invalidate: () => void;
  isInvalidated: () => boolean;
  resolve: (
    currentMatch: ComboboxMatch | null,
    fallbackToCache?: boolean
  ) => DOMRect | null;
};

type InlineComboboxContextValue = {
  activeId: string | null;
  anchor: ComboboxAnchorCache;
  box: UseComboboxReturn;
  editableRef: React.RefObject<HTMLDivElement | null>;
  itemCount: number;
  loading: boolean;
  match: ComboboxMatch | null;
  open: boolean;
  registerContent: (node: HTMLDivElement | null) => void;
  registerItem: () => () => void;
  setClipped: React.Dispatch<React.SetStateAction<boolean>>;
  setHasEmpty: (hasEmpty: boolean) => void;
  onOptionPointerMove: (
    id: string,
    event: React.PointerEvent<HTMLDivElement>
  ) => void;
  onUserScroll: () => void;
};

const getShadowRoots = (
  node: Node | null | undefined,
  view: (Window & typeof globalThis) | null | undefined
) => {
  const roots: ShadowRoot[] = [];

  if (!node || !view) return roots;

  let current: Node | null = node;

  while (current) {
    const root: Node = current.getRootNode();

    if (!(root instanceof view.ShadowRoot)) break;

    roots.push(root);
    current = root.host;
  }

  return roots;
};

const isEventInside = (
  event: Event,
  editable: HTMLElement | null,
  listbox: HTMLElement | null
) => {
  const path = event.composedPath();

  if (
    (editable && path.includes(editable)) ||
    (listbox && path.includes(listbox))
  ) {
    return true;
  }

  const view =
    editable?.ownerDocument.defaultView ?? listbox?.ownerDocument.defaultView;
  const NodeCtor = view?.Node ?? globalThis.Node;
  const { target } = event;

  return (
    target instanceof NodeCtor &&
    Boolean(editable?.contains(target) || listbox?.contains(target))
  );
};

const isScrollAffectingEditable = (
  target: EventTarget | null,
  editable: HTMLElement | null
) => {
  if (!editable || !target) return false;

  const { ownerDocument } = editable;
  const view = ownerDocument.defaultView;

  if (
    target === ownerDocument ||
    target === view ||
    target === view?.visualViewport
  ) {
    return true;
  }

  const NodeCtor = view?.Node ?? globalThis.Node;

  if (!(target instanceof NodeCtor)) return false;

  let current: Node | null = editable;

  while (current) {
    if (current === target || target.contains(current)) return true;

    const root: Node = current.getRootNode();

    if (root === target) return true;

    current = view && root instanceof view.ShadowRoot ? root.host : null;
  }

  return false;
};

const createBooleanStore = () => {
  let value = false;
  const listeners = new Set<() => void>();

  return {
    get: () => value,
    set: (next: boolean) => {
      if (value === next) return;

      value = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
  };
};

const subscribeOutsideFocusDismiss = (
  editableRef: React.RefObject<HTMLDivElement | null>,
  listboxRef: React.RefObject<HTMLDivElement | null>,
  onDismiss: () => void
) => {
  const editable = editableRef.current;
  const doc = editable?.ownerDocument ?? document;
  const shadowRoots = getShadowRoots(editable, doc.defaultView);
  const onOutsideEvent = (event: Event) => {
    if (isEventInside(event, editableRef.current, listboxRef.current)) {
      return;
    }

    onDismiss();
  };
  const isIframeDocument = doc !== document;

  doc.addEventListener('focusin', onOutsideEvent);
  for (const shadowRoot of shadowRoots) {
    shadowRoot.addEventListener('focusin', onOutsideEvent);
  }
  if (isIframeDocument) {
    doc.addEventListener('pointerdown', onOutsideEvent, { capture: true });
  }

  return () => {
    doc.removeEventListener('focusin', onOutsideEvent);
    for (const shadowRoot of shadowRoots) {
      shadowRoot.removeEventListener('focusin', onOutsideEvent);
    }
    if (isIframeDocument) {
      doc.removeEventListener('pointerdown', onOutsideEvent, {
        capture: true,
      });
    }
  };
};

const getAnchorKey = (match: ComboboxMatch) =>
  `${SelectionApi.root(match.range) ?? ''}:${match.range.anchor.path.join(',')}:${match.range.anchor.offset}`;

const subscribeEditableViewport = (
  editable: HTMLElement | null,
  onViewportEvent: (event: Event) => void,
  capture = false
) => {
  const view = editable?.ownerDocument.defaultView;

  if (!editable || !view) return undefined;

  const shadowRoots = getShadowRoots(editable, view);
  const handle = (event: Event) => {
    if (
      event.type === 'scroll' &&
      event.target !== event.currentTarget &&
      !isScrollAffectingEditable(event.target, editable)
    ) {
      return;
    }

    onViewportEvent(event);
  };
  const listenerOptions = { capture, passive: true };
  const scrollOptions = { capture: true, passive: true };

  view.addEventListener('resize', handle, listenerOptions);
  view.addEventListener('scroll', handle, scrollOptions);
  for (const shadowRoot of shadowRoots) {
    shadowRoot.addEventListener('scroll', handle, scrollOptions);
  }
  view.visualViewport?.addEventListener('resize', handle, listenerOptions);
  view.visualViewport?.addEventListener('scroll', handle, listenerOptions);

  return () => {
    view.removeEventListener('resize', handle, capture);
    view.removeEventListener('scroll', handle, true);
    for (const shadowRoot of shadowRoots) {
      shadowRoot.removeEventListener('scroll', handle, true);
    }
    view.visualViewport?.removeEventListener('resize', handle, capture);
    view.visualViewport?.removeEventListener('scroll', handle, capture);
  };
};

const useComboboxAnchorCache = ({
  editableRef,
  editor,
  match,
  open,
}: {
  editableRef: React.RefObject<HTMLDivElement | null>;
  editor: ReturnType<typeof useEditor>;
  match: ComboboxMatch | null;
  open: boolean;
}): ComboboxAnchorCache => {
  const anchorKey = match ? getAnchorKey(match) : null;
  const cacheRef = React.useRef<AnchorRectCache | null>(null);
  const invalidatedRef = React.useRef(false);
  const matchRef = React.useRef(match);

  const anchor = React.useMemo<ComboboxAnchorCache>(
    () => ({
      invalidate: () => {
        cacheRef.current = null;
        invalidatedRef.current = true;
      },
      isInvalidated: () => invalidatedRef.current,
      resolve: (currentMatch, fallbackToCache = true) => {
        const editable = editableRef.current;
        const key = currentMatch ? getAnchorKey(currentMatch) : null;

        if (
          cacheRef.current &&
          (cacheRef.current.editable !== editable ||
            cacheRef.current.key !== key)
        ) {
          cacheRef.current = null;
          invalidatedRef.current = false;
        }
        if (!currentMatch || !key) return null;

        const start = currentMatch.range.anchor;
        const liveRect = editor.api.dom.resolveRangeRect({
          anchor: start,
          focus: start,
        });

        if (liveRect) {
          cacheRef.current = { editable, key, rect: liveRect };

          return liveRect;
        }

        return fallbackToCache && cacheRef.current?.key === key
          ? cacheRef.current.rect
          : null;
      },
    }),
    [editableRef, editor]
  );

  React.useLayoutEffect(() => {
    matchRef.current = match;
    if (!open) invalidatedRef.current = false;
  });

  React.useLayoutEffect(() => {
    anchor.resolve(matchRef.current, false);
  }, [anchor, anchorKey]);

  React.useEffect(() => {
    if (open || !anchorKey) return undefined;

    return subscribeEditableViewport(editableRef.current, () => {
      cacheRef.current = null;
      anchor.resolve(matchRef.current, false);
    });
  }, [anchor, anchorKey, editableRef, open]);

  return anchor;
};

const InlineComboboxContext =
  React.createContext<InlineComboboxContextValue | null>(null);

const useInlineComboboxContext = () => {
  const context = React.useContext(InlineComboboxContext);

  if (!context) {
    throw new Error('Inline combobox components require InlineCombobox');
  }

  return context;
};

/** The text typed after the trigger, or `''` when no trigger is active. */
const useInlineComboboxQuery = () =>
  useInlineComboboxContext().match?.query ?? '';

type RankedOption = {
  label: string;
  group?: string;
  keywords?: readonly string[];
};

type Word = {
  folded: string;
  nonAscii: boolean;
  raw: string;
};

const COMBINING_MARKS = /\p{M}+/gu;
const NON_ASCII = /[^\p{ASCII}]/u;

const collator = new Intl.Collator(undefined, {
  sensitivity: 'base',
  usage: 'search',
});

const foldWord = (word: string) =>
  word.normalize('NFD').replace(COMBINING_MARKS, '').toUpperCase();

const toWords = (text: string): Word[] =>
  text
    .trim()
    .split(/\s+/)
    .map((raw) => {
      const nonAscii = NON_ASCII.test(raw);

      return {
        folded: nonAscii ? foldWord(raw) : raw.toUpperCase(),
        nonAscii,
        raw,
      };
    });

const sameWord = (a: Word, b: Word) =>
  (a.folded.length > 0 && a.folded === b.folded) ||
  ((a.nonAscii || b.nonAscii) && collator.compare(a.raw, b.raw) === 0);

const startsWithWord = (candidate: Word, query: Word) =>
  (query.folded.length > 0 && candidate.folded.startsWith(query.folded)) ||
  ((candidate.nonAscii || query.nonAscii) &&
    collator.compare(candidate.raw.slice(0, query.raw.length), query.raw) ===
      0);

const sameWords = (textWords: readonly Word[], queryWords: readonly Word[]) =>
  textWords.length === queryWords.length &&
  queryWords.every((word, i) => sameWord(textWords[i], word));

const startsWithWords = (
  textWords: readonly Word[],
  queryWords: readonly Word[]
) => {
  const last = queryWords.length - 1;

  return queryWords.every((word, i) => {
    const textWord = textWords[i];

    return (
      textWord !== undefined &&
      (i === last ? startsWithWord(textWord, word) : sameWord(textWord, word))
    );
  });
};

const matchesWords = (
  textWords: readonly Word[],
  queryWords: readonly Word[]
) => {
  const last = queryWords.length - 1;

  return queryWords.every((word, i) =>
    textWords.some((textWord) =>
      i === last ? startsWithWord(textWord, word) : sameWord(textWord, word)
    )
  );
};

const matchBand = (
  { group, keywords = [], label }: RankedOption,
  queryWords: readonly Word[]
) => {
  const labelWords = toWords(label);

  if (sameWords(labelWords, queryWords)) return 0;

  const keywordWords = keywords.map(toWords);

  if (keywordWords.some((words) => sameWords(words, queryWords))) return 0;
  if (matchesWords(labelWords, queryWords)) {
    return startsWithWords(labelWords, queryWords) ? 1 : 2;
  }
  if (keywordWords.some((words) => matchesWords(words, queryWords))) return 3;

  return group !== undefined && matchesWords(toWords(group), queryWords)
    ? 3
    : null;
};

/**
 * The options `query` keeps, best match first: the label or a keyword equals
 * the query, then the label starts with it, then a later word of the label
 * does, then a keyword or the group does. Equal matches keep the given order,
 * and a blank query keeps every option.
 */
const rankOptions = <T extends RankedOption>(
  options: readonly T[],
  query: string
): T[] => {
  const search = query.trim();

  if (!search) return [...options];

  const words = toWords(search);

  return options
    .flatMap((option) => {
      const band = matchBand(option, words);

      return band === null ? [] : [{ band, option }];
    })
    .sort((a, b) => a.band - b.band)
    .map(({ option }) => option);
};

// The popup's DOM holds the option order, because `rankOptions` can reorder
// already-mounted keyed items on any query without remounting them.
const getOptions = (contentElement: HTMLElement | null) =>
  Array.from(
    contentElement?.querySelectorAll<HTMLElement>(
      '[role="option"]:not([aria-disabled="true"])'
    ) ?? []
  );

const InlineCombobox = ({
  children,
  editableRef,
  hideWhenNoValue = false,
  label,
  loading = false,
  maxQueryLength,
  onKeyDown: onKeyDownProp,
  queryPattern,
  trigger,
  triggerPreviousCharPattern,
  triggerQuery,
}: {
  children: React.ReactNode;
  editableRef: UseComboboxOptions['editableRef'];
  trigger: UseComboboxOptions['trigger'];
  hideWhenNoValue?: boolean;
  label?: UseComboboxOptions['label'];
  /** Options are still loading: Enter and Tab do nothing. */
  loading?: boolean;
  maxQueryLength?: UseComboboxOptions['maxQueryLength'];
  /** Runs before the default list key handler; return true to claim the key (e.g. Escape to pop a submenu). */
  onKeyDown?: UseComboboxOptions['onKeyDown'];
  queryPattern?: UseComboboxOptions['queryPattern'];
  triggerPreviousCharPattern?: UseComboboxOptions['triggerPreviousCharPattern'];
  triggerQuery?: UseComboboxOptions['triggerQuery'];
}) => {
  const [items, setItems] = React.useState({ count: 0, version: 0 });
  const [contentVersion, setContentVersion] = React.useState(0);
  const [hasEmpty, setHasEmpty] = React.useState(false);
  const [activeId, setActiveId] = React.useState<string | null>(null);
  const activeIdRef = React.useRef<string | null>(null);
  const contentRef = React.useRef<HTMLDivElement | null>(null);
  const followFirstOption = React.useRef(true);
  const lastPointer = React.useRef<{ x: number; y: number } | null>(null);
  const prevQuery = React.useRef('');

  const registerItem = React.useCallback(() => {
    setItems((prev) => ({ count: prev.count + 1, version: prev.version + 1 }));

    return () => {
      setItems((prev) => ({
        count: Math.max(0, prev.count - 1),
        version: prev.version + 1,
      }));
    };
  }, []);

  const registerContent = React.useCallback((node: HTMLDivElement | null) => {
    contentRef.current = node;
    if (node) setContentVersion((version) => version + 1);
  }, []);

  const onUserScroll = React.useCallback(() => {
    followFirstOption.current = false;
  }, []);

  const setActiveOptionId = React.useCallback((nextId: string | null) => {
    if (activeIdRef.current !== nextId) {
      activeIdRef.current = nextId;
      setActiveId(nextId);
    }
  }, []);

  const activateOption = React.useCallback(
    (option: HTMLElement, scroll: boolean) => {
      setActiveOptionId(option.id);
      if (scroll) {
        option.scrollIntoView({
          block: 'nearest',
          inline: 'nearest',
        });
      }
    },
    [setActiveOptionId]
  );

  const onOptionPointerMove = React.useCallback(
    (id: string, event: React.PointerEvent<HTMLDivElement>) => {
      if (!id || event.pointerType === 'touch') return;

      const prev = lastPointer.current;

      if (prev && prev.x === event.clientX && prev.y === event.clientY) {
        return;
      }

      lastPointer.current = { x: event.clientX, y: event.clientY };
      followFirstOption.current = false;
      activateOption(event.currentTarget, false);
    },
    [activateOption]
  );

  const onKeyDown = React.useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (onKeyDownProp?.(event)) return true;
      if (loading) {
        return event.key === 'Enter' || event.key === 'Tab';
      }

      const options = getOptions(contentRef.current);

      if (options.length === 0) return false;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        const index = options.findIndex(
          (option) => option.id === activeIdRef.current
        );
        const next =
          event.key === 'ArrowDown'
            ? (options[index + 1] ?? options[0])
            : (options[index - 1] ?? options.at(-1));

        followFirstOption.current = false;
        if (next) activateOption(next, true);

        return true;
      }
      if (event.key !== 'Enter' && event.key !== 'Tab') return false;

      (
        options.find((option) => option.id === activeIdRef.current) ??
        options[0]
      ).click();

      return true;
    },
    [activateOption, loading, onKeyDownProp]
  );

  const editor = useEditor();
  const box = useCombobox({
    editableRef,
    label,
    maxQueryLength,
    onKeyDown,
    queryPattern,
    trigger,
    triggerPreviousCharPattern,
    triggerQuery,
  });
  const { dismiss, match, syncPopup } = box;
  const query = match?.query ?? '';
  const active = !!match && (!hideWhenNoValue || query.length > 0);
  const open = active && (items.count > 0 || hasEmpty);
  const [clipped, setClipped] = React.useState(false);
  const [prevOpen, setPrevOpen] = React.useState(open);

  if (open !== prevOpen) {
    setPrevOpen(open);
    if (!open && clipped) {
      setClipped(false);
    }
  }

  const visibleOpen = open && !clipped;
  const effectiveActiveId = visibleOpen ? activeId : null;
  const anchor = useComboboxAnchorCache({ editableRef, editor, match, open });

  React.useLayoutEffect(() => {
    syncPopup({ activeOptionId: effectiveActiveId, open: visibleOpen });
  }, [effectiveActiveId, syncPopup, visibleOpen]);

  React.useLayoutEffect(() => {
    const queryChanged = prevQuery.current !== query;

    prevQuery.current = query;

    if (!open) {
      setActiveOptionId(null);
      followFirstOption.current = true;
      lastPointer.current = null;
      contentRef.current?.scrollTo({ top: 0 });

      return;
    }
    if (queryChanged) {
      followFirstOption.current = true;
    }

    const options = getOptions(contentRef.current);
    const first = options[0];

    if (!first) {
      setActiveOptionId(null);

      return;
    }

    const id = activeIdRef.current;

    if (!id) {
      activateOption(first, false);
    } else if (id === first.id) {
      if (queryChanged) activateOption(first, true);
    } else if (
      followFirstOption.current ||
      !options.some((option) => option.id === id)
    ) {
      activateOption(first, true);
    }
  }, [activateOption, items.version, open, query, setActiveOptionId]);

  const trailingSpace =
    !!match && !match.composing && !loading && /\s$/.test(query);

  React.useEffect(() => {
    if (!trailingSpace) return;

    const content = contentRef.current;

    if (!content) return;
    if (getOptions(content).length === 0) dismiss();
  }, [contentVersion, dismiss, items.version, query, trailingSpace]);

  const contextValue = React.useMemo<InlineComboboxContextValue>(
    () => ({
      activeId: effectiveActiveId,
      anchor,
      box,
      editableRef,
      itemCount: items.count,
      loading,
      match,
      onOptionPointerMove,
      onUserScroll,
      open,
      registerContent,
      registerItem,
      setClipped,
      setHasEmpty,
    }),
    [
      anchor,
      box,
      editableRef,
      effectiveActiveId,
      items.count,
      loading,
      match,
      onOptionPointerMove,
      onUserScroll,
      open,
      registerContent,
      registerItem,
    ]
  );

  return (
    <InlineComboboxContext value={contextValue}>
      {active ? children : null}
    </InlineComboboxContext>
  );
};

const noAnchorRect = () => false;

const InlineComboboxContent = ({
  className,
  onMouseDown,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) => {
  const editor = useEditor();
  const {
    anchor: anchorCache,
    box,
    editableRef,
    loading,
    match,
    onUserScroll,
    open,
    registerContent,
    setClipped,
  } = useInlineComboboxContext();
  const listboxRef = React.useRef<HTMLDivElement | null>(null);
  const matchRef = React.useRef(match);
  const openRef = React.useRef(open);
  const updateRef = React.useRef<() => void>(() => {});
  const hasAnchorRectStore = React.useMemo(() => createBooleanStore(), []);
  const hasAnchorRect = React.useSyncExternalStore(
    hasAnchorRectStore.subscribe,
    hasAnchorRectStore.get,
    noAnchorRect
  );

  React.useLayoutEffect(() => {
    matchRef.current = match;
    openRef.current = open;
    if (!open) hasAnchorRectStore.set(false);
  });

  // Register before `useFloating` so scroll/resize invalidate the cached rect
  // before Floating UI's `autoUpdate` calls `getBoundingClientRect`.
  useIsomorphicLayoutEffect(() => {
    if (!open) return undefined;

    const editable = editableRef.current;
    const viewport = editable?.ownerDocument.defaultView?.visualViewport;

    return subscribeEditableViewport(
      editable,
      (event) => {
        anchorCache.invalidate();
        if (viewport && event.type === 'resize' && event.target === viewport) {
          updateRef.current();
        }
      },
      true
    );
  }, [anchorCache, editableRef, open]);

  const measureAnchor = React.useCallback((): readonly DOMRectReadOnly[] => {
    if (!openRef.current) return [];

    const rect = anchorCache.resolve(matchRef.current, true);

    hasAnchorRectStore.set(Boolean(rect));

    return rect ? [rect] : [];
  }, [anchorCache, hasAnchorRectStore]);

  // Keep unmeasured first-open ticks logically open (parked off-screen) while
  // scroll-invalidated null ticks flip `clipped` so Enter stops activating.
  const keepUnmeasuredShown = React.useCallback(
    () => !hasAnchorRectStore.get() && !anchorCache.isInvalidated(),
    [anchorCache, hasAnchorRectStore]
  );

  const { anchor, hidden: clipped } = useVisibleAnchor({
    editableRef,
    keepShown: keepUnmeasuredShown,
    measure: open ? measureAnchor : null,
  });

  useIsomorphicLayoutEffect(() => {
    setClipped(clipped);
  }, [clipped, setClipped]);

  const { context, floatingStyles, isPositioned, refs, update } =
    useFloating<VirtualElement>({
      middleware: [
        offset(0),
        flip(),
        shift({ padding: 8 }),
        size({
          apply({ availableHeight, elements }) {
            elements.floating.style.setProperty(
              '--popover-available-height',
              `${Math.max(0, availableHeight)}px`
            );
          },
          padding: 8,
        }),
      ],
      open,
      placement: 'bottom-start',
      whileElementsMounted: autoUpdate,
      onOpenChange: (nextOpen) => {
        if (!nextOpen) box.dismiss();
      },
    });

  useIsomorphicLayoutEffect(() => {
    updateRef.current = update;
    refs.setPositionReference(anchor);
  }, [anchor, refs, update]);

  React.useLayoutEffect(() => {
    if (open) update();
  }, [match, open, update]);

  React.useEffect(() => {
    if (!open || hasAnchorRect) return undefined;

    const editable = editableRef.current;
    const view = editable?.ownerDocument.defaultView ?? window;
    let frame = 0;
    let attempts = 0;
    const maxAttempts = 10;

    const recover = () => {
      if (
        !refs.floating.current ||
        !anchorCache.resolve(matchRef.current, false)
      ) {
        return false;
      }

      update();

      return true;
    };

    const retry = () => {
      if (recover()) return;

      attempts += 1;
      if (attempts < maxAttempts) {
        frame = view.requestAnimationFrame(retry);
      }
    };

    frame = view.requestAnimationFrame(retry);

    const MutationObserverCtor =
      view.MutationObserver ?? globalThis.MutationObserver;
    const observer =
      editable && MutationObserverCtor
        ? new MutationObserverCtor(() => {
            recover();
          })
        : null;

    if (editable) {
      observer?.observe(editable, {
        characterData: true,
        childList: true,
        subtree: true,
      });
    }

    const unsubscribe = editor.subscribeCommit(() => {
      recover();
    });

    return () => {
      view.cancelAnimationFrame(frame);
      observer?.disconnect();
      unsubscribe();
    };
  }, [anchorCache, editableRef, editor, hasAnchorRect, open, refs, update]);

  React.useEffect(() => {
    if (!open) return undefined;

    return subscribeOutsideFocusDismiss(editableRef, listboxRef, box.dismiss);
  }, [box, editableRef, open]);

  const [listboxElement, setListboxElement] =
    React.useState<HTMLDivElement | null>(null);
  const onUserScrollRef = React.useRef(onUserScroll);

  React.useLayoutEffect(() => {
    onUserScrollRef.current = onUserScroll;
  });

  React.useEffect(() => {
    if (!listboxElement) return undefined;

    const options = { capture: true, passive: true };
    const handleScroll = () => onUserScrollRef.current();

    listboxElement.addEventListener('wheel', handleScroll, options);
    listboxElement.addEventListener('touchmove', handleScroll, options);

    return () => {
      listboxElement.removeEventListener('wheel', handleScroll, options);
      listboxElement.removeEventListener('touchmove', handleScroll, options);
    };
  }, [listboxElement]);

  const dismissInteraction = useDismiss(context, {
    escapeKey: false,
    outsidePress: (event) =>
      !isEventInside(event, editableRef.current, listboxRef.current),
  });
  const { getFloatingProps } = useInteractions([dismissInteraction]);
  const floatingRef = useComposedRef(refs.setFloating);
  const setListboxRef = React.useCallback(
    (node: HTMLDivElement | null) => {
      listboxRef.current = node;
      setListboxElement(node);
      registerContent(node);
    },
    [registerContent]
  );

  const isAnchored = open && isPositioned && hasAnchorRect;

  const [portalRoot, setPortalRoot] = React.useState<HTMLElement | undefined>(
    undefined
  );

  React.useLayoutEffect(() => {
    setPortalRoot(editableRef.current?.ownerDocument.body ?? undefined);
  }, [editableRef, open]);

  return (
    <FloatingPortal preserveTabOrder={false} root={portalRoot}>
      <div
        ref={floatingRef}
        className={cn(
          'z-500 print:hidden',
          clipped && 'transition-none **:transition-none!'
        )}
        hidden={!open}
        style={{
          ...floatingStyles,
          minWidth: 'max-content',
          pointerEvents: clipped ? 'none' : undefined,
          transform: isAnchored
            ? floatingStyles.transform
            : 'translate(0, -200%)',
          visibility: clipped ? 'hidden' : undefined,
        }}
        {...getFloatingProps()}
      >
        <div
          {...props}
          id={box.listboxId}
          ref={setListboxRef}
          aria-busy={loading || undefined}
          className={cn(
            'cn-command cn-command-list cn-menu-target cn-menu-translucent max-h-[min(--spacing(72),var(--popover-available-height,--spacing(72)))] w-[300px] overflow-x-hidden overflow-y-auto shadow-md',
            className
          )}
          data-loading={loading ? 'true' : undefined}
          role="listbox"
          tabIndex={-1}
          // Keep the editor focused unless an IME is composing: the blur ends it.
          onMouseDown={(event) => {
            if (!match?.composing) event.preventDefault();
            onMouseDown?.(event);
          }}
        />
      </div>
    </FloatingPortal>
  );
};

const comboboxItemVariants = cva(
  'cn-command-item mx-1 h-auto min-h-7 cursor-pointer py-1 text-foreground transition-colors data-[active-item=true]:bg-accent data-[active-item=true]:text-accent-foreground'
);

const InlineComboboxItem = ({
  className,
  complete = true,
  focusEditor = true,
  id: providedId,
  onClick,
  onPointerMove,
  onSelect,
  ...props
}: Omit<React.HTMLAttributes<HTMLDivElement>, 'onSelect'> & {
  /**
   * When false, clicking or pressing Enter invokes `onClick` without deleting
   * the trigger/query or closing the combobox (for submenu drill-down or
   * deferred anchor-backed actions). Defaults to `true`.
   */
  complete?: boolean;
  focusEditor?: boolean;
  /** Insert the completion. Return false to refuse and keep the query. */
  onSelect?: ComboboxCompletion;
}) => {
  const editor = useEditor();
  const generatedId = React.useId();
  const id = providedId ?? generatedId;
  const { activeId, box, match, onOptionPointerMove, registerItem } =
    useInlineComboboxContext();
  const hasMatch = Boolean(match);

  React.useLayoutEffect(() => {
    if (!hasMatch) return undefined;

    return registerItem();
  }, [hasMatch, id, registerItem]);

  if (!match) return null;

  const isActive = activeId === id;

  return (
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events -- Keyboard selection stays on the combobox editor root via aria-activedescendant.
    <div
      {...props}
      id={id}
      aria-selected={isActive}
      className={cn(comboboxItemVariants(), className)}
      data-active-item={isActive ? 'true' : undefined}
      role="option"
      tabIndex={-1}
      onClick={(event) => {
        if (complete) {
          if (!box.complete(match, (tx) => onSelect?.(tx))) return;
          if (focusEditor) editor.api.dom.focus();
        }
        onClick?.(event);
      }}
      onPointerMove={(event) => {
        onOptionPointerMove(id, event);
        onPointerMove?.(event);
      }}
    />
  );
};

const InlineComboboxEmpty = ({
  children,
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) => {
  const { itemCount, setHasEmpty } = useInlineComboboxContext();

  React.useLayoutEffect(() => {
    setHasEmpty(true);

    return () => {
      setHasEmpty(false);
    };
  }, [setHasEmpty]);

  if (itemCount > 0) return null;

  return (
    <div className={cn('cn-command-empty', className)} {...props}>
      {children}
    </div>
  );
};

type InlineComboboxGroupContextValue = {
  labelId: string;
  setHasLabel: (hasLabel: boolean) => void;
};

const InlineComboboxGroupContext =
  React.createContext<InlineComboboxGroupContextValue | null>(null);

function InlineComboboxGroup({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  const labelId = React.useId();
  const [hasLabel, setHasLabel] = React.useState(false);
  const value = React.useMemo(() => ({ labelId, setHasLabel }), [labelId]);

  return (
    <InlineComboboxGroupContext value={value}>
      <div
        {...props}
        aria-labelledby={hasLabel ? labelId : undefined}
        className={cn(
          'cn-command-group hidden space-y-0.5 not-last:border-b [&:has([role=option])]:block',
          className
        )}
        role="group"
      />
    </InlineComboboxGroupContext>
  );
}

function InlineComboboxGroupLabel({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  const group = React.useContext(InlineComboboxGroupContext);

  React.useLayoutEffect(() => {
    group?.setHasLabel(true);

    return () => {
      group?.setHasLabel(false);
    };
  }, [group]);

  return (
    <div
      {...props}
      id={group?.labelId}
      className={cn(
        'mt-1.5 mb-2 px-3 font-medium text-muted-foreground text-xs',
        className
      )}
    />
  );
}

const useInlineComboboxMatch = () => useInlineComboboxContext().match;

const useInlineComboboxDismiss = () => useInlineComboboxContext().box.dismiss;

export {
  InlineCombobox,
  InlineComboboxContent,
  InlineComboboxEmpty,
  InlineComboboxGroup,
  InlineComboboxGroupLabel,
  InlineComboboxItem,
  rankOptions,
  useInlineComboboxDismiss,
  useInlineComboboxMatch,
  useInlineComboboxQuery,
};
