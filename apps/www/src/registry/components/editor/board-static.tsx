import { cn } from 'cn';
import {
  type ElementWith,
  hasPlugin,
  isElementNode,
  nodeText,
  pluginElementType,
} from 'platejs';
import {
  BaseBoardArrowPlugin,
  BaseBoardFramePlugin,
  BaseBoardGeoPlugin,
  BaseBoardImagePlugin,
  BaseBoardNotePlugin,
  BaseBoardPlugin,
  BaseBoardStrokePlugin,
  BaseBoardTextPlugin,
  type BoardMemberEntry,
  boardArrowEnds,
  boardShape,
  boardStrokePath,
} from 'platejs/board';
import { BaseImagePlugin, type ImageElement } from 'platejs/media';
import { type EditorElementProps, EditorElement } from 'platejs/static';

import { BaseBasicBlocksKit } from '@/registry/components/editor/basic-blocks-static';
import { BaseBasicMarksKit } from '@/registry/components/editor/basic-marks-static';
import {
  ARROW_HEAD,
  BOARD_COLORS,
  dashArray,
  geoOutline,
  paint,
  SHAPE_HEADINGS,
  STROKE_WIDTHS,
  TEXT_SIZES,
  tint,
} from '@/registry/components/editor/board-styles';
import {
  isInertRemoteMedia,
  isPendingRemoteMediaNode,
} from '@/registry/components/editor/inert-remote-media';
import { BaseLinkKit } from '@/registry/components/editor/link-static';
import { createBaseListKit } from '@/registry/components/editor/list-static';
import { ImageElementStatic } from '@/registry/components/editor/media-image-static';
import { BaseMentionKit } from '@/registry/components/editor/mention-static';

type Box = Readonly<{ height: number; width: number; x: number; y: number }>;

const SHADOW_REACH = 8;

const boxOf = (entry: BoardMemberEntry | null): Box | null =>
  entry && entry.kind !== 'arrow' ? { ...entry.place, ...entry.size } : null;

const placed = <
  TProps extends Readonly<{
    attributes: EditorElementProps<typeof BaseBoardPlugin>['attributes'];
    element: ElementWith<typeof BaseBoardPlugin>;
  }>,
>(
  props: TProps,
  box: Box
) => ({
  ...props,
  attributes: {
    ...props.attributes,
    'data-board-box': `${box.x} ${box.y} ${box.width} ${box.height}`,
    'data-board-picture': props.element.shapeId ?? '',
  },
  style: {
    height: box.height,
    left: box.x,
    position: 'absolute',
    top: box.y,
    width: box.width,
  } as const,
});

export function BoardElementStatic(
  props: EditorElementProps<typeof BaseBoardPlugin>
) {
  return (
    <EditorElement
      {...props}
      className={cn('overflow-hidden', BOARD_COLORS)}
      style={{ height: props.element.height }}
    >
      {props.slots.contentRoot('shapes')}
      {props.children}
    </EditorElement>
  );
}

export function BoardNoteElementStatic(
  props: EditorElementProps<typeof BaseBoardNotePlugin, typeof BaseBoardPlugin>
) {
  const { editor, element } = props;
  const box = boxOf(boardShape(editor, element.shapeId ?? ''));

  if (!box) return <EditorElement {...props} />;

  const height = box.height + SHADOW_REACH * 2;
  const width = box.width + SHADOW_REACH * 2;

  return (
    <EditorElement {...placed(props, box)}>
      <svg
        height={height}
        overflow="visible"
        style={{
          left: -SHADOW_REACH,
          position: 'absolute',
          top: -SHADOW_REACH,
        }}
        width={width}
      >
        <foreignObject height={height} width={width}>
          <div
            className="relative rounded-sm p-3 leading-snug"
            style={{
              boxSizing: 'border-box',
              fontSize:
                TEXT_SIZES[element.textSize as keyof typeof TEXT_SIZES] ??
                TEXT_SIZES.m,
              height: box.height,
              margin: SHADOW_REACH,
              width: box.width,
            }}
          >
            <div
              className="absolute inset-0 rounded-sm shadow-md"
              style={{
                backgroundColor:
                  !element.fill || element.fill === 'none'
                    ? 'var(--background)'
                    : tint(element.fill),
                opacity: element.opacity,
              }}
            />
            <div
              className={cn('relative flow-root', SHAPE_HEADINGS)}
              data-board-text=""
              style={{ opacity: element.opacity }}
            >
              {props.children}
            </div>
          </div>
        </foreignObject>
      </svg>
    </EditorElement>
  );
}

export function BoardTextElementStatic(
  props: EditorElementProps<typeof BaseBoardTextPlugin, typeof BaseBoardPlugin>
) {
  const { editor, element } = props;
  const box = boxOf(boardShape(editor, element.shapeId ?? ''));

  if (!box) return <EditorElement {...props} />;

  return (
    <EditorElement {...placed(props, box)}>
      <svg
        height={box.height}
        overflow="visible"
        style={{ inset: 0, position: 'absolute' }}
        width={box.width}
      >
        <foreignObject height={box.height} overflow="visible" width={box.width}>
          <div
            className="relative px-1.5 py-0.5 leading-snug text-foreground"
            style={{
              boxSizing: 'border-box',
              fontSize:
                TEXT_SIZES[element.textSize as keyof typeof TEXT_SIZES] ??
                TEXT_SIZES.m,
              height: box.height,
              width: box.width,
            }}
          >
            <div
              className={cn('relative flow-root', SHAPE_HEADINGS)}
              data-board-text=""
              style={{
                opacity: element.opacity,
                ...(element.autoSize
                  ? { minWidth: '100%', width: 'max-content' }
                  : {}),
              }}
            >
              {props.children}
            </div>
          </div>
        </foreignObject>
      </svg>
    </EditorElement>
  );
}

export function BoardGeoElementStatic(
  props: EditorElementProps<typeof BaseBoardGeoPlugin, typeof BaseBoardPlugin>
) {
  const { editor, element } = props;
  const box = boxOf(boardShape(editor, element.shapeId ?? ''));

  if (!box) return <EditorElement {...props} />;

  const width =
    STROKE_WIDTHS[element.strokeWidth as keyof typeof STROKE_WIDTHS] ??
    STROKE_WIDTHS.m;
  const geo = element.geo ?? 'rectangle';

  return (
    <EditorElement {...placed(props, box)}>
      <svg
        height={box.height}
        overflow="visible"
        style={{ inset: 0, position: 'absolute' }}
        width={box.width}
      >
        <svg
          height="100%"
          opacity={element.opacity}
          overflow="visible"
          strokeDasharray={dashArray(element.dash, width)}
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={width}
          style={{
            fill:
              !element.fill || element.fill === 'none'
                ? 'none'
                : tint(element.fill),
            stroke: element.strokeColor
              ? paint(element.strokeColor)
              : 'currentColor',
          }}
          width="100%"
        >
          {geoOutline(geo, box)}
        </svg>
        <foreignObject height={box.height} width={box.width}>
          <div
            className="flex flex-col justify-center p-3 text-center leading-snug"
            style={{
              fontSize:
                TEXT_SIZES[element.textSize as keyof typeof TEXT_SIZES] ??
                TEXT_SIZES.m,
              height: box.height,
              opacity: element.opacity,
              width: box.width,
            }}
          >
            <div className={cn('relative', SHAPE_HEADINGS)}>
              {props.children}
            </div>
          </div>
        </foreignObject>
      </svg>
    </EditorElement>
  );
}

export function BoardFrameElementStatic(
  props: EditorElementProps<typeof BaseBoardFramePlugin, typeof BaseBoardPlugin>
) {
  const { editor, element } = props;
  const clipId = `board-frame-clip-${(element.shapeId || 'frame').replaceAll(/[^A-Za-z0-9_-]/g, '_')}-${props.path.join('-')}`;
  const box = boxOf(boardShape(editor, element.shapeId ?? ''));

  if (!box) return <EditorElement {...props} />;

  return (
    <EditorElement {...placed(props, box)}>
      <svg
        height={box.height}
        overflow="visible"
        style={{ inset: 0, position: 'absolute' }}
        width={box.width}
      >
        <defs>
          <clipPath id={clipId}>
            <rect height={64} width={Math.max(0, box.width)} x={0} y={-64} />
          </clipPath>
        </defs>
        <rect
          className="fill-none stroke-foreground/50"
          height={Math.max(0, box.height - 2)}
          rx={3}
          strokeWidth={2}
          width={Math.max(0, box.width - 2)}
          x={1}
          y={1}
        />
        <text
          className="fill-muted-foreground text-xs"
          clipPath={`url(#${clipId})`}
          dominantBaseline="text-after-edge"
          y={-4}
        >
          {element.name || 'Frame'}
        </text>
      </svg>
      {props.children}
    </EditorElement>
  );
}

export function BoardArrowElementStatic(
  props: EditorElementProps<typeof BaseBoardArrowPlugin, typeof BaseBoardPlugin>
) {
  const { editor, element } = props;
  const ends = boardArrowEnds(editor, element.shapeId ?? '');

  if (!ends) return <EditorElement {...props} />;

  const box = {
    height: Math.abs(ends.end.y - ends.start.y),
    width: Math.abs(ends.end.x - ends.start.x),
    x: Math.min(ends.start.x, ends.end.x),
    y: Math.min(ends.start.y, ends.end.y),
  };
  const start = { x: ends.start.x - box.x, y: ends.start.y - box.y };
  const end = { x: ends.end.x - box.x, y: ends.end.y - box.y };
  const angle = (Math.atan2(end.y - start.y, end.x - start.x) * 180) / Math.PI;
  const width =
    STROKE_WIDTHS[element.strokeWidth as keyof typeof STROKE_WIDTHS] ??
    STROKE_WIDTHS.m;

  return (
    <EditorElement {...placed(props, box)} className="text-foreground">
      {/* Firefox draws nothing in an svg viewport with a zero width or
          height, so the arrow draws past a 1 by 1 viewport. */}
      <svg
        height={1}
        overflow="visible"
        style={{ left: 0, position: 'absolute', top: 0 }}
        width={1}
      >
        <g
          opacity={element.opacity}
          style={{
            color: element.strokeColor
              ? paint(element.strokeColor)
              : 'currentColor',
          }}
        >
          <path
            d={`M${start.x} ${start.y}L${end.x} ${end.y}`}
            fill="none"
            stroke="currentColor"
            strokeDasharray={dashArray(element.dash, width)}
            strokeLinecap="round"
            strokeWidth={width}
          />
          <g transform={`translate(${end.x} ${end.y}) rotate(${angle})`}>
            <polygon fill="currentColor" points={ARROW_HEAD} />
          </g>
        </g>
      </svg>
      {nodeText(element) !== '' && (
        <div
          className="absolute min-w-4 -translate-1/2 rounded-sm bg-background px-1 text-center leading-snug whitespace-nowrap"
          data-board-arrow-label=""
          style={{
            fontSize:
              TEXT_SIZES[element.textSize as keyof typeof TEXT_SIZES] ??
              TEXT_SIZES.s,
            left: (start.x + end.x) / 2,
            opacity: element.opacity,
            top: (start.y + end.y) / 2,
          }}
        >
          {props.children}
        </div>
      )}
    </EditorElement>
  );
}

export function BoardStrokeElementStatic(
  props: EditorElementProps<
    typeof BaseBoardStrokePlugin,
    typeof BaseBoardPlugin
  >
) {
  const { editor, element } = props;
  const id = element.shapeId ?? '';
  const box = boxOf(boardShape(editor, id));
  const drawn = boardStrokePath(editor, id);

  if (!box || !drawn) return <EditorElement {...props} />;

  return (
    <EditorElement {...placed(props, box)} className="text-foreground">
      <svg
        height={box.height}
        opacity={element.opacity}
        overflow="visible"
        preserveAspectRatio="none"
        style={{
          color: element.strokeColor
            ? paint(element.strokeColor)
            : 'currentColor',
          inset: 0,
          position: 'absolute',
        }}
        viewBox={`0 0 ${drawn.width} ${drawn.height}`}
        width={box.width}
      >
        <path d={drawn.path} fill="currentColor" />
      </svg>
      {props.children}
    </EditorElement>
  );
}

export function BoardImageElementStatic(
  props: EditorElementProps<typeof BaseBoardImagePlugin, typeof BaseBoardPlugin>
) {
  const { editor, element } = props;
  const box = boxOf(boardShape(editor, element.shapeId ?? ''));
  const [child] = element.children;
  const uploaded =
    hasPlugin(editor, BaseImagePlugin) &&
    isElementNode(child) &&
    child.type === pluginElementType(editor, BaseImagePlugin)
      ? (child as ImageElement)
      : undefined;

  if (!box) return <EditorElement {...props} />;

  const drawn =
    uploaded?.url &&
    !isPendingRemoteMediaNode(editor, uploaded) &&
    !isInertRemoteMedia(editor, uploaded.url, props.attributes)
      ? uploaded
      : undefined;

  return (
    <EditorElement {...placed(props, box)}>
      <svg
        height={box.height}
        style={{ inset: 0, position: 'absolute' }}
        width={box.width}
      >
        {drawn ? (
          <image
            aria-label={drawn.alt}
            height={box.height}
            href={drawn.url}
            preserveAspectRatio="xMidYMid meet"
            width={box.width}
          />
        ) : (
          <rect
            className="fill-muted"
            data-board-image-unreadable=""
            height={box.height}
            width={box.width}
          />
        )}
      </svg>
    </EditorElement>
  );
}

export const BoardStaticKit = [
  BaseBoardPlugin.configure({ component: BoardElementStatic }),
  BaseBoardNotePlugin.configure({ component: BoardNoteElementStatic }),
  BaseBoardTextPlugin.configure({ component: BoardTextElementStatic }),
  BaseBoardGeoPlugin.configure({ component: BoardGeoElementStatic }),
  BaseBoardArrowPlugin.configure({ component: BoardArrowElementStatic }),
  BaseBoardFramePlugin.configure({ component: BoardFrameElementStatic }),
  BaseBoardStrokePlugin.configure({ component: BoardStrokeElementStatic }),
];

export const BoardImageStaticKit = [
  BaseBoardImagePlugin.configure({ component: BoardImageElementStatic }),
];

const BOARD_TASK_CHECKMARK = (
  <svg
    aria-hidden="true"
    className="size-3.5"
    fill="none"
    stroke="currentColor"
    strokeLinecap="round"
    strokeLinejoin="round"
    strokeWidth={2}
    viewBox="0 0 24 24"
  >
    <path d="M20 6 9 17l-5-5" />
  </svg>
);

/** The presentation that draws a board as a picture, with what its notes hold. */
export const BoardPictureKit = [
  ...BoardStaticKit,
  ...BoardImageStaticKit,
  BaseImagePlugin.configure({ component: ImageElementStatic }),
  ...BaseBasicBlocksKit,
  ...BaseBasicMarksKit,
  ...BaseLinkKit,
  ...createBaseListKit(BOARD_TASK_CHECKMARK),
  ...BaseMentionKit,
];
