import {
  definePlugin,
  ends,
  type FindOptions,
  FindPlugin,
  type FindPluginState,
  findSearch,
  findSelect,
  getPluginStore,
  getPluginViewStore,
  hasPlugin,
  isCollapsed,
  pluginStoreFacet,
  point,
  provide,
  rangeOf,
  selectionOf,
  textOf,
  type ViewScope,
} from 'platejs';
import { getActiveElement, type Mounted, mountsOf } from 'platejs/dom';
import type { Editor } from 'platejs/react';

import {
  elementOf,
  flatParentOf,
  holds,
  surroundingsOf,
} from '@/registry/components/editor/overlay-host';
import { isEditorPreviewMode } from '@/registry/lib/editor-facets';

/**
 * What `openFind` puts in the bar: a query to search, whether to show Replace,
 * a replacement and Preserve Case. `focus: false` opens without moving focus
 * or scrolling, such as a bar shown on mount.
 */
export type FindOpenOptions = {
  focus?: boolean;
  preserveCase?: boolean;
  query?: string;
  replace?: boolean;
  replacement?: string;
};
type OpenOptions = FindOpenOptions & { seedSelection?: boolean };

/** The bar of one `EditorRoot`. Each of its views can show it, and one of them does. */
export type BarState = {
  /** Typed, and not searched yet. */
  draft: string | null;
  /** The field that takes the focus. A new object asks for it again. */
  field: { isReplace: boolean; scrolls?: boolean } | null;
  focused: HTMLElement | null;
  /** What the bar covers at the top of its view. */
  height: number;
  hosts: readonly HTMLElement[];
  /** The view that shows the bar. */
  open: HTMLElement | null;
  /** Toolbar buttons, which replace the one in the corner of a view. */
  openers: number;
  origin: Mounted | null;
  /** What opened the bar before its view mounted. */
  pending: OpenOptions | null;
  preserveCase: boolean;
  replace: boolean;
  replacement: string;
};
/** The roots of a document that can show a bar, with the last one in use at the end. */
type DocumentState = { scopes: readonly ViewScope[] };

const CLOSED = {
  draft: null,
  field: null,
  open: null,
  origin: null,
  pending: null,
  replace: false,
} satisfies Partial<BarState>;

const BaseFindBarPlugin = definePlugin({
  key: 'findBar',
  build: () => [
    provide(pluginStoreFacet, {
      key: 'findBar',
      initialState: (): DocumentState => ({ scopes: [] }),
      initialViewState: (): BarState => ({
        ...CLOSED,
        focused: null,
        height: 56,
        hosts: [],
        openers: 0,
        preserveCase: false,
        replacement: '',
      }),
    }),
  ],
});
export const FindBarPlugin = BaseFindBarPlugin as typeof BaseFindBarPlugin & {
  readonly __store?: DocumentState;
  readonly __viewStore?: BarState;
};
export const TypedFindPlugin = FindPlugin as typeof FindPlugin & {
  readonly __store?: FindPluginState;
};

export const findOf = (editor: Editor) =>
  getPluginStore(editor, TypedFindPlugin);
export const barOf = (scope: ViewScope) =>
  getPluginViewStore(scope, FindBarPlugin);
export const isLocked = (editor: Editor) =>
  editor.readOnly || isEditorPreviewMode(editor);
export const search = (
  editor: Editor,
  query: string,
  changed?: FindOptions
) => {
  const { caseSensitive, regexp, wholeWord } = findOf(editor).get();
  const options = { caseSensitive, regexp, wholeWord, ...changed };
  findSearch(editor, query, options);
};

/** The view of a root in the first of some views that has it, which can be one inside of its blocks. */
const viewOf = (
  editor: Editor,
  hosts: ReadonlyArray<HTMLElement | null>,
  root: string | undefined
): Mounted | null => {
  const views = [...mountsOf(editor)].filter((each) => each.root === root);
  for (const host of hosts) {
    const found = views.find((each) => holds(host, each.host));
    if (found) return found;
  }
  return null;
};
/** The view in `host` that a target belongs to. A field or another editor in a block keeps its own keys. */
export const viewAt = (
  editor: Editor,
  host: HTMLElement | null,
  target: unknown
) => {
  let each = elementOf(target);
  while (
    each &&
    !each.matches(
      'input, option, select, textarea, [data-editor="true"], [contenteditable]:not([contenteditable="false"])'
    )
  ) {
    each = flatParentOf(each);
  }
  for (let outer = each; outer; outer = flatParentOf(outer)) {
    if (outer !== host) continue;
    return [...mountsOf(editor)].find((view) => view.host === each) ?? null;
  }
  return null;
};

export const caretIn = ({ editor, root }: Mounted) => {
  const range = rangeOf(selectionOf(editor));
  return range && isCollapsed(range) && ends(range).root === root
    ? range.anchor
    : null;
};

/** Scrolls to the active match, in the first of the views that has it, and keeps it clear of the bar. */
export const showMatch = (scope: ViewScope, host: HTMLElement | null) => {
  const { editor } = scope;
  const { height, hosts, open } = barOf(scope).get();
  const match = findOf(editor).get('activeMatch');
  if (!match) return;
  const { from, root, to } = ends(match.range);
  const mounted = viewOf(editor, [open, host, ...hosts], root);
  if (!mounted) return;
  void mounted.view.reveal(point(from, root));

  const scroller = surroundingsOf(mounted.host).clippers.find(
    ({ element, y }) => y && element.scrollHeight > element.clientHeight
  )?.element;
  if (!scroller) return;
  const rects = mounted.view.rectsBatch([match.range])[0] ?? [];
  let top: number;
  let bottom: number;
  if (rects.length > 0) {
    top = Math.min(...rects.map((r) => r.top));
    bottom = Math.max(...rects.map((r) => r.bottom));
  } else {
    const startDom = mounted.view.toDOM(point(from, root));
    const endDom = mounted.view.toDOM(point(to, root, -1));
    if (!startDom || !endDom) return;
    const text = mounted.host.ownerDocument.createRange();
    text.setStart(...startDom);
    text.setEnd(...endDom);
    const box = text.getBoundingClientRect();
    if (!box.width && !box.height) return;
    ({ bottom, top } = box);
  }
  const area = scroller.getBoundingClientRect();
  const start = area.top + (open ? height + 12 : 0);
  if (top >= start && bottom <= area.bottom) return;
  const targetTop = Math.max(0, scroller.scrollTop + top - start);
  scroller.scroll({ behavior: 'auto', top: targetTop });
};

/** Makes a view the one that a call without a view means. */
export const touch = (scope: ViewScope, host: HTMLElement) => {
  barOf(scope).set({ focused: host });
  getPluginStore(scope.editor, FindBarPlugin).set(({ scopes }) =>
    scopes.at(-1) === scope
      ? undefined
      : { scopes: [...scopes.filter((each) => each !== scope), scope] }
  );
};

/** Lets a view show the bar, until the returned function runs. Its host is null until it mounts. */
export function attach(scope: ViewScope, host: HTMLElement | null) {
  const bar = barOf(scope);
  const documentBars = getPluginStore(scope.editor, FindBarPlugin);
  const others = ({ scopes }: DocumentState) =>
    scopes.filter((each) => each !== scope);
  documentBars.set((state) => ({ scopes: [...others(state), scope] }));
  if (host) {
    const { hosts, pending } = bar.get();
    bar.set({ hosts: [...hosts, host], pending: null });
    if (pending) openBar(scope, host, pending);
  }

  return () => {
    if (host) {
      bar.set(({ focused, hosts, open }) => ({
        ...(open === host && CLOSED),
        focused: focused === host ? null : focused,
        hosts: hosts.filter((each) => each !== host),
      }));
    }
    if (bar.get('hosts').length > 0) return;
    documentBars.set((state) => ({ scopes: others(state) }));
  };
}

export function openBar(
  scope: ViewScope,
  host: HTMLElement | null,
  options: OpenOptions = {},
  from?: Mounted
) {
  const { editor } = scope;
  const { focus = true, query, replace, seedSelection } = options;
  const bar = barOf(scope);
  if (!host) {
    bar.set({ pending: options });
    return;
  }
  const { preserveCase, replacement } = bar.get();
  const last = bar.get('open') === host ? bar.get() : CLOSED;
  const range = seedSelection ? rangeOf(selectionOf(editor)) : null;
  const picked =
    range && !isCollapsed(range) ? textOf(editor, range) : undefined;
  const seed = query ?? picked;
  if (seed !== undefined) search(editor, seed);
  const canReplace = !!replace && !isLocked(editor);
  const draft = seed === undefined ? last.draft : null;
  const isReplace = canReplace && (draft ?? findOf(editor).get('query')) !== '';

  touch(scope, host);
  bar.set({
    draft,
    field: focus ? { isReplace, scrolls: true } : null,
    open: host,
    origin: from ?? viewAt(editor, host, getActiveElement(host.ownerDocument)),
    preserveCase: options.preserveCase ?? preserveCase,
    replace: canReplace || last.replace,
    replacement: options.replacement ?? replacement,
  });
}

/** Closes the bar with its active match selected, or with the caret where it was. */
export function closeBar(scope: ViewScope) {
  const { editor } = scope;
  const { draft, hosts, open, origin, pending } = barOf(scope).get();
  if (!open) {
    barOf(scope).set({ pending: null });
    return !!pending;
  }
  if (draft !== null) search(editor, draft);
  const match = findOf(editor).get('activeMatch');
  barOf(scope).set(CLOSED);

  const target =
    match && viewOf(editor, [open, ...hosts], ends(match.range).root);
  const back =
    target ?? (origin?.host.isConnected ? origin : viewAt(editor, open, open));
  back?.view.focus();
  // The focus can bring back the last selection of that view, so this comes after it.
  const isReadOnly = target?.host.getAttribute('aria-readonly') === 'true';
  if (target && !isReadOnly && !isLocked(editor)) findSelect(editor);
  search(editor, '');
  return true;
}

const scopeOf = (target: Editor | ViewScope): ViewScope | null => {
  const editor = 'editor' in target ? target.editor : target;
  if (!hasPlugin(editor, FindBarPlugin)) return null;
  const scopes = getPluginStore(editor, FindBarPlugin).get('scopes');
  const scope = 'editor' in target ? target : scopes.at(-1);
  return scope && scopes.includes(scope) ? scope : null;
};

/**
 * Opens Find, or Find & Replace when the view is writable, in `editor`'s
 * mounted presentation. Without a query it seeds from the selected text.
 * Returns `false` when FindKit is not installed or nothing is mounted.
 */
export function openFind(
  target: Editor | ViewScope,
  options?: OpenOptions
): boolean {
  const scope = scopeOf(target);
  if (!scope) return false;
  const { focused, hosts, open } = barOf(scope).get();
  const host = open ?? focused ?? hosts[0] ?? null;
  openBar(scope, host, { seedSelection: true, ...options });
  return true;
}

/** Closes the open Find bar like Escape does. Returns `false` when none is open. */
export function closeFind(target: Editor | ViewScope): boolean {
  const scope = scopeOf(target);
  return !!scope && closeBar(scope);
}
