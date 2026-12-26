import {
  type CapabilitySlot,
  contributionFacet,
  type Descendant,
  type DocumentValue,
  facet,
  getNodeAtDoc,
  isElementNode,
  type Path,
  type Selection,
} from '../../core';
import { normalizeRoot } from '../../core/step-validate';
import {
  isTrustedEditorInit,
  isTrustedRemoteActive,
} from '../../core/trusted-remote';
import {
  type AuthoredApi,
  type AuthoredState,
  GRID_DELETED_MESSAGE,
  GRID_PENDING_MESSAGE,
  GRID_UNSUPPORTED_MESSAGE,
} from '../contracts';
import { conflictsWithGridEdit } from '../grid-conflicts';
import {
  getAuthoredEntries,
  isPathPrefix,
  isStruckNode,
  isTableElement,
} from '../node-helpers';
import {
  hasAnyRecordSuggestions,
  isLockPropOnlySetProps,
} from '../verdict-helpers';
import {
  type AuthoredSession,
  effectiveMode,
  emitGridRefusalOnSession,
  emitRefusal,
  getHostEditor,
  isPreviewViewActive,
  isTargetLocked,
} from './session';

type AuthoredSessionHooks = ReturnType<
  CapabilitySlot<AuthoredState, AuthoredApi>['createSessionState']
>;
type BeforeCommitDraft = Parameters<
  NonNullable<AuthoredSessionHooks['beforeCommit']>
>[0];

const BYPASS_ORIGINS = new Set<string | undefined>([
  'authored:accept',
  'authored:reject',
  'authored:rewind',
  'history:redo',
  'history:undo',
  'read:invalidate',
]);

export function handleBeforeCommit(
  session: AuthoredSession,
  draft: BeforeCommitDraft
): ReturnType<NonNullable<AuthoredSessionHooks['beforeCommit']>> {
  const { origin } = draft.meta;
  if (origin === 'editor:init' && isTrustedEditorInit(session.host)) {
    return { allow: true };
  }
  const isTrustedRemote =
    origin === 'sync:remote' && isTrustedRemoteActive(session.host);
  const isTrustedRemap = session.inInternalRemap && origin === 'authored:remap';
  if (!isTrustedRemote && !isTrustedRemap && origin !== 'read:invalidate') {
    for (const step of draft.steps) {
      if (
        step.kind !== 'recordOp' ||
        step.collection !== 'suggestions' ||
        session.trustedRemapSteps.has(step)
      ) {
        continue;
      }
      for (const rec of [
        step.next,
        draft.before.records?.suggestions?.[step.id],
      ]) {
        if (
          rec &&
          typeof rec === 'object' &&
          !Array.isArray(rec) &&
          Array.isArray((rec as { readonly path?: unknown }).path)
        ) {
          const sugPath = (rec as { readonly path: Path }).path;
          const sugRoot =
            typeof (rec as { readonly root?: unknown }).root === 'string'
              ? (rec as { readonly root: string }).root
              : undefined;
          if (isTargetLocked(session, sugPath, sugRoot)) {
            return { allow: false, reason: 'block-locked' };
          }
        }
      }
    }
  }
  if (session.txRefusedAbort) {
    return { allow: false, reason: 'authored-refusal' };
  }
  if (session.txCellSpanExpanded && !session.txGridInsertedInTx) {
    return emitGridRefusalOnSession(session, GRID_UNSUPPORTED_MESSAGE);
  }
  const isCollaborationTag =
    session.txCollaborationBypass ||
    Boolean(
      (
        draft.meta as { readonly tags?: readonly string[] } | undefined
      )?.tags?.includes('collaboration')
    );
  if (
    !isTrustedRemote &&
    !isTrustedRemap &&
    !isCollaborationTag &&
    session.decidingDepth === 0 &&
    (origin === 'input:deleteBackward' || origin === 'input:deleteForward') &&
    draft.steps.length > 0 &&
    draft.steps.every((s) => s.kind === 'setSelection')
  ) {
    const lastStep = draft.steps.at(-1) as {
      readonly next?: Selection | null;
      readonly prev?: Selection | null;
    };
    const nextSel = lastStep?.next;
    const prevSel = lastStep?.prev;
    if (nextSel?.kind === 'text') {
      const nextRoot = normalizeRoot(nextSel.root);
      let struckTablePath: Path | null = null;
      for (let len = 1; len <= nextSel.anchor.path.length; len += 1) {
        const p = nextSel.anchor.path.slice(0, len);
        const n = getNodeAtDoc(draft.before, p, nextRoot);
        if (isTableElement(n) && isStruckNode(n)) {
          struckTablePath = p;
          break;
        }
      }
      if (
        struckTablePath &&
        !(
          prevSel?.kind === 'text' &&
          normalizeRoot(prevSel.root) === nextRoot &&
          isPathPrefix(struckTablePath, prevSel.anchor.path)
        )
      ) {
        return emitGridRefusalOnSession(session, GRID_DELETED_MESSAGE);
      }
    }
  }
  if (origin === 'normalize:trailingBlock') {
    const lastBefore = draft.before.children.at(-1);
    if (
      lastBefore &&
      getAuthoredEntries(lastBefore).some((m) => m.kind === 'insert') &&
      draft.steps.length > 0 &&
      draft.steps.every(
        (s) =>
          s.kind === 'spliceChildren' &&
          s.path.length === 0 &&
          s.removed.length === 0 &&
          s.index === draft.before.children.length
      )
    ) {
      return { allow: false, reason: 'authored-trailing-block' };
    }
  }
  const isBypassed =
    isTrustedRemote ||
    isTrustedRemap ||
    isCollaborationTag ||
    session.decidingDepth > 0 ||
    BYPASS_ORIGINS.has(origin);
  if (isPreviewViewActive(session)) {
    return isBypassed || draft.steps.every((s) => s.kind === 'setSelection')
      ? { allow: true }
      : { allow: false, reason: 'authored-preview-read-only' };
  }
  if (isBypassed) return { allow: true };
  if (effectiveMode(session) !== 'suggesting') {
    if (
      !session.allowInternalDecide &&
      !session.allowInternalInlineAuthored &&
      (session.sessionHasInlineAuthored !== false ||
        hasAnyRecordSuggestions(draft.before)) &&
      conflictsWithGridEdit(draft.before, draft.steps)
    ) {
      return emitGridRefusalOnSession(session, GRID_PENDING_MESSAGE);
    }
    return { allow: true };
  }
  if (
    draft.steps.every(
      (s) => s.kind === 'setSelection' || isLockPropOnlySetProps(s)
    )
  ) {
    return { allow: true };
  }
  if (session.options.vetoes !== false && !session.allowInternalDecide) {
    const hostEditor = getHostEditor(session);
    type VetoFn = (
      element: Readonly<Record<string, unknown>>,
      touch: 'boundary' | 'content' | 'inside' | 'properties' | 'whole'
    ) => string | null;
    const vetoes: VetoFn[] = hostEditor
      ? facet(hostEditor, contributionFacet)
          .filter(
            (item): item is typeof item & { readonly value: VetoFn } =>
              item.id === 'authored.veto' && typeof item.value === 'function'
          )
          .map((item) => item.value)
      : [];
    if (vetoes.length > 0) {
      const vetoReasons = new Set<string>();
      const checkEl = (
        el: Descendant | null | undefined,
        touch: 'boundary' | 'content' | 'inside' | 'properties' | 'whole'
      ): void => {
        if (!isElementNode(el)) return;
        for (const vetoFn of vetoes) {
          const res = vetoFn(el, touch);
          if (typeof res === 'string' && res.length > 0) vetoReasons.add(res);
        }
      };
      const checkSubtree = (
        list: readonly Descendant[],
        touch: 'inside' | 'whole'
      ): void => {
        for (const item of list) {
          if (!isElementNode(item)) continue;
          checkEl(item, touch);
          if (item.children.length > 0) checkSubtree(item.children, 'inside');
        }
      };
      const checkAncestors = (
        doc: DocumentValue,
        path: Path,
        root: string | undefined
      ): void => {
        for (let len = 1; len < path.length; len += 1) {
          checkEl(getNodeAtDoc(doc, path.slice(0, len), root), 'content');
        }
      };
      for (const step of draft.steps) {
        if (step.kind === 'setSelection' || step.kind === 'recordOp') continue;
        if (step.kind === 'setProps') {
          checkEl(
            getNodeAtDoc(draft.before, step.path, step.root),
            'properties'
          );
          checkEl(
            getNodeAtDoc(draft.after, step.path, step.root),
            'properties'
          );
          checkAncestors(draft.before, step.path, step.root);
        } else if (step.kind === 'spliceText' || step.kind === 'setLeafMarks') {
          checkAncestors(draft.before, step.path, step.root);
        } else if (step.kind === 'spliceChildren') {
          checkEl(getNodeAtDoc(draft.before, step.path, step.root), 'content');
          checkAncestors(draft.before, step.path, step.root);
          if (step.insert.length > 0) checkSubtree(step.insert, 'whole');
          if (step.removed.length > 0) checkSubtree(step.removed, 'whole');
        } else if (step.kind === 'splitNode' || step.kind === 'joinNodes') {
          checkEl(getNodeAtDoc(draft.before, step.path, step.root), 'boundary');
          checkAncestors(draft.before, step.path, step.root);
        } else if (step.kind === 'moveNode') {
          checkEl(
            getNodeAtDoc(draft.before, step.from, step.fromRoot),
            'boundary'
          );
          checkAncestors(draft.before, step.from, step.fromRoot);
          checkAncestors(draft.after, step.to, step.toRoot);
        }
      }
      if (vetoReasons.size > 0) {
        const reasons = [...vetoReasons];
        emitRefusal(session, {
          code: 'veto',
          message: `Authored change refused by veto: ${reasons.join(', ')}.`,
          reasons,
        });
        return { allow: false, reason: 'authored-veto' };
      }
    }
  }
  if (
    session.allowInternalInlineAuthored ||
    session.allowInternalDecide ||
    draft.steps.every((s) => s.kind === 'setSelection' || s.kind === 'recordOp')
  ) {
    return { allow: true };
  }
  return { allow: false, reason: 'authored-suggesting-direct-write-denied' };
}
