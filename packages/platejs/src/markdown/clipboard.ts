import {
  chainAt,
  type DataTransferFormat,
  type Editor,
  editorOf,
  type ElementNode,
  isElementNode,
  isTextNode,
  type NodeJSON,
  type Slice,
} from '../core';
import { isUrl } from '../interchange/link-url';
import { readMarkdownSlice } from './parse';
import {
  compileEditorCodec,
  getMarkdownParagraphType,
  groupInlineRuns,
  type MarkdownCodec,
} from './rules/codec';
import { serializeMarkdownSliceWithCodec } from './serialize';
import type { IrNode } from './types';

const CODE_TYPES = new Set(
  'code-block code-line codeBlock codeLine code_block code_line'.split(' ')
);

const unwrapOpen = (
  codec: MarkdownCodec,
  nodes: readonly NodeJSON[],
  s: number,
  e: number
): readonly NodeJSON[] | null => {
  if (nodes.length !== 1 || (!s && !e)) return null;
  let cur: NodeJSON = nodes[0];
  let [os, oe] = [s, e];
  while (
    (os > 0 || oe > 0) &&
    isElementNode(cur) &&
    !codec.schema.isVoid(cur)
  ) {
    if (
      cur.children.every((c) => !isElementNode(c) || codec.schema.isInline(c))
    ) {
      return [
        {
          children: cur.children,
          type: codec.registry.type('paragraph') ?? 'paragraph',
        },
      ];
    }
    if (cur.children.length !== 1) return null;
    cur = cur.children[0];
    os = Math.max(0, os - 1);
    oe = Math.max(0, oe - 1);
  }
  return [cur];
};

const serializeTransfer = (
  codec: MarkdownCodec,
  slice: Slice
): string | null => {
  const content = slice.value.children;
  if (!content.length) return '';
  const nodes =
    unwrapOpen(codec, content, slice.openStart, slice.openEnd) ?? content;
  const blocks = groupInlineRuns(nodes, {
    isBlock: codec.schema.isBlock,
    paragraphType: codec.registry.type('paragraph') ?? 'paragraph',
  });
  const res = serializeMarkdownSliceWithCodec(
    codec,
    blocks,
    slice.value.roots,
    codec.clipboardUnwrapTypes
  );
  return res.ok ? res.data : null;
};

const isPlainLeaf = (n: NodeJSON | undefined): n is { text: string } =>
  !!n && isTextNode(n) && Object.keys(n).length === 1;
const isPlainPara = (
  n: NodeJSON | undefined,
  pType: string
): n is ElementNode =>
  !!n && isElementNode(n) && n.type === pType && Object.keys(n).length === 2;
const isNonEmptyIrPara = (n: IrNode | undefined) =>
  n?.type === 'paragraph' &&
  !(
    n.children?.length === 1 &&
    n.children[0].type === 'text' &&
    n.children[0].value === ''
  );

const withEdgeSpaces = (
  b: ElementNode,
  lead: string,
  trail: string
): ElementNode => {
  const ch = [...b.children];
  if (lead) {
    if (isPlainLeaf(ch[0])) ch[0] = { text: lead + ch[0].text };
    else ch.unshift({ text: lead });
  }
  if (trail) {
    const last = ch.at(-1);
    if (isPlainLeaf(last)) ch[ch.length - 1] = { text: last.text + trail };
    else ch.push({ text: trail });
  }
  return { ...b, children: ch };
};

const parseTransfer = (
  codec: MarkdownCodec,
  data: string,
  keepSpaces = false
): Slice | null => {
  const { parts, result } = readMarkdownSlice(codec, data, {
    lossPolicy: 'allow',
  });
  const pType = getMarkdownParagraphType(codec.registry);
  if (
    keepSpaces &&
    result.ok &&
    !result.diagnostics.length &&
    !/[\r\n]/.test(data) &&
    result.slice.content.length === 1 &&
    isPlainPara(result.slice.content[0], pType) &&
    result.slice.content[0].children.length === 1 &&
    isPlainLeaf(result.slice.content[0].children[0]) &&
    result.slice.content[0].children[0].text ===
      data.replace(/^[ \t]+|[ \t]+$/g, '')
  ) {
    return null;
  }
  if (!result.ok || !result.slice.content.length) return null;
  const toKernelSlice = (
    children: readonly NodeJSON[],
    roots?: Readonly<Record<string, readonly NodeJSON[]>>
  ): Slice => ({
    openEnd: 0,
    openStart: 0,
    value: { children, ...(roots ? { roots } : {}) },
  });
  if (!keepSpaces) {
    return toKernelSlice(result.slice.content, result.slice.roots);
  }
  const { content } = result.slice;
  const lines = data.split(/\r\n|\r|\n/);
  const [firstIr, lastIr] = [parts[0]?.root, parts.at(-1)?.root];
  const [fl, ll] = [firstIr?.position?.start.line, lastIr?.position?.end.line];
  const fRaw = fl !== undefined ? (lines[fl - 1] ?? '') : '';
  const fText = fl === 1 && fRaw.startsWith('\uFEFF') ? fRaw.slice(1) : fRaw;
  const lead =
    fl && lines.slice(0, fl - 1).every((l) => !l.trim())
      ? (/^([ \t]+)(?=[^\r\n \t])/.exec(fText)?.[1] ?? '')
      : '';
  const trail =
    ll && lines.slice(ll).every((l) => !l.trim())
      ? (/[^\r\n \t]([ \t]+)$/.exec(lines[ll - 1] ?? '')?.[1] ?? '')
      : '';
  const [first, last] = [content[0], content.at(-1)];
  const lb =
    lead && isNonEmptyIrPara(firstIr) && isPlainPara(first, pType)
      ? first
      : null;
  const tb =
    trail && isNonEmptyIrPara(lastIr) && isPlainPara(last, pType) ? last : null;
  const single = lb ?? tb;
  if (!single) return toKernelSlice(content, result.slice.roots);
  const next = [...content];
  if (next.length === 1) {
    next[0] = withEdgeSpaces(single, lb ? lead : '', tb ? trail : '');
  } else {
    if (lb) next[0] = withEdgeSpaces(lb, lead, '');
    if (tb) next[next.length - 1] = withEdgeSpaces(tb, '', trail);
  }
  return toKernelSlice(next, result.slice.roots);
};

const inPlainTextBlock = (editor: Editor): boolean => {
  const sel = editor.state.selection;
  if (sel?.kind !== 'text') return false;
  const isCode = (at: typeof sel.range.anchor) =>
    chainAt(editor, at).some((b) => CODE_TYPES.has(b.node.type));
  return isCode(sel.range.anchor) && isCode(sel.range.focus);
};

export const markdownDataTransferFormats: readonly DataTransferFormat[] =
  /*#__PURE__*/
  Object.freeze([
    {
      decode: (data, state) => {
        if (!data || isUrl(data)) return null;
        return parseTransfer(compileEditorCodec(editorOf(state)), data, false);
      },
      encode: (slice, state) =>
        serializeTransfer(compileEditorCodec(editorOf(state)), slice),
      type: 'text/markdown',
    },
    {
      decode: (data, state) => {
        if (!data || isUrl(data)) return null;
        const editor = editorOf(state);
        if (inPlainTextBlock(editor)) return null;
        return parseTransfer(compileEditorCodec(editor), data, true);
      },
      type: 'text/plain',
    },
  ]);
