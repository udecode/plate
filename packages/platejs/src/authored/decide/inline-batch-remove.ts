import {
  type Descendant,
  type DocumentValue,
  type Editor,
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  nodesReplace,
  type Path,
  pathEquals,
  pluginOptions,
  type Selection,
  textDeleteAt,
  type Transaction,
} from '../../core';
import { normalizeRoot } from '../../core/step-validate';
import { DECIDE_NON_PROGRESS_ABORT } from '../contracts';
import {
  findFirstTextPath,
  getAuthoredEntries,
  getChildrenAt,
  getDocRootNodes,
  getMarkChangeId,
  isTableElement,
  isTableRowElement,
  makeCollapsedTextSel,
  toAuthoredProp,
} from '../node-helpers';
import { movedElementIds } from '../projection';
import type { AuthoredOutcome } from '../types';
import {
  findKeptSiblingAfter,
  findNodeWithEndKey,
  findPrecedingSurvivingSibling,
  joinBlockIntoTarget,
  runDecideFixpoint,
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

const BLOCK_CONTAINERS = new Set([
  'blockquote',
  'callout',
  'column',
  'li',
  'list_item',
  'table-cell',
  'tableCell',
  'tableHeaderCell',
  'td',
  'th',
]);

function selectionWasInsideTopBlock(
  sel: Selection | null,
  blockIdx: number,
  root?: string
): boolean {
  const selRoot =
    sel && 'root' in sel && typeof sel.root === 'string' ? sel.root : undefined;
  if (!sel || normalizeRoot(selRoot) !== normalizeRoot(root)) return false;
  if (sel.kind === 'text') {
    return sel.anchor.path[0] === blockIdx || sel.focus.path[0] === blockIdx;
  }
  if (sel.kind === 'node') return sel.paths.some((p) => p[0] === blockIdx);
  if (sel.kind === 'grid') {
    const { tablePath } = sel as unknown as { readonly tablePath?: Path };
    return Array.isArray(tablePath) && tablePath[0] === blockIdx;
  }
  return false;
}

function getDirectPhase1Removal(ctx: DecideBatchContext, node: Descendant) {
  const matched = getAuthoredEntries(node).filter(ctx.matchesMark);
  const removedByAccept = matched.some(
    (m) => ctx.actionForMark(m) === 'accept' && m.kind === 'delete'
  );
  const remove =
    removedByAccept ||
    matched.some(
      (m) => ctx.actionForMark(m) === 'reject' && m.kind === 'insert'
    );
  return { matched, remove, removedByAccept };
}

function collectPhase1Removals(ctx: DecideBatchContext, doc: DocumentValue) {
  const { actionForMark, intent, recordMatchedSubtree } = ctx;
  const rejectedInsertions = new Set<string>();
  const emptiedRows = new Map<ElementNode, boolean>();
  const spannedEmptyRows = new Set<ElementNode>();
  const toRemove: RemovalTarget[] = [];
  walkDocPreOrder(doc, (node, path, root) => {
    const direct = getDirectPhase1Removal(ctx, node);
    if (isTableElement(node) && node.children.length > 0 && !direct.remove) {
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
          anyAccept ||= rowDirect.removedByAccept;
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
            rowCellsAccept ||= cellDirect.removedByAccept;
          } else {
            allCellsRemoved = false;
            const rs = isElementNode(cell) ? cell.rowSpan : undefined;
            if (typeof rs === 'number' && Number.isSafeInteger(rs) && rs > 1) {
              for (
                let sr = r + 1;
                sr < Math.min(node.children.length, r + rs);
                sr += 1
              ) {
                coveredRows.add(sr);
              }
            }
          }
        }
        if (allCellsRemoved) {
          hasAnyRemoval = true;
          anyAccept ||= rowCellsAccept;
          if (coveredRows.has(r)) candidateSpanned.push(row);
          else candidateEmptied.push([row, rowCellsAccept]);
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
      for (const row of candidateSpanned) spannedEmptyRows.add(row);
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
    if (!direct.remove) return false;
    if (intent === 'decide' && isTextNode(node)) {
      for (const m of direct.matched) {
        if (m.kind === 'insert' && actionForMark(m) === 'reject') {
          const id = getMarkChangeId(m);
          if (id) rejectedInsertions.add(replacementKey(id, path, root));
        }
      }
    }
    recordMatchedSubtree(node);
    toRemove.push({ path, removedByAccept: direct.removedByAccept, root });
    return true;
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
    if (!item.removedByAccept || (item.path.at(-1) ?? -1) !== 0) continue;
    const parentPath = item.path.slice(0, -1);
    const containerKey = `${item.root ?? ''}:${parentPath.join(',')}`;
    if (donatedFirstIds.has(containerKey)) continue;
    const firstNode = getNodeAtDoc(preRemoveDoc, item.path, item.root);
    if (
      !isElementNode(firstNode) ||
      typeof firstNode.id !== 'string' ||
      firstNode.id.length === 0
    ) {
      continue;
    }
    const donorDeleteIds = new Set<string>();
    for (const m of getAuthoredEntries(firstNode)) {
      if (m.kind === 'delete' && actionForMark(m) === 'accept') {
        const cid = getMarkChangeId(m);
        if (cid) donorDeleteIds.add(cid);
      }
    }
    donatedFirstIds.set(containerKey, {
      donorDeleteIds,
      donorId: firstNode.id,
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
  const { schema } = targetEditor.state;
  if (schema.nodes.has(parent.type) || parent.type === 'paragraph') {
    const candidate = schema.createDefaultChild(parent.type) as
      | Descendant
      | undefined;
    if (candidate && (isTextNode(candidate) || isElementNode(candidate))) {
      return candidate;
    }
  }
  const emptyPara = { children: [{ text: '' }], type: 'paragraph' };
  const emptyCell = { children: [emptyPara], type: 'td' };
  if (parent.type === 'table') return { children: [emptyCell], type: 'tr' };
  if (parent.type === 'tr') return emptyCell;
  if (
    BLOCK_CONTAINERS.has(parent.type) ||
    (isElementNode(target) && !schema.isInline(target.type))
  ) {
    return emptyPara;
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
  toRemove.reverse();
  for (const item of toRemove) {
    const curDoc = tx.getValue();
    const target = getNodeAtDoc(curDoc, item.path, item.root);
    if (!target || item.path.length === 0) continue;
    const parentPath = item.path.slice(0, -1);
    const idx = item.path.at(-1) ?? 0;
    const shouldPlaceAtNextBlock =
      parentPath.length === 0 &&
      item.removedByAccept &&
      selectionWasInsideTopBlock(tx.selection(), idx, item.root);
    if (parentPath.length === 0) {
      if (getDocRootNodes(curDoc, item.root).length <= 1) {
        tx.removeNodes([], idx, 1, item.root);
        if (
          item.removedByAccept &&
          (!item.root || item.root === 'main') &&
          // A shared replacement line needs an identity before peers can type into it.
          (targetEditor.state.schema.rootMin ??
            (pluginOptions(targetEditor, 'sync')?.transport ? 1 : 0)) >= 1
        ) {
          const fallbackType =
            targetEditor.state.schema.rootConstraint?.prefix[0]?.type ??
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
          const clearPatch: Record<string, unknown> = { authored: undefined };
          for (const k of Object.keys(target)) {
            if (k !== 'text' && isSafeObjectKey(k)) clearPatch[k] = undefined;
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
      const afterNodes = getDocRootNodes(tx.getValue(), item.root);
      const nextIdx = idx < afterNodes.length ? idx : afterNodes.length - 1;
      if (nextIdx >= 0) {
        const nextNode = afterNodes[nextIdx];
        const firstLeaf = isTextNode(nextNode)
          ? [nextIdx]
          : findFirstTextPath(nextNode.children, [nextIdx]);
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
    });
  }

  for (const donation of donatedFirstIds.values()) {
    const siblings = getChildrenAt(
      tx.getValue(),
      donation.parentPath,
      donation.root
    );
    const survivor = siblings.length === 1 ? siblings[0] : undefined;
    if (!isElementNode(survivor) || survivor.id === donation.donorId) continue;
    const isReplacementBlock = getAuthoredEntries(survivor).some((m) => {
      if (m.kind !== 'insert' || actionForMark(m) !== 'accept') return false;
      const cid = getMarkChangeId(m);
      return cid !== null && donation.donorDeleteIds.has(cid);
    });
    if (isReplacementBlock) {
      nodesReplace(
        tx,
        { ...survivor, id: donation.donorId },
        { at: [...donation.parentPath, 0], root: donation.root }
      );
    }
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
  const block = getNodeAtDoc(tx.getValue(), path, root);
  if (!isElementNode(block)) throw DECIDE_NON_PROGRESS_ABORT;
  const allMarks = getAuthoredEntries(block);
  for (const m of allMarks.filter(matchesMark)) recordAppliedMark(m);
  const remainingHere = allMarks.filter((m) => !matchesMark(m));
  const carryEnds = remainingHere.filter((m) => m.kind === 'end');
  const remainingWithoutEnds = remainingHere.filter((m) => m.kind !== 'end');

  tx.setNodeProps(
    path,
    { authored: toAuthoredProp(remainingWithoutEnds) },
    root
  );

  const splitKey =
    kind === 'reject-split' && typeof mark.key === 'string'
      ? mark.key
      : undefined;
  if (kind === 'accept-join') {
    if (typeof mark.key === 'string') acceptedJoinKeys.add(mark.key);
    const jCid = getMarkChangeId(mark);
    if (jCid) acceptedJoinChanges.add(jCid);
  }
  if (splitKey === undefined) {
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
        kind === 'accept-join'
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
    { authored: toAuthoredProp(nextSourceMarks) },
    root
  );
  const keptAfter = findKeptSiblingAfter(tx.getValue(), sourceHit.path, root);
  if (!keptAfter) return;
  const sameBlock = pathEquals(keptAfter, path);
  if (!sameBlock && carryEnds.length > 0) {
    tx.setNodeProps(
      path,
      { authored: [...remainingWithoutEnds, ...carryEnds] },
      root
    );
  }
  const keptNode = sameBlock
    ? null
    : getNodeAtDoc(tx.getValue(), keptAfter, root);
  const joinEnds = sameBlock
    ? carryEnds
    : isElementNode(keptNode)
      ? getAuthoredEntries(keptNode).filter((m) => m.kind === 'end')
      : [];
  joinBlockIntoTarget(
    editor,
    matchesMark,
    tx,
    sourceHit.path,
    keptAfter,
    root,
    joinEnds
  );
}

function clearAcceptedJoinFollows(
  tx: Transaction,
  acceptedJoinKeys: ReadonlySet<string>,
  acceptedJoinChanges: ReadonlySet<string>
): void {
  if (acceptedJoinKeys.size === 0 && acceptedJoinChanges.size === 0) return;
  const updates: Array<{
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
          referencesAccepted =
            (typeof refChange === 'string' &&
              acceptedJoinChanges.has(refChange)) ||
            (typeof refKey === 'string' && acceptedJoinKeys.has(refKey));
        }
      } catch {
        // ignore non-JSON follows
      }
      if (!referencesAccepted) return m;
      changed = true;
      const { follows: _f, ...rest } = m;
      return rest;
    });
    if (changed) updates.push({ nextAuthored: nextEntries, path, root });
  });
  for (const upd of updates) {
    tx.setNodeProps(
      upd.path,
      { authored: toAuthoredProp(upd.nextAuthored) },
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

  const acceptedJoinKeys = new Set<string>();
  const acceptedJoinChanges = new Set<string>();
  runDecideFixpoint(
    tx,
    (doc) => findNextBoundary(doc, ctx.actionForMark),
    (hit) =>
      resolveBoundaryHit(ctx, tx, hit, acceptedJoinKeys, acceptedJoinChanges)
  );
  clearAcceptedJoinFollows(tx, acceptedJoinKeys, acceptedJoinChanges);

  return { rejectedInsertions, replacementKey };
}
