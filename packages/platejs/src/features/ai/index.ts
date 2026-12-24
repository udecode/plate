import {
  type AuthoredChangeGroup,
  authoredDecide,
  authoredGroups,
  authoredPropose,
} from '../../authored';
import {
  AuthoredPolicyPort,
  createPortToken,
  createStateStore,
  definePlugin,
  type Descendant,
  type Editor,
  EditorMarkdownApiPort,
  type ElementNode,
  getPlainText,
  isElementNode,
  isTextNode,
  LockPolicyPort,
  type NodeKey,
  type Path,
  pathCompare,
  type Selection,
  type StateStore,
  type TextNode,
  selectionRoot,
  blockAt,
  childrenGet,
  nodeGet,
  nodeKey,
  nodesGet,
  rootsGet,
  selectionGet,
  textDeleteAt,
  textInsertAt,
  valueGet,
  nodesInsert,
  nodesReplaceChildren,
} from '../../core';
import { getRawSession } from '../../core/commit-pipeline';
import {
  createMarkdownStream,
  deserializeMarkdown,
  type MarkdownStream,
  serializeMarkdown,
} from '../../markdown';
import {
  type AILockedBlockRef,
  hasEditableAISelection as baseHasEditableAISelection,
  type HasEditableAISelectionRefs,
  LOCKED_BLOCK_PLACEHOLDER_TAG,
} from './ai-contracts';

export * from './ai-contracts';
export {
  type AIDraftCommentMatch,
  type AIDraftMode,
  type AIDraftSession,
  type AIDraftSessionOptions,
  type AIDraftSnapshot,
  type AIPluginStatus,
  createAIDraftSession,
} from './aiDraftSession';
export {
  type AIContextRecord,
  type AIContextRecordExtractContext,
  type AIContextRecordProvider,
  type AIContextRecordRef,
  type AIVisibilityLens,
  createEditorAgent,
  createSyncServerAgent,
  type EditorAgent,
  type EditorAgentAccess,
  type EditorAgentExecuteOptions,
  type EditorAgentOptions,
  type EditorAgentPresence,
  type EditorAgentPresenceState,
  type EditorAgentTraceEvent,
  type EditorBlockToolAdapter,
  type EditorBlockToolReadContext,
  type EditorBlockToolSchema,
  type EditorBlockToolWriteContext,
  type EditorCommentAction,
  type EditorCommentEntry,
  type EditorCommentsListResult,
  type EditorCommentThreadItem,
  type EditorCommitBranchOptions,
  type EditorEditBlockInput,
  type EditorEditDelivery,
  type EditorEditItem,
  type EditorEditMode,
  type EditorFindResult,
  type EditorIdempotencyEntry,
  type EditorIdempotencyStore,
  type EditorInkPassage,
  type EditorInkPassageImage,
  type EditorReadBlock,
  type EditorReadInkResult,
  type EditorReadResult,
  type EditorReadSelection,
  type EditorSuggestionsListResult,
  type EditorToolAnnotation,
  type EditorToolCall,
  type EditorToolDefinition,
  type EditorToolErrorCode,
  type EditorToolErrorResult,
  type EditorToolResult,
  type EditorWriteReceipt,
  getEditorTools,
  type GetEditorToolsOptions,
  type LocalEditorAgent,
  parseEditorEdits,
  type ParseEditorEditsResult,
  resolveAIContextRecords,
  type ResolveAIContextRecordsOptions,
  type SyncServerAgentGrant,
  type SyncServerAgentHost,
  type SyncServerAgentOptions,
  type SyncServerAgentPresenceInput,
  type SyncServerAgentPresenceOptions,
  type SyncServerAgentPresencePoint,
  type SyncServerAgentPresenceSelection,
  type SyncServerAgentReceipt,
  type SyncServerAgentRunResult,
  type SyncServerAgentTurnOptions,
} from './editorAgent';
export { bindInkImageRenderer } from './inkRuntime.internal';

/** Reports whether the current editor selection includes at least one editable target. */
export function hasEditableAISelection(
  editor: Editor,
  refs?: HasEditableAISelectionRefs
): boolean {
  const sel = selectionGet(editor);
  if (sel?.kind !== 'grid') {
    return baseHasEditableAISelection(editor, refs);
  }
  if (
    editor.state.readOnly ||
    (refs?.lens !== undefined &&
      typeof refs.lens === 'object' &&
      refs.lens !== null &&
      'readOnly' in refs.lens &&
      (refs.lens as { readonly readOnly?: unknown }).readOnly === true)
  ) {
    return false;
  }
  const root = selectionRoot(sel);
  const lockPort = editor.getPort(LockPolicyPort);
  if (
    Array.isArray(sel.tablePath) &&
    lockPort?.isPathLocked(sel.tablePath, root)
  ) {
    return false;
  }
  if (refs?.tableCells) {
    if (refs.tableCells.length === 0) return false;
    return refs.tableCells.some(
      (cellRef) =>
        Boolean(nodeGet(editor, cellRef.path, root)) &&
        !lockPort?.isPathLocked(cellRef.path, root, {
          includeDescendants: true,
        })
    );
  }
  const gridSel = sel as typeof sel & {
    readonly anchorCellPath?: Path;
    readonly focusCellPath?: Path;
    readonly paths?: readonly Path[];
  };
  const cellPaths: readonly Path[] =
    Array.isArray(gridSel.paths) && gridSel.paths.length > 0
      ? gridSel.paths
      : [gridSel.anchorCellPath, gridSel.focusCellPath].filter((p): p is Path =>
          Array.isArray(p)
        );
  return cellPaths.some(
    (path: Path) =>
      Boolean(nodeGet(editor, path, root)) &&
      !lockPort?.isPathLocked(path, root, { includeDescendants: true })
  );
}

/** Markdown content paired with a cell reference in an AI table draft. */
export interface AIDraftTableCellRecord {
  readonly markdown: string;
  readonly ref: string;
}

/** Proposed AI insertion with target index, markdown payload, and apply mode. */
export interface AIProposal {
  readonly id: string;
  readonly insertAt: number;
  readonly markdown: string;
  readonly mode?: 'direct' | 'suggest';
}

/** Options controlling author attribution and mode when accepting an AI proposal. */
export interface AcceptAIProposalOptions {
  readonly authorId?: string;
  readonly mode?: 'direct' | 'suggest';
}

/** Outcome returned after applying or rejecting an AI draft action. */
export type AIDraftActionResult =
  | {
      readonly changeId?: string;
      readonly refusal?: unknown;
      readonly reason?: string;
      readonly status: 'applied';
    }
  | {
      readonly refusal?: unknown;
      readonly reason?: string;
      readonly status: 'aborted' | 'empty' | 'refused' | 'stale';
    };

/** Outcome returned when starting an interactive AI drafting session. */
export type AIDraftStartResult =
  | {
      readonly refusal?: unknown;
      readonly reason?: string;
      readonly sessionId: number;
      readonly status: 'started';
    }
  | {
      readonly refusal?: unknown;
      readonly reason?: string;
      readonly status: 'aborted' | 'empty' | 'refused' | 'stale';
    };

interface DraftTableCellEntry {
  readonly id: string | null;
  readonly key: NodeKey | null;
  readonly path: Path;
}

const isTableCellNode = (node: unknown): node is ElementNode =>
  isElementNode(node) &&
  (node.type === 'tableCell' ||
    node.type === 'tableHeader' ||
    node.type === 'td' ||
    node.type === 'th');

interface DraftLockedBlockEntry {
  readonly id: string | null;
  readonly key: NodeKey | null;
  readonly path: Path;
  readonly ref: string;
}

interface DetachedDraftSession {
  readonly authorId: string;
  changeId: string | null;
  finished: boolean;
  hasTableCellEdits: boolean;
  readonly lockedBlocks: readonly DraftLockedBlockEntry[];
  mode: 'detached' | 'inline' | 'suggestion' | (string & {});
  readonly selection: Selection | null;
  readonly sessionId: number;
  stream?: MarkdownStream;
  readonly tableCells: Map<string, DraftTableCellEntry>;
  text: string;
}

type InstalledMarkdownApi = {
  readonly deserialize?: (md: string) => readonly Descendant[];
  readonly stream?: () => MarkdownStream;
};

function getInstalledMarkdownApi(ed: Editor): InstalledMarkdownApi | undefined {
  const port = ed.getPort(EditorMarkdownApiPort) as
    | InstalledMarkdownApi
    | undefined;
  if (port) return port;
  const entry = ed.kit?.pluginsByKey?.get('markdown');
  return entry
    ? (ed._resolvePlugin('markdown', entry.handle).api as
        | InstalledMarkdownApi
        | undefined)
    : undefined;
}

function parseEditorMarkdown(ed: Editor, text: string): readonly Descendant[] {
  const mdApi = getInstalledMarkdownApi(ed);
  if (typeof mdApi?.deserialize === 'function') {
    try {
      const parsed = mdApi.deserialize(text);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      // Fall back to default markdown parser
    }
  }
  return deserializeMarkdown(text);
}

function createEditorMarkdownStream(ed: Editor): MarkdownStream {
  const mdApi = getInstalledMarkdownApi(ed);
  if (typeof mdApi?.stream === 'function') {
    try {
      return mdApi.stream();
    } catch {
      // Fall back to default markdown stream
    }
  }
  return createMarkdownStream();
}

function findEdgeTextLeaf(
  nodes: readonly Descendant[],
  blockIndex: number,
  edge: 'end' | 'start'
): { readonly offset: number; readonly path: Path } | null {
  if (nodes.length === 0) return null;
  const clampedIdx = Math.max(0, Math.min(blockIndex, nodes.length - 1));
  const walk = (
    node: Descendant,
    path: Path
  ): { readonly offset: number; readonly path: Path } | null => {
    if (isTextNode(node)) {
      return { offset: edge === 'end' ? node.text.length : 0, path };
    }
    if (!isElementNode(node) || node.children.length === 0) return null;
    if (edge === 'end') {
      for (let i = node.children.length - 1; i >= 0; i -= 1) {
        const hit = walk(node.children[i], [...path, i]);
        if (hit) return hit;
      }
      return null;
    }
    for (let i = 0; i < node.children.length; i += 1) {
      const hit = walk(node.children[i], [...path, i]);
      if (hit) return hit;
    }
    return null;
  };
  return walk(nodes[clampedIdx], [clampedIdx]);
}

let aiSuggestSeq = 0;

interface HeadlessAIState {
  pending: AIProposal | null;
  streaming: boolean;
  [key: string]: unknown;
}

const HEADLESS_AI_RUNTIMES =
  /*#__PURE__*/
  new WeakMap<object, ReturnType<typeof createHeadlessAIRuntime>>();

const HEADLESS_AI_PORT =
  /*#__PURE__*/
  createPortToken<ReturnType<typeof createHeadlessAIRuntime>>(
    'HeadlessAIRuntimePort'
  );

function createHeadlessAIRuntime(
  ed: Editor,
  state: StateStore<HeadlessAIState>
) {
  let draftSession: DetachedDraftSession | null = null;
  const setExtraState = (patch: Record<string, unknown>) => {
    (state.set as (p: Record<string, unknown>) => void)(patch);
  };
  const getExtraState = (key: string): unknown =>
    (state.get as (k: string) => unknown)(key);

  const parseAIMarkdown = (text: string): readonly Descendant[] =>
    parseEditorMarkdown(ed, text);

  const applyDraft = (opts?: {
    readonly mode?: 'insert' | 'insert-below' | 'replace' | (string & {});
  }): AIDraftActionResult => {
    const session = draftSession;
    const nodes =
      session && session.text.length > 0
        ? parseAIMarkdown(session.text)
        : ((getExtraState('draftNodes') as readonly Descendant[] | undefined) ??
          []);
    if (!nodes || nodes.length === 0) {
      return { status: 'empty' };
    }
    const sel = session?.selection ?? selectionGet(ed);
    const root = sel?.kind === 'text' ? sel.root : undefined;
    const children = childrenGet(ed, root);
    let anchorBlockIdx = children.length - 1;
    if (sel?.kind === 'text') {
      anchorBlockIdx = Math.max(
        0,
        Math.min(
          children.length - 1,
          Math.max(sel.anchor.path[0] ?? 0, sel.focus.path[0] ?? 0)
        )
      );
    } else {
      const anchorKey = getExtraState('anchorKey');
      if (typeof anchorKey === 'string' || typeof anchorKey === 'number') {
        const anchorKeyStr = String(anchorKey);
        const idx = children.findIndex(
          (c) => String(nodeKey(ed, c, root)) === anchorKeyStr
        );
        if (idx !== -1) anchorBlockIdx = idx;
      }
    }
    const startBlockIdx =
      sel?.kind === 'text'
        ? Math.max(0, Math.min(sel.anchor.path[0] ?? 0, sel.focus.path[0] ?? 0))
        : anchorBlockIdx;
    const mode = opts?.mode ?? 'insert-below';
    const anchorBlock = children[anchorBlockIdx];
    const isAnchorEmptyParagraph =
      anchorBlock &&
      isElementNode(anchorBlock) &&
      anchorBlock.type === 'paragraph' &&
      getPlainText([anchorBlock]).length === 0;

    if (session && session.lockedBlocks.length > 0 && session.text.length > 0) {
      const lockPort = ed.getPort(LockPolicyPort);
      const resolveLockedIndex = (entry: DraftLockedBlockEntry): number => {
        const topIdx = entry.path[0];
        if (
          typeof topIdx === 'number' &&
          topIdx >= 0 &&
          topIdx < children.length
        ) {
          const candidate = children[topIdx];
          if (
            candidate &&
            (!entry.id ||
              (isElementNode(candidate) && candidate.id === entry.id))
          ) {
            return topIdx;
          }
        }
        if (entry.key !== null) {
          const byKey = nodesGet(ed, entry.key, root);
          if (byKey && byKey[1].length === 1) return byKey[1][0];
        }
        if (entry.id) {
          for (let i = 0; i < children.length; i += 1) {
            const ch = children[i];
            if (isElementNode(ch) && ch.id === entry.id) return i;
          }
        }
        return -1;
      };

      const refToIndex = new Map<string, number>();
      for (const entry of session.lockedBlocks) {
        const idx = resolveLockedIndex(entry);
        if (idx < 0) return { status: 'stale' };
        refToIndex.set(entry.ref, idx);
      }

      const placeholderRe = new RegExp(
        `^[ \\t]*<${LOCKED_BLOCK_PLACEHOLDER_TAG}\\s+ref="([^"]+)"\\s*/>[ \\t]*$`,
        'gm'
      );
      const textSegments: string[] = [];
      const matchedIndices: number[] = [];
      const seenRefs = new Set<string>();
      let lastOffset = 0;
      for (const match of session.text.matchAll(placeholderRe)) {
        const ref = match[1];
        const matchIndex = match.index ?? 0;
        const mappedIdx = ref ? refToIndex.get(ref) : undefined;
        if (mappedIdx === undefined || seenRefs.has(ref)) {
          return { refusal: { reason: 'block-locked' }, status: 'refused' };
        }
        seenRefs.add(ref);
        textSegments.push(session.text.slice(lastOffset, matchIndex));
        matchedIndices.push(mappedIdx);
        lastOffset = matchIndex + match[0].length;
      }
      textSegments.push(session.text.slice(lastOffset));

      if (seenRefs.size !== session.lockedBlocks.length) {
        return { refusal: { reason: 'block-locked' }, status: 'refused' };
      }
      for (let i = 1; i < matchedIndices.length; i += 1) {
        if (matchedIndices[i] <= matchedIndices[i - 1]) {
          return { refusal: { reason: 'block-locked' }, status: 'refused' };
        }
      }

      const gaps: Array<{
        readonly end: number;
        readonly nodes: readonly Descendant[];
        readonly start: number;
      }> = [];
      let cursorStart = startBlockIdx;
      for (let i = 0; i < matchedIndices.length; i += 1) {
        const lockedIdx = matchedIndices[i];
        const rawChunk = textSegments[i]?.trim() ?? '';
        gaps.push({
          end: lockedIdx - 1,
          nodes: rawChunk.length > 0 ? parseAIMarkdown(rawChunk) : [],
          start: cursorStart,
        });
        cursorStart = lockedIdx + 1;
      }
      const tailChunk = textSegments[matchedIndices.length]?.trim() ?? '';
      gaps.push({
        end: anchorBlockIdx,
        nodes: tailChunk.length > 0 ? parseAIMarkdown(tailChunk) : [],
        start: cursorStart,
      });

      for (const gap of gaps) {
        for (let i = gap.start; i <= gap.end; i += 1) {
          if (lockPort?.isPathLocked([i], root)) {
            return { refusal: { reason: 'block-locked' }, status: 'refused' };
          }
        }
      }

      const committedLocked = ed.tx(
        (tx) => {
          let lastTouchedIdx = startBlockIdx;
          for (let g = gaps.length - 1; g >= 0; g -= 1) {
            const gap = gaps[g];
            const removeCount = Math.max(0, gap.end - gap.start + 1);
            if (removeCount > 0) {
              nodesReplaceChildren(tx, [], {
                at: [],
                count: removeCount,
                index: gap.start,
                root,
              });
            }
            if (gap.nodes.length > 0) {
              nodesInsert(tx, gap.nodes, { at: [gap.start], root });
              if (g === gaps.length - 1) {
                lastTouchedIdx = gap.start + gap.nodes.length - 1;
              }
            }
          }
          const updatedChildren = tx.children(root);
          const endPt = findEdgeTextLeaf(
            updatedChildren,
            Math.min(updatedChildren.length - 1, Math.max(0, lastTouchedIdx)),
            'end'
          );
          if (endPt) {
            tx.setSelection({
              anchor: endPt,
              focus: endPt,
              kind: 'text',
              ...(root ? { root } : {}),
            });
          }
        },
        { merge: false, origin: 'ai:accept' }
      );
      if (!committedLocked) return { status: 'refused' };
      draftSession = null;
      setExtraState({
        changeId: null,
        draftNodes: [],
        error: null,
        mode: null,
        open: false,
        pending: null,
        status: 'idle',
        streaming: false,
      });
      return { status: 'applied' };
    }

    const inlineReplacementChildren =
      nodes.length === 1 &&
      isElementNode(nodes[0]) &&
      nodes[0].type === 'paragraph'
        ? nodes[0].children
        : nodes.every(isTextNode)
          ? nodes
          : null;
    const inlineRange = (() => {
      if (mode !== 'replace' || sel?.kind !== 'text') return null;
      if (
        !inlineReplacementChildren ||
        inlineReplacementChildren.length === 0
      ) {
        return null;
      }
      const cmp = pathCompare(sel.anchor.path, sel.focus.path);
      const anchorFirst =
        cmp < 0 || (cmp === 0 && sel.anchor.offset <= sel.focus.offset);
      const selStart = anchorFirst ? sel.anchor : sel.focus;
      const selEnd = anchorFirst ? sel.focus : sel.anchor;
      const isNonCollapsed =
        pathCompare(selStart.path, selEnd.path) !== 0 ||
        selStart.offset < selEnd.offset;
      if (!isNonCollapsed) return null;
      const startBlockPath = selStart.path.slice(0, -1);
      const endBlockPath = selEnd.path.slice(0, -1);
      if (
        startBlockPath.length < 1 ||
        pathCompare(startBlockPath, endBlockPath) !== 0
      ) {
        return null;
      }
      const blockNode = nodeGet(ed, startBlockPath, root);
      if (!blockNode || !isElementNode(blockNode)) return null;
      const sIdx = selStart.path.at(-1) ?? 0;
      const eIdx = selEnd.path.at(-1) ?? 0;
      const startLeaf = blockNode.children[sIdx];
      const endLeaf = blockNode.children[eIdx];
      if (!isTextNode(startLeaf) || !isTextNode(endLeaf)) return null;
      const isInsideNestedContainer = selStart.path.length > 2;
      const blockTextLen = getPlainText([blockNode]).length;
      let flatStart = -1;
      let flatEnd = -1;
      let acc = 0;
      const walk = (list: readonly Descendant[], prefix: Path) => {
        for (let i = 0; i < list.length; i += 1) {
          const n = list[i];
          const p = [...prefix, i];
          if (isTextNode(n)) {
            if (pathCompare(p, selStart.path) === 0) {
              flatStart = acc + Math.min(selStart.offset, n.text.length);
            }
            if (pathCompare(p, selEnd.path) === 0) {
              flatEnd = acc + Math.min(selEnd.offset, n.text.length);
            }
            acc += n.text.length;
          } else if (isElementNode(n)) {
            walk(n.children, p);
          }
        }
      };
      walk(blockNode.children, startBlockPath);
      const isPartialSingleBlock =
        flatStart >= 0 &&
        flatEnd > flatStart &&
        (flatStart > 0 || flatEnd < blockTextLen);
      if (!isInsideNestedContainer && !isPartialSingleBlock) return null;
      return {
        blockNode,
        eIdx,
        endLeaf,
        inlineChildren: inlineReplacementChildren,
        selEnd,
        selStart,
        sIdx,
        startBlockPath,
        startLeaf,
      };
    })();

    const recordAcceptVerdict = (tx: {
      readonly setRecord: (
        collection: string,
        id: string,
        value: Record<string, unknown>
      ) => unknown;
    }) => {
      if (mode !== 'replace' || !ed.kit.pluginsByKey.has('authored')) return;
      const at = Date.now();
      aiSuggestSeq += 1;
      const change = `ai_${aiSuggestSeq}_${at}`;
      const verdictId = `v_${change}`;
      tx.setRecord('authored-verdicts', verdictId, {
        decision: verdictId,
        member: { at, change },
        verdict: 'accept',
      });
    };

    const committed = ed.tx(
      (tx) => {
        if (inlineRange) {
          const {
            eIdx,
            endLeaf,
            inlineChildren,
            selEnd,
            selStart,
            sIdx,
            startBlockPath,
            startLeaf,
          } = inlineRange;
          const isSingleLeaf = pathCompare(selStart.path, selEnd.path) === 0;
          const clampedStartOffset = Math.max(
            0,
            Math.min(selStart.offset, startLeaf.text.length)
          );
          const clampedEndOffset = Math.max(
            0,
            Math.min(selEnd.offset, endLeaf.text.length)
          );
          if (isSingleLeaf) {
            const delLen = Math.max(0, clampedEndOffset - clampedStartOffset);
            if (delLen > 0) {
              textDeleteAt(
                tx,
                { offset: clampedStartOffset, path: selStart.path },
                delLen,
                root
              );
            }
          } else {
            if (clampedEndOffset >= endLeaf.text.length) {
              nodesReplaceChildren(tx, [], {
                at: startBlockPath,
                count: 1,
                index: eIdx,
                root,
              });
            } else if (clampedEndOffset > 0) {
              textDeleteAt(
                tx,
                { offset: 0, path: selEnd.path },
                clampedEndOffset,
                root
              );
            }
            for (let i = eIdx - 1; i > sIdx; i -= 1) {
              nodesReplaceChildren(tx, [], {
                at: startBlockPath,
                count: 1,
                index: i,
                root,
              });
            }
            const startDel = Math.max(
              0,
              startLeaf.text.length - clampedStartOffset
            );
            if (startDel > 0) {
              textDeleteAt(
                tx,
                { offset: clampedStartOffset, path: selStart.path },
                startDel,
                root
              );
            }
          }

          const firstInline = inlineChildren[0];
          const isSinglePlainText =
            inlineChildren.length === 1 &&
            firstInline !== undefined &&
            isTextNode(firstInline) &&
            Object.keys(firstInline).length === 1;
          if (isSinglePlainText) {
            const replacementText = firstInline.text;
            if (replacementText.length > 0) {
              textInsertAt(
                tx,
                { offset: clampedStartOffset, path: selStart.path },
                replacementText,
                root
              );
            }
            const endOffset = clampedStartOffset + replacementText.length;
            tx.setSelection({
              anchor: { offset: endOffset, path: selStart.path },
              focus: { offset: endOffset, path: selStart.path },
              kind: 'text',
              ...(root ? { root } : {}),
            });
            recordAcceptVerdict(tx);
            return;
          }

          const curStartLeaf = nodesGet(tx, selStart.path, root)?.[0];
          let insertChildIdx = sIdx;
          if (curStartLeaf && isTextNode(curStartLeaf)) {
            if (
              clampedStartOffset > 0 &&
              clampedStartOffset < curStartLeaf.text.length
            ) {
              tx.splitLeaf(selStart.path, clampedStartOffset, root);
              insertChildIdx = sIdx + 1;
            } else if (
              clampedStartOffset >= curStartLeaf.text.length &&
              curStartLeaf.text.length > 0
            ) {
              insertChildIdx = sIdx + 1;
            }
          }
          nodesInsert(tx, inlineChildren, {
            at: [...startBlockPath, insertChildIdx],
            root,
          });
          if (
            curStartLeaf &&
            isTextNode(curStartLeaf) &&
            curStartLeaf.text.length === 0
          ) {
            const emptyIdx =
              insertChildIdx === sIdx ? sIdx + inlineChildren.length : sIdx;
            nodesReplaceChildren(tx, [], {
              at: startBlockPath,
              count: 1,
              index: emptyIdx,
              root,
            });
            if (insertChildIdx > sIdx) insertChildIdx -= 1;
          }
          const updatedBlock = nodesGet(tx, startBlockPath, root)?.[0];
          if (updatedBlock && isElementNode(updatedBlock)) {
            const firstInsertedIdx = insertChildIdx;
            const lastInsertedIdx = Math.min(
              updatedBlock.children.length - 1,
              insertChildIdx + inlineChildren.length - 1
            );
            const firstChild = updatedBlock.children[firstInsertedIdx];
            const lastChild = updatedBlock.children[lastInsertedIdx];
            const startPt = isTextNode(firstChild)
              ? { offset: 0, path: [...startBlockPath, firstInsertedIdx] }
              : null;
            const endPt = isTextNode(lastChild)
              ? {
                  offset: lastChild.text.length,
                  path: [...startBlockPath, lastInsertedIdx],
                }
              : null;
            if (startPt && endPt) {
              tx.setSelection({
                anchor: startPt,
                focus: endPt,
                kind: 'text',
                ...(root ? { root } : {}),
              });
            }
          }
          recordAcceptVerdict(tx);
          return;
        }

        let insertIdx = anchorBlockIdx + 1;
        if (mode === 'replace') {
          const count = Math.max(1, anchorBlockIdx - startBlockIdx + 1);
          nodesReplaceChildren(tx, [], {
            at: [],
            count,
            index: startBlockIdx,
            root,
          });
          nodesInsert(tx, nodes, { at: [startBlockIdx], root });
          insertIdx = startBlockIdx;
        } else if (isAnchorEmptyParagraph) {
          nodesReplaceChildren(tx, [], {
            at: [],
            count: 1,
            index: anchorBlockIdx,
            root,
          });
          nodesInsert(tx, nodes, { at: [anchorBlockIdx], root });
          insertIdx = anchorBlockIdx;
        } else {
          nodesInsert(tx, nodes, { at: [anchorBlockIdx + 1], root });
          insertIdx = anchorBlockIdx + 1;
        }
        const updatedChildren = tx.children(root);
        const lastInsertedIdx = Math.min(
          updatedChildren.length - 1,
          insertIdx + nodes.length - 1
        );
        const startPt = findEdgeTextLeaf(updatedChildren, insertIdx, 'start');
        const endPt = findEdgeTextLeaf(updatedChildren, lastInsertedIdx, 'end');
        if (startPt && endPt) {
          tx.setSelection({
            anchor: startPt,
            focus: endPt,
            kind: 'text',
            ...(root ? { root } : {}),
          });
        } else if (endPt) {
          tx.setSelection({
            anchor: endPt,
            focus: endPt,
            kind: 'text',
            ...(root ? { root } : {}),
          });
        }
        recordAcceptVerdict(tx);
      },
      { merge: false, origin: 'ai:accept' }
    );
    if (!committed) return { status: 'refused' };
    draftSession = null;
    setExtraState({
      changeId: null,
      draftNodes: [],
      error: null,
      mode: null,
      open: false,
      pending: null,
      status: 'idle',
      streaming: false,
    });
    return { status: 'applied' };
  };

  const decideActiveSuggestion = (
    action: 'accept' | 'reject'
  ): AIDraftActionResult | null => {
    const currentChangeId =
      draftSession?.changeId ??
      (typeof getExtraState('changeId') === 'string'
        ? (getExtraState('changeId') as string)
        : null);
    const currentMode = draftSession?.mode ?? getExtraState('mode');
    if (
      !currentChangeId ||
      (currentMode !== 'suggestion' && !draftSession?.hasTableCellEdits)
    ) {
      return null;
    }
    if (ed.state.readOnly) {
      return { refusal: { reason: 'read-only' }, status: 'refused' };
    }
    const authoredEntry = ed.kit.pluginsByKey.get('authored');
    if (!authoredEntry) return { status: 'empty' };
    const group =
      authoredGroups(ed).find((g) => g.id === currentChangeId) ??
      ({ id: currentChangeId } as unknown as AuthoredChangeGroup);
    authoredDecide(ed, {
      action,
      groups: [group],
    });
    draftSession = null;
    setExtraState({
      changeId: null,
      draftNodes: [],
      error: null,
      mode: null,
      open: false,
      pending: null,
      status: 'idle',
      streaming: false,
    });
    return { changeId: currentChangeId, status: 'applied' };
  };

  const acceptDraft = (opts?: {
    readonly mode?: 'insert' | 'insert-below' | 'replace' | (string & {});
  }): AIDraftActionResult =>
    decideActiveSuggestion('accept') ?? applyDraft(opts);

  const isStaleDraft = (sessionId?: number) =>
    sessionId !== undefined && sessionId !== draftSession?.sessionId;

  const discardDraft = (sessionId?: number): AIDraftActionResult => {
    if (isStaleDraft(sessionId)) return { status: 'stale' };
    const decided = decideActiveSuggestion('reject');
    if (decided) return decided;
    draftSession = null;
    setExtraState({
      changeId: null,
      draftNodes: [],
      error: null,
      mode: null,
      pending: null,
      status: 'idle',
      streaming: false,
    });
    return { status: 'applied' };
  };

  const pushTableCell = (
    record: AIDraftTableCellRecord,
    sessionId?: number
  ): AIDraftActionResult => {
    const session = draftSession;
    if (!session) return { status: 'aborted' };
    if (sessionId !== undefined && session.sessionId !== sessionId) {
      return { status: 'stale' };
    }
    const entry = session.tableCells.get(record.ref);
    if (!entry) {
      return {
        refusal: { reason: 'unknown-table-cell-ref', ref: record.ref },
        status: 'refused',
      };
    }
    if (ed.state.readOnly) {
      return {
        refusal: { reason: 'read-only' },
        status: 'refused',
      };
    }
    const authoredEntry = ed.kit.pluginsByKey.get('authored');
    if (!authoredEntry) {
      return {
        refusal: { reason: 'authored-not-installed' },
        status: 'refused',
      };
    }
    const root = session.selection
      ? selectionRoot(session.selection)
      : undefined;
    let cellNode: ElementNode | null = null;
    let cellPath: Path | null = null;
    const atPath = nodeGet(ed, entry.path, root);
    if (isTableCellNode(atPath) && (!entry.id || atPath.id === entry.id)) {
      cellNode = atPath;
      cellPath = entry.path;
    } else if (entry.key !== null) {
      const byKey = nodesGet(ed, entry.key, root);
      if (
        byKey &&
        isTableCellNode(byKey[0]) &&
        (!entry.id || byKey[0].id === entry.id)
      ) {
        cellNode = byKey[0];
        cellPath = byKey[1];
      }
    }
    if (!cellNode && entry.id) {
      const findById = (
        nodes: readonly Descendant[],
        prefix: Path
      ): readonly [ElementNode, Path] | null => {
        for (let i = 0; i < nodes.length; i += 1) {
          const n = nodes[i];
          if (!isElementNode(n)) continue;
          const p = [...prefix, i];
          if (isTableCellNode(n) && n.id === entry.id) return [n, p];
          const nested = findById(n.children, p);
          if (nested) return nested;
        }
        return null;
      };
      const found = findById(childrenGet(ed, root), []);
      if (found) {
        cellNode = found[0];
        cellPath = found[1];
      }
    }
    if (!cellNode || !cellPath) {
      return { status: 'stale' };
    }
    const lockPort = ed.getPort(LockPolicyPort);
    if (lockPort?.isPathLocked(cellPath, root, { includeDescendants: true })) {
      return {
        refusal: { reason: 'block-locked', ref: record.ref },
        status: 'refused',
      };
    }
    const parsedRaw = parseAIMarkdown(record.markdown);
    if (!parsedRaw || parsedRaw.length === 0) {
      return { status: 'empty' };
    }
    const parsedBlocks: ElementNode[] = [];
    let inlineRun: Descendant[] = [];
    const flushInline = () => {
      if (inlineRun.length === 0) return;
      parsedBlocks.push({ children: inlineRun, type: 'paragraph' });
      inlineRun = [];
    };
    for (const n of parsedRaw) {
      if (isElementNode(n)) {
        flushInline();
        parsedBlocks.push(n);
      } else {
        inlineRun.push(n);
      }
    }
    flushInline();
    if (parsedBlocks.length === 0) {
      return { status: 'empty' };
    }

    const existingChangeId =
      session.changeId ??
      (typeof getExtraState('changeId') === 'string'
        ? (getExtraState('changeId') as string)
        : null);
    let proposedChangeId: string | undefined;
    const authoredPort = ed.getPort(AuthoredPolicyPort) as
      | {
          readonly withAuthor?: <T>(authorId: string, fn: () => T) => T;
        }
      | undefined;
    const runCommit = () =>
      ed.tx(
        (tx) => {
          proposedChangeId = authoredPropose(
            ed,
            existingChangeId
              ? { changeId: existingChangeId, id: existingChangeId }
              : undefined
          );
          const curCell = nodesGet(tx, cellPath, root)?.[0];
          const existingCount =
            curCell && isElementNode(curCell) ? curCell.children.length : 0;
          // Insert proposed blocks before removing existing ones so AuthoredPlugin
          // never sees an emptied tableCell and marks the cell itself deleted.
          nodesInsert(tx, parsedBlocks, {
            at: [...cellPath, existingCount],
            root,
          });
          if (existingCount > 0) {
            nodesReplaceChildren(tx, [], {
              at: cellPath,
              count: existingCount,
              index: 0,
              root,
            });
          }
        },
        { merge: false, origin: 'ai:table-cell', userId: session.authorId }
      );
    const committed =
      typeof authoredPort?.withAuthor === 'function'
        ? authoredPort.withAuthor(session.authorId, runCommit)
        : runCommit();
    if (!committed) {
      return {
        refusal: { reason: 'write-refused', ref: record.ref },
        status: 'refused',
      };
    }
    let nextChangeId = proposedChangeId ?? existingChangeId;
    if (!nextChangeId) {
      aiSuggestSeq += 1;
      nextChangeId = `ai_table_${aiSuggestSeq}`;
    }
    session.changeId = nextChangeId;
    session.hasTableCellEdits = true;
    session.mode = 'suggestion';
    setExtraState({
      changeId: nextChangeId,
      error: null,
      mode: 'suggestion',
      status: 'reviewing',
      streaming: false,
    });
    return { changeId: nextChangeId, status: 'applied' };
  };

  return {
    accept: acceptDraft,
    apply: applyDraft,
    discard: discardDraft,
    pushTableCell,
    reject: discardDraft,
    exportContextMarkdown: () => {
      const result = serializeMarkdown(valueGet(ed), {
        lossPolicy: 'allow',
        projection: 'proposed',
      });
      return result.ok ? result.data : '';
    },
    findCommentRange: (input: {
      readonly blockRef?: string;
      readonly content?: string;
    }): import('../../core').Range | null => {
      const blockRef = input.blockRef?.trim() ?? '';
      const content = input.content ?? '';
      const normalizeRoot = (
        raw: string | null | undefined
      ): string | undefined =>
        typeof raw === 'string' && raw.length > 0 && raw !== 'main'
          ? raw
          : undefined;
      const sel = selectionGet(ed);
      const primaryRoot =
        normalizeRoot(ed?.state.root) ??
        normalizeRoot(sel ? selectionRoot(sel) : undefined);

      const candidateRoots: Array<string | undefined> = [primaryRoot];
      const seenRoots = new Set<string>([primaryRoot ?? 'main']);
      if (primaryRoot !== undefined) {
        candidateRoots.push(undefined);
        seenRoots.add('main');
      }
      const namedRoots = rootsGet(ed);
      for (const entry of namedRoots) {
        const rootName = normalizeRoot(entry?.root);
        if (!rootName || seenRoots.has(rootName)) continue;
        seenRoots.add(rootName);
        candidateRoots.push(rootName);
      }

      const collectLeaves = (
        node: Descendant,
        path: Path,
        out: Array<{ readonly path: Path; readonly text: string }>
      ) => {
        if (isTextNode(node)) {
          out.push({ path, text: node.text });
          return;
        }
        if (isElementNode(node)) {
          for (let i = 0; i < node.children.length; i += 1) {
            collectLeaves(node.children[i], [...path, i], out);
          }
        }
      };

      const matchEntriesInRoot = (
        entries: ReadonlyArray<readonly [ElementNode, Path]>,
        targetRoot: string | undefined,
        requireContentMatch: boolean
      ): import('../../core').Range | null => {
        const rootTag = targetRoot !== undefined ? { root: targetRoot } : {};
        for (const [blk, blkPath] of entries) {
          const leaves: Array<{
            readonly path: Path;
            readonly text: string;
          }> = [];
          collectLeaves(blk, blkPath, leaves);
          if (leaves.length === 0) continue;
          const fullText = leaves.map((l) => l.text).join('');
          if (!fullText) continue;
          let startChar = 0;
          let endChar = fullText.length;
          if (content) {
            const exactIdx = fullText.indexOf(content);
            if (exactIdx !== -1) {
              startChar = exactIdx;
              endChar = exactIdx + content.length;
            } else {
              const lowerIdx = fullText
                .toLowerCase()
                .indexOf(content.toLowerCase());
              if (lowerIdx !== -1) {
                startChar = lowerIdx;
                endChar = lowerIdx + content.length;
              } else if (requireContentMatch || entries.length > 1) {
                continue;
              }
            }
          }
          const lastLeaf = leaves.at(-1);
          if (!lastLeaf) continue;
          let cursor = 0;
          let anchor = { offset: 0, path: leaves[0].path, ...rootTag };
          let focus = {
            offset: lastLeaf.text.length,
            path: lastLeaf.path,
            ...rootTag,
          };
          let foundAnchor = false;
          for (const leaf of leaves) {
            const nextCursor = cursor + leaf.text.length;
            if (!foundAnchor && startChar <= nextCursor) {
              anchor = {
                offset: startChar - cursor,
                path: leaf.path,
                ...rootTag,
              };
              foundAnchor = true;
            }
            if (endChar <= nextCursor) {
              focus = {
                offset: endChar - cursor,
                path: leaf.path,
                ...rootTag,
              };
              break;
            }
            cursor = nextCursor;
          }
          return { anchor, focus };
        }
        return null;
      };

      const collectMatchingBlocks = (
        nodes: readonly Descendant[],
        ref: string,
        prefix: Path = [],
        out: Array<readonly [ElementNode, Path]> = []
      ): Array<readonly [ElementNode, Path]> => {
        for (let i = 0; i < nodes.length; i += 1) {
          const node = nodes[i];
          if (!isElementNode(node)) continue;
          const path: Path = [...prefix, i];
          const id = typeof node.id === 'string' ? node.id : null;
          const key = nodeKey(ed, node);
          const matchesTopIndex =
            path.length === 1 &&
            (`b${i}` === ref || `b${i + 1}` === ref || String(i) === ref);
          if (
            id === ref ||
            (key !== null && key !== undefined && String(key) === ref) ||
            matchesTopIndex
          ) {
            out.push([node, path]);
          }
          if (node.children.length > 0) {
            collectMatchingBlocks(node.children, ref, path, out);
          }
        }
        return out;
      };

      const readRootNodes = (
        targetRoot: string | undefined
      ): readonly Descendant[] =>
        targetRoot === undefined
          ? valueGet(ed).children
          : childrenGet(ed, targetRoot);

      if (blockRef) {
        for (const targetRoot of candidateRoots) {
          const matched = collectMatchingBlocks(
            readRootNodes(targetRoot),
            blockRef
          );
          if (matched.length === 0) continue;
          const found = matchEntriesInRoot(matched, targetRoot, false);
          if (found) return found;
        }
      }

      for (let idx = 0; idx < candidateRoots.length; idx += 1) {
        const targetRoot = candidateRoots[idx];
        const topBlocks = readRootNodes(targetRoot).flatMap((node, i) =>
          isElementNode(node) ? ([[node, [i]]] as const) : []
        );
        if (topBlocks.length === 0) continue;
        const found = matchEntriesInRoot(
          topBlocks,
          targetRoot,
          idx > 0 && content.length > 0
        );
        if (found) return found;
        if (!content) break;
      }
      return null;
    },
    finish: (sessionId?: number): AIDraftActionResult => {
      if (isStaleDraft(sessionId)) return { status: 'stale' };
      if (!draftSession) return { status: 'empty' };
      draftSession.finished = true;
      const { stream } = draftSession;
      delete draftSession.stream;
      const hasDraft = draftSession.text.length > 0;
      const hasReview = hasDraft || draftSession.hasTableCellEdits;
      let finalNodes: readonly Descendant[] = [];
      if (hasDraft) {
        const finished = stream?.finish();
        finalNodes =
          finished && finished.ok
            ? finished.slice.content
            : parseAIMarkdown(draftSession.text);
      }
      setExtraState({
        draftNodes: finalNodes,
        ...(draftSession.hasTableCellEdits ? { mode: 'suggestion' } : {}),
        status: hasReview ? 'reviewing' : 'idle',
        streaming: false,
      });
      return { status: 'applied' };
    },
    getPendingProposal: () => state.get('pending'),
    isStreaming: () => state.get('streaming'),
    set: (text: string, sessionId?: number): AIDraftActionResult => {
      if (isStaleDraft(sessionId)) return { status: 'stale' };
      if (!draftSession) {
        aiSuggestSeq += 1;
        draftSession = {
          authorId: ed.userId ?? 'ai',
          changeId: null,
          finished: false,
          hasTableCellEdits: false,
          lockedBlocks: [],
          mode: 'detached',
          selection: selectionGet(ed),
          sessionId: aiSuggestSeq,
          stream: createEditorMarkdownStream(ed),
          tableCells: new Map(),
          text,
        };
      } else {
        draftSession.text = text;
      }
      let nodes: readonly Descendant[] = [];
      if (text.length > 0) {
        if (!draftSession.finished) {
          draftSession.stream ??= createEditorMarkdownStream(ed);
          const snap = draftSession.stream.set(text);
          nodes = snap.ok ? snap.nodes : parseAIMarkdown(text);
        } else {
          nodes = parseAIMarkdown(text);
        }
      }
      setExtraState({
        draftNodes: nodes,
      });
      return { status: 'applied' };
    },
    setError: (error: string | null): void => {
      setExtraState({
        error: error ?? null,
        ...(error ? { status: 'idle', streaming: false } : {}),
      });
    },
    start: (opts?: {
      readonly authorId?: string;
      readonly lens?: unknown;
      readonly lockedBlocks?: readonly AILockedBlockRef[];
      readonly mode?: 'detached' | 'inline' | 'suggestion' | (string & {});
      readonly preserveShowChanges?: boolean;
      readonly tableCells?: readonly AILockedBlockRef[];
      readonly [key: string]: unknown;
    }): AIDraftStartResult => {
      aiSuggestSeq += 1;
      const sessionId = aiSuggestSeq;
      const sel = selectionGet(ed);
      const root = sel ? selectionRoot(sel) : undefined;
      let anchorKey = getExtraState('anchorKey') ?? null;
      if (sel?.kind === 'text') {
        const endIdx = Math.max(
          sel.anchor.path[0] ?? 0,
          sel.focus.path[0] ?? 0
        );
        const blk = blockAt(ed, endIdx, sel.root);
        if (blk) {
          const k = nodeKey(ed, blk, sel.root);
          if (k !== null) anchorKey = String(k);
        }
      }
      const tableCells = new Map<string, DraftTableCellEntry>();
      if (Array.isArray(opts?.tableCells)) {
        for (const cellRef of opts.tableCells) {
          if (
            !cellRef ||
            typeof cellRef.ref !== 'string' ||
            !Array.isArray(cellRef.path)
          ) {
            continue;
          }
          const cellNode = nodeGet(ed, cellRef.path, root);
          const cellKey = cellNode ? nodeKey(ed, cellNode, root) : null;
          const cellId =
            isElementNode(cellNode) &&
            typeof cellNode.id === 'string' &&
            cellNode.id.length > 0
              ? cellNode.id
              : null;
          tableCells.set(cellRef.ref, {
            id: cellId,
            key: cellKey,
            path: [...cellRef.path],
          });
        }
        if (opts.tableCells.length > 0) {
          const lastRef = opts.tableCells.at(-1);
          const lastEntry = lastRef ? tableCells.get(lastRef.ref) : undefined;
          if (lastEntry?.key !== null && lastEntry?.key !== undefined) {
            anchorKey = String(lastEntry.key);
          }
        }
      }
      const lockedBlocks: DraftLockedBlockEntry[] = [];
      if (Array.isArray(opts?.lockedBlocks)) {
        for (const lockedRef of opts.lockedBlocks) {
          if (
            !lockedRef ||
            typeof lockedRef.ref !== 'string' ||
            !Array.isArray(lockedRef.path)
          ) {
            continue;
          }
          const lockedNode = nodeGet(ed, lockedRef.path, root);
          const lockedKey = lockedNode ? nodeKey(ed, lockedNode, root) : null;
          const lockedId =
            isElementNode(lockedNode) &&
            typeof lockedNode.id === 'string' &&
            lockedNode.id.length > 0
              ? lockedNode.id
              : null;
          lockedBlocks.push({
            id: lockedId,
            key: lockedKey,
            path: [...lockedRef.path],
            ref: lockedRef.ref,
          });
        }
      }
      const prevTurns = Number(getExtraState('turnCount') ?? 0);
      draftSession = {
        authorId: opts?.authorId ?? ed.userId ?? 'ai',
        changeId: null,
        finished: false,
        hasTableCellEdits: false,
        lockedBlocks,
        mode: opts?.mode ?? 'detached',
        selection: sel,
        sessionId,
        stream: createEditorMarkdownStream(ed),
        tableCells,
        text: '',
      };
      setExtraState({
        anchorKey,
        authorId: draftSession.authorId,
        changeId: null,
        draftNodes: [],
        error: null,
        mode: opts?.mode ?? 'detached',
        open: true,
        ...(opts?.preserveShowChanges ? {} : { showChanges: false }),
        status: 'streaming',
        streaming: true,
        turnCount: opts?.preserveShowChanges ? prevTurns + 1 : 1,
      });
      return { sessionId, status: 'started' };
    },
    suggest: (opts?: {
      readonly authorId?: string;
      readonly mode?: 'insert' | 'insert-below' | 'replace' | (string & {});
      readonly [key: string]: unknown;
    }): AIDraftActionResult => {
      const session = draftSession;
      if (!session) return { status: 'empty' as const };
      const authorId = opts?.authorId ?? session.authorId ?? ed.userId ?? 'ai';
      const sel = session.selection ?? selectionGet(ed);
      const root = sel?.kind === 'text' ? sel.root : undefined;
      const rawDraftNodes =
        session.text.trim().length > 0 ? parseAIMarkdown(session.text) : [];
      if (rawDraftNodes.length === 0) return { status: 'empty' as const };

      // Flatten list container wrappers when aligning against flat-list blocks
      const flattenDraftBlocks = (
        nodes: readonly Descendant[]
      ): ElementNode[] => {
        const out: ElementNode[] = [];
        for (const n of nodes) {
          if (!isElementNode(n)) continue;
          if (
            (n.type === 'ul' ||
              n.type === 'ol' ||
              n.type === 'bulleted_list' ||
              n.type === 'bulleted-list' ||
              n.type === 'numbered_list' ||
              n.type === 'numbered-list') &&
            n.children.every(isElementNode)
          ) {
            for (const li of n.children) {
              if (isElementNode(li)) {
                if (
                  li.children.length === 1 &&
                  isElementNode(li.children[0]) &&
                  li.children[0].type === 'paragraph'
                ) {
                  out.push(li.children[0]);
                } else {
                  out.push(li);
                }
              }
            }
          } else {
            out.push(n);
          }
        }
        return out;
      };

      aiSuggestSeq += 1;
      const changeId = `ai_draft_${aiSuggestSeq}`;
      const createdAt = Date.now();
      const insertEntry = {
        authorId,
        createdAt,
        groupId: changeId,
        id: changeId,
        kind: 'insert' as const,
      };
      const deleteEntry = {
        authorId,
        createdAt,
        groupId: changeId,
        id: changeId,
        kind: 'delete' as const,
      };

      const appendAuthored = (
        existing: unknown,
        entry: typeof insertEntry | typeof deleteEntry
      ) => {
        const list = Array.isArray(existing)
          ? [...existing]
          : existing && typeof existing === 'object'
            ? [existing]
            : [];
        list.push(entry);
        return list;
      };

      const markNodeAuthored = (
        node: Descendant,
        entry: typeof insertEntry | typeof deleteEntry
      ): Descendant => {
        if (isTextNode(node)) {
          return {
            ...node,
            authored: appendAuthored(node.authored, entry),
          };
        }
        if (isElementNode(node)) {
          return {
            ...node,
            children: node.children.map((ch) => markNodeAuthored(ch, entry)),
          };
        }
        return node;
      };

      const computeBlockDiffRange = (
        oldBlock: ElementNode,
        newBlock: ElementNode
      ): {
        readonly delEnd: number;
        readonly insText: string;
        readonly preLen: number;
      } | null => {
        const oldText = getPlainText([oldBlock]);
        const newText = getPlainText([newBlock]);
        if (oldText === newText) return null;

        // Common prefix / suffix on code points to avoid splitting surrogate pairs
        const oldChars = Array.from(oldText);
        const newChars = Array.from(newText);
        let pre = 0;
        while (
          pre < oldChars.length &&
          pre < newChars.length &&
          oldChars[pre] === newChars[pre]
        ) {
          pre += 1;
        }
        let suf = 0;
        while (
          suf < oldChars.length - pre &&
          suf < newChars.length - pre &&
          oldChars[oldChars.length - 1 - suf] ===
            newChars[newChars.length - 1 - suf]
        ) {
          suf += 1;
        }
        const preLen = oldChars.slice(0, pre).join('').length;
        const delEnd =
          oldText.length -
          oldChars.slice(oldChars.length - suf).join('').length;
        const insText = newChars.slice(pre, newChars.length - suf).join('');
        return { delEnd, insText, preLen };
      };

      // Apply inline diff in-place using only suggest-safe steps (splitLeaf + setLeafMarks + insertNodes).
      const applyInlineDiffInPlace = (
        tx: import('../../core').Transaction,
        blockPath: Path,
        oldBlock: ElementNode,
        startOffset: number,
        endOffset: number,
        insText: string
      ): void => {
        const leaves: Array<{
          readonly end: number;
          readonly leaf: TextNode;
          readonly path: Path;
          readonly start: number;
        }> = [];
        let cursor = 0;
        const collect = (nodes: readonly Descendant[], prefix: Path) => {
          for (let i = 0; i < nodes.length; i += 1) {
            const ch = nodes[i];
            const p = [...prefix, i];
            if (isTextNode(ch)) {
              const start = cursor;
              const end = cursor + ch.text.length;
              cursor = end;
              leaves.push({ end, leaf: ch, path: p, start });
            } else if (isElementNode(ch)) {
              collect(ch.children, p);
            }
          }
        };
        collect(oldBlock.children, blockPath);
        const totalLen = cursor;
        let inserted = false;

        if (
          insText.length > 0 &&
          (endOffset >= totalLen || leaves.length === 0)
        ) {
          nodesInsert(tx, [{ authored: [insertEntry], text: insText }], {
            at: [...blockPath, oldBlock.children.length],
            root,
          });
          inserted = true;
        }

        for (let i = leaves.length - 1; i >= 0; i -= 1) {
          const { end, leaf, path, start } = leaves[i];
          const parentPath = path.slice(0, -1);
          const leafIdx = path.at(-1) ?? 0;

          if (!inserted && insText.length > 0 && endOffset === end) {
            nodesInsert(tx, [{ authored: [insertEntry], text: insText }], {
              at: [...parentPath, leafIdx + 1],
              root,
            });
            inserted = true;
          }

          if (start < endOffset && end > startOffset) {
            const ds = Math.max(0, startOffset - start);
            const de = Math.min(leaf.text.length, endOffset - start);
            if (de < leaf.text.length) {
              tx.splitLeaf(path, de, root);
              if (!inserted && insText.length > 0 && start + de === endOffset) {
                nodesInsert(tx, [{ authored: [insertEntry], text: insText }], {
                  at: [...parentPath, leafIdx + 1],
                  root,
                });
                inserted = true;
              }
            }
            let targetPath = path;
            if (ds > 0) {
              tx.splitLeaf(path, ds, root);
              targetPath = [...parentPath, leafIdx + 1];
            }
            tx.setLeafMarks(
              targetPath,
              { authored: appendAuthored(leaf.authored, deleteEntry) },
              root
            );
          } else if (
            !inserted &&
            insText.length > 0 &&
            endOffset > start &&
            endOffset < end
          ) {
            tx.splitLeaf(path, endOffset - start, root);
            nodesInsert(tx, [{ authored: [insertEntry], text: insText }], {
              at: [...parentPath, leafIdx + 1],
              root,
            });
            inserted = true;
          }

          if (!inserted && insText.length > 0 && endOffset === start) {
            nodesInsert(tx, [{ authored: [insertEntry], text: insText }], {
              at: [...parentPath, leafIdx],
              root,
            });
            inserted = true;
          }
        }
      };

      const mode = opts?.mode ?? 'insert-below';
      const children = childrenGet(ed, root);
      let startBlockIdx = Math.max(0, children.length - 1);
      let endBlockIdx = startBlockIdx;
      let selStart: { readonly offset: number; readonly path: Path } | null =
        null;
      let selEnd: { readonly offset: number; readonly path: Path } | null =
        null;
      if (sel?.kind === 'text') {
        const cmp = pathCompare(sel.anchor.path, sel.focus.path);
        const anchorFirst =
          cmp < 0 || (cmp === 0 && sel.anchor.offset <= sel.focus.offset);
        selStart = anchorFirst ? sel.anchor : sel.focus;
        selEnd = anchorFirst ? sel.focus : sel.anchor;
        startBlockIdx = Math.min(
          children.length - 1,
          Math.max(0, selStart.path[0] ?? 0)
        );
        endBlockIdx = Math.min(
          children.length - 1,
          Math.max(0, selEnd.path[0] ?? 0)
        );
      }

      const draftBlocks = flattenDraftBlocks(rawDraftNodes);
      const committed = ed.tx(
        (tx) => {
          if (mode === 'replace') {
            const blockCount = endBlockIdx - startBlockIdx + 1;
            // Single-block partial inline selection replace
            if (
              blockCount === 1 &&
              selStart &&
              selEnd &&
              draftBlocks.length === 1 &&
              isElementNode(children[startBlockIdx])
            ) {
              const blk = children[startBlockIdx];
              const fullText = getPlainText([blk]);
              let flatStart = 0;
              let flatEnd = fullText.length;
              let acc = 0;
              const walkOffsets = (
                nodes: readonly Descendant[],
                prefix: Path
              ) => {
                for (let i = 0; i < nodes.length; i += 1) {
                  const n = nodes[i];
                  const p = [...prefix, i];
                  if (isTextNode(n)) {
                    if (pathCompare(p, selStart.path) === 0) {
                      flatStart =
                        acc + Math.min(selStart.offset, n.text.length);
                    }
                    if (pathCompare(p, selEnd.path) === 0) {
                      flatEnd = acc + Math.min(selEnd.offset, n.text.length);
                    }
                    acc += n.text.length;
                  } else if (isElementNode(n)) {
                    walkOffsets(n.children, p);
                  }
                }
              };
              walkOffsets(blk.children, [startBlockIdx]);
              const isPartial =
                flatStart < flatEnd &&
                (flatStart > 0 || flatEnd < fullText.length);
              if (isPartial) {
                const replacementPlain = getPlainText(draftBlocks);
                applyInlineDiffInPlace(
                  tx,
                  [startBlockIdx],
                  blk,
                  flatStart,
                  flatEnd,
                  replacementPlain
                );
                return;
              }
            }

            // Multi-block or full-block replace: diff block-by-block in place preserving unchanged blocks
            const minLen = Math.min(blockCount, draftBlocks.length);
            for (let i = 0; i < minLen; i += 1) {
              const idx = startBlockIdx + i;
              const oldBlk = children[idx];
              const newBlk = draftBlocks[i];
              if (!oldBlk || !isElementNode(oldBlk)) continue;
              const diffRange = computeBlockDiffRange(oldBlk, newBlk);
              if (diffRange) {
                applyInlineDiffInPlace(
                  tx,
                  [idx],
                  oldBlk,
                  diffRange.preLen,
                  diffRange.delEnd,
                  diffRange.insText
                );
              }
            }
            if (draftBlocks.length > blockCount) {
              const extra = draftBlocks
                .slice(blockCount)
                .map((b) => markNodeAuthored(b, insertEntry));
              nodesInsert(tx, extra, { at: [endBlockIdx + 1], root });
            } else if (blockCount > draftBlocks.length) {
              for (let i = draftBlocks.length; i < blockCount; i += 1) {
                const idx = startBlockIdx + i;
                const oldBlk = children[idx];
                if (!oldBlk || !isElementNode(oldBlk)) continue;
                applyInlineDiffInPlace(
                  tx,
                  [idx],
                  oldBlk,
                  0,
                  getPlainText([oldBlk]).length,
                  ''
                );
              }
            }
          } else {
            const marked = rawDraftNodes.map((n) =>
              markNodeAuthored(n, insertEntry)
            );
            nodesInsert(tx, marked, { at: [endBlockIdx + 1], root });
          }
        },
        { merge: false, origin: 'ai:suggest', userId: authorId }
      );
      if (!committed) return { status: 'refused' as const };
      draftSession = null;
      setExtraState({
        changeId,
        draftNodes: [],
        error: null,
        mode: null,
        open: false,
        pending: null,
        status: 'idle',
        streaming: false,
      });
      return { changeId, status: 'applied' as const };
    },
    acceptProposal: (options?: AcceptAIProposalOptions): boolean => {
      const proposal = state.get('pending');
      if (!proposal) return false;
      const nodes = parseEditorMarkdown(ed, proposal.markdown);
      const authored = ed.getPort(AuthoredPolicyPort);
      const effectiveMode: 'direct' | 'suggest' =
        options?.mode ??
        proposal.mode ??
        (authored?.getMode() === 'suggesting' ? 'suggest' : 'direct');

      if (effectiveMode === 'suggest') {
        const children = childrenGet(ed);
        const target =
          proposal.insertAt > 0
            ? (findEdgeTextLeaf(children, proposal.insertAt - 1, 'end') ??
              findEdgeTextLeaf(children, 0, 'start'))
            : findEdgeTextLeaf(children, 0, 'start');
        const insertText = getPlainText(nodes) || proposal.markdown.trim();
        if (!target || insertText.length === 0) return false;

        let committed: unknown = null;
        if (authored?.getMode() === 'suggesting') {
          committed = ed.tx(
            (tx) => {
              textInsertAt(
                tx,
                { offset: target.offset, path: target.path },
                insertText
              );
            },
            {
              merge: false,
              origin: 'ai:suggest',
              ...(options?.authorId ? { userId: options.authorId } : {}),
            }
          );
        } else {
          const authorId = options?.authorId ?? ed.userId ?? 'ai';
          const sugId = `sug_${authorId}_${proposal.id}`;
          committed = ed.tx(
            (tx) => {
              tx.setRecord('suggestions', sugId, {
                authorId,
                createdAt: Date.now(),
                id: sugId,
                kind: 'insert',
                offset: target.offset,
                path: target.path.slice(),
                text: insertText,
              });
            },
            { merge: false, origin: 'ai:suggest' }
          );
        }
        if (!committed) return false;
        state.set('pending', null);
        state.set('streaming', false);
        return true;
      }

      const committed = ed.tx(
        (tx) => {
          nodesInsert(tx, nodes, { at: [proposal.insertAt] });
        },
        { merge: false, origin: 'ai:accept' }
      );
      if (!committed) return false;
      state.set('pending', null);
      state.set('streaming', false);
      return true;
    },
    proposeMarkdown: (proposal: AIProposal): void => {
      state.set('pending', proposal);
      state.set('streaming', false);
    },
    rejectProposal: (): void => {
      state.set('pending', null);
      state.set('streaming', false);
    },
    setStreaming: (flag: boolean): void => {
      state.set('streaming', flag);
    },
  };
}

type HeadlessAIRuntime = ReturnType<typeof createHeadlessAIRuntime>;

const getHeadlessAIRuntime = (
  editor: Editor,
  state?: StateStore<HeadlessAIState>
): HeadlessAIRuntime => {
  const fromPort = editor.getPort(HEADLESS_AI_PORT);
  if (fromPort) return fromPort;
  const session = getRawSession(editor) as {
    readonly registerPort?: <T>(token: unknown, impl: T) => void;
  };
  let rt = HEADLESS_AI_RUNTIMES.get(session);
  if (!rt) {
    const store =
      state ??
      createStateStore<HeadlessAIState>({ pending: null, streaming: false });
    rt = createHeadlessAIRuntime(editor, store);
    HEADLESS_AI_RUNTIMES.set(session, rt);
    if (!editor.getPort(HEADLESS_AI_PORT)) {
      session.registerPort?.(HEADLESS_AI_PORT, rt);
    }
  }
  return rt;
};

/** Accepts the active AI suggestion or applies the pending detached draft on `editor`. */
export const aiAccept = (
  editor: Editor,
  opts?: {
    readonly mode?: 'insert' | 'insert-below' | 'replace' | (string & {});
  }
): AIDraftActionResult => getHeadlessAIRuntime(editor).accept(opts);

/** Applies the pending detached AI draft into `editor`. */
export const aiApply = (
  editor: Editor,
  opts?: {
    readonly mode?: 'insert' | 'insert-below' | 'replace' | (string & {});
  }
): AIDraftActionResult => getHeadlessAIRuntime(editor).apply(opts);

/** Discards the active AI draft or rejects its pending suggestion on `editor`. */
export const aiDiscard = (
  editor: Editor,
  sessionId?: number
): AIDraftActionResult => getHeadlessAIRuntime(editor).discard(sessionId);

/** Exports `editor`'s proposed document projection as Markdown context. */
export const aiExportContextMarkdown = (editor: Editor): string =>
  getHeadlessAIRuntime(editor).exportContextMarkdown();

/** Locates a comment range matching `blockRef` or `content` in `editor`. */
export const aiFindCommentRange = (
  editor: Editor,
  input: { readonly blockRef?: string; readonly content?: string }
): import('../../core').Range | null =>
  getHeadlessAIRuntime(editor).findCommentRange(input);

/** Finalizes the active headless AI streaming session on `editor`. */
export const aiFinish = (
  editor: Editor,
  sessionId?: number
): AIDraftActionResult => getHeadlessAIRuntime(editor).finish(sessionId);

/** Returns the pending headless AI Markdown proposal on `editor`, if any. */
export const aiGetPendingProposal = (editor: Editor): AIProposal | null =>
  getHeadlessAIRuntime(editor).getPendingProposal();

/** Returns whether headless `AIPlugin` is currently streaming on `editor`. */
export const aiIsStreaming = (editor: Editor): boolean =>
  getHeadlessAIRuntime(editor).isStreaming();

/** Applies a framed table cell replacement in the active headless AI session on `editor`. */
export const aiPushTableCell = (
  editor: Editor,
  record: AIDraftTableCellRecord,
  sessionId?: number
): AIDraftActionResult =>
  getHeadlessAIRuntime(editor).pushTableCell(record, sessionId);

/** Rejects the active headless AI draft or pending suggestion on `editor`. */
export const aiReject = (
  editor: Editor,
  sessionId?: number
): AIDraftActionResult => getHeadlessAIRuntime(editor).reject(sessionId);

/** Replaces the accumulated Markdown text in the active headless AI session on `editor`. */
export const aiSet = (
  editor: Editor,
  text: string,
  sessionId?: number
): AIDraftActionResult => getHeadlessAIRuntime(editor).set(text, sessionId);

/** Records or clears an error string on the headless AI session of `editor`. */
export const aiSetError = (editor: Editor, error: string | null): void => {
  getHeadlessAIRuntime(editor).setError(error);
};

/** Starts a new headless AI streaming draft session on `editor`. */
export const aiStart = (
  editor: Editor,
  opts?: Parameters<HeadlessAIRuntime['start']>[0]
): AIDraftStartResult => getHeadlessAIRuntime(editor).start(opts);

/** Commits the active headless AI draft as tracked authored suggestions on `editor`. */
export const aiSuggest = (
  editor: Editor,
  opts?: Parameters<HeadlessAIRuntime['suggest']>[0]
): AIDraftActionResult => getHeadlessAIRuntime(editor).suggest(opts);

/** Accepts the pending Markdown proposal on `editor`. */
export const aiAcceptProposal = (
  editor: Editor,
  options?: AcceptAIProposalOptions
): boolean => getHeadlessAIRuntime(editor).acceptProposal(options);

/** Stores a pending Markdown proposal on `editor`. */
export const aiProposeMarkdown = (
  editor: Editor,
  proposal: AIProposal
): void => {
  getHeadlessAIRuntime(editor).proposeMarkdown(proposal);
};

/** Rejects and clears the pending Markdown proposal on `editor`. */
export const aiRejectProposal = (editor: Editor): void => {
  getHeadlessAIRuntime(editor).rejectProposal();
};

/** Updates the headless AI streaming status flag on `editor`. */
export const aiSetStreaming = (editor: Editor, flag: boolean): void => {
  getHeadlessAIRuntime(editor).setStreaming(flag);
};

/**
 * Headless AI streaming & proposal plugin.
 */
export const AIPlugin = definePlugin({
  activate: ({ editor, state }) => {
    getHeadlessAIRuntime(
      editor as Editor,
      state as StateStore<HeadlessAIState>
    );
  },
  api: ({ editor, state }) => {
    const rt = getHeadlessAIRuntime(editor, state);
    return {
      accept: rt.accept,
      apply: rt.apply,
      discard: rt.discard,
      exportContextMarkdown: rt.exportContextMarkdown,
      findCommentRange: rt.findCommentRange,
      finish: rt.finish,
      getPendingProposal: rt.getPendingProposal,
      isStreaming: rt.isStreaming,
      pushTableCell: rt.pushTableCell,
      reject: rt.reject,
      set: rt.set,
      setError: rt.setError,
      start: rt.start,
      suggest: rt.suggest,
    };
  },
  commands: ({ editor, state }) => {
    const rt = getHeadlessAIRuntime(editor, state);
    return {
      acceptProposal: rt.acceptProposal,
      proposeMarkdown: rt.proposeMarkdown,
      rejectProposal: rt.rejectProposal,
      setStreaming: rt.setStreaming,
    };
  },
  key: 'ai',
  stateFields: () => ({
    pending: null as AIProposal | null,
    streaming: false as boolean,
  }),
});
