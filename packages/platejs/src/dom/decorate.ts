// What a mounted view shows besides its content: the parts of a block that need elements, colors over its text, and what
// lies over all of it. What reads decorations comes along with them, so a view without any does not load that.
import { facet } from '../core/facet';
import {
  type DOMPart,
  engineOf,
  type OverItem,
  partsFacet,
  selectedFacet,
} from '../core/facets';
import type { DrivenView, Driver, LaneView } from '../core/lanes';
import { span } from '../core/read';
import { recall } from '../core/recall';
import type { EditorState, NodeJSON, NodeKey, Span } from '../core/types';
import type { MountedView } from '../kernel/view';
import { listen, stopAll } from '../kernel/view/parts';
import type { Mounted } from './focus';
import type { Realm } from './highlights';
import { layerIn, overOf } from './over';
import { painterOf } from './paint';

const NONE: readonly never[] = [];

export function decorationsOf(
  given: LaneView &
    Readonly<{
      host: HTMLElement;
      hint(): string | undefined;
      /** Whether elements stand for the highlights, so that a screen reader tells them. */
      reviewAccessibilityMode?: boolean | undefined;
    }>
) {
  const { editor, host, root, scope } = given;
  const win = host.ownerDocument.defaultView as Realm;
  const layer = layerIn(host);
  const overs = new Set<() => Iterable<OverItem>>();
  const moved = new Set<NodeKey>();
  let view: MountedView | undefined;
  let engine: ReturnType<typeof engineOf>;
  let driver: Driver | undefined;
  /** The parts that blocks get from the whole state. */
  let wide: ReadonlyMap<NodeKey, readonly DOMPart[]> = new Map();
  /** The text that a layout shows as selected. */
  let chosen: Span | null = null;
  const refresh = (blocks: Iterable<NodeKey> | null, isWide = false) => {
    // Both read them, and an iterator gives them only once.
    const keys = blocks && [...blocks];
    driver?.drop(keys);
    view?.refresh(keys);
    if (isWide) view?.decorate();
  };
  /** Nothing on paper has a color of the browser, and some browsers have only a part of what it takes. */
  const canPaint = () =>
    !own.isPaper &&
    !!win.CSS?.highlights &&
    !!win.Highlight &&
    typeof win.CSSStyleSheet?.prototype.replaceSync === 'function';
  const own: typeof given &
    DrivenView & { reviewAccessibilityMode?: boolean | undefined } = {
    ...given,
    isFocused: false,
    isPaper: false,
    isDrawn: () => !canPaint() || !!own.reviewAccessibilityMode,
    refresh,
  };
  const painter = painterOf(host, layer, {
    moved,
    isPainting: () =>
      canPaint() && (!!chosen || (!own.isDrawn() && !!driver?.isPainting)),
    runs: (row) => (own.isDrawn() ? NONE : (driver?.runs(row) ?? NONE)),
    looks: () => engine?.looks,
    selected: () => chosen,
  });
  const over = overOf(
    () => view,
    layer,
    () =>
      own.isPaper
        ? NONE
        : [
            ...(driver?.overlays() ?? NONE),
            ...[...overs].flatMap((read) => [...read()]),
          ]
  );
  const hear = ({ type }: Event) => {
    const isTurn = type.includes('print');
    if (isTurn) own.isPaper = type === 'beforeprint';
    else own.isFocused = type === 'focus';
    driver?.drop();
    view?.refresh(isTurn || own.isDrawn() ? null : NONE);
    if (isTurn) painter.update();
  };
  let heard: ReadonlyArray<() => void> = NONE;
  return {
    own,
    painter,
    refresh,
    get driver() {
      return driver;
    },
    /** Follows the sources anew at the next draw. A plugin that started again can have the same source for other state. */
    reset() {
      engine = undefined;
    },
    parts: (
      node: NodeJSON,
      key: NodeKey,
      up?: NodeJSON
    ): readonly DOMPart[] => {
      const extra = wide.get(key) ?? NONE;
      const parts = driver?.parts(extra, node, key, up) ?? extra;
      moved.delete(key);
      for (const part of parts) {
        if (
          part.kind === 'mark' &&
          /position|trans(late|form)/.test(`${part.spec.attrs?.style}`)
        ) {
          moved.add(key);
        }
      }
      return parts;
    },
    stale: (state: EditorState, visible: readonly Span[]) => {
      const { doc } = state;
      const now = new Map<NodeKey, DOMPart[]>();
      const add = (key: NodeKey, part: DOMPart) => {
        recall(now, key, () => []).push(part);
      };
      const hint = given.hint();
      if (hint && doc.size(root) === 2) {
        const attrs = { 'data-placeholder': hint };
        for (const [key] of doc.nodes(span(0, 1, root))) {
          add(key, { kind: 'node', attrs });
        }
      }
      for (const read of facet(editor, partsFacet)) {
        for (const each of read(state, { editor, host, visible })) add(...each);
      }
      chosen = facet(editor, selectedFacet)?.(state, host) ?? null;
      const next = engineOf(editor, scope);
      let isOther = next !== engine;
      if (isOther) {
        driver?.stop();
        engine = next;
        driver = next?.drive(own);
      }
      isOther = !!driver?.survey(state, visible, add) || isOther;
      const others = new Set([...wide.keys(), ...now.keys()]);
      for (const [key, parts] of now) {
        const was = wide.get(key) as DOMPart[] | undefined;
        if (JSON.stringify(was) !== JSON.stringify(parts)) continue;
        // A list that says the same stays, so that the block does too.
        now.set(key, was ?? parts);
        others.delete(key);
      }
      wide = now;
      return isOther ? null : others;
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
      stopAll(heard);
      driver?.stop();
      layer.remove();
    },
  };
}
/** The one of each view, for what asks about its highlights. */
export const drivers =
  /*#__PURE__*/
  new WeakMap<Mounted, ReturnType<typeof decorationsOf>>();
