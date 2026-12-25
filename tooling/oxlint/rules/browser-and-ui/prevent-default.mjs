import { lineOf } from '../shared.mjs';

const NATIVE_OVERRIDE_COMMENT = /\bnative-override:\s*(.+)$/iu;

const NATIVE_OVERRIDE_PLACEHOLDER =
  /^(?:todo|tbd|needed|required|fix|fixme|prevent\s+default|n\/a|none|temporary|temp|ok|yes)\.?$/iu;

const isValidNativeOverrideReason = (raw) => {
  const text = raw.replace(/\*+\/\s*$/u, '').trim();
  if (text.length < 20) return false;
  if (NATIVE_OVERRIDE_PLACEHOLDER.test(text)) return false;
  const words = text.split(/\s+/u).filter((word) => /[a-z0-9]/iu.test(word));
  return words.length >= 4;
};

const commentHasNativeOverride = (comment) => {
  const value =
    comment.type === 'Block'
      ? comment.value
          .split('\n')
          .map((line) => line.replace(/^\s*\*?\s?/u, '').trim())
          .join(' ')
      : comment.value;
  const match = NATIVE_OVERRIDE_COMMENT.exec(value);
  return Boolean(match && isValidNativeOverrideReason(match[1]));
};

const buildCommentIndex = (sourceCode) => {
  const { text } = sourceCode;
  const lines = text.split('\n');
  const byEndLine = new Map();
  for (const comment of sourceCode.getAllComments()) {
    const startLine = lineOf(text, comment.range[0]);
    const endLine = lineOf(text, comment.range[1]);
    const list = byEndLine.get(endLine) ?? [];
    list.push({ comment, endLine, startLine });
    byEndLine.set(endLine, list);
  }
  return { byEndLine, lines, text };
};

const hasNativeOverrideComment = (index, node) => {
  const { byEndLine, lines, text } = index;
  const callLine = lineOf(text, node.range[0]);
  for (const { comment } of byEndLine.get(callLine) ?? []) {
    if (commentHasNativeOverride(comment)) return true;
  }
  let line = callLine - 1;
  while (line >= 1) {
    const rawLine = lines[line - 1] ?? '';
    if (rawLine.trim() === '') break;
    const endingHere = byEndLine.get(line);
    if (!endingHere?.length) break;
    const first = endingHere[0];
    const firstStartLineText = lines[first.startLine - 1] ?? '';
    const firstLineOffset =
      first.comment.range[0] === 0
        ? 0
        : first.comment.range[0] -
          (text.lastIndexOf('\n', first.comment.range[0] - 1) + 1);
    if (firstStartLineText.slice(0, firstLineOffset).trim() !== '') break;
    const last = endingHere.at(-1);
    const lastLineStart =
      last.comment.range[1] === 0
        ? 0
        : text.lastIndexOf('\n', last.comment.range[1] - 1) + 1;
    if (rawLine.slice(last.comment.range[1] - lastLineStart).trim() !== '') {
      break;
    }
    let earliestStart = line;
    for (const entry of endingHere) {
      if (commentHasNativeOverride(entry.comment)) return true;
      if (entry.startLine < earliestStart) earliestStart = entry.startLine;
    }
    line = earliestStart - 1;
  }
  return false;
};

export const noUnjustifiedPreventDefault = {
  create(context) {
    let commentIndex = null;
    return {
      CallExpression(node) {
        const { callee } = node;
        if (callee.type !== 'MemberExpression') return;
        const method = callee.computed
          ? callee.property.type === 'Literal' && callee.property.value
          : callee.property.name;
        if (method !== 'preventDefault') return;
        commentIndex ??= buildCommentIndex(context.sourceCode);
        if (hasNativeOverrideComment(commentIndex, node)) return;
        context.report({
          messageId: 'unjustified',
          node,
        });
      },
    };
  },
  meta: {
    docs: {
      description:
        'Calls to preventDefault() in editor runtime packages must either be removed so the browser owns the event natively or carry an adjacent `// native-override: <reason>` justification.',
    },
    messages: {
      unjustified:
        'Unjustified `preventDefault()` risks hijacking native browser input, clicks, or selection. Prefer letting the browser own the event; if a narrow override is required, add an adjacent `// native-override: <specific why>` comment (at least 4 words and 20 chars).',
    },
    type: 'problem',
  },
};
