import {
  type Descendant,
  type Editor,
  type ElementNode,
  facet,
  formatFacet,
  isElementNode,
  pluginOptions,
} from '../core';
import { sanitizeUrl } from '../core/render-spec';
import {
  type BaseHtmlCodecDescriptor,
  type BaseHtmlRuntimeApi,
  createSyntheticHtmlAstElement,
  ensureTrailingCodeNewlines,
  HTML_MARK_TAGS,
  type HtmlAstElement,
  type HtmlAstNode,
  type ListHtmlDiagnostic,
  matchesBaseHtmlCodec,
  parseHtmlStyleDeclarations,
  parseHtmlToAst,
  parseSafeIntAttr,
  parseSafePositiveNumber,
  sanitizeImageHtmlSrc,
} from './list-html-ast';
import {
  createBlockStyleExtractor,
  createListHtmlInlineHelpers,
} from './list-html-inline';
import {
  decodeListContainer,
  extractBlockListProps,
  type ListDecodeContext,
} from './list-html-list';
import {
  indentTargetTypes,
  type ListMarkerReader,
  num,
  NUMBERED_ONLY_LIST_STYLES,
} from './list-shared';
import { collectSchemaMarkKeys } from './mapping';
import { decodeHtmlTable } from './table.internal';

let parsedHtmlListIdSeq = 0;

const isWhitespaceOnlyAst = (node: HtmlAstNode): boolean =>
  node.kind === 'text'
    ? /^\s*$/.test(node.text)
    : (node.tag === 'span' || node.tag === 'br') &&
      node.children.every(isWhitespaceOnlyAst);

const collectCodeBlockText = (nodes: readonly HtmlAstNode[]): string => {
  const parts: string[] = [];
  const BLOCK_SEPARATORS = new Set([
    'div',
    'h1',
    'h2',
    'h3',
    'h4',
    'h5',
    'h6',
    'li',
    'p',
  ]);
  const walk = (list: readonly HtmlAstNode[]) => {
    for (let i = 0; i < list.length; i += 1) {
      const node = list[i];
      if (node.kind === 'text') {
        parts.push(node.text);
      } else if (node.tag === 'br') {
        parts.push('\n');
      } else if (node.tag === 'select') {
        continue;
      } else if (BLOCK_SEPARATORS.has(node.tag)) {
        if (parts.length > 0 && !parts.at(-1)?.endsWith('\n')) {
          parts.push('\n');
        }
        walk(node.children);
        if (i + 1 < list.length && !parts.at(-1)?.endsWith('\n')) {
          parts.push('\n');
        }
      } else {
        walk(node.children);
      }
    }
  };
  walk(nodes);
  return parts.join('');
};

export const decodeListAwareHtml = (
  html: string,
  editor: Editor,
  parseOptions?: Record<string, unknown>,
  diagnostics: ListHtmlDiagnostic[] = [],
  baseHtmlApi?: BaseHtmlRuntimeApi,
  resolveMarker?: ListMarkerReader
): readonly Descendant[] => {
  const loss = (
    action: ListHtmlDiagnostic['action'],
    tag: string,
    message: string,
    attribute?: string
  ) => {
    diagnostics.push({
      action,
      code: 'html-unsupported-content',
      kind: attribute ? 'attribute' : 'element',
      message,
      severity:
        parseOptions?.lossPolicy === 'allow' ||
        (attribute && parseOptions?.lossPolicy !== 'reject')
          ? 'warning'
          : 'error',
      source: { kind: 'tree', tag, ...(attribute ? { attribute } : {}) },
    });
  };
  const listOptions = pluginOptions(editor, 'list') ?? {};
  const listTargets = new Set(indentTargetTypes(listOptions));
  const indentOptions = pluginOptions(editor, 'indent') ?? {};
  const continuationTargets = new Set(
    indentTargetTypes(indentOptions.targetPlugins ? indentOptions : listOptions)
  );
  if (!Array.isArray(listOptions.targetPlugins)) listTargets.add('image');

  const schemaNodes = editor.state.schema.nodes;
  const useHeadingLevel = schemaNodes.has('heading') && !schemaNodes.has('h1');
  const useTableCell =
    (schemaNodes.has('tableCell') || schemaNodes.has('table')) &&
    !schemaNodes.has('td');
  const useTableRow =
    (schemaNodes.has('tableRow') || schemaNodes.has('table')) &&
    !schemaNodes.has('tr');
  const imageType = schemaNodes.has('img')
    ? 'img'
    : schemaNodes.has('image')
      ? 'image'
      : undefined;

  const adaptFallback = (nodes: readonly Descendant[]): Descendant[] =>
    nodes.flatMap<Descendant>((node) => {
      if (!isElementNode(node)) return node;
      if (node.type === 'img' && !imageType) return [];
      const children = adaptFallback(node.children);
      if (useHeadingLevel && /^h[1-6]$/.test(node.type)) {
        return {
          ...node,
          children,
          level: Number(node.type.slice(1)),
          type: 'heading',
        };
      }
      if (useTableCell && (node.type === 'td' || node.type === 'th')) {
        return {
          ...node,
          children,
          ...(node.type === 'th' ? { header: true } : {}),
          type: 'tableCell',
        };
      }
      if (useTableRow && node.type === 'tr') {
        return { ...node, children, type: 'tableRow' };
      }
      if (imageType === 'image' && node.type === 'img') {
        return { ...node, children, type: 'image' };
      }
      return children === node.children ? node : { ...node, children };
    });

  const htmlCodecs = facet(editor, formatFacet).get('html');
  const markKeys = collectSchemaMarkKeys(editor.state.plugins);
  const knownMarkKeys = new Set<string>(editor.state.plugins.pluginKeys);
  const markCodecs: Array<readonly [string, BaseHtmlCodecDescriptor]> = [];
  const elementCodecs: Array<readonly [string, BaseHtmlCodecDescriptor]> = [];
  if (htmlCodecs) {
    for (const [k, raw] of htmlCodecs) {
      knownMarkKeys.add(k);
      if (!raw || typeof raw !== 'object') continue;
      const desc = (
        Array.isArray(raw) ? raw[0] : raw
      ) as BaseHtmlCodecDescriptor;
      if (!desc || typeof desc !== 'object') continue;
      if (
        typeof desc.decode !== 'function' &&
        typeof desc.deserialize !== 'function'
      ) {
        continue;
      }
      if ((desc.__isMark || markKeys.has(k)) && !desc.createsElement) {
        markCodecs.push([desc.__key ?? k, desc]);
      } else {
        elementCodecs.push([desc.__key ?? k, desc]);
      }
    }
  }

  if (
    !html ||
    (!html.includes('<ul') &&
      !html.includes('<ol') &&
      !html.includes('<li') &&
      !html.includes('<table') &&
      !html.includes('data-editor-html-list-') &&
      !html.includes('data-editor-html-indent') &&
      !html.includes('data-editor-html-checked') &&
      !html.includes('data-editor-html-media-') &&
      !html.includes('data-editor-html-language') &&
      !html.includes('data-editor-html-code-trailing-newlines') &&
      !html.includes('data-indent') &&
      !html.includes('text-align') &&
      !html.includes('line-height') &&
      !html.includes('margin-') &&
      !html.includes('text-indent') &&
      !html.includes('editor-image') &&
      !html.includes('editor-media-embed') &&
      !html.includes('<colgroup') &&
      !html.includes('<figure'))
  ) {
    const parsed = baseHtmlApi?.parseDocument?.(html, parseOptions);
    if (parsed?.ok && parsed.document) {
      return adaptFallback(parsed.document.children);
    }
    return adaptFallback(baseHtmlApi?.deserialize?.(html) ?? []);
  }

  const extractBlockStyleProps = createBlockStyleExtractor(
    knownMarkKeys,
    pluginOptions(editor, 'indent')
  );

  const ast = parseHtmlToAst(html);
  const preformatted = new WeakSet<HtmlAstNode>();
  const inheritStyles = (
    nodes: readonly HtmlAstNode[],
    dir?: string,
    pre = false
  ) => {
    for (const node of nodes) {
      if (node.kind === 'element') {
        if (dir && !node.attrs.dir) node.attrs.dir = dir;
        const space = parseHtmlStyleDeclarations(node.attrs.style)[
          'white-space'
        ];
        inheritStyles(
          node.children,
          node.attrs.dir,
          space ? space.startsWith('pre') : pre
        );
      } else if (pre) preformatted.add(node);
    }
  };
  inheritStyles(ast);

  const nextListId = (): string => {
    parsedHtmlListIdSeq += 1;
    return `list_${parsedHtmlListIdSeq}`;
  };
  const remappedListIds = new Map<string, string>();
  const resolveListId = (
    rawId: string | undefined,
    fallbackId: string
  ): string => {
    if (typeof rawId === 'string' && rawId.length > 0) {
      let mapped = remappedListIds.get(rawId);
      if (!mapped) {
        mapped = nextListId();
        remappedListIds.set(rawId, mapped);
      }
      return mapped;
    }
    return fallbackId;
  };

  const inline = createListHtmlInlineHelpers({
    docs: /id=["']docs-internal-guid/i.test(html),
    html,
    imageType,
    knownMarkKeys,
    markCodecs,
    preformatted,
  });

  const decodeBlocks = (nodes: readonly HtmlAstNode[]): Descendant[] => {
    const out: Descendant[] = [];
    let inlineRun: HtmlAstNode[] = [];
    const flushInline = () => {
      if (inlineRun.length === 0) return;
      if (!inlineRun.every(isWhitespaceOnlyAst)) {
        const decoded = inline.decodeInline(inlineRun, {});
        if (decoded.length > 0) {
          out.push({ children: decoded, type: 'paragraph' });
        }
      }
      inlineRun = [];
    };

    for (const node of nodes) {
      if (node.kind === 'text') {
        inlineRun.push(node);
        continue;
      }
      const { tag } = node;
      if (
        (Object.hasOwn(HTML_MARK_TAGS, tag) ||
          tag === 'span' ||
          tag === 'a' ||
          tag === 'br' ||
          inline.matchesAnyMarkCodec(node)) &&
        !inline.hasBlockDescendant(node)
      ) {
        inlineRun.push(node);
        continue;
      }
      flushInline();

      if (tag === 'colgroup' || tag === 'col') {
        continue;
      }

      const blockListProps =
        tag !== 'ul' && tag !== 'ol' && tag !== 'li'
          ? extractBlockListProps(ctx, node)
          : null;

      if (elementCodecs.length > 0) {
        const styleMap = parseHtmlStyleDeclarations(node.attrs.style);
        let synthEl: Record<string, unknown> | null = null;
        let handledByCodec = false;
        for (const [elType, codec] of elementCodecs) {
          if (!matchesBaseHtmlCodec(codec, tag, node.attrs, styleMap)) continue;
          synthEl ??= createSyntheticHtmlAstElement(tag, node.attrs, styleMap);
          let decoded: unknown;
          const claimed = new Set<string>();
          const preserve = (...keys: string[]) => {
            for (const key of keys) claimed.add(key);
          };
          try {
            decoded = codec.decode
              ? codec.decode({ element: synthEl, html, preserve, tag })
              : codec.deserialize?.(synthEl, { html, tag });
          } catch {
            decoded = undefined;
          }
          if (
            decoded &&
            typeof decoded === 'object' &&
            !Array.isArray(decoded)
          ) {
            const decodedRec = decoded as Record<string, unknown>;
            if (codec.createsElement) {
              const props = extractBlockStyleProps(node);
              if (props.indent) claimed.add('data-editor-html-indent');
              const blocks = decodeBlocks(node.children).filter(isElementNode);
              const first = blocks[0];
              const useFirst =
                !Array.isArray(decodedRec.children) &&
                first?.type === 'paragraph' &&
                !Object.keys(decodedRec).some((key) =>
                  Object.hasOwn(first, key)
                );
              const children = Array.isArray(decodedRec.children)
                ? decodedRec.children
                : useFirst
                  ? first.children
                  : [{ text: '' }];
              out.push({
                ...(useFirst ? first : {}),
                ...props,
                ...decodedRec,
                children,
                type: 'paragraph',
              });
              for (const block of blocks.slice(useFirst ? 1 : 0)) {
                const continuationClaims = new Set<string>();
                const extra = codec.continuation?.({
                  block,
                  preserve: (...keys) => {
                    for (const key of keys) continuationClaims.add(key);
                  },
                });
                if (extra && continuationTargets.has(block.type)) {
                  preserve(...continuationClaims);
                  out.push({ ...extra, ...block });
                } else out.push(block);
              }
              for (const key of Object.keys(node.attrs)) {
                if (key.startsWith('data-editor-html-') && !claimed.has(key)) {
                  loss(
                    'dropped',
                    tag,
                    `No HTML mapping represents attribute "${key}" on <${tag}>; it was omitted.`,
                    key
                  );
                }
              }
              handledByCodec = true;
              break;
            }
            const innerChildren = Array.isArray(decodedRec.children)
              ? (decodedRec.children as Descendant[])
              : inline.hasBlockDescendant(node)
                ? decodeBlocks(node.children)
                : inline.decodeInline(node.children, {});
            out.push({
              ...decodedRec,
              ...blockListProps,
              children:
                innerChildren.length > 0 ? innerChildren : [{ text: '' }],
              type:
                typeof decodedRec.type === 'string' &&
                decodedRec.type.length > 0
                  ? decodedRec.type
                  : elType,
            });
            handledByCodec = true;
            break;
          }
        }
        if (handledByCodec) continue;
      }

      if (tag === 'audio' && schemaNodes.has('audio')) {
        const url = sanitizeUrl(node.attrs.src ?? '');
        if (url) out.push({ children: [{ text: '' }], type: 'audio', url });
        continue;
      }
      if (tag === 'details' && schemaNodes.has('details')) {
        const summary = node.children.find(
          (c) => c.kind === 'element' && c.tag === 'summary'
        );
        const title =
          summary?.kind === 'element'
            ? inline.decodeInline(summary.children, {})
            : [];
        out.push({
          children: [
            {
              children: title.length ? title : [{ text: '' }],
              type: 'summary',
            },
            ...decodeBlocks(node.children.filter((c) => c !== summary)),
          ],
          type: 'details',
        });
        continue;
      }
      if (tag === 'figure') {
        const decodedFigure = inline.decodeFigureBlock(node);
        if (decodedFigure) {
          out.push({
            ...decodedFigure,
            ...blockListProps,
          });
          continue;
        }
      }

      if (tag === 'iframe') {
        const src = node.attrs.src ? sanitizeUrl(node.attrs.src) : null;
        if (src) {
          out.push({
            ...blockListProps,
            children: [{ text: '' }],
            type: 'mediaEmbed',
            url: src,
          });
        }
        continue;
      }

      if (tag === 'li') {
        const style = parseHtmlStyleDeclarations(node.attrs.style)[
          'list-style-type'
        ];
        out.push(
          ...decodeListContainer(
            ctx,
            {
              attrs: {},
              children: [node],
              kind: 'element',
              tag: NUMBERED_ONLY_LIST_STYLES.has(style) ? 'ol' : 'ul',
            },
            1
          )
        );
        continue;
      }
      if (tag === 'ul' || tag === 'ol') {
        const items = decodeListContainer(ctx, node, 1);
        const first = items[0];
        if (
          first?.listType === 'numbered' &&
          first.listStart &&
          node.attrs.start &&
          !node.attrs['data-editor-html-list-id']
        ) {
          const previous = out.findLast(
            (n): n is ElementNode =>
              isElementNode(n) &&
              n.listType === 'numbered' &&
              n.indent === first.indent
          );
          if (
            previous &&
            resolveMarker?.(out, previous)?.ordinal === num(first.listStart) - 1
          ) {
            const id = first.listId;
            for (const [index, item] of items.entries()) {
              if (item.listId !== id) continue;
              const props: Record<string, unknown> = {
                ...item,
                listId: previous.listId,
              };
              if (index === 0) delete props.listStart;
              items[index] = {
                ...props,
                children: item.children,
                type: item.type,
              };
            }
          }
        }
        out.push(...items);
        continue;
      }
      if (tag === 'hr') {
        out.push({
          ...blockListProps,
          children: [{ text: '' }],
          type: 'horizontalRule',
        });
        continue;
      }
      if (tag === 'img') {
        if (!imageType) continue;
        const src = sanitizeImageHtmlSrc(node.attrs.src);
        if (src) {
          const widthNum = parseSafePositiveNumber(node.attrs.width);
          const heightNum = parseSafePositiveNumber(node.attrs.height);
          out.push({
            ...(node.attrs.alt ? { alt: node.attrs.alt } : {}),
            ...blockListProps,
            children: [{ text: '' }],
            ...(heightNum !== undefined ? { height: heightNum } : {}),
            type: imageType,
            url: src,
            ...(widthNum !== undefined ? { width: widthNum } : {}),
          });
        }
        continue;
      }
      if (/^h[1-6]$/.test(tag)) {
        const level = Number(tag[1]);
        const styleProps = extractBlockStyleProps(
          node,
          blockListProps?.indent === undefined
        );
        const hostBase = useHeadingLevel
          ? { extra: { ...styleProps, level }, type: 'heading' }
          : { extra: styleProps, type: tag };
        const wrappedList = inline.findSingleListWrapper(node.children);
        if (wrappedList) {
          out.push(...decodeListContainer(ctx, wrappedList, 1, hostBase));
        } else {
          const children = inline.decodeInline(
            node.children,
            {},
            false,
            useHeadingLevel ? level : -1
          );
          out.push(
            ...inline.splitInlineIntoBlocks(
              children,
              hostBase.type,
              {
                ...hostBase.extra,
                ...blockListProps,
              },
              true
            )
          );
        }
        continue;
      }
      if (tag === 'pre') {
        const firstCodeChild = node.children.find(
          (c): c is HtmlAstElement => c.kind === 'element' && c.tag === 'code'
        );
        const preListProps =
          blockListProps ??
          (firstCodeChild ? extractBlockListProps(ctx, firstCodeChild) : null);
        const language =
          typeof node.attrs['data-editor-html-language'] === 'string' &&
          node.attrs['data-editor-html-language'].length > 0
            ? node.attrs['data-editor-html-language']
            : undefined;
        const trailingNewlines = parseSafeIntAttr(
          node.attrs['data-editor-html-code-trailing-newlines']
        );
        const wrappedList = inline.findSingleListWrapper(node.children);
        if (wrappedList) {
          out.push(
            ...decodeListContainer(ctx, wrappedList, 1, {
              ...(language ? { extra: { language } } : {}),
              inCodeBlock: true,
              type: 'codeBlock',
            })
          );
        } else {
          const codeText = collectCodeBlockText(node.children);
          const rawChildren: Descendant[] = [{ text: codeText }];
          const children =
            trailingNewlines !== undefined && trailingNewlines > 0
              ? ensureTrailingCodeNewlines(rawChildren, trailingNewlines)
              : rawChildren;
          out.push({
            ...preListProps,
            children: children.length > 0 ? children : [{ text: '' }],
            ...(language ? { language } : {}),
            type: 'codeBlock',
          });
        }
        continue;
      }
      if (tag === 'blockquote') {
        const inner = decodeBlocks(node.children);
        out.push({
          ...blockListProps,
          children:
            inner.length > 0
              ? inner
              : [{ children: [{ text: '' }], type: 'paragraph' }],
          type: 'blockquote',
        });
        continue;
      }
      if (tag === 'table') {
        const decodedTable = decodeHtmlTable(node, (cellChildren, cell) => {
          const cellMarks = cell?.attrs.style
            ? inline.applyInlineStyleMarks({}, cell.attrs.style)
            : {};
          const blocks = decodeBlocks(cellChildren);
          if (!Object.keys(cellMarks).length) return blocks;
          return blocks.map((b) =>
            isElementNode(b) && b.type === 'paragraph'
              ? {
                  ...b,
                  children: b.children.map((c) =>
                    isElementNode(c) ? c : { ...cellMarks, ...c }
                  ),
                }
              : b
          );
        });
        out.push({
          ...(blockListProps && listTargets.has('table') ? blockListProps : {}),
          ...decodedTable,
          children: useTableRow
            ? decodedTable.children
            : decodedTable.children.map((row) =>
                isElementNode(row)
                  ? {
                      ...row,
                      children: useTableCell
                        ? row.children
                        : row.children.map((cell) =>
                            isElementNode(cell)
                              ? { ...cell, type: cell.header ? 'th' : 'td' }
                              : cell
                          ),
                      type: 'tr',
                    }
                  : row
              ),
        });
        continue;
      }
      if (
        tag === 'p' ||
        tag === 'div' ||
        tag === 'section' ||
        tag === 'article' ||
        tag === 'body' ||
        tag === 'html'
      ) {
        if (tag === 'p') {
          const wrappedList = inline.findSingleListWrapper(node.children);
          if (wrappedList) {
            out.push(
              ...decodeListContainer(ctx, wrappedList, 1, { type: 'paragraph' })
            );
            continue;
          }
          const pStyleMap = parseHtmlStyleDeclarations(node.attrs.style);
          const isWordCodeBlock =
            knownMarkKeys.has('codeBlock') &&
            (/(?:^|\s)SourceCode(?:\s|$)/i.test(node.attrs.class ?? '') ||
              /consolas/i.test(pStyleMap['font-family'] ?? ''));
          if (isWordCodeBlock) {
            out.push({
              ...(blockListProps && listTargets.has('codeBlock')
                ? blockListProps
                : {}),
              children: [{ text: collectCodeBlockText(node.children) }],
              type: 'codeBlock',
            });
            continue;
          }
        }
        const hasBlockChild = node.children.some(
          (c) =>
            c.kind === 'element' &&
            ((!Object.hasOwn(HTML_MARK_TAGS, c.tag) &&
              c.tag !== 'span' &&
              c.tag !== 'a' &&
              c.tag !== 'br' &&
              c.tag !== 'img' &&
              !inline.matchesAnyMarkCodec(c)) ||
              inline.hasBlockDescendant(c))
        );
        if (hasBlockChild) {
          for (const key of Object.keys(node.attrs)) {
            if (key.startsWith('data-editor-html-') && !blockListProps) {
              loss(
                'dropped',
                tag,
                `No HTML mapping represents attribute "${key}" on <${tag}>; it was omitted.`,
                key
              );
            }
          }
          out.push(...decodeBlocks(node.children));
        } else {
          const blockStyleProps =
            tag === 'p' || tag === 'div'
              ? extractBlockStyleProps(
                  node,
                  blockListProps?.indent === undefined
                )
              : {};
          const mergedProps =
            Object.keys(blockStyleProps).length > 0 || blockListProps !== null
              ? { ...blockStyleProps, ...blockListProps }
              : null;
          const pInitialMarks =
            tag === 'p' && node.attrs.style
              ? inline.applyInlineStyleMarks({}, node.attrs.style)
              : {};
          const children = inline.decodeInline(node.children, pInitialMarks);
          out.push(
            ...inline.splitInlineIntoBlocks(
              children,
              'paragraph',
              mergedProps,
              tag === 'p' || blockListProps !== null,
              node.children.some((n) => preformatted.has(n))
            )
          );
        }
        continue;
      }
      out.push(...decodeBlocks(node.children));
    }
    flushInline();
    return out;
  };

  const ctx: ListDecodeContext = {
    applyInlineStyleMarks: inline.applyInlineStyleMarks,
    continuationTargets,
    decodeBlocks,
    decodeInline: inline.decodeInline,
    decodeMatchedMarkCodecs: inline.decodeMatchedMarkCodecs,
    editor,
    extractBlockStyleProps,
    findSingleListWrapper: inline.findSingleListWrapper,
    hasBlockDescendant: inline.hasBlockDescendant,
    isInlineAstElement: inline.isInlineAstElement,
    knownMarkKeys,
    listTargets,
    loss,
    nextListId,
    preformatted,
    resolveListId,
    schemaNodes,
    splitInlineIntoBlocks: inline.splitInlineIntoBlocks,
  };

  const decoded = decodeBlocks(ast);
  return decoded.length > 0
    ? decoded
    : [{ children: [{ text: '' }], type: 'paragraph' }];
};
