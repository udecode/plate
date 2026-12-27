import { isRecord } from '../values';
import {
  DOCUMENT_TABS_MANIFEST_ROOT,
  DOCUMENT_TAB_CONTENT_SLOT,
  DOCUMENT_TAB_DEFAULT_TITLE,
  DOCUMENT_TAB_ELEMENT_TYPE,
  DOCUMENT_TAB_MAIN_ELEMENT_TYPE,
  DOCUMENT_TAB_MAX_COUNT,
  DOCUMENT_TAB_MAX_DEPTH,
  DOCUMENT_TAB_ROOT_PREFIX,
  type DocumentTabLayoutMode,
  type DocumentTabNode,
  type DocumentTabPagePreset,
  type DocumentTabPageSettings,
  type DocumentTabRecord,
  type DocumentTabsDocumentLike,
  type DocumentTabsExtractionResult,
  isValidDocumentTabId,
  sanitizeTabTitle,
  toDocumentTabRootKey,
} from './tab-helpers';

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

  const manifestNodes = Object.hasOwn(roots, DOCUMENT_TABS_MANIFEST_ROOT)
    ? roots[DOCUMENT_TABS_MANIFEST_ROOT]
    : undefined;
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
      const rawBoundRoot =
        childRoots && Object.hasOwn(childRoots, DOCUMENT_TAB_CONTENT_SLOT)
          ? childRoots[DOCUMENT_TAB_CONTENT_SLOT]
          : null;
      const boundRoot = typeof rawBoundRoot === 'string' ? rawBoundRoot : null;

      if (boundRoot !== expectedRoot) {
        malformedReasons.push(
          `Tab "${rawTabId}" childRoots.content "${String(boundRoot)}" does not match expected "${expectedRoot}".`
        );
        continue;
      }
      if (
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
