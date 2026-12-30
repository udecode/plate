import {
  authoredAccept,
  authoredChange,
  authoredPropose,
  authoredReject,
  authoredWithdraw,
} from '../../../authored';
import {
  type Block,
  byId,
  deleteRange,
  type Editor,
  elementOf,
  hasPlugin,
  insertText,
  isElementNode,
  isTextNode,
  type NodeJSON,
  span,
  type Transaction,
} from '../../../core';
import { hasNonWritableAt } from '../aiDraftRuntime.internal';
import { diffTokenSequences } from '../aiOutputLanding.internal';
import {
  blockAtPath,
  collectTextLeavesWithPositions,
  type IndexPath as Path,
} from '../aiTree.internal';
import {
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

function extractInlinePlainText(nodes: readonly NodeJSON[]): string {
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
  nodes: readonly NodeJSON[],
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
  input: string | readonly NodeJSON[]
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
  before: string | readonly NodeJSON[],
  after: string | readonly NodeJSON[],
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

/** Accepts or rejects a tracked authored change by ID. */
export function decideChange(
  editor: Editor,
  changeId: string,
  decision: 'accept' | 'reject'
): boolean {
  if (!changeId || isEditorReadOnly(editor) || !hasPlugin(editor, 'authored')) {
    return false;
  }
  const change = authoredChange(editor, changeId);
  if (!change || change.state !== 'pending') return false;
  for (const part of change.parts) {
    if (hasNonWritableAt(editor, part.base)) {
      return false;
    }
  }
  const res =
    decision === 'accept'
      ? authoredAccept(editor, change)
      : authoredReject(editor, change);
  return res.status === 'committed';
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
    const s = spans[index];
    const text = typeof s.text === 'string' ? s.text : '';
    if (s.kind === 'equal' || s.kind === 'keep') {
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
    } else if (s.kind === 'delete' || s.kind === 'remove') {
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

/** Writes or updates a tracked artifact proposal's span hunks on a block. */
export function writeProposal(
  editor: Editor,
  options: WriteArtifactProposalOptions
): boolean {
  if (isEditorReadOnly(editor)) return false;
  if (!hasPlugin(editor, 'authored')) return false;

  const resolveInitialTarget = (): Readonly<{
    block: Block;
    path: Path | null;
  }> | null => {
    const key = byId(editor, options.blockId);
    if (key) {
      const blk = elementOf(editor, key);
      if (blk) return { block: blk, path: null };
    }
    const { entries } = projectBlocksForTarget(editor);
    const entry = resolveProjectedBlockEntry(entries, options.blockId);
    if (entry && entry.readIndex >= 0) {
      const path: Path = [entry.readIndex];
      const blk = blockAtPath(editor, path);
      if (blk) return { block: blk, path };
    }
    return null;
  };

  const initialTarget = resolveInitialTarget();
  if (!initialTarget) return false;
  if (hasNonWritableAt(editor, initialTarget.block.key)) {
    return false;
  }

  const prior = authoredChange(editor, options.changeId);
  const hunks = spansToProposalHunks(options.spans);
  if (hunks.length === 0 && !prior) return false;

  if (prior && prior.state === 'pending') {
    const withdrew = authoredWithdraw(editor, prior.id);
    if (!withdrew.ok) return false;
  }
  if (hunks.length === 0) return true;

  const resolveTargetInTx = (tx: Transaction): Block | null => {
    const key = byId(tx, options.blockId);
    if (key) {
      const blk = elementOf(tx, key);
      if (blk) return blk;
    }
    if (initialTarget.path) {
      return blockAtPath(tx, initialTarget.path, initialTarget.block.root);
    }
    return elementOf(tx, initialTarget.block.key);
  };

  const res = authoredPropose(
    editor,
    (tx) => {
      for (let hi = hunks.length - 1; hi >= 0; hi -= 1) {
        const hunk = hunks[hi];
        const liveBlock = resolveTargetInTx(tx);
        if (!liveBlock) break;
        const leaves = collectTextLeavesWithPositions(tx.state, liveBlock);
        const resolvePos = (offset: number): number => {
          const last = leaves.at(-1);
          if (!last) return liveBlock.start;
          const clamped = Math.max(0, Math.min(offset, last.end));
          for (const leaf of leaves) {
            if (clamped >= leaf.start && clamped <= leaf.end) {
              return leaf.pos + (clamped - leaf.start);
            }
          }
          return last.pos + (last.end - last.start);
        };
        const fromPos = resolvePos(hunk.start);
        const toPos = hunk.end > hunk.start ? resolvePos(hunk.end) : fromPos;
        if (hunk.insertText.length > 0 && toPos > fromPos) {
          insertText(tx, hunk.insertText, span(fromPos, toPos, liveBlock.root));
        } else if (toPos > fromPos) {
          deleteRange(tx, span(fromPos, toPos, liveBlock.root));
        } else if (hunk.insertText.length > 0) {
          insertText(
            tx,
            hunk.insertText,
            span(fromPos, fromPos, liveBlock.root)
          );
        }
      }
    },
    {
      data: {
        authorId: options.agentId,
        ...(options.reason ? { reason: options.reason } : {}),
      },
      id: options.changeId,
      merge: false,
      save: false,
    }
  );

  return res.status === 'committed';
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
