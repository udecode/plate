import {
  type AuthoredPolicyPortApi,
  type DocumentValue,
  getNodeAtDoc,
  pathEquals,
  pathIsAncestor,
  sameValue,
  type Step,
} from '../core';
import {
  editsStruckGrid,
  gridTargets,
  hasPendingMarks,
} from './grid-conflicts';
import { collectTableGridMarkIds, getTableGridPending } from './grid-pending';
import {
  isStruckNode,
  isTableCellElement,
  isTableElement,
  isTableRowElement,
} from './node-helpers';
import { collectAllInlineAuthored } from './review/inline';
import { stepIntroducesInlineAuthored } from './verdict-helpers';

export function captureGridReplay(
  commit: import('../core').Commit | undefined,
  refuse: () => void
): ReturnType<NonNullable<AuthoredPolicyPortApi['captureReplayGuard']>> {
  const origins = commit
    ? gridTargets(commit.before, commit.after, commit.steps).map(
        ({ path, root }) => {
          const before = getNodeAtDoc(commit.before, path, root);
          const after = getNodeAtDoc(commit.after, path, root);
          return {
            path,
            root,
            before: isTableElement(before) ? before : null,
            after: isTableElement(after) ? after : null,
          };
        }
      )
    : [];
  const decision =
    commit?.meta.origin === 'authored:accept' ||
    commit?.meta.origin === 'authored:reject' ||
    commit?.meta.origin === 'authored:decide';
  if (commit && !decision && origins.length === 0) return undefined;
  const restored = !commit;
  const span = commit?.steps.flatMap((s) =>
    'path' in s ? [s.path[0] ?? ('index' in s ? s.index : 0)] : []
  );
  const first =
    span?.reduce((min, index) => Math.min(min, index), Infinity) ?? 0;
  const last = span?.reduce((max, index) => Math.max(max, index), 0) ?? 0;
  let changed = false;
  let displaced = false;
  const conflict = (
    doc: DocumentValue,
    steps: readonly Step[],
    undo: boolean
  ): boolean => {
    if (displaced) return true;
    if (!origins.length) {
      if (!decision && editsStruckGrid(doc, steps)) return true;
      if (!restored) return false;
      return gridTargets(doc, doc, steps).some(({ path, root }) => {
        const current = getNodeAtDoc(doc, path, root);
        return (
          (current && hasPendingMarks(current)) ||
          steps.some(stepIntroducesInlineAuthored)
        );
      });
    }
    for (const { path, root, before, after } of origins) {
      const expected = undo ? after : before;
      const target = undo ? before : after;
      const expectedIds = expected && collectTableGridMarkIds(expected);
      const targetIds = target && collectTableGridMarkIds(target);
      if (
        target &&
        targetIds &&
        targetIds.size > 1 &&
        (!expected ||
          isStruckNode(target) ||
          (getTableGridPending(target).hasPendingRow &&
            getTableGridPending(target).hasPendingColumn))
      ) {
        return true;
      }
      const current = getNodeAtDoc(doc, path, root);
      const moved =
        path.length === 1 && expected?.id && expected.id !== current?.id
          ? (root && doc.roots && Object.hasOwn(doc.roots, root)
              ? doc.roots[root]
              : doc.children
            )?.find((n) => isTableElement(n) && n.id === expected.id)
          : null;
      const live = isTableElement(moved)
        ? moved
        : isTableElement(current)
          ? current
          : null;
      if (!changed && sameValue(live, expected)) continue;
      if (!expected && !live && path.length === 1) continue;
      const originalHeld =
        (before && hasPendingMarks(before)) ||
        (after && hasPendingMarks(after));
      if (!originalHeld && (!live || !hasPendingMarks(live))) continue;
      const own =
        !decision &&
        before &&
        after &&
        collectTableGridMarkIds(after).size >
          collectTableGridMarkIds(before).size;
      if ((decision || own) && expected && sameValue(live, expected)) continue;
      if (
        own &&
        undo &&
        live &&
        expected &&
        expectedIds &&
        sameValue([...collectTableGridMarkIds(live)], [...expectedIds]) &&
        live.children.length === expected.children.length &&
        live.children.every((row, i) => {
          const prev = expected.children[i];
          return (
            isTableRowElement(row) &&
            isTableRowElement(prev) &&
            row.children.length === prev.children.length
          );
        })
      ) {
        const ids = new Set(
          collectAllInlineAuthored({ children: [expected] }).map(
            (item) => item.id
          )
        );
        if (
          steps.every(
            (step) =>
              step.kind !== 'spliceChildren' ||
              step.removed.every((node) =>
                collectAllInlineAuthored({ children: [node] }).every((item) =>
                  ids.has(item.id)
                )
              )
          )
        ) {
          continue;
        }
      }
      return true;
    }
    return false;
  };
  return {
    allow(doc, steps, undo) {
      if (!conflict(doc, steps, undo)) return true;
      refuse();
      return false;
    },
    rebase(steps, rebased) {
      if (origins.length === 0) return rebased;
      displaced ||= rebased.length === 0;
      changed ||= steps.some((s) => {
        if (s.kind === 'moveNode') return true;
        if (!('path' in s)) return false;
        if (s.path.length) return s.path[0] >= first && s.path[0] <= last;
        return (
          s.kind === 'spliceChildren' &&
          s.index <= last + 1 &&
          s.index + s.removed.length >= first
        );
      });
      if (displaced) return null;
      if (!changed) return rebased;
      // An absent row cannot receive peer column inserts. Restore its
      // empty cells at the same column positions as the surviving rows.
      return rebased.map((step) => {
        if (
          step.kind !== 'spliceChildren' ||
          !step.insert.length ||
          !step.insert.every(isTableRowElement)
        ) {
          return step;
        }
        const table = origins.find(
          (o) => o.root === step.root && pathEquals(o.path, step.path)
        )?.after;
        if (!table || hasPendingMarks(table)) return step;
        const cells = steps.filter(
          (s): s is Extract<Step, { kind: 'spliceChildren' }> =>
            s.kind === 'spliceChildren' &&
            s.root === step.root &&
            s.path.length === step.path.length + 1 &&
            pathIsAncestor(step.path, s.path) &&
            !s.removed.length &&
            s.insert.length > 0 &&
            s.insert.every(isTableCellElement)
        );
        const column = cells[0];
        if (
          !column ||
          cells.length !== table.children.length ||
          !cells.every(
            (s) =>
              s.index === column.index &&
              s.insert.length === column.insert.length
          ) ||
          new Set(cells.map((s) => s.path.at(-1))).size !==
            table.children.length
        ) {
          return step;
        }
        return {
          ...step,
          insert: step.insert.map((row) => {
            const children = [...row.children];
            children.splice(
              column.index,
              0,
              ...column.insert.map((cell) => ({
                type: isTableCellElement(cell) ? cell.type : 'tableCell',
                children: [{ type: 'paragraph', children: [{ text: '' }] }],
              }))
            );
            return { ...row, children };
          }),
        };
      });
    },
  };
}
