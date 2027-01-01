import * as React from 'react';

import type { BoardStrokePath } from '..';
import { type ElementNode, selectionOf } from '../../core';
import {
  EditorElement,
  type EditorElementProps,
  useEditorSelector,
  useSelected,
} from '../../react';
import type { BoardShapeGrow } from '../boardIndex.internal';
import { shapeIdOf } from '../boardMember.internal';
import { endTransform } from '../boardPicture.internal';
import type { BoardCorner } from '../lib/boardBounds.internal';
import { useBoardView } from './BoardSurface';
import { BoardViewContext, useBoardViewContext } from './boardView.internal';
import type { BoardArrowPath as ArrowPath } from './boardViewTypes.internal';

function useComposedRef<T>(
  first: React.Ref<T> | undefined,
  second: React.Ref<T> | undefined
): React.RefCallback<T> {
  return React.useCallback(
    (node: T | null) => {
      function assign(ref: React.Ref<T> | undefined, value: T | null) {
        if (typeof ref === 'function') return ref(value);
        if (ref) ref.current = value;
        return undefined;
      }
      const a = assign(first, node);
      const b = assign(second, node);
      if (!node || (!a && !b)) return undefined;
      return () => {
        if (a) a();
        else assign(first, null);
        if (b) b();
        else assign(second, null);
      };
    },
    [first, second]
  );
}

const CORNERS: ReadonlyArray<readonly [BoardCorner, React.CSSProperties]> = [
  ['topLeft', { cursor: 'nwse-resize', left: -4, top: -4 }],
  ['topRight', { cursor: 'nesw-resize', right: -4, top: -4 }],
  ['bottomLeft', { bottom: -4, cursor: 'nesw-resize', left: -4 }],
  ['bottomRight', { bottom: -4, cursor: 'nwse-resize', right: -4 }],
];

function Handles({ id }: { id: string }) {
  const view = useBoardViewContext();
  const canShow = useBoardView(
    (state) => state.writable && state.tool === 'select'
  );
  const resizing =
    useShapeValue(view.subscribeResize, id, view.resizeCorner) !== undefined;
  if ((!canShow && !resizing) || !view.shapeWritable(id)) return null;

  return CORNERS.map(([corner, place]) => (
    <div
      contentEditable={false}
      data-board-handle={corner}
      key={corner}
      style={{
        height: 8,
        position: 'absolute',
        width: 8,
        ...place,
      }}
    />
  ));
}

function AloneHandles({ id }: { id: string }) {
  const alone = useEditorSelector((editor) => {
    const sel = selectionOf(editor);
    return sel?.kind === 'node' && sel.keys.length === 1;
  });

  return alone && <Handles id={id} />;
}

const LAYOUT_PROPERTY =
  /^(?:all|alignSelf|placeSelf|justifySelf|blockSize|inlineSize|boxSizing|width|height|position|top|left|right|bottom|gridArea|grid(?:Column|Row)(?:End|Start)?|(?:inset|margin)(?:Block|Inline)?(?:End|Start)?|margin(?:Top|Left|Right|Bottom))$/;
const ROOT_FIXED_STYLE: React.CSSProperties = {
  alignSelf: 'start',
  bottom: 0,
  boxSizing: 'border-box',
  gridColumn: '1 / 2',
  gridRow: '1 / 2',
  height: '100%',
  justifySelf: 'stretch',
  left: 0,
  marginBottom: 0,
  marginLeft: 0,
  marginRight: 0,
  marginTop: 0,
  position: 'relative',
  right: 0,
  top: 0,
  width: '100%',
};

const ROOT_NOTE_FIXED_STYLE: React.CSSProperties = {
  ...ROOT_FIXED_STYLE,
  height: 'auto',
  maxBlockSize: 'none',
  maxHeight: 'none',
  minHeight: '100%',
};

const ROOT_TEXT_AUTO_FIXED_STYLE: React.CSSProperties = {
  ...ROOT_NOTE_FIXED_STYLE,
  justifySelf: 'left',
  maxInlineSize: 'none',
  maxWidth: 'none',
  minWidth: '100%',
  width: 'max-content',
};

const WRAPPER_STYLE: React.CSSProperties = {
  alignItems: 'start',
  contain: 'size layout',
  display: 'grid',
  gridTemplateColumns: '100%',
  gridTemplateRows: '100%',
  margin: 0,
  position: 'absolute',
  translate: '',
};

const rootStyle = (
  propStyle: React.CSSProperties | undefined,
  grow: BoardShapeGrow
): React.CSSProperties => {
  const fixed =
    grow === 'both'
      ? ROOT_TEXT_AUTO_FIXED_STYLE
      : grow === 'height'
        ? ROOT_NOTE_FIXED_STYLE
        : ROOT_FIXED_STYLE;

  if (!propStyle) return fixed;

  const merged = { ...propStyle };
  for (const key of Object.keys(merged)) {
    if (
      LAYOUT_PROPERTY.test(key) ||
      (grow !== 'none' && /^(min|max)(Height|BlockSize)$/.test(key)) ||
      (grow === 'both' && /^(min|max)(Width|InlineSize)$/.test(key))
    ) {
      delete merged[key as keyof React.CSSProperties];
    }
  }
  return { ...merged, ...fixed };
};

type BoardShapeProps = EditorElementProps & {
  className?: string;
  style?: React.CSSProperties;
};

/**
 * One member of a board, painted at its stacking rank while the DOM keeps the
 * board's stored order.
 */
export function BoardShape(props: BoardShapeProps) {
  const view = useBoardViewContext();
  const id = shapeIdOf(props.element);
  const readMounted = () => view.isShapeMounted(id);
  const mounted = React.useSyncExternalStore(
    view.subscribeViewport,
    readMounted,
    () => true
  );

  if (!mounted) return null;

  return <BoardMountedShape {...props} id={id} view={view} />;
}

function BoardMountedShape({
  className,
  id,
  ref,
  style,
  view,
  ...props
}: BoardShapeProps & {
  id: string;
  view: ReturnType<typeof useBoardViewContext>;
}) {
  const placement = useShapeValue(view.subscribeShape, id, view.placementOf);
  const erasing = useShapeValue(view.subscribeErasing, id, view.erasing);
  const selected = useSelected() === 'node';
  const arrow = props.element.type === view.arrowType();
  const grow: BoardShapeGrow = placement?.grow ?? 'none';
  const dropText = React.useRef<(() => void) | null>(null);
  const arrowChannel = React.useMemo(
    () => (arrow ? createArrowChannel(view, id) : null),
    [arrow, id, view]
  );

  const mount = React.useCallback(
    (element: HTMLElement | null) => {
      if (!element) return undefined;
      element.toggleAttribute('data-board-cursor', view.isCursor(id));
      const corner = view.resizeCorner(id);
      if (corner) element.setAttribute('data-board-resize-corner', corner);
      else element.removeAttribute('data-board-resize-corner');
      view.onShapeMounted(id, element);

      if (grow === 'none') {
        dropText.current?.();
        dropText.current = null;
        return undefined;
      }
      dropText.current = () => view.dropText(id);
      return view.observeText(id, element);
    },
    [grow, id, view]
  );
  const composedRef = useComposedRef(mount, ref);

  React.useLayoutEffect(() => {
    if (!arrowChannel) return undefined;
    arrowChannel.sync();

    return view.subscribeArrow(id, arrowChannel.sync);
  }, [arrowChannel, placement?.key, id, view]);

  return (
    <div
      style={{
        ...WRAPPER_STYLE,
        height: arrow ? 0 : placement?.box.height,
        left: arrow ? 0 : placement?.box.x,
        top: arrow ? 0 : placement?.box.y,
        width: arrow ? 0 : placement?.box.width,
        zIndex: placement?.rank,
      }}
    >
      <EditorElement
        {...props}
        className={className}
        data-board-shape={placement?.id}
        data-erasing={erasing || undefined}
        data-selected={selected || undefined}
        ref={composedRef}
        style={rootStyle(style, grow)}
      >
        {arrowChannel ? (
          <ArrowContext value={arrowChannel}>{props.children}</ArrowContext>
        ) : (
          props.children
        )}
        {selected && !arrow && <AloneHandles id={id} />}
      </EditorElement>
    </div>
  );
}

function useShapeValue<T>(
  subscribe: (id: string, listener: () => void) => () => void,
  id: string,
  read: (id: string) => T
) {
  const listen = React.useCallback(
    (fn: () => void) => subscribe(id, fn),
    [id, subscribe]
  );
  const current = () => read(id);
  return React.useSyncExternalStore(listen, current, current);
}

const ArrowContext = React.createContext<ReturnType<
  typeof createArrowChannel
> | null>(null);

const useArrowChannel = (component: string) => {
  const view = React.useContext(BoardViewContext);
  const channel = React.useContext(ArrowContext);

  if (!channel || channel.view !== view) {
    throw new Error(
      `${component} must be used inside a BoardShape for an arrow`
    );
  }

  return channel;
};

const createArrowChannel = (
  view: ReturnType<typeof useBoardViewContext>,
  id: string
) => {
  const read = () => view.arrowPathOf(id);
  const writers = new Set<(drawn: ArrowPath | undefined) => void>();
  const bind =
    <T,>(
      apply: (node: T, drawn: ArrowPath | undefined) => void
    ): React.RefCallback<T> =>
    (node) => {
      if (!node) return undefined;
      let applied = read();
      const write = (drawn: ArrowPath | undefined) => {
        if (drawn === applied) return;
        applied = drawn;
        apply(node, drawn);
      };

      writers.add(write);
      apply(node, applied);

      return () => {
        writers.delete(write);
      };
    };

  return {
    head: bind<SVGGElement>((node, drawn) => {
      if (drawn) {
        node.setAttribute('transform', endTransform(drawn));
        node.removeAttribute('display');
      } else {
        node.removeAttribute('transform');
        node.setAttribute('display', 'none');
      }
    }),
    label: bind<HTMLDivElement>((node, drawn) => {
      if (drawn) {
        node.style.left = `${(drawn.start.x + drawn.end.x) / 2}px`;
        node.style.top = `${(drawn.start.y + drawn.end.y) / 2}px`;
        node.hidden = false;
      } else {
        node.hidden = true;
        node.style.left = '';
        node.style.top = '';
      }
    }),
    path: bind<SVGPathElement>((node, drawn) => {
      if (drawn) node.setAttribute('d', drawn.path);
      else node.removeAttribute('d');
    }),
    read,
    sync: () => {
      const drawn = read();

      for (const write of writers) write(drawn);
    },
    view,
  };
};

/**
 * An SVG `<path>` inside an arrow's `BoardShape`, whose `d` runs between the
 * arrow's ends in board coordinates. It follows the arrow without a render, and
 * has no `d` until the arrow has a drawing.
 */
export function BoardArrowPath({
  ref,
  ...props
}: Omit<React.ComponentPropsWithRef<'path'>, 'd'>) {
  const channel = useArrowChannel('BoardArrowPath');
  const [drawn] = React.useState(channel.read);

  return (
    <path {...props} d={drawn?.path} ref={useComposedRef(channel.path, ref)} />
  );
}

/**
 * An SVG `<g>` inside an arrow's `BoardShape` that draws its children at the
 * arrow's end, turned so that the positive x axis points away from the arrow's
 * start. It follows the arrow without a render, and is hidden with
 * `display="none"` until the arrow has a drawing.
 */
export function BoardArrowhead({
  ref,
  ...props
}: Omit<React.ComponentPropsWithRef<'g'>, 'display' | 'transform'>) {
  const channel = useArrowChannel('BoardArrowhead');
  const [drawn] = React.useState(channel.read);

  return (
    <g
      {...props}
      display={drawn ? undefined : 'none'}
      ref={useComposedRef(channel.head, ref)}
      transform={drawn ? endTransform(drawn) : undefined}
    />
  );
}

/**
 * A `<div>` inside an arrow's `BoardShape`, for the arrow's text, with its
 * `left` and `top` at the arrow's middle in board coordinates. It sets
 * `position: absolute` and a `translate` that centers it on that point,
 * unless `style` sets either one. It follows the arrow without a render, and
 * is `hidden` until the arrow has a drawing.
 */
export function BoardArrowLabel({
  ref,
  style,
  ...props
}: Omit<React.ComponentPropsWithRef<'div'>, 'hidden' | 'style'> & {
  style?: Omit<React.CSSProperties, 'left' | 'top'>;
}) {
  const channel = useArrowChannel('BoardArrowLabel');
  const [drawn] = React.useState(channel.read);

  return (
    <div
      data-board-arrow-label=""
      {...props}
      hidden={!drawn}
      ref={useComposedRef(channel.label, ref)}
      style={{
        position: 'absolute',
        translate: '-50% -50%',
        ...style,
        ...(drawn
          ? {
              left: (drawn.start.x + drawn.end.x) / 2,
              top: (drawn.start.y + drawn.end.y) / 2,
            }
          : undefined),
      }}
    />
  );
}

/**
 * Where the board stroke `element` draws its line: an SVG path within a box
 * of the stroke's stored size, which a component scales to the stroke's box,
 * so a resize preview stretches it until the release redraws it. It stays the
 * same object while the stroke's points and size stay the same, so a move
 * does not redraw it.
 */
export const useStrokePath = (
  element: ElementNode
): BoardStrokePath | undefined => {
  const view = useBoardViewContext();
  const id = shapeIdOf(element);
  return useShapeValue(view.subscribeShape, id, view.strokePathOf);
};
