import {
  cloneValue,
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
  type Path,
  recordProjectedNodeOrigin,
  type TextNode,
} from '../core';
import { getAuthoredEntries, isFormatMark } from './node-helpers';
import {
  applyNodeProjectionReverts,
  coalesceProjectedTextLeaves,
  getAuthoredMarkVerdictOutcome,
  isAuthoredMarkVerdictSettled,
  isPlainRec,
  isTableCell,
  mergeProjectedSiblingIntoPrev,
  stripInlineAuthoredProps,
} from './projection-inline-helpers';
import type { AuthoredFormatProjection } from './projection-suggestions';
import { COLLECTED_INLINE_KINDS } from './review/inline';
import { firstNonEmptyString } from './verdict-helpers';

const EXTENDED_MARK_KINDS = new Set<string>([
  'end',
  'format',
  'reserve',
  'unwrap',
  'wrap',
]);

export function hasExtendedInlineMarks(nodes: readonly Descendant[]): boolean {
  return nodes.some(
    (node) =>
      getAuthoredEntries(node).some(
        (m) => typeof m.kind === 'string' && EXTENDED_MARK_KINDS.has(m.kind)
      ) ||
      (isElementNode(node) && hasExtendedInlineMarks(node.children))
  );
}

export function countExtendedPendingInlineIds(
  nodes: readonly Descendant[],
  root: string | undefined,
  prefix: Path,
  out: Set<string>,
  verdicts?: Readonly<Record<string, unknown>>
): void {
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    const path = [...prefix, i];
    const entries = getAuthoredEntries(node);
    for (let j = 0; j < entries.length; j += 1) {
      const entry = entries[j];
      if (
        isAuthoredMarkVerdictSettled(entry, verdicts) ||
        typeof entry.kind !== 'string' ||
        !COLLECTED_INLINE_KINDS.has(entry.kind)
      ) {
        continue;
      }
      out.add(
        firstNonEmptyString(entry.change, entry.id) ??
          `inline_${root ?? 'main'}_${path.join('_')}_${j}`
      );
    }
    if (isElementNode(node)) {
      countExtendedPendingInlineIds(node.children, root, path, out, verdicts);
    }
  }
}

export function resolveExtendedInlineProjectionNodes(
  nodes: readonly Descendant[],
  mode: AuthoredFormatProjection,
  schemaLess: boolean,
  withinDeletedCell = false,
  verdicts?: Readonly<Record<string, unknown>>
): Descendant[] {
  const out: Descendant[] = [];
  for (const node of nodes) {
    let hasDelete = false;
    let hasInsert = false;
    let hasWrap = false;
    let hasUnwrap = false;
    let hasJoin = false;
    let hasSplit = false;
    let settledOmit = false;
    let settledLift = false;
    const settledRevertEntries: Array<Record<string, unknown>> = [];
    const pendingEntries: Array<Record<string, unknown>> = [];
    for (const m of getAuthoredEntries(node)) {
      const outcome = getAuthoredMarkVerdictOutcome(m, verdicts);
      if (outcome !== null) {
        if (outcome === 'accepted') {
          if (m.kind === 'delete') settledOmit = true;
          else if (m.kind === 'unwrap') settledLift = true;
        } else if (outcome === 'rejected') {
          if (m.kind === 'insert') settledOmit = true;
          else if (m.kind === 'wrap') settledLift = true;
          else if (isFormatMark(m)) settledRevertEntries.push(m);
        }
        continue;
      }
      if (isAuthoredMarkVerdictSettled(m, verdicts)) continue;
      pendingEntries.push(m);
      if (m.kind === 'delete') hasDelete = true;
      else if (m.kind === 'insert') hasInsert = true;
      else if (m.kind === 'wrap') hasWrap = true;
      else if (m.kind === 'unwrap') hasUnwrap = true;
      else if (m.kind === 'join') hasJoin = true;
      else if (m.kind === 'split') hasSplit = true;
    }

    // Without a table schema, preserve the ancestor chain of a peer's
    // inserted text even when the enclosing cell is marked for deletion.
    const retainInserts =
      !settledOmit &&
      schemaLess &&
      mode === 'proposed' &&
      !hasInsert &&
      (withinDeletedCell || (hasDelete && isTableCell(node)));
    if (
      settledOmit ||
      (mode === 'accepted' && hasInsert) ||
      (mode === 'proposed' && hasDelete && !retainInserts) ||
      (retainInserts && isTextNode(node))
    ) {
      continue;
    }

    const revertEntries =
      mode === 'accepted' ? pendingEntries.filter(isFormatMark) : [];
    if (isTextNode(node)) {
      const cleaned = stripInlineAuthoredProps(node);
      applyNodeProjectionReverts(
        cleaned,
        mode,
        settledRevertEntries,
        revertEntries
      );
      const nextLeaf = cleaned as unknown as TextNode;
      recordProjectedNodeOrigin(nextLeaf, node);
      out.push(nextLeaf);
      continue;
    }

    if (isElementNode(node)) {
      const hadInlineChild = node.children.some(isTextNode);
      const nextChildren = resolveExtendedInlineProjectionNodes(
        node.children,
        mode,
        schemaLess,
        retainInserts,
        verdicts
      );
      if (retainInserts && !nextChildren.length) continue;

      if (
        settledLift ||
        (mode === 'accepted' && hasWrap) ||
        (mode === 'proposed' && hasUnwrap)
      ) {
        out.push(...nextChildren);
        continue;
      }

      if (node.children.length > 0 && nextChildren.length === 0) {
        if (hadInlineChild) nextChildren.push({ text: '' });
        else continue;
      }

      let projectedChildren = nextChildren;
      if (
        ((mode === 'accepted' && hasSplit) ||
          (mode === 'proposed' && hasJoin)) &&
        out.length > 0 &&
        isElementNode(out.at(-1))
      ) {
        const merged = mergeProjectedSiblingIntoPrev(
          out,
          node,
          nextChildren,
          mode === 'proposed' && hasJoin
        );
        if (merged.consumed) continue;
        ({ projectedChildren } = merged);
      }

      const cleaned = stripInlineAuthoredProps(node, true);
      applyNodeProjectionReverts(
        cleaned,
        mode,
        settledRevertEntries,
        revertEntries
      );
      if (mode === 'proposed') {
        for (const entry of pendingEntries) {
          if (
            entry.kind === 'format' &&
            (entry.key === 'columnWidths' || entry.key === 'colSizes') &&
            isPlainRec(entry.write)
          ) {
            if (entry.write.kind === 'set') {
              cleaned[entry.key] = cloneValue(entry.write.value);
            } else if (entry.write.kind === 'unset') {
              delete cleaned[entry.key];
            }
          }
        }
      }
      cleaned.children = projectedChildren;
      const nextEl = cleaned as unknown as ElementNode;
      recordProjectedNodeOrigin(nextEl, node);
      out.push(nextEl);
    }
  }

  return coalesceProjectedTextLeaves(out);
}
