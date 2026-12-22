import {
  cloneValue,
  type Descendant,
  type ElementNode,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  type Path,
  type TextNode,
} from '../core';
import {
  applyAcceptedReverts,
  coalesceProjectedTextLeaves,
  getExtendedAuthoredEntries,
  isAuthoredMarkVerdictSettled,
  isExtendedReviewMarkKey,
  isPlainRec,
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

const PROJECTED_INLINE_TYPES = new Set([
  'a',
  'comment',
  'date',
  'inline_equation',
  'link',
  'mention',
  'span',
]);

const isProjectedBlockContainer = (el: ElementNode): boolean =>
  el.children.length > 0 &&
  el.type !== 'table' &&
  el.children.every(
    (c) => isElementNode(c) && !PROJECTED_INLINE_TYPES.has(c.type)
  );

const isProjectedVoidLike = (el: ElementNode): boolean =>
  el.children.length === 1 &&
  isTextNode(el.children[0]) &&
  el.children[0].text === '' &&
  el.type !== 'paragraph' &&
  el.type !== 'p' &&
  el.type !== 'code' &&
  el.type !== 'codeBlock' &&
  el.type !== 'heading' &&
  el.type !== 'summary';

function extractFirstProjectedContentBlock(children: readonly Descendant[]): {
  readonly extracted: Descendant[];
  readonly remaining: Descendant[];
} | null {
  if (children.length === 0) return null;
  const first = children[0];
  if (
    !isElementNode(first) ||
    first.type === 'table' ||
    isProjectedVoidLike(first)
  ) {
    return null;
  }
  if (!isProjectedBlockContainer(first)) {
    return {
      extracted: [...first.children],
      remaining: children.slice(1),
    };
  }
  const nested = extractFirstProjectedContentBlock(first.children);
  if (!nested) return null;
  const remaining =
    nested.remaining.length > 0
      ? [{ ...first, children: nested.remaining }, ...children.slice(1)]
      : children.slice(1);
  return { extracted: nested.extracted, remaining };
}

export function resolveExtendedInlineProjectionNodes(
  nodes: readonly Descendant[],
  mode: AuthoredFormatProjection,
  schemaLess: boolean,
  withinDeletedCell = false
): Descendant[] {
  const out: Descendant[] = [];
  for (const node of nodes) {
    const entries = getExtendedAuthoredEntries(node);
    const hasDelete = entries.some((m) => m.kind === 'delete');
    const hasInsert = entries.some((m) => m.kind === 'insert');
    const hasWrap = entries.some((m) => m.kind === 'wrap');
    const hasUnwrap = entries.some((m) => m.kind === 'unwrap');
    const hasJoin = entries.some((m) => m.kind === 'join');
    const hasSplit = entries.some((m) => m.kind === 'split');

    // Without a table schema, preserve the ancestor chain of a peer's
    // inserted text even when the enclosing cell is marked for deletion.
    const retainInserts =
      schemaLess &&
      mode === 'proposed' &&
      !hasInsert &&
      (withinDeletedCell || (hasDelete && isTableCell(node)));
    if (
      (mode === 'accepted' && hasInsert) ||
      (mode === 'proposed' && hasDelete && !retainInserts) ||
      (retainInserts && isTextNode(node))
    ) {
      continue;
    }

    const revertEntries =
      mode === 'accepted'
        ? entries.filter((m) => m.kind === 'format' || m.kind === 'update')
        : [];
    if (isTextNode(node)) {
      const cleaned = stripInlineAuthoredProps(node);
      if (revertEntries.length > 0) {
        applyAcceptedReverts(cleaned, revertEntries);
      }
      out.push(cleaned as unknown as TextNode);
      continue;
    }

    if (isElementNode(node)) {
      const hadInlineChild = node.children.some((c) => isTextNode(c));
      const nextChildren = resolveExtendedInlineProjectionNodes(
        node.children,
        mode,
        schemaLess,
        retainInserts
      );
      if (retainInserts && !nextChildren.length) continue;

      // Accepted wrap lifts children; proposed unwrap lifts children.
      const shouldLift =
        (mode === 'accepted' && hasWrap) || (mode === 'proposed' && hasUnwrap);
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
        const prevIsContainer = isProjectedBlockContainer(prevEl);
        const curIsContainer =
          node.type !== 'table' &&
          nextChildren.length > 0 &&
          nextChildren.every(
            (c) => isElementNode(c) && !PROJECTED_INLINE_TYPES.has(c.type)
          );
        if (node.type !== 'table' && prevEl.type !== 'table') {
          if (!prevIsContainer && curIsContainer) {
            const pulled = extractFirstProjectedContentBlock(nextChildren);
            if (pulled) {
              out[out.length - 1] = {
                ...prevEl,
                children: coalesceProjectedTextLeaves([
                  ...prevEl.children,
                  ...pulled.extracted,
                ]),
              };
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
            out[out.length - 1] = { ...prevEl, children: mergedChildren };
            continue;
          }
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
      if (revertEntries.length > 0) {
        applyAcceptedReverts(cleaned, revertEntries);
      }
      if (mode === 'proposed') {
        for (const entry of entries) {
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
      out.push(cleaned as unknown as ElementNode);
    }
  }

  return coalesceProjectedTextLeaves(out);
}
