import type {
  ForeignSurfaceRegistry,
  MountedView,
  NodeView,
  VirtualRows,
} from '../kernel/view/types';
import type { Editor } from './editor';
import { defineFacet, type FacetNode, provide } from './facet';
import type { OverItem, ViewScope } from './facets';
import type { DOMSpec, EditorState, NodeJSON, NodeKey, Point } from './types';

/** Structural element surface used by headless view hooks without importing DOM runtime code. */
export interface HostElement {
  readonly ownerDocument: {
    readonly activeElement: unknown;
    readonly defaultView: {
      readonly navigator?: { readonly platform?: string };
    } | null;
    createRange(): {
      setStart(node: unknown, offset: number): void;
      setEnd(node: unknown, offset: number): void;
      getClientRects(): ArrayLike<{
        readonly top: number;
        readonly bottom: number;
        readonly left: number;
        readonly right: number;
        readonly width: number;
        readonly height: number;
      }>;
    };
  };
  readonly tagName: string;
  readonly parentNode: unknown;
  readonly childNodes: ArrayLike<unknown>;
  focus(options?: { readonly preventScroll?: boolean }): void;
  blur(): void;
  addEventListener(
    type: string,
    listener: (event: Event) => void,
    options?: { readonly capture?: boolean; readonly signal?: AbortSignal }
  ): void;
  getBoundingClientRect(): {
    readonly top: number;
    readonly bottom: number;
    readonly left: number;
    readonly right: number;
    readonly width: number;
    readonly height: number;
  };
  scrollIntoView?(options?: {
    readonly behavior?: 'auto' | 'instant' | 'smooth';
    readonly block?: 'center' | 'end' | 'nearest' | 'start';
    readonly inline?: 'center' | 'end' | 'nearest' | 'start';
  }): void;
  querySelector(selector: string): HostElement | null;
  querySelectorAll(
    selector: string
  ): Iterable<HostElement> & ArrayLike<HostElement>;
  getAttribute?(name: string): string | null;
}

/** Options controlling how `mountEditor` binds an editor to a DOM host element. */
export interface MountOptions {
  /** A named root of the document. The document itself when omitted. */
  readonly root?: string | undefined;
  /** `set` is for blocks that lie next to each other in no order, as on a board. */
  readonly rootKind?: 'blocks' | 'set' | undefined;
  readonly readOnly?: boolean | undefined;
  /** Text for an empty document. It is in `data-placeholder` of the first block, for a style to show. */
  readonly placeholder?: string | undefined;
  /**
   * Draws comments, suggestions, matches and findings as elements, for screen readers that do not tell the highlights of a
   * browser. False when omitted. `setReviewAccessibilityMode` changes it in place.
   */
  readonly reviewAccessibilityMode?: boolean | undefined;
  /** Mounts only the blocks near the viewport, when it is what `virtual` returns. An app without it never loads that. */
  readonly virtual?: VirtualRows | undefined;
  /** What the state that plugins keep for this view belongs to. The view alone when omitted. */
  readonly scope?: ViewScope | undefined;
  /** Event names whose plugin handlers are dispatched by the host framework (e.g. React `PlateView`) instead of native capture listeners on `host`. */
  readonly delegateEvents?: ReadonlySet<string> | undefined;
  /** Draws an element in place of the plugins, for a host framework. */
  readonly spec?: (node: NodeJSON, key: NodeKey) => DOMSpec | null;
  /** Types of the elements that `portal` draws in, besides widgets. It is asked about every element when omitted. */
  readonly drawn?: ReadonlySet<string> | undefined;
  readonly portal?: (
    slot: NodeView
  ) => { update(state: EditorState): void; destroy(): void } | null;
}

/** One view of an editor on the page. */
export interface MountedHost<H extends HostElement = HostElement> {
  readonly editor: Editor;
  readonly root: string | undefined;
  readonly host: H;
  readonly view: MountedView;
  readonly foreign: ForeignSurfaceRegistry;
  readonly scope: ViewScope;
  /** The innermost element of the document around something on the page, with its key. */
  closest(target: EventTarget | null): readonly [NodeKey, H] | null;
  /**
   * Draws carets, blocks and selections of others over the text. It reads them again after each draw and scroll, so
   * something else that changes them calls `view.refresh([])`. The result stops it.
   */
  drawOver(items: () => Iterable<OverItem>): () => void;
  /** Takes other options. `root`, `rootKind`, `scope`, `virtual` and `reviewAccessibilityMode` stay as they were. */
  update(options: MountOptions): void;
  destroy(): void;
}

/** Names one of the views of an editor. */
export interface ViewChoice {
  /** The root it shows. */
  readonly root?: string | undefined;
}

/** Active mounted views per editor. Populated by `dom/mount.ts` when an editor mounts in a browser. */
export const mountedRegistry =
  /*#__PURE__*/
  new WeakMap<Editor, Set<MountedHost>>();

export const mountedViewsOf = (editor: Editor): ReadonlySet<MountedHost> =>
  mountedRegistry.get(editor) ?? new Set();

const delegatedEventNames =
  /*#__PURE__*/
  new WeakMap<MountedHost, ReadonlySet<string>>();
const mountedDomHandlers =
  /*#__PURE__*/
  new WeakMap<
    MountedHost,
    Map<string, Set<DomEventHandler<Event, MountedHost>>>
  >();

/** Registers which event names a host framework drives directly after React/ancestor listeners. */
export function setMountedDelegatedEvents(
  mounted: MountedHost,
  names?: ReadonlySet<string>
): void {
  if (names?.size) delegatedEventNames.set(mounted, names);
  else delegatedEventNames.delete(mounted);
}

/** Dispatches plugin `domEvents` handlers registered on `mounted` for `name`. */
export function dispatchMountedDomEvent(
  mounted: MountedHost,
  name: string,
  event: Event
): boolean {
  const handlers = mountedDomHandlers.get(mounted)?.get(name);
  if (!handlers?.size || mounted.foreign.owns(event.composedPath())) {
    return false;
  }
  for (const handle of handlers) {
    if (handle({ editor: mounted.editor, event, mounted })) {
      // native-override: a handler returned true, so what the browser would do is taken
      event.preventDefault();
      event.stopImmediatePropagation();
      return true;
    }
  }
  return false;
}

/** Runs with each view that shows the editor. The result stops it. */
export const viewFacet =
  /*#__PURE__*/
  defineFacet<(mounted: MountedHost) => (() => void) | void>('view');

type DomEventHandler<E, M> = (
  context: Readonly<{ editor: Editor; event: E; mounted: M }>
) => boolean | void;

export type DomEventHandlers<M = MountedHost> = {
  readonly [K in keyof HTMLElementEventMap]?: DomEventHandler<
    HTMLElementEventMap[K],
    M
  >;
};

/**
 * Listens to events in the views of an editor, by their names, such as `dragover`. A handler runs before the editor's
 * own. True takes the event, and nothing else in the view sees it.
 */
export const domEvents = <M extends MountedHost = MountedHost>(
  handlers: DomEventHandlers<M>
): FacetNode =>
  provide(viewFacet, (mounted) => {
    const { editor, foreign, host } = mounted;
    const control = new AbortController();
    const delegated = delegatedEventNames.get(mounted);
    let byName = mountedDomHandlers.get(mounted);
    if (!byName) {
      byName = new Map();
      mountedDomHandlers.set(mounted, byName);
    }
    const added: Array<[string, DomEventHandler<Event, MountedHost>]> = [];
    for (const [name, handle] of Object.entries(handlers) as Array<
      [string, DomEventHandler<Event, M> | undefined]
    >) {
      if (!handle) continue;
      const fn = handle as DomEventHandler<Event, MountedHost>;
      let set = byName.get(name);
      if (!set) {
        set = new Set();
        byName.set(name, set);
      }
      set.add(fn);
      added.push([name, fn]);
      if (delegated?.has(name)) continue;
      const listen = (event: Event) => {
        if (
          !foreign.owns(event.composedPath()) &&
          handle({ editor, event, mounted: mounted as M })
        ) {
          // native-override: a handler returned true, so what the browser would do is taken
          event.preventDefault();
          event.stopImmediatePropagation();
        }
      };
      host.addEventListener(name, listen, {
        capture: true,
        signal: control.signal,
      });
    }
    return () => {
      control.abort();
      for (const [name, fn] of added) {
        const set = byName.get(name);
        set?.delete(fn);
        if (set?.size === 0) byName.delete(name);
      }
    };
  });

const activeIn = (doc: HostElement['ownerDocument']): unknown => {
  let active = doc.activeElement as {
    readonly shadowRoot?: { readonly activeElement: unknown } | null;
  } | null;
  while (active?.shadowRoot?.activeElement) {
    active = active.shadowRoot.activeElement;
  }
  return active;
};

const hasFocus = ({ host }: MountedHost) =>
  activeIn(host.ownerDocument) === host;

/** The view of a root. The one with the focus comes first, then the one that was mounted last. */
export function mountedHostOf(
  editor: Editor,
  { root }: ViewChoice = {}
): MountedHost | null {
  const views = [...mountedViewsOf(editor)].filter(
    (each) => each.root === root
  );
  return views.find(hasFocus) ?? views.at(-1) ?? null;
}

/** Puts the caret back into an editor. False when it is not on the page. */
export function focusEditorHost(editor: Editor, options?: ViewChoice): boolean {
  const mounted = mountedHostOf(editor, options);
  mounted?.view.focus();
  return !!mounted;
}

/** Scrolls until a point shows, also when its block is not on the page yet. The focus of the selection when omitted. */
export function scrollEditorHostIntoView(
  editor: Editor,
  at?: Point
): Promise<boolean> {
  const { selection, doc } = editor;
  const [key] = selection?.kind === 'node' ? selection.keys : [];
  const target =
    at ??
    (selection?.kind === 'text'
      ? selection.range.focus
      : key && doc.node(key)?.at);
  const mounted = target && mountedHostOf(editor, { root: target.root });
  return mounted ? mounted.view.reveal(target) : Promise.resolve(false);
}

/** The element of a block or an inline element, or null when it is not on the page. */
export function resolveMountedDOMNode(
  editor: Editor,
  key: NodeKey
): HostElement | null {
  const { at } = editor.doc.node(key) ?? {};
  return (at && mountedHostOf(editor, at)?.view.elementOf(key)) ?? null;
}
