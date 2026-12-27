import * as React from 'react';

import { PortalReadOnlyContext } from '../../react/plate-view-shared';
import {
  EditorElement,
  type EditorElementProps,
  useEditor,
  useModelEditor,
  useRootEditor,
} from '../../react/primitives';
import { useEditorHistory } from '../../subpaths/history/react/hooks';
import { useElementSelected } from '../../subpaths/nodes/react/hooks';
import { NestedContentRootSlot } from '../../subpaths/roots/react/nested-roots';
import { BOARD_SHAPES_SLOT } from '../boardGeometry.internal';
import { BOARD_STROKE_WIDTHS } from '../boardStroke.internal';
import { INK_SLOP_PX } from '../lib/boardHit.internal';
import { resolveBoardElementRoot } from './boardAccess.internal';
import { keepToolbarArrowFromBrowser } from './boardKeys.internal';
import type { BoardPlugin } from './BoardPlugin';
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
}: EditorElementProps<typeof BoardPlugin> & {
  className?: string;
  height?: React.CSSProperties['height'];
  messages: BoardMessages;
  style?: React.CSSProperties;
  toolbar?: React.ReactNode;
}) {
  const { element } = props;
  const editor = useModelEditor();
  const mounted = useEditor();
  const shapesRoot = resolveBoardElementRoot(editor, element);
  const shapes = useRootEditor(shapesRoot);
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
  const history = useEditorHistory({
    editor: mounted,
    focusPolicy: 'preserve',
    onReplay: view.focusAfterReplay,
  });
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
      return attach(layer);
    },
    [attach]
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
        attributes={{
          ...props.attributes,
          'data-board': view.root,
          'data-board-fill': fillsContainer ? 'true' : undefined,
          'data-selected': selected || undefined,
          onPointerDown: moveBrushCursor,
          onPointerLeave: hideBrushCursor,
          onPointerMove: moveBrushCursor,
        }}
        className={className}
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
            style={{
              left: 0,
              position: 'absolute',
              top: 0,
              transformOrigin: '0 0',
            }}
          >
            {props.slots?.contentRoot(BOARD_SHAPES_SLOT, {
              ariaLabel: messages.label,
              rootComponent: BoardShapesRoot,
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

function BoardShapesRoot(
  props: React.ComponentProps<typeof NestedContentRootSlot>
) {
  const view = useBoardViewContext();
  const pageReadOnly = React.useContext(PortalReadOnlyContext);
  const readOnly = pageReadOnly || Boolean(props.rootOpts?.readOnly);
  React.useLayoutEffect(
    () => view.setShapesReadOnly(readOnly),
    [readOnly, view]
  );

  return (
    <NestedContentRootSlot
      {...props}
      rootOpts={{ ...props.rootOpts, readOnly }}
    />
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
  const view = useBoardViewContext();
  const read = () =>
    selector ? selector(view.state()) : (view.state() as unknown as T);

  return React.useSyncExternalStore(view.subscribe, read, read);
}

/** Change the surrounding board view's tool, next style and camera. */
export const useBoardActions = (): BoardViewActions =>
  useBoardViewContext().actions;
