import {
  cloneJson,
  isRecord,
  readBlockPlainText,
  readHeadingLevel,
} from '../../internal/engine-kit';
import {
  DOCUMENT_TABS_MANIFEST_ROOT,
  DOCUMENT_TAB_DEFAULT_TITLE,
  DOCUMENT_TAB_ELEMENT_TYPE,
  DOCUMENT_TAB_MAIN_ELEMENT_TYPE,
  DOCUMENT_TAB_MAX_COUNT,
  DOCUMENT_TAB_ROOT_PREFIX,
  type DocumentTabManifestElement,
  type DocumentTabsDocumentLike,
  isDocumentTabRoot,
  isValidDocumentTabId,
  mintUniqueTabId,
  sanitizeTabTitle,
  toDocumentTabRootKey,
} from './tab-helpers';

/** Structured split document into tabs options contract in the workspace document tabs manifest, routing, and cascade engine. */
export type SplitDocumentIntoTabsOptions = Readonly<{
  includeSubheadings?: boolean;
  maxTabs?: number;
}>;

/** Structured split document into tabs plan contract in the workspace document tabs manifest, routing, and cascade engine. */
export type SplitDocumentIntoTabsPlan = Readonly<{
  mainChildren: readonly unknown[];
  manifestEntries: readonly DocumentTabManifestElement[];
  tabRoots: Readonly<Record<string, readonly unknown[]>>;
}>;

/** Copies the roots that some nodes own, also through other roots. Other tabs are left out. */
function collectOwnedRoots(
  nodes: readonly unknown[],
  roots: Readonly<Record<string, readonly unknown[]>>
): Readonly<Record<string, readonly unknown[]>> {
  const owned = new Map<string, readonly unknown[]>();
  const walk = (list: readonly unknown[]): void => {
    for (const node of list) {
      if (!isRecord(node)) continue;
      const names = isRecord(node.childRoots)
        ? Object.values(node.childRoots)
        : [];
      for (const name of names) {
        const isWanted =
          typeof name === 'string' &&
          name !== DOCUMENT_TABS_MANIFEST_ROOT &&
          !name.startsWith(DOCUMENT_TAB_ROOT_PREFIX) &&
          !owned.has(name);
        const root = isWanted && Object.hasOwn(roots, name) && roots[name];
        if (!isWanted || !Array.isArray(root)) continue;
        owned.set(name, cloneJson(root));
        walk(root);
      }
      if (Array.isArray(node.children)) walk(node.children);
    }
  };
  walk(nodes);
  return Object.fromEntries(owned);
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
  const isRootKey = isDocumentTabRoot(tabId);
  if (!isRootKey && !isValidDocumentTabId(tabId)) return null;
  const rootKey = isRootKey ? tabId : toDocumentTabRootKey(tabId);
  const { meta, records, roots = {} } = document;
  const tabRoots: Readonly<Record<string, readonly unknown[]>> = {
    ...roots,
    main: document.children,
  };
  const nodes = Object.hasOwn(tabRoots, rootKey) && tabRoots[rootKey];
  if (!Array.isArray(nodes)) return null;
  const owned = collectOwnedRoots(nodes, roots);
  const projected: DocumentTabsDocumentLike = {
    children: cloneJson(nodes),
    ...(meta === undefined ? {} : { meta: cloneJson(meta) }),
    ...(records === undefined ? {} : { records: cloneJson(records) }),
    ...(Object.keys(owned).length > 0 ? { roots: owned } : {}),
  };
  return projected as TDoc;
}

/**
 * Deterministically split a long single-root document on H1 (and optionally H2
 * subtabs) into a valid 2-level tab plan ready for one atomic Plate update.
 */
export function planSplitDocumentIntoTabs(
  document: DocumentTabsDocumentLike,
  {
    includeSubheadings = true,
    maxTabs = DOCUMENT_TAB_MAX_COUNT,
  }: SplitDocumentIntoTabsOptions = {}
): SplitDocumentIntoTabsPlan {
  const limit = Math.min(Math.max(2, maxTabs), DOCUMENT_TAB_MAX_COUNT);
  const mainChildren: unknown[] = [];
  const entries: DocumentTabManifestElement[] = [];
  const tabRoots: Record<string, unknown[]> = {};
  const usedIds = new Set(['main']);
  let mainTitle: string = DOCUMENT_TAB_DEFAULT_TITLE;
  /** The tab of the last H1. An H2 goes below it. */
  let topTabId: string | null = null;
  let target = mainChildren;

  for (const block of document.children) {
    const level = readHeadingLevel(block);
    const isSubsection = includeSubheadings && level === 2 && topTabId !== null;
    if (level === 1 || isSubsection) {
      const title = sanitizeTabTitle(readBlockPlainText(block), 'Section');
      if (topTabId === null && mainChildren.length === 0) {
        // The main tab takes a heading that starts the document.
        mainTitle = title;
        topTabId = 'main';
      } else if (entries.length + 1 < limit) {
        const tabId = mintUniqueTabId(title, usedIds);
        const rootKey = toDocumentTabRootKey(tabId);
        usedIds.add(tabId);
        target = [];
        tabRoots[rootKey] = target;
        entries.push({
          childRoots: { content: rootKey },
          children: [{ text: '' }],
          layout: 'pageless',
          ...(isSubsection && topTabId ? { parentTabId: topTabId } : {}),
          tabId,
          title,
          type: DOCUMENT_TAB_ELEMENT_TYPE,
        });
        if (!isSubsection) topTabId = tabId;
      }
    }
    target.push(cloneJson(block));
  }
  if (mainChildren.length === 0) {
    mainChildren.push({ children: [{ text: '' }], type: 'paragraph' });
  }
  const mainEntry: DocumentTabManifestElement = {
    children: [{ text: '' }],
    layout: 'pageless',
    tabId: 'main',
    title: mainTitle,
    type: DOCUMENT_TAB_MAIN_ELEMENT_TYPE,
  };
  return Object.freeze({
    mainChildren: Object.freeze(mainChildren),
    manifestEntries: Object.freeze([mainEntry, ...entries]),
    tabRoots: Object.freeze(tabRoots),
  });
}
