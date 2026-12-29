import {
  type ContentSlice,
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
  nodeGet,
  type PluginDataTransferFormatDeclaration,
  pluginElementType,
  selectionRoot,
} from '../core';
import { isLiveEditor } from '../interchange/conversion-laws';
import { isUrl } from '../interchange/link-url';
import type { CompiledMarkdownHost } from './host';
import type { RootContent } from './mdast';
import {
  getMarkdownParagraphType,
  groupMarkdownInlineRuns,
} from './paragraphs';
import { readMarkdownSlice } from './parse';
import { buildEditorRuntime, type MarkdownRuntime } from './runtime';
import { serializeMarkdownSliceWithRuntime } from './serialize';

const NEWLINE_RE = /[\r\n]/;
const LINE_SPLIT_RE = /\r\n|\r|\n/;
const EDGE_HORIZONTAL_SPACE_RE = /^[ \t]+|[ \t]+$/g;
const LEADING_PARAGRAPH_SPACE_RE = /^([ \t]+)(?=[^\r\n \t])/;
const TRAILING_PARAGRAPH_SPACE_RE = /[^\r\n \t]([ \t]+)$/;
const PLAIN_TEXT_CODE_BLOCK_TYPES = new Set([
  'code-block',
  'code-line',
  'codeBlock',
  'codeLine',
  'code_block',
  'code_line',
]);

const shouldParseMarkdown = (
  data: string,
  source?: {
    files?: { length: number };
    getData?: (format: string) => string;
  }
) => {
  if (
    source?.getData &&
    source.getData('text/html') &&
    readVSCodeLanguage({ getData: source.getData }) !== 'markdown'
  ) {
    return false;
  }
  return (source?.files?.length ?? 0) > 0 || !isUrl(data);
};

const hasRichClipboardHtml = (snapshot: unknown): boolean => {
  const getData = (
    snapshot as { readonly getData?: (mime: string) => string } | undefined
  )?.getData;
  if (typeof getData !== 'function') return false;
  if (readVSCodeLanguage({ getData }) === 'markdown') return false;
  const html = getData.call(snapshot, 'text/html');
  if (!html) return false;
  const stripped = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!doctype[^>]*>/gi, '')
    .replace(/<meta\b[^>]*>/gi, '')
    .replace(/<\/?(?:html|head|body)\s*>/gi, '');
  return /<[a-z!/]/i.test(stripped);
};

const toMarkdownBlocks = (
  runtime: MarkdownRuntime,
  children: readonly Descendant[]
): ElementNode[] =>
  groupMarkdownInlineRuns(children, {
    isBlock: (node) => !runtime.state.schema.isInline(node),
    paragraphType: runtime.registry.type('paragraph') ?? 'paragraph',
  });

const unwrapSingleOpenBlock = (
  runtime: MarkdownRuntime,
  nodes: readonly Descendant[],
  openStart: number,
  openEnd: number
): readonly Descendant[] | null => {
  if (nodes.length !== 1 || (openStart === 0 && openEnd === 0)) return null;
  let current: Descendant = nodes[0];
  let remainingStart = openStart;
  let remainingEnd = openEnd;

  while (
    (remainingStart > 0 || remainingEnd > 0) &&
    isElementNode(current) &&
    !runtime.state.schema.isVoid(current)
  ) {
    if (
      current.children.every(
        (child) => !isElementNode(child) || runtime.state.schema.isInline(child)
      )
    ) {
      return [
        {
          children: current.children,
          type: runtime.registry.type('paragraph') ?? 'paragraph',
        },
      ];
    }
    if (current.children.length !== 1) return null;
    current = current.children[0];
    remainingStart = Math.max(0, remainingStart - 1);
    remainingEnd = Math.max(0, remainingEnd - 1);
  }
  return [current];
};

const serializeMarkdownDataTransferSlice = (
  runtime: MarkdownRuntime,
  rawSlice: unknown
): string | null => {
  const sliceRec =
    rawSlice && typeof rawSlice === 'object' && !Array.isArray(rawSlice)
      ? (rawSlice as {
          readonly content?: readonly Descendant[];
          readonly fragment?: readonly Descendant[];
          readonly openEnd?: number;
          readonly openStart?: number;
          readonly roots?: ContentSlice['roots'];
        })
      : null;
  const content: readonly Descendant[] = Array.isArray(rawSlice)
    ? (rawSlice as readonly Descendant[])
    : Array.isArray(sliceRec?.content)
      ? sliceRec.content
      : Array.isArray(sliceRec?.fragment)
        ? sliceRec.fragment
        : [];
  if (content.length === 0) return '';

  const openStart =
    typeof sliceRec?.openStart === 'number' ? sliceRec.openStart : 0;
  const openEnd = typeof sliceRec?.openEnd === 'number' ? sliceRec.openEnd : 0;
  const unwrapTypes = runtime.formats.getClipboardUnwrapTypes();
  const nodes =
    unwrapSingleOpenBlock(runtime, content, openStart, openEnd) ?? content;
  const result = serializeMarkdownSliceWithRuntime(
    runtime,
    toMarkdownBlocks(runtime, nodes),
    sliceRec?.roots,
    unwrapTypes
  );
  return result.ok ? result.data : null;
};

const isPlainTextLeaf = (
  node: Descendant | undefined
): node is { text: string } =>
  !!node && isTextNode(node) && Object.keys(node).length === 1;

const isPlainParagraph = (
  node: Descendant | undefined,
  paragraphType: string
): node is ElementNode =>
  !!node &&
  isElementNode(node) &&
  node.type === paragraphType &&
  Object.keys(node).length === 2;

const isUnchangedPlainText = (
  content: readonly Descendant[],
  paragraphType: string,
  data: string
) => {
  if (NEWLINE_RE.test(data) || content.length !== 1) return false;
  const [block] = content;
  if (!isPlainParagraph(block, paragraphType) || block.children.length !== 1) {
    return false;
  }
  const [leaf] = block.children;
  return (
    isPlainTextLeaf(leaf) &&
    leaf.text === data.replace(EDGE_HORIZONTAL_SPACE_RE, '')
  );
};

const isNonEmptyMdastParagraph = (node: RootContent | undefined) =>
  node?.type === 'paragraph' &&
  !(
    node.children.length === 1 &&
    node.children[0]?.type === 'text' &&
    node.children[0].value === ''
  );

const withEdgeParagraphSpaces = (
  block: ElementNode,
  leading: string,
  trailing: string
): ElementNode => {
  const children = [...block.children];
  if (leading) {
    const first = children[0];
    if (isPlainTextLeaf(first)) {
      children[0] = { text: `${leading}${first.text}` };
    } else children.unshift({ text: leading });
  }
  if (trailing) {
    const lastIndex = children.length - 1;
    const last = children[lastIndex];
    if (isPlainTextLeaf(last)) {
      children[lastIndex] = { text: `${last.text}${trailing}` };
    } else {
      children.push({ text: trailing });
    }
  }
  return { ...block, children };
};

const parseMarkdownDataTransferSlice = (
  runtime: MarkdownRuntime,
  data: string,
  report?: (
    diagnostic: Readonly<{ impact: 'lossless' | 'lossy'; message: string }>
  ) => void,
  preservePlainTextSpaces = false
): ContentSlice | null => {
  const { parts, result } = readMarkdownSlice(runtime, data, {
    lossPolicy: 'allow',
  });
  const paragraphType = getMarkdownParagraphType(runtime.registry);

  if (
    preservePlainTextSpaces &&
    result.ok &&
    result.diagnostics.length === 0 &&
    isUnchangedPlainText(result.slice.content, paragraphType, data)
  ) {
    return null;
  }
  if (report) {
    for (const diagnostic of result.diagnostics) {
      report({
        impact: 'impact' in diagnostic ? diagnostic.impact : 'lossy',
        message: diagnostic.message,
      });
    }
  }
  if (!result.ok || result.slice.content.length === 0) return null;
  if (!preservePlainTextSpaces) return result.slice;

  const { content } = result.slice;
  const lines = data.split(LINE_SPLIT_RE);
  const firstMdast = parts[0]?.root;
  const lastMdast = parts.at(-1)?.root;
  const firstBlock = content[0];
  const lastBlock = content.at(-1);
  const firstLine = firstMdast?.position?.start.line;
  const lastLine = lastMdast?.position?.end.line;
  const firstRawLine =
    firstLine !== undefined ? (lines[firstLine - 1] ?? '') : '';
  const firstLineText =
    firstLine === 1 && firstRawLine.startsWith('\uFEFF')
      ? firstRawLine.slice(1)
      : firstRawLine;
  const leading =
    firstLine !== undefined &&
    firstLine >= 1 &&
    lines.slice(0, firstLine - 1).every((line) => line.trim() === '')
      ? (LEADING_PARAGRAPH_SPACE_RE.exec(firstLineText)?.[1] ?? '')
      : '';
  const trailing =
    lastLine !== undefined &&
    lastLine >= 1 &&
    lines.slice(lastLine).every((line) => line.trim() === '')
      ? (TRAILING_PARAGRAPH_SPACE_RE.exec(lines[lastLine - 1] ?? '')?.[1] ?? '')
      : '';
  const leadingBlock =
    leading.length > 0 &&
    isNonEmptyMdastParagraph(firstMdast) &&
    isPlainParagraph(firstBlock, paragraphType)
      ? firstBlock
      : null;
  const trailingBlock =
    trailing.length > 0 &&
    isNonEmptyMdastParagraph(lastMdast) &&
    isPlainParagraph(lastBlock, paragraphType)
      ? lastBlock
      : null;

  if (!leadingBlock && !trailingBlock) return result.slice;

  const nextContent = [...content];
  const singleBlock =
    nextContent.length === 1 ? (leadingBlock ?? trailingBlock) : null;
  if (singleBlock) {
    nextContent[0] = withEdgeParagraphSpaces(
      singleBlock,
      leadingBlock ? leading : '',
      trailingBlock ? trailing : ''
    );
  } else {
    if (leadingBlock) {
      nextContent[0] = withEdgeParagraphSpaces(leadingBlock, leading, '');
    }
    if (trailingBlock) {
      nextContent[nextContent.length - 1] = withEdgeParagraphSpaces(
        trailingBlock,
        '',
        trailing
      );
    }
  }
  return { content: nextContent, openEnd: 0, openStart: 0 };
};

const isSelectionInsidePlainTextElement = (editor: unknown): boolean => {
  if (!isLiveEditor(editor)) return false;
  const sel = editor.state.selection;
  if (!sel || !('anchor' in sel) || !('focus' in sel)) return false;
  const { schema } = editor.state;
  const isPlainTextPath = (path: readonly number[], root?: string) => {
    for (let depth = path.length; depth >= 1; depth -= 1) {
      const node = nodeGet(editor, path.slice(0, depth), root);
      if (!isElementNode(node)) continue;
      if (
        PLAIN_TEXT_CODE_BLOCK_TYPES.has(node.type) ||
        schema.getElementSlicePolicy?.(node)?.plainText === true
      ) {
        return true;
      }
    }
    return false;
  };
  const root = selectionRoot(sel);
  return (
    isPlainTextPath(sel.anchor.path, root) &&
    isPlainTextPath(sel.focus.path, root)
  );
};

export const markdownDataTransferFormats: readonly PluginDataTransferFormatDeclaration[] =
  Object.freeze([
    {
      accept: (ctx) =>
        typeof ctx.data === 'string' &&
        shouldParseMarkdown(
          ctx.data,
          (
            ctx as {
              readonly snapshot?: {
                files?: { length: number };
                getData?: (f: string) => string;
              };
            }
          ).snapshot
        ),
      decode: (ctx) =>
        typeof ctx.data === 'string' &&
        ctx.data.length > 0 &&
        isLiveEditor(ctx.editor)
          ? parseMarkdownDataTransferSlice(
              buildEditorRuntime(ctx.editor),
              ctx.data,
              ctx.report,
              false
            )
          : null,
      encode: (ctx) =>
        isLiveEditor(ctx.editor)
          ? serializeMarkdownDataTransferSlice(
              buildEditorRuntime(ctx.editor),
              ctx.slice
            )
          : null,
      mimeType: 'text/markdown',
      priority: 20,
      scope: 'document',
    },
    {
      accept: (ctx) => {
        const { snapshot } = ctx as {
          readonly snapshot?: {
            files?: { length: number };
            getData?: (f: string) => string;
          };
        };
        return (
          typeof ctx.data === 'string' &&
          ctx.data.length > 0 &&
          shouldParseMarkdown(ctx.data, snapshot) &&
          !hasRichClipboardHtml(snapshot) &&
          !isSelectionInsidePlainTextElement(ctx.editor)
        );
      },
      decode: (ctx) =>
        typeof ctx.data === 'string' &&
        ctx.data.length > 0 &&
        isLiveEditor(ctx.editor)
          ? parseMarkdownDataTransferSlice(
              buildEditorRuntime(ctx.editor),
              ctx.data,
              ctx.report,
              true
            )
          : null,
      mimeType: 'text/plain',
      priority: -10,
      scope: 'document',
    },
  ]);

export const getMarkdownClipboardUnwrapTypes = ({
  editor,
  kit,
}: CompiledMarkdownHost): ReadonlySet<string> => {
  const types = new Set<string>();
  const boardType = editor ? pluginElementType(editor, 'board') : 'board';
  const boardRootAllowed = (
    boardType
      ? kit.schema.element(boardType)?.contentRoots?.shapes?.content
      : undefined
  ) as
    | {
        readonly allowed?: {
          readonly kind?: string;
          readonly types?: readonly string[];
        };
      }
    | undefined;
  if (
    boardRootAllowed?.allowed?.kind === 'types' &&
    Array.isArray(boardRootAllowed.allowed.types)
  ) {
    for (const type of boardRootAllowed.allowed.types) types.add(type);
  }
  const boardOpts = kit.plugins.pluginOptions.get('board');
  const targets = boardOpts?.targetPlugins;
  if (editor && Array.isArray(targets)) {
    for (const target of targets) {
      const name =
        typeof target === 'string'
          ? target
          : target && typeof target === 'object'
            ? ((target as { readonly key?: string; readonly name?: string })
                .key ?? (target as { readonly name?: string }).name)
            : undefined;
      if (name && kit.plugins.pluginKeys.has(name)) {
        const type = pluginElementType(editor, name);
        if (type) types.add(type);
      }
    }
  }
  return types;
};

const readVSCodeLanguage = (source: {
  getData: (format: string) => string;
}) => {
  try {
    const data: unknown = JSON.parse(source.getData('vscode-editor-data'));

    return typeof data === 'object' &&
      data !== null &&
      'mode' in data &&
      typeof data.mode === 'string'
      ? data.mode
      : null;
  } catch {
    return null;
  }
};
