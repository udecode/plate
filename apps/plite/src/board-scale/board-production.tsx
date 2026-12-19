'use client';

import type { NodeKey } from 'platejs';
import { BaseBoardPlugin } from 'platejs/board';
import {
  BoardArrowhead,
  BoardArrowLabel,
  BoardArrowPath,
  BoardArrowPlugin,
  BoardFramePlugin,
  BoardGeoPlugin,
  type BoardMessages,
  BoardNotePlugin,
  type BoardPickState,
  BoardPlugin,
  BoardShape,
  type BoardShapeDescription,
  BoardStrokePlugin,
  BoardSurface,
  BoardTextPlugin,
  type BoardViewState,
  useBoardView,
} from 'platejs/board/react';
import {
  type EditorElementProps,
  type RenderElementProps,
  useEditor,
  useEditorSelector,
  useModelEditor,
} from 'platejs/react';
import * as React from 'react';

import { createInstruments, LOOK, type RendererView } from './board-renderer';
import type { BoardPlant, RenderArm } from './browser-cohorts';
import {
  type BoardCamera,
  type BoardPoint,
  NOTE_TARGETS,
  plateBoardPlugins,
  type StoredNode,
  VIEWPORT,
} from './stub-board';

const BOARD_TYPES = {
  arrow: () => 'boardArrow',
  frame: () => 'boardFrame',
  geo: () => 'boardGeo',
  note: () => 'boardNote',
  stroke: () => 'boardStroke',
  text: () => 'boardText',
} as const;

type ShippedView = {
  layoutOf?: (key: string) =>
    | {
        readonly box?: BoardPoint & {
          readonly height: number;
          readonly width: number;
        };
      }
    | undefined;
  placementOf?: (key: string) => unknown;
  root: string | null;
  state: () => BoardViewState;
  subscribeShape?: (id: string, listener: () => void) => () => void;
  subscribeShapes?: (listener: () => void) => () => void;
};

type Instruments = ReturnType<typeof createInstruments>;

const pickOf = (
  { kind, text }: BoardShapeDescription,
  { count, position, selected, total }: BoardPickState
) =>
  `${text || kind}, ${selected ? 'selected' : 'not selected'}. ${position} of ${total}. ${count} selected`;

const MESSAGES: BoardMessages = {
  aim: ({ kind, text }, { position, total }) =>
    `to ${text || kind}. ${position} of ${total}`,
  connecting: (from) =>
    `connecting ${from ? from.text || from.kind : 'a free point'}`,
  free: ({ x, y }) => `free at ${x}, ${y}`,
  starting: ({ x, y }, { from }) =>
    from ? `starting from ${from.text || from.kind}` : `starting at ${x}, ${y}`,
  label: 'Board',
  instructions: 'Enter selects the first shape.',
  pick: pickOf,
  picking: (shape, state) => `picking ${pickOf(shape, state)}`,
  removed: (count) => `${count} removed`,
  resize: ({ corner, height, width }) => `${corner}, ${width} by ${height}`,
  resizing: ({ kind, text }, { corner, height, width }) =>
    `resizing ${text || kind} from ${corner}, ${width} by ${height}`,
  shape: ({ kind, text }, { position, total }) =>
    `${text || kind}. ${position} of ${total}`,
  shapes: (count) => `${count} shapes`,
  tool: (tool) => tool,
  toolLock: (locked) => (locked ? 'tool lock on' : 'tool lock off'),
  zoom: (percent) => `${percent}%`,
};

type Handle = {
  dragFrame: string | null;
  layer: HTMLElement | null;
  unheard: boolean;
  view: ShippedView | null;
  wheels: number;
};

type ProductionConfig = Readonly<{
  arm: RenderArm;
  camera: BoardCamera;
  plant: BoardPlant | null;
}>;

let stopObservingTree: (() => void) | null = null;

const observeIndexTree = (
  stats: Instruments['stats'],
  onIndexSync: () => void
) => {
  stopObservingTree?.();

  let lastSyncId: number | undefined;

  const observerKey = Symbol.for('platejs.boardIndexTreeObservers');
  const observerHost = globalThis as Record<
    symbol,
    | Set<
        (event: {
          op: 'insert' | 'load' | 'remove' | 'search' | 'update';
          syncId?: number;
        }) => void
      >
    | undefined
  >;
  let observers = observerHost[observerKey];

  if (!observers) {
    observers = new Set();
    observerHost[observerKey] = observers;
  }
  const listener = (event: {
    op: 'insert' | 'load' | 'remove' | 'search' | 'update';
    syncId?: number;
  }) => {
    if (event.op === 'search') {
      stats.visibilityRecomputes += 1;

      return;
    }
    if (event.syncId !== undefined && event.syncId !== lastSyncId) {
      lastSyncId = event.syncId;
      stats.indexBuilds += 1;
      onIndexSync();
    }
  };

  observers.add(listener);
  stopObservingTree = () => {
    observers.delete(listener);
  };
};

const NOTE_ROOT_LOOK: React.CSSProperties = {
  fontSize: 12,
  lineHeight: 1.375,
  padding: 12,
};

const NOTE_PAPER_LOOK: React.CSSProperties = {
  background: '#fef9c3',
  border: '1px solid #eab308',
  borderRadius: 2,
  boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1), 0 2px 4px -2px rgb(0 0 0 / 0.1)',
  inset: 0,
  position: 'absolute',
};

const NOTE_TEXT_LOOK: React.CSSProperties = {
  position: 'relative',
};

const FRAME_NAME_LOOK: React.CSSProperties = {
  bottom: '100%',
  fontSize: 12,
  left: 0,
  position: 'absolute',
  whiteSpace: 'nowrap',
};

const ARROW_LOOK: React.CSSProperties = { pointerEvents: 'none' };
const ARROW_HEAD = '0,0 -10.81,-5.22 -10.81,5.22';

const DROP_MS = 40;
const WHEEL_STEP_ZOOM = 100;

const marksOf = (shape: StoredNode) => ({
  'data-frame': shape.place?.frame,
  'data-shape-id': shape.shapeId,
  'data-shape-type': shape.type,
});

const isMoving = (handle: Handle) =>
  (handle.layer?.getAnimations().length ?? 0) > 0;

export const createProductionRenderer = (config: ProductionConfig) => {
  const { arm, plant } = config;
  const handles = new Set<Handle>();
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
  } = createInstruments(() => [...handles].some(isMoving));
  let onCameraWrite: (camera: BoardCamera) => void = () => {};
  let windows = 0;

  let reindexes = 0;
  const reindexListeners = new Set<() => void>();
  const subscribeReindex = (listener: () => void) => {
    reindexListeners.add(listener);

    return () => reindexListeners.delete(listener);
  };
  const readReindex = () => reindexes;

  observeIndexTree(stats, () => {
    if (plant !== 'late-motion' || ![...handles].some((h) => h.unheard)) {
      return;
    }
    reindexes += 1;
    for (const listener of reindexListeners) listener();
  });

  countCommittedRenders({
    shapes: [BoardShape, BoardArrowPath, BoardArrowhead, BoardArrowLabel],
  });

  const instrumented = new WeakSet<ShippedView>();
  const layoutPlant =
    plant === 'shape-render' ||
    plant === 'pan-render' ||
    plant === 'aim-render' ||
    plant === 'write-render';

  const instrumentView = (view: ShippedView) => {
    if (!layoutPlant || instrumented.has(view)) return;
    instrumented.add(view);

    const { layoutOf, placementOf, subscribeShape, subscribeShapes } = view;
    if (!layoutOf || !placementOf || !subscribeShape || !subscribeShapes) {
      return;
    }

    const copies = new Map<
      string,
      { copy: ReturnType<typeof layoutOf>; from: unknown; tick: number }
    >();
    const placementCopies = new Map<
      string,
      { copy: ReturnType<typeof placementOf>; from: unknown; tick: number }
    >();

    view.subscribeShapes = (listener) => {
      const shapes = subscribeShapes(listener);
      const ticks = subscribeTick(listener);

      return () => {
        shapes();
        ticks();
      };
    };
    view.subscribeShape = (id, listener) => {
      const shape = subscribeShape(id, listener);
      const ticks = subscribeTick(listener);

      return () => {
        shape();
        ticks();
      };
    };
    view.layoutOf = (key) => {
      const layout = layoutOf(key);
      const tick = readTick();
      const held = copies.get(key);

      if (!layout || tick === 0) return layout;
      if (held?.from === layout && held.tick === tick) return held.copy;

      const copy = { ...layout };

      copies.set(key, { copy, from: layout, tick });

      return copy;
    };
    view.placementOf = (key) => {
      const placement = placementOf(key);
      const tick = readTick();
      const held = placementCopies.get(key);

      if (!placement || tick === 0) return placement;
      if (held?.from === placement && held.tick === tick) return held.copy;

      const copy = { ...placement };

      placementCopies.set(key, { copy, from: placement, tick });

      return copy;
    };
  };

  const meets = (camera: BoardCamera) => {
    const view = {
      maxX: camera.x + VIEWPORT.width / camera.zoom,
      maxY: camera.y + VIEWPORT.height / camera.zoom,
      minX: camera.x,
      minY: camera.y,
    };

    return {
      box: (box: BoardPoint & { height: number; width: number }) =>
        box.x <= view.maxX &&
        box.x + box.width >= view.minX &&
        box.y <= view.maxY &&
        box.y + box.height >= view.minY,
      point: (point: BoardPoint) =>
        point.x >= view.minX &&
        point.x <= view.maxX &&
        point.y >= view.minY &&
        point.y <= view.maxY,
    };
  };

  type Viewport = {
    readonly mountedKeys: ReadonlySet<string>;
    readonly [key: string]: unknown;
  };

  const plantedViewport = (
    viewport: Viewport,
    handle: Handle,
    editor: ReturnType<typeof useModelEditor>
  ): Viewport => {
    const { view } = handle;

    if (!view) return viewport;
    if (plant === 'cull-endpoints') {
      const sees = meets(view.state().camera).point;
      const kept = [...viewport.mountedKeys].filter((key) => {
        const node = editor.read.nodes.get(key)?.[0] as StoredNode | undefined;

        if (node?.start && node.end && !sees(node.start) && !sees(node.end)) {
          plantWork.endpointCulls += 1;

          return false;
        }

        return true;
      });

      return { ...viewport, mountedKeys: new Set(kept) };
    }
    if (plant === 'late-motion' && handle.unheard) {
      const inView = meets(view.state().camera).box;
      const kept = [...viewport.mountedKeys].filter((key) => {
        const box = view.layoutOf?.(key)?.box;

        return box !== undefined && inView(box);
      });

      if (kept.length < viewport.mountedKeys.size) plantWork.lateMotion += 1;

      return { ...viewport, mountedKeys: new Set(kept) };
    }
    if (plant === 'drag-members-unmount' && handle.dragFrame) {
      const kept = [...viewport.mountedKeys].filter((key) => {
        const node = editor.read.nodes.get(key)?.[0] as StoredNode | undefined;

        if (node?.place?.frame !== handle.dragFrame) return true;
        plantWork.unmountedMembers += 1;

        return false;
      });

      return { ...viewport, mountedKeys: new Set(kept) };
    }

    return viewport;
  };

  const installPlants = (handle: Handle, host: HTMLElement) => {
    const onWheel = () => {
      handle.wheels += 1;
      if (plant === 'late-motion') {
        handle.unheard = true;
        requestAnimationFrame(() => {
          handle.unheard = false;
        });
      }
      if (plant === 'pan-render') bumpShapeTick();
      if (plant === 'camera-write' && handle.view) {
        plantWork.cameraWrites += 1;
        onCameraWrite(handle.view.state().camera);
      }
      if (plant === 'drop' && handle.wheels % 10 === 0) {
        plantWork.droppedFrames += 1;
        busyWait(DROP_MS);
      }
    };
    let seen = 0;
    // Window capture runs before the view's own listener on the surface.
    const onCaptureWheel = (event: WheelEvent) => {
      if (!(event.target instanceof Node) || !host.contains(event.target)) {
        return;
      }
      seen += 1;
      if (plant === 'ignore' || (plant === 'skip' && seen % 2 === 0)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (plant === 'ignore') plantWork.ignoredEvents += 1;
        else plantWork.skippedUpdates += 1;
      }
    };

    const onDragDown = (event: PointerEvent) => {
      const frameType = resolvedTypes?.frame();
      const shape =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>('[data-shape-type]')
          : null;
      const frame =
        shape && frameType && shape.dataset.shapeType === frameType
          ? shape
          : null;

      handle.dragFrame =
        frame && host.contains(frame) ? (frame.dataset.shapeId ?? null) : null;
      if (handle.dragFrame && plant === 'drag-members-unmount') {
        reindexes += 1;
        for (const listener of reindexListeners) listener();
      }
    };
    const onDragUp = () => {
      handle.dragFrame = null;
    };
    const swallowTimedMove = (event: PointerEvent) => {
      if (!handle.dragFrame) return;
      event.stopImmediatePropagation();
      plantWork.ignoredEvents += 1;
    };
    const onMovedPreview = () => {
      const id = handle.dragFrame;

      if (!id) return;
      if (plant === 'drag-render') {
        plantWork.dragRenders += 1;
        bumpShapeTick();
      }
      if (plant === 'drag-members-still') {
        for (const member of host.querySelectorAll<HTMLElement>(
          `[data-frame="${id}"]`
        )) {
          const placed = member.parentElement;

          if (!placed) continue;
          placed.style.translate = '';
          plantWork.stillMembers += 1;
        }
      }
    };
    const drags = plant?.startsWith('drag-') ?? false;

    host.addEventListener('wheel', onWheel, { passive: true });
    window.addEventListener('wheel', onCaptureWheel, {
      capture: true,
      passive: false,
    });
    if (drags) {
      window.addEventListener('pointerdown', onDragDown, true);
      window.addEventListener('pointerup', onDragUp, true);
      if (plant === 'drag-ignore') {
        document.addEventListener('pointermove', swallowTimedMove, true);
      }
      window.addEventListener('pointermove', onMovedPreview);
    }

    return () => {
      host.removeEventListener('wheel', onWheel);
      window.removeEventListener('wheel', onCaptureWheel, { capture: true });
      window.removeEventListener('pointerdown', onDragDown, true);
      window.removeEventListener('pointerup', onDragUp, true);
      document.removeEventListener('pointermove', swallowTimedMove, true);
      window.removeEventListener('pointermove', onMovedPreview);
    };
  };

  function ViewProbe({
    handleRef,
    root,
  }: {
    handleRef: React.RefObject<Handle>;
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

      const remove = installPlants(handle, host);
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
    const handleRef = React.useRef<Handle>({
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
          readonly viewport?: Viewport;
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
                viewport: plantedViewport(viewport, handleRef.current, editor),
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
      const board = editor.read((state) => state.key(props.element));
      if (board === null) return undefined;
      const onKey = (event: KeyboardEvent) => {
        if (typeof event.key !== 'string' || event.key.length !== 1) return;
        plantWork.viewScans += 1;
        stats.geometryScans += 1;
        const boardPlugin = mounted.plugin(BaseBoardPlugin) as {
          readonly api?: { readonly shapes?: (id: NodeKey) => unknown };
          readonly read?: { readonly shapes?: (id: NodeKey) => unknown };
        };
        (boardPlugin.read?.shapes ?? boardPlugin.api?.shapes)?.(board);
      };

      window.addEventListener('keydown', onKey, true);

      return () => window.removeEventListener('keydown', onKey, true);
    }, [editor, mounted, props.element]);

    return <Board {...props} />;
  }

  function Shape(props: RenderElementProps) {
    'use no memo';
    const shape = props.element as unknown as StoredNode;
    useShapeMount();

    const types = resolvedTypes;
    const arrow = types ? shape.type === types.arrow() : false;
    const lookKey = !types
      ? (shape.type ?? '')
      : shape.type === types.geo()
        ? 'boardGeo'
        : shape.type === types.text()
          ? 'boardText'
          : shape.type === types.frame()
            ? 'boardFrame'
            : shape.type === types.stroke()
              ? 'boardStroke'
              : (shape.type ?? '');

    return (
      <BoardShape
        {...(props as unknown as React.ComponentProps<typeof BoardShape>)}
        attributes={{
          ...props.attributes,
          ...(arrow ? {} : marksOf(shape)),
        }}
        style={
          arrow
            ? ARROW_LOOK
            : types && shape.type === types.note()
              ? NOTE_ROOT_LOOK
              : LOOK[lookKey]
        }
      />
    );
  }

  function TickingShape(props: RenderElementProps) {
    'use no memo';
    React.useSyncExternalStore(subscribeTick, readTick, readTick);

    return <Shape {...props} />;
  }

  function SelectingShape(props: RenderElementProps) {
    'use no memo';
    useEditorSelector(() => {
      plantWork.shapeSelectorRuns += 1;

      return 0;
    });

    return <Shape {...props} />;
  }

  const ShapeComponent =
    plant === 'render' || plant === 'drag-render'
      ? TickingShape
      : plant === 'shape-selector'
        ? SelectingShape
        : Shape;

  function NoteShape(props: RenderElementProps) {
    'use no memo';

    return (
      <ShapeComponent {...props}>
        <div
          contentEditable={false}
          data-board-note-paper=""
          style={NOTE_PAPER_LOOK}
        />
        <div style={NOTE_TEXT_LOOK}>{props.children}</div>
      </ShapeComponent>
    );
  }

  function FrameShape(props: RenderElementProps) {
    'use no memo';
    const { name } = props.element as { name?: string };

    return (
      <ShapeComponent {...props}>
        {props.children}
        <div
          contentEditable={false}
          data-board-frame-name=""
          style={FRAME_NAME_LOOK}
        >
          {name || 'Frame'}
        </div>
      </ShapeComponent>
    );
  }

  function ArrowShape(props: RenderElementProps) {
    'use no memo';

    return (
      <ShapeComponent {...props}>
        <div
          contentEditable={false}
          style={{ left: 0, position: 'absolute', top: 0 }}
        >
          <svg
            aria-hidden
            height={1}
            style={{
              overflow: 'visible',
              pointerEvents: 'none',
              position: 'absolute',
            }}
            width={1}
          >
            <BoardArrowPath
              {...marksOf(props.element)}
              fill="none"
              pointerEvents="stroke"
              stroke="#475569"
              strokeWidth={2}
            />
            <BoardArrowhead>
              <polygon fill="#475569" points={ARROW_HEAD} />
            </BoardArrowhead>
          </svg>
        </div>
        <BoardArrowLabel>{props.children}</BoardArrowLabel>
      </ShapeComponent>
    );
  }

  const resolvedTypes = BOARD_TYPES;
  const plugins = plateBoardPlugins('composed', [
    BoardPlugin.configure({
      component: (plant === 'render'
        ? TickingBoard
        : plant === 'view-scan'
          ? ScanningBoard
          : Board) as never,
      targetPlugins: [
        BoardNotePlugin,
        BoardTextPlugin,
        BoardGeoPlugin,
        BoardArrowPlugin,
        BoardFramePlugin,
        BoardStrokePlugin,
      ],
    }),
    BoardNotePlugin.configure({
      component: NoteShape as never,
      targetPlugins: NOTE_TARGETS,
    }),
    BoardTextPlugin.configure({
      component: ShapeComponent as never,
      targetPlugins: NOTE_TARGETS,
    }),
    BoardGeoPlugin.configure({ component: ShapeComponent as never }),
    BoardArrowPlugin.configure({ component: ArrowShape as never }),
    BoardFramePlugin.configure({ component: FrameShape as never }),
    BoardStrokePlugin.configure({ component: ShapeComponent as never }),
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
