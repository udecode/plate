import {
  type DocumentJSON,
  type ElementNode,
  isElementNode,
  isTextNode,
  type NodeJSON,
  type TextNode,
} from '../../../core';
import {
  docxLossyContent,
  docxUnsupportedContent,
} from '../../internal/diagnostics';
import {
  type DocxBlock,
  type DocxBlockProps,
  type DocxCommentEntry,
  type DocxInline,
  type DocxParagraph,
  type DocxParagraphStyleName,
  type DocxReviewRun,
  type DocxRunMarks,
  type DocxTabStop,
  type DocxTarget,
  isCompatibleLevelLabel,
  isListLevels,
  type ListStyleScheme,
  nodeWidth,
  plainTextOfNodes,
  resolveElementListStyle,
  type ResolvedDocxImage,
} from '../../internal/docxCodec';
import { paraIdsOf } from '../../internal/docxComments';
import type { NumberedListItem } from '../../internal/numbering';
import type { DocxComment, DocxDiagnostic } from '../../internal/types';
import { defined, isRecord } from '../../internal/units';
import {
  isAllowedDynamicWordFieldInstruction,
  isValidUserBookmarkSlug,
} from '../../internal/wordFields';
import { resolveDocxLinkUrl } from './outputSafety';
import type { ExportReviewPlan } from './reviewExport';
import { posKey } from './reviewExport';

const OFF_SCALE: Record<string, number> = {
  cm: 96 / 2.54,
  in: 96,
  mm: 96 / 25.4,
  pt: 1 / 0.75,
};
export const HEADING_STYLE: readonly DocxParagraphStyleName[] = [
  'Heading1',
  'Heading2',
  'Heading3',
  'Heading4',
  'Heading5',
  'Heading6',
];
export const KNOWN_BLOCK_TYPES = new Set([
  'detailsSummary',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'heading',
  'inlineCaption',
  'li',
  'lic',
  'listItem',
  'ol',
  'p',
  'paragraph',
  'ul',
]);
const ALIGNS = new Set(['center', 'end', 'justify', 'left', 'right', 'start']);
const isPosNum = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0;
const isNonZero = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v !== 0;
const isNonNegNum = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0;

export const extractBlockProps = (
  node: ElementNode,
  target: DocxTarget,
  listItem?: NumberedListItem
): DocxBlockProps & Readonly<{ listItem?: NumberedListItem }> => {
  const indentOpts = target.compiled.options.get('indent');
  const offsetPx =
    (isPosNum(indentOpts?.offset) ? indentOpts.offset : 24) *
    (typeof indentOpts?.unit === 'string' && indentOpts.unit in OFF_SCALE
      ? OFF_SCALE[indentOpts.unit]
      : 1);

  const tabStops = Array.isArray(node.tabStops)
    ? node.tabStops.filter(
        (s): s is DocxTabStop =>
          isRecord(s) &&
          (s.alignment === 'left' ||
            s.alignment === 'center' ||
            s.alignment === 'right') &&
          isPosNum(s.positionPx)
      )
    : [];

  const props: { -readonly [K in keyof DocxBlockProps]?: DocxBlockProps[K] } =
    defined({
      align:
        typeof node.textAlign === 'string' && ALIGNS.has(node.textAlign)
          ? (node.textAlign as DocxBlockProps['align'])
          : undefined,
      bookmark:
        typeof node.bookmark === 'string' &&
        isValidUserBookmarkSlug(node.bookmark)
          ? node.bookmark
          : undefined,
      indentEndPx: isPosNum(node.indentEnd) ? node.indentEnd : undefined,
      keepLines: node.keepLinesTogether === true ? true : undefined,
      keepNext: node.keepWithNext === true ? true : undefined,
      lineHeight:
        isPosNum(node.lineHeight) && node.lineHeight <= 10
          ? node.lineHeight
          : undefined,
      pageBreakAfter: node.pageBreakAfter === true ? true : undefined,
      pageBreakBefore: node.pageBreakBefore === true ? true : undefined,
      spaceAfterPx: isNonNegNum(node.spaceAfter) ? node.spaceAfter : undefined,
      spaceBeforePx: isNonNegNum(node.spaceBefore)
        ? node.spaceBefore
        : undefined,
      tabStops: tabStops.length > 0 ? tabStops : undefined,
      widowControl: node.widowControl === false ? false : undefined,
    });

  if (!listItem) {
    if (isPosNum(node.indentStart)) props.indentPx = node.indentStart;
    else if (
      typeof node.indent === 'number' &&
      Number.isSafeInteger(node.indent) &&
      node.indent > 0
    ) {
      props.indentPx = node.indent * offsetPx;
    }
    if (isNonZero(node.firstLineIndent)) {
      props.firstLineIndentPx = node.firstLineIndent;
    }
  }

  return { ...props, ...(listItem ? { listItem } : {}) };
};

export const attachListItem = (
  blocks: readonly DocxBlock[],
  listItem: NumberedListItem | undefined,
  indentContinuations = false
): DocxBlock[] => {
  if (!listItem || blocks.length === 0) return [...blocks];
  const [first, ...rest] = blocks;
  const checkedCont =
    indentContinuations &&
    listItem.marker.kind === 'task' &&
    listItem.marker.checked &&
    listItem.marker.strikethrough;
  const mappedRest = indentContinuations
    ? rest.map((b) =>
        b.kind === 'paragraph' && !b.listItem
          ? {
              ...b,
              ...(b.indentPx === undefined
                ? { indentPx: (listItem.level + 1) * 24 }
                : {}),
              ...(checkedCont ? { isCheckedTaskContinuation: true } : {}),
            }
          : b
      )
    : rest;
  return [first.listItem ? first : { ...first, listItem }, ...mappedRest];
};

const toLevelStarts = (listLevels: unknown): Map<number, number> => {
  const starts = new Map<number, number>();
  if (!isRecord(listLevels)) return starts;
  for (const [k, v] of Object.entries(listLevels)) {
    if (/^[1-9]\d*$/.test(k) && isRecord(v) && typeof v.start === 'number') {
      starts.set(Number(k) - 1, v.start);
    }
  }
  return starts;
};

const toWordLvlText = (style: string | undefined, level: number) =>
  style === 'upper-alpha-bracket-end' || style === 'lower-alpha-bracket-end'
    ? `%${level + 1})`
    : `%${level + 1}.`;

export const collectListDiagnostics = (
  document: DocumentJSON,
  target: DocxTarget,
  renderedRoots: ReadonlySet<string>,
  defaultLevelStyles?: ListStyleScheme
): readonly DocxDiagnostic[] => {
  const diagnostics: DocxDiagnostic[] = [];
  const collectRoot = (nodes: readonly NodeJSON[], root?: string) => {
    const styles = new Map<string, string>();
    const kinds = new Map<string, string>();
    const rules = new Map<string, string>();
    const firstLevels = new Map<string, unknown>();
    const warn = (
      feature: 'list-marker' | 'list-start' | 'list-structure',
      pos: number,
      path: readonly number[],
      message: string
    ) =>
      diagnostics.push(
        docxLossyContent({
          feature,
          message,
          pos,
          ...(root ? { root } : {}),
        })
      );

    const visit = (
      items: readonly NodeJSON[],
      startPos: number,
      parentPath: readonly number[]
    ) => {
      let cursor = startPos;
      items.forEach((node, index) => {
        const w = nodeWidth(target.schema, node);
        if (isElementNode(node)) {
          const path = [...parentPath, index];
          if (
            node.listType === 'numbered' ||
            node.listType === 'bulleted' ||
            node.listType === 'task'
          ) {
            const listId = typeof node.listId === 'string' ? node.listId : '';
            const indent = typeof node.indent === 'number' ? node.indent : 1;
            const level = `${listId}:${indent}`;
            const numbered = node.listType === 'numbered';
            const levelRules = JSON.stringify(node.listLevels ?? null);

            if (
              node.listType !== 'bulleted' ||
              typeof node.listId === 'string'
            ) {
              const kind = numbered ? 'numbered' : 'unordered';
              const first = kinds.get(level);
              if (first === undefined) kinds.set(level, kind);
              else if (first !== kind) {
                warn(
                  'list-structure',
                  cursor,
                  path,
                  `The list item at ${path.join('.')} is not part of its list in Word, because the first item at its list level is ${first}.`
                );
              }
            }
            if (numbered || node.listType === 'task' || listId.length > 0) {
              if (!firstLevels.has(listId)) {
                firstLevels.set(listId, node.listLevels);
              }
              if (!rules.has(listId)) rules.set(listId, levelRules);
              else if (rules.get(listId) !== levelRules) {
                warn(
                  'list-structure',
                  cursor,
                  path,
                  `The list item at ${path.join('.')} takes the level rules of its list's first item in Word.`
                );
              }
              if (
                (numbered || node.listType === 'task') &&
                typeof node.listStart === 'number' &&
                node.listStart !==
                  (toLevelStarts(firstLevels.get(listId)).get(indent - 1) ?? 1)
              ) {
                warn(
                  'list-start',
                  cursor,
                  path,
                  `Word keeps no start that applies only when an item opens its level, so the list item at ${path.join('.')} exports its shown number without its listStart.`
                );
              }
            }
            if (numbered || node.listType === 'bulleted') {
              const resolvedStyle =
                resolveElementListStyle(node, defaultLevelStyles) ??
                (numbered ? 'decimal' : 'disc');
              const levelRule = isListLevels(node.listLevels)
                ? node.listLevels[String(Math.max(1, indent))]
                : undefined;
              const explicitStyle =
                typeof node.listStyle === 'string' && node.listStyle.length > 0
                  ? node.listStyle
                  : undefined;
              const effLabel =
                node.listType === 'bulleted' &&
                explicitStyle === undefined &&
                isCompatibleLevelLabel('bulleted', levelRule?.label)
                  ? levelRule.label
                  : numbered
                    ? isCompatibleLevelLabel('numbered', levelRule?.label)
                      ? levelRule.label
                      : toWordLvlText(resolvedStyle, Math.max(1, indent) - 1)
                    : '';
              const mKey = `${listId}:${node.listType}:${indent}`;
              const mSig = `${node.listType}:${resolvedStyle}:${effLabel}`;
              if (!styles.has(mKey)) styles.set(mKey, mSig);
              else if (styles.get(mKey) !== mSig) {
                warn(
                  'list-marker',
                  cursor,
                  path,
                  `The list item at ${path.join('.')} shows the marker style of its list level's first item in Word.`
                );
              }
            }
          }
          if (!target.schema.nodes.get(node.type)?.void) {
            visit(node.children, cursor + 1, path);
          }
        }
        cursor += w;
      });
    };
    visit(nodes, 0, []);
  };
  collectRoot(document.children);
  if (document.roots) {
    for (const [root, children] of Object.entries(document.roots)) {
      if (renderedRoots.has(root)) collectRoot(children, root);
    }
  }
  return diagnostics;
};

const isQuoteParaNode = (node: NodeJSON): boolean =>
  isElementNode(node) &&
  node.type === 'paragraph' &&
  !node.listType &&
  !node.listStyleType;

const writesQuoteNodeAt = (node: NodeJSON | undefined, end: -1 | 0): boolean =>
  Boolean(
    node &&
    isElementNode(node) &&
    node.type === 'blockquote' &&
    (!node.children.length ||
      (() => {
        const c = node.children.at(end);
        return (
          c !== undefined && (isQuoteParaNode(c) || writesQuoteNodeAt(c, end))
        );
      })())
  );

export const collectQuoteDiagnostics = (
  nodes: readonly NodeJSON[],
  target: DocxTarget,
  commentId?: string
): readonly DocxDiagnostic[] => {
  const out: DocxDiagnostic[] = [];
  const place = (p: readonly number[]) =>
    commentId === undefined
      ? p.join('.')
      : `${p.join('.')} in comment ${commentId}`;
  const warn = (pos: number, message: string) =>
    out.push(
      docxLossyContent({
        feature: 'quote-structure',
        message,
        pos,
        ...(commentId === undefined ? {} : { sourceId: commentId }),
      })
    );
  const visit = (
    items: readonly NodeJSON[],
    startPos: number,
    pp: readonly number[]
  ) => {
    let cursor = startPos;
    items.forEach((node, i) => {
      const w = nodeWidth(target.schema, node);
      if (isElementNode(node)) {
        const p = [...pp, i];
        if (node.type === 'blockquote') {
          if (
            writesQuoteNodeAt(items[i - 1], -1) &&
            writesQuoteNodeAt(node, 0)
          ) {
            warn(
              cursor,
              `The quote at ${place(p)} joins the quote before it in Word.`
            );
          }
          let childCursor = cursor + 1;
          node.children.forEach((c, ci) => {
            const cw = nodeWidth(target.schema, c);
            if (isElementNode(c)) {
              const cp = [...p, ci];
              if (c.type === 'blockquote') {
                warn(
                  childCursor,
                  `The quote at ${place(cp)} merges into the quote around it in Word.`
                );
              } else if (!isQuoteParaNode(c)) {
                warn(
                  childCursor,
                  `The block at ${place(cp)} exports outside its quote.`
                );
              }
            }
            childCursor += cw;
          });
          visit(node.children, cursor + 1, p);
        } else if (!target.schema.nodes.get(node.type)?.void) {
          visit(node.children, cursor + 1, p);
        }
      }
      cursor += w;
    });
  };
  visit(nodes, 0, []);
  return out;
};

export const headingLevelOf = (
  node: ElementNode
): 1 | 2 | 3 | 4 | 5 | 6 | undefined => {
  if (
    node.type === 'heading' ||
    node.type === 'summary' ||
    node.type === 'detailsSummary'
  ) {
    const lvl = Number(node.level);
    if (Number.isInteger(lvl) && lvl >= 1 && lvl <= 6) {
      return lvl as 1 | 2 | 3 | 4 | 5 | 6;
    }
    return node.type === 'heading' ? 1 : undefined;
  }
  const m = /^h([1-6])$/.exec(node.type);
  return m ? (Number(m[1]) as 1 | 2 | 3 | 4 | 5 | 6) : undefined;
};

export const createListOrdinalTracker = () => {
  const countersByListId = new Map<string, Array<number | undefined>>();
  let implicitGroup = 0;
  let inImplicitList = false;

  return {
    next(node: ElementNode, rootName: string): NumberedListItem | undefined {
      if (
        node.listType !== 'bulleted' &&
        node.listType !== 'numbered' &&
        node.listType !== 'task'
      ) {
        inImplicitList = false;
        return undefined;
      }
      const indent =
        typeof node.indent === 'number' &&
        Number.isSafeInteger(node.indent) &&
        node.indent >= 1
          ? node.indent
          : 1;
      const level = Math.max(0, indent - 1);
      const explicitListId =
        typeof node.listId === 'string' && node.listId.length > 0
          ? node.listId
          : undefined;
      let listId: string;
      if (explicitListId) {
        listId = explicitListId;
        inImplicitList = false;
      } else {
        if (!inImplicitList) {
          implicitGroup += 1;
          inImplicitList = true;
        }
        listId = `implicit:${implicitGroup}`;
      }
      const levels = isListLevels(node.listLevels)
        ? node.listLevels
        : undefined;
      let counters = countersByListId.get(listId);
      if (!counters) {
        counters = [];
        countersByListId.set(listId, counters);
      }
      for (let d = level + 1; d < counters.length; d += 1) {
        const restartAfter = levels?.[String(d + 1)]?.restartAfter ?? d;
        if (level + 1 <= restartAfter) counters[d] = undefined;
      }
      const style =
        resolveElementListStyle(node) ??
        (node.listType === 'numbered' ? 'decimal' : 'disc');
      const rawRestart = node.listRestart ?? node.listStart;
      const restart =
        typeof rawRestart === 'number' && Number.isSafeInteger(rawRestart)
          ? rawRestart
          : undefined;
      const exp =
        typeof node.listStyle === 'string'
          ? { explicitStyle: node.listStyle }
          : {};
      let marker: NumberedListItem['marker'];
      if (node.listType === 'task') {
        marker = {
          checked: node.checked === true,
          kind: 'task',
          strikethrough: node.checked === true,
        };
      } else if (node.listType === 'numbered') {
        const levelStart = levels?.[String(level + 1)]?.start ?? 1;
        const ordinal = restart ?? counters[level] ?? levelStart;
        counters[level] = ordinal + 1;
        marker = {
          ...exp,
          kind: 'numbered',
          number: ordinal,
          restart: restart !== undefined,
          style,
        };
      } else {
        marker = { ...exp, kind: 'bulleted', style };
      }
      return {
        level,
        ...(levels ? { levels } : {}),
        list: { id: listId, root: rootName, story: rootName },
        marker,
      };
    },
    resetImplicit() {
      inImplicitList = false;
    },
  };
};

export type ListOrdinalTracker = ReturnType<typeof createListOrdinalTracker>;

export type TocHeadingEntry = Readonly<{
  bookmarkKey: string;
  level: number;
  title: string;
}>;

export const scanDocumentMetadata = (
  document: DocumentJSON
): Readonly<{
  footnoteDefs: Map<string, readonly NodeJSON[]>;
  headingBookmarkByNode: WeakMap<ElementNode, string>;
  tocHeadings: readonly TocHeadingEntry[];
}> => {
  const footnoteDefs = new Map<string, readonly NodeJSON[]>();
  const headingBookmarkByNode = new WeakMap<ElementNode, string>();
  const tocHeadings: TocHeadingEntry[] = [];
  let headingSeq = 0;

  const walk = (nodes: readonly NodeJSON[]) => {
    for (const n of nodes) {
      if (!isElementNode(n)) continue;
      if (
        (n.type === 'footnoteDefinition' || n.type === 'footnote_definition') &&
        typeof n.ref === 'string'
      ) {
        footnoteDefs.set(n.ref, n.children);
        continue;
      }
      const lvl = headingLevelOf(n);
      if (lvl !== undefined) {
        headingSeq += 1;
        const bookmarkKey =
          typeof n.bookmark === 'string' && isValidUserBookmarkSlug(n.bookmark)
            ? n.bookmark
            : typeof n.id === 'string' && n.id.length > 0
              ? n.id
              : `heading_${headingSeq}`;
        headingBookmarkByNode.set(n, bookmarkKey);
        const title = plainTextOfNodes(n.children).trim();
        if (title.length > 0) {
          tocHeadings.push({ bookmarkKey, level: lvl, title });
        }
      }
      walk(n.children);
    }
  };
  walk(document.children);
  return { footnoteDefs, headingBookmarkByNode, tocHeadings };
};

export type CustomLowerContext = Readonly<{
  diagnostics: DocxDiagnostic[];
  resolveImg: (url: string, alt?: string) => Promise<ResolvedDocxImage | null>;
  resolveOmml: (latex: string, displayMode: boolean) => Promise<string>;
}>;

export const lowerCustomInline = async (
  item: unknown,
  ctx: CustomLowerContext
): Promise<DocxInline[]> => {
  if (!item) return [];
  if (Array.isArray(item)) {
    const out: DocxInline[] = [];
    for (const each of item) out.push(...(await lowerCustomInline(each, ctx)));
    return out;
  }
  if (!isRecord(item) || typeof item.kind !== 'string') return [];
  switch (item.kind) {
    case 'text': {
      return typeof item.text === 'string'
        ? [
            {
              kind: 'text',
              ...(isRecord(item.marks) ? { marks: item.marks } : {}),
              ...(isRecord(item.previousMarks)
                ? {
                    previousMarks: item.previousMarks,
                  }
                : {}),
              ...(isRecord(item.reviewRun)
                ? { reviewRun: item.reviewRun as DocxReviewRun }
                : {}),
              text: item.text,
            },
          ]
        : [];
    }
    case 'lineBreak': {
      return [
        {
          kind: 'lineBreak',
          ...(isRecord(item.reviewRun)
            ? { reviewRun: item.reviewRun as DocxReviewRun }
            : {}),
        },
      ];
    }
    case 'wordField': {
      const instr =
        typeof item.instruction === 'string' ? item.instruction : '';
      const text = typeof item.text === 'string' ? item.text : '';
      return isAllowedDynamicWordFieldInstruction(instr)
        ? [{ instruction: instr, kind: 'wordField', text }]
        : [{ kind: 'text', text }];
    }
    case 'inlineEquation': {
      const latex = typeof item.latex === 'string' ? item.latex : '';
      return [
        {
          kind: 'inlineEquation',
          latex,
          omml:
            typeof item.omml === 'string'
              ? item.omml
              : await ctx.resolveOmml(latex, false),
        },
      ];
    }
    case 'mention': {
      return [
        {
          kind: 'mention',
          ...(typeof item.label === 'string' ? { label: item.label } : {}),
          ref: typeof item.ref === 'string' ? item.ref : '',
        },
      ];
    }
    case 'link': {
      const kids = await lowerCustomInline(item.children, ctx);
      if (
        (item.targetKind === 'bookmark' || item.targetKind === 'external') &&
        typeof item.target === 'string'
      ) {
        return [
          {
            children: kids,
            kind: 'link',
            target: item.target,
            targetKind: item.targetKind,
          },
        ];
      }
      const resolved = resolveDocxLinkUrl(
        typeof item.url === 'string' ? item.url : ''
      );
      if (resolved.kind === 'unwrapped') {
        if (resolved.diagnostic) ctx.diagnostics.push(resolved.diagnostic);
        return kids;
      }
      return [
        {
          children: kids,
          kind: 'link',
          target: resolved.target,
          targetKind: resolved.kind,
        },
      ];
    }
    case 'inlineImage': {
      if (isRecord(item.image) && 'bytes' in item.image) {
        return [item as unknown as DocxInline];
      }
      const url = typeof item.url === 'string' ? item.url : '';
      const alt = typeof item.alt === 'string' ? item.alt : undefined;
      const img = url ? await ctx.resolveImg(url, alt) : null;
      return img
        ? [
            {
              ...(alt ? { alt } : {}),
              ...(isPosNum(item.heightPx) ? { heightPx: item.heightPx } : {}),
              image: img,
              kind: 'inlineImage',
              ...(isPosNum(item.widthPx) ? { widthPx: item.widthPx } : {}),
            },
          ]
        : alt
          ? [{ kind: 'text', text: alt }]
          : [];
    }
    default: {
      return item.kind === 'commentRangeStart' ||
        item.kind === 'commentRangeEnd' ||
        item.kind === 'footnoteReference'
        ? [item as unknown as DocxInline]
        : [];
    }
  }
};

export const emitBlockReviewDeletionsAt = async (
  reviewPlan: ExportReviewPlan,
  target: DocxTarget,
  extractMarks: (node: TextNode) => DocxRunMarks | undefined,
  headingStyle: readonly DocxParagraphStyleName[],
  customCtx: CustomLowerContext,
  root: string,
  pos: number,
  out: DocxBlock[]
): Promise<void> => {
  const dels = reviewPlan.deletionsByKey.get(posKey(root, pos));
  if (!dels?.length) return;
  const pushDeletedBlocks = async (
    nodes: readonly NodeJSON[],
    revRun: DocxReviewRun
  ): Promise<void> => {
    for (const n of nodes) {
      if (isTextNode(n)) {
        if (n.text.length > 0) {
          out.push({
            children: [
              {
                kind: 'text',
                marks: extractMarks(n),
                reviewRun: revRun,
                text: n.text,
              },
            ],
            kind: 'paragraph',
          });
        }
        continue;
      }
      if (!isElementNode(n)) continue;
      if (
        n.type === 'hr' ||
        n.type === 'divider' ||
        n.type === 'horizontalRule'
      ) {
        out.push({ kind: 'horizontalRule', reviewRun: revRun });
        continue;
      }
      if (n.type === 'pageBreak' || n.type === 'page_break') {
        out.push({ kind: 'pageBreak', reviewRun: revRun });
        continue;
      }
      if (n.type === 'toc') {
        out.push({ children: [], kind: 'toc', reviewRun: revRun });
        continue;
      }
      if (n.type === 'equation') {
        const latex = typeof n.latex === 'string' ? n.latex : '';
        out.push({
          kind: 'blockEquation',
          latex,
          omml: await customCtx.resolveOmml(latex, true),
          reviewRun: revRun,
        });
        continue;
      }
      if (n.type === 'img' || n.type === 'image') {
        const url = typeof n.url === 'string' ? n.url : '';
        const alt = typeof n.alt === 'string' ? n.alt : undefined;
        const img = url ? await customCtx.resolveImg(url, alt) : null;
        const capText = plainTextOfNodes(
          Array.isArray(n.caption)
            ? (n.caption as readonly NodeJSON[])
            : n.children
        );
        if (img) {
          out.push(
            defined({
              alt,
              caption: capText
                ? [{ kind: 'text', reviewRun: revRun, text: capText }]
                : undefined,
              heightPx: isPosNum(n.height)
                ? n.height
                : isPosNum(n.naturalHeight)
                  ? n.naturalHeight
                  : undefined,
              image: img,
              kind: 'blockImage',
              reviewRun: revRun,
              widthPx: isPosNum(n.width) ? n.width : undefined,
            }) as DocxBlock
          );
          continue;
        }
      }
      const hasBlockChild = n.children.some(
        (c) =>
          isElementNode(c) &&
          !target.schema.nodes.get(c.type)?.inline &&
          c.type !== 'a' &&
          c.type !== 'link' &&
          c.type !== 'mention' &&
          c.type !== 'inlineEquation' &&
          c.type !== 'footnoteReference' &&
          c.type !== 'date' &&
          c.type !== 'field' &&
          c.type !== 'crossRef'
      );
      if (hasBlockChild) {
        await pushDeletedBlocks(n.children, revRun);
      } else {
        const hLevel = headingLevelOf(n);
        const deletedInlineText = (items: readonly NodeJSON[]): string =>
          items
            .map((child) => {
              if (isTextNode(child)) return child.text;
              if (child.type === 'field' || child.type === 'crossRef') {
                return typeof child.value === 'string'
                  ? child.value
                  : typeof child.label === 'string'
                    ? child.label
                    : deletedInlineText(child.children);
              }
              if (child.type === 'date') {
                return typeof child.value === 'string' ? child.value : '';
              }
              if (child.type === 'mention') {
                return typeof child.label === 'string'
                  ? child.label
                  : typeof child.value === 'string'
                    ? child.value
                    : '';
              }
              return deletedInlineText(child.children);
            })
            .join('');
        const text = deletedInlineText(n.children);
        out.push(
          defined({
            children: text ? [{ kind: 'text', reviewRun: revRun, text }] : [],
            kind: 'paragraph',
            ...(text || !revRun.deletion
              ? {}
              : {
                  paragraphBreakRevision: {
                    kind: 'del' as const,
                    revision: revRun.deletion,
                  },
                }),
            style: hLevel !== undefined ? headingStyle[hLevel - 1] : undefined,
          }) as DocxParagraph
        );
      }
    }
  };
  for (const del of dels) {
    const revRun: DocxReviewRun = {
      deletion: del.revision,
      format: null,
      insertionsOuterFirst: [],
    };
    await pushDeletedBlocks(del.nodes, revRun);
  }
};

export const lowerCustomBlock = async (
  item: unknown,
  ctx: CustomLowerContext,
  mainBlockIndex?: number
): Promise<DocxBlock[]> => {
  if (!item) return [];
  if (Array.isArray(item)) {
    const out: DocxBlock[] = [];
    for (const each of item) {
      out.push(...(await lowerCustomBlock(each, ctx, mainBlockIndex)));
    }
    return out;
  }
  if (!isRecord(item) || typeof item.kind !== 'string') return [];
  switch (item.kind) {
    case 'paragraph': {
      const children = await lowerCustomInline(item.children, ctx);
      return [
        defined({
          align:
            typeof item.align === 'string' && ALIGNS.has(item.align)
              ? (item.align as DocxBlockProps['align'])
              : undefined,
          children,
          indentPx: isPosNum(item.indentPx) ? item.indentPx : undefined,
          kind: 'paragraph',
          mainBlockIndex,
          namedBookmark:
            typeof item.namedBookmark === 'string'
              ? item.namedBookmark
              : undefined,
          ...(isRecord(item.paragraphBreakRevision)
            ? {
                paragraphBreakRevision:
                  item.paragraphBreakRevision as DocxParagraph['paragraphBreakRevision'],
              }
            : {}),
          ...(isRecord(item.structureRevision)
            ? {
                structureRevision:
                  item.structureRevision as DocxParagraph['structureRevision'],
              }
            : {}),
          style:
            typeof item.style === 'string'
              ? (item.style as DocxParagraphStyleName)
              : undefined,
        }) as DocxParagraph,
      ];
    }
    case 'blockquote': {
      return [
        {
          children: await lowerCustomBlock(item.children, ctx),
          kind: 'blockquote',
          ...(mainBlockIndex !== undefined ? { mainBlockIndex } : {}),
        },
      ];
    }
    case 'group': {
      return lowerCustomBlock(item.children, ctx, mainBlockIndex);
    }
    case 'horizontalRule':
    case 'pageBreak': {
      return [
        {
          kind: item.kind,
          ...(mainBlockIndex !== undefined ? { mainBlockIndex } : {}),
        },
      ];
    }
    case 'table': {
      const rawRows = Array.isArray(item.rows) ? item.rows : [];
      const rows = [];
      for (const rawRow of rawRows) {
        if (!isRecord(rawRow) || !Array.isArray(rawRow.cells)) continue;
        const cells = [];
        for (const rawCell of rawRow.cells) {
          if (!isRecord(rawCell)) continue;
          const cellBlocks = await lowerCustomBlock(rawCell.children, ctx);
          cells.push(
            defined({
              children:
                cellBlocks.length > 0
                  ? cellBlocks
                  : [{ children: [], kind: 'paragraph' as const }],
              header: rawCell.header === true ? true : undefined,
            })
          );
        }
        rows.push(
          defined({
            cells,
            header: rawRow.header === true ? true : undefined,
          })
        );
      }
      return [
        {
          kind: 'table',
          ...(mainBlockIndex !== undefined ? { mainBlockIndex } : {}),
          rows,
        },
      ];
    }
    case 'toc': {
      return [
        defined({
          captionCategory:
            typeof item.captionCategory === 'string'
              ? item.captionCategory
              : undefined,
          children: await lowerCustomBlock(item.children, ctx),
          kind: 'toc' as const,
          mainBlockIndex,
        }),
      ];
    }
    case 'blockEquation': {
      const latex = typeof item.latex === 'string' ? item.latex : '';
      return [
        {
          kind: 'blockEquation',
          latex,
          ...(mainBlockIndex !== undefined ? { mainBlockIndex } : {}),
          omml:
            typeof item.omml === 'string'
              ? item.omml
              : await ctx.resolveOmml(latex, true),
        },
      ];
    }
    default: {
      return [];
    }
  }
};

export const emitDroppedPropDiagnostics = (
  node: ElementNode,
  root: string,
  pos: number,
  docxRules: ReadonlyMap<
    string,
    ReadonlyArray<Readonly<{ isMark?: boolean; rule: Record<string, unknown> }>>
  >,
  diagnostics: DocxDiagnostic[]
): void => {
  for (const [propKey, propValue] of Object.entries(node)) {
    if (
      propKey === 'type' ||
      propKey === 'children' ||
      propKey === 'id' ||
      propValue === undefined
    ) {
      continue;
    }
    const entries = docxRules.get(propKey);
    if (!entries) continue;
    for (const entry of entries) {
      if (typeof entry.rule.dropped === 'string') {
        diagnostics.push(
          docxUnsupportedContent({
            action: 'dropped',
            feature: propKey,
            impact: 'lossy',
            message: entry.rule.dropped,
            pos,
            root,
          })
        );
      }
    }
  }
};

const sameShallow = (
  a: Readonly<Record<string, unknown>> | undefined,
  b: Readonly<Record<string, unknown>> | undefined
): boolean => {
  if (a === b) return true;
  if (!a || !b) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) if (a[k] !== b[k]) return false;
  return true;
};

export const coalesceTextInlines = (
  inlines: readonly DocxInline[]
): DocxInline[] => {
  const merged: DocxInline[] = [];
  for (const item of inlines) {
    const prev = merged.at(-1);
    if (
      item.kind === 'text' &&
      prev?.kind === 'text' &&
      sameShallow(prev.marks, item.marks) &&
      sameShallow(prev.reviewRun, item.reviewRun)
    ) {
      merged[merged.length - 1] = { ...prev, text: prev.text + item.text };
    } else {
      merged.push(item);
    }
  }
  return merged;
};

export const compileDocxComments = async (params: {
  readonly commentNumericId: ReadonlyMap<string, number>;
  readonly comments: readonly DocxComment[];
  readonly compileBlocks: (
    nodes: readonly NodeJSON[],
    root: string,
    startPos: number,
    isMain?: boolean
  ) => Promise<DocxBlock[]>;
  readonly diagnostics: DocxDiagnostic[];
  readonly target: DocxTarget;
}): Promise<DocxCommentEntry[]> => {
  const { commentNumericId, comments, compileBlocks, diagnostics, target } =
    params;
  const commentById = new Map(comments.map((c) => [c.id, c]));
  const isAnchored = (c: DocxComment): boolean => {
    const seen = new Set<string>();
    let cur: DocxComment | undefined = c;
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      if (cur.target !== null) return true;
      cur = cur.parentId ? commentById.get(cur.parentId) : undefined;
    }
    return false;
  };
  const out: DocxCommentEntry[] = [];
  const paraIdOf = paraIdsOf(comments);
  for (const c of comments) {
    const id = commentNumericId.get(c.id);
    if (id === undefined) continue;
    const parentId = c.parentId ? commentNumericId.get(c.parentId) : undefined;
    const bodyBlocks = await compileBlocks(c.body, `comment:${c.id}`, 0);
    if (isAnchored(c)) {
      diagnostics.push(...collectQuoteDiagnostics(c.body, target, c.id));
    }
    out.push({
      blocks:
        bodyBlocks.length > 0
          ? bodyBlocks
          : [{ children: [], kind: 'paragraph' }],
      comment: c,
      id,
      paragraphId: paraIdOf(c),
      ...(parentId !== undefined ? { parentId } : {}),
    });
  }
  return out;
};

export const compileTocBlock = (
  node: ElementNode,
  tocHeadings: ReadonlyArray<
    Readonly<{ bookmarkKey: string; level: number; title: string }>
  >,
  listItem: DocxParagraph['listItem'],
  mainBlockIndex: number | undefined,
  reviewRun: DocxReviewRun | undefined
): DocxBlock => {
  const category =
    typeof node.captionCategory === 'string' ? node.captionCategory : undefined;
  const children: DocxBlock[] = category
    ? []
    : tocHeadings.length > 0
      ? tocHeadings.map((h) => ({
          children: [
            {
              children: [{ kind: 'text', text: h.title }],
              kind: 'link',
              target: h.bookmarkKey,
              targetKind: 'bookmark',
            },
          ],
          indentPx: (h.level - 1) * 24,
          kind: 'paragraph',
        }))
      : [
          {
            children: [
              {
                kind: 'text',
                text: 'Create a heading to display the table of contents.',
              },
            ],
            kind: 'paragraph',
          },
        ];
  return defined({
    captionCategory: category,
    children,
    kind: 'toc',
    listItem,
    mainBlockIndex,
    reviewRun,
  }) as DocxBlock;
};
