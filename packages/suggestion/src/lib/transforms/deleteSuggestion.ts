import {
  type Path,
  type Point,
  type SlateEditor,
  type TElement,
  type TRange,
  type TSuggestionElement,
  ElementApi,
  KEYS,
  PathApi,
  PointApi,
  TextApi,
} from 'platejs';

import { BaseSuggestionPlugin } from '../BaseSuggestionPlugin';
import { findSuggestionProps } from '../queries/';
import {
  getInlineSuggestionData,
  getSuggestionKey,
  isCurrentUserSuggestion,
} from '../utils';
import { setSuggestionNodes } from './setSuggestionNodes';

/**
 * Suggest deletion one character at a time until target point is reached.
 * Suggest additions are safely deleted.
 */
export const deleteSuggestion = (
  editor: SlateEditor,
  at: TRange,
  {
    reverse,
  }: {
    reverse?: boolean;
  } = {}
) => {
  let resId: string | undefined;

  const getInlineEntryAt = (point: Point) =>
    editor.api.above<TElement>({
      at: point,
      match: (node) => ElementApi.isElement(node) && editor.api.isInline(node),
    });

  const getAdjacentInlineVoidEntry = (
    point: Point,
    {
      reverse,
    }: {
      reverse?: boolean;
    }
  ) => {
    try {
      const adjacentPath = reverse
        ? PathApi.previous(point.path)
        : PathApi.next(point.path);

      if (!adjacentPath) return;

      const entry = editor.api.node<TElement>(adjacentPath);

      if (
        entry &&
        ElementApi.isElement(entry[0]) &&
        editor.api.isInline(entry[0]) &&
        editor.api.isVoid(entry[0])
      ) {
        return entry;
      }
    } catch {}
  };

  const isBoundaryPoint = (
    point: Point,
    {
      reverse,
    }: {
      reverse?: boolean;
    }
  ) => {
    const range = editor.api.range(point.path);

    if (!range) return false;

    return reverse
      ? editor.api.isStart(point, range)
      : editor.api.isEnd(point, range);
  };

  const isBlockVoid = (node: TElement) =>
    editor.api.isVoid(node) && !editor.api.isInline(node);

  // Walks path siblings directly because editor.api.after/next skip
  // non-selectable void blocks (e.g. horizontal rules).
  const getFollowingBlockVoidEntry = (path: Path) => {
    let siblingBase = path;

    while (siblingBase.length > 0) {
      let candidatePath = PathApi.next(siblingBase);

      while (true) {
        const entry = editor.api.node(candidatePath);

        if (!entry) break;

        const [node, nodePath] = entry;

        if (!ElementApi.isElement(node)) return;
        if (isBlockVoid(node)) return [node, nodePath] as const;
        if (
          !ElementApi.isElement(node.children[0]) ||
          editor.api.isInline(node.children[0])
        ) {
          return;
        }

        candidatePath = [...candidatePath, 0];
      }

      siblingBase = PathApi.parent(siblingBase);
    }
  };

  editor.tf.withoutNormalizing(() => {
    const { anchor: from, focus: to } = at;

    const { id, createdAt } = findSuggestionProps(editor, {
      at: from,
      type: 'remove',
    });

    resId = id;

    const toRef = editor.api.pointRef(to);

    let pointCurrent: Point | undefined;

    while (true) {
      pointCurrent = editor.selection?.anchor;

      if (!pointCurrent) break;

      const pointTarget = toRef.current;

      if (!pointTarget) break;
      if (PointApi.equals(pointCurrent, pointTarget)) break;
      // don't delete across blocks
      if (
        !editor.api.isAt({
          at: { anchor: pointCurrent, focus: pointTarget },
          blocks: true,
        })
      ) {
        const inlineRange = reverse
          ? {
              anchor: pointTarget,
              focus: pointCurrent,
            }
          : {
              anchor: pointCurrent,
              focus: pointTarget,
            };
        // always 0 when across blocks
        const str = editor.api.string(inlineRange);
        const hasInlineNode = editor.api.some({
          at: inlineRange,
          match: (n) => ElementApi.isElement(n) && editor.api.isInline(n),
        });

        if (str.length === 0 && !hasInlineNode) break;
      }

      const getPoint = reverse ? editor.api.before : editor.api.after;

      const pointNext: Point | undefined = getPoint(pointCurrent, {
        unit: 'character',
      });

      if (!pointNext) break;

      let range: TRange = reverse
        ? {
            anchor: pointNext,
            focus: pointCurrent,
          }
        : {
            anchor: pointCurrent,
            focus: pointNext,
          };
      range = editor.api.unhangRange(range, { character: true });

      const inlineEntryAtNext = getInlineEntryAt(pointNext);
      const inlineEntryAtCurrent = inlineEntryAtNext
        ? undefined
        : getInlineEntryAt(pointCurrent);
      const canUseAdjacentInlineFallback = isBoundaryPoint(pointCurrent, {
        reverse,
      });
      const adjacentInlineEntry =
        inlineEntryAtNext ||
        inlineEntryAtCurrent ||
        !canUseAdjacentInlineFallback
          ? undefined
          : getAdjacentInlineVoidEntry(pointCurrent, { reverse });
      const inlineEntryAtCurrentIsNonSelectable =
        !!inlineEntryAtCurrent &&
        !editor.api.isSelectable(inlineEntryAtCurrent[0]);
      const adjacentInlineEntryIsNonSelectable =
        !!adjacentInlineEntry &&
        !editor.api.isSelectable(adjacentInlineEntry[0]);
      const inlineEntry =
        inlineEntryAtNext ??
        (inlineEntryAtCurrentIsNonSelectable
          ? inlineEntryAtCurrent
          : undefined) ??
        (adjacentInlineEntryIsNonSelectable ? adjacentInlineEntry : undefined);
      const pointCurrentInsideInline =
        !!inlineEntry && PathApi.isAncestor(inlineEntry[1], pointCurrent.path);

      if (
        inlineEntry &&
        editor.api.isVoid(inlineEntry[0]) &&
        (!inlineEntryAtNext || !pointCurrentInsideInline)
      ) {
        editor.tf.setNodes(
          {
            [getSuggestionKey(id)]: {
              id,
              createdAt,
              type: 'remove',
              userId: editor.getOptions(BaseSuggestionPlugin).currentUserId!,
            },
            [KEYS.suggestion]: true,
          },
          { at: inlineEntry[1] }
        );

        const beforeInlineElement = editor.api.before(inlineEntry[1]);
        const targetIsInsideInlineElement =
          PathApi.equals(inlineEntry[1], pointTarget.path) ||
          PathApi.isAncestor(inlineEntry[1], pointTarget.path);

        if (reverse) {
          if (beforeInlineElement) {
            editor.tf.select(beforeInlineElement);

            if (
              !targetIsInsideInlineElement &&
              !PointApi.equals(beforeInlineElement, pointTarget)
            ) {
              continue;
            }
          }

          break;
        }

        const afterInlineElement = editor.api.after(inlineEntry[1]);

        if (afterInlineElement) {
          editor.tf.select(afterInlineElement);

          if (!PointApi.equals(afterInlineElement, pointTarget)) {
            continue;
          }
        } else if (beforeInlineElement) {
          editor.tf.select(beforeInlineElement);
        }

        break;
      }

      // if the current point is in block addition suggestion, delete block
      const entryBlock = editor.api.node<TElement>({
        at: pointCurrent,
        block: true,
        match: (n) =>
          n[KEYS.suggestion] &&
          TextApi.isText(n) &&
          getInlineSuggestionData(n)?.type === 'insert' &&
          isCurrentUserSuggestion(editor, n),
      });

      if (
        entryBlock &&
        editor.api.isStart(pointCurrent, entryBlock[1]) &&
        editor.api.isEmpty(entryBlock[0] as any)
      ) {
        editor.tf.removeNodes({
          at: entryBlock[1],
        });

        continue;
      }
      // if the range is across blocks, delete the line break
      if (editor.api.isAt({ at: range, blocks: true })) {
        const previousAboveNode = editor.api.above({ at: range.anchor });

        if (previousAboveNode && ElementApi.isElement(previousAboveNode[0])) {
          const isBlockSuggestion = editor
            .getApi(BaseSuggestionPlugin)
            .suggestion.isBlockSuggestion(previousAboveNode[0]);

          if (isBlockSuggestion) {
            const node = previousAboveNode[0] as TSuggestionElement;

            if (node.suggestion.type === 'insert') {
              editor
                .getApi(BaseSuggestionPlugin)
                .suggestion.withoutSuggestions(() => {
                  editor.tf.unsetNodes([KEYS.suggestion], {
                    at: previousAboveNode[1],
                  });
                  editor.tf.mergeNodes({
                    at: PathApi.next(previousAboveNode[1]),
                  });
                });
            }
            if (node.suggestion.type === 'remove') {
              editor.tf.move({
                reverse,
                unit: 'character',
              });
            }
            break;
          }

          if (!isBlockSuggestion) {
            const isPreviousBlockVoid = isBlockVoid(previousAboveNode[0]);
            const followingBlockVoidEntry =
              reverse || isPreviousBlockVoid
                ? undefined
                : getFollowingBlockVoidEntry(previousAboveNode[1]);

            if (followingBlockVoidEntry) {
              const suggestionApi =
                editor.getApi(BaseSuggestionPlugin).suggestion;
              const voidSuggestion = suggestionApi.suggestionData(
                followingBlockVoidEntry[0]
              );
              const currentUserId =
                editor.getOptions(BaseSuggestionPlugin).currentUserId;

              if (
                voidSuggestion?.type === 'insert' &&
                voidSuggestion.userId === currentUserId
              ) {
                suggestionApi.withoutSuggestions(() => {
                  editor.tf.removeNodes({ at: followingBlockVoidEntry[1] });
                });
              } else if (!voidSuggestion) {
                editor.tf.setNodes(
                  {
                    [KEYS.suggestion]: {
                      createdAt,
                      id,
                      type: 'remove',
                      userId: currentUserId!,
                    },
                  },
                  { at: followingBlockVoidEntry[1] }
                );
              }
              // Keep selection in the anchor block so expanded text replacement
              // stays out of a selectable void block.
              break;
            }

            editor.tf.setNodes(
              {
                [KEYS.suggestion]: {
                  createdAt,
                  id,
                  type: 'remove',
                  userId:
                    editor.getOptions(BaseSuggestionPlugin).currentUserId!,
                  ...(isPreviousBlockVoid ? {} : { isLineBreak: true }),
                },
              },
              { at: previousAboveNode[1] }
            );
            editor.tf.move({
              reverse,
              unit: 'character',
            });
            break;
          }
        }

        break;
      }
      // move selection if still the same
      if (PointApi.equals(pointCurrent, editor.selection!.anchor)) {
        editor.tf.move({
          reverse,
          unit: 'character',
        });
      }

      // if the current point is in addition suggestion, delete
      const entryText = editor.getApi(BaseSuggestionPlugin).suggestion.node({
        at: range,
        isText: true,
        match: (n) =>
          TextApi.isText(n) &&
          getInlineSuggestionData(n)?.type === 'insert' &&
          isCurrentUserSuggestion(editor, n),
      });

      if (entryText) {
        editor.tf.delete({ at: range, unit: 'character' });

        continue;
      }

      setSuggestionNodes(editor, {
        at: range,
        createdAt: createdAt as number,
        includeInlineElements: false,
        suggestionDeletion: true,
        suggestionId: id,
      });
    }
  });

  return resId;
};
