import { isElementNode, type NodeJSON } from 'platejs';
import {
  expandPromptCitations,
  formatPromptCite,
  parsePromptMessage,
  type PromptEditorItem,
} from 'platejs/agent/prompt';
import {
  type AgentConnectorManifest,
  computeConnectorManifestDigestSha256,
  type WorkspaceContextPage,
} from 'platejs/agent/runs';
import type { AIDiffSegment } from 'platejs/ai';
import type { Editor } from 'platejs/react';

import { resolveAIVisibleView } from '@/registry/components/editor/ai-lens';
import type { PromptInlineCitation } from '@/registry/components/editor/chat-inline-citations';
import {
  type DeckLayoutPlan,
  parseOutlineToSlidePlan,
} from '@/registry/components/editor/deck';
import {
  type ComposeMode,
  type Thread,
  type ToolProposalState,
  type WorkspaceAiCitation,
  type WorkspaceAiEdit,
  type WorkspaceAiToolActivity,
  type WorkspaceEntityLabel,
  clip,
  dedupe,
  plural,
  workspaceEntityTerms,
} from '@/registry/components/editor/workspace-ai-drawer-model';

const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;

export const MINUTE_MS = 60_000;
export const DAY_MS = 24 * 60 * MINUTE_MS;

export const startOfDay = (ms: number) => new Date(ms).setHours(0, 0, 0, 0);

/** Compact age for the chat list: `now`, `20m`, `19h`, `2d`, `5w`. */
export const formatAge = (ms: number, nowMs: number) => {
  const minutes = Math.floor(Math.max(0, nowMs - ms) / MINUTE_MS);

  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)}h`;
  if (minutes < 60 * 24 * 7) return `${Math.floor(minutes / (60 * 24))}d`;

  return `${Math.floor(minutes / (60 * 24 * 7))}w`;
};

/** `just now`, `12m ago`, `3h ago`, then a short date such as `Dec 6`. */
export const formatUpdated = (ms: number, nowMs: number) => {
  const minutes = Math.floor(Math.max(0, nowMs - ms) / MINUTE_MS);

  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)}h ago`;

  return new Date(ms).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
  });
};

/** Pinned chats first, then by recency under Today, Yesterday, and older. */
export const groupThreads = (threads: readonly Thread[], nowMs: number) => {
  const today = startOfDay(nowMs);
  const groups: Array<{ label: string; threads: Thread[] }> = [
    { label: 'Pinned', threads: [] },
    { label: 'Today', threads: [] },
    { label: 'Yesterday', threads: [] },
    { label: 'Previous 7 days', threads: [] },
    { label: 'Older', threads: [] },
  ];
  const sorted = [...threads].sort(
    (a, b) => (b.updatedAtMs ?? 0) - (a.updatedAtMs ?? 0)
  );

  for (const thread of sorted) {
    const updated = thread.updatedAtMs ?? 0;
    const index = thread.pinnedAtMs
      ? 0
      : updated >= today
        ? 1
        : updated >= today - DAY_MS
          ? 2
          : updated >= today - 7 * DAY_MS
            ? 3
            : 4;

    groups[index]?.threads.push(thread);
  }

  return groups.filter((group) => group.threads.length > 0);
};

export const threadLink = (threadId: string) => {
  const url = new URL(window.location.href);

  url.searchParams.set('chat', threadId);

  return url.toString();
};

export const describeRead = (
  tool: WorkspaceAiToolActivity,
  entityLabel: WorkspaceEntityLabel = 'page'
) => {
  if (tool.label) return tool.label;
  if (tool.status === 'running') return 'Reading workspace…';

  const { blocks = 0, pages = 0, records = 0 } = tool.counts ?? {};

  return [
    `Read ${plural(pages, entityLabel)}`,
    blocks > 0 && plural(blocks, 'block'),
    records > 0 && plural(records, 'database'),
  ]
    .filter(Boolean)
    .join(' · ');
};

export const patchBefore = (
  edit: WorkspaceAiEdit,
  blocks: Readonly<Record<string, string>>
) => {
  if (edit.mode === 'text') return edit.find;

  return edit.mode === 'replace' || edit.mode === 'delete'
    ? (blocks[edit.blockId] ?? '')
    : '';
};

export const patchAfter = (edit: WorkspaceAiEdit): string => {
  if (edit.mode === 'text') return edit.text;
  if ('markdown' in edit && typeof edit.markdown === 'string') {
    return edit.markdown;
  }
  if ('block' in edit && edit.block) return `New ${edit.block.type} block`;

  return '';
};

export const patchTarget = (
  edit: WorkspaceAiEdit,
  blocks: Readonly<Record<string, string>>
) => {
  const raw = blocks[edit.blockId];
  const text = raw ? sanitizePlainSnippet(raw) : '';
  const label = text ? clip(text, 48) : `Block ${edit.blockId.slice(0, 8)}`;

  if (edit.mode === 'insert_after') return `After “${label}”`;
  if (edit.mode === 'insert_before') return `Before “${label}”`;

  return label;
};

export const PATCH_DIFF_TONE: Record<AIDiffSegment['kind'], string> = {
  delete:
    'text-muted-foreground/80 line-through decoration-muted-foreground/60',
  equal: 'text-foreground',
  insert:
    'rounded-xs bg-emerald-500/15 px-0.5 text-emerald-800 dark:bg-emerald-400/15 dark:text-emerald-200',
};

export const PATCH_TEXT =
  'rounded-md px-2 py-1 text-xs leading-relaxed break-words whitespace-pre-wrap';

export type ReplyCitations = Readonly<{
  citations: readonly PromptInlineCitation[];
  entityLabel?: WorkspaceEntityLabel;
  onJump?: (citation: PromptInlineCitation) => void;
}>;

export const TOOL_PROPOSAL_BADGES: Readonly<
  Record<ToolProposalState['status'] | 'pending', string>
> = {
  approved: 'Approved',
  blocked: 'Blocked',
  pending: 'Approval required',
  running: 'Running…',
  skipped: 'Skipped',
};

export const HTTP_URL = /^https?:\/\//i;

export const citationUrl = (citation: WorkspaceAiCitation) =>
  citation.url ?? (HTTP_URL.test(citation.pageId) ? citation.pageId : null);

export const hostnameOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
};

export const MAX_SHOWN_CITATIONS = 3;

export const TABLE_SEPARATOR_ROW_RE =
  /^\s*\|?(?:\s*:?-{1,}:?\s*\|)+\s*:?-{1,}:?\s*\|?\s*$/gm;
export const HORIZONTAL_RULE_LINE_RE = /^\s*(?:[-*_]\s*){3,}$/gm;
export const TABLE_ALIGNMENT_TOKEN_RE = /(?:^|\s):?-{3,}:?(?=\s|$)/g;
const SNIPPET_BLOCK_PREFIX_RE = /^\s*(?:#{1,6}(?=\s|$)|>+\s?|\*\s+)/gm;
const SNIPPET_ESCAPE_OR_SYNTAX_RE =
  /\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])|(\|+)|([`~]+)|(?<![\p{L}\p{N}])(?:\*+|_+)(?=\S)|(?<=\S)(?:\*+|_+)(?![\p{L}\p{N}])/gu;

const PATCH_LINE_PREFIX_RE = /^\s*(?:#{1,6}\s+|>+\s?)/;
const PATCH_BULLET_LINE_RE = /^\s*[-*+]\s+(.*)$/;
const PATCH_ORDERED_LINE_RE = /^\s*\d+\.\s+(.*)$/;
const PATCH_BOLD_RE =
  /\*\*([^\n*][^\n]*?)\*\*|(?<![\p{L}\p{N}])__([^\n_][^\n]*?)__(?![\p{L}\p{N}])/gu;

const decodeSpaceEntity = (raw: string): string =>
  raw.replaceAll(/&#x20;/gi, ' ');

const unescapePatchText = (raw: string): string =>
  decodeSpaceEntity(raw)
    .replaceAll(/(?<!\\)!?\[((?:\\.|[^\]])*)\]\([^)]*\)/g, '$1')
    .replaceAll(/\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g, '$1');

const stripInlinePatchSyntax = (raw: string): string =>
  raw.replaceAll(
    SNIPPET_ESCAPE_OR_SYNTAX_RE,
    (_match, escaped: string | undefined, spaced: string | undefined) =>
      escaped ?? (spaced ? ' ' : '')
  );

/** Formats multi-line Markdown into unescaped plain preview text, keeping line breaks. */
export const sanitizePatchPreview = (raw: string): string =>
  raw
    .replaceAll(/\r\n?/g, '\n')
    .replaceAll(/```[^\n]*/g, '')
    .split('\n')
    .map((line) => {
      const stripped = line.replace(PATCH_LINE_PREFIX_RE, '');
      const bullet = PATCH_BULLET_LINE_RE.exec(stripped);
      const body = bullet ? (bullet[1] ?? '') : stripped;
      const clean = stripInlinePatchSyntax(unescapePatchText(body))
        .replaceAll(/[ \t]{2,}/g, ' ')
        .trimEnd();

      return bullet ? `• ${clean}` : clean;
    })
    .join('\n')
    .replaceAll(/\n{3,}/g, '\n\n')
    .trim();

export type PatchPreviewSegment = Readonly<{
  bold?: boolean;
  text: string;
}>;

export type PatchPreviewBlock =
  | Readonly<{
      items: ReadonlyArray<readonly PatchPreviewSegment[]>;
      kind: 'bullet' | 'ordered';
    }>
  | Readonly<{
      kind: 'paragraph';
      segments: readonly PatchPreviewSegment[];
    }>;

/** Splits a Markdown patch preview line into unescaped plain and bold text runs. */
export const parsePatchPreviewSegments = (
  raw: string
): readonly PatchPreviewSegment[] => {
  const normalized = raw
    .replaceAll(/\r\n?/g, '\n')
    .replaceAll(/```[^\n]*/g, '')
    .split('\n')
    .map((line) => unescapePatchText(line.replace(PATCH_LINE_PREFIX_RE, '')))
    .join('\n')
    .replaceAll(/\n{3,}/g, '\n\n')
    .trim();

  if (!normalized) return [];

  const segments: PatchPreviewSegment[] = [];
  let cursor = 0;

  for (const match of normalized.matchAll(PATCH_BOLD_RE)) {
    const start = match.index ?? 0;

    if (start > cursor) {
      const plain = stripInlinePatchSyntax(normalized.slice(cursor, start));

      if (plain) segments.push({ text: plain });
    }

    const boldText = stripInlinePatchSyntax(match[1] ?? match[2] ?? '');

    if (boldText) segments.push({ bold: true, text: boldText });
    cursor = start + match[0].length;
  }

  if (cursor < normalized.length) {
    const tail = stripInlinePatchSyntax(normalized.slice(cursor));

    if (tail) segments.push({ text: tail });
  }

  return segments;
};

/** Parses multi-line Markdown patch previews into structured list and paragraph blocks. */
export const parsePatchPreviewBlocks = (
  raw: string
): readonly PatchPreviewBlock[] => {
  const lines = raw
    .replaceAll(/\r\n?/g, '\n')
    .replaceAll(/```[^\n]*/g, '')
    .split('\n');
  const blocks: PatchPreviewBlock[] = [];
  let pendingList: {
    items: Array<readonly PatchPreviewSegment[]>;
    kind: 'bullet' | 'ordered';
  } | null = null;

  const flushList = () => {
    if (!pendingList) return;
    blocks.push({ items: pendingList.items, kind: pendingList.kind });
    pendingList = null;
  };

  for (const rawLine of lines) {
    const line = rawLine.replace(PATCH_LINE_PREFIX_RE, '').trim();

    if (!line) {
      flushList();
      continue;
    }

    const bullet = PATCH_BULLET_LINE_RE.exec(line);
    const ordered = bullet ? null : PATCH_ORDERED_LINE_RE.exec(line);
    const listMatch = bullet ?? ordered;

    if (listMatch) {
      const kind = bullet ? 'bullet' : 'ordered';
      const itemSegments = parsePatchPreviewSegments(listMatch[1] ?? '');

      if (itemSegments.length > 0) {
        if (!pendingList || pendingList.kind !== kind) {
          flushList();
          pendingList = { items: [], kind };
        }
        pendingList.items.push(itemSegments);
      }
      continue;
    }

    flushList();
    const paragraphSegments = parsePatchPreviewSegments(line);

    if (paragraphSegments.length > 0) {
      blocks.push({ kind: 'paragraph', segments: paragraphSegments });
    }
  }

  flushList();

  return blocks;
};

/** Strips raw Markdown syntax and table-alignment separator dashes from plain excerpts. */
export const sanitizePlainSnippet = (raw: string): string =>
  decodeSpaceEntity(raw)
    .replaceAll(TABLE_SEPARATOR_ROW_RE, ' ')
    .replaceAll(HORIZONTAL_RULE_LINE_RE, ' ')
    .replaceAll(/```[^\n]*/g, ' ')
    .replaceAll(/\\\r?\n/g, ' ')
    .replaceAll(/(?<!\\)!?\[((?:\\.|[^\]])*)\]\([^)]*\)/g, '$1')
    .replaceAll(SNIPPET_BLOCK_PREFIX_RE, ' ')
    .replaceAll(
      SNIPPET_ESCAPE_OR_SYNTAX_RE,
      (_match, escaped: string | undefined, spaced: string | undefined) =>
        escaped ?? (spaced ? ' ' : '')
    )
    .replaceAll(TABLE_ALIGNMENT_TOKEN_RE, ' ')
    .replaceAll(/\s+/g, ' ')
    .trim();

export type UserPromptSegmentBlock = Readonly<{
  kind: 'quote' | 'text';
  text: string;
}>;

/** Splits a serialized user prompt text segment into clean quote blocks and plain text runs. */
export const parseUserPromptBlocks = (
  segment: string
): readonly UserPromptSegmentBlock[] => {
  const normalized = decodeSpaceEntity(segment).replaceAll(/\r\n?/g, '\n');
  if (!/^[ \t]*>/m.test(normalized)) {
    return normalized ? [{ kind: 'text', text: normalized }] : [];
  }

  const blocks: UserPromptSegmentBlock[] = [];
  let quoteLines: string[] = [];
  let textLines: string[] = [];

  const flushQuote = () => {
    if (quoteLines.length === 0) return;
    const cleaned = sanitizePatchPreview(quoteLines.join('\n'));
    if (cleaned) blocks.push({ kind: 'quote', text: cleaned });
    quoteLines = [];
  };

  const flushText = () => {
    if (textLines.length === 0) return;
    const joined = textLines.join('\n').replace(/^\n+|\n+$/g, '');
    if (joined) blocks.push({ kind: 'text', text: joined });
    textLines = [];
  };

  for (const line of normalized.split('\n')) {
    const match = /^[ \t]*>(?:[ \t]?(.*))?$/.exec(line);
    if (match) {
      flushText();
      quoteLines.push(match[1] ?? '');
    } else {
      flushQuote();
      textLines.push(line);
    }
  }

  flushQuote();
  flushText();

  return blocks;
};

/** Numbers reply citations 1..N, in the order the inline `[n]` markers use. */
export const toInlineCitations = (
  citations: readonly WorkspaceAiCitation[]
): readonly PromptInlineCitation[] =>
  citations.map((citation, index) => {
    const url = citationUrl(citation);
    const web = citation.kind === 'web' || (!citation.kind && url !== null);
    const snippet = citation.snippet
      ? sanitizePlainSnippet(citation.snippet)
      : undefined;

    return {
      ...(citation.blockId ? { blockId: citation.blockId } : {}),
      index: index + 1,
      kind: web ? 'web' : 'page',
      ...(web ? {} : { pageId: citation.pageId }),
      ...(snippet ? { snippet } : {}),
      title: citation.title,
      ...(web ? { url: url ?? citation.pageId } : {}),
    };
  });

export const SLIDE_SEPARATOR_RE = /^\s{0,3}-{3,}\s*$/m;
export const SLIDE_HEADING_RE = /^#{1,2}\s+\S/gm;
export const MERMAID_FENCE_RE = /^```mermaid[^\n]*\n[\s\S]*?^```[ \t]*$/m;

/** A deck plan for a Slides reply, or a reply shaped like `---` separated slides. */
export const replyDeckPlan = (
  markdown: string,
  mode: ComposeMode | undefined
): DeckLayoutPlan | null => {
  const sliced =
    SLIDE_SEPARATOR_RE.test(markdown) &&
    (markdown.match(SLIDE_HEADING_RE)?.length ?? 0) >= 2;

  if (mode !== 'slides' && !sliced) return null;

  const plan = parseOutlineToSlidePlan(markdown, { maxSlides: 30 });

  return plan.slides.length >= 2 ? plan : null;
};

export const replyTitle = (markdown: string, prompt?: string) => {
  const heading = /^#{1,6}\s+(.+?)\s*#*\s*$/m.exec(markdown)?.[1];
  const source = (heading ?? prompt ?? '').replaceAll(/[*_`]/g, '').trim();

  return source ? clip(source, 80) : 'AI reply';
};

export const BLOCK_ITEM_LIMIT = 40;

export const blockKind = (node: { level?: unknown; type: string }) =>
  node.type === 'heading' && typeof node.level === 'number'
    ? `Heading ${node.level}`
    : `${node.type.slice(0, 1).toUpperCase()}${node.type.slice(1).replaceAll(/[_-]/g, ' ')}`;

/** The page's non-empty top-level blocks the agent may read, as `@` items. */
export const listPageBlocks = (
  editor: Editor,
  query: string
): PromptEditorItem[] => {
  const view = resolveAIVisibleView(editor);

  if (!view) return [];

  const needle = query.trim().toLowerCase();
  const items: PromptEditorItem[] = [];

  for (const node of view.children) {
    if (items.length >= BLOCK_ITEM_LIMIT) break;
    if (!isElementNode(node) || typeof node.id !== 'string') {
      continue;
    }

    const text = nodeText(node).replaceAll(/\s+/g, ' ').trim();

    if (!text || (needle && !text.toLowerCase().includes(needle))) continue;
    items.push({
      description: blockKind(node),
      label: clip(text, 60),
      ref: `block:${node.id}`,
    });
  }

  return items;
};

/** Prompt text for the model: `@label` for mentions, cites as structured blocks. */
export const promptForModel = (message: string) =>
  expandPromptCitations(
    parsePromptMessage(message)
      .map((part) =>
        part.type === 'text'
          ? part.text
          : part.type === 'mention'
            ? `@${part.label}`
            : formatPromptCite(part.cite)
      )
      .join('')
  );

export const mentionRefs = (message: string, prefix: string) =>
  parsePromptMessage(message).flatMap((part) =>
    part.type === 'mention' && part.ref.startsWith(prefix)
      ? [part.ref.slice(prefix.length)]
      : []
  );

const formatPagePreview = (
  markdown: string,
  title?: string
): string | undefined => {
  const lines = markdown
    .replace(/```[\s\S]*?```/g, '')
    .split('\n')
    .map((line) =>
      line
        .replace(/^#{1,6}\s+/, '')
        .replace(/^\s*(?:[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+|>\s*)/, '')
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .replace(/[*_`~]+/g, '')
        .replace(/\s+/g, ' ')
        .trim()
    )
    .filter(Boolean);

  const normalizedTitle = title?.trim().toLowerCase();
  if (normalizedTitle && lines[0]?.toLowerCase() === normalizedTitle) {
    lines.shift();
  }

  const body = lines.join('\n').trim();
  if (!body) return undefined;

  return body.length > 200 ? `${body.slice(0, 199).trimEnd()}…` : body;
};

export const pageItem = (page: WorkspaceContextPage, description: string) => {
  const preview = formatPagePreview(page.markdown, page.title);

  return {
    description,
    label: page.title,
    ...(preview ? { preview } : {}),
    ref: `page:${page.pageId}`,
  };
};

export const CUSTOM_CONNECTOR_ACCOUNT = 'custom';

export const AUTH_KIND_LABELS: Readonly<
  Record<AgentConnectorManifest['authKind'], string>
> = {
  'bearer-mcp': 'MCP Bearer',
  oauth2: 'OAuth 2.0',
};

export const slugify = (text: string) =>
  text
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '-')
    .replaceAll(/^-+|-+$/g, '')
    .slice(0, 48);

export const originOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

export type ConnectorDraft = {
  authKind: AgentConnectorManifest['authKind'];
  connectorId: string;
  endpoint: string;
  idEdited: boolean;
  label: string;
  scopes: string;
};

export const EMPTY_CONNECTOR_DRAFT: ConnectorDraft = {
  authKind: 'bearer-mcp',
  connectorId: '',
  endpoint: '',
  idEdited: false,
  label: '',
  scopes: '',
};

/** Builds a custom MCP connector from the form, or explains what to fix. */
export const buildConnector = (
  draft: ConnectorDraft,
  existing: readonly AgentConnectorManifest[]
): AgentConnectorManifest | string => {
  const label = draft.label.trim();
  const connectorId = slugify(draft.connectorId || label);
  let url: URL;

  if (!label) return 'Add a label.';
  try {
    url = new URL(draft.endpoint.trim());
  } catch {
    return 'Enter the endpoint URL, starting with https://.';
  }
  if (url.protocol !== 'https:') return 'The endpoint must use https://.';
  if (!connectorId) return 'Add a connector ID.';
  if (existing.some((connector) => connector.connectorId === connectorId)) {
    return `A connector with ID ${connectorId} already exists.`;
  }

  const manifest = {
    allowedHosts: [url.hostname],
    authKind: draft.authKind,
    connectorId,
    credentialRevision: 1,
    endpointOrigin: url.origin,
    grantedScopes: dedupe(
      draft.scopes
        .split(/[\s,]+/)
        .map((scope) => scope.trim())
        .filter(Boolean)
    ),
    kind: 'mcp-http' as const,
    providerAccountId: CUSTOM_CONNECTOR_ACCOUNT,
    requiredScopes: [],
    tools: [],
  };

  return {
    ...manifest,
    label,
    manifestDigestSha256: computeConnectorManifestDigestSha256(manifest),
    status: 'connected',
  };
};

export const EDITS_DENIED =
  'Page edits are blocked by tool permissions (propose_edits: Deny).';

export const editsDeniedMessage = (
  entityLabel: WorkspaceEntityLabel = 'page'
) =>
  entityLabel === 'page'
    ? EDITS_DENIED
    : `${workspaceEntityTerms(entityLabel).Singular} edits are blocked by tool permissions (propose_edits: Deny).`;

export const threadHasMessages = (thread: Thread) =>
  Object.values(thread.messagesByBranch).some((list) => list.length > 0);

export const clampDelivery = (
  requested: 'edit' | 'suggest',
  ceiling?: 'edit' | 'suggest'
): 'edit' | 'suggest' =>
  requested === 'edit' && ceiling !== 'suggest' ? 'edit' : 'suggest';
