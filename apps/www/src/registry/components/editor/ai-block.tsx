'use client';

import { cn } from 'cn';
import {
  ChevronDownIcon,
  LockIcon,
  PencilIcon,
  RefreshCwIcon,
  SquareIcon,
} from 'lucide-react';
import {
  createEditorView,
  type Descendant,
  type Editor,
  type ElementNode,
  openSpeculativeLane,
  PLUGINS,
  type SpeculativeLane,
  isElementNode,
  isElementType,
  nodeText,
  nodesAbove,
  nodesGet,
  nodesInsert,
  nodesRemove,
  nodesReplaceChildren,
  nodesToArray,
  valueGet,
} from 'platejs';
import {
  AI_BLOCK_DEFAULT_AUTHOR_ID,
  AI_BLOCK_MAX_PROMPT_CHARS,
  type AiBlockContextScope,
  type AiBlockContextSection,
  compileAiBlockRefreshPayload,
  computeAiBlockPromptDigestSha256,
  INLINE_TAB_ITEM_TYPE,
  inspectAiBlockCloudSafe,
} from 'platejs/ai/blocks';
import {
  type AuthoredChange,
  AuthoredPlugin,
  authoredChanges,
  authoredDecide,
  authoredOutcome,
  authoredPropose,
  authoredReviewOf,
  authoredSetView,
  authoredView as plateAuthoredView,
  authoredWithdraw,
} from 'platejs/authored';
import { isComposingKeyEvent } from 'platejs/dom';
import { MarkdownPlugin, markdownParseSlice } from 'platejs/markdown';
import {
  type EditorElementProps,
  EditorElement,
  toReactPlugin,
  useEditor,
  useEditorSelector,
  useForeignSurface,
  useSpeculativeLane,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';

import {
  AI_BLOCK_TYPE,
  BaseAiBlockPlugin,
  setAiBlockConfig,
  flattenNestedAiBlocks,
} from './ai-block-plugin';

export const AiBlockPlugin = toReactPlugin(BaseAiBlockPlugin);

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

export type AiBlockRefreshOutcome =
  | Readonly<{
      changeId: string;
      refreshedAt: number;
      /** `computeAiBlockSourceHash` of the sections this refresh read. */
      sourceHash: string;
      status: 'proposed';
    }>
  | Readonly<{ reason: string; status: 'refused' }>;

const isAiBlock = (node: unknown): node is ElementNode =>
  isElementType(node, AI_BLOCK_TYPE);

const findAiBlock = (editor: Editor, blockId: string) =>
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
  (node.type === PLUGINS.heading || typeof node.level === 'number');

/** A heading keeps its node id as its section id, so a stored target survives edits above it. */
const sectionIdOf = (node: Descendant, index: number) =>
  isHeading(node) &&
  isElementNode(node) &&
  typeof node.id === 'string' &&
  node.id
    ? node.id
    : `section-${index}`;

type PageSection = {
  hasBlock: boolean;
  markdown: string;
  sectionId: string;
  title?: string;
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

export type AiBlockHeadingSection = Readonly<{
  /** Whether the AI block sits in this section. */
  hasBlock: boolean;
  markdown: string;
  sectionId: string;
  title: string;
}>;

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

type AiBlockSourceRecord = Readonly<{
  refreshedAt: number;
  sourceHash: string;
}>;

// The `ai_block` schema is closed, so the last refreshed fingerprint lives
// beside the document: in memory, and in `localStorage` across reloads.
const sourceRecords = new Map<string, AiBlockSourceRecord | null>();
const sourceListeners = new Set<() => void>();

const sourceRecordKey = (pageId: string | undefined, blockId: string) =>
  `ai-block-source:${pageId ?? 'local'}:${blockId}`;

const readSourceRecord = (key: string): AiBlockSourceRecord | null => {
  const cached = sourceRecords.get(key);

  if (cached !== undefined) return cached;

  let record: AiBlockSourceRecord | null = null;

  try {
    const parsed: unknown = JSON.parse(
      globalThis.localStorage?.getItem(key) ?? 'null'
    );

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

  sourceRecords.set(key, record);

  return record;
};

const writeSourceRecord = (key: string, record: AiBlockSourceRecord) => {
  sourceRecords.set(key, record);

  try {
    globalThis.localStorage?.setItem(key, JSON.stringify(record));
  } catch {
    // Private mode can reject writes; the in-memory record still applies.
  }

  for (const listener of [...sourceListeners]) listener();
};

const subscribeSourceRecords = (listener: () => void) => {
  sourceListeners.add(listener);

  return () => {
    sourceListeners.delete(listener);
  };
};

/** Reads the cached refresh record for an AI block from memory or `localStorage`. */
export const readAiBlockSourceRecord = (
  pageId: string | undefined,
  blockId: string
): AiBlockSourceRecord | null =>
  readSourceRecord(sourceRecordKey(pageId, blockId));

/** Clears both the in-memory refresh cache and `ai-block-source:*` localStorage keys. */
export const clearAiBlockSourceRecords = (): void => {
  sourceRecords.clear();

  try {
    const ls = globalThis.localStorage;
    if (ls) {
      const keys: string[] = [];
      for (let i = 0; i < ls.length; i += 1) {
        const key = ls.key(i);
        if (key?.startsWith('ai-block-source:')) keys.push(key);
      }
      for (const key of Object.keys(ls)) {
        if (key.startsWith('ai-block-source:') && !keys.includes(key)) {
          keys.push(key);
        }
      }
      for (const key of keys) ls.removeItem(key);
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
    type: PLUGINS.paragraph,
  }));
};

/** Parses model Markdown into blocks when the editor has Markdown, else splits it into paragraphs. */
const toRefreshBody = (
  editor: Editor,
  output: string | readonly string[]
): Descendant[] => {
  const markdown = editor.plugin(MarkdownPlugin);

  if (typeof output === 'string' && markdown.installed) {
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
  const authored = editor.plugin(AuthoredPlugin);

  if (!authored.installed) return [];

  return authoredChanges(editor).items.filter(
    (change) =>
      change.authorId === AI_BLOCK_DEFAULT_AUTHOR_ID &&
      change.data?.blockId === blockId
  );
};

const sameBlockContent = (
  left: Descendant | undefined,
  right: Descendant | undefined
): boolean =>
  isElementNode(left) &&
  isElementNode(right) &&
  left.type === right.type &&
  nodeText(left) === nodeText(right);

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
  if (!editor.plugin(AuthoredPlugin).installed) return null;

  const prior = getAiBlockRefreshChanges(editor, blockId);
  const changeId = `${blockId}:${crypto.randomUUID()}`;
  let proposed = false;

  createEditorView(editor, { authorId: AI_BLOCK_DEFAULT_AUTHOR_ID }).update(
    (tx) => {
      tx.history.newBatch();

      const entry = nodesToArray(tx, {
        at: [],
        match: (node: Descendant) =>
          isAiBlock(node) && node.blockId === blockId,
      }).at(0);

      if (!entry) return;
      if (prior.length > 0) authoredWithdraw(tx, prior);
      authoredPropose(tx, {
        changeId,
        data: {
          blockId,
          kind: 'ai-block-refresh',
          refreshedAt,
          ...(sourceHash ? { sourceHash } : {}),
        },
      });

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

      if (unchangedCount > 0 && !identical) {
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

  return proposed ? changeId : null;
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

  writeSourceRecord(sourceRecordKey(options.pageId, blockId), {
    refreshedAt,
    sourceHash,
  });

  return { changeId, refreshedAt, sourceHash, status: 'proposed' };
};

type AiBlockRefreshContextValue = Omit<
  AiBlockRefreshOptions,
  'onStreamChunk' | 'signal'
>;

const AiBlockRefreshContext = React.createContext<AiBlockRefreshContextValue>(
  {}
);

/** Supplies the page's CloudSafe metadata and model call to every AI block below it. */
export function AiBlockRefreshProvider({
  children,
  ...value
}: AiBlockRefreshContextValue & { children: React.ReactNode }) {
  return (
    <AiBlockRefreshContext value={value}>{children}</AiBlockRefreshContext>
  );
}

const SCOPE_LABELS: Record<AiBlockContextScope, string> = {
  page: 'Whole page',
  section: 'This section',
  tab: 'This tab',
};

const HEADING_VALUE_PREFIX = 'heading:';

const PROMPT_STARTERS = [
  {
    label: 'Summarize',
    prompt: 'Summarize the key points in concise bullets.',
  },
  {
    label: 'Action items',
    prompt: 'Extract action items with owners and dates.',
  },
  { label: 'Key risks', prompt: 'List the main risks and open questions.' },
];

const REFUSAL_COPY: Record<string, string> = {
  'cloudsafe-blocked': 'AI is blocked on this page.',
  'invalid-prompt': 'Write a prompt first.',
  'prompt-drift-requires-approval':
    'The prompt changed since it was approved. Ask an owner to approve it.',
  'secret-taint-blocked': 'The context holds a secret, so nothing was sent.',
};

const formatTime = (ms: number) =>
  new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

const findSectionTitle = (editor: Editor, sectionId: string) => {
  const heading = (valueGet(editor).children as Descendant[]).find(
    (node, index) => isHeading(node) && sectionIdOf(node, index) === sectionId
  );

  return heading ? nodeText(heading).trim() : null;
};

// Initial AI blocks hold a schema-required empty placeholder paragraph; when
// the first refresh replaces it as a tracked proposal, collapse that empty
// deleted placeholder so it does not leave a blank line above the new body.
const COLLAPSE_EMPTY_DELETED_PLACEHOLDER =
  '[&_[data-widget-content]>[data-editor-node=element][data-editor-authored-kind~=delete]:first-child]:m-0 [&_[data-widget-content]>[data-editor-node=element][data-editor-authored-kind~=delete]:first-child]:h-0 [&_[data-widget-content]>[data-editor-node=element][data-editor-authored-kind~=delete]:first-child]:overflow-hidden [&_[data-widget-content]>[data-editor-node=element][data-editor-authored-kind~=delete]:first-child]:p-0 [&_[data-widget-content]>[data-editor-node=element][data-editor-authored-kind~=delete]:first-child]:after:content-none';

type AiBlockPromptConfig = {
  contextScope: AiBlockContextScope;
  contextTargetId: string | undefined;
  prompt: string;
};

export function AiBlockElement(
  props: EditorElementProps<typeof AiBlockPlugin>
) {
  const { element } = props;
  const editor = useEditor();
  const refreshContext = React.use(AiBlockRefreshContext);
  const blockId = typeof element.blockId === 'string' ? element.blockId : '';
  const prompt = typeof element.prompt === 'string' ? element.prompt : '';
  const scope = (element.contextScope ?? 'page') as AiBlockContextScope;
  const targetId =
    scope === 'section' &&
    typeof element.contextTargetId === 'string' &&
    element.contextTargetId
      ? element.contextTargetId
      : undefined;
  const readOnly = useEditorSelector((current) => current.state.readOnly, {
    dependsOn: 'readOnly',
  });
  const targetTitle = useEditorSelector((current) =>
    targetId ? findSectionTitle(current, targetId) : null
  );
  const pendingAt = useEditorSelector(
    (current) => {
      const change = getAiBlockRefreshChanges(current, blockId).at(-1);
      const at = change?.data?.refreshedAt;

      return typeof at === 'number' ? at : null;
    },
    { dependsOn: 'authored' }
  );
  const pendingSourceHash = useEditorSelector(
    (current) => {
      const change = getAiBlockRefreshChanges(current, blockId).at(-1);
      const hash = change?.data?.sourceHash;

      return typeof hash === 'string' ? hash : null;
    },
    { dependsOn: 'authored' }
  );
  const sourceKey = sourceRecordKey(refreshContext.pageId, blockId);
  const storedSource = React.useSyncExternalStore(
    subscribeSourceRecords,
    () => readSourceRecord(sourceKey),
    () => null
  );
  const revision = useEditorSelector((current) => current.state.version, {
    dependsOn: 'document',
  });
  const authoredView = useEditorSelector(
    (current) => {
      const authored = current.plugin(AuthoredPlugin);

      return authored.installed ? plateAuthoredView(current) : null;
    },
    { dependsOn: 'authored' }
  );
  const lastIntentRef = React.useRef<'edit' | 'propose'>('propose');
  const viewIntent =
    authoredView && 'intent' in authoredView ? authoredView.intent : null;
  const showingChanges = !authoredView || !('preview' in authoredView);
  const hasEmptyDeletedPlaceholder = useEditorSelector(
    (current) => {
      const first = findAiBlock(current, blockId)?.[0].children[0];

      if (
        !isElementType(first, PLUGINS.paragraph) ||
        nodeText(first).trim() !== ''
      ) {
        return false;
      }

      const authored = current.plugin(AuthoredPlugin);

      return (
        authored.installed &&
        authoredReviewOf(current, first).marks.some(
          (mark) => mark.kind === 'delete'
        )
      );
    },
    { dependsOn: 'authored' }
  );
  const collapseEmptyDeletedPlaceholder =
    pendingAt !== null && showingChanges && hasEmptyDeletedPlaceholder;
  const [lastRefresh, setLastRefresh] = React.useState<{
    changeId: string;
    refreshedAt: number;
    sourceHash: string;
  } | null>(null);
  const lastOutcome = useEditorSelector(
    (current) =>
      lastRefresh ? authoredOutcome(current, lastRefresh.changeId) : null,
    { dependsOn: 'authored' }
  );
  const [busy, setBusy] = React.useState(false);
  // Streamed Markdown lives in a speculative lane so it never reaches undo
  // history or the sync outbox before the refresh proposes it.
  const laneId = `ai-block:${blockId}`;
  const laneRef = React.useRef<SpeculativeLane | null>(null);
  const laneSnapshot = useSpeculativeLane(laneId, editor);
  const [fallbackMarkdown, setFallbackMarkdown] = React.useState('');
  const streamingMarkdown =
    laneSnapshot?.status === 'active' &&
    typeof laneSnapshot.hypothesisTail === 'string'
      ? laneSnapshot.hypothesisTail
      : fallbackMarkdown;
  const [failure, setFailure] = React.useState<string | null>(null);
  const [editing, setEditing] = React.useState(false);
  const [reviewedPrompt, setReviewedPrompt] = React.useState(prompt);
  const [promptEdited, setPromptEdited] = React.useState(false);
  const abortRef = React.useRef<AbortController | null>(null);
  const cloudSafe = inspectAiBlockCloudSafe({
    docMeta: refreshContext.docMeta,
    frontmatter: refreshContext.frontmatter,
  });
  const isPreview = authoredView !== null && 'preview' in authoredView;
  const effectiveReadOnly = readOnly || isPreview;
  const hasPrompt = prompt.trim().length > 0;
  const hasBodyContent = nodeText(element).trim().length > 0;
  const showForm = !effectiveReadOnly && (editing || !hasPrompt);
  const hideEmptyBody =
    !hasBodyContent && !busy && (showForm || effectiveReadOnly);
  const {
    attach: attachChromeSurface,
    exit: exitChromeSurface,
    surfaceProps: chromeSurfaceProps,
  } = useForeignSurface({
    at: element,
    exitOnEscape: effectiveReadOnly ? false : 'block',
    onExit: () => {
      if (editing && hasPrompt) {
        setEditing(false);
      }
      return false;
    },
    undo: effectiveReadOnly
      ? undefined
      : { focusPolicy: 'preserve', mode: 'host' },
  });
  const { attach: attachStatusSurface, surfaceProps: statusSurfaceProps } =
    useForeignSurface({
      at: element,
      exitOnEscape: effectiveReadOnly ? false : 'block',
      undo: effectiveReadOnly
        ? undefined
        : { focusPolicy: 'preserve', mode: 'host' },
    });
  const lastSourceHash =
    lastRefresh?.sourceHash ?? pendingSourceHash ?? storedSource?.sourceHash;
  const [currentSourceHash, setCurrentSourceHash] = React.useState<
    string | null
  >(null);
  const isStale =
    !busy && currentSourceHash !== null && currentSourceHash !== lastSourceHash;

  // Hashing reads the whole scope, so it waits for a pause in the edits and
  // never runs for a block that was not refreshed yet.
  React.useEffect(() => {
    const timer = setTimeout(() => {
      if (!lastSourceHash) return;

      setCurrentSourceHash(
        computeAiBlockSourceHash(
          collectAiBlockSections(editor, blockId, scope, targetId)
        )
      );
    }, 250);

    return () => clearTimeout(timer);
  }, [blockId, editor, lastSourceHash, revision, scope, targetId]);

  React.useEffect(() => {
    let live = true;

    void Promise.all([
      computeAiBlockPromptDigestSha256(reviewedPrompt.trim()),
      computeAiBlockPromptDigestSha256(prompt.trim()),
    ]).then(([reviewed, current]) => {
      if (live) setPromptEdited(reviewed !== current);
    });

    return () => {
      live = false;
    };
  }, [prompt, reviewedPrompt]);

  const closeLane = React.useCallback(() => {
    try {
      laneRef.current?.abort();
    } catch {
      // The lane already closed.
    }
    laneRef.current = null;
  }, []);

  React.useEffect(
    () => () => {
      abortRef.current?.abort();
      closeLane();
    },
    [closeLane]
  );

  React.useEffect(() => {
    if (viewIntent) lastIntentRef.current = viewIntent;
  }, [viewIntent]);

  const refresh = async (nextPrompt = prompt) => {
    const controller = new AbortController();

    abortRef.current = controller;
    setBusy(true);
    setFailure(null);
    setFallbackMarkdown('');
    closeLane();

    const path = findAiBlock(editor, blockId)?.[1];

    try {
      if (path) {
        const laneOptions: Record<string, unknown> = {
          anchor: { at: path, kind: 'block' },
          hypothesisTail: '',
          id: laneId,
          onConflict: 'remap',
        };
        laneRef.current = openSpeculativeLane(editor, laneOptions);
      }
    } catch {
      laneRef.current = null;
    }

    const onStreamChunk = (markdown: string) => {
      const lane = laneRef.current;

      if (!lane) {
        setFallbackMarkdown(markdown);
        return;
      }
      try {
        lane.revise({ hypothesisTail: markdown });
      } catch {
        closeLane();
        setFallbackMarkdown(markdown);
      }
    };

    try {
      const outcome = await refreshAiBlock(editor, blockId, {
        ...refreshContext,
        signal: controller.signal,
        onStreamChunk,
      });

      if (outcome.status === 'proposed') {
        setLastRefresh(outcome);
        setReviewedPrompt(nextPrompt);
      } else if (outcome.reason !== 'aborted') {
        setFailure(REFUSAL_COPY[outcome.reason] ?? 'Refresh was refused.');
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setFailure(
          error instanceof Error && error.message
            ? error.message
            : 'Refresh failed. Try again.'
        );
      }
    } finally {
      closeLane();
      setBusy(false);
      setFallbackMarkdown('');
    }
  };

  const saveConfig = (next: AiBlockPromptConfig) => {
    setEditing(false);

    if (
      next.prompt === prompt &&
      next.contextScope === scope &&
      next.contextTargetId === targetId
    ) {
      return;
    }

    editor.update((tx) => {
      setAiBlockConfig(tx, blockId, next);
    });
    setReviewedPrompt(next.prompt);
    void refresh(next.prompt);
  };

  const toggleChanges = () => {
    authoredSetView(
      editor,
      showingChanges
        ? { preview: 'proposed' }
        : { intent: lastIntentRef.current }
    );
  };

  const decide = (action: 'accept' | 'reject') => {
    const changes = getAiBlockRefreshChanges(editor, blockId);

    if (changes.length === 0) return;
    // A preview view takes no writes, so deciding returns to inline changes.
    if (!showingChanges) {
      authoredSetView(editor, { intent: lastIntentRef.current });
    }

    editor.update((tx) => {
      authoredDecide(tx, [{ action, changes }]);
    });
  };

  const scopeLabel = targetId
    ? targetTitle
      ? `Section · ${targetTitle}`
      : 'Section not found'
    : SCOPE_LABELS[scope];
  const initialStatus = hasBodyContent
    ? (refreshContext.initialStatusByBlockId?.[blockId] ?? null)
    : null;
  const status = busy
    ? null
    : pendingAt !== null
      ? `Refreshed ${formatTime(pendingAt)} · Proposed update`
      : lastRefresh && lastOutcome === 'accepted'
        ? `Updated ${formatTime(lastRefresh.refreshedAt)}`
        : lastRefresh && lastOutcome === 'rejected'
          ? 'Last refresh rejected'
          : initialStatus;
  const canReview = pendingAt !== null && (!readOnly || isPreview) && !busy;

  return (
    <EditorElement
      {...props}
      className="group/ai-block my-2 overflow-hidden rounded-lg border border-border bg-card shadow-2xs"
      data-slot="ai-block"
    >
      <div
        {...chromeSurfaceProps}
        ref={attachChromeSurface}
        data-slot="ai-block-chrome"
      >
        {showForm ? (
          <AiBlockPromptForm
            blockId={blockId}
            editing={editing}
            hasBody={!hideEmptyBody}
            prompt={prompt}
            scope={scope}
            targetId={targetId}
            onCancel={hasPrompt ? () => setEditing(false) : undefined}
            onExitSurface={() => exitChromeSurface('block')}
            onSubmit={saveConfig}
          />
        ) : (
          <div
            className={cn(
              'flex flex-col gap-1.5 bg-muted/30 px-4 py-2 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-2',
              !hideEmptyBody && 'border-b border-border/80'
            )}
            data-slot="ai-block-header"
          >
            <div className="flex min-w-0 flex-1 items-start gap-2 sm:grow-999 sm:basis-40 sm:items-center">
              <PlateAiIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground sm:mt-0" />
              <span
                className={cn(
                  'line-clamp-2 min-w-0 flex-1 text-sm sm:line-clamp-1',
                  hasPrompt
                    ? 'font-medium text-foreground/90'
                    : 'text-muted-foreground'
                )}
                title={prompt}
              >
                {hasPrompt ? prompt : 'AI block without a prompt'}
              </span>
            </div>
            <div
              className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-2.5 sm:grow md:gap-y-1 pointer-coarse:gap-y-2.5"
              data-slot="ai-block-actions"
            >
              {isStale && (
                <span
                  className="inline-flex h-6 shrink-0 items-center gap-1 rounded-full border border-amber-500/25 bg-amber-500/12 px-2 text-xs font-medium text-amber-800 dark:text-amber-300"
                  data-slot="ai-block-stale"
                  data-testid="ai-block-stale-badge"
                  role="status"
                  title="The content this block reads changed since its last refresh"
                >
                  <span className="size-1.5 rounded-full bg-amber-500" />
                  Source changed
                </span>
              )}
              {effectiveReadOnly ? (
                <span
                  className="inline-flex h-6 max-w-full items-center rounded-md border border-border/80 bg-background px-2 text-xs text-muted-foreground sm:max-w-56"
                  data-slot="ai-block-scope"
                >
                  <span className="truncate">{scopeLabel}</span>
                </span>
              ) : (
                <button
                  aria-label={`Scope: ${scopeLabel}`}
                  className="extend-touch-target inline-flex h-6 max-w-full items-center rounded-md border border-border/80 bg-background px-2 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50 max-md:after:-inset-y-2.5 sm:max-w-56 pointer-coarse:after:-inset-y-2.5"
                  data-slot="ai-block-scope"
                  disabled={busy}
                  title="Edit scope and prompt"
                  type="button"
                  onClick={() => setEditing(true)}
                  onMouseDown={(event) => event.preventDefault()}
                >
                  <span className="truncate">{scopeLabel}</span>
                </button>
              )}
              {effectiveReadOnly ? null : (
                <div className="ms-auto flex shrink-0 items-center gap-2 md:gap-0.5 pointer-coarse:gap-2">
                  <Button
                    aria-label="Edit AI prompt"
                    className="size-10 min-h-10 min-w-10 touch-manipulation rounded-md border border-border/80 bg-background text-muted-foreground md:size-7 md:min-h-0 md:min-w-0 md:border-transparent md:bg-transparent pointer-coarse:size-10 pointer-coarse:min-h-10 pointer-coarse:min-w-10 pointer-coarse:border-border/80 pointer-coarse:bg-background"
                    disabled={busy}
                    size="icon"
                    type="button"
                    variant="ghost"
                    onClick={() => setEditing(true)}
                    onMouseDown={(event) => event.preventDefault()}
                  >
                    <PencilIcon />
                  </Button>
                  {busy ? (
                    <Button
                      className="h-10 min-h-10 touch-manipulation gap-1.5 rounded-md border border-border/80 bg-background px-3 text-xs md:h-7 md:min-h-0 md:gap-1 md:border-transparent md:bg-transparent md:px-2 pointer-coarse:h-10 pointer-coarse:min-h-10 pointer-coarse:gap-1.5 pointer-coarse:border-border/80 pointer-coarse:bg-background pointer-coarse:px-3"
                      data-ai-block-action="stop"
                      size="sm"
                      type="button"
                      variant="ghost"
                      onClick={() => abortRef.current?.abort()}
                      onMouseDown={(event) => event.preventDefault()}
                    >
                      <SquareIcon className="fill-current" />
                      Stop
                    </Button>
                  ) : (
                    <Button
                      className={cn(
                        'h-10 min-h-10 touch-manipulation gap-1.5 rounded-md border px-3 text-xs md:h-7 md:min-h-0 md:gap-1 md:px-2 pointer-coarse:h-10 pointer-coarse:min-h-10 pointer-coarse:gap-1.5 pointer-coarse:px-3',
                        isStale && cloudSafe.allowed
                          ? 'border-amber-500/30 bg-amber-500/12 text-amber-800 hover:bg-amber-500/20 hover:text-amber-900 dark:text-amber-300 dark:hover:bg-amber-500/20 dark:hover:text-amber-200'
                          : 'border-border bg-background text-foreground shadow-2xs hover:bg-accent hover:text-accent-foreground'
                      )}
                      data-ai-block-action="refresh"
                      data-stale={isStale || undefined}
                      disabled={!cloudSafe.allowed}
                      size="sm"
                      title={
                        cloudSafe.allowed
                          ? 'Refresh as a tracked suggestion'
                          : 'AI is blocked on this page'
                      }
                      type="button"
                      variant="ghost"
                      onClick={() => void refresh()}
                      onMouseDown={(event) => event.preventDefault()}
                    >
                      {cloudSafe.allowed ? <RefreshCwIcon /> : <LockIcon />}
                      Refresh
                    </Button>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
        {busy ? (
          <div
            className="border-b border-border/70 px-4 py-2"
            data-slot="ai-block-stream"
          >
            <div
              className="flex items-center gap-1.5 text-xs text-muted-foreground"
              role="status"
            >
              <PlateAiIcon
                className="size-3"
                state={streamingMarkdown ? 'writing' : 'thinking'}
              />
              Generating…
            </div>
            {streamingMarkdown ? (
              <div className="mt-1.5 text-sm/6 whitespace-pre-wrap text-foreground/90">
                {streamingMarkdown}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
      <div
        className={cn(
          hideEmptyBody
            ? 'h-0 overflow-hidden'
            : [
                'px-4 py-2',
                collapseEmptyDeletedPlaceholder &&
                  COLLAPSE_EMPTY_DELETED_PLACEHOLDER,
              ],
          busy && 'pointer-events-none opacity-40'
        )}
        data-slot="ai-block-body"
      >
        {props.children}
      </div>
      <div {...statusSurfaceProps} ref={attachStatusSurface}>
        {!cloudSafe.allowed || promptEdited || status || failure ? (
          <div
            className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border/70 bg-muted/40 px-4 py-1.5 text-xs text-muted-foreground"
            data-slot="ai-block-status"
          >
            <div
              aria-live="polite"
              className="flex min-w-0 flex-1 items-center gap-x-2.5 gap-y-1"
            >
              {cloudSafe.allowed ? null : (
                <span
                  className="inline-flex shrink-0 items-center gap-1 text-amber-700 dark:text-amber-400"
                  title="AI refresh is blocked on this page"
                >
                  <LockIcon className="size-3" />
                  AI blocked
                </span>
              )}
              {promptEdited ? (
                <span className="truncate text-amber-700 dark:text-amber-400">
                  Prompt edited. Review it before refreshing.
                </span>
              ) : null}
              {status ? <span className="truncate">{status}</span> : null}
              {failure ? (
                <span className="truncate text-destructive">{failure}</span>
              ) : null}
            </div>
            {canReview ? (
              <div className="ms-auto flex shrink-0 flex-wrap items-center justify-end gap-1.5">
                {authoredView && (
                  <Button
                    aria-pressed={showingChanges}
                    className="extend-touch-target h-10 min-h-10 px-3 text-xs text-muted-foreground md:h-7 md:min-h-0 md:px-2 pointer-coarse:h-10 pointer-coarse:min-h-10 pointer-coarse:px-3"
                    data-ai-block-action="show-changes"
                    size="sm"
                    type="button"
                    variant="ghost"
                    onClick={toggleChanges}
                    onMouseDown={(event) => event.preventDefault()}
                  >
                    {showingChanges ? 'Hide changes' : 'Show changes'}
                  </Button>
                )}
                <Button
                  className="extend-touch-target h-10 min-h-10 px-3 text-xs md:h-7 md:min-h-0 md:px-2 pointer-coarse:h-10 pointer-coarse:min-h-10 pointer-coarse:px-3"
                  data-ai-block-action="reject"
                  size="sm"
                  type="button"
                  variant="ghost"
                  onClick={() => decide('reject')}
                  onMouseDown={(event) => event.preventDefault()}
                >
                  Reject
                </Button>
                <Button
                  className="extend-touch-target h-10 min-h-10 px-3 text-xs md:h-7 md:min-h-0 md:px-2.5 pointer-coarse:h-10 pointer-coarse:min-h-10 pointer-coarse:px-3"
                  data-ai-block-action="accept"
                  size="sm"
                  type="button"
                  variant={showForm ? 'outline' : 'default'}
                  onClick={() => decide('accept')}
                  onMouseDown={(event) => event.preventDefault()}
                >
                  Accept
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </EditorElement>
  );
}

function AiBlockPromptForm({
  blockId,
  editing,
  hasBody = true,
  onCancel,
  onExitSurface,
  onSubmit,
  prompt,
  scope,
  targetId,
}: {
  blockId: string;
  /** The user opened the form, as opposed to a block that has no prompt yet. */
  editing: boolean;
  hasBody?: boolean;
  prompt: string;
  scope: AiBlockContextScope;
  targetId: string | undefined;
  onExitSurface?: () => boolean;
  onSubmit: (next: AiBlockPromptConfig) => void;
  onCancel?: () => void;
}) {
  const editor = useEditor();
  const textareaRef = React.useRef<HTMLTextAreaElement>(null);
  const [draft, setDraft] = React.useState(prompt);
  const [context, setContext] = React.useState<string>(
    targetId ? `${HEADING_VALUE_PREFIX}${targetId}` : scope
  );
  // The form mounts when it opens, so the page is read once per open.
  const [page] = React.useState(() => {
    const selected = nodesAbove(editor, { type: AI_BLOCK_TYPE })?.[0];
    const path = nodesToArray(editor, {
      at: [],
      match: (node: Descendant) => isAiBlock(node) && node.blockId === blockId,
    }).at(0)?.[1];

    return {
      headings: listAiBlockHeadingSections(editor, blockId),
      insideTab:
        !!path &&
        !!nodesAbove(editor, { at: path, type: INLINE_TAB_ITEM_TYPE }),
      // A block the slash menu just inserted holds the selection.
      takesFocus:
        editing || (isAiBlock(selected) && selected.blockId === blockId),
    };
  });

  React.useEffect(() => {
    const textarea = textareaRef.current;

    if (!page.takesFocus || !textarea) return;

    textarea.focus();
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  }, [page.takesFocus]);
  const contextHeading = context.startsWith(HEADING_VALUE_PREFIX)
    ? context.slice(HEADING_VALUE_PREFIX.length)
    : undefined;
  const contextTitle = page.headings.find(
    (section) => section.sectionId === contextHeading
  )?.title;

  return (
    <form
      className={cn(
        'flex flex-col gap-2 bg-muted/30 p-3',
        hasBody && 'border-b border-border/80'
      )}
      data-slot="ai-block-form"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit({
          contextScope: contextHeading
            ? 'section'
            : (context as AiBlockContextScope),
          contextTargetId: contextHeading,
          prompt: draft.trim(),
        });
      }}
    >
      <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <PlateAiIcon className="size-3.5" />
        AI block
      </div>
      <Textarea
        ref={textareaRef}
        aria-label="Prompt"
        className="min-h-20 resize-none bg-background text-sm [@media(pointer:coarse)]:text-base"
        maxLength={AI_BLOCK_MAX_PROMPT_CHARS}
        placeholder="Describe what this AI block should write or keep updated…"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (isComposingKeyEvent(event)) return;
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          } else if (event.key === 'Escape') {
            if (onCancel) {
              event.preventDefault();
              event.stopPropagation();
              onCancel();
              onExitSurface?.();
            } else if (onExitSurface?.()) {
              event.preventDefault();
              event.stopPropagation();
            }
          }
        }}
      />
      {draft.trim() ? null : (
        <div className="flex flex-wrap gap-1.5" data-slot="ai-block-starters">
          {PROMPT_STARTERS.map((starter) => (
            <Button
              key={starter.label}
              className="extend-touch-target h-10 min-h-10 rounded-full px-3 text-xs font-normal text-muted-foreground md:h-7 md:min-h-0 md:px-2.5 pointer-coarse:h-10 pointer-coarse:min-h-10 pointer-coarse:px-3"
              size="sm"
              type="button"
              variant="outline"
              onClick={() => {
                setDraft(starter.prompt);
                textareaRef.current?.focus();
              }}
            >
              {starter.label}
            </Button>
          ))}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger>
            <button
              aria-label="Context"
              className="flex h-10 min-h-10 max-w-full min-w-0 items-center gap-2 rounded-md border border-input bg-background px-3 text-sm shadow-xs outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring/50 md:h-8 md:min-h-0 md:px-2.5 pointer-coarse:h-10 pointer-coarse:min-h-10 pointer-coarse:px-3"
              data-value={context}
              type="button"
            >
              <span className="truncate">
                {contextHeading
                  ? `Section · ${contextTitle ?? 'not found'}`
                  : SCOPE_LABELS[context as AiBlockContextScope]}
              </span>
              <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            className="max-w-72 min-w-44 animate-none!"
          >
            <DropdownMenuRadioGroup value={context} onValueChange={setContext}>
              <DropdownMenuRadioItem value="page">
                {SCOPE_LABELS.page}
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="section">
                {SCOPE_LABELS.section}
              </DropdownMenuRadioItem>
              {page.insideTab || scope === 'tab' ? (
                <DropdownMenuRadioItem value="tab">
                  {SCOPE_LABELS.tab}
                </DropdownMenuRadioItem>
              ) : null}
              {page.headings.length > 0 ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel>Heading sections</DropdownMenuLabel>
                  {page.headings.map((section) => (
                    <DropdownMenuRadioItem
                      key={section.sectionId}
                      value={`${HEADING_VALUE_PREFIX}${section.sectionId}`}
                    >
                      <span className="truncate">{section.title}</span>
                    </DropdownMenuRadioItem>
                  ))}
                </>
              ) : null}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <div className="ms-auto flex items-center gap-1.5">
          {onCancel ? (
            <Button
              className="h-10 min-h-10 px-3 md:h-8 md:min-h-0 pointer-coarse:h-10 pointer-coarse:min-h-10"
              size="sm"
              type="button"
              variant="ghost"
              onClick={onCancel}
            >
              Cancel
            </Button>
          ) : null}
          <Button
            className="h-10 min-h-10 px-3 md:h-8 md:min-h-0 pointer-coarse:h-10 pointer-coarse:min-h-10"
            disabled={!draft.trim()}
            size="sm"
            type="submit"
          >
            {prompt.trim() ? 'Update' : 'Generate'}
          </Button>
        </div>
      </div>
    </form>
  );
}

export const AIBlockKit = [
  AiBlockPlugin.configure({ component: AiBlockElement }),
] as const;
