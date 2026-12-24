import {
  type Descendant,
  type DocumentValue,
  type Editor,
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  type Path,
  pathEquals,
  type Selection,
  type Transaction,
  nodesReplace,
  textDeleteAt,
} from '../../core';
import { DECIDE_NON_PROGRESS_ABORT } from '../contracts';
import {
  getAuthoredEntries,
  getMarkChangeId,
  isTableElement,
  isTableRowElement,
  makeCollapsedTextSel,
} from '../node-helpers';
import { movedElementIds } from '../projection';
import type { AuthoredOutcome } from '../types';
import { countDocElements } from '../verdict-helpers';
import {
  findKeptSiblingAfter,
  findNodeWithEndKey,
  findPrecedingSurvivingSibling,
  getRootList,
  joinBlockIntoTarget,
  walkDocPostOrder,
  walkDocPreOrder,
} from './inline-helpers';
import { mergeNeighborsInTx } from './merge-neighbors';

export interface DecideBatchContext {
  readonly actionForMark: (
    mark: Record<string, unknown>
  ) => 'accept' | 'reject' | null;
  readonly appliedVerdictOutcomes: Map<string, AuthoredOutcome>;
  readonly editor: Editor;
  readonly intent: 'decide' | 'withdraw';
  readonly matchesMark: (mark: Record<string, unknown>) => boolean;
  readonly recordAppliedMark: (
    mark: Record<string, unknown>,
    overrideAction?: 'accept' | 'reject'
  ) => void;
  readonly recordMatchedSubtree: (node: Descendant) => void;
  readonly targetEditor: Editor;
}

type RemovalTarget = {
  readonly path: Path;
  readonly removedByAccept: boolean;
  readonly root?: string;
};

type FirstIdDonation = {
  readonly donorDeleteIds: ReadonlySet<string>;
  readonly donorId: string;
  readonly parentPath: Path;
  readonly root?: string;
};

type BoundaryHit = {
  readonly kind: 'accept-join' | 'reject-split';
  readonly mark: Record<string, unknown>;
  readonly path: Path;
  readonly root?: string;
};

// A cross-block move can share a change ID without replacing text in place.
const replacementKey = (id: string, path: Path, root?: string) =>
  JSON.stringify([root, path.slice(0, -1), id]);

function findFirstLeafInNode(node: Descendant, prefix: Path): Path | null {
  if (isTextNode(node)) return prefix;
  for (let ci = 0; ci < node.children.length; ci += 1) {
    const hit = findFirstLeafInNode(node.children[ci], [...prefix, ci]);
    if (hit) return hit;
  }
  return null;
}

function selectionWasInsideTopBlock(
  sel: Selection | null,
  blockIdx: number,
  root?: string
): boolean {
  if (!sel) return false;
  const selRoot =
    'root' in sel && typeof sel.root === 'string' && sel.root !== 'main'
      ? sel.root
      : undefined;
  const itemRoot =
    typeof root === 'string' && root !== 'main' ? root : undefined;
  if (selRoot !== itemRoot) return false;
  if (sel.kind === 'text') {
    return sel.anchor.path[0] === blockIdx || sel.focus.path[0] === blockIdx;
  }
  if (sel.kind === 'node') {
    return sel.paths.some((p) => p[0] === blockIdx);
  }
  if (sel.kind === 'grid') {
    const { tablePath } = sel as unknown as {
      readonly tablePath?: Path;
    };
    return Array.isArray(tablePath) && tablePath[0] === blockIdx;
  }
  return false;
}

function getDirectPhase1Removal(
  ctx: DecideBatchContext,
  node: Descendant
): { readonly remove: boolean; readonly removedByAccept: boolean } {
  const entries = getAuthoredEntries(node);
  if (entries.length === 0) return { remove: false, removedByAccept: false };
  const matched = entries.filter(ctx.matchesMark);
  if (matched.length === 0) return { remove: false, removedByAccept: false };
  const removedByAccept = matched.some(
    (m) => ctx.actionForMark(m) === 'accept' && m.kind === 'delete'
  );
  const removedByReject = matched.some(
    (m) => ctx.actionForMark(m) === 'reject' && m.kind === 'insert'
  );
  return {
    remove: removedByAccept || removedByReject,
    removedByAccept,
  };
}

function collectPhase1Removals(
  ctx: DecideBatchContext,
  doc: DocumentValue
): {
  readonly rejectedInsertions: Set<string>;
  readonly spannedEmptyRows: Set<ElementNode>;
  readonly toRemove: RemovalTarget[];
} {
  const { actionForMark, intent, matchesMark, recordMatchedSubtree } = ctx;
  const rejectedInsertions = new Set<string>();
  const emptiedRows = new Map<ElementNode, boolean>();
  const spannedEmptyRows = new Set<ElementNode>();
  // Collect highest removable ancestors so deleting a table/row/cell removes its entire subtree once.
  const toRemove: RemovalTarget[] = [];
  walkDocPreOrder(doc, (node, path, root) => {
    if (
      isTableElement(node) &&
      node.children.length > 0 &&
      !getDirectPhase1Removal(ctx, node).remove
    ) {
      const coveredRows = new Set<number>();
      let hasAnyRemoval = false;
      let anyAccept = false;
      let hasSurvivingContent = false;
      const candidateEmptied: Array<readonly [ElementNode, boolean]> = [];
      const candidateSpanned: ElementNode[] = [];

      for (let r = 0; r < node.children.length; r += 1) {
        const row = node.children[r];
        const rowDirect = getDirectPhase1Removal(ctx, row);
        if (rowDirect.remove) {
          hasAnyRemoval = true;
          if (rowDirect.removedByAccept) anyAccept = true;
          continue;
        }
        if (!isTableRowElement(row)) {
          hasSurvivingContent = true;
          continue;
        }
        if (row.children.length === 0) continue;

        let allCellsRemoved = true;
        let rowCellsAccept = false;
        for (const cell of row.children) {
          const cellDirect = getDirectPhase1Removal(ctx, cell);
          if (cellDirect.remove) {
            if (cellDirect.removedByAccept) rowCellsAccept = true;
          } else {
            allCellsRemoved = false;
            const rawRowSpan = isElementNode(cell) ? cell.rowSpan : undefined;
            if (
              typeof rawRowSpan === 'number' &&
              Number.isSafeInteger(rawRowSpan) &&
              rawRowSpan > 1
            ) {
              const limit = Math.min(node.children.length, r + rawRowSpan);
              for (let sr = r + 1; sr < limit; sr += 1) {
                coveredRows.add(sr);
              }
            }
          }
        }
        if (allCellsRemoved) {
          hasAnyRemoval = true;
          if (rowCellsAccept) anyAccept = true;
          if (coveredRows.has(r)) {
            candidateSpanned.push(row);
          } else {
            candidateEmptied.push([row, rowCellsAccept]);
          }
        } else {
          hasSurvivingContent = true;
        }
      }

      if (!hasSurvivingContent && hasAnyRemoval) {
        recordMatchedSubtree(node);
        toRemove.push({ path, removedByAccept: anyAccept, root });
        return true;
      }
      for (const [row, accept] of candidateEmptied) {
        emptiedRows.set(row, accept);
      }
      for (const row of candidateSpanned) {
        spannedEmptyRows.add(row);
      }
    }
    if (isElementNode(node) && emptiedRows.has(node)) {
      recordMatchedSubtree(node);
      toRemove.push({
        path,
        removedByAccept: emptiedRows.get(node) ?? false,
        root,
      });
      return true;
    }
    const entries = getAuthoredEntries(node);
    if (entries.length === 0) return false;
    const matched = entries.filter(matchesMark);
    if (matched.length === 0) return false;
    const removeByAccept = matched.some(
      (m) => actionForMark(m) === 'accept' && m.kind === 'delete'
    );
    let removeByReject = false;
    for (const m of matched) {
      if (m.kind !== 'insert' || actionForMark(m) !== 'reject') {
        continue;
      }
      removeByReject = true;
      const id = getMarkChangeId(m);
      if (intent === 'decide' && id && isTextNode(node)) {
        rejectedInsertions.add(replacementKey(id, path, root));
      }
    }
    if (removeByAccept || removeByReject) {
      recordMatchedSubtree(node);
      toRemove.push({
        path,
        removedByAccept: removeByAccept,
        root,
      });
      // Skip descendants because the whole subtree is removed.
      return true;
    }
    return false;
  });
  return { rejectedInsertions, spannedEmptyRows, toRemove };
}

function collectDonatedFirstIds(
  preRemoveDoc: DocumentValue,
  toRemove: readonly RemovalTarget[],
  actionForMark: DecideBatchContext['actionForMark']
): Map<string, FirstIdDonation> {
  const donatedFirstIds = new Map<string, FirstIdDonation>();
  for (const item of toRemove) {
    if (!item.removedByAccept) continue;
    if ((item.path.at(-1) ?? -1) !== 0) continue;
    const parentPath = item.path.slice(0, -1);
    const containerKey = `${item.root ?? ''}:${parentPath.join(',')}`;
    if (donatedFirstIds.has(containerKey)) continue;
    const firstNode = getNodeAtDoc(preRemoveDoc, item.path, item.root);
    if (!firstNode || !isElementNode(firstNode)) continue;
    const rawId = firstNode.id;
    if (typeof rawId !== 'string' || rawId.length === 0) continue;
    const donorDeleteIds = new Set<string>();
    for (const m of getAuthoredEntries(firstNode)) {
      if (m.kind === 'delete' && actionForMark(m) === 'accept') {
        const cid = getMarkChangeId(m);
        if (cid) donorDeleteIds.add(cid);
      }
    }
    donatedFirstIds.set(containerKey, {
      donorDeleteIds,
      donorId: rawId,
      parentPath,
      ...(item.root !== undefined ? { root: item.root } : {}),
    });
  }
  return donatedFirstIds;
}

function buildFallbackChildForEmptyParent(
  targetEditor: Editor,
  parent: ElementNode,
  target: Descendant
): Descendant {
  const { schema } = targetEditor.kit;
  if (schema.nodes.has(parent.type) || parent.type === 'paragraph') {
    const candidate = schema.createDefaultChild(parent.type) as
      | Descendant
      | undefined;
    if (candidate && (isTextNode(candidate) || isElementNode(candidate))) {
      return candidate;
    }
  }
  const isBlockContainer =
    parent.type === 'blockquote' ||
    parent.type === 'callout' ||
    parent.type === 'td' ||
    parent.type === 'th' ||
    parent.type === 'table-cell' ||
    parent.type === 'tableCell' ||
    parent.type === 'tableHeaderCell' ||
    parent.type === 'li' ||
    parent.type === 'list_item' ||
    parent.type === 'column';
  if (parent.type === 'table') {
    return {
      children: [
        {
          children: [{ children: [{ text: '' }], type: 'paragraph' }],
          type: 'td',
        },
      ],
      type: 'tr',
    };
  }
  if (parent.type === 'tr') {
    return {
      children: [{ children: [{ text: '' }], type: 'paragraph' }],
      type: 'td',
    };
  }
  if (
    isBlockContainer ||
    (isElementNode(target) && !schema.isInline(target.type))
  ) {
    return { children: [{ text: '' }], type: 'paragraph' };
  }
  return { text: '' };
}

function applyPhase1Removals(
  ctx: DecideBatchContext,
  tx: Transaction,
  toRemove: RemovalTarget[],
  donatedFirstIds: ReadonlyMap<string, FirstIdDonation>,
  spannedEmptyRows: ReadonlySet<ElementNode>
): void {
  const { editor, targetEditor } = ctx;
  // Apply removals in reverse document order so earlier indices stay valid.
  toRemove.reverse();
  for (const item of toRemove) {
    const curDoc = tx.getValue();
    const target = getNodeAtDoc(curDoc, item.path, item.root);
    if (!target || item.path.length === 0) continue;
    const parentPath = item.path.slice(0, -1);
    const idx = item.path.at(-1) ?? 0;
    const selBeforeRemove =
      parentPath.length === 0 && item.removedByAccept ? tx.selection() : null;
    const shouldPlaceAtNextBlock =
      parentPath.length === 0 &&
      item.removedByAccept &&
      selectionWasInsideTopBlock(selBeforeRemove, idx, item.root);
    if (parentPath.length === 0) {
      const rootNodes = getRootList(curDoc, item.root);
      if (rootNodes.length <= 1) {
        tx.removeNodes([], idx, 1, item.root);
        if (
          item.removedByAccept &&
          (!item.root || item.root === 'main') &&
          // A shared replacement line needs an identity before peers can type into it.
          (targetEditor.kit.schema.rootMin ??
            (targetEditor.kit.pluginsByKey.get('sync')?.options.transport
              ? 1
              : 0)) >= 1
        ) {
          const fallbackType =
            targetEditor.kit.schema.rootConstraint?.prefix[0]?.type ??
            'paragraph';
          const donatedId = donatedFirstIds.get(`${item.root ?? ''}:`)?.donorId;
          tx.insertNodes(
            [],
            0,
            [
              {
                ...(donatedId ? { id: donatedId } : {}),
                children: [{ text: '' }],
                type: fallbackType,
              },
            ],
            item.root
          );
          tx.setSelection(
            makeCollapsedTextSel({ offset: 0, path: [0, 0] }, item.root)
          );
        } else {
          tx.setSelection(null);
        }
        continue;
      }
    } else {
      const parent = getNodeAtDoc(curDoc, parentPath, item.root);
      if (
        parent &&
        isElementNode(parent) &&
        parent.children.length <= 1 &&
        !spannedEmptyRows.has(parent)
      ) {
        if (isTextNode(target)) {
          if (target.text.length > 0) {
            textDeleteAt(
              tx,
              { offset: 0, path: item.path },
              target.text.length,
              item.root
            );
          }
          // Clear all formatting marks too so an emptied bold line stays plain.
          const clearPatch: Record<string, unknown> = {
            authored: undefined,
          };
          for (const k of Object.keys(target)) {
            if (k !== 'text' && isSafeObjectKey(k)) {
              clearPatch[k] = undefined;
            }
          }
          tx.setNodeProps(item.path, clearPatch, item.root);
        } else {
          const fallbackChild = buildFallbackChildForEmptyParent(
            targetEditor,
            parent,
            target
          );
          tx.removeNodes(parentPath, idx, 1, item.root);
          tx.insertNodes(parentPath, idx, [fallbackChild], item.root);
        }
        continue;
      }
    }
    tx.removeNodes(parentPath, idx, 1, item.root);
    if (shouldPlaceAtNextBlock) {
      const afterNodes = getRootList(tx.getValue(), item.root);
      const nextIdx = idx < afterNodes.length ? idx : afterNodes.length - 1;
      if (nextIdx >= 0) {
        const firstLeaf = findFirstLeafInNode(afterNodes[nextIdx], [nextIdx]);
        if (firstLeaf) {
          tx.setSelection(
            makeCollapsedTextSel({ offset: 0, path: firstLeaf }, item.root)
          );
        }
      }
    }
    if (parentPath.length > 0) {
      mergeNeighborsInTx(
        editor,
        tx,
        parentPath,
        Math.max(0, idx - 1),
        item.root
      );
    }
  }
}

function applyPostRemoveDonations(
  ctx: DecideBatchContext,
  tx: Transaction,
  movedIds: ReadonlyMap<string, string>,
  donatedFirstIds: ReadonlyMap<string, FirstIdDonation>
): void {
  const { actionForMark } = ctx;
  if (movedIds.size) {
    walkDocPreOrder(tx.getValue(), (node, path, root) => {
      if (!root && isElementNode(node) && node.id) {
        const id = movedIds.get(node.id);
        if (id) nodesReplace(tx, { ...node, id }, { at: path, root });
      }
      return false;
    });
  }

  // Donate the removed first block's id to a surviving replacement paragraph
  // inserted for a full-container delete (mirroring plitejs donateReservedIds).
  for (const donation of donatedFirstIds.values()) {
    const curDoc = tx.getValue();
    const siblings =
      donation.parentPath.length === 0
        ? getRootList(curDoc, donation.root)
        : (() => {
            const p = getNodeAtDoc(curDoc, donation.parentPath, donation.root);
            return p && isElementNode(p) ? p.children : [];
          })();
    if (siblings.length !== 1) continue;
    const survivor = siblings[0];
    if (!survivor || !isElementNode(survivor)) continue;
    if (survivor.id === donation.donorId) continue;
    const isReplacementBlock = getAuthoredEntries(survivor).some((m) => {
      if (m.kind !== 'insert' || actionForMark(m) !== 'accept') {
        return false;
      }
      const cid = getMarkChangeId(m);
      return cid !== null && donation.donorDeleteIds.has(cid);
    });
    if (!isReplacementBlock) continue;
    nodesReplace(
      tx,
      { ...survivor, id: donation.donorId },
      { at: [...donation.parentPath, 0], root: donation.root }
    );
  }
}

function findNextBoundary(
  doc: DocumentValue,
  actionForMark: DecideBatchContext['actionForMark']
): BoundaryHit | null {
  let hit: BoundaryHit | null = null;
  walkDocPostOrder(doc, (node, path, root) => {
    if (hit || !isElementNode(node)) return;
    for (const m of getAuthoredEntries(node)) {
      const act = actionForMark(m);
      if (act === null) continue;
      if (act === 'accept' && m.kind === 'join') {
        hit = { kind: 'accept-join', mark: m, path, root };
        return;
      }
      if (act === 'reject' && m.kind === 'split' && m.cut === undefined) {
        hit = { kind: 'reject-split', mark: m, path, root };
        return;
      }
    }
  });
  return hit;
}

function resolveBoundaryHit(
  ctx: DecideBatchContext,
  tx: Transaction,
  hit: BoundaryHit,
  acceptedJoinKeys: Set<string>,
  acceptedJoinChanges: Set<string>
): void {
  const { editor, matchesMark, recordAppliedMark } = ctx;
  const { kind, mark, path, root } = hit;
  const curDoc = tx.getValue();
  const block = getNodeAtDoc(curDoc, path, root);
  if (!block || !isElementNode(block)) {
    throw DECIDE_NON_PROGRESS_ABORT;
  }
  const allMarks = getAuthoredEntries(block);
  for (const m of allMarks.filter(matchesMark)) recordAppliedMark(m);
  const remainingHere = allMarks.filter((m) => !matchesMark(m));
  const carryEnds = remainingHere.filter((m) => m.kind === 'end');
  const remainingWithoutEnds = remainingHere.filter((m) => m.kind !== 'end');

  tx.setNodeProps(
    path,
    {
      authored:
        remainingWithoutEnds.length > 0 ? remainingWithoutEnds : undefined,
    },
    root
  );

  if (kind === 'accept-join') {
    if (typeof mark.key === 'string') {
      acceptedJoinKeys.add(mark.key);
    }
    const jCid = getMarkChangeId(mark);
    if (jCid) acceptedJoinChanges.add(jCid);
    const targetPath = findPrecedingSurvivingSibling(tx.getValue(), path, root);
    if (targetPath) {
      joinBlockIntoTarget(
        editor,
        matchesMark,
        tx,
        targetPath,
        path,
        root,
        carryEnds,
        true
      );
    }
    return;
  }

  const splitKey = typeof mark.key === 'string' ? mark.key : undefined;
  if (splitKey === undefined) {
    const prevPath = findPrecedingSurvivingSibling(tx.getValue(), path, root);
    if (prevPath) {
      joinBlockIntoTarget(
        editor,
        matchesMark,
        tx,
        prevPath,
        path,
        root,
        carryEnds
      );
    }
    return;
  }

  const sourceHit = findNodeWithEndKey(tx.getValue(), root, splitKey);
  if (!sourceHit) return;
  const nextSourceMarks = getAuthoredEntries(sourceHit.node).filter(
    (m) => !(m.kind === 'end' && m.key === splitKey)
  );
  tx.setNodeProps(
    sourceHit.path,
    { authored: nextSourceMarks.length > 0 ? nextSourceMarks : undefined },
    root
  );
  const keptAfter = findKeptSiblingAfter(tx.getValue(), sourceHit.path, root);
  if (!keptAfter) return;
  if (pathEquals(keptAfter, path)) {
    joinBlockIntoTarget(
      editor,
      matchesMark,
      tx,
      sourceHit.path,
      path,
      root,
      carryEnds
    );
    return;
  }
  const keptNode = getNodeAtDoc(tx.getValue(), keptAfter, root);
  const keptEnds =
    keptNode && isElementNode(keptNode)
      ? getAuthoredEntries(keptNode).filter((m) => m.kind === 'end')
      : [];
  if (carryEnds.length > 0) {
    tx.setNodeProps(
      path,
      { authored: [...remainingWithoutEnds, ...carryEnds] },
      root
    );
  }
  joinBlockIntoTarget(
    editor,
    matchesMark,
    tx,
    sourceHit.path,
    keptAfter,
    root,
    keptEnds
  );
}

function clearAcceptedJoinFollows(
  tx: Transaction,
  acceptedJoinKeys: ReadonlySet<string>,
  acceptedJoinChanges: ReadonlySet<string>
): void {
  if (acceptedJoinKeys.size === 0 && acceptedJoinChanges.size === 0) return;
  const followsUpdates: Array<{
    readonly nextAuthored: Array<Record<string, unknown>>;
    readonly path: Path;
    readonly root?: string;
  }> = [];
  walkDocPostOrder(tx.getValue(), (node, path, root) => {
    const entries = getAuthoredEntries(node);
    if (!entries.some((m) => typeof m.follows === 'string')) return;
    let changed = false;
    const nextEntries = entries.map((m) => {
      if (typeof m.follows !== 'string') return m;
      let referencesAccepted = false;
      try {
        const parsed = JSON.parse(m.follows);
        if (Array.isArray(parsed)) {
          const [refChange, , refKey] = parsed;
          if (
            (typeof refChange === 'string' &&
              acceptedJoinChanges.has(refChange)) ||
            (typeof refKey === 'string' && acceptedJoinKeys.has(refKey))
          ) {
            referencesAccepted = true;
          }
        }
      } catch {
        // ignore non-JSON follows
      }
      if (!referencesAccepted) return m;
      changed = true;
      const copy = { ...m };
      delete copy.follows;
      return copy;
    });
    if (changed) {
      followsUpdates.push({ nextAuthored: nextEntries, path, root });
    }
  });
  for (const upd of followsUpdates) {
    tx.setNodeProps(
      upd.path,
      {
        authored: upd.nextAuthored.length > 0 ? upd.nextAuthored : undefined,
      },
      upd.root
    );
  }
}

export function runDecidePhase1And2(
  ctx: DecideBatchContext,
  tx: Transaction
): {
  readonly rejectedInsertions: ReadonlySet<string>;
  readonly replacementKey: (id: string, path: Path, root?: string) => string;
} {
  const preRemoveDoc = tx.getValue();
  const { rejectedInsertions, spannedEmptyRows, toRemove } =
    collectPhase1Removals(ctx, preRemoveDoc);
  const movedIds = movedElementIds(
    preRemoveDoc.children,
    (mark) => ctx.actionForMark(mark) === 'accept'
  );
  const donatedFirstIds = collectDonatedFirstIds(
    preRemoveDoc,
    toRemove,
    ctx.actionForMark
  );

  applyPhase1Removals(ctx, tx, toRemove, donatedFirstIds, spannedEmptyRows);
  applyPostRemoveDonations(ctx, tx, movedIds, donatedFirstIds);

  // Phase 2: Pending join & keyed split/end boundary resolution (multi-author safe).
  const acceptedJoinKeys = new Set<string>();
  const acceptedJoinChanges = new Set<string>();
  const phase2Budget = countDocElements(tx.getValue()) + 16;
  for (let guard = 0; guard < phase2Budget; guard += 1) {
    const foundBoundary = findNextBoundary(tx.getValue(), ctx.actionForMark);
    if (!foundBoundary) break;
    const curDoc = tx.getValue();
    const stepsBefore = tx.steps.length;
    resolveBoundaryHit(
      ctx,
      tx,
      foundBoundary,
      acceptedJoinKeys,
      acceptedJoinChanges
    );
    if (tx.steps.length === stepsBefore && tx.getValue() === curDoc) {
      throw DECIDE_NON_PROGRESS_ABORT;
    }
  }
  if (findNextBoundary(tx.getValue(), ctx.actionForMark) !== null) {
    throw DECIDE_NON_PROGRESS_ABORT;
  }

  clearAcceptedJoinFollows(tx, acceptedJoinKeys, acceptedJoinChanges);

  return { rejectedInsertions, replacementKey };
}
