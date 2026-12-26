'use client';

import { hasPlugin, nodeKey } from 'platejs';
import {
  BoardPlugin as CoreBoardPlugin,
  boardShapes,
} from 'platejs/labs/board';
import {
  BoardArrowhead,
  BoardArrowLabel,
  BoardArrowPath,
  BoardArrowPlugin,
  BoardFramePlugin,
  BoardGeoPlugin,
  BoardNotePlugin,
  BoardPlugin,
  BoardShape,
  BoardStrokePlugin,
  BoardSurface,
  BoardTextPlugin,
  useBoardView,
} from 'platejs/labs/board/react';
import {
  type EditorElementProps,
  useEditor,
  useModelEditor,
  nodeView,
} from 'platejs/react';
import * as React from 'react';

import {
  applyPlantedViewport,
  createViewInstrumenter,
  installProductionPlants,
  observeIndexTree,
  type ProductionConfig,
  type ProductionHandle,
  type ProductionViewport,
  type ShippedView,
} from './board-production-plants';
import {
  BOARD_TYPES,
  createProductionShapes,
  MESSAGES,
} from './board-production-shapes';
import { createInstruments, type RendererView } from './board-renderer';
import {
  type BoardCamera,
  NOTE_TARGETS,
  plateBoardPlugins,
} from './stub-board';

const WHEEL_STEP_ZOOM = 100;

const isMoving = (handle: ProductionHandle) =>
  (handle.layer?.getAnimations().length ?? 0) > 0;

export const createProductionRenderer = (config: ProductionConfig) => {
  const { arm, plant } = config;
  const handles = new Set<ProductionHandle>();
  const instruments = createInstruments(() => [...handles].some(isMoving));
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
  } = instruments;
  let onCameraWrite: (camera: BoardCamera) => void = () => {};
  let windows = 0;

  let reindexes = 0;
  const reindexListeners = new Set<() => void>();
  const subscribeReindex = (listener: () => void) => {
    reindexListeners.add(listener);

    return () => reindexListeners.delete(listener);
  };
  const readReindex = () => reindexes;
  const bumpReindex = () => {
    reindexes += 1;
    for (const listener of reindexListeners) listener();
  };

  observeIndexTree(stats, () => {
    if (plant !== 'late-motion' || ![...handles].some((h) => h.unheard)) {
      return;
    }
    bumpReindex();
  });

  countCommittedRenders({
    shapes: [BoardShape, BoardArrowPath, BoardArrowhead, BoardArrowLabel],
  });

  const instrumentView = createViewInstrumenter({ instruments, plant });
  const { ArrowShape, FrameShape, NoteShape, ShapeComponent } =
    createProductionShapes({ instruments, plant });

  function ViewProbe({
    handleRef,
    root,
  }: {
    handleRef: React.RefObject<ProductionHandle>;
    root: string | null;
  }) {
    'use no memo';
    const viewState = useBoardView((state) => state);
    const viewStateRef = React.useRef(viewState);
    const ref = React.useRef<HTMLSpanElement>(null);

    React.useLayoutEffect(() => {
      viewStateRef.current = viewState;
      const view: ShippedView = {
        root,
        state: () => viewStateRef.current,
      };
      instrumentView(view);
      handleRef.current.view = view;
    }, [handleRef, root, viewState]);
    React.useLayoutEffect(() => {
      const host = ref.current?.closest<HTMLElement>('[data-board]') ?? null;
      const handle = handleRef.current;

      if (!host) return undefined;
      handle.layer = host.querySelector<HTMLElement>('[data-board-layer]');
      handles.add(handle);

      const remove = installProductionPlants({
        frameType: BOARD_TYPES.frame(),
        getCameraWrite: () => onCameraWrite,
        handle,
        host,
        instruments,
        onReindex: bumpReindex,
        plant,
      });
      const { zoom } = config.camera;

      if (zoom !== 1) {
        const corner = host.getBoundingClientRect();

        host.dispatchEvent(
          new WheelEvent('wheel', {
            bubbles: true,
            cancelable: true,
            clientX: corner.left,
            clientY: corner.top,
            ctrlKey: true,
            deltaY: -WHEEL_STEP_ZOOM * Math.log2(zoom),
          })
        );
      }

      return () => {
        handles.delete(handle);
        handle.layer = null;
        remove();
      };
    }, [handleRef]);

    return <span hidden ref={ref} />;
  }

  function Board(props: EditorElementProps<typeof BoardPlugin>) {
    'use no memo';
    const editor = useModelEditor();
    React.useSyncExternalStore(subscribeReindex, readReindex, readReindex);
    const handleRef = React.useRef<ProductionHandle>({
      dragFrame: null,
      layer: null,
      unheard: false,
      view: null,
      wheels: 0,
    });
    const [windowed] = React.useState(() => {
      windows += 1;

      return arm === 'W' && !(plant === 'double-mount' && windows === 1);
    });

    const keptAlive = useKeptAlive();

    const slots = {
      ...props.slots,
      contentRoot: (
        slot: string,
        options?: Readonly<{
          readonly viewport?: ProductionViewport;
          readonly [key: string]: unknown;
        }>
      ) => {
        stats.boardRenders += 1;

        const { viewport, ...rest } = options ?? {};

        return props.slots.contentRoot(
          slot,
          windowed && !keptAlive && viewport
            ? {
                ...rest,
                viewport: applyPlantedViewport({
                  editor,
                  handle: handleRef.current,
                  plant,
                  plantWork,
                  viewport,
                }),
              }
            : rest
        );
      },
    };

    return (
      <>
        <style href="board-production-previews" precedence="default">
          {
            '[data-board-select-box]{border:1px solid currentColor;background:color-mix(in oklab,currentColor 8%,transparent)}[data-board-frame-preview]{border:1px dashed currentColor}'
          }
        </style>
        <BoardSurface
          {...props}
          attributes={{ ...props.attributes, 'data-render-arm': arm }}
          messages={MESSAGES}
          slots={slots}
          toolbar={
            <ViewProbe
              handleRef={handleRef}
              root={
                (
                  props.element as {
                    readonly childRoots?: { readonly shapes?: string };
                  }
                ).childRoots?.shapes ?? null
              }
            />
          }
        />
      </>
    );
  }

  function TickingBoard(props: EditorElementProps<typeof BoardPlugin>) {
    'use no memo';
    React.useSyncExternalStore(subscribeTick, readTick, readTick);

    return <Board {...props} />;
  }

  function ScanningBoard(props: EditorElementProps<typeof BoardPlugin>) {
    'use no memo';
    const editor = useModelEditor();
    const mounted = useEditor();

    React.useLayoutEffect(() => {
      const board = nodeKey(editor, props.element);
      if (board === null) return undefined;
      const onKey = (event: KeyboardEvent) => {
        if (typeof event.key !== 'string' || event.key.length !== 1) return;
        plantWork.viewScans += 1;
        stats.geometryScans += 1;
        if (hasPlugin(mounted, CoreBoardPlugin)) {
          boardShapes(mounted, board);
        }
      };

      window.addEventListener('keydown', onKey, true);

      return () => window.removeEventListener('keydown', onKey, true);
    }, [editor, mounted, props.element]);

    return <Board {...props} />;
  }

  const plugins = plateBoardPlugins('composed', [
    BoardPlugin.configure({
      targetPlugins: [
        BoardNotePlugin,
        BoardTextPlugin,
        BoardGeoPlugin,
        BoardArrowPlugin,
        BoardFramePlugin,
        BoardStrokePlugin,
      ],
    }),
    nodeView({
      component:
        plant === 'render'
          ? TickingBoard
          : plant === 'view-scan'
            ? ScanningBoard
            : Board,
      hydrate: 'eager',
      type: BoardPlugin.key,
    }),
    BoardNotePlugin.configure({ targetPlugins: NOTE_TARGETS }),
    nodeView({
      component: NoteShape,
      hydrate: 'eager',
      type: BoardNotePlugin.key,
    }),
    BoardTextPlugin.configure({ targetPlugins: NOTE_TARGETS }),
    nodeView({
      component: ShapeComponent,
      hydrate: 'eager',
      type: BoardTextPlugin.key,
    }),
    BoardGeoPlugin,
    nodeView({
      component: ShapeComponent,
      hydrate: 'eager',
      type: BoardGeoPlugin.key,
    }),
    BoardArrowPlugin,
    nodeView({
      component: ArrowShape,
      hydrate: 'eager',
      type: BoardArrowPlugin.key,
    }),
    BoardFramePlugin,
    nodeView({
      component: FrameShape,
      hydrate: 'eager',
      type: BoardFramePlugin.key,
    }),
    BoardStrokePlugin,
    nodeView({
      component: ShapeComponent,
      hydrate: 'eager',
      type: BoardStrokePlugin.key,
    }),
  ]);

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
    viewsSettled: () => ![...handles].some(isMoving),
    viewOf: (root: string): RendererView | null => {
      const handle = [...handles].find(
        (each) => each.view?.root === root && each.layer
      );

      return handle?.view
        ? {
            camera: handle.view.state().camera,
            layer: handle.layer,
            tool: handle.view.state().tool,
            zoomLayer:
              handle.layer?.firstElementChild instanceof HTMLElement
                ? handle.layer.firstElementChild
                : null,
          }
        : null;
    },
  };
};
