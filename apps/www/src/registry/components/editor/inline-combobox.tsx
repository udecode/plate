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
  useEditableClip,
  useEditor,
  useEditorEditableElement,
  useIsomorphicLayoutEffect,
} from 'platejs/react';
import * as React from 'react';

type AnchorRectCache = {
  editable: HTMLDivElement | null;
  key: string;
  rect: DOMRect;
};

type InlineComboboxContextValue = {
  activeId: string | null;
  anchorKey: string | null;
  anchorRectCacheRef: React.RefObject<AnchorRectCache | null>;
  box: UseComboboxReturn;
  clipped: boolean;
  editableRef: React.RefObject<HTMLDivElement | null>;
  invalidatedByScrollRef: React.RefObject<boolean>;
  itemCount: number;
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

const collator = new Intl.Collator(undefined, {
  sensitivity: 'base',
  usage: 'search',
});

const sameText = (a: string, b: string) => collator.compare(a, b) === 0;

const toWords = (text: string) => text.trim().split(/\s+/);

const sameWords = (text: string, words: readonly string[]) => {
  const textWords = toWords(text);

  return (
    textWords.length === words.length &&
    words.every((word, i) => sameText(textWords[i], word))
  );
};

const startsWithWords = (text: string, words: readonly string[]) => {
  const textWords = toWords(text);
  const last = words.length - 1;

  return words.every((word, i) => {
    const textWord = textWords[i];

    return (
      textWord !== undefined &&
      sameText(i === last ? textWord.slice(0, word.length) : textWord, word)
    );
  });
};

const matchesWords = (text: string, words: readonly string[]) => {
  const textWords = toWords(text);
  const last = words.length - 1;

  return words.every((word, i) =>
    textWords.some((textWord) =>
      sameText(i === last ? textWord.slice(0, word.length) : textWord, word)
    )
  );
};

const matchBand = (
  { group, keywords = [], label }: RankedOption,
  words: readonly string[]
) => {
  if (
    sameWords(label, words) ||
    keywords.some((keyword) => sameWords(keyword, words))
  ) {
    return 0;
  }
  if (matchesWords(label, words)) {
    return startsWithWords(label, words) ? 1 : 2;
  }
  if (keywords.some((keyword) => matchesWords(keyword, words))) return 3;

  return group !== undefined && matchesWords(group, words) ? 3 : null;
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

const EMPTY_RECT = Object.freeze({
  bottom: 0,
  height: 0,
  left: 0,
  right: 0,
  top: 0,
  width: 0,
  x: 0,
  y: 0,
});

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
    [activateOption, loading]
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
  const anchorKey = match
    ? `${SelectionApi.root(match.range) ?? ''}:${match.range.anchor.path.join(',')}:${match.range.anchor.offset}`
    : null;
  const anchorRectCacheRef = React.useRef<AnchorRectCache | null>(null);
  const invalidatedByScrollRef = React.useRef(false);
  const matchAnchorRef = React.useRef(match?.range.anchor ?? null);

  React.useLayoutEffect(() => {
    matchAnchorRef.current = match?.range.anchor ?? null;
    if (!open) invalidatedByScrollRef.current = false;
  });

  React.useLayoutEffect(() => {
    const editable = editableRef.current;

    if (!anchorKey || !matchAnchorRef.current) {
      anchorRectCacheRef.current = null;
      invalidatedByScrollRef.current = false;

      return;
    }
    if (
      anchorRectCacheRef.current?.key !== anchorKey ||
      anchorRectCacheRef.current.editable !== editable
    ) {
      anchorRectCacheRef.current = null;
      invalidatedByScrollRef.current = false;
    }

    const start = matchAnchorRef.current;
    const rect = editor.api.dom.resolveRangeRect({
      anchor: start,
      focus: start,
    });

    if (rect) {
      anchorRectCacheRef.current = { editable, key: anchorKey, rect };
    }
  }, [anchorKey, editableRef, editor]);

  React.useEffect(() => {
    if (open || !anchorKey) return undefined;

    const editable = editableRef.current;
    const view = editable?.ownerDocument.defaultView;

    if (!editable || !view) return undefined;

    const root = editable.getRootNode();
    const shadowRoot = root instanceof view.ShadowRoot ? root : null;
    const syncCache = (event: Event) => {
      if (
        event.type === 'scroll' &&
        event.target !== event.currentTarget &&
        !isScrollAffectingEditable(event.target, editableRef.current)
      ) {
        return;
      }

      const start = matchAnchorRef.current;

      if (!start) {
        anchorRectCacheRef.current = null;

        return;
      }

      const rect = editor.api.dom.resolveRangeRect({
        anchor: start,
        focus: start,
      });

      anchorRectCacheRef.current = rect
        ? { editable: editableRef.current, key: anchorKey, rect }
        : null;
    };

    view.addEventListener('resize', syncCache, { passive: true });
    view.addEventListener('scroll', syncCache, {
      capture: true,
      passive: true,
    });
    shadowRoot?.addEventListener('scroll', syncCache, {
      capture: true,
      passive: true,
    });
    view.visualViewport?.addEventListener('resize', syncCache, {
      passive: true,
    });
    view.visualViewport?.addEventListener('scroll', syncCache, {
      passive: true,
    });

    return () => {
      view.removeEventListener('resize', syncCache);
      view.removeEventListener('scroll', syncCache, { capture: true });
      shadowRoot?.removeEventListener('scroll', syncCache, {
        capture: true,
      });
      view.visualViewport?.removeEventListener('resize', syncCache);
      view.visualViewport?.removeEventListener('scroll', syncCache);
    };
  }, [anchorKey, editableRef, editor, open]);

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
      anchorKey,
      anchorRectCacheRef,
      box,
      clipped,
      editableRef,
      invalidatedByScrollRef,
      itemCount: items.count,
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
      anchorKey,
      box,
      clipped,
      editableRef,
      effectiveActiveId,
      items.count,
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

const InlineComboboxContent = ({
  className,
  onMouseDown,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) => {
  const editor = useEditor();
  const mountedEditable = useEditorEditableElement(editor);
  const {
    anchorKey,
    anchorRectCacheRef,
    box,
    clipped,
    editableRef,
    invalidatedByScrollRef,
    match,
    onUserScroll,
    open,
    registerContent,
    setClipped,
  } = useInlineComboboxContext();
  const clip = useEditableClip({ editableRef });
  const listboxRef = React.useRef<HTMLDivElement | null>(null);
  const [prevOpen, setPrevOpen] = React.useState(open);
  const [hasAnchorRect, setHasAnchorRect] = React.useState(false);
  const [contextVersion, setContextVersion] = React.useState(0);
  const [selfScrolls, setSelfScrolls] = React.useState(false);
  const boundEditableRef = React.useRef<HTMLDivElement | null | undefined>(
    undefined
  );
  const boundContextRef = React.useRef<Element | undefined>(undefined);
  const triggerRebind = React.useCallback(
    () => setContextVersion((version) => version + 1),
    []
  );

  if (open !== prevOpen) {
    setPrevOpen(open);
    if (!open) {
      setHasAnchorRect(false);
    }
  }

  const getAnchorRect = React.useCallback(() => {
    if (!match) return null;

    const start = match.range.anchor;

    return editor.api.dom.resolveRangeRect({ anchor: start, focus: start });
  }, [editor, match]);
  const getAnchorRectRef = React.useRef(getAnchorRect);
  const openRef = React.useRef(open);
  const anchorKeyRef = React.useRef(anchorKey);

  React.useLayoutEffect(() => {
    getAnchorRectRef.current = getAnchorRect;
    openRef.current = open;
    anchorKeyRef.current = anchorKey;
  });

  // Register before `useFloating` so scroll/resize invalidate the cached rect
  // before Floating UI's `autoUpdate` calls `getBoundingClientRect`.
  useIsomorphicLayoutEffect(() => {
    if (!open) return undefined;

    const editable = editableRef.current;
    const view = editable?.ownerDocument.defaultView;

    if (!editable || !view) return undefined;

    const root = editable.getRootNode();
    const shadowRoot = root instanceof view.ShadowRoot ? root : null;
    const onInvalidate = (event: Event) => {
      if (
        event.type === 'scroll' &&
        event.target !== event.currentTarget &&
        !isScrollAffectingEditable(event.target, editableRef.current)
      ) {
        return;
      }

      anchorRectCacheRef.current = null;
      invalidatedByScrollRef.current = true;
    };

    view.addEventListener('resize', onInvalidate, {
      capture: true,
      passive: true,
    });
    view.addEventListener('scroll', onInvalidate, {
      capture: true,
      passive: true,
    });
    shadowRoot?.addEventListener('scroll', onInvalidate, {
      capture: true,
      passive: true,
    });
    view.visualViewport?.addEventListener('resize', onInvalidate, {
      capture: true,
      passive: true,
    });
    view.visualViewport?.addEventListener('scroll', onInvalidate, {
      capture: true,
      passive: true,
    });

    return () => {
      view.removeEventListener('resize', onInvalidate, { capture: true });
      view.removeEventListener('scroll', onInvalidate, { capture: true });
      shadowRoot?.removeEventListener('scroll', onInvalidate, {
        capture: true,
      });
      view.visualViewport?.removeEventListener('resize', onInvalidate, {
        capture: true,
      });
      view.visualViewport?.removeEventListener('scroll', onInvalidate, {
        capture: true,
      });
    };
  }, [anchorRectCacheRef, editableRef, invalidatedByScrollRef, open]);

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

  React.useLayoutEffect(() => {
    void contextVersion;
    void mountedEditable;

    const editable = editableRef.current;
    const scrolls =
      !!editable?.isConnected &&
      (selfScrolls ||
        editable.scrollHeight > editable.clientHeight ||
        editable.scrollWidth > editable.clientWidth);
    const contextElement = editable?.isConnected
      ? (scrolls && editable.firstElementChild) || editable
      : undefined;
    let rebindQueued = false;

    boundContextRef.current = contextElement;

    refs.setPositionReference({
      contextElement,
      getBoundingClientRect: () => {
        if (!openRef.current) {
          setClipped((prev) => (prev ? false : prev));

          return EMPTY_RECT;
        }

        const currentEditable = editableRef.current;

        if (
          !rebindQueued &&
          currentEditable?.isConnected &&
          (!contextElement ||
            !contextElement.isConnected ||
            (contextElement !== currentEditable &&
              contextElement !== currentEditable.firstElementChild))
        ) {
          rebindQueued = true;
          triggerRebind();
        }

        const liveRect = getAnchorRectRef.current();
        const cached =
          !liveRect &&
          anchorKeyRef.current &&
          anchorRectCacheRef.current?.key === anchorKeyRef.current &&
          anchorRectCacheRef.current.editable === currentEditable
            ? anchorRectCacheRef.current.rect
            : null;
        const rect = liveRect ?? cached;

        if (rect) {
          if (liveRect && anchorKeyRef.current) {
            anchorRectCacheRef.current = {
              editable: currentEditable,
              key: anchorKeyRef.current,
              rect: liveRect,
            };
          }

          const [visible] = clip([rect]);
          const nextClipped = !visible;

          if (visible) {
            invalidatedByScrollRef.current = false;
          }

          setHasAnchorRect((prev) => (prev ? prev : true));
          setClipped((prev) => (prev === nextClipped ? prev : nextClipped));

          return rect;
        }

        setHasAnchorRect((prev) => (prev ? false : prev));
        if (invalidatedByScrollRef.current) {
          setClipped((prev) => (prev ? prev : true));
        }

        return EMPTY_RECT;
      },
    });
  }, [
    anchorRectCacheRef,
    clip,
    contextVersion,
    editableRef,
    invalidatedByScrollRef,
    mountedEditable,
    open,
    refs,
    selfScrolls,
    setClipped,
    triggerRebind,
  ]);

  useIsomorphicLayoutEffect(() => {
    const { current } = editableRef;

    if (boundEditableRef.current === undefined) {
      boundEditableRef.current = current;

      return;
    }
    if (current !== boundEditableRef.current) {
      boundEditableRef.current = current;
      anchorRectCacheRef.current = null;
      invalidatedByScrollRef.current = false;
      setSelfScrolls(false);
      triggerRebind();
    }
  });

  React.useEffect(() => {
    if (!open || contextVersion < 0) return undefined;

    void mountedEditable;

    const editable = editableRef.current;
    const boundContext = boundContextRef.current;

    if (!editable?.isConnected || !boundContext) return undefined;

    const onScroll =
      boundContext === editable ? () => setSelfScrolls(true) : null;

    if (onScroll) {
      editable.addEventListener('scroll', onScroll, {
        once: true,
        passive: true,
      });
    }

    const view = editable.ownerDocument.defaultView;
    const observer =
      (boundContext !== editable || selfScrolls) && view?.MutationObserver
        ? new view.MutationObserver(() => {
            const nextContext = editable.firstElementChild ?? editable;

            if (nextContext !== boundContext) {
              triggerRebind();
            }
          })
        : null;

    observer?.observe(editable, { childList: true });

    return () => {
      if (onScroll) editable.removeEventListener('scroll', onScroll);
      observer?.disconnect();
    };
  }, [
    contextVersion,
    editableRef,
    mountedEditable,
    open,
    selfScrolls,
    triggerRebind,
  ]);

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

    const retry = () => {
      if (refs.floating.current && getAnchorRectRef.current()) {
        update();

        return;
      }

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
            if (refs.floating.current && getAnchorRectRef.current()) update();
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
      if (refs.floating.current && getAnchorRectRef.current()) update();
    });

    return () => {
      view.cancelAnimationFrame(frame);
      observer?.disconnect();
      unsubscribe();
    };
  }, [editableRef, editor, hasAnchorRect, open, refs, update]);

  React.useEffect(() => {
    if (!open) return undefined;

    const view = editableRef.current?.ownerDocument.defaultView;
    const viewport = view?.visualViewport;

    if (!viewport) return undefined;

    const onResize = () => {
      anchorRectCacheRef.current = null;
      invalidatedByScrollRef.current = true;
      update();
    };

    viewport.addEventListener('resize', onResize, { passive: true });

    return () => {
      viewport.removeEventListener('resize', onResize);
    };
  }, [anchorRectCacheRef, editableRef, invalidatedByScrollRef, open, update]);

  React.useEffect(() => {
    if (!open) return undefined;

    const editable = editableRef.current;
    const doc = editable?.ownerDocument ?? document;
    const view = doc.defaultView;
    const root = editable?.getRootNode();
    const shadowRoot = view && root instanceof view.ShadowRoot ? root : null;
    const onOutsideEvent = (event: Event) => {
      if (isEventInside(event, editableRef.current, listboxRef.current)) {
        return;
      }

      box.dismiss();
    };
    const isIframeDocument = doc !== document;

    doc.addEventListener('focusin', onOutsideEvent);
    shadowRoot?.addEventListener('focusin', onOutsideEvent);
    if (isIframeDocument) {
      doc.addEventListener('pointerdown', onOutsideEvent, { capture: true });
    }

    return () => {
      doc.removeEventListener('focusin', onOutsideEvent);
      shadowRoot?.removeEventListener('focusin', onOutsideEvent);
      if (isIframeDocument) {
        doc.removeEventListener('pointerdown', onOutsideEvent, {
          capture: true,
        });
      }
    };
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

  const isAnchored = isPositioned && hasAnchorRect;

  return (
    <FloatingPortal preserveTabOrder={false}>
      <div
        ref={floatingRef}
        className={cn(
          'z-500',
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
          className={cn(
            'cn-command cn-command-list cn-menu-target cn-menu-translucent max-h-[min(--spacing(72),var(--popover-available-height,--spacing(72)))] w-[300px] overflow-x-hidden overflow-y-auto shadow-md',
            className
          )}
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
  'cn-command-item mx-1 h-7 cursor-pointer text-foreground transition-colors data-[active-item=true]:bg-accent data-[active-item=true]:text-accent-foreground'
);

const InlineComboboxItem = ({
  className,
  focusEditor = true,
  id: providedId,
  onClick,
  onPointerMove,
  onSelect,
  ...props
}: Omit<React.HTMLAttributes<HTMLDivElement>, 'onSelect'> & {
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
        if (!box.complete(match, (tx) => onSelect?.(tx))) return;
        if (focusEditor) editor.api.dom.focus();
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
          'cn-command-group hidden not-last:border-b [&:has([role=option])]:block',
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

export {
  InlineCombobox,
  InlineComboboxContent,
  InlineComboboxEmpty,
  InlineComboboxGroup,
  InlineComboboxGroupLabel,
  InlineComboboxItem,
  rankOptions,
  useInlineComboboxQuery,
};
