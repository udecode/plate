// Brings what the sources of an editor say down to one block at a time: the parts that need elements, and the highlights,
// which do not. A mounted view and static output both read it from here.
import type { Editor } from './editor';
import {
  type BlockPart,
  type BlockView,
  type DecorationSource,
  type DOMPart,
  type HighlightChannel,
  type HighlightPart,
  idOf,
  type SelectionLook,
  type ViewScope,
} from './facets';
import { ends, isInline, span, widthOf } from './read';
import { recall } from './recall';
import type {
  EditorState,
  ElementNode,
  NodeJSON,
  NodeKey,
  Point,
  Span,
} from './types';

export { type Over, Overs } from '../kernel/model/overs';

/** Lowest first: each one paints over those before it. */
export const CHANNELS: readonly HighlightChannel[] = [
  'inactive',
  'review',
  'comment',
  'comment-2',
  'comment-hover',
  'comment-active',
  'find',
  'find-active',
  'lint-info',
  'lint-warning',
  'lint-error',
  'secondary',
];
/** A highlight, and which plugin it comes from. */
export interface Light extends HighlightPart {
  readonly source: string;
}
/** What is known of a view before it is there. */
export interface LaneView {
  readonly editor: Editor;
  readonly host?: object;
  readonly scope: ViewScope;
  readonly root: string | undefined;
  readonly readOnly: () => boolean;
}
/** What a block says of itself, or what is said of it. */
type Said = DOMPart | Light;
const NONE: readonly never[] = [];
/** Whether two lists say the same. */
export const isSame = (a: readonly unknown[], b: readonly unknown[]) =>
  a.length === b.length &&
  (a.every((each, i) => each === b[i]) ||
    JSON.stringify(a) === JSON.stringify(b));
const isLight = (part: Said): part is Light => part.kind === 'highlight';
/** The part of a range that is in a block, with places that count from the start of its content. */
const within = (
  { from, to }: Readonly<{ from: number; to: number }>,
  at: Point,
  width: number
) => ({
  from: Math.max(from - at.pos - 1, 0),
  to: Math.min(to - at.pos - 1, width - 2),
});

/** The element that stands for a highlight where no browser paints it, or false. */
export const tagOf = ({ channel, print }: Light) =>
  print ?? (/^(comment(-2|-active)?|review)$/.test(channel) && 'mark');
/**
 * The colors of a block: runs of one channel are apart. Where comments lie over each other, the second channel shows it,
 * since a browser paints one highlight only once however many ranges it has there.
 */
export function runsOf(lights: readonly Light[]) {
  const runs: Array<[channel: HighlightChannel, from: number, to: number]> = [];
  const open: Partial<Record<HighlightChannel, (typeof runs)[number]>> = {};
  const cover = (channel: HighlightChannel, from: number, to: number) => {
    const run = open[channel];
    if (run && from <= run[2]) run[2] = Math.max(run[2], to);
    else if (from < to) runs.push((open[channel] = [channel, from, to]));
  };
  let end = 0;
  for (const { channel, from, to } of [...lights].sort(
    (a, b) => a.from - b.from
  )) {
    if (channel === 'comment') {
      cover('comment-2', from, Math.min(to, end));
      end = Math.max(end, to);
    }
    cover(channel, from, to);
  }
  return runs;
}

/** Reads the sources of one view. Other sources take other lanes. */
export function lanesOf(
  { editor, host, readOnly, root, scope }: LaneView,
  sources: readonly DecorationSource[]
) {
  const layers = sources.flatMap(({ pluginKey, ranges }) =>
    ranges ? [[pluginKey, ranges(editor)] as const] : []
  );
  /** What blocks say of themselves, and of the ones in them. */
  let asked = new WeakMap<NodeJSON, Map<DecorationSource, readonly Said[]>>();
  let insides = new WeakMap<NodeJSON, Map<NodeJSON, readonly Said[]>>();
  const shown = new WeakMap<NodeJSON, readonly DOMPart[]>();
  let { state } = editor;
  let spread: ReadonlyMap<NodeKey, readonly DOMPart[]> = new Map();
  let placed: ReadonlyArray<SelectionLook & Readonly<{ source: string }>> =
    NONE;
  let isPainting = sources.some(({ isPaint }) => isPaint);
  const isBuilding = sources.some(
    ({ block, container, isPaint }) => container || (block && !isPaint)
  );
  const isBlock = (node: NodeJSON) => !!node.children && !isInline(state, node);
  const view = (): BlockView => ({ id: idOf(scope), readOnly: readOnly() });
  const told = (source: string, parts: Iterable<BlockPart> = NONE) =>
    [...parts].map((part): Said => {
      if (part.kind !== 'highlight') return part;
      isPainting = true;
      return { ...part, source };
    });
  const ask = (source: DecorationSource, node: NodeJSON) => {
    const { block, pluginKey } = source;
    if (!block) return NONE;
    return recall(
      recall(asked, node, () => new Map()),
      source,
      () => told(pluginKey, block(node as ElementNode, view()))
    );
  };
  const heldIn = (node: NodeJSON, up: NodeJSON | undefined) => {
    if (!up) return NONE;
    const all = recall(insides, up, () => {
      const of = new Map<NodeJSON, readonly Said[]>();
      for (const { container, pluginKey } of sources) {
        if (!container?.types.includes(`${up.type}`)) continue;
        const said = container.decorate(up as ElementNode, view());
        for (const [i, child] of (up.children ?? NONE).entries()) {
          of.set(child, [
            ...(of.get(child) ?? NONE),
            ...told(pluginKey, said[i]),
          ]);
        }
      }
      return of;
    });
    return all.get(node) ?? NONE;
  };
  /** Closes the largest blocks in a range, and the text in it of those that are only partly there. */
  const close = (add: (key: NodeKey, part: DOMPart) => void) => {
    const { doc } = state;
    const closed: Array<readonly [NodeKey, DOMPart]> = [];
    /** The closed blocks that are in no other one. Folds can lie over each other, and each block counts once. */
    const tops = new Set<NodeKey>();
    let open = doc.size(root);
    for (const { atomic, key: name, range } of sources.flatMap(({ folds }) => [
      ...(folds?.(state, scope) ?? NONE),
    ])) {
      const edges = ends(range);
      const { from, to } = edges;
      if (edges.root !== root || from === to) continue;
      const iter = doc.nodes(span(from, to, root))[Symbol.iterator]();
      let isIn = false;
      for (let step = iter.next(); !step.done; step = iter.next(isIn)) {
        const [key, at, node] = step.value;
        isIn = true;
        if (!isBlock(node)) continue;
        const width = widthOf(state, node);
        const part = {
          kind: 'replace',
          key: name,
          ...(atomic && { atomic }),
        } as const;
        if (from <= at.pos && at.pos + width <= to) {
          closed.push([key, { ...part, from: 0, to: width - 2, block: true }]);
          if (!doc.resolve(at).length && !tops.has(key)) {
            tops.add(key);
            open -= width;
          }
          continue;
        }
        isIn = !node.children?.some(isBlock);
        const cut = within(edges, at, width);
        if (isIn && cut.from < cut.to) add(key, { ...part, ...cut });
      }
    }
    // A page with nothing on it would have no place for a caret.
    if (open > 0) for (const each of closed) add(...each);
  };
  return {
    layers,
    get state() {
      return state;
    },
    /** Whether there can be a highlight, so that a view has to know what is near the screen. */
    get isPainting() {
      return (
        isPainting ||
        placed.length > 0 ||
        layers.some(([, layer]) => layer.size > 0)
      );
    },
    /** The parts of a block that need elements. The same list as long as nothing in it changes. */
    parts(node: NodeJSON, key: NodeKey, up?: NodeJSON): readonly DOMPart[] {
      const extra = spread.get(key) ?? NONE;
      if (!isBuilding) return extra;
      const now = [
        ...extra,
        ...sources.flatMap((each) => (each.isPaint ? NONE : ask(each, node))),
        ...heldIn(node, up),
      ].filter((part): part is DOMPart => !isLight(part));
      const was = shown.get(node) ?? NONE;
      if (isSame(was, now)) return was;
      shown.set(node, now);
      return now;
    },
    /** All highlights over the text of a block. */
    lights(node: NodeJSON, key: NodeKey, up?: NodeJSON): readonly Light[] {
      if (node.children?.some(isBlock)) return NONE;
      const all = [
        ...sources.flatMap((each) => ask(each, node)),
        ...heldIn(node, up),
      ].filter(isLight);
      const kind = 'highlight';
      for (const [source, layer] of layers) {
        for (const { from, id, to, value } of layer.in(key, state)) {
          all.push({ ...value, kind, from, to, key: id, source });
        }
      }
      const at = placed.length && state.doc.node(key)?.at;
      if (at) {
        const width = widthOf(state, node);
        for (const { range, ...look } of placed) {
          const edges = ends(range);
          const cut = within(edges, at, width);
          if (edges.root === at.root && cut.from < cut.to) {
            all.push({ ...look, kind, ...cut });
          }
        }
      }
      return all;
    },
    /** Forgets what sources said of some blocks and of the ones in them, or of all with null. */
    drop(blocks: Iterable<NodeKey> | null) {
      if (!blocks) {
        asked = new WeakMap();
        insides = new WeakMap();
      }
      for (const key of blocks ?? NONE) {
        const node = state.doc.node(key)?.value;
        if (!node) continue;
        asked.delete(node);
        insides.delete(node);
      }
    },
    /** Takes a new state. Names the blocks with other parts although they did not change, and tells of other selections. */
    survey(next: EditorState, visible: readonly Span[], hint?: string) {
      state = next;
      const { doc } = state;
      const now = new Map<NodeKey, readonly DOMPart[]>();
      const add = (key: NodeKey, part: DOMPart) => {
        now.set(key, [...(now.get(key) ?? NONE), part]);
      };
      if (hint && doc.size(root) === 2) {
        const attrs = { 'data-placeholder': hint };
        for (const [key] of doc.nodes(span(0, 1, root))) {
          add(key, { kind: 'node', attrs });
        }
      }
      const context = {
        editor,
        host,
        scope,
        visible,
        readOnly: readOnly(),
      };
      for (const { nodes } of sources) {
        for (const each of nodes?.(state, context) ?? NONE) add(...each);
      }
      close(add);
      const others = new Set(spread.keys());
      for (const [key, parts] of now) {
        const was = spread.get(key);
        if (was && isSame(was, parts)) {
          now.set(key, was);
          others.delete(key);
        } else others.add(key);
      }
      spread = now;
      const before = placed;
      placed = sources.flatMap(({ pluginKey, selections }) =>
        [...(selections?.(state, scope, host) ?? NONE)].map((each) => ({
          ...each,
          source: pluginKey,
        }))
      );
      return { others, isRecolored: !isSame(before, placed) };
    },
  };
}
