// What a mounted view shows besides its content: the parts of a block that need elements, colors over its text, and what
// lies over all of it.
import type { DecorationSource, DOMPart, OverItem } from '../core/facets';
import { idOf, sourcesOf } from '../core/facets';
import {
  lanesOf,
  type LaneView,
  type Light,
  runsOf,
  tagOf,
} from '../core/lanes';
import type { EditorState, NodeJSON, NodeKey, Span } from '../core/types';
import type { MountedView } from '../kernel/view';
import { listen, stopAll } from '../kernel/view/parts';
import type { Mounted } from './focus';
import type { Realm } from './highlights';
import { layerIn, overOf } from './over';
import { painterOf } from './paint';

const TAGS = ['mark', 'ins', 'del'];

export function decorationsOf(
  own: LaneView &
    Readonly<{
      host: HTMLElement;
      hint(): string | undefined;
      /** Gets the blocks whose element has the key of another one. */
      renamed: Set<NodeKey>;
    }>
) {
  const { editor, host, scope } = own;
  const win = host.ownerDocument.defaultView as Realm;
  /** A browser without highlights gets elements for them, as paper does. */
  const isBare = !win.CSS?.highlights;
  const layer = layerIn(host);
  const overs = new Set<() => Iterable<OverItem>>();
  const moved = new Set<NodeKey>();
  let view: MountedView | undefined;
  let sources: readonly DecorationSource[] = [];
  let lanes = lanesOf(own, []);
  let stops: ReadonlyArray<(() => void) | void> = [];
  let version = 0;
  let isFocused = false;
  let isPaper = false;
  /** The highlights of a block that show now. */
  const lights = (node: NodeJSON, key: NodeKey, up?: NodeJSON) =>
    lanes
      .lights(node, key, up)
      .filter(
        ({ visibility = 'always' }: Light) =>
          visibility === 'always' || (visibility === 'focused') === isFocused
      );
  const painter = painterOf(host, layer, {
    moved,
    isPainting: () => !isPaper && !isBare && lanes.isPainting,
    lights,
    version: () => version,
  });
  const refresh = (blocks: Iterable<NodeKey> | null) => {
    // Both read them, and an iterator gives them only once.
    const keys = blocks && [...blocks];
    lanes.drop(keys);
    version += 1;
    view?.refresh(keys);
  };
  const over = overOf(
    () => view,
    layer,
    () =>
      isPaper
        ? []
        : [
            ...sources.flatMap(({ overlays }) => [
              ...(overlays?.(lanes.state, scope) ?? []),
            ]),
            ...[...overs].flatMap((read) => [...read()]),
          ]
  );
  const hear = ({ type }: Event) => {
    const isTurn = type.includes('print');
    if (isTurn) isPaper = type === 'beforeprint';
    else isFocused = type === 'focus';
    version += 1;
    view?.refresh(isTurn || isBare ? null : []);
    if (isTurn) painter.update();
  };
  let heard: ReadonlyArray<() => void> = [];
  return {
    painter,
    lights,
    refresh,
    get state() {
      return lanes.state;
    },
    /** The parts of a block that need elements. On paper, some highlights do. */
    parts: (
      node: NodeJSON,
      key: NodeKey,
      up?: NodeJSON
    ): readonly DOMPart[] => {
      const parts = lanes.parts(node, key, up);
      moved.delete(key);
      for (const part of parts) {
        if (part.kind === 'mark') {
          const style = part.spec.attrs?.style ?? '';
          if (/position|translate|transform/.test(style)) moved.add(key);
        } else if (
          part.kind === 'node' &&
          part.attrs?.['data-editor-node-key']
        ) {
          own.renamed.add(key);
        }
      }
      if (!isPaper && !isBare) return parts;
      const all = lights(node, key, up);
      const marks = TAGS.flatMap((tag) =>
        runsOf(
          all.filter((light) => (tagOf(light) || (!isPaper && 'mark')) === tag)
        ).map(([channel, from, to]): DOMPart => {
          const attrs = { 'data-highlight': channel };
          return { kind: 'mark', from, to, spec: { tag, attrs } };
        })
      );
      // Outside all others, so that a click that turns one on or off leaves the element under the pointer in place.
      return marks.length ? [...marks, ...parts] : parts;
    },
    /** Takes a new state. Other sources start from nothing, so nothing that the ones before said stays. */
    stale: (state: EditorState, visible: readonly Span[]) => {
      const next = sourcesOf(editor, scope);
      const isOther =
        next.length !== sources.length ||
        next.some((source, i) => source !== sources[i]);
      if (isOther) {
        sources = next;
        lanes = lanesOf(own, next);
        stopAll(stops);
        stops = [
          ...next.map(({ folds, nodes, observe, selections }) =>
            observe?.({
              editor,
              scope,
              id: idOf(scope),
              refresh(blocks) {
                refresh(blocks);
                // These read the whole state, at each draw.
                if (folds || nodes || selections) view?.decorate();
              },
            })
          ),
          ...lanes.layers.map(([, one]) => one.subscribe(refresh)),
        ];
      }
      const { isRecolored, others } = lanes.survey(state, visible, own.hint());
      if (isOther || isRecolored) version += 1;
      return isOther || (isBare && isRecolored) ? null : others;
    },
    start(mounted: MountedView) {
      view = mounted;
      heard = [
        listen(host, 'focus', hear),
        listen(host, 'blur', hear),
        listen(win, 'beforeprint', hear),
        listen(win, 'afterprint', hear),
      ];
      over();
      view.subscribe(over);
    },
    drawOver: (items: () => Iterable<OverItem>) => {
      overs.add(items);
      over();
      return () => {
        overs.delete(items);
        over();
      };
    },
    destroy() {
      view = undefined;
      stopAll([...heard, ...stops]);
      layer.remove();
    },
  };
}
/** The one of each view, for what asks about its highlights. */
export const drivers =
  /*#__PURE__*/
  new WeakMap<Mounted, ReturnType<typeof decorationsOf>>();
