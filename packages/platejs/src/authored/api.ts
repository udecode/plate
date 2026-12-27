import {
  AuthoredPolicyPort,
  type DocumentValue,
  type Editor,
  type Transaction,
} from '../core';
import { isEditorViewProposeOnly } from '../core/scope';
import { getTxScope } from '../core/scope-coords';
import { getTxDraft, TX_DRAFT, TX_SURFACE_EDITOR } from '../core/tx-internal';
import type {
  AuthoredApi,
  AuthoredProposeOptions,
  AuthoredRewindResult,
} from './contracts';
import { resolveAuthoredDecisions } from './decide/resolve';
import {
  type AuthoredEditorRuntime,
  AuthoredPlugin,
  getAuthoredEditorRuntime,
} from './plugin';
import type {
  AuthoredChange,
  AuthoredChangeDetails,
  AuthoredChangeGroup,
  AuthoredChangeMember,
  AuthoredChangesDelta,
  AuthoredComparisonImportResult,
  AuthoredConflict,
  AuthoredDecision,
  AuthoredGroupDetails,
  AuthoredGroupQuery,
  AuthoredOutcome,
  AuthoredPage,
  AuthoredQuery,
  AuthoredRefusal,
  AuthoredResult,
  AuthoredReview,
  AuthoredRewindTarget,
  AuthoredView,
  AuthoredViewBlock,
  AuthoredViewBlockTarget,
} from './types';

/** Lists pending authored changes on `editor`. */
export const authoredChanges = (
  editor: Editor,
  query?: AuthoredQuery
): AuthoredPage => getAuthoredEditorRuntime(editor).changes(query);

/** Looks up a single authored change by id on `editor`. */
export const authoredChange = (
  editor: Editor,
  id: string,
  incarnation?: string
): AuthoredChange | null =>
  getAuthoredEditorRuntime(editor).change(id, incarnation);

/** Reads detailed authored change metadata by id on `editor`. */
export const authoredDetails = (
  editor: Editor,
  id: string
): AuthoredChangeDetails | null => getAuthoredEditorRuntime(editor).details(id);

/** Reads detailed authored group metadata by group id on `editor`. */
export const authoredGroupDetails = (
  editor: Editor,
  groupId: string,
  options?: { readonly limit?: number }
): AuthoredGroupDetails | null =>
  getAuthoredEditorRuntime(editor).groupDetails(groupId, options);

/** Returns member change ids for an authored group on `editor`. */
export const authoredGroupMembers = (
  editor: Editor,
  groupId: string
): readonly AuthoredChangeMember[] | null =>
  getAuthoredEditorRuntime(editor).groupMembers(groupId);

const reviewPort = (editor: Editor) =>
  editor.getPort(AuthoredPolicyPort) as
    | (AuthoredApi & {
        readonly reviewFor?: (editor: Editor) => AuthoredEditorRuntime;
      })
    | undefined;

/** Returns the authored change group owning `changeId` on `editor`. */
export const authoredGroupOf = (
  editor: Editor,
  changeId: string
): AuthoredChangeGroup | null =>
  reviewPort(editor)?.reviewFor?.(editor).groupOf(changeId) ?? null;

/** Lists authored change groups on `editor`. */
export const authoredGroups = (
  editor: Editor,
  query?: AuthoredGroupQuery
): readonly AuthoredChangeGroup[] =>
  getAuthoredEditorRuntime(editor).groups(query);

/** Returns the decision outcome for an authored change or group id on `editor`. */
export const authoredOutcome = (
  editor: Editor,
  id: string,
  incarnation?: number | string
): AuthoredOutcome | null =>
  getAuthoredEditorRuntime(editor).outcome(
    id,
    typeof incarnation === 'number' ? String(incarnation) : incarnation
  );

/** Projects `editor` into an accepted or proposed document snapshot. */
export const authoredProject = (
  editor: Editor,
  mode: 'accepted' | 'proposed'
): DocumentValue => getAuthoredEditorRuntime(editor).project(mode);

/** Accepts every visible authored suggestion on `editor`. */
export const authoredAcceptAll = (editor: Editor): boolean | void => {
  if (isEditorViewProposeOnly(editor) || editor.state.readOnly) return false;
  getAuthoredEditorRuntime(editor).acceptAll();
};

/** Rejects every visible authored suggestion on `editor`. */
export const authoredRejectAll = (editor: Editor): boolean | void => {
  if (isEditorViewProposeOnly(editor) || editor.state.readOnly) return false;
  getAuthoredEditorRuntime(editor).rejectAll();
};

/** Returns whether `editor` can rewind the given authored target. */
export const authoredCanRewind = (
  editor: Editor,
  target?: AuthoredRewindTarget
): boolean => getAuthoredEditorRuntime(editor).canRewind(target);

/** Rewinds an authored suggestion target on `editor`. */
export const authoredRewind = (
  editor: Editor,
  target?: AuthoredRewindTarget
): AuthoredRewindResult => getAuthoredEditorRuntime(editor).rewind(target);

/** Lists authored overlap conflicts on `editor`. */
export const authoredConflicts = (
  editor: Editor,
  query?: Readonly<{ changeId?: string; groupId?: string }>
): readonly AuthoredConflict[] =>
  getAuthoredEditorRuntime(editor).conflicts(query);

/** Returns projected authored view blocks for `editor`. */
export const authoredViewBlocks = (
  editor: Editor,
  target: AuthoredViewBlockTarget
): readonly AuthoredViewBlock[] =>
  getAuthoredEditorRuntime(editor).viewBlocks(target);

/** Returns authored review marks for `node` on `editor`. */
export const authoredReviewOf = (
  editor: Editor,
  node: unknown
): AuthoredReview => {
  const port = reviewPort(editor);
  return (
    port?.reviewFor?.(editor)?.reviewOf?.(node) ??
    port?.reviewOf?.(node) ?? { accepted: {}, hidden: false, marks: [] }
  );
};

/** Returns the active authored view state on `editor`. */
export const authoredView = (editor: Editor): AuthoredView =>
  getAuthoredEditorRuntime(editor).view();

/** Updates the authored view state on `editor`. */
export const authoredSetView = (editor: Editor, next: AuthoredView): void => {
  getAuthoredEditorRuntime(editor).setView(next);
};

/** Subscribes to authored change deltas on `editor`. */
export const authoredSubscribeChanges = (
  editor: Editor,
  listener: (delta: AuthoredChangesDelta) => void
): (() => void) => getAuthoredEditorRuntime(editor).subscribeChanges(listener);

/** Imports an authored document comparison as proposed changes on `editor`. */
export const authoredProposeComparison = (
  editor: Editor,
  input: Readonly<{
    comparison?: unknown;
    data?: Readonly<Record<string, unknown>>;
    granularity?: 'block' | 'document';
    groupIds?: readonly string[];
  }>
): AuthoredComparisonImportResult =>
  getAuthoredEditorRuntime(editor).proposeComparison(input);

/** Subscribes to authored refusal notifications on `editor`. */
export const authoredSubscribeRefusals = (
  editor: Editor,
  listener: (refusal: AuthoredRefusal) => void
): (() => void) => getAuthoredEditorRuntime(editor).subscribeRefusals(listener);

const resolveAuthoredTarget = (target: Editor | Transaction): Editor => {
  if (TX_DRAFT in target) {
    const ed =
      getTxScope(target)?.txEditor ??
      (target as unknown as Record<symbol, Editor | undefined>)[
        TX_SURFACE_EDITOR
      ] ??
      (getTxDraft(target as Transaction)?.params.editor as Editor | undefined);
    if (!ed) throw new Error('Transaction is not bound to an editor.');
    return ed;
  }
  return target as Editor;
};

/** Accepts or rejects authored changes on `target`. */
export const authoredDecide = (
  target: Editor | Transaction,
  input: AuthoredDecision | readonly AuthoredDecision[]
): AuthoredResult | undefined =>
  resolveAuthoredDecisions(
    resolveAuthoredTarget(target),
    AuthoredPlugin,
    input,
    'decide'
  );

/** Withdraws authored changes on `target`. */
export const authoredWithdraw = (
  target: Editor | Transaction,
  changes: readonly AuthoredChange[]
): AuthoredResult | undefined =>
  resolveAuthoredDecisions(
    resolveAuthoredTarget(target),
    AuthoredPlugin,
    { action: 'reject', changes },
    'withdraw'
  );

/** Activates authored proposal tracking inside the current transaction on `target`. */
export const authoredPropose = (
  target: Editor | Transaction,
  opts?: AuthoredProposeOptions
): string => {
  const editor = resolveAuthoredTarget(target);
  const port = editor.getPort(AuthoredPolicyPort) as AuthoredApi | undefined;
  if (!port?.activateTxPropose) {
    throw new Error(
      'AuthoredPlugin is not installed on this editor. Add AuthoredPlugin to plugins first.'
    );
  }
  if (TX_DRAFT in target) {
    (target as Transaction).tags?.add?.('authored:propose');
  }
  return port.activateTxPropose(opts);
};
