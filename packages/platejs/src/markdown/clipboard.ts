import {
  type ContentSlice,
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
  nodeGet,
  type PluginDataTransferFormatDeclaration,
  selectionRoot,
} from '../core';
import { isLiveEditor } from '../interchange/conversion-laws';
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

type Snap = { files?: { length: number }; getData?: (f: string) => string };
const CODE_TYPES = new Set(
  'code-block code-line codeBlock codeLine code_block code_line'.split(' ')
);

const vsCodeLang = (src?: Snap) => {
  try {
    const d: unknown = JSON.parse(src?.getData?.('vscode-editor-data') ?? '');
    return typeof d === 'object' &&
      d &&
      'mode' in d &&
      typeof d.mode === 'string'
      ? d.mode
      : null;
  } catch {
    return null;
  }
};
const shouldParse = (data: string, src?: Snap) =>
  !(src?.getData?.('text/html') && vsCodeLang(src) !== 'markdown') &&
  ((src?.files?.length ?? 0) > 0 || !isUrl(data));

const hasRichHtml = (snap?: Snap): boolean => {
  if (typeof snap?.getData !== 'function' || vsCodeLang(snap) === 'markdown') {
    return false;
  }
  const html = snap.getData('text/html');
  return (
    !!html &&
    /<[a-z!/]/i.test(
      html.replace(
        /<!--[\s\S]*?-->|<!doctype[^>]*>|<meta\b[^>]*>|<\/?(?:html|head|body)\s*>/gi,
        ''
      )
    )
  );
};

const unwrapOpen = (
  codec: MarkdownCodec,
  nodes: readonly Descendant[],
  s: number,
  e: number
): readonly Descendant[] | null => {
  if (nodes.length !== 1 || (!s && !e)) return null;
  let cur: Descendant = nodes[0];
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
  raw: unknown
): string | null => {
  const rec =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as {
          content?: readonly Descendant[];
          fragment?: readonly Descendant[];
          openEnd?: number;
          openStart?: number;
          roots?: ContentSlice['roots'];
        })
      : null;
  const content: readonly Descendant[] = Array.isArray(raw)
    ? raw
    : (rec?.content ?? rec?.fragment ?? []);
  if (!content.length) return '';
  const nodes =
    unwrapOpen(codec, content, rec?.openStart ?? 0, rec?.openEnd ?? 0) ??
    content;
  const blocks = groupInlineRuns(nodes, {
    isBlock: codec.schema.isBlock,
    paragraphType: codec.registry.type('paragraph') ?? 'paragraph',
  });
  const res = serializeMarkdownSliceWithCodec(
    codec,
    blocks,
    rec?.roots,
    codec.clipboardUnwrapTypes
  );
  return res.ok ? res.data : null;
};

const isPlainLeaf = (n: Descendant | undefined): n is { text: string } =>
  !!n && isTextNode(n) && Object.keys(n).length === 1;
const isPlainPara = (
  n: Descendant | undefined,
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
  report?: (d: { impact: 'lossless' | 'lossy'; message: string }) => void,
  keepSpaces = false
): ContentSlice | null => {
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
  if (report) {
    for (const d of result.diagnostics) {
      report({
        impact: 'impact' in d ? d.impact : 'lossy',
        message: d.message,
      });
    }
  }
  if (!result.ok || !result.slice.content.length) return null;
  if (!keepSpaces) return result.slice;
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
  if (!single) return result.slice;
  const next = [...content];
  if (next.length === 1) {
    next[0] = withEdgeSpaces(single, lb ? lead : '', tb ? trail : '');
  } else {
    if (lb) next[0] = withEdgeSpaces(lb, lead, '');
    if (tb) next[next.length - 1] = withEdgeSpaces(tb, '', trail);
  }
  return { content: next, openEnd: 0, openStart: 0 };
};

const inPlainTextBlock = (editor: unknown): boolean => {
  if (!isLiveEditor(editor)) return false;
  const sel = editor.state.selection;
  if (!sel || !('anchor' in sel) || !('focus' in sel)) return false;
  const root = selectionRoot(sel);
  const check = (path: readonly number[]) => {
    for (let d = path.length; d >= 1; d -= 1) {
      const n = nodeGet(editor, path.slice(0, d), root);
      if (
        isElementNode(n) &&
        (CODE_TYPES.has(n.type) ||
          editor.state.schema.getElementSlicePolicy?.(n)?.plainText === true)
      ) {
        return true;
      }
    }
    return false;
  };
  return check(sel.anchor.path) && check(sel.focus.path);
};

const snapOf = (ctx: unknown) => (ctx as { snapshot?: Snap }).snapshot;
const decodeTransfer = (
  ctx: Parameters<
    NonNullable<PluginDataTransferFormatDeclaration['decode']>
  >[0],
  keepSpaces: boolean
) =>
  typeof ctx.data === 'string' &&
  ctx.data.length > 0 &&
  isLiveEditor(ctx.editor)
    ? parseTransfer(
        compileEditorCodec(ctx.editor),
        ctx.data,
        ctx.report,
        keepSpaces
      )
    : null;

export const markdownDataTransferFormats: readonly PluginDataTransferFormatDeclaration[] =
  /*#__PURE__*/
  Object.freeze([
    {
      accept: (ctx) =>
        typeof ctx.data === 'string' && shouldParse(ctx.data, snapOf(ctx)),
      decode: (ctx) => decodeTransfer(ctx, false),
      encode: (ctx) =>
        isLiveEditor(ctx.editor)
          ? serializeTransfer(compileEditorCodec(ctx.editor), ctx.slice)
          : null,
      mimeType: 'text/markdown',
      priority: 20,
      scope: 'document',
    },
    {
      accept: (ctx) => {
        const snap = snapOf(ctx);
        return (
          typeof ctx.data === 'string' &&
          ctx.data.length > 0 &&
          shouldParse(ctx.data, snap) &&
          !hasRichHtml(snap) &&
          !inPlainTextBlock(ctx.editor)
        );
      },
      decode: (ctx) => decodeTransfer(ctx, true),
      mimeType: 'text/plain',
      priority: -10,
      scope: 'document',
    },
  ]);
