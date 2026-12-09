import type { JsonNode } from '../core/change/tokens';
import { getEditorSchema } from '../core/editor-runtime';
import { toPublicRoot } from '../core/public-root';
import {
  applyBuiltDocumentChange,
  getChildList,
  getEditorUpdateRoot,
  getSetSite,
  profileCoreDuration,
} from '../core/public-state';
import { canReplaceChildrenWithText } from '../core/writable-text';
import { isStructuralEdge, readTextEdge } from '../editor/point';
import {
  type Descendant,
  NodeApi,
  type Point,
  SelectionApi,
} from '../interfaces';
import type { AnyEditor as Editor } from '../interfaces/editor';
import { isBlock as editorIsBlock } from '../interfaces/editor';
import { getDefined } from '../internal/get-defined';
import { readSharedGridCell } from './delete-text-grid';
import type { DeleteRangePlan } from './delete-text-plan';

export type WholeTopLevelBlockRange = Readonly<{
  endIndex: number;
  landing: Point;
  startIndex: number;
}>;

const updateRootIsSet = (editor: Editor) => {
  const site = getSetSite(editor);

  return site.schema.isSetRoot(getEditorUpdateRoot(editor), site);
};

export const getWholeTopLevelBlockRange = (
  editor: Editor,
  plan: DeleteRangePlan
): WholeTopLevelBlockRange | null => {
  if (
    plan.isCollapsed ||
    plan.startNonEditable ||
    plan.endNonEditable ||
    plan.preserveEmptyStartBlockPath ||
    !plan.isAcrossBlocks ||
    updateRootIsSet(editor)
  ) {
    return null;
  }

  const startIndex = plan.start.path[0];
  const endIndex = plan.end.path[0];
  const editorChildren = getChildList(editor);

  if (startIndex == null || endIndex == null) {
    return null;
  }

  const startNode = editorChildren.at(startIndex);
  const endNode = editorChildren.at(endIndex);

  if (!startNode || !endNode) {
    return null;
  }

  const coversWholeEdgeRange = profileCoreDuration(
    'delete-whole-range-edge-check',
    () =>
      isStructuralEdge(startNode, [startIndex], plan.start, 'start') &&
      isStructuralEdge(endNode, [endIndex], plan.end, 'end')
  );

  if (
    !coversWholeEdgeRange ||
    readSharedGridCell(editor, plan.effectiveRange)
  ) {
    return null;
  }

  const containsOnlyBlocks = profileCoreDuration(
    'delete-whole-range-block-scan',
    () => {
      for (let index = startIndex; index <= endIndex; index += 1) {
        const node = editorChildren.at(index);

        if (!NodeApi.isElement(node) || !editorIsBlock(editor, node)) {
          return false;
        }
      }

      return true;
    }
  );

  if (!containsOnlyBlocks) {
    return null;
  }

  if (startIndex === 0 && endIndex === editorChildren.length - 1) {
    return canReplaceChildrenWithText(getEditorSchema(editor), startNode)
      ? { endIndex, landing: { offset: 0, path: [0, 0] }, startIndex }
      : null;
  }

  const landing =
    (endIndex + 1 < editorChildren.length
      ? readTextEdge(editor, [endIndex + 1], 'start')
      : null) ??
    (startIndex > 0 ? readTextEdge(editor, [startIndex - 1], 'end') : null);

  return landing ? { endIndex, landing, startIndex } : null;
};

export const deleteWholeTopLevelBlockRange = (
  editor: Editor,
  range: WholeTopLevelBlockRange,
  select = true
): Point => {
  const { endIndex, landing, startIndex } = range;
  const children = getChildList(editor);
  const startBlock = getDefined(children.at(startIndex));
  const removedCount = endIndex - startIndex + 1;
  const wholeDocument = removedCount === children.length;
  const root = getEditorUpdateRoot(editor);
  const schema = getEditorSchema(editor);
  const rootContent = schema.getRootContent(root);
  const remainingCount = children.length - removedCount;
  let requiredRemainder: Descendant | null = null;
  let requiredRemainderCaret: Point | null = null;

  if (
    !wholeDocument &&
    endIndex === children.length - 1 &&
    rootContent != null &&
    remainingCount < (rootContent.min ?? 0)
  ) {
    try {
      const candidate = schema.tryCreateDefaultChild({
        at: [startIndex],
        root: toPublicRoot(root),
      });
      const removing = Array.from(
        { length: removedCount },
        (_, offset) => startIndex + offset
      );

      if (
        candidate &&
        schema.canPlaceAtPath([startIndex], [candidate], { removing, root })
      ) {
        const [firstNode, relativePath] = NodeApi.first(candidate, []);

        if (NodeApi.isText(firstNode)) {
          requiredRemainder = candidate;
          requiredRemainderCaret = {
            offset: 0,
            path: [startIndex, ...relativePath],
          };
        }
      }
    } catch {
      requiredRemainder = null;
      requiredRemainderCaret = null;
    }
  }

  const caret =
    requiredRemainderCaret ??
    (landing.path[0] > endIndex
      ? {
          ...landing,
          path: [landing.path[0] - removedCount, ...landing.path.slice(1)],
        }
      : landing);

  profileCoreDuration('delete-whole-range-apply', () => {
    const replacements: readonly JsonNode[] =
      wholeDocument && NodeApi.isElement(startBlock)
        ? [{ ...startBlock, children: [{ text: '' }] }]
        : requiredRemainder
          ? [requiredRemainder]
          : [];

    applyBuiltDocumentChange(
      editor,
      (builder) =>
        builder.replaceChildren(
          root,
          [],
          startIndex,
          removedCount,
          replacements
        ),
      select
        ? {
            selection: {
              root,
              value: SelectionApi.text({ anchor: caret, focus: caret }),
            },
          }
        : undefined
    );
  });

  return caret;
};
