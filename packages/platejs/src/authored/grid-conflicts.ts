import {
  type Descendant,
  type DocumentValue,
  getNodeAtDoc,
  isElementNode,
  type Path,
  type Step,
} from '../core';
import { getTableGridPending } from './grid-pending';
import {
  getAuthoredEntries,
  isStruckNode,
  isTableCellElement,
  isTableElement,
  isTableRowElement,
} from './node-helpers';

export function conflictsWithGridEdit(
  doc: DocumentValue,
  steps: readonly Step[]
): boolean {
  const conflicts = (
    path: Path,
    root: string | undefined,
    removingRows = false
  ) => {
    for (let depth = 0; depth <= 2 && depth < path.length; depth++) {
      const table = getNodeAtDoc(doc, path.slice(0, path.length - depth), root);
      if (!isTableElement(table)) continue;
      if (removingRows && depth === 0) return false;
      const pending = getTableGridPending(table);
      return (
        pending.hasPendingColumn ||
        pending.hasPendingRow ||
        pending.hasPendingColumnWidths ||
        pending.hasPendingSpan ||
        pending.hasStruckTable
      );
    }
    return false;
  };
  const containsDeletion = (node: Descendant): boolean =>
    isStruckNode(node) ||
    (isElementNode(node) && node.children.some(containsDeletion));
  return steps.some((step) => {
    switch (step.kind) {
      case 'moveNode': {
        if (isTableElement(getNodeAtDoc(doc, step.from, step.fromRoot))) {
          return false;
        }
        return (
          conflicts(step.from, step.fromRoot) || conflicts(step.to, step.toRoot)
        );
      }
      case 'setProps': {
        return conflicts(step.path, step.root);
      }
      case 'spliceChildren': {
        const parent = getNodeAtDoc(doc, step.path, step.root);
        if (isTableRowElement(parent)) {
          if (step.removed.some(containsDeletion)) return true;
          if (step.index === parent.children.length && !step.removed.length) {
            const table = getNodeAtDoc(doc, step.path.slice(0, -1), step.root);
            if (
              isTableElement(table) &&
              table.children.some(
                (row) =>
                  isTableRowElement(row) &&
                  row.children.length >= step.index + step.insert.length
              )
            ) {
              return false;
            }
          }
        } else if (!isTableElement(parent)) return false;
        return conflicts(step.path, step.root, step.insert.length === 0);
      }
      default: {
        return false;
      }
    }
  });
}

export function gridTargets(
  before: DocumentValue,
  after: DocumentValue,
  steps: readonly Step[]
) {
  const targets = new Map<string, { path: Path; root?: string }>();
  const add = (path: Path, root?: string) => {
    targets.set(JSON.stringify([root, path]), { path, root });
  };
  const addAncestor = (path: Path, root: string | undefined, depth: number) => {
    for (let i = 0; i <= depth && i < path.length; i++) {
      const prefix = path.slice(0, path.length - i);
      if (
        isTableElement(getNodeAtDoc(before, prefix, root)) ||
        isTableElement(getNodeAtDoc(after, prefix, root))
      ) {
        add(prefix, root);
        break;
      }
    }
  };
  for (const step of steps) {
    if (step.kind === 'moveNode') {
      addAncestor(step.from, step.fromRoot, 2);
      addAncestor(step.to, step.toRoot, 2);
    } else if (step.kind === 'spliceChildren') {
      addAncestor(step.path, step.root, 1);
      for (const children of [step.removed, step.insert]) {
        children.forEach((node, i) => {
          if (isTableElement(node)) {
            add([...step.path, step.index + i], step.root);
          }
        });
      }
    } else if (step.kind === 'setProps') {
      addAncestor(step.path, step.root, 2);
    }
  }
  return [...targets.values()];
}

export function hasPendingMarks(node: Descendant): boolean {
  return (
    getAuthoredEntries(node).length > 0 ||
    (isElementNode(node) && node.children.some(hasPendingMarks))
  );
}

export function editsStruckGrid(
  doc: DocumentValue,
  steps: readonly Step[]
): boolean {
  return steps.some((step) => {
    if (!('path' in step)) return false;
    for (let depth = 1; depth <= step.path.length; depth++) {
      const part = getNodeAtDoc(doc, step.path.slice(0, depth), step.root);
      if (
        (isTableElement(part) ||
          isTableRowElement(part) ||
          isTableCellElement(part)) &&
        isStruckNode(part)
      ) {
        return true;
      }
    }
    return false;
  });
}
