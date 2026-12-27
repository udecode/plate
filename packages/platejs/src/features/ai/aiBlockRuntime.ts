import {
  type AiBlockContextScope,
  type AiBlockContextSection,
  AI_BLOCK_DEFAULT_AUTHOR_ID,
  compileAiBlockRefreshPayload,
  INLINE_TAB_ITEM_TYPE,
} from '../../ai/blocks';
import {
  type AuthoredChange,
  AuthoredPlugin,
  authoredChange,
  authoredChanges,
  authoredProject,
  authoredPropose,
  authoredWithdraw,
} from '../../authored';
import {
  createView,
  type Descendant,
  type Editor,
  EditorMarkdownApiPort,
  type ElementNode,
  hasPlugin,
  isElementNode,
  isElementType,
  nodesGet,
  nodesInsert,
  nodesRemove,
  nodesReplaceChildren,
  nodesToArray,
  nodeText,
  updateResult,
  valueGet,
} from '../../core';
import { markdownParseSlice } from '../../markdown';
import { getRootOwner, hasNonWritableAt } from './aiDraftRuntime.internal';
import { AI_BLOCK_TYPE, flattenNestedAiBlocks } from './BaseAiBlockPlugin';

/** Compiled request payload passed to an `AiBlockRefreshHandler`. */
export type AiBlockRefreshRequest = Readonly<{
  blockId: string;
  contextScope: AiBlockContextScope;
  /** The heading section the block reads, when it targets one by id. */
  contextTargetId?: string;
  includedSectionIds: readonly string[];
  prompt: string;
  /** The sections `includedSectionIds` names, for a server that compiles its own context. */
  sections: readonly AiBlockContextSection[];
  signal?: AbortSignal;
  spotlitContext: string;
  spotlitPrompt: string;
  systemPreamble: string;
  /** Reports the Markdown generated so far, for a live preview. */
  onChunk?: (accumulatedMarkdown: string) => void;
}>;

/** Returns the new body: Markdown, or one string per paragraph. */
export type AiBlockRefreshHandler = (
  request: AiBlockRefreshRequest
) => Promise<string | readonly string[]> | string | readonly string[];

/** Options for refreshing an AI block and persisting its source hash. */
export type AiBlockRefreshOptions = Readonly<{
  /**
   * The server's approval digest for this block's prompt and scope. When set,
   * a prompt or scope edit since approval refuses the refresh. Without it the
   * person clicking Refresh is the approver, as in a local-only editor.
   */
  approvedApprovalDigestSha256?: string | null;
  docMeta?: Readonly<Record<string, unknown>> | null;
  frontmatter?: string | null;
  /** Optional persisted status labels per blockId (e.g. `"Updated yesterday"`). */
  initialStatusByBlockId?: Readonly<Record<string, string>>;
  now?: () => number;
  pageId?: string;
  signal?: AbortSignal;
  spaceId?: string;
  onRefresh?: AiBlockRefreshHandler;
  /** Receives the Markdown `onRefresh` has streamed so far. Nothing is written to the document until it resolves. */
  onStreamChunk?: (markdown: string) => void;
}>;

/** Outcome returned by `refreshAiBlock`. */
export type AiBlockRefreshOutcome =
  | Readonly<{
      changeId: string;
      refreshedAt: number;
      /** `computeAiBlockSourceHash` of the sections this refresh read. */
      sourceHash: string;
      status: 'proposed';
    }>
  | Readonly<{ reason: string; status: 'refused' }>;

/** Titled heading section eligible as a section-scoped AI block target. */
export type AiBlockHeadingSection = Readonly<{
  /** Whether the AI block sits in this section. */
  hasBlock: boolean;
  markdown: string;
  sectionId: string;
  title: string;
}>;

/** Cached fingerprint and timestamp from the last successful AI block refresh. */
export type AiBlockSourceRecord = Readonly<{
  refreshedAt: number;
  sourceHash: string;
}>;

type PageSection = {
  hasBlock: boolean;
  markdown: string;
  sectionId: string;
  title?: string;
};

const isAiBlock = (node: unknown): node is ElementNode =>
  isElementType(node, AI_BLOCK_TYPE);

/** Finds an `ai_block` element and its path by `blockId`. */
export const findAiBlock = (
  editor: Editor,
  blockId: string
): readonly [ElementNode, number[]] | undefined =>
  nodesToArray(editor, {
    at: [],
    match: (node: Descendant) => isAiBlock(node) && node.blockId === blockId,
  }).at(0) as readonly [ElementNode, number[]] | undefined;

const textOf = (node: Descendant): string => {
  if (isAiBlock(node)) return '';

  return isElementNode(node) &&
    node.children.length > 0 &&
    node.children.every((child) => isElementNode(child))
    ? node.children.map(textOf).filter(Boolean).join('\n')
    : nodeText(node);
};

const isHeading = (node: Descendant) =>
  isElementNode(node) &&
  (node.type === 'heading' || typeof node.level === 'number');

/** A heading keeps its node id as its section id, so a stored target survives edits above it. */
const sectionIdOf = (node: Descendant, index: number) =>
  isHeading(node) &&
  isElementNode(node) &&
  typeof node.id === 'string' &&
  node.id
    ? node.id
    : `section-${index}`;

/** Looks up the heading title for a stored `sectionId`, or `null` if missing. */
export const findAiBlockSectionTitle = (
  editor: Editor,
  sectionId: string
): string | null => {
  const heading = (valueGet(editor).children as Descendant[]).find(
    (node, index) => isHeading(node) && sectionIdOf(node, index) === sectionId
  );

  return heading ? nodeText(heading).trim() : null;
};

/** Splits the page into heading-led sections. AI block bodies are left out. */
const splitPageSections = (
  editor: Editor,
  blockIndex: number | undefined
): PageSection[] => {
  const sections: PageSection[] = [];

  (valueGet(editor).children as Descendant[]).forEach((node, index) => {
    let current = sections.at(-1);

    if (!current || isHeading(node)) {
      current = {
        hasBlock: false,
        markdown: '',
        sectionId: sectionIdOf(node, index),
        title: isHeading(node) ? nodeText(node) : undefined,
      };
      sections.push(current);
      if (isHeading(node)) return;
    }

    if (index === blockIndex) current.hasBlock = true;
    if (isAiBlock(node)) return;
    current.markdown = `${current.markdown}\n${textOf(node)}`.trim();
  });

  return sections;
};

/** Lists the page's titled heading sections, which an AI block can target by `sectionId`. */
export const listAiBlockHeadingSections = (
  editor: Editor,
  blockId: string
): AiBlockHeadingSection[] =>
  splitPageSections(editor, findAiBlock(editor, blockId)?.[1][0]).flatMap(
    (section) => {
      const title = section.title?.trim();

      return title ? [{ ...section, title }] : [];
    }
  );

/**
 * Collects the sections a refresh may read. `section` scope reads the heading
 * section `contextTargetId` names, or the block's own section without one. The
 * AI block's own body never feeds back into its next refresh.
 */
export const collectAiBlockSections = (
  editor: Editor,
  blockId: string,
  scope: AiBlockContextScope,
  contextTargetId?: string
): AiBlockContextSection[] => {
  const entry = findAiBlock(editor, blockId);

  if (!entry) return [];

  const [, blockPath] = entry;

  if (scope === 'tab') {
    for (let depth = blockPath.length - 1; depth > 0; depth -= 1) {
      const ancestor = nodesGet(editor, blockPath.slice(0, depth));

      if (ancestor && isElementType(ancestor[0], INLINE_TAB_ITEM_TYPE)) {
        const tab = ancestor[0];

        return [
          {
            markdown: tab.children
              .filter((child) => !isAiBlock(child))
              .map(textOf)
              .join('\n')
              .trim(),
            scope,
            sectionId: `tab-${depth}-${blockPath[depth - 1]}`,
            title: typeof tab.title === 'string' ? tab.title : undefined,
          },
        ];
      }
    }
  }

  const targetId = scope === 'section' ? contextTargetId : undefined;

  return splitPageSections(editor, blockPath[0])
    .filter((section) =>
      targetId
        ? section.sectionId === targetId
        : scope === 'page' || section.hasBlock
    )
    .filter((section) => section.markdown.length > 0)
    .map(({ hasBlock: _hasBlock, ...section }) => ({ ...section, scope }));
};

/**
 * Fingerprints the sections a refresh reads: FNV-1a 32-bit over each section's
 * id, title and whitespace-normalized text, as 8 hex digits. A block whose
 * current fingerprint differs from its last refresh has a stale body.
 */
export const computeAiBlockSourceHash = (
  sections: readonly AiBlockContextSection[]
): string => {
  let hash = 0x81_1c_9d_c5;
  const feed = (text: string) => {
    for (let index = 0; index < text.length; index += 1) {
      hash = Math.imul(hash ^ text.charCodeAt(index), 0x01_00_01_93);
    }
    // Keeps `ab` + `c` apart from `a` + `bc`.
    hash = Math.imul(hash ^ 0xff, 0x01_00_01_93);
  };

  for (const section of sections) {
    feed(section.sectionId);
    feed(section.title ?? '');
    feed(section.markdown.replace(/\s+/g, ' ').trim());
  }

  return (hash >>> 0).toString(16).padStart(8, '0');
};

/** Optional key-value storage backing AI block source records across reloads. */
export type AiBlockSourceStorage = Readonly<{
  getItem: (key: string) => string | null;
  key: (index: number) => string | null;
  length: number;
  removeItem: (key: string) => void;
  setItem: (key: string, value: string) => void;
}>;

let resolveSourceStorage: (() => AiBlockSourceStorage | null) | null = null;

// The `ai_block` schema is closed, so the last refreshed fingerprint lives
// beside the document: in memory, and optionally in caller-provided storage.
const sourceRecords = new Map<string, AiBlockSourceRecord>();
const sourceListeners = new Set<() => void>();

/** Registers an optional persistent storage backend (for example browser storage) for AI block refresh records. */
export const setAiBlockSourceStorage = (
  resolver: (() => AiBlockSourceStorage | null) | null
): void => {
  resolveSourceStorage = resolver;
  sourceRecords.clear();
  for (const listener of [...sourceListeners]) listener();
};

const getOptionalSourceStorage = (): AiBlockSourceStorage | null => {
  if (!resolveSourceStorage) return null;

  try {
    const candidate = resolveSourceStorage();

    if (
      typeof candidate === 'object' &&
      candidate !== null &&
      typeof candidate.getItem === 'function'
    ) {
      return candidate;
    }
  } catch {
    // Blocked or private storage contexts may throw when accessed.
  }

  return null;
};

const sourceRecordKey = (pageId: string | undefined, blockId: string) =>
  `ai-block-source:${pageId ?? 'local'}:${blockId}`;

const readSourceRecordByKey = (key: string): AiBlockSourceRecord | null => {
  const cached = sourceRecords.get(key);

  if (cached !== undefined) return cached;

  let record: AiBlockSourceRecord | null = null;

  try {
    const storage = getOptionalSourceStorage();
    const parsed: unknown = JSON.parse(storage?.getItem(key) ?? 'null');

    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'refreshedAt' in parsed &&
      typeof parsed.refreshedAt === 'number' &&
      'sourceHash' in parsed &&
      typeof parsed.sourceHash === 'string'
    ) {
      record = {
        refreshedAt: parsed.refreshedAt,
        sourceHash: parsed.sourceHash,
      };
    }
  } catch {
    // Blocked or corrupt storage reads as never refreshed.
  }

  if (record !== null) sourceRecords.set(key, record);

  return record;
};

const writeSourceRecordByKey = (key: string, record: AiBlockSourceRecord) => {
  sourceRecords.set(key, record);

  try {
    getOptionalSourceStorage()?.setItem(key, JSON.stringify(record));
  } catch {
    // Private mode can reject writes; the in-memory record still applies.
  }

  for (const listener of [...sourceListeners]) listener();
};

/** Subscribes to changes in cached AI block refresh records. */
export const subscribeAiBlockSourceRecords = (
  listener: () => void
): (() => void) => {
  sourceListeners.add(listener);

  return () => {
    sourceListeners.delete(listener);
  };
};

/** Reads the cached refresh record for an AI block from memory or configured storage. */
export const readAiBlockSourceRecord = (
  pageId: string | undefined,
  blockId: string
): AiBlockSourceRecord | null =>
  readSourceRecordByKey(sourceRecordKey(pageId, blockId));

/** Clears both the in-memory refresh cache and `ai-block-source:*` keys in configured storage. */
export const clearAiBlockSourceRecords = (): void => {
  sourceRecords.clear();

  try {
    const storage = getOptionalSourceStorage();

    if (storage) {
      const keys: string[] = [];

      for (let i = 0; i < storage.length; i += 1) {
        const key = storage.key(i);
        if (key?.startsWith('ai-block-source:')) keys.push(key);
      }
      for (const key of Object.keys(storage)) {
        if (key.startsWith('ai-block-source:') && !keys.includes(key)) {
          keys.push(key);
        }
      }
      for (const key of keys) storage.removeItem(key);
    }
  } catch {
    // Private mode can reject storage access; the in-memory cache is still cleared.
  }

  for (const listener of [...sourceListeners]) listener();
};

const toParagraphs = (output: string | readonly string[]): Descendant[] => {
  const lines = (typeof output === 'string' ? output.split(/\n{2,}/) : output)
    .map((line) => line.replace(/^\s*[-*]\s+/, '').trim())
    .filter(Boolean);

  return (lines.length > 0 ? lines : ['']).map((text) => ({
    children: [{ text }],
    type: 'paragraph',
  }));
};

/** Parses model Markdown into blocks when the editor has Markdown, else splits it into paragraphs. */
const toRefreshBody = (
  editor: Editor,
  output: string | readonly string[]
): Descendant[] => {
  if (
    typeof output === 'string' &&
    (hasPlugin(editor, 'markdown') || editor.getPort(EditorMarkdownApiPort))
  ) {
    // Parse as a slice (not a full document) so inserted nodes carry no `fill.*`
    // ids that a synced room would refuse; lossy output falls back to paragraphs.
    const parsed = markdownParseSlice(editor, output);

    if (parsed.ok && parsed.slice.content.length > 0) {
      return flattenNestedAiBlocks(parsed.slice.content);
    }
  }

  return toParagraphs(output);
};

const firstSentence = (text: string) =>
  (text.split(/(?<=[.!?])\s/)[0] ?? text).slice(0, 180).trim();

/** Offline fallback: a short digest of the included sections, no model call. */
const synthesizeLocally = (sections: readonly AiBlockContextSection[]) =>
  sections
    .slice(0, 4)
    .map((section) =>
      section.title
        ? `${section.title}: ${firstSentence(section.markdown)}`
        : firstSentence(section.markdown)
    );

/** Pending refresh proposals this block's agent authored. */
export const getAiBlockRefreshChanges = (
  editor: Editor,
  blockId: string
): AuthoredChange[] => {
  if (!hasPlugin(editor, AuthoredPlugin)) return [];

  return authoredChanges(editor).items.filter(
    (change) =>
      change.authorId === AI_BLOCK_DEFAULT_AUTHOR_ID &&
      change.data?.blockId === blockId
  );
};

const stripIdsForCompare = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(stripIdsForCompare);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      if (key === 'id') continue;
      const entry = (value as Record<string, unknown>)[key];
      if (entry !== undefined) out[key] = stripIdsForCompare(entry);
    }
    return out;
  }
  return value;
};

const sameBlockContent = (
  left: Descendant | undefined,
  right: Descendant | undefined
): boolean =>
  isElementNode(left) &&
  isElementNode(right) &&
  left.type === right.type &&
  JSON.stringify(stripIdsForCompare(left)) ===
    JSON.stringify(stripIdsForCompare(right));

const refreshTokensByEditor = new WeakMap<Editor, Map<string, number>>();

class AiBlockIdenticalRollbackError extends Error {
  constructor() {
    super('AI block refresh matches baseline.');
    this.name = 'AiBlockIdenticalRollbackError';
  }
}

const nextEditorRefreshToken = (editor: Editor, key: string): number => {
  const owner = getRootOwner(editor);
  let map = refreshTokensByEditor.get(owner);
  if (!map) {
    map = new Map<string, number>();
    refreshTokensByEditor.set(owner, map);
  }
  const next = (map.get(key) ?? 0) + 1;
  map.set(key, next);
  return next;
};

const currentEditorRefreshToken = (editor: Editor, key: string): number =>
  refreshTokensByEditor.get(getRootOwner(editor))?.get(key) ?? 0;

/**
 * Writes a refreshed body as one tracked proposal by `agent:ai-block`: it
 * re-finds the block inside the transaction, withdraws the block's previous
 * pending refresh so proposals never stack, then updates only the changed span
 * so unchanged paragraphs stay clean.
 */
export const applyAiBlockRefresh = (
  editor: Editor,
  blockId: string,
  body: readonly Descendant[],
  refreshedAt: number = Date.now(),
  sourceHash?: string
): string | null => {
  if (!hasPlugin(editor, AuthoredPlugin)) return null;

  const prior = getAiBlockRefreshChanges(editor, blockId);
  const changeId = `${blockId}:${crypto.randomUUID()}`;
  const isNested =
    (
      getRootOwner(editor) as {
        readonly getActiveTransaction?: () => unknown;
      }
    ).getActiveTransaction?.() != null;
  let proposed = false;

  if (prior.length > 0 && isNested) {
    const acceptedDoc = authoredProject(editor, 'accepted');
    const findInNodes = (nodes: readonly Descendant[]): ElementNode | null => {
      for (const node of nodes) {
        if (isAiBlock(node) && node.blockId === blockId) return node;
        if (isElementNode(node)) {
          const found = findInNodes(node.children);
          if (found) return found;
        }
      }
      return null;
    };
    const acceptedBlock = findInNodes(acceptedDoc.children);
    if (
      acceptedBlock &&
      acceptedBlock.children.length === body.length &&
      acceptedBlock.children.every((child, index) =>
        sameBlockContent(child, body[index])
      )
    ) {
      return null;
    }
  }

  let result: ReturnType<typeof updateResult>;
  try {
    result = updateResult(
      createView(editor, { authorId: AI_BLOCK_DEFAULT_AUTHOR_ID }),
      (tx) => {
        tx.history.newBatch();

        const entry = nodesToArray(tx, {
          at: [],
          match: (node: Descendant) =>
            isAiBlock(node) && node.blockId === blockId,
        }).at(0);

        if (!entry || hasNonWritableAt(editor, entry[1])) return;
        if (prior.length > 0) authoredWithdraw(tx, prior);

        const current = nodesGet(tx, entry[1]);

        if (!current || !isAiBlock(current[0])) return;

        const oldChildren = current[0].children;
        let prefix = 0;

        while (
          prefix < oldChildren.length &&
          prefix < body.length &&
          sameBlockContent(oldChildren[prefix], body[prefix])
        ) {
          prefix += 1;
        }

        let suffix = 0;

        while (
          suffix < oldChildren.length - prefix &&
          suffix < body.length - prefix &&
          sameBlockContent(
            oldChildren[oldChildren.length - 1 - suffix],
            body[body.length - 1 - suffix]
          )
        ) {
          suffix += 1;
        }

        const unchangedCount = prefix + suffix;
        const identical =
          unchangedCount === oldChildren.length &&
          oldChildren.length === body.length;

        if (identical) {
          if (prior.length > 0) {
            throw new AiBlockIdenticalRollbackError();
          }
          return;
        }

        authoredPropose(tx, {
          changeId,
          data: {
            blockId,
            kind: 'ai-block-refresh',
            refreshedAt,
            ...(sourceHash ? { sourceHash } : {}),
          },
        });

        if (unchangedCount > 0) {
          const inserted = body.slice(prefix, body.length - suffix);

          if (inserted.length > 0) {
            nodesInsert(tx, inserted, {
              at: [...current[1], oldChildren.length - suffix],
            });
          }

          for (
            let index = oldChildren.length - suffix - 1;
            index >= prefix;
            index -= 1
          ) {
            nodesRemove(tx, { at: [...current[1], index] });
          }
        } else {
          nodesReplaceChildren(tx, body, { at: current[1] });
        }
        proposed = true;
      }
    );
  } catch (error) {
    if (error instanceof AiBlockIdenticalRollbackError) return null;
    throw error;
  }

  if (!proposed) return null;
  if (isNested) return result.status !== 'refused' ? changeId : null;
  if (result.status !== 'committed') return null;

  return authoredChange(editor, changeId) ? changeId : null;
};

/**
 * Compiles the block's prompt and allowed context, asks `onRefresh` (or a
 * local digest when none is given), and proposes the result. CloudSafe pages,
 * secret-tainted context and invalid prompts are refused before any call.
 */
export const refreshAiBlock = async (
  editor: Editor,
  blockId: string,
  options: AiBlockRefreshOptions = {}
): Promise<AiBlockRefreshOutcome> => {
  const entry = findAiBlock(editor, blockId);

  if (!entry) return { reason: 'block-not-found', status: 'refused' };

  const block = entry[0];
  const scope = (block.contextScope as AiBlockContextScope) ?? 'page';
  const contextTargetId =
    typeof block.contextTargetId === 'string' && block.contextTargetId
      ? block.contextTargetId
      : undefined;
  const prompt = typeof block.prompt === 'string' ? block.prompt : '';
  const sections = collectAiBlockSections(
    editor,
    blockId,
    scope,
    contextTargetId
  );
  const payload = await compileAiBlockRefreshPayload({
    approvedApprovalDigestSha256: options.approvedApprovalDigestSha256,
    blockId,
    canReadSection: () => true,
    contextScope: scope,
    contextTargetId,
    docMeta: options.docMeta,
    frontmatter: options.frontmatter,
    nonce: crypto.randomUUID().replaceAll('-', ''),
    pageId: options.pageId ?? 'page',
    prompt,
    requireApprovedDigest: !!options.approvedApprovalDigestSha256,
    sections,
    spaceId: options.spaceId ?? 'local',
  });

  if (!payload.allowed) return { reason: payload.code, status: 'refused' };

  const tokenKey = sourceRecordKey(options.pageId, blockId);
  const refreshToken = nextEditorRefreshToken(editor, tokenKey);

  const included = sections.filter((section) =>
    payload.includedSectionIds.includes(section.sectionId)
  );
  const output = options.onRefresh
    ? await options.onRefresh({
        blockId,
        contextScope: scope,
        contextTargetId,
        includedSectionIds: payload.includedSectionIds,
        prompt,
        sections: included,
        signal: options.signal,
        spotlitContext: payload.spotlitContext,
        spotlitPrompt: payload.spotlitPrompt,
        systemPreamble: payload.systemPreamble,
        onChunk: options.onStreamChunk,
      })
    : synthesizeLocally(included);

  if (options.signal?.aborted) return { reason: 'aborted', status: 'refused' };
  if (currentEditorRefreshToken(editor, tokenKey) !== refreshToken) {
    return { reason: 'superseded', status: 'refused' };
  }

  const refreshedAt = options.now?.() ?? Date.now();
  // Fingerprints what the model read, so an edit made while it wrote already
  // marks the new body stale.
  const sourceHash = computeAiBlockSourceHash(sections);
  const changeId = applyAiBlockRefresh(
    editor,
    blockId,
    toRefreshBody(editor, output),
    refreshedAt,
    sourceHash
  );

  if (!changeId) return { reason: 'proposal-refused', status: 'refused' };

  writeSourceRecordByKey(sourceRecordKey(options.pageId, blockId), {
    refreshedAt,
    sourceHash,
  });

  return { changeId, refreshedAt, sourceHash, status: 'proposed' };
};
