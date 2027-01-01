import {
  type Editor,
  type ElementNode,
  hasPlugin,
  isElementNode,
  type Json,
  type NodeJSON,
  ParagraphPlugin,
  point,
  type Point,
  rootsCreate,
  rootsDelete,
  rootsReplace,
  schemaContribution,
  type Span,
  type Transaction,
  valueOf,
  definePlugin,
  type DocumentJSON,
  HeadingPlugin,
  widthOf,
} from 'platejs';
import type { DocxComment, DocxReviewProposalRecord } from 'platejs/docx';
import {
  canReparentTab,
  collectTabSubtreeIds,
  DOCUMENT_TAB_CONTENT_SLOT,
  DOCUMENT_TAB_DEFAULT_TITLE,
  DOCUMENT_TAB_ELEMENT_TYPE,
  DOCUMENT_TAB_MAIN_ELEMENT_TYPE,
  DOCUMENT_TAB_MAX_COUNT,
  DOCUMENT_TABS_MANIFEST_ROOT,
  type DocumentTabLayoutMode,
  type DocumentTabManifestElement,
  type DocumentTabPagePreset,
  type DocumentTabPageSettings,
  type DocumentTabRecord,
  type DocumentTabsExtractionResult,
  extractDocumentTabs,
  isValidDocumentTabId,
  mintUniqueTabId,
  planSplitDocumentIntoTabs,
  projectTabDocument,
  sanitizeTabTitle,
  type SplitDocumentIntoTabsOptions,
  toDocumentTabRootKey,
} from 'platejs/labs/workspace/document-tabs';

const isLayoutMode = (value: unknown): value is DocumentTabLayoutMode =>
  value === 'paged' || value === 'pageless';

const isPagePreset = (value: unknown): value is DocumentTabPagePreset =>
  value === 'a4' || value === 'letter';

const isPageMargins = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isFinite(value) &&
  value >= 0 &&
  value <= 240;

const isTabId = (value: unknown): value is string =>
  isValidDocumentTabId(value);

/**
 * Server-safe void manifest element for Tab 0 (`main`) metadata inside the
 * closed-schema `'doc-tabs'` root. `blockContent: false` prevents manifest
 * nodes from entering `'main'` or `'tab:*'` content roots.
 */
export const BaseDocumentTabMainPlugin = definePlugin({
  key: 'documentTabMain',
  build() {
    return [
      schemaContribution(
        {
          element: {
            group: 'documentTabManifest',
            properties: {
              iconEmoji: { kind: 'string' },
              layout: { kind: 'string', validate: isLayoutMode },
              pageMargins: { kind: 'number', validate: isPageMargins },
              pagePreset: { kind: 'string', validate: isPagePreset },
              tabId: {
                kind: 'string',
                required: true,
                validate: (value): value is 'main' => value === 'main',
              },
              title: { kind: 'string', required: true },
            },
            type: DOCUMENT_TAB_MAIN_ELEMENT_TYPE,
            void: true,
          },
        },
        'documentTabMain'
      ),
    ];
  },
});

/**
 * Server-safe void manifest element for secondary tabs and subtabs (`tab:<id>`)
 * inside the closed-schema `'doc-tabs'` named root. Each element exclusively
 * owns one `content` root (`tab:<tabId>`) validated against normal block content.
 */
export const BaseDocumentTabPlugin = definePlugin({
  key: 'documentTab',
  requires: [ParagraphPlugin, BaseDocumentTabMainPlugin],
  build() {
    return [
      schemaContribution(
        {
          element: {
            group: 'documentTabManifest',
            properties: {
              iconEmoji: { kind: 'string' },
              layout: { kind: 'string', validate: isLayoutMode },
              pageMargins: { kind: 'number', validate: isPageMargins },
              pagePreset: { kind: 'string', validate: isPagePreset },
              parentTabId: { kind: 'string', validate: isTabId },
              tabId: {
                kind: 'string',
                required: true,
                validate: (value): value is string =>
                  isValidDocumentTabId(value) && value !== 'main',
              },
              title: { kind: 'string', required: true },
            },
            type: DOCUMENT_TAB_ELEMENT_TYPE,
            void: true,
          },
          roots: {
            [DOCUMENT_TABS_MANIFEST_ROOT]: `(${DOCUMENT_TAB_MAIN_ELEMENT_TYPE}|${DOCUMENT_TAB_ELEMENT_TYPE})*`,
          },
        },
        'documentTab'
      ),
    ];
  },
});

/** Server-safe base kit enabling multi-root Document Tabs in any Plate editor. */
export const BaseDocumentTabsKit = [
  BaseDocumentTabMainPlugin,
  BaseDocumentTabPlugin,
];

function cloneNodesForDuplicate(
  nodes: readonly NodeJSON[],
  allRoots: Readonly<Record<string, readonly NodeJSON[]>> | undefined,
  existingRootNames: Set<string>,
  extraRoots: Record<string, readonly NodeJSON[]>
): readonly NodeJSON[] {
  const clone = (node: NodeJSON): NodeJSON => {
    if ('text' in node) return { ...node };
    const {
      childRoots: rawChildRoots,
      id: _id,
      ...rest
    } = node as ElementNode & {
      childRoots?: Readonly<Record<string, string>>;
      id?: string;
    };

    let nextChildRoots: Record<string, string> | undefined;
    if (
      rawChildRoots &&
      typeof rawChildRoots === 'object' &&
      !Array.isArray(rawChildRoots)
    ) {
      nextChildRoots = {};
      for (const [slot, rootName] of Object.entries(rawChildRoots)) {
        if (typeof rootName !== 'string' || !rootName) continue;
        let idx = 1;
        let freshName = `${rootName}-copy`;
        while (existingRootNames.has(freshName)) {
          idx += 1;
          freshName = `${rootName}-copy-${idx}`;
        }
        existingRootNames.add(freshName);
        nextChildRoots[slot] = freshName;
        const ownedNodes = allRoots?.[rootName];
        if (Array.isArray(ownedNodes)) {
          extraRoots[freshName] = cloneNodesForDuplicate(
            ownedNodes,
            allRoots,
            existingRootNames,
            extraRoots
          );
        }
      }
    }

    return {
      ...rest,
      ...(nextChildRoots ? { childRoots: nextChildRoots } : {}),
      children: node.children.map(clone),
    };
  };

  return nodes.map(clone);
}

function buildDefaultMainEntry(): DocumentTabManifestElement {
  return {
    children: [{ text: '' }],
    layout: 'pageless',
    tabId: 'main',
    title: DOCUMENT_TAB_DEFAULT_TITLE,
    type: DOCUMENT_TAB_MAIN_ELEMENT_TYPE,
  };
}

function readManifestFromDocument(
  document: DocumentJSON
): DocumentTabManifestElement[] {
  const existing = document.roots?.[DOCUMENT_TABS_MANIFEST_ROOT];
  if (Array.isArray(existing) && existing.length > 0) {
    return structuredClone(existing) as DocumentTabManifestElement[];
  }

  return [buildDefaultMainEntry()];
}

function writeManifestRoot(
  tx: Transaction,
  entries: readonly DocumentTabManifestElement[]
): void {
  const existing = valueOf(tx).roots?.[DOCUMENT_TABS_MANIFEST_ROOT];
  const manifestNodes: readonly NodeJSON[] = entries.map((entry) => ({
    ...entry,
  }));
  if (existing === undefined) {
    rootsCreate(tx, DOCUMENT_TABS_MANIFEST_ROOT, manifestNodes);
  } else {
    rootsReplace(tx, DOCUMENT_TABS_MANIFEST_ROOT, manifestNodes);
  }
}

/** Read and validate the current tab tree from a live Plate editor. */
export function readDocumentTabs(editor: Editor): DocumentTabsExtractionResult {
  return extractDocumentTabs(valueOf(editor));
}

/** Create a new tab or subtab (max 3 levels) in one atomic undoable transaction. */
export function createDocumentTab(
  editor: Editor,
  options?: Readonly<{
    children?: readonly NodeJSON[];
    iconEmoji?: string;
    layout?: DocumentTabLayoutMode;
    page?: DocumentTabPageSettings;
    parentTabId?: string | null;
    tabId?: string;
    title?: string;
  }>
): string {
  const extracted = readDocumentTabs(editor);
  if (extracted.flat.length >= DOCUMENT_TAB_MAX_COUNT) {
    throw new Error(`Maximum tab count (${DOCUMENT_TAB_MAX_COUNT}) reached.`);
  }

  const parentTabId = options?.parentTabId ?? null;
  if (parentTabId !== null) {
    const parent = extracted.byId.get(parentTabId);
    if (!parent) {
      throw new Error(`Parent tab "${parentTabId}" does not exist.`);
    }
    if (parent.nestingLevel >= 2) {
      throw new Error('Document tabs cannot nest deeper than 3 levels.');
    }
  }

  const existingIds = new Set(extracted.byId.keys());
  const title = sanitizeTabTitle(
    options?.title,
    `Tab ${extracted.flat.length + 1}`
  );
  const tabId = options?.tabId
    ? isValidDocumentTabId(options.tabId) &&
      options.tabId !== 'main' &&
      !existingIds.has(options.tabId)
      ? options.tabId
      : mintUniqueTabId(options.tabId, existingIds)
    : mintUniqueTabId(title, existingIds);
  const rootKey = toDocumentTabRootKey(tabId);
  const doc = valueOf(editor);
  const existingRootNames = new Set<string>(Object.keys(doc.roots ?? {}));
  const extraRoots: Record<string, readonly NodeJSON[]> = {};
  const hasHeading = hasPlugin(editor, HeadingPlugin);
  const initialChildren: readonly NodeJSON[] =
    options?.children && options.children.length > 0
      ? cloneNodesForDuplicate(
          options.children,
          doc.roots,
          existingRootNames,
          extraRoots
        )
      : hasHeading
        ? [
            {
              children: [{ text: title }],
              level: 1,
              type: 'heading',
            },
            {
              children: [{ text: '' }],
              type: 'paragraph',
            },
          ]
        : [
            {
              children: [{ text: title }],
              type: 'paragraph',
            },
          ];

  const newEntry: DocumentTabManifestElement = {
    childRoots: { [DOCUMENT_TAB_CONTENT_SLOT]: rootKey },
    children: [{ text: '' }],
    ...(options?.iconEmoji
      ? { iconEmoji: options.iconEmoji.slice(0, 16) }
      : {}),
    layout: options?.layout ?? 'pageless',
    ...(options?.page
      ? {
          pageMargins: options.page.margins,
          pagePreset: options.page.preset,
        }
      : {}),
    ...(parentTabId ? { parentTabId } : {}),
    tabId,
    title,
    type: DOCUMENT_TAB_ELEMENT_TYPE,
  };

  editor.update((tx) => {
    for (const [extraRootName, extraRootNodes] of Object.entries(extraRoots)) {
      rootsCreate(tx, extraRootName, extraRootNodes);
    }
    const manifest = readManifestFromDocument(valueOf(tx));
    manifest.push(newEntry);
    writeManifestRoot(tx, manifest);
    rootsCreate(tx, rootKey, initialChildren);
  });

  return tabId;
}

/**
 * Delete a non-main tab and all of its descendant subtabs in one atomic
 * transaction so `Ctrl+Z` restores both the manifest entries and content roots.
 */
export function deleteDocumentTab(editor: Editor, tabId: string): boolean {
  if (tabId === 'main') return false;
  const extracted = readDocumentTabs(editor);
  if (!extracted.byId.has(tabId)) return false;

  const removeIds = new Set(collectTabSubtreeIds(extracted, tabId));
  const removeRoots = [...removeIds]
    .map((id) => extracted.byId.get(id)?.rootKey)
    .filter(
      (root): root is string => typeof root === 'string' && root !== 'main'
    );

  editor.update((tx) => {
    const manifest = readManifestFromDocument(valueOf(tx)).filter(
      (entry) => !removeIds.has(entry.tabId)
    );
    writeManifestRoot(tx, manifest);
    for (const rootKey of removeRoots) {
      if (valueOf(tx).roots?.[rootKey] !== undefined) {
        rootsDelete(tx, rootKey);
      }
    }
  });

  return true;
}

/** Rename any tab (including Tab 0 `'main'`) in one atomic transaction. */
export function renameDocumentTab(
  editor: Editor,
  tabId: string,
  title: string
): boolean {
  const extracted = readDocumentTabs(editor);
  const existingTab = extracted.byId.get(tabId);
  if (!existingTab) return false;
  const nextTitle = sanitizeTabTitle(title, existingTab.title);

  editor.update((tx) => {
    const manifest = readManifestFromDocument(valueOf(tx)).map((entry) =>
      entry.tabId === tabId ? { ...entry, title: nextTitle } : entry
    );
    writeManifestRoot(tx, manifest);
  });

  return true;
}

/** Set or clear a tab's icon emoji in one atomic transaction. */
export function setDocumentTabIcon(
  editor: Editor,
  tabId: string,
  iconEmoji: string | undefined
): boolean {
  const extracted = readDocumentTabs(editor);
  if (!extracted.byId.has(tabId)) return false;
  const cleaned = iconEmoji?.trim().slice(0, 16) || undefined;

  editor.update((tx) => {
    const manifest = readManifestFromDocument(valueOf(tx)).map((entry) => {
      if (entry.tabId !== tabId) return entry;
      const { iconEmoji: _prev, ...rest } = entry;

      return cleaned ? { ...rest, iconEmoji: cleaned } : rest;
    });
    writeManifestRoot(tx, manifest);
  });

  return true;
}

/** Update a tab's independent Pageless vs Paged layout and optional page settings. */
export function setDocumentTabLayout(
  editor: Editor,
  tabId: string,
  layout: DocumentTabLayoutMode,
  page?: DocumentTabPageSettings
): boolean {
  const extracted = readDocumentTabs(editor);
  if (!extracted.byId.has(tabId)) return false;

  editor.update((tx) => {
    const manifest = readManifestFromDocument(valueOf(tx)).map((entry) => {
      if (entry.tabId !== tabId) return entry;

      return {
        ...entry,
        layout,
        ...(page
          ? {
              pageMargins: page.margins,
              pagePreset: page.preset,
            }
          : {}),
      };
    });
    writeManifestRoot(tx, manifest);
  });

  return true;
}

/**
 * Reparent or reorder a non-main tab while enforcing acyclic ancestry and the
 * 3-level nesting cap.
 */
export function moveDocumentTab(
  editor: Editor,
  tabId: string,
  target: Readonly<{ index?: number; parentTabId: string | null }>
): boolean {
  const extracted = readDocumentTabs(editor);
  if (!canReparentTab(extracted, tabId, target.parentTabId)) return false;

  editor.update((tx) => {
    const manifest = readManifestFromDocument(valueOf(tx));
    const currentIdx = manifest.findIndex((entry) => entry.tabId === tabId);
    if (currentIdx === -1) return;

    const [moving] = manifest.splice(currentIdx, 1);
    if (!moving) return;

    const { parentTabId: _prevParent, ...rest } = moving;
    const updated: DocumentTabManifestElement = target.parentTabId
      ? { ...rest, parentTabId: target.parentTabId }
      : rest;

    if (target.index !== undefined && target.index >= 0) {
      let siblingSeen = 0;
      let insertAt = manifest.length;
      for (let i = 0; i < manifest.length; i += 1) {
        const entryParent = manifest[i]?.parentTabId ?? null;
        if (entryParent === target.parentTabId) {
          if (siblingSeen === target.index) {
            insertAt = i;
            break;
          }
          siblingSeen += 1;
        }
      }
      manifest.splice(insertAt, 0, updated);
    } else {
      manifest.push(updated);
    }

    writeManifestRoot(tx, manifest);
  });

  return true;
}

/** Duplicate any tab's content (re-keying any owned childRoots) into a new sibling tab. */
export function duplicateDocumentTab(
  editor: Editor,
  tabId: string
): string | null {
  const extracted = readDocumentTabs(editor);
  const source = extracted.byId.get(tabId);
  if (!source) return null;
  if (extracted.flat.length >= DOCUMENT_TAB_MAX_COUNT) return null;

  const doc = valueOf(editor);
  const sourceNodes =
    source.rootKey === 'main' ? doc.children : doc.roots?.[source.rootKey];

  if (!sourceNodes || sourceNodes.length === 0) return null;

  const existingRootNames = new Set<string>(Object.keys(doc.roots ?? {}));
  const extraRoots: Record<string, readonly NodeJSON[]> = {};
  const clonedChildren = cloneNodesForDuplicate(
    sourceNodes,
    doc.roots,
    existingRootNames,
    extraRoots
  );
  const nextTitle = sanitizeTabTitle(`${source.title} (Copy)`);
  const nextTabId = mintUniqueTabId(nextTitle, new Set(extracted.byId.keys()));
  const nextRootKey = toDocumentTabRootKey(nextTabId);

  const newEntry: DocumentTabManifestElement = {
    childRoots: { [DOCUMENT_TAB_CONTENT_SLOT]: nextRootKey },
    children: [{ text: '' }],
    ...(source.iconEmoji ? { iconEmoji: source.iconEmoji } : {}),
    layout: source.layout,
    ...(source.page?.margins !== undefined
      ? { pageMargins: source.page.margins }
      : {}),
    ...(source.page?.preset ? { pagePreset: source.page.preset } : {}),
    ...(source.parentTabId ? { parentTabId: source.parentTabId } : {}),
    tabId: nextTabId,
    title: nextTitle,
    type: DOCUMENT_TAB_ELEMENT_TYPE,
  };

  const manifest = readManifestFromDocument(doc);
  const nextManifest = [...manifest, newEntry];

  editor.update((tx) => {
    for (const [rootName, rootNodes] of Object.entries(extraRoots)) {
      rootsCreate(tx, rootName, rootNodes);
    }
    rootsCreate(tx, nextRootKey, clonedChildren);
    writeManifestRoot(tx, nextManifest);
  });

  return nextTabId;
}

/**
 * Split a long single-root document into nested tabs/subtabs on H1/H2 headings
 * in one atomic undoable transaction. Refuses to wipe existing secondary tabs
 * unless `replaceExisting` is explicitly set.
 */
export function splitDocumentIntoTabs(
  editor: Editor,
  options?: SplitDocumentIntoTabsOptions &
    Readonly<{ replaceExisting?: boolean }>
): number {
  const existingTabs = readDocumentTabs(editor);
  if (existingTabs.flat.length > 1 && !options?.replaceExisting) {
    return 0;
  }
  const doc = valueOf(editor);
  const plan = planSplitDocumentIntoTabs(doc, options);
  const { mainChildren } = plan;
  if (plan.manifestEntries.length <= 1 || !mainChildren.every(isElementNode)) {
    return 0;
  }

  editor.update((tx) => {
    const existingRoots = valueOf(tx).roots ?? {};
    for (const rootName of Object.keys(existingRoots)) {
      if (rootName.startsWith('tab:')) {
        rootsDelete(tx, rootName);
      }
    }
    rootsReplace(tx, 'main', mainChildren);
    writeManifestRoot(tx, plan.manifestEntries);
    for (const [rootKey, nodes] of Object.entries(plan.tabRoots)) {
      rootsCreate(tx, rootKey, nodes as readonly NodeJSON[]);
    }
  });

  return plan.manifestEntries.length;
}

export type DocumentTabExportScope = 'all' | 'current';

export type AssembledDocumentTabsExport = Readonly<{
  /** Single-root document ready for DOCX, HTML, Markdown, CSV, or print export. */
  document: DocumentJSON;
  /** Starting top-level block index in `document.children` for each included tab root (`'main'` or `'tab:<id>'`). */
  offsetsByRoot: Readonly<Record<string, number>>;
  /** Ordered tabs included in the assembled document. */
  tabs: readonly DocumentTabRecord[];
}>;

const isStoryRootKey = (rootKey: string): boolean =>
  rootKey.startsWith('header:') || rootKey.startsWith('footer:');

const readNodePlainText = (node: unknown): string => {
  if (!node || typeof node !== 'object') return '';
  const record = node as Record<string, unknown>;
  if (typeof record.text === 'string') return record.text;
  if (Array.isArray(record.children)) {
    return record.children.map(readNodePlainText).join('');
  }
  return '';
};

const isHeadingBlock = (node: unknown): boolean => {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return false;
  const { type } = node as Record<string, unknown>;
  return (
    type === 'heading' || (typeof type === 'string' && /^h[1-6]$/.test(type))
  );
};

const formatTabExportHeadingText = (tab: DocumentTabRecord): string =>
  tab.iconEmoji ? `${tab.iconEmoji} ${tab.title}` : tab.title;

/**
 * Returns `true` when exporting multiple tabs should prepend a heading for
 * `tab` because its first block is not already a heading matching the tab title.
 */
export function shouldPrependTabExportHeading(
  tab: DocumentTabRecord,
  nodes: readonly NodeJSON[]
): boolean {
  const first = nodes[0];
  if (!first || !isHeadingBlock(first)) return true;

  const firstText = readNodePlainText(first).trim().toLowerCase();
  const titleText = tab.title.trim().toLowerCase();
  const decoratedText = formatTabExportHeadingText(tab).trim().toLowerCase();

  return firstText !== titleText && firstText !== decoratedText;
}

const shiftLayoutPageValueSections = (
  layoutPage: unknown,
  mainOffset: number
): unknown => {
  if (
    !layoutPage ||
    typeof layoutPage !== 'object' ||
    Array.isArray(layoutPage)
  ) {
    return layoutPage;
  }
  const { sections } = layoutPage as Record<string, unknown>;
  if (!Array.isArray(sections) || sections.length === 0) return layoutPage;

  const shifted = sections.map((section) => {
    if (!section || typeof section !== 'object' || Array.isArray(section)) {
      return section;
    }
    const rec = section as Record<string, unknown>;
    if (typeof rec.startBlockIndex === 'number' && rec.startBlockIndex > 0) {
      return { ...rec, startBlockIndex: rec.startBlockIndex + mainOffset };
    }
    return rec;
  });

  return {
    ...(layoutPage as Record<string, unknown>),
    sections: shifted,
  };
};

const shiftLayoutPageSections = (
  meta: DocumentJSON['meta'],
  mainOffset: number
): DocumentJSON['meta'] => {
  if (!meta || mainOffset <= 0 || !('layout.page' in meta)) return meta;

  return {
    ...meta,
    'layout.page': shiftLayoutPageValueSections(
      meta['layout.page'],
      mainOffset
    ) as Json,
  };
};

const shiftLayoutPageRecordSections = (
  records: DocumentJSON['records'],
  mainOffset: number
): DocumentJSON['records'] => {
  if (!records || mainOffset <= 0) return records;
  const sharedState = records['shared-state'];
  if (
    !sharedState ||
    typeof sharedState !== 'object' ||
    Array.isArray(sharedState)
  ) {
    return records;
  }
  const entry = (sharedState as Record<string, unknown>)['layout.page'];
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    return records;
  }
  const entryRec = entry as Record<string, unknown>;
  const outerVal = entryRec.value;
  if (!outerVal || typeof outerVal !== 'object' || Array.isArray(outerVal)) {
    return records;
  }
  const outerRec = outerVal as Record<string, unknown>;

  return {
    ...records,
    'shared-state': {
      ...sharedState,
      'layout.page': {
        ...(entryRec as Readonly<Record<string, Json>>),
        value: {
          ...(outerRec as Readonly<Record<string, Json>>),
          value: shiftLayoutPageValueSections(
            outerRec.value,
            mainOffset
          ) as Json,
        },
      },
    },
  };
};

/**
 * Assemble either the active tab (`scope: 'current'`) or all document tabs in
 * tree reading order (`scope: 'all'`) into one standalone single-root Plate
 * document while preserving document headers/footers and transitive child roots
 * (footnotes, embedded boards) and stripping `'doc-tabs'` / `'tab:*'` roots.
 */
export function assembleDocumentTabsForExport(
  doc: DocumentJSON,
  options: Readonly<{
    activeTabId?: string;
    includeTabHeadings?: boolean;
    pageBreakBetweenTabs?: boolean;
    scope: DocumentTabExportScope;
  }>
): AssembledDocumentTabsExport {
  const extracted = extractDocumentTabs(doc);
  const targets =
    options.scope === 'current'
      ? [
          (options.activeTabId
            ? extracted.byId.get(options.activeTabId)
            : undefined) ?? extracted.flat[0],
        ].filter((tab): tab is DocumentTabRecord => Boolean(tab))
      : [...extracted.flat];

  const mergedRoots: Record<string, readonly NodeJSON[]> = {};
  if (doc.roots) {
    for (const [rootKey, rootNodes] of Object.entries(doc.roots)) {
      if (isStoryRootKey(rootKey) && Array.isArray(rootNodes)) {
        mergedRoots[rootKey] = structuredClone(
          rootNodes
        ) as readonly NodeJSON[];
      }
    }
  }

  const mergedChildren: NodeJSON[] = [];
  const offsetsByRoot: Record<string, number> = {};
  const includeHeadings = options.includeTabHeadings !== false;
  const pageBreakBetweenTabs = options.pageBreakBetweenTabs !== false;
  const isMultiTabExport = targets.length > 1;

  for (let tabIndex = 0; tabIndex < targets.length; tabIndex += 1) {
    const tab = targets[tabIndex];
    if (!tab) continue;
    const projected = projectTabDocument(doc, tab.tabId);
    if (!projected) continue;

    if (projected.roots) {
      for (const [rootKey, rootNodes] of Object.entries(projected.roots)) {
        if (Array.isArray(rootNodes)) {
          mergedRoots[rootKey] = structuredClone(
            rootNodes
          ) as readonly NodeJSON[];
        }
      }
    }

    const tabNodes = structuredClone(projected.children) as NodeJSON[];
    const needsPageBreak =
      isMultiTabExport && tabIndex > 0 && pageBreakBetweenTabs;

    if (
      isMultiTabExport &&
      includeHeadings &&
      shouldPrependTabExportHeading(tab, tabNodes)
    ) {
      const headingBlock: ElementNode = {
        children: [{ text: formatTabExportHeadingText(tab) }],
        level: Math.min(tab.nestingLevel + 1, 3),
        ...(needsPageBreak ? { pageBreakBefore: true } : {}),
        type: 'heading',
      };
      mergedChildren.push(headingBlock);
    } else if (needsPageBreak) {
      const firstNode = tabNodes[0];
      if (firstNode && !('text' in firstNode)) {
        tabNodes[0] = {
          ...firstNode,
          pageBreakBefore: true,
        };
      }
    }

    offsetsByRoot[tab.rootKey] = mergedChildren.length;
    mergedChildren.push(...tabNodes);
  }

  const finalChildren: readonly NodeJSON[] =
    mergedChildren.length > 0
      ? mergedChildren
      : ([
          { children: [{ text: '' }], type: 'paragraph' },
        ] as readonly NodeJSON[]);

  const mainOffset = offsetsByRoot.main ?? 0;
  const nextMeta =
    doc.meta !== undefined
      ? shiftLayoutPageSections(structuredClone(doc.meta), mainOffset)
      : undefined;
  const nextRecords =
    doc.records !== undefined
      ? shiftLayoutPageRecordSections(structuredClone(doc.records), mainOffset)
      : undefined;

  const assembledDoc: DocumentJSON = {
    children: finalChildren,
    ...(nextMeta !== undefined ? { meta: nextMeta } : {}),
    ...(nextRecords !== undefined ? { records: nextRecords } : {}),
    ...(Object.keys(mergedRoots).length > 0 ? { roots: mergedRoots } : {}),
  };

  return Object.freeze({
    document: assembledDoc,
    offsetsByRoot: Object.freeze(offsetsByRoot),
    tabs: Object.freeze(targets),
  });
}

const REVIEW_PROPOSALS = 'review-proposals';

/** Leaves out what `move` gives no range for, with its replies. */
const moveComments = (
  comments: readonly DocxComment[],
  move: (range: Span) => Span | null
): readonly DocxComment[] => {
  const left = new Set<string>();
  const moved = comments.flatMap((comment): DocxComment[] => {
    if (!comment.target) return [comment];
    const range = move(comment.target.range);
    if (range) return [{ ...comment, target: { ...comment.target, range } }];
    left.add(comment.id);
    return [];
  });
  for (let size = -1; size !== left.size;) {
    ({ size } = left);
    for (const { id, parentId } of moved) {
      if (parentId && left.has(parentId)) left.add(id);
    }
  }
  return moved.filter(({ id }) => !left.has(id));
};

/**
 * Moves comments, and the tracked changes that `projectDocxDocument` put in the
 * records, to where `assembleDocumentTabsForExport` put their words. Leaves out
 * those on tabs that are not in the export.
 */
export function remapExportForAssembledTabs(
  editor: Editor,
  { document, offsetsByRoot }: AssembledDocumentTabsExport,
  comments: readonly DocxComment[] = []
): Readonly<{ comments: readonly DocxComment[]; document: DocumentJSON }> {
  const starts = new Map(
    Object.entries(offsetsByRoot).map(([root, index]) => [
      root,
      document.children
        .slice(0, index)
        .reduce((sum, node) => sum + widthOf(editor.state, node), 0),
    ])
  );
  const placeOf = (root = 'main') => {
    const start = starts.get(root);
    if (start !== undefined) return { by: start, root: undefined };
    return document.roots?.[root] ? { by: 0, root } : null;
  };
  const moved = moveComments(comments, ({ anchor, focus }) => {
    const place = placeOf(anchor.root);
    if (!place) return null;
    const move = ({ assoc, pos }: Point) =>
      point(pos + place.by, place.root, assoc);
    return { anchor: move(anchor), focus: move(focus) };
  });

  const proposals = document.records?.[REVIEW_PROPOSALS] as
    | Readonly<Record<string, DocxReviewProposalRecord>>
    | undefined;
  if (!proposals) return { comments: moved, document };
  const shown = Object.entries(proposals).flatMap(([id, proposal]) => {
    const ops = proposal.ops.flatMap(({ root, ...op }) => {
      const place = placeOf(root);
      if (!place) return [];
      return {
        ...op,
        ...('at' in op
          ? { at: op.at + place.by }
          : { from: op.from + place.by, to: op.to + place.by }),
        ...(place.root && { root: place.root }),
      };
    });
    return ops.length > 0 ? [[id, { ...proposal, ops }] as const] : [];
  });
  return {
    comments: moved,
    document: {
      ...document,
      records: {
        ...document.records,
        [REVIEW_PROPOSALS]: Object.fromEntries(shown) as unknown as Readonly<
          Record<string, Readonly<Record<string, Json>>>
        >,
      },
    },
  };
}
