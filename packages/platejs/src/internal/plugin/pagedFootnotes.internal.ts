import {
  type Editor,
  type EditorIndex,
  defineIndex,
  definePluginPoint,
  getPluginContributions,
  getViewPresentation,
} from '../../facade';

type PagedFlowFootnoteCitation = Readonly<{
  definitionKey: string;
  id?: string;
  originTextOffset?: number;
}>;

type PagedFlowMarker = Readonly<{
  kind: string;
  value: string;
}>;

type PagedFlowBlockHint = Readonly<{
  columnBreakBefore?: boolean;
  columnSpan?: 'all' | 'none';
  footnotes?: readonly PagedFlowFootnoteCitation[];
  keepLinesTogether?: boolean;
  keepWithNext?: boolean;
  layoutDependent?: boolean;
  markers?: readonly PagedFlowMarker[];
  pageBreakBefore?: boolean;
}>;

export type PagedFlowSnapshot = Readonly<{
  blocks: ReadonlyMap<string, PagedFlowBlockHint>;
  footnoteDefinitionKeys?: ReadonlySet<string>;
}>;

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
  children: WeakMap<EditorIndex<PagedFlowSnapshot>, ComposedFlowTrie>;
  index?: EditorIndex<PagedFlowSnapshot>;
};

const COMPOSED_FLOW_TRIE: ComposedFlowTrie = { children: new WeakMap() };

const getComposedPaginationFlow = (
  sources: ReadonlyArray<EditorIndex<PagedFlowSnapshot>>
): EditorIndex<PagedFlowSnapshot> => {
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
  const composed = defineIndex<PagedFlowSnapshot>('pagination.flow.composed', {
    compute: (ctx): PagedFlowSnapshot => {
      const blocks = new Map<string, PagedFlowBlockHint>();
      let footnoteDefinitionKeys: Set<string> | undefined;

      for (const source of frozenSources) {
        const snap = ctx.index(source);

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
  });

  node.index = composed;

  return composed;
};

type PagedFootnoteItem = Readonly<{
  height: number;
  id: string;
  originBlockKey: string;
}>;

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

export type PagedFootnoteRenderer = (
  props: PagedFootnoteRenderContext
) => unknown;

export const paginationFlowSource = definePluginPoint<
  EditorIndex<PagedFlowSnapshot>
>('pagination-flow-source');

export const paginationFootnotesRenderer =
  definePluginPoint<PagedFootnoteRenderer>('pagination-footnotes-renderer');

export const resolveContributedPaginationFlow = (
  editor: Editor
): EditorIndex<PagedFlowSnapshot> | undefined => {
  const sources = getPluginContributions(editor, paginationFlowSource);

  if (sources.length === 0) return undefined;
  if (sources.length === 1) return sources[0];

  return getComposedPaginationFlow(sources);
};

export const resolveContributedFootnotesRenderer = (
  editor: Editor
): PagedFootnoteRenderer | undefined =>
  getPluginContributions(editor, paginationFootnotesRenderer).at(-1);

export type ProjectedFootnoteTarget<E extends Editor = Editor> = Readonly<{
  containerEl: HTMLElement | null;
  lensEditor: E;
}>;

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

const HOST_REGISTRIES = new WeakMap<object, HostFootnoteRegistry>();
const LENS_TO_HOST = new WeakMap<object, Editor>();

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

const getHostRegistry = (editor: Editor): HostFootnoteRegistry => {
  const presentation = getViewPresentation(editor);
  let entry = HOST_REGISTRIES.get(presentation);

  if (!entry) {
    entry = {
      active: false,
      ordinalListeners: new Set(),
      ordinals: null,
      pendingFocus: null,
      targets: new Map(),
    };
    HOST_REGISTRIES.set(presentation, entry);
  }

  return entry;
};

export const setPagedFootnoteOrdinals = (
  editor: Editor,
  next: ReadonlyMap<string, number> | null
): void => {
  const registry = getHostRegistry(getPagedFootnoteHostEditor(editor));

  if (sameOrdinalMap(registry.ordinals, next)) return;
  registry.ordinals = next;
  for (const listener of registry.ordinalListeners) {
    listener();
  }
};

export const getPagedFootnoteOrdinals = (
  editor: Editor
): ReadonlyMap<string, number> | null =>
  HOST_REGISTRIES.get(getViewPresentation(getPagedFootnoteHostEditor(editor)))
    ?.ordinals ?? null;

export const subscribePagedFootnoteOrdinals = (
  editor: Editor,
  listener: () => void
): (() => void) => {
  const registry = getHostRegistry(getPagedFootnoteHostEditor(editor));

  registry.ordinalListeners.add(listener);

  return () => {
    registry.ordinalListeners.delete(listener);
  };
};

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

export const isPagedFootnoteHostActive = (editor: Editor): boolean =>
  HOST_REGISTRIES.get(getViewPresentation(editor))?.active ?? false;

export const registerPagedFootnoteHostLink = (
  lensEditor: Editor,
  hostEditor: Editor
): (() => void) => {
  const lensPresentation = getViewPresentation(lensEditor);

  LENS_TO_HOST.set(lensEditor, hostEditor);
  LENS_TO_HOST.set(lensPresentation, hostEditor);

  return () => {
    if (LENS_TO_HOST.get(lensEditor) === hostEditor) {
      LENS_TO_HOST.delete(lensEditor);
    }
    if (LENS_TO_HOST.get(lensPresentation) === hostEditor) {
      LENS_TO_HOST.delete(lensPresentation);
    }
  };
};

export const getPagedFootnoteHostEditor = <E extends Editor>(editor: E): E =>
  (LENS_TO_HOST.get(editor) ??
    LENS_TO_HOST.get(getViewPresentation(editor)) ??
    editor) as E;

export const registerProjectedFootnoteTargets = (
  hostEditor: Editor,
  lensEditor: Editor,
  definitionKeys: readonly string[],
  containerEl: HTMLElement | null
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

export const getProjectedFootnoteTarget = <E extends Editor = Editor>(
  hostEditor: Editor,
  definitionKey: string
): ProjectedFootnoteTarget<E> | undefined =>
  HOST_REGISTRIES.get(getViewPresentation(hostEditor))?.targets.get(
    definitionKey
  ) as ProjectedFootnoteTarget<E> | undefined;

export const setPendingPagedFootnoteFocus = (
  hostEditor: Editor,
  pending: PendingPagedFootnoteFocus | null
): void => {
  getHostRegistry(hostEditor).pendingFocus = pending;
};

export const getPendingPagedFootnoteFocus = (
  hostEditor: Editor,
  definitionKeys: ReadonlySet<string>
): PendingPagedFootnoteFocus | null => {
  const registry = HOST_REGISTRIES.get(getViewPresentation(hostEditor));
  const pending = registry?.pendingFocus;

  if (!pending || !definitionKeys.has(pending.definitionKey)) return null;

  return pending;
};

export const clearPendingPagedFootnoteFocus = (
  hostEditor: Editor,
  pending: PendingPagedFootnoteFocus
): void => {
  const registry = HOST_REGISTRIES.get(getViewPresentation(hostEditor));

  if (registry?.pendingFocus === pending) {
    registry.pendingFocus = null;
  }
};
