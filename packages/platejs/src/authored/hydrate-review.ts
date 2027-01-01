import { SUGGESTED } from '../core/ai-ports';
import type { Editor } from '../core/editor';
import { setMark } from '../core/format';
import { programOf } from '../core/program';
import { span, valueOf, widthOf } from '../core/read';
import { createHost, hostOf } from '../core/reader';
import { rewriteContent } from '../core/rewrite';
import type {
  DocumentJSON,
  Json,
  NodeJSON,
  StillStep,
  Transaction,
} from '../core/types';
import { isElementNode } from '../core/types';
import { putAll, replace } from '../core/verbs';
import { openSession } from '../kernel/model';
import { type Desk, withScratchDesk } from './ledger';

export const REVIEW_PROPOSALS = 'review-proposals';
export const IMPORTED_AUTHOR = '__importedAuthor';

interface ReviewOp {
  readonly at?: number;
  readonly cellIndex?: number;
  readonly change?: string;
  readonly from?: number;
  readonly kind: string;
  readonly mode?: string;
  readonly nodes?: readonly NodeJSON[];
  readonly previous?: Readonly<Record<string, Json>>;
  readonly root?: string;
  readonly rowIndex?: number;
  readonly to?: number;
}

interface ReviewRecord {
  readonly author: string;
  readonly createdAt: number;
  readonly id: string;
  readonly ops: readonly ReviewOp[];
  readonly order: number;
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function readRecords(editor: Editor): readonly ReviewRecord[] {
  const raw = valueOf(editor).records?.[REVIEW_PROPOSALS];
  if (!isObj(raw)) return [];
  const list: Array<{ index: number; record: ReviewRecord }> = [];
  let index = 0;
  for (const [key, entry] of Object.entries(raw)) {
    index += 1;
    if (!isObj(entry) || !Array.isArray(entry.ops)) continue;
    list.push({
      index,
      record: {
        author: typeof entry.author === 'string' ? entry.author : 'Unknown',
        createdAt: typeof entry.createdAt === 'number' ? entry.createdAt : 0,
        id: typeof entry.id === 'string' ? entry.id : key,
        ops: entry.ops as readonly ReviewOp[],
        order:
          typeof entry.order === 'number'
            ? entry.order
            : Number.MAX_SAFE_INTEGER,
      },
    });
  }
  list.sort((a, b) => a.record.order - b.record.order || a.index - b.index);
  return list.map((e) => e.record);
}

function removeTableRowOrCell(
  tx: Transaction,
  tableAt: number,
  root: string | undefined,
  rowIndex: number,
  cellIndex?: number
): void {
  const size = tx.state.doc.size(root);
  const at = Math.max(0, Math.min(tableAt, size));
  for (const [, p, tableNode] of tx.state.doc.nodes(span(at, at + 1, root))) {
    if (p.pos !== at || !isElementNode(tableNode)) continue;
    const rows = tableNode.children;
    let rowCursor = at + 1;
    for (let r = 0; r < rows.length; r += 1) {
      const row = rows[r];
      if (!row) continue;
      const rw = widthOf(tx.state, row);
      if (r === rowIndex) {
        if (cellIndex === undefined) {
          if (rows.length > 1) {
            replace(tx, rowCursor, rowCursor + rw, root, []);
          }
          return;
        }
        if (isElementNode(row)) {
          const cells = row.children;
          let cellCursor = rowCursor + 1;
          for (let c = 0; c < cells.length; c += 1) {
            const cell = cells[c];
            if (!cell) continue;
            const cw = widthOf(tx.state, cell);
            if (c === cellIndex) {
              if (cells.length > 1) {
                replace(tx, cellCursor, cellCursor + cw, root, []);
              }
              return;
            }
            cellCursor += cw;
          }
        }
        return;
      }
      rowCursor += rw;
    }
    break;
  }
}

function applyForwardTableDeletes(
  tx: Transaction,
  ops: readonly ReviewOp[]
): void {
  const deletes = ops
    .filter(
      (op) =>
        op.kind === 'table' &&
        (op.change === 'row-del' || op.change === 'cell-del') &&
        typeof op.at === 'number' &&
        typeof op.rowIndex === 'number'
    )
    .sort(
      (a, b) =>
        (b.at ?? 0) - (a.at ?? 0) ||
        (b.rowIndex ?? 0) - (a.rowIndex ?? 0) ||
        (b.cellIndex ?? -1) - (a.cellIndex ?? -1)
    );
  for (const op of deletes) {
    if (op.at === undefined || op.rowIndex === undefined) continue;
    const root = op.root && op.root !== 'main' ? op.root : undefined;
    removeTableRowOrCell(
      tx,
      op.at,
      root,
      op.rowIndex,
      op.change === 'cell-del' ? op.cellIndex : undefined
    );
  }
}

function invertOps(tx: Transaction, ops: readonly ReviewOp[]): void {
  // 1. Restore formatting and block properties before position-shifting edits.
  const restored: StillStep[] = [];
  for (const op of ops) {
    const root = op.root && op.root !== 'main' ? op.root : undefined;
    if (
      op.kind === 'format' &&
      typeof op.from === 'number' &&
      typeof op.to === 'number' &&
      op.to > op.from &&
      op.previous
    ) {
      // The type that a block gets back decides which marks it takes.
      putAll(tx, restored.splice(0));
      const range = span(op.from, op.to, root);
      const curNodes = tx.state.doc.slice(range).value.children;
      const curKeys = new Set<string>();
      const walk = (nodes: readonly NodeJSON[]) => {
        for (const n of nodes) {
          if ('text' in n) {
            for (const k of Object.keys(n)) if (k !== 'text') curKeys.add(k);
          } else if ('children' in n) walk(n.children);
        }
      };
      walk(curNodes);
      for (const k of new Set([...curKeys, ...Object.keys(op.previous)])) {
        const val = op.previous[k];
        setMark(tx, k, val === undefined ? null : val, range);
      }
    } else if (
      op.kind === 'blockProps' &&
      typeof op.at === 'number' &&
      op.previous
    ) {
      const pos = op.at;
      for (const [, at] of tx.state.doc.nodes(span(pos, pos + 1, root))) {
        if (at.pos === pos) {
          restored.push({
            at,
            kind: 'props',
            set: op.previous,
            unset: [],
          });
          break;
        }
      }
    } else if (
      op.kind === 'table' &&
      typeof op.at === 'number' &&
      (op.change === 'table-props' ||
        op.change === 'grid' ||
        op.change === 'row-props' ||
        op.change === 'cell-props')
    ) {
      const prev = op.previous ?? {};
      const size = tx.state.doc.size(root);
      const tableAt = Math.max(0, Math.min(op.at, size));
      for (const [, p, tableNode] of tx.state.doc.nodes(
        span(tableAt, tableAt + 1, root)
      )) {
        if (p.pos !== tableAt || !isElementNode(tableNode)) continue;
        if (op.change === 'grid') {
          if (Array.isArray(prev.columnWidthsPx)) {
            restored.push({
              at: p,
              kind: 'props',
              set: { columnWidths: prev.columnWidthsPx },
              unset: [],
            });
          }
        } else if (op.change === 'table-props') {
          const set: Record<string, Json> = {};
          const unset: string[] = [];
          if (typeof prev.marginLeftPx === 'number') {
            set.marginLeft = prev.marginLeftPx;
          } else {
            unset.push('marginLeft');
          }
          if (Array.isArray(prev.columnWidthsPx)) {
            set.columnWidths = prev.columnWidthsPx;
          }
          restored.push({ at: p, kind: 'props', set, unset });
        } else if (
          (op.change === 'row-props' || op.change === 'cell-props') &&
          typeof op.rowIndex === 'number'
        ) {
          let rowCursor = tableAt + 1;
          for (let r = 0; r < tableNode.children.length; r += 1) {
            const row = tableNode.children[r];
            if (!row) continue;
            const rw = widthOf(tx.state, row);
            if (r === op.rowIndex) {
              if (op.change === 'row-props') {
                const set: Record<string, Json> = {};
                const unset: string[] = [];
                if (typeof prev.minHeightPx === 'number') {
                  set.height = prev.minHeightPx;
                } else {
                  unset.push('height', 'size');
                }
                restored.push({
                  at: root
                    ? { assoc: 1, pos: rowCursor, root }
                    : { assoc: 1, pos: rowCursor },
                  kind: 'props',
                  set,
                  unset,
                });
              } else if (
                op.change === 'cell-props' &&
                typeof op.cellIndex === 'number' &&
                isElementNode(row)
              ) {
                let cellCursor = rowCursor + 1;
                for (let c = 0; c < row.children.length; c += 1) {
                  const cell = row.children[c];
                  if (!cell) continue;
                  const cw = widthOf(tx.state, cell);
                  if (c === op.cellIndex) {
                    const set: Record<string, Json> = {};
                    const unset: string[] = [];
                    if (typeof prev.backgroundColor === 'string') {
                      set.backgroundColor = prev.backgroundColor;
                    } else {
                      unset.push('backgroundColor', 'background');
                    }
                    if (isObj(prev.borders)) {
                      set.borders = prev.borders as Json;
                    } else {
                      unset.push('borders');
                    }
                    if (typeof prev.verticalAlign === 'string') {
                      set.verticalAlign = prev.verticalAlign;
                    } else {
                      unset.push('verticalAlign');
                    }
                    restored.push({
                      at: root
                        ? { assoc: 1, pos: cellCursor, root }
                        : { assoc: 1, pos: cellCursor },
                      kind: 'props',
                      set,
                      unset,
                    });
                    break;
                  }
                  cellCursor += cw;
                }
              }
              break;
            }
            rowCursor += rw;
          }
        }
        break;
      }
    }
  }
  putAll(tx, restored);

  // 2. Apply structural/text inversions from highest position to lowest.
  // First undo inserted table rows/cells in descending index order.
  const tableInserts = ops
    .filter(
      (op) =>
        op.kind === 'table' &&
        (op.change === 'row-ins' || op.change === 'cell-ins') &&
        typeof op.at === 'number' &&
        typeof op.rowIndex === 'number'
    )
    .sort(
      (a, b) =>
        (b.at ?? 0) - (a.at ?? 0) ||
        (b.rowIndex ?? 0) - (a.rowIndex ?? 0) ||
        (b.cellIndex ?? -1) - (a.cellIndex ?? -1)
    );
  for (const op of tableInserts) {
    if (op.at === undefined || op.rowIndex === undefined) continue;
    const root = op.root && op.root !== 'main' ? op.root : undefined;
    removeTableRowOrCell(
      tx,
      op.at,
      root,
      op.rowIndex,
      op.change === 'cell-ins' ? op.cellIndex : undefined
    );
  }

  // At equal positions, delete inserted text before re-inserting deleted text.
  const structural = ops
    .filter(
      (op) =>
        op.kind === 'insert' ||
        op.kind === 'delete' ||
        op.kind === 'paragraphBreak'
    )
    .map((op, index) => ({
      index,
      op,
      pos:
        op.kind === 'insert'
          ? (op.from ?? 0)
          : typeof op.at === 'number'
            ? op.at
            : 0,
      rank: op.kind === 'delete' ? 1 : 0,
    }))
    .sort((a, b) => b.pos - a.pos || a.rank - b.rank || b.index - a.index);

  for (const { op } of structural) {
    const root = op.root && op.root !== 'main' ? op.root : undefined;
    const size = tx.state.doc.size(root);
    if (
      op.kind === 'insert' &&
      typeof op.from === 'number' &&
      typeof op.to === 'number'
    ) {
      const from = Math.max(0, Math.min(op.from, size));
      const to = Math.max(from, Math.min(op.to, size));
      if (to > from) replace(tx, from, to, root, []);
    } else if (
      op.kind === 'delete' &&
      typeof op.at === 'number' &&
      Array.isArray(op.nodes) &&
      op.nodes.length > 0
    ) {
      const at = Math.max(0, Math.min(op.at, size));
      replace(tx, at, at, root, op.nodes);
    } else if (
      op.kind === 'paragraphBreak' &&
      op.mode === 'split' &&
      typeof op.at === 'number'
    ) {
      const at = Math.max(0, Math.min(op.at, size));
      for (const [, p, node] of tx.state.doc.nodes(span(at, at + 1, root))) {
        if (p.pos === at) {
          const end = at + widthOf(tx.state, node);
          if (end + 1 <= size) replace(tx, end - 1, end + 1, root, []);
          break;
        }
      }
    }
  }
}

function projectReviewStep(
  editor: Editor,
  proposed: DocumentJSON,
  appliedOps: readonly ReviewOp[],
  remainingOps: readonly ReviewOp[]
): DocumentJSON {
  const hasForwardTableDel = appliedOps.some(
    (op) =>
      op.kind === 'table' &&
      (op.change === 'row-del' || op.change === 'cell-del')
  );
  if (remainingOps.length === 0 && !hasForwardTableDel) return proposed;
  const scratch = openSession(
    {
      admit: () => null,
      after: () => {},
      before: () => {},
      fields: () => {},
      schema: editor.state.schema,
    },
    proposed,
    editor.userId
  );
  scratch.update(
    (tx) => {
      if (remainingOps.length > 0) invertOps(tx, remainingOps);
      if (hasForwardTableDel) applyForwardTableDeletes(tx, appliedOps);
    },
    { save: false }
  );
  return scratch.state.doc.toJSON();
}

/** Writes one imported suggestion: every root as it reads with the suggestion in it, and who made it. */
function writeSuggestion(
  tx: Transaction,
  { author, id }: ReviewRecord,
  targetDoc: DocumentJSON
): void {
  rewriteContent(tx, targetDoc.children);
  const existingRoots = new Set(tx.state.doc.roots());
  const targetRoots = targetDoc.roots ?? {};
  const edits: StillStep[] = [];
  for (const [rootName, rootNodes] of Object.entries(targetRoots)) {
    if (existingRoots.has(rootName)) {
      rewriteContent(
        tx,
        rootNodes,
        span(0, tx.state.doc.size(rootName), rootName)
      );
    } else {
      edits.push({ children: rootNodes, kind: 'root', name: rootName });
    }
  }
  for (const rootName of existingRoots) {
    if (!Object.hasOwn(targetRoots, rootName)) {
      edits.push({ children: null, kind: 'root', name: rootName });
    }
  }
  edits.push({
    collection: SUGGESTED,
    id,
    kind: 'record',
    value: { [IMPORTED_AUTHOR]: author },
  });
  putAll(tx, edits);
}

/**
 * Turns imported `records['review-proposals']` (such as from `importDocx`) into live
 * kernel ledger proposals on the base (pre-suggestion) document. When a write check refuses the base document, the
 * records stay where they are and nothing is imported.
 */
export function hydrateReviewProposals(editor: Editor, desk: Desk): void {
  if (!desk.ledger.proposals()[Symbol.iterator]().next().done) return;
  const records = readRecords(editor);
  if (records.length === 0) return;

  const proposedDoc = valueOf(editor);
  const allOps = records.flatMap((r) => r.ops);
  /** Goes back to the document before the suggestions, and takes their records out. */
  const toBase = (tx: Transaction): void => {
    invertOps(tx, allOps);
    putAll(
      tx,
      Object.keys(proposedDoc.records?.[REVIEW_PROPOSALS] ?? {}).map((id) => ({
        collection: REVIEW_PROPOSALS,
        id,
        kind: 'record' as const,
        value: null,
      }))
    );
  };
  const targetDocs = records.map((_, i) => {
    const appliedOps = records.slice(0, i + 1).flatMap((r) => r.ops);
    const remainingOps = records.slice(i + 1).flatMap((r) => r.ops);
    return projectReviewStep(editor, proposedDoc, appliedOps, remainingOps);
  });

  // Verify both the base inversion and every projected proposal against editor invariants
  // using a real dry-run host and scratch ledger before mutating the live document.
  const scratchHost = {
    ...createHost(editor.plugins),
    editor,
    isDry: true,
    stores: hostOf(editor).stores,
  };
  const dryRunProgram = programOf(scratchHost);
  const scratch = openSession(
    { ...dryRunProgram, after: () => {}, before: () => {} },
    proposedDoc,
    editor.userId
  );
  scratchHost.session = scratch;
  const admitted = withScratchDesk(editor, scratch, (scratchDesk) => {
    const dryCleared = scratch.update(toBase, { save: false });
    if (dryCleared.status !== 'committed') return false;
    for (let i = 0; i < records.length; i += 1) {
      const rec = records[i];
      const targetDoc = targetDocs[i];
      if (!rec || !targetDoc) continue;
      const lens =
        i === 0 ? ({ kind: 'base' } as const) : ({ kind: 'proposed' } as const);
      const dryProposed = scratchDesk.ledger.propose(
        rec.id,
        lens,
        (tx) => writeSuggestion(tx, rec, targetDoc),
        undefined,
        { save: false }
      );
      if (dryProposed.status !== 'committed') return false;
    }
    return true;
  });
  if (!admitted) return;

  // Convert live editor base from proposed -> original and strip the detached records.
  const cleared = editor.updateResult(toBase, { save: false });
  if (cleared.status !== 'committed') return;

  for (let i = 0; i < records.length; i += 1) {
    const rec = records[i];
    const targetDoc = targetDocs[i];
    if (!rec || !targetDoc) continue;
    const lens =
      i === 0 ? ({ kind: 'base' } as const) : ({ kind: 'proposed' } as const);
    const res = desk.ledger.propose(
      rec.id,
      lens,
      (tx) => writeSuggestion(tx, rec, targetDoc),
      undefined,
      { save: false }
    );
    if (res.status === 'committed') {
      desk.importedAuthors.set(rec.id, rec.author);
    }
  }
}
