import { isReserved } from '../../internal/engine-kit';

/** Constant document tabs manifest root used by the workspace document tabs manifest, routing, and cascade engine. */
export const DOCUMENT_TABS_MANIFEST_ROOT = 'doc-tabs' as const;

/** Constant document tab root prefix used by the workspace document tabs manifest, routing, and cascade engine. */
export const DOCUMENT_TAB_ROOT_PREFIX = 'tab:' as const;

/** Constant document tab element type used by the workspace document tabs manifest, routing, and cascade engine. */
export const DOCUMENT_TAB_ELEMENT_TYPE = 'documentTab' as const;

/** Constant document tab main element type used by the workspace document tabs manifest, routing, and cascade engine. */
export const DOCUMENT_TAB_MAIN_ELEMENT_TYPE = 'documentTabMain' as const;

/** Constant document tab content slot used by the workspace document tabs manifest, routing, and cascade engine. */
export const DOCUMENT_TAB_CONTENT_SLOT = 'content' as const;

/** Constant document tab max depth used by the workspace document tabs manifest, routing, and cascade engine. */
export const DOCUMENT_TAB_MAX_DEPTH = 3 as const;

/** Constant document tab max count used by the workspace document tabs manifest, routing, and cascade engine. */
export const DOCUMENT_TAB_MAX_COUNT = 200 as const;

/** Constant document tab default title used by the workspace document tabs manifest, routing, and cascade engine. */
export const DOCUMENT_TAB_DEFAULT_TITLE = 'Tab 1' as const;

const DOCUMENT_TAB_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/** Allowed document tab layout mode values ('paged' | 'pageless') in the workspace document tabs manifest, routing, and cascade engine. */
export type DocumentTabLayoutMode = 'paged' | 'pageless';

/** Allowed document tab page preset values ('a4' | 'letter') in the workspace document tabs manifest, routing, and cascade engine. */
export type DocumentTabPagePreset = 'a4' | 'letter';

/** Structured document tab page settings contract in the workspace document tabs manifest, routing, and cascade engine. */
export type DocumentTabPageSettings = Readonly<{
  margins: number;
  preset: DocumentTabPagePreset;
}>;

/** Structured document tab record contract in the workspace document tabs manifest, routing, and cascade engine. */
export type DocumentTabRecord = Readonly<{
  iconEmoji?: string;
  index: number;
  layout: DocumentTabLayoutMode;
  nestingLevel: 0 | 1 | 2;
  page?: DocumentTabPageSettings;
  parentTabId: string | null;
  rootKey: string;
  tabId: string;
  title: string;
}>;

/** Structured document tab node contract in the workspace document tabs manifest, routing, and cascade engine. */
export type DocumentTabNode = DocumentTabRecord &
  Readonly<{
    children: readonly DocumentTabNode[];
  }>;

/** Structured document tabs document like contract in the workspace document tabs manifest, routing, and cascade engine. */
export type DocumentTabsDocumentLike = Readonly<{
  children: readonly unknown[];
  meta?: Readonly<Record<string, unknown>>;
  records?: Readonly<Record<string, unknown>>;
  roots?: Readonly<Record<string, readonly unknown[]>>;
}>;

/** Structured document tabs extraction result contract in the workspace document tabs manifest, routing, and cascade engine. */
export type DocumentTabsExtractionResult = Readonly<{
  byId: ReadonlyMap<string, DocumentTabRecord>;
  byRootKey: ReadonlyMap<string, DocumentTabRecord>;
  flat: readonly DocumentTabRecord[];
  hasManifestRoot: boolean;
  malformed: boolean;
  malformedReasons: readonly string[];
  tree: readonly DocumentTabNode[];
}>;

/** Structured document tab manifest element contract in the workspace document tabs manifest, routing, and cascade engine. */
export type DocumentTabManifestElement = Readonly<{
  childRoots?: Readonly<{ content: string }>;
  children: readonly [{ text: '' }];
  iconEmoji?: string;
  layout: DocumentTabLayoutMode;
  pageMargins?: number;
  pagePreset?: DocumentTabPagePreset;
  parentTabId?: string;
  tabId: string;
  title: string;
  type:
    | typeof DOCUMENT_TAB_ELEMENT_TYPE
    | typeof DOCUMENT_TAB_MAIN_ELEMENT_TYPE;
}>;

/** Evaluates is valid document tab id in the workspace document tabs manifest, routing, and cascade engine. */
export function isValidDocumentTabId(tabId: unknown): tabId is string {
  return (
    typeof tabId === 'string' &&
    !isReserved(tabId) &&
    DOCUMENT_TAB_ID_RE.test(tabId)
  );
}

/** Evaluates is document tab root in the workspace document tabs manifest, routing, and cascade engine. */
export const isDocumentTabRoot = (root: string): boolean =>
  parseDocumentTabIdFromRoot(root) !== null;

/** Evaluates to document tab root key in the workspace document tabs manifest, routing, and cascade engine. */
export function toDocumentTabRootKey(tabId: string): string {
  if (tabId === 'main') return 'main';
  if (!isValidDocumentTabId(tabId)) {
    throw new Error(`Invalid document tab id "${String(tabId)}".`);
  }
  return DOCUMENT_TAB_ROOT_PREFIX + tabId;
}

/** Evaluates parse document tab id from root in the workspace document tabs manifest, routing, and cascade engine. */
export function parseDocumentTabIdFromRoot(root: string): string | null {
  if (root === 'main') return 'main';
  const tabId = root.slice(DOCUMENT_TAB_ROOT_PREFIX.length);
  const isTab = root.startsWith(DOCUMENT_TAB_ROOT_PREFIX);
  return isTab && isValidDocumentTabId(tabId) ? tabId : null;
}

/** Evaluates sanitize tab title in the workspace document tabs manifest, routing, and cascade engine. */
export function sanitizeTabTitle(
  raw: unknown,
  fallback = 'Untitled tab'
): string {
  if (typeof raw !== 'string') return fallback;
  const title = raw.replaceAll(/[\r\n\t]+/g, ' ').trim();
  return title.slice(0, 120) || fallback;
}

/** Evaluates normalize tab id slug in the workspace document tabs manifest, routing, and cascade engine. */
export function normalizeTabIdSlug(raw: string, fallback = 'tab'): string {
  const slug = raw
    .toLowerCase()
    .replaceAll(/[^a-z0-9_-]+/g, '-')
    .replaceAll(/^[-_]+|[-_]+$/g, '')
    .slice(0, 56);
  return isValidDocumentTabId(slug) ? slug : fallback;
}

/** Evaluates mint unique tab id in the workspace document tabs manifest, routing, and cascade engine. */
export function mintUniqueTabId(
  preferred: string,
  existingIds: ReadonlySet<string>
): string {
  const base = normalizeTabIdSlug(preferred);
  let tabId = base;
  for (let count = 2; tabId === 'main' || existingIds.has(tabId); count += 1) {
    tabId = `${base.slice(0, 54)}-${count}`;
  }
  return tabId;
}

/**
 * Return the ancestor chain `[tabId, parentId, grandparentId]` for `tabId`, or
 * `null` if `tabId` is absent or cyclic.
 */
export function resolveTabAncestry(
  extracted: DocumentTabsExtractionResult,
  tabId: string
): readonly string[] | null {
  const chain = new Set<string>();
  let current: string | null = tabId;
  while (current !== null) {
    const tab = extracted.byId.get(current);
    if (!tab || chain.has(current)) return null;
    chain.add(current);
    current = tab.parentTabId;
  }
  return Object.freeze([...chain]);
}

/** Collect `tabId` and all descendant tab IDs in pre-order. */
export function collectTabSubtreeIds(
  extracted: DocumentTabsExtractionResult,
  tabId: string
): readonly string[] {
  const collect = (
    nodes: readonly DocumentTabNode[],
    isInside: boolean
  ): string[] =>
    nodes.flatMap((node) => {
      const isWanted = isInside || node.tabId === tabId;
      const below = collect(node.children, isWanted);
      return isWanted ? [node.tabId, ...below] : below;
    });
  return Object.freeze(collect(extracted.tree, false));
}

/**
 * Verify whether `tabId` can move under `nextParentTabId` (`null` for top-level)
 * without reparenting `'main'`, creating a cycle, or exceeding 3 levels.
 */
export function canReparentTab(
  extracted: DocumentTabsExtractionResult,
  tabId: string,
  nextParentTabId: string | null
): boolean {
  const { byId } = extracted;
  const tab = byId.get(tabId);
  const parent = nextParentTabId === null ? null : byId.get(nextParentTabId);
  const subtree = collectTabSubtreeIds(extracted, tabId);
  if (tabId === 'main' || !tab || parent === undefined) return false;
  if (parent && subtree.includes(parent.tabId)) return false;
  const nextLevel = parent ? parent.nestingLevel + 1 : 0;
  const levels = subtree.map((id) => byId.get(id)?.nestingLevel ?? 0);
  const height = Math.max(...levels) - tab.nestingLevel;
  return nextLevel + height < DOCUMENT_TAB_MAX_DEPTH;
}
