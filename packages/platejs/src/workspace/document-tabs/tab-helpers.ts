import { isPrototypeKey } from '../values';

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
    !isPrototypeKey(tabId) &&
    DOCUMENT_TAB_ID_RE.test(tabId)
  );
}

/** Evaluates is document tab root in the workspace document tabs manifest, routing, and cascade engine. */
export function isDocumentTabRoot(root: string): boolean {
  if (root === 'main') return true;
  if (!root.startsWith(DOCUMENT_TAB_ROOT_PREFIX)) return false;

  return isValidDocumentTabId(root.slice(DOCUMENT_TAB_ROOT_PREFIX.length));
}

/** Evaluates to document tab root key in the workspace document tabs manifest, routing, and cascade engine. */
export function toDocumentTabRootKey(tabId: string): string {
  if (tabId === 'main') return 'main';
  if (!isValidDocumentTabId(tabId)) {
    throw new Error(`Invalid document tab id "${String(tabId)}".`);
  }

  return `${DOCUMENT_TAB_ROOT_PREFIX}${tabId}`;
}

/** Evaluates parse document tab id from root in the workspace document tabs manifest, routing, and cascade engine. */
export function parseDocumentTabIdFromRoot(root: string): string | null {
  if (root === 'main') return 'main';
  if (!root.startsWith(DOCUMENT_TAB_ROOT_PREFIX)) return null;
  const candidate = root.slice(DOCUMENT_TAB_ROOT_PREFIX.length);

  return isValidDocumentTabId(candidate) ? candidate : null;
}

/** Evaluates sanitize tab title in the workspace document tabs manifest, routing, and cascade engine. */
export function sanitizeTabTitle(
  raw: unknown,
  fallback = 'Untitled tab'
): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.replace(/[\r\n\t]+/g, ' ').trim();

  return cleaned.length > 0 ? cleaned.slice(0, 120) : fallback;
}

/** Evaluates normalize tab id slug in the workspace document tabs manifest, routing, and cascade engine. */
export function normalizeTabIdSlug(raw: string, fallback = 'tab'): string {
  const lowered = raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 56);
  const candidate = lowered.length > 0 ? lowered : fallback;

  return isValidDocumentTabId(candidate) ? candidate : fallback;
}

/** Evaluates mint unique tab id in the workspace document tabs manifest, routing, and cascade engine. */
export function mintUniqueTabId(
  preferred: string,
  existingIds: ReadonlySet<string>
): string {
  const base = normalizeTabIdSlug(preferred, 'tab');
  if (base !== 'main' && !existingIds.has(base)) return base;

  for (let i = 2; i < 10_000; i += 1) {
    const candidate = `${base.slice(0, 54)}-${i}`;
    if (candidate !== 'main' && !existingIds.has(candidate)) {
      return candidate;
    }
  }

  return `tab-${Date.now().toString(36)}`;
}

/**
 * Return the ancestor chain `[tabId, parentId, grandparentId]` for `tabId`, or
 * `null` if `tabId` is absent or cyclic.
 */
export function resolveTabAncestry(
  extracted: DocumentTabsExtractionResult,
  tabId: string
): readonly string[] | null {
  const start = extracted.byId.get(tabId);
  if (!start) return null;

  const chain: string[] = [start.tabId];
  const seen = new Set<string>([start.tabId]);
  let cursor = start.parentTabId;

  while (cursor !== null) {
    if (seen.has(cursor)) return null;
    const parent = extracted.byId.get(cursor);
    if (!parent) return null;
    seen.add(cursor);
    chain.push(parent.tabId);
    cursor = parent.parentTabId;
  }

  return Object.freeze(chain);
}

/** Collect `tabId` and all descendant tab IDs in pre-order. */
export function collectTabSubtreeIds(
  extracted: DocumentTabsExtractionResult,
  tabId: string
): readonly string[] {
  const result: string[] = [];

  const visit = (
    nodes: readonly DocumentTabNode[],
    capturing: boolean
  ): void => {
    for (const node of nodes) {
      const nextCapturing = capturing || node.tabId === tabId;
      if (nextCapturing) {
        result.push(node.tabId);
      }
      visit(node.children, nextCapturing);
    }
  };

  visit(extracted.tree, false);

  return Object.freeze(result);
}

function getSubtreeHeight(
  nodes: readonly DocumentTabNode[],
  tabId: string
): number | null {
  for (const node of nodes) {
    if (node.tabId === tabId) {
      const measure = (current: DocumentTabNode): number => {
        if (current.children.length === 0) return 0;
        let maxChild = 0;
        for (const child of current.children) {
          maxChild = Math.max(maxChild, 1 + measure(child));
        }

        return maxChild;
      };

      return measure(node);
    }
    const found = getSubtreeHeight(node.children, tabId);
    if (found !== null) return found;
  }

  return null;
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
  if (tabId === 'main') return false;
  if (!extracted.byId.has(tabId)) return false;

  const height = getSubtreeHeight(extracted.tree, tabId);
  if (height === null) return false;

  if (nextParentTabId === null) {
    return height < DOCUMENT_TAB_MAX_DEPTH;
  }

  const parent = extracted.byId.get(nextParentTabId);
  if (!parent) return false;

  const subtreeIds = new Set(collectTabSubtreeIds(extracted, tabId));
  if (subtreeIds.has(nextParentTabId)) return false;

  return parent.nestingLevel + 1 + height < DOCUMENT_TAB_MAX_DEPTH;
}
