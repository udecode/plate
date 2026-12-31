import { isPromptChipKind } from '../../agent/prompt';
import {
  type Editor,
  type ElementNode,
  isElementNode,
  isTextNode,
  type Json,
  type NodeJSON,
  type Slice,
  sliceOf,
} from '../../core';
import {
  isMentionElement,
  isPromptCiteElement,
  nextPromptCiteKey,
  nodePlainText,
  PROMPT_CITE_TYPE,
} from './codec';

export const maxEdgeDepth = (
  nodes: readonly NodeJSON[],
  side: 'end' | 'start'
): number => {
  let depth = 0;
  let current = side === 'start' ? nodes[0] : nodes.at(-1);
  while (current && isElementNode(current) && current.children.length > 0) {
    depth += 1;
    current = side === 'start' ? current.children[0] : current.children.at(-1);
  }
  return depth;
};

export const toPlainTextSlice = (data: string): Slice =>
  sliceOf(
    data
      .replaceAll('\r\n', '\n')
      .replaceAll('\r', '\n')
      .split('\n')
      .map((line) => ({
        children: line ? [{ text: line }] : [],
        type: 'paragraph',
      })),
    1,
    1
  );

const hasStrippedMarks = (node: NodeJSON): boolean => {
  if (!isTextNode(node)) return false;
  for (const key of Object.keys(node)) {
    if (key !== 'text' && node[key] !== undefined) return true;
  }
  return false;
};

function flattenInlineToPromptNodes(
  nodes: readonly NodeJSON[],
  mentionType: string | null,
  existingChips: ReadonlySet<string>,
  isKnownChip: (ref: string, label: string) => boolean
): NodeJSON[] {
  const out: NodeJSON[] = [];
  let prevHadStrippedMarks = false;
  const appendText = (text: string, strippedMarks = false) => {
    if (!text) return;
    const prev = out.at(-1);
    if (prev && isTextNode(prev)) {
      const normalized =
        (prevHadStrippedMarks || strippedMarks) &&
        prev.text.endsWith(' ') &&
        text.startsWith(' ')
          ? text.slice(1)
          : text;
      out[out.length - 1] = { text: prev.text + normalized };
    } else {
      out.push({ text });
    }
    prevHadStrippedMarks = strippedMarks;
  };

  const walk = (list: readonly NodeJSON[]) => {
    for (const node of list) {
      if (isTextNode(node)) {
        appendText(node.text, hasStrippedMarks(node));
        continue;
      }
      if (!isElementNode(node)) continue;
      if (isPromptCiteElement(node)) {
        out.push({
          children: [],
          cite: node.cite as unknown as Json,
          citeKey: nextPromptCiteKey(),
          type: PROMPT_CITE_TYPE,
        });
        prevHadStrippedMarks = false;
        continue;
      }
      if (mentionType && isMentionElement(node, mentionType)) {
        const label =
          typeof node.label === 'string' && node.label.length > 0
            ? node.label
            : node.ref;
        const known =
          existingChips.has(`${node.ref}\0${label}`) ||
          isKnownChip(node.ref, label);
        if (known) {
          out.push({
            children: [],
            ...(isPromptChipKind(node.kind) ? { kind: node.kind } : {}),
            ...(typeof node.label === 'string' && node.label.length > 0
              ? { label: node.label }
              : {}),
            ref: node.ref,
            type: mentionType,
            value: label,
          });
          prevHadStrippedMarks = false;
        } else {
          appendText(label);
        }
        continue;
      }
      if (node.type === mentionType || node.type === 'mention') {
        const rawLabel =
          typeof node.label === 'string' && node.label.length > 0
            ? node.label
            : typeof node.value === 'string'
              ? node.value
              : '';
        if (rawLabel) appendText(rawLabel);
        else walk(node.children);
        continue;
      }
      walk(node.children);
    }
  };

  walk(nodes);
  return out;
}

const KNOWN_INLINE_ELEMENT_TYPES = new Set([
  'a',
  'badge',
  'date',
  'emoji',
  'footnote',
  'footnoteReference',
  'inlineEquation',
  'inline_equation',
  'kbd',
  'link',
  'mention',
  'mentionInput',
  'mention_input',
  'placeholder',
  PROMPT_CITE_TYPE,
  'tag',
]);

export function sanitizePastedNodesToPromptLines(
  nodes: readonly NodeJSON[],
  editor: Editor,
  mentionType: string | null,
  existingChips: ReadonlySet<string>,
  isKnownChip: (ref: string, label: string) => boolean
): NodeJSON[] {
  const lines: ElementNode[] = [];
  let inlineBuf: NodeJSON[] = [];

  const flushInline = () => {
    if (inlineBuf.length === 0) return;
    const flat = flattenInlineToPromptNodes(
      inlineBuf,
      mentionType,
      existingChips,
      isKnownChip
    );
    lines.push({ children: flat, type: 'paragraph' });
    inlineBuf = [];
  };

  const isBlockElement = (
    node: ElementNode,
    hasTextSibling = false
  ): boolean => {
    if (isPromptCiteElement(node)) return false;
    if (mentionType && isMentionElement(node, mentionType)) return false;
    const spec = editor.state.schema.nodes[node.type];
    if (spec?.inline) return false;
    if (KNOWN_INLINE_ELEMENT_TYPES.has(node.type)) return false;
    if (hasTextSibling && !spec) return false;
    return true;
  };

  const visit = (list: readonly NodeJSON[]) => {
    const hasTextSibling = list.some(isTextNode);
    for (const node of list) {
      if (isTextNode(node)) {
        inlineBuf.push(node);
        continue;
      }
      if (!isElementNode(node)) continue;
      if (node.type === 'image' || node.type === 'img') continue;
      if (!isBlockElement(node, hasTextSibling)) {
        inlineBuf.push(node);
        continue;
      }

      flushInline();

      if (
        node.type === 'codeBlock' ||
        node.type === 'code_block' ||
        node.type === 'code-block'
      ) {
        for (const line of nodePlainText(node).split('\n')) {
          lines.push({
            children: line ? [{ text: line }] : [],
            type: 'paragraph',
          });
        }
        continue;
      }

      const childHasTextSibling = node.children.some(isTextNode);
      const hasBlockChild = node.children.some(
        (child) =>
          isElementNode(child) && isBlockElement(child, childHasTextSibling)
      );

      if (hasBlockChild) {
        visit(node.children);
        flushInline();
      } else {
        const flat = flattenInlineToPromptNodes(
          node.children,
          mentionType,
          existingChips,
          isKnownChip
        );
        lines.push({ children: flat, type: 'paragraph' });
      }
    }
  };

  visit(nodes);
  flushInline();

  return lines.length > 0 ? lines : [{ children: [], type: 'paragraph' }];
}
