import { evaluateRowCondition } from './conditions';
import type {
  RowAutomationActor,
  RowAutomationErrorCode,
  RowAutomationRow,
  RowButtonDefinition,
} from './model';

/** Why something may not happen, in the words that the audit log keeps. */
export type Refusal = Readonly<{
  code: RowAutomationErrorCode;
  reason: string;
}>;

const identityOf = (id?: string) => id?.trim().toLowerCase() ?? '';

/** Everyone who wrote to a row or asked for its approval, in lower case. None of them can approve it. */
export function collectRowProposers(
  row: RowAutomationRow,
  extraRequesterId?: string
): ReadonlySet<string> {
  const { createdBy, lastEditedBy, pendingProposers = [] } = row;
  const people = [createdBy, lastEditedBy, extraRequesterId];
  return new Set(
    [...people, ...pendingProposers].map(identityOf).filter(Boolean)
  );
}
export const isProposer = (
  row: RowAutomationRow,
  actorId: string,
  requesterId?: string
): boolean => collectRowProposers(row, requesterId).has(identityOf(actorId));
export const isSamePerson = (a: string | undefined, b: string): boolean =>
  identityOf(a) !== '' && identityOf(a) === identityOf(b);

/** Only a known person can sign. `verb` says what they would do. */
export function refuseActor(
  actor: RowAutomationActor,
  allowAgentApproval: boolean | undefined,
  words: Readonly<{ needed: string; verb: string }>
): Refusal | null {
  if (!actor.actorId.trim()) {
    return {
      code: 'actor-required',
      reason: `An authenticated actor is required ${words.needed}.`,
    };
  }
  if (actor.isSystem) {
    return {
      code: 'system-actor-forbidden',
      reason: `System actors cannot ${words.verb} rows.`,
    };
  }
  return actor.isAgent && !allowAgentApproval
    ? {
        code: 'agent-approver-forbidden',
        reason: `AI agents cannot ${words.verb} rows.`,
      }
    : null;
}

type ApprovalInput = Readonly<{
  actor: RowAutomationActor;
  allowAgentApproval?: boolean;
  enforceDistinctApprover?: boolean;
  requesterId?: string;
  row: RowAutomationRow;
}>;

/** Why an actor may not approve a row. Null when they may. */
export function refuseApproval(input: ApprovalInput): Refusal | null {
  const { actor, allowAgentApproval, requesterId, row } = input;
  const refusal = refuseActor(actor, allowAgentApproval, {
    needed: 'for approval',
    verb: 'approve or sign off',
  });
  const isDistinct =
    input.enforceDistinctApprover === false ||
    !isProposer(row, actor.actorId, requesterId);
  if (refusal || isDistinct) return refusal;
  return {
    code: 'self-approval-forbidden',
    reason: `Actor "${actor.actorId.trim()}" contributed to or requested this row and cannot self-approve.`,
  };
}

/** Whether an actor may approve a row. The system, an agent and everyone who wrote to the row may not. */
export function checkRowApprovalSod(
  input: ApprovalInput
): Readonly<{ code?: RowAutomationErrorCode; ok: boolean; reason?: string }> {
  const refusal = refuseApproval(input);
  return refusal ? { ok: false, ...refusal } : { ok: true };
}

type ButtonActor = Readonly<
  Partial<RowAutomationActor> & { allowAgentApproval?: boolean }
>;

/** Why a button does nothing for this actor. Null when they can press it. */
export function refuseButton(
  row: RowAutomationRow,
  button: RowButtonDefinition,
  actor?: ButtonActor
): Refusal | null {
  if (row.locked) {
    return {
      code: 'row-approved-locked',
      reason: row.lockApprovedBy
        ? `Locked after approval by ${row.lockApprovedBy}`
        : row.lockedReason || 'Row is locked',
    };
  }
  const isApproval =
    button.requiresDistinctApprover === true ||
    button.requiresApproval === true ||
    button.actions.some((step) => step.kind === 'approveAndLock');
  const sod =
    isApproval && actor
      ? refuseApproval({
          actor: { ...actor, actorId: actor.actorId ?? '' },
          allowAgentApproval: actor.allowAgentApproval,
          row,
        })
      : null;
  // Who may never approve is the stronger answer, so its code stays when something else stops them first.
  const barred = sod?.code === 'self-approval-forbidden' ? null : sod?.code;
  if (button.disableIf && evaluateRowCondition(row, button.disableIf)) {
    return {
      code: barred ?? 'button-disabled',
      reason: 'Disabled by row condition',
    };
  }
  const roles = button.allowedRoles ?? [];
  const hasRole = roles.some((role) => actor?.roles?.includes(role));
  if (actor && roles.length > 0 && !hasRole) {
    return {
      code: barred ?? 'role-not-authorized',
      reason: `Requires role: ${roles.join(', ')}`,
    };
  }
  return sod;
}

/** Whether to show a button as disabled for this actor, and the reason to show with it. */
export function isRowButtonDisabled(
  row: RowAutomationRow,
  button: RowButtonDefinition,
  actor?: ButtonActor
): Readonly<{ disabled: boolean; reason?: string }> {
  const refusal = refuseButton(row, button, actor);
  return refusal
    ? { disabled: true, reason: refusal.reason }
    : { disabled: false };
}
