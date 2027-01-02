import type {
  CapabilitySlot,
  Change,
  DOMPart,
  DOMSpec,
  EditorState,
  Receipt,
  Rule,
  Transaction,
} from '../kernel/model';
import type {
  Aim,
  InputIntent,
  MultiCursor,
  ViewHooks,
} from '../kernel/view/types';
import type { Editor } from './editor';
import { defineFacet, facet, type FacetNode, provide } from './facet';
import type { Keymap, KeymapEntry, Shortcut } from './keymap';
import { engine, type LaneEngine } from './lanes';
import type { MountedHost } from './mounted';
import type { CompiledPlugins, PluginExtras } from './plugin';
import type { RangeLayer } from './range-layer';
import { recall } from './recall';
import type {
  ElementNode,
  Json,
  NodeKey,
  Point,
  Selection,
  Slice,
  Span,
  TextNode,
} from './types';

export type { DOMPart };

/** By type. The first value of a type wins, which is the one with the highest precedence. */
const byType = <V extends Readonly<{ type: string }>>(
  values: readonly V[]
): ReadonlyMap<string, V> =>
  new Map([...values].reverse().map((value) => [value.type, value]));
/** The value with the highest precedence, for something that there is one of. */
const only = <V>([first]: readonly V[]): V | undefined => first;

/** The type of the element that a plugin owns. A name that is no plugin is a type already. */
const typeOf = ({ options }: CompiledPlugins, key: string): string => {
  const { type } = options.get(key) ?? {};
  return typeof type === 'string' ? type : key;
};
/** The options of the plugins that are on, by the type of their element. */
const extrasOf = (plugins: CompiledPlugins) =>
  [...plugins.keys].map(
    (key) =>
      [
        typeOf(plugins, key),
        (plugins.options.get(key) ?? {}) as PluginExtras,
      ] as const
  );

/** State that the document keeps next to it and updates with each change. */
export const capabilityFacet =
  /*#__PURE__*/
  defineFacet<CapabilitySlot<unknown>>('capability');
/** Rules that repair the document after an edit. They run where the edit is made, and have to give each copy the same result. */
export const correctionFacet =
  /*#__PURE__*/
  defineFacet<Rule>('correction');
/** Document invariant entry validated against candidate transactions before commit. */
export interface Invariant {
  readonly pluginKey?: string;
  /** When true, also validates `undo` and `redo` commits. */
  readonly blockHistory?: boolean;
  /** Returns why a change is refused, or null. */
  readonly check: (
    start: EditorState,
    next: EditorState,
    change: Change
  ) => string | null;
}
/** Stops changes that break a promise of the document. */
export const invariantFacet =
  /*#__PURE__*/
  defineFacet<Invariant>('invariant');
/** Editor lifecycle hooks registered by a plugin (`mount`, `before`, `onCommit`). */
export interface PluginLifecycle {
  readonly key?: string;
  /** Runs once the editor is ready, and again after its plugins change. The result undoes it. */
  readonly mount?: (
    context: Readonly<{ editor: Editor }>
  ) => (() => void) | void;
  /** Runs at the start of every update, in its transaction. */
  readonly before?: (tx: Transaction) => void;
  readonly onCommit?: (
    context: Readonly<{ editor: Editor; receipt: Receipt }>
  ) => void;
}
/** Facet collecting plugin lifecycle hooks run during editor mount and updates. */
export const lifecycleFacet =
  /*#__PURE__*/
  defineFacet<PluginLifecycle>('lifecycle');
/** Named value contributed by a plugin for cross-plugin coordination. */
export interface ContributionEntry {
  readonly id: string;
  readonly pluginKey?: string;
  readonly value: unknown;
}
/** Named places where plugins give each other values. */
export const contributionFacet =
  /*#__PURE__*/
  defineFacet<ContributionEntry>('contribution');
/** Configuration overrides for undo stack depth and batching delay. */
export interface HistorySettings {
  /** How many undo steps are kept. */
  readonly limit?: number;
  /** Milliseconds of rest after which typing starts a new undo step. */
  readonly delay?: number;
}
/** Facet merging plugin undo history settings. */
export const historyFacet =
  /*#__PURE__*/
  defineFacet<HistorySettings, HistorySettings>('history', (values) =>
    Object.assign({}, ...[...values].reverse())
  );

// ---- keys

/** Shortcuts of all plugins, by key combination. */
export const keymapFacet =
  /*#__PURE__*/
  defineFacet<KeymapEntry, Keymap>('keymap', (entries, { options }) => {
    const named = new Map<string, Shortcut | null>();
    // The first entry has the highest precedence, so it is applied last.
    for (const add of [...entries].reverse()) add(named, options);
    const keymap = new Map<string, Shortcut[]>();
    for (const shortcut of [...named.values()].reverse()) {
      for (const key of shortcut?.keys ?? []) {
        recall(keymap, key, () => []).push(shortcut as Shortcut);
      }
    }
    for (const list of keymap.values()) {
      list.sort((a, b) => b.priority - a.priority);
    }
    return keymap;
  });

/** Tells apart the views of one editor. `getPluginViewStore` keeps the state of a plugin by it. */
export interface ViewScope {
  readonly editor: Editor;
  readonly parent?: ViewScope;
}
/** What a view knows about a key press. */
export interface KeyContext {
  readonly editor: Editor;
  readonly scope: ViewScope;
  readonly event: unknown;
  /** The ways to write the keys, such as `mod+b` and `meta+b`. The closest one is first. */
  readonly combos: readonly string[];
  readonly readOnly: boolean;
}
/** Takes a key press before the view does. The first one that returns true took it. */
export const keyFacet =
  /*#__PURE__*/
  defineFacet<(context: KeyContext) => boolean>('key');

// ---- input

/** Makes an edit that a view asks for, such as Enter. The first one that returns true made it. */
export const inputFacet =
  /*#__PURE__*/
  defineFacet<(intent: InputIntent, tx: Transaction) => boolean>('input');
/** Takes a press on an element in a view, before the caret goes there. */
export const pressFacet =
  /*#__PURE__*/
  defineFacet<(tx: Transaction, key: NodeKey) => boolean>('press');

/** Finds text that is drawn away from its line box, for the element of one view. */
export const aimFacet =
  /*#__PURE__*/
  defineFacet<
    (host: object) => Aim | undefined,
    ((host: object) => Aim | undefined) | undefined
  >('aim', only);
/**
 * Gives parts to a few blocks of a view from the whole state, such as the selected ones or those that a page moves. It
 * runs at every draw, so it must not walk the document. It is no decoration: a view reads it without what reads those, and
 * static output does not have it.
 */
export const partsFacet =
  /*#__PURE__*/
  defineFacet<
    (
      state: EditorState,
      view: Readonly<{ editor: Editor; host: object; visible: readonly Span[] }>
    ) => Iterable<readonly [node: NodeKey, part: DOMPart]>
  >('parts');
type Selected = (state: EditorState, host: object) => Span | null;
/** Text that the browser would show as selected in another place than where a layout has it, so the view colors it. */
export const selectedFacet =
  /*#__PURE__*/
  defineFacet<Selected, Selected | undefined>('selected', only);
/** What several carets do. Without it, a view edits at the primary one. */
export interface MultiCursorEntry extends MultiCursor {
  /** Takes a press or a key that adds a caret or drops all but one. */
  take(event: Event, at: Point | null, tx: Transaction): boolean;
}
/** Facet providing the edits and the look of several carets. */
export const multiFacet =
  /*#__PURE__*/
  defineFacet<MultiCursorEntry, MultiCursorEntry | undefined>('multi', only);

// ---- selections of cells, content that comes and goes

/** What a selection of cells means. The plugin that owns the grid says so. */
export interface GridReader {
  /** The content of each selected cell in document order, or null when the selection stays inside one cell. */
  cells(state: EditorState): readonly Span[] | null;
  copy(state: EditorState): Slice | null;
  /** Puts content into cells. False leaves it to the caller. */
  paste(tx: Transaction, content: Slice): boolean;
  /** Puts text in place of a range over more than one cell. False leaves it to the caller. */
  type?(tx: Transaction, text: string, target?: Span): boolean;
}
/** Facet providing the active grid selection reader and clipboard handler. */
export const gridFacet =
  /*#__PURE__*/
  defineFacet<GridReader, GridReader | undefined>('grid', only);
/** Rule gating or transforming clipboard and drag slices on copy, cut, paste, or drop. */
export interface TransferRule {
  readonly pluginKey?: string;
  /** False refuses to move content. `at` is where it goes to, or where it comes from. */
  readonly allow?: (
    operation: 'copy' | 'cut' | 'paste' | 'move' | 'drop',
    at: Span | null,
    state: EditorState
  ) => boolean;
  readonly onCopy?: (slice: Slice, state: EditorState) => Slice;
  /** `data` is all that the clipboard or the drag had, by type. */
  readonly onPaste?: (
    slice: Slice,
    state: EditorState,
    data?: ReadonlyMap<string, string>
  ) => Slice;
}
/** Changes or refuses content on its way out of a document or into one. */
export const transferFacet =
  /*#__PURE__*/
  defineFacet<TransferRule>('transfer');
/** What somebody does with content that leaves a document. */
export type TransferOut = 'copy' | 'cut' | 'drag';
/** One type of data on the clipboard and in a drag. */
export interface DataTransferFormat {
  readonly type: string;
  /** `operation` is undefined for code that encodes content without saying what it is for. */
  readonly encode?: (
    slice: Slice,
    state: EditorState,
    operation?: TransferOut
  ) => string | null;
  readonly decode?: (
    data: string,
    state: EditorState,
    formats?: ReadonlyMap<string, string>
  ) => Slice | null;
}
/** The first format that can decode wins. */
export const dataTransferFormatFacet =
  /*#__PURE__*/
  defineFacet<DataTransferFormat>('dataTransferFormat');

// ---- codecs

/** What one plugin does for a file format. The codec of the format says which fields it reads. */
export type FormatRule = Readonly<Record<string, unknown>>;
/** Single codec rule registered for a specific format and node or mark key. */
export interface FormatEntry {
  readonly format: string;
  readonly key: string;
  readonly rule: FormatRule;
  readonly isMark?: boolean;
}
/** Rules by format and then by key, in the order of their precedence. */
export const formatFacet =
  /*#__PURE__*/
  defineFacet<
    FormatEntry,
    ReadonlyMap<string, ReadonlyMap<string, readonly FormatEntry[]>>
  >('format', (entries) => {
    const formats = new Map<string, Map<string, FormatEntry[]>>();
    for (const entry of entries) {
      const rules = recall(formats, entry.format, () => new Map());
      recall(rules, entry.key, () => []).push(entry);
    }
    return formats;
  });
const formatRule =
  (format: string) =>
  <R extends object>(
    key: string,
    rule: R | readonly R[],
    isMark = false
  ): readonly FacetNode[] =>
    (Array.isArray(rule) ? (rule as readonly R[]) : [rule as R]).map((each) =>
      provide(formatFacet, {
        format,
        key,
        rule: each as FormatRule,
        isMark,
      })
    );
/** Says how a node or a mark reads and writes in HTML. */
export const htmlRule =
  /*#__PURE__*/
  formatRule('html');
/** Registers Markdown encode/decode rules for a node or mark type. */
export const markdownRule =
  /*#__PURE__*/
  formatRule('markdown');
/** Registers DOCX OOXML encode/decode rules for a node or mark type. */
export const docxRule =
  /*#__PURE__*/
  formatRule('docx');
/** Plain-text serializer entry converting an element node into text. */
export interface PlainTextEntry {
  readonly type: string;
  encode(context: Readonly<{ node: ElementNode; state: EditorState }>): string;
}
/** Facet mapping element types to their plain-text encoders. */
export const plainTextFacet =
  /*#__PURE__*/
  defineFacet<PlainTextEntry, ReadonlyMap<string, PlainTextEntry>>(
    'plainText',
    byType
  );
/** Says which text an element is when it is copied as text or goes into a block that holds only text. */
export const plainTextRule = (
  type: string,
  rule: Omit<PlainTextEntry, 'type'>
): FacetNode => provide(plainTextFacet, { type, ...rule });

// ---- drawing

/** How something draws. `children` puts its content where the 0 is, and at the end when omitted. */
export interface DrawSpec {
  readonly tag: string;
  readonly attrs?: Readonly<Record<string, string | undefined>>;
  readonly className?: string;
  readonly style?: Readonly<Record<string, string | number | undefined>>;
  readonly children?: DOMSpec['children'];
}
/** Attributes, class name, and inline style subset of a `DrawSpec`. */
export type DrawProps = Pick<DrawSpec, 'attrs' | 'className' | 'style'>;
declare const isDrawn: unique symbol;
/** What `draw` made. The kernel stops at an address that could run code, and `draw` leaves such an address out. */
export type Drawn = DOMSpec & Readonly<{ [isDrawn]: true }>;
/** Element DOM spec renderer registered for a node `type`. */
export interface ElementDraw {
  readonly type: string;
  readonly renderer: (node: ElementNode) => Drawn;
  /** Properties of the element that the drawing reads, so elements with the same values can share it. */
  readonly reads?: readonly string[];
}
/** Draws the elements of a type. What it draws has to depend on the element alone. */
export const domElementSpecFacet =
  /*#__PURE__*/
  defineFacet<ElementDraw, ReadonlyMap<string, ElementDraw>>(
    'domElementSpec',
    byType
  );
/** Text mark DOM spec renderer registered for a mark `type`. */
export interface LeafDraw {
  /** Name of the mark. */
  readonly type: string;
  /** Null draws nothing around the text. */
  readonly renderer: (value: Json, node: TextNode) => Drawn | null;
  /** Other properties of the text node that the drawing reads, so marks with the same values can share it. */
  readonly reads?: readonly string[];
}
/** Draws marks around text. The first one is the outermost. */
export const domLeafSpecFacet =
  /*#__PURE__*/
  defineFacet<LeafDraw, ReadonlyMap<string, LeafDraw>>('domLeafSpec', byType);
/** Changes how elements draw that other plugins own. `inject` makes one. */
export const injectFacet =
  /*#__PURE__*/
  defineFacet<(node: ElementNode, spec: DOMSpec) => DOMSpec>('inject');
/** Lowest first: each one paints over those before it. */
export const CHANNELS = [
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
] as const;
/** What a highlight is for. Each one paints over those before it. */
export type HighlightChannel = (typeof CHANNELS)[number];
/** The name of a channel in `CSS.highlights`. */
export const highlightName = (channel: HighlightChannel) => `editor-${channel}`;
/** How text looks that a highlight colors. */
export interface HighlightLook {
  readonly channel: HighlightChannel;
  /** Whether it shows only while the view has the focus, or only while it does not. */
  readonly visibility?: 'always' | 'focused' | 'blurred';
  /**
   * The element that stands for it where no browser paints it: on paper and in static output. False leaves it out there.
   * Comments and suggestions are a `mark` when omitted, and everything else is left out.
   */
  readonly print?: 'mark' | 'ins' | 'del' | false;
}
/** Color over a part of the text in a block. It costs no element. */
export interface HighlightPart extends HighlightLook {
  readonly kind: 'highlight';
  readonly from: number;
  readonly to: number;
  readonly key?: string;
}
/** Something that a block shows besides its content. Places count from the start of that. */
export type BlockPart = DOMPart | HighlightPart;
/** A view, for what decorates it. */
export interface DecorationContext {
  readonly editor: Editor;
  readonly host?: object;
  readonly scope: ViewScope;
  readonly readOnly: boolean;
  /** What is on the page. */
  readonly visible: readonly Span[];
}
declare const isView: unique symbol;
/**
 * Stands for one view, and says nothing about it. A source can keep state by it, which `observe` has to announce each
 * change of.
 */
export type ViewId = Readonly<{ [isView]: true }>;
/**
 * What a source may know when it reads one block. The editor is not in it: the result is kept until that block changes, so
 * what comes from anywhere else would get stale without a sign.
 */
export interface BlockView {
  readonly id: ViewId;
  readonly readOnly: boolean;
}
/** Content that a view closes. It closes the blocks that lie in the range, and the text in others. */
export interface FoldSpec {
  readonly key: string;
  readonly range: Span;
  readonly atomic?: boolean;
}
/** A selection that a view paints, such as another caret of the user. */
export interface SelectionLook extends HighlightLook {
  /** Names an annotation. Without one it is only paint, which nothing that looks for annotations finds. */
  readonly key?: string | undefined;
  readonly range: Span;
}
/** Something that no highlight can show, drawn over the text: carets, whole blocks, and selections in any color. */
export type OverItem = Readonly<{
  key: string;
  attrs?: Readonly<Record<string, string>>;
  color?: string;
}> &
  (
    | Readonly<{
        /** A caret when it is collapsed. */
        range: Span;
        selection?: undefined;
      }>
    | Readonly<{
        /** Text, whole blocks, or the cells between two of a grid. */
        selection: Selection;
        range?: undefined;
      }>
  );
/** What tells a source that something outside of the document changed. */
export interface ObserveContext {
  readonly editor: Editor;
  readonly scope: ViewScope;
  /** The one that `block` gets for this view. */
  readonly id: ViewId;
  /** Asks again about some blocks, or about all of them with null. */
  readonly refresh: (blocks: Iterable<NodeKey> | null) => void;
}
/** What decorates the views of an editor. Each lane says how much a change can touch. */
interface Lanes {
  readonly pluginKey: string;
  /**
   * Parts of a few blocks, from the whole state, such as the selected ones. It runs at every draw, so it must not walk the
   * document.
   */
  readonly nodes?: (
    state: EditorState,
    view: DecorationContext
  ) => Iterable<readonly [node: NodeKey, part: DOMPart]>;
  /**
   * Calls `refresh` when something outside of the document changes what a source says, with the blocks that it is about.
   * It starts before the view reads the source for the first time. The result stops it.
   */
  readonly observe?: (context: ObserveContext) => (() => void) | void;
  /** From a block for each of its children, as for code where a line depends on those before it. */
  readonly container?: Readonly<{
    types: readonly string[];
    decorate: (
      node: ElementNode,
      view: BlockView
    ) => ReadonlyArray<readonly BlockPart[] | undefined>;
  }>;
  /** Ranges that stay with their text, such as comments. */
  readonly ranges?: (editor: Editor) => RangeLayer<HighlightLook>;
  readonly folds?: (state: EditorState, scope: ViewScope) => Iterable<FoldSpec>;
  readonly selections?: (
    state: EditorState,
    scope: ViewScope,
    host?: object
  ) => Iterable<SelectionLook>;
  /** It runs after every draw and scroll. */
  readonly overlays?: (
    state: EditorState,
    scope: ViewScope
  ) => Iterable<OverItem>;
}
/** Something that decorates the views of an editor. `decoration` adds it. */
export type DecorationSource =
  | (Lanes &
      Readonly<{
        /** From a block alone. It runs again when the block changes, or when `observe` says so. */
        block?: (node: ElementNode, view: BlockView) => Iterable<BlockPart>;
        isPaint?: undefined;
        isActive?: undefined;
      }>)
  | (Lanes &
      Readonly<{
        block: (node: ElementNode, view: BlockView) => Iterable<HighlightPart>;
        /** `block` returns only highlights, so it does not run for blocks away from the screen. */
        isPaint: true;
        /**
         * Whether `block` can return a highlight now. Without it, it always can. A view that has nothing to color does not
         * measure the page, so `observe` has to call `refresh` when this changes.
         */
        isActive?: (editor: Editor) => boolean;
      }>);
/** Something with a highlight at a place in the document. */
export interface AnnotationHit {
  readonly source: string;
  readonly key: string;
  readonly channel: HighlightChannel;
  readonly range: Span;
}
/** An annotation with all of its places, which can be in several blocks. */
export interface AnnotationEntry extends AnnotationHit {
  /** In the order of the document. `range` is the first of them. */
  readonly ranges: readonly Span[];
  /** What the document says there, with a line for each range. */
  readonly text: string;
}
/** What reads decorations. They bring it along, so a view or an export without any does not load it. */
export const engineFacet =
  /*#__PURE__*/
  defineFacet<LaneEngine, LaneEngine | undefined>('engine', only);
/** Facet collecting what decorates the views of an editor. */
export const decorationFacet =
  /*#__PURE__*/
  defineFacet<DecorationSource>('decoration', undefined, () =>
    provide(engineFacet, engine)
  );
/** What decorates single scopes. */
export const scoped =
  /*#__PURE__*/
  new WeakMap<
    ViewScope,
    Readonly<{ engine: LaneEngine; source: DecorationSource }>
  >();
/** Decorates the views of one scope, and those in it. The result stops it. */
export function registerScopeDecorator(
  scope: ViewScope,
  source: DecorationSource
): () => void {
  const entry = { engine, source };
  scoped.set(scope, entry);
  return () => {
    if (scoped.get(scope) === entry) scoped.delete(scope);
  };
}
/** What reads the decorations of a view now. Nothing when it has none. */
export function engineOf(
  editor: Editor,
  scope: ViewScope
): LaneEngine | undefined {
  let found = facet(editor, engineFacet);
  for (let at: ViewScope | undefined = scope; at && !found; at = at.parent) {
    found = scoped.get(at)?.engine;
  }
  return found;
}
/** Shows suggestions next to the document. The view reads it from the ledger. */
export type ReviewSource = (
  editor: Editor
) => ReturnType<NonNullable<ViewHooks['review']>>;
/** Facet exposing the active review ledger source for rendering inline suggestions. `reviewing` paints them too. */
export const reviewFacet =
  /*#__PURE__*/
  defineFacet<ReviewSource, ReviewSource | undefined>('review', only);
/** Static HTML serializer entry registered for a node or mark type. */
export interface RenderStaticEntry {
  readonly type: string;
  readonly options: Readonly<Record<string, unknown>>;
  render(
    node: ElementNode | TextNode,
    html: string,
    options: Readonly<Record<string, unknown>>
  ): string;
}
/** Writes nodes as HTML text where nothing is mounted. */
export const renderStaticFacet =
  /*#__PURE__*/
  defineFacet<RenderStaticEntry, ReadonlyMap<string, RenderStaticEntry>>(
    'renderStatic',
    (entries, plugins) =>
      byType<RenderStaticEntry>([
        ...extrasOf(plugins).flatMap(([type, options]) =>
          options.renderStatic
            ? { type, options: { ...options }, render: options.renderStatic }
            : []
        ),
        ...entries,
      ])
  );

// ---- components and stores

/** Mapping from an element type or plugin key to its view component. */
export interface ComponentEntry {
  /** Type of the element, or the key of the plugin that owns it. */
  readonly type: string;
  readonly component: unknown;
}
/** Components by element type. A component draws around the content, which stays with the view. */
export const componentFacet =
  /*#__PURE__*/
  defineFacet<ComponentEntry, ReadonlyMap<string, unknown>>(
    'component',
    (entries, plugins) =>
      new Map([
        ...[...entries]
          .reverse()
          .map(
            ({ type, component }) => [typeOf(plugins, type), component] as const
          ),
        ...extrasOf(plugins).flatMap(([type, { component }]) =>
          component ? [[type, component] as const] : []
        ),
      ])
  );
/** Props passed to a `SlotComponent` around the view of an editor. */
export interface SlotComponentProps {
  readonly children?: unknown;
  readonly editor: Editor;
  /** The view, or null while it is not on the page. */
  readonly mounted: MountedHost | null;
}
/** Function or class component that a view renders around itself. */
export type SlotComponent =
  | {
      // A method lets a component narrow its props to the types of its own renderer.
      render(props: SlotComponentProps): unknown;
    }['render']
  | (new (props: never) => unknown);
/** Components around the view of an editor, the outermost first. Each gets what is inside of it as `children`. */
export const slotFacet =
  /*#__PURE__*/
  defineFacet<SlotComponent>('slot');
/** React render hook entry injecting dynamic attributes onto an element type. */
export interface ReactRenderEntry {
  readonly type: string;
  /** A hook that gives more attributes to the element of a component. */
  useAttributes(
    context: Readonly<{ editor: Editor; node: ElementNode }>
  ): Readonly<Record<string, unknown>> | null | undefined;
}
/** Facet collecting React attribute-injection hooks for rendered elements. */
export const reactRenderFacet =
  /*#__PURE__*/
  defineFacet<ReactRenderEntry>('reactRender');
/** Props passed to a `NodeWrapperComponent` wrapping a rendered editor element. */
export interface NodeWrapperProps {
  readonly attributes?: Readonly<Record<string, unknown>>;
  readonly children?: unknown;
  readonly editor: Editor;
  readonly element: ElementNode;
  readonly nodeKey: NodeKey;
}
/** Component function wrapping an element's rendered view. */
export type NodeWrapperComponent = (props: NodeWrapperProps) => unknown;
/** Facet entry declaring a conditional wrapper around matching rendered elements. */
export interface NodeWrapperEntry {
  readonly key?: string;
  readonly targets?: readonly string[];
  readonly wrap: (props: NodeWrapperProps) => NodeWrapperComponent | undefined;
}
/** Wraps rendered elements across plugin types when a condition matches. Higher-precedence entries with the same `key` win. */
export const nodeWrapperFacet =
  /*#__PURE__*/
  defineFacet<NodeWrapperEntry, readonly NodeWrapperEntry[]>(
    'nodeWrapper',
    (entries) => {
      const seen = new Set<string>();
      return entries.filter(
        ({ key }) => key === undefined || (!seen.has(key) && !!seen.add(key))
      );
    }
  );
type InitialState =
  | object
  | ((options: Readonly<Record<string, unknown>>) => object);
/** Specification of a plugin's initial editor-scoped and view-scoped store state. */
export interface PluginStoreSpec {
  readonly key: string;
  readonly initialState?: InitialState | undefined;
  /** State that each view has on its own. */
  readonly initialViewState?: InitialState | undefined;
}
/** Initial state of a plugin. Several values are merged, and the first one wins. */
export const pluginStoreFacet =
  /*#__PURE__*/
  defineFacet<PluginStoreSpec>('pluginStore');

/** What a shortcut gets to work with. */
export interface ShortcutContext {
  readonly editor: Editor;
  readonly event?: unknown;
}
