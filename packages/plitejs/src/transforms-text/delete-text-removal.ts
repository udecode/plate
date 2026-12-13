import { createScopedAnchor } from '../core/anchor';
import { getEditorSchema } from '../core/editor-runtime';
import {
  after as editorAfter,
  getChildren as editorGetChildren,
  hasPath as editorHasPath,
  leaf as editorLeaf,
  point as editorPoint,
} from '../core/editor-static-api';
import { applyBuiltDocumentChange } from '../core/transaction-step';
import { nodes as getNodes } from '../editor/nodes';
import {
  LocationApi,
  NodeApi,
  type Path,
  PathApi,
  type Point,
  PointApi,
  RangeApi,
  SelectionApi,
} from '../interfaces';
import type { AnyEditor as Editor } from '../interfaces/editor';
import { getDefined } from '../internal/get-defined';
import {
  type DeletePathTarget,
  type DeleteRangePlan,
  getCurrentNode,
  getLivePoint,
  matchPointRootVisibility,
  type TransactionWriter,
} from './delete-text-plan';
import { maybeMergeAdjacentTextAt } from './delete-text-structural-cleanup';

const resolveRemovalEndPoint = (
  editor: Editor,
  plan: DeleteRangePlan,
  startPoint: Point | null | undefined,
  endPoint: Point | null | undefined
) => {
  const liveEndPoint = getLivePoint(editor, endPoint);

  if (liveEndPoint) {
    return liveEndPoint;
  }

  const liveStartPoint = getLivePoint(editor, startPoint);

  if (!liveStartPoint) {
    return editorGetChildren(editor).length > 0
      ? editorPoint(editor, [], { edge: 'start' })
      : null;
  }

  const nextPoint = editorAfter(editor, liveStartPoint, {
    distance: 1,
    unit: 'offset',
    voids: true,
  });

  if (nextPoint) {
    return nextPoint;
  }

  if (!plan.isAcrossBlocks) {
    return liveStartPoint;
  }

  return null;
};

export const deletePathTarget = (
  editor: Editor,
  target: DeletePathTarget,
  tx: TransactionWriter,
  select: boolean
) => {
  const fallbackAnchor = target.fallbackPoint
    ? createScopedAnchor(editor, target.fallbackPoint, {
        association: target.fallbackAssociation,
        deletion: 'nearest',
      })
    : null;

  applyBuiltDocumentChange(editor, (builder, root) =>
    builder.removeNode(root, target.path)
  );

  if (editorHasPath(editor, target.path)) {
    maybeMergeAdjacentTextAt(editor, target.path);
  }

  const fallbackPoint = fallbackAnchor?.release();

  if (select && fallbackPoint) {
    tx.setSelection(
      SelectionApi.text({
        anchor: fallbackPoint,
        focus: fallbackPoint,
      })
    );
  }
};

const collectDeleteMatchPaths = (editor: Editor, plan: DeleteRangePlan) => {
  const matches: Path[] = [];
  const seenMatchKeys = new Set<string>();
  let lastPath: Path | undefined;
  const addMatch = (path: Path) => {
    const key = path.join(',');

    if (!seenMatchKeys.has(key)) {
      seenMatchKeys.add(key);
      matches.push(path);
    }
    lastPath = path;
  };
  const maybeAddFullySelectedInline = (path: Path) => {
    if (!editorHasPath(editor, path)) {
      return;
    }

    const node = getCurrentNode(editor, path);

    if (!NodeApi.isElement(node) || !getEditorSchema(editor).isInline(node)) {
      return;
    }

    const inlineStart = editorPoint(editor, path, { edge: 'start' });
    const inlineEnd = editorPoint(editor, path, { edge: 'end' });
    const [rangeStart, rangeEnd] = RangeApi.edges(plan.effectiveRange);

    if (
      PointApi.compare(rangeStart, inlineStart) <= 0 &&
      PointApi.compare(rangeEnd, inlineEnd) >= 0 &&
      (PointApi.compare(rangeStart, inlineStart) < 0 ||
        PointApi.compare(rangeEnd, inlineEnd) > 0)
    ) {
      addMatch(path);
    }
  };

  for (const [node, path] of getNodes(editor, {
    at: plan.effectiveRange,
    voids: plan.voids,
  })) {
    if (lastPath && PathApi.compare(path, lastPath) === 0) {
      continue;
    }

    if (
      plan.preserveEndBlock &&
      plan.effectiveEndBlockPath &&
      PathApi.isAncestor(plan.effectiveEndBlockPath, path)
    ) {
      lastPath = path;
      continue;
    }

    if (NodeApi.isElement(node) && getEditorSchema(editor).isInline(node)) {
      const inlineStart = editorPoint(editor, path, { edge: 'start' });
      const inlineEnd = editorPoint(editor, path, { edge: 'end' });
      const [rangeStart, rangeEnd] = RangeApi.edges(plan.effectiveRange);

      if (
        PointApi.compare(rangeStart, inlineStart) <= 0 &&
        PointApi.compare(rangeEnd, inlineEnd) >= 0 &&
        (PointApi.compare(rangeStart, inlineStart) < 0 ||
          PointApi.compare(rangeEnd, inlineEnd) > 0)
      ) {
        addMatch(path);
        continue;
      }
    }

    if (
      !PathApi.isCommon(path, plan.start.path) &&
      !PathApi.isCommon(path, plan.end.path)
    ) {
      addMatch(path);
      continue;
    }

    if (
      !plan.voids &&
      NodeApi.isElement(node) &&
      (getEditorSchema(editor).isVoid(node) ||
        getEditorSchema(editor).isReadOnly(node))
    ) {
      addMatch(path);
    }
  }

  for (const point of [plan.start, plan.end]) {
    for (let depth = point.path.length - 1; depth > 0; depth -= 1) {
      maybeAddFullySelectedInline(point.path.slice(0, depth));
    }
  }

  return matches;
};

const readAncestorsClosingAtEnd = (editor: Editor, plan: DeleteRangePlan) => {
  const chain: Path[] = [];

  if (
    plan.isSingleText ||
    (plan.isAcrossBlocks &&
      (!plan.preserveEmptyStartBlockPath ||
        plan.preserveEndBlock ||
        plan.originalEndAtEffectiveEndStart ||
        !plan.effectiveStartBlockPath ||
        plan.effectiveStartBlockPath[0] !== plan.end.path[0]))
  ) {
    return chain;
  }

  const originalEnd =
    !plan.hanging && plan.initialAt && LocationApi.isRange(plan.initialAt)
      ? matchPointRootVisibility(RangeApi.end(plan.initialAt), plan.end)
      : null;
  const common = PathApi.common(plan.start.path, plan.end.path);

  for (let depth = plan.end.path.length - 1; depth > common.length; depth--) {
    const path = plan.end.path.slice(0, depth);

    if (
      !PointApi.equals(editorPoint(editor, path, { edge: 'end' }), plan.end)
    ) {
      break;
    }
    if (
      originalEnd &&
      PointApi.equals(editorPoint(editor, path, { edge: 'start' }), originalEnd)
    ) {
      break;
    }
    chain.push(path);
  }

  return chain;
};

const EMPTY_REMOVAL_CHILDREN: readonly never[] = [];

const buildDisjointRemovalRuns = (paths: readonly Path[]) => {
  const ordered = [...paths].sort(PathApi.compare);
  const runs: Array<{
    children: readonly never[];
    index: number;
    path: Path;
    removeCount: number;
  }> = [];
  let prevPath: Path | null = null;

  for (const path of ordered) {
    if (path.length === 0) return null;
    if (prevPath && PathApi.isCommon(prevPath, path)) return null;
    prevPath = path;

    const parentPath = path.slice(0, -1);
    const index = getDefined(path.at(-1));
    const lastRun = runs.at(-1);

    if (
      lastRun &&
      PathApi.equals(lastRun.path, parentPath) &&
      lastRun.index + lastRun.removeCount === index
    ) {
      lastRun.removeCount += 1;
    } else {
      runs.push({
        children: EMPTY_REMOVAL_CHILDREN,
        index,
        path: parentPath,
        removeCount: 1,
      });
    }
  }

  return runs;
};

export const removeDeleteContents = (editor: Editor, plan: DeleteRangePlan) => {
  const deleteMatchPaths = collectDeleteMatchPaths(editor, plan);
  const skipStartText = deleteMatchPaths.some((path) =>
    PathApi.isCommon(path, plan.start.path)
  );
  const skipEndText = deleteMatchPaths.some((path) =>
    PathApi.isCommon(path, plan.end.path)
  );
  const endChain = readAncestorsClosingAtEnd(editor, plan).map((path) =>
    createScopedAnchor(editor, path, {
      association: 'forward',
      deletion: 'drop',
    })
  );
  const startAnchor = createScopedAnchor(editor, plan.start, {
    association: 'backward',
    deletion: 'nearest',
  });
  const endAnchor = createScopedAnchor(editor, plan.end, {
    association: 'forward',
    deletion: 'nearest',
  });
  const startBlockAnchor = plan.startJoinBlockPath
    ? createScopedAnchor(editor, plan.startJoinBlockPath, {
        association: 'forward',
        deletion: 'drop',
      })
    : null;
  let removedContent = false;

  if (!plan.isSingleText && !plan.startNonEditable && !skipStartText) {
    const point = getDefined(startAnchor.resolve());
    const [node] = editorLeaf(editor, point);
    const text = node.text.slice(plan.start.offset);

    if (text.length > 0) {
      applyBuiltDocumentChange(editor, (builder, root) =>
        builder.removeText(root, point.path, plan.start.offset, text)
      );
      removedContent = true;
    }
  }

  // `removeText` above only edits text inside `plan.start.path` and never
  // shifts or removes node paths, so `deleteMatchPaths` stays exact without
  // allocating a scoped anchor per deleted block.
  const pathsToRemove = deleteMatchPaths.slice().reverse();

  for (const path of pathsToRemove) {
    const node = getCurrentNode(editor, path);

    if (!NodeApi.isText(node) || node.text.length > 0) {
      removedContent = true;
    }
  }

  if (pathsToRemove.length === 1) {
    applyBuiltDocumentChange(editor, (builder, root) =>
      builder.removeNode(root, pathsToRemove[0])
    );
  } else if (pathsToRemove.length > 1) {
    const runs = buildDisjointRemovalRuns(pathsToRemove);

    if (runs && runs.length === 1) {
      const only = runs[0];

      applyBuiltDocumentChange(editor, (builder, root) =>
        builder.replaceChildren(
          root,
          only.path,
          only.index,
          only.removeCount,
          []
        )
      );
    } else if (runs && runs.length > 1) {
      applyBuiltDocumentChange(editor, (builder, root) =>
        builder.replaceChildRuns(root, runs)
      );
    } else {
      for (const path of pathsToRemove) {
        applyBuiltDocumentChange(editor, (builder, root) =>
          builder.removeNode(root, path)
        );
      }
    }
  }

  if (!plan.endNonEditable && !plan.preserveEndBlock && !skipEndText) {
    const point =
      resolveRemovalEndPoint(
        editor,
        plan,
        startAnchor.resolve(),
        endAnchor.resolve()
      ) ?? getLivePoint(editor, startAnchor.resolve());

    if (!point) {
      throw new Error('deleteAt could not resolve a surviving end point');
    }

    const [node] = editorLeaf(editor, point);
    const offset = plan.isSingleText ? plan.start.offset : 0;
    const text = node.text.slice(offset, plan.end.offset);

    if (text.length > 0) {
      applyBuiltDocumentChange(editor, (builder, root) =>
        builder.removeText(root, point.path, offset, text)
      );
      removedContent = true;
    }
  }

  return {
    startAnchor,
    endAnchor,
    startBlockAnchor,
    endChain,
    removedContent,
  };
};
