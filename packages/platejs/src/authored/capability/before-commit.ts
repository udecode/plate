import {
  type CapabilitySlot,
  type Descendant,
  type DocumentValue,
  getNodeAtDoc,
  isElementNode,
  type Path,
  pathEquals,
  pathIsAncestor,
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
  isStruckNode,
  isTableElement,
} from '../node-helpers';
import { isLockPropOnlySetProps } from '../verdict-helpers';
import {
  type AuthoredSession,
  effectiveMode,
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
      const targets = [step.next, draft.before.records?.suggestions?.[step.id]];
      for (const rec of targets) {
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
    emitRefusal(session, {
      code: 'unrepresentable',
      message: GRID_UNSUPPORTED_MESSAGE,
      reasons: ['grid'],
    });
    return { allow: false, reason: 'authored-refusal' };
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
        if (n && isElementNode(n) && isTableElement(n) && isStruckNode(n)) {
          struckTablePath = p;
          break;
        }
      }
      if (struckTablePath) {
        const prevInSameTable =
          prevSel?.kind === 'text' &&
          normalizeRoot(prevSel.root) === nextRoot &&
          (pathEquals(struckTablePath, prevSel.anchor.path) ||
            pathIsAncestor(struckTablePath, prevSel.anchor.path));
        if (!prevInSameTable) {
          emitRefusal(session, {
            code: 'unrepresentable',
            message: GRID_DELETED_MESSAGE,
            reasons: ['grid'],
          });
          return { allow: false, reason: 'authored-refusal' };
        }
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
  if (isPreviewViewActive(session)) {
    if (
      isTrustedRemote ||
      isTrustedRemap ||
      isCollaborationTag ||
      session.decidingDepth > 0 ||
      origin === 'authored:accept' ||
      origin === 'authored:reject' ||
      origin === 'authored:rewind' ||
      origin === 'history:undo' ||
      origin === 'history:redo' ||
      origin === 'read:invalidate' ||
      draft.steps.every((s) => s.kind === 'setSelection')
    ) {
      return { allow: true };
    }
    return { allow: false, reason: 'authored-preview-read-only' };
  }
  if (
    isTrustedRemote ||
    isTrustedRemap ||
    isCollaborationTag ||
    session.decidingDepth > 0 ||
    origin === 'authored:accept' ||
    origin === 'authored:reject' ||
    origin === 'authored:rewind' ||
    origin === 'history:undo' ||
    origin === 'history:redo' ||
    origin === 'read:invalidate'
  ) {
    return { allow: true };
  }
  if (effectiveMode(session) !== 'suggesting') {
    if (
      !session.allowInternalDecide &&
      !session.allowInternalInlineAuthored &&
      conflictsWithGridEdit(draft.before, draft.steps)
    ) {
      emitRefusal(session, {
        code: 'unrepresentable',
        message: GRID_PENDING_MESSAGE,
        reasons: ['grid'],
      });
      return { allow: false, reason: 'authored-refusal' };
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
    const vetoes: Array<
      (
        element: Readonly<Record<string, unknown>>,
        touch: 'boundary' | 'content' | 'inside' | 'properties' | 'whole'
      ) => string | null
    > = [];
    if (hostEditor?.kit?.pluginsOrdered) {
      for (const entry of hostEditor.kit.pluginsOrdered) {
        const contribs = entry.handle.spec.contributions;
        if (!Array.isArray(contribs)) continue;
        for (const item of contribs) {
          if (!item || typeof item !== 'object') continue;
          const rec = item as {
            readonly point?: { readonly id?: unknown };
            readonly value?: unknown;
          };
          if (
            rec.point?.id === 'authored.veto' &&
            typeof rec.value === 'function'
          ) {
            vetoes.push(
              rec.value as (
                element: Readonly<Record<string, unknown>>,
                touch:
                  | 'boundary'
                  | 'content'
                  | 'inside'
                  | 'properties'
                  | 'whole'
              ) => string | null
            );
          }
        }
      }
    }
    if (vetoes.length > 0) {
      const vetoReasons = new Set<string>();
      const checkEl = (
        el: Descendant | null | undefined,
        touch: 'boundary' | 'content' | 'inside' | 'properties' | 'whole'
      ): void => {
        if (!el || !isElementNode(el)) return;
        for (const vetoFn of vetoes) {
          const res = vetoFn(el, touch);
          if (typeof res === 'string' && res.length > 0) {
            vetoReasons.add(res);
          }
        }
      };
      const checkSubtree = (
        list: readonly Descendant[],
        touch: 'inside' | 'whole'
      ): void => {
        for (const item of list) {
          if (!isElementNode(item)) continue;
          checkEl(item, touch);
          if (item.children.length > 0) {
            checkSubtree(item.children, 'inside');
          }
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
        if (step.kind === 'setSelection' || step.kind === 'recordOp') {
          continue;
        }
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
          if (step.insert.length > 0) {
            checkSubtree(step.insert, 'whole');
          }
          if (step.removed.length > 0) {
            checkSubtree(step.removed, 'whole');
          }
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
  if (session.allowInternalInlineAuthored || session.allowInternalDecide) {
    return { allow: true };
  }
  if (
    draft.steps.every((s) => s.kind === 'setSelection' || s.kind === 'recordOp')
  ) {
    return { allow: true };
  }
  return {
    allow: false,
    reason: 'authored-suggesting-direct-write-denied',
  };
}
