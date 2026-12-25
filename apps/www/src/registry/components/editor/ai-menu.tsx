'use client';

import { cn } from 'cn';
import {
  Album,
  ArrowLeftIcon,
  ArrowUpIcon,
  BadgeHelp,
  Check,
  ChevronRightIcon,
  CopyIcon,
  CornerUpLeft,
  FeatherIcon,
  FileTextIcon,
  LanguagesIcon,
  LightbulbIcon,
  ListEnd,
  ListMinus,
  ListPlus,
  ListTodoIcon,
  MegaphoneIcon,
  MessagesSquareIcon,
  PenLine,
  PencilLine,
  SmileIcon,
  SquareIcon,
  X,
} from 'lucide-react';
import {
  type BasePluginInput,
  type Descendant,
  type ElementNode,
  type NodeKey,
  isElementList,
  isElementNode,
  isTextNode,
  nodeLast,
  nodeText,
  rangeEdges,
  rangeIsExpanded,
  focusEditor,
  getEditableElement,
  nodesBlock,
  nodesGet,
  resolveDOMNode,
  rootsGet,
  scrollEditor,
  selectionGet,
  selectionNodeEntries,
  getPluginStore,
  hasPlugin,
} from 'platejs';
import { type AIDiffSegment, computeAIDraftDiff } from 'platejs/ai';
import {
  type AIDraftActionResult,
  AIPlugin,
  aiAccept,
  aiApply,
  aiReject,
  aiSetError,
  aiStop,
  aiSuggest,
  aiToggleShowChanges,
  aiHide,
} from 'platejs/ai/react';
import { AuthoredPlugin } from 'platejs/authored';
import { CommentsPlugin } from 'platejs/comments/react';
import { isComposingKeyEvent, isHotkey } from 'platejs/dom';
import { MarkdownPlugin, markdownParseSlice } from 'platejs/markdown';
import {
  type Editor,
  useEditor,
  useEditorSelector,
  useFocusedLast,
  useIsomorphicLayoutEffect,
  usePluginStore,
} from 'platejs/react';
import { useSyncApi, useSyncStatus } from 'platejs/sync/react';
import { BaseTablePlugin, tableSelection } from 'platejs/table';
import * as React from 'react';
import { createPortal } from 'react-dom';

import { Button } from '@/components/ui/button';
import {
  AI_MODEL_CATALOG,
  readAISelectionExcerpt,
  resolveAiGatewayModelId,
  useAIConfig,
  useWorkspaceAiHandoff,
} from '@/registry/components/editor/ai-config';
import {
  Command,
  CommandGroup,
  CommandItem,
  CommandList,
  CommandPlainInput,
} from '@/registry/components/editor/command';
import {
  FloatingPopover,
  FloatingPopoverAnchor,
  FloatingPopoverContent,
} from '@/registry/components/editor/floating-popover';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { BaseEditorKit } from '@/registry/components/editor/plugins-static';
import {
  softKeyboardUp,
  useYieldFloatingToolbar,
  watchViewport,
} from '@/registry/components/editor/toolbar-overlay';
import {
  type InlineAIAsk,
  type InlineAIChat,
  type InlineAIIntent,
  InlineAIChatContext,
} from '@/registry/components/editor/use-chat';

import { EditorStatic } from './editor-static';

// How far the draft end sits below the center of the scroll viewport.
const aiPreviewEndOffset = (scrollElement: HTMLElement, draft: HTMLElement) => {
  const target = draft.querySelector<HTMLElement>('[data-editor-ai-end]');
  if (!target) return null;

  const scrollBounds = scrollElement.getBoundingClientRect();
  const targetBounds = target.getBoundingClientRect();

  return (
    targetBounds.top +
    targetBounds.height / 2 -
    (scrollBounds.top + scrollBounds.height / 2)
  );
};

const isScrollableOverflowY = (el: HTMLElement | null): boolean => {
  const view = el?.ownerDocument.defaultView;
  if (!el || !view) return false;

  const { overflowY } = view.getComputedStyle(el);

  return (
    overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay'
  );
};

const resolveAiScrollElement = (
  editor: Editor,
  draft: HTMLElement
): HTMLElement | null => {
  const candidate = scrollEditor(editor);
  if (candidate && isScrollableOverflowY(candidate)) return candidate;

  let node = draft.parentElement;

  while (
    node &&
    node !== draft.ownerDocument.documentElement &&
    node !== draft.ownerDocument.body
  ) {
    if (isScrollableOverflowY(node)) return node;
    node = node.parentElement;
  }

  return candidate;
};

/**
 * Keeps the streaming draft end centered until the reader scrolls away, and
 * resumes once they scroll back within 64px of it. Returns the cleanup.
 */
const followAIPreviewEnd = (editor: Editor, draft: HTMLElement) => {
  const scrollElement = resolveAiScrollElement(editor, draft);
  const Observer = draft.ownerDocument.defaultView?.ResizeObserver;
  if (!scrollElement || !Observer) return undefined;

  let pinned = true;
  // Our own writes fire scroll events too; this tells them apart.
  let writtenTop = scrollElement.scrollTop;
  const nearEnd = () => {
    const offset = aiPreviewEndOffset(scrollElement, draft);
    const atMax =
      scrollElement.scrollHeight -
        scrollElement.scrollTop -
        scrollElement.clientHeight <=
      1;
    const atMin = scrollElement.scrollTop <= 1;

    return (
      offset === null ||
      Math.abs(offset) <= 64 ||
      (atMax && offset > 0) ||
      (atMin && offset < 0)
    );
  };
  // Scrolling up or touching the list hands control to the reader; the scroll
  // or touch end that follows re-pins it near the end.
  const onWheel = (event: WheelEvent) => {
    if (event.deltaY < 0) pinned = false;
  };
  const onTouchMove = () => {
    pinned = false;
  };
  const onTouchEnd = () => {
    pinned = nearEnd();
  };
  const onScroll = () => {
    if (scrollElement.scrollTop !== writtenTop) pinned = nearEnd();
  };
  const syncScroll = () => {
    if (!pinned) return;
    // A user scroll whose event has not arrived yet still wins.
    if (scrollElement.scrollTop !== writtenTop && !nearEnd()) {
      pinned = false;

      return;
    }

    const offset = aiPreviewEndOffset(scrollElement, draft);
    if (offset === null) return;

    scrollElement.scrollTop += offset;
    writtenTop = scrollElement.scrollTop;
  };
  // The draft resizes as it streams. Scrolling from the resize callback reads
  // layout the browser has already computed, rather than forcing it after
  // every render.
  const observer = new Observer(syncScroll);

  observer.observe(draft);
  syncScroll();
  scrollElement.addEventListener('wheel', onWheel, { passive: true });
  scrollElement.addEventListener('touchmove', onTouchMove, { passive: true });
  scrollElement.addEventListener('touchend', onTouchEnd, { passive: true });
  scrollElement.addEventListener('scroll', onScroll, { passive: true });

  return () => {
    observer.disconnect();
    scrollElement.removeEventListener('wheel', onWheel);
    scrollElement.removeEventListener('touchmove', onTouchMove);
    scrollElement.removeEventListener('touchend', onTouchEnd);
    scrollElement.removeEventListener('scroll', onScroll);
  };
};

/**
 * Renders the streaming draft below its anchor block through the host editor
 * with static presentation and inert remote media, so custom schema elements
 * never throw and model-written URLs never load while streaming.
 */
export function AIChatEditor({
  presentation,
}: {
  presentation?: readonly BasePluginInput[];
} = {}) {
  const editor = useEditor();
  const draftRef = React.useRef<HTMLDivElement>(null);
  const endNodeRef = React.useRef<HTMLElement | null>(null);
  const draftNodes = usePluginStore(AIPlugin, 'draftNodes');
  const streaming = usePluginStore(AIPlugin, 'status') === 'streaming';
  const sourceText = usePluginStore(AIPlugin, 'sourceText');
  const showDiff =
    usePluginStore(AIPlugin, 'showChanges') && sourceText.length > 0;
  // Renders the latest draft when rendering falls behind the stream,
  // skipping drafts that were never shown.
  const deferredDraftNodes = React.useDeferredValue(draftNodes);
  const activeDraftNodes = streaming ? deferredDraftNodes : draftNodes;
  const previewPresentation = presentation ?? BaseEditorKit;
  const hasDraft = activeDraftNodes.length > 0;
  const lastEntry = hasDraft
    ? nodeLast({ children: activeDraftNodes, type: '' }, [])
    : null;
  const lastNode = lastEntry?.[0] ?? null;
  const lastPathKey =
    lastEntry && isTextNode(lastNode) && lastNode.text.length > 0
      ? lastEntry[1].join(',')
      : null;

  // Each stream starts pinned; a finished draft never moves the reader.
  React.useEffect(() => {
    const draft = draftRef.current;
    if (!streaming || !draft) return undefined;

    return followAIPreviewEnd(editor, draft);
  }, [editor, streaming]);

  // Marks the exact model-last text node in O(1) without adding a preview-only
  // decoration plugin to the host editor.
  React.useLayoutEffect(() => {
    if (endNodeRef.current) {
      endNodeRef.current.removeAttribute('data-editor-ai-end');
      endNodeRef.current = null;
    }

    const draft = draftRef.current;

    if (!draft || !lastPathKey || showDiff) return undefined;

    const candidate = draft.querySelector<HTMLElement>(
      `[data-editor-node="text"][data-editor-path="${lastPathKey}"][data-editor-root="main"]`
    );
    const target =
      candidate && !candidate.closest('[data-editor-spacer]')
        ? candidate
        : null;

    if (target) {
      target.setAttribute('data-editor-ai-end', '');
      endNodeRef.current = target;
    }

    return () => {
      if (endNodeRef.current) {
        endNodeRef.current.removeAttribute('data-editor-ai-end');
        endNodeRef.current = null;
      }
    };
  }, [activeDraftNodes, lastPathKey, previewPresentation, showDiff]);

  const preview = React.useMemo(
    () =>
      hasDraft && !showDiff ? (
        <EditorStatic
          variant="none"
          editor={editor}
          fragment={activeDraftNodes}
          inertRemoteMedia
          presentation={previewPresentation}
          className={cn(
            'rounded-s-none rounded-e-md border-s-2 border-editor-primary/70 bg-editor-primary/[0.06] ps-3 dark:border-editor-primary/60 dark:bg-editor-primary/[0.08]',
            streaming &&
              '[&_[data-editor-ai-end]]:after:ms-1.5 [&_[data-editor-ai-end]]:after:inline-block [&_[data-editor-ai-end]]:after:size-3 [&_[data-editor-ai-end]]:after:rounded-full [&_[data-editor-ai-end]]:after:bg-editor-primary [&_[data-editor-ai-end]]:after:align-middle [&_[data-editor-ai-end]]:after:content-[""]'
          )}
        />
      ) : null,
    [
      activeDraftNodes,
      editor,
      hasDraft,
      previewPresentation,
      showDiff,
      streaming,
    ]
  );

  const diff = React.useMemo(
    () => (showDiff ? computeAIDraftDiff(sourceText, activeDraftNodes) : null),
    [activeDraftNodes, showDiff, sourceText]
  );

  const endWithoutText = streaming && !showDiff && lastPathKey === null;

  return (
    <div ref={draftRef} data-editor-ai-draft="">
      {preview}
      {diff && (
        <AIDiffText
          className="rounded-s-none rounded-e-md border-s-2 border-border bg-muted/25 px-3 py-2"
          segments={diff.segments}
          streaming={streaming}
        />
      )}
      {/* Stays mounted: adding or removing it flips whether the preview is
          the last child, and `:last-child` descendant rules then restyle the
          whole preview. */}
      <span
        data-editor-ai-end={endWithoutText ? '' : undefined}
        className={cn(
          'size-3 rounded-full bg-editor-primary align-middle',
          endWithoutText ? 'inline-block' : 'hidden'
        )}
      />
    </div>
  );
}

const AI_DIFF_SEGMENT_CLASS: Record<AIDiffSegment['kind'], string> = {
  delete: 'text-foreground/75 line-through decoration-foreground/55',
  equal: 'text-foreground',
  insert:
    'rounded-xs bg-emerald-500/15 px-0.5 text-emerald-800 dark:bg-emerald-400/15 dark:text-emerald-200',
};

/** Word-level redline of an AI rewrite: struck deletions, tinted insertions. */
function AIDiffText({
  className,
  segments,
  streaming = false,
}: Readonly<{
  className?: string;
  segments: readonly AIDiffSegment[];
  streaming?: boolean;
}>) {
  return (
    <div
      className={cn(
        'text-sm leading-relaxed break-words whitespace-pre-wrap',
        className
      )}
      data-editor-ai-diff=""
    >
      {segments.map((segment, index) => (
        <span
          key={index}
          className={AI_DIFF_SEGMENT_CLASS[segment.kind]}
          data-ai-diff={segment.kind}
        >
          {segment.text}
        </span>
      ))}
      {streaming && (
        <span
          className="ms-1.5 inline-block size-3 rounded-full bg-editor-primary align-middle"
          data-editor-ai-end=""
        />
      )}
    </div>
  );
}

const toAnchorElement = (dom: HTMLElement | null | undefined) =>
  dom?.closest<HTMLElement>('[data-editor-ai-preview-wrapper]') ?? dom ?? null;

const resolveAnchorElement = (
  editor: Editor,
  anchorNode: Descendant | null,
  anchorKey: NodeKey | null
): HTMLElement | null => {
  const nodeKey = anchorNode ? editor.key(anchorNode) : null;
  const resolved =
    (anchorNode ? resolveDOMNode(editor, anchorNode) : null) ??
    (nodeKey ? resolveDOMNode(editor, nodeKey) : null) ??
    (anchorKey ? resolveDOMNode(editor, anchorKey) : null);

  return toAnchorElement(resolved);
};

const isChatBusy = (chat: InlineAIChat | null) =>
  chat?.status === 'submitted' || chat?.status === 'streaming';

type AIMenuHostEntry = Readonly<{ element: HTMLElement; key: NodeKey | null }>;

type AIMenuHostStore = {
  entry: AIMenuHostEntry | null;
  listeners: Set<() => void>;
};

const menuHostStores = new WeakMap<Editor, AIMenuHostStore>();

const resolveOwnerEditor = (editor: Editor): Editor => {
  let current = editor;
  const seen = new Set<Editor>([current]);

  while (true) {
    const parent = (current as { readonly editor?: Editor }).editor;

    if (!parent || seen.has(parent)) break;

    seen.add(parent);
    current = parent;
  }

  return current;
};

const getMenuHostStore = (editor: Editor) => {
  const owner = resolveOwnerEditor(editor);
  let store = menuHostStores.get(owner);

  if (!store) {
    store = { entry: null, listeners: new Set() };
    menuHostStores.set(owner, store);
  }

  return store;
};

const setMenuHost = (store: AIMenuHostStore, entry: AIMenuHostEntry | null) => {
  store.entry = entry;
  for (const listener of store.listeners) listener();
};

const useAIMenuHost = (editor: Editor) => {
  const store = getMenuHostStore(editor);

  return React.useSyncExternalStore(
    (listener) => {
      store.listeners.add(listener);

      return () => {
        store.listeners.delete(listener);
      };
    },
    () => store.entry,
    () => null
  );
};

// The host sits inside the contenteditable, so these events must not bubble
// on to the editor's native handlers. React already dispatched them at the
// portal container, which is the host itself.
const ISOLATED_MENU_EVENTS = [
  'beforeinput',
  'click',
  'compositionend',
  'compositionstart',
  'compositionupdate',
  'copy',
  'cut',
  'input',
  'keydown',
  'keypress',
  'keyup',
  'mousedown',
  'mouseup',
  'paste',
  'pointerdown',
  'pointerup',
] as const;

const stopEditorPropagation = (event: Event) => event.stopPropagation();

const AI_MENU_FLOATING_ANCESTOR_SELECTOR =
  'td, th, [data-editor-paged-id], [data-board], [data-board-shape]';

const AI_MENU_SURFACE_SELECTOR =
  '[data-editor-ai-surface], [data-editor-ai-menu], [data-editor-ai-preview], [data-editor-ai-preview-label], [data-slot="ai-loading-bar"]';

const isInsideAIMenuSurface = (
  target: EventTarget | null,
  inlineHost: HTMLElement | null,
  ownerDocument: Document | null
): boolean => {
  const view = ownerDocument?.defaultView;
  const NodeCtor = view?.Node ?? Node;
  const ElementCtor = view?.Element ?? Element;

  if (!(target instanceof NodeCtor)) return false;

  const targetElement =
    target instanceof ElementCtor ? target : target.parentElement;

  return (
    (inlineHost !== null && inlineHost.contains(target)) ||
    Boolean(targetElement?.closest(AI_MENU_SURFACE_SELECTOR))
  );
};

/**
 * The in-flow slot below an anchored block where `AIMenu` renders, so the menu
 * pushes the blocks below down instead of covering them.
 * Sole owner of in-flow vs floating host eligibility (`td, th, [data-editor-paged-id]`),
 * observing live `data-editor-paged-id` toggles on the editor root.
 */
export function AIMenuHost({ element }: Readonly<{ element: ElementNode }>) {
  const editor = useEditor();
  const key = editor.key(element) ?? null;
  const ref = React.useRef<HTMLDivElement>(null);

  // Registers before paint, so the menu moves in without a floating frame.
  useIsomorphicLayoutEffect(() => {
    const node = ref.current;
    const store = getMenuHostStore(editor);
    const entry: AIMenuHostEntry | null = node ? { element: node, key } : null;
    const listeners = new AbortController();

    for (const type of ISOLATED_MENU_EVENTS) {
      node?.addEventListener(type, stopEditorPropagation, {
        signal: listeners.signal,
      });
    }

    const syncRegistration = () => {
      if (!node || !entry) return;

      if (node.closest(AI_MENU_FLOATING_ANCESTOR_SELECTOR)) {
        if (store.entry === entry) setMenuHost(store, null);
      } else if (store.entry !== entry) {
        setMenuHost(store, entry);
      }
    };

    syncRegistration();

    const editorRoot = node?.closest<HTMLElement>('[data-editor]') ?? null;
    const observer =
      editorRoot && typeof MutationObserver === 'function'
        ? new MutationObserver(syncRegistration)
        : null;

    if (observer && editorRoot) {
      observer.observe(editorRoot, {
        attributeFilter: ['data-editor-paged-id'],
        attributes: true,
      });
    }

    return () => {
      observer?.disconnect();
      listeners.abort();
      if (entry && store.entry === entry) setMenuHost(store, null);
    };
  }, [editor, key]);

  return <div ref={ref} contentEditable={false} data-editor-ai-menu-host="" />;
}

function findAiScrollContainer(el: HTMLElement | null): HTMLElement | null {
  const view = el?.ownerDocument.defaultView;

  if (!el || !view) return null;

  let node = el.parentElement;

  while (
    node &&
    node !== el.ownerDocument.documentElement &&
    node !== el.ownerDocument.body
  ) {
    const { overflowY } = view.getComputedStyle(node);

    if (
      (overflowY === 'auto' ||
        overflowY === 'scroll' ||
        overflowY === 'overlay') &&
      node.scrollHeight > node.clientHeight + 1
    ) {
      return node;
    }

    node = node.parentElement;
  }

  return null;
}

function readSoftKeyboardViewportHeight(doc: Document | null): number | null {
  if (!doc || !softKeyboardUp(doc)) return null;

  const height = doc.defaultView?.visualViewport?.height;

  return typeof height === 'number' && height > 0 ? Math.floor(height) : null;
}

type AISubMenu = 'tone' | 'translate';

export function AIMenu() {
  const editor = useEditor();
  const chat = React.use(InlineAIChatContext);
  const storeOpen = usePluginStore(AIPlugin, 'open');
  useYieldFloatingToolbar(storeOpen, { mode: 'all' });
  const status = usePluginStore(AIPlugin, 'status');
  const mode = usePluginStore(AIPlugin, 'mode');
  const anchorKey = usePluginStore(AIPlugin, 'anchorKey');
  const changeId = usePluginStore(AIPlugin, 'changeId');
  const hasDraft = usePluginStore(
    AIPlugin,
    (state) => state.draftNodes.length > 0
  );
  const error = usePluginStore(AIPlugin, 'error');
  const isFocusedLast = useFocusedLast();
  const [input, setInput] = React.useState('');
  const [value, setValue] = React.useState<string | null>(null);
  const [subMenu, setSubMenu] = React.useState<AISubMenu | null>(null);
  const handoff = useWorkspaceAiHandoff();
  const ask = chat?.ask ?? null;
  const busy = status === 'streaming' || isChatBusy(chat);
  const hasSuggestion = mode === 'suggestion' && changeId !== null;
  const isSelecting = useEditorSelector((current) => {
    const selection = selectionGet(current);
    const hasTableCells =
      hasPlugin(current, BaseTablePlugin) &&
      (tableSelection(current)?.cells?.length ?? 0) > 0;

    return (
      (!!selection && rangeIsExpanded(selection)) ||
      selectionNodeEntries(current).length > 0 ||
      hasTableCells
    );
  });
  const [anchor, setAnchor] = React.useState<{
    element: HTMLElement | null;
    node: Descendant | null;
    open: boolean;
  }>({ element: null, node: null, open: false });

  const anchorNode = useEditorSelector((current) => {
    if (!storeOpen) return null;
    const lastTableCell = hasPlugin(current, BaseTablePlugin)
      ? (tableSelection(current)?.cells?.at(-1)?.[0] ?? null)
      : null;

    const selection = selectionGet(current);
    const selectionRoot = selection?.root;

    if (anchorKey) {
      let byKey = nodesGet(current, anchorKey, {
        match: isElementNode,
        ...(selectionRoot ? { root: selectionRoot } : {}),
      });

      if (!byKey) {
        const searchedRoot = selectionRoot ?? 'main';

        for (const entry of rootsGet(current)) {
          if (entry.root === searchedRoot) continue;

          byKey = nodesGet(current, anchorKey, {
            match: isElementNode,
            root: entry.root,
          });

          if (byKey) break;
        }
      }

      if (byKey) {
        if (
          !hasDraft &&
          !hasSuggestion &&
          lastTableCell &&
          byKey[0].type === 'table'
        ) {
          return lastTableCell;
        }
        return byKey[0];
      }
    }

    const selectedNodes = selectionNodeEntries(current);
    const lastSelected = selectedNodes.at(-1);

    if (lastSelected) return lastSelected[0];

    if (lastTableCell) return lastTableCell;

    if (selection) {
      const [, end] = rangeEdges(selection);
      const endBlock = nodesBlock(current, {
        at: end,
        mode: 'lowest',
        ...(selectionRoot ? { root: selectionRoot } : {}),
      });

      if (endBlock) return endBlock[0];
    }

    // Keep the open anchor when selection transiently clears during an edit so
    // a nested-root menu does not jump to main's first block.
    if (anchor.open && anchor.node) return anchor.node;

    return (
      nodesBlock(
        current,
        selectionRoot ? { mode: 'lowest', root: selectionRoot } : undefined
      )?.[0] ?? null
    );
  });

  // Closing drops the anchor, and opening or moving to another block resolves
  // the new one during render, so the popover never paints a frame against
  // the previous block. A node not mounted yet keeps the open anchor until the
  // frame below resolves it.
  if (
    anchor.open !== storeOpen ||
    anchor.node !== anchorNode ||
    (storeOpen && (!anchor.element || !anchor.element.isConnected))
  ) {
    const resolved = storeOpen
      ? resolveAnchorElement(editor, anchorNode, anchorKey)
      : null;
    const nextElement = storeOpen
      ? (resolved ??
        (anchor.open && anchor.element?.isConnected ? anchor.element : null))
      : null;

    if (
      anchor.open !== storeOpen ||
      anchor.node !== anchorNode ||
      anchor.element !== nextElement
    ) {
      setAnchor({
        element: nextElement,
        node: anchorNode,
        open: storeOpen,
      });
    }
    if (!storeOpen) setSubMenu(null);
  }

  const anchorElement = anchor.element;

  // A draft wraps its block after the commit that creates it, so the anchor
  // resolves again once the DOM settles.
  React.useEffect(() => {
    if (!storeOpen) return undefined;

    const frame = window.requestAnimationFrame(() => {
      const element = resolveAnchorElement(editor, anchorNode, anchorKey);

      setAnchor((current) => {
        if (!current.open) return current;

        const nextElement =
          element ?? (current.element?.isConnected ? current.element : null);

        return current.element === nextElement
          ? current
          : { ...current, element: nextElement };
      });
    });

    return () => window.cancelAnimationFrame(frame);
  }, [
    anchorKey,
    anchorNode,
    changeId,
    editor,
    hasDraft,
    hasSuggestion,
    storeOpen,
  ]);

  const allowPresetHighlightRef = React.useRef(true);
  const lastMatchedValueRef = React.useRef<string | null>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const statusStopRef = React.useRef<HTMLButtonElement>(null);
  const menuHost = useAIMenuHost(editor);
  const inlineHost =
    storeOpen &&
    anchorNode &&
    menuHost?.key === (editor.key(anchorNode) ?? null) &&
    menuHost.element.isConnected
      ? menuHost.element
      : null;
  const inlineOpen = !!inlineHost && isFocusedLast;
  const floatingOpen =
    !inlineHost && !!anchorElement && storeOpen && isFocusedLast;
  const promptVisible = !!chat && !busy && (inlineOpen || floatingOpen);
  const statusVisible =
    !!chat &&
    busy &&
    (ask !== null || (mode !== 'detached' && chat.intent !== 'comment')) &&
    (inlineOpen || floatingOpen);
  const inlineCardRef = React.useRef<HTMLDivElement>(null);
  const askStatus = ask?.status ?? null;
  const ownerDoc =
    inlineHost?.ownerDocument ??
    anchorElement?.ownerDocument ??
    (typeof document === 'undefined' ? null : document);
  const keyboardViewportHeight = React.useSyncExternalStore(
    React.useCallback(
      (onChange) => {
        if (!storeOpen || !ownerDoc) return () => {};

        const view = ownerDoc.defaultView;
        const viewport = view?.visualViewport;
        const stopWatch = watchViewport(ownerDoc);

        viewport?.addEventListener('resize', onChange);
        viewport?.addEventListener('scroll', onChange);
        view?.addEventListener('resize', onChange);

        return () => {
          viewport?.removeEventListener('resize', onChange);
          viewport?.removeEventListener('scroll', onChange);
          view?.removeEventListener('resize', onChange);
          stopWatch?.();
        };
      },
      [ownerDoc, storeOpen]
    ),
    () => (storeOpen ? readSoftKeyboardViewportHeight(ownerDoc) : null),
    () => null
  );

  useIsomorphicLayoutEffect(() => {
    if (!inlineOpen || busy) return undefined;

    const cardEl = inlineCardRef.current;

    if (!cardEl) return undefined;

    const reveal = () => {
      const scroller = findAiScrollContainer(cardEl);

      if (!scroller) return;

      const scrollerRect = scroller.getBoundingClientRect();
      const cardRect = cardEl.getBoundingClientRect();
      const doc = cardEl.ownerDocument;
      const vv = doc.defaultView?.visualViewport;
      const viewportBottom =
        keyboardViewportHeight !== null && vv
          ? Math.min(
              Math.max(0, vv.pageTop - (doc.defaultView?.scrollY ?? 0)),
              Math.max(0, vv.offsetTop)
            ) + vv.height
          : Math.min(
              scrollerRect.bottom,
              doc.defaultView?.innerHeight ?? scrollerRect.bottom
            );
      const visibleBottom = Math.min(scrollerRect.bottom, viewportBottom) - 8;
      const visibleTop = Math.max(scrollerRect.top + 8, 0);

      if (cardRect.bottom > visibleBottom) {
        const aiEndEl = doc.querySelector<HTMLElement>('[data-editor-ai-end]');
        const aiEndTop = aiEndEl
          ? aiEndEl.getBoundingClientRect().top
          : cardRect.top;
        const topAnchor = Math.min(cardRect.top, aiEndTop);
        const maxShift = Math.max(0, topAnchor - visibleTop);
        const shift = Math.min(cardRect.bottom - visibleBottom, maxShift);

        if (shift > 1) {
          scroller.scrollTop += shift;
        }
      }
    };

    reveal();
    const frame = window.requestAnimationFrame(reveal);
    const timer = window.setTimeout(reveal, 80);

    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [
    askStatus,
    busy,
    hasDraft,
    hasSuggestion,
    inlineOpen,
    keyboardViewportHeight,
    subMenu,
  ]);

  useIsomorphicLayoutEffect(() => {
    if (!promptVisible) return;

    inputRef.current?.focus({ preventScroll: true });
  }, [askStatus, inlineHost, promptVisible, subMenu]);

  // Passive post-commit refocus so an async wrapNode DOM flush (which runs
  // syncSelectionToDOM while inlineHost lives inside editable) cannot steal
  // focus back from the prompt input before the user presses Enter.
  React.useEffect(() => {
    if (!promptVisible) return undefined;

    const refocusPrompt = () => {
      const promptInput = inputRef.current;
      if (!promptInput || pendingEditorClickCloseRef.current) return;

      const doc = promptInput.ownerDocument;
      const active = doc.activeElement;
      const editable = getEditableElement(editor);

      if (
        active !== promptInput &&
        (active === null || active === doc.body || active === editable)
      ) {
        promptInput.focus({ preventScroll: true });
      }
    };

    refocusPrompt();
    const view = inputRef.current?.ownerDocument.defaultView ?? window;
    const frame = view.requestAnimationFrame(refocusPrompt);

    return () => {
      view.cancelAnimationFrame(frame);
    };
  }, [askStatus, editor, inlineHost, promptVisible, subMenu]);

  useIsomorphicLayoutEffect(() => {
    if (!statusVisible) return;

    statusStopRef.current?.focus({ preventScroll: true });
  }, [inlineHost, statusVisible]);

  const close = () => {
    aiHide(editor);
    if (getPluginStore(editor, AIPlugin).get('open')) return false;

    allowPresetHighlightRef.current = true;
    lastMatchedValueRef.current = null;
    setInput('');
    setSubMenu(null);

    return true;
  };
  const dismiss = () => {
    if (busy) chat?.stop();
    else if (close()) {
      focusEditor(editor);
    }
  };
  const closeRef = React.useRef(close);
  const pendingEditorClickCloseRef = React.useRef(false);

  useIsomorphicLayoutEffect(() => {
    closeRef.current = close;
  });

  // Capture outside presses on window so dismissal runs before
  // NodeSelectionDrag stops empty-area pointerdown on document in both
  // in-flow and floating-popover modes.
  React.useEffect(() => {
    const activeTarget = inlineOpen
      ? inlineHost
      : floatingOpen
        ? anchorElement
        : null;

    if (!activeTarget) return undefined;

    const { ownerDocument } = activeTarget;
    const ownerWindow = ownerDocument.defaultView ?? window;
    const listenerTarget = ownerDocument.defaultView ?? ownerDocument;
    let deferredTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
    let deferredFrame: number | null = null;
    let onDeferredPointerUp: (() => void) | null = null;

    const clearDeferredPointerListeners = () => {
      if (!onDeferredPointerUp) return;
      listenerTarget.removeEventListener(
        'pointerup',
        onDeferredPointerUp,
        true
      );
      listenerTarget.removeEventListener('mouseup', onDeferredPointerUp, true);
      listenerTarget.removeEventListener(
        'pointercancel',
        onDeferredPointerUp,
        true
      );
      onDeferredPointerUp = null;
    };

    const clearDeferred = () => {
      if (deferredTimer !== null) {
        globalThis.clearTimeout(deferredTimer);
        deferredTimer = null;
      }
      if (deferredFrame !== null) {
        ownerWindow.cancelAnimationFrame(deferredFrame);
        deferredFrame = null;
      }
      clearDeferredPointerListeners();
      pendingEditorClickCloseRef.current = false;
    };

    // The menu card, draft preview, and loading bar carry their own controls,
    // such as the show changes toggle, so presses there keep the menu open,
    // while presses on the anchored editable block itself close the menu.
    // When clicking inside the editable surface, wait until pointerup/mouseup
    // and one animation frame (with a 150ms fallback) so the browser places the
    // clicked caret and selectionchange syncs it into editor state before
    // AIPlugin store teardown runs.
    const onPointerDown = (event: Event) => {
      if (isInsideAIMenuSurface(event.target, inlineHost, ownerDocument)) {
        return;
      }

      const editable = getEditableElement(editor);
      const clickedEditable =
        editable !== null &&
        event.target instanceof Node &&
        editable.contains(event.target);

      if (!clickedEditable) {
        clearDeferred();
        closeRef.current();
        return;
      }

      clearDeferred();
      pendingEditorClickCloseRef.current = true;
      const finishClose = () => {
        clearDeferred();

        const currentEditable = getEditableElement(editor);
        const domSel = ownerDocument.getSelection();
        const hasClickedEditableSelection = Boolean(
          currentEditable &&
          domSel?.anchorNode &&
          currentEditable.contains(domSel.anchorNode) &&
          !isInsideAIMenuSurface(domSel.anchorNode, inlineHost, ownerDocument)
        );

        if (hasClickedEditableSelection) {
          const active = ownerDocument.activeElement;
          const HtmlElementCtor = ownerWindow.HTMLElement ?? HTMLElement;
          if (
            active instanceof HtmlElementCtor &&
            isInsideAIMenuSurface(active, inlineHost, ownerDocument)
          ) {
            active.blur();
          }
          // Flush the browser's clicked caret into editor state before
          // closeRef.current() triggers wrapNode teardown + syncSelectionToDOM.
          ownerDocument.dispatchEvent(
            new Event('selectionchange', { bubbles: true })
          );
        }

        closeRef.current();

        if (
          hasClickedEditableSelection &&
          currentEditable &&
          ownerDocument.activeElement !== currentEditable
        ) {
          currentEditable.focus({ preventScroll: true });
        }
      };
      onDeferredPointerUp = () => {
        clearDeferredPointerListeners();
        if (deferredFrame !== null) {
          ownerWindow.cancelAnimationFrame(deferredFrame);
        }
        deferredFrame = ownerWindow.requestAnimationFrame(finishClose);
      };
      listenerTarget.addEventListener('pointerup', onDeferredPointerUp, true);
      listenerTarget.addEventListener('mouseup', onDeferredPointerUp, true);
      listenerTarget.addEventListener(
        'pointercancel',
        onDeferredPointerUp,
        true
      );
      deferredTimer = globalThis.setTimeout(finishClose, 150);
    };

    listenerTarget.addEventListener('pointerdown', onPointerDown, true);

    return () => {
      clearDeferred();
      listenerTarget.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [anchorElement, editor, floatingOpen, inlineHost, inlineOpen]);

  const submit = (prompt: string, intent?: InlineAIIntent) => {
    const requested = intent ?? (ask ? 'ask' : undefined);

    if (
      chat?.submit(prompt, {
        editor,
        ...(requested ? { intent: requested } : {}),
      })
    ) {
      allowPresetHighlightRef.current = true;
      lastMatchedValueRef.current = null;
      setInput('');
      setSubMenu(null);
    }
  };
  const runAction = (action: AIMenuAction) => {
    if (action === 'askSelection') {
      setInput('');
      chat?.beginAsk();

      return;
    }
    if (!handoff) return;

    const excerpt = readAISelectionExcerpt(editor);
    const draft = getPluginStore(editor, AIPlugin).get(
      'draftNodes'
    ) as readonly Descendant[];

    handoff({
      ...(draft.length > 0
        ? { answer: draft.map((node) => nodeText(node)).join('\n\n') }
        : {}),
      blockIds: excerpt.blockIds,
      ...(input.trim() ? { prompt: input.trim() } : {}),
      selectionText: excerpt.markdown,
    });
    // A draft in review stays open, so the handoff never discards it.
    if (draft.length === 0 && !hasSuggestion) close();
  };

  // A detached draft streams in place with the loading bar, and comments
  // stream into threads, so the menu waits for them. An answer streams here.
  if (!chat || (!anchorElement && !inlineHost)) return null;
  if (busy && !ask && (mode === 'detached' || chat.intent === 'comment')) {
    return null;
  }

  const reviewing = hasDraft || hasSuggestion;
  const canSubmit = input.trim().length > 0;

  const card = (
    <Command
      className={cn(
        'w-full rounded-xl border border-border/80 bg-popover',
        inlineHost ? 'shadow-md' : 'shadow-lg',
        !value &&
          canSubmit &&
          '[&_[data-slot=command-item][data-highlighted]]:bg-transparent [&_[data-slot=command-item][data-highlighted]]:text-foreground'
      )}
      data-state={busy ? 'busy' : reviewing ? 'reviewing' : 'idle'}
      onKeyDown={
        inlineHost
          ? (event) => {
              if (event.key !== 'Escape' || isComposingKeyEvent(event)) {
                return;
              }

              event.preventDefault();
              dismiss();
            }
          : undefined
      }
      query={input}
      value={value}
      onQueryChange={(next) => {
        setInput(next);
        if (next.trim().length > 0) {
          allowPresetHighlightRef.current = false;
          lastMatchedValueRef.current = null;
          setValue(null);
          setSubMenu(null);
        } else {
          allowPresetHighlightRef.current = true;
        }
      }}
      onValueChange={(next) => {
        lastMatchedValueRef.current = next;
        if (allowPresetHighlightRef.current) setValue(next);
      }}
    >
      {error && (
        <div
          className="flex items-start gap-2 border-b px-3 py-2 text-sm"
          data-slot="ai-error"
        >
          <p className="min-w-0 grow text-destructive" role="alert">
            {error}
          </p>
          {chat.intent && (
            <Button onClick={() => chat.reload()} size="sm" variant="outline">
              Try again
            </Button>
          )}
          <Button
            aria-label="Dismiss error"
            onClick={() => aiSetError(editor, null)}
            size="icon-sm"
            variant="ghost"
          >
            <X />
          </Button>
        </div>
      )}

      {ask && ask.status !== 'prompt' && (
        <AIAskAnswer
          key={ask.question}
          ask={ask}
          keyboardViewportHeight={keyboardViewportHeight}
          onContinue={
            handoff
              ? () => {
                  handoff({
                    answer: ask.answer,
                    blockIds: readAISelectionExcerpt(editor).blockIds,
                    prompt: ask.question,
                    selectionText: ask.selectionMarkdown,
                  });
                  close();
                }
              : undefined
          }
          onDismiss={() => {
            if (close()) focusEditor(editor);
          }}
          onInsert={(suggest) => chat.insertAsk({ suggest })}
        />
      )}

      {busy ? (
        <div
          className="flex h-11 items-center gap-2 px-3 text-sm text-muted-foreground select-none"
          data-editor-keep-selection-visible=""
          data-slot="ai-menu-status"
          role="status"
        >
          <PlateAiIcon
            className="size-4 shrink-0 text-editor-primary"
            state={chat.status === 'submitted' ? 'thinking' : 'writing'}
          />
          <span className="grow">
            {chat.status === 'submitted'
              ? 'Thinking...'
              : chat.intent === 'ask'
                ? 'Answering...'
                : chat.intent === 'generate'
                  ? 'Writing...'
                  : 'Editing...'}
          </span>
          <Button
            ref={statusStopRef}
            className="gap-1.5 text-xs"
            onClick={() => chat.stop()}
            onKeyDown={(event) => {
              if (event.key !== 'Escape' || isComposingKeyEvent(event)) return;

              event.preventDefault();
              event.stopPropagation();
              dismiss();
            }}
            size="sm"
            variant="ghost"
          >
            <SquareIcon className="size-3 fill-current" />
            Stop
            <kbd className="rounded border bg-muted px-1 font-mono text-[10px] text-muted-foreground">
              Esc
            </kbd>
          </Button>
        </div>
      ) : (
        <div
          className="flex items-center gap-2 border-b px-3 py-1"
          data-slot="ai-menu-prompt"
        >
          <PlateAiIcon
            blink
            className="size-4 shrink-0 text-editor-primary"
            state={error ? 'blocked' : reviewing ? 'confirm' : 'listening'}
          />
          <CommandPlainInput
            ref={inputRef}
            className="h-9 min-w-0 flex-1 rounded-none bg-transparent px-0 py-1 text-base outline-none placeholder:text-muted-foreground md:text-sm"
            onKeyDown={(event) => {
              if (isComposingKeyEvent(event)) {
                return;
              }
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                dismiss();

                return;
              }
              if (
                event.key === 'ArrowDown' ||
                event.key === 'ArrowUp' ||
                event.key === 'Home' ||
                event.key === 'End' ||
                (event.ctrlKey &&
                  (event.key === 'n' ||
                    event.key === 'p' ||
                    event.key === 'j' ||
                    event.key === 'k'))
              ) {
                allowPresetHighlightRef.current = true;
                if (!value && lastMatchedValueRef.current) {
                  event.preventDefault();
                  setValue(lastMatchedValueRef.current);
                }

                return;
              }
              if (isHotkey('backspace', event) && input.length === 0) {
                event.preventDefault();

                if (subMenu) {
                  setSubMenu(null);
                } else if (ask) {
                  chat.endAsk();
                } else if (close()) {
                  focusEditor(editor);
                }
              }
              if (isHotkey('enter', event) && !event.shiftKey && !value) {
                event.preventDefault();
                event.stopPropagation();
                submit(input);
              }
            }}
            placeholder={
              ask
                ? ask.answer
                  ? 'Ask another question...'
                  : 'Ask a question about this selection...'
                : reviewing
                  ? 'Ask AI to refine this draft...'
                  : isSelecting
                    ? 'Edit with AI...'
                    : 'Ask AI anything...'
            }
            data-editor-keep-selection-visible
          />
          {chat.demoMode && (
            <span
              className="shrink-0 rounded-full border border-editor-primary/30 bg-editor-primary/10 px-2 py-0.5 text-xs font-medium text-foreground dark:bg-editor-primary/15"
              data-slot="ai-menu-demo-badge"
            >
              Demo
            </span>
          )}
          <Button
            aria-label="Submit"
            className="size-7 shrink-0 rounded-full"
            data-slot="ai-menu-submit"
            disabled={!canSubmit}
            onClick={() => submit(input)}
            onMouseDown={(event) => event.preventDefault()}
            size="icon-sm"
          >
            <ArrowUpIcon />
          </Button>
        </div>
      )}

      {!busy && (
        <CommandList
          className="max-h-[min(360px,50vh,max(120px,calc(var(--floating-popover-available-height,360px)-56px)))]"
          style={
            keyboardViewportHeight === null
              ? undefined
              : {
                  maxHeight: Math.max(
                    112,
                    Math.min(360, keyboardViewportHeight - 200)
                  ),
                }
          }
        >
          <AIMenuItems
            ask={ask}
            canHandoff={handoff !== null}
            chat={chat}
            hasDraft={hasDraft}
            hasSuggestion={hasSuggestion}
            inputEmpty={!canSubmit}
            isSelecting={isSelecting}
            onAction={runAction}
            onSubmit={submit}
            setSubMenu={setSubMenu}
            setValue={setValue}
            subMenu={subMenu}
          />
        </CommandList>
      )}
    </Command>
  );

  if (inlineHost) {
    if (!inlineOpen) return null;

    return createPortal(
      <div
        className="mt-2 w-full print:hidden"
        data-editor-ai-menu=""
        data-editor-ai-surface=""
        data-editor-keep-selection-visible=""
        ref={inlineCardRef}
      >
        {card}
      </div>,
      inlineHost
    );
  }
  if (!anchorElement) return null;

  return (
    <FloatingPopover
      isInside={(target) =>
        isInsideAIMenuSurface(target, inlineHost, anchorElement.ownerDocument)
      }
      open={storeOpen && isFocusedLast}
      onOpenChange={(next) => {
        if (!next && !pendingEditorClickCloseRef.current) close();
      }}
      modal={false}
    >
      <FloatingPopoverAnchor element={anchorElement} />

      <FloatingPopoverContent
        className="w-(--floating-popover-anchor-width) max-w-[calc(100vw-16px)] min-w-72 border-none bg-transparent p-0 shadow-none ring-0 print:hidden"
        data-editor-ai-menu=""
        data-editor-ai-surface=""
        data-editor-keep-selection-visible=""
        onEscapeKeyDown={(event) => {
          event.preventDefault();
          dismiss();
        }}
        onInitialFocus={(event) => {
          if (!inputRef.current) return;

          event.preventDefault();
          inputRef.current.focus({ preventScroll: true });
        }}
        align="start"
        disableFlip
        side="bottom"
      >
        {card}
      </FloatingPopoverContent>
    </FloatingPopover>
  );
}

/**
 * The answer to a question about the selection. It renders through the static
 * editor, so model Markdown never becomes raw HTML, and nothing reaches the
 * document until Insert below.
 */
function AIAskAnswer({
  ask,
  keyboardViewportHeight,
  onContinue,
  onDismiss,
  onInsert,
}: {
  ask: InlineAIAsk;
  keyboardViewportHeight: number | null;
  onDismiss: () => void;
  onInsert: (suggest: boolean) => void;
  /** Continues the exchange in the host's workspace chat, when it has one. */
  onContinue?: () => void;
}) {
  const editor = useEditor();
  const { model } = useAIConfig();
  const syncApi = useSyncApi(editor);
  const suggestOnly =
    useSyncStatus(syncApi ? editor : null).access === 'suggest';
  const [copied, setCopied] = React.useState(false);
  const deferredAnswer = React.useDeferredValue(ask.answer);
  const streaming = ask.status === 'streaming';
  const answer = streaming ? deferredAnswer : ask.answer;
  const fragment = useEditorSelector((currentEditor) => {
    if (!hasPlugin(currentEditor, MarkdownPlugin) || !answer) return null;

    const parsed = markdownParseSlice(currentEditor, answer, {
      lossPolicy: 'allow',
    });

    return parsed.ok && isElementList(parsed.slice.content)
      ? parsed.slice.content
      : null;
  });

  return (
    <section
      aria-label="Answer"
      className="border-b"
      data-slot="ai-ask-answer"
      data-state={ask.status}
    >
      <header className="flex items-center gap-1.5 px-3 pt-2 text-xs font-medium text-muted-foreground">
        <PlateAiIcon
          className="size-3.5 text-editor-primary"
          state={streaming ? (ask.answer ? 'writing' : 'thinking') : 'done'}
        />
        <span className="text-foreground">Answer</span>
        <span
          className="truncate rounded-full border border-border/80 px-1.5 py-px font-normal"
          data-slot="ai-ask-model"
        >
          {AI_MODEL_CATALOG.find((option) => option.id === model)?.label ??
            resolveAiGatewayModelId(model)}
        </span>
        <Button
          aria-label={copied ? 'Copied' : 'Copy answer'}
          className="ms-auto size-6 text-muted-foreground"
          disabled={!ask.answer}
          onClick={() => {
            void navigator.clipboard.writeText(ask.answer).then(
              () => setCopied(true),
              () => setCopied(false)
            );
          }}
          onMouseDown={(event) => event.preventDefault()}
          size="icon-sm"
          variant="ghost"
        >
          {copied ? <Check /> : <CopyIcon />}
        </Button>
      </header>
      <p
        className="truncate px-3 pt-0.5 text-xs text-muted-foreground"
        data-slot="ai-ask-question"
      >
        {ask.question}
      </p>
      <div
        aria-busy={streaming}
        aria-live="polite"
        className="max-h-[min(280px,40vh,calc(var(--floating-popover-available-height,280px)-120px))] overflow-y-auto overscroll-contain px-3 py-2"
        data-slot="ai-ask-body"
        style={
          keyboardViewportHeight === null
            ? undefined
            : {
                maxHeight: Math.max(
                  120,
                  Math.min(280, keyboardViewportHeight - 180)
                ),
              }
        }
      >
        {fragment ? (
          <EditorStatic
            className="text-sm leading-relaxed break-words [&_:is(h1,h2,h3,h4)]:mt-3 [&_:is(h1,h2,h3,h4)]:mb-1 [&_:is(h1,h2,h3,h4)]:text-sm [&_:is(h1,h2,h3,h4)]:font-semibold [&_:is(h1,h2,h3,h4):first-child]:mt-0 [&_:is(ul,ol)]:my-1 [&_[data-slot=editor-content]]:p-0 [&_p]:my-0 [&_pre]:my-1.5 [&_pre]:max-w-full [&_pre]:overflow-x-auto [&_pre]:text-xs"
            editor={editor}
            fragment={fragment}
            inertRemoteMedia
            presentation={BaseEditorKit}
            variant="none"
          />
        ) : (
          <p className="text-sm leading-relaxed break-words whitespace-pre-wrap">
            {answer}
          </p>
        )}
      </div>
      <footer className="flex flex-wrap items-center gap-1.5 px-3 pb-2">
        <Button
          data-ai-ask-action="insert"
          disabled={streaming || !ask.answer}
          onClick={() => onInsert(suggestOnly)}
          onMouseDown={(event) => event.preventDefault()}
          size="sm"
        >
          <ListEnd />
          {suggestOnly ? 'Suggest below' : 'Insert below'}
        </Button>
        {onContinue && (
          <Button
            data-ai-ask-action="continue"
            disabled={streaming || !ask.answer}
            onClick={onContinue}
            onMouseDown={(event) => event.preventDefault()}
            size="sm"
            variant="outline"
          >
            <MessagesSquareIcon />
            Continue in chat
          </Button>
        )}
        <Button
          className="ms-auto"
          data-ai-ask-action="dismiss"
          onClick={onDismiss}
          onMouseDown={(event) => event.preventDefault()}
          size="sm"
          variant="ghost"
        >
          Dismiss
        </Button>
      </footer>
    </section>
  );
}

const AICommentIcon = () => (
  <svg
    fill="none"
    height="24"
    stroke="currentColor"
    strokeLinecap="round"
    strokeLinejoin="round"
    strokeWidth="2"
    viewBox="0 0 24 24"
    width="24"
    xmlns="http://www.w3.org/2000/svg"
  >
    <path d="M0 0h24v24H0z" fill="none" stroke="none" />
    <path d="M8 9h8" />
    <path d="M8 13h4.5" />
    <path d="M10 19l-1 -1h-3a3 3 0 0 1 -3 -3v-8a3 3 0 0 1 3 -3h12a3 3 0 0 1 3 3v4.5" />
    <path d="M17.8 20.817l-2.172 1.138a.392 .392 0 0 1 -.568 -.41l.415 -2.411l-1.757 -1.707a.389 .389 0 0 1 .217 -.665l2.428 -.352l1.086 -2.193a.392 .392 0 0 1 .702 0l1.086 2.193l2.428 .352a.39 .39 0 0 1 .217 .665l-1.757 1.707l.414 2.41a.39 .39 0 0 1 -.567 .411l-2.172 -1.138z" />
  </svg>
);

/** `askSelection` opens ask mode; `workspace` hands off to the workspace chat. */
type AIMenuAction = 'askSelection' | 'workspace';

type AIMenuItem = Readonly<{
  icon: React.ReactNode;
  label: string;
  value: string;
}> &
  (
    | Readonly<{ action: AIMenuAction }>
    | Readonly<{ intent: InlineAIIntent; prompt: string }>
    | Readonly<{
        run: (ctx: Readonly<{ chat: InlineAIChat; editor: Editor }>) => void;
      }>
    | Readonly<{ subMenu: AISubMenu }>
  );

type AIMenuGroup = Readonly<{ heading: string; items: readonly AIMenuItem[] }>;

const landed = (editor: Editor, result: AIDraftActionResult) => {
  if (result.status === 'applied') {
    focusEditor(editor);

    return;
  }

  aiSetError(
    editor,
    result.status === 'stale'
      ? 'The document changed since the AI wrote this. Try again.'
      : 'Could not apply the AI output.'
  );
};

const commentItem: AIMenuItem = {
  icon: <AICommentIcon />,
  intent: 'comment',
  label: 'Comment',
  prompt:
    'Comment on the content and give concise, meaningful feedback on specific passages.',
  value: 'comment',
};

const explainItem: AIMenuItem = {
  icon: <BadgeHelp />,
  intent: 'generate',
  label: 'Explain',
  prompt: 'Explain the <selection> in plain words.',
  value: 'explain',
};

const askSelectionItem: AIMenuItem = {
  action: 'askSelection',
  icon: <BadgeHelp />,
  label: 'Ask about selection',
  value: 'askSelection',
};

const workspaceItem: AIMenuItem = {
  action: 'workspace',
  icon: <MessagesSquareIcon />,
  label: 'Ask in Workspace AI',
  value: 'askWorkspace',
};

const ASK_GROUP: AIMenuGroup = {
  heading: 'Ask about selection',
  items: [
    'What are the key points?',
    'What is unclear or missing?',
    'Explain this in plain words.',
  ].map((question) => ({
    icon: <BadgeHelp />,
    intent: 'ask',
    label: question,
    prompt: question,
    value: `ask:${question}`,
  })),
};

const CURSOR_GROUPS: readonly AIMenuGroup[] = [
  {
    heading: 'Draft with AI',
    items: [
      {
        icon: <PenLine />,
        intent: 'generate',
        label: 'Continue writing',
        prompt:
          'Continue writing after the <selection> block with only one sentence. Do not repeat its text. If it is empty, start a new paragraph that fits the document.',
        value: 'continueWrite',
      },
      {
        icon: <FileTextIcon />,
        intent: 'generate',
        label: 'Draft with page context',
        prompt:
          'Draft the next section after the <selection> block, using the rest of the document for context. Match its voice and do not repeat existing text.',
        value: 'draftWithPageContext',
      },
      {
        icon: <Album />,
        intent: 'generate',
        label: 'Add a summary',
        prompt: 'Summarize the document in a short paragraph.',
        value: 'summarize',
      },
      {
        icon: <ListTodoIcon />,
        intent: 'generate',
        label: 'Find action items',
        prompt:
          'Find the action items in the document. Return a Markdown task list, naming the owner and the due date when the text gives one.',
        value: 'findActionItems',
      },
      {
        icon: <LightbulbIcon />,
        intent: 'generate',
        label: 'Brainstorm ideas',
        prompt:
          'Brainstorm ideas that build on the document. Return a short Markdown bullet list of ideas it does not already cover.',
        value: 'brainstormIdeas',
      },
      explainItem,
    ],
  },
  { heading: 'Review', items: [commentItem, workspaceItem] },
];

const editItem = (
  value: string,
  label: string,
  icon: React.ReactNode,
  prompt: string
): AIMenuItem => ({ icon, intent: 'edit', label, prompt, value });

const SELECTION_GROUPS: readonly AIMenuGroup[] = [
  {
    heading: 'Edit or review',
    items: [
      editItem(
        'improveWriting',
        'Improve writing',
        <PlateAiIcon still />,
        'Improve the writing for clarity and flow, without changing meaning or adding new information.'
      ),
      editItem(
        'fixSpelling',
        'Fix spelling & grammar',
        <Check />,
        'Fix spelling, grammar, and punctuation errors within each block only, without changing meaning, tone, or adding new information.'
      ),
      editItem(
        'makeShorter',
        'Make shorter',
        <ListMinus />,
        'Make the content shorter by reducing verbosity within each block only, without changing meaning or removing essential information.'
      ),
      editItem(
        'makeLonger',
        'Make longer',
        <ListPlus />,
        'Make the content longer by elaborating on existing ideas within each block only, without changing meaning or adding new information.'
      ),
      editItem(
        'simplifyLanguage',
        'Simplify language',
        <FeatherIcon />,
        'Simplify the language by using clearer and more straightforward wording within each block only, without changing meaning or adding new information.'
      ),
      {
        icon: <MegaphoneIcon />,
        label: 'Change tone',
        subMenu: 'tone',
        value: 'changeTone',
      },
      editItem(
        'emojify',
        'Emojify',
        <SmileIcon />,
        'Add a small number of contextually relevant emojis within each block only. You may insert emojis, but do not remove, replace, or rewrite existing text, and do not modify Markdown syntax, links, or line breaks.'
      ),
    ],
  },
  {
    heading: 'Understand & generate',
    items: [
      {
        icon: <Album />,
        intent: 'generate',
        label: 'Summarize',
        prompt: 'Summarize the <selection> in a short paragraph.',
        value: 'summarizeSelection',
      },
      {
        icon: <ListTodoIcon />,
        intent: 'generate',
        label: 'Find action items',
        prompt:
          'Find the action items in the <selection>. Return a Markdown task list, naming the owner and the due date when the text gives one.',
        value: 'findActionItems',
      },
      {
        icon: <LightbulbIcon />,
        intent: 'generate',
        label: 'Brainstorm ideas',
        prompt:
          'Brainstorm ideas that build on the <selection>. Return a short Markdown bullet list of ideas it does not already cover.',
        value: 'brainstormIdeas',
      },
      {
        icon: <LanguagesIcon />,
        label: 'Translate',
        subMenu: 'translate',
        value: 'translate',
      },
      explainItem,
      commentItem,
    ],
  },
  { heading: 'Ask', items: [askSelectionItem, workspaceItem] },
];

const SUB_MENUS: Record<AISubMenu, AIMenuGroup> = {
  tone: {
    heading: 'Change tone',
    items: (
      [
        'Professional',
        'Casual',
        'Straightforward',
        'Confident',
        'Friendly',
      ] as const
    ).map((tone) =>
      editItem(
        `tone${tone}`,
        tone,
        <MegaphoneIcon />,
        `Rewrite the content in a ${tone.toLowerCase()} tone within each block only, without changing meaning or adding new information.`
      )
    ),
  },
  translate: {
    heading: 'Translate',
    items: (
      ['English', 'Spanish', 'French', 'German', 'Japanese', 'Chinese'] as const
    ).map((language) =>
      editItem(
        `translate${language}`,
        language,
        <LanguagesIcon />,
        `Translate the content into ${language} within each block only. Keep Markdown syntax, links, and line breaks unchanged.`
      )
    ),
  },
};

const tryAgainItem: AIMenuItem = {
  icon: <CornerUpLeft />,
  label: 'Try again',
  run: ({ chat }) => {
    chat.reload();
  },
  value: 'tryAgain',
};

const discardDraftItem: AIMenuItem = {
  icon: <X />,
  label: 'Discard',
  run: ({ editor }) => {
    aiHide(editor);
    if (!getPluginStore(editor, AIPlugin).get('open')) focusEditor(editor);
  },
  value: 'discard',
};

const insertBelowItem: AIMenuItem = {
  icon: <ListEnd />,
  label: 'Insert below',
  run: ({ editor }) =>
    landed(editor, aiApply(editor, { mode: 'insert-below' })),
  value: 'insertBelow',
};

const SUGGESTION_REVIEW: readonly AIMenuItem[] = [
  {
    icon: <Check />,
    label: 'Accept',
    run: ({ editor }) => landed(editor, aiAccept(editor)),
    value: 'accept',
  },
  {
    icon: <X />,
    label: 'Discard',
    run: ({ editor }) => landed(editor, aiReject(editor)),
    value: 'discard',
  },
  tryAgainItem,
];

/**
 * Review actions for a draft that has not touched the document yet. An edit
 * replaces its selection; a generated draft lands below it. Suggest proposes
 * it as a tracked change instead, and is the only way in when the room grants
 * suggest access only.
 */
const draftReviewItems = ({
  canSuggest,
  replaces,
  suggestOnly,
}: Readonly<{
  canSuggest: boolean;
  replaces: boolean;
  suggestOnly: boolean;
}>): readonly AIMenuItem[] => {
  const mode = replaces ? 'replace' : 'insert-below';
  const accept: AIMenuItem = {
    icon: <Check />,
    label: 'Accept',
    run: ({ editor }) =>
      landed(editor, aiApply(editor, replaces ? { mode } : undefined)),
    value: 'accept',
  };
  const suggest: AIMenuItem = {
    icon: <PencilLine />,
    label: 'Suggest',
    run: ({ editor }) => landed(editor, aiSuggest(editor, { mode })),
    value: 'suggest',
  };

  return [
    ...(suggestOnly ? [] : [accept]),
    ...(canSuggest ? [suggest] : []),
    ...(replaces && !suggestOnly ? [insertBelowItem] : []),
    tryAgainItem,
    workspaceItem,
    discardDraftItem,
  ];
};

function AIMenuItems({
  ask,
  canHandoff,
  chat,
  hasDraft,
  hasSuggestion,
  inputEmpty,
  isSelecting,
  onAction,
  onSubmit,
  setSubMenu,
  setValue,
  subMenu,
}: {
  ask: InlineAIAsk | null;
  /** Whether the host continues a selection in its workspace chat. */
  canHandoff: boolean;
  chat: InlineAIChat;
  hasDraft: boolean;
  hasSuggestion: boolean;
  inputEmpty: boolean;
  isSelecting: boolean;
  onAction: (action: AIMenuAction) => void;
  onSubmit: (prompt: string, intent: InlineAIIntent) => void;
  setSubMenu: (subMenu: AISubMenu | null) => void;
  setValue: (value: string | null) => void;
  subMenu: AISubMenu | null;
}) {
  const editor = useEditor();
  const commentsInstalled = hasPlugin(editor, CommentsPlugin);
  const canSuggest = hasPlugin(editor, AuthoredPlugin);
  const syncApi = useSyncApi(editor);
  const suggestOnly =
    useSyncStatus(syncApi ? editor : null).access === 'suggest';
  const reviewing = hasSuggestion || hasDraft;
  const activeSubMenu = reviewing ? null : subMenu;

  // An answer card carries its own actions, so it shows no menu groups.
  const baseGroups: readonly AIMenuGroup[] = ask
    ? ask.status === 'prompt'
      ? [ASK_GROUP]
      : []
    : hasSuggestion
      ? [{ heading: 'Review', items: [...SUGGESTION_REVIEW, workspaceItem] }]
      : hasDraft
        ? [
            {
              heading: 'Review',
              items: draftReviewItems({
                canSuggest,
                replaces: chat.intent === 'edit',
                suggestOnly,
              }),
            },
          ]
        : activeSubMenu
          ? [SUB_MENUS[activeSubMenu]]
          : isSelecting
            ? SELECTION_GROUPS
            : CURSOR_GROUPS;
  const groups = baseGroups.flatMap((group) => {
    const items = group.items.filter(
      (item) =>
        (commentsInstalled || item !== commentItem) &&
        (canHandoff || item !== workspaceItem)
    );

    return items.length > 0 ? [{ ...group, items }] : [];
  });
  const firstItemValue = groups[0]?.items[0]?.value;

  React.useEffect(() => {
    if (inputEmpty && firstItemValue) setValue(firstItemValue);
  }, [firstItemValue, inputEmpty, setValue]);

  return (
    <>
      {activeSubMenu && (
        <button
          className="flex w-full items-center gap-1.5 border-b px-3 py-2 text-start text-xs font-medium text-muted-foreground hover:text-foreground"
          data-slot="ai-menu-back"
          onClick={() => setSubMenu(null)}
          onMouseDown={(event) => event.preventDefault()}
          type="button"
        >
          <ArrowLeftIcon className="size-3.5" />
          {SUB_MENUS[activeSubMenu].heading}
        </button>
      )}
      {groups.map((group) => (
        <CommandGroup
          key={group.heading}
          heading={activeSubMenu ? undefined : group.heading}
        >
          {group.items.map((item) => (
            <CommandItem
              key={`${group.heading}:${item.value}`}
              className="h-8 [&_svg]:text-muted-foreground"
              label={item.label}
              value={item.value}
              onSelect={() => {
                if ('run' in item) item.run({ chat, editor });
                else if ('action' in item) onAction(item.action);
                else if ('subMenu' in item) setSubMenu(item.subMenu);
                else onSubmit(item.prompt, item.intent);
              }}
            >
              {item.icon}
              <span className="grow">{item.label}</span>
              {'subMenu' in item && <ChevronRightIcon className="size-3.5" />}
            </CommandItem>
          ))}
        </CommandGroup>
      ))}
    </>
  );
}

/** Shows progress and Stop while a draft or comments stream outside the menu. */
export function AILoadingBar() {
  const editor = useEditor();
  const chat = React.use(InlineAIChatContext);
  const stopRef = React.useRef<HTMLButtonElement>(null);
  const status = usePluginStore(AIPlugin, 'status');
  const mode = usePluginStore(AIPlugin, 'mode');
  const writing = usePluginStore(
    AIPlugin,
    (state) => state.draftNodes.length > 0
  );
  const showChanges = usePluginStore(AIPlugin, 'showChanges');
  const hasSource = usePluginStore(
    AIPlugin,
    (state) => state.sourceText.length > 0
  );
  const active =
    (status === 'streaming' || isChatBusy(chat)) &&
    mode === 'detached' &&
    !chat?.ask;

  useIsomorphicLayoutEffect(() => {
    if (!active) return;

    stopRef.current?.focus({ preventScroll: true });
  }, [active]);

  React.useEffect(() => {
    if (!active) return undefined;

    const doc = stopRef.current?.ownerDocument ?? document;
    const view = doc.defaultView ?? window;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.key !== 'Escape' ||
        isComposingKeyEvent(event)
      ) {
        return;
      }

      const activeEl = doc.activeElement;
      const ownerEditable = getEditableElement(editor);
      const focusedEditor = activeEl?.closest('[data-editor="true"]');
      if (focusedEditor && focusedEditor !== ownerEditable) return;

      const focusedOverlay = activeEl?.closest(
        'dialog[open], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]'
      );
      if (
        focusedOverlay &&
        !focusedOverlay.hasAttribute('data-editor-ai-surface') &&
        !focusedOverlay.closest('[data-editor-ai-surface]') &&
        !focusedOverlay.contains(stopRef.current)
      ) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      if (chat) {
        chat.stop();
      } else {
        aiStop(editor);
      }
    };

    view.addEventListener('keydown', onKeyDown);

    return () => {
      view.removeEventListener('keydown', onKeyDown);
    };
  }, [active, chat, editor]);

  if (!active) return null;

  const stop = () => {
    if (chat) {
      chat.stop();
    } else {
      aiStop(editor);
    }
  };

  return (
    <div
      className="fixed inset-x-0 bottom-4 z-50 mx-auto flex w-fit max-w-[calc(100vw-16px)] items-center gap-2 rounded-full border border-border/80 bg-popover py-1 ps-3 pe-1 text-sm text-muted-foreground shadow-lg"
      data-editor-ai-surface=""
      data-editor-keep-selection-visible=""
      data-slot="ai-loading-bar"
      data-state={writing ? 'writing' : 'thinking'}
      role="status"
    >
      <PlateAiIcon
        className="size-4 shrink-0 text-editor-primary"
        state={writing ? 'writing' : 'thinking'}
      />
      <span>{writing ? 'Writing...' : 'Thinking...'}</span>
      {chat?.demoMode && (
        <span className="rounded-full border border-editor-primary/30 bg-editor-primary/10 px-2 py-0.5 text-xs font-medium text-foreground dark:bg-editor-primary/15">
          Demo
        </span>
      )}
      {writing && hasSource && chat?.intent === 'edit' && (
        <Button
          aria-pressed={showChanges}
          size="sm"
          variant="ghost"
          className={cn(
            'extend-touch-target h-7 rounded-full text-xs',
            showChanges && 'bg-secondary text-foreground'
          )}
          data-slot="ai-loading-show-changes"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => aiToggleShowChanges(editor)}
        >
          {showChanges ? 'Hide changes' : 'Show changes'}
        </Button>
      )}
      <Button
        ref={stopRef}
        size="sm"
        variant="ghost"
        className="h-7 gap-1.5 rounded-full text-xs"
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || isComposingKeyEvent(event)) return;
          event.preventDefault();
          event.stopPropagation();
          stop();
        }}
        onClick={stop}
      >
        <SquareIcon className="size-3 fill-current" />
        Stop
        <kbd className="rounded border bg-muted px-1 font-mono text-[10px] text-muted-foreground">
          Esc
        </kbd>
      </Button>
    </div>
  );
}
