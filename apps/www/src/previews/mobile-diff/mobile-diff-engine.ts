import {
  ElementApi,
  PathApi,
  type Point,
  type Range,
  RangeApi,
  TextApi,
} from 'platejs';
import {
  type AuthoredChange,
  type AuthoredChangeGroup,
  type AuthoredGroupDetails,
  type AuthoredGroupPart,
  AuthoredPlugin,
  type AuthoredResult,
} from 'platejs/authored';
import { CommentsPlugin } from 'platejs/comments/react';
import { isLockRefusal } from 'platejs/lock';
import type { Editor } from 'platejs/react';

export type SwipeAxisLock = 'horizontal' | 'none' | 'vertical';

export type SwipeDirection = 'accept' | 'reject';

export type SwipeSample = Readonly<{
  timeMs: number;
  x: number;
}>;

export type SwipeVisuals = Readonly<{
  direction: SwipeDirection | null;
  /** 0..1 intensity toward commit threshold. */
  progress: number;
  rotationDeg: number;
  x: number;
  y: number;
}>;

export type MobileDiffSegment =
  | Readonly<{ after: string; before: string; kind: 'replace' }>
  | Readonly<{ kind: 'insert'; text: string }>
  | Readonly<{ kind: 'delete'; text: string }>
  | Readonly<{ kind: 'property'; label: string }>
  | Readonly<{ kind: 'boundary'; label: string }>
  | Readonly<{ kind: 'enclosure'; label: string }>;

export type MobileDiffCardKind =
  | 'delete'
  | 'format'
  | 'insert'
  | 'mixed'
  | 'move'
  | 'replace'
  | 'structure';

export type MobileDiffCardData = Readonly<{
  authorId: string;
  changeCount: number;
  contextAfter: string;
  contextBefore: string;
  createdAt: number;
  id: string;
  kind: MobileDiffCardKind;
  kindLabel: string;
  reason: string | null;
  revision: number;
  segments: readonly MobileDiffSegment[];
}>;

export type MobileDiffDecisionOutcome =
  | AuthoredResult
  | Readonly<{ status: 'locked' }>
  | Readonly<{ status: 'refused' }>
  | Readonly<{ status: 'sync-decide-denied' }>;

export const SWIPE_LOCK_DISTANCE_PX = 10;
export const SWIPE_AXIS_RATIO = 1.15;
export const SWIPE_COMMIT_MIN_PX = 76;
export const SWIPE_COMMIT_WIDTH_RATIO = 0.28;
export const SWIPE_FLICK_VELOCITY_PX_MS = 0.45;
export const SWIPE_FLICK_MIN_DISTANCE_PX = 32;
const SWIPE_VELOCITY_WINDOW_MS = 90;
const CONTEXT_MAX_CHARS = 42;
const MAX_DIFF_TEXT_CHARS = 180;

/**
 * Lock a touch or pointer gesture to horizontal card swipe or native vertical
 * scroll once movement crosses the dead-zone.
 */
export const resolveSwipeAxisLock = (dx: number, dy: number): SwipeAxisLock => {
  const absX = Math.abs(dx);
  const absY = Math.abs(dy);

  if (absX < SWIPE_LOCK_DISTANCE_PX && absY < SWIPE_LOCK_DISTANCE_PX) {
    return 'none';
  }

  return absX >= absY * SWIPE_AXIS_RATIO ? 'horizontal' : 'vertical';
};

/** Compute commit distance threshold in pixels for the current card width. */
export const swipeCommitThreshold = (cardWidth: number): number =>
  Math.max(
    SWIPE_COMMIT_MIN_PX,
    Math.round(cardWidth * SWIPE_COMMIT_WIDTH_RATIO)
  );

/**
 * Compute horizontal pointer velocity (px/ms) over the trailing sample window
 * so pausing before release never triggers a stale flick.
 */
export const computeSwipeVelocityPxMs = (
  samples: readonly SwipeSample[]
): number => {
  if (samples.length < 2) return 0;

  const latest = samples.at(-1);

  if (!latest) return 0;

  const cutoff = latest.timeMs - SWIPE_VELOCITY_WINDOW_MS;
  let anchor = samples[0];

  for (let index = samples.length - 2; index >= 0; index -= 1) {
    const candidate = samples[index];

    if (candidate) {
      anchor = candidate;
      if (candidate.timeMs <= cutoff) break;
    }
  }

  const dt = latest.timeMs - anchor.timeMs;

  if (dt <= 0) return 0;

  return (latest.x - anchor.x) / dt;
};

/** Decide whether a released horizontal drag commits accept, reject, or snaps back. */
export const evaluateSwipeCommit = ({
  cardWidth,
  dx,
  velocityX,
}: Readonly<{
  cardWidth: number;
  dx: number;
  velocityX: number;
}>): SwipeDirection | null => {
  const threshold = swipeCommitThreshold(cardWidth);
  const absX = Math.abs(dx);

  if (absX >= threshold) {
    return dx > 0 ? 'accept' : 'reject';
  }

  if (
    absX >= SWIPE_FLICK_MIN_DISTANCE_PX &&
    Math.abs(velocityX) >= SWIPE_FLICK_VELOCITY_PX_MS &&
    Math.sign(dx) === Math.sign(velocityX)
  ) {
    return dx > 0 ? 'accept' : 'reject';
  }

  return null;
};

/** Compute clamped card translation, tilt, and stamp intensity during drag. */
export const computeSwipeVisuals = ({
  cardWidth,
  dx,
  dy,
}: Readonly<{
  cardWidth: number;
  dx: number;
  dy: number;
}>): SwipeVisuals => {
  const threshold = swipeCommitThreshold(cardWidth);
  const progress = Math.min(1, Math.abs(dx) / threshold);
  const direction: SwipeDirection | null =
    Math.abs(dx) < 6 ? null : dx > 0 ? 'accept' : 'reject';
  const rotationDeg = Math.max(-14, Math.min(14, dx / 22));
  const dampedY = Math.max(-18, Math.min(18, dy * 0.08));

  return {
    direction,
    progress,
    rotationDeg,
    x: dx,
    y: dampedY,
  };
};

const readNodeText = (value: unknown): string => {
  if (!value || typeof value !== 'object') return '';
  if (TextApi.isText(value)) return value.text;
  if (!ElementApi.isElement(value)) return '';

  return value.children.map(readNodeText).join('');
};

const sliceText = (
  slice: Extract<AuthoredGroupPart, { kind: 'content' }>['after']
): string => {
  if (!slice) return '';

  return slice.content
    .map((node, index) =>
      index > 0 &&
      ElementApi.isElement(node) &&
      ElementApi.isElement(slice.content[index - 1])
        ? `\n${readNodeText(node)}`
        : readNodeText(node)
    )
    .join('');
};

const clipText = (text: string, maxChars = MAX_DIFF_TEXT_CHARS): string => {
  const normalized = text.replaceAll(/\s+/g, ' ').trim();

  if (normalized.length <= maxChars) return normalized;

  return `${normalized.slice(0, maxChars - 1).trimEnd()}…`;
};

const formatPropertyName = (key: string): string =>
  `${key[0]?.toUpperCase() ?? ''}${key.slice(1)}`
    .replaceAll(/[_-]+/g, ' ')
    .replaceAll(/([a-z0-9])([A-Z])/g, '$1 $2');

const formatPropertyValue = (value: unknown): string => {
  if (value === undefined) return 'off';
  if (typeof value === 'boolean') return value ? 'on' : 'off';
  if (typeof value === 'string' || typeof value === 'number') {
    return String(value);
  }

  return JSON.stringify(value);
};

const extractSegments = (
  details: AuthoredGroupDetails | null
): readonly MobileDiffSegment[] => {
  if (!details) return [];

  const segments: MobileDiffSegment[] = [];

  for (const part of details.parts) {
    switch (part.kind) {
      case 'content': {
        const before = clipText(sliceText(part.before));
        const after = clipText(sliceText(part.after));

        if (part.action === 'replace' && (before || after)) {
          segments.push({ after, before, kind: 'replace' });
        } else if (part.action === 'insert' && after) {
          segments.push({ kind: 'insert', text: after });
        } else if (part.action === 'delete' && before) {
          segments.push({ kind: 'delete', text: before });
        }
        break;
      }
      case 'boundary': {
        segments.push({
          kind: 'boundary',
          label:
            part.action === 'split'
              ? 'Split paragraph here'
              : 'Join paragraphs',
        });
        break;
      }
      case 'enclosure': {
        segments.push({
          kind: 'enclosure',
          label: `${part.action === 'wrap' ? 'Wrap in' : 'Unwrap'} ${formatPropertyName(part.type)}`,
        });
        break;
      }
      case 'grid': {
        const noun =
          part.unit === 'grid'
            ? part.type === 'table' || !part.type
              ? 'table'
              : formatPropertyName(part.type).toLowerCase()
            : part.unit;
        const verb =
          part.action === 'insert'
            ? 'Add'
            : part.action === 'delete'
              ? 'Delete'
              : part.action === 'move'
                ? 'Move'
                : part.action === 'merge'
                  ? 'Merge'
                  : 'Split';
        const label = `${verb} ${part.count === 1 ? noun : `${part.count} ${noun}s`}`;

        if (part.action === 'insert' || part.action === 'delete') {
          segments.push({ kind: part.action, text: label });
        } else {
          segments.push({ kind: 'enclosure', label });
        }
        break;
      }
      case 'move': {
        const movedText = clipText(sliceText(part.content));

        segments.push({
          kind: 'enclosure',
          label: movedText
            ? `Move ${part.unit}: ${movedText}`
            : `Move ${part.unit}`,
        });
        break;
      }
      case 'properties': {
        const keys = [
          ...new Set([...Object.keys(part.before), ...Object.keys(part.after)]),
        ].sort();

        for (const key of keys) {
          segments.push({
            kind: 'property',
            label: `${formatPropertyName(key)}: ${formatPropertyValue(part.before[key])} → ${formatPropertyValue(part.after[key])}`,
          });
        }
        break;
      }
      default: {
        const exhaustive: never = part;

        throw new Error(`Unsupported group part: ${String(exhaustive)}`);
      }
    }
  }

  return segments;
};

const classifyCardKind = (
  segments: readonly MobileDiffSegment[],
  details: AuthoredGroupDetails | null
): Readonly<{ kind: MobileDiffCardKind; kindLabel: string }> => {
  if (segments.length === 1) {
    const first = segments[0];

    if (first?.kind === 'replace') {
      return { kind: 'replace', kindLabel: 'Replace' };
    }
    if (first?.kind === 'insert') {
      return { kind: 'insert', kindLabel: 'Insert' };
    }
    if (first?.kind === 'delete') {
      return { kind: 'delete', kindLabel: 'Delete' };
    }
    if (first?.kind === 'property') {
      return { kind: 'format', kindLabel: 'Format' };
    }
    if (first?.kind === 'boundary' || first?.kind === 'enclosure') {
      return { kind: 'structure', kindLabel: 'Structure' };
    }
  }

  if (segments.length > 1) {
    const hasReplace = segments.some((segment) => segment.kind === 'replace');
    const hasInsert = segments.some((segment) => segment.kind === 'insert');
    const hasDelete = segments.some((segment) => segment.kind === 'delete');

    if (hasReplace || (hasInsert && hasDelete)) {
      return { kind: 'replace', kindLabel: 'Replace' };
    }
  }

  const fallbackKind = details?.changes[0]?.kind ?? 'mixed';
  const labelMap: Record<AuthoredChange['kind'], string> = {
    delete: 'Delete',
    format: 'Format',
    insert: 'Insert',
    mixed: 'Edit',
    move: 'Move',
    structure: 'Structure',
  };

  return { kind: fallbackKind, kindLabel: labelMap[fallbackKind] };
};

const comparePoints = (left: Point, right: Point): number => {
  const pathOrder = PathApi.compare(left.path, right.path);

  return pathOrder !== 0 ? pathOrder : left.offset - right.offset;
};

const trimLeadingContext = (text: string): string => {
  const normalized = text.replaceAll(/\s+/g, ' ').trimStart();

  if (normalized.length <= CONTEXT_MAX_CHARS) return normalized;

  const tail = normalized.slice(-CONTEXT_MAX_CHARS);
  const boundary = tail.indexOf(' ');
  const trimmed =
    boundary > 0 && boundary < tail.length - 8
      ? tail.slice(boundary + 1)
      : tail;

  return `…${trimmed}`;
};

const trimTrailingContext = (text: string): string => {
  const normalized = text.replaceAll(/\s+/g, ' ').trimEnd();

  if (normalized.length <= CONTEXT_MAX_CHARS) return normalized;

  const head = normalized.slice(0, CONTEXT_MAX_CHARS);
  const boundary = head.lastIndexOf(' ');
  const trimmed = boundary > 8 ? head.slice(0, boundary) : head;

  return `${trimmed}…`;
};

const collectTextLeaves = (
  node: unknown,
  path: readonly number[],
  leaves: Array<{ path: readonly number[]; text: string }>
) => {
  if (TextApi.isText(node)) {
    leaves.push({ path, text: node.text });
    return;
  }
  if (!ElementApi.isElement(node)) return;

  node.children.forEach((child, index) => {
    collectTextLeaves(child, [...path, index], leaves);
  });
};

const extractSurroundingContext = (
  editor: Editor,
  ranges: readonly Range[]
): Readonly<{ contextAfter: string; contextBefore: string }> => {
  const viewRoot = editor.read.view.root();
  const rootRanges = ranges.filter(
    ({ anchor, focus }) => anchor.root === viewRoot && focus.root === viewRoot
  );

  if (rootRanges.length === 0) {
    return { contextAfter: '', contextBefore: '' };
  }

  let earliest: Point | null = null;
  let latest: Point | null = null;

  for (const range of rootRanges) {
    const [start, end] = RangeApi.edges(range);

    if (!earliest || comparePoints(start, earliest) < 0) earliest = start;
    if (!latest || comparePoints(end, latest) > 0) latest = end;
  }

  if (!earliest || !latest) {
    return { contextAfter: '', contextBefore: '' };
  }

  const blockIndex = earliest.path[0];

  if (blockIndex === undefined || blockIndex !== latest.path[0]) {
    return { contextAfter: '', contextBefore: '' };
  }

  const blockEntry = editor.read.nodes.get([blockIndex]);

  if (!blockEntry) {
    return { contextAfter: '', contextBefore: '' };
  }

  const leaves: Array<{ path: readonly number[]; text: string }> = [];

  collectTextLeaves(blockEntry[0], [blockIndex], leaves);

  let beforeRaw = '';
  let afterRaw = '';

  for (const leaf of leaves) {
    const startCompare = PathApi.compare(leaf.path, earliest.path);
    const endCompare = PathApi.compare(leaf.path, latest.path);

    if (startCompare < 0) {
      beforeRaw += leaf.text;
    } else if (startCompare === 0) {
      beforeRaw += leaf.text.slice(0, earliest.offset);
    }

    if (endCompare > 0) {
      afterRaw += leaf.text;
    } else if (endCompare === 0) {
      afterRaw += leaf.text.slice(latest.offset);
    }
  }

  return {
    contextAfter: trimTrailingContext(afterRaw),
    contextBefore: trimLeadingContext(beforeRaw),
  };
};

/**
 * Read a structured mobile review card directly from a pending
 * `AuthoredChangeGroup` in the live editor.
 */
export const buildMobileDiffCard = (
  editor: Editor,
  group: AuthoredChangeGroup
): MobileDiffCardData => {
  const authored = editor.plugin(AuthoredPlugin);
  const details = authored.installed
    ? authored.read.groupDetails(group.id)
    : null;
  const segments = extractSegments(details);
  const { kind, kindLabel } = classifyCardKind(segments, details);

  let reason: string | null = null;
  const ranges: Range[] = [];

  for (const change of details?.changes ?? []) {
    ranges.push(...change.ranges);
    if (reason === null && typeof change.data?.reason === 'string') {
      const trimmed = change.data.reason.trim();

      if (trimmed) reason = trimmed;
    }
  }

  const { contextAfter, contextBefore } = extractSurroundingContext(
    editor,
    ranges
  );

  return {
    authorId: group.authorId,
    changeCount: group.changeCount,
    contextAfter,
    contextBefore,
    createdAt: group.createdAt,
    id: group.id,
    kind,
    kindLabel,
    reason,
    revision: group.revision,
    segments,
  };
};

/** Return the first stored range belonging to a suggestion group, if any. */
export const firstGroupRange = (
  editor: Editor,
  groupId: string
): Range | null => {
  const authored = editor.plugin(AuthoredPlugin);

  if (!authored.installed) return null;

  const members = authored.read.groupMembers(groupId);

  if (members) {
    for (const member of members) {
      const range = authored.read.change(member.id)?.ranges[0];

      if (range) return range;
    }
  }

  return authored.read.change(groupId)?.ranges[0] ?? null;
};

const watchSuggestionThreads = (editor: Editor) => {
  const comments = editor.plugin(CommentsPlugin);
  const pending = comments.installed
    ? comments.api.getThreads().flatMap(({ id, resolution, target }) => {
        if (resolution !== null || target.type !== 'change') return [];
        const attachment = comments.api.attachment(id);

        return attachment?.type === 'change' && attachment.status === 'pending'
          ? [id]
          : [];
      })
    : [];

  return () => {
    for (const id of pending) {
      const attachment = comments.api.attachment(id);

      if (attachment?.type === 'change' && attachment.status !== 'pending') {
        void Promise.resolve()
          .then(() => comments.api.resolve(id, { history: 'skip' }))
          .catch(() => undefined);
      }
    }
  };
};

/**
 * Accept or reject one pending `AuthoredChangeGroup` (with optional dependent
 * related changes), resolving linked comment threads on success.
 */
export const decideMobileDiffGroup = ({
  action,
  editor,
  group,
  related = [],
  syncDecideDenied = false,
}: Readonly<{
  action: SwipeDirection;
  editor: Editor;
  group: AuthoredChangeGroup;
  related?: readonly string[];
  syncDecideDenied?: boolean;
}>): MobileDiffDecisionOutcome => {
  const authored = editor.plugin(AuthoredPlugin);

  if (!authored.installed) return { status: 'refused' };

  const relatedChanges: AuthoredChange[] = related.flatMap((id) => {
    const change = authored.read.change(id);

    return change ? [change] : [];
  });
  const isOwnGroup =
    editor.userId !== undefined && group.authorId === editor.userId;
  const groupChanges =
    action === 'reject' && syncDecideDenied && isOwnGroup
      ? (authored.read.groupMembers(group.id)?.flatMap((member) => {
          const change = authored.read.change(member.id);

          return change ? [change] : [];
        }) ?? [])
      : [];
  const withdrawChanges = [...groupChanges, ...relatedChanges];
  const shouldWithdrawOwn =
    action === 'reject' &&
    syncDecideDenied &&
    isOwnGroup &&
    groupChanges.length > 0 &&
    withdrawChanges.every((change) => change.authorId === editor.userId);
  const resolveSettledThreads = watchSuggestionThreads(editor);

  const outcomeResult = editor.update.result((tx) =>
    shouldWithdrawOwn
      ? tx.plugin(AuthoredPlugin).withdraw(withdrawChanges)
      : tx
          .plugin(AuthoredPlugin)
          .decide([
            { action, groups: [group] },
            ...(relatedChanges.length > 0
              ? [{ action, changes: relatedChanges }]
              : []),
          ])
  );

  if (outcomeResult.status === 'refused') {
    const refusalReason =
      typeof outcomeResult.refusal === 'object' &&
      outcomeResult.refusal !== null
        ? (outcomeResult.refusal as { reason?: unknown }).reason
        : undefined;

    if (refusalReason === 'sync-decide-denied') {
      return { status: 'sync-decide-denied' };
    }

    return isLockRefusal(outcomeResult.refusal)
      ? { status: 'locked' }
      : { status: 'refused' };
  }

  const result = outcomeResult.value;

  if (result.status === 'applied' || result.status === 'unchanged') {
    resolveSettledThreads();
  }

  return result;
};
