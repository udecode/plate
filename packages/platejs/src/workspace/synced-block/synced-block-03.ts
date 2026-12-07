import {
  DEFAULT_MAX_SYNCED_DEPTH,
  DEFAULT_MAX_SYNCED_NODES,
  ENTITY_ID_RE,
  type FlattenSyncedDocumentOptions,
  type FlattenSyncedDocumentResult,
  HARD_MAX_SYNCED_DEPTH,
  MAX_TRACKER_ITEMS,
  PROTOTYPE_KEYS,
  STATUS_ORDER,
  SYNCED_COMPONENT_STATE_TYPE,
  SYNCED_ROOT_PREFIX,
  type StatusTrackerData,
  type StatusTrackerItem,
  type StatusTrackerMutation,
  type StatusTrackerMutationResult,
  type StatusTrackerStatus,
  type StatusTrackerSummary,
  type StructuredSyncedComponentKind,
  type SyncedComponentKind,
  type SyncedComponentRootState,
  type SyncedDocumentLike,
  type VotingTableData,
  clampInt,
  cloneJsonValue,
  isPlainObject,
  isValidStatus,
  readSyncedBlockIdFromNode,
  toSyncedRootKey,
} from './synced-block-01';
import {
  isStatusTrackerData,
  isVotingTableData,
  summarizeVotingTable,
} from './synced-block-02';

/** Evaluates apply status tracker mutation in the workspace synced block graph, projection, and voting engine. */
export function applyStatusTrackerMutation(
  data: StatusTrackerData,
  mutation: StatusTrackerMutation
): StatusTrackerMutationResult {
  switch (mutation.type) {
    case 'set_title': {
      if (typeof mutation.title !== 'string') {
        return { ok: false, reason: 'invalid-title' };
      }
      const title = mutation.title.trim();
      if (title.length === 0 || title.length > 200) {
        return { ok: false, reason: 'invalid-title' };
      }
      return { data: { ...data, title }, ok: true };
    }

    case 'add_item': {
      if (data.items.length >= MAX_TRACKER_ITEMS) {
        return { ok: false, reason: 'max-items-exceeded' };
      }
      if (
        typeof mutation.id !== 'string' ||
        typeof mutation.title !== 'string' ||
        typeof mutation.owner !== 'string' ||
        (mutation.dueDate !== undefined &&
          typeof mutation.dueDate !== 'string') ||
        (mutation.notes !== undefined && typeof mutation.notes !== 'string')
      ) {
        return { ok: false, reason: 'invalid-item' };
      }
      const title = mutation.title.trim();
      const status = mutation.status ?? 'not_started';
      if (
        !ENTITY_ID_RE.test(mutation.id) ||
        PROTOTYPE_KEYS.has(mutation.id) ||
        title.length === 0 ||
        title.length > 240 ||
        !isValidStatus(status)
      ) {
        return { ok: false, reason: 'invalid-item' };
      }
      if (data.items.some((item) => item.id === mutation.id)) {
        return { ok: false, reason: 'duplicate-item-id' };
      }
      const nextItem: StatusTrackerItem = {
        ...(mutation.dueDate !== undefined
          ? { dueDate: mutation.dueDate.slice(0, 64) }
          : {}),
        id: mutation.id,
        ...(mutation.notes !== undefined
          ? { notes: mutation.notes.slice(0, 500) }
          : {}),
        owner: mutation.owner.slice(0, 120),
        status,
        title,
      };
      return { data: { ...data, items: [...data.items, nextItem] }, ok: true };
    }

    case 'update_item': {
      if (
        typeof mutation.id !== 'string' ||
        (mutation.title !== undefined && typeof mutation.title !== 'string') ||
        (mutation.owner !== undefined && typeof mutation.owner !== 'string') ||
        (mutation.dueDate !== undefined &&
          typeof mutation.dueDate !== 'string') ||
        (mutation.notes !== undefined && typeof mutation.notes !== 'string')
      ) {
        return { ok: false, reason: 'invalid-item' };
      }
      const idx = data.items.findIndex((item) => item.id === mutation.id);
      const current = idx === -1 ? undefined : data.items[idx];
      if (!current) return { ok: false, reason: 'unknown-item' };
      const nextTitle =
        mutation.title !== undefined ? mutation.title.trim() : current.title;
      const nextStatus = mutation.status ?? current.status;
      if (
        nextTitle.length === 0 ||
        nextTitle.length > 240 ||
        !isValidStatus(nextStatus)
      ) {
        return { ok: false, reason: 'invalid-item' };
      }
      const updated: StatusTrackerItem = {
        ...current,
        ...(mutation.dueDate !== undefined
          ? { dueDate: mutation.dueDate.slice(0, 64) }
          : {}),
        ...(mutation.notes !== undefined
          ? { notes: mutation.notes.slice(0, 500) }
          : {}),
        owner:
          mutation.owner !== undefined
            ? mutation.owner.slice(0, 120)
            : current.owner,
        status: nextStatus,
        title: nextTitle,
      };
      return {
        data: {
          ...data,
          items: data.items.map((item, i) => (i === idx ? updated : item)),
        },
        ok: true,
      };
    }

    case 'cycle_status': {
      const idx = data.items.findIndex((item) => item.id === mutation.id);
      const current = idx === -1 ? undefined : data.items[idx];
      if (!current) return { ok: false, reason: 'unknown-item' };
      const nextIndex =
        (STATUS_ORDER.indexOf(current.status) + 1) % STATUS_ORDER.length;
      const nextStatus = STATUS_ORDER[nextIndex] ?? 'not_started';
      return {
        data: {
          ...data,
          items: data.items.map((item, i) =>
            i === idx ? { ...item, status: nextStatus } : item
          ),
        },
        ok: true,
      };
    }

    case 'remove_item': {
      if (!data.items.some((item) => item.id === mutation.id)) {
        return { ok: false, reason: 'unknown-item' };
      }
      return {
        data: {
          ...data,
          items: data.items.filter((item) => item.id !== mutation.id),
        },
        ok: true,
      };
    }

    default: {
      return { ok: false, reason: 'invalid-item' };
    }
  }
}

/** Evaluates summarize status tracker in the workspace synced block graph, projection, and voting engine. */
export function summarizeStatusTracker(
  data: StatusTrackerData
): StatusTrackerSummary {
  const counts: Record<StatusTrackerStatus, number> = {
    blocked: 0,
    completed: 0,
    in_progress: 0,
    not_started: 0,
  };
  for (const item of data.items) {
    counts[item.status] += 1;
  }
  const totalItems = data.items.length;
  const completionPercent =
    totalItems > 0 ? Math.round((counts.completed / totalItems) * 100) : 0;

  return {
    blockedCount: counts.blocked,
    completedCount: counts.completed,
    completionPercent,
    counts,
    inProgressCount: counts.in_progress,
    notStartedCount: counts.not_started,
    totalItems,
  };
}

/** Evaluates is synced component data in the workspace synced block graph, projection, and voting engine. */
export function isSyncedComponentData(
  kind: SyncedComponentKind,
  value: unknown
): boolean {
  if (kind === 'voting_table') return isVotingTableData(value);
  if (kind === 'status_tracker') return isStatusTrackerData(value);
  return value === undefined || value === null;
}

/** Structured component state inspection contract in the workspace synced block graph, projection, and voting engine. */
export type ComponentStateInspection = Readonly<{
  count: number;
  hasMalformed: boolean;
  hasNested: boolean;
  hasVotingTable: boolean;
  primary: SyncedComponentRootState | null;
}>;

/** Evaluates inspect component state nodes in the workspace synced block graph, projection, and voting engine. */
export function inspectComponentStateNodes(
  rootNodes: readonly unknown[]
): ComponentStateInspection {
  let count = 0;
  let hasMalformed = false;
  let hasNested = false;
  let hasVotingTable = false;
  let primary: SyncedComponentRootState | null = null;

  const visit = (nodes: readonly unknown[], depth: number): void => {
    for (const node of nodes) {
      if (!isPlainObject(node)) continue;
      if (node.type === SYNCED_COMPONENT_STATE_TYPE) {
        count += 1;
        if (depth > 0) {
          hasNested = true;
        }
        if (node.componentKind === 'voting_table') {
          hasVotingTable = true;
          if (isVotingTableData(node.componentData)) {
            if (depth === 0 && primary === null) {
              primary = {
                componentData: node.componentData,
                componentKind: 'voting_table',
              };
            }
          } else {
            hasMalformed = true;
          }
        } else if (node.componentKind === 'status_tracker') {
          if (isStatusTrackerData(node.componentData)) {
            if (depth === 0 && primary === null) {
              primary = {
                componentData: node.componentData,
                componentKind: 'status_tracker',
              };
            }
          } else {
            hasMalformed = true;
          }
        } else {
          hasMalformed = true;
        }
      }
      if (Array.isArray(node.children)) {
        visit(node.children, depth + 1);
      }
    }
  };

  visit(rootNodes, 0);
  return { count, hasMalformed, hasNested, hasVotingTable, primary };
}

/** Evaluates extract component state from root in the workspace synced block graph, projection, and voting engine. */
export function extractComponentStateFromRoot(
  rootNodes: readonly unknown[]
): SyncedComponentRootState | null {
  return inspectComponentStateNodes(rootNodes).primary;
}

/** Evaluates build component state root in the workspace synced block graph, projection, and voting engine. */
export function buildComponentStateRoot(
  kind: 'voting_table',
  data: VotingTableData
): ReadonlyArray<Record<string, unknown>>;

/** Evaluates build component state root in the workspace synced block graph, projection, and voting engine. */
export function buildComponentStateRoot(
  kind: 'status_tracker',
  data: StatusTrackerData
): ReadonlyArray<Record<string, unknown>>;

/** Evaluates build component state root in the workspace synced block graph, projection, and voting engine. */
export function buildComponentStateRoot(
  kind: StructuredSyncedComponentKind,
  data: StatusTrackerData | VotingTableData
): ReadonlyArray<Record<string, unknown>> {
  return [
    {
      children: [{ text: '' }],
      componentData: cloneJsonValue(data),
      componentKind: kind,
      type: SYNCED_COMPONENT_STATE_TYPE,
    },
  ];
}

const makeParagraph = (
  paragraphType: string,
  text: string
): Record<string, unknown> => ({
  children: [{ text }],
  type: paragraphType,
});

const renderStructuredStateToParagraphs = (
  state: SyncedComponentRootState,
  paragraphType: string
): Array<Record<string, unknown>> => {
  if (state.componentKind === 'voting_table') {
    const summary = summarizeVotingTable(state.componentData);
    const lines: Array<Record<string, unknown>> = [
      makeParagraph(
        paragraphType,
        `${state.componentData.title} (Quorum: ${summary.uniqueVoters.length}/${summary.quorum}${summary.closed ? ', Closed' : ''})`
      ),
    ];
    for (const opt of summary.options) {
      lines.push(
        makeParagraph(
          paragraphType,
          `- ${opt.label}: ${opt.count} vote${opt.count === 1 ? '' : 's'}${opt.voters.length > 0 ? ` (${opt.voters.join(', ')})` : ''}`
        )
      );
    }
    return lines;
  }

  const summary = summarizeStatusTracker(state.componentData);
  const lines: Array<Record<string, unknown>> = [
    makeParagraph(
      paragraphType,
      `${state.componentData.title} (${summary.completedCount}/${summary.totalItems} completed, ${summary.completionPercent}%)`
    ),
  ];
  for (const item of state.componentData.items) {
    lines.push(
      makeParagraph(
        paragraphType,
        `- [${item.status}] ${item.title} (${item.owner || 'Unassigned'}${item.dueDate ? `, due ${item.dueDate}` : ''})`
      )
    );
  }
  return lines;
};

/** Evaluates flatten synced document in the workspace synced block graph, projection, and voting engine. */
export function flattenSyncedDocument(
  document: SyncedDocumentLike,
  resolveRoot: (syncedId: string) => readonly unknown[] | null | undefined,
  options?: FlattenSyncedDocumentOptions
): FlattenSyncedDocumentResult {
  const maxDepth = clampInt(
    options?.maxDepth ?? DEFAULT_MAX_SYNCED_DEPTH,
    0,
    HARD_MAX_SYNCED_DEPTH
  );
  const maxTotalNodes = clampInt(
    options?.maxTotalNodes ?? DEFAULT_MAX_SYNCED_NODES,
    1,
    100_000
  );
  const paragraphType = options?.paragraphType ?? 'paragraph';
  const unavailableText =
    options?.unavailableText ?? 'Synced component unavailable.';

  const cyclesDetected = new Set<string>();
  const depthExceeded = new Set<string>();
  const unavailableIds = new Set<string>();
  let expandedCount = 0;
  let emittedNodes = 0;
  let nodeLimitReached = false;

  const visitNodes = (
    nodes: readonly unknown[],
    ancestors: ReadonlySet<string>,
    depth: number
  ): Array<Record<string, unknown>> => {
    const out: Array<Record<string, unknown>> = [];

    for (const rawNode of nodes) {
      if (emittedNodes >= maxTotalNodes) {
        nodeLimitReached = true;
        break;
      }
      if (!isPlainObject(rawNode)) continue;

      if (rawNode.type === SYNCED_COMPONENT_STATE_TYPE) {
        const state = extractComponentStateFromRoot([rawNode]);
        if (state) {
          const rendered = renderStructuredStateToParagraphs(
            state,
            paragraphType
          );
          for (const block of rendered) {
            if (emittedNodes >= maxTotalNodes) {
              nodeLimitReached = true;
              break;
            }
            emittedNodes += 1;
            out.push(block);
          }
          continue;
        }
      }

      const syncedId = readSyncedBlockIdFromNode(rawNode);
      if (syncedId !== null) {
        if (ancestors.has(syncedId)) {
          cyclesDetected.add(syncedId);
          emittedNodes += 1;
          out.push(
            makeParagraph(
              paragraphType,
              `Cycle detected in synced component (${syncedId}).`
            )
          );
          continue;
        }
        if (depth > maxDepth) {
          depthExceeded.add(syncedId);
          emittedNodes += 1;
          out.push(
            makeParagraph(
              paragraphType,
              `Synced component depth limit reached (${syncedId}).`
            )
          );
          continue;
        }

        const resolvedFromCallback = resolveRoot(syncedId);
        const syncedRootKey = toSyncedRootKey(syncedId);
        const resolved =
          resolvedFromCallback === undefined
            ? document.roots && Object.hasOwn(document.roots, syncedRootKey)
              ? document.roots[syncedRootKey]
              : undefined
            : resolvedFromCallback;

        if (!resolved || !Array.isArray(resolved) || resolved.length === 0) {
          unavailableIds.add(syncedId);
          emittedNodes += 1;
          out.push(makeParagraph(paragraphType, unavailableText));
          continue;
        }

        expandedCount += 1;
        const nextAncestors = new Set(ancestors);
        nextAncestors.add(syncedId);
        const expanded = visitNodes(resolved, nextAncestors, depth + 1);
        out.push(...expanded);
        continue;
      }

      emittedNodes += 1;
      if (Array.isArray(rawNode.children)) {
        const hasElementChildren = rawNode.children.some(
          (child) => isPlainObject(child) && typeof child.type === 'string'
        );
        if (hasElementChildren) {
          const nextChildren = visitNodes(rawNode.children, ancestors, depth);
          out.push({
            ...cloneJsonValue(rawNode),
            children: nextChildren.length > 0 ? nextChildren : [{ text: '' }],
          });
          continue;
        }
      }
      out.push(cloneJsonValue(rawNode));
    }

    return out;
  };

  const flattenedChildren = visitNodes(document.children, new Set(), 0);
  const keptRoots: Record<string, readonly unknown[]> = {};
  let keptRootCount = 0;

  if (document.roots) {
    for (const [key, value] of Object.entries(document.roots)) {
      if (key.startsWith(SYNCED_ROOT_PREFIX)) continue;
      keptRoots[key] = cloneJsonValue(value);
      keptRootCount += 1;
    }
  }

  return {
    children:
      flattenedChildren.length > 0
        ? flattenedChildren
        : [makeParagraph(paragraphType, '')],
    cyclesDetected: [...cyclesDetected],
    depthExceeded: [...depthExceeded],
    expandedCount,
    nodeLimitReached,
    ...(keptRootCount > 0 ? { roots: keptRoots } : {}),
    unavailableIds: [...unavailableIds],
  };
}

/** Allowed synced transclusion scope values ('block' | 'document' | 'section') in the workspace synced block graph, projection, and voting engine. */
export type SyncedTransclusionScope = 'block' | 'document' | 'section';

/** Allowed synced transclusion role values ('embed' | 'source') in the workspace synced block graph, projection, and voting engine. */
export type SyncedTransclusionRole = 'embed' | 'source';

/** Structured parsed synced doc url contract in the workspace synced block graph, projection, and voting engine. */
export type ParsedSyncedDocUrl = Readonly<{
  blockId?: string;
  docId: string;
  root?: string;
}>;

/** Structured render synced markdown options contract in the workspace synced block graph, projection, and voting engine. */
export type RenderSyncedMarkdownOptions = FlattenSyncedDocumentOptions &
  Readonly<{
    includeAttribution?: boolean;
  }>;

/** Structured render synced markdown result contract in the workspace synced block graph, projection, and voting engine. */
export type RenderSyncedMarkdownResult = Readonly<{
  cyclesDetected: readonly string[];
  depthExceeded: readonly string[];
  expandedCount: number;
  markdown: string;
  unavailableIds: readonly string[];
}>;

/** Allowed unlinked mention match kind values ('alias' | 'exact' | 'semantic') in the workspace synced block graph, projection, and voting engine. */
export type UnlinkedMentionMatchKind = 'alias' | 'exact' | 'semantic';

/** Structured unlinked mention target contract in the workspace synced block graph, projection, and voting engine. */
export type UnlinkedMentionTarget = Readonly<{
  aliases?: readonly string[];
  docId: string;
  keywords?: readonly string[];
  summary?: string;
  tenantId?: string;
  title: string;
}>;

/** Structured unlinked mention document contract in the workspace synced block graph, projection, and voting engine. */
export type UnlinkedMentionDocument = Readonly<{
  document: SyncedDocumentLike | readonly unknown[];
  documentId: string;
  tenantId?: string;
  title: string;
}>;

/** Structured unlinked mention candidate contract in the workspace synced block graph, projection, and voting engine. */
export type UnlinkedMentionCandidate = Readonly<{
  blockId?: string;
  blockPath: readonly number[];
  confidence: number;
  endOffset: number;
  id: string;
  matchKind: UnlinkedMentionMatchKind;
  matchedText: string;
  reason: string;
  rootKey?: string;
  snippet: string;
  sourceDocId: string;
  sourceTitle: string;
  startOffset: number;
  targetDocId: string;
  targetTitle: string;
}>;

/** Structured find unlinked mentions options contract in the workspace synced block graph, projection, and voting engine. */
export type FindUnlinkedMentionsOptions = Readonly<{
  includeSemantic?: boolean;
  maxPerTarget?: number;
  maxResults?: number;
  minSemanticScore?: number;
  skipTypes?: readonly string[];
  tenantId?: string;
}>;

/** Structured semantic mention score contract in the workspace synced block graph, projection, and voting engine. */
export type SemanticMentionScore = Readonly<{
  candidateId: string;
  reason?: string;
  score: number;
}>;

const DOC_URL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** Evaluates is valid synced transclusion scope in the workspace synced block graph, projection, and voting engine. */
export function isValidSyncedTransclusionScope(
  value: unknown
): value is SyncedTransclusionScope {
  return value === 'block' || value === 'section' || value === 'document';
}

/** Evaluates is valid synced transclusion role in the workspace synced block graph, projection, and voting engine. */
export function isValidSyncedTransclusionRole(
  value: unknown
): value is SyncedTransclusionRole {
  return value === 'source' || value === 'embed';
}

/** Evaluates parse synced doc url in the workspace synced block graph, projection, and voting engine. */
export function parseSyncedDocUrl(raw: string): ParsedSyncedDocUrl | null {
  if (typeof raw !== 'string' || !raw.startsWith('doc://')) return null;
  const remainder = raw.slice('doc://'.length);
  if (remainder.length === 0) return null;

  let head = remainder;
  let blockId: string | undefined;
  const hashIndex = head.indexOf('#');
  if (hashIndex !== -1) {
    const rawHash = head.slice(hashIndex + 1);
    head = head.slice(0, hashIndex);
    if (rawHash.length === 0) return null;
    try {
      blockId = decodeURIComponent(rawHash);
    } catch {
      return null;
    }
    if (blockId.length === 0 || blockId.length > 160) return null;
  }

  let root: string | undefined;
  const queryIndex = head.indexOf('?');
  if (queryIndex !== -1) {
    const rawQuery = head.slice(queryIndex + 1);
    head = head.slice(0, queryIndex);
    const params = new URLSearchParams(rawQuery);
    const rootParam = params.get('root');
    if (rootParam !== null) {
      if (rootParam.length === 0 || rootParam.length > 160) return null;
      root = rootParam;
    }
  }

  let docId: string;
  try {
    docId = decodeURIComponent(head);
  } catch {
    return null;
  }
  if (!DOC_URL_ID_RE.test(docId) || PROTOTYPE_KEYS.has(docId)) return null;

  return {
    ...(blockId !== undefined ? { blockId } : {}),
    docId,
    ...(root !== undefined ? { root } : {}),
  };
}

/** Evaluates format synced doc url in the workspace synced block graph, projection, and voting engine. */
export function formatSyncedDocUrl(input: ParsedSyncedDocUrl): string {
  if (!DOC_URL_ID_RE.test(input.docId) || PROTOTYPE_KEYS.has(input.docId)) {
    throw new Error(`Invalid docId "${input.docId}" for doc:// URL`);
  }
  let url = `doc://${encodeURIComponent(input.docId)}`;
  if (input.root !== undefined && input.root.length > 0) {
    url += `?root=${encodeURIComponent(input.root)}`;
  }
  if (input.blockId !== undefined && input.blockId.length > 0) {
    url += `#${encodeURIComponent(input.blockId)}`;
  }
  return url;
}

export const serializeInlineMarkdown = (nodes: readonly unknown[]): string => {
  const parts: string[] = [];
  for (const raw of nodes) {
    if (!isPlainObject(raw)) continue;
    if (typeof raw.text === 'string') {
      let chunk = raw.text;
      if (chunk.length === 0) continue;
      if (raw.code === true) {
        chunk = `\`${chunk.replaceAll('`', '\\`')}\``;
      } else {
        if (raw.bold === true) chunk = `**${chunk}**`;
        if (raw.italic === true) chunk = `*${chunk}*`;
      }
      if (typeof raw.url === 'string' && raw.url.length > 0) {
        chunk = `[${chunk}](${raw.url})`;
      }
      parts.push(chunk);
      continue;
    }
    const type = typeof raw.type === 'string' ? raw.type : '';
    const inner = Array.isArray(raw.children)
      ? serializeInlineMarkdown(raw.children)
      : '';
    if (
      (type === 'link' || type === 'a') &&
      typeof raw.url === 'string' &&
      raw.url.length > 0
    ) {
      parts.push(`[${inner || raw.url}](${raw.url})`);
    } else if (type === 'reference' && typeof raw.ref === 'string') {
      const label =
        typeof raw.label === 'string' && raw.label.trim().length > 0
          ? raw.label.trim()
          : raw.ref;
      parts.push(`[${label}](${raw.ref})`);
    } else if (inner.length > 0) {
      parts.push(inner);
    }
  }
  return parts.join('');
};
