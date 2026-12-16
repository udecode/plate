import React, {
  type ComponentPropsWithRef,
  createContext,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
  type Ref,
  useCallback,
  useContext,
  useMemo,
  useState,
} from 'react';

import type { AnyPlugin, ElementNode } from '../../../core';
import {
  BaseBoardArrowPlugin,
  BaseBoardFramePlugin,
  BaseBoardGeoPlugin,
  BaseBoardImagePlugin,
  BaseBoardNotePlugin,
  BaseBoardPlugin,
  BaseBoardStrokePlugin,
  BaseBoardTextPlugin,
  type BoardArrowSide,
  type BoardGeo,
  type BoardMemberEntry,
  type BoardPlace,
  type BoardStrokePath,
  type BoardStyles,
} from '../../../features/board';
import { type EditorElementProps, toReactPlugin, useEditor } from '../../react';

export const BoardPlugin = toReactPlugin(BaseBoardPlugin);
export const BoardArrowPlugin = toReactPlugin(BaseBoardArrowPlugin);
export const BoardFramePlugin = toReactPlugin(BaseBoardFramePlugin);
export const BoardGeoPlugin = toReactPlugin(BaseBoardGeoPlugin);
export const BoardImagePlugin = toReactPlugin(BaseBoardImagePlugin);
export const BoardNotePlugin = toReactPlugin(BaseBoardNotePlugin);
export const BoardStrokePlugin = toReactPlugin(BaseBoardStrokePlugin);
export const BoardTextPlugin = toReactPlugin(BaseBoardTextPlugin);

export type BoardCorner = 'bottomLeft' | 'bottomRight' | 'topLeft' | 'topRight';

export type BoardTool =
  | 'arrow'
  | 'eraser'
  | 'frame'
  | 'geo'
  | 'hand'
  | 'note'
  | 'pen'
  | 'select'
  | 'text';

export type BoardCamera = Readonly<{
  x: number;
  y: number;
  zoom: number;
}>;

export type BoardStyle = Readonly<Partial<BoardStyles> & { geo?: BoardGeo }>;

export type BoardShownStyle<T> = Readonly<
  { mixed: false; value: NonNullable<T> } | { mixed: true }
>;

export type BoardShownStyles = Readonly<{
  [K in keyof BoardStyle]?: BoardShownStyle<NonNullable<BoardStyle[K]>>;
}>;

export type BoardPictureOptions = Readonly<{
  format: 'png' | 'svg';
  kit: Promise<readonly AnyPlugin[]> | readonly AnyPlugin[];
}>;

export type BoardPictureWarning =
  | Readonly<{ code: 'content-undrawn' | 'downscaled' | 'font-missing' }>
  | Readonly<{ code: 'image-unreadable' | 'shape-undrawn'; shapeId: string }>;

export type BoardPicture = Readonly<{
  blob: Blob;
  height: number;
  warnings: readonly BoardPictureWarning[];
  width: number;
}>;

export type BoardShapeDescription =
  | Readonly<{
      ends: Readonly<{
        end: BoardShapeDescription | null;
        start: BoardShapeDescription | null;
      }>;
      kind: 'arrow';
      text: string;
    }>
  | Readonly<{
      kind: 'frame' | 'geo' | 'image' | 'note' | 'shape' | 'stroke' | 'text';
      text: string;
    }>;

export type BoardPickState = Readonly<{
  count: number;
  position: number;
  selected: boolean;
  total: number;
}>;

export type BoardMessages = Readonly<{
  aim: (
    shape: BoardShapeDescription,
    at: Readonly<{
      anchor: Readonly<{ across: number; down: number }>;
      position: number;
      side: BoardArrowSide;
      total: number;
    }>
  ) => string;
  connecting: (from: BoardShapeDescription | null) => string;
  free: (place: BoardPlace, end: Readonly<{ side: BoardArrowSide }>) => string;
  instructions: string;
  label: string;
  pick: (shape: BoardShapeDescription, state: BoardPickState) => string;
  picking: (shape: BoardShapeDescription, state: BoardPickState) => string;
  removed: (count: number) => string;
  resize: (
    size: Readonly<{ corner: BoardCorner; height: number; width: number }>
  ) => string;
  resizing: (
    shape: BoardShapeDescription,
    size: Readonly<{ corner: BoardCorner; height: number; width: number }>
  ) => string;
  shape: (
    shape: BoardShapeDescription,
    at: Readonly<{ position: number; total: number }>
  ) => string;
  shapes: (count: number) => string;
  starting: (
    place: BoardPlace,
    start: Readonly<{ from: BoardShapeDescription | null }>
  ) => string;
  tool: (tool: BoardTool) => string;
  toolLock: (locked: boolean) => string;
  zoom: (percent: number) => string;
}>;

export type BoardViewState = Readonly<{
  camera: BoardCamera;
  nextStyle: BoardStyle;
  selectedShapes: readonly BoardMemberEntry[];
  styles: BoardShownStyles;
  takesPictureFiles: boolean;
  tool: BoardTool;
  toolLocked: boolean;
  writable: boolean;
}>;

export type BoardViewActions = Readonly<{
  exportPicture: (options: BoardPictureOptions) => Promise<BoardPicture | null>;
  fit: () => void;
  focus: () => void;
  moveCard?: (boardId: string, cardId: string, x: number, y: number) => void;
  removeFrame: (id: string) => void;
  resetZoom: () => void;
  setStyle: (style: BoardStyle) => void;
  setTool: (tool: BoardTool) => void;
  setToolLocked: (locked: boolean) => void;
  upload: (files: readonly File[]) => void;
  zoomIn: () => void;
  zoomOut: () => void;
}>;

const ZOOM_STEPS = [0.1, 0.25, 0.5, 1, 2, 4, 8] as const;

const DEFAULT_BOARD_VIEW_STATE: BoardViewState = Object.freeze({
  camera: Object.freeze({ x: 0, y: 0, zoom: 1 }),
  nextStyle: Object.freeze({}),
  selectedShapes: Object.freeze([]),
  styles: Object.freeze({}),
  takesPictureFiles: false,
  tool: 'select',
  toolLocked: false,
  writable: true,
});

interface BoardViewContextValue {
  readonly actions: BoardViewActions;
  readonly state: BoardViewState;
}

const BoardViewContext = createContext<BoardViewContextValue | null>(null);

function styleToShown(style: BoardStyle): BoardShownStyles {
  const out: {
    -readonly [K in keyof BoardStyle]?: BoardShownStyle<
      NonNullable<BoardStyle[K]>
    >;
  } = {};
  if (style.dash !== undefined) out.dash = { mixed: false, value: style.dash };
  if (style.fill !== undefined) out.fill = { mixed: false, value: style.fill };
  if (style.geo !== undefined) out.geo = { mixed: false, value: style.geo };
  if (style.opacity !== undefined) {
    out.opacity = { mixed: false, value: style.opacity };
  }
  if (style.strokeColor !== undefined) {
    out.strokeColor = { mixed: false, value: style.strokeColor };
  }
  if (style.strokeWidth !== undefined) {
    out.strokeWidth = { mixed: false, value: style.strokeWidth };
  }
  if (style.textSize !== undefined) {
    out.textSize = { mixed: false, value: style.textSize };
  }
  return out;
}

export function BoardSurface({
  attributes,
  children,
  className,
  height,
  messages,
  style,
  toolbar,
}: EditorElementProps<typeof BoardPlugin> & {
  readonly className?: string;
  readonly height?: CSSProperties['height'];
  readonly messages: BoardMessages;
  readonly style?: CSSProperties;
  readonly toolbar?: ReactNode;
}): ReactElement {
  const editor = useEditor();
  const [camera, setCamera] = useState<BoardCamera>({ x: 0, y: 0, zoom: 1 });
  const [tool, setToolState] = useState<BoardTool>('select');
  const [toolLocked, setToolLockedState] = useState(false);
  const [nextStyle, setNextStyle] = useState<BoardStyle>({});

  const writable = !editor.read.view.isReadOnly();
  const styles = useMemo(() => styleToShown(nextStyle), [nextStyle]);

  const state: BoardViewState = useMemo(
    () => ({
      camera,
      nextStyle,
      selectedShapes: [],
      styles,
      takesPictureFiles: writable,
      tool,
      toolLocked,
      writable,
    }),
    [camera, nextStyle, styles, tool, toolLocked, writable]
  );

  const exportPicture = useCallback(
    (_options: BoardPictureOptions): Promise<BoardPicture | null> =>
      Promise.resolve(null),
    []
  );
  const fit = useCallback(() => {
    setCamera({ x: 0, y: 0, zoom: 1 });
  }, []);
  const focus = useCallback(() => {}, []);
  const removeFrame = useCallback((_id: string) => {}, []);
  const resetZoom = useCallback(() => {
    setCamera((prev) => ({ ...prev, zoom: 1 }));
  }, []);
  const setStyle = useCallback((patch: BoardStyle) => {
    setNextStyle((prev) => ({ ...prev, ...patch }));
  }, []);
  const setTool = useCallback((next: BoardTool) => {
    setToolState(next);
  }, []);
  const setToolLocked = useCallback((locked: boolean) => {
    setToolLockedState(locked);
  }, []);
  const upload = useCallback((_files: readonly File[]) => {}, []);
  const zoomIn = useCallback(() => {
    setCamera((prev) => {
      const next = ZOOM_STEPS.find((z) => z > prev.zoom) ?? prev.zoom;
      return { ...prev, zoom: next };
    });
  }, []);
  const zoomOut = useCallback(() => {
    setCamera((prev) => {
      let next = prev.zoom;
      for (const step of ZOOM_STEPS) {
        if (step < prev.zoom) next = step;
      }
      return { ...prev, zoom: next };
    });
  }, []);
  const moveCard = useCallback(
    (boardId: string, cardId: string, x: number, y: number) => {
      editor.use(BaseBoardPlugin).do.moveCard(boardId, cardId, x, y);
    },
    [editor]
  );

  const actions: BoardViewActions = useMemo(
    () => ({
      exportPicture,
      fit,
      focus,
      moveCard,
      removeFrame,
      resetZoom,
      setStyle,
      setTool,
      setToolLocked,
      upload,
      zoomIn,
      zoomOut,
    }),
    [
      exportPicture,
      fit,
      focus,
      moveCard,
      removeFrame,
      resetZoom,
      setStyle,
      setTool,
      setToolLocked,
      upload,
      zoomIn,
      zoomOut,
    ]
  );

  const ctx = useMemo(() => ({ actions, state }), [actions, state]);

  return React.createElement(
    BoardViewContext.Provider,
    { value: ctx },
    React.createElement(
      'div',
      {
        ...(attributes as Record<string, unknown> | undefined),
        'aria-label': messages.label,
        className,
        'data-board': '',
        'data-board-surface': 'true',
        style: {
          height,
          overflow: 'clip',
          position: 'relative',
          touchAction: 'none',
          ...style,
        },
      },
      toolbar
        ? React.createElement(
            'div',
            { contentEditable: false, 'data-board-toolbar': '' },
            toolbar
          )
        : null,
      children
    )
  );
}

export function BoardShape({
  attributes,
  children,
  className,
  element,
  ref,
  style,
}: EditorElementProps<
  | typeof BoardArrowPlugin
  | typeof BoardFramePlugin
  | typeof BoardGeoPlugin
  | typeof BoardImagePlugin
  | typeof BoardNotePlugin
  | typeof BoardStrokePlugin
  | typeof BoardTextPlugin
> & {
  readonly className?: string;
  readonly ref?: Ref<HTMLDivElement>;
  readonly style?: CSSProperties;
}): ReactElement {
  const shapeId =
    element && typeof (element as Record<string, unknown>).shapeId === 'string'
      ? ((element as Record<string, unknown>).shapeId as string)
      : undefined;
  return React.createElement(
    'div',
    {
      ...(attributes as Record<string, unknown> | undefined),
      className,
      'data-board-shape': shapeId,
      ref,
      style,
    },
    children
  );
}

export function BoardArrowPath({
  ref,
  ...props
}: Omit<ComponentPropsWithRef<'path'>, 'd'>): ReactElement {
  return React.createElement('path', { ...props, ref });
}

export function BoardArrowhead({
  ref,
  ...props
}: Omit<ComponentPropsWithRef<'g'>, 'display' | 'transform'>): ReactElement {
  return React.createElement('g', { ...props, ref });
}

export function BoardArrowLabel({
  ref,
  style,
  ...props
}: Omit<ComponentPropsWithRef<'div'>, 'hidden' | 'style'> & {
  readonly style?: Omit<CSSProperties, 'left' | 'top'>;
}): ReactElement {
  return React.createElement('div', {
    'data-board-arrow-label': '',
    ...props,
    ref,
    style: {
      position: 'absolute',
      translate: '-50% -50%',
      ...style,
    },
  });
}

export function useBoardView<T = BoardViewState>(
  selector?: (view: BoardViewState) => T
): T {
  const ctx = useContext(BoardViewContext);
  const state = ctx?.state ?? DEFAULT_BOARD_VIEW_STATE;
  return (selector ? selector(state) : state) as T;
}

export function useBoardActions(): BoardViewActions {
  const ctx = useContext(BoardViewContext);
  const editor = useEditor();
  return useMemo<BoardViewActions>(
    () =>
      ctx?.actions ?? {
        exportPicture: () => Promise.resolve(null),
        fit: () => {},
        focus: () => {},
        moveCard: (boardId: string, cardId: string, x: number, y: number) =>
          editor.use(BaseBoardPlugin).do.moveCard(boardId, cardId, x, y),
        removeFrame: () => {},
        resetZoom: () => {},
        setStyle: () => {},
        setTool: () => {},
        setToolLocked: () => {},
        upload: () => {},
        zoomIn: () => {},
        zoomOut: () => {},
      },
    [ctx, editor]
  );
}

export function useStrokePath(
  element: ElementNode
): BoardStrokePath | undefined {
  return useMemo(() => {
    const rec = element as Record<string, unknown>;
    const rawPoints = rec.points;
    const rawSize = rec.size as
      | { readonly height?: unknown; readonly width?: unknown }
      | undefined;
    const width =
      typeof rawSize?.width === 'number' && Number.isFinite(rawSize.width)
        ? rawSize.width
        : 0;
    const height =
      typeof rawSize?.height === 'number' && Number.isFinite(rawSize.height)
        ? rawSize.height
        : 0;

    if (!Array.isArray(rawPoints) || rawPoints.length < 3) {
      return undefined;
    }
    const cmds: string[] = [];
    for (let i = 0; i + 2 < rawPoints.length; i += 3) {
      const px = Number(rawPoints[i]) * width;
      const py = Number(rawPoints[i + 1]) * height;
      cmds.push(`${i === 0 ? 'M' : 'L'} ${px} ${py}`);
    }
    return { height, path: cmds.join(' '), width };
  }, [element]);
}
