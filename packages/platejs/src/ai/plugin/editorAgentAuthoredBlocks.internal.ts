import {
  type AuthoredChange,
  authoredChange,
  authoredDetails,
  authoredGroupMembers,
  authoredGroupOf,
} from '../../authored';
import {
  type Descendant,
  type Editor,
  hasPlugin,
  isElementNode,
  nodeGet,
  nodeText,
  type Path,
  pathIsAncestor,
  type Range,
  rangeEdges,
  rangeIncludes,
  selectionRoot,
  textString,
  valueGet,
} from '../../core';
import {
  hasHiddenAuthoredChangeOccurrence,
  isLensPathPrunedContainer,
} from './aiDraftRuntime.internal';
import { isEditorLensView } from './aiPolicy.internal';
import type {
  CommentAttachment,
  CommentChangeMember,
  CommentThread,
} from './editorAgentTypes.internal';

type RootKey = string;

export const summarizeAuthoredChange = (
  editor: Editor,
  change: AuthoredChange
): string => {
  const details = hasPlugin(editor, 'authored')
    ? authoredDetails(editor, change.id)
    : null;

  if (!details || details.parts.length === 0) {
    const changeAny = change as unknown as Record<string, unknown>;
    const candidatePaths: Array<{
      readonly path: Path;
      readonly root?: string;
    }> = [];
    const targets =
      (changeAny.targets as
        | ReadonlyArray<{ readonly path?: Path; readonly root?: string }>
        | undefined) ?? [];
    for (const target of targets) {
      if (Array.isArray(target.path)) {
        candidatePaths.push({ path: target.path, root: target.root });
      }
    }
    if (Array.isArray(changeAny.path)) {
      candidatePaths.push({
        path: changeAny.path as Path,
        root: typeof changeAny.root === 'string' ? changeAny.root : undefined,
      });
    }
    for (const range of change.ranges) {
      const rRoot = selectionRoot(range);
      let p = range.anchor.path;
      while (p.length > 0) {
        candidatePaths.push({ path: p, root: rRoot });
        p = p.slice(0, -1);
      }
    }
    for (const candidate of candidatePaths) {
      const root =
        candidate.root && candidate.root !== 'main'
          ? candidate.root
          : undefined;
      const node = nodeGet(editor, candidate.path, root);
      if (node && isElementNode(node)) {
        const rawAuth = (node as { readonly authored?: unknown }).authored;
        const ownsMark =
          Array.isArray(rawAuth) &&
          rawAuth.some(
            (m) =>
              typeof m === 'object' &&
              m !== null &&
              ((m as { readonly change?: unknown }).change === change.id ||
                (m as { readonly id?: unknown }).id === change.id)
          );
        if (
          (node.type === 'tableRow' || node.type === 'tr') &&
          (ownsMark || candidatePaths.length === 1)
        ) {
          const action = change.kind === 'delete' ? 'delete' : 'insert';
          return `${action} row`;
        }
        if ((node.type === 'table' || node.type === 'tableCell') && ownsMark) {
          const action = change.kind === 'delete' ? 'delete' : 'insert';
          return `${action} ${node.type === 'table' ? 'table' : 'cell'}`;
        }
      }
    }
    const text =
      typeof changeAny.text === 'string' ? changeAny.text.trim() : '';
    if (text) {
      const action =
        change.kind === 'insert'
          ? `insert "${text}"`
          : change.kind === 'delete'
            ? `delete "${text}"`
            : `${change.kind} "${text}"`;
      return action.length <= 200 ? action : `${action.slice(0, 197)}...`;
    }
    return `${change.kind} suggestion`;
  }

  const fragments: string[] = [];

  for (const part of details.parts) {
    if (part.kind === 'content') {
      const beforeText = part.before
        ? part.before.content.map((n: Descendant) => nodeText(n)).join(' ')
        : '';
      const afterText = part.after
        ? part.after.content.map((n: Descendant) => nodeText(n)).join(' ')
        : '';

      if (part.action === 'replace') {
        fragments.push(`replace "${beforeText}" with "${afterText}"`);
      } else if (part.action === 'insert') {
        fragments.push(`insert "${afterText}"`);
      } else {
        fragments.push(`delete "${beforeText}"`);
      }
    } else if (part.kind === 'properties') {
      fragments.push(`format ${part.nodeKind}`);
    } else if (part.kind === 'enclosure') {
      fragments.push(`${part.action} ${part.type}`);
    } else if (part.kind === 'move') {
      const movedText = (part.content?.content ?? [])
        .map((n: Descendant) => nodeText(n))
        .join(' ')
        .trim();

      fragments.push(
        movedText ? `move ${part.unit} "${movedText}"` : `move ${part.unit}`
      );
    } else if (part.kind === 'grid') {
      const noun = part.unit === 'grid' ? part.type || 'grid' : part.unit;

      fragments.push(
        `${part.action} ${part.count === 1 ? noun : `${part.count} ${noun}s`}`
      );
    } else {
      fragments.push(part.action);
    }
  }

  const combined = fragments.join('; ').trim();

  if (!combined) return `${change.kind} suggestion`;

  return combined.length <= 200 ? combined : `${combined.slice(0, 197)}...`;
};

export const isChangeVisible = (
  change: AuthoredChange,
  root?: RootKey,
  editor?: Editor
): boolean => {
  const targetRoot = root ?? 'main';

  for (const range of change.ranges) {
    const rangeRoot = selectionRoot(range) ?? 'main';

    if (rangeRoot !== targetRoot) return false;
  }

  if (editor && isEditorLensView(editor)) {
    const normalizedRoot = targetRoot !== 'main' ? targetRoot : undefined;
    if (hasHiddenAuthoredChangeOccurrence(editor, change.id, normalizedRoot)) {
      return false;
    }
    const changeAny = change as unknown as {
      readonly path?: Path;
      readonly targets?: ReadonlyArray<{
        readonly path?: Path;
        readonly root?: string;
      }>;
    };
    const checkTargetPath = (path: Path): boolean => {
      const node = nodeGet(editor, path, normalizedRoot);
      if (!node) return false;
      if (
        isElementNode(node) &&
        isLensPathPrunedContainer(editor, path, normalizedRoot)
      ) {
        return false;
      }
      return true;
    };
    if (Array.isArray(changeAny.targets) && changeAny.targets.length > 0) {
      for (const target of changeAny.targets) {
        if (target.path && !checkTargetPath(target.path)) return false;
      }
    } else if (
      Array.isArray(changeAny.path) &&
      changeAny.path.length > 0 &&
      !checkTargetPath(changeAny.path)
    ) {
      return false;
    }
    for (const range of change.ranges) {
      const [start, end] = rangeEdges(range);
      if (
        !nodeGet(editor, start.path, normalizedRoot) ||
        !nodeGet(editor, end.path, normalizedRoot)
      ) {
        return false;
      }
    }
  }

  return true;
};

export const serializeCommentMessageBody = (
  body: readonly Descendant[]
): string => body.map((node) => nodeText(node)).join('\n');

export const resolveChangeGroup = (
  editor: Editor,
  changeId: string
): Readonly<{
  changes: readonly AuthoredChange[];
  groupId: string;
  members: readonly CommentChangeMember[];
}> | null => {
  if (!hasPlugin(editor, 'authored')) return null;

  const direct = authoredChange(editor, changeId);
  const groupId = authoredGroupOf(editor, changeId)?.id ?? changeId;
  const rawMembers = authoredGroupMembers(editor, groupId);
  const changes: AuthoredChange[] = [];
  const members: CommentChangeMember[] = [];
  const seen = new Set<string>();

  if (rawMembers) {
    for (const member of rawMembers) {
      if (seen.has(member.id)) continue;
      seen.add(member.id);
      members.push(
        Object.freeze({
          id: member.id,
          ...(member.incarnations
            ? { incarnations: Object.freeze([...member.incarnations]) }
            : {}),
        })
      );

      const resolved = authoredChange(editor, member.id);

      if (resolved) changes.push(resolved);
    }
  } else if (direct) {
    changes.push(direct);
    members.push(
      Object.freeze({
        id: direct.id,
        ...(direct.incarnations
          ? { incarnations: Object.freeze([...direct.incarnations]) }
          : {}),
      })
    );
  }

  if (changes.length === 0) return null;

  return Object.freeze({
    changes: Object.freeze(changes),
    groupId,
    members: Object.freeze(members),
  });
};

export const inspectCommentThreadVisibility = (
  editor: Editor,
  thread: CommentThread,
  attachment: CommentAttachment | null | undefined,
  hasLens: boolean,
  pinnedRoot?: RootKey
):
  | Readonly<{
      changeId?: string;
      elementId?: string;
      quote?: string;
      visible: true;
    }>
  | Readonly<{ visible: false }> => {
  if (!attachment) return { visible: false };

  let changeId: string | undefined;
  let elementId: string | undefined;
  let quote: string | undefined;

  if (attachment.type === 'range') {
    if (attachment.status !== 'attached') {
      const valueRoots = valueGet(editor).roots;
      const hasNamedRoots = Boolean(
        valueRoots && Object.keys(valueRoots).length > 0
      );

      if (
        hasLens ||
        hasNamedRoots ||
        (pinnedRoot !== undefined && pinnedRoot !== 'main')
      ) {
        return { visible: false };
      }
    } else {
      const attachmentRoot = selectionRoot(attachment.range) ?? 'main';

      if (attachmentRoot !== (pinnedRoot ?? 'main')) {
        return { visible: false };
      }

      if (hasLens) {
        const normalizedRoot =
          attachmentRoot !== 'main' ? attachmentRoot : undefined;
        const [start, end] = rangeEdges(attachment.range);
        const startNode = nodeGet(editor, start.path, normalizedRoot);
        const endNode = nodeGet(editor, end.path, normalizedRoot);
        if (!startNode || !endNode) {
          return { visible: false };
        }
        const visibleText = textString(editor, attachment.range);
        const attQuote = attachment.quote || '';
        if (attQuote && visibleText !== attQuote) {
          return { visible: false };
        }
        const rawExcerpt = thread.excerpt || '';
        const blockPath = start.path.slice(0, 1);
        if (
          rawExcerpt &&
          blockPath.length > 0 &&
          isLensPathPrunedContainer(editor, blockPath, normalizedRoot) &&
          visibleText !== rawExcerpt
        ) {
          return { visible: false };
        }
      }

      if (attachment.elementId) {
        ({ elementId } = attachment);
      }

      quote = hasLens
        ? textString(editor, attachment.range) || undefined
        : attachment.quote || thread.excerpt || undefined;
    }
  } else if (attachment.type === 'change') {
    if (!hasPlugin(editor, 'authored')) {
      return { visible: false };
    }

    const memberIds = new Set<string>();
    const group = resolveChangeGroup(editor, attachment.id);

    if (group) {
      for (const member of group.changes) {
        memberIds.add(member.id);
      }
    }
    if (attachment.members) {
      for (const member of attachment.members) {
        memberIds.add(member.id);
      }
    }

    const resolvedChanges: AuthoredChange[] = [];

    for (const id of memberIds) {
      const resolved = authoredChange(editor, id);

      if (resolved) resolvedChanges.push(resolved);
    }

    if (resolvedChanges.length === 0) {
      const valueRoots = valueGet(editor).roots;
      const hasNamedRoots = Boolean(
        valueRoots && Object.keys(valueRoots).length > 0
      );

      if (
        hasLens ||
        hasNamedRoots ||
        (pinnedRoot !== undefined && pinnedRoot !== 'main')
      ) {
        return { visible: false };
      }
    } else if (
      !resolvedChanges.every((change) =>
        isChangeVisible(change, pinnedRoot, editor)
      )
    ) {
      return { visible: false };
    }

    changeId = attachment.id;
    quote = hasLens ? undefined : thread.excerpt || undefined;
  }

  return Object.freeze({
    ...(changeId !== undefined ? { changeId } : {}),
    ...(elementId !== undefined ? { elementId } : {}),
    ...(quote !== undefined ? { quote } : {}),
    visible: true,
  });
};

export const isRangeTouchingPath = (
  range: Range,
  path: Path,
  pinnedRoot?: RootKey
): boolean => {
  if ((selectionRoot(range) ?? 'main') !== (pinnedRoot ?? 'main')) {
    return false;
  }

  return (
    rangeIncludes(range, path) ||
    pathIsAncestor(path, range.anchor.path) ||
    pathIsAncestor(path, range.focus.path)
  );
};

export const doesCommentTouchPath = (
  attachment: CommentAttachment | null | undefined,
  path: Path,
  pinnedRoot?: RootKey
): boolean => {
  if (!attachment) return false;
  if (attachment.type === 'range') {
    return (
      attachment.status === 'attached' &&
      isRangeTouchingPath(attachment.range, path, pinnedRoot)
    );
  }

  return attachment.ranges.some((range) =>
    isRangeTouchingPath(range, path, pinnedRoot)
  );
};
