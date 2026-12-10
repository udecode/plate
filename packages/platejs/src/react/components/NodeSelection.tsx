'use client';

import React from 'react';
import ReactDOM from 'react-dom';

import { closestShadowAware } from '../../dom';
import {
  clearEditableDOMSelection,
  containsShadowAware,
  isElementFocused,
  isNestedEditableOrInput,
  subscribeEditorDOMScope,
} from '../../dom/plite-dom.internal';
import {
  ElementApi,
  PathApi,
  SelectionApi,
  setShownSelectionAsView,
  subscribeSharedEditorViewState,
  type Descendant,
  type Element,
  type NodeSelection,
  type Path,
  type NodeKey,
} from '../../facade';
import type { Editor } from '../editor/Editor';
import {
  isPointDrag,
  tryFocusOrAppendTrailingBlockBelow,
} from '../internal/trailingBlockClick.internal';
import { useEditorEditableElement } from '../plite-react';
import { useEditor } from '../stores/plate/useEditor';
import { useEditorSelector } from '../stores/plate/useEditorSelector';

const EDITOR_ELEMENT_SELECTOR = '[data-editor-node="element"]';
const START_ATTRIBUTE = 'data-node-selection-start';
const DRAG_START_DISTANCE = 4;

const resolveDeepActiveElement = (
  root: Document | ShadowRoot
): globalThis.Element | null => {
  let active: globalThis.Element | null = root.activeElement;

  while (active?.shadowRoot?.activeElement) {
    active = active.shadowRoot.activeElement;
  }

  return active;
};

const hasExternalFocus = (
  editable: HTMLElement,
  ownerDocument: Document,
  ownerWindow: Window
): boolean => {
  const rootNode = editable.getRootNode();
  let active: globalThis.Element | null =
    'activeElement' in rootNode
      ? resolveDeepActiveElement(rootNode as Document | ShadowRoot)
      : null;

  if (!active) {
    active = resolveDeepActiveElement(ownerDocument);
  }

  if (
    !active ||
    active === ownerDocument.body ||
    active === ownerDocument.documentElement
  ) {
    try {
      const frame = ownerWindow.frameElement;
      const parentDoc = frame?.ownerDocument;

      if (parentDoc) {
        const parentActive = resolveDeepActiveElement(parentDoc);

        if (
          parentActive &&
          parentActive !== frame &&
          parentActive !== parentDoc.body &&
          parentActive !== parentDoc.documentElement
        ) {
          return true;
        }
      }
    } catch {
      // Cross-origin frame access is denied.
    }

    return false;
  }

  return active !== editable && !containsShadowAware(editable, active);
};

const isSelectionCandidate = (editor: Editor, element: Element) =>
  editor.read.schema.isBlockContent(element) &&
  editor.read.nodes.isSelectable(element);

const sameNodes = (
  left: readonly Element[] | null,
  right: readonly Element[]
) =>
  left !== null &&
  left.length === right.length &&
  left.every((node, index) => node === right[index]);

const getHighlightedElements = (editor: Editor) =>
  editor.read.selection.nodeMode() === 'object'
    ? []
    : editor.read.selection
        .nodes()
        .flatMap(([node]) => (ElementApi.isElement(node) ? [node] : []));

const SELECTION_HIGHLIGHT_DEPENDENCIES = [
  'selection',
  'properties',
  'structure',
] as const;

const samePaths = (left: readonly Path[], right: readonly Path[]) =>
  left.length === right.length &&
  left.every((path, index) => PathApi.equals(path, right[index]));

export type NodeSelectionHighlightProps = Omit<
  React.ComponentPropsWithoutRef<'div'>,
  'children'
>;

type NodeSelectionHighlightTarget = Readonly<{
  key: string;
  target: HTMLElement;
}>;

const sameHighlightTargets = (
  left: readonly NodeSelectionHighlightTarget[],
  right: readonly NodeSelectionHighlightTarget[]
) =>
  left.length === right.length &&
  left.every(
    (target, index) =>
      target.key === right[index]?.key && target.target === right[index]?.target
  );

function getHighlightTargets(
  editor: Editor,
  editable: HTMLElement,
  selectedNodes: readonly Element[],
  targetRevision: number
): readonly NodeSelectionHighlightTarget[] {
  if (selectedNodes.length === 0) return [];

  return selectedNodes.flatMap((node) => {
    if (!isSelectionCandidate(editor, node)) return [];

    const nodeKey = editor.key(node);
    const target = editor.api.dom.resolveDOMNode(nodeKey);

    return target &&
      containsShadowAware(editable, target) &&
      target.dataset.nodeSelectionHighlight !== 'self'
      ? [{ key: `${targetRevision}:${nodeKey}`, target }]
      : [];
  });
}

function NodeSelectionHighlightPortalComponent({
  className,
  style,
  target,
  ...props
}: NodeSelectionHighlightProps & { target: HTMLElement }) {
  return ReactDOM.createPortal(
    <div
      {...props}
      aria-hidden
      className={className}
      contentEditable={false}
      data-editor-root-chrome-ignore="true"
      data-slot="node-selection-highlight"
      style={{
        ...style,
        inset: 0,
        pointerEvents: 'none',
        position: 'absolute',
      }}
    />,
    target
  );
}

const NodeSelectionHighlightPortal = React.memo(
  NodeSelectionHighlightPortalComponent
);

function NodeSelectionHighlightActive({
  className,
  selectedNodes,
  style,
  ...props
}: NodeSelectionHighlightProps & {
  selectedNodes: ReturnType<typeof getHighlightedElements>;
}) {
  const editor = useEditor();
  const editable = useEditorEditableElement(editor);
  const [targetRevision, setTargetRevision] = React.useState(0);
  const targets = React.useMemo(
    () =>
      editable
        ? getHighlightTargets(editor, editable, selectedNodes, targetRevision)
        : [],
    [editable, editor, selectedNodes, targetRevision]
  );

  React.useLayoutEffect(() => {
    if (!editable || selectedNodes.length === 0) return;

    const committedTargets = getHighlightTargets(
      editor,
      editable,
      selectedNodes,
      targetRevision
    );

    if (sameHighlightTargets(targets, committedTargets)) return;

    // oxlint-disable-next-line react-doctor/no-chain-state-updates, react-doctor/no-self-updating-effect, react/set-state-in-effect -- A structural commit can replace a portal host after render; the equality guard terminates the layout-timed retry before paint.
    setTargetRevision((revision) => revision + 1);
  }, [editable, editor, selectedNodes, targetRevision, targets]);

  if (!editable) return null;

  return (
    <>
      {targets.map(({ key, target }) => (
        <NodeSelectionHighlightPortal
          {...props}
          key={key}
          className={className}
          style={style}
          target={target}
        />
      ))}
    </>
  );
}

function NodeSelectionHighlightMounted(props: NodeSelectionHighlightProps) {
  const selectedNodes = useEditorSelector(getHighlightedElements, {
    equalityFn: sameNodes,
    dependsOn: SELECTION_HIGHLIGHT_DEPENDENCIES,
  });

  if (selectedNodes.length === 0) return null;

  return (
    <NodeSelectionHighlightActive {...props} selectedNodes={selectedNodes} />
  );
}

/**
 * Renders a highlight inside each selected selectable block.
 *
 * Set `data-node-selection-highlight="self"` on a block that renders its own
 * highlight.
 */
export function NodeSelectionHighlight(props: NodeSelectionHighlightProps) {
  const editor = useEditor();
  const [hasNodeSelection, setHasNodeSelection] = React.useState(
    () => editor.read.selection.nodeMode() === 'block'
  );

  React.useEffect(() => {
    const sync = () => {
      const next = editor.read.selection.nodeMode() === 'block';

      setHasNodeSelection((prev) => (prev === next ? prev : next));
    };

    sync();

    return editor.subscribeCommit((commit) => {
      if (commit.selectionChanged || commit.changed.has('selection')) sync();
    });
  }, [editor]);

  if (!hasNodeSelection) return null;

  return <NodeSelectionHighlightMounted {...props} />;
}

type SelectionRect = Readonly<{
  height: number;
  left: number;
  top: number;
  width: number;
}>;

const rectFromPoints = (
  start: Readonly<{ x: number; y: number }>,
  end: Readonly<{ x: number; y: number }>
): SelectionRect => ({
  height: Math.abs(end.y - start.y),
  left: Math.min(start.x, end.x),
  top: Math.min(start.y, end.y),
  width: Math.abs(end.x - start.x),
});

const clipRect = (
  rect: SelectionRect,
  visible: Readonly<{
    bottom: number;
    left: number;
    right: number;
    top: number;
  }> | null
): SelectionRect => {
  if (!visible) return { height: 0, left: rect.left, top: rect.top, width: 0 };

  const left = Math.max(rect.left, visible.left);
  const top = Math.max(rect.top, visible.top);

  return {
    height: Math.max(0, Math.min(rect.top + rect.height, visible.bottom) - top),
    left,
    top,
    width: Math.max(0, Math.min(rect.left + rect.width, visible.right) - left),
  };
};

const intersects = (selection: SelectionRect, target: DOMRect) =>
  selection.left <= target.right &&
  selection.left + selection.width >= target.left &&
  selection.top <= target.bottom &&
  selection.top + selection.height >= target.top;

type SelectionEntry = Readonly<{ key: NodeKey; node: Element; path: Path }>;

type SelectionCandidate = SelectionEntry &
  Readonly<{ rect: DOMRect; target: HTMLElement }>;

type ClientPoint = Readonly<{ x: number; y: number }>;

type ContentPoint = Readonly<{ x: number; y: number }>;

type MarqueeStart = ContentPoint & {
  readonly follow?: Readonly<{
    edge: 'above' | 'below' | 'within';
    key: NodeKey;
    offset: number;
  }>;
};

const hasBox = (rect: DOMRect) => rect.width > 0 || rect.height > 0;

const distance = (value: number, low: number, high: number) =>
  Math.max(low - value, value - high, 0);

const isNearer = (
  point: ClientPoint,
  candidate: SelectionCandidate,
  nearest: SelectionCandidate
) => {
  const vertical =
    distance(point.y, candidate.rect.top, candidate.rect.bottom) -
    distance(point.y, nearest.rect.top, nearest.rect.bottom);
  if (vertical !== 0) return vertical < 0;

  const horizontal =
    distance(point.x, candidate.rect.left, candidate.rect.right) -
    distance(point.x, nearest.rect.left, nearest.rect.right);
  if (horizontal !== 0) return horizontal < 0;

  return candidate.path.length > nearest.path.length;
};

const captureStart = (
  point: ClientPoint,
  candidates: readonly SelectionCandidate[],
  content: ClientPoint
): MarqueeStart => {
  const start = { x: point.x - content.x, y: point.y - content.y };
  let nearest: SelectionCandidate | undefined;

  for (const candidate of candidates) {
    if (
      hasBox(candidate.rect) &&
      (!nearest || isNearer(point, candidate, nearest))
    ) {
      nearest = candidate;
    }
  }
  if (!nearest) return start;

  const { bottom, top } = nearest.rect;
  const follow =
    point.y < top
      ? ({ edge: 'above', offset: top - point.y } as const)
      : point.y > bottom
        ? ({ edge: 'below', offset: point.y - bottom } as const)
        : ({ edge: 'within', offset: point.y - top } as const);

  return { ...start, follow: { ...follow, key: nearest.key } };
};

const followStart = (
  start: MarqueeStart,
  candidates: readonly SelectionCandidate[],
  content: ClientPoint
): MarqueeStart => {
  const { follow } = start;
  const rect = follow
    ? candidates.find(({ key }) => key === follow.key)?.rect
    : undefined;

  if (!follow || !rect || !hasBox(rect)) return start;

  const y =
    follow.edge === 'above'
      ? rect.top - follow.offset
      : follow.edge === 'below'
        ? rect.bottom + follow.offset
        : Math.min(rect.top + follow.offset, rect.bottom);

  return { ...start, y: y - content.y };
};

const INVALIDATION_RANK = { none: 0, geometry: 1, candidates: 2 } as const;

type Invalidation = keyof typeof INVALIDATION_RANK;

const getSelectionCandidates = (
  editor: Editor,
  editable: HTMLElement
): readonly SelectionCandidate[] => {
  const entries = new Map<string, SelectionCandidate>();
  const targets = new Map<HTMLElement, HTMLElement>();

  editable
    .querySelectorAll<HTMLElement>('[data-node-selection-target]')
    .forEach((target) => {
      const owner = target.closest<HTMLElement>(EDITOR_ELEMENT_SELECTOR);

      if (owner && !targets.has(owner)) targets.set(owner, target);
    });

  editable
    .querySelectorAll<HTMLElement>(EDITOR_ELEMENT_SELECTOR)
    .forEach((element) => {
      const node = editor.api.dom.resolveNode(element);

      if (!ElementApi.isElement(node) || !isSelectionCandidate(editor, node)) {
        return;
      }

      const path = editor.read.nodes.path(node);

      if (!path) return;

      const target = targets.get(element) ?? element;

      entries.set(path.join(','), {
        key: editor.key(node),
        node,
        path,
        target,
        rect: target.getBoundingClientRect(),
      });
    });

  return [...entries.values()];
};

const getSelectionEntries = (
  editor: Editor,
  keys: readonly NodeKey[]
): readonly SelectionEntry[] =>
  keys.flatMap((key) => {
    const entry = editor.read.nodes.get(key, {
      match: ElementApi.isElement,
    });

    return entry && isSelectionCandidate(editor, entry[0])
      ? [{ key, node: entry[0], path: entry[1] }]
      : [];
  });

const getSelectableEntries = (
  candidates: readonly SelectionCandidate[],
  selectionRect: SelectionRect,
  baseEntries: readonly SelectionEntry[]
) => {
  const entries = new Map<string, SelectionEntry>();

  for (const entry of baseEntries) {
    entries.set(entry.path.join(','), entry);
  }
  for (const candidate of candidates) {
    if (intersects(selectionRect, candidate.rect)) {
      entries.set(candidate.path.join(','), candidate);
    }
  }

  const orderedEntries = [...entries.values()].sort((left, right) =>
    PathApi.compare(left.path, right.path)
  );
  const [firstEntry, ...restEntries] = orderedEntries;

  if (!firstEntry) return [];

  return SelectionApi.nodes(
    [firstEntry.path, ...restEntries.map(({ path }) => path)],
    { mode: 'block' }
  ).paths.flatMap((path) => {
    const entry = entries.get(path.join(','));

    return entry ? [entry] : [];
  });
};

type NodeSelectionDragEntry = {
  cancelGesture: () => void;
  claimPress: (event: PointerEvent) => void;
  editable: HTMLElement;
  onClick: (event: MouseEvent) => void;
  onDragStart: (event: Event) => void;
  onGeometryChange: () => void;
  onKey: (event: KeyboardEvent) => void;
  onPointerDown: (event: PointerEvent) => void;
  onPointerEnd: (event: PointerEvent) => void;
  onPointerMove: (event: PointerEvent) => void;
};

type DormantNodeSelectionDragEntry = {
  activate: () => NodeSelectionDragEntry;
  editable: HTMLElement;
};

type NodeSelectionDocumentHub = {
  activeEntries: Set<NodeSelectionDragEntry>;
  detach: () => void;
  dormantByEditable: Map<HTMLElement, DormantNodeSelectionDragEntry>;
  dormantEntries: Set<DormantNodeSelectionDragEntry>;
  entries: Set<NodeSelectionDragEntry>;
  entriesByEditable: Map<HTMLElement, NodeSelectionDragEntry>;
};

const NODE_SELECTION_DOCUMENT_HUBS = new WeakMap<
  Document,
  NodeSelectionDocumentHub
>();

const getNodeSelectionDocumentHub = (
  ownerDocument: Document,
  ownerWindow: Window
): NodeSelectionDocumentHub => {
  let hub = NODE_SELECTION_DOCUMENT_HUBS.get(ownerDocument);

  if (hub) return hub;

  const entries = new Set<NodeSelectionDragEntry>();
  const activeEntries = new Set<NodeSelectionDragEntry>();
  const entriesByEditable = new Map<HTMLElement, NodeSelectionDragEntry>();
  const dormantEntries = new Set<DormantNodeSelectionDragEntry>();
  const dormantByEditable = new Map<
    HTMLElement,
    DormantNodeSelectionDragEntry
  >();

  const wakeDormant = (dormant: DormantNodeSelectionDragEntry) => {
    dormantEntries.delete(dormant);
    if (dormantByEditable.get(dormant.editable) === dormant) {
      dormantByEditable.delete(dormant.editable);
    }

    return dormant.activate();
  };

  const onBlur = () => {
    for (const entry of [...activeEntries]) entry.cancelGesture();
  };
  const onKey = (event: KeyboardEvent) => {
    const called = new Set<NodeSelectionDragEntry>();

    for (const entry of [...activeEntries]) {
      called.add(entry);
      entry.onKey(event);
    }
    const [composedOrigin] = event.composedPath();
    const origin = composedOrigin ?? event.target;

    const HTMLElementCtor = (
      ownerWindow as Window & { HTMLElement?: typeof HTMLElement }
    ).HTMLElement;

    if (HTMLElementCtor && origin instanceof HTMLElementCtor) {
      let entry = entriesByEditable.get(origin);

      if (!entry) {
        const dormant = dormantByEditable.get(origin);

        if (dormant) entry = wakeDormant(dormant);
      }
      if (entry && !called.has(entry)) {
        entry.onKey(event);
      }
    }
  };
  const onClick = (event: MouseEvent) => {
    for (const entry of [...activeEntries]) entry.onClick(event);
  };
  const onDragStart = (event: Event) => {
    for (const entry of [...activeEntries]) entry.onDragStart(event);
  };
  const onPointerDown = (event: PointerEvent) => {
    if (dormantEntries.size > 0) {
      for (const dormant of [...dormantEntries]) {
        wakeDormant(dormant);
      }
    }
    for (const entry of [...entries]) entry.onPointerDown(event);
  };
  const onPointerMove = (event: PointerEvent) => {
    for (const entry of [...activeEntries]) entry.onPointerMove(event);
  };
  const onClaimPress = (event: PointerEvent) => {
    for (const entry of [...activeEntries]) entry.claimPress(event);
  };
  const onPointerEnd = (event: PointerEvent) => {
    for (const entry of [...activeEntries]) entry.onPointerEnd(event);
  };
  const onGeometryChange = () => {
    for (const entry of [...activeEntries]) entry.onGeometryChange();
  };

  ownerWindow.addEventListener('blur', onBlur);
  ownerDocument.addEventListener('keydown', onKey, true);
  ownerDocument.addEventListener('keyup', onKey, true);
  ownerDocument.addEventListener('click', onClick, true);
  ownerDocument.addEventListener('dragstart', onDragStart, true);
  ownerDocument.addEventListener('lostpointercapture', onPointerEnd, true);
  ownerDocument.addEventListener('pointercancel', onPointerEnd, true);
  ownerDocument.addEventListener('pointerdown', onPointerDown, true);
  ownerDocument.addEventListener('pointermove', onPointerMove, {
    capture: true,
    passive: false,
  });
  ownerDocument.addEventListener('pointerup', onPointerEnd, true);
  // The window sees a move before any handler of the page can stop it.
  ownerWindow.addEventListener('pointermove', onClaimPress, {
    capture: true,
    passive: false,
  });
  ownerDocument.addEventListener('scroll', onGeometryChange, true);
  ownerWindow.addEventListener('resize', onGeometryChange);

  hub = {
    activeEntries,
    detach: () => {
      ownerWindow.removeEventListener('blur', onBlur);
      ownerDocument.removeEventListener('keydown', onKey, true);
      ownerDocument.removeEventListener('keyup', onKey, true);
      ownerDocument.removeEventListener('click', onClick, true);
      ownerDocument.removeEventListener('dragstart', onDragStart, true);
      ownerDocument.removeEventListener(
        'lostpointercapture',
        onPointerEnd,
        true
      );
      ownerDocument.removeEventListener('pointercancel', onPointerEnd, true);
      ownerDocument.removeEventListener('pointerdown', onPointerDown, true);
      ownerDocument.removeEventListener('pointermove', onPointerMove, true);
      ownerDocument.removeEventListener('pointerup', onPointerEnd, true);
      ownerWindow.removeEventListener('pointermove', onClaimPress, true);
      ownerDocument.removeEventListener('scroll', onGeometryChange, true);
      ownerWindow.removeEventListener('resize', onGeometryChange);
      NODE_SELECTION_DOCUMENT_HUBS.delete(ownerDocument);
    },
    dormantByEditable,
    dormantEntries,
    entries,
    entriesByEditable,
  };
  NODE_SELECTION_DOCUMENT_HUBS.set(ownerDocument, hub);

  return hub;
};

export type NodeSelectionDragProps = Omit<
  React.ComponentProps<'div'>,
  'children'
> & {
  /**
   * An element around the editable, such as the page's scroll container. A
   * mouse drag that starts on the container itself, or on an element
   * inside it that carries `data-node-selection-start`, becomes the same block
   * drag once the pointer has moved 4 pixels, and its rectangle clips to the
   * container's visible area. Only the pressed element counts, so a child of
   * a marked element starts a drag only when it carries the attribute too,
   * and the value `false` turns off a mark or the container's own surface. A
   * click there still reaches the page, and the page can refuse a drag by
   * canceling the press or the first move 4 pixels from it.
   */
  container?: HTMLElement | null;
};

/**
 * Renders a drag rectangle and updates node selection during pointer drags.
 * Place it beside `EditorContent`, since the rectangle renders in place.
 *
 * A renderer can mark a descendant wrapper with `data-node-selection-target`
 * to limit its hit area. The wrapper must belong to that editor element,
 * outside any nested editor element; otherwise the full element is used.
 */
export function NodeSelectionDrag({
  className,
  container,
  style,
  ...props
}: NodeSelectionDragProps) {
  const editor = useEditor();
  const selectionElementRef = React.useRef<HTMLDivElement>(null);
  const subscribeReadOnly = React.useCallback(
    (listener: () => void) =>
      subscribeSharedEditorViewState(editor, 'readOnly', listener),
    [editor]
  );
  const readReadOnly = React.useCallback(
    () => editor.read.view.isReadOnly(),
    [editor]
  );
  const readOnly = React.useSyncExternalStore(
    subscribeReadOnly,
    readReadOnly,
    readReadOnly
  );
  const [selectionRect, setSelectionRect] =
    React.useState<SelectionRect | null>(null);

  React.useEffect(() => {
    if (readOnly) return undefined;

    const resolveContainer = () =>
      container !== undefined ? container : editor.api.dom.scroll();
    let boundEditable: HTMLElement | null = null;
    let detachEditable: (() => void) | undefined;

    const bindEditable = (editable: HTMLElement | null) => {
      if (editable === boundEditable) return;
      detachEditable?.();
      detachEditable = undefined;
      boundEditable = editable;
      if (!editable) return;
      const { ownerDocument } = editable;
      const ownerWindow = ownerDocument.defaultView;
      if (!ownerWindow) return;

      const hub = getNodeSelectionDocumentHub(ownerDocument, ownerWindow);
      let dragEntry: NodeSelectionDragEntry | undefined;
      let cancelActive: (() => void) | undefined;

      const activate = (): NodeSelectionDragEntry => {
        if (dragEntry) return dragEntry;
        let clickResetTimer: ReturnType<typeof setTimeout> | undefined;
        let finishFrame: number | undefined;
        let frame: number | undefined;
        let suppressClick = false;
        let unsubscribeCommit: (() => void) | undefined;
        const syncActive = () => {
          if (!dragEntry) return;
          if (gesture || areaPress || suppressClick) {
            hub.activeEntries.add(dragEntry);
          } else {
            hub.activeEntries.delete(dragEntry);
          }
        };
        let areaPress:
          | {
              clip: HTMLElement;
              down: PointerEvent;
              previousMove?: PointerEvent;
            }
          | undefined;
        let gesture:
          | {
              baseAnchor?: NodeKey;
              baseEntries: readonly SelectionEntry[];
              candidates: readonly SelectionCandidate[];
              clip: HTMLElement;
              invalid: Invalidation;
              lastAnchorPath?: Path;
              lastFocusPath?: Path;
              lastPaths: readonly Path[] | null;
              modifiers: boolean;
              moved: boolean;
              painted: ClientPoint;
              pointer: { x: number; y: number };
              pointerId: number;
              primaryButtonHeld: boolean;
              scale?: { x: number; y: number };
              start: MarqueeStart;
              startClient: ClientPoint;
              startedOnEditable: boolean;
            }
          | undefined;

        // A CSS scale on an element or an ancestor changes its rendered box, not
        // its layout box. A layout size is a whole number of pixels, so a
        // difference under one pixel is rounding.
        const boxScale = (element: globalThis.Element) => {
          if (!(element instanceof ownerWindow.HTMLElement)) {
            return { x: 1, y: 1 };
          }
          const box = element.getBoundingClientRect();
          const ratio = (rendered: number, layout: number) =>
            layout && Math.abs(rendered - layout) >= 1 ? rendered / layout : 1;

          return {
            x: ratio(box.width, element.offsetWidth),
            y: ratio(box.height, element.offsetHeight),
          };
        };
        const contentOrigin = (rect: DOMRect): ClientPoint => ({
          x: rect.left - editable.scrollLeft,
          y: rect.top - editable.scrollTop,
        });
        const scheduleUpdate = (invalidation: Invalidation = 'none') => {
          if (!gesture) return;
          if (
            INVALIDATION_RANK[invalidation] > INVALIDATION_RANK[gesture.invalid]
          ) {
            gesture.invalid = invalidation;
          }
          if (frame !== undefined) return;
          frame = ownerWindow.requestAnimationFrame(() =>
            updateSelection(true)
          );
        };
        const updateSelection = (autoScroll: boolean) => {
          frame = undefined;
          if (!gesture) return;
          if (editor.read.view.isReadOnly()) {
            cancelGesture();
            return;
          }

          // Scroll before reading any rectangle, so each frame lays out once
          // after its own scroll write.
          if (
            autoScroll &&
            editor.api.dom.drag.autoScroll(gesture.pointer) !== 0
          ) {
            scheduleUpdate('geometry');
          }
          if (gesture.invalid === 'candidates') {
            gesture.candidates = getSelectionCandidates(editor, editable);
            sizeObserver?.disconnect();
            observeSizes(gesture.candidates);
            gesture.baseEntries = getSelectionEntries(
              editor,
              gesture.baseEntries.map(({ key }) => key)
            );
          } else if (gesture.invalid === 'geometry') {
            gesture.candidates = gesture.candidates.map((candidate) => ({
              ...candidate,
              rect: candidate.target.getBoundingClientRect(),
            }));
          }

          gesture.invalid = 'none';
          const editableRect = editable.getBoundingClientRect();
          const content = contentOrigin(editableRect);

          gesture.start = followStart(
            gesture.start,
            gesture.candidates,
            content
          );
          const start = {
            x: content.x + gesture.start.x,
            y: content.y + gesture.start.y,
          };
          const hitRect = rectFromPoints(start, gesture.pointer);
          const entries = getSelectableEntries(
            gesture.candidates,
            hitRect,
            gesture.baseEntries
          );

          const selectionElement = selectionElementRef.current;
          let nextPaint:
            | Readonly<{ height: number; width: number; x: number; y: number }>
            | undefined;

          if (selectionElement) {
            const paint = clipRect(
              hitRect,
              editor.api.dom.visibleRect(gesture.clip)
            );

            // A transformed ancestor, not the viewport, can be the containing
            // block of this fixed rectangle, which then has that ancestor's
            // scale. The rectangle's own box at a known size gives the scale,
            // whatever sits between the two.
            if (!gesture.scale) {
              selectionElement.style.height = '1000px';
              selectionElement.style.width = '1000px';
              gesture.scale = boxScale(selectionElement);
            }
            const placed = selectionElement.getBoundingClientRect();
            const { scale } = gesture;

            gesture.painted = {
              x: gesture.painted.x + (paint.left - placed.left) / scale.x,
              y: gesture.painted.y + (paint.top - placed.top) / scale.y,
            };
            nextPaint = {
              height: paint.height / scale.y,
              width: paint.width / scale.x,
              x: gesture.painted.x,
              y: gesture.painted.y,
            };
          }
          const applySelectionBoxStyle = () => {
            if (!selectionElement || !nextPaint) return;

            selectionElement.style.height = `${nextPaint.height}px`;
            selectionElement.style.transform = `translate3d(${nextPaint.x}px, ${nextPaint.y}px, 0)`;
            selectionElement.style.width = `${nextPaint.width}px`;
          };
          if (entries.length === 0) {
            if (gesture.lastPaths === null || gesture.lastPaths.length > 0) {
              editor.update.selection.setNodes([]);
            }
            gesture.lastAnchorPath = undefined;
            gesture.lastFocusPath = undefined;
            gesture.lastPaths = [];
            applySelectionBoxStyle();
            return;
          }

          const first = entries[0];
          const last = entries.at(-1);

          if (!first || !last) {
            applySelectionBoxStyle();
            return;
          }

          const reverse =
            gesture.pointer.y < start.y ||
            (gesture.pointer.y === start.y && gesture.pointer.x < start.x);
          const edge = reverse ? first : last;
          const gestureBaseAnchor = gesture.baseAnchor;
          const baseAnchor = gestureBaseAnchor
            ? entries.find(({ key }) => key === gestureBaseAnchor)
            : undefined;
          const anchor = baseAnchor ? baseAnchor : reverse ? last : first;

          gesture.baseAnchor = anchor.key;
          const paths = entries.map(({ path }) => path);
          const selectionChanged =
            gesture.lastPaths === null ||
            !samePaths(gesture.lastPaths, paths) ||
            !gesture.lastAnchorPath ||
            !PathApi.equals(gesture.lastAnchorPath, anchor.path) ||
            !gesture.lastFocusPath ||
            !PathApi.equals(gesture.lastFocusPath, edge.path);

          gesture.lastAnchorPath = anchor.path;
          gesture.lastFocusPath = edge.path;
          gesture.lastPaths = paths;

          if (selectionChanged) {
            editor.update.selection.setNodes(paths, {
              anchor: anchor.path,
              focus: edge.path,
            });
          }
          applySelectionBoxStyle();
        };
        const startGesture = (
          point: { x: number; y: number },
          {
            modifiers,
            pointerId,
            primaryButtonHeld,
            shiftKey,
            startedOnEditable,
          }: {
            modifiers: boolean;
            pointerId: number;
            primaryButtonHeld: boolean;
            shiftKey: boolean;
            startedOnEditable: boolean;
          },
          clip: HTMLElement
        ) => {
          if (finishFrame !== undefined) {
            ownerWindow.cancelAnimationFrame(finishFrame);
            finishFrame = undefined;
          }
          if (clickResetTimer !== undefined) {
            globalThis.clearTimeout(clickResetTimer);
            clickResetTimer = undefined;
          }
          suppressClick = false;

          const selectedKeys = editor.read.selection
            .nodes()
            .map(([node]) => editor.key(node));
          const selection = editor.read.selection();
          const baseAnchor =
            shiftKey && selection
              ? editor.read.nodes.block({ at: selection.anchor })?.[0]
              : undefined;
          const nextRect = rectFromPoints(point, point);
          const editableRect = editable.getBoundingClientRect();
          const candidates = getSelectionCandidates(editor, editable);

          setSelectionRect(nextRect);

          gesture = {
            baseEntries: shiftKey
              ? getSelectionEntries(editor, selectedKeys)
              : [],
            baseAnchor: baseAnchor ? editor.key(baseAnchor) : undefined,
            candidates,
            clip,
            invalid: 'none',
            lastPaths: null,
            modifiers,
            moved: false,
            painted: { x: nextRect.left, y: nextRect.top },
            pointer: point,
            pointerId,
            primaryButtonHeld,
            start: captureStart(point, candidates, contentOrigin(editableRect)),
            startClient: point,
            startedOnEditable,
          };
          try {
            editable.setPointerCapture?.(pointerId);
          } catch {
            // Synthetic or already-released pointers cannot be captured.
          }
          getCandidateObserver().observe(editable, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['data-node-selection-target'],
          });
          observeSizes(candidates);
          if (!unsubscribeCommit) {
            unsubscribeCommit = editor.subscribeCommit((commit) => {
              if (commit.changed.hasAny('document')) {
                scheduleUpdate('candidates');
              }
            });
          }
          syncActive();
          editable.focus({ preventScroll: true });
        };
        const moveGesture = (point: { x: number; y: number }) => {
          if (!gesture) return;
          if (!gesture.moved && isPointDrag(gesture.startClient, point)) {
            gesture.moved = true;
          }
          gesture.pointer = point;
          scheduleUpdate();
        };
        const cancelGesture = () => {
          clearGesture();
          if (frame !== undefined) ownerWindow.cancelAnimationFrame(frame);
          frame = undefined;
          if (finishFrame !== undefined) {
            ownerWindow.cancelAnimationFrame(finishFrame);
          }
          finishFrame = undefined;
          if (clickResetTimer !== undefined) {
            globalThis.clearTimeout(clickResetTimer);
          }
          clickResetTimer = undefined;
          suppressClick = false;
          syncActive();
          setSelectionRect(null);
        };
        const finishGesture = () => {
          if (!gesture) return;

          if (frame !== undefined) ownerWindow.cancelAnimationFrame(frame);
          updateSelection(false);
          if (!gesture) return;
          const committedPaths = editor.read.selection
            .nodes()
            .map(([, path]) => path);
          const committedAnchorPath = gesture.lastAnchorPath;
          const committedFocusPath = gesture.lastFocusPath;
          const gesturePointer = gesture.pointer;
          const isPlainEditableClick =
            committedPaths.length === 0 &&
            gesture.startedOnEditable &&
            !gesture.moved &&
            !gesture.modifiers;
          const committedChange = editor.read.lastCommit();
          const clearOwnedRoot = areaPress ? resolveContainer() : null;

          clearGesture();
          suppressClick = true;
          syncActive();
          clickResetTimer = globalThis.setTimeout(() => {
            clickResetTimer = undefined;
            suppressClick = false;
            syncActive();
          }, 0);
          setSelectionRect(null);
          if (
            isPlainEditableClick &&
            tryFocusOrAppendTrailingBlockBelow(editor, gesturePointer.y)
          ) {
            return;
          }
          const clickCaret =
            committedPaths.length === 0
              ? editor.api.dom.resolveEventRange({
                  clientX: gesturePointer.x,
                  clientY: gesturePointer.y,
                  target: editable,
                })
              : null;
          // Typing can follow the pointerup before the next frame.
          if (clickCaret) {
            editor.update.selection.set(clickCaret);
            editor.api.dom.focus();
            return;
          }
          finishFrame = ownerWindow.requestAnimationFrame(() => {
            finishFrame = undefined;
            if (!editable.isConnected) return;
            if (editor.read.lastCommit() !== committedChange) return;
            if (
              !isElementFocused(editable) &&
              hasExternalFocus(editable, ownerDocument, ownerWindow)
            ) {
              return;
            }
            editable.focus({ preventScroll: true });
            if (
              !clearEditableDOMSelection(editable, { policy: 'focused' }) &&
              clearOwnedRoot &&
              isElementFocused(editable)
            ) {
              clearEditableDOMSelection(clearOwnedRoot, { policy: 'owned' });
            }

            if (
              committedPaths.length > 0 &&
              committedAnchorPath &&
              committedFocusPath
            ) {
              editor.update.selection.setNodes(committedPaths, {
                anchor: committedAnchorPath,
                focus: committedFocusPath,
              });
            }
          });
        };
        const isScrollbarPress = (
          element: globalThis.Element,
          event: PointerEvent
        ) => {
          let x = event.clientX;
          let y = event.clientY;

          // The root element's client box is the viewport.
          if (element !== ownerDocument.documentElement) {
            const box = element.getBoundingClientRect();
            const scale = boxScale(element);

            // The client box is in the element's own layout pixels.
            x = (x - box.left) / scale.x - element.clientLeft;
            y = (y - box.top) / scale.y - element.clientTop;
          }

          return (
            (element.scrollHeight > element.clientHeight &&
              (x < 0 || x >= element.clientWidth)) ||
            (element.scrollWidth > element.clientWidth &&
              y >= element.clientHeight)
          );
        };
        const isViewNodeSelection = (
          selection: ReturnType<
            typeof editor.read.runtime.snapshot
          >['selection']
        ): selection is NodeSelection =>
          SelectionApi.isNode(selection) &&
          selection.root === editor.read.view.root();
        const onPointerDown = (event: PointerEvent) => {
          const path = event.composedPath();
          const [composedOrigin] = path;
          const origin = composedOrigin ?? event.target;

          if (
            event.button === 2 &&
            isViewNodeSelection(editor.read.runtime.snapshot().selection) &&
            origin instanceof ownerWindow.Element &&
            containsShadowAware(editable, origin) &&
            !isNestedEditableOrInput(editable, origin)
          ) {
            const element = closestShadowAware(origin, EDITOR_ELEMENT_SELECTOR);
            const node = element ? editor.api.dom.resolveNode(element) : null;
            if (
              ElementApi.isElement(node) &&
              editor.read.selection.contains(node)
            ) {
              // native-override: preserve multi-block NodeSelection when right-clicking a selected block instead of collapsing into a text caret before contextmenu
              event.preventDefault();
              return;
            }
          }

          if (
            gesture ||
            event.button !== 0 ||
            event.pointerType === 'pen' ||
            editor.read.view.isReadOnly()
          ) {
            return;
          }
          areaPress = undefined;
          syncActive();
          if (origin === editable) {
            startGesture(
              { x: event.clientX, y: event.clientY },
              {
                modifiers:
                  event.shiftKey ||
                  event.metaKey ||
                  event.ctrlKey ||
                  event.altKey,
                pointerId: event.pointerId,
                primaryButtonHeld: (event.buttons & 1) !== 0,
                shiftKey: event.shiftKey,
                startedOnEditable: true,
              },
              editable
            );
            // native-override: empty-area marquee drag on editable prevents native text-selection drag; finishGesture restores caret on click
            event.preventDefault();
            event.stopPropagation();
            return;
          }

          const [pressed] = path;
          const activeContainer = resolveContainer();

          if (
            !(pressed instanceof ownerWindow.Element) ||
            !activeContainer ||
            !containsShadowAware(activeContainer, pressed) ||
            containsShadowAware(editable, pressed) ||
            (pressed.getAttribute(START_ATTRIBUTE) ??
              (pressed === activeContainer ? '' : 'false')) === 'false' ||
            event.pointerType === 'touch' ||
            path.find((node) => node instanceof ownerWindow.HTMLElement)
              ?.isContentEditable ||
            isScrollbarPress(pressed, event)
          ) {
            return;
          }

          areaPress = { clip: activeContainer, down: event };
          syncActive();
        };
        const pageRefused = () =>
          areaPress?.down.defaultPrevented ||
          areaPress?.previousMove?.defaultPrevented;
        const claimPress = (event: PointerEvent) => {
          if (
            !areaPress ||
            gesture ||
            areaPress.down.pointerId !== event.pointerId
          ) {
            return;
          }

          const { clip, down, previousMove } = areaPress;
          const taken = event.defaultPrevented;
          const releaseMissed =
            event.type === 'pointermove' && event.buttons !== 1;

          if (taken || pageRefused() || releaseMissed) {
            areaPress = undefined;
            syncActive();
          } else if (
            previousMove &&
            Math.max(
              Math.abs(previousMove.clientX - down.clientX),
              Math.abs(previousMove.clientY - down.clientY)
            ) >= DRAG_START_DISTANCE
          ) {
            startGesture(
              { x: down.clientX, y: down.clientY },
              {
                modifiers:
                  down.shiftKey || down.metaKey || down.ctrlKey || down.altKey,
                pointerId: event.pointerId,
                primaryButtonHeld: ((down.buttons | event.buttons) & 1) !== 0,
                shiftKey: down.shiftKey,
                startedOnEditable: false,
              },
              clip
            );
            // native-override: prevent browser text-selection drag once area press crosses marquee drag threshold
            event.preventDefault();
          } else if (event.type === 'pointermove') {
            areaPress.previousMove = event;
          } else {
            areaPress = undefined;
            syncActive();
          }
        };
        // The press on a start area was not canceled, so the browser still runs
        // its own selection drag and would extend a caret in the editable.
        const clearNativeDrag = () => {
          const activeContainer = resolveContainer();
          if (
            areaPress &&
            !clearEditableDOMSelection(editable, { policy: 'focused' }) &&
            activeContainer &&
            isElementFocused(editable)
          ) {
            clearEditableDOMSelection(activeContainer, { policy: 'owned' });
          }
        };
        const onPointerMove = (event: PointerEvent) => {
          if (gesture?.pointerId !== event.pointerId) return;

          // native-override: keep active marquee drag from extending native browser text selection
          event.preventDefault();
          event.stopPropagation();
          // A pointer released outside the viewport can miss pointerup and report
          // buttons=0 on the next move.
          if (
            event.pointerType !== 'touch' &&
            gesture.primaryButtonHeld &&
            (event.buttons & 1) === 0
          ) {
            finishGesture();
            return;
          }
          clearNativeDrag();
          moveGesture({ x: event.clientX, y: event.clientY });
        };
        const onDragStart = (event: Event) => {
          // native-override: prevent HTML5 drag-and-drop from hijacking a pending marquee area press
          if (areaPress && !pageRefused()) event.preventDefault();
        };
        const onPointerEnd = (event: PointerEvent) => {
          if (event.type === 'pointerup') {
            claimPress(event);
          } else if (
            !gesture &&
            areaPress?.down.pointerId === event.pointerId
          ) {
            areaPress = undefined;
            syncActive();
          }
          const [composedOrigin] = event.composedPath();
          const origin = composedOrigin ?? event.target;
          if (
            gesture?.pointerId !== event.pointerId ||
            // Taking capture from the pressed element makes that element lose it.
            (event.type === 'lostpointercapture' &&
              origin !== editable &&
              editable.hasPointerCapture?.(event.pointerId))
          ) {
            return;
          }

          // native-override: end active marquee gesture without triggering native pointer-end selection side effects
          event.preventDefault();
          event.stopPropagation();
          if (event.type === 'pointerup') {
            moveGesture({ x: event.clientX, y: event.clientY });
            finishGesture();
          } else {
            cancelGesture();
          }
        };
        const onClick = (event: MouseEvent) => {
          if (!suppressClick) return;

          suppressClick = false;
          syncActive();
          if (clickResetTimer !== undefined) {
            globalThis.clearTimeout(clickResetTimer);
            clickResetTimer = undefined;
          }
          // native-override: swallow synthetic click immediately trailing a completed marquee gesture
          event.preventDefault();
          event.stopPropagation();
        };
        const onGeometryChange = () => {
          scheduleUpdate('geometry');
        };
        let candidateObserver: MutationObserver | undefined;
        const getCandidateObserver = () =>
          (candidateObserver ??= new ownerWindow.MutationObserver((records) => {
            if (!gesture) return;
            const selector = `${EDITOR_ELEMENT_SELECTOR},[data-node-selection-target]`;
            const hasCandidates = (node: Node) =>
              node instanceof ownerWindow.Element &&
              (node.matches(selector) || node.querySelector(selector) !== null);
            if (
              records.some(
                (record) =>
                  record.type === 'attributes' ||
                  [...record.addedNodes, ...record.removedNodes].some(
                    hasCandidates
                  )
              )
            ) {
              scheduleUpdate('candidates');
            }
          }));
        let sizeObserver: ResizeObserver | undefined;
        const observeSizes = (candidates: readonly SelectionCandidate[]) => {
          sizeObserver ??= new ownerWindow.ResizeObserver(onGeometryChange);
          sizeObserver.observe(editable);
          for (const { target } of candidates) {
            sizeObserver.observe(target, { box: 'border-box' });
          }
        };
        const clearGesture = () => {
          candidateObserver?.disconnect();
          sizeObserver?.disconnect();
          unsubscribeCommit?.();
          unsubscribeCommit = undefined;
          const pointerId = gesture?.pointerId;
          gesture = undefined;
          areaPress = undefined;
          syncActive();
          if (
            pointerId !== undefined &&
            editable.hasPointerCapture?.(pointerId)
          ) {
            editable.releasePointerCapture?.(pointerId);
          }
        };

        const onKey = (event: KeyboardEvent) => {
          if (event.key === 'Escape') {
            if (gesture) {
              // native-override: cancel active marquee drag on Escape without letting outer handlers consume it
              event.preventDefault();
              event.stopPropagation();
              cancelGesture();
              return;
            }
            areaPress = undefined;
            syncActive();
          }
          const [composedOrigin] = event.composedPath();
          const origin = composedOrigin ?? event.target;
          if (
            origin !== editable ||
            event.altKey ||
            event.ctrlKey ||
            event.metaKey ||
            (event.key !== 'ArrowUp' &&
              event.key !== 'ArrowDown' &&
              event.key !== 'Shift')
          ) {
            return;
          }
          const { selection } = editor.read.runtime.snapshot();
          if (!isViewNodeSelection(selection)) return;
          const parent = PathApi.parent(selection.focusPath);
          if (
            selection.paths.some(
              (path) => !PathApi.equals(PathApi.parent(path), parent)
            )
          ) {
            return;
          }
          const children =
            parent.length === 0
              ? editor.read.children()
              : (editor.read.nodes.get(parent, {
                  match: ElementApi.isElement,
                })?.[0].children ?? []);
          const isCandidate = (node: Descendant | undefined): node is Element =>
            ElementApi.isElement(node) && isSelectionCandidate(editor, node);
          const anchor = selection.anchorPath.at(-1) ?? -1;
          const focus = selection.focusPath.at(-1) ?? -1;
          const focusNode = children[focus];
          const ownerHandlesArrows =
            !isCandidate(children[anchor]) ||
            !isCandidate(focusNode) ||
            (!event.shiftKey && selection.mode === 'object');
          if (ownerHandlesArrows) return;
          if (
            event.type === 'keydown' &&
            (event.key === 'ArrowUp' || event.key === 'ArrowDown')
          ) {
            // native-override: block-mode NodeSelection owns vertical arrow navigation and Shift+Arrow extension without native browser caret movement
            event.preventDefault();
            event.stopPropagation();
          }
          // A focused contenteditable can recreate its native caret before keyup.
          clearEditableDOMSelection(editable, { policy: 'focused' });
          if (event.type === 'keyup' || event.key === 'Shift') return;
          const step = event.key === 'ArrowUp' ? -1 : 1;
          let next = focus + step;
          while (
            next >= 0 &&
            next < children.length &&
            !isCandidate(children[next])
          ) {
            next += step;
          }
          const targetNode = children[next];
          // An unmounted sibling, such as one a content boundary hides, ends the
          // move, so arrows never select hidden content. Stopping instead of
          // skipping keeps each key to one missed DOM lookup, which queries the
          // whole editable.
          if (
            !isCandidate(targetNode) ||
            !editor.api.dom.resolveDOMNode(targetNode)
          ) {
            return;
          }
          const target = [...parent, next];
          const [from, to] = event.shiftKey
            ? [Math.min(anchor, next), Math.max(anchor, next)]
            : [next, next];
          const selected: Path[] = [];
          for (let index = from; index <= to; index++) {
            if (isCandidate(children[index])) selected.push([...parent, index]);
          }
          const [firstSelected, ...restSelected] = selected;
          if (firstSelected) {
            setShownSelectionAsView(
              editor,
              SelectionApi.nodes([firstSelected, ...restSelected], {
                anchorPath: event.shiftKey ? selection.anchorPath : target,
                focusPath: target,
                mode: 'block',
                ...(selection.root === undefined
                  ? {}
                  : { root: selection.root }),
              })
            );
          }
          editor.api.dom.scrollIntoView(target);
        };
        dragEntry = {
          cancelGesture,
          claimPress,
          editable,
          onClick,
          onDragStart,
          onGeometryChange,
          onKey,
          onPointerDown,
          onPointerEnd,
          onPointerMove,
        };
        cancelActive = cancelGesture;
        hub.entries.add(dragEntry);
        hub.entriesByEditable.set(editable, dragEntry);

        return dragEntry;
      };

      const dormantEntry: DormantNodeSelectionDragEntry = {
        activate,
        editable,
      };

      hub.dormantEntries.add(dormantEntry);
      hub.dormantByEditable.set(editable, dormantEntry);

      detachEditable = () => {
        cancelActive?.();
        hub.dormantEntries.delete(dormantEntry);
        if (hub.dormantByEditable.get(editable) === dormantEntry) {
          hub.dormantByEditable.delete(editable);
        }
        if (dragEntry) {
          hub.activeEntries.delete(dragEntry);
          hub.entries.delete(dragEntry);
          if (hub.entriesByEditable.get(editable) === dragEntry) {
            hub.entriesByEditable.delete(editable);
          }
        }
        if (hub.entries.size === 0 && hub.dormantEntries.size === 0) {
          hub.detach();
        }
      };
    };

    const sync = () => {
      bindEditable(editor.api.dom.editable());
    };

    sync();
    const stopScope = subscribeEditorDOMScope(editor, sync);

    return () => {
      stopScope();
      detachEditable?.();
      detachEditable = undefined;
      boundEditable = null;
    };
  }, [container, editor, readOnly]);

  if (!selectionRect || readOnly) return null;

  return (
    <div
      {...props}
      ref={selectionElementRef}
      aria-hidden
      className={className}
      data-slot="node-selection-drag"
      style={{
        ...style,
        height: selectionRect.height,
        left: 0,
        pointerEvents: 'none',
        position: 'fixed',
        top: 0,
        transform: `translate3d(${selectionRect.left}px, ${selectionRect.top}px, 0)`,
        width: selectionRect.width,
      }}
    />
  );
}
