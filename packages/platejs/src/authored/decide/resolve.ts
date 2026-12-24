import {
  AuthoredPolicyPort,
  type Descendant,
  type DocumentValue,
  type Editor,
  hasPlugin,
  isElementNode,
  isSafeObjectKey,
} from '../../core';
import {
  EDITOR_INTERNALS,
  getRawDocumentValue,
} from '../../core/commit-pipeline';
import type { AuthoredApi } from '../contracts';
import {
  getAuthoredEntries,
  getMarkAuthor,
  getMarkChangeId,
} from '../node-helpers';
import { getAuthoredEditorRuntime } from '../plugin';
import { readVisibleEditorSuggestions } from '../pre-view';
import type { SuggestionRecord } from '../projection';
import type {
  AuthoredBlockResolutionOption,
  AuthoredConflict,
  AuthoredDecision,
  AuthoredOutcome,
  AuthoredPage,
  AuthoredQuery,
  AuthoredResult,
} from '../types';
import { recordAuthoredOutcome } from '../view-state';
import { collectDecisionBlockers } from './blockers';
import { decideInlineBatch } from './inline-batch';

type AuthoredPluginInstance = {
  readonly api?: {
    readonly changes?: (query?: AuthoredQuery) => AuthoredPage;
    readonly conflicts?: () => readonly AuthoredConflict[];
  };
  readonly installed: boolean;
};

type DecisionIndexes = {
  readonly authorsByChangeId: Map<string, Set<string>>;
  readonly changeGroupById: Map<string, string>;
  readonly membersByGroupId: Map<string, Set<string>>;
  readonly pendingOrder: Map<string, number>;
};

type AllDecisionFallback = {
  readonly action: 'accept' | 'reject';
  readonly authorId?: string;
};

function buildDecisionIndexes(
  rawDoc: DocumentValue,
  visible: readonly SuggestionRecord[],
  authInst: AuthoredPluginInstance
): DecisionIndexes {
  const pendingOrder = new Map<string, number>();
  const changeGroupById = new Map<string, string>();
  const membersByGroupId = new Map<string, Set<string>>();
  const authorsByChangeId = new Map<string, Set<string>>();
  let orderSeq = 0;

  const addAuthorForChange = (cid: string, author: string | null) => {
    if (!author) return;
    let set = authorsByChangeId.get(cid);
    if (!set) {
      set = new Set();
      authorsByChangeId.set(cid, set);
    }
    set.add(author);
  };
  const recordOrder = (cid: string) => {
    if (!pendingOrder.has(cid)) {
      pendingOrder.set(cid, orderSeq);
      orderSeq += 1;
    }
  };
  const recordGroupMember = (cid: string, gid: string, overwrite: boolean) => {
    if (overwrite || !changeGroupById.has(cid)) {
      changeGroupById.set(cid, gid);
    }
    let members = membersByGroupId.get(gid);
    if (!members) {
      members = new Set();
      membersByGroupId.set(gid, members);
    }
    members.add(cid);
  };

  if (authInst.installed && typeof authInst.api?.changes === 'function') {
    for (let cursor: string | undefined; ;) {
      const page = authInst.api.changes({ cursor, limit: 500 });
      for (const c of page.items) {
        recordOrder(c.id);
        addAuthorForChange(c.id, c.authorId);
        if (c.groupId !== undefined && c.groupId.length > 0) {
          recordGroupMember(c.id, c.groupId, true);
        }
      }
      if (!page.cursor) break;
      ({ cursor } = page);
    }
  }

  const walkIndexMarks = (nodes: readonly Descendant[]) => {
    for (const node of nodes) {
      for (const m of getAuthoredEntries(node)) {
        const cid = getMarkChangeId(m);
        if (cid) {
          recordOrder(cid);
          addAuthorForChange(cid, getMarkAuthor(m));
        }
        const gid =
          typeof m.groupId === 'string' && m.groupId.length > 0
            ? m.groupId
            : null;
        if (cid && gid) recordGroupMember(cid, gid, false);
      }
      if (isElementNode(node)) walkIndexMarks(node.children);
    }
  };
  walkIndexMarks(rawDoc.children);
  if (rawDoc.roots) {
    for (const rk of Object.keys(rawDoc.roots)) {
      if (isSafeObjectKey(rk) && Object.hasOwn(rawDoc.roots, rk)) {
        walkIndexMarks(rawDoc.roots[rk] ?? []);
      }
    }
  }
  for (const s of visible) {
    recordOrder(s.id);
    addAuthorForChange(s.id, s.authorId ?? null);
    if (s.groupId) recordGroupMember(s.id, s.groupId, false);
  }

  return {
    authorsByChangeId,
    changeGroupById,
    membersByGroupId,
    pendingOrder,
  };
}

function collectTargetActions(
  decisions: readonly AuthoredDecision[],
  visible: readonly SuggestionRecord[],
  indexes: DecisionIndexes,
  authInst: AuthoredPluginInstance
) {
  const actions = new Map<string, 'accept' | 'reject'>();
  const initialIds: string[] = [];
  const seenInitial = new Set<string>();
  const addTargetId = (id: string, action: 'accept' | 'reject') => {
    actions.set(id, action);
    if (!seenInitial.has(id)) {
      seenInitial.add(id);
      initialIds.push(id);
    }
  };

  const allDecisionsFallback: AllDecisionFallback[] = [];
  let includeRelated = false;
  let anyCascade = false;
  let allCascade = true;

  for (const decision of decisions) {
    if (
      'related' in decision &&
      (decision as { readonly related?: unknown }).related === 'include'
    ) {
      includeRelated = true;
    }
    if ('cascade' in decision && decision.cascade === true) {
      anyCascade = true;
    } else {
      allCascade = false;
    }

    if (decision.all) {
      allDecisionsFallback.push({
        action: decision.action,
        authorId: decision.authorId,
      });
      for (const s of visible) {
        if (!decision.authorId || s.authorId === decision.authorId) {
          addTargetId(s.id, decision.action);
        }
      }
      for (const cid of indexes.pendingOrder.keys()) {
        const authors = indexes.authorsByChangeId.get(cid);
        if (
          !decision.authorId ||
          (authors !== undefined && authors.has(decision.authorId))
        ) {
          addTargetId(cid, decision.action);
        }
      }
    } else if (decision.changes) {
      for (const c of decision.changes) {
        addTargetId(c.id, decision.action);
        if (c.groupId !== undefined && c.groupId.length > 0) {
          indexes.changeGroupById.set(c.id, c.groupId);
        }
      }
    } else if (decision.groups) {
      for (const g of decision.groups) {
        const members = indexes.membersByGroupId.get(g.id);
        if (members && members.size > 0) {
          for (const memberId of members) {
            addTargetId(memberId, decision.action);
          }
        }
        addTargetId(g.id, decision.action);
      }
    } else if (
      'at' in decision &&
      decision.at !== undefined &&
      authInst.installed &&
      typeof authInst.api?.changes === 'function'
    ) {
      for (let cursor: string | undefined; ;) {
        const page = authInst.api.changes({
          at: decision.at,
          authorId: decision.authorId,
          cursor,
          limit: 500,
        });
        for (const c of page.items) {
          addTargetId(c.id, decision.action);
          if (c.groupId !== undefined && c.groupId.length > 0) {
            indexes.changeGroupById.set(c.id, c.groupId);
          }
        }
        if (!page.cursor) break;
        ({ cursor } = page);
      }
    }
  }

  return {
    actions,
    allCascade,
    allDecisionsFallback,
    anyCascade,
    includeRelated,
    initialIds,
  };
}

function createActionForMark(
  allDecisionsFallback: readonly AllDecisionFallback[]
) {
  return (
    map: ReadonlyMap<string, 'accept' | 'reject'>
  ): ((mark: Record<string, unknown>) => 'accept' | 'reject' | null) =>
    (m) => {
      const change =
        typeof m.change === 'string' && m.change.length > 0 ? m.change : null;
      if (change && map.has(change)) return map.get(change) ?? null;
      const id = typeof m.id === 'string' && m.id.length > 0 ? m.id : null;
      if (id && map.has(id)) return map.get(id) ?? null;
      const groupId =
        typeof m.groupId === 'string' && m.groupId.length > 0
          ? m.groupId
          : null;
      if (groupId && map.has(groupId)) return map.get(groupId) ?? null;
      if (allDecisionsFallback.length > 0) {
        const markAuthor = getMarkAuthor(m);
        for (let i = allDecisionsFallback.length - 1; i >= 0; i -= 1) {
          const entry = allDecisionsFallback[i];
          if (!entry) continue;
          if (!entry.authorId || markAuthor === entry.authorId) {
            return entry.action;
          }
        }
      }
      return null;
    };
}

function expandActionsWithBlocker(
  indexes: DecisionIndexes,
  map: Map<string, 'accept' | 'reject'>,
  blockerId: string,
  action: 'accept' | 'reject'
): void {
  map.set(blockerId, action);
  const groupId = indexes.changeGroupById.get(blockerId);
  if (!groupId) return;
  const members = indexes.membersByGroupId.get(groupId);
  if (!members) return;
  for (const memberId of members) {
    if (!map.has(memberId)) map.set(memberId, action);
  }
}

function resolveBlockersOrCascade(
  rawDoc: DocumentValue,
  decisions: readonly AuthoredDecision[],
  actions: Map<string, 'accept' | 'reject'>,
  initialIds: readonly string[],
  indexes: DecisionIndexes,
  options: {
    readonly allCascade: boolean;
    readonly anyCascade: boolean;
    readonly includeRelated: boolean;
  },
  makeActionForMark: ReturnType<typeof createActionForMark>
): AuthoredResult | null {
  const uniformAuthorOf = (cid: string): string | null => {
    const set = indexes.authorsByChangeId.get(cid);
    if (!set || set.size !== 1) return null;
    return [...set][0] ?? null;
  };

  let blockers = collectDecisionBlockers(
    rawDoc,
    makeActionForMark(actions),
    new Set(actions.keys()),
    indexes.pendingOrder
  );

  if (options.includeRelated && blockers.length > 0) {
    const distinctActions = new Set(actions.values());
    const commonAction: 'accept' | 'reject' =
      distinctActions.size === 1
        ? ([...distinctActions][0] ?? 'reject')
        : (decisions[0]?.action ?? 'reject');
    for (let hop = 0; hop < 16 && blockers.length > 0; hop += 1) {
      let addedAny = false;
      for (const blockerId of blockers) {
        if (!actions.has(blockerId)) {
          expandActionsWithBlocker(indexes, actions, blockerId, commonAction);
          addedAny = true;
        }
      }
      if (!addedAny) break;
      blockers = collectDecisionBlockers(
        rawDoc,
        makeActionForMark(actions),
        new Set(actions.keys()),
        indexes.pendingOrder
      );
    }
  } else if (options.anyCascade && options.allCascade && blockers.length > 0) {
    let commonAction: 'accept' | 'reject' | undefined;
    let commonAuthor: string | undefined;
    let eligible = true;
    for (const [cid, act] of actions) {
      const author = uniformAuthorOf(cid);
      if (
        author === null ||
        (commonAuthor !== undefined && commonAuthor !== author) ||
        (commonAction !== undefined && commonAction !== act)
      ) {
        eligible = false;
        break;
      }
      commonAuthor = author;
      commonAction = act;
    }
    if (eligible && commonAuthor !== undefined && commonAction !== undefined) {
      for (let hop = 0; hop < 16 && blockers.length > 0; hop += 1) {
        const canCascade = blockers.every(
          (bid) => !actions.has(bid) && uniformAuthorOf(bid) === commonAuthor
        );
        if (!canCascade) break;
        for (const bid of blockers) {
          expandActionsWithBlocker(indexes, actions, bid, commonAction);
        }
        blockers = collectDecisionBlockers(
          rawDoc,
          makeActionForMark(actions),
          new Set(actions.keys()),
          indexes.pendingOrder
        );
      }
    }
  }

  if (blockers.length === 0) return null;

  const verifiedOptions: AuthoredBlockResolutionOption[] = [];
  const distinctActions = new Set(actions.values());
  if (distinctActions.size === 1) {
    const commonAction = [...distinctActions][0];
    if (commonAction) {
      const candidateActions = new Map(actions);
      let currentBlockers = blockers;
      for (let hop = 0; hop < 16 && currentBlockers.length > 0; hop += 1) {
        let addedAny = false;
        for (const bid of currentBlockers) {
          if (!candidateActions.has(bid)) {
            expandActionsWithBlocker(
              indexes,
              candidateActions,
              bid,
              commonAction
            );
            addedAny = true;
          }
        }
        if (!addedAny) break;
        currentBlockers = collectDecisionBlockers(
          rawDoc,
          makeActionForMark(candidateActions),
          new Set(candidateActions.keys()),
          indexes.pendingOrder
        );
      }
      if (currentBlockers.length === 0) {
        verifiedOptions.push(
          Object.freeze({
            decisions: Object.freeze([
              Object.freeze({
                action: commonAction,
                ids: Object.freeze([...candidateActions.keys()]),
              }),
            ]),
            kind: 'together',
          })
        );
      }
    }
  }

  return {
    ids: [...initialIds],
    ...(verifiedOptions.length > 0
      ? { options: Object.freeze(verifiedOptions) }
      : {}),
    status: 'blocked',
    with: Object.freeze(blockers),
  };
}

function applyDecisionConflicts(
  decisions: readonly AuthoredDecision[],
  actions: Map<string, 'accept' | 'reject'>,
  initialIds: readonly string[],
  indexes: DecisionIndexes,
  authInst: AuthoredPluginInstance
): {
  readonly blockedResult?: AuthoredResult;
  readonly droppedChanges: ReadonlyArray<{
    readonly by: string;
    readonly id: string;
    readonly kind: AuthoredConflict['kind'];
  }>;
} {
  const droppedChanges: Array<{
    readonly by: string;
    readonly id: string;
    readonly kind: AuthoredConflict['kind'];
  }> = [];
  const seenDropped = new Set<string>();
  const conflictPolicy = decisions.some(
    (d) =>
      'onConflict' in d &&
      (d as { readonly onConflict?: unknown }).onConflict === 'block'
  )
    ? 'block'
    : 'either-or';
  const activeConflicts =
    authInst.installed && typeof authInst.api?.conflicts === 'function'
      ? authInst.api.conflicts()
      : [];
  if (activeConflicts.length === 0) return { droppedChanges };

  const conflictBlockers: string[] = [];
  for (const [cid, act] of [...actions.entries()]) {
    if (act !== 'accept') continue;
    for (const conflict of activeConflicts) {
      const [c0, c1] = conflict.changeIds;
      const otherId = c0 === cid ? c1 : c1 === cid ? c0 : null;
      if (!otherId || actions.has(otherId)) continue;
      if (conflictPolicy === 'block') {
        if (!conflictBlockers.includes(otherId)) {
          conflictBlockers.push(otherId);
        }
      } else {
        actions.set(otherId, 'reject');
        const otherGroup = indexes.changeGroupById.get(otherId);
        if (otherGroup) {
          const members = indexes.membersByGroupId.get(otherGroup);
          if (members) {
            for (const mId of members) {
              if (!actions.has(mId)) actions.set(mId, 'reject');
            }
          }
        }
        if (!seenDropped.has(otherId)) {
          seenDropped.add(otherId);
          droppedChanges.push(
            Object.freeze({ by: cid, id: otherId, kind: conflict.kind })
          );
        }
      }
    }
  }
  if (conflictBlockers.length > 0) {
    return {
      blockedResult: {
        ids: [...initialIds],
        status: 'blocked',
        with: Object.freeze(conflictBlockers),
      },
      droppedChanges,
    };
  }
  return { droppedChanges };
}

export function resolveAuthoredDecisions(
  editor: Editor,
  authoredPlugin: unknown,
  input: AuthoredDecision | readonly AuthoredDecision[],
  intent: 'decide' | 'withdraw'
): AuthoredResult | undefined {
  const decisions = Array.isArray(input) ? input : [input];
  const port = editor.getPort(AuthoredPolicyPort) as AuthoredApi | undefined;
  if (!port || decisions.length === 0 || editor.state.readOnly) {
    return { ids: [], status: 'unchanged' };
  }

  const targetEditor = EDITOR_INTERNALS.get(editor)?.parentEditor ?? editor;
  const rawDoc = getRawDocumentValue(targetEditor);
  const visible = readVisibleEditorSuggestions(editor);
  const authInst: AuthoredPluginInstance = {
    api: getAuthoredEditorRuntime(editor),
    installed: hasPlugin(editor, 'authored'),
  };

  const indexes = buildDecisionIndexes(rawDoc, visible, authInst);
  const {
    actions,
    allCascade,
    allDecisionsFallback,
    anyCascade,
    includeRelated,
    initialIds,
  } = collectTargetActions(decisions, visible, indexes, authInst);

  const makeActionForMark = createActionForMark(allDecisionsFallback);
  const blocked = resolveBlockersOrCascade(
    rawDoc,
    decisions,
    actions,
    initialIds,
    indexes,
    { allCascade, anyCascade, includeRelated },
    makeActionForMark
  );
  if (blocked) return blocked;

  const applied: string[] = [];
  const seenAppliedIds = new Set<string>();
  const pushApplied = (id: string) => {
    if (!seenAppliedIds.has(id)) {
      seenAppliedIds.add(id);
      applied.push(id);
    }
  };

  for (const s of visible) {
    const act =
      actions.get(s.id) ??
      (s.groupId ? actions.get(s.groupId) : undefined) ??
      null;
    if (!act) continue;
    const ok =
      act === 'accept'
        ? port.acceptSuggestion(s.id)
        : port.rejectSuggestion(s.id);
    if (ok) {
      pushApplied(s.id);
      const outcome: AuthoredOutcome =
        act === 'accept' ? 'accepted' : 'rejected';
      recordAuthoredOutcome(editor, s.id, outcome);
      recordAuthoredOutcome(editor, s.groupId, outcome);
    }
  }

  const { blockedResult, droppedChanges } = applyDecisionConflicts(
    decisions,
    actions,
    initialIds,
    indexes,
    authInst
  );
  if (blockedResult) return blockedResult;

  const inlineResult = decideInlineBatch(
    editor,
    makeActionForMark(actions),
    intent,
    indexes.changeGroupById
  );
  if (inlineResult.refused && !applied.length) return undefined;
  for (const id of inlineResult.appliedIds) {
    pushApplied(id);
    const outcome =
      inlineResult.outcomeById.get(id) ??
      (actions.get(id) === 'accept' ? 'accepted' : 'rejected');
    recordAuthoredOutcome(editor, id, outcome);
  }

  return applied.length > 0
    ? {
        ...(droppedChanges.length > 0
          ? { dropped: Object.freeze(droppedChanges) }
          : {}),
        ids: applied,
        status: 'applied',
      }
    : { ids: [], status: 'unchanged' };
}
