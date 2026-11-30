'use client';

import {
  flip,
  offset,
  shift,
  useDismiss,
  useInteractions,
} from '@floating-ui/react';
import {
  BoldIcon,
  Code2Icon,
  ItalicIcon,
  StrikethroughIcon,
  UnderlineIcon,
  WandSparklesIcon,
} from 'lucide-react';
import { AIPlugin } from 'platejs/ai/react';
import {
  type RangeGeometry,
  BoldPlugin,
  CodePlugin,
  ItalicPlugin,
  StrikethroughPlugin,
  UnderlinePlugin,
  definePlugin,
  useComposedRef,
  useEditableRef,
  useEditor,
  useEditorFocused,
  useEditorReadOnly,
  useEditorSelector,
  useIsomorphicLayoutEffect,
  usePluginStore,
  useSelectionGeometry,
} from 'platejs/react';
import * as React from 'react';
import { createPortal } from 'react-dom';

import { ToolbarGroup, Toolbar } from '@/registry/components/editor/toolbar';
import { useCoarsePointer } from '@/registry/components/editor/toolbar-overlay';
import { useFloatingRect } from '@/registry/hooks/use-floating-rect';

import { AIToolbarButton } from './ai-toolbar-button';
import { CommentToolbarButton } from './comment-toolbar-button';
import { InlineEquationToolbarButton } from './equation-toolbar-button';
import { linkPlugin } from './link';
import { LinkToolbarButton } from './link-toolbar-button';
import { MarkToolbarButton } from './mark-toolbar-button';
import { MoreToolbarButton } from './more-toolbar-button';
import { SuggestionToolbarButton } from './suggestion-toolbar-button';
import { TurnIntoToolbarButton } from './turn-into-toolbar-button';

export function FloatingToolbarButtons() {
  const readOnly = useEditorReadOnly();

  return (
    <>
      {!readOnly && (
        <ToolbarGroup>
          <AIToolbarButton tooltip="AI commands">
            <WandSparklesIcon />
            Ask AI
          </AIToolbarButton>
        </ToolbarGroup>
      )}

      {!readOnly && (
        <ToolbarGroup>
          <TurnIntoToolbarButton />
          <StyleButtons />
          <InlineEquationToolbarButton />
          <LinkToolbarButton />
        </ToolbarGroup>
      )}

      <ToolbarGroup>
        <CommentToolbarButton />
        <SuggestionToolbarButton />

        {!readOnly && <MoreToolbarButton />}
      </ToolbarGroup>
    </>
  );
}

function StyleButtons() {
  return (
    <>
      <MarkToolbarButton plugin={BoldPlugin} tooltip="Bold">
        <BoldIcon />
      </MarkToolbarButton>

      <MarkToolbarButton plugin={ItalicPlugin} tooltip="Italic">
        <ItalicIcon />
      </MarkToolbarButton>

      <MarkToolbarButton plugin={UnderlinePlugin} tooltip="Underline">
        <UnderlineIcon />
      </MarkToolbarButton>

      <MarkToolbarButton plugin={StrikethroughPlugin} tooltip="Strikethrough">
        <StrikethroughIcon />
      </MarkToolbarButton>

      <MarkToolbarButton plugin={CodePlugin} tooltip="Code">
        <Code2Icon />
      </MarkToolbarButton>
    </>
  );
}

export function FloatingToolbar({ children }: { children?: React.ReactNode }) {
  const hasNodeSelection = useEditorSelector(
    (editor) => editor.read.selection.nodes().length > 0
  );
  const touch = useCoarsePointer();

  const editor = useEditor();
  // A bare LinkPlugin, or no link at all, has no link form to yield to.
  const linkInstalled = editor.plugin(linkPlugin).installed;

  if (hasNodeSelection) return null;

  const buttons =
    children === undefined ? <FloatingToolbarButtons /> : children;

  if (touch) {
    return linkInstalled ? (
      <LinkAwareKeyboardToolbar>{buttons}</LinkAwareKeyboardToolbar>
    ) : (
      <KeyboardToolbar isFloatingLinkOpen={false}>{buttons}</KeyboardToolbar>
    );
  }

  return linkInstalled ? (
    <LinkAwareTextFloatingToolbar>{buttons}</LinkAwareTextFloatingToolbar>
  ) : (
    <TextFloatingToolbar isFloatingLinkOpen={false}>
      {buttons}
    </TextFloatingToolbar>
  );
}

// The keyboard bar stays while the caret sits in a link and yields only to the
// link form, which needs the space above the keyboard.
function LinkAwareKeyboardToolbar({ children }: { children: React.ReactNode }) {
  const isFloatingLinkOpen = usePluginStore(
    linkPlugin,
    (state) => 'ui' in state && state.ui.kind === 'form'
  );

  return (
    <KeyboardToolbar isFloatingLinkOpen={isFloatingLinkOpen}>
      {children}
    </KeyboardToolbar>
  );
}

function LinkAwareTextFloatingToolbar({
  children,
}: {
  children: React.ReactNode;
}) {
  const isFloatingLinkOpen = usePluginStore(
    linkPlugin,
    (state) => 'ui' in state && state.ui.kind !== 'closed'
  );

  return (
    <TextFloatingToolbar isFloatingLinkOpen={isFloatingLinkOpen}>
      {children}
    </TextFloatingToolbar>
  );
}

function subscribeViewport(view: Window | null, onChange: () => void) {
  if (!view) return () => {};

  const viewport = view.visualViewport;
  const resized = viewport ?? view;

  resized.addEventListener('resize', onChange);
  viewport?.addEventListener('scroll', onChange);

  return () => {
    resized.removeEventListener('resize', onChange);
    viewport?.removeEventListener('scroll', onChange);
  };
}

function readViewportBottom(view: Window | null) {
  if (!view) return 0;

  const viewport = view.visualViewport;

  return viewport ? viewport.offsetTop + viewport.height : view.innerHeight;
}

// A page cannot move the phone's own selection menu, which opens above the selection, and iOS gives it no way to hide it, so touch screens dock the toolbar above the keyboard.
function KeyboardToolbar({
  children,
  isFloatingLinkOpen,
}: {
  children: React.ReactNode;
  isFloatingLinkOpen: boolean;
}) {
  const editor = useEditor();
  const editableRef = useEditableRef();
  const editorFocused = useEditorFocused();
  const readOnly = useEditorReadOnly();
  const isAIMenuOpen = usePluginStore(AIPlugin, 'open');
  const [ownedOverlayOpen, setOwnedOverlayOpen] = React.useState(false);
  const [barFocused, setBarFocused] = React.useState(false);
  const barRef = React.useRef<HTMLDivElement>(null);
  const open =
    !isFloatingLinkOpen &&
    !isAIMenuOpen &&
    !readOnly &&
    (editorFocused || barFocused || ownedOverlayOpen);
  const [ownerDoc, setOwnerDoc] = React.useState<Document | null>(() =>
    typeof document === 'undefined' ? null : document
  );
  useIsomorphicLayoutEffect(() => {
    setOwnerDoc(editableRef.current?.ownerDocument ?? document);
  }, [editableRef, open]);
  const ownerView = ownerDoc?.defaultView ?? null;
  const viewportBottom = React.useSyncExternalStore(
    React.useCallback(
      (onChange) => subscribeViewport(ownerView, onChange),
      [ownerView]
    ),
    () => readViewportBottom(ownerView),
    () => 0
  );

  React.useEffect(() => {
    const doc = editableRef.current?.ownerDocument ?? document;
    const NodeCtor = doc.defaultView?.Node ?? Node;
    // When the browser itself moves focus, React renders the editor's blur before the button's focus arrives. That blur names the button as its relatedTarget, and the document hears it before React does.
    const trackFocus = (event: FocusEvent) => {
      const next =
        event.type === 'focusin' ? event.target : event.relatedTarget;

      setBarFocused(
        next instanceof NodeCtor && !!barRef.current?.contains(next)
      );
    };

    doc.addEventListener('focusin', trackFocus, true);
    doc.addEventListener('focusout', trackFocus, true);

    return () => {
      doc.removeEventListener('focusin', trackFocus, true);
      doc.removeEventListener('focusout', trackFocus, true);
    };
  }, [editableRef]);

  React.useEffect(() => {
    const bar = barRef.current;

    if (!open || !bar) return undefined;

    const { style } = bar.ownerDocument.documentElement;
    const previous = style.scrollPaddingBottom;
    const reserve = () => {
      style.scrollPaddingBottom = `${bar.getBoundingClientRect().height}px`;
    };
    const observer = new ResizeObserver(reserve);

    reserve();
    observer.observe(bar);

    return () => {
      observer.disconnect();
      style.scrollPaddingBottom = previous;
    };
  }, [open]);

  React.useEffect(() => {
    const bar = barRef.current;
    const document = bar?.ownerDocument;
    const view = document?.defaultView;
    const viewport = view?.visualViewport;

    if (!open || !bar || !document || !view || !viewport) return undefined;

    let cancelReveal: (() => void) | undefined;
    let revealTimer: ReturnType<typeof globalThis.setTimeout> | undefined;
    let lastHeight = viewport.height;
    let shrinkSettlingUntil = 0;
    let shrinkHeight = viewport.height;
    const reveal = () => {
      cancelReveal?.();
      const focus = editor.read.selection()?.focus;

      cancelReveal = focus && editor.api.dom.scrollIntoView(focus);
    };
    const scheduleReveal = (delay: number) => {
      globalThis.clearTimeout(revealTimer);
      revealTimer = globalThis.setTimeout(() => {
        revealTimer = undefined;
        reveal();
      }, delay);
    };
    // Chrome reports client rects against the layout viewport and Safari against the visual one; clamping pageTop - scrollY to [0, offsetTop] matches the visible top in both.
    const isCaretWithinPreviousViewportHeight = (height: number) => {
      const selection = document.getSelection();

      if (
        !selection?.focusNode ||
        !editableRef.current?.contains(selection.focusNode)
      ) {
        return false;
      }

      const { focusNode, focusOffset } = selection;
      const caret = document.createRange();

      caret.setStart(focusNode, focusOffset);

      const rangeRect = caret.getClientRects()[0];
      const rect =
        rangeRect &&
        (rangeRect.height > 0 ||
          rangeRect.width > 0 ||
          rangeRect.top !== 0 ||
          rangeRect.bottom !== 0)
          ? rangeRect
          : (focusNode instanceof Element
              ? focusNode
              : focusNode.parentElement
            )?.getBoundingClientRect();

      if (!rect) return false;

      const visibleTop = Math.min(
        Math.max(0, viewport.pageTop - view.scrollY),
        Math.max(0, viewport.offsetTop)
      );

      return rect.bottom > visibleTop && rect.top < visibleTop + height;
    };
    // Both Chrome and Safari animate their own keyboard-open scroll after visualViewport shrinks; waiting until viewport scroll and resize settle avoids double-scrolling on iOS and prevents Chrome's pan animation from overwriting the reveal.
    const onViewportScroll = () => {
      if (
        revealTimer !== undefined ||
        (Date.now() < shrinkSettlingUntil &&
          isCaretWithinPreviousViewportHeight(shrinkHeight))
      ) {
        scheduleReveal(200);
      }
    };
    const onResize = () => {
      const previousHeight = lastHeight;

      lastHeight = viewport.height;
      if (
        viewport.height < previousHeight &&
        isCaretWithinPreviousViewportHeight(previousHeight)
      ) {
        shrinkHeight = previousHeight;
        shrinkSettlingUntil = Date.now() + 1200;
        scheduleReveal(500);
      } else if (viewport.height > previousHeight) {
        shrinkSettlingUntil = 0;
        if (revealTimer !== undefined) {
          scheduleReveal(200);
        }
      } else if (revealTimer !== undefined) {
        scheduleReveal(200);
      }
    };

    if (viewport.height < view.innerHeight - 100) {
      shrinkHeight = view.innerHeight;
      shrinkSettlingUntil = Date.now() + 1200;
      scheduleReveal(500);
    } else {
      reveal();
    }
    viewport.addEventListener('scroll', onViewportScroll);
    viewport.addEventListener('resize', onResize);

    return () => {
      globalThis.clearTimeout(revealTimer);
      cancelReveal?.();
      viewport.removeEventListener('scroll', onViewportScroll);
      viewport.removeEventListener('resize', onResize);
    };
  }, [editableRef, editor, open]);

  if (!open || !ownerDoc?.body) return null;

  return createPortal(
    <Toolbar
      ref={barRef}
      data-editor-keep-selection-visible=""
      data-slot="keyboard-toolbar"
      onOverlayOpenChange={setOwnedOverlayOpen}
      style={{ top: viewportBottom }}
      className="fixed inset-x-0 z-50 no-scrollbar -translate-y-full overflow-x-auto border-t bg-popover p-1 whitespace-nowrap print:hidden"
    >
      {children}
    </Toolbar>,
    ownerDoc.body
  );
}

function TextFloatingToolbar({
  children,
  isFloatingLinkOpen,
}: {
  children: React.ReactNode;
  isFloatingLinkOpen: boolean;
}) {
  const editableRef = useEditableRef();
  const editorFocused = useEditorFocused();
  const isAIMenuOpen = usePluginStore(AIPlugin, 'open');
  const [selectionRange, setSelectionRange] = React.useState<Range | null>(
    null
  );
  const readOnly = useEditorReadOnly();
  const [dismissedSelection, setDismissedSelection] =
    React.useState<typeof selectionRange>(null);
  const [mouseDownOpen, setMouseDownOpen] = React.useState<boolean | null>(
    null
  );
  const [ownedOverlayOpen, setOwnedOverlayOpen] = React.useState(false);
  const [inlinePopoverOpen, setInlinePopoverOpen] = React.useState(false);
  // WebKit clears the DOM selection when an owned overlay takes focus, so the overlay alone holds the toolbar.
  const open =
    !isFloatingLinkOpen &&
    !isAIMenuOpen &&
    !inlinePopoverOpen &&
    !readOnly &&
    mouseDownOpen !== false &&
    (ownedOverlayOpen ||
      (selectionRange !== null &&
        editorFocused &&
        dismissedSelection !== selectionRange));
  const openStateRef = React.useRef(open);

  React.useEffect(() => {
    openStateRef.current = open;
  }, [open]);

  React.useEffect(() => {
    const editable = editableRef.current;
    const document = editable?.ownerDocument;

    if (!editable || !document) return undefined;

    let inlineOpen = editable.hasAttribute('data-inline-popover-open');
    let latestSelection: Range | null = null;

    setInlinePopoverOpen(inlineOpen);

    const syncInlinePopover = () => {
      const nextOpen = editable.hasAttribute('data-inline-popover-open');

      if (inlineOpen && !nextOpen && latestSelection) {
        setDismissedSelection(latestSelection);
      }
      inlineOpen = nextOpen;
      setInlinePopoverOpen(nextOpen);
    };

    const readSelection = () => {
      syncInlinePopover();
      const root = editable.getRootNode() as Document | ShadowRoot;
      const selection =
        'getSelection' in root ? root.getSelection() : document.getSelection();
      const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
      const next =
        range &&
        !range.collapsed &&
        selection?.toString() &&
        editable.contains(range.startContainer) &&
        editable.contains(range.endContainer)
          ? range
          : null;
      const same =
        latestSelection &&
        next &&
        latestSelection.startContainer === next.startContainer &&
        latestSelection.startOffset === next.startOffset &&
        latestSelection.endContainer === next.endContainer &&
        latestSelection.endOffset === next.endOffset;

      if (!same) {
        latestSelection = next ? next.cloneRange() : null;
        setSelectionRange(latestSelection);
      }
    };
    const onMouseUp = () => {
      readSelection();
      setMouseDownOpen(null);
    };
    const onMouseDown = () => {
      setMouseDownOpen(openStateRef.current);
    };

    const view = document.defaultView;
    const observer = view?.MutationObserver
      ? new view.MutationObserver(syncInlinePopover)
      : null;

    observer?.observe(editable, {
      attributeFilter: ['data-inline-popover-open'],
      attributes: true,
    });

    document.addEventListener('mouseup', onMouseUp);
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('selectionchange', readSelection);
    readSelection();

    return () => {
      observer?.disconnect();
      document.removeEventListener('mouseup', onMouseUp);
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('selectionchange', readSelection);
    };
  }, [editableRef]);

  if (!open) return null;

  return (
    <PositionedFloatingToolbar
      ownedOverlayOpen={ownedOverlayOpen}
      onOpenChange={(nextOpen) => {
        setDismissedSelection(nextOpen ? null : selectionRange);
      }}
      onOverlayOpenChange={setOwnedOverlayOpen}
    >
      {children}
    </PositionedFloatingToolbar>
  );
}

function PositionedFloatingToolbar({
  children,
  onOpenChange,
  onOverlayOpenChange,
  ownedOverlayOpen,
}: {
  children: React.ReactNode;
  onOpenChange: (open: boolean) => void;
  onOverlayOpenChange: (open: boolean) => void;
  ownedOverlayOpen: boolean;
}) {
  const editableRef = useEditableRef();
  const geometry = useSelectionGeometry({ editableRef });
  const lastGeometryRef = React.useRef<RangeGeometry | null>(null);
  const [heldGeometry, setHeldGeometry] = React.useState<RangeGeometry | null>(
    null
  );

  useIsomorphicLayoutEffect(() => {
    if (geometry) {
      lastGeometryRef.current = geometry;
    }
    if (ownedOverlayOpen) {
      const next = geometry ?? lastGeometryRef.current;

      setHeldGeometry((prev) => (prev === next ? prev : next));
    } else {
      setHeldGeometry((prev) => (prev === null ? prev : null));
    }
  }, [geometry, ownedOverlayOpen]);

  const activeGeometry = geometry ?? (ownedOverlayOpen ? heldGeometry : null);
  const floating = useFloatingRect(activeGeometry, {
    hideWhenClipped: !ownedOverlayOpen,
    open: true,
    middleware: [
      offset(12),
      flip({
        fallbackPlacements: [
          'top-start',
          'top-end',
          'bottom-start',
          'bottom-end',
        ],
        padding: 12,
      }),
      shift({ padding: 8 }),
    ],
    placement: 'top',
    onOpenChange,
  });
  const dismiss = useDismiss(floating.context, {
    escapeKey: false,
    outsidePress: (event) => {
      const Element =
        floating.elements.floating?.ownerDocument.defaultView?.Element;
      return (
        !Element ||
        !(event.target instanceof Element) ||
        !event.target.closest('[class~="ignore-click-outside/toolbar"]')
      );
    },
  });
  const { getFloatingProps } = useInteractions([dismiss]);
  const ref = useComposedRef(floating.refs.setFloating);

  return (
    <Toolbar
      {...getFloatingProps()}
      ref={ref}
      onOverlayOpenChange={onOverlayOpenChange}
      style={floating.style}
      className="absolute z-50 no-scrollbar max-w-[80vw] overflow-x-auto rounded-md border bg-popover p-1 whitespace-nowrap opacity-100 shadow-md print:hidden"
    >
      {children}
    </Toolbar>
  );
}

export const FloatingToolbarPlugin = definePlugin('floatingToolbar', {
  slots: {
    caret: () => <FloatingToolbar />,
  },
});

export const FloatingToolbarKit = [FloatingToolbarPlugin] as const;
