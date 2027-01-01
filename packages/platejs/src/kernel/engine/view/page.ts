// What the views on one page share, so a page with many of them listens once.
import { recall } from '../../model/recall';
import type { View } from './index';
import { listen, stopAll, trail } from './viewport';

export const mounted = new WeakMap<EventTarget, View>();
const pages = new WeakMap<Document, ReturnType<typeof open>>();

/** The one listener for the views in a document. Another document can be a frame in the same window. */
function open({ doc, win }: View) {
  const views = new Set<View>();
  const each = (run: (view: View, event: Event) => void) => (event: Event) => {
    for (const view of [...views]) run(view, event);
  };
  const stops = [
    listen(doc, 'selectionchange', () => {
      const own = mounted.get(doc.activeElement as Element);
      const isOnly = views.size === 1;
      if (own) own.flush();
      else for (const view of [...views]) view.follow(isOnly);
    }),
    listen<KeyboardEvent>(doc, 'keydown', (event) => {
      const { defaultPrevented, target } = event;
      // Only a key that no element has. A view that only reads never has the focus.
      if (defaultPrevented || (target !== doc && target !== doc.body)) return;
      const anchor = doc.getSelection?.()?.anchorNode;
      const readers = [...views].filter(
        (view) =>
          view.readOnly &&
          (anchor ? view.has(anchor) : view.range && view.host.isConnected)
      );
      // Without a selection on the page, a key is for the only view that has one.
      if (anchor || readers.length < 2) readers[0]?.input.key(event);
    }),
    // The button can come up outside of a host.
    listen(
      win,
      'pointerup',
      each((view) => {
        view.pressed = undefined;
      })
    ),
    // An element does not send its scrolling up, but the page passes it on the way down.
    listen(win, 'scroll', each(scroll), true),
    listen(
      win.visualViewport,
      'resize',
      each((view) => view.resized())
    ),
  ];
  return { stops, views };
}
const scroll = (view: View, { target }: Event) => view.scrolled(target as Node);

/** Makes a view hear its page. The result ends that. */
export function join(view: View) {
  const { doc, host } = view;
  const { stops, views } = recall(pages, doc, () => open(view));
  const hear = (event: Event) => scroll(view, event);
  // What scrolls in a shadow root does not say so outside of it.
  const roots = trail(host).map((el) => {
    const root = el.getRootNode() as ShadowRoot;
    return listen(root.host && root, 'scroll', hear, true);
  });
  views.add(view);
  return () => {
    stopAll(roots);
    views.delete(view);
    // Only the first view and the last one change what a page listens to.
    if (!views.size) {
      stopAll(stops);
      pages.delete(doc);
    }
  };
}
