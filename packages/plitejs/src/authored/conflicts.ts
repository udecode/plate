import { jsonEqual } from '../core/change/json';
import type { JsonEditorValue } from '../core/change/tokens';
import { factsOf, membersOf } from './facts/facts';
import { incarnationOf } from './facts/records';
import type { BookView } from './ledger/book';
import { type AuthoredMark, isClaim, readMembers } from './tree/marks';
import type {
  AuthoredBlockResolutionOption,
  AuthoredConflict,
  AuthoredConflictKind,
  AuthoredConflictPolicy,
  AuthoredDroppedChange,
} from './types';

type PendingChangeInfo = Readonly<{
  authorId: string;
  groupId: string;
  hasInsert: boolean;
  id: string;
  incarnations: ReadonlySet<string>;
  order: number;
  restsOnChanges: ReadonlySet<string>;
}>;

const stacksOver = (
  upper: Extract<AuthoredMark, { kind: 'format' }>,
  lower: Extract<AuthoredMark, { kind: 'format' }>
): boolean =>
  upper.over?.some((step) => step.some((link) => link.id === lower.id)) ===
  true;

const pathKeyOf = (root: string, path: readonly number[]): string =>
  `${root}:${path.join('.')}`;

const formatTargetValueOf = (
  mark: Extract<AuthoredMark, { kind: 'format' }>
): Readonly<{ kind: 'remove' } | { kind: 'set'; value: unknown }> => mark.write;

const conflictPriority = (kind: AuthoredConflictKind): number => {
  switch (kind) {
    case 'content-overlap': {
      return 4;
    }
    case 'move-overlap': {
      return 3;
    }
    case 'structure-overlap': {
      return 2;
    }
    case 'format-overlap': {
      return 1;
    }
    default: {
      return 0;
    }
  }
};

/**
 * Pure deterministic multi-author conflict detector over the stored review tree.
 *
 * Returns all canonical either-or cross-author conflict pairs in document order
 * (`changeIds[0]` precedes `changeIds[1]`), excluding causal `in`-context
 * dependencies, same-author edits, plain `delete + delete`, adjacent pure
 * insertions, equal-value format writes, different-property formats, and
 * `#254` `join + delete`.
 */
export const detectAuthoredConflicts = (
  book: BookView,
  value: JsonEditorValue,
  query?: Readonly<{ changeId?: string; groupId?: string }>
): readonly AuthoredConflict[] => {
  const orderedIds = [...book.idsFrom({})];
  if (orderedIds.length < 2) return Object.freeze([]);

  const facts = factsOf(value);
  const infos = new Map<string, PendingChangeInfo>();
  const blockInsertByChange = new Map<string, Set<string>>();
  const blockInsertByGroup = new Map<string, Set<string>>();
  const incToChangeId = new Map<string, string>();

  // First pass: map incarnations to pending change IDs and per-block insert presence.
  for (let order = 0; order < orderedIds.length; order += 1) {
    const id = orderedIds[order];
    const change = book.change(id);
    if (!change) continue;

    const occurrences = book.occurrences(id);
    const groupId = book.groupOf(id)?.id ?? id;
    let hasInsert = false;
    const incarnations = new Set<string>();

    for (const { mark, path, root } of occurrences) {
      const inc = incarnationOf(mark);
      incarnations.add(inc);
      incToChangeId.set(inc, id);
      if (mark.kind === 'insert') {
        hasInsert = true;
        const blockKey = `${root}:${path.slice(0, -1).join('.')}`;
        let cBlocks = blockInsertByChange.get(id);
        if (!cBlocks) {
          cBlocks = new Set();
          blockInsertByChange.set(id, cBlocks);
        }
        cBlocks.add(blockKey);
        let gBlocks = blockInsertByGroup.get(groupId);
        if (!gBlocks) {
          gBlocks = new Set();
          blockInsertByGroup.set(groupId, gBlocks);
        }
        gBlocks.add(blockKey);
      }
    }

    infos.set(id, {
      authorId: change.authorId,
      groupId,
      hasInsert,
      id,
      incarnations,
      order,
      restsOnChanges: new Set(),
    });
  }

  // Second pass: collect causal `in`-context dependencies so nested insertions are never classified as either-or.
  const restsOnByChange = new Map<string, Set<string>>();
  for (const id of orderedIds) {
    const rests = new Set<string>();
    for (const { node } of book.occurrences(id)) {
      for (const member of readMembers(node)) {
        if (member.kind !== 'in') continue;
        for (const ctxMember of membersOf(facts, member.ctx)) {
          const outerId = incToChangeId.get(incarnationOf(ctxMember));
          if (outerId && outerId !== id) rests.add(outerId);
        }
      }
    }
    restsOnByChange.set(id, rests);
  }

  const isReplacementInBlock = (
    info: PendingChangeInfo,
    root: string,
    path: readonly number[]
  ): boolean => {
    const blockKey = `${root}:${path.slice(0, -1).join('.')}`;

    return (
      blockInsertByChange.get(info.id)?.has(blockKey) === true ||
      blockInsertByGroup.get(info.groupId)?.has(blockKey) === true
    );
  };

  const isCausalDependency = (aId: string, bId: string): boolean =>
    Boolean(
      restsOnByChange.get(aId)?.has(bId) || restsOnByChange.get(bId)?.has(aId)
    );

  // Index occurrences by exact (root, path) and by root for ancestor-descendant delete checks.
  type NodeOcc = Readonly<{
    changeId: string;
    info: PendingChangeInfo;
    mark: AuthoredMark;
    node: Readonly<{ children?: readonly unknown[]; text?: unknown }>;
    path: readonly number[];
    root: string;
  }>;

  const byNodePath = new Map<string, NodeOcc[]>();

  for (const id of orderedIds) {
    const info = infos.get(id);
    if (!info) continue;
    for (const { mark, node, path, root } of book.occurrences(id)) {
      if (!isClaim(mark)) continue;
      const entry: NodeOcc = { changeId: id, info, mark, node, path, root };
      const pKey = pathKeyOf(root, path);
      const list = byNodePath.get(pKey);
      if (list) list.push(entry);
      else byNodePath.set(pKey, [entry]);
    }
  }

  type ConflictAcc = {
    authorIds: readonly [string, string];
    changeIds: readonly [string, string];
    kind: AuthoredConflictKind;
    propertyKey?: string;
    rootsAndPaths: Set<string>;
  };

  const pairs = new Map<string, ConflictAcc>();

  const recordConflict = (
    a: PendingChangeInfo,
    b: PendingChangeInfo,
    kind: AuthoredConflictKind,
    locKey: string,
    propertyKey?: string
  ) => {
    if (a.id === b.id || a.authorId === b.authorId) return;
    if (isCausalDependency(a.id, b.id)) return;

    const [first, second] = a.order < b.order ? [a, b] : [b, a];
    const pairKey = `${first.id}\u0000${second.id}`;
    const existing = pairs.get(pairKey);

    if (existing) {
      existing.rootsAndPaths.add(locKey);
      if (conflictPriority(kind) > conflictPriority(existing.kind)) {
        existing.kind = kind;
        existing.propertyKey = propertyKey;
      }
      return;
    }

    pairs.set(pairKey, {
      authorIds: Object.freeze([first.authorId, second.authorId] as const),
      changeIds: Object.freeze([first.id, second.id] as const),
      kind,
      ...(propertyKey !== undefined ? { propertyKey } : {}),
      rootsAndPaths: new Set([locKey]),
    });
  };

  // 1. Same-node cross-author comparisons.
  for (const [locKey, occs] of byNodePath) {
    if (occs.length < 2) continue;

    for (let i = 0; i < occs.length; i += 1) {
      const a = occs[i];
      for (let j = i + 1; j < occs.length; j += 1) {
        const b = occs[j];
        if (a.changeId === b.changeId || a.info.authorId === b.info.authorId) {
          continue;
        }
        if (isCausalDependency(a.changeId, b.changeId)) continue;

        const ma = a.mark;
        const mb = b.mark;

        // Paired move overlap: two authors move the exact same node.
        if (
          ma.kind === 'delete' &&
          ma.move !== undefined &&
          mb.kind === 'delete' &&
          mb.move !== undefined
        ) {
          recordConflict(a.info, b.info, 'move-overlap', locKey);
          continue;
        }

        // Concurrent unstacked format overlap: same property key with different target
        // values where neither format tag causally stacks `over` the other.
        if (ma.kind === 'format' && mb.kind === 'format') {
          if (
            ma.key === mb.key &&
            !stacksOver(ma, mb) &&
            !stacksOver(mb, ma) &&
            !jsonEqual(formatTargetValueOf(ma), formatTargetValueOf(mb))
          ) {
            recordConflict(
              a.info,
              b.info,
              ma.key === 'type' ? 'structure-overlap' : 'format-overlap',
              locKey,
              ma.key
            );
          }
          continue;
        }

        // Competing replacements on same deleted base content: neither author
        // inserted this node (excludes sequential edits on top of another
        // author's pending insertion) and both replace the struck base span.
        if (ma.kind === 'delete' && mb.kind === 'delete') {
          const nodeIsInsertedByEither = readMembers(a.node).some(
            (m) =>
              isClaim(m) &&
              m.kind === 'insert' &&
              (m.change === a.changeId || m.change === b.changeId)
          );
          if (
            !nodeIsInsertedByEither &&
            isReplacementInBlock(a.info, a.root, a.path) &&
            isReplacementInBlock(b.info, b.root, b.path)
          ) {
            recordConflict(a.info, b.info, 'content-overlap', locKey);
          }
          continue;
        }
      }
    }
  }

  // Filter by optional query (`changeId` or `groupId`) and return in canonical document order.
  let filterIds: ReadonlySet<string> | null = null;
  if (query?.changeId !== undefined) {
    filterIds = new Set([query.changeId]);
  } else if (query?.groupId !== undefined) {
    filterIds = new Set(book.members(query.groupId).map((m) => m.id));
  }

  const results: AuthoredConflict[] = [];

  for (const acc of pairs.values()) {
    if (
      filterIds &&
      !filterIds.has(acc.changeIds[0]) &&
      !filterIds.has(acc.changeIds[1])
    ) {
      continue;
    }

    results.push(
      Object.freeze({
        authorIds: acc.authorIds,
        changeIds: acc.changeIds,
        id: `conflict:${acc.changeIds[0]}:${acc.changeIds[1]}`,
        kind: acc.kind,
        ...(acc.propertyKey !== undefined
          ? { propertyKey: acc.propertyKey }
          : {}),
      })
    );
  }

  results.sort((left, right) => {
    const oL0 = infos.get(left.changeIds[0])?.order ?? 0;
    const oR0 = infos.get(right.changeIds[0])?.order ?? 0;
    if (oL0 !== oR0) return oL0 - oR0;
    const oL1 = infos.get(left.changeIds[1])?.order ?? 0;
    const oR1 = infos.get(right.changeIds[1])?.order ?? 0;

    return oL1 - oR1;
  });

  return Object.freeze(results);
};

export type ResolvedConflictBatch =
  | Readonly<{
      actions: Map<string, 'accept' | 'reject'>;
      dropped: readonly AuthoredDroppedChange[];
      kind: 'ready';
    }>
  | Readonly<{
      options: readonly AuthoredBlockResolutionOption[];
      withIds: readonly string[];
      kind: 'blocked';
    }>;

/**
 * O(|occurrences of acceptIds|) guard that skips whole-document conflict scans
 * when none of the accepted changes share a struck node with another author.
 */
export const hasPotentialEitherOrConflict = (
  book: BookView,
  acceptIds: readonly string[]
): boolean => {
  for (const id of acceptIds) {
    for (const { mark, node } of book.occurrences(id)) {
      if (mark.kind !== 'delete') continue;
      for (const member of readMembers(node)) {
        if (
          isClaim(member) &&
          member.kind === 'delete' &&
          member.author !== mark.author
        ) {
          return true;
        }
      }
    }
  }

  return false;
};

const isEitherOrConflictKind = (kind: AuthoredConflictKind): boolean =>
  kind === 'content-overlap' || kind === 'move-overlap';

/**
 * Resolves either-or cross-author conflicts across a whole decision batch before
 * invoking `decide()`:
 *
 * - Explicit dual-accept naming both sides of a conflict pair blocks with `pick-one` options.
 * - `onConflict === 'block'` blocks any accept that has an unrejected conflict partner.
 * - `onConflict === 'either-or'` (default) runs a greedy document-order independent
 *   set (handling chains `A ~ B ~ C` -> accept A, drop B, accept C), automatically
 *   rejecting competing partners in the same atomic decision step.
 */
export const resolveConflictBatch = (
  input: Readonly<{
    actions: ReadonlyMap<string, 'accept' | 'reject'>;
    conflicts: readonly AuthoredConflict[];
    explicitAcceptIds: ReadonlySet<string>;
    onConflict: AuthoredConflictPolicy;
    pendingOrder: ReadonlyMap<string, number>;
  }>
): ResolvedConflictBatch => {
  const { actions, explicitAcceptIds, onConflict, pendingOrder } = input;
  const conflicts = input.conflicts.filter((c) =>
    isEitherOrConflictKind(c.kind)
  );

  if (conflicts.length === 0) {
    return {
      actions: new Map(actions),
      dropped: Object.freeze([]),
      kind: 'ready',
    };
  }

  const adjacency = new Map<
    string,
    Array<Readonly<{ kind: AuthoredConflictKind; partner: string }>>
  >();

  for (const conflict of conflicts) {
    const [a, b] = conflict.changeIds;
    const listA = adjacency.get(a);
    if (listA) listA.push({ kind: conflict.kind, partner: b });
    else adjacency.set(a, [{ kind: conflict.kind, partner: b }]);

    const listB = adjacency.get(b);
    if (listB) listB.push({ kind: conflict.kind, partner: a });
    else adjacency.set(b, [{ kind: conflict.kind, partner: a }]);
  }

  // 1. Explicit dual-accept of two conflicting changes always blocks with `pick-one` options.
  const dualConflictPartners = new Set<string>();
  const dualPairs: AuthoredConflict[] = [];

  for (const conflict of conflicts) {
    const [a, b] = conflict.changeIds;
    if (explicitAcceptIds.has(a) && explicitAcceptIds.has(b)) {
      dualConflictPartners.add(a);
      dualConflictPartners.add(b);
      dualPairs.push(conflict);
    }
  }

  if (dualPairs.length > 0) {
    const options: AuthoredBlockResolutionOption[] = [];
    const seenWinners = new Set<string>();

    for (const conflict of dualPairs) {
      for (const winnerId of conflict.changeIds) {
        if (seenWinners.has(winnerId)) continue;
        seenWinners.add(winnerId);
        const droppedIds = (adjacency.get(winnerId) ?? []).map(
          (edge) => edge.partner
        );
        options.push(
          Object.freeze({
            droppedIds: Object.freeze([...new Set(droppedIds)]),
            kind: 'pick-one',
            winnerId,
          })
        );
      }
    }

    const sortedWith = [...dualConflictPartners].sort(
      (a, b) => (pendingOrder.get(a) ?? 0) - (pendingOrder.get(b) ?? 0)
    );

    return {
      kind: 'blocked',
      options: Object.freeze(options),
      withIds: Object.freeze(sortedWith),
    };
  }

  // 2. Collect all accepted IDs in priority order: explicit single-side accepts first
  // (in document order), then bulk (`all` / `at`) accepts in canonical document order.
  const acceptedIds = [...actions.entries()]
    .filter(([, action]) => action === 'accept')
    .map(([id]) => id)
    .sort((left, right) => {
      const leftExplicit = explicitAcceptIds.has(left) ? 0 : 1;
      const rightExplicit = explicitAcceptIds.has(right) ? 0 : 1;
      if (leftExplicit !== rightExplicit) return leftExplicit - rightExplicit;

      return (pendingOrder.get(left) ?? 0) - (pendingOrder.get(right) ?? 0);
    });

  if (acceptedIds.length === 0) {
    return {
      actions: new Map(actions),
      dropped: Object.freeze([]),
      kind: 'ready',
    };
  }

  // 3. `onConflict: 'block'`: block if any accepted change has an unrejected conflict partner.
  if (onConflict === 'block') {
    const blockers = new Set<string>();
    const options: AuthoredBlockResolutionOption[] = [];
    const seenWinners = new Set<string>();

    for (const id of acceptedIds) {
      const edges = adjacency.get(id);
      if (!edges) continue;
      for (const { partner } of edges) {
        if (actions.get(partner) === 'reject') continue;
        blockers.add(partner);
        for (const winnerId of [id, partner]) {
          if (seenWinners.has(winnerId)) continue;
          seenWinners.add(winnerId);
          const droppedIds = (adjacency.get(winnerId) ?? []).map(
            (edge) => edge.partner
          );
          options.push(
            Object.freeze({
              droppedIds: Object.freeze([...new Set(droppedIds)]),
              kind: 'pick-one',
              winnerId,
            })
          );
        }
      }
    }

    if (blockers.size > 0) {
      const sortedWith = [...blockers].sort(
        (a, b) => (pendingOrder.get(a) ?? 0) - (pendingOrder.get(b) ?? 0)
      );

      return {
        kind: 'blocked',
        options: Object.freeze(options),
        withIds: Object.freeze(sortedWith),
      };
    }

    return {
      actions: new Map(actions),
      dropped: Object.freeze([]),
      kind: 'ready',
    };
  }

  // 4. `onConflict: 'either-or'` (default): greedy document-order independent set.
  const nextActions = new Map(actions);
  const droppedMap = new Map<string, AuthoredDroppedChange>();

  for (const id of acceptedIds) {
    if (droppedMap.has(id) || nextActions.get(id) === 'reject') continue;

    const edges = adjacency.get(id);
    if (!edges) continue;

    for (const { kind, partner } of edges) {
      if (actions.get(partner) === 'reject' && !droppedMap.has(partner)) {
        // Already explicitly rejected by caller — preserve explicit reject without marking dropped.
        continue;
      }
      if (!droppedMap.has(partner)) {
        nextActions.set(partner, 'reject');
        droppedMap.set(
          partner,
          Object.freeze({
            by: id,
            id: partner,
            kind,
          })
        );
      }
    }
  }

  const dropped = [...droppedMap.values()].sort(
    (left, right) =>
      (pendingOrder.get(left.id) ?? 0) - (pendingOrder.get(right.id) ?? 0)
  );

  return {
    actions: nextActions,
    dropped: Object.freeze(dropped),
    kind: 'ready',
  };
};
