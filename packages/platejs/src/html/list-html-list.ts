import {
  type Descendant,
  type Editor,
  type ElementNode,
  isElementNode,
  isTextNode,
} from '../core';
import {
  type HtmlAstElement,
  type HtmlAstNode,
  isWhitespaceAst,
  type ListHtmlDiagnostic,
  parseHtmlStyleDeclarations,
  parseSafeIntAttr,
} from './list-html-ast';
import { isPlainListLevels, num, type ResolvedListLevels } from './list-shared';

export interface ListContainerHostBase {
  readonly extra?: Record<string, unknown>;
  readonly inCodeBlock?: boolean;
  readonly type: string;
}

export interface ListDecodeContext {
  readonly applyInlineStyleMarks: (
    base: Record<string, unknown>,
    style?: string,
    heading?: number
  ) => Record<string, unknown>;
  readonly continuationTargets: ReadonlySet<string>;
  readonly decodeBlocks: (nodes: readonly HtmlAstNode[]) => Descendant[];
  readonly decodeInline: (
    nodes: readonly HtmlAstNode[],
    marks: Record<string, unknown>,
    inCodeBlock?: boolean,
    heading?: number
  ) => Descendant[];
  readonly decodeMatchedMarkCodecs: (
    n: HtmlAstElement
  ) => Record<string, unknown> | null;
  readonly editor: Editor;
  readonly extractBlockStyleProps: (
    el: HtmlAstElement,
    includeIndent?: boolean
  ) => Record<string, unknown>;
  readonly findSingleListWrapper: (
    nodes: readonly HtmlAstNode[]
  ) => HtmlAstElement | null;
  readonly hasBlockDescendant: (node: HtmlAstNode) => boolean;
  readonly isInlineAstElement: (n: HtmlAstElement) => boolean;
  readonly knownMarkKeys: ReadonlySet<string>;
  readonly listTargets: ReadonlySet<string>;
  readonly loss: (
    action: ListHtmlDiagnostic['action'],
    tag: string,
    message: string,
    attribute?: string
  ) => void;
  readonly nextListId: () => string;
  readonly preformatted: WeakSet<HtmlAstNode>;
  readonly resolveListId: (
    rawId: string | undefined,
    fallbackId: string
  ) => string;
  readonly schemaNodes: ReadonlyMap<string, unknown>;
  readonly splitInlineIntoBlocks: (
    children: readonly Descendant[],
    baseType?: string,
    firstBlockProps?: Record<string, unknown> | null,
    emitEmptyParagraph?: boolean,
    preserveSpaces?: boolean
  ) => ElementNode[];
}

const withMarks = (
  block: ElementNode,
  marks: Record<string, unknown>
): ElementNode =>
  Object.keys(marks).length
    ? {
        ...block,
        children: block.children.map((c) =>
          isTextNode(c) ? { ...marks, ...c } : withMarks(c, marks)
        ),
      }
    : block;

const extractListProps = (
  ctx: ListDecodeContext,
  listEl: HtmlAstElement,
  liEl: HtmlAstElement,
  depth: number,
  isFirstInList: boolean,
  containerFallbackId: string
): Record<string, unknown> => {
  const rawListId =
    liEl.attrs['data-editor-html-list-id'] ||
    listEl.attrs['data-editor-html-list-id'] ||
    undefined;
  const listId = ctx.resolveListId(rawListId, containerFallbackId);
  const hasEditorMarkers =
    Object.hasOwn(listEl.attrs, 'data-editor-html-list-id') ||
    Object.hasOwn(liEl.attrs, 'data-editor-html-list-id') ||
    Object.hasOwn(liEl.attrs, 'data-editor-html-list-type') ||
    Object.hasOwn(liEl.attrs, 'data-editor-html-checked') ||
    Object.hasOwn(liEl.attrs, 'data-editor-html-indent');

  if (!ctx.knownMarkKeys.has('list')) return ctx.extractBlockStyleProps(liEl);
  const rawChecked =
    liEl.attrs['data-editor-html-checked'] ?? liEl.attrs['data-checked'];
  const checked =
    rawChecked === 'true' ? true : rawChecked === 'false' ? false : undefined;
  const rawListType = liEl.attrs['data-editor-html-list-type'];
  const listType: 'bulleted' | 'numbered' | 'task' =
    rawListType === 'bulleted' ||
    rawListType === 'numbered' ||
    rawListType === 'task'
      ? rawListType
      : checked !== undefined
        ? 'task'
        : listEl.tag === 'ol'
          ? 'numbered'
          : 'bulleted';
  const ariaLevel = !hasEditorMarkers
    ? parseSafeIntAttr(liEl.attrs['aria-level'])
    : undefined;
  const parsedIndent =
    ariaLevel !== undefined && ariaLevel > 0
      ? ariaLevel
      : (parseSafeIntAttr(liEl.attrs['data-editor-html-indent']) ??
        Number(ctx.extractBlockStyleProps(liEl).indent));
  const indent = parsedIndent > 0 ? parsedIndent : depth;
  const explicitStart = parseSafeIntAttr(
    liEl.attrs['data-editor-html-list-start']
  );
  const olStart =
    !rawListId && isFirstInList && listEl.tag === 'ol'
      ? parseSafeIntAttr(listEl.attrs.start)
      : undefined;
  const listStart = explicitStart ?? (olStart !== 1 ? olStart : undefined);
  const listRestart = parseSafeIntAttr(
    liEl.attrs['data-editor-html-list-restart']
  );
  const rawLevels =
    liEl.attrs['data-editor-html-list-levels'] ??
    (listEl.attrs['data-editor-html-list-id'] === rawListId
      ? listEl.attrs['data-editor-html-list-levels']
      : undefined);
  let listLevels: ResolvedListLevels | undefined;
  if (rawLevels) {
    try {
      const parsed = JSON.parse(rawLevels);
      if (isPlainListLevels(parsed)) listLevels = parsed;
    } catch {
      // Ignore malformed list-levels attribute JSON.
    }
  }
  const rawStyleAttr = liEl.attrs['data-editor-html-list-style'];
  const liStyleMap = parseHtmlStyleDeclarations(liEl.attrs.style);
  const cssListStyle =
    !hasEditorMarkers && !rawStyleAttr
      ? (
          liStyleMap['list-style-type'] ??
          parseHtmlStyleDeclarations(listEl.attrs.style)['list-style-type']
        )
          ?.trim()
          .toLowerCase()
      : undefined;
  const normalizedCssListStyle =
    cssListStyle &&
    cssListStyle !== 'none' &&
    !(listType === 'bulleted' && cssListStyle === 'disc') &&
    !(listType === 'numbered' && cssListStyle === 'decimal')
      ? cssListStyle
      : undefined;
  const listStyle =
    listType !== 'task'
      ? typeof rawStyleAttr === 'string' && rawStyleAttr.length > 0
        ? rawStyleAttr
        : normalizedCssListStyle
      : rawStyleAttr === 'no-strikethrough'
        ? rawStyleAttr
        : undefined;

  return {
    ...(checked !== undefined ? { checked } : {}),
    indent,
    listId,
    ...(listLevels !== undefined ? { listLevels } : {}),
    ...(listRestart !== undefined ? { listRestart } : {}),
    ...(listStart !== undefined ? { listStart } : {}),
    ...(listStyle !== undefined ? { listStyle } : {}),
    listType,
  };
};

export const extractBlockListProps = (
  ctx: ListDecodeContext,
  el: HtmlAstElement
): Record<string, unknown> | null => {
  const hasListMarkerAttr =
    Object.hasOwn(el.attrs, 'data-editor-html-list-type') ||
    Object.hasOwn(el.attrs, 'data-editor-html-checked') ||
    Object.hasOwn(el.attrs, 'data-editor-html-indent') ||
    Object.hasOwn(el.attrs, 'data-editor-html-list-id') ||
    Object.hasOwn(el.attrs, 'data-editor-html-list-style') ||
    Object.hasOwn(el.attrs, 'data-editor-html-list-start') ||
    Object.hasOwn(el.attrs, 'data-editor-html-list-restart') ||
    Object.hasOwn(el.attrs, 'data-editor-html-list-levels');
  if (!hasListMarkerAttr) return null;

  const rawChecked = el.attrs['data-editor-html-checked'];
  const checked =
    rawChecked === 'true' ? true : rawChecked === 'false' ? false : undefined;
  const rawListType = el.attrs['data-editor-html-list-type'];
  const listType: 'bulleted' | 'numbered' | 'task' | undefined =
    rawListType === 'bulleted' ||
    rawListType === 'numbered' ||
    rawListType === 'task'
      ? rawListType
      : checked !== undefined
        ? 'task'
        : undefined;
  const parsedIndent = parseSafeIntAttr(el.attrs['data-editor-html-indent']);
  const indent =
    parsedIndent !== undefined && parsedIndent > 0
      ? parsedIndent
      : listType !== undefined
        ? 1
        : undefined;
  const rawListId = el.attrs['data-editor-html-list-id'];
  let listId: string | undefined;
  if (typeof rawListId === 'string' && rawListId.length > 0) {
    listId = ctx.resolveListId(rawListId, ctx.nextListId());
  }
  const listStart = parseSafeIntAttr(el.attrs['data-editor-html-list-start']);
  const listRestart = parseSafeIntAttr(
    el.attrs['data-editor-html-list-restart']
  );
  const rawLevels = el.attrs['data-editor-html-list-levels'];
  let listLevels: ResolvedListLevels | undefined;
  if (rawLevels) {
    try {
      const parsed = JSON.parse(rawLevels);
      if (isPlainListLevels(parsed)) listLevels = parsed;
    } catch {
      // Ignore malformed list-levels attribute JSON.
    }
  }
  const rawStyleAttr = el.attrs['data-editor-html-list-style'];
  const listStyle =
    listType !== 'task' &&
    typeof rawStyleAttr === 'string' &&
    rawStyleAttr.length > 0
      ? rawStyleAttr
      : undefined;

  const out: Record<string, unknown> = {
    ...(checked !== undefined ? { checked } : {}),
    ...(indent !== undefined ? { indent } : {}),
    ...(listId !== undefined ? { listId } : {}),
    ...(listLevels !== undefined ? { listLevels } : {}),
    ...(listRestart !== undefined ? { listRestart } : {}),
    ...(listStart !== undefined ? { listStart } : {}),
    ...(listStyle !== undefined ? { listStyle } : {}),
    ...(listType !== undefined ? { listType } : {}),
  };
  return Object.keys(out).length > 0 ? out : null;
};

export const decodeListContainer = (
  ctx: ListDecodeContext,
  listEl: HtmlAstElement,
  depth: number,
  hostBase?: ListContainerHostBase,
  inheritedListId?: string
): ElementNode[] => {
  const out: ElementNode[] = [];
  const containerFallbackId = inheritedListId ?? ctx.nextListId();
  let liIndex = 0;
  const listChildren: readonly HtmlAstNode[] = listEl.children.some(
    (c) => c.kind === 'element' && ['li', 'ol', 'ul'].includes(c.tag)
  )
    ? listEl.children
    : [{ ...listEl, tag: 'li' }];
  for (const child of listChildren) {
    if (child.kind !== 'element') continue;
    if (child.tag === 'ul' || child.tag === 'ol') {
      out.push(
        ...decodeListContainer(
          ctx,
          child,
          depth + 1,
          hostBase,
          containerFallbackId
        )
      );
      continue;
    }
    if (child.tag !== 'li') continue;
    const liEl = child;
    const lead = liEl.children.find(
      (c) => c.kind === 'element' || c.text.trim()
    );
    const control =
      lead?.kind === 'element' && lead.tag === 'label'
        ? lead.children[0]
        : lead;
    if (
      control?.kind === 'element' &&
      (control.attrs.type === 'checkbox' ||
        control.attrs.class?.split(' ').includes('checkbox'))
    ) {
      liEl.attrs['data-checked'] = String(
        Object.hasOwn(control.attrs, 'checked') ||
          Boolean(control.attrs.class?.includes('checkbox-on'))
      );
      if (lead?.kind === 'element' && lead.tag === 'label') {
        lead.children = lead.children.slice(1);
      } else liEl.children = liEl.children.filter((c) => c !== control);
      const first =
        lead?.kind === 'element' && lead.tag === 'label'
          ? lead.children[0]
          : liEl.children[0];
      if (first?.kind === 'text') first.text = first.text.trimStart();
    }
    const text =
      lead?.kind === 'element' && lead.tag === 'p' ? lead.children[0] : lead;
    if (
      listEl.tag === 'ul' &&
      text?.kind === 'text' &&
      /^\s*\[[ xX]\](?:\s+|$)/.test(text.text)
    ) {
      liEl.attrs['data-checked'] = String(/^\s*\[[xX]\]/.test(text.text));
      text.text = text.text.replace(/^\s*\[[ xX]\](?:\s+|$)/, '');
    }
    const isFirstInList = liIndex === 0;
    liIndex += 1;
    const listProps = extractListProps(
      ctx,
      listEl,
      liEl,
      depth,
      isFirstInList,
      containerFallbackId
    );
    const liStyleProps = ctx.extractBlockStyleProps(liEl, false);
    const liIndent =
      typeof listProps.indent === 'number' && listProps.indent > 0
        ? listProps.indent
        : depth;
    const nestedListId =
      typeof listProps.listId === 'string' && listProps.listId.length > 0
        ? listProps.listId
        : containerFallbackId;
    if (hostBase) {
      const inlineNodes: HtmlAstNode[] = [];
      const nestedLists: HtmlAstElement[] = [];
      for (const ch of liEl.children) {
        if (ch.kind === 'element' && (ch.tag === 'ul' || ch.tag === 'ol')) {
          nestedLists.push(ch);
        } else {
          inlineNodes.push(ch);
        }
      }
      const children = ctx.decodeInline(
        inlineNodes,
        {},
        hostBase.inCodeBlock === true,
        Number(hostBase.extra?.level) || 0
      );
      out.push({
        ...hostBase.extra,
        ...liStyleProps,
        ...listProps,
        children: children.length > 0 ? children : [{ text: '' }],
        type: hostBase.type,
      });
      for (const nested of nestedLists) {
        out.push(
          ...decodeListContainer(
            ctx,
            nested,
            liIndent + 1,
            undefined,
            nestedListId
          )
        );
      }
      continue;
    }

    const hasBlockChildren = liEl.children.some(
      (ch) =>
        ch.kind === 'element' &&
        ch.tag !== 'ul' &&
        ch.tag !== 'ol' &&
        (!ctx.isInlineAstElement(ch) || ctx.hasBlockDescendant(ch))
    );
    const entries: Array<
      | { readonly block: ElementNode; readonly kind: 'direct' }
      | { readonly blocks: readonly ElementNode[]; readonly kind: 'nested' }
    > = [];
    let inlineRun: HtmlAstNode[] = [];
    const flushLiInline = () => {
      if (inlineRun.length === 0) return;
      const ignorable = (n: HtmlAstNode | undefined) =>
        n && isWhitespaceAst(n) && !ctx.preformatted.has(n);
      while (inlineRun.length && ignorable(inlineRun.at(-1))) {
        inlineRun.pop();
      }
      if (inlineRun.length) {
        const first = inlineRun[0];
        if (first.kind === 'text' && !ctx.preformatted.has(first)) {
          first.text = first.text.trimStart();
        }
        const decoded = ctx.decodeInline(inlineRun, {});
        for (const blk of ctx.splitInlineIntoBlocks(decoded, 'paragraph')) {
          entries.push({ block: blk, kind: 'direct' });
        }
      }
      inlineRun = [];
    };

    for (const ch of liEl.children) {
      if (ch.kind === 'element' && (ch.tag === 'ul' || ch.tag === 'ol')) {
        flushLiInline();
        entries.push({
          blocks: decodeListContainer(
            ctx,
            ch,
            liIndent + 1,
            undefined,
            nestedListId
          ),
          kind: 'nested',
        });
        continue;
      }
      if (
        ch.kind === 'element' &&
        ch.tag === 'br' &&
        ch.attrs.class === 'Apple-interchange-newline'
      ) {
        continue;
      }
      if (
        !inlineRun.length &&
        hasBlockChildren &&
        ch.kind === 'element' &&
        ch.tag === 'br'
      ) {
        flushLiInline();
        entries.push({
          block: { children: [{ text: '' }], type: 'paragraph' },
          kind: 'direct',
        });
        continue;
      }
      if (
        ch.kind === 'element' &&
        (!ctx.isInlineAstElement(ch) || ctx.hasBlockDescendant(ch))
      ) {
        flushLiInline();
        const wrapped = ctx.findSingleListWrapper(ch.children);
        if (
          wrapped &&
          !ctx.schemaNodes.has(ch.tag) &&
          !['blockquote', 'p', 'pre'].includes(ch.tag)
        ) {
          entries.push({
            blocks: decodeListContainer(
              ctx,
              wrapped,
              liIndent + 1,
              undefined,
              nestedListId
            ),
            kind: 'nested',
          });
          continue;
        }
        const decoded = ctx.decodeBlocks([ch]);
        const marks = ctx.decodeMatchedMarkCodecs(ch);
        for (const d of decoded) {
          if (isElementNode(d)) {
            const block = ctx.editor.state.schema.isInline(d.type)
              ? {
                  children: [{ text: '' }, d, { text: '' }],
                  type: 'paragraph',
                }
              : d;
            entries.push({
              block: marks ? withMarks(block, marks) : block,
              kind: 'direct',
            });
          }
        }
        continue;
      }
      inlineRun.push(ch);
    }
    flushLiInline();

    let emittedFirstDirect = false;
    const directCount = entries.filter((e) => e.kind === 'direct').length;
    if (directCount === 0) {
      out.push({
        ...liStyleProps,
        ...listProps,
        children: [{ text: '' }],
        type: 'paragraph',
      });
      emittedFirstDirect = true;
    }
    for (const entry of entries) {
      if (entry.kind === 'nested') {
        out.push(...entry.blocks);
        continue;
      }
      let block = withMarks(
        entry.block,
        ctx.applyInlineStyleMarks({}, liEl.attrs.style)
      );
      if (!emittedFirstDirect) {
        emittedFirstDirect = true;
        if (!ctx.listTargets.has(block.type)) {
          if (block.type === 'heading' && ctx.listTargets.has('paragraph')) {
            ctx.loss(
              'replaced',
              `h${num(block.level, 1)}`,
              'The list cannot hold a heading. Its text was preserved in a paragraph.'
            );
            block = { children: block.children, type: 'paragraph' };
          } else {
            if (block.type !== 'details' || listEl.attrs.class !== 'toggle') {
              ctx.loss(
                'unwrapped',
                'li',
                `The list cannot hold "${block.type}". Its content was unwrapped.`
              );
            }
            out.push(block);
            continue;
          }
        }
        const props = { ...listProps };
        if (!ctx.continuationTargets.has(block.type)) delete props.indent;
        out.push({ ...liStyleProps, ...block, ...props });
        continue;
      }
      const accepts = ctx.continuationTargets.has(block.type);
      if (!accepts) {
        for (const key of Object.keys(liStyleProps)) {
          ctx.loss(
            'dropped',
            'li',
            `Omitted "${key}" on "${block.type}".`,
            key
          );
        }
        out.push(block);
        continue;
      }
      if (!Number.isSafeInteger(liIndent + 1)) {
        ctx.loss(
          'dropped',
          'li',
          'List continuation indent exceeds the supported range.',
          'indent'
        );
        out.push(block);
        continue;
      }
      out.push({
        ...liStyleProps,
        ...block,
        indent: Math.max(liIndent + 1, num(block.indent)),
      });
    }
  }
  return out;
};
