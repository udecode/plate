/**
 * Pure, zero-import canonical engine for 3-level nested Document Tabs & Subtabs.
 * Byte-identical across MIT registry, Pro `@plate-pro/document-tabs`, and Business
 * `@plate-business/security-kernel` (enforced by SHA-256 parity tests).
 */

export const DOCUMENT_TABS_MANIFEST_ROOT = 'doc-tabs' as const;
export const DOCUMENT_TAB_ROOT_PREFIX = 'tab:' as const;
export const DOCUMENT_TAB_ELEMENT_TYPE = 'documentTab' as const;
export const DOCUMENT_TAB_MAIN_ELEMENT_TYPE = 'documentTabMain' as const;
export const DOCUMENT_TAB_CONTENT_SLOT = 'content' as const;
export const DOCUMENT_TAB_MAX_DEPTH = 3 as const;
export const DOCUMENT_TAB_MAX_COUNT = 200 as const;
export const DOCUMENT_TAB_DEFAULT_TITLE = 'Tab 1' as const;

const DOCUMENT_TAB_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export type DocumentTabLayoutMode = 'paged' | 'pageless';
export type DocumentTabPagePreset = 'a4' | 'letter';

export type DocumentTabPageSettings = Readonly<{
  margins: number;
  preset: DocumentTabPagePreset;
}>;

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

export type DocumentTabNode = DocumentTabRecord &
  Readonly<{
    children: readonly DocumentTabNode[];
  }>;

export type DocumentTabsDocumentLike = Readonly<{
  children: readonly unknown[];
  meta?: Readonly<Record<string, unknown>>;
  records?: Readonly<Record<string, unknown>>;
  roots?: Readonly<Record<string, readonly unknown[]>>;
}>;

export type DocumentTabsExtractionResult = Readonly<{
  byId: ReadonlyMap<string, DocumentTabRecord>;
  byRootKey: ReadonlyMap<string, DocumentTabRecord>;
  flat: readonly DocumentTabRecord[];
  hasManifestRoot: boolean;
  malformed: boolean;
  malformedReasons: readonly string[];
  tree: readonly DocumentTabNode[];
}>;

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

export type SplitDocumentIntoTabsOptions = Readonly<{
  includeSubheadings?: boolean;
  maxTabs?: number;
}>;

export type SplitDocumentIntoTabsPlan = Readonly<{
  mainChildren: readonly unknown[];
  manifestEntries: readonly DocumentTabManifestElement[];
  tabRoots: Readonly<Record<string, readonly unknown[]>>;
}>;

export type TabBundleFile = Readonly<{
  content: string;
  path: string;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isValidDocumentTabId(tabId: unknown): tabId is string {
  return (
    typeof tabId === 'string' &&
    !FORBIDDEN_KEYS.has(tabId) &&
    DOCUMENT_TAB_ID_RE.test(tabId)
  );
}

export function isDocumentTabRoot(root: string): boolean {
  if (root === 'main') return true;
  if (!root.startsWith(DOCUMENT_TAB_ROOT_PREFIX)) return false;

  return isValidDocumentTabId(root.slice(DOCUMENT_TAB_ROOT_PREFIX.length));
}

export function toDocumentTabRootKey(tabId: string): string {
  if (tabId === 'main') return 'main';
  if (!isValidDocumentTabId(tabId)) {
    throw new Error(`Invalid document tab id "${String(tabId)}".`);
  }

  return `${DOCUMENT_TAB_ROOT_PREFIX}${tabId}`;
}

export function parseDocumentTabIdFromRoot(root: string): string | null {
  if (root === 'main') return 'main';
  if (!root.startsWith(DOCUMENT_TAB_ROOT_PREFIX)) return null;
  const candidate = root.slice(DOCUMENT_TAB_ROOT_PREFIX.length);

  return isValidDocumentTabId(candidate) ? candidate : null;
}

export function sanitizeTabTitle(
  raw: unknown,
  fallback = 'Untitled tab'
): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.replace(/[\r\n\t]+/g, ' ').trim();

  return cleaned.length > 0 ? cleaned.slice(0, 120) : fallback;
}

export function normalizeTabIdSlug(raw: string, fallback = 'tab'): string {
  const lowered = raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 56);
  const candidate = lowered.length > 0 ? lowered : fallback;

  return isValidDocumentTabId(candidate) ? candidate : fallback;
}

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

function normalizeLayout(raw: unknown): DocumentTabLayoutMode {
  return raw === 'paged' ? 'paged' : 'pageless';
}

function normalizePageSettings(
  preset: unknown,
  margins: unknown
): DocumentTabPageSettings | undefined {
  if (preset === undefined && margins === undefined) return undefined;
  const normalizedPreset: DocumentTabPagePreset =
    preset === 'a4' ? 'a4' : 'letter';
  const normalizedMargins =
    typeof margins === 'number' &&
    Number.isFinite(margins) &&
    margins >= 0 &&
    margins <= 240
      ? margins
      : 72;

  return Object.freeze({
    margins: normalizedMargins,
    preset: normalizedPreset,
  });
}

function containsRogueTabElement(nodes: readonly unknown[]): boolean {
  for (const node of nodes) {
    if (!isRecord(node)) continue;
    if (
      node.type === DOCUMENT_TAB_ELEMENT_TYPE ||
      node.type === DOCUMENT_TAB_MAIN_ELEMENT_TYPE
    ) {
      return true;
    }
    if (
      Array.isArray(node.children) &&
      containsRogueTabElement(node.children)
    ) {
      return true;
    }
  }

  return false;
}

type RawTabEntry = {
  iconEmoji?: string;
  isMain: boolean;
  layout: DocumentTabLayoutMode;
  orderIndex: number;
  page?: DocumentTabPageSettings;
  parentTabId: string | null;
  rootKey: string;
  tabId: string;
  title: string;
};

/**
 * Parse and validate the canonical `'doc-tabs'` manifest and verify structural
 * invariants (unique tabId, canonical `childRoots.content === 'tab:' + tabId`,
 * single `documentTabMain`, depth <= 3, acyclic parent pointers, and zero rogue
 * tab elements outside `'doc-tabs'`).
 *
 * Legacy single-tab documents (`roots?.['doc-tabs'] === undefined`) synthesize
 * one implicit `'main'` tab. Documents where `'doc-tabs'` exists without a
 * `documentTabMain` entry (for example after Business redaction strips `'main'`)
 * do NOT synthesize a phantom `'main'` tab.
 */
export function extractDocumentTabs(
  document: DocumentTabsDocumentLike
): DocumentTabsExtractionResult {
  const malformedReasons: string[] = [];
  const { roots } = document;

  if (containsRogueTabElement(document.children)) {
    malformedReasons.push('Rogue documentTab element found inside main root.');
  }
  if (roots) {
    for (const [rootName, rootNodes] of Object.entries(roots)) {
      if (rootName === DOCUMENT_TABS_MANIFEST_ROOT) continue;
      if (Array.isArray(rootNodes) && containsRogueTabElement(rootNodes)) {
        malformedReasons.push(
          `Rogue documentTab element found inside root "${rootName}".`
        );
      }
    }
  }

  const hasManifestRoot =
    roots !== undefined && Object.hasOwn(roots, DOCUMENT_TABS_MANIFEST_ROOT);

  if (!hasManifestRoot) {
    if (roots) {
      for (const rootName of Object.keys(roots)) {
        if (rootName.startsWith(DOCUMENT_TAB_ROOT_PREFIX)) {
          malformedReasons.push(
            `Orphaned tab root "${rootName}" present without "doc-tabs" manifest.`
          );
        }
      }
    }
    const defaultMain: DocumentTabNode = Object.freeze({
      children: Object.freeze([]),
      index: 0,
      layout: 'pageless',
      nestingLevel: 0,
      parentTabId: null,
      rootKey: 'main',
      tabId: 'main',
      title: DOCUMENT_TAB_DEFAULT_TITLE,
    });
    const byId = new Map<string, DocumentTabRecord>([['main', defaultMain]]);
    const byRootKey = new Map<string, DocumentTabRecord>([
      ['main', defaultMain],
    ]);

    return Object.freeze({
      byId,
      byRootKey,
      flat: Object.freeze([defaultMain]),
      hasManifestRoot: false,
      malformed: malformedReasons.length > 0,
      malformedReasons: Object.freeze(malformedReasons),
      tree: Object.freeze([defaultMain]),
    });
  }

  const manifestNodes = roots[DOCUMENT_TABS_MANIFEST_ROOT];
  if (!Array.isArray(manifestNodes)) {
    malformedReasons.push('Manifest root "doc-tabs" is not an array.');

    return Object.freeze({
      byId: new Map(),
      byRootKey: new Map(),
      flat: Object.freeze([]),
      hasManifestRoot: true,
      malformed: true,
      malformedReasons: Object.freeze(malformedReasons),
      tree: Object.freeze([]),
    });
  }

  if (manifestNodes.length > DOCUMENT_TAB_MAX_COUNT) {
    malformedReasons.push(
      `Manifest exceeds maximum tab count (${DOCUMENT_TAB_MAX_COUNT}).`
    );
  }

  const rawEntries: RawTabEntry[] = [];
  const seenTabIds = new Set<string>();
  const seenRootKeys = new Set<string>();
  let mainEntryCount = 0;

  for (let i = 0; i < manifestNodes.length; i += 1) {
    const node = manifestNodes[i];
    if (!isRecord(node)) {
      malformedReasons.push(`Manifest entry [${i}] is not an object.`);
      continue;
    }

    const { type } = node;
    if (
      type !== DOCUMENT_TAB_MAIN_ELEMENT_TYPE &&
      type !== DOCUMENT_TAB_ELEMENT_TYPE
    ) {
      malformedReasons.push(
        `Manifest entry [${i}] has unsupported element type "${String(type)}".`
      );
      continue;
    }

    const isMain = type === DOCUMENT_TAB_MAIN_ELEMENT_TYPE;
    const rawTabId = node.tabId;

    if (!isValidDocumentTabId(rawTabId)) {
      malformedReasons.push(
        `Manifest entry [${i}] has invalid tabId "${String(rawTabId)}".`
      );
      continue;
    }

    if (isMain) {
      mainEntryCount += 1;
      if (mainEntryCount > 1) {
        malformedReasons.push('Duplicate documentTabMain entry in manifest.');
        continue;
      }
      if (rawTabId !== 'main') {
        malformedReasons.push(
          `documentTabMain entry must use tabId "main", received "${rawTabId}".`
        );
        continue;
      }
      if (typeof node.parentTabId === 'string' && node.parentTabId.length > 0) {
        malformedReasons.push('documentTabMain cannot specify parentTabId.');
        continue;
      }
      if (
        isRecord(node.childRoots) &&
        Object.keys(node.childRoots).length > 0
      ) {
        malformedReasons.push('documentTabMain cannot declare childRoots.');
        continue;
      }
    } else {
      if (rawTabId === 'main') {
        malformedReasons.push(
          'documentTab entry cannot use reserved tabId "main".'
        );
        continue;
      }
      const expectedRoot = toDocumentTabRootKey(rawTabId);
      const childRoots = isRecord(node.childRoots) ? node.childRoots : null;
      const boundRoot =
        childRoots && typeof childRoots[DOCUMENT_TAB_CONTENT_SLOT] === 'string'
          ? childRoots[DOCUMENT_TAB_CONTENT_SLOT]
          : null;

      if (boundRoot !== expectedRoot) {
        malformedReasons.push(
          `Tab "${rawTabId}" childRoots.content "${String(boundRoot)}" does not match expected "${expectedRoot}".`
        );
        continue;
      }
      if (
        !roots ||
        !Object.hasOwn(roots, expectedRoot) ||
        !Array.isArray(roots[expectedRoot])
      ) {
        malformedReasons.push(
          `Tab "${rawTabId}" content root "${expectedRoot}" is missing.`
        );
        continue;
      }
    }

    if (seenTabIds.has(rawTabId)) {
      malformedReasons.push(`Duplicate tabId "${rawTabId}" in manifest.`);
      continue;
    }

    const rootKey = isMain ? 'main' : toDocumentTabRootKey(rawTabId);
    if (seenRootKeys.has(rootKey)) {
      malformedReasons.push(`Duplicate rootKey "${rootKey}" in manifest.`);
      continue;
    }

    const rawParent =
      !isMain &&
      typeof node.parentTabId === 'string' &&
      node.parentTabId.length > 0
        ? node.parentTabId
        : null;

    if (rawParent !== null && !isValidDocumentTabId(rawParent)) {
      malformedReasons.push(
        `Tab "${rawTabId}" has invalid parentTabId "${String(rawParent)}".`
      );
      continue;
    }

    seenTabIds.add(rawTabId);
    seenRootKeys.add(rootKey);

    const iconEmoji =
      typeof node.iconEmoji === 'string' && node.iconEmoji.trim().length > 0
        ? node.iconEmoji.trim().slice(0, 16)
        : undefined;

    rawEntries.push({
      ...(iconEmoji !== undefined ? { iconEmoji } : {}),
      isMain,
      layout: normalizeLayout(node.layout),
      orderIndex: rawEntries.length,
      page: normalizePageSettings(node.pagePreset, node.pageMargins),
      parentTabId: rawParent,
      rootKey,
      tabId: rawTabId,
      title: sanitizeTabTitle(
        node.title,
        isMain ? DOCUMENT_TAB_DEFAULT_TITLE : `Tab ${rawEntries.length + 1}`
      ),
    });
  }

  // Verify every tab:* root in document.roots has a matching manifest entry.
  if (roots) {
    for (const rootName of Object.keys(roots)) {
      if (
        rootName.startsWith(DOCUMENT_TAB_ROOT_PREFIX) &&
        !seenRootKeys.has(rootName)
      ) {
        malformedReasons.push(
          `Orphaned tab root "${rootName}" has no manifest entry in "doc-tabs".`
        );
      }
    }
  }

  const rawById = new Map<string, RawTabEntry>();
  for (const entry of rawEntries) {
    rawById.set(entry.tabId, entry);
  }

  const validRecords = new Map<string, DocumentTabRecord>();
  const childrenByParent = new Map<string | null, RawTabEntry[]>();

  for (const entry of rawEntries) {
    let depth = 0;
    let cursor: string | null = entry.parentTabId;
    const visited = new Set<string>([entry.tabId]);
    let broken = false;

    while (cursor !== null) {
      if (visited.has(cursor)) {
        malformedReasons.push(
          `Cycle detected in parentTabId for tab "${entry.tabId}".`
        );
        broken = true;
        break;
      }
      const parent = rawById.get(cursor);
      if (!parent) {
        malformedReasons.push(
          `Tab "${entry.tabId}" references missing parentTabId "${cursor}".`
        );
        broken = true;
        break;
      }
      visited.add(cursor);
      depth += 1;
      if (depth >= DOCUMENT_TAB_MAX_DEPTH) {
        malformedReasons.push(
          `Tab "${entry.tabId}" exceeds maximum nesting depth (${DOCUMENT_TAB_MAX_DEPTH}).`
        );
        broken = true;
        break;
      }
      cursor = parent.parentTabId;
    }

    if (broken) continue;

    const bucket = childrenByParent.get(entry.parentTabId) ?? [];
    bucket.push(entry);
    childrenByParent.set(entry.parentTabId, bucket);
  }

  const flat: DocumentTabRecord[] = [];
  const byRootKey = new Map<string, DocumentTabRecord>();

  const buildNodes = (
    parentId: string | null,
    level: 0 | 1 | 2
  ): readonly DocumentTabNode[] => {
    const entries = childrenByParent.get(parentId) ?? [];
    const nodes: DocumentTabNode[] = [];

    for (let idx = 0; idx < entries.length; idx += 1) {
      const entry = entries[idx];
      if (!entry) continue;
      const record: DocumentTabRecord = Object.freeze({
        ...(entry.iconEmoji !== undefined
          ? { iconEmoji: entry.iconEmoji }
          : {}),
        index: idx,
        layout: entry.layout,
        nestingLevel: level,
        ...(entry.page !== undefined ? { page: entry.page } : {}),
        parentTabId: entry.parentTabId,
        rootKey: entry.rootKey,
        tabId: entry.tabId,
        title: entry.title,
      });
      validRecords.set(record.tabId, record);
      byRootKey.set(record.rootKey, record);
      flat.push(record);

      const childNodes =
        level < 2
          ? buildNodes(record.tabId, (level + 1) as 1 | 2)
          : Object.freeze([]);
      nodes.push(
        Object.freeze({
          ...record,
          children: childNodes,
        })
      );
    }

    return Object.freeze(nodes);
  };

  const tree = buildNodes(null, 0);

  return Object.freeze({
    byId: validRecords,
    byRootKey,
    flat: Object.freeze(flat),
    hasManifestRoot: true,
    malformed: malformedReasons.length > 0,
    malformedReasons: Object.freeze(malformedReasons),
    tree,
  });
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

/** Collect all root keys (`main` or `tab:<id>`) for `tabId` and its descendants. */
export function collectTabSubtreeRoots(
  extracted: DocumentTabsExtractionResult,
  tabId: string
): readonly string[] {
  const ids = collectTabSubtreeIds(extracted, tabId);
  const roots: string[] = [];

  for (const id of ids) {
    const rec = extracted.byId.get(id);
    if (rec) roots.push(rec.rootKey);
  }

  return Object.freeze(roots);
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

/** Build a deep-link URL pointing to a tab (and optional heading anchor). */
export function formatTabUrl(
  baseUrl: string,
  tabId: string,
  headingId?: string
): string {
  const hashSplit = baseUrl.split('#');
  const beforeHash = hashSplit[0] ?? '';
  const queryIndex = beforeHash.indexOf('?');
  const pathPart =
    queryIndex !== -1 ? beforeHash.slice(0, queryIndex) : beforeHash;
  const queryPart = queryIndex !== -1 ? beforeHash.slice(queryIndex + 1) : '';
  const params = new URLSearchParams(queryPart);
  params.set('tab', tabId);
  const hashPart = headingId ? `#heading-${encodeURIComponent(headingId)}` : '';

  return `${pathPart}?${params.toString()}${hashPart}`;
}

/**
 * Extract the `tab` query parameter from a relative or absolute URL string,
 * safely decoding percent-encoding and rejecting invalid IDs.
 */
export function parseTabIdFromUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  const hashIdx = trimmed.indexOf('#');
  const withoutHash = hashIdx !== -1 ? trimmed.slice(0, hashIdx) : trimmed;
  const queryIdx = withoutHash.indexOf('?');
  if (queryIdx === -1) return null;

  const queryString = withoutHash.slice(queryIdx + 1);
  if (!queryString) return null;

  const params = new URLSearchParams(queryString);
  const tab = params.get('tab');
  if (!tab) return null;

  let decoded = tab;
  try {
    decoded = decodeURIComponent(tab);
  } catch {
    decoded = tab;
  }

  return isValidDocumentTabId(decoded) ? decoded : null;
}

function collectTransitiveChildRoots(
  nodes: readonly unknown[],
  sourceRoots: Readonly<Record<string, readonly unknown[]>> | undefined,
  retained: Record<string, readonly unknown[]>,
  visited: Set<string>
): void {
  if (!sourceRoots) return;

  const walk = (list: readonly unknown[]): void => {
    for (const node of list) {
      if (!isRecord(node)) continue;
      if (isRecord(node.childRoots)) {
        for (const value of Object.values(node.childRoots)) {
          if (
            typeof value === 'string' &&
            !visited.has(value) &&
            value !== DOCUMENT_TABS_MANIFEST_ROOT &&
            !value.startsWith(DOCUMENT_TAB_ROOT_PREFIX) &&
            Object.hasOwn(sourceRoots, value)
          ) {
            const targetNodes = sourceRoots[value];
            if (Array.isArray(targetNodes)) {
              visited.add(value);
              retained[value] = structuredClone(targetNodes);
              walk(targetNodes);
            }
          }
        }
      }
      if (Array.isArray(node.children)) {
        walk(node.children);
      }
    }
  };

  walk(nodes);
}

/**
 * Project a single tab (`'main'` or `'tab:<id>'`) into a standalone single-root
 * document preserving any transitively owned `childRoots` (e.g. embedded boards
 * or footnotes inside that tab) while stripping `'doc-tabs'` and sibling tabs.
 */
export function projectTabDocument<TDoc extends DocumentTabsDocumentLike>(
  document: TDoc,
  tabId: string
): TDoc | null {
  const rootKey =
    tabId === 'main'
      ? 'main'
      : parseDocumentTabIdFromRoot(tabId)
        ? tabId
        : isValidDocumentTabId(tabId)
          ? toDocumentTabRootKey(tabId)
          : null;

  if (!rootKey) return null;

  const rawChildren =
    rootKey === 'main'
      ? document.children
      : document.roots && Object.hasOwn(document.roots, rootKey)
        ? document.roots[rootKey]
        : undefined;

  if (!Array.isArray(rawChildren)) return null;

  const clonedChildren = structuredClone(rawChildren);
  const retainedRoots: Record<string, readonly unknown[]> = {};
  collectTransitiveChildRoots(
    clonedChildren,
    document.roots,
    retainedRoots,
    new Set<string>()
  );

  const hasRetainedRoots = Object.keys(retainedRoots).length > 0;
  const base: Record<string, unknown> = {
    children: clonedChildren,
  };
  if (document.meta !== undefined) {
    base.meta = structuredClone(document.meta);
  }
  if (document.records !== undefined) {
    base.records = structuredClone(document.records);
  }
  if (hasRetainedRoots) {
    base.roots = retainedRoots;
  }

  return base as unknown as TDoc;
}

/** Rewrite `?tab=<id>` links inside a cloned node tree for multi-file bundles. */
export function rewriteCrossTabLinksInNodes(
  nodes: readonly unknown[],
  resolveHref: (tabId: string, originalUrl: string) => string | null
): readonly unknown[] {
  const rewriteNode = (node: unknown): unknown => {
    if (!isRecord(node)) return node;
    const next: Record<string, unknown> = { ...node };

    for (const prop of ['url', 'href'] as const) {
      const value = next[prop];
      if (typeof value === 'string') {
        // Only rewrite relative cross-tab links; never hijack external origins.
        const isExternal = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value.trim());
        const targetTabId = isExternal ? null : parseTabIdFromUrl(value);
        if (targetTabId) {
          const replacement = resolveHref(targetTabId, value);
          if (replacement !== null) {
            next[prop] = replacement;
          }
        }
      }
    }

    if (Array.isArray(next.children)) {
      next.children = next.children.map(rewriteNode);
    }

    return next;
  };

  return nodes.map(rewriteNode);
}

function readBlockPlainText(node: unknown): string {
  if (!isRecord(node)) return '';
  if (typeof node.text === 'string') return node.text;
  if (Array.isArray(node.children)) {
    return node.children.map(readBlockPlainText).join('');
  }

  return '';
}

function readHeadingLevel(node: unknown): number | null {
  if (!isRecord(node) || typeof node.type !== 'string') return null;
  if (node.type === 'heading' && typeof node.level === 'number') {
    return node.level >= 1 && node.level <= 6 ? node.level : null;
  }
  const match = /^h([1-6])$/.exec(node.type);

  return match ? Number(match[1]) : null;
}

/**
 * Deterministically split a long single-root document on H1 (and optionally H2
 * subtabs) into a valid 2-level tab plan ready for one atomic Plite update.
 */
export function planSplitDocumentIntoTabs(
  document: DocumentTabsDocumentLike,
  options?: SplitDocumentIntoTabsOptions
): SplitDocumentIntoTabsPlan {
  const includeSubheadings = options?.includeSubheadings ?? true;
  const maxTabs = Math.min(
    Math.max(2, options?.maxTabs ?? DOCUMENT_TAB_MAX_COUNT),
    DOCUMENT_TAB_MAX_COUNT
  );

  const mainBlocks: unknown[] = [];
  const manifestEntries: DocumentTabManifestElement[] = [];
  const tabRoots: Record<string, unknown[]> = {};
  const usedIds = new Set<string>(['main']);

  let activeTopTabId: string | null = null;
  let activeRootKey: string | null = null;
  let mainTitle: string = DOCUMENT_TAB_DEFAULT_TITLE;

  const ensureHeadingSection = (level: number, headingNode: unknown): void => {
    const title = sanitizeTabTitle(readBlockPlainText(headingNode), 'Section');

    // First H1 with no prior prose titles Tab 0 ('main') cleanly.
    if (
      level === 1 &&
      activeTopTabId === null &&
      mainBlocks.length === 0 &&
      Object.keys(tabRoots).length === 0
    ) {
      mainTitle = title;
      mainBlocks.push(structuredClone(headingNode));
      activeTopTabId = 'main';
      activeRootKey = 'main';

      return;
    }

    if (manifestEntries.length + 1 >= maxTabs) {
      if (activeRootKey && activeRootKey !== 'main') {
        tabRoots[activeRootKey]?.push(structuredClone(headingNode));
      } else {
        mainBlocks.push(structuredClone(headingNode));
      }

      return;
    }

    const tabId = mintUniqueTabId(title, usedIds);
    usedIds.add(tabId);
    const rootKey = toDocumentTabRootKey(tabId);
    const parentTabId =
      level === 2 && includeSubheadings && activeTopTabId
        ? activeTopTabId
        : undefined;

    if (level === 1 || !parentTabId) {
      activeTopTabId = tabId;
    }
    activeRootKey = rootKey;
    tabRoots[rootKey] = [structuredClone(headingNode)];
    manifestEntries.push({
      childRoots: { content: rootKey },
      children: [{ text: '' }],
      layout: 'pageless',
      ...(parentTabId ? { parentTabId } : {}),
      tabId,
      title,
      type: DOCUMENT_TAB_ELEMENT_TYPE,
    });
  };

  for (const block of document.children) {
    const level = readHeadingLevel(block);
    if (
      level === 1 ||
      (includeSubheadings && level === 2 && activeTopTabId !== null)
    ) {
      ensureHeadingSection(level, block);
    } else if (activeRootKey && activeRootKey !== 'main') {
      tabRoots[activeRootKey]?.push(structuredClone(block));
    } else {
      mainBlocks.push(structuredClone(block));
    }
  }

  if (mainBlocks.length === 0) {
    mainBlocks.push({ children: [{ text: '' }], type: 'paragraph' });
  }

  const finalManifest: DocumentTabManifestElement[] = [
    {
      children: [{ text: '' }],
      layout: 'pageless',
      tabId: 'main',
      title: mainTitle,
      type: DOCUMENT_TAB_MAIN_ELEMENT_TYPE,
    },
    ...manifestEntries,
  ];

  return Object.freeze({
    mainChildren: Object.freeze(mainBlocks),
    manifestEntries: Object.freeze(finalManifest),
    tabRoots: Object.freeze(tabRoots),
  });
}

/** Build a deterministic relative file path for a tab inside an exported bundle. */
export function buildTabBundlePath(
  extracted: DocumentTabsExtractionResult,
  tabId: string,
  extension: 'html' | 'md'
): string {
  const chain = resolveTabAncestry(extracted, tabId);
  if (!chain || chain.length === 0) {
    return `${normalizeTabIdSlug(tabId, 'tab')}.${extension}`;
  }
  const ordered = [...chain].reverse();
  const segments = ordered.map((id) => normalizeTabIdSlug(id, 'tab'));

  return `tabs/${segments.join('/')}.${extension}`;
}

/** Compute relative POSIX path between two bundle paths (e.g. `tabs/a.md` -> `./b.md`). */
export function relativeBundlePath(fromFile: string, toFile: string): string {
  const fromParts = fromFile.split('/').slice(0, -1);
  const toParts = toFile.split('/');
  let common = 0;

  while (
    common < fromParts.length &&
    common < toParts.length - 1 &&
    fromParts[common] === toParts[common]
  ) {
    common += 1;
  }

  const up = fromParts.slice(common).map(() => '..');
  const down = toParts.slice(common);
  const joined = [...up, ...down].join('/');

  return joined.startsWith('.') ? joined : `./${joined}`;
}

// IEEE 802.3 CRC-32 table for pure-TS zero-dependency ZIP archive packaging.
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xed_b8_83_20 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }

  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xff_ff_ff_ff;
  for (const byte of bytes) {
    crc = (CRC32_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  }

  return (crc ^ 0xff_ff_ff_ff) >>> 0;
}

function sanitizeZipPath(rawPath: string): string {
  const cleaned = rawPath
    .replace(/\\/g, '/')
    .split('/')
    .filter(
      (segment) => segment.length > 0 && segment !== '.' && segment !== '..'
    )
    .join('/');

  if (!cleaned) {
    throw new Error(`Invalid ZIP entry path "${rawPath}".`);
  }

  return cleaned;
}

/**
 * Pure-TS Web-Standard (ES2023+DOM, zero Node deps) PKZIP STORE archive builder
 * for multi-tab Markdown/HTML bundles.
 */
export function buildZipArchive(files: readonly TabBundleFile[]): Uint8Array {
  const encoder = new TextEncoder();
  const localChunks: Uint8Array[] = [];
  const centralChunks: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const safePath = sanitizeZipPath(file.path);
    const nameBytes = encoder.encode(safePath);
    const dataBytes = encoder.encode(file.content);
    const checksum = crc32(dataBytes);

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const localView = new DataView(localHeader.buffer);
    localView.setUint32(0, 0x04_03_4b_50, true);
    localView.setUint16(4, 20, true);
    // UTF-8 filename flag (bit 11) + STORE method (0).
    localView.setUint16(6, 0x08_00, true);
    localView.setUint16(8, 0, true);
    localView.setUint16(10, 0, true);
    localView.setUint16(12, 0x21, true);
    localView.setUint32(14, checksum, true);
    localView.setUint32(18, dataBytes.length, true);
    localView.setUint32(22, dataBytes.length, true);
    localView.setUint16(26, nameBytes.length, true);
    localView.setUint16(28, 0, true);
    localHeader.set(nameBytes, 30);

    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const centralView = new DataView(centralHeader.buffer);
    centralView.setUint32(0, 0x02_01_4b_50, true);
    centralView.setUint16(4, 20, true);
    centralView.setUint16(6, 20, true);
    centralView.setUint16(8, 0x08_00, true);
    centralView.setUint16(10, 0, true);
    centralView.setUint16(12, 0, true);
    centralView.setUint16(14, 0x21, true);
    centralView.setUint32(16, checksum, true);
    centralView.setUint32(20, dataBytes.length, true);
    centralView.setUint32(24, dataBytes.length, true);
    centralView.setUint16(28, nameBytes.length, true);
    centralView.setUint16(30, 0, true);
    centralView.setUint16(32, 0, true);
    centralView.setUint16(34, 0, true);
    centralView.setUint16(36, 0, true);
    centralView.setUint32(38, 0, true);
    centralView.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);

    localChunks.push(localHeader, dataBytes);
    centralChunks.push(centralHeader);
    offset += localHeader.length + dataBytes.length;
  }

  let centralSize = 0;
  for (const chunk of centralChunks) {
    centralSize += chunk.length;
  }

  const endRecord = new Uint8Array(22);
  const endView = new DataView(endRecord.buffer);
  endView.setUint32(0, 0x06_05_4b_50, true);
  endView.setUint16(4, 0, true);
  endView.setUint16(6, 0, true);
  endView.setUint16(8, files.length, true);
  endView.setUint16(10, files.length, true);
  endView.setUint32(12, centralSize, true);
  endView.setUint32(16, offset, true);
  endView.setUint16(20, 0, true);

  const totalSize = offset + centralSize + endRecord.length;
  const archive = new Uint8Array(totalSize);
  let cursor = 0;

  for (const chunk of localChunks) {
    archive.set(chunk, cursor);
    cursor += chunk.length;
  }
  for (const chunk of centralChunks) {
    archive.set(chunk, cursor);
    cursor += chunk.length;
  }
  archive.set(endRecord, cursor);

  return archive;
}
