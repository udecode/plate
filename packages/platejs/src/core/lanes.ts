// Brings what the sources of an editor say down to one block at a time: the parts that need elements, and the highlights,
// which do not. A mounted view and static output both read it from here. `decorationFacet` brings it along, so they import
// only types of it.
import { Overs } from '../kernel/model/overs';
import type { PageRow } from '../kernel/view/types';
import type { Editor } from './editor';
import {
  type BlockPart,
  type BlockView,
  decorationFacet,
  type DecorationSource,
  type DOMPart,
  type HighlightChannel,
  type HighlightPart,
  type OverItem,
  scoped,
  type SelectionLook,
  type ViewId,
  type ViewScope,
} from './facets';
import { looks } from './looks';
import type { CompiledPlugins } from './plugin';
import { ends, isInline, span, widthOf } from './read';
import { recall } from './recall';
import type {
  DOMSpec,
  EditorState,
  ElementNode,
  NodeJSON,
  NodeKey,
  Point,
  Span,
} from './types';

export type { Over, Overs } from '../kernel/model/overs';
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
/** A view on the page. */
export interface DrivenView extends LaneView {
  isFocused: boolean;
  isPaper: boolean;
  /** Whether elements stand for the highlights: on paper, for a screen reader, and in a browser that paints none. */
  readonly isDrawn: () => boolean;
  /** Asks again about some blocks, or about all of them with null, and about the whole state when it is wide. */
  readonly refresh: (
    blocks: Iterable<NodeKey> | null,
    isWide?: boolean
  ) => void;
}
/** A color over a part of a block. Places count from the start of its content. */
export type Run = readonly [
  channel: HighlightChannel,
  from: number,
  to: number,
];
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
const ids =
  /*#__PURE__*/
  new WeakMap<ViewScope, ViewId>();
/** What sources know a view by. */
const idOf = (scope: ViewScope) =>
  recall(ids, scope, () => Object.freeze({}) as ViewId);

/** What is there of highlights on paper and in static output: those with an element, and no comment that somebody is at. */
const onPaper = (lights: readonly Light[]) =>
  lights.flatMap((light) => {
    const { channel } = light;
    const print =
      light.print ??
      (/^(comment(-2|-active)?|review)$/.test(channel) && 'mark');
    return print
      ? {
          ...light,
          channel: channel === 'comment-active' ? 'comment' : channel,
          print,
        }
      : [];
  });
/**
 * The colors of a block: runs of one channel are apart. Where comments lie over each other, the second channel shows it,
 * since a browser paints one highlight only once however many ranges it has there.
 */
function runsOf(
  lights: ReadonlyArray<Pick<Light, 'channel' | 'from' | 'to'>>
): readonly Run[] {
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
function lanesOf(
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
  let placed: ReadonlyArray<SelectionLook & Readonly<{ source: string }>> =
    NONE;
  /** Whether a source that does not only paint gave a highlight. */
  let isLit = false;
  const isBuilding = sources.some(
    ({ block, container, isPaint }) => container || (block && !isPaint)
  );
  const isBlock = (node: NodeJSON) => !!node.children && !isInline(state, node);
  const view = (): BlockView => ({ id: idOf(scope), readOnly: readOnly() });
  const told = (
    source: string,
    parts: Iterable<BlockPart> = NONE,
    isPaint = false
  ) =>
    [...parts].map((part): Said => {
      if (part.kind !== 'highlight') return part;
      isLit ||= !isPaint;
      return { ...part, source };
    });
  const ask = (source: DecorationSource, node: NodeJSON) => {
    const { block, isPaint, pluginKey } = source;
    if (!block) return NONE;
    return recall(
      recall(asked, node, () => new Map()),
      source,
      () => told(pluginKey, block(node as ElementNode, view()), isPaint)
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
    sources,
    layers,
    get state() {
      return state;
    },
    /** Whether there can be a highlight, so that a view has to know what is near the screen. */
    get isPainting() {
      return (
        isLit ||
        placed.length > 0 ||
        layers.some(([, layer]) => layer.size > 0) ||
        sources.some(
          ({ isActive, isPaint }) => isPaint && (isActive?.(editor) ?? true)
        )
      );
    },
    /**
     * The parts of a block that need elements, after those that the whole state gives it. The same list as long as nothing
     * in it changes.
     */
    parts(
      wide: readonly DOMPart[],
      node: NodeJSON,
      up?: NodeJSON
    ): readonly DOMPart[] {
      if (!isBuilding) return wide;
      const now = [
        ...wide,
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
    /** Takes a new state. Gives blocks the parts that come from all of it, and tells of other selections. */
    survey(
      next: EditorState,
      visible: readonly Span[],
      add: (key: NodeKey, part: DOMPart) => void
    ) {
      state = next;
      const context = { editor, host, scope, visible, readOnly: readOnly() };
      for (const { nodes } of sources) {
        for (const each of nodes?.(state, context) ?? NONE) add(...each);
      }
      close(add);
      const before = placed;
      placed = sources.flatMap(({ pluginKey, selections }) =>
        [...(selections?.(state, scope, host) ?? NONE)].map((each) => ({
          ...each,
          source: pluginKey,
        }))
      );
      return !isSame(before, placed);
    },
  };
}

/** Elements for the highlights of a block. What a browser would color once is one, with the keys of all that lie there. */
function shellsOf(lights: readonly Light[]) {
  const all = [...new Overs(lights).pieces(0, Infinity)];
  return all.flatMap(([from, to, over]) => {
    const shells: Record<string, DOMSpec & { attrs: Record<string, string> }> =
      {};
    for (const { part } of over) {
      const { channel, key } = part;
      const tag = part.print || 'mark';
      const shell = tag + channel;
      shells[shell] ??= { tag, attrs: { 'data-highlight': channel } };
      const { attrs } = shells[shell];
      const name = 'data-highlight-key';
      if (key) {
        attrs[name] = [attrs[name] ?? [], encodeURIComponent(key)]
          .flat()
          .join(' ');
      }
    }
    return Object.values(shells).map((spec) => ({
      kind: 'mark' as const,
      from,
      to,
      spec,
    }));
  });
}
/** Reads the sources of a view on the page, and follows them. */
function drive(view: DrivenView) {
  const { editor, scope } = view;
  const known = new WeakMap<
    PageRow,
    Readonly<{
      version: number;
      value: NodeJSON;
      up: NodeJSON | undefined;
      runs: readonly Run[];
    }>
  >();
  let lanes = lanesOf(view, NONE);
  let stops: ReadonlyArray<(() => void) | void> = NONE;
  /** Blocks can have other colors although they are the same. */
  let version = 0;
  /** The highlights of a block that show now. */
  const lights = (node: NodeJSON, key: NodeKey, up?: NodeJSON) =>
    lanes
      .lights(node, key, up)
      .filter(
        ({ visibility = 'always' }) =>
          visibility === 'always' ||
          (visibility === 'focused') === view.isFocused
      );
  const stop = () => {
    for (const each of stops) each?.();
  };
  return {
    lights,
    stop,
    get state() {
      return lanes.state;
    },
    get isPainting() {
      return lanes.isPainting;
    },
    overlays: (): readonly OverItem[] =>
      lanes.sources.flatMap(({ overlays }) => [
        ...(overlays?.(lanes.state, scope) ?? NONE),
      ]),
    /** The parts of a block that need elements. On paper, some highlights do. */
    parts(
      wide: readonly DOMPart[],
      node: NodeJSON,
      key: NodeKey,
      up?: NodeJSON
    ): readonly DOMPart[] {
      const parts = lanes.parts(wide, node, up);
      if (!view.isDrawn()) return parts;
      // Outside all others, so that a click that turns one on or off leaves the element under the pointer in place.
      const all = lights(node, key, up);
      const marks = shellsOf(view.isPaper ? onPaper(all) : all);
      return marks.length ? [...marks, ...parts] : parts;
    },
    /** The colors of a block. The same list as long as they are in the same places. */
    runs(row: PageRow): readonly Run[] {
      const was = known.get(row);
      const { key, value } = row;
      const up = row.up?.value;
      // An edit in one text changes the block of a row, and the row stays.
      if (was?.version === version && was.value === value && was.up === up) {
        return was.runs;
      }
      const now = runsOf(lights(value, key, up));
      const runs = was && isSame(was.runs, now) ? was.runs : now;
      known.set(row, { version, value, up, runs });
      return runs;
    },
    /** The same as for lanes. Without blocks, only what shows of them can be something else. */
    drop(blocks: Iterable<NodeKey> | null = NONE) {
      lanes.drop(blocks);
      version += 1;
    },
    /**
     * Takes a new state, as lanes do. Returns whether all blocks can have other parts. Other sources start from nothing, so
     * nothing that the ones before said stays.
     */
    survey(
      state: EditorState,
      visible: readonly Span[],
      add: (key: NodeKey, part: DOMPart) => void
    ) {
      const next = [...editor.plugins.getFacet(decorationFacet)];
      for (let at: ViewScope | undefined = scope; at; at = at.parent) {
        const entry = scoped.get(at);
        if (entry) next.push(entry.source);
      }
      const { sources } = lanes;
      const isOther =
        next.length !== sources.length ||
        next.some((source, i) => source !== sources[i]);
      if (isOther) {
        lanes = lanesOf(view, next);
        stop();
        stops = [
          ...next.map(({ folds, nodes, observe, selections }) =>
            observe?.({
              editor,
              scope,
              id: idOf(scope),
              // These read the whole state, at each draw.
              refresh: (blocks) =>
                view.refresh(blocks, !!(folds || nodes || selections)),
            })
          ),
          ...lanes.layers.map(([, one]) =>
            one.subscribe((blocks) => view.refresh(blocks))
          ),
        ];
      }
      const isRecolored = lanes.survey(state, visible, add);
      if (isOther || isRecolored) version += 1;
      return isOther || (view.isDrawn() && isRecolored);
    },
  };
}
/** Reads the sources of a view that is on no page, while `read` runs. */
function readOnce(
  view: LaneView,
  plugins: CompiledPlugins,
  read: (lanes: ReturnType<typeof lanesOf>) => void
) {
  const sources = plugins.getFacet(decorationFacet);
  const { editor, scope } = view;
  const stops: Array<(() => void) | void> = [];
  const lanes = lanesOf(view, sources);
  try {
    for (const { observe } of sources) {
      stops.push(observe?.({ editor, scope, id: idOf(scope), refresh() {} }));
    }
    read(lanes);
  } finally {
    for (const stop of stops) stop?.();
  }
}
/** All that reads decorations, and how they look. */
export const engine = { drive, looks, onPaper, Overs, readOnce };
export type LaneEngine = typeof engine;
export type Driver = ReturnType<typeof drive>;
export type StaticLanes = ReturnType<typeof lanesOf>;
