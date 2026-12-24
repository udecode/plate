import {
  cloneValue,
  type ContentSlice,
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
  type Path,
  type Transaction,
  nodesReplaceChildren,
  nodesSet,
} from '../../core';
import { isRowNode, withSpans } from './grid-layout.internal';

export function inferTableCellAndRowTypes(table: ElementNode): {
  readonly cellType: 'tableCell' | 'td';
  readonly rowType: 'tableRow' | 'tr';
} {
  for (const child of table.children) {
    if (!isRowNode(child)) continue;
    const rowType = child.type === 'tr' ? 'tr' : 'tableRow';
    for (const cell of child.children) {
      if (!isElementNode(cell)) continue;
      if (cell.type === 'td' || cell.type === 'th') {
        return { cellType: 'td', rowType };
      }
      if (cell.type === 'tableCell' || cell.type === 'tableHeader') {
        return { cellType: 'tableCell', rowType };
      }
    }
    return { cellType: rowType === 'tr' ? 'td' : 'tableCell', rowType };
  }
  return { cellType: 'tableCell', rowType: 'tableRow' };
}

export function makeEmptyTableCell(
  cellType: 'tableCell' | 'td' | 'th' = 'tableCell'
): ElementNode {
  return {
    children: [{ children: [{ text: '' }], type: 'paragraph' }],
    ...(cellType === 'th' ? { header: true } : {}),
    type: cellType,
  };
}

export function cloneDescendantWithoutIds<T extends Descendant>(node: T): T {
  if (isTextNode(node)) {
    return { ...node };
  }
  const copy: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === 'id') continue;
    if (key === 'children' && Array.isArray(value)) {
      copy.children = value.map((child) =>
        cloneDescendantWithoutIds(child as Descendant)
      );
    } else if (value && typeof value === 'object') {
      copy[key] = cloneValue(value);
    } else {
      copy[key] = value;
    }
  }
  return copy as T;
}

export function buildRowsFromSlots(
  table: ElementNode,
  nextSlots: ReadonlyArray<readonly number[]>,
  resolveCell: (id: number) => ElementNode
): ElementNode[] {
  const { rowType } = inferTableCellAndRowTypes(table);
  const extents = new Map<
    number,
    { c: number; cs: number; id: number; r: number; rs: number }
  >();
  for (let r = 0; r < nextSlots.length; r += 1) {
    const row = nextSlots[r];
    for (let c = 0; c < row.length; c += 1) {
      const id = row[c];
      const existing = extents.get(id);
      if (existing) {
        existing.rs = Math.max(existing.rs, r - existing.r + 1);
        existing.cs = Math.max(existing.cs, c - existing.c + 1);
      } else {
        extents.set(id, { c, cs: 1, id, r, rs: 1 });
      }
    }
  }
  const byRow: Array<
    Array<{ c: number; cs: number; id: number; r: number; rs: number }>
  > = Array.from({ length: nextSlots.length }, () => []);
  for (const ext of extents.values()) {
    byRow[ext.r].push(ext);
  }
  return byRow.map((rowEntries) => {
    rowEntries.sort((a, b) => a.c - b.c);
    return {
      children: rowEntries.map((ext) =>
        withSpans(resolveCell(ext.id), ext.rs, ext.cs)
      ),
      type: rowType,
    };
  });
}

export function readTableWidths(
  table: ElementNode,
  expectedWidth: number
): number[] | null {
  const rec = table as Readonly<Record<string, unknown>>;
  const raw = Array.isArray(rec.columnWidths)
    ? rec.columnWidths
    : Array.isArray(rec.colSizes)
      ? rec.colSizes
      : null;
  if (!raw || raw.length !== expectedWidth) return null;
  const out: number[] = [];
  for (const item of raw) {
    if (typeof item !== 'number' || !Number.isFinite(item) || item <= 0) {
      return null;
    }
    out.push(item);
  }
  return out;
}

export function replaceTableRowsInTx(
  tx: Transaction,
  tablePath: Path,
  table: ElementNode,
  nextRows: readonly ElementNode[],
  root?: string,
  nextWidths?: ReadonlyArray<number | null> | null
): void {
  nodesReplaceChildren(tx, nextRows, {
    at: tablePath,
    count: table.children.length,
    root,
  });
  if (nextWidths) {
    nodesSet(
      tx,
      { colSizes: [...nextWidths], columnWidths: [...nextWidths] },
      { at: tablePath, root }
    );
  }
}

// A tile is one copy scope. Resolve forward references only after all of its IDs exist.
export function copyTableTile<T extends Descendant>(
  tx: Transaction,
  nodes: readonly T[],
  roots?: ContentSlice['roots'],
  rootCopies = new Map<string, string>()
): T[] {
  const copies = nodes.map((node) => cloneDescendantWithoutIds(node));
  const renamed = new Map<string, Map<unknown, unknown>>();
  const references: Array<() => void> = [];
  const visit = (node: Descendant) => {
    if (!isElementNode(node)) return;
    const props = node as Record<string, unknown>;
    if (roots && node.childRoots && typeof node.childRoots === 'object') {
      const owned = node.childRoots as Record<string, string>;
      for (const [slot, name] of Object.entries(owned)) {
        if (!Object.hasOwn(roots, name)) continue;
        let copy = rootCopies.get(name);
        if (!copy) {
          let suffix = 1;
          while (
            Object.hasOwn(tx.getValue().roots ?? {}, `${name}:copy:${suffix}`)
          ) {
            suffix += 1;
          }
          copy = `${name}:copy:${suffix}`;
          rootCopies.set(name, copy);
          tx.createRoot(
            copy,
            copyTableTile(tx, roots[name], roots, rootCopies)
          );
        }
        owned[slot] = copy;
      }
    }
    for (const key of Object.keys(node)) {
      if (key === 'children' || key === 'type') continue;
      const descriptor = tx.schema.property(node.type, key);
      const generate = descriptor?.value?.opts?.generate;
      if (descriptor?.unique && typeof generate === 'function') {
        const ids = renamed.get(key) ?? new Map();
        const value = generate();
        ids.set(props[key], value);
        renamed.set(key, ids);
        props[key] = value;
      }
      const ref = descriptor?.references;
      if (typeof ref?.map === 'function') {
        references.push(() => {
          props[key] = ref.map(props[key], (id: unknown) =>
            renamed.get(ref.key)?.get(id)
          );
        });
      }
    }
    node.children.forEach(visit);
  };
  copies.forEach(visit);
  for (const resolve of references) resolve();
  return copies;
}
