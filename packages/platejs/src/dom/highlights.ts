// How highlights look, and which ranges have them. All views on a page share `CSS.highlights`, whichever copy of this code
// they come from, so that is the only place that knows of all of them.
import type { HighlightChannel } from '../core/facets';
import { CHANNELS } from '../core/lanes';

export type Realm = Window & typeof globalThis;
/** The color behind the text and that of a line under it, for each channel in their order. */
const LOOKS =
  '7d9bff52 1ea05a2e/1ea05a ffd4003d/e6b400 ffbe0070/d29600 ffbe008c d2500066 ffdc0080 ff9632 /3c82f0 /e69600 /dc2828 7d9bff73'.split(
    ' '
  );
/** The name of a channel in `CSS.highlights`. */
export const nameOf = (channel: HighlightChannel) => `editor-${channel}`;
const styled =
  /*#__PURE__*/
  new WeakSet<Node>();
/** Puts the looks where a view is. A shadow root does not take the styles of the page around it. */
export function dress(host: HTMLElement, win: Realm) {
  const tree = host.getRootNode() as Document | ShadowRoot;
  // React can make a view before its element is in the page.
  if (!host.isConnected || styled.has(tree)) return;
  styled.add(tree);
  const sheet = new win.CSSStyleSheet();
  const names = CHANNELS.map((channel) => `::highlight(${nameOf(channel)})`);
  // The layer lets any rule of the app outside of one replace a look. On paper an element stands for a highlight.
  sheet.replaceSync(
    `@layer platejs{${CHANNELS.map((channel, i) => {
      const [fill, line] = (LOOKS[i] ?? '').split('/');
      return `${names[i]},[data-highlight=${channel}]{print-color-adjust:exact;${fill && `background-color:#${fill};`}${
        line
          ? `text-decoration:underline ${fill ? 'solid' : 'wavy'} #${line} 2px`
          : ''
      }}`;
    }).join(
      ''
    )}@media (forced-colors:active){${names}{background-color:Mark;color:MarkText}}}`
  );
  tree.adoptedStyleSheets.push(sheet);
}

/** The ranges of one view, by name. */
export type Shown = ReadonlyMap<HighlightChannel, ReadonlySet<AbstractRange>>;
/** From this many ranges on, taking them out one by one can take a browser seconds. */
const BULK = 32;
/**
 * Shows the ranges of a view in place of those that it had, and returns the ones that it has then. All new ones are there
 * before an old one goes. When the browser refuses one, everything stays as it was.
 */
export function swap(win: Realm, was: Shown, now: Shown): Shown {
  const registry = win.CSS?.highlights;
  const register = (channel: HighlightChannel, highlight: Highlight) => {
    registry.set(nameOf(channel), highlight);
    // The last one registered paints on top. Priorities would say this too, but WebKit 26.5 crashes when they come in some
    // orders, so those above this one move behind it.
    const above = CHANNELS.slice(CHANNELS.indexOf(channel) + 1);
    for (const name of above.map(nameOf)) {
      const next = registry.get(name);
      registry.delete(name);
      if (next) registry.set(name, next);
    }
  };
  /** Takes the ranges of one that are not in the other. */
  const remove = (from: Shown, but: Shown) => {
    for (const [channel, ranges] of from) {
      const name = nameOf(channel);
      const highlight = registry.get(name);
      if (!highlight) continue;
      const stay = but.get(channel);
      const gone = new Set([...ranges].filter((range) => !stay?.has(range)));
      if (gone.size >= BULK) {
        try {
          // What stays, of other views too, leaves the page only once another one has all of it.
          const next = new win.Highlight();
          for (const range of highlight) if (!gone.has(range)) next.add(range);
          if (next.size) register(channel, next);
          else registry.delete(name);
          continue;
        } catch (error) {
          win.reportError(error);
        }
      }
      for (const range of gone) highlight.delete(range);
      // WebKit works out a style for each piece of text and each highlight, also for one without ranges.
      if (!highlight.size) registry.delete(name);
    }
  };
  try {
    for (const [channel, ranges] of now) {
      for (const range of ranges) {
        if (was.get(channel)?.has(range)) continue;
        const name = nameOf(channel);
        if (!registry.has(name)) register(channel, new win.Highlight());
        registry.get(name)?.add(range);
      }
    }
  } catch (error) {
    remove(now, was);
    win.reportError(error);
    return was;
  }
  remove(was, now);
  return now;
}
