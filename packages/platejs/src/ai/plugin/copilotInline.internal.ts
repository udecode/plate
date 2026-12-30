import {
  blockOf,
  type Editor,
  type ElementNode,
  hasPlugin,
  isElementNode,
  isTextNode,
  type NodeJSON,
  rangeOf,
  selectionOf,
  type TextNode,
  valueOf,
} from '../../core';
import { serializeMarkdown } from '../../markdown';
import {
  type AIVisibilityLens,
  buildSerializeDocument,
  getEditorEffectiveLens,
  sanitizeRemoteMediaNodes,
  tryResolveAILensView,
} from './aiPolicy.internal';
import {
  pathOfBlock,
  pathParent,
  plainTextOfNode,
  readRootChildrenFromDoc,
  sameJsonValue,
  selectionRootOf,
} from './aiTree.internal';
import { isAIPathNonWritable } from './lockedContext.internal';

const PLUGINS = Object.freeze({
  codeBlock: 'codeBlock',
  date: 'date',
  footnote: 'footnoteReference',
  inlineEquation: 'inlineEquation',
  mention: 'mention',
});

const MAX_FIM_SIBLINGS = 3;
const MAX_FIM_PREFIX_CHARS = 2000;
const MAX_FIM_SUFFIX_CHARS = 1000;
const WHITESPACE_ONLY_RE = /^\s+$/;
const TRAILING_INLINE_SPACE_RE = /[ \t]+$/;
const UNCLOSED_SYNTAX_CHAR_RE = /[*_`~[(\\$<]/;

export type CopilotWordSplitter = (options: { text: string }) => {
  firstWord: string;
  remainingText: string;
};

export type CopilotNormalizedMarks = Readonly<Record<string, unknown>>;

/** Extract active text mark entries (excluding `'text'`, `undefined`, and `false`). */
export const normalizeTextMarks = (
  marks: Readonly<Record<string, unknown>> | null | undefined
): CopilotNormalizedMarks => {
  if (!marks) return {};

  const normalized: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(marks)) {
    if (
      key === 'text' ||
      value === undefined ||
      value === false ||
      value === null
    ) {
      continue;
    }
    normalized[key] = value;
  }

  return normalized;
};

/** Return `true` when two normalized text mark maps match exactly. */
const sameTextMarks = (
  left: CopilotNormalizedMarks,
  right: CopilotNormalizedMarks
): boolean => {
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);

  if (leftKeys.length !== rightKeys.length) return false;

  for (const key of leftKeys) {
    if (!Object.hasOwn(right, key) || !sameJsonValue(left[key], right[key])) {
      return false;
    }
  }

  return true;
};

/** Return `true` when `node` is a code block or forbids inline content marks. */
export const isCopilotCodeBlock = (
  editor: Editor,
  node: ElementNode
): boolean => {
  if (node.type === PLUGINS.codeBlock) return true;
  const spec = editor.state.schema.nodes[node.type];
  return spec?.allowMarks !== undefined && spec.allowMarks.length === 0;
};

/** Merge adjacent equal-mark `Text` leaves and drop empty `Text` leaves. */
export const coalesceInlineNodes = (
  nodes: readonly NodeJSON[]
): readonly NodeJSON[] => {
  const result: NodeJSON[] = [];

  for (const node of nodes) {
    if (isTextNode(node)) {
      if (node.text.length === 0) continue;

      const previous = result.at(-1);

      if (
        previous &&
        isTextNode(previous) &&
        sameTextMarks(normalizeTextMarks(previous), normalizeTextMarks(node))
      ) {
        result[result.length - 1] = {
          ...previous,
          text: previous.text + node.text,
        };
        continue;
      }

      result.push(node);
      continue;
    }

    result.push(node);
  }

  return Object.freeze(result);
};

/** Sanitize remote media URLs and coalesce adjacent equal-mark inline leaves. */
export const normalizeCopilotInlineNodes = (
  nodes: readonly NodeJSON[]
): readonly NodeJSON[] =>
  coalesceInlineNodes(sanitizeRemoteMediaNodes(nodes).nodes);

/** Derive a human-readable plain-text fallback for one inline node, including voids. */
const getInlineNodePlainText = (
  node: NodeJSON,
  footnoteType = 'footnoteReference'
): string => {
  if (isTextNode(node)) return node.text;

  const record = node as Readonly<Record<string, unknown>>;

  if (node.type === PLUGINS.inlineEquation) {
    if (typeof record.latex === 'string') return record.latex;
    if (typeof record.texExpression === 'string') return record.texExpression;

    return '';
  }

  if (node.type === PLUGINS.date) {
    if (typeof record.value === 'string') return record.value;
    if (typeof record.date === 'string') return record.date;

    return '';
  }

  if (node.type === PLUGINS.mention) {
    const label =
      typeof record.label === 'string' && record.label.length > 0
        ? record.label
        : typeof record.ref === 'string' && record.ref.length > 0
          ? record.ref
          : typeof record.value === 'string'
            ? record.value
            : '';

    return label ? `@${label}` : '';
  }

  if (
    node.type === footnoteType ||
    node.type === 'footnoteReference' ||
    node.type === PLUGINS.footnote
  ) {
    if (typeof record.ref === 'string' && record.ref.length > 0) {
      return `[${record.ref}]`;
    }
    if (typeof record.identifier === 'string' && record.identifier.length > 0) {
      return `[${record.identifier}]`;
    }
    if (typeof record.label === 'string' && record.label.length > 0) {
      return `[${record.label}]`;
    }
  }

  if (node.type === 'field') {
    if (typeof record.label === 'string' && record.label.length > 0) {
      return record.label;
    }
    if (typeof record.name === 'string' && record.name.length > 0) {
      return record.name;
    }
  }

  return node.children
    .map((child) => getInlineNodePlainText(child, footnoteType))
    .join('');
};

/** Derive plain text for a list of parsed inline ghost nodes, or `null` when empty. */
export const getSuggestionPlainText = (
  nodes: readonly NodeJSON[],
  footnoteType = 'footnoteReference'
): string | null => {
  if (nodes.length === 0) return null;

  return nodes
    .map((node) => getInlineNodePlainText(node, footnoteType))
    .join('');
};

/**
 * Truncate incoming inline completion text before the first newline (`\n` or
 * `\r`) so multi-block or setext continuations never poison `markdown.stream`.
 */
export const truncateCopilotInlineText = (
  text: string
): Readonly<{ cut: boolean; text: string }> => {
  const crIndex = text.indexOf('\r');
  const lfIndex = text.indexOf('\n');
  let cutIndex = -1;

  if (crIndex !== -1 && lfIndex !== -1) {
    cutIndex = Math.min(crIndex, lfIndex);
  } else if (crIndex !== -1) {
    cutIndex = crIndex;
  } else if (lfIndex !== -1) {
    cutIndex = lfIndex;
  }

  if (cutIndex === -1) return { cut: false, text };

  return { cut: true, text: text.slice(0, cutIndex) };
};

/**
 * Preserve unhealed trailing inline spaces (`/[ \t]+$/`) on intermediate
 * `markdown.stream({ mode: 'inline' })` snapshots when the preceding character
 * is not an unclosed Markdown syntax delimiter.
 */
export const preserveIntermediateTrailingSpace = (
  nodes: readonly NodeJSON[],
  rawSource: string
): readonly NodeJSON[] => {
  if (nodes.length === 0) return nodes;

  const trailingMatch = TRAILING_INLINE_SPACE_RE.exec(rawSource);

  if (!trailingMatch) return nodes;

  const trailingSpaces = trailingMatch[0];
  const beforeSpaces = rawSource.slice(
    0,
    rawSource.length - trailingSpaces.length
  );

  if (!beforeSpaces) return nodes;

  const lastCharBeforeSpaces = beforeSpaces.at(-1);

  if (
    lastCharBeforeSpaces &&
    UNCLOSED_SYNTAX_CHAR_RE.test(lastCharBeforeSpaces)
  ) {
    return nodes;
  }

  const lastNode = nodes.at(-1);

  if (
    lastNode &&
    isTextNode(lastNode) &&
    lastNode.text.endsWith(trailingSpaces)
  ) {
    return nodes;
  }

  return coalesceInlineNodes([...nodes, { text: trailingSpaces }]);
};

/**
 * Split the next word or atomic inline element (`inlineEquation`, `date`,
 * `mention`, `link`, or any void) from parsed inline ghost `nodes`, preserving
 * text marks and bundling leading whitespace with the following token.
 */
export const splitNextSuggestionWord = (
  _editor: Editor,
  nodes: readonly NodeJSON[],
  getNextWord: CopilotWordSplitter,
  options?: Readonly<{ holdTrailing?: boolean }>
): Readonly<{
  accepted: readonly NodeJSON[];
  remaining: readonly NodeJSON[];
}> => {
  const items = coalesceInlineNodes(nodes);

  if (items.length === 0) {
    return { accepted: [], remaining: [] };
  }

  const leadingWhitespace: TextNode[] = [];
  let index = 0;

  while (index < items.length) {
    const candidate = items[index];

    if (
      candidate &&
      isTextNode(candidate) &&
      WHITESPACE_ONLY_RE.test(candidate.text)
    ) {
      leadingWhitespace.push(candidate);
      index += 1;
      continue;
    }

    break;
  }

  if (index >= items.length) {
    if (options?.holdTrailing) {
      return { accepted: [], remaining: items };
    }

    return { accepted: items, remaining: [] };
  }

  const head = items[index];

  if (!head) {
    return { accepted: [], remaining: items };
  }

  const tail = items.slice(index + 1);

  if (isElementNode(head)) {
    if (options?.holdTrailing && tail.length === 0) {
      return { accepted: [], remaining: items };
    }

    return {
      accepted: coalesceInlineNodes([...leadingWhitespace, head]),
      remaining: coalesceInlineNodes(tail),
    };
  }

  const { firstWord, remainingText } = getNextWord({ text: head.text });

  if (!firstWord) {
    if (options?.holdTrailing && tail.length === 0) {
      return { accepted: [], remaining: items };
    }

    return {
      accepted: coalesceInlineNodes([...leadingWhitespace, head]),
      remaining: coalesceInlineNodes(tail),
    };
  }

  const nextRemaining =
    remainingText.length > 0
      ? coalesceInlineNodes([{ ...head, text: remainingText }, ...tail])
      : coalesceInlineNodes(tail);

  if (options?.holdTrailing && nextRemaining.length === 0) {
    return { accepted: [], remaining: items };
  }

  return {
    accepted: coalesceInlineNodes([
      ...leadingWhitespace,
      { ...head, text: firstWord },
    ]),
    remaining: nextRemaining,
  };
};

/**
 * Match typed `inputText` against leading `Text` leaves of `nodes` whose marks
 * match `activeMarks`. Returns `null` on atomic inline elements or mark mismatch.
 */
export const matchCopilotTypeAhead = (
  nodes: readonly NodeJSON[],
  inputText: string,
  activeMarks: CopilotNormalizedMarks
): Readonly<{
  consumed: readonly NodeJSON[];
  remaining: readonly NodeJSON[];
}> | null => {
  if (!inputText || nodes.length === 0) return null;

  const items = coalesceInlineNodes(nodes);
  const consumed: TextNode[] = [];
  let remainingInput = inputText;
  let index = 0;

  while (remainingInput.length > 0) {
    const candidate = items[index];

    if (!candidate || !isTextNode(candidate)) return null;

    if (!sameTextMarks(normalizeTextMarks(candidate), activeMarks)) {
      return null;
    }

    if (candidate.text.length <= remainingInput.length) {
      if (!remainingInput.startsWith(candidate.text)) return null;

      consumed.push(candidate);
      remainingInput = remainingInput.slice(candidate.text.length);
      index += 1;
      continue;
    }

    if (!candidate.text.startsWith(remainingInput)) return null;

    consumed.push({ ...candidate, text: remainingInput });
    const leftover: TextNode = {
      ...candidate,
      text: candidate.text.slice(remainingInput.length),
    };

    return {
      consumed: coalesceInlineNodes(consumed),
      remaining: coalesceInlineNodes([leftover, ...items.slice(index + 1)]),
    };
  }

  return {
    consumed: coalesceInlineNodes(consumed),
    remaining: coalesceInlineNodes(items.slice(index)),
  };
};

/**
 * Subtract already-consumed leading inline nodes from a newer full stream
 * snapshot. Returns `null` when retroactive Markdown syntax changed the
 * already-consumed prefix.
 */
export const subtractConsumedInlineNodes = (
  fullNodes: readonly NodeJSON[],
  consumedNodes: readonly NodeJSON[]
): readonly NodeJSON[] | null => {
  const full = coalesceInlineNodes(fullNodes);
  const consumed = coalesceInlineNodes(consumedNodes);

  if (consumed.length === 0) return full;

  let fullIndex = 0;
  let fullTextOffset = 0;

  for (const piece of consumed) {
    if (isElementNode(piece)) {
      if (fullTextOffset !== 0) return null;

      const candidate = full[fullIndex];

      if (!candidate || !isElementNode(candidate)) return null;
      if (!sameJsonValue(candidate, piece)) return null;

      fullIndex += 1;
      continue;
    }

    const pieceMarks = normalizeTextMarks(piece);
    let pieceOffset = 0;

    while (pieceOffset < piece.text.length) {
      const candidate = full[fullIndex];

      if (!candidate || !isTextNode(candidate)) return null;
      if (!sameTextMarks(normalizeTextMarks(candidate), pieceMarks)) {
        return null;
      }

      const available = candidate.text.length - fullTextOffset;
      const needed = piece.text.length - pieceOffset;
      const take = Math.min(available, needed);

      if (
        candidate.text.slice(fullTextOffset, fullTextOffset + take) !==
        piece.text.slice(pieceOffset, pieceOffset + take)
      ) {
        return null;
      }

      pieceOffset += take;
      fullTextOffset += take;

      if (fullTextOffset === candidate.text.length) {
        fullIndex += 1;
        fullTextOffset = 0;
      }
    }
  }

  const remaining: NodeJSON[] = [];

  if (fullIndex < full.length) {
    const first = full[fullIndex];

    if (first && fullTextOffset > 0 && isTextNode(first)) {
      remaining.push({ ...first, text: first.text.slice(fullTextOffset) });
      remaining.push(...full.slice(fullIndex + 1));
    } else if (first) {
      remaining.push(...full.slice(fullIndex));
    }
  }

  return coalesceInlineNodes(remaining);
};

const serializeFIMBlocks = (
  editor: Editor,
  nodes: readonly ElementNode[],
  lens?: AIVisibilityLens,
  root?: string
): string => {
  if (nodes.length === 0) return '';
  if (!hasPlugin(editor, 'markdown')) return '';

  const result = serializeMarkdown(editor, {
    document: buildSerializeDocument(editor, nodes, { lens, root }),
    lossPolicy: 'allow',
  });

  if (!result.ok) return '';

  return result.data.replace(/\n+$/, '');
};

/**
 * Build a visibility-filtered Fill-In-the-Middle prompt (`<prefix>` plus
 * optional `<suffix>`) from the active block and its visible, unlocked,
 * non-code-block sibling blocks in the selection's root.
 */
export const buildCopilotFIMPrompt = (
  editor: Editor,
  lens?: AIVisibilityLens
): string => {
  const selection = selectionOf(editor);
  const range = rangeOf(selection);
  if (!range) return '';

  const root = selectionRootOf(range);
  const view = tryResolveAILensView(
    editor,
    lens ?? 'allow-all',
    'buildCopilotFIMPrompt',
    root
  );
  if (!view) return '';

  const currentBlock = blockOf(view, range.focus);
  if (!currentBlock) return '';

  const currentPath = pathOfBlock(view, currentBlock);
  if (
    currentPath.length === 0 ||
    isCopilotCodeBlock(view, currentBlock.node) ||
    isAIPathNonWritable(view, currentPath, root)
  ) {
    return '';
  }

  const effectiveLens = getEditorEffectiveLens(view, lens);
  const rawDoc = valueOf(view);
  const projectedDoc = effectiveLens
    ? effectiveLens.projectValue(rawDoc)
    : rawDoc;

  const parentPath = pathParent(currentPath);
  const rawChildren = readRootChildrenFromDoc(rawDoc, root);
  const projectedChildren = readRootChildrenFromDoc(projectedDoc, root);

  const readChildrenAt = (
    children: readonly NodeJSON[],
    path: readonly number[]
  ): readonly NodeJSON[] => {
    let list = children;
    for (const seg of path) {
      const node = list[seg];
      if (!node || !isElementNode(node)) return [];
      list = node.children;
    }
    return list;
  };

  const parentChildren = readChildrenAt(rawChildren, parentPath);
  const visibleNodes = readChildrenAt(projectedChildren, parentPath);
  const visibleIds = new Set<string>();
  for (const vn of visibleNodes) {
    if (isElementNode(vn) && typeof vn.id === 'string' && vn.id) {
      visibleIds.add(vn.id);
    }
  }
  const projectBlockIfVisible = (node: ElementNode): ElementNode | null => {
    if (!effectiveLens) return node;
    if (typeof node.id === 'string' && node.id) {
      const found = visibleNodes.find(
        (v): v is ElementNode => isElementNode(v) && v.id === node.id
      );
      return found ?? null;
    }
    const projected = effectiveLens.project([node], root ?? 'main')[0];
    return projected && isElementNode(projected) ? projected : null;
  };

  const visibleCurrent = projectBlockIfVisible(currentBlock.node);
  if (!visibleCurrent) return '';

  const currentIndex = currentPath.at(-1) ?? -1;
  const prefixSiblings: ElementNode[] = [];

  for (
    let idx = currentIndex - 1;
    idx >= 0 && prefixSiblings.length < MAX_FIM_SIBLINGS;
    idx -= 1
  ) {
    const sibling = parentChildren[idx];
    if (!sibling || !isElementNode(sibling)) continue;
    const siblingPath = [...parentPath, idx];
    if (
      isCopilotCodeBlock(view, sibling) ||
      isAIPathNonWritable(view, siblingPath, root)
    ) {
      continue;
    }
    const visibleSibling = projectBlockIfVisible(sibling);
    if (!visibleSibling) continue;
    prefixSiblings.unshift(visibleSibling);
  }

  const suffixSiblings: ElementNode[] = [];

  for (
    let idx = currentIndex + 1;
    idx < parentChildren.length && suffixSiblings.length < MAX_FIM_SIBLINGS;
    idx += 1
  ) {
    const sibling = parentChildren[idx];
    if (!sibling || !isElementNode(sibling)) continue;
    const siblingPath = [...parentPath, idx];
    if (
      isCopilotCodeBlock(view, sibling) ||
      isAIPathNonWritable(view, siblingPath, root)
    ) {
      continue;
    }
    const visibleSibling = projectBlockIfVisible(sibling);
    if (!visibleSibling) continue;
    suffixSiblings.push(visibleSibling);
  }

  let prefix = serializeFIMBlocks(
    view,
    [...prefixSiblings, visibleCurrent],
    lens,
    root
  );

  if (!prefix) return '';
  if (prefix.length > MAX_FIM_PREFIX_CHARS) {
    prefix = prefix.slice(-MAX_FIM_PREFIX_CHARS);
  }

  let suffix = serializeFIMBlocks(view, suffixSiblings, lens, root);

  if (suffix.length > MAX_FIM_SUFFIX_CHARS) {
    suffix = suffix.slice(0, MAX_FIM_SUFFIX_CHARS);
  }

  if (suffix) {
    return `<prefix>\n${prefix}\n</prefix>\n<suffix>\n${suffix}\n</suffix>`;
  }

  return `<prefix>\n${prefix}\n</prefix>`;
};

/** Return `true` when preview and finished inline nodes share identical plain text. */
export const isSingleWordPlainMatch = (
  previewNodes: readonly NodeJSON[],
  finishedNodes: readonly NodeJSON[]
): boolean => {
  const previewText = previewNodes
    .map((node) => plainTextOfNode(node))
    .join('');
  const finishedText = finishedNodes
    .map((node) => plainTextOfNode(node))
    .join('');

  return previewText === finishedText;
};
