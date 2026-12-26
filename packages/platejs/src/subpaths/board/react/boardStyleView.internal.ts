import {
  type CompiledSchema,
  type Descendant,
  type Editor,
  type ElementNode,
  isElementNode,
  LockPolicyPort,
  type NodeKey,
  nodesGet,
  nodesSet,
  type Transaction,
} from '../../../core';
import {
  boardShapes,
  type BoardGeo,
  type BoardMemberEntry,
} from '../../../features/board';
import { findUniqueShapeHolder } from '../../../features/board/boardMember.internal';
import { isBoardGeo } from '../../../features/board/boardShape.internal';
import {
  BOARD_STYLE_KEYS,
  type BoardStyles,
  parseBoardStyle,
} from '../../../features/board/boardStyle.internal';

const getBoardSchemaPropertyDef = (
  schema: CompiledSchema,
  type: string,
  key: string
): Record<string, unknown> | undefined => {
  const raw = schema.property?.(type, key) as
    | Record<string, unknown>
    | undefined;
  if (raw) return raw;
  const props = (
    schema.element(type) as
      | { readonly properties?: Readonly<Record<string, unknown>> }
      | undefined
  )?.properties;
  const prop = props && Object.hasOwn(props, key) ? props[key] : undefined;
  return prop && typeof prop === 'object'
    ? (prop as Record<string, unknown>)
    : undefined;
};

const getBoardPropertyDefault = (
  schema: CompiledSchema,
  type: string,
  key: string
): unknown => {
  const def = getBoardSchemaPropertyDef(schema, type, key);
  if (!def) return undefined;
  if ('default' in def) return def.default;
  return def.value && typeof def.value === 'object'
    ? (def.value as Record<string, unknown>).default
    : undefined;
};

const getBoardNodeProperty = (
  schema: CompiledSchema,
  node: ElementNode,
  key: string
): unknown =>
  (node as Record<string, unknown>)[key] ??
  getBoardPropertyDefault(schema, node.type, key);

/**
 * Board styles by name, as a pick sets them or as the next shape a board view
 * adds gets them. A shape takes the styles its kind stores, and `geo`, the
 * outline kind, goes only to geo shapes.
 */
export type BoardStyle = Readonly<Partial<BoardStyles> & { geo?: BoardGeo }>;

/**
 * One style value shown by a board view: either the value shared by every
 * active target (`mixed: false`) or a mixed indicator when targets disagree
 * (`mixed: true`).
 */
export type BoardShownStyle<T> = Readonly<
  { mixed: false; value: NonNullable<T> } | { mixed: true }
>;

/**
 * The active style entries a board view exposes for the selected shapes or the
 * active drawing tool, keyed by `BoardStyle` field name.
 */
export type BoardShownStyles = Readonly<{
  [K in keyof BoardStyle]?: BoardShownStyle<NonNullable<BoardStyle[K]>>;
}>;

export const sameBoardValue = (a: unknown, b: unknown): boolean =>
  a === b ||
  (typeof a === 'object' &&
    typeof b === 'object' &&
    a !== null &&
    b !== null &&
    Object.keys(a).length === Object.keys(b).length &&
    Object.entries(a).every(([field, value]) =>
      sameBoardValue(value, (b as Readonly<Record<string, unknown>>)[field])
    ));

const parseStyle: {
  readonly [K in keyof BoardStyle]-?: (value: unknown) => BoardStyle[K];
} = {
  dash: (value) => parseBoardStyle('dash', value),
  fill: (value) => parseBoardStyle('fill', value),
  geo: (value) => (isBoardGeo(value) ? value : undefined),
  opacity: (value) => parseBoardStyle('opacity', value),
  strokeColor: (value) => parseBoardStyle('strokeColor', value),
  strokeWidth: (value) => parseBoardStyle('strokeWidth', value),
  textSize: (value) => parseBoardStyle('textSize', value),
};

const STYLE_KEYS = [...BOARD_STYLE_KEYS, 'geo' as const];

// Under a union key, such as a loop over STYLE_KEYS, TypeScript requires a
// written value to fit every key's type at once (microsoft/TypeScript#30769),
// so each write goes through a helper generic over K. showAs also types its
// target as a mapped type over K, because the full styles map rejects a
// BoardShownStyle<NonNullable<BoardStyle[K]>> write even under a generic K.
const setDefined = <K extends keyof BoardStyle>(
  style: { [P in K]?: BoardStyle[P] },
  key: K,
  value: BoardStyle[K]
) => {
  if (value !== undefined) style[key] = value;
};

const validStyle = (style: BoardStyle) => {
  const valid: { -readonly [K in keyof BoardStyle]?: BoardStyle[K] } = {};

  for (const key of STYLE_KEYS) {
    setDefined(valid, key, parseStyle[key](style[key]));
  }

  return valid;
};

const showAs = <K extends keyof BoardStyle>(
  styles: { [P in K]?: BoardShownStyle<NonNullable<BoardStyle[P]>> },
  key: K,
  shown: BoardShownStyle<NonNullable<BoardStyle[K]>>
) => {
  styles[key] = shown;
};

export const createBoardStyleView = ({
  board,
  editedKey,
  editedShape,
  editor,
  geoType,
  keyOf,
  mounted,
  selectedNodes,
  shapeWritable,
  writable,
  write,
}: Readonly<{
  board: NodeKey;
  editedKey: () => NodeKey | null | undefined;
  editedShape: () => Readonly<{ id: string; key: NodeKey }> | null;
  editor: Editor;
  geoType: () => string | undefined;
  keyOf: (node: Descendant) => NodeKey;
  mounted: Editor;
  selectedNodes: () => ReadonlyArray<readonly [Descendant, unknown]>;
  shapeWritable: (key: NodeKey) => boolean;
  writable: () => boolean;
  write: <T>(change: (tx: Transaction) => T) => T | undefined;
}>) => {
  const takes = (type: string, key: keyof BoardStyle) =>
    key === 'geo'
      ? type === geoType()
      : getBoardSchemaPropertyDef(editor.state.schema, type, key) !== undefined;

  let storedStylesSchema = editor.state.schema.identity();
  let storedStylesByNode = new WeakMap<
    ElementNode,
    Partial<Record<keyof BoardStyle, unknown>>
  >();

  const storedStylesOf = (node: ElementNode) => {
    const schema = editor.state.schema.identity();

    if (schema !== storedStylesSchema) {
      storedStylesSchema = schema;
      storedStylesByNode = new WeakMap();
    }

    let stored = storedStylesByNode.get(node);

    if (!stored) {
      stored = {};
      for (const key of STYLE_KEYS) {
        if (takes(node.type, key)) {
          stored[key] = getBoardNodeProperty(editor.state.schema, node, key);
        }
      }
      storedStylesByNode.set(node, stored);
    }

    return stored;
  };

  const styleFor = (type: string | undefined, style: BoardStyle) => {
    const taken: { -readonly [K in keyof BoardStyle]?: BoardStyle[K] } = {};

    if (type === undefined) return taken;

    const take = <K extends keyof BoardStyle>(key: K) => {
      if (style[key] !== undefined && takes(type, key)) taken[key] = style[key];
    };

    for (const key of STYLE_KEYS) take(key);

    return taken;
  };

  const styleTargets = (selected: readonly BoardMemberEntry[]) => {
    const edited = editedShape();
    const node = edited ? nodesGet(mounted, edited.key)?.[0] : undefined;
    const all =
      !edited ||
      !isElementNode(node) ||
      selected.some(({ id }) => id === edited.id)
        ? selected
        : [...selected, { id: edited.id, key: edited.key, node }];

    return editor.getPort(LockPolicyPort) !== undefined
      ? all.filter(({ key }) => shapeWritable(key))
      : all;
  };

  const stylesOf = ({
    isSelect,
    nextStyle,
    nextType,
    previous,
    selectedShapes,
  }: Readonly<{
    isSelect: boolean;
    nextStyle: BoardStyle;
    nextType: string | undefined;
    previous: BoardShownStyles;
    selectedShapes: readonly BoardMemberEntry[];
  }>): BoardShownStyles => {
    const targets = isSelect
      ? styleTargets(selectedShapes).map(({ node }) => storedStylesOf(node))
      : [];
    const styles: {
      -readonly [K in keyof BoardStyle]?: BoardShownStyle<
        NonNullable<BoardStyle[K]>
      >;
    } = {};
    const valuesOf = <K extends keyof BoardStyle>(key: K) => {
      if (!nextType) {
        return targets.flatMap((stored) =>
          Object.hasOwn(stored, key) ? [parseStyle[key](stored[key])] : []
        );
      }
      if (!takes(nextType, key)) return [];

      const defaultVal = getBoardPropertyDefault(
        editor.state.schema,
        nextType,
        key
      );

      return [nextStyle[key] ?? parseStyle[key](defaultVal)];
    };
    const show = <K extends keyof BoardStyle>(key: K) => {
      const [first, ...rest] = valuesOf(key).filter(
        (value): value is NonNullable<BoardStyle[K]> => value !== undefined
      );

      if (first === undefined) return;

      showAs(
        styles,
        key,
        rest.every((value) => value === first)
          ? { mixed: false, value: first }
          : { mixed: true }
      );
    };

    for (const key of STYLE_KEYS) show(key);

    return sameBoardValue(styles, previous) ? previous : styles;
  };

  const applyStyle = (style: BoardStyle, isSelect: boolean) => {
    if (!writable()) return null;

    const valid = validStyle(style);

    if (Object.keys(valid).length === 0) return null;

    const edited = editedKey();
    const ownerKeys = new Set(
      edited ? [edited] : selectedNodes().map(([node]) => keyOf(node))
    );
    const picks = isSelect
      ? (boardShapes(editor, board) as readonly BoardMemberEntry[])
          .filter(({ key }) => ownerKeys.has(key) && shapeWritable(key))
          .flatMap(({ id, node }) => {
            const taken = styleFor(node.type, valid);

            return Object.keys(taken).length > 0 ? [{ id, taken }] : [];
          })
      : [];

    if (picks.length > 0) {
      write((tx) => {
        for (const { id, taken } of picks) {
          const holder = findUniqueShapeHolder(tx, id)?.[0];

          if (holder) {
            nodesSet(tx, taken, { at: holder.path, root: holder.root });
          }
        }
      });
    }

    return valid;
  };

  return {
    applyStyle,
    styleFor,
    stylesOf,
  };
};
