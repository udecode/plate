import {
  authoredChange,
  authoredChanges,
  authoredDecide,
  authoredPropose,
  authoredWithdraw,
} from '../../../authored';
import {
  AuthoredPolicyPort,
  type Descendant,
  type Editor,
  type ElementNode,
  getNodeAtDoc,
  hasPlugin,
  isEditorProjected,
  isElementNode,
  isTextNode,
  nodesById,
  nodesGet,
  type Path,
  type Point,
  recordGet,
  textDeleteAt,
  textInsertAt,
} from '../../../core';
import { getRawDocumentValue } from '../../../core/commit-pipeline';
import { normalizeRoot } from '../../../core/step-validate';
import { getRootOwner, hasNonWritableAt } from '../aiDraftRuntime.internal';
import { diffTokenSequences } from '../aiOutputLanding.internal';
import {
  type AiAuthoredPortLike,
  type AiSuggestionRecord,
  isEditorReadOnly,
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
  const sug = recordGet(editor, 'suggestions', changeId) as
    | AiSuggestionRecord
    | undefined;
  let mappedSugPath: Path | null = null;
  let sugDocRoot: string | undefined;
  let sugRawLeaf: Descendant | null | undefined;
  if (sug) {
    sugDocRoot = normalizeRoot(sug.root);
    const rawDoc = getRawDocumentValue(editor);
    sugRawLeaf = getNodeAtDoc(rawDoc, sug.path, sugDocRoot);
    let targetPath: Path = sug.path;
    if (isEditorProjected(editor)) {
      if (sug.path.length < 2) return false;
      const rawParent = getNodeAtDoc(rawDoc, sug.path.slice(0, -1), sugDocRoot);
      if (!rawParent || !isElementNode(rawParent)) return false;
      const owner = getRootOwner(editor);
      const rawParentKey = owner.key(rawParent);
      const projectedParent = nodesGet(editor, rawParentKey, {
        root: sugDocRoot,
      });
      if (!projectedParent || !isElementNode(projectedParent[0])) return false;
      const rawLeafIndex = sug.path.at(-1) ?? -1;
      let mappedLeafIndex = -1;
      if (sugRawLeaf) {
        const { children } = projectedParent[0];
        if (children[rawLeafIndex] === sugRawLeaf) {
          mappedLeafIndex = rawLeafIndex;
        } else {
          mappedLeafIndex = children.indexOf(sugRawLeaf);
          if (mappedLeafIndex < 0) {
            const rawLeafKey = owner.key(sugRawLeaf);
            mappedLeafIndex = children.findIndex(
              (child) => editor.key(child) === rawLeafKey
            );
          }
        }
      }
      if (mappedLeafIndex < 0) return false;
      targetPath = [...projectedParent[1], mappedLeafIndex];
    }
    if (
      hasNonWritableAt(editor, targetPath, { root: sugDocRoot }) ||
      (sugDocRoot !== undefined &&
        hasNonWritableAt(editor, [], { root: 'main' }))
    ) {
      return false;
    }
    mappedSugPath = targetPath;
  }
  if (hasPlugin(editor, 'authored') && !(sug && isEditorProjected(editor))) {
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
  if (!sug) {
    if (port?.acceptSuggestion && port.rejectSuggestion) {
      return decision === 'accept'
        ? port.acceptSuggestion(changeId)
        : port.rejectSuggestion(changeId);
    }
    return false;
  }
  if (
    !isEditorProjected(editor) &&
    port?.acceptSuggestion &&
    port.rejectSuggestion
  ) {
    return decision === 'accept'
      ? port.acceptSuggestion(changeId)
      : port.rejectSuggestion(changeId);
  }
  const docRoot = sugDocRoot;
  const targetPath = mappedSugPath ?? sug.path;
  if (decision === 'reject') {
    const committed = editor.tx(
      (tx) => {
        tx.deleteRecord('suggestions', changeId);
      },
      { merge: false, origin: 'authored:reject' }
    );
    return committed !== null;
  }
  if (!sugRawLeaf || !isTextNode(sugRawLeaf)) return false;
  const committed = editor.tx(
    (tx) => {
      const clamped = Math.max(0, Math.min(sug.offset, sugRawLeaf.text.length));
      if (sug.kind === 'insert') {
        textInsertAt(
          tx,
          { offset: clamped, path: targetPath },
          sug.text,
          docRoot
        );
      } else if (sug.kind === 'delete') {
        const delLen = Math.min(
          sug.text.length,
          sugRawLeaf.text.length - clamped
        );
        if (delLen > 0) {
          textDeleteAt(
            tx,
            { offset: clamped, path: targetPath },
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

interface IndexedLeaf {
  readonly end: number;
  readonly path: Path;
  readonly start: number;
}

function collectBlockTextLeaves(
  block: ElementNode,
  blockPath: Path
): IndexedLeaf[] {
  const leaves: IndexedLeaf[] = [];
  let offset = 0;
  const walk = (nodes: readonly Descendant[], prefix: Path): void => {
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      const path = [...prefix, i];
      if (isTextNode(node)) {
        const start = offset;
        offset += node.text.length;
        leaves.push({ end: offset, path, start });
      } else if (isElementNode(node)) {
        walk(node.children, path);
      }
    }
  };
  walk(block.children, blockPath);
  return leaves;
}

function resolveOffsetPoint(
  leaves: readonly IndexedLeaf[],
  targetOffset: number
): Point | null {
  const last = leaves.at(-1);
  if (!last) return null;
  const clamped = Math.max(0, Math.min(targetOffset, last.end));
  for (const leaf of leaves) {
    if (clamped >= leaf.start && clamped <= leaf.end) {
      return { offset: clamped - leaf.start, path: leaf.path };
    }
  }
  return { offset: last.end - last.start, path: last.path };
}

/** Writes or updates a tracked artifact proposal's span hunks on a block. */
export function writeProposal(
  editor: Editor,
  options: WriteArtifactProposalOptions
): boolean {
  if (isEditorReadOnly(editor)) return false;
  if (!hasPlugin(editor, 'authored')) return false;

  const resolveTargetInEditor = (): Readonly<{
    node: ElementNode;
    path: Path;
    root: string | undefined;
  }> | null => {
    const byId = nodesById(editor, options.blockId);
    if (byId && isElementNode(byId.node)) {
      return { node: byId.node, path: byId.path, root: byId.root };
    }
    const { entries } = projectBlocksForTarget(editor);
    const entry = resolveProjectedBlockEntry(entries, options.blockId);
    if (entry && entry.readIndex >= 0 && isElementNode(entry.projectedNode)) {
      return {
        node: entry.projectedNode,
        path: [entry.readIndex],
        root: undefined,
      };
    }
    return null;
  };

  const initialTarget = resolveTargetInEditor();
  if (!initialTarget) return false;
  if (
    hasNonWritableAt(editor, initialTarget.path, { root: initialTarget.root })
  ) {
    return false;
  }

  const priorChanges = (() => {
    const group = authoredChanges(editor, {
      group: options.changeId,
    }).items;
    if (group.length > 0) return group;
    const single = authoredChange(editor, options.changeId);
    return single ? [single] : [];
  })();
  const hunks = spansToProposalHunks(options.spans);
  if (hunks.length === 0 && priorChanges.length === 0) return false;

  const port = editor.getPort(AuthoredPolicyPort) as
    | (AiAuthoredPortLike & {
        readonly withAuthor?: <T>(authorId: string, fn: () => T) => T;
      })
    | undefined;
  const resolveTargetInTx = (
    tx: Parameters<Parameters<Editor['tx']>[0]>[0]
  ): Readonly<{
    node: ElementNode;
    path: Path;
    root: string | undefined;
  }> | null => {
    const byId = nodesById(tx, options.blockId);
    if (byId && isElementNode(byId.node)) {
      return { node: byId.node, path: byId.path, root: byId.root };
    }
    const live = getNodeAtDoc(
      tx.getValue(),
      initialTarget.path,
      initialTarget.root
    );
    if (live && isElementNode(live)) {
      const liveId =
        typeof live.id === 'string' && live.id.length > 0
          ? live.id
          : `block-${initialTarget.path[0] ?? 0}`;
      if (liveId === options.blockId) {
        return {
          node: live,
          path: initialTarget.path,
          root: initialTarget.root,
        };
      }
    }
    return null;
  };

  const runWrite = () =>
    editor.tx(
      (tx) => {
        if (priorChanges.length > 0) {
          authoredWithdraw(tx, priorChanges);
        }
        if (hunks.length === 0) return;
        authoredPropose(tx, {
          changeId: options.changeId,
          ...(options.reason ? { data: { reason: options.reason } } : {}),
        });
        for (let hi = hunks.length - 1; hi >= 0; hi -= 1) {
          const hunk = hunks[hi];
          const liveTarget = resolveTargetInTx(tx);
          if (!liveTarget) break;
          const {
            node: liveBlock,
            path: targetPath,
            root: targetRoot,
          } = liveTarget;
          if (hunk.end > hunk.start) {
            const leaves = collectBlockTextLeaves(liveBlock, targetPath);
            for (let li = leaves.length - 1; li >= 0; li -= 1) {
              const leaf = leaves[li];
              if (leaf.end <= hunk.start || leaf.start >= hunk.end) continue;
              const localStart = Math.max(hunk.start, leaf.start) - leaf.start;
              const localEnd = Math.min(hunk.end, leaf.end) - leaf.start;
              if (localEnd > localStart) {
                textDeleteAt(
                  tx,
                  { offset: localStart, path: leaf.path },
                  localEnd - localStart,
                  targetRoot
                );
              }
            }
          }
          if (hunk.insertText.length > 0) {
            const afterTarget = resolveTargetInTx(tx);
            if (!afterTarget) break;
            const afterLeaves = collectBlockTextLeaves(
              afterTarget.node,
              afterTarget.path
            );
            const pt = resolveOffsetPoint(afterLeaves, hunk.end);
            if (pt) {
              textInsertAt(tx, pt, hunk.insertText, afterTarget.root);
            }
          }
        }
      },
      {
        merge: false,
        origin: 'ai:proposal',
        save: false,
        userId: options.agentId,
      }
    );

  const committed = port?.withAuthor
    ? port.withAuthor(options.agentId, runWrite)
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
