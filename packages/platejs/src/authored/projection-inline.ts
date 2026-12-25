import {
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
  recordProjectedNodeOrigin,
  type TextNode,
} from '../core';
import { getProjectedNodeOrigin } from '../core/clone';
import { resolveExtendedInlineProjectionNodes } from './projection-extended';
import {
  applyAcceptedReverts,
  BLOCK_LIKE_TYPES,
  coalesceProjectedTextLeaves,
  collectInlineMarkKinds,
  countDescendantInlinePending,
  extractFirstProjectedContentBlock,
  getExtendedAuthoredEntries,
  hasOwnInlineAuthoredProps,
  isProjectedBlockContainer,
  isProjectedEmptyTextBlock,
  isTableCell,
  stripInlineAuthoredProps,
} from './projection-inline-helpers';
import type { AuthoredFormatProjection } from './projection-suggestions';

interface CachedInlineResolution {
  readonly anonymousPendingCount: number;
  readonly namedPendingIds: readonly string[];
  readonly omitted: boolean;
  readonly resolved: Descendant | null;
}

const RESOLVED_INLINE_NODE_CACHE: Readonly<
  Record<
    AuthoredFormatProjection | 'proposedWithoutSchema',
    WeakMap<Descendant, CachedInlineResolution>
  >
> = {
  accepted: new WeakMap(),
  proposed: new WeakMap(),
  proposedWithoutSchema: new WeakMap(),
};

const EMPTY_STRING_ARRAY: readonly string[] = Object.freeze([]);

function resolveInlineAuthoredNodesInternal(
  nodes: readonly Descendant[],
  mode: AuthoredFormatProjection,
  namedPendingIds: Set<string>,
  anonCount: { value: number },
  verdicts?: Readonly<Record<string, unknown>>,
  schemaLess = false
): Descendant[] {
  const cacheKey =
    schemaLess && mode === 'proposed' ? 'proposedWithoutSchema' : mode;
  const modeCache = verdicts ? null : RESOLVED_INLINE_NODE_CACHE[cacheKey];
  const out: Descendant[] = [];
  for (const node of nodes) {
    const cached = modeCache?.get(node);
    if (cached !== undefined) {
      for (const pendingId of cached.namedPendingIds) {
        namedPendingIds.add(pendingId);
      }
      anonCount.value += cached.anonymousPendingCount;
      if (!cached.omitted && cached.resolved !== null) {
        out.push(cached.resolved);
      }
      continue;
    }

    const ownProps = hasOwnInlineAuthoredProps(node);
    if (isTextNode(node) && !ownProps) {
      modeCache?.set(node, {
        anonymousPendingCount: 0,
        namedPendingIds: EMPTY_STRING_ARRAY,
        omitted: false,
        resolved: node,
      });
      out.push(node);
      continue;
    }

    const localNamed = new Set<string>();
    const localAnon = { value: 0 };
    const {
      hasDelete,
      hasInsert,
      hasJoin,
      hasSplit,
      revertEntries,
      settledOmit,
      settledRevertEntries,
    } =
      ownProps || (isElementNode(node) && node.type === 'suggestion')
        ? collectInlineMarkKinds(node, localNamed, localAnon, verdicts)
        : {
            hasDelete: false,
            hasInsert: false,
            hasJoin: false,
            hasSplit: false,
            revertEntries: [] as ReadonlyArray<
              Readonly<Record<string, unknown>>
            >,
            settledOmit: false,
            settledRevertEntries: [] as ReadonlyArray<
              Readonly<Record<string, unknown>>
            >,
          };

    const emitLocalPending = (): readonly string[] => {
      const list = localNamed.size > 0 ? [...localNamed] : EMPTY_STRING_ARRAY;
      for (const pendingId of list) {
        namedPendingIds.add(pendingId);
      }
      anonCount.value += localAnon.value;
      return list;
    };

    if (
      settledOmit ||
      (mode === 'accepted' && hasInsert) ||
      (mode === 'proposed' && hasDelete)
    ) {
      if (isElementNode(node)) {
        countDescendantInlinePending(
          node.children,
          localNamed,
          localAnon,
          verdicts
        );
      }
      const retained =
        !settledOmit &&
        schemaLess &&
        mode === 'proposed' &&
        isTableCell(node) &&
        getExtendedAuthoredEntries(node).some(
          (entry) => entry.kind === 'delete'
        )
          ? resolveExtendedInlineProjectionNodes(
              [node],
              mode,
              true,
              false,
              verdicts
            )[0]
          : null;
      if (retained) out.push(retained);
      const pendingList = emitLocalPending();
      modeCache?.set(node, {
        anonymousPendingCount: localAnon.value,
        namedPendingIds: pendingList,
        omitted: !retained,
        resolved: retained ?? null,
      });
      continue;
    }

    if (isTextNode(node)) {
      const cleaned = stripInlineAuthoredProps(node);
      if (settledRevertEntries.length > 0) {
        applyAcceptedReverts(cleaned, settledRevertEntries);
      }
      if (mode === 'accepted' && revertEntries.length > 0) {
        applyAcceptedReverts(cleaned, revertEntries);
      }
      const nextLeaf = cleaned as unknown as TextNode;
      recordProjectedNodeOrigin(nextLeaf, node);
      const pendingList = emitLocalPending();
      modeCache?.set(node, {
        anonymousPendingCount: localAnon.value,
        namedPendingIds: pendingList,
        omitted: false,
        resolved: nextLeaf,
      });
      out.push(nextLeaf);
      continue;
    }

    if (isElementNode(node)) {
      const hadInlineChild =
        node.children.some((c) => isTextNode(c)) ||
        BLOCK_LIKE_TYPES.has(node.type);
      const nextChildren = resolveInlineAuthoredNodesInternal(
        node.children,
        mode,
        localNamed,
        localAnon,
        verdicts,
        schemaLess
      );
      if (node.children.length > 0 && nextChildren.length === 0) {
        if (hadInlineChild) {
          nextChildren.push({ text: '' });
        } else {
          const pendingList = emitLocalPending();
          modeCache?.set(node, {
            anonymousPendingCount: localAnon.value,
            namedPendingIds: pendingList,
            omitted: true,
            resolved: null,
          });
          continue;
        }
      }

      const isSiblingMergeCandidate =
        (mode === 'accepted' && hasSplit) || (mode === 'proposed' && hasJoin);
      const shouldMergeIntoPrev =
        isSiblingMergeCandidate && out.length > 0 && isElementNode(out.at(-1));
      let projectedChildren = nextChildren;
      if (shouldMergeIntoPrev) {
        const prevEl = out.at(-1) as ElementNode;
        const isProposedJoin = mode === 'proposed' && hasJoin;
        const prevIsEmpty = isProjectedEmptyTextBlock(prevEl);
        const prevIsContainer = isProjectedBlockContainer(
          prevEl.type,
          prevEl.children
        );
        const curIsContainer = isProjectedBlockContainer(
          node.type,
          nextChildren
        );
        if (node.type === 'table' || prevEl.type === 'table') {
          if (
            isProposedJoin &&
            node.type === 'table' &&
            prevEl.type === 'paragraph' &&
            prevIsEmpty
          ) {
            out.pop();
          }
        } else if (
          isProposedJoin &&
          prevIsEmpty &&
          !prevIsContainer &&
          !curIsContainer &&
          prevEl.type !== node.type &&
          prevEl.type !== 'summary'
        ) {
          out.pop();
        } else if (!prevIsContainer && curIsContainer) {
          const pulled = extractFirstProjectedContentBlock(nextChildren);
          if (pulled) {
            const mergedEl: ElementNode = {
              ...prevEl,
              children: coalesceProjectedTextLeaves([
                ...prevEl.children,
                ...pulled.extracted,
              ]),
            };
            recordProjectedNodeOrigin(mergedEl, prevEl);
            out[out.length - 1] = mergedEl;
            if (pulled.remaining.length === 0) {
              emitLocalPending();
              continue;
            }
            projectedChildren = pulled.remaining;
          }
        } else if (
          !prevIsContainer ||
          (curIsContainer && prevEl.type === node.type)
        ) {
          emitLocalPending();
          const combinedChildren = coalesceProjectedTextLeaves([
            ...prevEl.children,
            ...nextChildren,
          ]);
          const mergedEl: ElementNode = {
            ...prevEl,
            children: combinedChildren,
          };
          recordProjectedNodeOrigin(mergedEl, prevEl);
          out[out.length - 1] = mergedEl;
          continue;
        }
      }

      const childrenUnchanged =
        projectedChildren.length === node.children.length &&
        projectedChildren.every((child, idx) => child === node.children[idx]);
      if (!ownProps && !isSiblingMergeCandidate && childrenUnchanged) {
        const pendingList = emitLocalPending();
        modeCache?.set(node, {
          anonymousPendingCount: localAnon.value,
          namedPendingIds: pendingList,
          omitted: false,
          resolved: node,
        });
        out.push(node);
        continue;
      }

      const cleaned = stripInlineAuthoredProps(node, true);
      if (settledRevertEntries.length > 0) {
        applyAcceptedReverts(cleaned, settledRevertEntries);
      }
      if (mode === 'accepted' && revertEntries.length > 0) {
        applyAcceptedReverts(cleaned, revertEntries);
      }
      cleaned.children = projectedChildren;
      const nextEl = cleaned as unknown as ElementNode;
      recordProjectedNodeOrigin(nextEl, node);
      const pendingList = emitLocalPending();
      if (!isSiblingMergeCandidate) {
        modeCache?.set(node, {
          anonymousPendingCount: localAnon.value,
          namedPendingIds: pendingList,
          omitted: false,
          resolved: nextEl,
        });
      }
      out.push(nextEl);
    }
  }
  return coalesceProjectedTextLeaves(out);
}

export function movedElementIds(
  nodes: readonly Descendant[],
  accepts: (mark: Record<string, unknown>) => boolean
) {
  const donors = new Map<string, ElementNode>();
  const destinations = new Map<string, ElementNode>();
  const collect = (list: readonly Descendant[]) => {
    for (const node of list) {
      if (!isElementNode(node)) continue;
      const move =
        Array.isArray(node.authored) &&
        node.authored.find((m) => typeof m?.move === 'string' && accepts(m));
      if (move) {
        const key = JSON.stringify([move.author, move.change, move.move]);
        (move.kind === 'delete' ? donors : destinations).set(key, node);
      } else collect(node.children);
    }
  };
  collect(nodes);
  const ids = new Map<string, string>();
  const pair = (from: ElementNode, to: ElementNode) => {
    if (from.type !== to.type) return;
    if (from.id && to.id) ids.set(to.id, from.id);
    for (const [i, child] of from.children.entries()) {
      const target = to.children[i];
      if (isElementNode(child) && isElementNode(target)) pair(child, target);
    }
  };
  for (const [key, destination] of destinations) {
    const source = donors.get(key);
    if (source) pair(source, destination);
  }
  return ids;
}

export function resolveInlineAuthoredNodes(
  nodes: readonly Descendant[],
  mode: AuthoredFormatProjection,
  pendingIds: Set<string>,
  counter: { value: number },
  verdicts?: Readonly<Record<string, unknown>>,
  schemaLess = false
): Descendant[] {
  const anonCount = { value: 0 };
  const result = resolveInlineAuthoredNodesInternal(
    nodes,
    mode,
    pendingIds,
    anonCount,
    verdicts,
    schemaLess
  );
  for (let i = 0; i < anonCount.value; i += 1) {
    pendingIds.add(`authored:#${counter.value}`);
    counter.value += 1;
  }
  if (mode !== 'proposed') return result;
  const ids = movedElementIds(nodes, () => true);
  if (!ids.size) return result;
  const restore = (node: Descendant): Descendant => {
    if (!isElementNode(node)) return node;
    const id = node.id && ids.get(node.id);
    const children = node.children.map(restore);
    if (!id && children.every((child, i) => child === node.children[i])) {
      return node;
    }
    const next = { ...node, children, ...(id ? { id } : {}) };
    recordProjectedNodeOrigin(next, getProjectedNodeOrigin(node) ?? node);
    return next;
  };
  return result.map(restore);
}
