// What a screen reader cannot count itself when rows are missing from the page.
import { draw } from '../core/draw';
import { provide } from '../core/facet';
import {
  decorationFacet,
  domElementSpecFacet,
  injectFacet,
} from '../core/facets';
import { plainText, point, span } from '../core/read';
import { selectionRoot } from '../core/tree-selection';
import type { Doc, ElementNode, NodeJSON, NodeKey, Point } from '../core/types';
import { select } from '../core/verbs';
import type { Decoration } from '../kernel/view';
import type { Mounted } from './focus';
import { slugOf } from './links';

const ITEM = { feed: 'article', list: 'listitem' } as const;
type Attrs = Readonly<Record<string, string>>;

/** How many top blocks a document has. */
export function countOf(doc: Doc, root?: string) {
  let low = 0;
  let high = doc.size(root);
  while (low < high) {
    const mid = (low + high) >> 1;
    if (doc.point([mid], 0, root)) low = mid + 1;
    else high = mid;
  }
  return low;
}
/**
 * Says of each block which one of how many it is, for a view with this `role`. Only a feed and a list have numbered
 * items. In a text box, which is what a view is without a role, the numbers would be wrong. A heading is drawn inside of
 * its item, because it cannot be both.
 */
export const itemPositions = (role: keyof typeof ITEM) => [
  provide(injectFacet, (_, spec) => {
    const { tag, children = [0] } = spec;
    return /^h[1-6]$/.test(tag)
      ? { ...spec, tag: 'div', children: [{ tag, children }] }
      : spec;
  }),
  provide(decorationFacet, {
    pluginKey: 'itemPositions',
    *decorate({ state: { doc }, visible }): Iterable<Decoration> {
      const [first] = visible;
      const root = first && selectionRoot(first);
      const size = String(countOf(doc, root));
      for (const range of visible) {
        for (const [node, at] of doc.nodes(range)) {
          const { path } = doc.path(at) ?? {};
          if (!path || doc.resolve(at).length) continue;
          yield {
            kind: 'node',
            node,
            attrs: {
              role: ITEM[role],
              'aria-posinset': String((path[0] ?? 0) + 1),
              'aria-setsize': size,
            },
          };
        }
      }
    },
  }),
];

type Spans = (cell: ElementNode) => readonly [rows: number, cols: number];
/** The attributes of a grid, and those of its rows and cells in the order of the document. */
function gridOf(table: ElementNode, spans: Spans) {
  const taken: boolean[][] = [];
  const items: Array<readonly [node: NodeJSON, attrs: Attrs]> = [];
  let width = 0;
  for (const [r, row] of table.children.entries()) {
    items.push([row, { role: 'row', 'aria-rowindex': String(r + 1) }]);
    let c = 0;
    for (const cell of (row.children ?? []) as readonly ElementNode[]) {
      while (taken[r]?.[c]) c += 1;
      const [down, across] = spans(cell);
      for (let y = r; y < r + down; y += 1) {
        const line = taken[y] ?? [];
        taken[y] = line;
        for (let x = c; x < c + across; x += 1) line[x] = true;
      }
      width = Math.max(width, c + across);
      items.push([
        cell,
        {
          role: 'gridcell',
          'aria-rowindex': String(r + 1),
          'aria-colindex': String(c + 1),
          ...(down > 1 && { 'aria-rowspan': String(down) }),
          ...(across > 1 && { 'aria-colspan': String(across) }),
        },
      ]);
    }
  }
  const attrs = {
    role: 'grid',
    'aria-rowcount': String(table.children.length),
    'aria-colcount': String(width),
  };
  return { attrs, items };
}
/** What a component that draws a table puts on the element around its rows, next to `gridPositions`. */
export const gridAttributes = (table: ElementNode, spans: Spans): Attrs =>
  gridOf(table, spans).attrs;
/**
 * Numbers the rows and cells of tables. A cell that spans is named by its first row and column. The element around the
 * rows is the grid, and not the block itself: in a feed or a list that one is an item.
 */
export const gridPositions = (type: string, spans: Spans) => [
  provide(domElementSpecFacet, {
    type,
    renderer: (table) =>
      draw({
        tag: 'table',
        children: [
          { tag: 'tbody', attrs: gridAttributes(table, spans), children: [0] },
        ],
      }),
  }),
  provide(decorationFacet, {
    pluginKey: 'gridPositions',
    *decorate({ state: { doc }, visible }): Iterable<Decoration> {
      for (const range of visible) {
        // The rows and cells to come, the nearest one last, since a cell can hold another table.
        const next: ReturnType<typeof gridOf>['items'] = [];
        for (const [node, , value] of doc.nodes(range)) {
          if (value === next.at(-1)?.[0]) {
            const [, attrs] = next.pop() ?? [];
            if (attrs) yield { kind: 'node', node, attrs };
          }
          if (value.type === type) {
            next.push(...gridOf(value, spans).items.reverse());
          }
        }
      }
    },
  }),
];

interface Entry {
  readonly key: NodeKey;
  readonly value: NodeJSON;
  readonly el: HTMLElement;
}
/**
 * Lists the headings of the document next to the editor for screen readers, also those that are not on the page. Links
 * lead to them, and a heading that is missing from the page counts as one here. Nobody sees the list, so Tab skips it.
 */
export function headingOutline(
  { editor, host, root, view }: Mounted,
  { label = 'Document outline', type = 'heading', wait = 200 } = {}
) {
  const page = host.ownerDocument;
  const nav = page.createElement('nav');
  nav.setAttribute('aria-label', label);
  nav.style.cssText =
    'position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)';
  const list = nav.appendChild(page.createElement('ul'));
  host.before(nav);
  let doc: Doc | undefined;
  let entries: readonly Entry[] = [];
  const go = (key: NodeKey) => {
    const at = editor.state.doc.node(key)?.at;
    if (!at) return;
    const start: Point = point(at.pos + 1, at.root);
    editor.update((tx) => select(tx, start), { save: false });
    view.focus();
    void view.reveal(start);
  };
  const entryOf = (key: NodeKey, value: NodeJSON): Entry => {
    const el = page.createElement('li');
    const title = el.appendChild(page.createElement('div'));
    const link = title.appendChild(page.createElement('a'));
    link.textContent = plainText(editor.state, value);
    link.href = `#${slugOf(link.textContent)}`;
    link.tabIndex = -1;
    title.ariaLevel = `${Number(value.level ?? 1)}`;
    link.addEventListener('click', (event) => {
      // native-override: the block of the link can be off the page, so the view scrolls to it.
      event.preventDefault();
      go(key);
    });
    return { key, value, el };
  };
  const update = () => {
    const next = editor.state.doc;
    if (next !== doc) {
      const kept = entries.filter(
        ({ key, value }) => next.node(key)?.value === value
      );
      const known = new Set(kept.map(({ key }) => key));
      const fresh: Entry[] = [];
      const runs = doc
        ? next.splices(doc, root)
        : [[0, 0, 0, countOf(next, root)] as const];
      for (const { 2: start, 3: end } of runs) {
        const from = next.point([start], 0, root);
        if (!from || start === end) continue;
        const to = next.point([end], 0, root)?.pos ?? next.size(root);
        const added = next.nodes(span(from.pos, to, root));
        for (const { 0: key, 2: value } of added) {
          if (value.type === type && !known.has(key)) {
            fresh.push(entryOf(key, value));
          }
        }
      }
      const placeOf = ({ key }: Entry) => next.node(key)?.at.pos ?? 0;
      const all = [...kept, ...fresh].sort((a, b) => placeOf(a) - placeOf(b));
      if (
        all.length < entries.length ||
        all.some((entry, i) => entry !== entries[i])
      ) {
        list.replaceChildren(...all.map(({ el }) => el));
      }
      entries = all;
      doc = next;
    }
    // One that is on the page is a heading there.
    for (const { el, key } of entries) {
      const title = el.firstElementChild as HTMLElement;
      const role = view.elementOf(key) ? null : 'heading';
      if (title.role !== role) title.role = role;
    }
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  update();
  const stop = view.subscribe(() => {
    clearTimeout(timer);
    timer = setTimeout(update, wait);
  });
  return () => {
    clearTimeout(timer);
    stop();
    nav.remove();
  };
}

/**
 * Tells a screen reader where a jump went. `say` writes the message from the blocks that are now in the viewport, and
 * null says nothing. Scrolling on from what was there is no jump.
 */
export function announceViewportJump(
  { host, view }: Mounted,
  say: (range: readonly [start: number, end: number]) => string | null,
  wait = 150
) {
  const page = host.ownerDocument;
  const live = page.createElement('div');
  live.setAttribute('aria-live', 'polite');
  live.style.cssText =
    'position:fixed;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)';
  host.after(live);
  let told = view.visibleRange;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Nobody hears a message from an editor that has no focus, or from a hidden page. */
  const isHeard = () => {
    const { activeElement } = host.getRootNode() as Document | ShadowRoot;
    return page.visibilityState === 'visible' && host.contains(activeElement);
  };
  const stop = view.subscribe(() => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const now = view.visibleRange;
      const was = told;
      told = now;
      if (!now || !was || (now[0] <= was[1] + 1 && now[1] >= was[0] - 1)) {
        return;
      }
      const text = isHeard() ? say(now) : null;
      if (text) live.textContent = text;
    }, wait);
  });
  return () => {
    clearTimeout(timer);
    stop();
    live.remove();
  };
}
