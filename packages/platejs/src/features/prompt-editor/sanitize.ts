import { isPromptChipKind } from '../../ai/prompt';
import {
  contentSliceFromJSON,
  type Descendant,
  type Editor,
  type ElementNode,
  getPlainText,
  isElementNode,
  isTextNode,
} from '../../core';
import {
  isMentionElement,
  isPromptCiteElement,
  nextPromptCiteKey,
  PROMPT_CITE_TYPE,
} from './codec';

export const maxEdgeDepth = (
  nodes: readonly Descendant[],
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

export const toPlainTextSlice = (data: string) =>
  contentSliceFromJSON({
    content: data
      .replaceAll('\r\n', '\n')
      .replaceAll('\r', '\n')
      .split('\n')
      .map((line) => ({ children: [{ text: line }], type: 'paragraph' })),
    openEnd: 1,
    openStart: 1,
  });

const hasStrippedMarks = (node: Descendant): boolean => {
  if (!isTextNode(node)) return false;
  for (const key of Object.keys(node)) {
    if (
      key !== 'text' &&
      (node as Readonly<Record<string, unknown>>)[key] !== undefined
    ) {
      return true;
    }
  }
  return false;
};

function flattenInlineToPromptNodes(
  nodes: readonly Descendant[],
  mentionType: string | null,
  existingChips: ReadonlySet<string>,
  isKnownChip: (ref: string, label: string) => boolean
): Descendant[] {
  const out: Descendant[] = [];
  let prevHadStrippedMarks = false;
  const appendText = (text: string, strippedMarks = false) => {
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

  const walk = (list: readonly Descendant[]) => {
    for (const node of list) {
      if (isTextNode(node)) {
        appendText(node.text, hasStrippedMarks(node));
        continue;
      }
      if (!isElementNode(node)) continue;
      if (isPromptCiteElement(node)) {
        const prev = out.at(-1);
        if (!prev || isElementNode(prev)) out.push({ text: '' });
        out.push({
          children: [{ text: '' }],
          cite: node.cite,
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
          const prev = out.at(-1);
          if (!prev || isElementNode(prev)) out.push({ text: '' });
          out.push({
            children: [{ text: '' }],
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
        const rec = node as Readonly<Record<string, unknown>>;
        const rawLabel =
          typeof rec.label === 'string' && rec.label.length > 0
            ? rec.label
            : typeof rec.value === 'string'
              ? rec.value
              : '';
        if (rawLabel) appendText(rawLabel);
        else walk(node.children);
        continue;
      }
      walk(node.children);
    }
  };

  walk(nodes);
  if (out.length === 0 || isElementNode(out.at(-1))) {
    out.push({ text: '' });
  }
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
  nodes: readonly Descendant[],
  editor: Editor,
  mentionType: string | null,
  existingChips: ReadonlySet<string>,
  isKnownChip: (ref: string, label: string) => boolean
): Descendant[] {
  const lines: ElementNode[] = [];
  let inlineBuf: Descendant[] = [];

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
    if (editor.state.schema.isInline(node.type)) return false;
    if (KNOWN_INLINE_ELEMENT_TYPES.has(node.type)) return false;
    if (hasTextSibling && !editor.state.schema.element(node.type)) return false;
    return true;
  };

  const visit = (list: readonly Descendant[]) => {
    const hasTextSibling = list.some(isTextNode);
    for (const node of list) {
      if (isTextNode(node)) {
        inlineBuf.push(node);
        continue;
      }
      if (!isElementNode(node)) continue;
      if (node.type === 'image' || node.type === 'img') {
        continue;
      }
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
        const raw = getPlainText([node]);
        for (const line of raw.split('\n')) {
          lines.push({ children: [{ text: line }], type: 'paragraph' });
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

  return lines.length > 0
    ? lines
    : [{ children: [{ text: '' }], type: 'paragraph' }];
}
