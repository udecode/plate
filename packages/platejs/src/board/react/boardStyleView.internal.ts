import type { BoardGeo, BoardMemberEntry } from '..';
import {
  type Editor,
  facet,
  hasPlugin,
  isElementNode,
  type NodeKey,
  nodeOf,
  schemaFacet,
  setProps,
  type Transaction,
} from '../../core';
import { isBoardGeo } from '../boardGeometry.internal';
import {
  BOARD_STYLE_KEYS,
  type BoardStyles,
  parseBoardStyle,
} from '../boardStyle.internal';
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

const keys = [...BOARD_STYLE_KEYS, 'geo' as const];
type Key = keyof BoardStyle;
const parse = (key: Key, value: unknown) =>
  key === 'geo'
    ? isBoardGeo(value)
      ? value
      : undefined
    : parseBoardStyle(key, value);

function collect(read: (key: Key) => unknown) {
  return Object.fromEntries(
    keys.flatMap((key) => {
      const value = read(key);
      return value === undefined ? [] : [[key, value]];
    })
  );
}
export function createBoardStyleView({
  editor,
  editedKey,
  geoType,
  selectedKeys,
  shapeWritable,
  writable,
  write,
}: {
  editor: Editor;
  editedKey: () => NodeKey | undefined;
  geoType: () => string | undefined;
  selectedKeys: () => ReadonlySet<NodeKey>;
  shapeWritable: (key: NodeKey) => boolean;
  writable: () => boolean;
  write: <T>(fn: (tx: Transaction) => T) => T | undefined;
}) {
  const schema = () => facet(editor, schemaFacet);
  function takes(type: string, key: Key) {
    if (key === 'geo') return type === geoType();
    const spec = schema();
    return (
      !!spec.nodes.get(type)?.properties?.[key] ||
      spec.properties
        .get(key)
        ?.some((p) => !p.targets || p.targets.includes(type))
    );
  }
  function styleFor(type: string | undefined, style: BoardStyle): BoardStyle {
    return type
      ? collect((key) =>
          style[key] !== undefined && takes(type, key) ? style[key] : undefined
        )
      : {};
  }
  function stylesOf({
    isSelect,
    nextStyle,
    nextType,
    previous,
    selectedShapes,
  }: {
    isSelect: boolean;
    nextStyle: BoardStyle;
    nextType: string | undefined;
    previous: BoardShownStyles;
    selectedShapes: readonly BoardMemberEntry[];
  }): BoardShownStyles {
    const targets = isSelect
      ? selectedShapes.map(({ key, node }) => ({ key, node }))
      : [];
    const edited = isSelect && editedKey();
    if (edited && !targets.some((t) => t.key === edited)) {
      const node = nodeOf(editor, edited);
      if (isElementNode(node)) targets.push({ key: edited, node });
    }
    const visible = hasPlugin(editor, 'lock')
      ? targets.filter((t) => shapeWritable(t.key))
      : targets;
    const defaults = (type: string, key: Key) =>
      schema().nodes.get(type)?.defaults?.[key];
    const shown = collect((key) => {
      let value: BoardStyle[Key];
      if (nextType) {
        if (!takes(nextType, key)) return undefined;
        value = nextStyle[key] ?? parse(key, defaults(nextType, key));
      } else {
        for (const { node } of visible) {
          if (!takes(node.type, key)) continue;
          const next = parse(key, node[key] ?? defaults(node.type, key));
          if (next === undefined) continue;
          if (value !== undefined && value !== next) return { mixed: true };
          value = next;
        }
      }
      return value === undefined ? undefined : { mixed: false, value };
    });
    return sameBoardValue(shown, previous) ? previous : shown;
  }
  function applyStyle(style: BoardStyle, isSelect: boolean): BoardStyle | null {
    if (!writable()) return null;
    const valid = collect((key) => parse(key, style[key]));
    if (!Object.keys(valid).length) return null;
    if (isSelect) {
      const editing = editedKey();
      const targets = editing ? [editing] : [...selectedKeys()];
      const writes = targets.flatMap((key) => {
        const node = nodeOf(editor, key);
        if (!shapeWritable(key) || !isElementNode(node)) return [];
        const taken = styleFor(node.type, valid);
        return Object.keys(taken).length ? [{ key, taken }] : [];
      });
      if (
        writes.length &&
        !write((tx) => {
          for (const { key, taken } of writes) setProps(tx, key, taken);
          return true;
        })
      ) {
        return null;
      }
    }
    return valid;
  }
  return { stylesOf, styleFor, applyStyle };
}
