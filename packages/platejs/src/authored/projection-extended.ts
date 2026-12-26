import {
  cloneValue,
  type Descendant,
  type ElementNode,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  type Path,
  recordProjectedNodeOrigin,
  type TextNode,
} from '../core';
import {
  applyAcceptedReverts,
  coalesceProjectedTextLeaves,
  extractFirstProjectedContentBlock,
  getAuthoredMarkVerdictOutcome,
  getExtendedAuthoredEntries,
  isAuthoredMarkVerdictSettled,
  isExtendedReviewMarkKey,
  isPlainRec,
  isProjectedBlockContainer,
  isProjectedEmptyTextBlock,
  isTableCell,
  stripInlineAuthoredProps,
} from './projection-inline-helpers';
import type { AuthoredFormatProjection } from './projection-suggestions';

export function hasExtendedInlineMarks(nodes: readonly Descendant[]): boolean {
  for (const node of nodes) {
    for (const m of getExtendedAuthoredEntries(node)) {
      if (
        m.kind === 'wrap' ||
        m.kind === 'unwrap' ||
        m.kind === 'format' ||
        m.kind === 'end' ||
        m.kind === 'reserve'
      ) {
        return true;
      }
    }
    if (isElementNode(node) && hasExtendedInlineMarks(node.children)) {
      return true;
    }
  }
  return false;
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
    const entries = getExtendedAuthoredEntries(node);
    for (let j = 0; j < entries.length; j += 1) {
      const entry = entries[j];
      if (isAuthoredMarkVerdictSettled(entry, verdicts)) continue;
      const { kind } = entry;
      if (
        kind !== 'insert' &&
        kind !== 'delete' &&
        kind !== 'format' &&
        kind !== 'update' &&
        kind !== 'unwrap' &&
        kind !== 'wrap' &&
        kind !== 'split' &&
        kind !== 'join'
      ) {
        continue;
      }
      const id =
        typeof entry.change === 'string' && entry.change.length > 0
          ? entry.change
          : typeof entry.id === 'string' && entry.id.length > 0
            ? entry.id
            : `inline_${root ?? 'main'}_${path.join('_')}_${j}`;
      out.add(id);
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
    const entries = getExtendedAuthoredEntries(node);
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
    for (const m of entries) {
      const outcome = getAuthoredMarkVerdictOutcome(m, verdicts);
      if (outcome !== null) {
        if (outcome === 'accepted') {
          if (m.kind === 'delete') settledOmit = true;
          else if (m.kind === 'unwrap') settledLift = true;
        } else if (outcome === 'rejected') {
          if (m.kind === 'insert') settledOmit = true;
          else if (m.kind === 'wrap') settledLift = true;
          else if (m.kind === 'format' || m.kind === 'update') {
            settledRevertEntries.push(m);
          }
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
      mode === 'accepted'
        ? pendingEntries.filter(
            (m) => m.kind === 'format' || m.kind === 'update'
          )
        : [];
    if (isTextNode(node)) {
      const cleaned = stripInlineAuthoredProps(node);
      if (settledRevertEntries.length > 0) {
        applyAcceptedReverts(cleaned, settledRevertEntries);
      }
      if (revertEntries.length > 0) {
        applyAcceptedReverts(cleaned, revertEntries);
      }
      const nextLeaf = cleaned as unknown as TextNode;
      recordProjectedNodeOrigin(nextLeaf, node);
      out.push(nextLeaf);
      continue;
    }

    if (isElementNode(node)) {
      const hadInlineChild = node.children.some((c) => isTextNode(c));
      const nextChildren = resolveExtendedInlineProjectionNodes(
        node.children,
        mode,
        schemaLess,
        retainInserts,
        verdicts
      );
      if (retainInserts && !nextChildren.length) continue;

      // Accepted wrap lifts children; proposed unwrap lifts children.
      const shouldLift =
        settledLift ||
        (mode === 'accepted' && hasWrap) ||
        (mode === 'proposed' && hasUnwrap);
      if (shouldLift) {
        out.push(...nextChildren);
        continue;
      }

      if (node.children.length > 0 && nextChildren.length === 0) {
        if (hadInlineChild) {
          nextChildren.push({ text: '' });
        } else {
          continue;
        }
      }

      const shouldMergeIntoPrev =
        ((mode === 'accepted' && hasSplit) ||
          (mode === 'proposed' && hasJoin)) &&
        out.length > 0 &&
        isElementNode(out.at(-1));
      let projectedChildren = nextChildren;
      if (shouldMergeIntoPrev) {
        const prevEl = out.at(-1) as ElementNode;
        const isProposedJoin = mode === 'proposed' && hasJoin;
        const prevIsEmpty = isProjectedEmptyTextBlock(prevEl);
        const prevIsContainer = isProjectedBlockContainer(
          prevEl.type,
          prevEl.children
        );
        const curIsContainer = isProjectedBlockContainer(
          node.type,
          nextChildren
        );
        if (node.type === 'table' || prevEl.type === 'table') {
          if (
            isProposedJoin &&
            node.type === 'table' &&
            prevEl.type === 'paragraph' &&
            prevIsEmpty
          ) {
            out.pop();
          }
        } else if (
          isProposedJoin &&
          prevIsEmpty &&
          !prevIsContainer &&
          !curIsContainer &&
          prevEl.type !== node.type &&
          prevEl.type !== 'summary'
        ) {
          out.pop();
        } else if (!prevIsContainer && curIsContainer) {
          const pulled = extractFirstProjectedContentBlock(nextChildren);
          if (pulled) {
            const mergedEl: ElementNode = {
              ...prevEl,
              children: coalesceProjectedTextLeaves([
                ...prevEl.children,
                ...pulled.extracted,
              ]),
            };
            recordProjectedNodeOrigin(mergedEl, prevEl);
            out[out.length - 1] = mergedEl;
            if (pulled.remaining.length === 0) continue;
            projectedChildren = pulled.remaining;
          }
        } else if (
          !prevIsContainer ||
          (curIsContainer && prevEl.type === node.type)
        ) {
          const mergedChildren = coalesceProjectedTextLeaves([
            ...prevEl.children,
            ...nextChildren,
          ]);
          const mergedEl: ElementNode = {
            ...prevEl,
            children: mergedChildren,
          };
          recordProjectedNodeOrigin(mergedEl, prevEl);
          out[out.length - 1] = mergedEl;
          continue;
        }
      }

      const cleaned: Record<string, unknown> = {};
      for (const key of Object.keys(node)) {
        if (
          key === 'children' ||
          isExtendedReviewMarkKey(key) ||
          !isSafeObjectKey(key)
        ) {
          continue;
        }
        cleaned[key] = cloneValue((node as Record<string, unknown>)[key]);
      }
      if (settledRevertEntries.length > 0) {
        applyAcceptedReverts(cleaned, settledRevertEntries);
      }
      if (revertEntries.length > 0) {
        applyAcceptedReverts(cleaned, revertEntries);
      }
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
