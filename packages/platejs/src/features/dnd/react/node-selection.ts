import {
  createElement,
  Fragment,
  type HTMLAttributes,
  type ReactElement,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import ReactDOM from 'react-dom';

import {
  type Editor,
  type NodeKey,
  select,
  selectionOf,
  span,
  visitBlocks,
} from '../../../core';
import {
  focusEditor,
  getEditableElement,
  mountedOf,
  resolveDOMNode,
} from '../../../dom';
import { useOptionalEditor } from '../../../react/context';
import { useEditorSelector } from '../../../react/selectors';

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

const DRAG_START_DISTANCE = 4;

interface BoxRect {
  readonly height: number;
  readonly left: number;
  readonly top: number;
  readonly width: number;
}

interface Bounds {
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
  readonly top: number;
}

function rectsIntersect(a: Bounds, b: Bounds): boolean {
  return (
    a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
  );
}

/** Props for `NodeSelectionHighlight`. */
export interface NodeSelectionHighlightProps extends Omit<
  HTMLAttributes<HTMLDivElement>,
  'children'
> {
  readonly editor?: Editor | null;
}

/** Renders tinted overlay boxes over all currently node-selected blocks. */
export function NodeSelectionHighlight({
  className,
  editor: ownEditor,
  style,
  ...props
}: NodeSelectionHighlightProps): ReactElement | null {
  const ctxEditor = useOptionalEditor();
  const editor = ownEditor ?? ctxEditor;
  const selectedKeys = useEditorSelector(
    (ed): readonly NodeKey[] => {
      const sel = selectionOf(ed);
      return sel?.kind === 'node' ? sel.keys : [];
    },
    {
      dependsOn: ['selection', 'document'],
      editor: editor ?? undefined,
      equalityFn: (a, b) =>
        a.length === b.length && a.every((k, i) => k === b[i]),
    }
  );

  const [rects, setRects] = useState<readonly BoxRect[]>([]);

  useIsomorphicLayoutEffect(() => {
    if (!editor || selectedKeys.length === 0) {
      setRects([]);
      return undefined;
    }

    const measure = () => {
      const next: BoxRect[] = [];
      for (const key of selectedKeys) {
        const el = resolveDOMNode(editor, key);
        if (!el || !el.isConnected) continue;
        const r = el.getBoundingClientRect();
        if (r.width === 0 && r.height === 0) continue;
        next.push({
          height: r.height,
          left: r.left,
          top: r.top,
          width: r.width,
        });
      }
      setRects(next);
    };

    measure();
    const editable = getEditableElement(editor);
    const win = editable?.ownerDocument.defaultView ?? null;
    const ac = new AbortController();
    win?.addEventListener('scroll', measure, {
      capture: true,
      passive: true,
      signal: ac.signal,
    });
    win?.addEventListener('resize', measure, {
      passive: true,
      signal: ac.signal,
    });
    const unsub = editor.subscribe(measure);

    return () => {
      ac.abort();
      unsub();
    };
  }, [editor, selectedKeys]);

  if (rects.length === 0 || typeof document === 'undefined') return null;

  return ReactDOM.createPortal(
    createElement(
      Fragment,
      null,
      rects.map((rect, index) =>
        createElement('div', {
          ...props,
          'aria-hidden': true,
          className,
          'data-node-selection-highlight': 'true',
          key: selectedKeys[index] ?? index,
          style: {
            ...style,
            height: `${rect.height}px`,
            left: `${rect.left}px`,
            pointerEvents: 'none',
            position: 'fixed',
            top: `${rect.top}px`,
            width: `${rect.width}px`,
          },
        })
      )
    ),
    document.body
  );
}

/** Props for `NodeSelectionDrag`. */
export interface NodeSelectionDragProps extends Omit<
  HTMLAttributes<HTMLDivElement>,
  'children'
> {
  readonly editor?: Editor | null;
}

/** Supports marquee pointer dragging outside text to select multiple blocks as nodes. */
export function NodeSelectionDrag({
  className,
  editor: ownEditor,
  style,
  ...props
}: NodeSelectionDragProps): ReactElement | null {
  const ctxEditor = useOptionalEditor();
  const editor = ownEditor ?? ctxEditor;
  const [marquee, setMarquee] = useState<BoxRect | null>(null);
  const editorRef = useRef(editor);
  useEffect(() => {
    editorRef.current = editor;
  }, [editor]);

  useEffect(() => {
    if (!editor || typeof document === 'undefined') return undefined;
    const mounted = mountedOf(editor);
    const host = mounted?.host ?? getEditableElement(editor);
    if (!host) return undefined;

    const ownerDoc = host.ownerDocument;
    const ownerWin = ownerDoc.defaultView ?? window;
    let startX = 0;
    let startY = 0;
    let active = false;
    let dragging = false;

    const selectIntersectingBlocks = (bounds: Bounds) => {
      const ed = editorRef.current;
      if (!ed) return;
      const root = mounted?.root;
      const keys: NodeKey[] = [];
      visitBlocks(ed, span(0, ed.doc.size(root), root), (block) => {
        const el = resolveDOMNode(ed, block.key);
        if (!el || !el.isConnected) return;
        const r = el.getBoundingClientRect();
        if (rectsIntersect(bounds, r)) {
          keys.push(block.key);
        }
      });
      if (keys.length > 0) {
        ed.update((tx) => select(tx, { keys, kind: 'node' }), { save: false });
      }
    };

    const onPointerMove = (event: PointerEvent) => {
      if (!active) return;
      const dx = event.clientX - startX;
      const dy = event.clientY - startY;
      if (!dragging && Math.hypot(dx, dy) < DRAG_START_DISTANCE) return;
      dragging = true;
      const left = Math.min(startX, event.clientX);
      const top = Math.min(startY, event.clientY);
      const width = Math.abs(dx);
      const height = Math.abs(dy);
      setMarquee({ height, left, top, width });
      selectIntersectingBlocks({
        bottom: top + height,
        left,
        right: left + width,
        top,
      });
    };

    const stop = () => {
      if (!active) return;
      const wasDragging = dragging;
      active = false;
      dragging = false;
      setMarquee(null);
      ownerWin.removeEventListener('pointermove', onPointerMove, true);
      ownerWin.removeEventListener('pointerup', stop, true);
      ownerWin.removeEventListener('pointercancel', stop, true);
      if (wasDragging && editorRef.current) {
        focusEditor(editorRef.current, { root: mounted?.root });
      }
    };

    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0 || !event.isPrimary) return;
      const { target } = event;
      if (!(target instanceof Element)) return;
      if (
        target.closest(
          'button, input, textarea, select, a, [role="button"], [data-foreign-surface], [data-editor-foreign-surface]'
        )
      ) {
        return;
      }
      // Start marquee selection only when pressing outside text content blocks.
      if (host.contains(target) && target !== host) return;
      const hostRect = host.getBoundingClientRect();
      if (
        event.clientY < hostRect.top - 40 ||
        event.clientY > hostRect.bottom + 40
      ) {
        return;
      }
      startX = event.clientX;
      startY = event.clientY;
      active = true;
      dragging = false;
      ownerWin.addEventListener('pointermove', onPointerMove, true);
      ownerWin.addEventListener('pointerup', stop, true);
      ownerWin.addEventListener('pointercancel', stop, true);
    };

    ownerDoc.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      stop();
      ownerDoc.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [editor]);

  if (!marquee || typeof document === 'undefined') return null;

  return ReactDOM.createPortal(
    createElement('div', {
      ...props,
      'aria-hidden': true,
      className,
      'data-node-selection-drag': 'true',
      style: {
        ...style,
        height: `${marquee.height}px`,
        left: `${marquee.left}px`,
        pointerEvents: 'none',
        position: 'fixed',
        top: `${marquee.top}px`,
        width: `${marquee.width}px`,
      },
    }),
    document.body
  );
}
