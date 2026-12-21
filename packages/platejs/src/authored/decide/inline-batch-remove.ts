import {
  type Descendant,
  type DocumentValue,
  type Editor,
  getNodeAtDoc,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  type Path,
  pathEquals,
  type Selection,
  type Transaction,
} from '../../core';
import { DECIDE_NON_PROGRESS_ABORT } from '../contracts';
import {
  getAuthoredEntries,
  getMarkChangeId,
  isTableElement,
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

export function runDecidePhase1And2(
  ctx: DecideBatchContext,
  tx: Transaction
): {
  readonly rejectedInsertions: ReadonlySet<string>;
  readonly replacementKey: (id: string, path: Path, root?: string) => string;
} {
  const {
    actionForMark,
    editor,
    intent,
    matchesMark,
    recordAppliedMark,
    recordMatchedSubtree,
    targetEditor,
  } = ctx;

  const rejectedInsertions = new Set<string>();
  // A cross-block move can share a change ID without replacing text in place.
  const replacementKey = (id: string, path: Path, root?: string) =>
    JSON.stringify([root, path.slice(0, -1), id]);
  // Phase 1: Whole-node removals (accept delete, reject insert).
  // Collect highest removable ancestors so deleting a table/row/cell removes its entire subtree once.
  const toRemove: Array<{
    readonly path: Path;
    readonly removedByAccept: boolean;
    readonly root?: string;
  }> = [];
  walkDocPreOrder(tx.getValue(), (node, path, root) => {
    if (
      isTableElement(node) &&
      node.children.length &&
      node.children.every((row) =>
        getAuthoredEntries(row).some(
          (m) => m.kind === 'delete' && actionForMark(m) === 'accept'
        )
      )
    ) {
      recordMatchedSubtree(node);
      toRemove.push({ path, removedByAccept: true, root });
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

  const donatedFirstIds = new Map<
    string,
    {
      readonly donorDeleteIds: ReadonlySet<string>;
      readonly donorId: string;
      readonly parentPath: Path;
      readonly root?: string;
    }
  >();
  const preRemoveDoc = tx.getValue();
  const movedIds = movedElementIds(
    preRemoveDoc.children,
    (mark) => actionForMark(mark) === 'accept'
  );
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

  const findFirstLeafInNode = (node: Descendant, prefix: Path): Path | null => {
    if (isTextNode(node)) return prefix;
    for (let ci = 0; ci < node.children.length; ci += 1) {
      const hit = findFirstLeafInNode(node.children[ci], [...prefix, ci]);
      if (hit) return hit;
    }
    return null;
  };

  const selectionWasInsideTopBlock = (
    sel: Selection | null,
    blockIdx: number,
    root?: string
  ): boolean => {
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
  };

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
      if (parent && isElementNode(parent) && parent.children.length <= 1) {
        if (isTextNode(target)) {
          if (target.text.length > 0) {
            tx.deleteText(item.path, 0, target.text.length, item.root);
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
          const { schema } = targetEditor.kit;
          const def = schema.element(parent.type) as
            | {
                readonly content?: string;
                readonly defaultChild?: string;
              }
            | undefined;
          let fallbackChild: Descendant | undefined;
          if (def?.defaultChild || def?.content) {
            const candidate = schema.createDefaultChild(parent.type) as
              | Descendant
              | undefined;
            if (
              candidate &&
              (isTextNode(candidate) || isElementNode(candidate))
            ) {
              fallbackChild = candidate;
            }
          }
          if (!fallbackChild) {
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
              fallbackChild = {
                children: [
                  {
                    children: [
                      {
                        children: [{ text: '' }],
                        type: 'paragraph',
                      },
                    ],
                    type: 'td',
                  },
                ],
                type: 'tr',
              };
            } else if (parent.type === 'tr') {
              fallbackChild = {
                children: [{ children: [{ text: '' }], type: 'paragraph' }],
                type: 'td',
              };
            } else if (isBlockContainer || isElementNode(target)) {
              fallbackChild = {
                children: [{ text: '' }],
                type: 'paragraph',
              };
            } else {
              fallbackChild = { text: '' };
            }
          }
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

  if (movedIds.size) {
    walkDocPreOrder(tx.getValue(), (node, path, root) => {
      if (!root && isElementNode(node) && node.id) {
        const id = movedIds.get(node.id);
        if (id) tx.nodes.replace({ ...node, id }, { at: path, root });
      }
      return false;
    });
  }

  // Donate the removed first block's id to a surviving replacement paragraph
  // inserted for a full-container delete (mirroring plitejs donateReservedIds).
  if (donatedFirstIds.size > 0) {
    for (const donation of donatedFirstIds.values()) {
      const curDoc = tx.getValue();
      const siblings =
        donation.parentPath.length === 0
          ? getRootList(curDoc, donation.root)
          : (() => {
              const p = getNodeAtDoc(
                curDoc,
                donation.parentPath,
                donation.root
              );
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
      tx.nodes.replace(
        { ...survivor, id: donation.donorId },
        { at: [...donation.parentPath, 0], root: donation.root }
      );
    }
  }

  // Phase 2: Pending join & keyed split/end boundary resolution (multi-author safe).
  // Process iteratively on live tree so path shifts are always reflected accurately.
  type BoundaryHit = {
    readonly kind: 'accept-join' | 'reject-split';
    readonly mark: Record<string, unknown>;
    readonly path: Path;
    readonly root?: string;
  };
  const findNextBoundary = (doc: DocumentValue): BoundaryHit | null => {
    let hit: BoundaryHit | null = null;
    walkDocPostOrder(doc, (node, path, root) => {
      if (hit || !isElementNode(node)) return;
      const entries = getAuthoredEntries(node);
      for (const m of entries) {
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
  };
  const acceptedJoinKeys = new Set<string>();
  const acceptedJoinChanges = new Set<string>();
  const phase2Budget = countDocElements(tx.getValue()) + 16;
  for (let guard = 0; guard < phase2Budget; guard += 1) {
    const foundBoundary = findNextBoundary(tx.getValue());
    if (!foundBoundary) break;
    const { kind, mark, path, root } = foundBoundary;
    const curDoc = tx.getValue();
    const block = getNodeAtDoc(curDoc, path, root);
    if (!block || !isElementNode(block)) {
      throw DECIDE_NON_PROGRESS_ABORT;
    }
    const stepsBefore = tx.steps.length;
    const allMarks = getAuthoredEntries(block);
    const matchedHere = allMarks.filter(matchesMark);
    for (const m of matchedHere) recordAppliedMark(m);
    const remainingHere = allMarks.filter((m) => !matchesMark(m));

    if (kind === 'accept-join') {
      if (typeof mark.key === 'string') {
        acceptedJoinKeys.add(mark.key);
      }
      const jCid = getMarkChangeId(mark);
      if (jCid) acceptedJoinChanges.add(jCid);
      const carryEnds = remainingHere.filter((m) => m.kind === 'end');
      const remainingOnBlock = remainingHere.filter((m) => m.kind !== 'end');
      tx.setNodeProps(
        path,
        {
          authored: remainingOnBlock.length > 0 ? remainingOnBlock : undefined,
        },
        root
      );
      const targetPath = findPrecedingSurvivingSibling(
        tx.getValue(),
        path,
        root
      );
      if (targetPath) {
        joinBlockIntoTarget(
          editor,
          matchesMark,
          tx,
          targetPath,
          path,
          root,
          carryEnds
        );
      }
    } else {
      // reject-split
      const splitKey = typeof mark.key === 'string' ? mark.key : undefined;
      const carryEnds = remainingHere.filter((m) => m.kind === 'end');
      const remainingOnSplit = remainingHere.filter((m) => m.kind !== 'end');
      tx.setNodeProps(
        path,
        {
          authored: remainingOnSplit.length > 0 ? remainingOnSplit : undefined,
        },
        root
      );
      if (splitKey !== undefined) {
        const sourceHit = findNodeWithEndKey(tx.getValue(), root, splitKey);
        if (sourceHit) {
          const sourceMarks = getAuthoredEntries(sourceHit.node);
          const nextSourceMarks = sourceMarks.filter(
            (m) => !(m.kind === 'end' && m.key === splitKey)
          );
          tx.setNodeProps(
            sourceHit.path,
            {
              authored:
                nextSourceMarks.length > 0 ? nextSourceMarks : undefined,
            },
            root
          );
          const keptAfter = findKeptSiblingAfter(
            tx.getValue(),
            sourceHit.path,
            root
          );
          if (keptAfter) {
            if (pathEquals(keptAfter, path)) {
              // Adjacent split: rejoin right half into source.
              joinBlockIntoTarget(
                editor,
                matchesMark,
                tx,
                sourceHit.path,
                path,
                root,
                carryEnds
              );
            } else {
              // Stranded right half (another block like GAP stands after source):
              // keep X where it stands, and join keptAfter (GAP) into source!
              const keptNode = getNodeAtDoc(tx.getValue(), keptAfter, root);
              const keptEnds =
                keptNode && isElementNode(keptNode)
                  ? getAuthoredEntries(keptNode).filter((m) => m.kind === 'end')
                  : [];
              if (carryEnds.length > 0) {
                tx.setNodeProps(
                  path,
                  {
                    authored: [...remainingOnSplit, ...carryEnds],
                  },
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
          }
        }
      } else {
        const prevPath = findPrecedingSurvivingSibling(
          tx.getValue(),
          path,
          root
        );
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
      }
    }
    if (tx.steps.length === stepsBefore && tx.getValue() === curDoc) {
      throw DECIDE_NON_PROGRESS_ABORT;
    }
  }
  if (findNextBoundary(tx.getValue()) !== null) {
    throw DECIDE_NON_PROGRESS_ABORT;
  }

  // Clear `follows` pointers referencing any join accepted in Phase 2.
  if (acceptedJoinKeys.size > 0 || acceptedJoinChanges.size > 0) {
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
        followsUpdates.push({
          nextAuthored: nextEntries,
          path,
          root,
        });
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

  // Phase 3: Enclosure resolution (accept unwrap / reject wrap lifts children).

  return { rejectedInsertions, replacementKey };
}
