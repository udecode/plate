import {
  blockFlow,
  type BlockFlowSource,
  childrenGet,
  contributionFacet,
  definePluginPoint,
  type Editor,
  facet,
  isElementNode,
  type NodeKey,
  nodeKey,
} from '../core';
import { unwrapParentEditor } from '../core/commit-pipeline';

/** Footnote citation anchored to a paged block. */
export type PagedFlowFootnoteCitation = Readonly<{
  definitionKey: string;
  id?: string;
  originTextOffset?: number;
}>;
/** Running header/footer marker emitted by a paged block. */
export type PagedFlowMarker = Readonly<{ kind: string; value: string }>;
/** Pagination flow hints and citations contributed for one block. */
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
/** Immutable map of per-block pagination flow hints and footnote definition keys. */
export type PagedFlowSnapshot = Readonly<{
  blocks: ReadonlyMap<string, PagedFlowBlockHint>;
  footnoteDefinitionKeys?: ReadonlySet<string>;
}>;
/** Editor index descriptor that computes a `PagedFlowSnapshot`. */
export type PagedFlowIndex<TSnapshot = PagedFlowSnapshot> = Readonly<{
  compute: (ctx: any, arg?: any) => TSnapshot;
  equals?: (prev: any, next: any) => boolean;
  name: string;
}>;
/** Footnote entry scheduled into a page's footnote band. */
export type PagedFootnoteItem = Readonly<{
  height: number;
  id: string;
  originBlockKey: string;
}>;
/** Geometry and item context passed to a paged footnotes renderer. */
export type PagedFootnoteRenderContext = Readonly<{
  footnotes: readonly PagedFootnoteItem[];
  pageCount: number;
  pageIndex: number;
  rect: Readonly<{ height: number; left: number; top: number; width: number }>;
  sectionIndex: number;
  sectionPageIndex: number;
}>;
/** Renderer callback producing footnote UI for one laid-out page. */
export type PagedFootnoteRenderer = (
  props: PagedFootnoteRenderContext
) => unknown;
/** Mounted footnote lens editor and container element projected onto a page. */
export type ProjectedFootnoteTarget<TEditor extends Editor = Editor> =
  Readonly<{ containerEl: unknown; lensEditor: TEditor }>;
/** Queued focus request targeting a projected footnote lens after layout settles. */
export type PendingPagedFootnoteFocus = Readonly<{
  definitionKey: string;
  readOnly: boolean;
  ref: string;
}>;

type HostRegistry = {
  active: boolean;
  ordinalListeners: Set<() => void>;
  ordinals: ReadonlyMap<string, number> | null;
  pendingFocus: PendingPagedFootnoteFocus | null;
  targets: Map<string, ProjectedFootnoteTarget>;
};

const hostRegistries = new WeakMap<object, HostRegistry>();
const lensToHost = new WeakMap<object, Editor>();

/** Plugin extension point for contributing pagination flow hint indexes. */
export const paginationFlowSource =
  /*#__PURE__*/
  definePluginPoint<PagedFlowIndex>('pagination-flow-source');
/** Plugin extension point for contributing a paged footnotes renderer. */
export const paginationFootnotesRenderer =
  /*#__PURE__*/
  definePluginPoint<PagedFootnoteRenderer>('pagination-footnotes-renderer');

const EMPTY_FLOW: PagedFlowSnapshot = Object.freeze({
  blocks: new Map<string, PagedFlowBlockHint>(),
});

export const sameStringSet = (
  l: ReadonlySet<string> | undefined,
  r: ReadonlySet<string> | undefined
): boolean => {
  if ((l?.size ?? 0) !== (r?.size ?? 0)) return false;
  if (!l || !r) return true;
  for (const k of l) if (!r.has(k)) return false;
  return true;
};

const sameHint = (
  a: PagedFlowBlockHint,
  b: PagedFlowBlockHint | undefined
): boolean =>
  a === b ||
  Boolean(
    b &&
    Boolean(a.layoutDependent) === Boolean(b.layoutDependent) &&
    Boolean(a.pageBreakBefore) === Boolean(b.pageBreakBefore) &&
    Boolean(a.pageBreakAfter) === Boolean(b.pageBreakAfter) &&
    Boolean(a.keepWithNext) === Boolean(b.keepWithNext) &&
    Boolean(a.keepLinesTogether) === Boolean(b.keepLinesTogether) &&
    a.widowControl === b.widowControl &&
    Boolean(a.columnBreakBefore) === Boolean(b.columnBreakBefore) &&
    a.columnSpan === b.columnSpan &&
    (a.footnotes?.length ?? 0) === (b.footnotes?.length ?? 0) &&
    (a.markers?.length ?? 0) === (b.markers?.length ?? 0) &&
    (!a.footnotes ||
      a.footnotes.every(
        (f, i) =>
          f.definitionKey === b.footnotes?.[i]?.definitionKey &&
          f.id === b.footnotes?.[i]?.id &&
          f.originTextOffset === b.footnotes?.[i]?.originTextOffset
      )) &&
    (!a.markers ||
      a.markers.every(
        (m, i) =>
          m.kind === b.markers?.[i]?.kind && m.value === b.markers?.[i]?.value
      ))
  );

const sameSnapshot = (
  prev: PagedFlowSnapshot,
  next: PagedFlowSnapshot
): boolean => {
  if (prev === next) return true;
  if (
    !sameStringSet(prev.footnoteDefinitionKeys, next.footnoteDefinitionKeys) ||
    prev.blocks.size !== next.blocks.size
  ) {
    return false;
  }
  for (const [k, h] of prev.blocks) {
    if (!sameHint(h, next.blocks.get(k))) return false;
  }
  return true;
};

const mergeHints = (
  a: PagedFlowBlockHint,
  b: PagedFlowBlockHint
): PagedFlowBlockHint => {
  let { footnotes } = a;
  const incomingNotes = b.footnotes;
  if (incomingNotes?.length) {
    if (!footnotes?.length) footnotes = incomingNotes;
    else {
      const seen = new Set(footnotes.map((e) => e.definitionKey));
      const merged = [...footnotes];
      for (const e of incomingNotes) {
        if (!seen.has(e.definitionKey)) {
          seen.add(e.definitionKey);
          merged.push(e);
        }
      }
      footnotes = Object.freeze(merged);
    }
  }
  const markers =
    a.markers && b.markers
      ? Object.freeze([...a.markers, ...b.markers])
      : (b.markers ?? a.markers);
  return Object.freeze({
    ...(a.columnBreakBefore || b.columnBreakBefore
      ? { columnBreakBefore: true }
      : {}),
    ...((b.columnSpan ?? a.columnSpan) !== undefined
      ? { columnSpan: b.columnSpan ?? a.columnSpan }
      : {}),
    ...(footnotes ? { footnotes } : {}),
    ...(a.keepLinesTogether || b.keepLinesTogether
      ? { keepLinesTogether: true }
      : {}),
    ...(a.keepWithNext || b.keepWithNext ? { keepWithNext: true } : {}),
    ...(a.layoutDependent || b.layoutDependent
      ? { layoutDependent: true }
      : {}),
    ...(markers ? { markers } : {}),
    ...(a.pageBreakAfter || b.pageBreakAfter ? { pageBreakAfter: true } : {}),
    ...(a.pageBreakBefore || b.pageBreakBefore
      ? { pageBreakBefore: true }
      : {}),
    ...((b.widowControl ?? a.widowControl) !== undefined
      ? { widowControl: b.widowControl ?? a.widowControl }
      : {}),
  });
};

type TrieNode<K extends object> = {
  children: WeakMap<K, TrieNode<K>>;
  index?: PagedFlowIndex;
};
const COMPOSED_TRIE: TrieNode<PagedFlowIndex> = { children: new WeakMap() };
const BLOCK_FLOW_TRIE: TrieNode<BlockFlowSource> = { children: new WeakMap() };

function getOrCreateTrie<K extends object>(
  root: TrieNode<K>,
  keys: readonly K[],
  create: () => PagedFlowIndex
): PagedFlowIndex {
  let node = root;
  for (const key of keys) {
    let next = node.children.get(key);
    if (!next) {
      next = { children: new WeakMap() };
      node.children.set(key, next);
    }
    node = next;
  }
  return (node.index ??= create());
}

const getComposedFlow = (sources: readonly PagedFlowIndex[]): PagedFlowIndex =>
  getOrCreateTrie(COMPOSED_TRIE, sources, () => {
    const frozen = sources.slice();
    return Object.freeze({
      compute: (ctx: any): PagedFlowSnapshot => {
        const blocks = new Map<string, PagedFlowBlockHint>();
        let defKeys: Set<string> | undefined;
        for (const s of frozen) {
          const snap: PagedFlowSnapshot | undefined =
            typeof ctx?.index === 'function' ? ctx.index(s) : s.compute(ctx);
          if (!snap) continue;
          if (snap.footnoteDefinitionKeys?.size) {
            defKeys ??= new Set<string>();
            for (const k of snap.footnoteDefinitionKeys) defKeys.add(k);
          }
          for (const [k, h] of snap.blocks) {
            const cur = blocks.get(k);
            blocks.set(k, cur ? mergeHints(cur, h) : h);
          }
        }
        return blocks.size === 0 && !defKeys
          ? EMPTY_FLOW
          : Object.freeze({
              blocks,
              ...(defKeys ? { footnoteDefinitionKeys: defKeys } : {}),
            });
      },
      equals: sameSnapshot,
      name: 'pagination.flow.composed',
    });
  });

const adaptBlockFlowSources = (
  sources: readonly BlockFlowSource[]
): PagedFlowIndex =>
  getOrCreateTrie(BLOCK_FLOW_TRIE, sources, () => {
    const frozen = sources.slice();
    return Object.freeze({
      compute: (ctx: any): PagedFlowSnapshot => {
        const blocks = new Map<string, PagedFlowBlockHint>();
        let docBlocks: readonly unknown[] = [];
        try {
          docBlocks = ctx ? childrenGet(ctx) : [];
        } catch {
          docBlocks = Array.isArray(ctx?.blocks)
            ? ctx.blocks
            : Array.isArray(ctx?.children)
              ? ctx.children
              : [];
        }
        for (let i = 0; i < docBlocks.length; i += 1) {
          const node = docBlocks[i];
          if (!isElementNode(node)) continue;
          let rawKey: NodeKey | undefined;
          try {
            rawKey = ctx ? (nodeKey(ctx, [i]) ?? undefined) : undefined;
          } catch {
            rawKey =
              typeof ctx?.keyOf === 'function' ? ctx.keyOf(node, i) : undefined;
          }
          const bk = rawKey !== undefined ? String(rawKey) : String(i);
          const nk = (rawKey ?? String(i)) as NodeKey;
          for (const src of frozen) {
            const flow = src.flowOf?.(node, nk);
            const notes = src.notesOf?.(node, nk);
            if (!flow && !notes?.length) continue;
            const inc: PagedFlowBlockHint = {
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
              ...(notes?.length
                ? {
                    footnotes: notes.map((n) => ({
                      definitionKey: n.id,
                      id: n.id,
                      originTextOffset: n.originOffset,
                    })),
                  }
                : {}),
            };
            const cur = blocks.get(bk);
            blocks.set(bk, cur ? mergeHints(cur, inc) : inc);
          }
        }
        return blocks.size === 0 ? EMPTY_FLOW : Object.freeze({ blocks });
      },
      equals: sameSnapshot,
      name: 'pagination.flow.blockFlow',
    });
  });

const collectContributions = <T>(editor: Editor, pointId: string): T[] => {
  const out: T[] = [];
  const seen = new Set<T>();
  for (const item of facet(editor, contributionFacet)) {
    if (
      item.id === pointId &&
      item.value !== undefined &&
      !seen.has(item.value as T)
    ) {
      seen.add(item.value as T);
      out.push(item.value as T);
    }
  }
  return out;
};

/** Resolves and composes all deduplicated pagination flow sources contributed by installed plugins. */
export const resolveContributedPaginationFlow = (
  editor: Editor
): PagedFlowIndex | undefined => {
  const sources = collectContributions<PagedFlowIndex>(
    editor,
    'pagination-flow-source'
  );
  const bf = collectContributions<BlockFlowSource>(editor, blockFlow.id);
  if (bf.length > 0) sources.push(adaptBlockFlowSources(bf));
  return sources.length === 0
    ? undefined
    : sources.length === 1
      ? sources[0]
      : getComposedFlow(sources);
};

/** Resolves the active paged footnotes renderer contributed by installed plugins. */
export const resolveContributedFootnotesRenderer = (
  editor: Editor
): PagedFootnoteRenderer | undefined =>
  collectContributions<PagedFootnoteRenderer>(
    editor,
    'pagination-footnotes-renderer'
  ).at(-1);

const unwrapModelEditor = (editor: Editor): Editor => {
  let cur = editor;
  for (let i = 0; i < 16; i += 1) {
    const parent = unwrapParentEditor(cur);
    if (parent !== cur) {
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
const hostKey = (editor: Editor): object =>
  unwrapModelEditor(getPagedFootnoteHostEditor(editor));
const getRegistry = (editor: Editor): HostRegistry => {
  const k = hostKey(editor);
  let r = hostRegistries.get(k);
  if (!r) {
    r = {
      active: false,
      ordinalListeners: new Set(),
      ordinals: null,
      pendingFocus: null,
      targets: new Map(),
    };
    hostRegistries.set(k, r);
  }
  return r;
};

/** Publishes resolved footnote display ordinals for a paged host editor. */
export const setPagedFootnoteOrdinals = (
  editor: Editor,
  next: ReadonlyMap<string, number> | null
): void => {
  const reg = getRegistry(editor);
  const prev = reg.ordinals;
  if (
    prev === next ||
    (prev &&
      next &&
      prev.size === next.size &&
      Array.from(prev).every(([k, v]) => next.get(k) === v))
  ) {
    return;
  }
  reg.ordinals = next;
  for (const l of reg.ordinalListeners) l();
};

/** Returns the current footnote display ordinals for a paged host editor. */
export const getPagedFootnoteOrdinals = (
  editor: Editor
): ReadonlyMap<string, number> | null =>
  hostRegistries.get(hostKey(editor))?.ordinals ?? null;

/** Subscribes to footnote ordinal updates for a paged host editor. */
export const subscribePagedFootnoteOrdinals = (
  editor: Editor,
  listener: () => void
): (() => void) => {
  const reg = getRegistry(editor);
  reg.ordinalListeners.add(listener);
  return () => {
    reg.ordinalListeners.delete(listener);
  };
};

/** Marks whether paged footnote projection is active for a host editor. */
export const setPagedFootnoteHostActive = (
  editor: Editor,
  active: boolean
): void => {
  const reg = getRegistry(editor);
  reg.active = active;
  if (!active) {
    reg.pendingFocus = null;
    reg.targets.clear();
    setPagedFootnoteOrdinals(editor, null);
  }
};

/** Returns whether paged footnote projection is active for a host editor. */
export const isPagedFootnoteHostActive = (editor: Editor): boolean =>
  hostRegistries.get(hostKey(editor))?.active ?? false;

/** Associates a projected footnote lens editor with its owning host editor. */
export const registerPagedFootnoteHostLink = (
  lensEditor: Editor,
  hostEditor: Editor
): (() => void) => {
  lensToHost.set(lensEditor, hostEditor);
  return () => {
    if (lensToHost.get(lensEditor) === hostEditor) {
      lensToHost.delete(lensEditor);
    }
  };
};

/** Resolves the owning host editor for a footnote lens editor or returns the editor itself. */
export const getPagedFootnoteHostEditor = <TEditor extends Editor>(
  editor: TEditor
): TEditor => {
  const direct = lensToHost.get(editor);
  if (direct) return direct as TEditor;
  const parent = unwrapParentEditor(editor);
  if (parent !== editor) {
    const linked = lensToHost.get(parent);
    if (linked) return linked as TEditor;
  }
  const propParent = (editor as unknown as { readonly editor?: unknown })
    .editor;
  if (
    typeof propParent === 'object' &&
    propParent !== null &&
    propParent !== editor
  ) {
    const linked = lensToHost.get(propParent);
    if (linked) return linked as TEditor;
  }
  return editor;
};

/** Registers mounted DOM targets for projected footnote definitions on a page. */
export const registerProjectedFootnoteTargets = (
  hostEditor: Editor,
  lensEditor: Editor,
  definitionKeys: readonly string[],
  containerEl: unknown
): (() => void) => {
  const reg = getRegistry(hostEditor);
  const target: ProjectedFootnoteTarget = { containerEl, lensEditor };
  for (const k of definitionKeys) reg.targets.set(k, target);
  return () => {
    for (const k of definitionKeys) {
      if (reg.targets.get(k) === target) reg.targets.delete(k);
    }
  };
};

/** Looks up the mounted projected target for a footnote definition key. */
export const getProjectedFootnoteTarget = <TEditor extends Editor = Editor>(
  hostEditor: Editor,
  definitionKey: string
): ProjectedFootnoteTarget<TEditor> | undefined =>
  hostRegistries.get(hostKey(hostEditor))?.targets.get(definitionKey) as
    | ProjectedFootnoteTarget<TEditor>
    | undefined;

/** Queues or clears a pending footnote focus request on a host editor. */
export const setPendingPagedFootnoteFocus = (
  hostEditor: Editor,
  pending: PendingPagedFootnoteFocus | null
): void => {
  getRegistry(hostEditor).pendingFocus = pending;
};

/** Reads the pending footnote focus request if it matches one of the given definition keys. */
export const getPendingPagedFootnoteFocus = (
  hostEditor: Editor,
  definitionKeys: ReadonlySet<string>
): PendingPagedFootnoteFocus | null => {
  const p = hostRegistries.get(hostKey(hostEditor))?.pendingFocus;
  return p && definitionKeys.has(p.definitionKey) ? p : null;
};

/** Clears a pending footnote focus request if it is still the active entry. */
export const clearPendingPagedFootnoteFocus = (
  hostEditor: Editor,
  pending: PendingPagedFootnoteFocus
): void => {
  const reg = hostRegistries.get(hostKey(hostEditor));
  if (reg?.pendingFocus === pending) reg.pendingFocus = null;
};
