import {
  AuthoredPolicyPort,
  type Descendant,
  type Editor,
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
import { readVisibleEditorSuggestions } from '../pre-view';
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

export function resolveAuthoredDecisions(
  editor: Editor,
  authoredPlugin: unknown,
  input: AuthoredDecision | readonly AuthoredDecision[],
  intent: 'decide' | 'withdraw'
): AuthoredResult | undefined {
  const getPort = () =>
    editor.getPort(AuthoredPolicyPort) as AuthoredApi | undefined;
  const decisions = Array.isArray(input) ? input : [input];
  const port = getPort();
  if (!port) return { ids: [], status: 'unchanged' };
  if (decisions.length === 0) return { ids: [], status: 'unchanged' };
  if (editor.read.readOnly()) return { ids: [], status: 'unchanged' };

  const targetEditor = EDITOR_INTERNALS.get(editor)?.parentEditor ?? editor;
  const rawDoc = getRawDocumentValue(targetEditor);
  const visible = readVisibleEditorSuggestions(editor);

  const authInst = (
    editor.plugin as (p: unknown) => {
      readonly api?: {
        readonly changes?: (query?: AuthoredQuery) => AuthoredPage;
      };
      readonly installed: boolean;
    }
  )(authoredPlugin);

  const pendingOrder = new Map<string, number>();
  const changeGroupById = new Map<string, string>();
  const membersByGroupId = new Map<string, Set<string>>();
  const authorsByChangeId = new Map<string, Set<string>>();
  const addAuthorForChange = (cid: string, author: string | null) => {
    if (!author) return;
    let set = authorsByChangeId.get(cid);
    if (!set) {
      set = new Set();
      authorsByChangeId.set(cid, set);
    }
    set.add(author);
  };

  let orderSeq = 0;
  const recordOrder = (cid: string) => {
    if (!pendingOrder.has(cid)) {
      pendingOrder.set(cid, orderSeq);
      orderSeq += 1;
    }
  };

  if (authInst.installed && typeof authInst.api?.changes === 'function') {
    for (let cursor: string | undefined; ;) {
      const page = authInst.api.changes({ cursor, limit: 500 });
      for (const c of page.items) {
        recordOrder(c.id);
        addAuthorForChange(c.id, c.authorId);
        if (c.groupId !== undefined && c.groupId.length > 0) {
          changeGroupById.set(c.id, c.groupId);
          let members = membersByGroupId.get(c.groupId);
          if (!members) {
            members = new Set();
            membersByGroupId.set(c.groupId, members);
          }
          members.add(c.id);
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
        if (cid && gid) {
          if (!changeGroupById.has(cid)) changeGroupById.set(cid, gid);
          let members = membersByGroupId.get(gid);
          if (!members) {
            members = new Set();
            membersByGroupId.set(gid, members);
          }
          members.add(cid);
        }
      }
      if (isElementNode(node)) {
        walkIndexMarks(node.children);
      }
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
    if (s.groupId) {
      if (!changeGroupById.has(s.id)) changeGroupById.set(s.id, s.groupId);
      let members = membersByGroupId.get(s.groupId);
      if (!members) {
        members = new Set();
        membersByGroupId.set(s.groupId, members);
      }
      members.add(s.id);
    }
  }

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

  const allDecisionsFallback: Array<{
    readonly action: 'accept' | 'reject';
    readonly authorId?: string;
  }> = [];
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
      for (const cid of pendingOrder.keys()) {
        const authors = authorsByChangeId.get(cid);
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
          changeGroupById.set(c.id, c.groupId);
        }
      }
    } else if (decision.groups) {
      for (const g of decision.groups) {
        const members = membersByGroupId.get(g.id);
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
            changeGroupById.set(c.id, c.groupId);
          }
        }
        if (!page.cursor) break;
        ({ cursor } = page);
      }
    }
  }

  const makeActionForMark =
    (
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

  const uniformAuthorOf = (cid: string): string | null => {
    const set = authorsByChangeId.get(cid);
    if (!set || set.size !== 1) return null;
    return [...set][0] ?? null;
  };

  const expandActionsWithBlocker = (
    map: Map<string, 'accept' | 'reject'>,
    blockerId: string,
    action: 'accept' | 'reject'
  ) => {
    map.set(blockerId, action);
    const groupId = changeGroupById.get(blockerId);
    if (groupId) {
      const members = membersByGroupId.get(groupId);
      if (members) {
        for (const memberId of members) {
          if (!map.has(memberId)) map.set(memberId, action);
        }
      }
    }
  };

  let blockers = collectDecisionBlockers(
    rawDoc,
    makeActionForMark(actions),
    new Set(actions.keys()),
    pendingOrder
  );

  if (includeRelated && blockers.length > 0) {
    const distinctActions = new Set(actions.values());
    const commonAction: 'accept' | 'reject' =
      distinctActions.size === 1
        ? ([...distinctActions][0] ?? 'reject')
        : (decisions[0]?.action ?? 'reject');
    for (let hop = 0; hop < 16 && blockers.length > 0; hop += 1) {
      let addedAny = false;
      for (const blockerId of blockers) {
        if (!actions.has(blockerId)) {
          expandActionsWithBlocker(actions, blockerId, commonAction);
          addedAny = true;
        }
      }
      if (!addedAny) break;
      blockers = collectDecisionBlockers(
        rawDoc,
        makeActionForMark(actions),
        new Set(actions.keys()),
        pendingOrder
      );
    }
  } else if (anyCascade && allCascade && blockers.length > 0) {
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
          expandActionsWithBlocker(actions, bid, commonAction);
        }
        blockers = collectDecisionBlockers(
          rawDoc,
          makeActionForMark(actions),
          new Set(actions.keys()),
          pendingOrder
        );
      }
    }
  }

  if (blockers.length > 0) {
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
              expandActionsWithBlocker(candidateActions, bid, commonAction);
              addedAny = true;
            }
          }
          if (!addedAny) break;
          currentBlockers = collectDecisionBlockers(
            rawDoc,
            makeActionForMark(candidateActions),
            new Set(candidateActions.keys()),
            pendingOrder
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
      ids: initialIds,
      ...(verifiedOptions.length > 0
        ? { options: Object.freeze(verifiedOptions) }
        : {}),
      status: 'blocked',
      with: Object.freeze(blockers),
    };
  }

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
    authInst.installed &&
    typeof (
      authInst.api as {
        readonly conflicts?: () => readonly AuthoredConflict[];
      }
    )?.conflicts === 'function'
      ? (
          authInst.api as {
            readonly conflicts: () => readonly AuthoredConflict[];
          }
        ).conflicts()
      : [];
  if (activeConflicts.length > 0) {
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
          const otherGroup = changeGroupById.get(otherId);
          if (otherGroup) {
            const members = membersByGroupId.get(otherGroup);
            if (members) {
              for (const mId of members) {
                if (!actions.has(mId)) actions.set(mId, 'reject');
              }
            }
          }
          if (!seenDropped.has(otherId)) {
            seenDropped.add(otherId);
            droppedChanges.push(
              Object.freeze({
                by: cid,
                id: otherId,
                kind: conflict.kind,
              })
            );
          }
        }
      }
    }
    if (conflictBlockers.length > 0) {
      return {
        ids: initialIds,
        status: 'blocked',
        with: Object.freeze(conflictBlockers),
      };
    }
  }

  const inlineResult = decideInlineBatch(
    editor,
    makeActionForMark(actions),
    intent,
    changeGroupById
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
