import * as React from 'react';

import { BOARD_SHAPES_SLOT } from '../../../features/board/lib/boardShape.internal';
import { BOARD_STROKE_WIDTHS } from '../../../features/board/lib/boardStroke.internal';
import {
  EditorElement,
  type EditorElementProps,
  useEditor,
  useEditorHistory,
  useModelEditor,
  useElementSelected,
  useRootEditor,
} from '../../core';
import { INK_SLOP_PX } from './boardInk.internal';
import { keepToolbarArrowFromBrowser } from './boardKeys.internal';
import type { BoardPlugin } from './BoardPlugin';
import {
  type BoardViewActions,
  BoardViewContext,
  type BoardViewState,
  createBoardView,
  useBoardViewContext,
} from './boardView.internal';
import type { BoardMessages } from './boardVoice.internal';

export type { BoardCorner } from './boardIndex.internal';
export type {
  BoardCamera,
  BoardPicture,
  BoardPictureOptions,
  BoardPictureWarning,
  BoardShownStyle,
  BoardShownStyles,
  BoardStyle,
  BoardTool,
  BoardViewActions,
  BoardViewState,
} from './boardView.internal';
export type {
  BoardMessages,
  BoardPickState,
  BoardShapeDescription,
} from './boardVoice.internal';

/**
 * A board's mounted view: a clipped surface that draws the shapes near its
 * camera, at their place and stacking rank, through the board's content root.
 * It owns the view's camera, tool, next style and gestures, which never reach
 * the document; a gesture writes through the board's commands once, on
 * release. Pan with the wheel, a middle-button drag, a drag with Space held or
 * a drag with the hand tool. A plain wheel over a toolbar element that can
 * still scroll in the wheel's main direction scrolls that element instead.
 * Space released with no pan while it was held starts picking
 * shapes, as `BoardMessages`'s `picking` says. While the hand is picked, the
 * board shows a grab cursor, except over its toolbar and an element that sets
 * its own cursor. Zoom with Mod and the wheel. With the select tool, a touch
 * drag on empty board pans, and a mouse or pen drag there selects the shapes
 * its box holds.
 * `toolbar` renders over the board, where `useBoardView` and
 * `useBoardActions` reach this view. Mark an element at the top level of
 * `toolbar` that the app docks at the board's side with
 * `data-board-dock="left"` or `"right"`. Every other top-level toolbar
 * element counts as a row at the board's top or bottom. `fit` and Shift+1 fit
 * the shapes into the room the toolbar leaves clear. Where that room's width
 * or height cannot hold them at 10 percent, they use the board's whole width
 * or height. Both zoom between 10 and 100 percent, so shapes the board cannot
 * hold at 10 percent run past its edges. A read-only view or a
 * preview pans and
 * selects but never writes, and a gesture under way when the view turns so
 * ends with no write. The board shows `data-selected` while
 * a selection of its document covers it. Its focus target,
 * `[data-board-focus]`, is its one Tab stop and holds focus while shapes are
 * selected; undo and redo run there and focus follows what they restore.
 * Shift+Enter there or on selected shapes focuses the toolbar's first shown,
 * enabled control and keeps the selection, and Escape on a toolbar control
 * outside an open popup, or a Shift+Tab that leaves the toolbar, returns
 * focus to the focus target. The toolbar's
 * controls keep every other key. On the focus target or selected shapes, `=`
 * or `+` and `-` zoom to the next of 10, 25, 50, 100, 200, 400 and 800
 * percent around the view's center, Shift+0 resets to full size, Shift+1
 * fits every shape, and PageUp and PageDown pan by 80 percent of the view,
 * sideways with Shift.
 * `messages` holds every word the board says, and the view whose surface
 * holds focus says one message per action into the editor's status region.
 * `height` sets this view's height and defaults to the board's stored
 * `height`; it never changes the document.
 */
export function BoardSurface({
  height,
  messages,
  toolbar,
  ...props
}: EditorElementProps<typeof BoardPlugin> & {
  height?: React.CSSProperties['height'];
  messages: BoardMessages;
  toolbar?: React.ReactNode;
}) {
  const { element } = props;
  const editor = useModelEditor();
  const mounted = useEditor();
  const shapes = useRootEditor(
    editor.read.schema.getElementContentRoots(element)[BOARD_SHAPES_SLOT]
  );
  const selected = useElementSelected();
  const [view] = React.useState(() =>
    createBoardView(editor, mounted, element, messages, shapes)
  );
  const viewport = React.useSyncExternalStore(
    view.subscribeViewport,
    view.viewport,
    view.viewport
  );
  const attach = React.useCallback(
    (layer: HTMLDivElement | null) => (layer ? view.attach(layer) : undefined),
    [view]
  );
  const holdPictureHost = React.useCallback(
    (host: HTMLDivElement | null) => view.holdPictureHost(host),
    [view]
  );
  const history = useEditorHistory({ editor: mounted });
  const cursorRef = React.useRef<SVGSVGElement | null>(null);
  const readTool = () => view.state().tool;
  const tool = React.useSyncExternalStore(view.subscribe, readTool, readTool);
  const readWritable = () => view.state().writable;
  const writable = React.useSyncExternalStore(
    view.subscribe,
    readWritable,
    readWritable
  );
  const readZoom = () => view.state().camera.zoom;
  const zoom = React.useSyncExternalStore(view.subscribe, readZoom, readZoom);
  const readPenWidth = () => {
    const shown = view.state().styles.strokeWidth;

    return shown && !shown.mixed ? shown.value : 'm';
  };
  const penWidth = React.useSyncExternalStore(
    view.subscribe,
    readPenWidth,
    readPenWidth
  );
  const hand = tool === 'hand';
  const brushCursor =
    writable && (tool === 'pen' || tool === 'eraser') ? tool : null;
  const brushRadius =
    brushCursor === 'eraser'
      ? Math.max(INK_SLOP_PX + 2, 8)
      : Math.max((BOARD_STROKE_WIDTHS[penWidth] * zoom) / 2, 3.5);

  const hideBrushCursor = React.useCallback(() => {
    const ring = cursorRef.current;

    if (ring) ring.style.opacity = '0';
  }, []);

  const moveBrushCursor = React.useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      const ring = cursorRef.current;

      if (!ring || !brushCursor) return;
      if (
        event.pointerType === 'touch' ||
        (event.target instanceof Element &&
          event.target.closest('[data-board-toolbar]'))
      ) {
        ring.style.opacity = '0';

        return;
      }

      ring.style.transform = `translate3d(${event.clientX}px, ${event.clientY}px, 0)`;
      ring.style.opacity = '1';
    },
    [brushCursor]
  );

  React.useLayoutEffect(
    () => view.renderWith({ history, messages }),
    [history, messages, view]
  );
  React.useEffect(() => view.connect(), [view]);

  const cursorBox = Math.ceil(brushRadius + 4) * 2;
  const cursorCenter = cursorBox / 2;

  return (
    <BoardViewContext.Provider value={view}>
      <EditorElement
        {...props}
        attributes={{
          ...props.attributes,
          'data-board': view.root,
          'data-selected': selected || undefined,
          onPointerDown: moveBrushCursor,
          onPointerLeave: hideBrushCursor,
          onPointerMove: moveBrushCursor,
        }}
        style={{
          cursor: hand ? 'grab' : brushCursor ? 'none' : undefined,
          height: height ?? element.height,
          overflow: 'clip',
          position: 'relative',
          touchAction: 'none',
        }}
      >
        {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- Tab in a shape's text reaches this layer after the text's own keys; the keys belong to the shapes' text, which owns the role. */}
        <div
          data-board-layer=""
          ref={attach}
          onKeyDown={view.takeTextTab}
          style={{
            left: 0,
            position: 'absolute',
            top: 0,
            transformOrigin: '0 0',
            // oxlint-disable-next-line react-doctor/no-permanent-will-change -- The camera moves this layer on every pan and zoom frame; without the promotion a dense pan dropped 70 of 72 frames in Chromium and 44 of 45 in WebKit.
            willChange: 'transform',
          }}
        >
          <div
            style={{
              left: 0,
              position: 'absolute',
              top: 0,
              transformOrigin: '0 0',
            }}
          >
            {props.slots.contentRoot(BOARD_SHAPES_SLOT, {
              ariaLabel: messages.label,
              nodeSelectionFocus: view.focusTarget,
              tabIndex: -1,
              viewport,
            })}
          </div>
        </div>
        <BoardFocusTarget
          focusRef={view.focusTarget}
          instructions={messages.instructions}
          label={messages.label}
        />
        <div
          aria-hidden
          contentEditable={false}
          data-board-picture-host=""
          data-editor-root-chrome-ignore="true"
          inert
          ref={holdPictureHost}
          style={PICTURE_HOST}
        />
        {brushCursor && (
          <svg
            aria-hidden
            data-board-brush-cursor={brushCursor}
            data-editor-root-chrome-ignore="true"
            height={cursorBox}
            ref={cursorRef}
            style={{
              left: -cursorCenter,
              opacity: 0,
              pointerEvents: 'none',
              position: 'fixed',
              top: -cursorCenter,
              transition: 'opacity 120ms ease-out',
              zIndex: 60,
            }}
            viewBox={`0 0 ${cursorBox} ${cursorBox}`}
            width={cursorBox}
          >
            {brushCursor === 'eraser' && (
              <circle
                cx={cursorCenter}
                cy={cursorCenter}
                fill="rgba(128,128,128,0.08)"
                r={brushRadius}
              />
            )}
            <circle
              cx={cursorCenter}
              cy={cursorCenter}
              fill="none"
              r={brushRadius}
              stroke="rgba(255,255,255,0.9)"
              strokeWidth={2.5}
            />
            <circle
              cx={cursorCenter}
              cy={cursorCenter}
              fill="none"
              r={brushRadius}
              stroke="rgba(17,17,17,0.72)"
              strokeWidth={1}
            />
            {brushCursor === 'eraser' && (
              <>
                <line
                  stroke="rgba(255,255,255,0.9)"
                  strokeLinecap="round"
                  strokeWidth={2.2}
                  x1={cursorCenter - 3}
                  x2={cursorCenter + 3}
                  y1={cursorCenter}
                  y2={cursorCenter}
                />
                <line
                  stroke="rgba(255,255,255,0.9)"
                  strokeLinecap="round"
                  strokeWidth={2.2}
                  x1={cursorCenter}
                  x2={cursorCenter}
                  y1={cursorCenter - 3}
                  y2={cursorCenter + 3}
                />
                <line
                  stroke="rgba(17,17,17,0.72)"
                  strokeLinecap="round"
                  strokeWidth={1}
                  x1={cursorCenter - 3}
                  x2={cursorCenter + 3}
                  y1={cursorCenter}
                  y2={cursorCenter}
                />
                <line
                  stroke="rgba(17,17,17,0.72)"
                  strokeLinecap="round"
                  strokeWidth={1}
                  x1={cursorCenter}
                  x2={cursorCenter}
                  y1={cursorCenter - 3}
                  y2={cursorCenter + 3}
                />
              </>
            )}
          </svg>
        )}
        {toolbar && (
          <div
            contentEditable={false}
            data-board-toolbar=""
            role="presentation"
            style={{ cursor: 'default' }}
            onKeyDown={keepToolbarArrowFromBrowser}
          >
            {toolbar}
          </div>
        )}
        {props.children}
      </EditorElement>
    </BoardViewContext.Provider>
  );
}

const PICTURE_HOST: React.CSSProperties = {
  left: 0,
  opacity: 0,
  pointerEvents: 'none',
  position: 'absolute',
  top: 0,
};

const WITHOUT_OWN_FOCUS_RING: React.CSSProperties = {
  clipPath: 'inset(50%)',
  height: 0,
  position: 'absolute',
  width: 0,
};

// A screen reader passes letters and arrows to a focused application, and
// keeps its own browse keys on a plain element.
function BoardFocusTarget({
  focusRef,
  instructions,
  label,
}: {
  focusRef: React.Ref<HTMLDivElement>;
  instructions: string;
  label: string;
}) {
  const described = React.useId();

  return (
    <>
      <div
        aria-describedby={described}
        aria-label={label}
        contentEditable={false}
        data-board-focus=""
        ref={focusRef}
        role="application"
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- The application takes the board's one Tab stop and its keys.
        tabIndex={0}
        style={WITHOUT_OWN_FOCUS_RING}
      />
      <div contentEditable={false} hidden id={described}>
        {instructions}
      </div>
    </>
  );
}

/** Read the surrounding board view's state, such as its tool. */
export const useBoardView = <T,>(selector: (view: BoardViewState) => T): T => {
  const view = useBoardViewContext();
  const read = () => selector(view.state());

  return React.useSyncExternalStore(view.subscribe, read, read);
};

/** Change the surrounding board view's tool, next style and camera. */
export const useBoardActions = (): BoardViewActions =>
  useBoardViewContext().actions;
