import {
  authoredChange,
  authoredChanges,
  authoredDecide,
  type AuthoredMark,
} from '../../../authored';
import {
  AuthoredPolicyPort,
  cloneValue,
  type Descendant,
  type Editor,
  type ElementNode,
  getNodeAtDoc,
  hasPlugin,
  isElementNode,
  isTextNode,
  nodesById,
  nodesInsert,
  nodesReplaceChildren,
  type Path,
  recordGet,
  sameValue,
  textDeleteAt,
  textInsertAt,
  type TextNode,
} from '../../../core';
import { getRawDocumentValue } from '../../../core/commit-pipeline';
import { normalizeRoot } from '../../../core/step-validate';
import {
  type AiAuthoredPortLike,
  type AiSuggestionRecord,
  isEditorReadOnly,
  isPathLockedOnEditor,
  projectBlocksForTarget,
  resolveProjectedBlockEntry,
} from './workspace-projection';

/** Single unchanged, inserted, or deleted text segment in an AI draft diff. */
export type AIDiffSegment = Readonly<{
  kind: 'delete' | 'equal' | 'insert';
  text: string;
}>;

/** Structured diff output comparing text before and after an AI draft. */
export type AIDiffResult = Readonly<{
  hasChanges: boolean;
  segments: readonly AIDiffSegment[];
  truncated: boolean;
}>;

/** Token budget options for computing an AI draft diff. */
export type ComputeAIDraftDiffOptions = Readonly<{
  maxTokens?: number;
}>;

/** Target block, change ID, and span hunks for writing an artifact proposal. */
export type WriteArtifactProposalOptions = Readonly<{
  agentId: string;
  blockId: string;
  changeId: string;
  reason?: string;
  spans: ReadonlyArray<
    Readonly<{
      kind?: string;
      text?: string;
      [key: string]: unknown;
    }>
  >;
}>;

/** Execution lifecycle status of a displayed AI tool activity item. */
export type AIToolActivityStatus = 'done' | 'error' | 'running';

/** Status record describing a single AI tool invocation for UI display. */
export type AIToolActivity = Readonly<{
  counts?: Readonly<{ blocks?: number; pages?: number; records?: number }>;
  detail?: string;
  id: string;
  items?: readonly string[];
  label?: string;
  name: string;
  status: AIToolActivityStatus;
}>;

/** AI tool activity record narrowed to a completed done or error status. */
export type SettledAIToolActivity<T extends AIToolActivity = AIToolActivity> =
  Omit<T, 'status'> &
    Readonly<{
      status: Exclude<AIToolActivityStatus, 'running'>;
    }>;

/** Final turn outcome used when settling running AI tool activity labels. */
export type AIToolActivityTurnOutcome = 'aborted' | 'done' | 'error';

/** Options specifying the turn outcome when finalizing AI tool activities. */
export type FinalizeAIToolActivitiesOptions = Readonly<{
  outcome?: AIToolActivityTurnOutcome;
}>;

const DEFAULT_DIFF_MAX_TOKENS = 400;

type TokenDiffChunk = {
  items: string[];
  kind: 'delete' | 'equal' | 'insert';
};

function diffTokenSequences(
  before: readonly string[],
  after: readonly string[],
  maxCells: number
): Readonly<{ chunks: TokenDiffChunk[]; truncated: boolean }> {
  const chunks: TokenDiffChunk[] = [];
  const append = (kind: TokenDiffChunk['kind'], item: string) => {
    const previous = chunks.at(-1);
    if (previous?.kind === kind) previous.items.push(item);
    else chunks.push({ items: [item], kind });
  };

  let prefixLen = 0;
  while (
    prefixLen < before.length &&
    prefixLen < after.length &&
    before[prefixLen] === after[prefixLen]
  ) {
    prefixLen += 1;
  }

  let beforeEnd = before.length;
  let afterEnd = after.length;
  while (
    beforeEnd > prefixLen &&
    afterEnd > prefixLen &&
    before[beforeEnd - 1] === after[afterEnd - 1]
  ) {
    beforeEnd -= 1;
    afterEnd -= 1;
  }

  for (const item of before.slice(0, prefixLen)) append('equal', item);

  const midBefore = before.slice(prefixLen, beforeEnd);
  const midAfter = after.slice(prefixLen, afterEnd);
  let truncated = false;

  const isSubsequence = (
    source: readonly string[],
    target: readonly string[]
  ): boolean => {
    let sourceIndex = 0;
    for (const item of target) {
      if (source[sourceIndex] === item) sourceIndex += 1;
    }
    return sourceIndex === source.length;
  };

  if (midBefore.length === 0) {
    for (const item of midAfter) append('insert', item);
  } else if (midAfter.length === 0) {
    for (const item of midBefore) append('delete', item);
  } else if (isSubsequence(midBefore, midAfter)) {
    let beforeIndex = 0;
    for (const item of midAfter) {
      if (midBefore[beforeIndex] === item) {
        append('equal', item);
        beforeIndex += 1;
      } else {
        append('insert', item);
      }
    }
  } else if (isSubsequence(midAfter, midBefore)) {
    let afterIndex = 0;
    for (const item of midBefore) {
      if (midAfter[afterIndex] === item) {
        append('equal', item);
        afterIndex += 1;
      } else {
        append('delete', item);
      }
    }
  } else if ((midBefore.length + 1) * (midAfter.length + 1) > maxCells) {
    truncated = true;
    for (const item of midBefore) append('delete', item);
    for (const item of midAfter) append('insert', item);
  } else {
    const rows = midBefore.length + 1;
    const cols = midAfter.length + 1;
    const lengths = new Uint32Array(rows * cols);

    for (let i = midBefore.length - 1; i >= 0; i -= 1) {
      const b = midBefore[i];
      for (let j = midAfter.length - 1; j >= 0; j -= 1) {
        lengths[i * cols + j] =
          b === midAfter[j]
            ? (lengths[(i + 1) * cols + j + 1] ?? 0) + 1
            : Math.max(
                lengths[(i + 1) * cols + j] ?? 0,
                lengths[i * cols + j + 1] ?? 0
              );
      }
    }

    let i = 0;
    let j = 0;
    while (i < midBefore.length || j < midAfter.length) {
      const b = midBefore[i];
      const a = midAfter[j];
      if (b !== undefined && a !== undefined && b === a) {
        append('equal', b);
        i += 1;
        j += 1;
      } else if (
        b !== undefined &&
        (j === midAfter.length ||
          (lengths[(i + 1) * cols + j] ?? 0) >=
            (lengths[i * cols + j + 1] ?? 0))
      ) {
        append('delete', b);
        i += 1;
      } else if (a !== undefined) {
        append('insert', a);
        j += 1;
      } else {
        break;
      }
    }
  }

  for (const item of before.slice(beforeEnd)) append('equal', item);

  return { chunks, truncated };
}

function extractInlinePlainText(nodes: readonly Descendant[]): string {
  let out = '';
  for (const node of nodes) {
    if (isTextNode(node)) {
      out += node.text;
    } else if (isElementNode(node)) {
      out += extractInlinePlainText(node.children);
    }
  }
  return out;
}

function collectBlockPlainLines(
  nodes: readonly Descendant[],
  lines: string[]
): void {
  let inlineBuffer = '';
  const flushInline = () => {
    if (inlineBuffer.length > 0) {
      lines.push(inlineBuffer);
      inlineBuffer = '';
    }
  };

  for (const node of nodes) {
    if (isTextNode(node)) {
      inlineBuffer += node.text;
      continue;
    }
    if (!isElementNode(node)) continue;
    const hasInlineChildren = node.children.some((child) => isTextNode(child));
    flushInline();
    if (hasInlineChildren) {
      lines.push(extractInlinePlainText(node.children));
    } else {
      collectBlockPlainLines(node.children, lines);
    }
  }
  flushInline();
}

/**
 * Extract plain text from a string or descendant list, joining sibling blocks
 * with newlines so words across adjacent blocks never fuse together.
 */
export function extractAIPlainText(
  input: string | readonly Descendant[]
): string {
  if (typeof input === 'string') return input;
  const lines: string[] = [];
  collectBlockPlainLines(input, lines);
  return lines.join('\n');
}

function tokenizeAIDiffText(text: string): string[] {
  if (text.length === 0) return [];
  return text.match(/\n|[ \t\r\f\v]+|[^\s]+/g) ?? [];
}

/** Computes a bounded word-and-whitespace-preserving diff between before and after AI draft values. */
export function computeAIDraftDiff(
  before: string | readonly Descendant[],
  after: string | readonly Descendant[],
  options?: ComputeAIDraftDiffOptions
): AIDiffResult {
  const beforeStr = extractAIPlainText(before);
  const afterStr = extractAIPlainText(after);
  if (beforeStr === afterStr) {
    return Object.freeze({
      hasChanges: false,
      segments:
        beforeStr.length > 0
          ? Object.freeze([
              Object.freeze({ kind: 'equal' as const, text: beforeStr }),
            ])
          : Object.freeze([]),
      truncated: false,
    });
  }
  if (beforeStr.length === 0) {
    return Object.freeze({
      hasChanges: true,
      segments: Object.freeze([
        Object.freeze({ kind: 'insert' as const, text: afterStr }),
      ]),
      truncated: false,
    });
  }
  if (afterStr.length === 0) {
    return Object.freeze({
      hasChanges: true,
      segments: Object.freeze([
        Object.freeze({ kind: 'delete' as const, text: beforeStr }),
      ]),
      truncated: false,
    });
  }
  const maxTokens =
    options?.maxTokens !== undefined && options.maxTokens > 0
      ? Math.floor(options.maxTokens)
      : DEFAULT_DIFF_MAX_TOKENS;
  const { chunks, truncated } = diffTokenSequences(
    tokenizeAIDiffText(beforeStr),
    tokenizeAIDiffText(afterStr),
    maxTokens * maxTokens
  );
  const frozenSegments = Object.freeze(
    chunks.map((chunk) =>
      Object.freeze({ kind: chunk.kind, text: chunk.items.join('') })
    )
  );
  return Object.freeze({
    hasChanges: frozenSegments.some((segment) => segment.kind !== 'equal'),
    segments: frozenSegments,
    truncated,
  });
}

/** Accepts or rejects a tracked authored change group or suggestion by ID. */
export function decideChange(
  editor: Editor,
  changeId: string,
  decision: 'accept' | 'reject'
): boolean {
  if (!changeId || isEditorReadOnly(editor)) return false;
  if (hasPlugin(editor, 'authored')) {
    const groupChanges = authoredChanges(editor, { group: changeId }).items;
    const singleChange =
      groupChanges.length === 0 ? authoredChange(editor, changeId) : null;
    const changes =
      groupChanges.length > 0
        ? groupChanges
        : singleChange
          ? [singleChange]
          : [];
    if (changes.length > 0) {
      const res = authoredDecide(editor, { action: decision, changes });
      return res?.status === 'applied' && !authoredChange(editor, changeId);
    }
  }
  const port = editor.getPort(AuthoredPolicyPort) as
    | AiAuthoredPortLike
    | undefined;
  if (port?.acceptSuggestion && port.rejectSuggestion) {
    return decision === 'accept'
      ? port.acceptSuggestion(changeId)
      : port.rejectSuggestion(changeId);
  }
  const sug = recordGet(editor, 'suggestions', changeId) as
    | AiSuggestionRecord
    | undefined;
  if (!sug) return false;
  const docRoot = normalizeRoot(sug.root);
  if (
    isPathLockedOnEditor(editor, sug.path, docRoot) ||
    (docRoot !== undefined && isPathLockedOnEditor(editor, [], 'main'))
  ) {
    return false;
  }
  if (decision === 'reject') {
    const committed = editor.tx(
      (tx) => {
        tx.deleteRecord('suggestions', changeId);
      },
      { merge: false, origin: 'authored:reject' }
    );
    return committed !== null;
  }
  const rawLeaf = getNodeAtDoc(getRawDocumentValue(editor), sug.path, docRoot);
  if (!rawLeaf || !isTextNode(rawLeaf)) return false;
  const committed = editor.tx(
    (tx) => {
      const clamped = Math.max(0, Math.min(sug.offset, rawLeaf.text.length));
      if (sug.kind === 'insert') {
        textInsertAt(
          tx,
          { offset: clamped, path: sug.path },
          sug.text,
          docRoot
        );
      } else if (sug.kind === 'delete') {
        const delLen = Math.min(sug.text.length, rawLeaf.text.length - clamped);
        if (delLen > 0) {
          textDeleteAt(
            tx,
            { offset: clamped, path: sug.path },
            delLen,
            docRoot
          );
        }
      }
      tx.deleteRecord('suggestions', changeId);
    },
    { merge: false, origin: 'authored:accept' }
  );
  return committed !== null;
}

interface ProposalDiffHunk {
  readonly deleteText: string;
  readonly end: number;
  readonly insertText: string;
  readonly start: number;
}

function spansToProposalHunks(
  spans: ReadonlyArray<WriteArtifactProposalOptions['spans'][number]>
): readonly ProposalDiffHunk[] {
  const hunks: ProposalDiffHunk[] = [];
  let cursor = 0;
  let openStart: number | null = null;
  let openDel = '';
  let openIns = '';
  const flush = () => {
    if (openStart === null) return;
    if (openDel.length > 0 || openIns.length > 0) {
      hunks.push({
        deleteText: openDel,
        end: openStart + openDel.length,
        insertText: openIns,
        start: openStart,
      });
    }
    openStart = null;
    openDel = '';
    openIns = '';
  };
  for (let index = 0; index < spans.length; index += 1) {
    const span = spans[index];
    const text = typeof span.text === 'string' ? span.text : '';
    if (span.kind === 'equal' || span.kind === 'keep') {
      const next = spans[index + 1];
      if (
        openStart !== null &&
        next &&
        next.kind !== 'equal' &&
        next.kind !== 'keep' &&
        /^\s+$/.test(text)
      ) {
        openDel += text;
        openIns += text;
        cursor += text.length;
        continue;
      }
      flush();
      cursor += text.length;
    } else if (span.kind === 'delete' || span.kind === 'remove') {
      if (openStart === null) openStart = cursor;
      openDel += text;
      cursor += text.length;
    } else {
      if (openStart === null) openStart = cursor;
      openIns += text;
    }
  }
  flush();
  return hunks;
}

function sameTextLeafProps(a: TextNode, b: TextNode): boolean {
  const aKeys = Object.keys(a).filter(
    (k) => k !== 'text' && a[k] !== undefined
  );
  const bKeys = Object.keys(b).filter(
    (k) => k !== 'text' && b[k] !== undefined
  );
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((k) => sameValue(a[k], b[k]));
}

function mergeAdjacentProposalLeaves(
  nodes: readonly Descendant[]
): Descendant[] {
  const out: Descendant[] = [];
  for (const node of nodes) {
    const prev = out.at(-1);
    if (
      prev &&
      isTextNode(prev) &&
      isTextNode(node) &&
      sameTextLeafProps(prev, node)
    ) {
      out[out.length - 1] = { ...prev, text: prev.text + node.text };
    } else {
      out.push(node);
    }
  }
  return out.length > 0 ? out : [{ text: '' }];
}

function isMarkForProposalChange(mark: unknown, changeId: string): boolean {
  if (!mark || typeof mark !== 'object') return false;
  const rec = mark as Record<string, unknown>;
  return (
    rec.change === changeId || rec.id === changeId || rec.groupId === changeId
  );
}

function stripProposalMarksFromChildren(
  children: readonly Descendant[],
  changeId: string
): { readonly children: Descendant[]; readonly reverted: boolean } {
  let reverted = false;
  const result: Descendant[] = [];
  for (const child of children) {
    if (isTextNode(child)) {
      const rawAuthored = (child as { readonly authored?: unknown }).authored;
      if (Array.isArray(rawAuthored)) {
        const matching = rawAuthored.filter((m) =>
          isMarkForProposalChange(m, changeId)
        );
        if (matching.length > 0) {
          reverted = true;
          const isInserted = matching.some(
            (m) => (m as { readonly kind?: unknown }).kind === 'insert'
          );
          if (isInserted) {
            continue;
          }
          const remaining = rawAuthored.filter(
            (m) => !isMarkForProposalChange(m, changeId)
          );
          const nextLeaf: Record<string, unknown> = { ...child };
          if (remaining.length > 0) {
            nextLeaf.authored = remaining;
          } else {
            delete nextLeaf.authored;
          }
          result.push(nextLeaf as TextNode);
          continue;
        }
      }
      result.push(cloneValue(child));
      continue;
    }
    if (isElementNode(child)) {
      const inner = stripProposalMarksFromChildren(child.children, changeId);
      if (inner.reverted) reverted = true;
      result.push({
        ...cloneValue(child),
        children: inner.children,
      });
      continue;
    }
    result.push(cloneValue(child));
  }
  return {
    children: mergeAdjacentProposalLeaves(result),
    reverted,
  };
}

function applyProposalHunksToChildren(
  children: readonly Descendant[],
  hunks: readonly ProposalDiffHunk[],
  makeMark: (kind: 'delete' | 'insert') => AuthoredMark
): Descendant[] {
  let globalOffset = 0;
  let hunkIdx = 0;

  const basePropsOf = (leaf: TextNode): Record<string, unknown> => {
    const props: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(leaf)) {
      if (k !== 'text' && k !== 'authored' && v !== undefined) {
        props[k] = cloneValue(v);
      }
    }
    return props;
  };

  const withAddedMark = (
    leaf: TextNode,
    text: string,
    mark: AuthoredMark
  ): TextNode => {
    const rawAuthored = (leaf as unknown as { readonly authored?: unknown })
      .authored;
    const existing = Array.isArray(rawAuthored)
      ? (rawAuthored as readonly AuthoredMark[]).map((m) => cloneValue(m))
      : [];
    return {
      ...basePropsOf(leaf),
      authored: [...existing, mark],
      text,
    };
  };

  const emitInsert = (baseLeaf: TextNode, text: string): TextNode => ({
    ...basePropsOf(baseLeaf),
    authored: [makeMark('insert')],
    text,
  });

  const transformNodes = (nodes: readonly Descendant[]): Descendant[] => {
    const out: Descendant[] = [];
    for (const node of nodes) {
      if (isTextNode(node)) {
        const leafStart = globalOffset;
        const leafEnd = leafStart + node.text.length;
        let localPos = 0;

        while (hunkIdx < hunks.length) {
          const hunk = hunks[hunkIdx];
          if (hunk.start > leafEnd) break;

          // Zero-length insert at boundary inside or at end of this leaf
          if (hunk.start === hunk.end) {
            const splitAt = Math.max(localPos, hunk.start - leafStart);
            if (splitAt > localPos) {
              out.push({
                ...cloneValue(node),
                text: node.text.slice(localPos, splitAt),
              });
              localPos = splitAt;
            }
            if (hunk.insertText.length > 0) {
              out.push(emitInsert(node, hunk.insertText));
            }
            hunkIdx += 1;
            continue;
          }

          if (hunk.start >= leafEnd) break;

          const delStart = Math.max(localPos, hunk.start - leafStart);
          const delEnd = Math.min(node.text.length, hunk.end - leafStart);
          if (delStart > localPos) {
            out.push({
              ...cloneValue(node),
              text: node.text.slice(localPos, delStart),
            });
            localPos = delStart;
          }
          if (delEnd > delStart) {
            out.push(
              withAddedMark(
                node,
                node.text.slice(delStart, delEnd),
                makeMark('delete')
              )
            );
            localPos = delEnd;
          }
          if (leafStart + delEnd >= hunk.end) {
            if (hunk.insertText.length > 0) {
              out.push(emitInsert(node, hunk.insertText));
            }
            hunkIdx += 1;
          } else {
            break;
          }
        }

        if (localPos < node.text.length) {
          out.push({
            ...cloneValue(node),
            text: node.text.slice(localPos),
          });
        } else if (node.text.length === 0 && out.length === 0) {
          out.push(cloneValue(node));
        }

        globalOffset = leafEnd;
        continue;
      }

      if (isElementNode(node)) {
        out.push({
          ...cloneValue(node),
          children: transformNodes(node.children),
        });
        continue;
      }

      out.push(cloneValue(node));
    }
    return mergeAdjacentProposalLeaves(out);
  };

  const transformed = transformNodes(children);
  if (hunkIdx < hunks.length) {
    const trailing: Descendant[] = [];
    for (; hunkIdx < hunks.length; hunkIdx += 1) {
      const hunk = hunks[hunkIdx];
      if (hunk.insertText.length > 0) {
        trailing.push({
          authored: [makeMark('insert')],
          text: hunk.insertText,
        });
      }
    }
    if (trailing.length > 0) {
      return mergeAdjacentProposalLeaves([...transformed, ...trailing]);
    }
  }
  return transformed;
}

/** Writes or updates a tracked artifact proposal's span hunks on a block. */
export function writeProposal(
  editor: Editor,
  options: WriteArtifactProposalOptions
): boolean {
  if (isEditorReadOnly(editor)) return false;
  const { entries } = projectBlocksForTarget(editor);
  const entry = resolveProjectedBlockEntry(entries, options.blockId);
  let targetPath: Path | null =
    entry && entry.rawIndex >= 0 ? [entry.rawIndex] : null;
  let targetNode: ElementNode | null =
    entry && isElementNode(entry.rawNode) ? entry.rawNode : null;
  let targetRoot: string | undefined;

  if (!targetPath || !targetNode) {
    const byId = nodesById(editor, options.blockId);
    if (byId && isElementNode(byId.node)) {
      targetPath = byId.path;
      targetNode = byId.node;
      targetRoot = byId.root;
    }
  }
  if (!targetPath || !targetNode) return false;
  if (isPathLockedOnEditor(editor, targetPath, targetRoot)) return false;

  const hunks = spansToProposalHunks(options.spans);
  const { children: restoredChildren, reverted } =
    stripProposalMarksFromChildren(targetNode.children, options.changeId);
  if (hunks.length === 0 && !reverted) return false;

  const now = Date.now();
  const makeMark = (kind: 'delete' | 'insert'): AuthoredMark => ({
    at: now,
    author: options.agentId,
    authorId: options.agentId,
    change: options.changeId,
    createdAt: now,
    ...(options.reason ? { data: { reason: options.reason } } : {}),
    groupId: options.changeId,
    id: options.changeId,
    kind,
  });

  const nextChildren =
    hunks.length > 0
      ? applyProposalHunksToChildren(restoredChildren, hunks, makeMark)
      : restoredChildren;

  const port = editor.getPort(AuthoredPolicyPort) as
    | AiAuthoredPortLike
    | undefined;
  const runWrite = () =>
    editor.tx(
      (tx) => {
        const liveNode = getNodeAtDoc(tx.getValue(), targetPath, targetRoot);
        if (!liveNode || !isElementNode(liveNode)) return;
        if (liveNode.children.length > 0) {
          nodesReplaceChildren(tx, [], {
            at: targetPath,
            count: liveNode.children.length,
            index: 0,
            root: targetRoot,
          });
        }
        nodesInsert(tx, nextChildren, {
          at: [...targetPath, 0],
          root: targetRoot,
        });
      },
      {
        merge: false,
        origin: 'ai:proposal',
        save: false,
        userId: options.agentId,
      }
    );

  const committed = port?.withViewAuthored
    ? port.withViewAuthored({ intent: 'direct' }, runWrite)
    : runWrite();
  return committed !== null;
}

const TRAILING_ELLIPSIS_RE = /\s*(?:\.{3}|…)\s*$/u;

const LEADING_WORD_RE = /^([A-Za-z]+)(.*)$/u;

const PROGRESSIVE_VERB_ROWS =
  'analyzing:analyze:Analyzed calling:call:Called checking:check:Checked creating:create:Created deleting:delete:Deleted drafting:draft:Drafted editing:edit:Edited fetching:fetch:Fetched finding:find:Found generating:generate:Generated loading:load:Loaded opening:open:Opened proposing:propose:Proposed querying:query:Queried reading:read:Read refreshing:refresh:Refreshed running:run:Ran saving:save:Saved searching:search:Searched sending:send:Sent summarizing:summarize:Summarized syncing:sync:Synced updating:update:Updated verifying:verify:Verified writing:write:Wrote';

let progressiveVerbMap: Map<string, readonly [string, string]> | undefined;

const lookupProgressiveVerb = (word: string) => {
  if (!progressiveVerbMap) {
    progressiveVerbMap = new Map(
      PROGRESSIVE_VERB_ROWS.split(' ').map((r) => {
        const [k, b, p] = r.split(':');
        return [k, [b, p] as const];
      })
    );
  }
  return progressiveVerbMap.get(word);
};

const settleToolLabel = (
  label: string,
  outcome: AIToolActivityTurnOutcome
): string => {
  const trimmed = label.replace(TRAILING_ELLIPSIS_RE, '').trim();
  if (!trimmed) return label;
  const match = LEADING_WORD_RE.exec(trimmed);
  if (match) {
    const [, word, rest] = match;
    const verb = lookupProgressiveVerb(word.toLowerCase());
    if (verb) {
      if (outcome === 'done') return `${verb[1]}${rest}`;
      if (outcome === 'error') return `Could not ${verb[0]}${rest}`;
      return `Stopped ${word.toLowerCase()}${rest}`;
    }
  }
  if (outcome === 'done') return trimmed;
  if (outcome === 'error') {
    return /\bfailed$/iu.test(trimmed) ? trimmed : `${trimmed} failed`;
  }
  return /\bstopped$/iu.test(trimmed) ? trimmed : `${trimmed} stopped`;
};

/** Inserts or replaces an AI tool activity entry by matching ID. */
export const upsertAIToolActivity = <T extends AIToolActivity>(
  tools: readonly T[],
  tool: T
): T[] =>
  tools.some((item) => item.id === tool.id)
    ? tools.map((item) => (item.id === tool.id ? tool : item))
    : [...tools, tool];

/** Transitions a running AI tool activity to done or error with past-tense label. */
export const finalizeAIToolActivity = <T extends AIToolActivity>(
  tool: T,
  options?: FinalizeAIToolActivitiesOptions
): SettledAIToolActivity<T> => {
  if (tool.status !== 'running') return tool as T & SettledAIToolActivity<T>;
  const outcome = options?.outcome ?? 'done';
  return {
    ...tool,
    ...(tool.label !== undefined
      ? { label: settleToolLabel(tool.label, outcome) }
      : {}),
    status: outcome === 'done' ? 'done' : 'error',
  };
};

/** Settles every still-running AI tool activity entry in a list. */
export const finalizeAIToolActivities = <T extends AIToolActivity>(
  tools: readonly T[],
  options?: FinalizeAIToolActivitiesOptions
): ReadonlyArray<SettledAIToolActivity<T>> =>
  tools.every((t) => t.status !== 'running')
    ? (tools as ReadonlyArray<T & SettledAIToolActivity<T>>)
    : tools.map((tool) => finalizeAIToolActivity(tool, options));
