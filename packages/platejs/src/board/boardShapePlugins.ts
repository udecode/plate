import {
  componentFacet,
  definePlugin,
  type ElementNode,
  htmlRule,
  type Json,
  type Plugin,
  provide,
  schemaContribution,
} from '../core';
import type { SchemaInput } from '../core/schema';
import { BOARD_ARROW_TYPE, isBoardArrowEnd } from './boardArrow.internal';
import {
  BOARD_FRAME_TYPE,
  isBoardFramePlace,
  isBoardShapePlace,
} from './boardFrame.internal';
import {
  BOARD_GEOS,
  BOARD_GEO_TYPE,
  BOARD_NOTE_SIZE,
  BOARD_GEO_SIZE,
  BOARD_GEO_DEFAULT,
  BOARD_TEXT_SIZE,
  BOARD_TEXT_TYPE,
  type BoardSize,
  isBoardSize,
  isStackingKey,
} from './boardGeometry.internal';
import { memberCodec, type Member } from './boardHtml.internal';
import type {
  BoardTextElement,
  BoardNoteElement,
  BoardGeoElement,
} from './boardInsertions';
import { BOARD_STROKE_TYPE, isBoardStrokePoints } from './boardStroke.internal';
import {
  BOARD_ARROW_STYLES,
  BOARD_STROKE_STYLES,
  BOARD_NOTE_STYLES,
  BOARD_TEXT_STYLES,
  BOARD_GEO_STYLES,
  type BoardStyles,
  type BoardPropertyDescriptor,
  boardStyleProperties,
  isBoardStyleKey,
} from './boardStyle.internal';

type MemberOptions = {
  readonly component?: unknown;
  readonly [key: string]: unknown;
};
type WithTargets = MemberOptions & {
  readonly targetPlugins?: ReadonlyArray<string | { readonly key: string }>;
};
function memberPlugin<T extends MemberOptions>(
  key: string,
  options: T,
  kind: Member | undefined,
  schema: (options: T) => SchemaInput,
  styles?: Partial<BoardStyles>
) {
  return definePlugin<T>({
    key,
    options,
    build: ({ options: opts }) => {
      const parts: Plugin[] = [schemaContribution(schema(opts), key)];
      if (kind) parts.push(htmlRule(key, memberCodec(kind, styles)));
      if (opts.component != null) {
        parts.push(
          provide(componentFacet, { component: opts.component, type: key })
        );
      }
      return parts;
    },
  });
}
export const shapeMeta = new WeakMap<
  object,
  Readonly<{
    defaults: Readonly<Record<string, unknown>>;
    key: string;
    size: BoardSize;
  }>
>();

/**
 * A board shape kind named `name`: an object block of paragraphs and
 * headings with `properties`, a default `size`, and `styles`, the default of
 * each board style it takes. A style is declared only in `styles`.
 */
export function defineBoardShape<
  const TName extends string,
  _TElement extends ElementNode = ElementNode,
  const TProperties extends Readonly<Record<string, BoardPropertyDescriptor>> =
    Readonly<Record<string, BoardPropertyDescriptor>>,
  const TStyles extends Partial<BoardStyles> = Partial<BoardStyles>,
>(
  name: TName,
  config: Readonly<{
    properties: TProperties & Partial<Record<keyof BoardStyles, never>>;
    size: BoardSize;
    styles: TStyles;
  }>
) {
  const { properties, size, styles } = config;
  const style = Object.keys(properties).find(isBoardStyleKey);

  if (style !== undefined) {
    throw new Error(
      `Board shape "${name}" declares the style "${style}" in its properties; declare it in its styles.`
    );
  }

  const own = {
    place: { kind: 'json', required: true, validate: isBoardShapePlace },
    size: { kind: 'json', required: true, validate: isBoardSize },
    zIndex: { kind: 'string', required: true, validate: isStackingKey },
    ...properties,
    ...boardStyleProperties(styles as Partial<BoardStyles>),
  };

  const defaults: Record<string, Json> = { ...styles };
  for (const [k, desc] of Object.entries(properties)) {
    if (desc?.default !== undefined) defaults[k] = desc.default as Json;
  }

  const kind =
    name === 'boardNote'
      ? 'note'
      : name === BOARD_TEXT_TYPE
        ? 'text'
        : name === BOARD_GEO_TYPE
          ? 'geo'
          : undefined;
  const plugin = memberPlugin<WithTargets>(
    name,
    { targetPlugins: undefined },
    kind,
    (opts) => {
      const allowed = opts.targetPlugins?.map((t) =>
        typeof t === 'string' ? t : t.key
      ) ?? ['paragraph', 'heading'];
      const content = allowed.length ? `(${allowed.join('|')})+` : 'paragraph+';
      return { element: { content, defaults, properties: own, type: name } };
    },
    styles
  );
  shapeMeta.set(plugin, { defaults, key: name, size });
  return plugin;
}
/** Headless plugin for sticky-note shapes on a board. */
export const BoardNotePlugin =
  /*#__PURE__*/
  defineBoardShape<'boardNote', BoardNoteElement>('boardNote', {
    properties: {},
    size: BOARD_NOTE_SIZE,
    styles: BOARD_NOTE_STYLES,
  });
/** Headless plugin for geometric shapes (rectangle, ellipse, diamond, triangle) on a board. */
export const BoardGeoPlugin =
  /*#__PURE__*/
  defineBoardShape<typeof BOARD_GEO_TYPE, BoardGeoElement>(BOARD_GEO_TYPE, {
    properties: {
      geo: { default: BOARD_GEO_DEFAULT, kind: 'enum', values: BOARD_GEOS },
    },
    size: BOARD_GEO_SIZE,
    styles: BOARD_GEO_STYLES,
  });
/** Headless plugin for free-text shapes on a board. */
export const BoardTextPlugin =
  /*#__PURE__*/
  defineBoardShape<typeof BOARD_TEXT_TYPE, BoardTextElement>(BOARD_TEXT_TYPE, {
    properties: {
      autoSize: { default: true, kind: 'boolean' },
    },
    size: BOARD_TEXT_SIZE,
    styles: BOARD_TEXT_STYLES,
  });

const required = (validate: (value: unknown) => boolean) => ({
  kind: 'json' as const,
  required: true,
  validate,
});
/** Headless plugin for grouping frame shapes on a board. */
export const BoardFramePlugin =
  /*#__PURE__*/
  memberPlugin<MemberOptions>(BOARD_FRAME_TYPE, {}, 'frame', () => ({
    element: {
      type: BOARD_FRAME_TYPE,
      void: true,
      properties: {
        name: { kind: 'string' },
        place: required(isBoardFramePlace),
      },
    },
  }));
/** Headless plugin for freehand pen strokes on a board. */
export const BoardStrokePlugin =
  /*#__PURE__*/
  memberPlugin<MemberOptions>(
    BOARD_STROKE_TYPE,
    {},
    'stroke',
    () => ({
      element: {
        type: BOARD_STROKE_TYPE,
        void: true,
        defaults: BOARD_STROKE_STYLES,
        properties: {
          points: required((value) => {
            if (
              Array.isArray(value) &&
              value.some((p) => typeof p === 'number' && !Number.isFinite(p))
            ) {
              throw new RangeError(
                'Board stroke points must be JSON-compatible finite numbers.'
              );
            }
            return isBoardStrokePoints(value);
          }),
          ...boardStyleProperties(BOARD_STROKE_STYLES),
        },
      },
    }),
    BOARD_STROKE_STYLES
  );
/** Headless plugin for connector arrows between shapes or free points on a board. */
export const BoardArrowPlugin =
  /*#__PURE__*/
  memberPlugin<MemberOptions>(
    BOARD_ARROW_TYPE,
    {},
    'arrow',
    () => ({
      element: {
        type: BOARD_ARROW_TYPE,
        content: '(paragraph|heading)+',
        defaults: BOARD_ARROW_STYLES,
        properties: {
          start: required(isBoardArrowEnd),
          end: required(isBoardArrowEnd),
          ...boardStyleProperties(BOARD_ARROW_STYLES),
        },
      },
    }),
    BOARD_ARROW_STYLES
  );
/** Headless plugin for image shapes on a board. */
export const BoardImagePlugin =
  /*#__PURE__*/
  memberPlugin<WithTargets>(
    'boardImage',
    { targetPlugins: undefined },
    'image',
    (opts) =>
      ({ typeOf }) => {
        const targets = opts.targetPlugins ?? ['image', 'upload'];
        const types = targets.flatMap(
          (target) =>
            typeOf(typeof target === 'string' ? target : target.key) ?? []
        );
        return {
          element: {
            type: 'boardImage',
            content: types.length ? `(${types.join('|')})*` : 'block*',
          },
        };
      }
  );
