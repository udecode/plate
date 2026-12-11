export const DISCUSSION_MARGIN_MIN_VIEWPORT_WIDTH = 1200;
export const DISCUSSION_MARGIN_MIN_EDITABLE_WIDTH = 900;
export const DISCUSSION_MARGIN_RESERVE_MIN_PX = 284;

export const DISCUSSION_MARGIN_EXCLUDED_VARIANTS =
  ':not([data-variant="comment"]):not([data-variant="fullWidth"]):not([data-variant="select"]):not([data-variant="ai"]):not([data-variant="aiChat"]):not([data-variant="none"])';

/** Whether an editor variant may reserve right margin space for desktop discussions. */
export const isDiscussionMarginVariantEligible = (
  variant: string | undefined
) => variant === undefined || variant === 'default' || variant === 'demo';

/**
 * Builds the pageless desktop margin-reservation stylesheet shared by
 * `DiscussionPopover` and `FloatingDiscussion`.
 */
export const buildDiscussionMarginStyle = (
  markerSelector: string,
  excludeDescendantSelector: string
) => `
[data-document-surface]:not([data-editor-paged]):has(${markerSelector}) > [data-node-selection-start],
[data-document-surface]:not([data-editor-paged]):has(${markerSelector}) [data-document-column-align],
*:has(> ${markerSelector}) [data-editor="true"][data-variant="default"]:not(${excludeDescendantSelector} *):not([data-editor-paged]):not([data-editor-paged] *),
*:has(> ${markerSelector}) [data-editor="true"][data-variant="demo"]:not(${excludeDescendantSelector} *):not([data-editor-paged]):not([data-editor-paged] *),
*:has(> ${markerSelector}) > [contenteditable="true"]${DISCUSSION_MARGIN_EXCLUDED_VARIANTS}:not([data-editor-paged]):not([data-editor-paged] *) {
  padding-inline-start: max(64px, calc(100% - 700px - max(${DISCUSSION_MARGIN_RESERVE_MIN_PX}px, calc(50% - 350px)))) !important;
  padding-inline-end: max(${DISCUSSION_MARGIN_RESERVE_MIN_PX}px, calc(50% - 350px)) !important;
}`;

/**
 * Builds the pending-comment inactive selection highlight stylesheet shared by
 * `DiscussionPopover` and `FloatingDiscussion`.
 */
export const buildDiscussionPendingStyle = (
  markerSelector: string,
  excludeDescendantSelector: string
) => `
*:has(> ${markerSelector}) [data-editor="true"]:not([data-variant="comment"]):not(${excludeDescendantSelector} *) [data-editor-inactive-selection] {
  border-bottom: 2px solid color-mix(in oklab, var(--color-highlight) 85%, transparent);
  background-color: color-mix(in oklab, var(--color-highlight) 35%, transparent);
}`;

export type PendingChangeTargetThread = Readonly<{
  target: Readonly<{
    id: string;
    incarnation?: string;
    members?: ReadonlyArray<
      Readonly<{ id: string; incarnations?: readonly string[] }>
    >;
    type: 'change';
  }>;
}>;

export type PendingChangeAttachmentLike =
  | Readonly<{
      activeChangeId?: string | null;
      groupId?: string | null;
      locations?: ReadonlyArray<Readonly<{ changeId: string }>>;
      status: string;
      type: 'change';
    }>
  | Readonly<{ type: string }>
  | null
  | undefined;

export type PendingChangeAuthoredRead = Readonly<{
  groupOf: (changeId: string) => Readonly<{ id: string }> | null | undefined;
  outcome?: (id: string, incarnation?: string) => string | null | undefined;
}>;

/**
 * Collects direct group IDs and candidate pending change IDs for a change-targeted
 * comment thread, preserving split-group `target.members` with pending outcomes.
 */
export function collectPendingChangeThreadTargets(
  thread: PendingChangeTargetThread,
  attachment: PendingChangeAttachmentLike,
  authoredRead?: Pick<PendingChangeAuthoredRead, 'outcome'> | null
): Readonly<{ changeIds: readonly string[]; groupIds: readonly string[] }> {
  if (
    !attachment ||
    attachment.type !== 'change' ||
    !('status' in attachment) ||
    attachment.status !== 'pending'
  ) {
    return { changeIds: [], groupIds: [] };
  }

  const groupIds = new Set<string>();
  const changeIds = new Set<string>();

  if ('groupId' in attachment && typeof attachment.groupId === 'string') {
    groupIds.add(attachment.groupId);
  }

  const locations =
    'locations' in attachment && Array.isArray(attachment.locations)
      ? attachment.locations
      : [];
  for (const location of locations) {
    changeIds.add(location.changeId);
  }

  if (locations.length === 0) {
    if (
      'activeChangeId' in attachment &&
      typeof attachment.activeChangeId === 'string'
    ) {
      changeIds.add(attachment.activeChangeId);
    }

    const members =
      thread.target.members && thread.target.members.length > 0
        ? thread.target.members
        : [
            {
              id: thread.target.id,
              ...(thread.target.incarnation !== undefined
                ? { incarnations: [thread.target.incarnation] }
                : {}),
            },
          ];

    for (const member of members) {
      if (authoredRead?.outcome) {
        const incarnations =
          member.incarnations && member.incarnations.length > 0
            ? member.incarnations
            : [undefined];
        if (
          incarnations.some(
            (incarnation) =>
              authoredRead.outcome?.(member.id, incarnation) === 'pending'
          )
        ) {
          changeIds.add(member.id);
        }
      } else {
        changeIds.add(member.id);
      }
    }
  }

  return { changeIds: [...changeIds], groupIds: [...groupIds] };
}

/** Resolves all live authored suggestion group IDs linked to a pending change thread. */
export function resolvePendingChangeThreadGroupIds(
  thread: PendingChangeTargetThread,
  attachment: PendingChangeAttachmentLike,
  authoredRead: PendingChangeAuthoredRead
): readonly string[] {
  const { changeIds, groupIds } = collectPendingChangeThreadTargets(
    thread,
    attachment,
    authoredRead
  );
  const resolved = new Set<string>(groupIds);

  for (const changeId of changeIds) {
    const groupId = authoredRead.groupOf(changeId)?.id;
    if (groupId) resolved.add(groupId);
  }

  return [...resolved];
}
