import React, { Component, createContext, createElement, useMemo } from 'react';

import {
  type Commit,
  type CompiledPlugins,
  type Descendant,
  type DocumentValue,
  type DOMLeafSpecHint,
  type Editor,
  type ElementNode,
  facet,
  isElementNode,
  type NodeKey,
  nodesPath,
  type Path,
  pathCompare,
  pathEquals,
  type Selection,
  slotFacet,
} from '../core';
import { isSafeObjectKey } from '../core/clone';
import { editOnly } from '../core/edit-only';
import type { CoreEditorViewScope } from '../core/editor-types';
import { getOrInit, isFunction, isObj, isString } from '../core/plugin-utils';
import {
  extractComponentDomSpec,
  forEachInjectProp,
  isReactComponentLike,
  isUnsafeReactAttr,
  mergeClassName,
  sanitizeReactStyle,
  sanitizeUrlAttrValue,
} from '../core/render-spec';
import { normalizeRoot } from '../core/step-validate';
import type {
  DOMSpec,
  HighlightRange,
  MountedEditorHandle,
  MountOptions,
} from '../dom';
import { getFlatTreeParentElement } from '../dom/clip-rect';
import { isIdleEl, syncAttr } from '../dom/dom-tree';
import {
  type ContentRootViewport,
  getDocumentSelection,
  notifySetSafe,
  subscribeSet,
} from '../dom/roots/state';
import { writeDOMSelectionPoints } from '../dom/selection-writes';
import type { ForeignSurfaceRegistry, WidgetHoleInfo } from '../dom/types';
import type { ViewFeature } from './view-features';
import type {
  BoundWidgetConfig,
  NodeViewSpec,
  WidgetComponentProps,
} from './widgets';

export { viewRangeDecorations } from '../dom/decorations';
export * from '../dom/roots/state';
export { normalizeRoot, syncAttr };

type WidgetComp = React.ComponentType<WidgetComponentProps<any>>;
type AnyComp = React.ComponentType<any>;
type AnyFn = (...args: any[]) => any;
type Unsub = () => void;

/** Options passed to `nodeViews()` for ad-hoc React components and external text labels. */
export interface RegistryWidgetAdapterOptions {
  readonly components?: Readonly<Record<string, AnyComp>>;
  readonly externalTextLabels?: Readonly<Record<string, string>>;
}

export type SyncRegistryHostFn = (
  hole: WidgetHoleInfo,
  hostEl: HTMLElement,
  keyStr: string,
  isInlineHost: boolean,
  isVoidHost: boolean
) => void;

export interface TableViewHostLike {
  readonly attachTableWidgetDetachEffect: AnyFn;
  readonly detachTableHoleIfMounted: AnyFn;
  readonly renderTableRowsRange: AnyFn;
  readonly shouldSkipTableChildWidgetHole: AnyFn;
  readonly shouldSkipTableInlineChildHole: AnyFn;
  readonly skipHole?: AnyFn;
}

interface ExternalTextHostModuleLike {
  readonly EditableExternalText: AnyComp;
  readonly ExternalTextRuntimeContext: React.Context<any>;
  readonly createBridge: (ed: Editor, root?: string) => ExternalTextBridgeLike;
}

/** History replay outcome emitted by `<PlateView onHistoryReplay>`. */
export interface ContentHistoryReplayEvent {
  readonly direction: 'redo' | 'undo';
  readonly result?: { readonly reason?: string; readonly status: string };
}

/** Direction used when exiting a nested `<EditorRoot>` back to its host editor. */
export type EditorRootExitDirection =
  | 'after'
  | 'backward'
  | 'before'
  | 'block'
  | 'forward';

/** Keyboard exit and undo routing options for a nested `<EditorRoot>`. */
export interface EditorRootNestedOptions {
  readonly exitOnEscape?: 'after' | 'before' | 'block' | 'none' | false;
  readonly exitOnTab?: boolean;
  readonly onExit?: (direction: EditorRootExitDirection) => boolean | void;
  readonly undo?: 'host' | 'local';
  readonly [key: string]: unknown;
}

/** Per-view authored intent and preview options for `<EditorRoot>`. */
export interface EditorRootAuthoredOptions {
  readonly authorId?: string;
  readonly intent?: 'edit' | 'propose';
  readonly mode?: string;
  readonly preview?: 'accepted' | 'proposed' | boolean;
  readonly proposeOnly?: boolean;
  readonly [key: string]: unknown;
}

type DocVal = DocumentValue & { readonly [key: string]: unknown };
type CommitEv<E, X> = (
  event: { readonly commit: Commit; readonly editor: E } & X
) => void;

/** Props accepted by `<EditorRoot>` to scope a view, controller, or commit observers. */
export interface EditorRootProps<TEditor = Editor> {
  readonly authored?: EditorRootAuthoredOptions;
  readonly children?: React.ReactNode;
  readonly decorations?: PlateViewProps['decorations'];
  readonly editor?: TEditor | null;
  readonly lens?: CoreEditorViewScope['lens'] | 'allow-all';
  readonly nested?: boolean | EditorRootNestedOptions;
  readonly onChange?: CommitEv<TEditor, { readonly value: DocVal }>;
  readonly onCommit?: (commit: Commit) => void;
  readonly onNodeChange?: CommitEv<
    TEditor,
    { readonly node: Descendant | null }
  >;
  readonly onSelectionChange?: CommitEv<
    TEditor,
    { readonly selection: Selection | null }
  >;
  readonly onTextChange?: CommitEv<TEditor, { readonly text: string }>;
  readonly onValueChange?: CommitEv<TEditor, { readonly value: DocVal }>;
  readonly primary?: boolean;
  readonly readOnly?: boolean;
  readonly root?: string;
  readonly unknownWidget?: (props: any) => React.ReactNode;
  readonly [key: string]: unknown;
}

type DivEv<E> = (event: E, context?: any) => any;

/** Props accepted by `<PlateView>` for mounting a DOM editable surface and its portals. */
export interface PlateViewProps
  extends
    Omit<
      React.HTMLAttributes<HTMLDivElement>,
      | 'children'
      | 'onBlur'
      | 'onClick'
      | 'onCopy'
      | 'onCut'
      | 'onDragEnd'
      | 'onDragLeave'
      | 'onDragOver'
      | 'onDragStart'
      | 'onDrop'
      | 'onFocus'
      | 'onInput'
      | 'onKeyDown'
      | 'onPaste'
    >,
    Pick<
      MountOptions,
      'dragRuntime' | 'highlights' | 'localReadOnly' | 'peerViews' | 'slotView'
    >,
    Partial<
      Record<
        'onBlur' | 'onClick' | 'onFocus' | 'onInput' | 'onKeyDown',
        DivEv<any>
      > &
        Record<
          'onCopy' | 'onCut' | 'onPaste',
          DivEv<React.ClipboardEvent<HTMLDivElement>>
        > &
        Record<
          'onDragEnd' | 'onDragLeave' | 'onDragOver' | 'onDragStart' | 'onDrop',
          DivEv<React.DragEvent<HTMLDivElement>>
        >
    > {
  readonly attributes?: Readonly<Record<string, string | undefined>>;
  readonly autoComplete?: string;
  readonly autoFocus?: boolean;
  readonly autoFocusOnEditable?: boolean;
  readonly className?: string;
  readonly decorations?:
    | ((editor: Editor) => readonly HighlightRange[])
    | readonly any[];
  readonly disableDefaultStyles?: boolean;
  readonly disabled?: boolean;
  readonly domSpec?: DOMSpec;
  readonly editableRef?: React.Ref<HTMLDivElement>;
  readonly estimatedBlockSize?: number;
  readonly features?: readonly ViewFeature[];
  readonly inspect?: MountOptions['inspect'];
  readonly isNestedContentRoot?: boolean;
  readonly maxActivePortals?: number;
  readonly nodeSelectionFocus?:
    | HTMLElement
    | React.RefObject<HTMLElement | null>
    | null;
  readonly nodeViews?: ReadonlyArray<NodeViewSpec<any>>;
  readonly onAutoFocusEditable?: () => void;
  readonly onDOMBeforeInput?: DivEv<InputEvent>;
  readonly onHistoryReplay?: (event: ContentHistoryReplayEvent) => void;
  readonly onMounted?: (handle: MountedEditorHandle | null) => void;
  readonly onPasteResult?: MountOptions['onPasteResult'];
  readonly onPointerSelectionEnd?: (selection: import('../core').Range) => void;
  readonly onSemanticClick?: MountOptions['onSemanticClick'];
  readonly overscan?: number;
  readonly placeholder?: string;
  readonly readOnly?: boolean;
  readonly ref?: React.Ref<HTMLDivElement>;
  readonly renderPlaceholder?: (props: any) => React.ReactNode;
  readonly root?: string;
  readonly scrollContainer?: HTMLElement | null;
  readonly spellCheck?: boolean;
  readonly style?: React.CSSProperties;
  readonly tabIndex?: number;
  readonly unknownWidget?: (props: any) => React.ReactNode;
  readonly viewport?: ContentRootViewport;
  readonly viewportHeightPx?: number;
  readonly virtualize?: boolean;
  readonly virtualized?:
    | boolean
    | Readonly<{
        readonly estimatedBlockSize?: number;
        readonly overscan?: number;
        readonly [key: string]: unknown;
      }>;
  readonly widgets?: Readonly<Record<string, WidgetComp>>;
}

interface NodeViewHostRuntime {
  readonly DefaultPromotedWidget: AnyComp;
  readonly WrapDispatcher: AnyComp;
  readonly addNodeViewWidgetTypes: (editor: Editor, out: Set<string>) => void;
  readonly buildElementSpecFn?: (
    editor: Editor
  ) => NonNullable<DOMSpec['element']>;
  readonly findNodeViewComp: (
    plugins: CompiledPlugins,
    type: string,
    editor?: Editor,
    withoutSpec?: boolean
  ) => React.ComponentType<any> | undefined;
  readonly hasAnyNodeWrappers: (editor: Editor) => boolean;
  readonly hasDynamicNodeViewPreds: (editor: Editor) => boolean;
  readonly hasMatchingNodeWrapper: (
    editor: Editor,
    el: ElementNode,
    path: Path
  ) => boolean;
  readonly hasRegistryComponent: (
    editor: Editor,
    el: ElementNode,
    hasUnknown: boolean
  ) => boolean;
  readonly isNodeViewWidgetElement: (
    editor: Editor,
    nodeEl: ElementNode,
    resolvedPath: Path
  ) => boolean;
  readonly mountNodeViewComponent: (
    comp: AnyComp,
    slice?: boolean,
    voidOnly?: boolean
  ) => AnyComp;
  readonly nativeWidgetHostHooks: Partial<
    import('../dom/types').WidgetHoleHooks
  >;
  readonly subscribeWrapperStores: (
    editor: Editor,
    onCleanup: (fn: Unsub) => void,
    onFlush: () => void
  ) => void;
  readonly syncNodeViewHost: SyncRegistryHostFn;
}

type AttachHostRuntimeFn = (opts: any) => {
  readonly afterDestroy: () => void;
  readonly attach: (handle: MountedEditorHandle) => void;
  readonly dispose: () => void;
  readonly onCommit: (commit: any) => void;
  readonly sharedCtx: any;
  readonly sync: () => void;
  readonly syncInjects: (force?: boolean) => void;
};

export interface ChromeRuntime {
  readonly NativeBlockPlaceholderPortal: React.ComponentType<any>;
  readonly PlaceholderPortalWrapper: React.ComponentType<any>;
  readonly adaptUnknownWidget: (
    comp: NonNullable<PlateViewProps['unknownWidget']>,
    root?: string
  ) => React.ComponentType<any>;
  readonly attachEmptyDocInsert: (
    el: HTMLElement,
    editor: Editor,
    root: string | undefined,
    normRoot: string | undefined,
    isBlocked: () => boolean,
    compRef: { readonly current: boolean },
    addListener: (
      target: HTMLElement,
      type: string,
      listener: (ev: Event) => void
    ) => void
  ) => void;
  readonly attachPreviewWriteGuard: (
    el: HTMLElement,
    previewRef: { readonly current: boolean },
    addListener: (
      target: EventTarget,
      type: string,
      fn: EventListener,
      capture?: boolean
    ) => void
  ) => void;
  readonly collectChromeSlots: (
    editor: Editor,
    editableRef: React.RefObject<HTMLDivElement | null>
  ) => readonly [
    readonly React.ReactElement[],
    readonly React.ReactElement[],
    readonly React.ReactElement[],
    ReadonlyArray<{
      readonly component: React.ComponentType<any>;
      readonly key: string;
    }>,
  ];
  readonly defaultRenderPlaceholder: (props: any) => React.ReactElement;
  readonly isSingleEmptyDefaultBlock: (
    editor: Editor,
    root?: string
  ) => boolean;
  readonly observePrintMedia: (
    win: Window,
    cb: (p: boolean) => void
  ) => () => void;
  readonly registerMountedRootEditable: (
    editor: Editor,
    rootKey: string,
    handle: MountedEditorHandle
  ) => () => void;
  readonly resolveScrollContainer: (
    el: HTMLElement,
    explicit: HTMLElement | null | undefined,
    virtualize: boolean
  ) => HTMLElement | null | undefined;
  readonly reviveEditorView: (editor: Editor) => boolean;
}

export interface ResolvedViewProps
  extends PlateViewProps, RegistryWidgetAdapterOptions {
  readonly applyWidgetStaticContent?: import('../dom/types').WidgetHoleHooks['applyStaticFallback'];
  readonly attachHostRuntime?: AttachHostRuntimeFn;
  readonly boundaryController?: (ctx: any) => {
    readonly cleanup: Unsub;
    readonly getCtrl: () => any;
    readonly handleCommit: (commit: any) => void;
    readonly resetOmittedChildren: Unsub;
  };
  readonly chromeRuntime?: ChromeRuntime;
  readonly createExternalDecorationReader?: typeof import('../dom/decorations').createExternalRuntimeDecorationReader;
  readonly createHiddenBoundaryRegistry?: typeof createHiddenBoundaryRegistry;
  readonly externalTextHost?: ExternalTextHostModuleLike;
  readonly hasNodeViewHost?: boolean;
  readonly nestedRoots?: MountOptions['nestedRoots'];
  readonly nodeViewHost?: NodeViewHostRuntime;
  readonly rootComponent?: AnyComp;
  readonly tableView?: TableViewHostLike;
  readonly useChrome?: boolean;
  readonly useInteractions?: boolean;
  readonly widgetConfigs?: ReadonlyMap<string, BoundWidgetConfig<any>>;
}

export const NOOP = () => {};
export const assignRef = <T>(
  ref: React.Ref<T> | undefined,
  node: T | null
): (() => void) | void =>
  typeof ref === 'function'
    ? ref(node)
    : ref
      ? void ((ref as { current: T | null }).current = node)
      : undefined;

export function recoverFocusedSpacer(el: HTMLElement): void {
  const a = el.ownerDocument.activeElement;
  if (
    a instanceof HTMLElement &&
    a !== el &&
    el.contains(a) &&
    a.hasAttribute('data-editor-spacer')
  ) {
    a.removeAttribute('contenteditable');
    el.focus({ preventScroll: true });
  }
}

export const isTargetInEl = (
  host: HTMLElement | null | undefined,
  target: Node | null | undefined
): boolean => Boolean(host && target && host.contains(target));

/** React context supplying a DOM mount inspector to descendant `<PlateView>` hosts. */
export const EditorInspectorContext =
  /*#__PURE__*/
  createContext<MountOptions['inspect']>(undefined);
export const ViewEditableContext =
  /*#__PURE__*/
  createContext<HTMLElement | null>(null);
export const HIDDEN_BOUNDARY_DETACH_COUNTS =
  /*#__PURE__*/
  new WeakMap<HTMLElement, number>();
export const EXPLICIT_CONTENT_BOUNDARY_DOMS =
  /*#__PURE__*/
  new WeakSet<HTMLElement>();
export const ContentBoundaryOwnerContext =
  /*#__PURE__*/
  createContext<{
    readonly childCount: number;
    readonly contentDOM: HTMLElement | null;
    readonly ownerPath: Path;
    readonly renderChildrenRange: (range?: {
      readonly from?: number;
      readonly to?: number;
    }) => React.ReactNode;
    readonly wrappedContentSlot: React.ReactNode;
  } | null>(null);

export interface HiddenBoundaryEntry {
  readonly boundaryId: string;
  readonly copyPolicy: 'exclude' | 'model';
  readonly fromPath: Path;
  readonly onMaterialize?: (payload: {
    readonly boundary: { readonly boundaryId: string };
    readonly range?: unknown;
    readonly rangeRole?: 'anchor' | 'focus';
    readonly reason: 'reveal' | 'selection';
  }) => void;
  readonly ownerPath: Path;
  readonly selectionPolicy: 'materialize' | 'model' | 'skip';
  readonly toPath: Path;
}

export interface HiddenBoundaryRegistry {
  readonly entries: Map<string, HiddenBoundaryEntry>;
  readonly register: (key: string, entry: HiddenBoundaryEntry) => Unsub;
  readonly subscribe: (listener: () => void) => Unsub;
}

export const HiddenBoundaryRegistryContext =
  /*#__PURE__*/
  createContext<HiddenBoundaryRegistry | null>(null);

export const resolveNodePath = (
  editor: Editor,
  node: ElementNode,
  nodeKey: NodeKey,
  root?: string
): Path | null =>
  nodesPath(editor, nodeKey, root) ?? nodesPath(editor, node, root) ?? null;

export const isBlockElementNode = (
  editor: Editor,
  node: Descendant
): node is ElementNode =>
  isElementNode(node) && !editor.state.schema.isInline(node.type);

export function createHiddenBoundaryRegistry(): HiddenBoundaryRegistry {
  const entries = new Map<string, HiddenBoundaryEntry>();
  const listeners = new Set<() => void>();
  return {
    entries,
    register: (key, entry) => {
      entries.set(key, entry);
      notifySetSafe(listeners);
      return () => {
        if (entries.get(key) === entry) {
          entries.delete(key);
          notifySetSafe(listeners);
        }
      };
    },
    subscribe: (listener) => subscribeSet(listeners, listener),
  };
}

export interface PlateViewRenderersContextValue extends RegistryWidgetAdapterOptions {
  readonly PlateViewComponent?: React.ComponentType<PlateViewProps>;
  readonly domSpec?: DOMSpec;
  readonly drivers?: Partial<
    Pick<
      PlateViewProps,
      'dragRuntime' | 'features' | 'highlights' | 'peerViews'
    >
  >;
  readonly renderPlaceholder?: PlateViewProps['renderPlaceholder'];
  readonly root?: string;
  readonly rootComponent?: AnyComp;
  readonly tableView?: TableViewHostLike;
  readonly unknownWidget?: PlateViewProps['unknownWidget'];
  readonly widgets?: PlateViewProps['widgets'];
}

export const PlateViewRenderersContext =
  /*#__PURE__*/
  createContext<PlateViewRenderersContextValue>({});
export const ViewAttributesContext =
  /*#__PURE__*/
  createContext<ReadonlyMap<NodeKey, Readonly<Record<string, unknown>>> | null>(
    null
  );

export interface ContentRootSlotOptions {
  readonly ariaLabel?: string;
  readonly autoFocus?: boolean;
  readonly className?: string;
  readonly id?: string;
  readonly nodeSelectionFocus?: PlateViewProps['nodeSelectionFocus'];
  readonly placeholder?: string;
  readonly readOnly?: boolean;
  readonly rootComponent?: AnyComp;
  readonly tabIndex?: number;
  readonly viewport?: ContentRootViewport;
}

export const resolveNodeSelectionFocusElement = (
  spec: PlateViewProps['nodeSelectionFocus']
): HTMLElement | null =>
  spec ? ('current' in spec ? spec.current : spec) : null;

const VIEW_FACET_KIND_SYM =
  /*#__PURE__*/
  Symbol.for('platejs.react.viewFacetKind');

const VIEW_FACET_KIND =
  /*#__PURE__*/
  new WeakMap<
    object,
    (value: any, ctx: NativeViewFacetCtx, editor?: Editor) => void
  >();

export const getViewFacetKind = (
  tok: object
):
  | ((value: any, ctx: NativeViewFacetCtx, editor?: Editor) => void)
  | undefined =>
  VIEW_FACET_KIND.get(tok) ??
  (
    tok as Record<
      symbol,
      | ((value: any, ctx: NativeViewFacetCtx, editor?: Editor) => void)
      | undefined
    >
  )[VIEW_FACET_KIND_SYM];

export const withViewFacetKind = <T extends import('../core').Facet<any, any>>(
  tok: T,
  apply: (value: any, ctx: NativeViewFacetCtx, editor?: Editor) => void
): T => {
  VIEW_FACET_KIND.set(tok, apply);
  return tok;
};

export interface NativeViewFacetCtx {
  applyStatic?: import('../dom/types').WidgetHoleHooks['applyStaticFallback'];
  attachHostRuntime?: AttachHostRuntimeFn;
  chromeRuntime?: ChromeRuntime;
  createHiddenBoundaryRegistry?: typeof createHiddenBoundaryRegistry;
  readonly dom: Record<string, NonNullable<DOMSpec['element']>>;
  readonly features: Array<ViewFeature & { readonly overlayKey?: unknown }>;
  hasNodeViewHost?: boolean;
  leaf?: DOMSpec['leaf'];
  nodeViewHost?: NodeViewHostRuntime;
  readonly widgets: Map<string, BoundWidgetConfig<any>>;
}

/** React context providing shared opt-in `ViewFeature` entries to descendant views. */
export const EditorViewFeatures =
  /*#__PURE__*/
  createContext<readonly ViewFeature[] | undefined>(undefined);
export const PortalReadOnlyContext =
  /*#__PURE__*/
  createContext(false);
export const EditorReadOnlyContext =
  /*#__PURE__*/
  createContext(false);
export const PortalContainerContext =
  /*#__PURE__*/
  createContext<HTMLElement | null>(null);

export function keepsSelectionVisibleTarget(
  target: EventTarget | null | undefined,
  editable?: HTMLElement | null
): boolean {
  if (!(target instanceof Node)) return false;
  for (
    let cur: Element | null =
      target instanceof Element ? target : target.parentElement;
    cur;
    cur = getFlatTreeParentElement(cur)
  ) {
    if (cur.hasAttribute('data-editor-keep-selection-visible')) return true;
    if (
      editable &&
      !editable.contains(cur) &&
      cur.getAttribute('data-editor') === 'true'
    ) {
      return false;
    }
  }
  return false;
}

export interface PlaceholderSlotConfig {
  readonly disableDefaultStyles?: boolean;
  readonly placeholder?: string;
  readonly renderPlaceholder?: (props: any) => React.ReactNode;
  readonly showPlaceholder: boolean;
}

/** Context value describing the rendered element, its live path, and read-only state. */
export interface ElementContextValue {
  readonly element: ElementNode;
  readonly nodeKey?: NodeKey | null;
  readonly path: Path;
  readonly root?: string;
}

/** React context exposing the enclosing element node and live path inside node views. */
export const ElementContext =
  /*#__PURE__*/
  createContext<ElementContextValue | null>(null);
export class MissingElementError extends Error {
  override readonly name = 'MissingElementError';
}
export const ElementIdentity =
  /*#__PURE__*/
  createContext<{
    readonly nodeKey?: NodeKey | null;
    readonly root?: string;
  } | null>(null);

export function ElementProvider({
  children,
  value,
}: Readonly<{
  children?: React.ReactNode;
  value: ElementContextValue;
}>): React.ReactElement {
  const { element, nodeKey, path, root } = value;
  const stable = useMemo(
    () => ({ element, nodeKey, path, root }),
    [element, nodeKey, path, root]
  );
  const identity = useMemo(() => ({ nodeKey, root }), [nodeKey, root]);
  return createElement(
    ElementContext.Provider,
    { value: stable },
    createElement(ElementIdentity.Provider, { value: identity }, children)
  );
}

export interface PortalViewDispatcher {
  readonly subscribeFocus: (listener: () => void) => Unsub;
  readonly subscribeKey: (key: NodeKey, listener: () => void) => Unsub;
  readonly subscribePath: (listener: () => void) => Unsub;
  readonly subscribeSelectionForKey: (
    key: NodeKey,
    listener: () => void
  ) => Unsub;
}

export const PortalViewDispatcherContext =
  /*#__PURE__*/
  createContext<PortalViewDispatcher | null>(null);
export const PortalPlaceholderContext =
  /*#__PURE__*/
  createContext<PlaceholderSlotConfig | undefined>(undefined);
export const ADAPTED_REGISTRY_WIDGETS =
  /*#__PURE__*/
  new WeakSet<object>();
export const TABLE_ROW_TYPES =
  /*#__PURE__*/
  new Set(['table-row', 'tableRow', 'tr']);
export const TABLE_CHILD_TYPES =
  /*#__PURE__*/
  new Set(
    'table-cell table-row tableCell tableHeader tableHeaderCell tableRow td th tr'.split(
      ' '
    )
  );
export { extractComponentDomSpec as componentDomSpec };
export const isValidReactComponent = isReactComponentLike as (
  v: unknown
) => v is AnyComp;

export interface NodeWrapperDescriptor {
  readonly component: AnyComp;
  readonly isFactory: boolean;
  readonly match?: (ctx: {
    readonly editor: Editor;
    readonly element: ElementNode;
    readonly node: ElementNode;
    readonly path: Path;
    readonly renderPath: Path;
  }) => boolean;
  readonly pluginKey: string;
}

export function collectNodeWrapperDescriptors(
  editor: Editor,
  slot: 'wrapNode' | 'wrapNodeChildren',
  readOnly = editor.state.readOnly
): readonly NodeWrapperDescriptor[] {
  const entries = facet(editor, slotFacet).get(slot);
  if (!entries?.length) return [];
  const out: NodeWrapperDescriptor[] = [];
  const seen = new Set<unknown>();
  for (const { component: raw, pluginKey } of entries) {
    if (readOnly && editOnly(editor, pluginKey, 'slots')) continue;
    const isDirect = isValidReactComponent(raw);
    const comp = isDirect
      ? raw
      : isObj(raw) && 'component' in raw
        ? raw.component
        : null;
    if (!isValidReactComponent(comp) || seen.has(comp)) continue;
    seen.add(comp);
    const match = !isDirect
      ? (raw as { match?: NodeWrapperDescriptor['match'] }).match
      : undefined;
    out.push({
      component: comp,
      isFactory: isDirect && isFunction(raw),
      ...(isFunction(match) && { match }),
      pluginKey,
    });
  }
  return out;
}

export const hasAnyNodeWrappers = (editor: Editor): boolean =>
  Boolean(
    facet(editor, slotFacet).get('wrapNode')?.length ||
    facet(editor, slotFacet).get('wrapNodeChildren')?.length
  );

export const matchesWrapperDesc = (
  d: NodeWrapperDescriptor,
  editor: Editor,
  node: ElementNode,
  path: Path
): boolean => {
  if (!d.match) return true;
  try {
    return Boolean(
      d.match({ editor, element: node, node, path, renderPath: path })
    );
  } catch {
    return false;
  }
};

export const hasMatchingNodeWrapper = (
  editor: Editor,
  el: ElementNode,
  path: Path
): boolean =>
  (['wrapNode', 'wrapNodeChildren'] as const).some((slot) =>
    collectNodeWrapperDescriptors(editor, slot).some((d) => {
      const fn =
        slot === 'wrapNodeChildren' &&
        (d.component as { readonly domSpec?: (c: any) => unknown })?.domSpec;
      if (!isFunction(fn)) return matchesWrapperDesc(d, editor, el, path);
      try {
        return fn({ editor, element: el, path }) === null;
      } catch {
        return false;
      }
    })
  );

export const StableNodeWrapperProxy = ({
  children,
  impl,
  wrapperProps,
}: Readonly<{
  children?: React.ReactNode;
  impl: (props: any) => React.ReactNode;
  wrapperProps: Record<string, unknown>;
}>): React.ReactElement | null => {
  const out = impl({ ...wrapperProps, children });
  return React.isValidElement(out)
    ? out
    : out == null
      ? null
      : createElement(React.Fragment, null, out);
};

export interface ExternalTextBridgeLike {
  readonly bindMount: (
    el: HTMLElement,
    foreignSurfaces: ForeignSurfaceRegistry,
    handle: MountedEditorHandle,
    readOnly: boolean,
    onCleanup: (fn: () => void) => void
  ) => void;
  readonly host: ExternalTextHostModuleLike;
  readonly real: {
    readonly hasEntry: (key: NodeKey) => boolean;
    readonly hasEntryAtLeafPath: (path: Path) => boolean;
    readonly refreshDecorations: () => void;
    readonly setReadOnly: (readOnly: boolean) => void;
    readonly setRuntimeDecorationReader: (
      reader: ReturnType<
        typeof import('../dom/decorations').createExternalRuntimeDecorationReader
      >
    ) => void;
  };
  readonly skipLeaf: (path: Path) => boolean;
  readonly wrap: (node: React.ReactElement) => React.ReactElement;
}
export const LazyExternalTextBridgeContext =
  /*#__PURE__*/
  createContext<ExternalTextBridgeLike | null>(null);

export const syncAttrs = (
  el: Element,
  entries: ReadonlyArray<readonly [string, string | null]>
): void => entries.forEach(([k, v]) => syncAttr(el, k, v));
export const clearAttrs = (el: Element, names: readonly string[]): void =>
  names.forEach((k) => syncAttr(el, k, null));
export const isUnknownPreservedElement = (
  editor: Editor,
  el: ElementNode
): boolean =>
  editor.state.schema.unknown === 'preserve' &&
  !editor.state.schema.nodes.has(el.type);
export const isNativeTextControlElement = (el: HTMLElement): boolean =>
  el.tagName === 'TEXTAREA' ||
  el.tagName === 'SELECT' ||
  (el.tagName === 'INPUT' &&
    /^(email|number|password|search|tel|text|url)$/.test(
      (isString((el as HTMLInputElement).type) && (el as HTMLInputElement).type
        ? (el as HTMLInputElement).type
        : 'text'
      ).toLowerCase()
    ));

export const linkWidgetContentDOM = (
  contentDOM: HTMLElement,
  restoreParent: HTMLElement
): void => {
  (contentDOM as { __edLogicalParent?: HTMLElement | null }).__edLogicalParent =
    restoreParent;
  (
    restoreParent as { __edWidgetContent?: HTMLElement | null }
  ).__edWidgetContent = contentDOM;
};

const COMPOSED_REFS =
  /*#__PURE__*/
  new WeakMap<object, WeakMap<object, (n: unknown) => (() => void) | void>>();
const isRef = (v: unknown): v is ((n: unknown) => any) | { current: unknown } =>
  isFunction(v) || (isObj(v) && 'current' in v);
const composeRefs = (
  prev: ((n: unknown) => any) | { current: unknown },
  next: ((n: unknown) => any) | { current: unknown }
) =>
  getOrInit(
    getOrInit(COMPOSED_REFS, prev, () => new WeakMap()),
    next,
    () => (n: unknown) => {
      const ra = assignRef(prev, n);
      const rb = assignRef(next, n);
      if (isFunction(ra) || isFunction(rb)) {
        return () => {
          if (isFunction(rb)) rb();
          else assignRef(next, null);
          if (isFunction(ra)) ra();
          else assignRef(prev, null);
        };
      }
      return undefined;
    }
  );

const mergeAttr = (t: Record<string, unknown>, k: string, v: unknown): void => {
  if (v === undefined) return;
  const lo = k.toLowerCase();
  if (
    !isSafeObjectKey(lo) ||
    lo === 'dangerouslysetinnerhtml' ||
    lo === 'srcdoc' ||
    (lo.startsWith('on') && !isFunction(v))
  ) {
    return;
  }
  if (k === 'className' && isString(v)) {
    t.className = mergeClassName(isString(t.className) ? t.className : '', v);
  } else if (k === 'style' && isObj(v) && !Array.isArray(v)) {
    const safe = sanitizeReactStyle(v);
    if (Object.keys(safe).length) {
      t.style = isObj(t.style) ? { ...t.style, ...safe } : safe;
    }
  } else if (k === 'ref') {
    if (!isRef(v)) return;
    t.ref = isRef(t.ref) ? composeRefs(t.ref, v) : v;
  } else if (isString(v)) {
    const safe = sanitizeUrlAttrValue(lo, v);
    if (safe !== null) t[k] = safe;
  } else t[k] = v;
};

export const mergeNodeAttrs = (t: Record<string, unknown>, extra: unknown) => {
  if (isObj(extra)) {
    for (const [k, v] of Object.entries(extra)) mergeAttr(t, k, v);
  }
};

export const applyInjectNodeProps = (
  editor: Editor,
  node: ElementNode,
  path: readonly number[],
  attrs: Record<string, unknown>,
  readOnly?: boolean
): void =>
  forEachInjectProp(
    editor.state.plugins,
    editor.state.schema,
    node,
    path,
    true,
    Boolean(readOnly || editor.state.readOnly),
    editor,
    () => attrs,
    (k, v) => {
      if (!isUnsafeReactAttr(k)) mergeAttr(attrs, k, v);
    }
  );

export function revealStaticHiddenContentDOM(
  el: HTMLElement,
  allowSpacerBlock = false
): void {
  if (el.getAttribute('data-widget-static-hidden') !== 'true') return;
  el.hidden = false;
  const prev = el.getAttribute('data-widget-static-prev-display');
  clearAttrs(el, [
    'data-widget-static-hidden',
    'data-widget-static-prev-display',
  ]);
  if (el.style.display === 'none') {
    el.style.display =
      prev ??
      (allowSpacerBlock && el.hasAttribute('data-editor-spacer')
        ? 'block'
        : 'contents');
  }
}

type SavedSel = {
  readonly anchorNode: Node;
  readonly anchorOffset: number;
  readonly focusNode: Node;
  readonly focusOffset: number;
};

export function snapshotDOMSelectionInSubtree(
  rootEl: HTMLElement,
  extraEls?: readonly HTMLElement[]
): SavedSel | null {
  const s = getDocumentSelection(rootEl.ownerDocument);
  if (!s?.rangeCount || !s.anchorNode || !s.focusNode) return null;
  const { anchorNode, anchorOffset, focusNode, focusOffset } = s;
  const hit = (el: HTMLElement) =>
    el.contains(anchorNode) || el.contains(focusNode);
  return hit(rootEl) || extraEls?.some(hit)
    ? { anchorNode, anchorOffset, focusNode, focusOffset }
    : null;
}

export function restoreDOMSelectionIfDisturbed(
  doc: Document,
  saved: SavedSel | null
): boolean {
  if (!saved?.anchorNode.isConnected || !saved.focusNode.isConnected) {
    return false;
  }
  const s = getDocumentSelection(doc);
  if (
    !s ||
    (s.rangeCount === 1 &&
      s.anchorNode === saved.anchorNode &&
      s.anchorOffset === saved.anchorOffset &&
      s.focusNode === saved.focusNode &&
      s.focusOffset === saved.focusOffset)
  ) {
    return false;
  }
  const active = doc.activeElement;
  const host = (
    saved.anchorNode.nodeType === 1
      ? (saved.anchorNode as HTMLElement)
      : saved.anchorNode.parentElement
  )?.closest?.('[data-editor="true"]');
  if (!isIdleEl(active, doc) && host && !host.contains(active)) return false;
  try {
    writeDOMSelectionPoints(
      s,
      saved.anchorNode,
      saved.anchorOffset,
      saved.focusNode,
      saved.focusOffset,
      { collapseWhenEqual: true, doc }
    );
    return true;
  } catch {
    return false;
  }
}

const SKIP_LEAF_ATTRS =
  /*#__PURE__*/
  new Set(
    'children contentEditable dangerouslySetInnerHTML data-editor-dom-sync data-editor-dom-sync-reason data-editor-leaf data-editor-node data-editor-node-key key ref style suppressContentEditableWarning'.split(
      ' '
    )
  );

export function getPathSelectionKind(
  sel: Selection | null | undefined,
  path: Path,
  root: string | undefined,
  includeAll = true
): 'node' | 'text' | undefined {
  if (
    !sel ||
    sel.kind === 'record' ||
    normalizeRoot(sel.root ?? undefined) !== normalizeRoot(root)
  ) {
    return undefined;
  }
  if (sel.kind === 'node') {
    return sel.paths.some((p) => pathEquals(p, path)) ? 'node' : undefined;
  }
  if (sel.kind === 'grid') {
    return includeAll && pathEquals(sel.tablePath, path) ? 'node' : undefined;
  }
  const covers = (a: Path, f: Path) => {
    const [s, e] = pathCompare(a, f) <= 0 ? [a, f] : [f, a];
    return (
      pathCompare(s.slice(0, path.length), path) <= 0 &&
      pathCompare(path, e.slice(0, path.length)) <= 0
    );
  };
  if (sel.kind === 'text') {
    return covers(sel.anchor.path, sel.focus.path) ? 'text' : undefined;
  }
  return includeAll &&
    sel.kind === 'multi-range' &&
    sel.ranges.some((r) => covers(r.anchor.path, r.focus.path))
    ? 'text'
    : undefined;
}

export function toLeafSpecHint(
  props: Record<string, unknown>
): DOMLeafSpecHint {
  let attrs: Record<string, string> | undefined;
  for (const [k, v] of Object.entries(props)) {
    if (
      k !== 'className' &&
      !SKIP_LEAF_ATTRS.has(k) &&
      !/^on[A-Z]/.test(k) &&
      (isString(v) || typeof v === 'number' || v === true)
    ) {
      (attrs ??= {})[k] = String(v);
    }
  }
  const className = isString(props.className)
    ? props.className.trim() || undefined
    : undefined;
  const style =
    isObj(props.style) && Object.keys(props.style).length
      ? (props.style as DOMLeafSpecHint['style'])
      : undefined;
  return {
    ...(attrs && { attrs }),
    ...(className && { className }),
    ...(style && { style }),
  };
}

export const sameHole = (
  a: WidgetHoleInfo | undefined,
  b: WidgetHoleInfo
): boolean =>
  Boolean(
    a &&
    a.key === b.key &&
    a.container === b.container &&
    a.contentDOM === b.contentDOM &&
    a.node === b.node
  );

export class WidgetErrorBoundary extends Component<
  { readonly children?: React.ReactNode },
  { readonly f: boolean }
> {
  static getDerivedStateFromError(e: unknown) {
    if (e instanceof Error && e.name === 'MissingElementError') throw e;
    return { f: true };
  }
  state = { f: false };
  render() {
    return this.state.f ? null : this.props.children;
  }
}

const WEAK_IDS =
  /*#__PURE__*/
  new WeakMap<object, number>();
let nextWeakId = 1;
export const getPortalContainerId = (obj: object): number =>
  getOrInit(WEAK_IDS, obj, () => (nextWeakId += 1));

export type PortalHoleStore = readonly [
  (key: NodeKey, fallback: WidgetHoleInfo) => WidgetHoleInfo,
  (key: NodeKey) => boolean,
  (key: NodeKey, listener: () => void) => () => void,
];

export function wrapProviders(
  ps: ReadonlyArray<
    readonly [React.Provider<any>, unknown] | false | null | undefined
  >,
  initial: React.ReactNode
): React.ReactElement {
  let out = initial;
  for (let i = ps.length - 1; i >= 0; i -= 1) {
    const e = ps[i];
    if (e) out = createElement(e[0], { value: e[1] }, out);
  }
  return out as React.ReactElement;
}
