import {
  childrenGet,
  contributionFacet,
  definePluginPoint,
  type Descendant,
  type Editor,
  facet,
  nodeKey,
  type Path,
} from '../../core';
import { EDITOR_INTERNALS } from '../../core/commit-pipeline';
import { collectFootnoteIndexFromNodes, extractFootnoteRef } from './model';

// Shared paged-footnote plugin points & cross-subpath host registry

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
  pageBreakBefore?: boolean;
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
  definePluginPoint<PagedFootnoteRenderer>('pagination-footnotes-renderer');

const EMPTY_PAGED_FLOW: PagedFlowSnapshot = Object.freeze({
  blocks: new Map<string, PagedFlowBlockHint>(),
});

const sameStringSet = (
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
    Boolean(left.keepWithNext) !== Boolean(right.keepWithNext) ||
    Boolean(left.keepLinesTogether) !== Boolean(right.keepLinesTogether) ||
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
  const keepWithNext =
    existing.keepWithNext || incoming.keepWithNext ? true : undefined;
  const keepLinesTogether =
    existing.keepLinesTogether || incoming.keepLinesTogether ? true : undefined;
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
    ...(pageBreakBefore !== undefined ? { pageBreakBefore } : {}),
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

/** Resolves and composes all pagination flow sources contributed by installed plugins. */
export const resolveContributedPaginationFlow = (
  editor: Editor
): PagedFlowIndex | undefined => {
  const sources = collectPluginContributionsByPointId<PagedFlowIndex>(
    editor,
    'pagination-flow-source'
  );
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

/** Model-only footnote citation emitted by `footnotePageFlowIndex` for pagination flow budgets. */
export type FootnotePageFlowCitation = Readonly<{
  definitionKey: string;
  id: string;
}>;

/** Model-only per-block footnote flow hint emitted by `footnotePageFlowIndex`. */
export type FootnotePageFlowBlockHint = Readonly<{
  footnotes: readonly FootnotePageFlowCitation[];
}>;

/** Snapshot produced by `footnotePageFlowIndex`, structurally compatible with `PagedFlowSnapshot`. */
export type FootnotePageFlowSnapshot = Readonly<{
  blocks: ReadonlyMap<string, FootnotePageFlowBlockHint>;
  footnoteDefinitionKeys: ReadonlySet<string>;
}>;

const EMPTY_FOOTNOTE_PAGE_FLOW: FootnotePageFlowSnapshot = Object.freeze({
  blocks: new Map<string, FootnotePageFlowBlockHint>(),
  footnoteDefinitionKeys: new Set<string>(),
});

const sameFootnotePageFlow = (
  prev: FootnotePageFlowSnapshot,
  next: FootnotePageFlowSnapshot
): boolean => {
  if (prev === next) return true;
  if (
    !sameStringSet(prev.footnoteDefinitionKeys, next.footnoteDefinitionKeys)
  ) {
    return false;
  }
  if (prev.blocks.size !== next.blocks.size) return false;
  for (const [blockKey, prevHint] of prev.blocks) {
    const nextHint = next.blocks.get(blockKey);
    if (!nextHint || prevHint.footnotes.length !== nextHint.footnotes.length) {
      return false;
    }
    for (let i = 0; i < prevHint.footnotes.length; i += 1) {
      if (
        prevHint.footnotes[i].definitionKey !==
        nextHint.footnotes[i].definitionKey
      ) {
        return false;
      }
    }
  }
  return true;
};

/**
 * Reactive flow index projecting top-level footnote citations and canonical
 * root `footnoteDefinition` keys into pagination's `PageFlowSource` contract
 * without mutating stored document nodes.
 */
export const footnotePageFlowIndex: PagedFlowIndex<FootnotePageFlowSnapshot> =
  Object.freeze({
    compute: (
      ctx:
        | Editor
        | {
            readonly children: () => readonly Descendant[];
            readonly key: (at: Path | Descendant) => string | null;
          }
    ): FootnotePageFlowSnapshot => {
      const readChildren =
        'children' in ctx && typeof ctx.children === 'function'
          ? () => ctx.children()
          : () => childrenGet(ctx as Editor);
      const readKey =
        'key' in ctx && typeof ctx.key === 'function'
          ? (at: Path | Descendant) => ctx.key(at)
          : (at: Path | Descendant) => nodeKey(ctx as Editor, at);
      const children = readChildren();
      const index = collectFootnoteIndexFromNodes(children);
      if (index.definitions.length === 0) return EMPTY_FOOTNOTE_PAGE_FLOW;

      const canonicalDefKeyByRef = new Map<string, string>();
      const footnoteDefinitionKeys = new Set<string>();

      for (const [defNode, defPath] of index.definitions) {
        if (defPath.length !== 1) continue;
        const ref = extractFootnoteRef(defNode);
        if (!ref || canonicalDefKeyByRef.has(ref)) continue;
        const rawDefKey = readKey(defNode);
        if (rawDefKey === null || rawDefKey === undefined) continue;
        const defKey = String(rawDefKey);
        if (!defKey) continue;
        canonicalDefKeyByRef.set(ref, defKey);
        footnoteDefinitionKeys.add(defKey);
      }

      if (footnoteDefinitionKeys.size === 0) return EMPTY_FOOTNOTE_PAGE_FLOW;

      const citationsByBlock = new Map<string, FootnotePageFlowCitation[]>();
      const seenByBlock = new Map<string, Set<string>>();

      for (const [refNode, refPath] of index.references) {
        const ref = extractFootnoteRef(refNode);
        if (!ref) continue;
        const defKey = canonicalDefKeyByRef.get(ref);
        if (!defKey) continue;
        const topIndex = refPath[0];
        const topNode = topIndex !== undefined ? children[topIndex] : undefined;
        if (!topNode) continue;
        const rawBlockKey = readKey(topNode);
        if (rawBlockKey === null || rawBlockKey === undefined) continue;
        const blockKey = String(rawBlockKey);
        if (!blockKey || blockKey === defKey) continue;

        let seen = seenByBlock.get(blockKey);
        if (!seen) {
          seen = new Set<string>();
          seenByBlock.set(blockKey, seen);
        }
        if (seen.has(defKey)) continue;
        seen.add(defKey);

        let list = citationsByBlock.get(blockKey);
        if (!list) {
          list = [];
          citationsByBlock.set(blockKey, list);
        }
        list.push(Object.freeze({ definitionKey: defKey, id: defKey }));
      }

      const blocks = new Map<string, FootnotePageFlowBlockHint>();
      for (const [blockKey, list] of citationsByBlock) {
        blocks.set(blockKey, Object.freeze({ footnotes: Object.freeze(list) }));
      }

      return Object.freeze({ blocks, footnoteDefinitionKeys });
    },
    equals: sameFootnotePageFlow,
    name: 'footnote.pageFlow',
  });
