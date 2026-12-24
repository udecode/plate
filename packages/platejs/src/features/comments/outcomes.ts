import {
  AuthoredPolicyPort,
  childrenGet,
  type Descendant,
  type Editor,
  type ElementNode,
  hasPlugin,
  isElementNode,
  isTextNode,
  LockPolicyPort,
  type Path,
  pathCompare,
  pathEquals,
  type Point,
  type Range,
  rangeEquals,
  type TextNode,
  type Transaction,
  valueGet,
} from '../../core';
import { EDITOR_INTERNALS, getRawSession } from '../../core/commit-pipeline';
import type {
  AuthoredChangeBridgeLike,
  CommentAttachment,
  CommentChangeTargetStatus,
  CommentTarget,
} from './types';

export const getRootEditor = (editor: Editor): Editor => {
  let cur = editor;
  const seen = new Set<Editor>();
  while (!seen.has(cur)) {
    seen.add(cur);
    const parent = EDITOR_INTERNALS.get(cur)?.parentEditor;
    if (!parent || parent === cur) break;
    cur = parent;
  }
  return cur;
};

export const readAuthoredChangeBridge = (
  editor: Editor
): AuthoredChangeBridgeLike | null => {
  if (!hasPlugin(editor, 'authored')) return null;
  const port = editor.getPort(AuthoredPolicyPort) as
    | {
        readonly getViewMode?: () => 'accepted' | 'proposed' | 'raw';
        readonly reviewBridge?: AuthoredChangeBridgeLike;
      }
    | undefined;
  const bridge = port?.reviewBridge;
  if (!bridge) return null;
  return {
    change: bridge.change,
    groupOf: bridge.groupOf,
    outcome: bridge.outcome,
    view: () => {
      const mode = port.getViewMode?.();
      if (mode === 'accepted' || mode === 'proposed') {
        return { preview: mode };
      }
      if (mode === 'raw') {
        return { preview: undefined };
      }
      return bridge.view?.();
    },
  };
};

const normalizePersistedOutcome = (
  raw: unknown
): 'accepted' | 'contested' | 'rejected' | null => {
  if (raw === 'accepted' || raw === 'accept') return 'accepted';
  if (raw === 'rejected' || raw === 'reject') return 'rejected';
  if (raw === 'contested') return 'contested';
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>;
    return (
      normalizePersistedOutcome(rec.outcome) ??
      normalizePersistedOutcome(rec.verdict) ??
      normalizePersistedOutcome(rec.status) ??
      normalizePersistedOutcome(rec.action) ??
      normalizePersistedOutcome(rec.decision)
    );
  }
  return null;
};

const readPersistedChangeOutcome = (
  editor: Editor,
  changeId: string,
  incarnation?: string
): 'accepted' | 'contested' | 'rejected' | null => {
  const rootEd = getRootEditor(editor);
  const rawSession = getRawSession(rootEd) as
    | {
        readonly value?: {
          readonly records?: Readonly<Record<string, unknown>>;
        };
      }
    | undefined;
  const records = rawSession?.value?.records ?? valueGet(rootEd).records;
  if (!records || typeof records !== 'object') return null;

  let hasAccepted = false;
  let hasRejected = false;
  let hasContested = false;
  const recordOutcome = (
    parsed: 'accepted' | 'contested' | 'rejected' | null
  ) => {
    if (parsed === 'contested') hasContested = true;
    else if (parsed === 'accepted') hasAccepted = true;
    else if (parsed === 'rejected') hasRejected = true;
  };

  for (const collectionKey of ['authored-verdicts', 'authored-outcomes']) {
    const bucket = records[collectionKey];
    if (!bucket || typeof bucket !== 'object') continue;
    const rec = bucket as Record<string, unknown>;
    if (incarnation && Object.hasOwn(rec, incarnation)) {
      recordOutcome(normalizePersistedOutcome(rec[incarnation]));
    }
    if (Object.hasOwn(rec, changeId)) {
      recordOutcome(normalizePersistedOutcome(rec[changeId]));
    }
    for (const [k, entry] of Object.entries(rec)) {
      if (
        k === `${changeId}:accepted` ||
        k === `${changeId}:rejected` ||
        k === `${changeId}:contested` ||
        (incarnation !== undefined &&
          (k === `${incarnation}:accepted` ||
            k === `${incarnation}:rejected` ||
            k === `${incarnation}:contested`))
      ) {
        recordOutcome(normalizePersistedOutcome(entry));
        continue;
      }
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const obj = entry as Record<string, unknown>;
      const matchesId =
        obj.change === changeId ||
        obj.changeId === changeId ||
        obj.id === changeId ||
        obj.groupId === changeId ||
        (incarnation !== undefined &&
          (obj.incarnation === incarnation || obj.id === incarnation));
      if (!matchesId) continue;
      recordOutcome(normalizePersistedOutcome(obj));
    }
  }
  if (hasContested || (hasAccepted && hasRejected)) return 'contested';
  if (hasAccepted) return 'accepted';
  if (hasRejected) return 'rejected';
  return null;
};

export const resolveChangeTarget = (
  view: Editor,
  target: Extract<CommentTarget, { type: 'change' }>,
  ignorePreview = false
): Extract<CommentAttachment, { type: 'change' }> => {
  const bridge = readAuthoredChangeBridge(view);
  const baseTarget = {
    id: target.id,
    ...(target.incarnation !== undefined
      ? { incarnation: target.incarnation }
      : {}),
    ...(target.members !== undefined ? { members: target.members } : {}),
    type: 'change' as const,
  };

  if (!bridge) {
    return Object.freeze({
      ...baseTarget,
      activeChangeId: null,
      groupId: null,
      locations: Object.freeze([]),
      ranges: Object.freeze([]),
      status: 'unavailable' as const,
    });
  }

  const members =
    target.members && target.members.length > 0
      ? target.members
      : [
          {
            id: target.id,
            ...(target.incarnation !== undefined
              ? { incarnations: [target.incarnation] }
              : {}),
          },
        ];

  let activeChangeId: string | null = null;
  let hasAccepted = false;
  let hasContested = false;
  let hasPending = false;
  let hasRejected = false;
  const isPreview = !ignorePreview && bridge.view?.()?.preview !== undefined;
  const collectedRanges: Range[] = [];
  const collectedLocations: Array<
    Readonly<{ changeId: string; range: Range }>
  > = [];

  for (const member of members) {
    const incarnations =
      member.incarnations && member.incarnations.length > 0
        ? member.incarnations
        : [undefined];

    for (const incarnation of incarnations) {
      const outcome =
        bridge.outcome?.(member.id, incarnation) ??
        readPersistedChangeOutcome(view, member.id, incarnation);

      if (outcome === 'pending') {
        hasPending = true;
        activeChangeId ??= member.id;
        if (!isPreview) {
          const memberRanges = bridge.change?.(member.id, incarnation)?.ranges;
          if (memberRanges) {
            for (const candidate of memberRanges) {
              if (
                !collectedRanges.some((existing) =>
                  rangeEquals(existing, candidate)
                )
              ) {
                collectedRanges.push(candidate);
                collectedLocations.push(
                  Object.freeze({ changeId: member.id, range: candidate })
                );
              }
            }
          }
        }
      } else if (outcome === 'contested') {
        hasContested = true;
      } else if (outcome === 'accepted') {
        hasAccepted = true;
      } else if (outcome === 'rejected') {
        hasRejected = true;
      }
    }
  }

  const status: CommentChangeTargetStatus = hasPending
    ? 'pending'
    : hasContested || (hasAccepted && hasRejected)
      ? 'contested'
      : hasAccepted
        ? 'accepted'
        : hasRejected
          ? 'rejected'
          : 'deleted';
  const groupId = activeChangeId
    ? (bridge.groupOf?.(activeChangeId)?.id ?? null)
    : null;
  const ranges = Object.freeze(collectedRanges);
  const locations = Object.freeze(collectedLocations);

  return Object.freeze({
    ...baseTarget,
    activeChangeId,
    groupId,
    locations,
    ranges,
    status,
  });
};

export function orderRangeEndpoints(range: Range): readonly [Point, Point] {
  const cmp = pathCompare(range.anchor.path, range.focus.path);
  if (cmp < 0) return [range.anchor, range.focus];
  if (cmp > 0) return [range.focus, range.anchor];
  return range.anchor.offset <= range.focus.offset
    ? [range.anchor, range.focus]
    : [range.focus, range.anchor];
}

export function collectTextLeavesInDoc(
  nodes: readonly Descendant[],
  basePath: Path = [],
  out: Array<{ readonly node: TextNode; readonly path: Path }> = []
): Array<{ readonly node: TextNode; readonly path: Path }> {
  for (let i = 0; i < nodes.length; i += 1) {
    const child = nodes[i];
    const p = [...basePath, i];
    if (isTextNode(child)) {
      out.push({ node: child, path: p });
    } else if (isElementNode(child)) {
      collectTextLeavesInDoc(child.children, p, out);
    }
  }
  return out;
}

export function getRootNodes(
  editor: Editor,
  root?: string
): readonly Descendant[] {
  return childrenGet(editor, root ?? 'main');
}

export function toDocRoot(root?: string): string | undefined {
  return root === undefined || root === 'main' ? undefined : root;
}

export function isRootLocked(editor: Editor, root?: string): boolean {
  const lockPort = editor.getPort(LockPolicyPort);
  if (!lockPort) return false;
  if (lockPort.isRootLocked(root)) return true;
  if (root !== undefined && root !== 'main' && lockPort.isRootLocked('main')) {
    return true;
  }
  return false;
}

function collectLeavesInBlock(
  block: Descendant,
  blockIndex: number
): Array<{ readonly node: TextNode; readonly path: Path }> {
  if (isTextNode(block)) {
    return [{ node: block, path: [blockIndex] }];
  }
  if (isElementNode(block)) {
    return collectTextLeavesInDoc(block.children, [blockIndex]);
  }
  return [];
}

export function getBlockOffsetForPoint(
  block: Descendant,
  blockIndex: number,
  targetPath: Path,
  targetOffset: number
): number {
  const leaves = collectLeavesInBlock(block, blockIndex);
  let cursor = 0;
  for (const leaf of leaves) {
    const len = leaf.node.text.length;
    if (pathEquals(leaf.path, targetPath)) {
      return cursor + Math.max(0, Math.min(targetOffset, len));
    }
    cursor += len;
  }
  return cursor;
}

export function resolvePointFromBlockOffset(
  block: Descendant,
  blockIndex: number,
  blockOffset: number,
  root?: string,
  preferNextLeaf = false
): Point | null {
  const leaves = collectLeavesInBlock(block, blockIndex);
  if (leaves.length === 0) return null;
  const clamped = Math.max(0, blockOffset);
  let cursor = 0;
  for (let i = 0; i < leaves.length; i += 1) {
    const leaf = leaves[i];
    const len = leaf.node.text.length;
    const isLast = i === leaves.length - 1;
    if (
      isLast ||
      (preferNextLeaf ? clamped < cursor + len : clamped <= cursor + len)
    ) {
      return {
        offset: Math.max(0, Math.min(clamped - cursor, len)),
        path: leaf.path,
        ...(root ? { root } : {}),
      };
    }
    cursor += len;
  }
  return null;
}

export function clearCommentMarksForThread(
  tx: Transaction,
  editor: Editor,
  threadId: string,
  root?: string
): void {
  const docRoot = toDocRoot(root);
  const targetKey = `comment_${threadId}`;
  const leaves = collectTextLeavesInDoc(getRootNodes(editor, docRoot));
  for (const { node, path } of leaves) {
    if (!node[targetKey]) continue;
    const hasOther = Object.keys(node).some(
      (k) =>
        k.startsWith('comment_') && k !== targetKey && node[k] !== undefined
    );
    tx.setLeafMarks(
      path,
      {
        ...(hasOther ? {} : { comment: undefined }),
        [targetKey]: undefined,
      },
      docRoot
    );
  }
}

export function findBlockIndexByElementId(
  nodes: readonly Descendant[],
  elementId: string
): number {
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (isElementNode(node) && node.id === elementId) return i;
  }
  const match = /^block\.(\d+)$/.exec(elementId);
  if (match) {
    const idx = Number(match[1]);
    if (Number.isInteger(idx) && idx >= 0 && idx < nodes.length) return idx;
  }
  return -1;
}

export function findCommentElement(
  nodes: readonly Descendant[],
  id: string,
  base: Path = []
): readonly [ElementNode, Path] | null {
  for (const [index, node] of nodes.entries()) {
    if (!isElementNode(node)) continue;
    const path = [...base, index];
    if (node.id === id) return [node, path];
    const nested = findCommentElement(node.children, id, path);
    if (nested) return nested;
  }
  return null;
}

export const getElementIdForBlock = (
  nodes: readonly Descendant[],
  blockIdx: number
): string => {
  const node = nodes[blockIdx];
  return isElementNode(node) &&
    typeof node.id === 'string' &&
    node.id.length > 0
    ? node.id
    : `block.${blockIdx}`;
};
