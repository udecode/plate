import { isRecord, readBlockPlainText, readHeadingLevel } from '../values';
import {
  DOCUMENT_TABS_MANIFEST_ROOT,
  DOCUMENT_TAB_DEFAULT_TITLE,
  DOCUMENT_TAB_ELEMENT_TYPE,
  DOCUMENT_TAB_MAIN_ELEMENT_TYPE,
  DOCUMENT_TAB_MAX_COUNT,
  DOCUMENT_TAB_ROOT_PREFIX,
  type DocumentTabManifestElement,
  type DocumentTabsDocumentLike,
  isValidDocumentTabId,
  mintUniqueTabId,
  parseDocumentTabIdFromRoot,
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

function cloneTabValue<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map((item) => cloneTabValue(item)) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = cloneTabValue(v);
  }
  return out as T;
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
              retained[value] = cloneTabValue(targetNodes);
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

  const clonedChildren = cloneTabValue(rawChildren);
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
    base.meta = cloneTabValue(document.meta);
  }
  if (document.records !== undefined) {
    base.records = cloneTabValue(document.records);
  }
  if (hasRetainedRoots) {
    base.roots = retainedRoots;
  }

  return base as unknown as TDoc;
}

/**
 * Deterministically split a long single-root document on H1 (and optionally H2
 * subtabs) into a valid 2-level tab plan ready for one atomic Plate update.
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
      mainBlocks.push(cloneTabValue(headingNode));
      activeTopTabId = 'main';
      activeRootKey = 'main';

      return;
    }

    if (manifestEntries.length + 1 >= maxTabs) {
      if (
        activeRootKey &&
        activeRootKey !== 'main' &&
        Object.hasOwn(tabRoots, activeRootKey)
      ) {
        tabRoots[activeRootKey]?.push(cloneTabValue(headingNode));
      } else {
        mainBlocks.push(cloneTabValue(headingNode));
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
    tabRoots[rootKey] = [cloneTabValue(headingNode)];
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
    } else if (
      activeRootKey &&
      activeRootKey !== 'main' &&
      Object.hasOwn(tabRoots, activeRootKey)
    ) {
      tabRoots[activeRootKey]?.push(cloneTabValue(block));
    } else {
      mainBlocks.push(cloneTabValue(block));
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
