import {
  formatPromptMention,
  isPromptChipKind,
  isPromptCite,
  type PromptChipKind,
  type PromptCite,
  promptCiteLabel,
  withPromptCiteComment,
} from '../../ai/prompt';
import {
  type Descendant,
  type Editor,
  isElementNode,
  isElementType,
  isTextNode,
  nodesGet,
  nodesInsert,
  nodesPath,
  nodesRemove,
  nodesSet,
  nodeText,
  pathEquals,
  pathNext,
  pathParent,
  pathPrevious,
  type Point,
  pointsAfter,
  pointsEnd,
  rangeEnd,
  rangeIsCollapsed,
  selectionSet,
  textDelete,
  textInsert,
} from '../../core';
import {
  getMentionType,
  isMentionElement,
  isPromptCiteElement,
  nextPromptCiteKey,
  PROMPT_CITE_TYPE,
  type PromptCiteElement,
} from './codec';

/** Result returned when inserting an inline citation chip into a prompt editor. */
export type PromptCiteInsertResult = Readonly<{
  addedLeadingSpace: boolean;
  addedTrailingSpace: boolean;
  citeKey: string;
}>;

const serializePromptNodeCompact = (
  node: Descendant,
  mentionType: string | null
): string => {
  if (isPromptCiteElement(node)) {
    return `[Cite: ${promptCiteLabel(node.cite, 48)}]`;
  }
  if (mentionType && isMentionElement(node, mentionType)) {
    return formatPromptMention({
      kind: isPromptChipKind(node.kind) ? node.kind : undefined,
      label: node.label,
      ref: node.ref,
    });
  }
  return nodeText(node);
};

/**
 * Splits a prompt document around `point` into compact `prefix`, `suffix`, and
 * combined `message` strings for inline completion providers.
 */
export function splitPromptMessageAtPoint(
  children: readonly Descendant[],
  point: Point,
  editor: Editor
): { message: string; prefix: string; suffix: string } {
  const mentionType = getMentionType(editor);
  const blockIndex = point.path[0] ?? 0;
  const childIndex = point.path[1] ?? 0;
  const prefixLines: string[] = [];
  const suffixLines: string[] = [];

  for (let b = 0; b < children.length; b += 1) {
    const block = children[b];

    if (!isElementNode(block)) {
      if (b < blockIndex) prefixLines.push('');
      else if (b > blockIndex) suffixLines.push('');
      continue;
    }

    if (b < blockIndex) {
      prefixLines.push(
        block.children
          .map((node) => serializePromptNodeCompact(node, mentionType))
          .join('')
      );
      continue;
    }

    if (b > blockIndex) {
      suffixLines.push(
        block.children
          .map((node) => serializePromptNodeCompact(node, mentionType))
          .join('')
      );
      continue;
    }

    let prefixLine = '';
    let suffixLine = '';

    for (let c = 0; c < block.children.length; c += 1) {
      const child = block.children[c];

      if (!child) continue;
      if (c < childIndex) {
        prefixLine += serializePromptNodeCompact(child, mentionType);
      } else if (c > childIndex) {
        suffixLine += serializePromptNodeCompact(child, mentionType);
      } else if (
        (mentionType && isMentionElement(child, mentionType)) ||
        isPromptCiteElement(child)
      ) {
        prefixLine += serializePromptNodeCompact(child, mentionType);
      } else {
        const text = nodeText(child);

        prefixLine += text.slice(0, point.offset);
        suffixLine += text.slice(point.offset);
      }
    }

    prefixLines.push(prefixLine);
    suffixLines.push(suffixLine);
  }

  const prefix = prefixLines.join('\n');
  const suffix = suffixLines.join('\n');

  return { message: prefix + suffix, prefix, suffix };
}

const countDocMentions = (
  nodes: readonly Descendant[],
  mentionType: string
): number => {
  let count = 0;

  for (const node of nodes) {
    if (!isElementNode(node)) continue;
    if (isMentionElement(node, mentionType)) {
      count += 1;
    } else {
      count += countDocMentions(node.children, mentionType);
    }
  }

  return count;
};

const needsLeadingSpaceAt = (
  tx: Parameters<Parameters<Editor['update']>[1]>[0],
  target: Point
): boolean => {
  const leaf = nodesGet(tx, target.path)?.[0];

  if (isTextNode(leaf) && target.offset > 0) {
    return !/\s/.test(leaf.text[target.offset - 1] ?? '');
  }
  if (target.offset === 0 && (target.path.at(-1) ?? 0) > 0) {
    const prev = nodesGet(tx, pathPrevious(target.path))?.[0];

    return isElementNode(prev) || (isTextNode(prev) && /\S$/.test(prev.text));
  }

  return false;
};

/** Inserts an inline `promptCite` chip with surrounding spacing at the caret or document end. */
export function promptEditorInsertCite(
  editor: Editor,
  cite: PromptCite
): PromptCiteInsertResult | null {
  if (editor.state.readOnly || !isPromptCite(cite)) return null;

  const citeKey = nextPromptCiteKey();
  let addedLeadingSpace = false;
  let addedTrailingSpace = false;

  editor.update((tx) => {
    const selection = tx.selection();
    const targetPoint = selection ? rangeEnd(selection) : pointsEnd(tx, []);

    if (targetPoint) {
      selectionSet(tx, { anchor: targetPoint, focus: targetPoint });
      const leaf = nodesGet(tx, targetPoint.path)?.[0];

      if (
        isTextNode(leaf) &&
        targetPoint.offset > 0 &&
        !/\s/.test(leaf.text[targetPoint.offset - 1] ?? '')
      ) {
        textInsert(tx, ' ');
        addedLeadingSpace = true;
      }
    }

    nodesInsert(tx, {
      children: [{ text: '' }],
      cite,
      citeKey,
      type: PROMPT_CITE_TYPE,
    });

    const caret = tx.selection();

    if (!caret || caret.kind !== 'text') return;

    const inlinePath = pathParent(caret.anchor.path);
    const inlineNode = nodesGet(tx, inlinePath)?.[0];

    if (isElementType(inlineNode, PROMPT_CITE_TYPE)) {
      const after = pointsAfter(tx, inlinePath);

      if (after && pathEquals(pathParent(after.path), pathParent(inlinePath))) {
        selectionSet(tx, { anchor: after, focus: after });
        const afterLeaf = nodesGet(tx, after.path)?.[0];

        if (
          !isTextNode(afterLeaf) ||
          !/^\s/.test(afterLeaf.text.slice(after.offset))
        ) {
          textInsert(tx, ' ');
          addedTrailingSpace = true;
        }
      } else {
        const point = { offset: 0, path: pathNext(inlinePath) };

        nodesInsert(tx, { text: ' ' }, { at: point.path });
        selectionSet(tx, {
          anchor: { offset: 1, path: point.path },
          focus: { offset: 1, path: point.path },
        });
        addedTrailingSpace = true;
      }
    } else if (
      (caret.anchor.path.at(-1) ?? 0) > 0 &&
      isElementType(
        nodesGet(tx, pathPrevious(caret.anchor.path))?.[0],
        PROMPT_CITE_TYPE
      )
    ) {
      const afterLeaf = nodesGet(tx, caret.anchor.path)?.[0];

      if (
        !isTextNode(afterLeaf) ||
        !/^\s/.test(afterLeaf.text.slice(caret.anchor.offset))
      ) {
        textInsert(tx, ' ');
        addedTrailingSpace = true;
      }
    }
  });

  return { addedLeadingSpace, addedTrailingSpace, citeKey };
}

/** Removes an inline `promptCite` element and any auto-inserted spacing around it. */
export function promptEditorRemoveCite(
  editor: Editor,
  element: PromptCiteElement,
  removeSurrounding?: Readonly<{
    addedLeadingSpace?: boolean;
    addedTrailingSpace?: boolean;
  }>
): boolean {
  if (editor.state.readOnly) return false;

  const path = nodesPath(editor, element);

  if (!path) return false;

  editor.update((tx) => {
    if (removeSurrounding?.addedTrailingSpace) {
      const afterPath = pathNext(path);
      const afterNode = nodesGet(tx, afterPath)?.[0];

      if (isTextNode(afterNode) && afterNode.text.startsWith(' ')) {
        textDelete(tx, {
          at: {
            anchor: { offset: 0, path: afterPath },
            focus: { offset: 1, path: afterPath },
          },
        });
      }
    }
    nodesRemove(tx, { at: path });
    if (removeSurrounding?.addedLeadingSpace && (path.at(-1) ?? 0) > 0) {
      const beforePath = pathPrevious(path);
      const beforeNode = nodesGet(tx, beforePath)?.[0];

      if (isTextNode(beforeNode) && beforeNode.text.endsWith(' ')) {
        const len = beforeNode.text.length;

        textDelete(tx, {
          at: {
            anchor: { offset: len - 1, path: beforePath },
            focus: { offset: len, path: beforePath },
          },
        });
      }
    }
  });

  return true;
}

/** Updates the optional comment stored on an inline `promptCite` element. */
export function promptEditorUpdateCiteComment(
  editor: Editor,
  element: PromptCiteElement,
  comment: string
): boolean {
  if (editor.state.readOnly) return false;

  const nextCite = withPromptCiteComment(element.cite, comment);

  if (nextCite.comment === element.cite.comment) return false;

  const path = nodesPath(editor, element);

  if (!path) return false;

  editor.update((tx) => {
    nodesSet(tx, { cite: nextCite }, { at: path });
  });

  return true;
}

/** Inserts an inline mention chip at the caret (or document end) with clean spacing. */
export function promptEditorInsertMention(
  editor: Editor,
  item: Readonly<{ kind?: PromptChipKind; label?: string; ref: string }>,
  options?: Readonly<{ trailingSpace?: boolean }>
): boolean {
  if (
    editor.state.readOnly ||
    typeof item.ref !== 'string' ||
    item.ref.trim().length === 0
  ) {
    return false;
  }

  const mentionType = getMentionType(editor);

  if (!mentionType) return false;

  let inserted = false;
  const addTrailingSpace = options?.trailingSpace !== false;

  editor.update({ history: 'new-batch' }, (tx) => {
    const selection = tx.selection();

    if (!selection) {
      const end = pointsEnd(tx, []);

      if (!end) return;
      selectionSet(tx, { anchor: end, focus: end });
    } else if (!rangeIsCollapsed(selection)) {
      textDelete(tx, { at: selection });
    }

    const target = tx.selection()?.anchor;

    if (!target) return;

    if (needsLeadingSpaceAt(tx, target)) {
      textInsert(tx, ' ');
    }

    const mentionCountBefore = countDocMentions(tx.children(), mentionType);

    nodesInsert(tx, {
      children: [{ text: '' }],
      ...(item.kind && item.kind.trim().length > 0 ? { kind: item.kind } : {}),
      ...(item.label && item.label.trim().length > 0
        ? { label: item.label }
        : {}),
      ref: item.ref,
      type: mentionType,
    });

    if (countDocMentions(tx.children(), mentionType) <= mentionCountBefore) {
      return;
    }

    inserted = true;

    if (!addTrailingSpace) return;

    const afterCaret = tx.selection()?.anchor;

    if (!afterCaret) return;

    const afterLeaf = nodesGet(tx, afterCaret.path)?.[0];
    const remainingText = isTextNode(afterLeaf)
      ? afterLeaf.text.slice(afterCaret.offset)
      : '';

    if (!/^\s/.test(remainingText)) {
      textInsert(tx, ' ');
    }
  });

  return inserted;
}

/** Inserts plain text at the caret (or document end), spacing it from preceding content. */
export function promptEditorInsertText(editor: Editor, text: string): boolean {
  if (editor.state.readOnly || text.length === 0) return false;

  let inserted = false;

  editor.update({ history: 'new-batch' }, (tx) => {
    const selection = tx.selection();

    if (!selection) {
      const end = pointsEnd(tx, []);

      if (!end) return;
      selectionSet(tx, { anchor: end, focus: end });
    } else if (!rangeIsCollapsed(selection)) {
      textDelete(tx, { at: selection });
    }

    const target = tx.selection()?.anchor;

    if (!target) return;

    const space = needsLeadingSpaceAt(tx, target);

    textInsert(tx, space ? ` ${text}` : text);
    inserted = true;
  });

  return inserted;
}
