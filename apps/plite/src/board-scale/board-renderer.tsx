'use client';

import { childrenGet, createView as createRootView } from 'platejs';
import {
  EditorElement,
  type EditorElementProps,
  useEditor,
  useEditorSelector,
} from 'platejs/react';
import * as React from 'react';

import { createInstruments } from './board-instruments';
import {
  type BoardView,
  isViewMoving,
  LOOK,
  shapeBox,
  type ShapeFields,
  stackRankOf,
} from './board-renderer-geometry';
import { createViewController } from './board-renderer-view';
import { useBoardWindow } from './board-renderer-window';
import type { BoardPlant, RenderArm } from './browser-cohorts';
import {
  type BoardCamera,
  plateBoardPlugins,
  type StoredNode,
  stubBoardPlugins,
  VIEWPORT,
} from './stub-board';

export { createInstruments } from './board-instruments';
export {
  type BoardView,
  LOOK,
  type RendererView,
  type ShapeBox,
  shapeBox,
  transformOf,
} from './board-renderer-geometry';

const StackRank = React.createContext<(shape: ShapeFields) => number>(() => 0);

const UNMOUNTED_FOCUS_TARGET = React.createRef<HTMLElement>();

type RendererConfig = Readonly<{
  arm: RenderArm;
  camera: BoardCamera;
  plant: BoardPlant | null;
}>;

export const createBoardRenderer = (config: RendererConfig) => {
  const { arm, plant } = config;
  const views = new Set<BoardView>();
  const queuedRenders = new Set<BoardView>();
  let onCameraWrite: (camera: BoardCamera) => void = () => {};
  let windows = 0;

  const instruments = createInstruments(() => [...views].some(isViewMoving));
  const {
    bumpShapeTick,
    busyWait,
    countCommittedRenders,
    keepAlive,
    plantWork,
    readTick,
    stats,
    subscribeTick,
    useKeptAlive,
    useShapeMount,
  } = instruments;

  const { attachView, createView, placeDragged, setCamera } =
    createViewController({
      camera: config.camera,
      getCameraWrite: () => onCameraWrite,
      instruments,
      plant,
      queuedRenders,
      views,
    });

  function Shape(props: EditorElementProps) {
    'use no memo';
    const shape = props.element as unknown as ShapeFields;
    const box = shapeBox(shape);
    const rankOf = React.useContext(StackRank);

    useShapeMount();

    return (
      <EditorElement
        {...props}
        attributes={{
          ...props.attributes,
          'data-frame': shape.frame,
          'data-shape-id': shape.shapeId,
          'data-shape-type': shape.type,
        }}
        style={{
          height: box.height,
          left: box.x,
          margin: 0,
          position: 'absolute',
          top: box.y,
          width: box.width,
          zIndex: rankOf(shape),
          ...LOOK[shape.type],
        }}
      >
        {props.children}
      </EditorElement>
    );
  }

  function TickingShape(props: EditorElementProps) {
    'use no memo';
    React.useSyncExternalStore(subscribeTick, readTick, readTick);

    return <Shape {...props} />;
  }

  function SelectingShape(props: EditorElementProps) {
    'use no memo';
    useEditorSelector(() => {
      plantWork.shapeSelectorRuns += 1;

      return 0;
    });

    return <Shape {...props} />;
  }

  function BoardSurface({
    content,
    props,
    view,
  }: {
    content: React.ReactNode;
    props: EditorElementProps;
    view: BoardView;
  }) {
    'use no memo';
    const editor = useEditor();
    const [rankOf] = React.useState(() => {
      const rootView = createRootView(editor, { root: view.root });

      return (shape: ShapeFields) => stackRankOf(childrenGet(rootView), shape);
    });
    const layerRef = React.useRef<HTMLDivElement>(null);
    const zoomLayerRef = React.useRef<HTMLDivElement>(null);

    React.useLayoutEffect(
      () => attachView(view, layerRef.current, zoomLayerRef.current),
      [view]
    );

    return (
      <EditorElement
        {...props}
        attributes={{
          ...props.attributes,
          'data-board': view.root,
          'data-render-arm': arm,
        }}
        style={{
          background: '#f8fafc',
          height: VIEWPORT.height,
          overflow: 'clip',
          position: 'relative',
          touchAction: 'none',
          width: VIEWPORT.width,
        }}
      >
        <div
          data-board-layer=""
          ref={layerRef}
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
            ref={zoomLayerRef}
            style={{
              left: 0,
              position: 'absolute',
              top: 0,
              transformOrigin: '0 0',
            }}
          >
            <StackRank value={rankOf}>{content}</StackRank>
          </div>
        </div>
        {props.children}
      </EditorElement>
    );
  }

  const rootOf = (props: EditorElementProps) =>
    (props.element as unknown as StoredNode).childRoots?.shapes ?? '';

  function Board(props: EditorElementProps) {
    'use no memo';
    const [view] = React.useState(() => createView(rootOf(props)));

    return (
      <BoardSurface
        content={props.slots.contentRoot('shapes', {
          nodeSelectionFocus: UNMOUNTED_FOCUS_TARGET,
        })}
        props={props}
        view={view}
      />
    );
  }

  function WindowBoard(props: EditorElementProps) {
    'use no memo';
    const [view] = React.useState(() => createView(rootOf(props)));
    const [unwindowed] = React.useState(() => {
      windows += 1;

      return plant === 'double-mount' && windows === 1;
    });
    const viewport = useBoardWindow({
      instruments,
      placeDragged,
      plant,
      queuedRenders,
      setCamera,
      view,
    });
    const keptAlive = useKeptAlive();

    return (
      <BoardSurface
        content={props.slots.contentRoot(
          'shapes',
          unwindowed || keptAlive
            ? { nodeSelectionFocus: UNMOUNTED_FOCUS_TARGET }
            : { nodeSelectionFocus: UNMOUNTED_FOCUS_TARGET, viewport }
        )}
        props={props}
        view={view}
      />
    );
  }

  function TickingWindowBoard(props: EditorElementProps) {
    'use no memo';
    React.useSyncExternalStore(subscribeTick, readTick, readTick);

    return <WindowBoard {...props} />;
  }

  const ShapeComponent =
    plant === 'render' ||
    plant === 'shape-render' ||
    plant === 'pan-render' ||
    plant === 'drag-render'
      ? TickingShape
      : plant === 'shape-selector'
        ? SelectingShape
        : Shape;

  countCommittedRenders({ boards: [Board, WindowBoard], shapes: [Shape] });

  const plugins = plateBoardPlugins(
    'composed',
    stubBoardPlugins({
      board:
        arm === 'A'
          ? Board
          : plant === 'render'
            ? TickingWindowBoard
            : WindowBoard,
      boardArrow: ShapeComponent,
      boardFrame: ShapeComponent,
      boardGeo: ShapeComponent,
      boardNote: ShapeComponent,
      boardStroke: ShapeComponent,
    })
  );

  return {
    bumpShapeTick,
    busyWait,
    keepAlive,
    plantWork,
    plugins,
    recordValueChange: () => {
      stats.valueChanges += 1;
    },
    setCameraWrite: (write: (camera: BoardCamera) => void) => {
      onCameraWrite = write;
    },
    stats,
    viewsSettled: () =>
      queuedRenders.size === 0 && ![...views].some(isViewMoving),
    viewOf: (root: string) =>
      [...views].find((view) => view.root === root) ?? null,
  };
};
