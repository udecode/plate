import * as React from 'react';

import type { BoardElement } from '..';
import {
  EditorElement,
  type EditorElementProps,
  EditorRoot,
  PlateView,
  useEditor,
  useEditorHistory,
  useEditorReadOnly,
  useSelected,
} from '../../react';
import {
  BOARD_SHAPES_SLOT,
  resolveBoardElementRoot,
} from '../boardGeometry.internal';
import { BOARD_STROKE_WIDTHS } from '../boardStroke.internal';
import { INK_SLOP_PX } from '../lib/boardHit.internal';
import { keepToolbarArrowFromBrowser } from './boardKeys.internal';
import {
  BoardViewContext,
  createBoardView,
  useBoardViewContext,
} from './boardView.internal';
import type {
  BoardViewActions,
  BoardViewState,
} from './boardViewTypes.internal';
import type { BoardMessages } from './boardVoice.internal';

export type { BoardCorner } from '../lib/boardBounds.internal';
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
} from './boardViewTypes.internal';

export type {
  BoardMessages,
  BoardPickState,
  BoardShapeDescription,
} from './boardVoice.internal';

/**
 * A board's mounted view: a clipped surface that draws the shapes near its
 * camera, at their place and stacking rank, through the board's content root.
 */
export function BoardSurface({
  className,
  height,
  messages,
  style,
  toolbar,
  ...props
}: EditorElementProps & {
  className?: string;
  height?: React.CSSProperties['height'];
  messages: BoardMessages;
  style?: React.CSSProperties;
  toolbar?: React.ReactNode;
}) {
  const { element: rawElement, nodeKey } = props;
  const element = rawElement as BoardElement;
  const editor = useEditor();
  const shapesRoot = resolveBoardElementRoot(element);
  const selected = useSelected() !== null;
  const [view] = React.useState(() =>
    createBoardView(editor, element, nodeKey, messages)
  );
  const history = useEditorHistory({ editor });
  const cursorRef = React.useRef<SVGSVGElement | null>(null);
  const tool = useViewValue(view, (state) => state.tool);
  const writable = useViewValue(view, (state) => state.writable);
  const zoom = useViewValue(view, (state) => state.camera.zoom);
  const penWidth = useViewValue(view, (state) => {
    const width = state.styles.strokeWidth;
    return width && !width.mixed ? width.value : 'm';
  });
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
  const resolvedHeight =
    height ??
    (typeof element.height === 'number' || typeof element.height === 'string'
      ? element.height
      : undefined);
  const effectiveHeight = resolvedHeight ?? style?.height;
  const fillsContainer =
    typeof effectiveHeight === 'string' && effectiveHeight.trim().endsWith('%');
  const layerElRef = React.useRef<HTMLDivElement | null>(null);
  const attachWithFill = React.useCallback(
    (layer: HTMLDivElement | null) => {
      layerElRef.current = layer;
      return layer ? view.attach(layer) : undefined;
    },
    [view]
  );

  React.useLayoutEffect(() => {
    const layer = layerElRef.current;
    if (!layer) return undefined;
    const host = layer.closest<HTMLElement>('[data-board]');
    const portal = host?.parentElement?.matches('[data-widget-portal="true"]')
      ? host.parentElement
      : null;
    const widget = portal?.parentElement?.matches(
      '[data-editor-widget="element"]'
    )
      ? portal.parentElement
      : null;
    const targets = [portal, widget].filter(
      (t): t is HTMLElement => t !== null
    );
    for (const t of targets) {
      if (fillsContainer) t.setAttribute('data-board-fill-host', 'true');
      else t.removeAttribute('data-board-fill-host');
    }
    return () => {
      for (const t of targets) t.removeAttribute('data-board-fill-host');
    };
  }, [fillsContainer]);

  return (
    <BoardViewContext.Provider value={view}>
      <EditorElement
        {...props}
        className={className}
        data-board={view.root}
        data-board-fill={fillsContainer ? 'true' : undefined}
        data-selected={selected || undefined}
        onPointerDown={moveBrushCursor}
        onPointerLeave={hideBrushCursor}
        onPointerMove={moveBrushCursor}
        style={{
          ...style,
          cursor: hand ? 'grab' : brushCursor ? 'none' : style?.cursor,
          height: resolvedHeight,
          overflow: 'clip',
          position: 'relative',
          touchAction: 'none',
        }}
      >
        {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- Tab in a shape's text reaches this layer after the text's own keys; the keys belong to the shapes' text, which owns the role. */}
        <div
          data-board-layer=""
          ref={attachWithFill}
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
            data-editor-content-root-slot={BOARD_SHAPES_SLOT}
            style={{
              left: 0,
              position: 'absolute',
              top: 0,
              transformOrigin: '0 0',
            }}
          >
            {shapesRoot && (
              <BoardShapesRoot ariaLabel={messages.label} root={shapesRoot} />
            )}
          </div>
        </div>
        <BoardFocusTarget
          focusRef={view.focusTarget}
          instructions={messages.instructions}
          label={messages.label}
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
            {['rgba(255,255,255,0.9)', 'rgba(17,17,17,0.72)'].map(
              (stroke, i) => (
                <g key={stroke} stroke={stroke}>
                  <circle
                    cx={cursorCenter}
                    cy={cursorCenter}
                    r={brushRadius}
                    fill={
                      !i && brushCursor === 'eraser'
                        ? 'rgba(128,128,128,0.08)'
                        : 'none'
                    }
                    strokeWidth={i ? 1 : 2.5}
                  />
                  {brushCursor === 'eraser' && (
                    <path
                      d={`M${cursorCenter - 3} ${cursorCenter}h6m-3 -3v6`}
                      strokeWidth={i ? 1 : 2.2}
                      strokeLinecap="round"
                    />
                  )}
                </g>
              )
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

const WITHOUT_OWN_FOCUS_RING: React.CSSProperties = {
  clipPath: 'inset(50%)',
  height: 0,
  position: 'absolute',
  width: 0,
};

function BoardShapesRoot({
  ariaLabel,
  root,
}: Readonly<{ ariaLabel: string; root: string }>) {
  const view = useBoardViewContext();
  const readOnly = useEditorReadOnly();
  React.useLayoutEffect(
    () => view.setShapesReadOnly(readOnly),
    [readOnly, view]
  );

  return (
    <EditorRoot readOnly={readOnly} root={root}>
      <PlateView
        aria-label={ariaLabel}
        readOnly={readOnly}
        root={root}
        rootKind="set"
        tabIndex={-1}
      />
    </EditorRoot>
  );
}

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
export function useBoardView(): BoardViewState;
export function useBoardView<T>(selector: (view: BoardViewState) => T): T;
export function useBoardView<T = BoardViewState>(
  selector?: (view: BoardViewState) => T
): T {
  return useViewValue(useBoardViewContext(), selector);
}
function useViewValue<T>(
  view: ReturnType<typeof useBoardViewContext>,
  selector?: (state: BoardViewState) => T
): T {
  const read = () =>
    selector ? selector(view.state()) : (view.state() as unknown as T);

  return React.useSyncExternalStore(view.subscribe, read, read);
}

/** Change the surrounding board view's tool, next style and camera. */
export const useBoardActions = (): BoardViewActions =>
  useBoardViewContext().actions;
