// How highlights look, and which ranges have them. All views on a page share `CSS.highlights`, whichever copy of this code
// they come from, so that is the only place that knows of all of them.
import { CHANNELS, type HighlightChannel, highlightName } from '../core/facets';

export type Realm = Window & typeof globalThis;
const styled =
  /*#__PURE__*/
  new WeakSet<Node>();
/** Puts the looks where a view is. A shadow root does not take the styles of the page around it. */
export function dress(host: HTMLElement, win: Realm, looks: () => string) {
  const tree = host.getRootNode() as Document | ShadowRoot;
  // React can make a view before its element is in the page.
  if (!host.isConnected || styled.has(tree)) return;
  styled.add(tree);
  const sheet = new win.CSSStyleSheet();
  sheet.replaceSync(looks());
  tree.adoptedStyleSheets.push(sheet);
}

/** The ranges of one view, by channel. */
export type Shown = ReadonlyMap<HighlightChannel, ReadonlySet<AbstractRange>>;
/**
 * Shows the ranges of a view in place of those that it had, and returns the ones that it has then. When the browser
 * refuses one, everything stays as it was.
 */
export function swap(win: Realm, was: Shown, now: Shown): Shown {
  const registry = win.CSS?.highlights;
  const made = new Map<HighlightChannel, Highlight>();
  const empty: ReadonlySet<AbstractRange> = new Set();
  try {
    for (const channel of CHANNELS) {
      const before = was.get(channel) ?? empty;
      const after = now.get(channel) ?? empty;
      const isKept =
        before.size <= after.size &&
        [...before].every((range) => after.has(range));
      if (isKept && before.size === after.size) continue;
      // Taking ranges out one by one can take a browser seconds, so a new one gets those of other views, and then these.
      const old = registry.get(highlightName(channel));
      const next = new win.Highlight();
      for (const range of old ?? empty) {
        if (!before.has(range)) next.add(range);
      }
      for (const range of after) next.add(range);
      made.set(channel, old && isKept ? old : next);
    }
  } catch (error) {
    win.reportError(error);
    return was;
  }
  let isNew = false;
  if (made.size) {
    for (const channel of CHANNELS) {
      const name = highlightName(channel);
      const old = registry.get(name);
      const own = made.get(channel);
      const next = own ?? old;
      if (own && own === old) {
        for (const range of now.get(channel) ?? empty) old.add(range);
      }
      // The last one registered paints on top. Priorities would say this too, but WebKit 26.5 crashes when they come in some
      // orders, so those above a new one move behind it.
      const isShown = !!next?.size;
      isNew ||= !!next?.size && !registry.has(name);
      // WebKit works out a style for each piece of text and each highlight, also for one without ranges.
      if (isNew || !isShown) registry.delete(name);
      if (isShown && registry.get(name) !== next) registry.set(name, next);
    }
  }
  return now;
}
