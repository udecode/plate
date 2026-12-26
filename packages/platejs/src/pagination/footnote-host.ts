import {
  blockFlow,
  type BlockFlowSource,
  contributionFacet,
  definePluginPoint,
  type Editor,
  facet,
  isElementNode,
  type NodeKey,
} from '../core';
import { EDITOR_INTERNALS } from '../core/commit-pipeline';

/** Citation entry linking a paginated block to a footnote definition key. */
export type PagedFlowFootnoteCitation = Readonly<{
  definitionKey: string;
  id?: string;
  originTextOffset?: number;
}>;

/** Named flow marker emitted for paginated running headers or footers. */
export type PagedFlowMarker = Readonly<{
  kind: string;
  value: string;
}>;

/** Per-block pagination hint describing breaks, keep rules, and footnote citations. */
export type PagedFlowBlockHint = Readonly<{
  columnBreakBefore?: boolean;
  columnSpan?: 'all' | 'none';
  footnotes?: readonly PagedFlowFootnoteCitation[];
  keepLinesTogether?: boolean;
  keepWithNext?: boolean;
  layoutDependent?: boolean;
  markers?: readonly PagedFlowMarker[];
  pageBreakAfter?: boolean;
  pageBreakBefore?: boolean;
  widowControl?: boolean;
}>;

/** Snapshot of per-block pagination hints and known footnote definition keys. */
export type PagedFlowSnapshot = Readonly<{
  blocks: ReadonlyMap<string, PagedFlowBlockHint>;
  footnoteDefinitionKeys?: ReadonlySet<string>;
}>;

/** Index descriptor computing and comparing pagination flow snapshots. */
export type PagedFlowIndex<TSnapshot = PagedFlowSnapshot> = Readonly<{
  compute: (ctx: any, arg?: any) => TSnapshot;
  equals?: (prev: any, next: any) => boolean;
  name: string;
}>;

/** Measured footnote item scheduled for rendering on a paginated page. */
export type PagedFootnoteItem = Readonly<{
  height: number;
  id: string;
  originBlockKey: string;
}>;

/** Render context passed to a paginated page footnotes renderer. */
export type PagedFootnoteRenderContext = Readonly<{
  footnotes: readonly PagedFootnoteItem[];
  pageCount: number;
  pageIndex: number;
  rect: Readonly<{
    height: number;
    left: number;
    top: number;
    width: number;
  }>;
  sectionIndex: number;
  sectionPageIndex: number;
}>;

/** Callback rendering the projected footnotes area for one paginated page. */
export type PagedFootnoteRenderer = (
  props: PagedFootnoteRenderContext
) => unknown;

/** Projected lens editor and container element hosting a paged footnote definition. */
export type ProjectedFootnoteTarget<TEditor extends Editor = Editor> =
  Readonly<{
    containerEl: unknown;
    lensEditor: TEditor;
  }>;

/** Pending focus request waiting for a projected paged footnote to mount. */
export type PendingPagedFootnoteFocus = Readonly<{
  definitionKey: string;
  readOnly: boolean;
  ref: string;
}>;

type HostFootnoteRegistry = {
  active: boolean;
  ordinalListeners: Set<() => void>;
  ordinals: ReadonlyMap<string, number> | null;
  pendingFocus: PendingPagedFootnoteFocus | null;
  targets: Map<string, ProjectedFootnoteTarget>;
};

const HOST_FOOTNOTE_REGISTRY_SYM = Symbol.for(
  'platejs.vnext.pagedFootnotes.hostRegistry'
);
const LENS_FOOTNOTE_HOST_SYM = Symbol.for(
  'platejs.vnext.pagedFootnotes.lensHost'
);
const fallbackHostRegistries = new WeakMap<object, HostFootnoteRegistry>();
const fallbackLensToHost = new WeakMap<object, Editor>();

const readHostRegistrySlot = (
  target: object
): HostFootnoteRegistry | undefined =>
  (target as Record<symbol, HostFootnoteRegistry | undefined>)[
    HOST_FOOTNOTE_REGISTRY_SYM
  ] ?? fallbackHostRegistries.get(target);

const writeHostRegistrySlot = (
  target: object,
  entry: HostFootnoteRegistry
): void => {
  fallbackHostRegistries.set(target, entry);
  try {
    Object.defineProperty(target, HOST_FOOTNOTE_REGISTRY_SYM, {
      configurable: true,
      enumerable: false,
      value: entry,
      writable: true,
    });
  } catch {
    // Frozen or non-extensible target; WeakMap fallback remains active.
  }
};

const readLensHostSlot = (target: object): Editor | undefined =>
  (target as Record<symbol, Editor | undefined>)[LENS_FOOTNOTE_HOST_SYM] ??
  fallbackLensToHost.get(target);

const writeLensHostSlot = (target: object, host: Editor | undefined): void => {
  if (host === undefined) {
    fallbackLensToHost.delete(target);
  } else {
    fallbackLensToHost.set(target, host);
  }
  try {
    Object.defineProperty(target, LENS_FOOTNOTE_HOST_SYM, {
      configurable: true,
      enumerable: false,
      value: host,
      writable: true,
    });
  } catch {
    // Frozen or non-extensible target; WeakMap fallback remains active.
  }
};

/** Plugin extension point for contributing pagination flow hint indexes. */
export const paginationFlowSource =
  /*#__PURE__*/
  definePluginPoint<PagedFlowIndex>('pagination-flow-source');

/** Plugin extension point for contributing a paged footnotes renderer. */
export const paginationFootnotesRenderer =
  /*#__PURE__*/
  definePluginPoint<PagedFootnoteRenderer>('pagination-footnotes-renderer');

const EMPTY_PAGED_FLOW: PagedFlowSnapshot = Object.freeze({
  blocks: new Map<string, PagedFlowBlockHint>(),
});

export const sameStringSet = (
  left: ReadonlySet<string> | undefined,
  right: ReadonlySet<string> | undefined
): boolean => {
  const leftSize = left?.size ?? 0;
  const rightSize = right?.size ?? 0;
  if (leftSize !== rightSize) return false;
  if (leftSize === 0 || !left || !right) return true;
  for (const key of left) {
    if (!right.has(key)) return false;
  }
  return true;
};

const samePagedFlowBlockHint = (
  left: PagedFlowBlockHint,
  right: PagedFlowBlockHint | undefined
): boolean => {
  if (left === right) return true;
  if (!right) return false;
  if (
    Boolean(left.layoutDependent) !== Boolean(right.layoutDependent) ||
    Boolean(left.pageBreakBefore) !== Boolean(right.pageBreakBefore) ||
    Boolean(left.pageBreakAfter) !== Boolean(right.pageBreakAfter) ||
    Boolean(left.keepWithNext) !== Boolean(right.keepWithNext) ||
    Boolean(left.keepLinesTogether) !== Boolean(right.keepLinesTogether) ||
    left.widowControl !== right.widowControl ||
    Boolean(left.columnBreakBefore) !== Boolean(right.columnBreakBefore) ||
    left.columnSpan !== right.columnSpan
  ) {
    return false;
  }
  const lf = left.footnotes;
  const rf = right.footnotes;
  if ((lf?.length ?? 0) !== (rf?.length ?? 0)) return false;
  if (lf && rf) {
    for (let i = 0; i < lf.length; i += 1) {
      if (
        lf[i].definitionKey !== rf[i].definitionKey ||
        lf[i].id !== rf[i].id ||
        lf[i].originTextOffset !== rf[i].originTextOffset
      ) {
        return false;
      }
    }
  }
  const lm = left.markers;
  const rm = right.markers;
  if ((lm?.length ?? 0) !== (rm?.length ?? 0)) return false;
  if (lm && rm) {
    for (let i = 0; i < lm.length; i += 1) {
      if (lm[i].kind !== rm[i].kind || lm[i].value !== rm[i].value) {
        return false;
      }
    }
  }
  return true;
};

const samePagedFlowSnapshot = (
  prev: PagedFlowSnapshot,
  next: PagedFlowSnapshot
): boolean => {
  if (prev === next) return true;
  if (
    !sameStringSet(prev.footnoteDefinitionKeys, next.footnoteDefinitionKeys)
  ) {
    return false;
  }
  if (prev.blocks.size !== next.blocks.size) return false;
  for (const [key, prevHint] of prev.blocks) {
    if (!samePagedFlowBlockHint(prevHint, next.blocks.get(key))) {
      return false;
    }
  }
  return true;
};

const mergePagedFlowHints = (
  existing: PagedFlowBlockHint,
  incoming: PagedFlowBlockHint
): PagedFlowBlockHint => {
  let { footnotes } = existing;
  if (incoming.footnotes && incoming.footnotes.length > 0) {
    if (!footnotes || footnotes.length === 0) {
      ({ footnotes } = incoming);
    } else {
      const seen = new Set(footnotes.map((entry) => entry.definitionKey));
      const merged = [...footnotes];
      for (const entry of incoming.footnotes) {
        if (!seen.has(entry.definitionKey)) {
          seen.add(entry.definitionKey);
          merged.push(entry);
        }
      }
      footnotes = Object.freeze(merged);
    }
  }
  const markers =
    existing.markers && incoming.markers
      ? Object.freeze([...existing.markers, ...incoming.markers])
      : (incoming.markers ?? existing.markers);
  const layoutDependent =
    existing.layoutDependent || incoming.layoutDependent ? true : undefined;
  const pageBreakBefore =
    existing.pageBreakBefore || incoming.pageBreakBefore ? true : undefined;
  const pageBreakAfter =
    existing.pageBreakAfter || incoming.pageBreakAfter ? true : undefined;
  const keepWithNext =
    existing.keepWithNext || incoming.keepWithNext ? true : undefined;
  const keepLinesTogether =
    existing.keepLinesTogether || incoming.keepLinesTogether ? true : undefined;
  const widowControl =
    incoming.widowControl !== undefined
      ? incoming.widowControl
      : existing.widowControl;
  const columnBreakBefore =
    existing.columnBreakBefore || incoming.columnBreakBefore ? true : undefined;
  const columnSpan = incoming.columnSpan ?? existing.columnSpan;

  return Object.freeze({
    ...(columnBreakBefore !== undefined ? { columnBreakBefore } : {}),
    ...(columnSpan !== undefined ? { columnSpan } : {}),
    ...(footnotes !== undefined ? { footnotes } : {}),
    ...(keepLinesTogether !== undefined ? { keepLinesTogether } : {}),
    ...(keepWithNext !== undefined ? { keepWithNext } : {}),
    ...(layoutDependent !== undefined ? { layoutDependent } : {}),
    ...(markers !== undefined ? { markers } : {}),
    ...(pageBreakAfter !== undefined ? { pageBreakAfter } : {}),
    ...(pageBreakBefore !== undefined ? { pageBreakBefore } : {}),
    ...(widowControl !== undefined ? { widowControl } : {}),
  });
};

type ComposedFlowTrie = {
  children: WeakMap<PagedFlowIndex, ComposedFlowTrie>;
  index?: PagedFlowIndex;
};

const COMPOSED_FLOW_TRIE: ComposedFlowTrie = { children: new WeakMap() };

const getComposedPaginationFlow = (
  sources: readonly PagedFlowIndex[]
): PagedFlowIndex => {
  let node = COMPOSED_FLOW_TRIE;
  for (const source of sources) {
    let next = node.children.get(source);
    if (!next) {
      next = { children: new WeakMap() };
      node.children.set(source, next);
    }
    node = next;
  }
  if (node.index) return node.index;

  const frozenSources = sources.slice();
  const composed: PagedFlowIndex = Object.freeze({
    compute: (ctx: any): PagedFlowSnapshot => {
      const blocks = new Map<string, PagedFlowBlockHint>();
      let footnoteDefinitionKeys: Set<string> | undefined;

      for (const source of frozenSources) {
        const snap: PagedFlowSnapshot | undefined =
          typeof ctx?.index === 'function'
            ? ctx.index(source)
            : source.compute(ctx);
        if (!snap) continue;
        if (
          snap.footnoteDefinitionKeys &&
          snap.footnoteDefinitionKeys.size > 0
        ) {
          footnoteDefinitionKeys ??= new Set<string>();
          for (const key of snap.footnoteDefinitionKeys) {
            footnoteDefinitionKeys.add(key);
          }
        }
        for (const [blockKey, hint] of snap.blocks) {
          const existing = blocks.get(blockKey);
          blocks.set(
            blockKey,
            existing ? mergePagedFlowHints(existing, hint) : hint
          );
        }
      }

      if (blocks.size === 0 && !footnoteDefinitionKeys) {
        return EMPTY_PAGED_FLOW;
      }

      return Object.freeze({
        blocks,
        ...(footnoteDefinitionKeys ? { footnoteDefinitionKeys } : {}),
      });
    },
    equals: samePagedFlowSnapshot,
    name: 'pagination.flow.composed',
  });

  node.index = composed;
  return composed;
};

const collectPluginContributionsByPointId = <T>(
  editor: Editor,
  pointId: string
): T[] => {
  const out: T[] = [];
  for (const item of facet(editor, contributionFacet)) {
    if (item.id === pointId && item.value !== undefined) {
      out.push(item.value as T);
    }
  }
  return out;
};

const resolveBlockFlowSources = (editor: Editor): readonly BlockFlowSource[] =>
  collectPluginContributionsByPointId<BlockFlowSource>(editor, blockFlow.id);

const adaptBlockFlowSourcesToIndex = (
  sources: readonly BlockFlowSource[]
): PagedFlowIndex =>
  Object.freeze({
    compute: (ctx: any): PagedFlowSnapshot => {
      const blocks = new Map<string, PagedFlowBlockHint>();
      const docBlocks: readonly unknown[] = Array.isArray(ctx?.blocks)
        ? ctx.blocks
        : Array.isArray(ctx?.children)
          ? ctx.children
          : [];
      for (let i = 0; i < docBlocks.length; i += 1) {
        const node = docBlocks[i];
        if (!isElementNode(node)) continue;
        const el = node;
        const rawKey =
          typeof ctx?.keyOf === 'function' ? ctx.keyOf(el, i) : undefined;
        const blockKey = rawKey !== undefined ? String(rawKey) : String(i);
        const nodeKeyVal = (rawKey ?? i) as NodeKey;

        for (const source of sources) {
          const flow = source.flowOf?.(el, nodeKeyVal);
          const notes = source.notesOf?.(el, nodeKeyVal);
          if (!flow && (!notes || notes.length === 0)) continue;
          const incoming: PagedFlowBlockHint = {
            ...(flow?.columnBreakBefore ? { columnBreakBefore: true } : {}),
            ...(flow?.columnSpan !== undefined
              ? { columnSpan: flow.columnSpan }
              : {}),
            ...(flow?.keepLinesTogether ? { keepLinesTogether: true } : {}),
            ...(flow?.keepWithNext ? { keepWithNext: true } : {}),
            ...(flow?.pageBreakAfter ? { pageBreakAfter: true } : {}),
            ...(flow?.pageBreakBefore ? { pageBreakBefore: true } : {}),
            ...(flow?.widowControl !== undefined
              ? { widowControl: flow.widowControl }
              : {}),
            ...(notes && notes.length > 0
              ? {
                  footnotes: notes.map((n) => ({
                    definitionKey: n.id,
                    id: n.id,
                    originTextOffset: n.originOffset,
                  })),
                }
              : {}),
          };
          const existing = blocks.get(blockKey);
          blocks.set(
            blockKey,
            existing ? mergePagedFlowHints(existing, incoming) : incoming
          );
        }
      }
      return blocks.size === 0 ? EMPTY_PAGED_FLOW : Object.freeze({ blocks });
    },
    equals: samePagedFlowSnapshot,
    name: 'pagination.flow.blockFlow',
  });

/** Resolves and composes all pagination flow sources contributed by installed plugins. */
export const resolveContributedPaginationFlow = (
  editor: Editor
): PagedFlowIndex | undefined => {
  const sources = collectPluginContributionsByPointId<PagedFlowIndex>(
    editor,
    'pagination-flow-source'
  );
  const blockFlowSources = resolveBlockFlowSources(editor);
  if (blockFlowSources.length > 0) {
    sources.push(adaptBlockFlowSourcesToIndex(blockFlowSources));
  }
  if (sources.length === 0) return undefined;
  if (sources.length === 1) return sources[0];
  return getComposedPaginationFlow(sources);
};

/** Resolves the active paged footnotes renderer contributed by installed plugins. */
export const resolveContributedFootnotesRenderer = (
  editor: Editor
): PagedFootnoteRenderer | undefined =>
  collectPluginContributionsByPointId<PagedFootnoteRenderer>(
    editor,
    'pagination-footnotes-renderer'
  ).at(-1);

const sameOrdinalMap = (
  left: ReadonlyMap<string, number> | null,
  right: ReadonlyMap<string, number> | null
): boolean => {
  if (left === right) return true;
  if (!left || !right || left.size !== right.size) return false;
  for (const [key, value] of left) {
    if (right.get(key) !== value) return false;
  }
  return true;
};

const unwrapModelEditor = (editor: Editor): Editor => {
  let cur = editor;
  const seen = new Set<Editor>();
  while (!seen.has(cur)) {
    seen.add(cur);
    const parent = EDITOR_INTERNALS.get(cur)?.parentEditor;
    if (parent && parent !== cur) {
      cur = parent;
      continue;
    }
    const propParent = (cur as unknown as { readonly editor?: unknown }).editor;
    if (
      typeof propParent === 'object' &&
      propParent !== null &&
      propParent !== cur
    ) {
      cur = propParent as Editor;
      continue;
    }
    break;
  }
  return cur;
};

const resolveHostRegistryKey = (editor: Editor): object => {
  const host = getPagedFootnoteHostEditor(editor);
  return unwrapModelEditor(host);
};

const getHostRegistry = (editor: Editor): HostFootnoteRegistry => {
  const key = resolveHostRegistryKey(editor);
  let entry = readHostRegistrySlot(key);
  if (!entry) {
    entry = {
      active: false,
      ordinalListeners: new Set(),
      ordinals: null,
      pendingFocus: null,
      targets: new Map(),
    };
    writeHostRegistrySlot(key, entry);
  }
  return entry;
};

/** Updates the host editor's map of paged footnote ordinals and notifies listeners. */
export const setPagedFootnoteOrdinals = (
  editor: Editor,
  next: ReadonlyMap<string, number> | null
): void => {
  const registry = getHostRegistry(editor);
  if (sameOrdinalMap(registry.ordinals, next)) return;
  registry.ordinals = next;
  for (const listener of registry.ordinalListeners) {
    listener();
  }
};

/** Reads the current paged footnote ordinal map for an editor. */
export const getPagedFootnoteOrdinals = (
  editor: Editor
): ReadonlyMap<string, number> | null =>
  readHostRegistrySlot(resolveHostRegistryKey(editor))?.ordinals ?? null;

/** Subscribes to changes in the host editor's paged footnote ordinals. */
export const subscribePagedFootnoteOrdinals = (
  editor: Editor,
  listener: () => void
): (() => void) => {
  const registry = getHostRegistry(editor);
  registry.ordinalListeners.add(listener);
  return () => {
    registry.ordinalListeners.delete(listener);
  };
};

/** Marks whether a paged footnote host is currently active for an editor. */
export const setPagedFootnoteHostActive = (
  editor: Editor,
  active: boolean
): void => {
  const registry = getHostRegistry(editor);
  registry.active = active;
  if (!active) {
    registry.pendingFocus = null;
    setPagedFootnoteOrdinals(editor, null);
  }
};

/** Reports whether a paged footnote host is active for an editor. */
export const isPagedFootnoteHostActive = (editor: Editor): boolean =>
  readHostRegistrySlot(resolveHostRegistryKey(editor))?.active ?? false;

/** Links a projected footnote lens editor to its parent host editor. */
export const registerPagedFootnoteHostLink = (
  lensEditor: Editor,
  hostEditor: Editor
): (() => void) => {
  writeLensHostSlot(lensEditor, hostEditor);
  return () => {
    if (readLensHostSlot(lensEditor) === hostEditor) {
      writeLensHostSlot(lensEditor, undefined);
    }
  };
};

/** Resolves the host editor associated with a projected footnote lens editor. */
export const getPagedFootnoteHostEditor = <TEditor extends Editor>(
  editor: TEditor
): TEditor => {
  const direct = readLensHostSlot(editor);
  if (direct) return direct as TEditor;
  const parent = (editor as unknown as { readonly editor?: Editor }).editor;
  if (parent && parent !== editor) {
    const linkedParent = readLensHostSlot(parent);
    if (linkedParent) return linkedParent as TEditor;
  }
  return editor;
};

/** Registers projected footnote definition targets on the host editor registry. */
export const registerProjectedFootnoteTargets = (
  hostEditor: Editor,
  lensEditor: Editor,
  definitionKeys: readonly string[],
  containerEl: unknown
): (() => void) => {
  const registry = getHostRegistry(hostEditor);
  const target: ProjectedFootnoteTarget = { containerEl, lensEditor };
  for (const key of definitionKeys) {
    registry.targets.set(key, target);
  }
  return () => {
    for (const key of definitionKeys) {
      if (registry.targets.get(key) === target) {
        registry.targets.delete(key);
      }
    }
  };
};

/** Looks up the projected lens target for a given footnote definition key. */
export const getProjectedFootnoteTarget = <TEditor extends Editor = Editor>(
  hostEditor: Editor,
  definitionKey: string
): ProjectedFootnoteTarget<TEditor> | undefined =>
  readHostRegistrySlot(resolveHostRegistryKey(hostEditor))?.targets.get(
    definitionKey
  ) as ProjectedFootnoteTarget<TEditor> | undefined;

/** Stores a pending focus request for a projected paged footnote definition. */
export const setPendingPagedFootnoteFocus = (
  hostEditor: Editor,
  pending: PendingPagedFootnoteFocus | null
): void => {
  getHostRegistry(hostEditor).pendingFocus = pending;
};

/** Returns a pending paged footnote focus request matching the given keys. */
export const getPendingPagedFootnoteFocus = (
  hostEditor: Editor,
  definitionKeys: ReadonlySet<string>
): PendingPagedFootnoteFocus | null => {
  const pending = readHostRegistrySlot(
    resolveHostRegistryKey(hostEditor)
  )?.pendingFocus;
  if (!pending || !definitionKeys.has(pending.definitionKey)) return null;
  return pending;
};

/** Clears a matching pending paged footnote focus request from the host registry. */
export const clearPendingPagedFootnoteFocus = (
  hostEditor: Editor,
  pending: PendingPagedFootnoteFocus
): void => {
  const registry = readHostRegistrySlot(resolveHostRegistryKey(hostEditor));
  if (registry?.pendingFocus === pending) {
    registry.pendingFocus = null;
  }
};
