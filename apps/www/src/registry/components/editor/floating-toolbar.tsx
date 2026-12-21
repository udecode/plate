'use client';

import { flip, offset, useDismiss, useInteractions } from '@floating-ui/react';
import { cn } from 'cn';
import { ElementApi, type NodeKey, type Path, PathApi } from 'platejs';
import { BaseDndPlugin } from 'platejs/dnd';
import {
  type Editor,
  type RangeGeometry,
  useComposedRef,
  useEditableRef,
  useEditor,
  useEditorFocused,
  useEditorOverlay,
  useEditorReadOnly,
  useEditorSelector,
  useIsomorphicLayoutEffect,
  useSelectionGeometry,
} from 'platejs/react';
import { BaseTablePlugin } from 'platejs/table';
import * as React from 'react';
import { createPortal } from 'react-dom';

import { Toolbar } from '@/registry/components/editor/toolbar';
import {
  KeyboardToolbarContext,
  KeyboardToolbarControllerContext,
  KeyboardToolbarMenuSideContext,
  type KeyboardToolbarMode,
  resolveOverlayPortalContainer,
  softKeyboardUp,
  useCoarsePointer,
  useFloatingToolbarYielded,
  useFocusWithin,
  useIsKeyboardToolbar,
  useToolbarKeyboardShortcut,
  watchViewport,
} from '@/registry/components/editor/toolbar-overlay';
import { useFloatingRect } from '@/registry/hooks/use-floating-rect';

export function hasTableCellSelection(editor: Editor): boolean {
  const dnd = editor.plugin(BaseDndPlugin);

  if (dnd.installed) return dnd.read.hasTableCellSelection();

  const table = editor.plugin(BaseTablePlugin);
  const cells = table.installed ? (table.read.selection()?.cells ?? []) : [];

  if (cells.length < 2) return false;

  const cellKeys = new Set(cells.map(([cell]) => editor.key(cell)));

  return editor.read.selection
    .nodes()
    .every(([node]) => cellKeys.has(editor.key(node)));
}

const FLOATING_TOOLBAR_MIDDLEWARE = [
  offset(8),
  flip({
    fallbackPlacements: ['bottom'],
    padding: 8,
  }),
];

export { useIsKeyboardToolbar };

export function FloatingToolbar({
  children,
  showInReadOnly = false,
}: {
  children: React.ReactNode;
  showInReadOnly?: boolean;
}) {
  const editableRef = useEditableRef();
  const [editableElement, setEditableElement] =
    React.useState<HTMLElement | null>(null);
  const selectionState = useEditorSelector(
    (editor) => {
      const hasNodes = editor.read.selection.nodes().length > 0;

      return {
        hasBlockNodeSelection: hasNodes && !hasTableCellSelection(editor),
        hasNodeSelection: hasNodes,
      };
    },
    {
      dependsOn: 'selection',
      equalityFn: (a, b) =>
        a.hasBlockNodeSelection === b.hasBlockNodeSelection &&
        a.hasNodeSelection === b.hasNodeSelection,
    }
  );

  useIsomorphicLayoutEffect(() => {
    const { current } = editableRef;

    if (current !== editableElement) setEditableElement(current);
  });

  const touch = useCoarsePointer(editableElement?.ownerDocument);

  if (selectionState.hasNodeSelection && !touch) return null;

  return touch ? (
    <KeyboardToolbar
      editableElement={editableElement}
      hasNodeSelection={selectionState.hasBlockNodeSelection}
      showInReadOnly={showInReadOnly}
    >
      {children}
    </KeyboardToolbar>
  ) : (
    <TextFloatingToolbar
      editableElement={editableElement}
      showInReadOnly={showInReadOnly}
    >
      {children}
    </TextFloatingToolbar>
  );
}

function subscribeViewport(view: Window | null, onChange: () => void) {
  if (!view) return () => {};

  const viewport = view.visualViewport;

  view.addEventListener('resize', onChange);
  view.addEventListener('scroll', onChange, { passive: true });
  viewport?.addEventListener('resize', onChange);
  viewport?.addEventListener('scroll', onChange);

  return () => {
    view.removeEventListener('resize', onChange);
    view.removeEventListener('scroll', onChange);
    viewport?.removeEventListener('resize', onChange);
    viewport?.removeEventListener('scroll', onChange);
  };
}

function findVerticalScrollContainer(
  el: HTMLElement | null,
  { requireOverflow = false }: { requireOverflow?: boolean } = {}
): HTMLElement | null {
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
      (!requireOverflow || node.scrollHeight > node.clientHeight + 1)
    ) {
      return node;
    }

    node = node.parentElement;
  }

  return null;
}

const KEYBOARD_TOOLBAR_INSET_X = 8;
const KEYBOARD_TOOLBAR_FLOAT_GAP = 6;
const KEYBOARD_TOOLBAR_CARET_GAP = 10;
const KEYBOARD_TOOLBAR_SELECTION_GAP = 24;
const KEYBOARD_TOOLBAR_OS_MENU_TOP_DANGER = 96;
const KEYBOARD_TOOLBAR_OS_MENU_CERTAIN_FLIP = 64;
const KEYBOARD_TOOLBAR_OS_MENU_BELOW_GAP = 76;
const KEYBOARD_TOOLBAR_OS_MENU_ABOVE_BAND = 66;
const KEYBOARD_TOOLBAR_MIN_BOUND_WIDTH = 200;
const KEYBOARD_TOOLBAR_SHORT_VIEWPORT_HEIGHT = 320;
const KEYBOARD_TOOLBAR_MIN_DOWNWARD_MENU_SPACE = 180;
const KEYBOARD_TOOLBAR_MIN_UPWARD_MENU_SPACE = 120;
const TOUCH_TAP_MAX_MOVE_PX = 10;
const TOUCH_TAP_MAX_DURATION_MS = 350;
const INTERACTIVE_EDITABLE_SELECTOR =
  'button, input, textarea, select, label, summary, [role="button"], [role="checkbox"], [role="menuitem"], [role="option"], [role="switch"], [contenteditable="false"]';
const TOOLBAR_OVERLAY_SELECTOR =
  '.ignore-click-outside\\/toolbar, [data-slot="dropdown-menu-content"], [data-slot="sheet-content"], [role="menu"], [role="dialog"]';

type KeyboardToolbarAnchor = {
  bottom: number;
  expanded: boolean;
  top: number;
};

type PreviewHighlightRect = {
  height: number;
  left: number;
  top: number;
  width: number;
};

type KeyboardToolbarBounds = {
  dockedBottom: boolean;
  dockedTop: boolean;
  hidden: boolean;
  insetLeft: number;
  insetRight: number;
  maxWidth: number;
  menuMaxHeight: number;
  menuSide: 'bottom' | 'top';
  previewHighlight: PreviewHighlightRect | null;
  shortViewport: boolean;
  top: number;
};

function findKeyboardToolbarCanvas(el: HTMLElement | null): HTMLElement | null {
  if (!el) return null;

  return el.closest<HTMLElement>('[data-slot="editor-container"]') ?? el;
}

function findVerticalScrollAncestors(el: HTMLElement | null): HTMLElement[] {
  const view = el?.ownerDocument.defaultView;

  if (!el || !view) return [];

  const ancestors: HTMLElement[] = [];
  let node = el.parentElement;

  while (
    node &&
    node !== el.ownerDocument.documentElement &&
    node !== el.ownerDocument.body
  ) {
    const { overflowY } = view.getComputedStyle(node);

    if (
      overflowY === 'auto' ||
      overflowY === 'scroll' ||
      overflowY === 'overlay'
    ) {
      ancestors.push(node);
    }

    node = node.parentElement;
  }

  return ancestors;
}

function isNonZeroRect(rect: DOMRect | undefined | null): rect is DOMRect {
  return Boolean(
    rect &&
    (rect.height > 0 || rect.width > 0 || rect.top !== 0 || rect.bottom !== 0)
  );
}

function isInteractiveEditableTarget(
  target: Element,
  editable: HTMLElement
): boolean {
  const interactive = target.closest(INTERACTIVE_EDITABLE_SELECTOR);

  return Boolean(
    interactive && interactive !== editable && editable.contains(interactive)
  );
}

function resolveTappedEditableBlock(
  editor: Editor,
  editable: HTMLElement,
  target: Node
): { key: NodeKey; path: Path } | null {
  let cursor: Element | null =
    target.nodeType === 1 ? (target as Element) : target.parentElement;

  while (cursor && cursor !== editable) {
    const path = editor.api.dom.toPath(cursor);

    if (path && path.length > 0) {
      const entry = editor.read.nodes.block({ at: path, mode: 'lowest' });

      if (
        entry &&
        ElementApi.isElement(entry[0]) &&
        !editor.read.schema.isVoid(entry[0]) &&
        editor.read.points.end(entry[1])
      ) {
        return { key: editor.key(entry[0]), path: entry[1] };
      }
    }

    cursor = cursor.parentElement;
  }

  return null;
}

function readRangeRect(range: Range | null): DOMRect | null {
  if (!range) return null;

  const clientRects = [...range.getClientRects()].filter(isNonZeroRect);

  if (clientRects.length > 0) {
    return range.collapsed
      ? clientRects[0]
      : (clientRects.at(-1) ?? clientRects[0]);
  }

  const bounding = range.getBoundingClientRect();

  return isNonZeroRect(bounding) ? bounding : null;
}

function resolveTappedBlockPoint(
  editor: Editor,
  blockPath: Path,
  touch: Touch | undefined,
  target: EventTarget | null
) {
  if (touch) {
    const resolved = editor.api.dom.resolveEventRange({
      clientX: touch.clientX,
      clientY: touch.clientY,
      target,
    });
    const focus = resolved?.focus;

    if (
      focus &&
      Array.isArray(focus.path) &&
      typeof focus.offset === 'number' &&
      PathApi.isCommon(blockPath, focus.path)
    ) {
      return focus;
    }
  }

  return editor.read.points.end(blockPath);
}

function readPreviewSelectionRect(
  editor: Editor,
  previewBlockKey: NodeKey | null
): DOMRect | null {
  if (!previewBlockKey) return null;

  const modelSelection = editor.read.selection();

  if (modelSelection?.focus) {
    const domRange = editor.api.dom.toDOMRange(modelSelection);
    const rangeRect =
      domRange instanceof Range ? readRangeRect(domRange) : null;

    if (rangeRect) return rangeRect;
  }

  const domNode = editor.api.dom.resolveDOMNode(previewBlockKey);

  if (domNode instanceof Element) {
    const rect = domNode.getBoundingClientRect();

    if (isNonZeroRect(rect)) return rect;
  }

  return null;
}

function readKeyboardToolbarAnchor(
  doc: Document | null,
  editable: HTMLElement | null,
  editor: Editor,
  hasNodeSelection: boolean,
  previewBlockKey: NodeKey | null
): KeyboardToolbarAnchor | null {
  if (!doc || !editable) return null;

  const root = editable.getRootNode() as Document | ShadowRoot;
  const selection =
    'getSelection' in root ? root.getSelection() : doc.getSelection();
  const range = selection?.rangeCount ? selection.getRangeAt(0) : null;

  if (
    range &&
    editable.contains(range.startContainer) &&
    editable.contains(range.endContainer)
  ) {
    const expanded = !range.collapsed && Boolean(selection?.toString());
    const clientRects = [...range.getClientRects()].filter(isNonZeroRect);

    if (clientRects.length > 0) {
      const firstRect = clientRects[0];
      const lastRect = range.collapsed
        ? firstRect
        : (clientRects.at(-1) ?? firstRect);

      return {
        bottom: lastRect.bottom,
        expanded,
        top: firstRect.top,
      };
    }

    const bounding = range.getBoundingClientRect();

    if (isNonZeroRect(bounding)) {
      return {
        bottom: bounding.bottom,
        expanded,
        top: bounding.top,
      };
    }

    const focusNode = selection?.focusNode;
    const focusEl =
      focusNode && editable.contains(focusNode)
        ? focusNode.nodeType === 1
          ? (focusNode as Element)
          : focusNode.parentElement
        : null;
    const elRect = focusEl?.getBoundingClientRect();

    if (isNonZeroRect(elRect)) {
      return {
        bottom: elRect.bottom,
        expanded,
        top: elRect.top,
      };
    }
  }

  if (hasNodeSelection) {
    const nodes = editor.read.selection.nodes();
    const lastEntry = nodes.at(-1);
    const domNode = lastEntry
      ? editor.api.dom.resolveDOMNode(lastEntry[0])
      : null;

    if (domNode instanceof Element) {
      const rect = domNode.getBoundingClientRect();

      if (isNonZeroRect(rect)) {
        return {
          bottom: rect.bottom,
          expanded: false,
          top: rect.top,
        };
      }
    }
  }

  if (previewBlockKey) {
    const previewRect = readPreviewSelectionRect(editor, previewBlockKey);

    if (previewRect) {
      return {
        bottom: previewRect.bottom,
        expanded: false,
        top: previewRect.top,
      };
    }
  }

  return null;
}

function readViewportBottom(view: Window | null) {
  if (!view) return 0;

  const viewport = view.visualViewport;

  return viewport ? viewport.offsetTop + viewport.height : view.innerHeight;
}

function readKeyboardToolbarBounds(
  view: Window | null,
  canvas: HTMLElement | null,
  bar: HTMLElement | null,
  anchor: KeyboardToolbarAnchor | null,
  previewBlockEl?: Element | null
): KeyboardToolbarBounds {
  if (!view) {
    return {
      dockedBottom: true,
      dockedTop: false,
      hidden: false,
      insetLeft: KEYBOARD_TOOLBAR_INSET_X,
      insetRight: KEYBOARD_TOOLBAR_INSET_X,
      maxWidth: 0,
      menuMaxHeight: 240,
      menuSide: 'top',
      previewHighlight: null,
      shortViewport: false,
      top: 0,
    };
  }

  const viewport = view.visualViewport;
  const viewportLeft = viewport ? viewport.offsetLeft : 0;
  const viewportWidth = viewport ? viewport.width : view.innerWidth;
  const viewportRight = viewportLeft + viewportWidth;
  const viewportTop = viewport ? Math.max(0, viewport.offsetTop) : 0;
  const viewportHeight = viewport ? viewport.height : view.innerHeight;
  const viewportBottom = readViewportBottom(view);
  const clientToFixedOffset = viewport
    ? Math.max(
        0,
        viewport.offsetTop - Math.max(0, viewport.pageTop - view.scrollY)
      )
    : 0;
  const shortViewport =
    viewportHeight > 0 &&
    viewportHeight < KEYBOARD_TOOLBAR_SHORT_VIEWPORT_HEIGHT;
  const layoutWidth =
    view.document.documentElement?.clientWidth || view.innerWidth;
  let boundLeft = viewportLeft;
  let boundRight = viewportRight;

  if (canvas) {
    const rect = canvas.getBoundingClientRect();

    if (rect.width > 0) {
      const left = Math.max(viewportLeft, rect.left);
      const right = Math.min(viewportRight, rect.right);

      if (right - left >= KEYBOARD_TOOLBAR_MIN_BOUND_WIDTH) {
        boundLeft = left;
        boundRight = right;
      }
    }
  }

  const insetLeft = Math.max(
    KEYBOARD_TOOLBAR_INSET_X,
    Math.round(boundLeft + KEYBOARD_TOOLBAR_INSET_X)
  );
  const insetRight = Math.max(
    KEYBOARD_TOOLBAR_INSET_X,
    Math.round(layoutWidth - (boundRight - KEYBOARD_TOOLBAR_INSET_X))
  );
  const measuredBarHeight = bar?.getBoundingClientRect().height ?? 0;
  const barHeight =
    measuredBarHeight > 0 ? measuredBarHeight : shortViewport ? 42 : 46;
  const maxBottom = Math.max(
    0,
    Math.round(viewportBottom - KEYBOARD_TOOLBAR_FLOAT_GAP)
  );
  const canvasTop =
    canvas && canvas.getBoundingClientRect().height > 0
      ? canvas.getBoundingClientRect().top + clientToFixedOffset
      : viewportTop;
  const minTop = Math.min(
    Math.max(viewportTop, canvasTop),
    Math.max(viewportTop, maxBottom - barHeight - KEYBOARD_TOOLBAR_FLOAT_GAP)
  );
  const minBottom = Math.min(
    maxBottom,
    Math.round(minTop + barHeight + KEYBOARD_TOOLBAR_FLOAT_GAP)
  );

  let top = maxBottom;
  let dockedBottom = true;
  let dockedTop = false;
  let hidden = false;

  if (anchor !== null) {
    if (anchor.expanded) {
      const selTop = anchor.top + clientToFixedOffset;
      const selBottom = anchor.bottom + clientToFixedOffset;

      if (selTop >= viewportBottom - KEYBOARD_TOOLBAR_FLOAT_GAP) {
        top = Math.round(
          selBottom + KEYBOARD_TOOLBAR_SELECTION_GAP + barHeight
        );
        dockedBottom = false;
        hidden = true;
      } else if (selBottom <= viewportTop) {
        top = minBottom;
        dockedBottom = false;
      } else {
        const topClearance = selTop - viewportTop;
        const gap =
          topClearance < KEYBOARD_TOOLBAR_OS_MENU_TOP_DANGER
            ? KEYBOARD_TOOLBAR_OS_MENU_BELOW_GAP
            : KEYBOARD_TOOLBAR_SELECTION_GAP;
        const desiredBottom = Math.round(selBottom + gap + barHeight);

        if (desiredBottom <= maxBottom) {
          top = Math.max(minBottom, desiredBottom);
          dockedBottom = false;
        } else {
          const canTopClearSelection = topClearance >= barHeight + 4;
          const topClearOfOsMenu =
            topClearance < KEYBOARD_TOOLBAR_OS_MENU_CERTAIN_FLIP ||
            topClearance >= barHeight + KEYBOARD_TOOLBAR_OS_MENU_ABOVE_BAND;

          if (canTopClearSelection && topClearOfOsMenu) {
            top = Math.round(viewportTop + 2);
            dockedBottom = false;
            dockedTop = true;
          } else {
            top = maxBottom;
            dockedBottom = true;
          }
        }
      }
    } else {
      const desiredBottom = Math.round(
        anchor.bottom +
          clientToFixedOffset +
          KEYBOARD_TOOLBAR_CARET_GAP +
          barHeight
      );

      if (desiredBottom > maxBottom) {
        top = desiredBottom;
        dockedBottom = false;
        hidden = true;
      } else {
        top = Math.max(minBottom, desiredBottom);
        dockedBottom = false;
      }
    }
  }

  const barTop = dockedTop ? top : top - barHeight;
  const barBottom = dockedTop ? top + barHeight : top;
  const spaceAbove = Math.max(0, barTop - viewportTop);
  const spaceBelow = Math.max(0, viewportBottom - barBottom);
  const menuSide: 'bottom' | 'top' =
    spaceBelow > spaceAbove &&
    (spaceBelow >= KEYBOARD_TOOLBAR_MIN_DOWNWARD_MENU_SPACE ||
      spaceAbove < KEYBOARD_TOOLBAR_MIN_UPWARD_MENU_SPACE)
      ? 'bottom'
      : 'top';
  const availableMenuSpace = menuSide === 'bottom' ? spaceBelow : spaceAbove;
  const menuMaxHeight = Math.max(120, Math.floor(availableMenuSpace - 16));
  let previewHighlight: PreviewHighlightRect | null = null;

  if (previewBlockEl) {
    const blockRect = previewBlockEl.getBoundingClientRect();

    if (isNonZeroRect(blockRect)) {
      const left = Math.max(boundLeft + 2, Math.round(blockRect.left - 4));
      const right = Math.min(boundRight - 2, Math.round(blockRect.right + 4));
      const highlightTop = Math.max(
        Math.max(viewportTop, canvasTop),
        Math.round(blockRect.top + clientToFixedOffset - 2)
      );
      const highlightBottom = Math.min(
        viewportBottom,
        Math.round(blockRect.bottom + clientToFixedOffset + 2)
      );

      if (right > left && highlightBottom > highlightTop) {
        previewHighlight = {
          height: highlightBottom - highlightTop,
          left,
          top: highlightTop,
          width: right - left,
        };
      }
    }
  }

  return {
    dockedBottom,
    dockedTop,
    hidden,
    insetLeft,
    insetRight,
    maxWidth: Math.max(
      0,
      Math.round(boundRight - boundLeft - KEYBOARD_TOOLBAR_INSET_X * 2)
    ),
    menuMaxHeight,
    menuSide,
    previewHighlight,
    shortViewport,
    top,
  };
}

function samePreviewHighlight(
  a: PreviewHighlightRect | null,
  b: PreviewHighlightRect | null
) {
  if (a === b) return true;
  if (!a || !b) return false;

  return (
    a.height === b.height &&
    a.left === b.left &&
    a.top === b.top &&
    a.width === b.width
  );
}

function sameKeyboardToolbarBounds(
  a: KeyboardToolbarBounds,
  b: KeyboardToolbarBounds
) {
  return (
    a.dockedBottom === b.dockedBottom &&
    a.dockedTop === b.dockedTop &&
    a.hidden === b.hidden &&
    a.insetLeft === b.insetLeft &&
    a.insetRight === b.insetRight &&
    a.maxWidth === b.maxWidth &&
    a.menuMaxHeight === b.menuMaxHeight &&
    a.menuSide === b.menuSide &&
    samePreviewHighlight(a.previewHighlight, b.previewHighlight) &&
    a.shortViewport === b.shortViewport &&
    a.top === b.top
  );
}

// Mobile browsers give pages no API to hide or read the OS selection menu, which opens above an expanded selection and flips below it near the viewport top, so KeyboardToolbar anchors below the caret when typing and clears the OS menu band when text is selected.
function KeyboardToolbar({
  children,
  editableElement,
  hasNodeSelection,
  showInReadOnly,
}: {
  children: React.ReactNode;
  editableElement: HTMLElement | null;
  hasNodeSelection: boolean;
  showInReadOnly: boolean;
}) {
  const editor = useEditor();
  const editableRef = useEditableRef();
  const editorFocused = useEditorFocused();
  const readOnly = useEditorReadOnly();
  const { yielded } = useFloatingToolbarYielded('keyboard');
  const { yielded: caretOverlayOpen } = useFloatingToolbarYielded('desktop');
  const [ownedOverlayOpen, setOwnedOverlayOpen] = React.useState(false);
  const [blockPreviewOpen, setBlockPreviewOpen] = React.useState(false);
  const barRef = React.useRef<HTMLDivElement>(null);
  const previewBlockState = useEditorSelector(
    (current) => {
      const selection = current.read.selection();

      if (!selection?.focus) {
        return { key: null as NodeKey | null, layoutKey: '' };
      }

      const entry = current.read.nodes.block({
        at: selection.focus.path,
        mode: 'lowest',
      });

      if (!entry) {
        return { key: null as NodeKey | null, layoutKey: '' };
      }

      const key = current.key(entry[0]);

      return {
        key,
        layoutKey: `${key}:${entry[1].join(',')}:${entry[0].type}`,
      };
    },
    {
      dependsOn: ['selection', 'structure', 'properties'],
      equalityFn: (a, b) => a.key === b.key && a.layoutKey === b.layoutKey,
    }
  );
  const ownerDoc =
    editableElement?.ownerDocument ??
    (typeof document === 'undefined' ? null : document);
  const ownerView = ownerDoc?.defaultView ?? null;
  const barFocused = useFocusWithin(barRef, { doc: ownerDoc });
  const trackDomSelection = !readOnly || showInReadOnly;
  const hasDomSelection = React.useSyncExternalStore(
    React.useCallback(
      (onChange) => {
        if (!trackDomSelection || !ownerDoc) return () => {};

        ownerDoc.addEventListener('selectionchange', onChange);

        return () => {
          ownerDoc.removeEventListener('selectionchange', onChange);
        };
      },
      [ownerDoc, trackDomSelection]
    ),
    () => {
      if (!trackDomSelection || !editableElement || !ownerDoc) {
        return false;
      }

      const root = editableElement.getRootNode() as Document | ShadowRoot;
      const selection =
        'getSelection' in root ? root.getSelection() : ownerDoc.getSelection();
      const range = selection?.rangeCount ? selection.getRangeAt(0) : null;

      return Boolean(
        range &&
        !range.collapsed &&
        selection?.toString() &&
        editableElement.contains(range.startContainer) &&
        editableElement.contains(range.endContainer)
      );
    },
    () => false
  );

  const blockPreviewBlocked =
    editorFocused ||
    readOnly ||
    yielded ||
    hasNodeSelection ||
    hasDomSelection ||
    previewBlockState.key === null;
  const [wasBlockPreviewBlocked, setWasBlockPreviewBlocked] =
    React.useState(blockPreviewBlocked);

  if (blockPreviewBlocked !== wasBlockPreviewBlocked) {
    setWasBlockPreviewBlocked(blockPreviewBlocked);
    if (blockPreviewBlocked && blockPreviewOpen) {
      setBlockPreviewOpen(false);
    }
  }

  const blockPreviewActive = blockPreviewOpen && !blockPreviewBlocked;
  const toolbarMode: KeyboardToolbarMode = blockPreviewActive
    ? 'block-preview'
    : 'keyboard';
  const activePreviewKey = blockPreviewActive ? previewBlockState.key : null;

  const open =
    !yielded &&
    (!readOnly || showInReadOnly) &&
    (editorFocused ||
      blockPreviewActive ||
      barFocused ||
      ownedOverlayOpen ||
      (!readOnly && hasNodeSelection) ||
      hasDomSelection);
  const canvas = findKeyboardToolbarCanvas(editableElement);
  const blockPreviewActiveRef = React.useRef(blockPreviewActive);
  const previewBlockKeyRef = React.useRef<NodeKey | null>(
    previewBlockState.key
  );
  const barPressingRef = React.useRef(false);
  const barPressReleaseTimerRef = React.useRef<
    ReturnType<typeof globalThis.setTimeout> | undefined
  >(undefined);
  const holdAnchorRef = React.useRef(barFocused || ownedOverlayOpen);
  const [bounds, setBounds] = React.useState<KeyboardToolbarBounds>(() =>
    readKeyboardToolbarBounds(ownerView, canvas, null, null)
  );
  const keyboardOpen = React.useSyncExternalStore(
    React.useCallback(
      (onChange) => subscribeViewport(ownerView, onChange),
      [ownerView]
    ),
    () => softKeyboardUp(ownerDoc ?? undefined),
    () => false
  );

  useIsomorphicLayoutEffect(() => {
    blockPreviewActiveRef.current = blockPreviewActive;
    previewBlockKeyRef.current = previewBlockState.key;
  }, [blockPreviewActive, previewBlockState.key]);

  // Stage 2 -> Stage 3 touch flow: first tap on an unfocused block opens the
  // toolbar without raising the soft keyboard; tapping the same active block
  // again lets native touch focus place the caret and open the keyboard.
  React.useEffect(() => {
    const editable = editableElement ?? editableRef.current;

    if (!editable || !ownerDoc || readOnly) return undefined;

    const ElementCtor = ownerView?.Element ?? Element;
    let pending: {
      cancelled: boolean;
      key: NodeKey;
      path: Path;
      startTime: number;
      startX: number;
      startY: number;
      touchId: number;
    } | null = null;

    const hasExpandedSelectionInEditable = () => {
      const root = editable.getRootNode() as Document | ShadowRoot;
      const selection =
        'getSelection' in root ? root.getSelection() : ownerDoc.getSelection();
      const range = selection?.rangeCount ? selection.getRangeAt(0) : null;

      return Boolean(
        range &&
        !range.collapsed &&
        selection?.toString() &&
        editable.contains(range.startContainer) &&
        editable.contains(range.endContainer)
      );
    };

    const onTouchStart = (event: TouchEvent) => {
      if (
        editor.api.dom.isFocused() ||
        event.touches.length !== 1 ||
        hasExpandedSelectionInEditable()
      ) {
        pending = null;

        return;
      }

      const touch = event.touches[0];
      const { target } = event;

      if (!touch || !(target instanceof Node) || !editable.contains(target)) {
        pending = null;

        return;
      }

      const targetEl =
        target instanceof ElementCtor ? target : target.parentElement;

      if (!targetEl || isInteractiveEditableTarget(targetEl, editable)) {
        pending = null;

        return;
      }

      const block = resolveTappedEditableBlock(editor, editable, target);

      if (!block) {
        pending = null;

        return;
      }

      pending = {
        cancelled: false,
        key: block.key,
        path: block.path,
        startTime: Date.now(),
        startX: touch.clientX,
        startY: touch.clientY,
        touchId: touch.identifier,
      };
    };

    const onTouchMove = (event: TouchEvent) => {
      if (!pending || pending.cancelled) return;

      for (const touch of event.changedTouches) {
        if (touch.identifier !== pending.touchId) continue;

        if (
          Math.hypot(
            touch.clientX - pending.startX,
            touch.clientY - pending.startY
          ) > TOUCH_TAP_MAX_MOVE_PX
        ) {
          pending.cancelled = true;
        }
        break;
      }
    };

    const onTouchCancel = () => {
      pending = null;
    };

    const onTouchEnd = (event: TouchEvent) => {
      const tap = pending;

      pending = null;
      if (
        !tap ||
        tap.cancelled ||
        event.defaultPrevented ||
        Date.now() - tap.startTime > TOUCH_TAP_MAX_DURATION_MS ||
        editor.api.dom.isFocused() ||
        hasExpandedSelectionInEditable()
      ) {
        return;
      }

      if (
        blockPreviewActiveRef.current &&
        previewBlockKeyRef.current === tap.key
      ) {
        return;
      }

      const tappedPoint = resolveTappedBlockPoint(
        editor,
        tap.path,
        event.changedTouches[0],
        event.target
      );

      if (!tappedPoint) return;

      event.preventDefault();
      editor.update({ history: 'skip' }).selection.set(tappedPoint);
      previewBlockKeyRef.current = tap.key;
      blockPreviewActiveRef.current = true;
      setBlockPreviewOpen(true);
    };

    editable.addEventListener('touchstart', onTouchStart, { passive: true });
    editable.addEventListener('touchmove', onTouchMove, { passive: true });
    editable.addEventListener('touchcancel', onTouchCancel, { passive: true });
    editable.addEventListener('touchend', onTouchEnd, { passive: false });

    return () => {
      editable.removeEventListener('touchstart', onTouchStart);
      editable.removeEventListener('touchmove', onTouchMove);
      editable.removeEventListener('touchcancel', onTouchCancel);
      editable.removeEventListener('touchend', onTouchEnd);
    };
  }, [editableElement, editableRef, editor, ownerDoc, ownerView, readOnly]);

  React.useEffect(() => {
    if (!blockPreviewActive || !ownerDoc) return undefined;

    const editable = editableElement ?? editableRef.current;
    const ElementCtor = ownerView?.Element ?? Element;
    const NodeCtor = ownerView?.Node ?? Node;

    const onOutsidePointerDown = (event: PointerEvent) => {
      const { target } = event;

      if (!(target instanceof NodeCtor)) return;
      if (editable?.contains(target) || barRef.current?.contains(target)) {
        return;
      }

      const targetEl =
        target instanceof ElementCtor ? target : target.parentElement;

      if (targetEl?.closest(TOOLBAR_OVERLAY_SELECTOR)) return;

      blockPreviewActiveRef.current = false;
      setBlockPreviewOpen(false);
    };

    ownerDoc.addEventListener('pointerdown', onOutsidePointerDown, true);

    return () => {
      ownerDoc.removeEventListener('pointerdown', onOutsidePointerDown, true);
    };
  }, [blockPreviewActive, editableElement, editableRef, ownerDoc, ownerView]);

  const controller = React.useMemo(
    () => ({
      dismiss: () => {
        blockPreviewActiveRef.current = false;
        setBlockPreviewOpen(false);
        editor.api.dom.blur();
      },
      mode: toolbarMode,
      openKeyboard: () => {
        blockPreviewActiveRef.current = false;
        setBlockPreviewOpen(false);
        editor.api.dom.focus();
      },
    }),
    [editor, toolbarMode]
  );

  useIsomorphicLayoutEffect(() => {
    holdAnchorRef.current = barFocused || ownedOverlayOpen;
  }, [barFocused, ownedOverlayOpen]);

  React.useEffect(
    () => () => {
      globalThis.clearTimeout(barPressReleaseTimerRef.current);
      barPressingRef.current = false;
    },
    []
  );

  const handleBarPressStart = React.useCallback(() => {
    barPressingRef.current = true;
    globalThis.clearTimeout(barPressReleaseTimerRef.current);

    if (!ownerView) return;

    const release = () => {
      ownerView.removeEventListener('pointerup', release, true);
      ownerView.removeEventListener('pointercancel', release, true);
      ownerView.removeEventListener('touchend', release, true);
      ownerView.removeEventListener('touchcancel', release, true);
      barPressReleaseTimerRef.current = globalThis.setTimeout(() => {
        barPressingRef.current = false;
        barPressReleaseTimerRef.current = undefined;
      }, 0);
    };

    ownerView.addEventListener('pointerup', release, true);
    ownerView.addEventListener('pointercancel', release, true);
    ownerView.addEventListener('touchend', release, true);
    ownerView.addEventListener('touchcancel', release, true);
  }, [ownerView]);

  useIsomorphicLayoutEffect(() => {
    if (!open || !ownerView || !ownerDoc) {
      return undefined;
    }

    const targetEditable = editableElement ?? editableRef.current;
    const syncBounds = () => {
      if (barPressingRef.current || holdAnchorRef.current) {
        return;
      }

      const anchor = caretOverlayOpen
        ? null
        : readKeyboardToolbarAnchor(
            ownerDoc,
            targetEditable,
            editor,
            hasNodeSelection,
            activePreviewKey
          );
      const previewBlockEl = activePreviewKey
        ? editor.api.dom.resolveDOMNode(activePreviewKey)
        : null;

      const next = readKeyboardToolbarBounds(
        ownerView,
        canvas,
        barRef.current,
        anchor,
        previewBlockEl instanceof Element ? previewBlockEl : null
      );

      setBounds((prev) =>
        sameKeyboardToolbarBounds(prev, next) ? prev : next
      );
    };

    syncBounds();

    const unsubscribeViewport = subscribeViewport(ownerView, syncBounds);
    const listening = new AbortController();
    const scrollAncestors = findVerticalScrollAncestors(targetEditable);

    for (const ancestor of scrollAncestors) {
      ancestor.addEventListener('scroll', syncBounds, {
        passive: true,
        signal: listening.signal,
      });
    }

    ownerDoc.addEventListener('selectionchange', syncBounds, {
      signal: listening.signal,
    });
    targetEditable?.addEventListener('input', syncBounds, {
      signal: listening.signal,
    });

    const ResizeObserverCtor = ownerView.ResizeObserver ?? ResizeObserver;
    const observer = ResizeObserverCtor
      ? new ResizeObserverCtor(syncBounds)
      : null;

    if (observer) {
      if (canvas) observer.observe(canvas);
      if (targetEditable && targetEditable !== canvas) {
        observer.observe(targetEditable);
      }
      if (barRef.current) observer.observe(barRef.current);
    }

    return () => {
      unsubscribeViewport();
      listening.abort();
      observer?.disconnect();
    };
  }, [
    activePreviewKey,
    barFocused,
    canvas,
    caretOverlayOpen,
    editableElement,
    editableRef,
    editor,
    hasNodeSelection,
    open,
    ownedOverlayOpen,
    ownerDoc,
    ownerView,
    previewBlockState.layoutKey,
  ]);

  React.useEffect(() => {
    if (!open || !ownerDoc) return undefined;

    return watchViewport(ownerDoc);
  }, [open, ownerDoc]);

  React.useEffect(() => {
    const bar = barRef.current;

    if (!open || !bar) return undefined;

    const doc = bar.ownerDocument;
    const view = doc.defaultView;
    const { style } = doc.documentElement;
    const scrollContainer = findVerticalScrollContainer(
      editableElement ?? editableRef.current
    );
    const ResizeObserverCtor = view?.ResizeObserver ?? ResizeObserver;
    const previousRoot = style.scrollPaddingBottom;
    const previousContainer = scrollContainer?.style.scrollPaddingBottom ?? '';
    const previousBarHeight = style.getPropertyValue(
      '--keyboard-toolbar-height'
    );
    const previousMenuMax = style.getPropertyValue(
      '--keyboard-toolbar-menu-max-height'
    );
    const reserve = () => {
      const barHeight = bar.getBoundingClientRect().height;
      const reservedHeight = Math.ceil(barHeight + KEYBOARD_TOOLBAR_FLOAT_GAP);
      const heightPx = `${reservedHeight}px`;

      style.scrollPaddingBottom = heightPx;
      style.setProperty('--keyboard-toolbar-height', heightPx);
      if (scrollContainer) {
        const overhang = Math.max(
          0,
          scrollContainer.getBoundingClientRect().bottom -
            readViewportBottom(view)
        );

        scrollContainer.style.scrollPaddingBottom = `${Math.ceil(overhang + reservedHeight)}px`;
      }

      style.setProperty(
        '--keyboard-toolbar-menu-max-height',
        `${bounds.menuMaxHeight}px`
      );
    };
    const observer = new ResizeObserverCtor(reserve);
    const unsubscribeViewport = subscribeViewport(view, reserve);

    reserve();
    observer.observe(bar);

    return () => {
      observer.disconnect();
      unsubscribeViewport();
      style.scrollPaddingBottom = previousRoot;
      if (scrollContainer) {
        scrollContainer.style.scrollPaddingBottom = previousContainer;
      }
      if (previousBarHeight) {
        style.setProperty('--keyboard-toolbar-height', previousBarHeight);
      } else {
        style.removeProperty('--keyboard-toolbar-height');
      }
      if (previousMenuMax) {
        style.setProperty(
          '--keyboard-toolbar-menu-max-height',
          previousMenuMax
        );
      } else {
        style.removeProperty('--keyboard-toolbar-menu-max-height');
      }
    };
  }, [bounds.menuMaxHeight, editableElement, editableRef, open]);

  React.useEffect(() => {
    const bar = barRef.current;
    const doc = bar?.ownerDocument;
    const view = doc?.defaultView;
    const viewport = view?.visualViewport;

    if (!open || !bar || !doc || !view || !viewport) return undefined;

    let cancelReveal: (() => void) | undefined;
    let revealTimer: ReturnType<typeof globalThis.setTimeout> | undefined;
    let lastHeight = viewport.height;
    let shrinkSettlingUntil = 0;
    let shrinkHeight = viewport.height;
    const reveal = () => {
      cancelReveal?.();
      const focus = editor.read.selection()?.focus;
      const barRect = bar.getBoundingClientRect();
      const targetEditable = editableElement ?? editableRef.current;
      const selection = doc.getSelection();
      const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
      const expanded = Boolean(
        range && !range.collapsed && selection?.toString()
      );
      const anchorGap = expanded
        ? KEYBOARD_TOOLBAR_SELECTION_GAP
        : KEYBOARD_TOOLBAR_CARET_GAP;

      cancelReveal =
        focus &&
        editor.api.dom.scrollIntoView(focus, {
          block: 'nearest',
          scrollMargin: {
            bottom:
              Math.ceil(barRect.height) +
              KEYBOARD_TOOLBAR_FLOAT_GAP +
              anchorGap,
          },
          scrollMode: 'if-needed',
        });

      const readSelectionEndRect = () => {
        if (!range || !targetEditable?.contains(range.endContainer)) {
          return readPreviewSelectionRect(editor, activePreviewKey);
        }

        const rects = [...range.getClientRects()].filter(isNonZeroRect);

        if (rects.length > 0) {
          return range.collapsed ? rects[0] : (rects.at(-1) ?? rects[0]);
        }

        return range.getBoundingClientRect();
      };
      const caretRect = readSelectionEndRect();
      const clientToFixedOffset = Math.max(
        0,
        viewport.offsetTop - Math.max(0, viewport.pageTop - view.scrollY)
      );
      const visibleBottom =
        viewport.offsetTop + viewport.height - clientToFixedOffset;
      const barHeight = barRect.height || 46;
      const maxCaretBottom =
        visibleBottom - KEYBOARD_TOOLBAR_FLOAT_GAP - barHeight - anchorGap;

      if (
        caretRect &&
        (caretRect.height > 0 || caretRect.width > 0) &&
        maxCaretBottom > 0 &&
        caretRect.bottom > maxCaretBottom
      ) {
        const delta = Math.ceil(caretRect.bottom - maxCaretBottom);
        const scrollContainer = findVerticalScrollContainer(targetEditable, {
          requireOverflow: true,
        });

        if (scrollContainer) {
          scrollContainer.scrollBy(0, delta);
          const nextCaretRect = readSelectionEndRect();

          if (
            nextCaretRect &&
            (nextCaretRect.height > 0 || nextCaretRect.width > 0) &&
            nextCaretRect.bottom > maxCaretBottom
          ) {
            view.scrollBy(0, Math.ceil(nextCaretRect.bottom - maxCaretBottom));
          }
        } else {
          view.scrollBy(0, delta);
        }
      }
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
      const targetEditable = editableElement ?? editableRef.current;
      const selection = doc.getSelection();

      if (
        !selection?.focusNode ||
        !targetEditable?.contains(selection.focusNode)
      ) {
        return false;
      }

      const { focusNode, focusOffset } = selection;
      const caret = doc.createRange();

      caret.setStart(focusNode, focusOffset);

      const rangeRect = caret.getClientRects()[0];
      const rect =
        rangeRect &&
        (rangeRect.height > 0 ||
          rangeRect.width > 0 ||
          rangeRect.top !== 0 ||
          rangeRect.bottom !== 0)
          ? rangeRect
          : (focusNode.nodeType === 1
              ? (focusNode as Element)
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
    const onSelectionChange = () => {
      const targetEditable = editableElement ?? editableRef.current;
      const selection = doc.getSelection();

      if (
        !selection?.focusNode ||
        !targetEditable?.contains(selection.focusNode)
      ) {
        return;
      }

      scheduleReveal(Date.now() < shrinkSettlingUntil ? 200 : 0);
    };

    if (viewport.height < view.innerHeight - 100) {
      shrinkHeight = view.innerHeight;
      shrinkSettlingUntil = Date.now() + 1200;
      scheduleReveal(500);
    } else {
      reveal();
    }
    doc.addEventListener('selectionchange', onSelectionChange);
    viewport.addEventListener('scroll', onViewportScroll);
    viewport.addEventListener('resize', onResize);

    return () => {
      globalThis.clearTimeout(revealTimer);
      cancelReveal?.();
      doc.removeEventListener('selectionchange', onSelectionChange);
      viewport.removeEventListener('scroll', onViewportScroll);
      viewport.removeEventListener('resize', onResize);
    };
  }, [
    activePreviewKey,
    editableElement,
    editableRef,
    editor,
    open,
    previewBlockState.layoutKey,
  ]);

  const portalRoot =
    resolveOverlayPortalContainer(editableElement) ?? ownerDoc?.body ?? null;

  if (!open || !portalRoot) return null;

  const toolbarStyle = {
    '--keyboard-toolbar-left': `${bounds.insetLeft}px`,
    '--keyboard-toolbar-right': `${bounds.insetRight}px`,
    '--keyboard-toolbar-top': bounds.dockedTop ? `${bounds.top}px` : undefined,
    maxWidth: bounds.maxWidth > 0 ? bounds.maxWidth : undefined,
    top: bounds.dockedTop ? undefined : bounds.top,
  } as React.CSSProperties;

  return createPortal(
    <KeyboardToolbarContext.Provider value>
      <KeyboardToolbarControllerContext.Provider value={controller}>
        <KeyboardToolbarMenuSideContext.Provider value={bounds.menuSide}>
          {toolbarMode === 'block-preview' &&
            !bounds.hidden &&
            bounds.previewHighlight && (
              <div
                aria-hidden="true"
                className="pointer-events-none fixed z-30 rounded-md bg-foreground/[0.045] ring-1 ring-foreground/[0.09] transition-opacity duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none print:hidden"
                data-slot="mobile-block-preview-highlight"
                style={{
                  height: bounds.previewHighlight.height,
                  left: bounds.previewHighlight.left,
                  top: bounds.previewHighlight.top,
                  width: bounds.previewHighlight.width,
                }}
              />
            )}
          <Toolbar
            ref={barRef}
            aria-hidden={bounds.hidden || undefined}
            aria-label="Formatting toolbar"
            data-editor-keep-selection-visible=""
            data-hidden={bounds.hidden ? 'true' : undefined}
            data-keyboard-toolbar-mode={toolbarMode}
            data-slot="keyboard-toolbar"
            inert={bounds.hidden || undefined}
            onOverlayOpenChange={setOwnedOverlayOpen}
            onPointerDownCapture={handleBarPressStart}
            onTouchStartCapture={handleBarPressStart}
            style={toolbarStyle}
            className={cn(
              'fixed right-[max(var(--keyboard-toolbar-right,0.5rem),env(safe-area-inset-right))] left-[max(var(--keyboard-toolbar-left,0.5rem),env(safe-area-inset-left))] z-50 mx-auto no-scrollbar w-fit touch-pan-x overflow-x-auto overscroll-none rounded-xl border border-border bg-popover px-1.5 whitespace-nowrap shadow-md [scrollbar-width:none] print:hidden [&::-webkit-scrollbar]:hidden',
              bounds.dockedTop
                ? 'top-[max(var(--keyboard-toolbar-top,0px),env(safe-area-inset-top))]'
                : keyboardOpen || !bounds.dockedBottom
                  ? '-translate-y-full'
                  : '-translate-y-[calc(100%+env(safe-area-inset-bottom))]',
              bounds.shortViewport ? 'min-h-10 py-0.5' : 'min-h-11 py-1',
              bounds.hidden && 'pointer-events-none invisible'
            )}
          >
            {children}
          </Toolbar>
        </KeyboardToolbarMenuSideContext.Provider>
      </KeyboardToolbarControllerContext.Provider>
    </KeyboardToolbarContext.Provider>,
    portalRoot
  );
}

function sameRange(a: Range | null, b: Range | null): boolean {
  return (
    a !== null &&
    b !== null &&
    a.startContainer === b.startContainer &&
    a.startOffset === b.startOffset &&
    a.endContainer === b.endContainer &&
    a.endOffset === b.endOffset
  );
}

function TextFloatingToolbar({
  children,
  editableElement,
  showInReadOnly,
}: {
  children: React.ReactNode;
  editableElement: HTMLElement | null;
  showInReadOnly: boolean;
}) {
  const editor = useEditor();
  const editableRef = useEditableRef();
  const editorFocused = useEditorFocused();
  const readOnly = useEditorReadOnly();
  const yieldState = useFloatingToolbarYielded('desktop');
  const [selectionRange, setSelectionRange] = React.useState<Range | null>(
    null
  );
  const latestSelectionRef = React.useRef<Range | null>(null);
  const lastNonNullSelectionRef = React.useRef<Range | null>(null);
  const [dismissed, setDismissed] = React.useState(false);
  const dismissedRangeRef = React.useRef<Range | null>(null);
  const suppressDismissResetRef = React.useRef(false);
  const suppressTimerRef = React.useRef<
    ReturnType<typeof globalThis.setTimeout> | undefined
  >(undefined);
  const lastDismissSeqRef = React.useRef(yieldState.dismissSeq);
  const [mouseDownOpen, setMouseDownOpen] = React.useState<boolean | null>(
    null
  );
  const [ownedOverlayOpen, setOwnedOverlayOpen] = React.useState(false);
  const barRef = React.useRef<HTMLDivElement>(null);
  const ownerDoc =
    editableElement?.ownerDocument ??
    (typeof document === 'undefined' ? null : document);
  const barFocused = useFocusWithin(barRef, { doc: ownerDoc });

  useIsomorphicLayoutEffect(() => {
    if (yieldState.dismissSeq !== lastDismissSeqRef.current) {
      lastDismissSeqRef.current = yieldState.dismissSeq;
      const rangeToDismiss =
        latestSelectionRef.current ?? lastNonNullSelectionRef.current;

      if (rangeToDismiss) {
        dismissedRangeRef.current = rangeToDismiss.cloneRange();
        setDismissed(true);
      }
    }
  }, [yieldState.dismissSeq]);

  React.useEffect(
    () => () => {
      globalThis.clearTimeout(suppressTimerRef.current);
    },
    []
  );

  // WebKit clears the DOM selection when an owned overlay takes focus, so the overlay or focused bar holds the toolbar.
  const open =
    !yieldState.yielded &&
    (!readOnly || showInReadOnly) &&
    mouseDownOpen !== false &&
    (ownedOverlayOpen ||
      (barFocused && !dismissed) ||
      (selectionRange !== null && (editorFocused || readOnly) && !dismissed));

  useEditorOverlay(open);

  const openStateRef = React.useRef(open);
  const holdSelectionRef = React.useRef(
    barFocused || ownedOverlayOpen || yieldState.dismissActive
  );

  React.useEffect(() => {
    openStateRef.current = open;
  }, [open]);

  useIsomorphicLayoutEffect(() => {
    holdSelectionRef.current =
      barFocused || ownedOverlayOpen || yieldState.dismissActive;
  }, [barFocused, ownedOverlayOpen, yieldState.dismissActive]);

  React.useEffect(() => {
    const editable = editableElement ?? editableRef.current;
    const doc = editable?.ownerDocument;
    const view = doc?.defaultView;

    if (!editable || !doc) return undefined;

    const NodeCtor = view?.Node ?? Node;
    const ElementCtor = view?.Element ?? Element;
    let releaseFrame = 0;

    const cancelPendingRelease = () => {
      if (releaseFrame) {
        view?.cancelAnimationFrame(releaseFrame);
        releaseFrame = 0;
      }
    };

    const readSelection = () => {
      const root = editable.getRootNode() as Document | ShadowRoot;
      const selection =
        'getSelection' in root ? root.getSelection() : doc.getSelection();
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
        latestSelectionRef.current === null
          ? next === null
          : sameRange(latestSelectionRef.current, next);

      if (!same) {
        const cloned = next ? next.cloneRange() : null;

        latestSelectionRef.current = cloned;
        if (cloned) {
          lastNonNullSelectionRef.current = cloned;
        } else if (
          !holdSelectionRef.current &&
          !suppressDismissResetRef.current
        ) {
          lastNonNullSelectionRef.current = null;
        }
        setSelectionRange(cloned);

        if (suppressDismissResetRef.current) {
          if (cloned) {
            dismissedRangeRef.current = cloned;
          }
        } else if (!cloned || !sameRange(dismissedRangeRef.current, cloned)) {
          dismissedRangeRef.current = null;
          setDismissed(false);
        }
      }
    };

    const isInsideEditor = (target: EventTarget | null) => {
      if (!(target instanceof NodeCtor)) return false;
      if (editable.contains(target)) return true;

      const container = editable.closest('[data-slot="editor-container"]');

      return !!container?.contains(target);
    };

    const isInsideToolbar = (target: EventTarget | null) =>
      target instanceof NodeCtor && !!barRef.current?.contains(target);

    const isIgnoredExternal = (target: EventTarget | null) =>
      target instanceof ElementCtor &&
      !isInsideEditor(target) &&
      !!target.closest('[class~="ignore-click-outside/toolbar"]');

    const finishPointerPress = () => {
      cancelPendingRelease();
      readSelection();
      setMouseDownOpen(null);
    };

    const onPointerDown = (event: MouseEvent | PointerEvent) => {
      if (event.button !== 0 || event.ctrlKey) return;

      cancelPendingRelease();

      if (isInsideToolbar(event.target) || isIgnoredExternal(event.target)) {
        setMouseDownOpen(openStateRef.current);

        return;
      }

      setMouseDownOpen(
        isInsideEditor(event.target) ? false : openStateRef.current
      );

      if (!latestSelectionRef.current && !suppressDismissResetRef.current) {
        dismissedRangeRef.current = null;
        setDismissed(false);
      }
    };

    const onPointerUp = () => {
      // Clicking inside an existing selection collapses it in the browser's
      // default mouseup action after listeners run, so defer revealing until
      // the next animation frame when a selection was active at release.
      if (latestSelectionRef.current && view?.requestAnimationFrame) {
        cancelPendingRelease();
        releaseFrame = view.requestAnimationFrame(() => {
          releaseFrame = 0;
          readSelection();
          setMouseDownOpen(null);
        });

        return;
      }

      finishPointerPress();
    };

    // Outside-click popover closes return focus to the editor when the clicked
    // target is non-focusable; suppress the restored expanded selection so the
    // floating toolbar doesn't pop open over the document until the next change.
    const onEditableFocusIn = () => {
      if (
        !doc.documentElement?.hasAttribute('data-editor-outside-focus-restore')
      ) {
        return;
      }

      dismissedRangeRef.current =
        latestSelectionRef.current?.cloneRange() ??
        lastNonNullSelectionRef.current?.cloneRange() ??
        null;
      setDismissed(true);
      suppressDismissResetRef.current = true;
      globalThis.clearTimeout(suppressTimerRef.current);
      suppressTimerRef.current = globalThis.setTimeout(() => {
        readSelection();
        suppressDismissResetRef.current = false;
        suppressTimerRef.current = undefined;
        if (!latestSelectionRef.current) {
          dismissedRangeRef.current = null;
          setDismissed(false);
        }
      }, 0);
    };

    editable.addEventListener('focusin', onEditableFocusIn, true);
    doc.addEventListener('pointerdown', onPointerDown, true);
    doc.addEventListener('mousedown', onPointerDown);
    doc.addEventListener('pointerup', onPointerUp);
    doc.addEventListener('mouseup', onPointerUp);
    doc.addEventListener('pointercancel', finishPointerPress);
    doc.addEventListener('selectionchange', readSelection);
    view?.addEventListener('blur', finishPointerPress);
    readSelection();

    return () => {
      cancelPendingRelease();
      editable.removeEventListener('focusin', onEditableFocusIn, true);
      doc.removeEventListener('pointerdown', onPointerDown, true);
      doc.removeEventListener('mousedown', onPointerDown);
      doc.removeEventListener('pointerup', onPointerUp);
      doc.removeEventListener('mouseup', onPointerUp);
      doc.removeEventListener('pointercancel', finishPointerPress);
      doc.removeEventListener('selectionchange', readSelection);
      view?.removeEventListener('blur', finishPointerPress);
    };
  }, [editableElement, editableRef]);

  if (!open) return null;

  return (
    <PositionedFloatingToolbar
      barFocused={barFocused}
      barRef={barRef}
      editableElement={editableElement}
      ownedOverlayOpen={ownedOverlayOpen}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          const el = barRef.current;
          const doc = el?.ownerDocument;
          const NodeCtor = doc?.defaultView?.Node ?? Node;
          const returningFocus =
            !!el &&
            !!doc &&
            doc.activeElement instanceof NodeCtor &&
            el.contains(doc.activeElement);

          dismissedRangeRef.current =
            latestSelectionRef.current?.cloneRange() ??
            selectionRange?.cloneRange() ??
            lastNonNullSelectionRef.current?.cloneRange() ??
            null;
          setDismissed(true);

          if (returningFocus) {
            // Focus restoration re-exports the editor selection synchronously or on the next selectionchange tick.
            suppressDismissResetRef.current = true;
            globalThis.clearTimeout(suppressTimerRef.current);
            editor.api.dom.focus();
            suppressTimerRef.current = globalThis.setTimeout(() => {
              suppressDismissResetRef.current = false;
              suppressTimerRef.current = undefined;
            }, 0);
          }

          return;
        }

        suppressDismissResetRef.current = false;
        dismissedRangeRef.current = null;
        setDismissed(false);
      }}
      onOverlayOpenChange={setOwnedOverlayOpen}
    >
      {children}
    </PositionedFloatingToolbar>
  );
}

function PositionedFloatingToolbar({
  barFocused,
  barRef,
  children,
  editableElement,
  onOpenChange,
  onOverlayOpenChange,
  ownedOverlayOpen,
}: {
  barFocused: boolean;
  barRef: React.RefObject<HTMLDivElement | null>;
  children: React.ReactNode;
  editableElement: HTMLElement | null;
  onOpenChange: (open: boolean) => void;
  onOverlayOpenChange: (open: boolean) => void;
  ownedOverlayOpen: boolean;
}) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const modelCollapsed = useEditorSelector(
    (current) => current.read.selection.isCollapsed(),
    { dependsOn: 'selection' }
  );
  const editableRef = useEditableRef();
  const [floatingEl, setFloatingEl] = React.useState<HTMLElement | null>(null);
  const geometry = useSelectionGeometry({ editableRef });
  const collapsed = !readOnly && modelCollapsed;
  const expandedGeometry =
    !collapsed && geometry && geometry.rects.length > 0 ? geometry : null;
  const lastGeometryRef = React.useRef<RangeGeometry | null>(null);
  const [heldGeometry, setHeldGeometry] = React.useState<RangeGeometry | null>(
    null
  );
  const holdPosition = ownedOverlayOpen || barFocused;

  useIsomorphicLayoutEffect(() => {
    if (expandedGeometry) {
      lastGeometryRef.current = expandedGeometry;
    }
    if (holdPosition) {
      const next = expandedGeometry ?? lastGeometryRef.current;

      setHeldGeometry((prev) => (prev === next ? prev : next));
    } else {
      setHeldGeometry((prev) => (prev === null ? prev : null));
    }
  }, [expandedGeometry, holdPosition]);

  const activeGeometry =
    expandedGeometry ?? (holdPosition ? heldGeometry : null);
  const floating = useFloatingRect(activeGeometry, {
    anchor: editableElement,
    boundary: 'canvas',
    hideWhenClipped: !holdPosition,
    middleware: FLOATING_TOOLBAR_MIDDLEWARE,
    onOpenChange,
    open: true,
    placement: 'top',
    shiftCrossAxis: true,
    strategy: 'fixed',
  });
  const dismiss = useDismiss(floating.context, {
    escapeKey: !ownedOverlayOpen,
    outsidePress: (event) => {
      const ElementCtor =
        floating.elements.floating?.ownerDocument.defaultView?.Element;
      return (
        !ElementCtor ||
        !(event.target instanceof ElementCtor) ||
        !event.target.closest('[class~="ignore-click-outside/toolbar"]')
      );
    },
  });
  const { getFloatingProps } = useInteractions([dismiss]);
  const ref = useComposedRef(floating.refs.setFloating, setFloatingEl, barRef);

  useToolbarKeyboardShortcut(floatingEl, 'floating', {
    onEscape: () => onOpenChange(false),
    overlayOpen: ownedOverlayOpen,
  });

  useIsomorphicLayoutEffect(() => {
    const el = floatingEl;

    if (!el) return undefined;

    return () => {
      const doc = el.ownerDocument;
      const NodeCtor = doc.defaultView?.Node ?? Node;

      if (
        doc.activeElement instanceof NodeCtor &&
        el.contains(doc.activeElement)
      ) {
        editor.api.dom.focus();
      }
    };
  }, [editor, floatingEl]);

  if (!floating.portalRoot || (collapsed && !holdPosition)) return null;

  // A scrolling editor container clips absolute descendants, so the bar renders in the resolved portal root.
  return createPortal(
    <Toolbar
      {...getFloatingProps()}
      ref={ref}
      aria-label="Formatting toolbar"
      data-editor-keep-selection-visible=""
      data-floating-toolbar=""
      data-slot="floating-toolbar"
      onOverlayOpenChange={onOverlayOpenChange}
      style={floating.style}
      className="fixed z-50 no-scrollbar flex w-fit max-w-[calc(100vw-1rem)] animate-none items-center overflow-x-auto rounded-lg border border-border bg-popover p-1 whitespace-nowrap opacity-100 shadow-md transition-none [scrollbar-width:none] print:hidden [&::-webkit-scrollbar]:hidden"
    >
      {children}
    </Toolbar>,
    floating.portalRoot
  );
}
