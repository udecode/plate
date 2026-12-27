import {
  type CapabilitySlot,
  getNodeAtDoc,
  type Path,
  type Selection,
} from '../../core';
import { normalizeRoot } from '../../core/step-validate';
import {
  isTrustedEditorInit,
  isTrustedInternalOriginActive,
  isTrustedRemoteActive,
} from '../../core/trusted-remote';
import {
  type AuthoredApi,
  type AuthoredState,
  GRID_DELETED_MESSAGE,
  GRID_PENDING_MESSAGE,
} from '../contracts';
import { conflictsWithGridEdit } from '../grid-conflicts';
import {
  getAuthoredEntries,
  isPathPrefix,
  isStruckNode,
  isTableElement,
} from '../node-helpers';
import {
  type AuthoredSession,
  emitGridRefusalOnSession,
  isPreviewViewActive,
  isProposingActive,
} from './session';

type AuthoredSessionHooks = ReturnType<
  CapabilitySlot<AuthoredState, AuthoredApi>['createSessionState']
>;
type BeforeCommitDraft = Parameters<
  NonNullable<AuthoredSessionHooks['beforeCommit']>
>[0];

export function handleBeforeCommit(
  session: AuthoredSession,
  draft: BeforeCommitDraft
): ReturnType<NonNullable<AuthoredSessionHooks['beforeCommit']>> {
  const { origin } = draft.meta;
  if (origin === 'editor:init' && isTrustedEditorInit(session.host)) {
    return { allow: true };
  }
  const isTrustedRemote = isTrustedRemoteActive(session.host);
  const isTrustedHistory =
    (origin === 'history:undo' || origin === 'history:redo') &&
    isTrustedInternalOriginActive(session.host, origin);
  if (
    !isTrustedRemote &&
    !isTrustedHistory &&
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
  const allBypassed =
    session.bypassedStepIndices.size > 0 &&
    draft.steps.every(
      (s, idx) =>
        s.kind === 'setSelection' || session.bypassedStepIndices.has(idx)
    );
  const isReadInvalidateOnly =
    origin === 'read:invalidate' &&
    draft.steps.every((s) => s.kind === 'setSelection');
  const isBypassed =
    isTrustedRemote ||
    isTrustedHistory ||
    isReadInvalidateOnly ||
    allBypassed ||
    session.decidingDepth > 0;
  if (isPreviewViewActive(session)) {
    return isBypassed || draft.steps.every((s) => s.kind === 'setSelection')
      ? { allow: true }
      : { allow: false, reason: 'authored-preview-read-only' };
  }
  if (isBypassed) return { allow: true };
  if (
    !isProposingActive(session) &&
    session.sessionHasInlineAuthored !== false &&
    conflictsWithGridEdit(draft.before, draft.steps)
  ) {
    return emitGridRefusalOnSession(session, GRID_PENDING_MESSAGE);
  }
  return { allow: true };
}
