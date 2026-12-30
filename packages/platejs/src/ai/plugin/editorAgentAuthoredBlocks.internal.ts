import { type AuthoredChange, authoredChange } from '../../authored';
import {
  type Editor,
  elementOf,
  ends,
  hasPlugin,
  type Span,
  valueOf,
} from '../../core';
import { selectionRoot } from '../../core/tree-selection';
import {
  hasHiddenAuthoredChangeOccurrence,
  isLensPathPrunedContainer,
} from './aiDraftRuntime.internal';
import {
  type AIVisibilityLens,
  getEditorEffectiveLens,
  isEditorLensView,
} from './aiPolicy.internal';
import {
  blockAtPath,
  type IndexPath as Path,
  normalizeRoot,
  pathOfBlock,
  plainTextOfNodes,
} from './aiTree.internal';
import type { CommentChangeMember } from './editorAgentTypes.internal';

type RootKey = string;

export const summarizeAuthoredChange = (
  _editor: Editor,
  change: AuthoredChange
): string => {
  if (change.parts.length === 0) {
    return 'suggestion';
  }

  const fragments: string[] = [];

  for (const part of change.parts) {
    const partText = plainTextOfNodes(part.content.value.children).trim();
    if (part.kind === 'insert') {
      fragments.push(partText ? `insert "${partText}"` : 'insert');
    } else if (part.kind === 'delete') {
      fragments.push(partText ? `delete "${partText}"` : 'delete');
    } else if (part.kind === 'format') {
      fragments.push(partText ? `format "${partText}"` : 'format');
    } else if (part.kind === 'move') {
      fragments.push(partText ? `move "${partText}"` : 'move');
    }
  }

  const combined = fragments.join('; ').trim();
  if (!combined) return 'suggestion';
  return combined.length <= 200 ? combined : `${combined.slice(0, 197)}...`;
};

export const isChangeVisible = (
  change: AuthoredChange,
  root?: RootKey,
  editor?: Editor,
  lens?: AIVisibilityLens
): boolean => {
  const normalizedTargetRoot = normalizeRoot(root);

  if (change.parts.length === 0) {
    if (normalizedTargetRoot !== undefined) return false;
    if (editor) {
      const valueRoots = valueOf(editor).roots;
      const hasNamedRoots = Boolean(
        valueRoots && Object.keys(valueRoots).length > 0
      );
      if (
        hasNamedRoots ||
        isEditorLensView(editor) ||
        getEditorEffectiveLens(editor, lens) !== null
      ) {
        return false;
      }
    }
    return true;
  }

  for (const part of change.parts) {
    const partRoot = normalizeRoot(selectionRoot(part.base));
    if (partRoot !== normalizedTargetRoot) return false;
  }

  if (
    editor &&
    (isEditorLensView(editor) || getEditorEffectiveLens(editor, lens))
  ) {
    if (
      hasHiddenAuthoredChangeOccurrence(
        editor,
        change.id,
        normalizedTargetRoot,
        lens
      )
    ) {
      return false;
    }
    for (const part of change.parts) {
      if (part.node) {
        const blk = elementOf(editor, part.node);
        if (!blk) {
          if (part.kind === 'insert') continue;
          return false;
        }
        const p = pathOfBlock(editor, blk);
        if (
          p.length > 0 &&
          isLensPathPrunedContainer(editor, p, normalizedTargetRoot, lens)
        ) {
          return false;
        }
      }
    }
  }

  return true;
};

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
  if (!direct) return null;

  return Object.freeze({
    changes: Object.freeze([direct]),
    groupId: direct.id,
    members: Object.freeze([Object.freeze({ id: direct.id })]),
  });
};

export const isRangeTouchingPath = (
  editor: Editor,
  range: Span,
  path: Path,
  pinnedRoot?: RootKey
): boolean => {
  const normalizedPinned = normalizeRoot(pinnedRoot);
  if (normalizeRoot(selectionRoot(range)) !== normalizedPinned) {
    return false;
  }
  const blk = blockAtPath(editor, path, normalizedPinned);
  if (!blk) return false;
  const { from, to } = ends(range);
  return from <= blk.end + 1 && to >= blk.at;
};
