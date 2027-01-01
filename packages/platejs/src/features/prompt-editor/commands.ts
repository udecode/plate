import {
  formatPromptMention,
  isPromptChipKind,
  isPromptCite,
  type PromptChipKind,
  type PromptCite,
  promptCiteLabel,
  withPromptCiteComment,
} from '../../agent/prompt';
import {
  deleteRange,
  type Editor,
  elementOf,
  ends,
  insertText,
  isCollapsed,
  isElementNode,
  type Json,
  lastBlock,
  type NodeJSON,
  type NodeKey,
  point,
  type Point,
  rangeOf,
  replace,
  runsIn,
  select,
  selectionOf,
  setProps,
  span,
  type Transaction,
  visitBlocks,
} from '../../core';
import { selectionRoot } from '../../core/tree-selection';
import {
  getMentionType,
  isMentionElement,
  isPromptCiteElement,
  nextPromptCiteKey,
  nodePlainText,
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
  node: NodeJSON,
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
  return nodePlainText(node);
};

/**
 * Splits a prompt editor document around `at` into compact `prefix`, `suffix`,
 * and combined `message` strings for inline completion providers.
 */
export function splitPromptMessageAtPoint(
  editor: Editor,
  at: Point
): { message: string; prefix: string; suffix: string } {
  const mentionType = getMentionType(editor);
  const prefixLines: string[] = [];
  const suffixLines: string[] = [];

  visitBlocks(editor, span(0, editor.doc.size(at.root), at.root), (block) => {
    if (block.end < at.pos) {
      prefixLines.push(
        block.node.children
          .map((n) => serializePromptNodeCompact(n, mentionType))
          .join('')
      );
      return;
    }
    if (block.at > at.pos) {
      suffixLines.push(
        block.node.children
          .map((n) => serializePromptNodeCompact(n, mentionType))
          .join('')
      );
      return;
    }

    let prefixLine = '';
    let suffixLine = '';
    let cursor = block.start;
    for (const child of block.node.children) {
      if (!isElementNode(child)) {
        const end = cursor + child.text.length;
        if (at.pos <= cursor) {
          suffixLine += child.text;
        } else if (at.pos >= end) {
          prefixLine += child.text;
        } else {
          const splitOff = at.pos - cursor;
          prefixLine += child.text.slice(0, splitOff);
          suffixLine += child.text.slice(splitOff);
        }
        cursor = end;
      } else {
        const compact = serializePromptNodeCompact(child, mentionType);
        const childWidth = editor.state.schema.nodes[child.type]?.void
          ? 1
          : 2 + nodePlainText(child).length;
        if (at.pos <= cursor) suffixLine += compact;
        else prefixLine += compact;
        cursor += childWidth;
      }
    }
    prefixLines.push(prefixLine);
    suffixLines.push(suffixLine);
  });

  const prefix = prefixLines.join('\n');
  const suffix = suffixLines.join('\n');
  return { message: prefix + suffix, prefix, suffix };
}

function charBefore(tx: Transaction, at: Point): string {
  if (at.pos <= 0) return '';
  for (const [, p, node] of tx.state.doc.nodes(
    span(at.pos - 1, at.pos, at.root)
  )) {
    if (
      isElementNode(node) &&
      p.pos === at.pos - 1 &&
      tx.state.schema.nodes[node.type]?.inline
    ) {
      return '\uFFFC';
    }
  }
  for (const run of runsIn(tx.state.doc, span(at.pos - 1, at.pos, at.root))) {
    if (run.text.length > 0) return run.text.at(-1) ?? '';
  }
  return '';
}

function charAfter(tx: Transaction, at: Point): string {
  const size = tx.state.doc.size(at.root);
  if (at.pos >= size) return '';
  for (const run of runsIn(tx.state.doc, span(at.pos, at.pos + 1, at.root))) {
    if (run.text.length > 0) return run.text[0];
  }
  return '';
}

function endPoint(tx: Transaction): Point {
  const last = lastBlock(tx);
  return last ? point(last.end, last.root) : point(0);
}

/** Inserts an inline `promptCite` chip with surrounding spacing at the caret or document end. */
export function promptEditorInsertCite(
  editor: Editor,
  cite: PromptCite
): PromptCiteInsertResult | null {
  if (editor.readOnly || !isPromptCite(cite)) return null;

  const citeKey = nextPromptCiteKey();
  let addedLeadingSpace = false;
  let addedTrailingSpace = false;

  editor.update((tx) => {
    const sel = rangeOf(selectionOf(tx));
    const target = sel ? point(ends(sel).to, selectionRoot(sel)) : endPoint(tx);
    select(tx, target);

    const prevCh = charBefore(tx, target);
    let insertPos = target.pos;
    if (prevCh && !/\s/.test(prevCh)) {
      insertText(tx, ' ');
      insertPos += 1;
      addedLeadingSpace = true;
    }

    const citeNode: NodeJSON = {
      children: [],
      cite: cite as unknown as Json,
      citeKey,
      type: PROMPT_CITE_TYPE,
    };
    replace(tx, insertPos, insertPos, target.root, [citeNode]);
    const afterPos = insertPos + 1;
    select(tx, point(afterPos, target.root));

    const nextCh = charAfter(tx, point(afterPos, target.root));
    if (!nextCh || !/\s/.test(nextCh)) {
      insertText(tx, ' ');
      addedTrailingSpace = true;
    }
  });

  return { addedLeadingSpace, addedTrailingSpace, citeKey };
}

function findCiteKey(
  editor: Editor,
  target: PromptCiteElement | NodeKey
): NodeKey | null {
  if (typeof target === 'string') return elementOf(editor, target)?.key ?? null;
  for (const [k, , node] of editor.doc.nodes(span(0, editor.doc.size()))) {
    if (isPromptCiteElement(node) && node.citeKey === target.citeKey) {
      return k;
    }
  }
  return null;
}

/** Removes an inline `promptCite` element and any auto-inserted spacing around it. */
export function promptEditorRemoveCite(
  editor: Editor,
  element: PromptCiteElement | NodeKey,
  removeSurrounding?: Readonly<{
    addedLeadingSpace?: boolean;
    addedTrailingSpace?: boolean;
  }>
): boolean {
  if (editor.readOnly) return false;
  const key = findCiteKey(editor, element);
  if (!key) return false;

  editor.update((tx) => {
    const blk = elementOf(tx, key);
    if (!blk) return;
    let from = blk.at;
    let to = blk.end + 1;
    if (
      removeSurrounding?.addedTrailingSpace &&
      charAfter(tx, point(to, blk.root)) === ' '
    ) {
      to += 1;
    }
    if (
      removeSurrounding?.addedLeadingSpace &&
      charBefore(tx, point(from, blk.root)) === ' '
    ) {
      from -= 1;
    }
    replace(tx, from, to, blk.root, []);
  });
  return true;
}

/** Updates the optional comment stored on an inline `promptCite` element. */
export function promptEditorUpdateCiteComment(
  editor: Editor,
  element: PromptCiteElement,
  comment: string
): boolean {
  if (editor.readOnly) return false;
  const nextCite = withPromptCiteComment(element.cite, comment);
  if (nextCite.comment === element.cite.comment) return false;
  const key = findCiteKey(editor, element);
  if (!key) return false;

  editor.update((tx) => {
    setProps(tx, key, { cite: nextCite });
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
    editor.readOnly ||
    typeof item.ref !== 'string' ||
    item.ref.trim().length === 0
  ) {
    return false;
  }

  const mentionType = getMentionType(editor);
  if (!mentionType) return false;

  const addTrailingSpace = options?.trailingSpace !== false;
  const res = editor.updateResult(
    (tx) => {
      const sel = rangeOf(selectionOf(tx));
      if (!sel) {
        select(tx, endPoint(tx));
      } else if (!isCollapsed(sel)) {
        deleteRange(tx, sel);
      }
      const caret = rangeOf(selectionOf(tx))?.anchor;
      if (!caret) return false;

      let insertPos = caret.pos;
      const prevCh = charBefore(tx, caret);
      if (prevCh && !/\s/.test(prevCh)) {
        insertText(tx, ' ');
        insertPos += 1;
      }

      const mentionNode: NodeJSON = {
        children: [],
        ...(item.kind && item.kind.trim().length > 0
          ? { kind: item.kind }
          : {}),
        ...(item.label && item.label.trim().length > 0
          ? { label: item.label }
          : {}),
        ref: item.ref,
        type: mentionType,
      };
      replace(tx, insertPos, insertPos, caret.root, [mentionNode]);
      const afterPos = insertPos + 1;
      select(tx, point(afterPos, caret.root));

      if (addTrailingSpace) {
        const nextCh = charAfter(tx, point(afterPos, caret.root));
        if (!nextCh || !/\s/.test(nextCh)) {
          insertText(tx, ' ');
        }
      }
      return true;
    },
    { merge: false }
  );

  return res.status !== 'refused' && res.value;
}

/** Inserts plain text at the caret (or document end), spacing it from preceding content. */
export function promptEditorInsertText(editor: Editor, text: string): boolean {
  if (editor.readOnly || text.length === 0) return false;

  const res = editor.updateResult(
    (tx) => {
      const sel = rangeOf(selectionOf(tx));
      if (!sel) {
        select(tx, endPoint(tx));
      } else if (!isCollapsed(sel)) {
        deleteRange(tx, sel);
      }
      const caret = rangeOf(selectionOf(tx))?.anchor;
      if (!caret) return false;

      const prevCh = charBefore(tx, caret);
      const needsSpace = prevCh !== '' && !/\s/.test(prevCh);
      insertText(tx, needsSpace ? ` ${text}` : text);
      return true;
    },
    { merge: false }
  );

  return res.status !== 'refused' && res.value;
}
