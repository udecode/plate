import {
  AuthoredPolicyPort,
  type DocumentValue,
  type Editor,
  hasPlugin,
} from '../../core';
import {
  EDITOR_INTERNALS,
  getRawDocumentValue,
} from '../../core/commit-pipeline';
import { isEditorViewProposeOnly } from '../../core/view-authored-state';
import type { AuthoredApi } from '../contracts';
import {
  getAuthoredEntries,
  getMarkAuthor,
  getMarkChangeId,
} from '../node-helpers';
import { getAuthoredEditorRuntime } from '../plugin';
import type {
  AuthoredBlockResolutionOption,
  AuthoredChange,
  AuthoredConflict,
  AuthoredDecision,
  AuthoredPage,
  AuthoredQuery,
  AuthoredResult,
} from '../types';
import { firstNonEmptyString, walkDocPreOrder } from '../verdict-helpers';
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

const addToSetMap = (
  map: Map<string, Set<string>>,
  key: string,
  val: string
) => {
  let set = map.get(key);
  if (!set) {
    set = new Set();
    map.set(key, set);
  }
  set.add(val);
};

const forEachChangePage = (
  authInst: AuthoredPluginInstance,
  query: Omit<AuthoredQuery, 'cursor' | 'limit'>,
  visit: (items: readonly AuthoredChange[]) => void
) => {
  if (!authInst.installed || typeof authInst.api?.changes !== 'function') {
    return;
  }
  for (let cursor: string | undefined; ;) {
    const page = authInst.api.changes({ ...query, cursor, limit: 500 });
    visit(page.items);
    if (!page.cursor) break;
    ({ cursor } = page);
  }
};

function buildDecisionIndexes(
  rawDoc: DocumentValue,
  authInst: AuthoredPluginInstance
): DecisionIndexes {
  const pendingOrder = new Map<string, number>();
  const changeGroupById = new Map<string, string>();
  const membersByGroupId = new Map<string, Set<string>>();
  const authorsByChangeId = new Map<string, Set<string>>();
  let orderSeq = 0;

  const recordChange = (
    cid: string,
    author: string | null | undefined,
    gid: string | null | undefined,
    overwriteGroup = false
  ) => {
    if (!pendingOrder.has(cid)) {
      pendingOrder.set(cid, orderSeq);
      orderSeq += 1;
    }
    if (author) addToSetMap(authorsByChangeId, cid, author);
    if (gid) {
      if (overwriteGroup || !changeGroupById.has(cid)) {
        changeGroupById.set(cid, gid);
      }
      addToSetMap(membersByGroupId, gid, cid);
    }
  };

  forEachChangePage(authInst, {}, (items) => {
    for (const c of items) {
      recordChange(c.id, c.authorId, firstNonEmptyString(c.groupId), true);
    }
  });
  walkDocPreOrder(rawDoc, (node) => {
    for (const m of getAuthoredEntries(node)) {
      const cid = getMarkChangeId(m);
      if (cid) {
        recordChange(cid, getMarkAuthor(m), firstNonEmptyString(m.groupId));
      }
    }
  });

  return { authorsByChangeId, changeGroupById, membersByGroupId, pendingOrder };
}

function collectTargetActions(
  decisions: readonly AuthoredDecision[],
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
  const addChanges = (
    items: ReadonlyArray<{ readonly groupId?: string; readonly id: string }>,
    action: 'accept' | 'reject'
  ) => {
    for (const c of items) {
      addTargetId(c.id, action);
      const gid = firstNonEmptyString(c.groupId);
      if (gid) indexes.changeGroupById.set(c.id, gid);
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
    if ('cascade' in decision && decision.cascade === true) anyCascade = true;
    else allCascade = false;

    if (decision.all) {
      allDecisionsFallback.push({
        action: decision.action,
        authorId: decision.authorId,
      });
      for (const cid of indexes.pendingOrder.keys()) {
        if (
          !decision.authorId ||
          indexes.authorsByChangeId.get(cid)?.has(decision.authorId)
        ) {
          addTargetId(cid, decision.action);
        }
      }
    } else if (decision.changes) {
      addChanges(decision.changes, decision.action);
    } else if (decision.groups) {
      for (const g of decision.groups) {
        for (const memberId of indexes.membersByGroupId.get(g.id) ?? []) {
          addTargetId(memberId, decision.action);
        }
        addTargetId(g.id, decision.action);
      }
    } else if ('at' in decision && decision.at !== undefined) {
      forEachChangePage(
        authInst,
        { at: decision.at, authorId: decision.authorId },
        (items) => addChanges(items, decision.action)
      );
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
      for (const key of [
        firstNonEmptyString(m.change),
        firstNonEmptyString(m.id),
        firstNonEmptyString(m.groupId),
      ]) {
        if (key && map.has(key)) return map.get(key) ?? null;
      }
      if (allDecisionsFallback.length > 0) {
        const markAuthor = getMarkAuthor(m);
        for (let i = allDecisionsFallback.length - 1; i >= 0; i -= 1) {
          const entry = allDecisionsFallback[i];
          if (entry && (!entry.authorId || markAuthor === entry.authorId)) {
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
  for (const memberId of indexes.membersByGroupId.get(groupId) ?? []) {
    if (!map.has(memberId)) map.set(memberId, action);
  }
}

function expandBlockerChain(
  rawDoc: DocumentValue,
  indexes: DecisionIndexes,
  map: Map<string, 'accept' | 'reject'>,
  initialBlockers: readonly string[],
  action: 'accept' | 'reject',
  makeActionForMark: ReturnType<typeof createActionForMark>,
  requireAll?: (bid: string) => boolean
): readonly string[] {
  let blockers = initialBlockers;
  for (let hop = 0; hop < 16 && blockers.length > 0; hop += 1) {
    if (requireAll && !blockers.every(requireAll)) break;
    let addedAny = false;
    for (const bid of blockers) {
      if (!map.has(bid)) {
        expandActionsWithBlocker(indexes, map, bid, action);
        addedAny = true;
      }
    }
    if (!addedAny) break;
    blockers = collectDecisionBlockers(
      rawDoc,
      makeActionForMark(map),
      new Set(map.keys()),
      indexes.pendingOrder
    );
  }
  return blockers;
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
    return set?.size === 1 ? ([...set][0] ?? null) : null;
  };

  let blockers = collectDecisionBlockers(
    rawDoc,
    makeActionForMark(actions),
    new Set(actions.keys()),
    indexes.pendingOrder
  );
  const distinctActions = new Set(actions.values());
  const singleAction =
    distinctActions.size === 1 ? [...distinctActions][0] : undefined;

  if (options.includeRelated && blockers.length > 0) {
    blockers = expandBlockerChain(
      rawDoc,
      indexes,
      actions,
      blockers,
      singleAction ?? decisions[0]?.action ?? 'reject',
      makeActionForMark
    );
  } else if (
    options.anyCascade &&
    options.allCascade &&
    blockers.length > 0 &&
    singleAction
  ) {
    const authors = new Set([...actions.keys()].map(uniformAuthorOf));
    const commonAuthor = authors.size === 1 ? [...authors][0] : null;
    if (commonAuthor) {
      blockers = expandBlockerChain(
        rawDoc,
        indexes,
        actions,
        blockers,
        singleAction,
        makeActionForMark,
        (bid) => !actions.has(bid) && uniformAuthorOf(bid) === commonAuthor
      );
    }
  }

  if (blockers.length === 0) return null;

  const verifiedOptions: AuthoredBlockResolutionOption[] = [];
  if (singleAction) {
    const candidateActions = new Map(actions);
    const remaining = expandBlockerChain(
      rawDoc,
      indexes,
      candidateActions,
      blockers,
      singleAction,
      makeActionForMark
    );
    if (remaining.length === 0) {
      verifiedOptions.push(
        Object.freeze({
          decisions: Object.freeze([
            Object.freeze({
              action: singleAction,
              ids: Object.freeze([...candidateActions.keys()]),
            }),
          ]),
          kind: 'together',
        })
      );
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
  if (indexes.pendingOrder.size < 2) return { droppedChanges };
  let hasAccept = false;
  for (const act of actions.values()) {
    if (act === 'accept') {
      hasAccept = true;
      break;
    }
  }
  if (!hasAccept) return { droppedChanges };
  const activeConflicts =
    authInst.installed && typeof authInst.api?.conflicts === 'function'
      ? authInst.api.conflicts()
      : [];
  if (activeConflicts.length === 0) return { droppedChanges };

  const seenDropped = new Set<string>();
  const blockOnConflict = decisions.some(
    (d) =>
      'onConflict' in d &&
      (d as { readonly onConflict?: unknown }).onConflict === 'block'
  );
  const conflictBlockers: string[] = [];
  for (const [cid, act] of [...actions.entries()]) {
    if (act !== 'accept') continue;
    for (const conflict of activeConflicts) {
      const [c0, c1] = conflict.changeIds;
      const otherId = c0 === cid ? c1 : c1 === cid ? c0 : null;
      if (!otherId || actions.has(otherId)) continue;
      if (blockOnConflict) {
        if (!conflictBlockers.includes(otherId)) conflictBlockers.push(otherId);
      } else {
        expandActionsWithBlocker(indexes, actions, otherId, 'reject');
        if (!seenDropped.has(otherId)) {
          seenDropped.add(otherId);
          droppedChanges.push(
            Object.freeze({ by: cid, id: otherId, kind: conflict.kind })
          );
        }
      }
    }
  }
  return conflictBlockers.length > 0
    ? {
        blockedResult: {
          ids: [...initialIds],
          status: 'blocked',
          with: Object.freeze(conflictBlockers),
        },
        droppedChanges,
      }
    : { droppedChanges };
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
  const proposeOnly = isEditorViewProposeOnly(editor);
  if (proposeOnly && intent === 'decide') {
    return { ids: [], status: 'unchanged' };
  }
  let proposeOnlyAuthor: string | undefined;
  if (proposeOnly) {
    const scopes = EDITOR_INTERNALS.get(editor)?.getViewScopeChain?.();
    for (let i = (scopes?.length ?? 0) - 1; i >= 0; i -= 1) {
      const uid = scopes?.[i]?.userId;
      if (typeof uid === 'string' && uid.length > 0) {
        proposeOnlyAuthor = uid;
        break;
      }
    }
    proposeOnlyAuthor ??= editor.userId;
    if (!proposeOnlyAuthor) {
      return { ids: [], status: 'unchanged' };
    }
  }

  const targetEditor = EDITOR_INTERNALS.get(editor)?.parentEditor ?? editor;
  const rawDoc = getRawDocumentValue(targetEditor);
  const authInst: AuthoredPluginInstance = {
    api: getAuthoredEditorRuntime(editor),
    installed: hasPlugin(editor, 'authored'),
  };

  const indexes = buildDecisionIndexes(rawDoc, authInst);
  const {
    actions,
    allCascade,
    allDecisionsFallback,
    anyCascade,
    includeRelated,
    initialIds,
  } = collectTargetActions(decisions, indexes, authInst);

  if (proposeOnly && proposeOnlyAuthor) {
    for (const cid of [...actions.keys()]) {
      const authors = indexes.authorsByChangeId.get(cid);
      if (!authors || authors.size !== 1 || !authors.has(proposeOnlyAuthor)) {
        actions.delete(cid);
      }
    }
    if (actions.size === 0 && allDecisionsFallback.length === 0) {
      return { ids: [], status: 'unchanged' };
    }
  }

  const baseActionForMark = createActionForMark(allDecisionsFallback);
  const makeActionForMark = (
    actionMap: ReadonlyMap<string, 'accept' | 'reject'>
  ) => {
    const fn = baseActionForMark(actionMap);
    if (!proposeOnly || !proposeOnlyAuthor) return fn;
    return (mark: Record<string, unknown>) =>
      getMarkAuthor(mark) === proposeOnlyAuthor ? fn(mark) : null;
  };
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
