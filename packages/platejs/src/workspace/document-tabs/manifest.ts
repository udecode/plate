import { isRecord } from '../../internal/engine-kit';
import {
  DOCUMENT_TABS_MANIFEST_ROOT,
  DOCUMENT_TAB_CONTENT_SLOT,
  DOCUMENT_TAB_DEFAULT_TITLE,
  DOCUMENT_TAB_ELEMENT_TYPE,
  DOCUMENT_TAB_MAIN_ELEMENT_TYPE,
  DOCUMENT_TAB_MAX_COUNT,
  DOCUMENT_TAB_MAX_DEPTH,
  DOCUMENT_TAB_ROOT_PREFIX,
  type DocumentTabNode,
  type DocumentTabPageSettings,
  type DocumentTabRecord,
  type DocumentTabsDocumentLike,
  type DocumentTabsExtractionResult,
  isValidDocumentTabId,
  sanitizeTabTitle,
  toDocumentTabRootKey,
} from './tab-helpers';

/** A tab before its place in the tree is known. */
type Draft = Omit<DocumentTabRecord, 'index' | 'nestingLevel'>;
type Drafts = ReadonlyMap<string, Draft>;

const MAIN_TAB: Draft = {
  layout: 'pageless',
  parentTabId: null,
  rootKey: 'main',
  tabId: 'main',
  title: DOCUMENT_TAB_DEFAULT_TITLE,
};

function readPage(
  preset: unknown,
  margins: unknown
): DocumentTabPageSettings | undefined {
  if (preset === undefined && margins === undefined) return undefined;
  const isUsable =
    typeof margins === 'number' && margins >= 0 && margins <= 240;
  return Object.freeze({
    margins: isUsable ? margins : 72,
    preset: preset === 'a4' ? 'a4' : 'letter',
  });
}

const containsTab = (nodes: readonly unknown[]): boolean =>
  nodes.some(
    (node) =>
      isRecord(node) &&
      (node.type === DOCUMENT_TAB_ELEMENT_TYPE ||
        node.type === DOCUMENT_TAB_MAIN_ELEMENT_TYPE ||
        (Array.isArray(node.children) && containsTab(node.children)))
  );

/** Reads one entry of the manifest. Returns text that says why when the entry is not usable. */
function readEntry(
  node: unknown,
  at: number,
  roots: Readonly<Record<string, unknown>>,
  drafts: Drafts
): Draft | string {
  if (!isRecord(node)) return `Manifest entry [${at}] is not an object.`;
  const { layout, tabId, type } = node;
  const childRoots = isRecord(node.childRoots) ? node.childRoots : {};
  const parentTabId =
    (typeof node.parentTabId === 'string' && node.parentTabId) || null;
  const isMain = type === DOCUMENT_TAB_MAIN_ELEMENT_TYPE;
  if (!isMain && type !== DOCUMENT_TAB_ELEMENT_TYPE) {
    return `Manifest entry [${at}] has unsupported element type "${String(type)}".`;
  }
  if (!isValidDocumentTabId(tabId)) {
    return `Manifest entry [${at}] has invalid tabId "${String(tabId)}".`;
  }
  const rootKey = toDocumentTabRootKey(tabId);
  if (isMain) {
    if (drafts.has('main')) {
      return 'Duplicate documentTabMain entry in manifest.';
    }
    if (tabId !== 'main') {
      return `documentTabMain entry must use tabId "main", received "${tabId}".`;
    }
    if (parentTabId) return 'documentTabMain cannot specify parentTabId.';
    if (Object.keys(childRoots).length > 0) {
      return 'documentTabMain cannot declare childRoots.';
    }
  } else {
    if (tabId === 'main') {
      return 'documentTab entry cannot use reserved tabId "main".';
    }
    const slot = Object.hasOwn(childRoots, DOCUMENT_TAB_CONTENT_SLOT)
      ? childRoots[DOCUMENT_TAB_CONTENT_SLOT]
      : null;
    if (slot !== rootKey) {
      return `Tab "${tabId}" childRoots.content "${String(slot)}" does not match expected "${rootKey}".`;
    }
    if (!Object.hasOwn(roots, rootKey) || !Array.isArray(roots[rootKey])) {
      return `Tab "${tabId}" content root "${rootKey}" is missing.`;
    }
    if (drafts.has(tabId)) return `Duplicate tabId "${tabId}" in manifest.`;
    if (parentTabId && !isValidDocumentTabId(parentTabId)) {
      return `Tab "${tabId}" has invalid parentTabId "${String(parentTabId)}".`;
    }
  }

  const icon = typeof node.iconEmoji === 'string' && node.iconEmoji.trim();
  const page = readPage(node.pagePreset, node.pageMargins);
  const fallback = isMain
    ? DOCUMENT_TAB_DEFAULT_TITLE
    : `Tab ${drafts.size + 1}`;
  return {
    ...(icon ? { iconEmoji: icon.slice(0, 16) } : {}),
    layout: layout === 'paged' ? 'paged' : 'pageless',
    ...(page ? { page } : {}),
    parentTabId,
    rootKey,
    tabId,
    title: sanitizeTabTitle(node.title, fallback),
  };
}

/** Why a tab has no place in the tree, or null when its parents lead to the top. */
function checkParents(tab: Draft, drafts: Drafts): string | null {
  const seen = new Set([tab.tabId]);
  let { parentTabId } = tab;
  while (parentTabId !== null) {
    if (seen.has(parentTabId)) {
      return `Cycle detected in parentTabId for tab "${tab.tabId}".`;
    }
    const parent = drafts.get(parentTabId);
    if (!parent) {
      return `Tab "${tab.tabId}" references missing parentTabId "${parentTabId}".`;
    }
    seen.add(parentTabId);
    if (seen.size > DOCUMENT_TAB_MAX_DEPTH) {
      return `Tab "${tab.tabId}" exceeds maximum nesting depth (${DOCUMENT_TAB_MAX_DEPTH}).`;
    }
    ({ parentTabId } = parent);
  }
  return null;
}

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
export function extractDocumentTabs({
  children,
  roots = {},
}: DocumentTabsDocumentLike): DocumentTabsExtractionResult {
  const reasons: string[] = [];
  const hasManifestRoot = Object.hasOwn(roots, DOCUMENT_TABS_MANIFEST_ROOT);
  const manifest: unknown = Object.hasOwn(roots, DOCUMENT_TABS_MANIFEST_ROOT)
    ? roots[DOCUMENT_TABS_MANIFEST_ROOT]
    : [];
  if (containsTab(children)) {
    reasons.push('Rogue documentTab element found inside main root.');
  }
  for (const [name, nodes] of Object.entries(roots)) {
    const isContent = name !== DOCUMENT_TABS_MANIFEST_ROOT;
    if (isContent && Array.isArray(nodes) && containsTab(nodes)) {
      reasons.push(`Rogue documentTab element found inside root "${name}".`);
    }
  }

  const drafts = new Map<string, Draft>();
  if (!hasManifestRoot) drafts.set('main', MAIN_TAB);
  if (!Array.isArray(manifest)) {
    reasons.push('Manifest root "doc-tabs" is not an array.');
  } else if (manifest.length > DOCUMENT_TAB_MAX_COUNT) {
    reasons.push(
      `Manifest exceeds maximum tab count (${DOCUMENT_TAB_MAX_COUNT}).`
    );
  }
  const entries: readonly unknown[] = Array.isArray(manifest) ? manifest : [];
  for (const [at, node] of entries.entries()) {
    const entry = readEntry(node, at, roots, drafts);
    if (typeof entry === 'string') reasons.push(entry);
    else drafts.set(entry.tabId, entry);
  }
  const rootKeys = new Set(Array.from(drafts.values(), (tab) => tab.rootKey));
  for (const name of Object.keys(roots)) {
    if (!name.startsWith(DOCUMENT_TAB_ROOT_PREFIX) || rootKeys.has(name)) {
      continue;
    }
    const problem = hasManifestRoot
      ? 'has no manifest entry in "doc-tabs"'
      : 'present without "doc-tabs" manifest';
    reasons.push(`Orphaned tab root "${name}" ${problem}.`);
  }

  const draftsByParent = new Map<string | null, Draft[]>();
  for (const tab of drafts.values()) {
    const problem = checkParents(tab, drafts);
    if (problem) {
      reasons.push(problem);
      continue;
    }
    const siblings = draftsByParent.get(tab.parentTabId) ?? [];
    siblings.push(tab);
    draftsByParent.set(tab.parentTabId, siblings);
  }
  const flat: DocumentTabRecord[] = [];
  const build = (
    parentTabId: string | null,
    level: number
  ): readonly DocumentTabNode[] =>
    Object.freeze(
      (draftsByParent.get(parentTabId) ?? []).map((draft, index) => {
        // `checkParents` keeps the depth below 3.
        const nestingLevel = level as DocumentTabRecord['nestingLevel'];
        const tab = Object.freeze({ ...draft, index, nestingLevel });
        flat.push(tab);
        return Object.freeze({ ...tab, children: build(tab.tabId, level + 1) });
      })
    );
  const tree = build(null, 0);

  return Object.freeze({
    byId: new Map(flat.map((tab) => [tab.tabId, tab])),
    byRootKey: new Map(flat.map((tab) => [tab.rootKey, tab])),
    flat: Object.freeze(flat),
    hasManifestRoot,
    malformed: reasons.length > 0,
    malformedReasons: Object.freeze(reasons),
    tree,
  });
}
