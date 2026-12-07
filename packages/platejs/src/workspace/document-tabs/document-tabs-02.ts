import {
  DOCUMENT_TABS_MANIFEST_ROOT,
  DOCUMENT_TAB_DEFAULT_TITLE,
  DOCUMENT_TAB_ELEMENT_TYPE,
  DOCUMENT_TAB_MAIN_ELEMENT_TYPE,
  DOCUMENT_TAB_MAX_COUNT,
  DOCUMENT_TAB_MAX_DEPTH,
  DOCUMENT_TAB_ROOT_PREFIX,
  type DocumentTabManifestElement,
  type DocumentTabsDocumentLike,
  type DocumentTabsExtractionResult,
  type SplitDocumentIntoTabsOptions,
  type SplitDocumentIntoTabsPlan,
  type TabBundleFile,
  collectTabSubtreeIds,
  getSubtreeHeight,
  isRecord,
  isValidDocumentTabId,
  mintUniqueTabId,
  normalizeTabIdSlug,
  parseDocumentTabIdFromRoot,
  resolveTabAncestry,
  sanitizeTabTitle,
  toDocumentTabRootKey,
} from './document-tabs-01';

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
